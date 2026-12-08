"""Tests für das Custom-Node-Paket »Previs Bridge« – ohne ComfyUI.

    python -m unittest discover -s comfyui/tests -v

Gebraucht werden NumPy und Pillow (beides bringt ComfyUI mit). Ist PyTorch installiert,
liefern die Prüfungen der Node echte Tensoren; sonst steht ein Ersatz bereit. Ohne aiohttp
entfallen die Prüfungen über den ComfyUI-Port.

Das Paket läuft dabei in einem Ersatz-Wirt (mini_comfy.py), der die von ComfyUI
verwendeten Schnittstellen nachbildet.
"""

from __future__ import annotations

import gc
import http.client
import io
import json
import os
import shutil
import socket
import sys
import tempfile
import threading
import time
import unittest

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import beispielworkflows  # noqa: E402
import mini_comfy  # noqa: E402

PACKAGE = os.path.join(os.path.dirname(HERE), "previs_bridge")
PREFIX = "/previs_bridge/v1"
W, H = 12, 8


# --------------------------------------------------------------------- Hilfen


def png(array) -> bytes:
    buffer = io.BytesIO()
    Image.fromarray(array).save(buffer, "PNG")
    return buffer.getvalue()


def pixels(pass_id: str, frame: int, seed: int = 0, width: int = W, height: int = H):
    """Bildinhalt, der Durchlauf, Frame und Stand eindeutig erkennen lässt."""
    y, x = np.mgrid[0:height, 0:width]
    if pass_id == "depth":
        return ((x * 997 + y * 131 + frame * 4099 + seed * 7919) % 65536).astype(np.uint16)
    if pass_id in ("mask", "contour", "lineart", "canny"):
        return (((x + y + frame + seed + len(pass_id)) % 3 == 0) * 255).astype(np.uint8)
    salt = sum(ord(ch) for ch in pass_id)
    return np.stack([(x * 7 + frame * 31 + seed * 3 + salt) % 256, (y * 11 + frame + salt) % 256, np.full_like(x, (frame * 50 + seed * 17) % 256)], axis=-1).astype(np.uint8)


def expected(pass_id: str, frames: list, seed: int = 0, width: int = W, height: int = H):
    """Was die Node aus den Bildern von `pixels` machen muss."""
    data = np.stack([pixels(pass_id, frame, seed, width, height) for frame in frames]).astype(np.float32)
    data = data / np.float32(65535.0 if pass_id == "depth" else 255.0)
    if pass_id == "mask":
        return data
    return data if data.ndim == 4 else np.repeat(data[..., None], 3, axis=-1)


FOLDERS = {"rgb": "rgb", "depth": "depth", "pose": "pose", "normal": "normal", "objectId": "object_id", "contour": "contour", "lineart": "lineart", "canny": "canny"}


def make_set(frames=(0, 1, 2), passes=("rgb", "depth", "pose"), masks=(), seed=0, fps=24, views=None, width=W, height=H, project="Testprojekt"):
    """Dateien und Manifest eines Stands, wie der Editor sie sendet."""
    frames = list(frames)
    views = views or [("", "c1", "Kamera 1")]
    files = {}
    manifest_views = []
    for index, (folder, camera_id, camera_name) in enumerate(views):
        entries = []
        for pass_id in passes:
            entries.append(dict({"id": pass_id, "folder": FOLDERS[pass_id]}, **({"bitDepth": 16} if pass_id == "depth" else {})))
        for layer in masks:
            entries.append({"id": "mask", "folder": "mask_" + layer.lower(), "layer": layer})
        for entry in entries:
            for frame in frames:
                # Jede Kamera und jede Maskenebene bekommt eigenen Inhalt.
                salt = seed + index * 100 + (len(entry.get("layer", "")) * 10 if entry["id"] == "mask" else 0)
                path = (folder + "/" if folder else "") + entry["folder"] + "/frame_%06d.png" % frame
                files[path] = png(pixels(entry["id"], frame, salt, width, height))
        manifest_views.append({"camera": {"id": camera_id, "name": camera_name}, "folder": folder, "passes": entries})
    manifest = {"format": "previs-bridge-set", "version": 1, "project": project, "editor": "test", "fps": fps, "width": width, "height": height, "frames": frames, "views": manifest_views}
    return files, manifest


def publish(store, channel, files, manifest):
    upload = store.begin(channel)
    for path, data in files.items():
        store.write_file(upload, path, io.BytesIO(data).read, len(data))
    return store.commit(upload, manifest)


def array_of(tensor):
    return tensor.numpy() if hasattr(tensor, "numpy") else np.asarray(tensor)


class Client:
    """Kleiner HTTP-Client mit voller Kontrolle über Kopfzeilen und Verbindung."""

    def __init__(self, port: int, headers=None, prefix: str = PREFIX):
        self.port = port
        self.headers = dict(headers or {})
        self.prefix = prefix

    def raw(self, method, path, body=None, headers=None, connection=None):
        own = connection is None
        connection = connection or http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        merged = dict(self.headers)
        merged.update(headers or {})
        try:
            connection.request(method, path, body=body, headers=merged)
            response = connection.getresponse()
            data = response.read()
            return response.status, dict((key.lower(), value) for key, value in response.getheaders()), data
        finally:
            if own:
                connection.close()

    def call(self, method, path, body=None, headers=None, connection=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode("utf-8")
            headers = dict({"Content-Type": "application/json"}, **(headers or {}))
        status, response_headers, data = self.raw(method, self.prefix + path, body, headers, connection)
        try:
            parsed = json.loads(data.decode("utf-8")) if data else {}
        except ValueError:
            parsed = {"_text": data.decode("utf-8", "replace")}
        return status, parsed, response_headers

    def send(self, channel, files, manifest, run=False, method="POST"):
        status, started, _ = self.call("POST", "/sets", {"channel": channel})
        assert status == 200, started
        for path, data in files.items():
            status, answer, _ = self.call(method, "/sets/%s/files/%s" % (started["id"], path), data, {"Content-Type": "image/png"})
            assert status == 200, answer
        return self.call("POST", "/sets/%s/commit" % started["id"], {"manifest": manifest, "run": run})


class HostCase(unittest.TestCase):
    """Basis: ein Ersatz-Wirt mit geladenem Paket je Testklasse."""

    HOOK = True
    ENV = {}

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="previs_bridge_test_")
        cls._env = {}
        env = dict({"PREVIS_BRIDGE_PORT": str(mini_comfy.free_port())}, **cls.ENV)
        for name in ("PREVIS_BRIDGE_ENABLED", "PREVIS_BRIDGE_HOST", "PREVIS_BRIDGE_PORT", "PREVIS_BRIDGE_TOKEN", "PREVIS_BRIDGE_ORIGINS", "PREVIS_BRIDGE_HOSTS", "PREVIS_BRIDGE_KEEP"):
            cls._env[name] = os.environ.get(name)
            if name in env:
                os.environ[name] = env[name]
            else:
                os.environ.pop(name, None)
        cls.host = mini_comfy.MiniHost(os.path.join(cls.tmp, "input"), hook=cls.HOOK)
        cls.host.install()
        cls.package = cls.host.load_package(PACKAGE)
        cls.runtime = cls.host.module("bridge.runtime").active()
        cls.store = cls.runtime.store
        cls.store_module = cls.host.module("bridge.store")
        cls.node_module = cls.host.module("bridge.node")
        cls.BridgeError = cls.store_module.BridgeError

    @classmethod
    def tearDownClass(cls):
        cls.host.uninstall()
        for name, value in cls._env.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self):
        self.host.server.events.clear()
        self.host.interrupted = False

    def new_store(self, **options):
        return self.store_module.Store(tempfile.mkdtemp(prefix="ablage_", dir=self.tmp), **options)

    def port(self) -> int:
        return self.runtime.listener.port

    def bridge_prompt(self, outputs, kanal="standard", stand="aktuell", maske="", kamera="", node="1", sink="9"):
        names = self.node_module.RETURN_NAMES
        return {
            node: {"class_type": "PrevisBridge", "inputs": {"kanal": kanal, "stand": stand, "maske": maske, "kamera": kamera}},
            sink: {"class_type": "MiniSink", "inputs": {"wert%d" % (index + 1): [node, names.index(name)] for index, name in enumerate(outputs)}},
        }

    def load(self, outputs, **options):
        result = self.host.run(self.bridge_prompt(outputs, **options))["9"]
        return {name: result.get("wert%d" % (index + 1)) for index, name in enumerate(outputs)}

    def loads(self) -> int:
        return len(self.host.events("previs_bridge.geladen"))


# --------------------------------------------------------------------- Ablage


class StoreTest(HostCase):
    def test_kanalnamen_wie_im_editor(self):
        with open(os.path.join(HERE, "kanalnamen.json"), "r", encoding="utf-8") as handle:
            cases = json.load(handle)["faelle"]
        for name, slug in cases:
            self.assertEqual(self.store_module.channel_slug(name), slug, name)
            self.assertRegex(slug, self.store_module.CHANNEL_RE)
        self.assertEqual(self.store_module.channel_slug(None), "standard")
        self.assertEqual(self.store_module.channel_slug(12), "12")

    def test_veroeffentlichen_in_einem_zug(self):
        store = self.new_store()
        files, manifest = make_set(masks=("Figuren",))
        self.assertIsNone(store.current("standard"))
        self.assertEqual(store.channels(), [])
        upload = store.begin("standard")
        for path, data in list(files.items())[:-1]:
            store.write_file(upload, path, io.BytesIO(data).read, len(data))
        # Solange nicht abgeschlossen ist, sieht ein Leser nichts.
        self.assertIsNone(store.current("standard"))
        self.assertEqual(store.revisions("standard"), [])
        with self.assertRaises(self.BridgeError) as caught:
            store.commit(upload, manifest)
        self.assertEqual((caught.exception.status, caught.exception.code), (409, "unvollstaendig"))
        self.assertIn("1 Bilddateien fehlen", caught.exception.message)
        path, data = list(files.items())[-1]
        store.write_file(upload, path, io.BytesIO(data).read, len(data))
        summary = store.commit(upload, manifest)
        self.assertEqual(summary["revision"], "000001")
        self.assertEqual(summary["frames"], 3)
        self.assertEqual(summary["passes"], ["rgb", "depth", "pose", "mask:Figuren"])
        self.assertEqual(summary["files"], len(files))
        self.assertEqual(summary["bytes"], sum(len(data) for data in files.values()))
        self.assertEqual(store.current("standard"), "000001")
        self.assertEqual(store.channels(), ["standard"])
        directory = store.revision_dir("standard", "000001")
        for path, data in files.items():
            with open(os.path.join(directory, *path.split("/")), "rb") as handle:
                self.assertEqual(handle.read(), data)
        stored = store.manifest("standard", "000001")
        self.assertEqual(stored["frames"], [0, 1, 2])
        self.assertEqual(stored["revision"], "000001")
        self.assertEqual(os.listdir(os.path.join(store.root, ".staging")), [])
        self.assertEqual(store.uploads(), 0)
        # Keine halben Dateien im veröffentlichten Stand.
        leftovers = [name for _, _, names in os.walk(directory) for name in names if name.endswith(".part")]
        self.assertEqual(leftovers, [])

    def test_staende_zaehlen_weiter_und_alte_verschwinden(self):
        store = self.new_store(keep_revisions=2)
        for seed in range(4):
            summary = publish(store, "szene", *make_set(seed=seed, passes=("rgb",)))
        self.assertEqual(summary["revision"], "000004")
        self.assertEqual(store.revisions("szene"), ["000003", "000004"])
        self.assertEqual(store.current("szene"), "000004")
        # Die Nummern werden nicht neu vergeben, auch wenn alte Stände gelöscht sind.
        self.assertEqual(publish(store, "szene", *make_set(seed=9, passes=("rgb",)))["revision"], "000005")
        with self.assertRaises(self.BridgeError) as caught:
            store.manifest("szene", "000001")
        self.assertEqual(caught.exception.code, "stand_fehlt")

    def test_festgelegte_staende_bleiben(self):
        store = self.new_store(keep_revisions=1)
        publish(store, "a", *make_set(seed=1, passes=("rgb",)))
        store.pin("a", "000001")
        publish(store, "a", *make_set(seed=2, passes=("rgb",)))
        publish(store, "a", *make_set(seed=3, passes=("rgb",)))
        self.assertEqual(store.revisions("a"), ["000001", "000003"])
        # Auch ein Workflow in der Warteschlange hält seinen Stand fest.
        store.in_use = lambda: [("a", "000003"), ("anderer", "000001")]
        publish(store, "a", *make_set(seed=4, passes=("rgb",)))
        publish(store, "a", *make_set(seed=5, passes=("rgb",)))
        self.assertEqual(store.revisions("a"), ["000001", "000003", "000005"])
        # Läuft die Vormerkung ab und ist die Warteschlange leer, räumt der nächste Stand auf.
        store.in_use = None
        store.pin_seconds = 0
        time.sleep(0.01)
        publish(store, "a", *make_set(seed=6, passes=("rgb",)))
        self.assertEqual(store.revisions("a"), ["000006"])
        # Ein Fehler beim Blick in die Warteschlange darf das Senden nicht stören.
        store.in_use = lambda: 1 / 0
        self.assertEqual(publish(store, "a", *make_set(seed=7, passes=("rgb",)))["revision"], "000007")

    def test_pfade_und_dateien_werden_geprueft(self):
        store = self.new_store()
        upload = store.begin("standard")
        good = png(pixels("rgb", 0))
        for path in (
            "../frame_000000.png",
            "/etc/frame_000000.png",
            "rgb/../../frame_000000.png",
            "rgb\\frame_000000.png",
            "rgb/frame_000000.exe",
            "rgb/frame_000000.png.exe",
            "a/b/c/d/frame_000000.png",
            "RGB/frame_000000.png",
            "rgb/.versteckt.png",
            "con/frame_000000.png",
            "rgb/nul.png",
            "manifest.json",
            "rgb/",
            "",
            "rgb/fr ame.png",
        ):
            with self.assertRaises(self.BridgeError, msg=path) as caught:
                store.write_file(upload, path, io.BytesIO(good).read, len(good))
            self.assertEqual(caught.exception.code, "pfad", path)
        with self.assertRaises(self.BridgeError) as caught:
            store.write_file(upload, "rgb/frame_000000.png", io.BytesIO(b"kein Bild").read, 9)
        self.assertEqual(caught.exception.code, "kein_png")
        with self.assertRaises(self.BridgeError) as caught:
            store.write_file(upload, "rgb/frame_000000.png", io.BytesIO(good[:20]).read, len(good))
        self.assertEqual(caught.exception.code, "abgebrochen")
        with self.assertRaises(self.BridgeError) as caught:
            store.write_file(upload, "rgb/frame_000000.png", io.BytesIO(good).read, -1)
        self.assertEqual(caught.exception.status, 411)
        # Erlaubt sind Bilder, JSON und Text in bis zu drei Ordnerebenen.
        store.write_file(upload, "kamera_2/rgb/frame_000000.png", io.BytesIO(good).read, len(good))
        store.write_file(upload, "pose_keypoints/frame_000000.json", io.BytesIO(b"{}").read, 2)
        store.write_file(upload, "LIESMICH.txt", io.BytesIO(b"x").read, 1)
        staging = os.path.join(store.root, ".staging", upload)
        self.assertEqual(sorted(os.listdir(staging)), ["LIESMICH.txt", "kamera_2", "pose_keypoints", "rgb"])
        self.assertEqual(os.listdir(os.path.join(staging, "rgb")), [])  # von den abgelehnten Dateien bleibt nichts liegen
        store.abort(upload)
        self.assertEqual(os.listdir(os.path.join(store.root, ".staging")), [])
        with self.assertRaises(self.BridgeError) as caught:
            store.write_file(upload, "rgb/frame_000000.png", io.BytesIO(good).read, len(good))
        self.assertEqual(caught.exception.code, "uebertragung")
        for bad in ("../x", "Standard", "", "a" * 41, "con/x"):
            with self.assertRaises(self.BridgeError, msg=bad):
                store.begin(bad)

    def test_grenzen(self):
        good = png(pixels("rgb", 0))
        store = self.new_store(max_file_bytes=len(good) - 1)
        upload = store.begin("standard")
        with self.assertRaises(self.BridgeError) as caught:
            store.write_file(upload, "rgb/frame_000000.png", io.BytesIO(good).read, len(good))
        self.assertEqual((caught.exception.status, caught.exception.code), (413, "zu_gross"))
        store = self.new_store(max_set_bytes=len(good) * 2 + 1)
        upload = store.begin("standard")
        store.write_file(upload, "rgb/frame_000000.png", io.BytesIO(good).read, len(good))
        store.write_file(upload, "rgb/frame_000001.png", io.BytesIO(good).read, len(good))
        # Dieselbe Datei erneut zu senden zählt nicht doppelt.
        store.write_file(upload, "rgb/frame_000001.png", io.BytesIO(good).read, len(good))
        with self.assertRaises(self.BridgeError) as caught:
            store.write_file(upload, "rgb/frame_000002.png", io.BytesIO(good).read, len(good))
        self.assertEqual(caught.exception.code, "zu_gross")
        store = self.new_store(max_files=2)
        upload = store.begin("standard")
        for index in range(2):
            store.write_file(upload, "rgb/frame_%06d.png" % index, io.BytesIO(good).read, len(good))
        with self.assertRaises(self.BridgeError) as caught:
            store.write_file(upload, "rgb/frame_000002.png", io.BytesIO(good).read, len(good))
        self.assertEqual(caught.exception.code, "zu_viele")

    def test_manifest_wird_geprueft(self):
        normalize = self.store_module.normalize_manifest
        _, manifest = make_set()
        self.assertEqual(normalize(manifest)["frames"], [0, 1, 2])

        def broken(change):
            data = json.loads(json.dumps(manifest))
            change(data)
            with self.assertRaises(self.BridgeError) as caught:
                normalize(data)
            return caught.exception

        self.assertEqual(broken(lambda m: m.update(format="anders")).code, "manifest")
        error = broken(lambda m: m.update(version=2))
        self.assertEqual(error.code, "version")
        self.assertIn("auf denselben Stand bringen", error.message)
        for change in (
            lambda m: m.update(fps=0),
            lambda m: m.update(fps="24"),
            lambda m: m.update(width=0),
            lambda m: m.update(height=1.5),
            lambda m: m.update(frames=[]),
            lambda m: m.update(frames=[2, 1]),
            lambda m: m.update(frames=[1, 1]),
            lambda m: m.update(frames=[-1]),
            lambda m: m.update(frames=[True]),
            lambda m: m.update(views=[]),
            lambda m: m["views"][0].update(folder="../x"),
            lambda m: m["views"][0].update(passes=[]),
            lambda m: m["views"][0]["passes"][0].update(id="unbekannt"),
            lambda m: m["views"][0]["passes"][0].update(folder="a/b"),
            lambda m: m["views"][0]["passes"][1].update(folder="rgb"),
            lambda m: m["views"].append(json.loads(json.dumps(m["views"][0]))),
        ):
            self.assertEqual(broken(change).code, "manifest")
        self.assertEqual(normalize(None if False else manifest)["views"][0]["camera"]["name"], "Kamera 1")
        with self.assertRaises(self.BridgeError):
            normalize(None)
        # Mehrere Kameras brauchen je einen eigenen Ordner.
        _, two = make_set(views=[("kamera_1", "c1", "Totale"), ("kamera_2", "c2", "Nah")])
        self.assertEqual([view["folder"] for view in normalize(two)["views"]], ["kamera_1", "kamera_2"])
        self.assertEqual(len(self.store_module.expected_images(normalize(two))), 2 * 3 * 3)

    def test_abschluss_wartet_auf_laufende_dateien(self):
        store = self.new_store()
        files, manifest = make_set(passes=("rgb",), frames=(0,))
        upload = store.begin("standard")
        data = files["rgb/frame_000000.png"]
        gate = threading.Event()
        started = threading.Event()

        def slow_read(count):
            # Die Datei kommt in zwei Teilen; der zweite erst, wenn der Abschluss schon wartet.
            if not started.is_set():
                started.set()
                return data[:10]
            gate.wait(5)
            position = slow_read.position
            slow_read.position += count
            return data[position : position + count]

        slow_read.position = 10
        writer = threading.Thread(target=store.write_file, args=(upload, "rgb/frame_000000.png", slow_read, len(data)))
        writer.start()
        started.wait(5)
        result = {}
        committer = threading.Thread(target=lambda: result.update(summary=store.commit(upload, manifest)))
        committer.start()
        time.sleep(0.15)
        self.assertNotIn("summary", result)  # der Abschluss wartet
        self.assertIsNone(store.current("standard"))
        gate.set()
        writer.join(5)
        committer.join(5)
        self.assertEqual(result["summary"]["revision"], "000001")
        with open(os.path.join(store.revision_dir("standard", "000001"), "rgb", "frame_000000.png"), "rb") as handle:
            self.assertEqual(handle.read(), data)

    def test_liegengebliebenes_wird_aufgeraeumt(self):
        store = self.new_store()
        upload = store.begin("standard")
        stale = os.path.join(store.root, ".staging", "0" * 32)
        os.makedirs(stale)
        old = time.time() - 7 * 3600
        os.utime(stale, (old, old))
        fresh = os.path.join(store.root, ".staging", "1" * 32)
        os.makedirs(fresh)
        store.cleanup_staging()
        self.assertEqual(sorted(os.listdir(os.path.join(store.root, ".staging"))), sorted([upload, "1" * 32]))
        # Eine Übertragung, die sechs Stunden ruht, gilt als abgebrochen.
        store._uploads[upload].touched = old
        store.cleanup_staging()
        self.assertEqual(store.uploads(), 0)

    def test_beschaedigter_zeiger_ist_kein_hindernis(self):
        store = self.new_store()
        publish(store, "standard", *make_set(passes=("rgb",)))
        publish(store, "standard", *make_set(passes=("rgb",), seed=1))
        with open(os.path.join(store.root, "standard", "aktuell.json"), "w", encoding="utf-8") as handle:
            handle.write("{kaputt")
        self.assertEqual(store.current("standard"), "000002")
        self.assertEqual(store.describe("standard")["revision"], "000002")


# ---------------------------------------------------------- Zugang und Protokoll


class ProtocolTest(HostCase):
    ENV = {"PREVIS_BRIDGE_ORIGINS": "https://previs.example.org", "PREVIS_BRIDGE_HOSTS": "studio.local"}

    def test_status_und_vollstaendige_uebertragung(self):
        client = Client(self.port())
        status, data, headers = client.call("GET", "/status")
        self.assertEqual(status, 200)
        self.assertEqual(data["bridge"], {"name": "previs-bridge", "version": self.package.__version__, "protocol": 1})
        self.assertEqual(data["listening"], "http://127.0.0.1:%d" % self.port())
        self.assertFalse(data["tokenRequired"])
        self.assertTrue(data["comfyui"]["running"])
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        self.assertEqual(headers["cache-control"], "no-store")
        files, manifest = make_set(masks=("Figuren",), fps=25)
        status, data, _ = client.send("Protokoll Test", files, manifest, run=True)
        self.assertEqual(status, 200, data)
        self.assertEqual((data["channel"], data["revision"], data["runRequested"]), ("protokoll_test", "000001", True))
        self.assertEqual(data["set"]["fps"], 25.0)
        event = self.host.events("previs_bridge.stand")[-1]
        self.assertEqual((event["name"], event["revision"], event["run"], event["frames"]), ("protokoll_test", "000001", True, 3))
        status, data, _ = client.call("GET", "/status")
        channel = [entry for entry in data["channels"] if entry["name"] == "protokoll_test"][0]
        self.assertEqual((channel["revision"], channel["width"], channel["height"], channel["firstFrame"], channel["lastFrame"]), ("000001", W, H, 0, 2))
        # PUT geht ebenso wie POST.
        status, data, _ = client.send("protokoll_test", files, manifest, method="PUT")
        self.assertEqual((status, data["revision"]), (200, "000002"))

    def test_fehler_sind_json_mit_kennung(self):
        client = Client(self.port())
        status, data, _ = client.call("GET", "/gibt_es_nicht")
        self.assertEqual((status, data["ok"], data["error"]["code"]), (404, False, "unbekannt"))
        status, data, _ = client.call("DELETE", "/status")
        self.assertEqual((status, data["error"]["code"]), (405, "methode"))
        status, data, _ = client.call("POST", "/sets", b"{kein json", {"Content-Type": "application/json"})
        self.assertEqual((status, data["error"]["code"]), (400, "json"))
        status, data, _ = client.call("POST", "/sets/%s/commit" % ("0" * 32), {"manifest": {}})
        self.assertEqual((status, data["error"]["code"]), (404, "uebertragung"))
        status, started, _ = client.call("POST", "/sets", {"channel": "x"})
        status, data, _ = client.call("POST", "/sets/%s/commit" % started["id"], {"manifest": {"format": "previs-bridge-set", "version": 99}})
        self.assertEqual((status, data["error"]["code"]), (400, "version"))
        status, data, _ = client.call("DELETE", "/sets/%s" % started["id"])
        self.assertEqual((status, data), (200, {"ok": True}))
        status, data, _ = Client(self.port(), prefix="").call("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn("Previs Bridge läuft", data["hinweis"])

    def test_herkunft(self):
        port = self.port()
        for origin in ("http://localhost:5173", "http://127.0.0.1:4173", "http://[::1]:5173", "https://previs.example.org", "https://PREVIS.example.org/"):
            status, data, headers = Client(port, {"Origin": origin}).call("GET", "/status")
            self.assertEqual(status, 200, origin)
            self.assertEqual(headers["access-control-allow-origin"], origin)
            self.assertEqual(headers["vary"], "Origin")
        for origin in ("https://boese.example", "http://192.168.1.20:5173", "null", "file://", "http://localhost.boese.example"):
            status, data, headers = Client(port, {"Origin": origin}).call("GET", "/status")
            self.assertEqual((status, data["error"]["code"]), (403, "origin"), origin)
            self.assertIn("allowed_origins", data["error"]["message"])
            # Auch die Ablehnung trägt die Kopfzeilen, damit der Editor den Grund anzeigen kann.
            self.assertEqual(headers["access-control-allow-origin"], origin)
            status, data, _ = Client(port, {"Origin": origin}).call("POST", "/sets", {"channel": "x"})
            self.assertEqual(status, 403)
        self.assertNotIn("access-control-allow-origin", Client(port).call("GET", "/status")[2])

    def test_rechnername(self):
        port = self.port()
        for name in ("127.0.0.1:%d" % port, "localhost:%d" % port, "[::1]:%d" % port, "192.168.1.5:%d" % port, "studio.local:%d" % port, "STUDIO.local"):
            self.assertEqual(Client(port, {"Host": name}).call("GET", "/status")[0], 200, name)
        # DNS-Rebinding: Eine fremde Seite, deren Name auf diesen Rechner zeigt, bekommt keine Antwort.
        for name in ("boese.example:%d" % port, "boese.example", "127.0.0.1.boese.example"):
            status, data, _ = Client(port, {"Host": name}).call("GET", "/status")
            self.assertEqual((status, data["error"]["code"]), (403, "host"), name)
            self.assertIn("allowed_hosts", data["error"]["message"])

    def test_vorabfrage_des_browsers(self):
        client = Client(self.port(), {"Origin": "http://localhost:5173"})
        status, headers, data = client.raw("OPTIONS", PREFIX + "/sets/x/files/rgb/frame_000000.png", headers={"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type"})
        self.assertEqual((status, data), (204, b""))
        self.assertEqual(headers["access-control-allow-origin"], "http://localhost:5173")
        for method in ("GET", "POST", "PUT", "DELETE"):
            self.assertIn(method, headers["access-control-allow-methods"])
        self.assertIn("Authorization", headers["access-control-allow-headers"])
        self.assertIn("Content-Type", headers["access-control-allow-headers"])
        self.assertNotIn("access-control-allow-private-network", headers)
        # Chrome fragt bei Seiten aus dem Netz zusätzlich nach dem Zugriff auf diesen Rechner.
        status, headers, _ = Client(self.port(), {"Origin": "https://previs.example.org"}).raw("OPTIONS", PREFIX + "/status", headers={"Access-Control-Request-Private-Network": "true"})
        self.assertEqual(headers["access-control-allow-private-network"], "true")

    def test_verbindung_bleibt_nach_ablehnung_nutzbar(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.port(), timeout=20)
        client = Client(self.port())
        try:
            body = b"\x89PNG\r\n\x1a\n" + b"x" * (3 * 1024 * 1024)
            # Abgelehnt, bevor der Rumpf gelesen ist – die Antwort muss trotzdem ankommen.
            status, data, headers = client.call("POST", "/sets/%s/files/rgb/frame_000000.png" % ("f" * 32), body, {"Content-Type": "image/png"}, connection)
            self.assertEqual((status, data["error"]["code"]), (404, "uebertragung"))
            self.assertNotEqual(headers.get("connection", "").lower(), "close")
            for _ in range(3):
                self.assertEqual(client.call("GET", "/status", connection=connection)[0], 200)
        finally:
            connection.close()

    def test_viele_dateien_zugleich(self):
        client = Client(self.port())
        frames = list(range(24))
        files, manifest = make_set(frames=frames, passes=("rgb", "depth"))
        status, started, _ = client.call("POST", "/sets", {"channel": "parallel"})
        errors = []

        def worker(items):
            for path, data in items:
                status, answer, _ = client.call("POST", "/sets/%s/files/%s" % (started["id"], path), data, {"Content-Type": "image/png"})
                if status != 200:
                    errors.append(answer)

        items = list(files.items())
        threads = [threading.Thread(target=worker, args=(items[index::6],)) for index in range(6)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertEqual(errors, [])
        status, data, _ = client.call("POST", "/sets/%s/commit" % started["id"], {"manifest": manifest})
        self.assertEqual((status, data["set"]["files"]), (200, len(files)))
        directory = self.store.revision_dir("parallel", data["revision"])
        for path, content in files.items():
            with open(os.path.join(directory, *path.split("/")), "rb") as handle:
                self.assertEqual(handle.read(), content, path)


class TokenTest(HostCase):
    ENV = {"PREVIS_BRIDGE_TOKEN": "geheim-123"}

    def test_schluessel_auf_dem_eigenen_port(self):
        port = self.port()
        status, data, _ = Client(port).call("GET", "/status")
        self.assertEqual((status, data["error"]["code"]), (401, "token"))
        self.assertIn("verlangt einen Zugangsschlüssel", data["error"]["message"])
        status, data, _ = Client(port, {"Authorization": "Bearer falsch"}).call("GET", "/status")
        self.assertEqual((status, data["error"]["code"]), (401, "token"))
        self.assertIn("stimmt nicht", data["error"]["message"])
        status, data, _ = Client(port, {"Authorization": "Basic geheim-123"}).call("GET", "/status")
        self.assertEqual(status, 401)
        client = Client(port, {"Authorization": "Bearer geheim-123"})
        status, data, _ = client.call("GET", "/status")
        self.assertEqual((status, data["tokenRequired"]), (200, True))
        self.assertEqual(client.send("mit_schluessel", *make_set(passes=("rgb",)))[0], 200)
        # Die Vorabfrage des Browsers trägt nie einen Schlüssel und muss trotzdem beantwortet werden.
        status, headers, _ = Client(port, {"Origin": "http://localhost:5173"}).raw("OPTIONS", PREFIX + "/status")
        self.assertEqual(status, 204)

    def test_schluessel_auf_dem_comfyui_port(self):
        bridge = self.runtime.bridge
        request = self.host.module("bridge.protocol").Request
        # Über den Port von ComfyUI: Lesen ohne Schlüssel (für die Oberfläche), Schreiben nur mit.
        self.assertEqual(bridge.handle(request("GET", PREFIX + "/status", {}), True).status, 200)
        body = json.dumps({"channel": "x"}).encode()
        answer = bridge.handle(request("POST", PREFIX + "/sets", {}, io.BytesIO(body).read, len(body)), True)
        self.assertEqual((answer.status, answer.body["error"]["code"]), (401, "token"))
        answer = bridge.handle(request("GET", PREFIX + "/status", {"Authorization": "Bearer falsch"}), True)
        self.assertEqual(answer.status, 401)
        answer = bridge.handle(request("POST", "/api" + PREFIX + "/sets", {"Authorization": "Bearer geheim-123"}, io.BytesIO(body).read, len(body)), True)
        self.assertEqual(answer.status, 200)
        bridge.store.abort(answer.body["id"])


class ConfigTest(HostCase):
    def test_einstellungen(self):
        config = self.host.module("bridge.config")
        directory = tempfile.mkdtemp(dir=self.tmp)
        loaded = config.load(directory, {})
        self.assertEqual((loaded.enabled, loaded.host, loaded.port, loaded.token, loaded.keep_revisions), (True, "127.0.0.1", 8189, "", 3))
        self.assertEqual(loaded.notes, [])
        with open(os.path.join(PACKAGE, "config.beispiel.json"), "r", encoding="utf-8") as handle:
            example = json.load(handle)
        self.assertEqual(example, config.DEFAULTS)
        with open(os.path.join(directory, "config.json"), "w", encoding="utf-8") as handle:
            json.dump({"port": 9001, "token": " abc ", "allowed_origins": ["https://a.example/"], "keep_revisions": "viele", "max_file_mb": 0, "unbekannt": 1}, handle)
        loaded = config.load(directory, {})
        self.assertEqual((loaded.port, loaded.token, loaded.allowed_origins, loaded.keep_revisions), (9001, "abc", ["https://a.example"], 3))
        self.assertEqual(loaded.max_file_bytes, 256 * 1024 * 1024)
        self.assertEqual(len(loaded.notes), 2)
        # Umgebungsvariablen gehen vor.
        loaded = config.load(directory, {"PREVIS_BRIDGE_PORT": "9002", "PREVIS_BRIDGE_ORIGINS": "https://b.example, https://c.example", "PREVIS_BRIDGE_ENABLED": "nein"})
        self.assertEqual((loaded.port, loaded.allowed_origins, loaded.enabled), (9002, ["https://b.example", "https://c.example"], False))
        with open(os.path.join(directory, "config.json"), "w", encoding="utf-8") as handle:
            handle.write("{kaputt")
        loaded = config.load(directory, {})
        self.assertEqual(loaded.port, 8189)
        self.assertIn("nicht lesbar", loaded.notes[0])

    def test_aus_dem_netz_erreichbar_nur_mit_schluessel(self):
        config = self.host.module("bridge.config")
        directory = tempfile.mkdtemp(dir=self.tmp)
        loaded = config.load(directory, {"PREVIS_BRIDGE_HOST": "0.0.0.0"})
        self.assertTrue(loaded.token_generated)
        self.assertGreaterEqual(len(loaded.token), 20)
        self.assertIn(loaded.token, loaded.notes[-1])
        loaded = config.load(directory, {"PREVIS_BRIDGE_HOST": "0.0.0.0", "PREVIS_BRIDGE_TOKEN": "meiner"})
        self.assertEqual((loaded.token, loaded.token_generated), ("meiner", False))
        for host in ("127.0.0.1", "localhost", "::1"):
            self.assertEqual(config.load(directory, {"PREVIS_BRIDGE_HOST": host}).token, "")

    def test_belegter_port_wird_gemeldet(self):
        runtime = self.host.module("bridge.runtime")
        blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        previous = self.runtime
        try:
            started = runtime.start(PACKAGE, "9.9.9", root=tempfile.mkdtemp(dir=self.tmp), environ={"PREVIS_BRIDGE_PORT": str(blocker.getsockname()[1])}, attach=False)
            self.assertIsNone(started.listener)
            self.assertIsNone(started.bridge.listening)
            self.assertIn("lässt sich nicht öffnen", started.bridge.listen_error)
            self.assertTrue(any("anderer Port" in note for note in started.notes))
            self.assertIsNone(started.bridge.status()["listening"])
            # Abgeschaltet: kein eigener Port, kein Fehler.
            started = runtime.start(PACKAGE, "9.9.9", root=tempfile.mkdtemp(dir=self.tmp), environ={"PREVIS_BRIDGE_ENABLED": "0"}, attach=False)
            self.assertIsNone(started.listener)
            self.assertIsNone(started.bridge.listen_error)
        finally:
            blocker.close()
            runtime.stop()
            type(self).runtime = runtime.start(PACKAGE, self.package.__version__, environ=None)
            type(self).store = type(self).runtime.store
            self.assertIsNotNone(previous)


# ------------------------------------------------------------------------ Node


class NodeTest(HostCase):
    def test_beschreibung_der_node(self):
        node = self.package.NODE_CLASS_MAPPINGS["PrevisBridge"]
        self.assertEqual(list(self.package.NODE_CLASS_MAPPINGS), ["PrevisBridge"])
        self.assertEqual(self.package.NODE_DISPLAY_NAME_MAPPINGS, {"PrevisBridge": "Previs Bridge (Previs Studio)"})
        self.assertEqual(self.package.WEB_DIRECTORY, "./web")
        self.assertTrue(os.path.isfile(os.path.join(PACKAGE, "web", "previs_bridge.js")))
        types = node.INPUT_TYPES()
        self.assertEqual(list(types["required"]), ["kanal", "stand"])
        self.assertEqual(list(types["optional"]), ["maske", "kamera"])
        self.assertEqual(types["hidden"], {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"})
        for group in ("required", "optional"):
            for name, (kind, options) in types[group].items():
                self.assertEqual(kind, "STRING")
                self.assertIn("default", options)
                self.assertTrue(options["tooltip"])
        self.assertEqual(node.RETURN_NAMES, ("rgb", "depth", "pose", "mask", "normal", "object_id", "contour", "lineart", "canny", "fps", "frame_count", "width", "height", "info"))
        self.assertEqual(node.RETURN_TYPES, ("IMAGE", "IMAGE", "IMAGE", "MASK", "IMAGE", "IMAGE", "IMAGE", "IMAGE", "IMAGE", "FLOAT", "INT", "INT", "INT", "STRING"))
        self.assertEqual(len(node.OUTPUT_TOOLTIPS), len(node.RETURN_TYPES))
        self.assertTrue(callable(getattr(node(), node.FUNCTION)))
        self.assertEqual(node.CATEGORY, "Previs Studio")

    def test_bilder_in_reihenfolge_der_frames(self):
        frames = [3, 7, 12, 40]
        passes = ("rgb", "depth", "pose", "normal", "objectId", "contour", "lineart", "canny")
        files, manifest = make_set(frames=frames, passes=passes, masks=("Figuren",), fps=30, project="Tanz")
        publish(self.store, "reihenfolge", files, manifest)
        outputs = ("rgb", "depth", "pose", "mask", "normal", "object_id", "contour", "lineart", "canny", "fps", "frame_count", "width", "height", "info")
        loaded = self.load(outputs, kanal="Reihenfolge")
        for name, pass_id in zip(outputs[:9], ("rgb", "depth", "pose", "mask", "normal", "objectId", "contour", "lineart", "canny")):
            array = array_of(loaded[name])
            want = expected(pass_id, frames, len("Figuren") * 10 if pass_id == "mask" else 0)
            self.assertEqual(array.shape, (4, H, W) if name == "mask" else (4, H, W, 3), name)
            self.assertEqual(str(loaded[name].dtype), "torch.float32", name)
            self.assertTrue(np.array_equal(array, want), name)
            self.assertGreaterEqual(float(array.min()), 0.0)
            self.assertLessEqual(float(array.max()), 1.0)
        # 16-Bit-Tiefe bleibt exakt: Jeder Wert lässt sich auf die Zahl in der Datei zurückrechnen.
        depth = array_of(loaded["depth"])
        for index, frame in enumerate(frames):
            self.assertTrue(np.array_equal(np.rint(depth[index, :, :, 0].astype(np.float64) * 65535).astype(np.uint16), pixels("depth", frame)))
            self.assertTrue(np.array_equal(depth[index, :, :, 0], depth[index, :, :, 2]))
        self.assertGreater(len(np.unique(np.rint(depth * 65535))), 256)
        self.assertEqual((loaded["fps"], loaded["frame_count"], loaded["width"], loaded["height"]), (30.0, 4, W, H))
        self.assertIsInstance(loaded["fps"], float)
        self.assertIsInstance(loaded["frame_count"], int)
        for part in ("Projekt „Tanz“", "Kanal reihenfolge", "Stand 000001", "4 Frames (3–40)", "30 fps", "%d×%d" % (W, H), "mask „Figuren“"):
            self.assertIn(part, loaded["info"])
        event = self.host.events("previs_bridge.geladen")[-1]
        self.assertEqual((event["channel"], event["revision"], event["frames"], event["node"]), ("reihenfolge", "000001", 4, "1"))

    def test_transparenz_und_einzelbild(self):
        rgba = np.zeros((H, W, 4), np.uint8)
        rgba[..., 0] = 200
        rgba[..., 1] = 100
        rgba[..., 3] = 128
        files = {"rgb/frame_000005.png": png(rgba)}
        _, manifest = make_set(frames=(5,), passes=("rgb",))
        manifest["views"][0]["passes"][0]["alpha"] = True
        publish(self.store, "alpha", files, manifest)
        loaded = self.load(("rgb", "frame_count", "info"), kanal="alpha")
        array = array_of(loaded["rgb"])
        self.assertEqual(array.shape, (1, H, W, 3))
        self.assertTrue(np.allclose(array[0, 0, 0], [200 / 255, 100 / 255, 0]))
        self.assertEqual(loaded["frame_count"], 1)
        self.assertIn("1 Frame (5–5)", loaded["info"])

    def test_nur_verbundene_ausgaenge_werden_geladen(self):
        files, manifest = make_set(passes=("rgb", "depth", "pose"), masks=("Figuren",))
        publish(self.store, "verbunden", files, manifest)
        item = self.host.queue(self.bridge_prompt(("depth", "fps", "info"), kanal="verbunden"))
        # Beim Einreihen festgelegt: Stand und verbundene Bildausgänge.
        self.assertEqual(item[2]["1"]["inputs"]["stand"], "000001|depth")
        result = self.host.execute(item)["9"]
        self.assertEqual(array_of(result["wert1"]).shape, (3, H, W, 3))
        self.assertIn("geladen: depth", result["wert3"])
        self.assertNotIn("rgb", result["wert3"].split("geladen:")[1])
        event = self.host.events("previs_bridge.geladen")[-1]
        self.assertEqual(event["outputs"], ["depth"])
        # Fortschritt: ein Schritt je geladenem Bild.
        bars = len(self.host.progress)
        self.assertEqual((self.host.progress[-1].total, self.host.progress[-1].current), (3, 3))
        # Die Node selbst liefert für die übrigen Ausgänge nichts – und lädt schon Geladenes nicht noch einmal.
        outputs = self.package.NODE_CLASS_MAPPINGS["PrevisBridge"]().laden("verbunden", "000001|depth")
        self.assertEqual([index for index, value in enumerate(outputs[:9]) if value is not None], [1])
        self.assertIs(outputs[1], result["wert1"])
        self.assertEqual(len(self.host.progress), bars)

    def test_ein_stand_je_ausfuehrung(self):
        publish(self.store, "fest", *make_set(passes=("rgb", "depth"), seed=1))
        prompt = {
            "1": {"class_type": "PrevisBridge", "inputs": {"kanal": "fest", "stand": "aktuell"}},
            "2": {"class_type": "PrevisBridge", "inputs": {"kanal": "fest", "stand": "aktuell"}},
            "9": {"class_type": "MiniSink", "inputs": {"wert1": ["1", 0], "wert2": ["2", 1], "wert3": ["1", 13], "wert4": ["2", 13]}},
        }
        item = self.host.queue(prompt)
        self.assertEqual((item[2]["1"]["inputs"]["stand"], item[2]["2"]["inputs"]["stand"]), ("000001|rgb", "000001|depth"))
        # Der Editor sendet einen neuen Stand, während der Workflow in der Warteschlange steht.
        publish(self.store, "fest", *make_set(passes=("rgb", "depth"), seed=2))
        self.assertEqual(self.store.current("fest"), "000002")
        result = self.host.execute(item)["9"]
        self.assertTrue(np.array_equal(array_of(result["wert1"]), expected("rgb", [0, 1, 2], 1)))
        self.assertTrue(np.array_equal(array_of(result["wert2"]), expected("depth", [0, 1, 2], 1)))
        self.assertIn("Stand 000001", result["wert3"])
        self.assertIn("Stand 000001", result["wert4"])
        # Das nächste Einreihen verwendet den neuen Stand – in beiden Nodes.
        result = self.host.run(prompt)["9"]
        self.assertTrue(np.array_equal(array_of(result["wert1"]), expected("rgb", [0, 1, 2], 2)))
        self.assertTrue(np.array_equal(array_of(result["wert2"]), expected("depth", [0, 1, 2], 2)))
        self.assertIn("Stand 000002", result["wert3"])

    def test_neu_ausfuehren_nur_bei_neuem_stand(self):
        publish(self.store, "cache", *make_set(passes=("rgb", "depth"), seed=1))
        first = self.load(("rgb",), kanal="cache")
        count = self.loads()
        again = self.load(("rgb",), kanal="cache")
        self.assertEqual(self.loads(), count)  # nichts Neues: ComfyUI verwendet das Ergebnis weiter
        self.assertIs(again["rgb"], first["rgb"])
        publish(self.store, "cache", *make_set(passes=("rgb", "depth"), seed=2))
        third = self.load(("rgb",), kanal="cache")
        self.assertEqual(self.loads(), count + 1)
        self.assertTrue(np.array_equal(array_of(third["rgb"]), expected("rgb", [0, 1, 2], 2)))
        # Ein weiterer Ausgang wird verbunden: Die Node läuft neu, lädt aber nur, was noch fehlt.
        both = self.load(("rgb", "depth"), kanal="cache")
        self.assertEqual(self.loads(), count + 2)
        self.assertIs(both["rgb"], third["rgb"])
        self.assertEqual(self.host.events("previs_bridge.geladen")[-1]["reused"], 1)
        self.assertEqual([bar.total for bar in self.host.progress][-1], 3)

    def test_geladene_bilder_werden_freigegeben(self):
        publish(self.store, "frei", *make_set(passes=("rgb",)))
        self.load(("rgb",), kanal="frei")
        tensors = self.node_module._tensors
        key = [key for key in tensors.keys() if key[1] == "frei"]
        self.assertEqual(len(key), 1)
        # Sobald ComfyUI das Ergebnis nicht mehr hält, gibt auch das Paket den Speicher frei.
        self.host.cache.clear()
        gc.collect()
        self.assertEqual([key for key in tensors.keys() if key[1] == "frei"], [])

    def test_fester_stand(self):
        publish(self.store, "alt", *make_set(passes=("rgb",), seed=1))
        publish(self.store, "alt", *make_set(passes=("rgb",), seed=2))
        for stand in ("1", "000001", " 000001 "):
            loaded = self.load(("rgb", "info"), kanal="alt", stand=stand)
            self.assertTrue(np.array_equal(array_of(loaded["rgb"]), expected("rgb", [0, 1, 2], 1)), stand)
            self.assertIn("Stand 000001", loaded["info"])
        for stand in ("aktuell", "", "Aktuell", "latest"):
            self.assertIn("Stand 000002", self.load(("info",), kanal="alt", stand=stand)["info"])

    def test_masken_und_kameras(self):
        files, manifest = make_set(passes=("rgb",), masks=("Figuren", "Requisiten"), views=[("totale", "cam_a", "Totale"), ("nah", "cam_b", "Nah dran")])
        publish(self.store, "viele", files, manifest)
        frames = [0, 1, 2]
        first = self.load(("rgb", "mask", "info"), kanal="viele")
        self.assertTrue(np.array_equal(array_of(first["rgb"]), expected("rgb", frames, 0)))
        self.assertTrue(np.array_equal(array_of(first["mask"]), expected("mask", frames, 70)))
        self.assertIn("Kamera „Totale“", first["info"])
        for kamera in ("Nah dran", "nah dran", "nah", "cam_b", "2"):
            loaded = self.load(("rgb", "info"), kanal="viele", kamera=kamera)
            self.assertTrue(np.array_equal(array_of(loaded["rgb"]), expected("rgb", frames, 100)), kamera)
            self.assertIn("Kamera „Nah dran“", loaded["info"])
        for maske in ("Requisiten", "requisiten", "mask_requisiten", "2"):
            loaded = self.load(("mask", "info"), kanal="viele", maske=maske)
            self.assertTrue(np.array_equal(array_of(loaded["mask"]), expected("mask", frames, 100)), maske)
            self.assertIn("mask „Requisiten“", loaded["info"])
        loaded = self.load(("mask",), kanal="viele", maske="Requisiten", kamera="Nah dran")
        self.assertTrue(np.array_equal(array_of(loaded["mask"]), expected("mask", frames, 200)))

    def test_verstaendliche_fehler(self):
        def message(outputs, **options):
            with self.assertRaises(RuntimeError) as caught:
                self.load(outputs, **options)
            return str(caught.exception)

        text = message(("rgb",), kanal="leerer Kanal")
        self.assertIn("Im Kanal „leerer_kanal“ liegt noch kein Referenzstand", text)
        self.assertIn("Ziel „ComfyUI“", text)
        publish(self.store, "fehler", *make_set(passes=("rgb",), masks=("Figuren",)))
        self.assertIn("einen dieser Kanäle eintragen", message(("rgb",), kanal="noch_leer"))
        text = message(("rgb", "depth"), kanal="fehler")
        self.assertIn("Der Ausgang „depth“ ist verbunden", text)
        self.assertIn("„Depth (Tiefe)“", text)
        self.assertIn("erneut an ComfyUI senden", text)
        text = message(("mask",), kanal="fehler", maske="Hintergrund")
        self.assertIn("Die Maskenebene „Hintergrund“", text)
        self.assertIn("Vorhanden: „Figuren“", text)
        text = message(("rgb",), kanal="fehler", kamera="Drohne")
        self.assertIn("Die Kamera „Drohne“", text)
        self.assertIn("Vorhanden: „Kamera 1“", text)
        self.assertIn("Erlaubt sind „aktuell“ oder die Nummer", message(("rgb",), kanal="fehler", stand="gestern"))
        self.assertIn("Den Stand 000077 gibt es im Kanal „fehler“ nicht", message(("rgb",), kanal="fehler", stand="77"))
        publish(self.store, "ohne_maske", *make_set(passes=("rgb",)))
        text = message(("mask",), kanal="ohne_maske")
        self.assertIn("Der Ausgang „mask“ ist verbunden", text)
        self.assertIn("„Masken“", text)

    def test_beschaedigte_dateien(self):
        files, manifest = make_set(passes=("rgb",))
        publish(self.store, "kaputt", files, manifest)
        directory = os.path.join(self.store.revision_dir("kaputt", "000001"), "rgb")
        os.remove(os.path.join(directory, "frame_000001.png"))
        with self.assertRaises(RuntimeError) as caught:
            self.load(("rgb",), kanal="kaputt")
        self.assertIn("rgb/frame_000001.png“ fehlt", str(caught.exception))
        with open(os.path.join(directory, "frame_000001.png"), "wb") as handle:
            handle.write(png(pixels("rgb", 1, width=W + 2)))
        with self.assertRaises(RuntimeError) as caught:
            self.load(("rgb", "fps"), kanal="kaputt")
        self.assertIn("%d×%d Pixel groß, der Stand nennt aber %d×%d" % (W + 2, H, W, H), str(caught.exception))
        with open(os.path.join(directory, "frame_000001.png"), "wb") as handle:
            handle.write(b"\x89PNG\r\n\x1a\nkaputt")
        with self.assertRaises(RuntimeError) as caught:
            self.load(("rgb", "width"), kanal="kaputt")
        self.assertIn("ist nicht lesbar", str(caught.exception))

    def test_abbruch(self):
        publish(self.store, "abbruch", *make_set(passes=("rgb",), frames=range(12)))
        item = self.host.queue(self.bridge_prompt(("rgb",), kanal="abbruch"))
        node = self.package.NODE_CLASS_MAPPINGS["PrevisBridge"]()
        self.host.interrupted = True
        with self.assertRaises(mini_comfy.Interrupted):
            node.laden("abbruch", item[2]["1"]["inputs"]["stand"])
        self.host.interrupted = False
        self.assertEqual(array_of(self.host.execute(item)["9"]["wert1"]).shape[0], 12)

    def test_stand_in_der_warteschlange_bleibt_erhalten(self):
        store = self.store
        keep = store.keep_revisions
        store.keep_revisions = 1
        try:
            publish(store, "schlange", *make_set(passes=("rgb",), seed=1))
            item = self.host.queue(self.bridge_prompt(("rgb",), kanal="schlange"))
            store._pins.clear()  # nur noch die Warteschlange hält den Stand
            self.assertEqual(self.node_module.pinned_revisions([item[2]]), [("schlange", "000001")])
            for seed in (2, 3):
                publish(store, "schlange", *make_set(passes=("rgb",), seed=seed))
            self.assertEqual(store.revisions("schlange"), ["000001", "000003"])
            loaded = self.host.execute(item)["9"]["wert1"]
            self.assertTrue(np.array_equal(array_of(loaded), expected("rgb", [0, 1, 2], 1)))
            store._pins.clear()
            publish(store, "schlange", *make_set(passes=("rgb",), seed=4))
            self.assertEqual(store.revisions("schlange"), ["000004"])
        finally:
            store.keep_revisions = keep

    def test_werte_aus_anderen_nodes(self):
        # Kommt der Kanalname aus einer anderen Node, steht er beim Einreihen noch nicht fest.
        publish(self.store, "spaet", *make_set(passes=("rgb", "depth")))
        prompt = self.bridge_prompt(("rgb",), kanal="spaet")
        prompt["1"]["inputs"]["kanal"] = ["5", 0]
        self.assertEqual(self.node_module.pin_prompt(prompt, self.store), 0)
        self.assertEqual(prompt["1"]["inputs"]["stand"], "aktuell")
        self.assertEqual(self.node_module.linked_outputs(prompt, "1"), {"rgb"})
        self.assertEqual(self.node_module.linked_outputs(prompt, 1), {"rgb"})
        self.assertIsNone(self.node_module.linked_outputs({}, "1"))
        self.assertEqual(self.node_module.parse_stand("000012|depth,rgb,unsinn"), ("000012", frozenset({"depth", "rgb"})))
        self.assertEqual(self.node_module.parse_stand("7|"), ("000007", frozenset()))
        self.assertEqual(self.node_module.parse_stand(None), (None, None))


class FallbackTest(HostCase):
    """Ein ComfyUI ohne Festlegung beim Einreihen: Die Node legt den Stand bei der Ausführung fest."""

    HOOK = False

    def test_ohne_festlegung_beim_einreihen(self):
        self.assertFalse(self.runtime.hooks["pinning"])
        self.assertTrue(any("keine Festlegung beim Einreihen" in note for note in self.runtime.notes))
        publish(self.store, "ohne", *make_set(passes=("rgb", "depth"), seed=1))
        item = self.host.queue(self.bridge_prompt(("rgb",), kanal="ohne"))
        self.assertEqual(item[2]["1"]["inputs"]["stand"], "aktuell")
        result = self.host.execute(item)["9"]
        self.assertTrue(np.array_equal(array_of(result["wert1"]), expected("rgb", [0, 1, 2], 1)))
        # Ohne Festlegung lädt die Node alles, was der Stand enthält.
        self.assertEqual(self.host.events("previs_bridge.geladen")[-1]["outputs"], ["rgb", "depth"])
        count = self.loads()
        self.load(("rgb",), kanal="ohne")
        self.assertEqual(self.loads(), count)
        # Ein neuer Stand führt über IS_CHANGED zu einer neuen Ausführung.
        publish(self.store, "ohne", *make_set(passes=("rgb", "depth"), seed=2))
        loaded = self.load(("rgb",), kanal="ohne")
        self.assertEqual(self.loads(), count + 1)
        self.assertTrue(np.array_equal(array_of(loaded["rgb"]), expected("rgb", [0, 1, 2], 2)))
        # Ein später verbundener Ausgang ist schon da.
        loaded = self.load(("rgb", "depth"), kanal="ohne")
        self.assertTrue(np.array_equal(array_of(loaded["depth"]), expected("depth", [0, 1, 2], 2)))

    def test_ein_stand_je_ausfuehrung(self):
        publish(self.store, "mitten", *make_set(passes=("rgb", "depth"), seed=1))
        mini_comfy.MiniAction.actions["senden"] = lambda: publish(self.store, "mitten", *make_set(passes=("rgb", "depth"), seed=2))
        prompt = {
            "1": {"class_type": "PrevisBridge", "inputs": {"kanal": "mitten", "stand": "aktuell"}},
            # Zwischen den beiden Bridge-Nodes sendet der Editor einen neuen Stand.
            "2": {"class_type": "MiniAction", "inputs": {"name": "senden", "nach": ["1", 0]}},
            "3": {"class_type": "PrevisBridge", "inputs": {"kanal": "mitten", "stand": "aktuell", "maske": ["2", 0]}},
            "9": {"class_type": "MiniSink", "inputs": {"wert1": ["1", 0], "wert2": ["3", 1], "wert3": ["3", 13]}},
        }
        result = self.host.run(prompt)["9"]
        self.assertEqual(self.store.current("mitten"), "000002")
        self.assertEqual(self.host.last_executed, ["1", "2", "3", "9"])
        self.assertTrue(np.array_equal(array_of(result["wert1"]), expected("rgb", [0, 1, 2], 1)))
        self.assertTrue(np.array_equal(array_of(result["wert2"]), expected("depth", [0, 1, 2], 1)))
        self.assertIn("Stand 000001", result["wert3"])
        # Die nächste Ausführung nimmt den neuen Stand.
        mini_comfy.MiniAction.actions["senden"] = lambda: None
        result = self.host.run(prompt)["9"]
        self.assertTrue(np.array_equal(array_of(result["wert1"]), expected("rgb", [0, 1, 2], 2)))
        self.assertIn("Stand 000002", result["wert3"])

    def test_fehlender_durchlauf(self):
        publish(self.store, "teil", *make_set(passes=("rgb",)))
        with self.assertRaises(RuntimeError) as caught:
            self.load(("rgb", "pose"), kanal="teil")
        self.assertIn("Der Ausgang „pose“ ist verbunden", str(caught.exception))
        self.assertIsNone(self.load(("rgb", "fps"), kanal="teil").get("unbenutzt"))


# ------------------------------------------------------------- ComfyUI-Port


@unittest.skipIf(mini_comfy.web is None, "aiohttp ist nicht installiert")
class ComfyPortTest(HostCase):
    def test_ueber_den_port_von_comfyui(self):
        port = self.host.start_http()
        try:
            # Die Oberfläche von ComfyUI fragt über /api/…
            status, data, _ = Client(port, prefix="/api" + PREFIX).call("GET", "/status")
            self.assertEqual((status, data["bridge"]["name"]), (200, "previs-bridge"))
            self.assertEqual(data["comfyui"]["port"], port)
            client = Client(port)
            files, manifest = make_set(passes=("rgb", "depth"), seed=5)
            status, data, _ = client.send("ueber_comfy", files, manifest)
            self.assertEqual((status, data["revision"]), (200, "000001"))
            self.assertTrue(np.array_equal(array_of(self.load(("depth",), kanal="ueber_comfy")["depth"]), expected("depth", [0, 1, 2], 5)))
            status, data, _ = client.call("POST", "/sets/%s/commit" % ("0" * 32), {"manifest": {}})
            self.assertEqual((status, data["error"]["code"]), (404, "uebertragung"))
            # Ohne --enable-cors-header lehnt ComfyUI Anfragen fremder Herkunft ab, bevor die Bridge sie sieht.
            status, headers, body = Client(port, {"Origin": "http://localhost:5173"}).raw("GET", PREFIX + "/status")
            self.assertEqual(status, 403)
            self.assertNotIn("access-control-allow-origin", headers)
        finally:
            self.host.stop_http()

    def test_mit_enable_cors_header(self):
        port = self.host.start_http(cors="*")
        try:
            client = Client(port, {"Origin": "http://localhost:5173"})
            status, headers, _ = client.raw("OPTIONS", PREFIX + "/sets", headers={"Access-Control-Request-Method": "POST"})
            self.assertEqual((status, headers["access-control-allow-origin"]), (200, "*"))
            status, data, headers = client.send("mit_cors", *make_set(passes=("rgb",)))
            self.assertEqual((status, data["revision"], headers["access-control-allow-origin"]), (200, "000001", "*"))
            # Ein ganzer Workflow über die Steueradresse des Ersatz-Wirts, wie ihn der Browsertest verwendet.
            status, _, raw = Client(port).raw("POST", "/mini/prompt", json.dumps({"prompt": self.bridge_prompt(("rgb", "fps"), kanal="mit_cors")}), {"Content-Type": "application/json"})
            answer = json.loads(raw)
            self.assertTrue(answer["ok"], answer)
            self.assertEqual(answer["results"]["9"]["wert1"]["shape"], [3, H, W, 3])
            self.assertEqual(len(answer["results"]["9"]["wert1"]["sha8"]), 3)
            self.assertEqual(answer["results"]["9"]["wert2"], 24.0)
        finally:
            self.host.stop_http()


# ------------------------------------------------------------- Paketinhalt


class PackageFilesTest(unittest.TestCase):
    def test_beispielworkflows(self):
        self.assertEqual(beispielworkflows.main.__module__, "beispielworkflows")
        names = sorted(os.listdir(os.path.join(PACKAGE, "example_workflows")))
        self.assertEqual(names, sorted(beispielworkflows.WORKFLOWS))
        for name, build in beispielworkflows.WORKFLOWS.items():
            with open(os.path.join(PACKAGE, "example_workflows", name), "r", encoding="utf-8") as handle:
                text = handle.read()
            self.assertEqual(text, beispielworkflows.render(build), "%s ist nicht auf dem Stand von beispielworkflows.py" % name)
            workflow = json.loads(text)
            for key in ("last_node_id", "last_link_id", "nodes", "links", "version"):
                self.assertIn(key, workflow, name)
            self.assertEqual(workflow["version"], 0.4)
            nodes = {node["id"]: node for node in workflow["nodes"]}
            self.assertEqual(len(nodes), len(workflow["nodes"]))
            self.assertEqual(workflow["last_node_id"], max(nodes))
            self.assertEqual(workflow["last_link_id"], max(link[0] for link in workflow["links"]))
            self.assertEqual(sorted(node["order"] for node in workflow["nodes"]), list(range(len(nodes))))
            bridges = [node for node in workflow["nodes"] if node["type"] == "PrevisBridge"]
            self.assertEqual(len(bridges), 1, name)
            self.assertEqual([(output["name"], output["type"]) for output in bridges[0]["outputs"]], beispielworkflows.BRIDGE_OUTPUTS)
            self.assertEqual(bridges[0]["widgets_values"], ["standard", "aktuell", "", ""])
            for link_id, source, source_slot, target, target_slot, kind in workflow["links"]:
                output = nodes[source]["outputs"][source_slot]
                entry = nodes[target]["inputs"][target_slot]
                self.assertEqual(output["type"], kind, name)
                self.assertIn(entry["type"], (kind, "*"), name)
                self.assertIn(link_id, output["links"])
                self.assertEqual(entry["link"], link_id)
                self.assertLess(nodes[source]["order"], nodes[target]["order"])
            for node in workflow["nodes"]:
                for key in ("id", "type", "pos", "size", "flags", "order", "mode", "properties"):
                    self.assertIn(key, node)
                for entry in node["inputs"]:
                    if entry["link"] is None:
                        # Offen bleiben dürfen nur wahlfreie Eingänge.
                        self.assertEqual(entry.get("shape"), 7, "%s: %s.%s ist nicht verbunden" % (name, node["type"], entry["name"]))

    def test_anordnung_der_beispielworkflows(self):
        """Nichts überdeckt sich – nachgerechnet an den ausgelieferten Dateien mit den in ComfyUI gemessenen Mindestgrößen."""
        title = beispielworkflows.TITEL

        def cut(a, b):
            return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]

        for name in beispielworkflows.WORKFLOWS:
            with open(os.path.join(PACKAGE, "example_workflows", name), "r", encoding="utf-8") as handle:
                workflow = json.load(handle)
            rects = []
            for node in workflow["nodes"]:
                least = beispielworkflows.MINDESTGROESSE[node["type"]]
                self.assertGreaterEqual(node["size"][0], least[0], "%s: %s ist zu schmal gespeichert" % (name, node["type"]))
                self.assertGreaterEqual(node["size"][1], least[1], "%s: %s ist zu niedrig gespeichert" % (name, node["type"]))
                rects.append((node.get("title") or node["type"], (node["pos"][0], node["pos"][1] - title, node["size"][0], node["size"][1] + title)))
            for index, (label, rect) in enumerate(rects):
                for other, other_rect in rects[index + 1 :]:
                    self.assertFalse(cut(rect, other_rect), "%s: %s und %s überdecken sich" % (name, label, other))
                for group in workflow["groups"]:
                    x, y, width, _height = group["bounding"]
                    self.assertFalse(cut(rect, (x, y, width, title)), "%s: %s verdeckt den Titel der Gruppe %s" % (name, label, group["title"]))
            self.assertEqual(len([node for node in workflow["nodes"] if node["type"] == "MarkdownNote"]), 1, name)

    def test_der_erzeuger_weist_ueberdeckungen_zurueck(self):
        workflow = beispielworkflows.Workflow

        def build(nodes, groups=()):
            wf = workflow()
            for kind, pos, size, widgets in nodes:
                wf.node(kind, pos, size, widgets)
            for title, bounding in groups:
                wf.group(title, bounding)
            return wf.build()

        preview = lambda pos, size=(200, 200): ("PreviewImage", pos, size, None)  # noqa: E731
        # Nebeneinander und untereinander – auch auf Stoß – ist in Ordnung; die Titelleiste liegt über der Node.
        self.assertEqual(len(build([preview((0, 0)), preview((200, 0)), preview((0, 230))])["nodes"]), 3)
        with self.assertRaisesRegex(ValueError, "überdecken sich"):
            build([preview((0, 0)), preview((100, 100))])
        with self.assertRaisesRegex(ValueError, "überdecken sich"):
            build([preview((0, 0)), preview((0, 210))])  # die Titelleiste der unteren Node ragt in die obere
        self.assertEqual(len(build([preview((10, 70))], [("Gruppe", (0, 0, 400, 400))])["groups"]), 1)
        with self.assertRaisesRegex(ValueError, "verdeckt den Titel der Gruppe"):
            build([preview((10, 50))], [("Gruppe", (0, 0, 400, 400))])
        with self.assertRaisesRegex(ValueError, "ragt über den Rand der Gruppe"):
            build([preview((300, 100))], [("Gruppe", (0, 0, 400, 400))])
        with self.assertRaisesRegex(ValueError, "Gruppen .* überdecken sich"):
            build([], [("Eins", (0, 0, 400, 400)), ("Zwei", (300, 300, 400, 400))])
        # In ComfyUI 0.47 braucht »Create Video« 174 Bildpunkte Höhe; kleiner gespeichert wüchse die Node beim Laden.
        with self.assertRaisesRegex(ValueError, "Mindestgröße"):
            build([("CreateVideo", (0, 0), (270, 80), [24])])

    def test_was_die_node_ausgibt_passt_zu_den_workflows(self):
        sys.path.insert(0, PACKAGE)
        try:
            from bridge import node  # ohne ComfyUI importierbar
        finally:
            sys.path.remove(PACKAGE)
        self.assertEqual(list(zip(node.RETURN_NAMES, node.RETURN_TYPES)), beispielworkflows.BRIDGE_OUTPUTS)
        types = node.PrevisBridge.INPUT_TYPES()
        self.assertEqual(list(types["required"]) + list(types["optional"]), beispielworkflows.BRIDGE_WIDGETS)

    def test_texte_der_node_und_hilfe(self):
        """Beschreibung, Hinweistexte und Hilfeseite sind deutsch – Übersetzungen bringt das Paket nicht mit.

        ComfyUI bietet (Stand 0.47, Oberfläche 1.61) kein Deutsch an. Mit Übersetzungsdateien für andere
        Sprachen zeigte die Oberfläche deren Feldnamen, Hinweistexte und Hilfeseite: Die deutschen Texte
        erschienen nirgends, und die Feldnamen passten nicht zu Anleitung und Fehlermeldungen
        (»… im Feld „kanal“ …«). Ohne solche Dateien zeigt ComfyUI in jeder Sprache, was die Node selbst angibt.
        """
        sys.path.insert(0, PACKAGE)
        try:
            from bridge import node
        finally:
            sys.path.remove(PACKAGE)
        types = node.PrevisBridge.INPUT_TYPES()
        for name, (_, options) in list(types["required"].items()) + list(types["optional"].items()):
            self.assertTrue(options.get("tooltip"), name)
        self.assertEqual(len(node.PrevisBridge.OUTPUT_TOOLTIPS), len(node.RETURN_NAMES))
        self.assertTrue(all(node.PrevisBridge.OUTPUT_TOOLTIPS))
        self.assertTrue(node.PrevisBridge.DESCRIPTION.startswith("Stellt die Referenzbilder bereit"))
        self.assertFalse(os.path.exists(os.path.join(PACKAGE, "locales")), "Übersetzungen verdrängen in ComfyUI die deutschen Texte der Node")
        docs = os.path.join(PACKAGE, "web", "docs")
        self.assertEqual(sorted(os.listdir(docs)), ["PrevisBridge.md"], "eine Hilfeseite je Sprache verdrängt die deutsche")
        with open(os.path.join(docs, "PrevisBridge.md"), "r", encoding="utf-8") as handle:
            page = handle.read()
        for name in beispielworkflows.BRIDGE_WIDGETS:
            self.assertIn("**%s**" % name, page)
        for name in node.RETURN_NAMES:
            self.assertIn("`%s`" % name, page)

    def test_paketbeschreibung(self):
        with open(os.path.join(PACKAGE, "pyproject.toml"), "r", encoding="utf-8") as handle:
            text = handle.read()
        try:
            import tomllib
        except ImportError:  # Python < 3.11
            tomllib = None
        if tomllib is not None:
            data = tomllib.loads(text)
            self.assertEqual(data["project"]["name"], "previs-bridge")
            self.assertNotIn("comfyui", data["project"]["name"].lower())
            with open(os.path.join(PACKAGE, "__init__.py"), "r", encoding="utf-8") as handle:
                self.assertIn('__version__ = "%s"' % data["project"]["version"], handle.read())
            self.assertEqual(data["tool"]["comfy"]["DisplayName"], "Previs Bridge")
        self.assertTrue(os.path.isfile(os.path.join(PACKAGE, "LIESMICH.md")))


if __name__ == "__main__":
    unittest.main()
