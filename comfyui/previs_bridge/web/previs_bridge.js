// Previs Bridge – Erweiterung für die ComfyUI-Oberfläche.
//
// Zeigt an, wenn der Editor Previs Studio einen neuen Referenzstand gesendet hat, startet
// auf Wunsch des Editors den geöffneten Workflow, gibt der Node »Previs Bridge« einen
// Knopf, der die Verbindung prüft, und zeigt die Fehlermeldungen der Node im Klartext.
// Verwendet nur die dokumentierten Erweiterungspunkte (registerExtension,
// api.addEventListener, api.fetchApi, Toast- und Einstellungs-API).

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE = "PrevisBridge";
const STATUS = "/previs_bridge/v1/status";
const EVENT_STAND = "previs_bridge.stand";
const EVENT_GELADEN = "previs_bridge.geladen";
const EVENT_FEHLER = "execution_error";
const SETTING_START = "PrevisBridge.Verbindung.StartErlauben";
const SETTING_MELDUNGEN = "PrevisBridge.Verbindung.Meldungen";
const TITEL = "Previs Bridge";

function melde(severity, detail, life) {
  try {
    app.extensionManager.toast.add({ severity, summary: TITEL, detail, life: life ?? 5000 });
  } catch (error) {
    console.log(`[${TITEL}] ${detail}`);
  }
}

function einstellung(id, vorgabe) {
  try {
    const wert = app.extensionManager.setting.get(id);
    return wert === undefined || wert === null ? vorgabe : !!wert;
  } catch (error) {
    return vorgabe;
  }
}

// Dieselbe Regel wie im Editor und im Bridge-Server: Kleinbuchstaben, Umlaute ausgeschrieben.
function kanalSlug(name) {
  let text = String(name ?? "").trim().toLowerCase();
  text = text.replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss");
  text = text.replace(/[^a-z0-9_-]+/g, "_").replace(/^[_-]+|[_-]+$/g, "").slice(0, 40).replace(/^[_-]+|[_-]+$/g, "");
  return text || "standard";
}

function alleNodes(graph, tiefe = 0) {
  const gefunden = [];
  if (!graph || tiefe > 8) return gefunden;
  for (const node of graph.nodes ?? graph._nodes ?? []) {
    gefunden.push(node);
    try {
      if (node.subgraph) gefunden.push(...alleNodes(node.subgraph, tiefe + 1));
    } catch (error) {
      // Untergraphen sind je nach Version der Oberfläche anders aufgebaut.
    }
  }
  return gefunden;
}

function bridgeNodes() {
  try {
    const graph = app.rootGraph ?? app.graph;
    return alleNodes(graph).filter((node) => (node.comfyClass ?? node.type) === NODE && node.mode !== 2 && node.mode !== 4);
  } catch (error) {
    return [];
  }
}

function kanalVon(node) {
  const widget = (node.widgets ?? []).find((eintrag) => eintrag.name === "kanal");
  return kanalSlug(widget ? widget.value : "standard");
}

function beschreibe(satz) {
  const frames = satz.frames === 1 ? `1 Frame (${satz.firstFrame})` : `${satz.frames} Frames (${satz.firstFrame}–${satz.lastFrame})`;
  const teile = [`Stand ${satz.revision}`, frames, `${satz.fps} fps`, `${satz.width}×${satz.height}`];
  if (Array.isArray(satz.cameras) && satz.cameras.length > 1) teile.push(`${satz.cameras.length} Kameras`);
  if (Array.isArray(satz.passes) && satz.passes.length) teile.push(satz.passes.join(", "));
  return teile.join(" · ");
}

async function pruefen(node) {
  const kanal = kanalVon(node);
  try {
    const antwort = await api.fetchApi(STATUS);
    if (!antwort.ok) throw new Error(`Der Server antwortet mit dem Status ${antwort.status}.`);
    const status = await antwort.json();
    const adresse = status.listening ? ` Adresse für den Editor: ${status.listening}.` : " Der eigene Port des Bridge-Servers ist nicht geöffnet – der Editor erreicht ihn nur über die Adresse von ComfyUI.";
    const satz = (status.channels ?? []).find((eintrag) => eintrag.name === kanal);
    if (satz) {
      melde("success", `Kanal „${kanal}“: ${beschreibe(satz)}.${adresse}`, 9000);
    } else {
      const andere = (status.channels ?? []).map((eintrag) => `„${eintrag.name}“`).join(", ");
      melde("warn", `Im Kanal „${kanal}“ liegt noch kein Referenzstand.${andere ? ` Vorhandene Kanäle: ${andere}.` : ""}${adresse}`, 9000);
    }
  } catch (error) {
    melde("error", `Der Bridge-Server antwortet nicht: ${error?.message ?? error}`, 9000);
  }
}

// Mehrere geöffnete ComfyUI-Fenster erhalten dieselbe Nachricht; nur eines soll den Workflow starten.
async function einmalig(schluessel, aktion) {
  const merker = "previs_bridge.gestartet";
  const pruefeUndMerke = () => {
    try {
      if (localStorage.getItem(merker) === schluessel) return false;
      localStorage.setItem(merker, schluessel);
    } catch (error) {
      // Ohne Speicher (privates Fenster) startet jedes Fenster selbst.
    }
    return true;
  };
  if (navigator.locks?.request) {
    return navigator.locks.request("previs-bridge-start", async () => (pruefeUndMerke() ? aktion() : false));
  }
  return pruefeUndMerke() ? aktion() : false;
}

async function neuerStand(event) {
  const satz = event?.detail ?? {};
  if (!satz.name || !satz.revision) return;
  const betroffen = bridgeNodes().filter((node) => kanalVon(node) === satz.name);
  const text = `Kanal „${satz.name}“: ${beschreibe(satz)}`;
  if (!satz.run) {
    if (einstellung(SETTING_MELDUNGEN, true)) {
      melde("info", `Neuer Referenzstand aus Previs Studio. ${text}.${betroffen.length ? "" : " Der geöffnete Workflow enthält keine Previs-Bridge-Node für diesen Kanal."}`);
    }
    return;
  }
  if (!einstellung(SETTING_START, true)) {
    melde("warn", `${text}. Der Editor hat den Start des Workflows angefordert; das ist in den Einstellungen von Previs Bridge abgeschaltet.`, 8000);
    return;
  }
  if (!betroffen.length) {
    melde("warn", `${text}. Der Workflow wurde nicht gestartet: Er enthält keine Previs-Bridge-Node für den Kanal „${satz.name}“.`, 8000);
    return;
  }
  try {
    const gestartet = await einmalig(`${satz.name}:${satz.revision}`, async () => {
      await app.queuePrompt(0, 1);
      return true;
    });
    if (gestartet) melde("success", `${text}. Der Workflow wurde auf Wunsch des Editors gestartet.`);
  } catch (error) {
    melde("error", `${text}. Der Workflow ließ sich nicht starten: ${error?.message ?? error}`, 9000);
  }
}

function geladen(event) {
  const daten = event?.detail ?? {};
  if (!daten.revision || !einstellung(SETTING_MELDUNGEN, true)) return;
  const ausgaenge = Array.isArray(daten.outputs) && daten.outputs.length ? daten.outputs.join(", ") : "kein Bildausgang verbunden";
  melde("info", `Kanal „${daten.channel}“: Stand ${daten.revision} geladen (${ausgaenge}; ${daten.frames} ${daten.frames === 1 ? "Frame" : "Frames"}, ${daten.fps} fps).`, 3500);
}

// Scheitert die Node, zeigt ComfyUI je nach Version nur »Previs Bridge … failed« und den Grund erst
// unter »View details«. Der Grund ist aber gerade das, was weiterhilft (kein Stand im Kanal,
// Durchlauf nicht gesendet, Kamera unbekannt …) – darum erscheint er hier sofort als Meldung.
function fehler(event) {
  const daten = event?.detail ?? {};
  if (daten.node_type !== NODE) return;
  const text = String(daten.exception_message ?? "").trim();
  if (text) melde("error", text, 15000);
}

app.registerExtension({
  name: "PrevisStudio.PrevisBridge",
  // Rubrik und Abschnitt stehen ausgeschrieben da: Ohne die Angabe bildet ComfyUI sie aus der Kennung (»PrevisBridge«).
  settings: [
    {
      id: SETTING_START,
      category: [TITEL, "Verbindung", "Start erlauben"],
      name: "Start des Workflows durch den Editor erlauben",
      tooltip: "Previs Studio kann nach dem Senden verlangen, dass der geöffnete Workflow ausgeführt wird.",
      type: "boolean",
      defaultValue: true,
    },
    {
      id: SETTING_MELDUNGEN,
      category: [TITEL, "Verbindung", "Meldungen"],
      name: "Meldungen über neue und geladene Referenzstände anzeigen",
      type: "boolean",
      defaultValue: true,
    },
  ],
  async setup() {
    try {
      api.addEventListener(EVENT_STAND, neuerStand);
      api.addEventListener(EVENT_GELADEN, geladen);
      api.addEventListener(EVENT_FEHLER, fehler);
    } catch (error) {
      console.warn(`[${TITEL}] Die Meldungen des Bridge-Servers lassen sich nicht empfangen:`, error);
    }
  },
  async nodeCreated(node) {
    if ((node.comfyClass ?? node.type) !== NODE) return;
    try {
      const knopf = node.addWidget("button", "Verbindung prüfen", null, () => pruefen(node), { serialize: false });
      // Der Knopf hat keinen Wert: weder im Workflow speichern noch an den Server senden.
      if (knopf) knopf.serialize = false;
    } catch (error) {
      console.warn(`[${TITEL}] Der Knopf „Verbindung prüfen“ ließ sich nicht anlegen:`, error);
    }
  },
});
