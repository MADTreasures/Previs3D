// Prüft die Erweiterung der ComfyUI-Oberfläche (previs_bridge/web/previs_bridge.js) ohne ComfyUI.
//
// Aufruf:  node comfyui/tests/test_weboberflaeche.mjs
//
// Die Erweiterung importiert `app` und `api` aus den Skripten von ComfyUI. Der Test legt die Datei
// deshalb in einen Ordner mit demselben Aufbau wie in ComfyUI (/extensions/<paket>/… neben
// /scripts/…) und stellt dort Nachbildungen der beiden Objekte bereit – beschränkt auf das, was
// die Entwicklerdokumentation und die Typbeschreibungen der Oberfläche zusichern.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HIER = path.dirname(fileURLToPath(import.meta.url));
const QUELLE = path.join(HIER, '..', 'previs_bridge', 'web', 'previs_bridge.js');
const KANALNAMEN = JSON.parse(fs.readFileSync(path.join(HIER, 'kanalnamen.json'), 'utf8')).faelle;

const START = 'PrevisBridge.Verbindung.StartErlauben';
const MELDUNGEN = 'PrevisBridge.Verbindung.Meldungen';

// ---------------------------------------------------------------------------------------------
// Nachbildung von ComfyUI
// ---------------------------------------------------------------------------------------------

const comfy = {
  erweiterungen: [],
  lauscher: new Map(),
  meldungen: [],
  gestartet: [],
  einstellungen: {},
  antwort: { ok: true, status: 200, daten: { listening: 'http://127.0.0.1:8189', channels: [] } },
  abfragen: [],
  startFehler: null,
  app: null,
  api: null,
};

comfy.app = {
  registerExtension(erweiterung) {
    comfy.erweiterungen.push(erweiterung);
  },
  extensionManager: {
    toast: { add: (meldung) => comfy.meldungen.push(meldung) },
    setting: { get: (id) => comfy.einstellungen[id] },
  },
  rootGraph: { nodes: [] },
  async queuePrompt(nummer, anzahl) {
    if (comfy.startFehler) throw comfy.startFehler;
    comfy.gestartet.push([nummer, anzahl]);
    return true;
  },
};

comfy.api = {
  addEventListener(art, lauscher) {
    comfy.lauscher.set(art, lauscher);
  },
  async fetchApi(route) {
    comfy.abfragen.push(route);
    if (comfy.antwort instanceof Error) throw comfy.antwort;
    return { ok: comfy.antwort.ok, status: comfy.antwort.status, json: async () => comfy.antwort.daten };
  },
};

globalThis.__comfy = comfy;

const speicher = new Map();
globalThis.localStorage = {
  getItem: (name) => (speicher.has(name) ? speicher.get(name) : null),
  setItem: (name, wert) => void speicher.set(name, String(wert)),
};

function bridgeNode(kanal, mode = 0) {
  const node = {
    comfyClass: 'PrevisBridge',
    mode,
    widgets: [{ name: 'kanal', value: kanal }],
    addWidget(art, name, wert, aktion, optionen) {
      const widget = { type: art, name, value: wert, callback: aktion, options: optionen };
      this.widgets.push(widget);
      return widget;
    },
  };
  return node;
}

const stand = (zusatz = {}) => ({ name: 'standard', revision: '000004', frames: 12, firstFrame: 0, lastFrame: 11, fps: 24, width: 1280, height: 720, cameras: ['Kamera 1'], passes: ['rgb', 'depth'], run: false, ...zusatz });

function zuruecksetzen() {
  comfy.meldungen.length = 0;
  comfy.gestartet.length = 0;
  comfy.abfragen.length = 0;
  comfy.einstellungen = {};
  comfy.startFehler = null;
  comfy.antwort = { ok: true, status: 200, daten: { listening: 'http://127.0.0.1:8189', channels: [] } };
  comfy.app.rootGraph = { nodes: [] };
  speicher.clear();
}

// Ordner wie in ComfyUI: /extensions/previs_bridge/previs_bridge.js importiert ../../scripts/app.js
const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-web-'));
fs.mkdirSync(path.join(ablage, 'extensions', 'previs_bridge'), { recursive: true });
fs.mkdirSync(path.join(ablage, 'scripts'), { recursive: true });
fs.copyFileSync(QUELLE, path.join(ablage, 'extensions', 'previs_bridge', 'previs_bridge.js'));
fs.writeFileSync(path.join(ablage, 'scripts', 'app.js'), 'export const app = globalThis.__comfy.app;\n');
fs.writeFileSync(path.join(ablage, 'scripts', 'api.js'), 'export const api = globalThis.__comfy.api;\n');
fs.writeFileSync(path.join(ablage, 'package.json'), '{"type": "module"}\n');
test.after(() => fs.rmSync(ablage, { recursive: true, force: true }));

await import(pathToFileURL(path.join(ablage, 'extensions', 'previs_bridge', 'previs_bridge.js')).href);
const erweiterung = comfy.erweiterungen[0];
await erweiterung.setup(comfy.app);
const neuerStand = (daten) => comfy.lauscher.get('previs_bridge.stand')({ detail: daten });
const geladen = (daten) => comfy.lauscher.get('previs_bridge.geladen')({ detail: daten });
const fehler = (daten) => comfy.lauscher.get('execution_error')({ detail: daten });

// ---------------------------------------------------------------------------------------------

test('Die Erweiterung meldet sich mit Namen, zwei Einstellungen und drei Lauschern an', () => {
  assert.equal(comfy.erweiterungen.length, 1);
  assert.equal(erweiterung.name, 'PrevisStudio.PrevisBridge');
  assert.deepEqual(
    erweiterung.settings.map((e) => [e.id, e.type, e.defaultValue]),
    [
      [START, 'boolean', true],
      [MELDUNGEN, 'boolean', true],
    ],
  );
  for (const eintrag of erweiterung.settings) assert.ok(eintrag.name.length > 10);
  // Rubrik und Abschnitt im Einstellungsdialog: ausgeschrieben, sonst zeigt ComfyUI die Kennung »PrevisBridge«.
  for (const eintrag of erweiterung.settings) assert.deepEqual(eintrag.category.slice(0, 2), ['Previs Bridge', 'Verbindung']);
  assert.equal(new Set(erweiterung.settings.map((e) => e.category.join('/'))).size, 2);
  assert.deepEqual([...comfy.lauscher.keys()].sort(), ['execution_error', 'previs_bridge.geladen', 'previs_bridge.stand']);
});

test('Die Bridge-Node erhält den Knopf „Verbindung prüfen“, der nicht gespeichert und nicht gesendet wird', async () => {
  zuruecksetzen();
  const node = bridgeNode('standard');
  await erweiterung.nodeCreated(node, comfy.app);
  const knopf = node.widgets.find((w) => w.type === 'button');
  assert.equal(knopf.name, 'Verbindung prüfen');
  assert.equal(knopf.serialize, false);
  assert.equal(knopf.options.serialize, false);

  const andere = { comfyClass: 'KSampler', widgets: [], addWidget: () => assert.fail('Fremde Nodes bleiben unberührt') };
  await erweiterung.nodeCreated(andere, comfy.app);
});

test('„Verbindung prüfen“ zeigt den Stand des Kanals und die Adresse für den Editor', async () => {
  zuruecksetzen();
  const node = bridgeNode('standard');
  await erweiterung.nodeCreated(node, comfy.app);
  const knopf = node.widgets.find((w) => w.type === 'button');

  comfy.antwort.daten.channels = [stand()];
  await knopf.callback();
  assert.deepEqual(comfy.abfragen, ['/previs_bridge/v1/status']);
  assert.equal(comfy.meldungen[0].severity, 'success');
  assert.equal(comfy.meldungen[0].summary, 'Previs Bridge');
  for (const teil of ['Kanal „standard“', 'Stand 000004', '12 Frames (0–11)', '24 fps', '1280×720', 'rgb, depth', 'http://127.0.0.1:8189']) assert.ok(comfy.meldungen[0].detail.includes(teil), teil);

  zuruecksetzen();
  comfy.antwort.daten = { listening: null, channels: [stand({ name: 'anderer' })] };
  await knopf.callback();
  assert.equal(comfy.meldungen[0].severity, 'warn');
  assert.ok(comfy.meldungen[0].detail.includes('Im Kanal „standard“ liegt noch kein Referenzstand'));
  assert.ok(comfy.meldungen[0].detail.includes('„anderer“'));
  assert.ok(comfy.meldungen[0].detail.includes('eigene Port des Bridge-Servers ist nicht geöffnet'));

  zuruecksetzen();
  comfy.antwort = { ok: false, status: 404, daten: {} };
  await knopf.callback();
  assert.equal(comfy.meldungen[0].severity, 'error');
  assert.ok(comfy.meldungen[0].detail.includes('404'));

  zuruecksetzen();
  comfy.antwort = new Error('Netz weg');
  await knopf.callback();
  assert.equal(comfy.meldungen[0].severity, 'error');
  assert.ok(comfy.meldungen[0].detail.includes('Netz weg'));
});

test('Kanalnamen: dieselbe Schreibweise wie im Editor und im Bridge-Server', async () => {
  for (const [name, erwartet] of KANALNAMEN) {
    zuruecksetzen();
    const node = bridgeNode(name);
    await erweiterung.nodeCreated(node, comfy.app);
    await node.widgets.find((w) => w.type === 'button').callback();
    assert.ok(comfy.meldungen[0].detail.includes(`Im Kanal „${erwartet}“ liegt`), `${JSON.stringify(name)} → ${comfy.meldungen[0].detail}`);
  }
});

test('Ein neuer Stand wird gemeldet; ohne passende Node sagt die Meldung das', async () => {
  zuruecksetzen();
  comfy.app.rootGraph.nodes = [bridgeNode('Standard')];
  await neuerStand(stand());
  assert.equal(comfy.meldungen.length, 1);
  assert.equal(comfy.meldungen[0].severity, 'info');
  assert.ok(comfy.meldungen[0].detail.includes('Neuer Referenzstand aus Previs Studio'));
  assert.ok(comfy.meldungen[0].detail.includes('Stand 000004'));
  assert.ok(!comfy.meldungen[0].detail.includes('enthält keine'));
  assert.deepEqual(comfy.gestartet, []);

  zuruecksetzen();
  comfy.app.rootGraph.nodes = [bridgeNode('anderer')];
  await neuerStand(stand());
  assert.ok(comfy.meldungen[0].detail.includes('enthält keine Previs-Bridge-Node für diesen Kanal'));

  zuruecksetzen();
  comfy.einstellungen[MELDUNGEN] = false;
  await neuerStand(stand());
  assert.equal(comfy.meldungen.length, 0);

  zuruecksetzen();
  await neuerStand({ name: 'standard' }); // unvollständige Nachricht: wird übergangen
  await neuerStand(undefined);
  assert.equal(comfy.meldungen.length, 0);
});

test('Auf Wunsch des Editors startet der geöffnete Workflow – genau einmal je Stand', async () => {
  zuruecksetzen();
  comfy.app.rootGraph.nodes = [bridgeNode('standard')];
  await neuerStand(stand({ run: true }));
  assert.deepEqual(comfy.gestartet, [[0, 1]]);
  assert.equal(comfy.meldungen.at(-1).severity, 'success');
  assert.ok(comfy.meldungen.at(-1).detail.includes('auf Wunsch des Editors gestartet'));

  // Ein zweites geöffnetes Fenster erhält dieselbe Nachricht und startet nicht noch einmal.
  await neuerStand(stand({ run: true }));
  assert.deepEqual(comfy.gestartet, [[0, 1]]);
  // Der nächste Stand startet wieder.
  await neuerStand(stand({ run: true, revision: '000005' }));
  assert.deepEqual(comfy.gestartet, [[0, 1], [0, 1]]);
});

test('Kein Start, wenn er abgeschaltet ist, die Node fehlt, stummgeschaltet oder überbrückt ist', async () => {
  zuruecksetzen();
  comfy.app.rootGraph.nodes = [bridgeNode('standard')];
  comfy.einstellungen[START] = false;
  await neuerStand(stand({ run: true }));
  assert.deepEqual(comfy.gestartet, []);
  assert.equal(comfy.meldungen[0].severity, 'warn');
  assert.ok(comfy.meldungen[0].detail.includes('in den Einstellungen von Previs Bridge abgeschaltet'));

  for (const nodes of [[], [bridgeNode('anderer')], [bridgeNode('standard', 2)], [bridgeNode('standard', 4)], [{ comfyClass: 'LoadImage', mode: 0, widgets: [{ name: 'kanal', value: 'standard' }] }]]) {
    zuruecksetzen();
    comfy.app.rootGraph.nodes = nodes;
    await neuerStand(stand({ run: true }));
    assert.deepEqual(comfy.gestartet, []);
    assert.equal(comfy.meldungen[0].severity, 'warn');
    assert.ok(comfy.meldungen[0].detail.includes('nicht gestartet'), comfy.meldungen[0].detail);
  }
});

test('Bridge-Nodes in Untergraphen zählen mit; ältere Oberflächen mit app.graph._nodes ebenso', async () => {
  zuruecksetzen();
  comfy.app.rootGraph.nodes = [{ comfyClass: 'Subgraph', mode: 0, subgraph: { nodes: [{ type: 'PrevisBridge', mode: 0, widgets: [{ name: 'kanal', value: 'Standard' }] }] } }];
  await neuerStand(stand({ run: true }));
  assert.deepEqual(comfy.gestartet, [[0, 1]]);

  zuruecksetzen();
  const rootGraph = comfy.app.rootGraph;
  delete comfy.app.rootGraph;
  comfy.app.graph = { _nodes: [bridgeNode('standard')] };
  try {
    await neuerStand(stand({ run: true, revision: '000009' }));
    assert.deepEqual(comfy.gestartet, [[0, 1]]);
  } finally {
    delete comfy.app.graph;
    comfy.app.rootGraph = rootGraph;
  }
});

test('Scheitert der Start, erscheint eine Fehlermeldung statt einer Ausnahme', async () => {
  zuruecksetzen();
  comfy.app.rootGraph.nodes = [bridgeNode('standard')];
  comfy.startFehler = new Error('Workflow ungültig');
  await neuerStand(stand({ run: true, revision: '000010' }));
  assert.equal(comfy.meldungen.at(-1).severity, 'error');
  assert.ok(comfy.meldungen.at(-1).detail.includes('Workflow ungültig'));
});

test('„Stand geladen“ wird gemeldet – außer die Meldungen sind abgeschaltet', async () => {
  zuruecksetzen();
  geladen({ channel: 'standard', revision: '000004', outputs: ['rgb', 'mask'], frames: 12, fps: 24 });
  assert.equal(comfy.meldungen[0].severity, 'info');
  for (const teil of ['Kanal „standard“', 'Stand 000004 geladen', 'rgb, mask', '12 Frames', '24 fps']) assert.ok(comfy.meldungen[0].detail.includes(teil), teil);

  zuruecksetzen();
  geladen({ channel: 'standard', revision: '000004', outputs: [], frames: 1, fps: 24 });
  assert.ok(comfy.meldungen[0].detail.includes('kein Bildausgang verbunden'));
  assert.ok(comfy.meldungen[0].detail.includes('1 Frame,'));

  zuruecksetzen();
  comfy.einstellungen[MELDUNGEN] = false;
  geladen({ channel: 'standard', revision: '000004', outputs: ['rgb'], frames: 12, fps: 24 });
  assert.equal(comfy.meldungen.length, 0);
});

test('Scheitert die Bridge-Node, erscheint ihr Grund sofort als Meldung – Fehler anderer Nodes bleiben ComfyUI überlassen', () => {
  // So meldet ComfyUI einen Fehler bei der Ausführung (Ereignis „execution_error“).
  const ereignis = (zusatz = {}) => ({
    prompt_id: 'c7bd2dc8',
    node_id: '1',
    node_type: 'PrevisBridge',
    executed: [],
    exception_message: 'Im Kanal „niemand“ liegt noch kein Referenzstand. In Previs Studio im Exportdialog das Ziel „ComfyUI“ wählen und senden.\n',
    exception_type: 'RuntimeError',
    traceback: [],
    ...zusatz,
  });
  zuruecksetzen();
  fehler(ereignis());
  assert.equal(comfy.meldungen.length, 1);
  assert.equal(comfy.meldungen[0].severity, 'error');
  assert.equal(comfy.meldungen[0].summary, 'Previs Bridge');
  assert.equal(comfy.meldungen[0].detail, 'Im Kanal „niemand“ liegt noch kein Referenzstand. In Previs Studio im Exportdialog das Ziel „ComfyUI“ wählen und senden.');
  assert.ok(comfy.meldungen[0].life >= 10000, 'lange genug zum Lesen');

  // Die Meldungen über Stände lassen sich abschalten, Fehler nicht.
  zuruecksetzen();
  comfy.einstellungen[MELDUNGEN] = false;
  fehler(ereignis({ node_id: '12:3' })); // Node in einem Untergraphen
  assert.equal(comfy.meldungen.length, 1);

  zuruecksetzen();
  fehler(ereignis({ node_type: 'KSampler', exception_message: 'CUDA out of memory' }));
  fehler(ereignis({ exception_message: '  \n' }));
  fehler(ereignis({ exception_message: undefined }));
  fehler(undefined);
  assert.equal(comfy.meldungen.length, 0);
});

test('Ohne Meldungs- und Einstellungsdienst der Oberfläche arbeitet die Erweiterung weiter', async () => {
  zuruecksetzen();
  const dienst = comfy.app.extensionManager;
  const ausgaben = [];
  const log = console.log;
  comfy.app.extensionManager = undefined;
  console.log = (...teile) => ausgaben.push(teile.join(' '));
  try {
    comfy.app.rootGraph.nodes = [bridgeNode('standard')];
    await neuerStand(stand({ run: true, revision: '000011' }));
  } finally {
    console.log = log;
    comfy.app.extensionManager = dienst;
  }
  assert.deepEqual(comfy.gestartet, [[0, 1]]); // Vorgabe der Einstellung: Start erlaubt
  assert.ok(ausgaben.some((zeile) => zeile.includes('[Previs Bridge]') && zeile.includes('gestartet')));
});
