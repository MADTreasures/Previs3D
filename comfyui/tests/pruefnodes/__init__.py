"""Hilfs-Nodes für die Prüfung gegen ein echtes ComfyUI (tests/e2e/comfyui.cjs).

Kein Teil des Pakets Previs Bridge: Die Prüfung kopiert diesen Ordner zusammen mit dem Paket in
den Ordner custom_nodes eines eigens angelegten Arbeitsordners. ComfyUI führt die Nodes wie jede
andere aus – so lassen sich die Ausgänge der Bridge-Node in der echten Ausführung genau
vergleichen und der Ablauf einer Ausführung steuern.
"""

import hashlib
import json
import time


def _beschreibe(wert):
    """Tensoren mit Form, Typ, Wertebereich und Prüfsummen je Bild (wie comfyui/tests/mini_comfy.py)."""
    if wert is None or isinstance(wert, (bool, int, float, str)):
        return wert
    if hasattr(wert, "shape") and hasattr(wert, "numpy"):
        import numpy as np

        feld = wert.detach().cpu().numpy()
        info = {"shape": [int(n) for n in feld.shape], "dtype": str(wert.dtype), "min": float(feld.min()), "max": float(feld.max())}
        # Prüfsummen der auf 8 bzw. 16 Bit zurückgerechneten Bilder: Die Prüfung bildet sie aus den PNG-Dateien des Editors.
        info["sha8"] = [hashlib.sha256(np.rint(bild * 255.0).astype(np.uint8).tobytes()).hexdigest() for bild in feld]
        grau = feld[..., 0] if feld.ndim == 4 else feld
        info["sha16"] = [hashlib.sha256(np.rint(bild.astype(np.float64) * 65535.0).astype(">u2").tobytes()).hexdigest() for bild in grau]
        return info
    return repr(wert)


class PrevisPruefSenke:
    """Nimmt beliebige Ausgänge ab und legt ihre Beschreibung im Ergebnis der Ausführung ab."""

    OUTPUT_NODE = True
    RETURN_TYPES = ()
    FUNCTION = "nimm"
    CATEGORY = "Previs Studio/Prüfung"
    NAMEN = tuple("wert%d" % nummer for nummer in range(1, 17))

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}, "optional": {name: ("*", {}) for name in cls.NAMEN}}

    def nimm(self, **werte):
        return {"ui": {"previs_pruefung": [json.dumps({name: _beschreibe(wert) for name, wert in werte.items()}, ensure_ascii=False)]}}


class PrevisPruefWarte:
    """Wartet mitten in einer Ausführung – in dieser Zeit sendet die Prüfung einen neuen Stand."""

    RETURN_TYPES = ("STRING",)
    FUNCTION = "warte"
    CATEGORY = "Previs Studio/Prüfung"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"sekunden": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 120.0}), "text": ("STRING", {"default": ""})},
            "optional": {"nach": ("*", {})},
        }

    @classmethod
    def IS_CHANGED(cls, **_):
        return float("NaN")

    def warte(self, sekunden, text, nach=None):
        import comfy.model_management as model_management

        ende = time.monotonic() + float(sekunden)
        while time.monotonic() < ende:
            model_management.throw_exception_if_processing_interrupted()
            time.sleep(0.05)
        return (text,)


NODE_CLASS_MAPPINGS = {"PrevisPruefSenke": PrevisPruefSenke, "PrevisPruefWarte": PrevisPruefWarte}
NODE_DISPLAY_NAME_MAPPINGS = {"PrevisPruefSenke": "Prüfung: Senke", "PrevisPruefWarte": "Prüfung: Warten"}
