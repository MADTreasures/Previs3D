"""Der eigene Port des Bridge-Servers.

Ein kleiner HTTP-Server aus der Standardbibliothek in einem eigenen Thread. Er läuft neben
ComfyUI, damit der Editor ohne Startparameter von ComfyUI senden kann: Der ComfyUI-Port
selbst lehnt Anfragen fremder Seiten ab, solange ComfyUI nicht mit
`--enable-cors-header` gestartet wurde.
"""

from __future__ import annotations

import json
import os
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .protocol import Bridge, Request


#: Bis zu dieser Größe wird der Rest einer abgelehnten Anfrage gelesen und verworfen.
_DRAIN_LIMIT = 64 * 1024 * 1024


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    # Unter Windows erlaubt SO_REUSEADDR, einen belegten Port ein zweites Mal zu öffnen –
    # ein Portkonflikt bliebe dann unbemerkt.
    allow_reuse_address = os.name != "nt"
    request_queue_size = 64

    def __init__(self, address, bridge: Bridge):
        self.bridge = bridge
        if ":" in address[0]:
            self.address_family = socket.AF_INET6
        super().__init__(address, _Handler)

    def handle_error(self, request, client_address):  # noqa: D401 – abgebrochene Verbindungen sind kein Fehler
        pass


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "PrevisBridge"
    sys_version = ""
    timeout = 120

    def log_message(self, format, *args):  # noqa: A002 – Signatur der Basisklasse
        pass

    def _serve(self) -> None:
        bridge = self.server.bridge
        try:
            length = int(self.headers.get("Content-Length", "-1"))
        except ValueError:
            length = -1
        if self.headers.get("Transfer-Encoding"):
            length = -1  # gestückelte Übertragung wird nicht angenommen
        request = Request(self.command, self.path, dict(self.headers.items()), self.rfile.read, length)
        if self.command == "OPTIONS":
            status, payload = 204, b""
        else:
            response = bridge.handle(request)
            status, payload = response.status, json.dumps(response.body, ensure_ascii=False).encode("utf-8")
        # Wird eine Anfrage abgelehnt, bevor ihr Rumpf gelesen ist, muss der Rest trotzdem
        # abgeholt werden: Schließt der Server mit ungelesenen Daten, kommt beim Absender statt
        # der Fehlermeldung nur ein Verbindungsabbruch an. Sehr große Reste werden nicht mehr
        # gelesen; dann endet die Verbindung mit dieser Antwort.
        unread = length < 0 and self.command in ("POST", "PUT")
        if length >= 0 and request.consumed < length:
            unread = not self._drain(request, length - request.consumed)
        if unread:
            self.close_connection = True
        self.send_response(status)
        for name, value in bridge.cors_headers(request).items():
            self.send_header(name, value)
        self.send_header("Cache-Control", "no-store")
        if payload or status != 204:
            self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        if unread:
            self.send_header("Connection", "close")
        self.end_headers()
        if payload and self.command != "HEAD":
            self.wfile.write(payload)

    def _drain(self, request: Request, remaining: int) -> bool:
        if remaining > _DRAIN_LIMIT:
            return False
        while remaining > 0:
            chunk = request.read(min(1024 * 1024, remaining))
            if not chunk:
                return False
            remaining -= len(chunk)
        return True

    do_GET = _serve
    do_POST = _serve
    do_PUT = _serve
    do_DELETE = _serve
    do_OPTIONS = _serve


class Listener:
    def __init__(self, server: _Server, thread: threading.Thread):
        self._server = server
        self._thread = thread
        self.port = server.server_address[1]

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)


def start(bridge: Bridge, host: str, port: int) -> Listener:
    """Öffnet den Port und bedient ihn in einem Hintergrund-Thread. Wirft OSError, wenn der Port belegt ist."""
    server = _Server((host, port), bridge)
    thread = threading.Thread(target=server.serve_forever, name="previs-bridge", daemon=True)
    thread.start()
    return Listener(server, thread)
