"""Erzeugt die Beispielworkflows des Pakets (previs_bridge/example_workflows/*.json).

    python comfyui/beispielworkflows.py            schreibt die Dateien
    python comfyui/beispielworkflows.py --pruefen  vergleicht nur (Rückgabewert 1 bei Abweichung)

Die Workflows stehen im Format 0.4 (das Format, in dem ComfyUI Workflows speichert und das
auch die mitgelieferten Vorlagen von ComfyUI verwenden). Außer der Bridge-Node kommen nur
Nodes vor, die zu ComfyUI selbst gehören; ihre Ein- und Ausgänge und die Reihenfolge ihrer
Einstellfelder sind unten festgehalten, so wie die offiziellen Vorlagen sie speichern.

Lage und Größe der Nodes richten sich nach dem, was die Oberfläche von ComfyUI tatsächlich zeichnet
(vermessen mit ComfyUI 0.47, Frontend 1.61): Unter ihre Mindestgröße verkleinert die Oberfläche
keine Node, eine zu klein gespeicherte wächst beim Laden und überdeckt dann ihre Nachbarn. Darum
prüft `build()`, dass sich nichts überdeckt und kein Gruppentitel verdeckt wird.
"""

from __future__ import annotations

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TARGET = os.path.join(HERE, "previs_bridge", "example_workflows")

BRIDGE = "PrevisBridge"
BRIDGE_OUTPUTS = [
    ("rgb", "IMAGE"),
    ("depth", "IMAGE"),
    ("pose", "IMAGE"),
    ("mask", "MASK"),
    ("normal", "IMAGE"),
    ("object_id", "IMAGE"),
    ("contour", "IMAGE"),
    ("lineart", "IMAGE"),
    ("canny", "IMAGE"),
    ("fps", "FLOAT"),
    ("frame_count", "INT"),
    ("width", "INT"),
    ("height", "INT"),
    ("info", "STRING"),
]
BRIDGE_WIDGETS = ["kanal", "stand", "maske", "kamera"]

O = True  # wahlfreier Eingang

#: Nodes von ComfyUI: Eingänge (Name, Typ[, wahlfrei]), Ausgänge (Name, Typ), Einstellfelder (Name, Typ) in gespeicherter Reihenfolge.
CORE = {
    "PreviewImage": ([("images", "IMAGE")], [], []),
    "SaveImage": ([("images", "IMAGE")], [], [("filename_prefix", "STRING")]),
    "PreviewAny": ([("source", "*")], [("STRING", "STRING")], []),
    "MaskToImage": ([("mask", "MASK")], [("IMAGE", "IMAGE")], []),
    "CreateVideo": ([("images", "IMAGE"), ("audio", "AUDIO", O)], [("VIDEO", "VIDEO")], [("fps", "FLOAT")]),
    "SaveVideo": ([("video", "VIDEO")], [], [("filename_prefix", "STRING"), ("format", "COMBO"), ("codec", "COMBO")]),
    "CheckpointLoaderSimple": ([], [("MODEL", "MODEL"), ("CLIP", "CLIP"), ("VAE", "VAE")], [("ckpt_name", "COMBO")]),
    "CLIPTextEncode": ([("clip", "CLIP")], [("CONDITIONING", "CONDITIONING")], [("text", "STRING")]),
    "ControlNetLoader": ([], [("CONTROL_NET", "CONTROL_NET")], [("control_net_name", "COMBO")]),
    "ControlNetApplyAdvanced": (
        [("positive", "CONDITIONING"), ("negative", "CONDITIONING"), ("control_net", "CONTROL_NET"), ("image", "IMAGE"), ("vae", "VAE", O)],
        [("positive", "CONDITIONING"), ("negative", "CONDITIONING")],
        [("strength", "FLOAT"), ("start_percent", "FLOAT"), ("end_percent", "FLOAT")],
    ),
    "EmptyLatentImage": ([], [("LATENT", "LATENT")], [("width", "INT"), ("height", "INT"), ("batch_size", "INT")]),
    "KSampler": (
        [("model", "MODEL"), ("positive", "CONDITIONING"), ("negative", "CONDITIONING"), ("latent_image", "LATENT")],
        [("LATENT", "LATENT")],
        [("seed", "INT"), ("control_after_generate", "COMBO"), ("steps", "INT"), ("cfg", "FLOAT"), ("sampler_name", "COMBO"), ("scheduler", "COMBO"), ("denoise", "FLOAT")],
    ),
    "VAEDecode": ([("samples", "LATENT"), ("vae", "VAE")], [("IMAGE", "IMAGE")], []),
    "UNETLoader": ([], [("MODEL", "MODEL")], [("unet_name", "COMBO"), ("weight_dtype", "COMBO")]),
    "CLIPLoader": ([], [("CLIP", "CLIP")], [("clip_name", "COMBO"), ("type", "COMBO"), ("device", "COMBO")]),
    "VAELoader": ([], [("VAE", "VAE")], [("vae_name", "COMBO")]),
    "ModelSamplingSD3": ([("model", "MODEL")], [("MODEL", "MODEL")], [("shift", "FLOAT")]),
    "WanVaceToVideo": (
        [("positive", "CONDITIONING"), ("negative", "CONDITIONING"), ("vae", "VAE"), ("control_video", "IMAGE", O), ("control_masks", "MASK", O), ("reference_image", "IMAGE", O)],
        [("positive", "CONDITIONING"), ("negative", "CONDITIONING"), ("latent", "LATENT"), ("trim_latent", "INT")],
        [("width", "INT"), ("height", "INT"), ("length", "INT"), ("batch_size", "INT"), ("strength", "FLOAT")],
    ),
    "TrimVideoLatent": ([("samples", "LATENT")], [("LATENT", "LATENT")], [("trim_amount", "INT")]),
    "MarkdownNote": ([], [], [("text", "STRING")]),
}


#: Höhe der Titelleiste einer Node (sie liegt über `pos`) und des Titelstreifens einer Gruppe.
TITEL = 30

#: Kleinste Größe (Breite, Höhe), auf die die Oberfläche eine Node zusammenschieben lässt – gemessen in ComfyUI 0.47.
MINDESTGROESSE = {
    BRIDGE: (228, 414),
    "PreviewImage": (150, 26),
    "SaveImage": (210, 58),
    "PreviewAny": (210, 122),
    "MaskToImage": (193, 26),
    "CreateVideo": (224, 174),
    "SaveVideo": (210, 106),
    "CheckpointLoaderSimple": (210, 98),
    "CLIPTextEncode": (210, 88),
    "ControlNetLoader": (224, 58),
    "ControlNetApplyAdvanced": (232, 186),
    "EmptyLatentImage": (270, 106),
    "KSampler": (210, 262),
    "VAEDecode": (140, 46),
    "UNETLoader": (210, 82),
    "CLIPLoader": (210, 106),
    "VAELoader": (210, 58),
    "ModelSamplingSD3": (210, 58),
    "WanVaceToVideo": (238, 254),
    "TrimVideoLatent": (210, 58),
    "MarkdownNote": (210, 88),
}


def _schneiden(a, b) -> bool:
    """Ob sich zwei Rechtecke (x, y, Breite, Höhe) überdecken; bloßes Berühren zählt nicht."""
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


class Workflow:
    def __init__(self):
        self.nodes = []
        self.links = []
        self.groups = []

    def node(self, kind, pos, size, widgets=None, title=None, mode=0, models=None, color=None):
        """Legt eine Node an und liefert ihre Nummer."""
        node_id = len(self.nodes) + 1
        if kind == BRIDGE:
            inputs, outputs, fields = [], BRIDGE_OUTPUTS, [(name, "STRING") for name in BRIDGE_WIDGETS]
        else:
            inputs, outputs, fields = CORE[kind]
        widgets = list(widgets or [])
        if len(widgets) != len(fields):
            raise ValueError("%s: %d Werte für %d Einstellfelder" % (kind, len(widgets), len(fields)))
        least = MINDESTGROESSE[kind]
        if size[0] < least[0] or size[1] < least[1]:
            raise ValueError("%s: %s ist kleiner als die Mindestgröße %s – die Node würde beim Laden wachsen" % (kind, tuple(size), least))
        entry = {
            "id": node_id,
            "type": kind,
            "pos": list(pos),
            "size": list(size),
            "flags": {},
            "order": 0,
            "mode": mode,
            "inputs": [dict({"name": item[0], "type": item[1], "link": None}, **({"shape": 7} if len(item) > 2 else {})) for item in inputs],
            "outputs": [{"name": name, "type": kind_, "links": []} for name, kind_ in outputs],
            "properties": {"Node name for S&R": kind},
            "widgets_values": widgets,
        }
        if kind != BRIDGE and kind != "MarkdownNote":
            entry["properties"]["cnr_id"] = "comfy-core"
        if kind == "MarkdownNote":
            entry["properties"] = {}
        if models:
            entry["properties"]["models"] = models
        if title:
            entry["title"] = title
        if color:
            entry["color"], entry["bgcolor"] = color
        entry["_fields"] = fields
        self.nodes.append(entry)
        return node_id

    def link(self, source, output, target, name):
        """Verbindet den Ausgang `output` (Name) von `source` mit dem Eingang `name` von `target`."""
        src, dst = self.nodes[source - 1], self.nodes[target - 1]
        slot = next(index for index, item in enumerate(src["outputs"]) if item["name"] == output)
        kind = src["outputs"][slot]["type"]
        index = next((i for i, item in enumerate(dst["inputs"]) if item["name"] == name), None)
        if index is None:
            # Ein Einstellfeld, das seinen Wert von einer anderen Node bekommt.
            field = next(item for item in dst["_fields"] if item[0] == name)
            dst["inputs"].append({"name": name, "type": field[1], "widget": {"name": name}, "link": None})
            index = len(dst["inputs"]) - 1
        expected = dst["inputs"][index]["type"]
        if expected not in ("*", kind):
            raise ValueError("%s.%s (%s) passt nicht zu %s.%s (%s)" % (src["type"], output, kind, dst["type"], name, expected))
        if dst["inputs"][index]["link"] is not None:
            raise ValueError("%s.%s ist schon verbunden" % (dst["type"], name))
        link_id = len(self.links) + 1
        self.links.append([link_id, source, slot, target, index, kind])
        src["outputs"][slot]["links"].append(link_id)
        dst["inputs"][index]["link"] = link_id
        return link_id

    def group(self, title, bounding, color="#3f789e"):
        self.groups.append({"id": len(self.groups) + 1, "title": title, "bounding": list(bounding), "color": color, "font_size": 24, "flags": {}})

    def check_layout(self) -> None:
        """Nichts überdeckt sich: weder zwei Nodes noch eine Node und der Titel einer Gruppe."""
        rects = [(node, (node["pos"][0], node["pos"][1] - TITEL, node["size"][0], node["size"][1] + TITEL)) for node in self.nodes]
        name = lambda node: node.get("title") or node["type"]  # noqa: E731
        for index, (node, rect) in enumerate(rects):
            for other, other_rect in rects[index + 1 :]:
                if _schneiden(rect, other_rect):
                    raise ValueError("»%s« und »%s« überdecken sich" % (name(node), name(other)))
            for group in self.groups:
                x, y, width, height = group["bounding"]
                if _schneiden(rect, (x, y, width, TITEL)):
                    raise ValueError("»%s« verdeckt den Titel der Gruppe »%s«" % (name(node), group["title"]))
                inside = x <= rect[0] and y <= rect[1] and rect[0] + rect[2] <= x + width and rect[1] + rect[3] <= y + height
                if not inside and _schneiden(rect, (x, y, width, height)):
                    raise ValueError("»%s« ragt über den Rand der Gruppe »%s«" % (name(node), group["title"]))
        for index, group in enumerate(self.groups):
            for other in self.groups[index + 1 :]:
                if _schneiden(group["bounding"], other["bounding"]):
                    raise ValueError("Die Gruppen »%s« und »%s« überdecken sich" % (group["title"], other["title"]))

    def build(self) -> dict:
        self.check_layout()
        # Reihenfolge der Ausführung: Vorgänger vor Nachfolgern.
        order = []
        done = set()

        def visit(node_id):
            if node_id in done:
                return
            done.add(node_id)
            for link in self.links:
                if link[3] == node_id:
                    visit(link[1])
            order.append(node_id)

        for node in self.nodes:
            visit(node["id"])
        nodes = []
        for node in self.nodes:
            entry = {key: value for key, value in node.items() if key != "_fields"}
            entry["order"] = order.index(node["id"])
            for output in entry["outputs"]:
                if not output["links"]:
                    output["links"] = None
            nodes.append(entry)
        return {
            "last_node_id": len(nodes),
            "last_link_id": len(self.links),
            "nodes": nodes,
            "links": self.links,
            "groups": self.groups,
            "config": {},
            "extra": {},
            "version": 0.4,
        }


ROT = ("#322", "#533")
GRUEN = ("#232", "#353")

HINWEIS_VERBINDUNG = (
    "**So kommen die Bilder hierher**\n\n"
    "1. In Previs Studio den Exportdialog öffnen und als Ziel **ComfyUI** wählen.\n"
    "2. Adresse des Bridge-Servers eintragen (Vorgabe `http://127.0.0.1:8189`) und **Verbindung prüfen**.\n"
    "3. Durchläufe und Frames wählen, **An ComfyUI senden**.\n"
    "4. Hier den Workflow ausführen. Jede Ausführung verwendet den Stand, der beim Einreihen aktuell war.\n\n"
    "Der Knopf **Verbindung prüfen** an der Node »Previs Bridge« zeigt, welcher Stand im Kanal liegt."
)


def vorschau() -> dict:
    # Links die Bridge, rechts oben die drei Vorschauen, darunter Video und Masken. Zwischen den Reihen bleibt ein
    # Streifen frei: Durch ihn läuft die Verbindung vom Ausgang »mask« waagerecht zur Maskengruppe.
    wf = Workflow()
    bridge = wf.node(BRIDGE, (40, 420), (340, 430), ["standard", "aktuell", "", ""])
    rgb = wf.node("PreviewImage", (440, 60), (360, 300), title="Vorschau RGB")
    depth = wf.node("PreviewImage", (820, 60), (360, 300), title="Vorschau Depth")
    pose = wf.node("PreviewImage", (1200, 60), (360, 300), title="Vorschau Pose")
    video = wf.node("CreateVideo", (440, 590), (270, 180), [24])
    save = wf.node("SaveVideo", (740, 590), (440, 460), ["video/PrevisStudio_Vorschau", "auto", "auto"])
    # Das Textfeld von »Preview as Text« ist 70 Bildpunkte niedriger als die Node; die Beschreibung eines Stands
    # braucht je nach Länge der Namen 90 bis 150 Bildpunkte (gemessen in ComfyUI 0.47).
    info = wf.node("PreviewAny", (440, 820), (270, 230), title="Geladener Stand")
    to_image = wf.node("MaskToImage", (1200, 480), (240, 40), mode=2)
    mask = wf.node("PreviewImage", (1200, 590), (360, 460), title="Vorschau Maske", mode=2)
    wf.node(
        "MarkdownNote",
        (40, 20),
        (340, 300),
        [
            "## Previs Bridge – Vorschau\n\n"
            "Zeigt, was der Editor gesendet hat, und speichert die RGB-Bilder als Video mit der Bildrate der Szene. Braucht keine Modelle.\n\n"
            + HINWEIS_VERBINDUNG
            + "\n\n**Masken:** Die beiden Nodes rechts unten sind stummgeschaltet. Sendet der Editor Masken, beide markieren und mit Strg+M einschalten."
        ],
    )
    wf.link(bridge, "rgb", rgb, "images")
    wf.link(bridge, "depth", depth, "images")
    wf.link(bridge, "pose", pose, "images")
    wf.link(bridge, "rgb", video, "images")
    wf.link(bridge, "fps", video, "fps")
    wf.link(video, "VIDEO", save, "video")
    wf.link(bridge, "info", info, "source")
    wf.link(bridge, "mask", to_image, "mask")
    wf.link(to_image, "IMAGE", mask, "images")
    wf.group("Referenzbilder aus Previs Studio", (430, -20, 1140, 400))
    wf.group("Als Video mit der Bildrate der Szene", (430, 520, 760, 550))
    wf.group("Masken (stummgeschaltet)", (1190, 420, 380, 650), "#8A8")
    return wf.build()


def controlnet() -> dict:
    # Oben der übliche Weg vom Checkpoint über die Prompts zum Sampler; die Prompts liegen so tief, dass die Verbindungen
    # »MODEL« und »VAE« über ihnen frei nach rechts laufen. Darunter die Gruppe mit allem, was aus dem Editor kommt:
    # links die Quellen (ControlNets, Bridge), rechts ihre Abnehmer – dazwischen bleibt Platz, damit keine Verbindung
    # hinter einer Node verschwindet.
    wf = Workflow()
    checkpoint = wf.node("CheckpointLoaderSimple", (40, 60), (340, 100), ["v1-5-pruned-emaonly-fp16.safetensors"])
    positive = wf.node("CLIPTextEncode", (440, 280), (400, 110), ["a dancer on a theatre stage, cinematic lighting, detailed, photograph"], title="Prompt", color=GRUEN)
    negative = wf.node("CLIPTextEncode", (440, 440), (400, 90), ["blurry, deformed, low quality, text, watermark"], title="Negativer Prompt", color=ROT)
    net_depth = wf.node("ControlNetLoader", (40, 640), (340, 60), ["control_v11f1p_sd15_depth_fp16.safetensors"], title="ControlNet Depth laden")
    net_pose = wf.node("ControlNetLoader", (40, 750), (340, 60), ["control_v11p_sd15_openpose_fp16.safetensors"], title="ControlNet OpenPose laden")
    bridge = wf.node(BRIDGE, (40, 880), (340, 430), ["standard", "aktuell", "", ""])
    apply_depth = wf.node("ControlNetApplyAdvanced", (900, 640), (320, 190), [0.8, 0, 1], title="ControlNet anwenden: Depth")
    apply_pose = wf.node("ControlNetApplyAdvanced", (1280, 860), (320, 190), [1, 0, 1], title="ControlNet anwenden: Pose")
    latent = wf.node("EmptyLatentImage", (1280, 1100), (320, 110), [768, 432, 1], title="Leeres Bild in der Größe der Szene")
    sampler = wf.node("KSampler", (1700, 60), (320, 270), [42, "fixed", 20, 7, "euler", "normal", 1])
    decode = wf.node("VAEDecode", (1700, 400), (210, 50))
    save = wf.node("SaveImage", (1700, 520), (420, 420), ["PrevisStudio/controlnet"])
    wf.node(
        "MarkdownNote",
        (40, -330),
        (800, 300),
        [
            "## Previs Bridge – ControlNet (Depth + Pose, SD 1.5)\n\n"
            "Die Tiefenbilder und Pose-Bilder des Editors steuern die Bildkomposition. Bildgröße und Zahl der Bilder kommen ebenfalls aus dem Editor "
            "(`width`, `height`, `frame_count`).\n\n"
            + HINWEIS_VERBINDUNG
            + "\n\n**Im Editor senden:** Depth (Nah = hell, das ist die Vorgabe) und Pose, am besten ein Einzelbild oder wenige Frames – jedes Frame wird ein eigenes Bild.\n\n"
            "**Modelle** (in den drei Lade-Nodes die eigenen Dateien wählen): ein SD-1.5-Checkpoint in `models/checkpoints`, dazu ein Depth- und ein "
            "OpenPose-ControlNet für SD 1.5 in `models/controlnet`. Für andere Modellfamilien die passenden ControlNets wählen; die Verbindungen bleiben gleich.\n\n"
            "Weitere Referenzen lassen sich genauso anschließen: `canny`, `lineart` oder `normal` an ein weiteres »Apply ControlNet«."
        ],
    )
    wf.link(checkpoint, "CLIP", positive, "clip")
    wf.link(checkpoint, "CLIP", negative, "clip")
    wf.link(positive, "CONDITIONING", apply_depth, "positive")
    wf.link(negative, "CONDITIONING", apply_depth, "negative")
    wf.link(net_depth, "CONTROL_NET", apply_depth, "control_net")
    wf.link(bridge, "depth", apply_depth, "image")
    wf.link(apply_depth, "positive", apply_pose, "positive")
    wf.link(apply_depth, "negative", apply_pose, "negative")
    wf.link(net_pose, "CONTROL_NET", apply_pose, "control_net")
    wf.link(bridge, "pose", apply_pose, "image")
    wf.link(bridge, "width", latent, "width")
    wf.link(bridge, "height", latent, "height")
    wf.link(bridge, "frame_count", latent, "batch_size")
    wf.link(checkpoint, "MODEL", sampler, "model")
    wf.link(apply_pose, "positive", sampler, "positive")
    wf.link(apply_pose, "negative", sampler, "negative")
    wf.link(latent, "LATENT", sampler, "latent_image")
    wf.link(sampler, "LATENT", decode, "samples")
    wf.link(checkpoint, "VAE", decode, "vae")
    wf.link(decode, "IMAGE", save, "images")
    wf.group("Referenzen aus Previs Studio steuern das Bild", (30, 570, 1580, 760))
    return wf.build()


WAN = "https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/"


def wan_vace() -> dict:
    # Oben der Weg der Modelle zum Sampler, darunter die Gruppe mit der Bridge (links) und der Node, die ihre Bilder
    # als Steuervideo abnimmt (rechts); dazwischen bleibt Platz für die Verbindungen.
    wf = Workflow()
    unet = wf.node(
        "UNETLoader",
        (40, 60),
        (340, 90),
        ["wan2.1_vace_1.3B_fp16.safetensors", "default"],
        models=[{"name": "wan2.1_vace_1.3B_fp16.safetensors", "url": WAN + "diffusion_models/wan2.1_vace_1.3B_fp16.safetensors", "directory": "diffusion_models"}],
    )
    clip = wf.node(
        "CLIPLoader",
        (40, 200),
        (340, 110),
        ["umt5_xxl_fp8_e4m3fn_scaled.safetensors", "wan", "default"],
        models=[{"name": "umt5_xxl_fp8_e4m3fn_scaled.safetensors", "url": WAN + "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", "directory": "text_encoders"}],
    )
    vae = wf.node(
        "VAELoader",
        (40, 480),
        (340, 60),
        ["wan_2.1_vae.safetensors"],
        models=[{"name": "wan_2.1_vae.safetensors", "url": WAN + "vae/wan_2.1_vae.safetensors", "directory": "vae"}],
    )
    bridge = wf.node(BRIDGE, (40, 650), (340, 430), ["standard", "aktuell", "", ""])
    shift = wf.node("ModelSamplingSD3", (440, 60), (240, 60), [8])
    positive = wf.node("CLIPTextEncode", (440, 180), (400, 110), ["a dancer moves across a theatre stage, cinematic lighting, detailed"], title="Prompt", color=GRUEN)
    negative = wf.node("CLIPTextEncode", (440, 340), (400, 90), ["blurry, static, low quality, deformed, text, watermark"], title="Negativer Prompt", color=ROT)
    vace = wf.node("WanVaceToVideo", (900, 630), (320, 260), [832, 480, 81, 1, 1], title="Steuervideo aus Previs Studio")
    sampler = wf.node("KSampler", (1320, 60), (320, 270), [42, "fixed", 20, 6, "uni_pc", "simple", 1])
    trim = wf.node("TrimVideoLatent", (1320, 400), (280, 60), [0])
    decode = wf.node("VAEDecode", (1320, 530), (210, 50))
    video = wf.node("CreateVideo", (1320, 900), (270, 180), [16])
    save = wf.node("SaveVideo", (1740, 60), (520, 420), ["video/PrevisStudio_VACE", "auto", "auto"])
    wf.node(
        "MarkdownNote",
        (40, -370),
        (800, 330),
        [
            "## Previs Bridge – Video mit Wan 2.1 VACE\n\n"
            "Die Pose-Bilder des Editors laufen als Steuervideo (`control_video`) in das Videomodell. Bildgröße, Länge und Bildrate kommen aus dem Editor "
            "(`width`, `height`, `frame_count`, `fps`).\n\n"
            + HINWEIS_VERBINDUNG
            + "\n\n**Im Editor senden:** Pose als Bildsequenz. Wan erwartet eine Länge von 4·n + 1 Frames (zum Beispiel 49 oder 81) und durch 16 teilbare "
            "Bildgrößen; das Modell mit 1,3 Mrd. Parametern ist für 832×480 gedacht.\n\n"
            "**Andere Steuerbilder:** Statt `pose` lässt sich `depth`, `lineart` oder `canny` an `control_video` anschließen. Eine Maske aus dem Editor "
            "passt an `control_masks`, ein Einzelbild an `reference_image`.\n\n"
            "**Modelle:** `wan2.1_vace_1.3B_fp16.safetensors` in `models/diffusion_models`, `umt5_xxl_fp8_e4m3fn_scaled.safetensors` in `models/text_encoders`, "
            "`wan_2.1_vae.safetensors` in `models/vae`."
        ],
    )
    wf.link(unet, "MODEL", shift, "model")
    wf.link(clip, "CLIP", positive, "clip")
    wf.link(clip, "CLIP", negative, "clip")
    wf.link(positive, "CONDITIONING", vace, "positive")
    wf.link(negative, "CONDITIONING", vace, "negative")
    wf.link(vae, "VAE", vace, "vae")
    wf.link(bridge, "pose", vace, "control_video")
    wf.link(bridge, "width", vace, "width")
    wf.link(bridge, "height", vace, "height")
    wf.link(bridge, "frame_count", vace, "length")
    wf.link(shift, "MODEL", sampler, "model")
    wf.link(vace, "positive", sampler, "positive")
    wf.link(vace, "negative", sampler, "negative")
    wf.link(vace, "latent", sampler, "latent_image")
    wf.link(sampler, "LATENT", trim, "samples")
    wf.link(vace, "trim_latent", trim, "trim_amount")
    wf.link(trim, "LATENT", decode, "samples")
    wf.link(vae, "VAE", decode, "vae")
    wf.link(decode, "IMAGE", video, "images")
    wf.link(bridge, "fps", video, "fps")
    wf.link(video, "VIDEO", save, "video")
    wf.group("Referenzen aus Previs Studio steuern das Video", (30, 560, 1200, 540))
    return wf.build()


WORKFLOWS = {
    "previs_bridge_vorschau.json": vorschau,
    "previs_bridge_controlnet_sd15.json": controlnet,
    "previs_bridge_video_wan_vace.json": wan_vace,
}


def render(build) -> str:
    return json.dumps(build(), ensure_ascii=False, indent=2) + "\n"


def main() -> int:
    check = "--pruefen" in sys.argv[1:]
    differences = 0
    os.makedirs(TARGET, exist_ok=True)
    for name, build in WORKFLOWS.items():
        path = os.path.join(TARGET, name)
        text = render(build)
        if check:
            try:
                with open(path, "r", encoding="utf-8") as handle:
                    same = handle.read() == text
            except OSError:
                same = False
            if not same:
                differences += 1
                print("weicht ab:", name)
        else:
            with open(path, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(text)
            print("geschrieben:", path)
    return 1 if differences else 0


if __name__ == "__main__":
    sys.exit(main())
