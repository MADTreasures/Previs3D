"""Previs Bridge – verbindet den 3D-Editor Previs Studio mit ComfyUI.

Der Editor sendet Referenzbilder und Bildsequenzen an den Bridge-Server dieses Pakets; die
Node »Previs Bridge« stellt sie im Workflow als IMAGE- und MASK-Ausgänge bereit.
Installation und Verbindung: siehe LIESMICH.md in diesem Ordner.
"""

import logging
import os

__version__ = "1.0.0"

from .bridge.node import DISPLAY_NAME, NODE_ID, PrevisBridge

NODE_CLASS_MAPPINGS = {NODE_ID: PrevisBridge}
NODE_DISPLAY_NAME_MAPPINGS = {NODE_ID: DISPLAY_NAME}
WEB_DIRECTORY = "./web"

try:
    from .bridge import runtime as _runtime

    _runtime.start(os.path.dirname(os.path.abspath(__file__)), __version__)
except Exception as _error:  # noqa: BLE001 – ein Fehler hier darf den Start von ComfyUI nicht verhindern
    logging.getLogger("previs_bridge").error(
        "[Previs Bridge] Der Bridge-Server konnte nicht gestartet werden (%s: %s). Die Node meldet das bei der Ausführung.", type(_error).__name__, _error
    )

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
