"""Bilddateien eines Stands als Zahlenfelder laden.

IMAGE-Ausgänge haben in ComfyUI die Form [N, H, W, 3] mit Werten von 0 bis 1 (float32),
Masken die Form [N, H, W]. 8-Bit-Dateien werden wie in der Node »Load Image« durch 255
geteilt, 16-Bit-Tiefenbilder durch 65535 – ihre volle Auflösung bleibt erhalten.
"""

from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

from .store import BridgeError, frame_file

_SCALE_8 = np.float32(255.0)
_SCALE_16 = np.float32(65535.0)


def _plane(image) -> "np.ndarray":
    """Pillow-Bild als float32 in 0..1: [H, W] für Graustufen, [H, W, 3] für Farbe."""
    mode = image.mode
    if mode.startswith("I;16") or mode == "I":
        # 16-Bit-Graustufen (Tiefe). Ältere Pillow-Versionen melden dafür den Modus »I«.
        data = np.asarray(image).astype(np.float32)
        data /= _SCALE_16
        return np.clip(data, 0.0, 1.0, out=data)
    if mode == "F":
        data = np.array(image, dtype=np.float32)
        return np.clip(data, 0.0, 1.0, out=data)
    if mode in ("L", "LA", "1"):
        if mode != "L":
            image = image.convert("L")
    elif mode != "RGB":
        # RGBA, Palette usw.: Transparenz wird wie in »Load Image« verworfen.
        image = image.convert("RGB")
    data = np.asarray(image).astype(np.float32)
    data /= _SCALE_8
    return data


def read_plane(path: str, width: int, height: int, label: str = "") -> "np.ndarray":
    """Liest eine PNG-Datei und prüft ihre Größe gegen das Manifest."""
    label = label or path
    try:
        with Image.open(path) as image:
            if image.size != (width, height):
                raise BridgeError(
                    500,
                    "bildgroesse",
                    "Die Datei „%s“ ist %d×%d Pixel groß, der Stand nennt aber %d×%d. Bitte im Editor erneut senden."
                    % (label, image.size[0], image.size[1], width, height),
                )
            return _plane(image)
    except BridgeError:
        raise
    except FileNotFoundError:
        raise BridgeError(404, "bild_fehlt", "Die Datei „%s“ fehlt. Der Stand wurde vermutlich inzwischen gelöscht – bitte im Editor erneut senden." % label)
    except Exception as error:  # noqa: BLE001 – Pillow meldet beschädigte Dateien mit verschiedenen Ausnahmen
        raise BridgeError(500, "bild", "Die Datei „%s“ ist nicht lesbar: %s" % (label, error))


def load_frames(directory: str, frames: list, width: int, height: int, mask: bool = False, label: str = "", tick=None) -> "np.ndarray":
    """Lädt die Bilder eines Durchlaufs in der Reihenfolge der Frames.

    `mask=True` liefert [N, H, W], sonst [N, H, W, 3]. `tick()` wird nach jedem Bild
    aufgerufen (Fortschrittsanzeige, Abbruch).
    """
    count = len(frames)
    shape = (count, height, width) if mask else (count, height, width, 3)
    try:
        out = np.empty(shape, dtype=np.float32)
    except MemoryError:
        raise BridgeError(
            507,
            "speicher",
            "Für %d Bilder in %d×%d Pixeln reicht der Arbeitsspeicher nicht. Im Editor weniger Frames oder eine kleinere Auflösung senden." % (count, width, height),
        )

    def one(index: int) -> None:
        name = frame_file(frames[index])
        plane = read_plane(os.path.join(directory, name), width, height, (label + "/" if label else "") + name)
        if mask:
            out[index] = plane if plane.ndim == 2 else plane.max(axis=2)
        elif plane.ndim == 2:
            out[index] = plane[:, :, None]
        else:
            out[index] = plane

    workers = min(8, os.cpu_count() or 1, count)
    if workers <= 1:
        for index in range(count):
            one(index)
            if tick is not None:
                tick()
        return out
    # Pillow gibt beim Entpacken die Sperre des Interpreters frei: mehrere Dateien zugleich lohnen sich.
    pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="previs-bridge-png")
    try:
        futures = [pool.submit(one, index) for index in range(count)]
        for future in futures:
            future.result()
            if tick is not None:
                tick()
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
    return out
