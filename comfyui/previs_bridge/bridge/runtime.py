"""Start und Zustand des Bridge-Servers innerhalb des ComfyUI-Prozesses."""

from __future__ import annotations

import logging
import os
import threading

from . import comfy_host, http_server
from .config import load
from .protocol import Bridge
from .store import BridgeError, Store

log = logging.getLogger("previs_bridge")

#: Unterordner im Eingabeordner von ComfyUI, in dem die Stände liegen.
STORE_FOLDER = "previs_bridge"

_lock = threading.Lock()
_active = None


class Runtime:
    def __init__(self, config, store: Store, bridge: Bridge):
        self.config = config
        self.store = store
        self.bridge = bridge
        self.listener = None
        #: Welche Teile der Anbindung an ComfyUI zustande kamen (siehe comfy_host.attach).
        self.hooks = {"comfyui": False, "routes": False, "events": False, "pinning": False, "queue": False}
        #: Meldungen vom Start, in der Reihenfolge ihrer Ausgabe.
        self.notes = []

    def stop(self) -> None:
        if self.listener is not None:
            self.listener.stop()
            self.listener = None
            self.bridge.listening = None


def _url(host: str, port: int) -> str:
    return "http://%s:%d" % ("[%s]" % host if ":" in host else host, port)


def start(package_dir: str, version: str, root=None, environ=None, attach: bool = True) -> Runtime:
    """Liest die Einstellungen, öffnet den eigenen Port und verbindet sich mit ComfyUI."""
    global _active
    with _lock:
        if _active is not None:
            _active.stop()
            _active = None

        config = load(package_dir, environ)
        if root is None:
            base = comfy_host.input_directory()
            # Ohne ComfyUI (oder falls dessen Eingabeordner nicht zu ermitteln ist) liegen die Stände im Paketordner.
            root = os.path.join(base, STORE_FOLDER) if base else os.path.join(package_dir, "eingang")
        store = Store(root, keep_revisions=config.keep_revisions, max_file_bytes=config.max_file_bytes, max_set_bytes=config.max_set_bytes)
        store.cleanup_staging(max_age=3600)
        bridge = Bridge(config, store, version)
        runtime = Runtime(config, store, bridge)
        runtime.notes.extend(config.notes)

        if config.enabled:
            try:
                runtime.listener = http_server.start(bridge, config.host, config.port)
                bridge.listening = _url(config.host, runtime.listener.port)
            except OSError as error:
                bridge.listen_error = "Der Port %d auf %s lässt sich nicht öffnen: %s" % (config.port, config.host, error)
                runtime.notes.append(
                    bridge.listen_error + " – Belegt ihn ein anderes Programm oder eine zweite ComfyUI-Instanz? In config.json lässt sich unter \"port\" "
                    "ein anderer Port eintragen. Bis dahin kann der Editor nur über den ComfyUI-Port senden (ComfyUI mit --enable-cors-header starten)."
                )

        if attach:
            from . import node  # hier, weil die Node ihrerseits dieses Modul braucht

            runtime.hooks = comfy_host.attach(bridge, lambda prompt: node.pin_prompt(prompt, store), node.pinned_revisions)

        if runtime.hooks["comfyui"] and not runtime.hooks["pinning"]:
            runtime.notes.append("Diese ComfyUI-Version bietet keine Festlegung beim Einreihen; die Node legt den Stand bei der Ausführung fest.")
        if bridge.listening:
            ready = "Version %s bereit. Adresse für den Editor: %s · Ablage: %s" % (version, bridge.listening, store.root)
        elif config.enabled:
            ready = "Version %s geladen, der eigene Port ist aber nicht geöffnet. Ablage: %s" % (version, store.root)
        else:
            ready = "Version %s bereit (eigener Port abgeschaltet, erreichbar über den ComfyUI-Port). Ablage: %s" % (version, store.root)
        log.info("[Previs Bridge] %s", ready)
        # Hinweise (erzeugter Zugangsschlüssel, belegter Port, fehlerhafte Einstellungen) als Warnung: Sie sollen in jedem Protokoll stehen.
        for note in runtime.notes:
            log.warning("[Previs Bridge] %s", note)
        runtime.notes.insert(0, ready)

        _active = runtime
        return runtime


def active() -> Runtime:
    """Der laufende Bridge-Server – oder eine verständliche Fehlermeldung."""
    runtime = _active
    if runtime is None:
        raise BridgeError(503, "nicht_gestartet", "Der Bridge-Server von Previs Bridge läuft nicht. Die Meldungen beim Start von ComfyUI nennen den Grund.")
    return runtime


def stop() -> None:
    global _active
    with _lock:
        if _active is not None:
            _active.stop()
            _active = None
