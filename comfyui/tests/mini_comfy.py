"""Ersatz-Wirt für Previs Bridge – so viel von ComfyUI, wie das Paket anspricht.

ComfyUI selbst wird hier nicht gebraucht. Der Wirt stellt dem Paket die Schnittstellen
bereit, die es verwendet, und zwar so, wie die Entwicklerdokumentation von ComfyUI sie
beschreibt: Laden als Paket aus `custom_nodes`, `INPUT_TYPES` / `IS_CHANGED` / `FUNCTION`,
die verborgenen Eingänge PROMPT und UNIQUE_ID, eigene Routen über
`PromptServer.instance.routes` und Meldungen über `send_sync`. Dazu kommen die Zusätze, die
das Paket nur abgesichert nutzt (`add_on_prompt_handler`, Warteschlange, Fortschrittsbalken,
Abbruch).

Workflows werden im API-Format ausgeführt. Ergebnisse merkt sich der Wirt wie ComfyUI: Eine
Node läuft nur dann neu, wenn sich ihre Eingaben, die ihrer Vorgänger oder ihr
IS_CHANGED-Wert geändert haben.

Das ist eine Nachbildung für Tests – sie ersetzt keine Prüfung in ComfyUI selbst.

Aufruf als Programm (für den Browsertest des Editors):

    python mini_comfy.py serve --package <Paketordner> --input <Eingabeordner> [--cors '*']

Das Programm gibt eine JSON-Zeile mit den Adressen aus und läuft, bis die Standardeingabe
geschlossen wird.
"""

from __future__ import annotations

import argparse
import asyncio
import copy
import hashlib
import importlib.util
import json
import math
import os
import socket
import sys
import threading
import types
import uuid

try:
    from aiohttp import web
except Exception:  # noqa: BLE001 – ohne aiohttp entfallen nur die Prüfungen über den ComfyUI-Port
    web = None


class Interrupted(Exception):
    """Entspricht der Ausnahme, mit der ComfyUI eine abgebrochene Ausführung beendet."""


class _Routes:
    """Ersatz für aiohttp.web.RouteTableDef, falls aiohttp fehlt: merkt sich die Routen nur."""

    def __init__(self):
        self.entries = []

    def _add(self, method):
        def decorator(path):
            def register(handler):
                self.entries.append((method, path, handler))
                return handler

            return register

        return decorator

    def __getattr__(self, name):
        if name in ("get", "post", "put", "delete", "patch"):
            return self._add(name.upper())
        raise AttributeError(name)


class PromptQueue:
    def __init__(self):
        self.running = []
        self.pending = []

    def get_current_queue(self):
        return (copy.deepcopy(self.running), copy.deepcopy(self.pending))

    def get_current_queue_volatile(self):
        return (list(self.running), list(self.pending))


class MiniPromptServer:
    """Die Teile von `server.PromptServer`, die das Paket anspricht."""

    instance = None

    def __init__(self, hook: bool = True):
        self.routes = web.RouteTableDef() if web is not None else _Routes()
        self.on_prompt_handlers = []
        self.events = []
        self.sockets = {}
        self.prompt_queue = PromptQueue()
        self.address = "127.0.0.1"
        self.port = 0
        self.number = 0
        if not hook:
            # Ein ComfyUI ohne Festlegung beim Einreihen: Das Paket muss ohne sie auskommen.
            self.add_on_prompt_handler = None

    def add_on_prompt_handler(self, handler):
        self.on_prompt_handlers.append(handler)

    def trigger_on_prompt(self, json_data):
        for handler in self.on_prompt_handlers:
            try:
                json_data = handler(json_data)
            except Exception as error:  # noqa: BLE001 – wie ComfyUI: Fehler melden, weitermachen
                print("[mini] Fehler in einem on_prompt-Handler:", error, file=sys.stderr)
        return json_data

    def send_sync(self, event, data, sid=None):
        self.events.append({"event": event, "data": copy.deepcopy(data)})


class MiniSink:
    """Ausgabe-Node der Tests: nimmt beliebige Eingänge an und hält sie fest."""

    OUTPUT_NODE = True
    RETURN_TYPES = ()
    FUNCTION = "nimm"
    CATEGORY = "mini"
    NAMES = tuple("wert%d" % index for index in range(1, 17))

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}, "optional": {name: ("*", {}) for name in cls.NAMES}}

    def nimm(self, **werte):
        return (dict(werte),)


class MiniAction:
    """Führt mitten in einer Ausführung eine Aktion des Tests aus (zum Beispiel: Editor sendet einen neuen Stand)."""

    RETURN_TYPES = ("INT",)
    FUNCTION = "los"
    CATEGORY = "mini"
    actions = {}

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"name": ("STRING", {"default": ""})}, "optional": {"nach": ("*", {})}}

    @classmethod
    def IS_CHANGED(cls, **_):
        return float("NaN")

    def los(self, name, nach=None):
        MiniAction.actions[name]()
        return (1,)


class _FakeTensor:
    """Ersatz für torch.Tensor, wenn PyTorch fehlt: hält das Zahlenfeld und gibt Form und Typ wieder."""

    def __init__(self, array):
        self._array = array
        self.shape = tuple(array.shape)
        self.dtype = "torch.%s" % array.dtype

    def numpy(self):
        return self._array


def _hashable(value):
    if isinstance(value, dict):
        return tuple(sorted((key, _hashable(item)) for key, item in value.items()))
    if isinstance(value, (list, tuple)):
        return tuple(_hashable(item) for item in value)
    return value


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class MiniHost:
    def __init__(self, input_dir: str, hook: bool = True):
        self.input_dir = input_dir
        self.server = MiniPromptServer(hook=hook)
        self.nodes = {"MiniSink": MiniSink, "MiniAction": MiniAction}
        self.cache = {}
        self.package = None
        self.interrupted = False
        self.progress = []
        self.torch = None
        self._saved = {}
        self._loop = None
        self._runner = None
        self._thread = None
        self.http_port = None

    # ------------------------------------------------------------ Module

    def install(self) -> None:
        """Stellt die Module bereit, die das Paket aus ComfyUI importiert."""
        host = self
        MiniPromptServer.instance = self.server

        server = types.ModuleType("server")
        server.PromptServer = MiniPromptServer

        folder_paths = types.ModuleType("folder_paths")
        folder_paths.get_input_directory = lambda: host.input_dir

        version = types.ModuleType("comfyui_version")
        version.__version__ = "mini"

        comfy = types.ModuleType("comfy")
        comfy.__path__ = []
        utils = types.ModuleType("comfy.utils")

        class ProgressBar:
            def __init__(self, total, node_id=None):
                self.total = total
                self.current = 0
                host.progress.append(self)

            def update(self, value):
                self.current += value

        utils.ProgressBar = ProgressBar
        management = types.ModuleType("comfy.model_management")

        def throw_exception_if_processing_interrupted():
            if host.interrupted:
                raise Interrupted()

        management.throw_exception_if_processing_interrupted = throw_exception_if_processing_interrupted
        comfy.utils = utils
        comfy.model_management = management

        modules = {
            "server": server,
            "folder_paths": folder_paths,
            "comfyui_version": version,
            "comfy": comfy,
            "comfy.utils": utils,
            "comfy.model_management": management,
        }
        try:
            import torch  # noqa: F401 – echtes PyTorch, wenn vorhanden

            self.torch = "PyTorch %s" % torch.__version__
        except Exception:  # noqa: BLE001
            fake = types.ModuleType("torch")
            fake.from_numpy = _FakeTensor
            fake.Tensor = _FakeTensor
            modules["torch"] = fake
            self.torch = "Ersatz (PyTorch nicht installiert)"
        for name, module in modules.items():
            self._saved[name] = sys.modules.get(name)
            sys.modules[name] = module

    def uninstall(self) -> None:
        self.stop_http()
        if self.package is not None:
            runtime = sys.modules.get(self.package.__name__ + ".bridge.runtime")
            if runtime is not None:
                runtime.stop()
            for name in [name for name in sys.modules if name == self.package.__name__ or name.startswith(self.package.__name__ + ".")]:
                del sys.modules[name]
            self.package = None
        for name, module in self._saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module
        self._saved = {}
        MiniPromptServer.instance = None

    def load_package(self, package_dir: str):
        """Lädt das Paket so, wie ComfyUI einen Ordner aus `custom_nodes` lädt."""
        name = "custom_nodes_x_" + uuid.uuid4().hex[:8]
        spec = importlib.util.spec_from_file_location(name, os.path.join(package_dir, "__init__.py"))
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
        self.nodes.update(module.NODE_CLASS_MAPPINGS)
        self.package = module
        return module

    def module(self, name: str):
        """Ein Untermodul des geladenen Pakets, zum Beispiel »bridge.runtime«."""
        return sys.modules[self.package.__name__ + "." + name]

    # ------------------------------------------------------- Ausführung

    def queue(self, prompt: dict):
        """Reiht einen Workflow ein (wie POST /prompt) und liefert den Eintrag der Warteschlange."""
        data = self.server.trigger_on_prompt({"prompt": json.loads(json.dumps(prompt)), "client_id": "mini"})
        self.server.number += 1
        item = (self.server.number, uuid.uuid4().hex, data["prompt"], {}, [])
        self.server.prompt_queue.pending.append(item)
        return item

    def execute(self, item) -> dict:
        """Führt einen eingereihten Workflow aus; liefert je Ausgabe-Node deren Eingänge."""
        queue = self.server.prompt_queue
        queue.pending.remove(item)
        queue.running.append(item)
        prompt = item[2]
        changed = {}
        signatures = {}
        values = {}
        used = set()
        executed = []

        def node_class(node_id):
            return self.nodes[prompt[node_id]["class_type"]]

        def is_link(value):
            return isinstance(value, list) and len(value) == 2 and isinstance(value[0], str) and isinstance(value[1], (int, float))

        def declared(cls):
            types_ = cls.INPUT_TYPES()
            return types_.get("required", {}), types_.get("optional", {}), types_.get("hidden", {})

        def is_changed(node_id):
            if node_id not in changed:
                cls = node_class(node_id)
                if not hasattr(cls, "IS_CHANGED"):
                    changed[node_id] = False
                else:
                    required, optional, hidden = declared(cls)
                    kwargs = {name: value for name, value in prompt[node_id]["inputs"].items() if not is_link(value) and (name in required or name in optional)}
                    for name, kind in hidden.items():
                        # Wie in ComfyUI: IS_CHANGED erhält nur feste Werte; der Workflow ist hier leer.
                        kwargs[name] = {} if kind == "PROMPT" else node_id if kind == "UNIQUE_ID" else None
                    try:
                        changed[node_id] = cls.IS_CHANGED(**kwargs)
                    except Exception:  # noqa: BLE001
                        changed[node_id] = float("NaN")
            return changed[node_id]

        def signature(node_id):
            if node_id not in signatures:
                cls = node_class(node_id)
                flag = is_changed(node_id)
                if isinstance(flag, float) and math.isnan(flag):
                    flag = ("NaN", uuid.uuid4().hex)  # NaN ist nie gleich: immer neu ausführen
                parts = [prompt[node_id]["class_type"], _hashable(flag)]
                if "UNIQUE_ID" in declared(cls)[2].values():
                    parts.append(node_id)
                for name in sorted(prompt[node_id]["inputs"]):
                    value = prompt[node_id]["inputs"][name]
                    parts.append((name, ("LINK", signature(value[0]), int(value[1])) if is_link(value) else _hashable(value)))
                signatures[node_id] = tuple(parts)
            return signatures[node_id]

        def value(node_id):
            if node_id in values:
                return values[node_id]
            key = signature(node_id)
            used.add(key)
            if key in self.cache:
                values[node_id] = self.cache[key]
                return values[node_id]
            cls = node_class(node_id)
            required, optional, hidden = declared(cls)
            kwargs = {}
            for name, entry in prompt[node_id]["inputs"].items():
                if is_link(entry):
                    kwargs[name] = value(entry[0])[int(entry[1])]
                elif name in required or name in optional:
                    kwargs[name] = entry
            for name, kind in hidden.items():
                kwargs[name] = prompt if kind == "PROMPT" else node_id if kind == "UNIQUE_ID" else None
            if self.interrupted:
                raise Interrupted()
            result = getattr(cls(), cls.FUNCTION)(**kwargs)
            executed.append(node_id)
            self.cache[key] = values[node_id] = result
            return result

        try:
            results = {}
            for node_id in prompt:
                if getattr(node_class(node_id), "OUTPUT_NODE", False):
                    results[node_id] = value(node_id)[0]
            # Wie der Standard-Zwischenspeicher von ComfyUI: Was dieser Workflow nicht mehr braucht, wird freigegeben.
            for key in [key for key in self.cache if key not in used]:
                del self.cache[key]
            self.last_executed = executed
            return results
        finally:
            queue.running.remove(item)

    def run(self, prompt: dict) -> dict:
        return self.execute(self.queue(prompt))

    def events(self, name: str) -> list:
        return [entry["data"] for entry in self.server.events if entry["event"] == name]

    # ------------------------------------------------------------- HTTP

    def start_http(self, port: int = 0, cors=None) -> int:
        """Bedient die Routen des Wirts wie ComfyUI: unter / und /api, mit dessen Herkunftsprüfung.

        `cors` entspricht dem Startparameter --enable-cors-header.
        """
        if web is None:
            raise RuntimeError("aiohttp ist nicht installiert")
        host = self

        @web.middleware
        async def origin_only(request, handler):
            # ComfyUI lehnt auf dem eigenen Rechner Anfragen ab, deren Herkunft nicht zur Adresse passt.
            origin = request.headers.get("Origin")
            target = request.headers.get("Host", "")
            if origin and target:
                origin_host = origin.split("://", 1)[-1].lower()
                loopback = target.split(":")[0].lower() in ("127.0.0.1", "localhost")
                if loopback and origin_host != target.lower():
                    return web.Response(status=403)
            return await handler(request)

        @web.middleware
        async def cors_headers(request, handler):
            response = web.Response() if request.method == "OPTIONS" else await handler(request)
            response.headers["Access-Control-Allow-Origin"] = cors
            response.headers["Access-Control-Allow-Methods"] = "POST, GET, DELETE, PUT, OPTIONS, PATCH"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
            response.headers["Access-Control-Allow-Credentials"] = "true"
            return response

        async def mini_prompt(request):
            data = await request.json()
            loop = asyncio.get_running_loop()
            try:
                results = await loop.run_in_executor(None, host.run, data["prompt"])
            except Exception as error:  # noqa: BLE001 – der Test will die Meldung der Node sehen
                return web.json_response({"ok": False, "error": {"type": type(error).__name__, "message": str(error)}})
            return web.json_response({"ok": True, "executed": host.last_executed, "results": {node_id: summarize(values) for node_id, values in results.items()}})

        async def mini_events(request):
            return web.json_response({"events": host.server.events})

        async def mini_queue(request):
            data = await request.json()
            item = host.queue(data["prompt"])
            return web.json_response({"ok": True, "prompt": item[2]})

        app = web.Application(client_max_size=100 * 1024 * 1024, middlewares=[cors_headers if cors else origin_only])
        api_routes = web.RouteTableDef()
        for route in self.server.routes:
            api_routes.route(route.method, "/api" + route.path)(route.handler, **route.kwargs)
        app.add_routes(api_routes)
        app.add_routes(self.server.routes)
        app.add_routes([web.post("/mini/prompt", mini_prompt), web.post("/mini/queue", mini_queue), web.get("/mini/events", mini_events)])

        ready = threading.Event()
        state = {}

        def serve():
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            runner = web.AppRunner(app)
            loop.run_until_complete(runner.setup())
            site = web.TCPSite(runner, "127.0.0.1", port)
            loop.run_until_complete(site.start())
            state["port"] = runner.addresses[0][1]
            self._loop, self._runner = loop, runner
            ready.set()
            loop.run_forever()
            loop.run_until_complete(runner.cleanup())
            loop.close()

        self._thread = threading.Thread(target=serve, name="mini-comfy-http", daemon=True)
        self._thread.start()
        if not ready.wait(10):
            raise RuntimeError("Der Ersatz-Wirt konnte seinen Port nicht öffnen")
        self.http_port = self.server.port = state["port"]
        return self.http_port

    def stop_http(self) -> None:
        if self._loop is not None:
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join(timeout=5)
            self._loop = self._runner = self._thread = None


def summarize(value):
    """Beschreibt einen Wert für den Vergleich im Test: Tensoren mit Form, Wertebereich und Prüfsummen je Bild."""
    if isinstance(value, dict):
        return {key: summarize(item) for key, item in value.items()}
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if hasattr(value, "shape") and hasattr(value, "numpy"):
        import numpy as np

        array = value.numpy()
        info = {"shape": [int(size) for size in array.shape], "dtype": str(value.dtype), "min": float(array.min()), "max": float(array.max())}
        # Prüfsummen der auf 8 bzw. 16 Bit zurückgerechneten Bilder: Der Test bildet sie aus den PNG-Dateien selbst.
        info["sha8"] = [hashlib.sha256(np.rint(frame * 255.0).astype(np.uint8).tobytes()).hexdigest() for frame in array]
        gray = array[..., 0] if array.ndim == 4 else array
        info["sha16"] = [hashlib.sha256(np.rint(frame.astype(np.float64) * 65535.0).astype(">u2").tobytes()).hexdigest() for frame in gray]
        return info
    return repr(value)


def main() -> None:
    parser = argparse.ArgumentParser(description="Ersatz-Wirt für Previs Bridge")
    parser.add_argument("befehl", choices=["serve"])
    parser.add_argument("--package", required=True)
    parser.add_argument("--input", required=True)
    parser.add_argument("--cors", default=None, help="entspricht --enable-cors-header von ComfyUI")
    parser.add_argument("--no-hook", action="store_true", help="ohne add_on_prompt_handler")
    args = parser.parse_args()

    os.makedirs(args.input, exist_ok=True)
    os.environ.setdefault("PREVIS_BRIDGE_PORT", str(free_port()))
    host = MiniHost(args.input, hook=not args.no_hook)
    host.install()
    host.load_package(os.path.abspath(args.package))
    runtime = host.module("bridge.runtime").active()
    comfy_port = host.start_http(cors=args.cors) if web is not None else None
    print(
        json.dumps(
            {
                "bereit": True,
                "bridge": runtime.bridge.listening,
                "comfy": "http://127.0.0.1:%d" % comfy_port if comfy_port else None,
                "ablage": runtime.store.root,
                "torch": host.torch,
                "hooks": runtime.hooks,
                "hinweise": runtime.notes,
            }
        ),
        flush=True,
    )
    try:
        sys.stdin.read()
    except KeyboardInterrupt:
        pass
    host.uninstall()


if __name__ == "__main__":
    main()
