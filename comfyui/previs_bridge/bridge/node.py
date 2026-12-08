"""Die Node »Previs Bridge«: stellt einen Referenzstand des Editors als IMAGE- und MASK-Ausgänge bereit.

Ein konsistenter Stand je Ausführung
------------------------------------
Sobald ein Workflow eingereiht wird, ersetzt `pin_prompt` in jeder Bridge-Node den Wert
des Felds »stand« durch die Nummer des gerade aktuellen Stands und die Namen der
verbundenen Bildausgänge, zum Beispiel »000012|depth,rgb«. Damit gilt:

* Alle Bridge-Nodes eines Workflows verwenden denselben Stand – auch wenn der Editor
  während der Wartezeit oder der Ausführung einen neuen sendet.
* ComfyUI führt die Node genau dann neu aus, wenn ein neuer Stand vorliegt oder andere
  Ausgänge verbunden sind; sonst nutzt es die bereits geladenen Bilder weiter.
* Geladen werden nur die Durchläufe, deren Ausgang verbunden ist.

Steht die Festlegung beim Einreihen nicht zur Verfügung, greift die Node auf denselben
Mechanismus zur Ausführungszeit zurück (siehe `_execution_revision`) und lädt alle
Durchläufe, die der Stand enthält.
"""

from __future__ import annotations

import collections
import os
import threading
import weakref

from . import comfy_host, loader
from . import runtime as _runtime
from .store import BridgeError, channel_slug, pass_dir

NODE_ID = "PrevisBridge"
DISPLAY_NAME = "Previs Bridge (Previs Studio)"

#: Bildausgänge in der Reihenfolge der Durchläufe des Editors: (Name des Ausgangs, Kennung im Editor, Bezeichnung im Exportdialog).
IMAGE_OUTPUTS = (
    ("rgb", "rgb", "RGB / Beauty"),
    ("depth", "depth", "Depth (Tiefe)"),
    ("pose", "pose", "Pose"),
    ("mask", "mask", "Masken"),
    ("normal", "normal", "Normalen"),
    ("object_id", "objectId", "Objekt-IDs"),
    ("contour", "contour", "Konturen"),
    ("lineart", "lineart", "Lineart"),
    ("canny", "canny", "Canny-Kanten"),
)
IMAGE_NAMES = tuple(name for name, _, _ in IMAGE_OUTPUTS)
RETURN_NAMES = IMAGE_NAMES + ("fps", "frame_count", "width", "height", "info")
RETURN_TYPES = tuple("MASK" if name == "mask" else "IMAGE" for name in IMAGE_NAMES) + ("FLOAT", "INT", "INT", "INT", "STRING")

_CURRENT = ("", "aktuell", "aktuellster", "neuester", "latest", "current")

#: Festlegung zur Ausführungszeit: Kennung des Workflows → (Workflow, {Kanal: Stand}).
_execution_pins = collections.OrderedDict()
_pins_lock = threading.Lock()
#: Bereits geladene Durchläufe, solange ComfyUI sie noch hält (Stände sind unveränderlich).
_tensors = weakref.WeakValueDictionary()


def parse_stand(value) -> tuple:
    """Zerlegt das Feld »stand«: (Standnummer oder None für »aktuell«, verbundene Ausgänge oder None)."""
    text = str(value if value is not None else "").strip()
    outputs = None
    if "|" in text:
        text, _, names = text.partition("|")
        outputs = frozenset(name.strip() for name in names.split(",") if name.strip() in IMAGE_NAMES)
        text = text.strip()
    if text.lower() in _CURRENT:
        return None, outputs
    if text.isdigit() and len(text) <= 6:
        return "%06d" % int(text), outputs
    raise BridgeError(400, "stand", "Im Feld „stand“ steht „%s“. Erlaubt sind „aktuell“ oder die Nummer eines Stands, zum Beispiel 000012." % value)


def _is_link(value) -> bool:
    return (
        isinstance(value, (list, tuple))
        and len(value) == 2
        and isinstance(value[0], (str, int))
        and not isinstance(value[0], bool)
        and isinstance(value[1], (int, float))
        and not isinstance(value[1], bool)
    )


def linked_outputs(prompt, node_id):
    """Namen der Ausgänge einer Node, die im Workflow verbunden sind. None, wenn das nicht feststellbar ist."""
    if not isinstance(prompt, dict) or not prompt or node_id is None:
        return None
    target = str(node_id)
    found = set()
    for node in prompt.values():
        inputs = node.get("inputs") if isinstance(node, dict) else None
        if not isinstance(inputs, dict):
            continue
        for value in inputs.values():
            if _is_link(value) and str(value[0]) == target:
                slot = int(value[1])
                if 0 <= slot < len(RETURN_NAMES):
                    found.add(RETURN_NAMES[slot])
    return found


def pin_prompt(prompt: dict, store) -> int:
    """Legt alle Bridge-Nodes eines eingereihten Workflows auf einen Stand fest; liefert ihre Anzahl."""
    current = {}
    pinned = 0
    for node_id, node in prompt.items():
        if not isinstance(node, dict) or node.get("class_type") != NODE_ID:
            continue
        inputs = node.get("inputs")
        if not isinstance(inputs, dict):
            continue
        kanal, stand = inputs.get("kanal", "standard"), inputs.get("stand", "aktuell")
        if not isinstance(kanal, str) or not isinstance(stand, str):
            continue  # Kanal oder Stand kommen aus einer anderen Node: erst bei der Ausführung bekannt
        try:
            revision, _ = parse_stand(stand)
        except BridgeError:
            continue  # die Node meldet den Fehler bei der Ausführung
        channel = channel_slug(kanal)
        if revision is None:
            if channel not in current:
                current[channel] = store.current(channel)
            revision = current[channel]
        if revision is None:
            continue  # noch kein Stand im Kanal
        linked = linked_outputs(prompt, node_id) or set()
        inputs["stand"] = "%s|%s" % (revision, ",".join(name for name in IMAGE_NAMES if name in linked))
        store.pin(channel, revision)
        pinned += 1
    return pinned


def pinned_revisions(prompts) -> list:
    """(Kanal, Stand)-Paare, auf die eingereihte Workflows festgelegt sind."""
    found = []
    for prompt in prompts:
        if not isinstance(prompt, dict):
            continue
        for node in prompt.values():
            inputs = node.get("inputs") if isinstance(node, dict) and node.get("class_type") == NODE_ID else None
            if not isinstance(inputs, dict) or not isinstance(inputs.get("kanal", "standard"), str):
                continue
            try:
                revision, _ = parse_stand(inputs.get("stand"))
            except BridgeError:
                continue
            if revision is not None:
                found.append((channel_slug(inputs.get("kanal", "standard")), revision))
    return found


def _execution_revision(store, prompt, channel: str):
    """Aktueller Stand eines Kanals – für alle Bridge-Nodes derselben Ausführung derselbe.

    ComfyUI übergibt jeder Node einer Ausführung dasselbe Workflow-Objekt (verborgener
    Eingang PROMPT). Der erste Zugriff merkt sich den Stand, alle weiteren übernehmen ihn.
    """
    if not isinstance(prompt, dict) or not prompt:
        return store.current(channel)
    with _pins_lock:
        key = id(prompt)
        entry = _execution_pins.get(key)
        if entry is None or entry[0] is not prompt:
            entry = (prompt, {})
            _execution_pins[key] = entry
            while len(_execution_pins) > 4:
                _execution_pins.popitem(last=False)
        else:
            _execution_pins.move_to_end(key)
        pins = entry[1]
        if channel not in pins:
            pins[channel] = store.current(channel)
        return pins[channel]


def _names(values) -> str:
    return ", ".join("„%s“" % value for value in values)


def _pick_view(manifest: dict, kamera, channel: str, revision: str) -> dict:
    views = manifest["views"]
    wanted = str(kamera if kamera is not None else "").strip()
    if not wanted:
        return views[0]
    key = wanted.lower()
    for view in views:
        camera = view.get("camera", {})
        if key in (str(camera.get("name", "")).lower(), str(view.get("folder", "")).lower(), str(camera.get("id", "")).lower()):
            return view
    if wanted.isdigit() and 1 <= int(wanted) <= len(views):
        return views[int(wanted) - 1]
    raise BridgeError(
        404,
        "kamera",
        "Die Kamera „%s“ ist im Stand %s des Kanals „%s“ nicht enthalten. Vorhanden: %s. Das Feld „kamera“ leer lassen, um die erste zu verwenden."
        % (wanted, revision, channel, _names(view["camera"]["name"] for view in views)),
    )


def _pick_mask(view: dict, maske):
    """Maskendurchlauf zur gewünschten Ebene: (Eintrag oder None, Namen der vorhandenen Ebenen)."""
    layers = [entry for entry in view["passes"] if entry["id"] == "mask"]
    known = [entry.get("layer", entry["folder"]) for entry in layers]
    wanted = str(maske if maske is not None else "").strip()
    if not wanted:
        return (layers[0] if layers else None), known
    key = wanted.lower()
    for entry in layers:
        folder = entry["folder"].lower()
        if key in (str(entry.get("layer", "")).lower(), folder, folder[5:] if folder.startswith("mask_") else folder):
            return entry, known
    if wanted.isdigit() and 1 <= int(wanted) <= len(layers):
        return layers[int(wanted) - 1], known
    return None, known


def _missing(name: str, label: str, channel: str, revision: str, maske, known: list) -> BridgeError:
    if name == "mask" and known:
        return BridgeError(
            404,
            "maske",
            "Die Maskenebene „%s“ ist im Stand %s des Kanals „%s“ nicht enthalten. Vorhanden: %s. Das Feld „maske“ leer lassen, um die erste zu verwenden."
            % (str(maske).strip(), revision, channel, _names(known)),
        )
    return BridgeError(
        404,
        "durchlauf",
        "Der Ausgang „%s“ ist verbunden, aber der Stand %s im Kanal „%s“ enthält den Durchlauf „%s“ nicht. "
        "Im Editor im Exportdialog diesen Durchlauf einschalten und erneut an ComfyUI senden." % (name, revision, channel, label),
    )


def load(kanal="standard", stand="aktuell", maske="", kamera="", prompt=None, unique_id=None) -> tuple:
    """Lädt einen Stand; liefert die Werte der Ausgänge in der Reihenfolge von RETURN_NAMES."""
    runtime = _runtime.active()
    store = runtime.store
    channel = channel_slug(kanal)
    revision, pinned = parse_stand(stand)
    if revision is None:
        revision = _execution_revision(store, prompt, channel)
    if revision is None:
        others = [name for name in store.channels() if name != channel]
        raise BridgeError(
            404,
            "leer",
            "Im Kanal „%s“ liegt noch kein Referenzstand. In Previs Studio im Exportdialog das Ziel „ComfyUI“ wählen und senden%s."
            % (channel, " – oder im Feld „kanal“ einen dieser Kanäle eintragen: %s" % _names(others) if others else ""),
        )
    store.pin(channel, revision)
    manifest = store.manifest(channel, revision)
    view = _pick_view(manifest, kamera, channel, revision)
    frames, width, height = manifest["frames"], manifest["width"], manifest["height"]

    # Beim Einreihen festgelegt: genau die verbundenen Ausgänge. Sonst: alles, was der Stand enthält.
    linked = linked_outputs(prompt, unique_id)
    required = pinned if pinned is not None else (linked or set())
    directory = store.revision_dir(channel, revision)

    plan = []
    for name, pass_id, label in IMAGE_OUTPUTS:
        if pinned is not None and name not in pinned:
            plan.append((name, None, None))
            continue
        if name == "mask":
            entry, known = _pick_mask(view, maske)
        else:
            entry, known = next((item for item in view["passes"] if item["id"] == pass_id), None), []
        if entry is None and name in required:
            raise _missing(name, label, channel, revision, maske, known)
        key = (store.root, channel, revision, pass_dir(view, entry)) if entry is not None else None
        plan.append((name, entry, key))

    pending = sum(1 for _, entry, key in plan if entry is not None and _tensors.get(key) is None)
    tick = comfy_host.progress(pending * len(frames))
    outputs = []
    loaded = []
    reused = 0
    for name, entry, key in plan:
        if entry is None:
            outputs.append(None)
            continue
        tensor = _tensors.get(key)
        if tensor is None:
            folder = pass_dir(view, entry)
            array = loader.load_frames(os.path.join(directory, *folder.split("/")), frames, width, height, mask=name == "mask", label=folder, tick=tick)
            import torch  # erst hier: Das Paket bleibt ohne PyTorch importierbar (Tests, Werkzeuge)

            tensor = torch.from_numpy(array)
            try:
                _tensors[key] = tensor
            except TypeError:
                pass
        else:
            reused += 1
        outputs.append(tensor)
        loaded.append(name if name != "mask" else "mask „%s“" % entry.get("layer", entry["folder"]))

    camera = view["camera"]["name"]
    info = "Previs Studio · Projekt „%s“ · Kanal %s · Stand %s · Kamera „%s“ · %d %s (%d–%d) · %g fps · %d×%d · geladen: %s" % (
        manifest.get("project", ""),
        channel,
        revision,
        camera,
        len(frames),
        "Frame" if len(frames) == 1 else "Frames",
        frames[0],
        frames[-1],
        manifest["fps"],
        width,
        height,
        ", ".join(loaded) if loaded else "nichts (kein Bildausgang verbunden)",
    )
    runtime.bridge.emit_loaded(
        {
            "node": str(unique_id) if unique_id is not None else None,
            "channel": channel,
            "revision": revision,
            "camera": camera,
            "frames": len(frames),
            "fps": manifest["fps"],
            "width": width,
            "height": height,
            "outputs": loaded,
            "reused": reused,
        }
    )
    return tuple(outputs) + (float(manifest["fps"]), len(frames), width, height, info)


class PrevisBridge:
    """Bridge-Node: Referenzbilder und Bildsequenzen aus Previs Studio."""

    CATEGORY = "Previs Studio"
    FUNCTION = "laden"
    DESCRIPTION = (
        "Stellt die Referenzbilder bereit, die der 3D-Editor Previs Studio zuletzt gesendet hat: RGB, Tiefe, Pose, "
        "Normalen, Objekt-IDs, Konturen, Lineart und Canny als IMAGE, Masken als MASK – als Bildfolge in der Reihenfolge "
        "der Frames, dazu Bildrate, Frame-Anzahl und Bildgröße. Jede Ausführung verwendet genau einen Stand."
    )
    SEARCH_ALIASES = ["previs", "previs studio", "bridge", "3d", "referenz", "reference", "controlnet", "depth", "pose", "openpose", "lineart", "canny", "mask"]
    RETURN_TYPES = RETURN_TYPES
    RETURN_NAMES = RETURN_NAMES
    OUTPUT_TOOLTIPS = (
        "RGB-Bilder der Szene (Beauty).",
        "Tiefenbilder; 16-Bit-Dateien behalten ihre volle Auflösung.",
        "Pose-Bilder im OpenPose-Farbschema.",
        "Maske der gewählten Ebene (weiß = Objekt).",
        "Normalenbilder.",
        "Objekt-ID-Bilder (eine Farbe je Objekt).",
        "Konturen aus der 3D-Geometrie.",
        "Lineart aus der 3D-Geometrie.",
        "Canny-Kanten des RGB-Bilds.",
        "Bildrate der Sequenz, zum Beispiel für »Create Video«.",
        "Zahl der Frames, zum Beispiel für die Länge eines Videomodells.",
        "Bildbreite in Pixeln.",
        "Bildhöhe in Pixeln.",
        "Kurzbeschreibung des geladenen Stands.",
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "kanal": (
                    "STRING",
                    {"default": "standard", "tooltip": "Kanal, an den der Editor sendet. Mehrere Kanäle trennen mehrere Szenen oder Projekte voneinander."},
                ),
                "stand": (
                    "STRING",
                    {"default": "aktuell", "tooltip": "»aktuell« verwendet den zuletzt gesendeten Stand. Eine Nummer wie 000012 hält einen bestimmten Stand fest."},
                ),
            },
            "optional": {
                "maske": ("STRING", {"default": "", "tooltip": "Name der Maskenebene für den Ausgang »mask«. Leer: die erste Ebene des Stands."}),
                "kamera": ("STRING", {"default": "", "tooltip": "Kamera, wenn der Stand mehrere enthält: Name, Ordner oder laufende Nummer (1, 2, …). Leer: die erste Kamera."}),
            },
            "hidden": {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"},
        }

    @classmethod
    def IS_CHANGED(cls, kanal="standard", stand="aktuell", **_):
        """Ohne Festlegung beim Einreihen: neu ausführen, sobald im Kanal ein neuer Stand liegt."""
        try:
            revision, pinned = parse_stand(stand)
            if revision is not None or pinned is not None:
                return str(stand)
            return "%s:%s" % (channel_slug(kanal), _runtime.active().store.current(channel_slug(kanal)))
        except Exception:  # noqa: BLE001 – Fehler meldet die Ausführung selbst
            return ""

    def laden(self, kanal="standard", stand="aktuell", maske="", kamera="", prompt=None, unique_id=None):
        try:
            return load(kanal, stand, maske, kamera, prompt, unique_id)
        except BridgeError as error:
            raise RuntimeError(error.message) from None
