"""Anbindung an ComfyUI. Alles, was Schnittstellen von ComfyUI berührt, steht hier – abgesichert.

Aus der Entwicklerdokumentation von ComfyUI stammen und fest eingeplant sind: eigene Routen
über `PromptServer.instance.routes`, Meldungen an die Oberfläche über `send_sync` und die
verborgenen Eingänge der Node. Die Festlegung des Stands beim Einreihen
(`add_on_prompt_handler`), der Blick in die Warteschlange, Fortschrittsbalken und Abbruch
nutzen Schnittstellen, die ComfyUI bereitstellt, die aber nicht in dieser Dokumentation
stehen. Fehlt eine davon, arbeitet das Paket ohne sie weiter: Die Node legt den Stand dann
erst bei der Ausführung fest.
"""

from __future__ import annotations

import io
import json
import logging

from .protocol import PREFIX, Request

log = logging.getLogger("previs_bridge")


def prompt_server():
    """`PromptServer.instance` – oder None, wenn das Paket nicht in ComfyUI läuft."""
    try:
        import server  # Modul von ComfyUI
    except Exception:  # noqa: BLE001
        return None
    return getattr(getattr(server, "PromptServer", None), "instance", None)


def input_directory():
    """Eingabeordner von ComfyUI (berücksichtigt --input-directory) oder None."""
    try:
        import folder_paths  # Modul von ComfyUI

        path = folder_paths.get_input_directory()
        return path if isinstance(path, str) and path else None
    except Exception:  # noqa: BLE001
        return None


def host_info() -> dict:
    """Angaben zur umgebenden ComfyUI-Instanz für die Statusanzeige des Editors."""
    instance = prompt_server()
    if instance is None:
        return {"running": False}
    info = {"running": True}
    port = getattr(instance, "port", None)
    if isinstance(port, int) and not isinstance(port, bool):
        info["port"] = port
    address = getattr(instance, "address", None)
    if isinstance(address, str) and address:
        info["address"] = address
    sockets = getattr(instance, "sockets", None)
    if isinstance(sockets, dict):
        #: Zahl der geöffneten ComfyUI-Fenster (nur sie können einen Workflow auf Wunsch des Editors starten).
        info["clients"] = len(sockets)
    try:
        import comfyui_version  # Modul von ComfyUI

        info["version"] = str(comfyui_version.__version__)
    except Exception:  # noqa: BLE001
        pass
    return info


def _queued_prompts() -> list:
    """Workflows, die in ComfyUI gerade laufen oder warten (soweit einsehbar)."""
    queue = getattr(prompt_server(), "prompt_queue", None)
    getter = getattr(queue, "get_current_queue_volatile", None) or getattr(queue, "get_current_queue", None)
    if not callable(getter):
        return []
    running, pending = getter()
    prompts = []
    for item in list(running) + list(pending):
        if isinstance(item, (list, tuple)) and len(item) > 2 and isinstance(item[2], dict):
            prompts.append(item[2])
    return prompts


def attach(bridge, pin_prompt, pinned_revisions) -> dict:
    """Verbindet den Bridge-Server mit ComfyUI.

    `pin_prompt(prompt)` legt die Bridge-Nodes eines eingereihten Workflows auf einen Stand
    fest, `pinned_revisions(prompts)` nennt die Stände, die eingereihte Workflows noch
    brauchen. Liefert, welche Teile der Anbindung zustande kamen.
    """
    result = {"comfyui": False, "routes": False, "events": False, "pinning": False, "queue": False}
    instance = prompt_server()
    if instance is None:
        return result
    result["comfyui"] = True
    bridge.host_info = host_info

    send = getattr(instance, "send_sync", None)
    if callable(send):
        bridge.notify = lambda event, data: send(event, data)
        result["events"] = True

    try:
        _add_routes(instance, bridge)
        result["routes"] = True
    except Exception as error:  # noqa: BLE001
        log.warning("[Previs Bridge] Die Adressen auf dem ComfyUI-Port ließen sich nicht einrichten: %s: %s", type(error).__name__, error)

    add_handler = getattr(instance, "add_on_prompt_handler", None)
    if callable(add_handler):

        def on_prompt(json_data):
            try:
                prompt = json_data.get("prompt") if isinstance(json_data, dict) else None
                if isinstance(prompt, dict):
                    pin_prompt(prompt)
            except Exception as error:  # noqa: BLE001 – ein Fehler hier darf das Einreihen nicht verhindern
                log.warning("[Previs Bridge] Der Stand ließ sich beim Einreihen nicht festlegen: %s: %s", type(error).__name__, error)
            return json_data

        try:
            add_handler(on_prompt)
            result["pinning"] = True
        except Exception as error:  # noqa: BLE001
            log.warning("[Previs Bridge] add_on_prompt_handler ist nicht nutzbar: %s: %s", type(error).__name__, error)

    bridge.store.in_use = lambda: pinned_revisions(_queued_prompts())
    result["queue"] = True
    return result


def _dumps(data) -> str:
    return json.dumps(data, ensure_ascii=False)


def _add_routes(instance, bridge) -> None:
    """Dieselben Adressen wie auf dem eigenen Port, zusätzlich auf dem Port von ComfyUI.

    Hier gelten die Zugangsregeln von ComfyUI selbst (Herkunftsprüfung, --enable-cors-header).
    """
    import asyncio

    from aiohttp import web

    routes = instance.routes

    async def handle(request):
        body = await request.read()
        wrapped = Request(request.method, request.raw_path, dict(request.headers), io.BytesIO(body).read, len(body))
        # Das Schreiben auf die Platte soll die Ereignisschleife von ComfyUI nicht aufhalten.
        response = await asyncio.get_running_loop().run_in_executor(None, bridge.handle, wrapped, True)
        return web.json_response(response.body, status=response.status, dumps=_dumps)

    routes.get(PREFIX + "/status")(handle)
    routes.post(PREFIX + "/sets")(handle)
    routes.post(PREFIX + "/sets/{upload}/files/{path:.+}")(handle)
    routes.put(PREFIX + "/sets/{upload}/files/{path:.+}")(handle)
    routes.post(PREFIX + "/sets/{upload}/commit")(handle)
    routes.delete(PREFIX + "/sets/{upload}")(handle)


def progress(total: int):
    """Liefert `tick()`: zählt den Fortschrittsbalken der Node weiter und beachtet einen Abbruch."""
    bar = None
    if total > 0:
        try:
            import comfy.utils

            bar = comfy.utils.ProgressBar(total)
        except Exception:  # noqa: BLE001 – außerhalb von ComfyUI gibt es keinen Balken
            bar = None

    def tick() -> None:
        check_interrupted()
        if bar is not None:
            bar.update(1)

    return tick


def check_interrupted() -> None:
    """Bricht mit der Ausnahme von ComfyUI ab, wenn die Ausführung gestoppt wurde."""
    try:
        import comfy.model_management as model_management

        check = model_management.throw_exception_if_processing_interrupted
    except Exception:  # noqa: BLE001
        return
    check()
