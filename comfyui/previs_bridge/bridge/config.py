"""Einstellungen des Bridge-Servers.

Reihenfolge: Vorgaben → `config.json` im Paketordner → Umgebungsvariablen. Die Datei
`config.beispiel.json` zeigt alle Einträge.
"""

from __future__ import annotations

import ipaddress
import json
import os
import secrets

CONFIG_FILE = "config.json"

DEFAULTS = {
    # Eigener Port, über den der Editor sendet. false: nur über den ComfyUI-Port (siehe LIESMICH).
    "enabled": True,
    "host": "127.0.0.1",
    "port": 8189,
    # Zugangsschlüssel. Leer: ohne Schlüssel (nur sinnvoll, solange der Server allein auf diesem Rechner lauscht).
    "token": "",
    # Zusätzlich erlaubte Herkünfte des Editors, z. B. "https://previs.example.org". "*" erlaubt alle.
    "allowed_origins": [],
    # Zusätzliche Rechnernamen, unter denen der Bridge-Server angesprochen werden darf (IP-Adressen gelten immer).
    "allowed_hosts": [],
    # So viele Stände bleiben je Kanal liegen.
    "keep_revisions": 3,
    "max_file_mb": 256,
    "max_set_gb": 16,
}

_ENV = {
    "PREVIS_BRIDGE_ENABLED": "enabled",
    "PREVIS_BRIDGE_HOST": "host",
    "PREVIS_BRIDGE_PORT": "port",
    "PREVIS_BRIDGE_TOKEN": "token",
    "PREVIS_BRIDGE_ORIGINS": "allowed_origins",
    "PREVIS_BRIDGE_HOSTS": "allowed_hosts",
    "PREVIS_BRIDGE_KEEP": "keep_revisions",
}


def is_loopback_host(host: str) -> bool:
    name = (host or "").strip().strip("[]").lower()
    if name == "localhost":
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def _as_bool(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() not in ("", "0", "false", "nein", "no", "off")
    return bool(value)


def _as_list(value) -> list:
    if isinstance(value, str):
        value = value.split(",")
    if not isinstance(value, (list, tuple)):
        return []
    return [str(item).strip().rstrip("/") for item in value if str(item).strip()]


class Config:
    def __init__(self, values: dict, notes: list, source: str):
        self.enabled = values["enabled"]
        self.host = values["host"]
        self.port = values["port"]
        self.token = values["token"]
        self.allowed_origins = values["allowed_origins"]
        self.allowed_hosts = values["allowed_hosts"]
        self.keep_revisions = values["keep_revisions"]
        self.max_file_bytes = values["max_file_mb"] * 1024 * 1024
        self.max_set_bytes = values["max_set_gb"] * 1024 * 1024 * 1024
        #: Hinweise und Warnungen, die beim Start ausgegeben werden.
        self.notes = notes
        #: Datei, aus der die Einstellungen stammen (oder None).
        self.source = source
        #: True, wenn der Zugangsschlüssel beim Start erzeugt wurde.
        self.token_generated = False


def load(package_dir: str, environ=None) -> Config:
    """Liest die Einstellungen; fehlerhafte Einträge werden mit Hinweis durch die Vorgabe ersetzt."""
    environ = os.environ if environ is None else environ
    values = dict(DEFAULTS)
    notes = []
    source = None
    path = os.path.join(package_dir, CONFIG_FILE)
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
            if not isinstance(data, dict):
                raise ValueError("kein JSON-Objekt")
            for key in DEFAULTS:
                if key in data:
                    values[key] = data[key]
            source = path
        except (OSError, ValueError) as error:
            notes.append("Die Datei %s ist nicht lesbar (%s); es gelten die Vorgaben." % (path, error))
    for name, key in _ENV.items():
        if environ.get(name) not in (None, ""):
            values[key] = environ[name]

    values["enabled"] = _as_bool(values["enabled"])
    values["host"] = str(values["host"]).strip() or DEFAULTS["host"]
    values["token"] = str(values["token"] or "").strip()
    values["allowed_origins"] = _as_list(values["allowed_origins"])
    values["allowed_hosts"] = [h.lower() for h in _as_list(values["allowed_hosts"])]
    for key, low, high in (("port", 1, 65535), ("keep_revisions", 1, 1000), ("max_file_mb", 1, 4096), ("max_set_gb", 1, 4096)):
        try:
            number = int(values[key])
            if not (low <= number <= high):
                raise ValueError
            values[key] = number
        except (TypeError, ValueError):
            notes.append("Der Eintrag „%s“ ist ungültig (%r); es gilt die Vorgabe %r." % (key, values[key], DEFAULTS[key]))
            values[key] = DEFAULTS[key]

    config = Config(values, notes, source)
    if config.enabled and not is_loopback_host(config.host) and not config.token:
        # Ein Server, der aus dem Netz erreichbar ist, nimmt ohne Schlüssel von jedem Dateien an.
        config.token = secrets.token_urlsafe(18)
        config.token_generated = True
        notes.append(
            "Der Bridge-Server lauscht auf %s und ist damit aus dem Netz erreichbar. Für diesen Start wurde ein Zugangsschlüssel erzeugt: %s "
            "– im Editor im Feld „Schlüssel“ eintragen. Ein fester Schlüssel lässt sich in config.json unter \"token\" hinterlegen."
            % (config.host, config.token)
        )
    return config
