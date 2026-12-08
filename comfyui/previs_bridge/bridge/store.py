"""Ablage der Referenzstände, die der Editor überträgt.

Ein *Stand* ist ein vollständiger Satz Referenzbilder (alle gewählten Durchläufe aller
Frames) samt Manifest. Stände sind unveränderlich: Der Editor lädt in einen Zwischenordner
hoch, und erst der Abschluss veröffentlicht den Satz in einem Zug als neuen, fortlaufend
nummerierten Stand seines Kanals. Wer einen Stand liest, sieht deshalb nie halb
geschriebene Dateien, und ein Workflow, der auf einen Stand festgelegt ist, behält ihn,
auch wenn währenddessen ein neuer eintrifft.

    <wurzel>/<kanal>/aktuell.json          Zeiger auf den neuesten Stand
    <wurzel>/<kanal>/000012/manifest.json  Beschreibung des Stands
    <wurzel>/<kanal>/000012/rgb/frame_000000.png …
    <wurzel>/.staging/<id>/…               laufende Übertragungen
"""

from __future__ import annotations

import datetime
import json
import os
import re
import shutil
import threading
import time
import uuid

FORMAT = "previs-bridge-set"
PROTOCOL_VERSION = 1

POINTER_FILE = "aktuell.json"
MANIFEST_FILE = "manifest.json"
STAGING_DIR = ".staging"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

#: Kennungen der Durchläufe, wie sie der Editor verwendet.
PASS_IDS = ("rgb", "depth", "pose", "mask", "normal", "objectId", "contour", "lineart", "canny")

CHANNEL_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
REVISION_RE = re.compile(r"^\d{6}$")
UPLOAD_RE = re.compile(r"^[a-f0-9]{32}$")
_SEGMENT_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")
_SUFFIXES = (".png", ".json", ".txt")
_RESERVED = {"con", "prn", "aux", "nul"} | {"com%d" % i for i in range(1, 10)} | {"lpt%d" % i for i in range(1, 10)}

MAX_FRAMES = 100_000
MAX_VIEWS = 64
MAX_PASSES = 64


class BridgeError(Exception):
    """Fehler mit HTTP-Status, Kurzkennung und einer Meldung für Menschen."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def channel_slug(name) -> str:
    """Bringt einen Kanalnamen in die Form, die Editor und Node gemeinsam verwenden.

    Dieselbe Regel steht im Editor (src/bridge/settings.ts): Kleinbuchstaben, Umlaute
    ausgeschrieben, alles außer a–z, 0–9, »_« und »-« wird zu »_«.
    """
    text = str(name if name is not None else "").strip().lower()
    for src, dst in (("ä", "ae"), ("ö", "oe"), ("ü", "ue"), ("ß", "ss")):
        text = text.replace(src, dst)
    text = re.sub(r"[^a-z0-9_-]+", "_", text).strip("_-")[:40].strip("_-")
    return text or "standard"


def frame_file(frame: int) -> str:
    return "frame_%06d.png" % frame


def safe_relpath(relpath: str) -> list:
    """Prüft einen Dateipfad aus einer Anfrage und liefert seine Teile."""
    if not isinstance(relpath, str) or not relpath or len(relpath) > 300 or "\\" in relpath:
        raise BridgeError(400, "pfad", "Ungültiger Dateipfad.")
    parts = relpath.split("/")
    if len(parts) > 4:
        raise BridgeError(400, "pfad", "Ungültiger Dateipfad „%s“: zu viele Ordnerebenen." % relpath)
    for part in parts[:-1]:
        if not _SEGMENT_RE.match(part) or part in _RESERVED:
            raise BridgeError(400, "pfad", "Ungültiger Ordnername „%s“ im Pfad „%s“." % (part, relpath))
    name = parts[-1]
    if not _FILE_RE.match(name) or ".." in name or not name.lower().endswith(_SUFFIXES):
        raise BridgeError(400, "pfad", "Ungültiger Dateiname „%s“. Erlaubt sind PNG-, JSON- und Textdateien." % name)
    if name.split(".")[0].lower() in _RESERVED or name == MANIFEST_FILE:
        raise BridgeError(400, "pfad", "Der Dateiname „%s“ ist nicht erlaubt." % name)
    return parts


def _text(value, limit: int, fallback: str = "") -> str:
    if not isinstance(value, str):
        return fallback
    return "".join(ch for ch in value if ch == " " or ch.isprintable())[:limit].strip() or fallback


def normalize_manifest(raw) -> dict:
    """Prüft das Manifest des Editors und liefert eine bereinigte Fassung."""

    def bad(message: str) -> BridgeError:
        return BridgeError(400, "manifest", "Das Manifest des Editors ist fehlerhaft: " + message)

    if not isinstance(raw, dict) or raw.get("format") != FORMAT:
        raise BridgeError(400, "manifest", "Die Anfrage enthält kein Manifest von Previs Studio.")
    version = raw.get("version")
    if version != PROTOCOL_VERSION:
        raise BridgeError(
            400,
            "version",
            "Der Editor sendet Manifest-Version %r, dieses Paket versteht Version %d. "
            "Bitte Editor und Custom-Node-Paket auf denselben Stand bringen." % (version, PROTOCOL_VERSION),
        )

    fps = raw.get("fps")
    if isinstance(fps, bool) or not isinstance(fps, (int, float)) or not (0 < fps <= 1000):
        raise bad("Die Bildrate fehlt oder ist ungültig.")
    size = []
    for key in ("width", "height"):
        value = raw.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or not (1 <= value <= 16384):
            raise bad("Die Bildgröße fehlt oder ist ungültig.")
        size.append(value)

    frames = raw.get("frames")
    if not isinstance(frames, list) or not frames:
        raise bad("Die Liste der Frames fehlt.")
    if len(frames) > MAX_FRAMES:
        raise bad("Zu viele Frames (höchstens %d)." % MAX_FRAMES)
    previous = -1
    for frame in frames:
        if isinstance(frame, bool) or not isinstance(frame, int) or frame < 0 or frame > 999_999:
            raise bad("Die Liste der Frames enthält ungültige Einträge.")
        if frame <= previous:
            raise bad("Die Frames müssen aufsteigend sortiert sein.")
        previous = frame

    views_raw = raw.get("views")
    if not isinstance(views_raw, list) or not views_raw or len(views_raw) > MAX_VIEWS:
        raise bad("Die Liste der Kameras fehlt.")
    views = []
    used_folders = set()
    for index, view in enumerate(views_raw):
        if not isinstance(view, dict):
            raise bad("Ein Kamera-Eintrag ist ungültig.")
        folder = view.get("folder", "")
        if folder != "" and (not isinstance(folder, str) or not _SEGMENT_RE.match(folder) or folder in _RESERVED):
            raise bad("Der Ordner einer Kamera ist ungültig.")
        if folder == "" and len(views_raw) > 1:
            raise bad("Bei mehreren Kameras braucht jede einen eigenen Ordner.")
        if folder in used_folders:
            raise bad("Zwei Kameras verwenden denselben Ordner.")
        used_folders.add(folder)
        camera = view.get("camera") if isinstance(view.get("camera"), dict) else {}
        passes_raw = view.get("passes")
        if not isinstance(passes_raw, list) or not passes_raw or len(passes_raw) > MAX_PASSES:
            raise bad("Eine Kamera enthält keine Durchläufe.")
        passes = []
        pass_folders = set()
        for entry in passes_raw:
            if not isinstance(entry, dict) or entry.get("id") not in PASS_IDS:
                raise bad("Ein Durchlauf hat eine unbekannte Kennung.")
            pass_folder = entry.get("folder")
            if not isinstance(pass_folder, str) or not _SEGMENT_RE.match(pass_folder) or pass_folder in _RESERVED:
                raise bad("Der Ordner eines Durchlaufs ist ungültig.")
            if pass_folder in pass_folders:
                raise bad("Zwei Durchläufe verwenden denselben Ordner.")
            pass_folders.add(pass_folder)
            item = {"id": entry["id"], "folder": pass_folder}
            if entry["id"] == "mask":
                item["layer"] = _text(entry.get("layer"), 120, pass_folder)
            if entry.get("bitDepth") in (8, 16):
                item["bitDepth"] = entry["bitDepth"]
            if isinstance(entry.get("alpha"), bool):
                item["alpha"] = entry["alpha"]
            passes.append(item)
        views.append(
            {
                "camera": {"id": _text(camera.get("id"), 80), "name": _text(camera.get("name"), 120, "Kamera %d" % (index + 1))},
                "folder": folder,
                "passes": passes,
            }
        )

    return {
        "format": FORMAT,
        "version": PROTOCOL_VERSION,
        "project": _text(raw.get("project"), 200, "Unbenannt"),
        "editor": _text(raw.get("editor"), 80),
        "fps": float(fps),
        "width": size[0],
        "height": size[1],
        "frames": list(frames),
        "views": views,
    }


def pass_dir(view: dict, entry: dict) -> str:
    """Ordner eines Durchlaufs relativ zum Stand, z. B. »depth« oder »kamera_2/depth«."""
    return (view["folder"] + "/" if view["folder"] else "") + entry["folder"]


def expected_images(manifest: dict) -> list:
    """Alle Bilddateien, die ein Stand laut Manifest enthalten muss."""
    paths = []
    for view in manifest["views"]:
        for entry in view["passes"]:
            base = pass_dir(view, entry)
            for frame in manifest["frames"]:
                paths.append(base + "/" + frame_file(frame))
    return paths


def _now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


class _Upload:
    def __init__(self, upload_id: str, channel: str, directory: str):
        self.id = upload_id
        self.channel = channel
        self.dir = directory
        self.files = {}
        self.bytes = 0
        self.touched = time.time()
        #: Schützt die Buchführung; meldet außerdem, wenn laufende Schreibvorgänge enden.
        self.lock = threading.Condition()
        #: Zahl der Dateien, die gerade geschrieben werden.
        self.active = 0
        self.closed = False

    def close(self, timeout: float = 60.0) -> bool:
        """Nimmt keine Dateien mehr an und wartet, bis laufende Schreibvorgänge beendet sind."""
        deadline = time.time() + timeout
        with self.lock:
            self.closed = True
            while self.active > 0:
                remaining = deadline - time.time()
                if remaining <= 0:
                    return False
                self.lock.wait(remaining)
        return True


class Store:
    def __init__(
        self,
        root: str,
        keep_revisions: int = 3,
        max_file_bytes: int = 256 * 1024 * 1024,
        max_set_bytes: int = 16 * 1024 * 1024 * 1024,
        max_files: int = 400_000,
        pin_seconds: float = 6 * 3600,
    ):
        self.root = os.path.abspath(root)
        self.keep_revisions = max(1, int(keep_revisions))
        self.max_file_bytes = int(max_file_bytes)
        self.max_set_bytes = int(max_set_bytes)
        self.max_files = int(max_files)
        self.pin_seconds = pin_seconds
        #: Liefert (Kanal, Stand)-Paare, die eingereihte Workflows noch brauchen (von der ComfyUI-Anbindung gesetzt).
        self.in_use = None
        self._lock = threading.RLock()
        self._uploads = {}
        self._pins = {}

    # ------------------------------------------------------------------ Lesen

    def _channel_dir(self, channel: str) -> str:
        if not isinstance(channel, str) or not CHANNEL_RE.match(channel):
            raise BridgeError(400, "kanal", "Ungültiger Kanalname „%s“." % channel)
        return os.path.join(self.root, channel)

    def revision_dir(self, channel: str, revision: str) -> str:
        if not isinstance(revision, str) or not REVISION_RE.match(revision):
            raise BridgeError(400, "stand", "Ungültige Standnummer „%s“." % revision)
        return os.path.join(self._channel_dir(channel), revision)

    def channels(self) -> list:
        try:
            names = sorted(os.listdir(self.root))
        except OSError:
            return []
        return [n for n in names if CHANNEL_RE.match(n) and os.path.isdir(os.path.join(self.root, n)) and self.revisions(n)]

    def revisions(self, channel: str) -> list:
        """Veröffentlichte Stände eines Kanals, älteste zuerst."""
        directory = self._channel_dir(channel)
        try:
            names = os.listdir(directory)
        except OSError:
            return []
        return sorted(n for n in names if REVISION_RE.match(n) and os.path.isfile(os.path.join(directory, n, MANIFEST_FILE)))

    def current(self, channel: str):
        """Nummer des neuesten Stands oder None, wenn der Kanal leer ist."""
        directory = self._channel_dir(channel)
        try:
            with open(os.path.join(directory, POINTER_FILE), "r", encoding="utf-8") as handle:
                revision = json.load(handle).get("revision")
            if isinstance(revision, str) and REVISION_RE.match(revision) and os.path.isfile(os.path.join(directory, revision, MANIFEST_FILE)):
                return revision
        except (OSError, ValueError, AttributeError):
            pass
        revisions = self.revisions(channel)
        return revisions[-1] if revisions else None

    def manifest(self, channel: str, revision: str) -> dict:
        path = os.path.join(self.revision_dir(channel, revision), MANIFEST_FILE)
        try:
            with open(path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
        except FileNotFoundError:
            raise BridgeError(404, "stand_fehlt", "Den Stand %s gibt es im Kanal „%s“ nicht (mehr)." % (revision, channel))
        except (OSError, ValueError) as error:
            raise BridgeError(500, "manifest", "Das Manifest des Stands %s im Kanal „%s“ ist nicht lesbar: %s" % (revision, channel, error))
        if not isinstance(data, dict) or data.get("format") != FORMAT:
            raise BridgeError(500, "manifest", "Das Manifest des Stands %s im Kanal „%s“ ist beschädigt." % (revision, channel))
        return data

    def describe(self, channel: str):
        """Kurzbeschreibung des neuesten Stands für die Statusanzeige."""
        revision = self.current(channel)
        if revision is None:
            return None
        try:
            manifest = self.manifest(channel, revision)
        except BridgeError:
            return None
        return summarize(channel, revision, manifest, self.revisions(channel))

    # ------------------------------------------------------------- Hochladen

    def begin(self, channel: str) -> str:
        self._channel_dir(channel)
        with self._lock:
            self.cleanup_staging()
            upload_id = uuid.uuid4().hex
            directory = os.path.join(self.root, STAGING_DIR, upload_id)
            try:
                os.makedirs(directory)
            except OSError as error:
                raise BridgeError(500, "ablage", "Der Ablageordner „%s“ lässt sich nicht anlegen: %s" % (self.root, error))
            self._uploads[upload_id] = _Upload(upload_id, channel, directory)
            return upload_id

    def _upload(self, upload_id: str) -> _Upload:
        with self._lock:
            upload = self._uploads.get(upload_id) if isinstance(upload_id, str) and UPLOAD_RE.match(upload_id) else None
        if upload is None or upload.closed:
            raise BridgeError(404, "uebertragung", "Diese Übertragung ist nicht (mehr) bekannt. Bitte im Editor erneut senden.")
        return upload

    def uploads(self) -> int:
        with self._lock:
            return len(self._uploads)

    def write_file(self, upload_id: str, relpath: str, read, length: int) -> int:
        """Schreibt eine Datei der laufenden Übertragung. `read(n)` liefert die nächsten Bytes."""
        upload = self._upload(upload_id)
        parts = safe_relpath(relpath)
        if length < 0:
            raise BridgeError(411, "laenge", "Die Anfrage nennt keine Dateigröße (Content-Length).")
        if length > self.max_file_bytes:
            raise BridgeError(413, "zu_gross", "Die Datei „%s“ ist größer als erlaubt (%d MB)." % (relpath, self.max_file_bytes // (1024 * 1024)))
        with upload.lock:
            if upload.closed:
                raise BridgeError(404, "uebertragung", "Diese Übertragung wurde inzwischen beendet.")
            known = upload.files.get(relpath, 0)
            if relpath not in upload.files and len(upload.files) >= self.max_files:
                raise BridgeError(413, "zu_viele", "Die Übertragung enthält zu viele Dateien.")
            if upload.bytes - known + length > self.max_set_bytes:
                raise BridgeError(413, "zu_gross", "Die Übertragung überschreitet die erlaubte Gesamtgröße von %d GB." % (self.max_set_bytes // (1024**3)))
            upload.active += 1
        try:
            return self._write(upload, relpath, parts, read, length)
        finally:
            with upload.lock:
                upload.active -= 1
                upload.lock.notify_all()

    def _write(self, upload: _Upload, relpath: str, parts: list, read, length: int) -> int:
        target = os.path.join(upload.dir, *parts)
        part_file = target + ".%s.part" % uuid.uuid4().hex[:8]
        written = 0
        head = b""
        try:
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(part_file, "wb") as handle:
                while written < length:
                    chunk = read(min(1024 * 1024, length - written))
                    if not chunk:
                        break
                    if len(head) < 8:
                        head += chunk[: 8 - len(head)]
                    handle.write(chunk)
                    written += len(chunk)
            if written != length:
                raise BridgeError(400, "abgebrochen", "Die Datei „%s“ kam unvollständig an." % relpath)
            if parts[-1].lower().endswith(".png") and head != PNG_SIGNATURE:
                raise BridgeError(400, "kein_png", "Die Datei „%s“ ist keine PNG-Datei." % relpath)
            os.replace(part_file, target)
        except BridgeError:
            _remove_quietly(part_file)
            raise
        except OSError as error:
            _remove_quietly(part_file)
            raise BridgeError(507, "ablage", "Die Datei „%s“ ließ sich nicht speichern: %s" % (relpath, error))
        with upload.lock:
            upload.bytes += written - upload.files.get(relpath, 0)
            upload.files[relpath] = written
            upload.touched = time.time()
        return written

    def abort(self, upload_id: str) -> None:
        with self._lock:
            upload = self._uploads.pop(upload_id, None) if isinstance(upload_id, str) else None
        if upload is not None:
            upload.close(timeout=10.0)
            shutil.rmtree(upload.dir, ignore_errors=True)

    def commit(self, upload_id: str, manifest_raw) -> dict:
        """Veröffentlicht die Übertragung als neuen Stand ihres Kanals."""
        upload = self._upload(upload_id)
        manifest = normalize_manifest(manifest_raw)
        # Erst wenn keine Datei mehr unterwegs ist, steht fest, was der Stand enthält.
        if not upload.close():
            upload.closed = False
            raise BridgeError(409, "beschaeftigt", "Es werden noch Dateien dieser Übertragung geschrieben. Bitte erneut versuchen.")
        with upload.lock:
            files = dict(upload.files)
            total = upload.bytes
        missing = [path for path in expected_images(manifest) if path not in files]
        if missing:
            upload.closed = False
            raise BridgeError(
                409,
                "unvollstaendig",
                "Die Übertragung ist unvollständig: %d Bilddateien fehlen (zum Beispiel „%s“). Bitte im Editor erneut senden." % (len(missing), missing[0]),
            )
        with self._lock:
            if self._uploads.get(upload_id) is not upload:
                raise BridgeError(404, "uebertragung", "Diese Übertragung ist nicht (mehr) bekannt.")
            channel_dir = self._channel_dir(upload.channel)
            try:
                os.makedirs(channel_dir, exist_ok=True)
                numbers = [int(n) for n in os.listdir(channel_dir) if REVISION_RE.match(n)]
                revision = "%06d" % ((max(numbers) if numbers else 0) + 1)
                manifest.update({"channel": upload.channel, "revision": revision, "receivedAt": _now_iso(), "files": len(files), "bytes": total})
                with open(os.path.join(upload.dir, MANIFEST_FILE), "w", encoding="utf-8") as handle:
                    json.dump(manifest, handle, ensure_ascii=False, indent=1)
                os.replace(upload.dir, os.path.join(channel_dir, revision))
                pointer = os.path.join(channel_dir, POINTER_FILE)
                with open(pointer + ".tmp", "w", encoding="utf-8") as handle:
                    json.dump({"revision": revision, "updatedAt": manifest["receivedAt"]}, handle)
                _replace_with_retry(pointer + ".tmp", pointer)
            except OSError as error:
                upload.closed = False
                raise BridgeError(507, "ablage", "Der Stand ließ sich nicht veröffentlichen: %s" % error)
            del self._uploads[upload_id]
            self.cleanup(upload.channel)
            return summarize(upload.channel, revision, manifest, self.revisions(upload.channel))

    # ------------------------------------------------------------- Aufräumen

    def pin(self, channel: str, revision: str) -> None:
        """Merkt vor, dass ein eingereihter Workflow diesen Stand noch braucht."""
        with self._lock:
            self._pins[(channel, revision)] = time.time()

    def _protected(self, channel: str) -> set:
        now = time.time()
        keep = set()
        with self._lock:
            for key, stamp in list(self._pins.items()):
                if now - stamp > self.pin_seconds:
                    del self._pins[key]
                elif key[0] == channel:
                    keep.add(key[1])
        if self.in_use is not None:
            try:
                keep.update(rev for (name, rev) in self.in_use() if name == channel)
            except Exception:  # noqa: BLE001 – die Warteschlange von ComfyUI ist eine fremde Schnittstelle
                pass
        return keep

    def cleanup(self, channel: str) -> list:
        """Entfernt ältere Stände eines Kanals; liefert die gelöschten Nummern."""
        with self._lock:
            revisions = self.revisions(channel)
            keep = set(revisions[-self.keep_revisions :]) | self._protected(channel)
            current = self.current(channel)
            removed = []
            for revision in revisions:
                if revision in keep or revision == current:
                    continue
                shutil.rmtree(os.path.join(self._channel_dir(channel), revision), ignore_errors=True)
                removed.append(revision)
            return removed

    def cleanup_staging(self, max_age: float = 6 * 3600) -> None:
        """Entfernt liegen gebliebene Übertragungen (abgebrochener Editor, Neustart)."""
        staging = os.path.join(self.root, STAGING_DIR)
        now = time.time()
        with self._lock:
            for upload_id, upload in list(self._uploads.items()):
                if now - upload.touched > max_age:
                    upload.closed = True
                    del self._uploads[upload_id]
            try:
                names = os.listdir(staging)
            except OSError:
                return
            for name in names:
                path = os.path.join(staging, name)
                if name in self._uploads:
                    continue
                try:
                    if now - os.path.getmtime(path) > max_age or not UPLOAD_RE.match(name):
                        shutil.rmtree(path, ignore_errors=True)
                except OSError:
                    pass


def summarize(channel: str, revision: str, manifest: dict, revisions=None) -> dict:
    """Kurzbeschreibung eines Stands für Statusanzeige und Rückmeldungen."""
    passes = []
    for view in manifest.get("views", []):
        for entry in view.get("passes", []):
            label = entry["id"] if entry["id"] != "mask" else "mask:" + entry.get("layer", entry["folder"])
            if label not in passes:
                passes.append(label)
    frames = manifest.get("frames", [])
    return {
        "name": channel,
        "revision": revision,
        "receivedAt": manifest.get("receivedAt"),
        "project": manifest.get("project", ""),
        "frames": len(frames),
        "firstFrame": frames[0] if frames else 0,
        "lastFrame": frames[-1] if frames else 0,
        "fps": manifest.get("fps"),
        "width": manifest.get("width"),
        "height": manifest.get("height"),
        "cameras": [view["camera"]["name"] for view in manifest.get("views", [])],
        "passes": passes,
        "files": manifest.get("files"),
        "bytes": manifest.get("bytes"),
        "revisions": list(revisions) if revisions is not None else [revision],
    }


def _remove_quietly(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


def _replace_with_retry(source: str, target: str) -> None:
    """os.replace mit kurzer Wiederholung: Unter Windows scheitert es, solange ein Leser die Zieldatei offen hat."""
    for attempt in range(20):
        try:
            os.replace(source, target)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.05)
