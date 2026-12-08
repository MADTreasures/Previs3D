"""Das Protokoll zwischen Editor und Bridge – unabhängig davon, über welchen Port es läuft.

    GET    /previs_bridge/v1/status                  Zustand, Kanäle, neuester Stand je Kanal
    POST   /previs_bridge/v1/sets                    Übertragung beginnen     {"channel": "standard"}
    POST   /previs_bridge/v1/sets/<id>/files/<pfad>  eine Datei der Übertragung (Rohdaten; auch PUT)
    POST   /previs_bridge/v1/sets/<id>/commit        als neuen Stand veröffentlichen {"manifest": {…}}
    DELETE /previs_bridge/v1/sets/<id>               Übertragung verwerfen

Antworten sind JSON. Fehler tragen eine Kennung und eine Meldung, die der Editor anzeigt:
    {"ok": false, "error": {"code": "origin", "message": "…"}}
"""

from __future__ import annotations

import hmac
import ipaddress
import json
import re
from urllib.parse import unquote, urlsplit

from .config import Config, is_loopback_host
from .store import PROTOCOL_VERSION, BridgeError, Store, channel_slug

NAME = "previs-bridge"
PREFIX = "/previs_bridge/v1"
MAX_JSON_BYTES = 16 * 1024 * 1024

EVENT_REVISION = "previs_bridge.stand"
EVENT_LOADED = "previs_bridge.geladen"

_ROUTE_FILE = re.compile(r"^/sets/([a-f0-9]{32})/files/(.+)$")
_ROUTE_COMMIT = re.compile(r"^/sets/([a-f0-9]{32})/commit$")
_ROUTE_SET = re.compile(r"^/sets/([a-f0-9]{32})$")


class Request:
    def __init__(self, method: str, path: str, headers: dict, read=None, length: int = -1):
        self.method = method.upper()
        self.path = path
        #: Kopfzeilen mit kleingeschriebenen Namen.
        self.headers = {str(k).lower(): str(v) for k, v in headers.items()}
        self._read = read
        self.length = length
        self.consumed = 0

    def read(self, count: int) -> bytes:
        if self._read is None or count <= 0:
            return b""
        if self.length >= 0:
            count = min(count, self.length - self.consumed)
            if count <= 0:
                return b""
        data = self._read(count)
        self.consumed += len(data)
        return data

    def json(self) -> dict:
        if self.length < 0:
            raise BridgeError(411, "laenge", "Die Anfrage nennt keine Länge (Content-Length).")
        if self.length > MAX_JSON_BYTES:
            raise BridgeError(413, "zu_gross", "Die Anfrage ist zu groß.")
        chunks = []
        while self.consumed < self.length:
            chunk = self.read(self.length - self.consumed)
            if not chunk:
                break
            chunks.append(chunk)
        try:
            data = json.loads(b"".join(chunks).decode("utf-8")) if chunks else {}
        except (ValueError, UnicodeDecodeError):
            raise BridgeError(400, "json", "Die Anfrage enthält kein gültiges JSON.")
        if not isinstance(data, dict):
            raise BridgeError(400, "json", "Die Anfrage enthält kein JSON-Objekt.")
        return data


class Response:
    def __init__(self, status: int, body: dict):
        self.status = status
        self.body = body


def _host_name(value: str) -> str:
    """Rechnername aus einer Host-Kopfzeile (ohne Port, ohne eckige Klammern)."""
    value = (value or "").strip().lower()
    if value.startswith("["):
        return value[1 : value.find("]")] if "]" in value else value
    return value.rsplit(":", 1)[0] if value.count(":") == 1 else value


def _is_ip(name: str) -> bool:
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        return False


class Bridge:
    """Die Anwendung hinter beiden Zugängen (eigener Port und ComfyUI-Port)."""

    def __init__(self, config: Config, store: Store, version: str):
        self.config = config
        self.store = store
        self.version = version
        #: Meldet Ereignisse an die ComfyUI-Oberfläche: notify(ereignis, daten). Von der Anbindung gesetzt.
        self.notify = None
        #: Liefert Angaben zur umgebenden ComfyUI-Instanz für die Statusanzeige.
        self.host_info = lambda: {"running": False}
        #: Adresse des eigenen Ports, sobald er geöffnet ist; sonst None.
        self.listening = None
        #: Meldung, falls der eigene Port nicht geöffnet werden konnte.
        self.listen_error = None

    # ------------------------------------------------------------ Zugangsregeln

    def origin_allowed(self, origin) -> bool:
        """Darf eine Seite dieser Herkunft den Bridge-Server ansprechen?"""
        if origin is None or origin == "":
            return True  # kein Browser: lokale Programme
        allowed = self.config.allowed_origins
        if "*" in allowed:
            return True
        origin = origin.strip().rstrip("/")
        if origin.lower() in (entry.lower() for entry in allowed):
            return True
        try:
            parts = urlsplit(origin)
        except ValueError:
            return False
        return parts.scheme in ("http", "https") and is_loopback_host(parts.hostname or "")

    def host_allowed(self, host) -> bool:
        """Schutz vor DNS-Rebinding: Der Server antwortet nur unter IP-Adressen, »localhost« und freigegebenen Namen."""
        name = _host_name(host or "")
        return name == "" or name == "localhost" or _is_ip(name) or name in self.config.allowed_hosts

    def _check_access(self, request: Request) -> None:
        if not self.host_allowed(request.headers.get("host")):
            raise BridgeError(
                403,
                "host",
                "Der Bridge-Server wurde unter dem Namen „%s“ angesprochen, der nicht freigegeben ist. "
                "Im Editor die IP-Adresse verwenden oder den Namen in config.json unter \"allowed_hosts\" eintragen." % _host_name(request.headers.get("host", "")),
            )
        origin = request.headers.get("origin")
        if not self.origin_allowed(origin):
            raise BridgeError(
                403,
                "origin",
                "Der Editor läuft unter %s. Diese Herkunft ist für den Bridge-Server nicht freigegeben. "
                "Im Ordner des Pakets in config.json unter \"allowed_origins\" eintragen und ComfyUI neu starten." % origin,
            )
        self._check_token(request)

    def _check_token(self, request: Request, required: bool = True) -> None:
        if not self.config.token:
            return
        sent = request.headers.get("authorization", "")
        sent = sent[7:].strip() if sent.lower().startswith("bearer ") else ""
        if not sent:
            if required:
                raise BridgeError(401, "token", "Der Bridge-Server verlangt einen Zugangsschlüssel. Bitte im Editor im Feld „Schlüssel“ eintragen.")
            return
        if not hmac.compare_digest(sent.encode("utf-8"), self.config.token.encode("utf-8")):
            raise BridgeError(401, "token", "Der Zugangsschlüssel stimmt nicht mit dem des Bridge-Servers überein.")

    # -------------------------------------------------------------- Anfragen

    def handle(self, request: Request, trusted: bool = False) -> Response:
        """Bearbeitet eine Anfrage.

        `trusted`: Die Anfrage kam über den Port von ComfyUI; Herkunft und Rechnername hat
        ComfyUI bereits nach seinen eigenen Regeln geprüft. Ein gesetzter Zugangsschlüssel
        gilt auch dort für alles, was schreibt – die Statusabfrage der ComfyUI-Oberfläche
        bleibt ohne Schlüssel möglich.
        """
        try:
            if trusted:
                self._check_token(request, required=request.method != "GET")
            else:
                self._check_access(request)
            return Response(200, self._route(request))
        except BridgeError as error:
            return self.error(error)
        except Exception as error:  # noqa: BLE001 – kein Fehler darf den Server beenden
            return self.error(BridgeError(500, "intern", "Unerwarteter Fehler im Bridge-Server: %s: %s" % (type(error).__name__, error)))

    def error(self, error: BridgeError) -> Response:
        return Response(error.status, {"ok": False, "error": {"code": error.code, "message": error.message}, "bridge": self._identity()})

    def _identity(self) -> dict:
        return {"name": NAME, "version": self.version, "protocol": PROTOCOL_VERSION}

    def _route(self, request: Request) -> dict:
        path = request.path.split("?", 1)[0]
        for prefix in ("/api" + PREFIX, PREFIX):
            if path == prefix or path.startswith(prefix + "/"):
                path = path[len(prefix) :]
                break
        else:
            if path in ("", "/"):
                return {"ok": True, "bridge": self._identity(), "hinweis": "Previs Bridge läuft. Diese Adresse im Editor unter „ComfyUI-Verbindung“ eintragen."}
            raise BridgeError(404, "unbekannt", "Unbekannte Adresse „%s“." % request.path)
        method = request.method

        if path == "/status" and method == "GET":
            return self.status()
        if path == "/sets" and method == "POST":
            body = request.json()
            channel = channel_slug(body.get("channel"))
            return {"ok": True, "id": self.store.begin(channel), "channel": channel, "limits": self._limits()}
        match = _ROUTE_FILE.match(path)
        if match and method in ("PUT", "POST"):
            written = self.store.write_file(match.group(1), unquote(match.group(2)), request.read, request.length)
            return {"ok": True, "bytes": written}
        match = _ROUTE_COMMIT.match(path)
        if match and method == "POST":
            body = request.json()
            summary = self.store.commit(match.group(1), body.get("manifest"))
            run = bool(body.get("run"))
            host = self._host()
            self._emit(EVENT_REVISION, dict(summary, run=run))
            return {"ok": True, "channel": summary["name"], "revision": summary["revision"], "set": summary, "runRequested": run, "comfyui": host}
        match = _ROUTE_SET.match(path)
        if match and method == "DELETE":
            self.store.abort(match.group(1))
            return {"ok": True}
        if path in ("/status", "/sets") or _ROUTE_FILE.match(path) or _ROUTE_COMMIT.match(path) or _ROUTE_SET.match(path):
            raise BridgeError(405, "methode", "Die Methode %s ist für „%s“ nicht vorgesehen." % (method, request.path))
        raise BridgeError(404, "unbekannt", "Unbekannte Adresse „%s“." % request.path)

    def _limits(self) -> dict:
        return {"maxFileBytes": self.store.max_file_bytes, "maxSetBytes": self.store.max_set_bytes}

    def _host(self) -> dict:
        try:
            info = self.host_info()
            return info if isinstance(info, dict) else {"running": False}
        except Exception:  # noqa: BLE001
            return {"running": False}

    def status(self) -> dict:
        channels = [entry for entry in (self.store.describe(name) for name in self.store.channels()) if entry]
        return {
            "ok": True,
            "bridge": self._identity(),
            "comfyui": self._host(),
            "listening": self.listening,
            "tokenRequired": bool(self.config.token),
            "limits": self._limits(),
            "keepRevisions": self.store.keep_revisions,
            "uploads": self.store.uploads(),
            "channels": channels,
        }

    def _emit(self, event: str, data: dict) -> None:
        if self.notify is None:
            return
        try:
            self.notify(event, data)
        except Exception:  # noqa: BLE001 – eine fehlende Oberfläche ist kein Fehler der Übertragung
            pass

    def emit_loaded(self, data: dict) -> None:
        self._emit(EVENT_LOADED, data)

    # ------------------------------------------------------------------ CORS

    def cors_headers(self, request: Request) -> dict:
        """Kopfzeilen, mit denen der Browser dem Editor die Antwort überlässt.

        Die Zugangsprüfung selbst geschieht auf dem Server (Herkunft, Rechnername,
        Schlüssel) und hängt nicht vom Browser ab. Auch abgelehnte Anfragen erhalten diese
        Kopfzeilen, damit der Editor den Grund der Ablehnung anzeigen kann.
        """
        origin = request.headers.get("origin")
        if not origin:
            return {}
        headers = {
            "Access-Control-Allow-Origin": origin,
            "Vary": "Origin",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
            "Access-Control-Max-Age": "600",
        }
        if request.headers.get("access-control-request-private-network"):
            headers["Access-Control-Allow-Private-Network"] = "true"
        return headers
