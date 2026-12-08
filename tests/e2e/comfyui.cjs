/* eslint-disable no-console */
/**
 * Prüfung gegen eine echte ComfyUI-Installation: der Editor im Browser, das Custom-Node-Paket
 * „Previs Bridge“ in einem laufenden ComfyUI und dessen Oberfläche – der ganze Weg vom Senden bis
 * zu den Ausgängen der Node in einer echten Ausführung.
 *
 *   PREVIS_COMFYUI=/pfad/zu/ComfyUI npm run test:comfyui
 *
 * Umgebungsvariablen:
 *   PREVIS_COMFYUI          Ordner der ComfyUI-Installation (enthält main.py). Pflicht.
 *   PREVIS_COMFYUI_PYTHON   Python mit den Paketen von ComfyUI. Vorgabe: venv bzw. .venv im Ordner,
 *                           sonst python3.
 *   PREVIS_COMFYUI_ARGS     Startoptionen für ComfyUI, Vorgabe „--cpu“ (die Prüfung braucht weder
 *                           Modelle noch Grafikkarte).
 *   PREVIS_URL              Adresse eines laufenden Editors; sonst startet ein Entwicklungsserver.
 *   PREVIS_BILDER           vorhandener Ordner, in dem Bildschirmfotos abgelegt werden.
 *   PREVIS_NUR=<Text>       nur Abschnitte, deren Titel den Text enthält (der Start läuft immer).
 *
 * Die Installation selbst bleibt unberührt: ComfyUI startet mit einem eigenen, leeren Arbeitsordner
 * (--base-directory) und auf freien Ports. In dessen Ordner custom_nodes kopiert die Prüfung das
 * Paket – so, wie es die Anleitung beschreibt – und zwei Hilfs-Nodes (comfyui/tests/pruefnodes),
 * mit denen sich die Ausgänge in der echten Ausführung genau vergleichen lassen.
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const H = require('./hilfen.cjs');

const PAKET = path.join(H.ROOT, 'comfyui', 'previs_bridge');
const PRUEFNODES = path.join(H.ROOT, 'comfyui', 'tests', 'pruefnodes');
/** Ausgänge der Node „Previs Bridge“ in ihrer Reihenfolge. */
const AUSGAENGE = ['rgb', 'depth', 'pose', 'mask', 'normal', 'object_id', 'contour', 'lineart', 'canny', 'fps', 'frame_count', 'width', 'height', 'info'];
const TYPEN = ['IMAGE', 'IMAGE', 'IMAGE', 'MASK', 'IMAGE', 'IMAGE', 'IMAGE', 'IMAGE', 'IMAGE', 'FLOAT', 'INT', 'INT', 'INT', 'STRING'];
/** Durchläufe des Editors und ihr Ordner im Export. */
const DURCHLAEUFE = ['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId', 'contour', 'lineart', 'canny'];
const FRAMES = [0, 1, 2, 3, 4, 5];

const sha256 = (daten) => crypto.createHash('sha256').update(daten).digest('hex');
const bildName = (ordner, frame) => `${ordner}/frame_${String(frame).padStart(6, '0')}.png`;
const warte = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Prüfsumme der Farbwerte (RGB, 8 Bit) einer PNG-Datei – so muss die Node das Bild als IMAGE liefern. */
function farbSumme(png) {
  const bild = H.lesePng(png);
  const n = bild.width * bild.height;
  const out = Buffer.alloc(n * 3);
  for (let i = 0, p = 0, q = 0; i < n; i++, p += 4) {
    out[q++] = bild.data[p];
    out[q++] = bild.data[p + 1];
    out[q++] = bild.data[p + 2];
  }
  return sha256(out);
}

/** Prüfsumme der Graustufen (8 Bit) einer PNG-Datei – so muss die Node das Bild als MASK liefern. */
function grauSumme(png) {
  const bild = H.lesePng(png);
  const n = bild.width * bild.height;
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i++) out[i] = bild.data[i * 4];
  return sha256(out);
}

/** Prüfsumme der Graustufen in 16 Bit (höchstwertiges Byte zuerst) – für Depth in voller Auflösung der Werte. */
function grau16Summe(png) {
  const { PNG } = require('pngjs');
  const bild = PNG.sync.read(H.puffer(png), { skipRescale: true });
  const n = bild.width * bild.height;
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) out.writeUInt16BE(bild.data[i * 4], i * 2);
  return sha256(out);
}

/** Liest eine Videodatei aus, ohne sie zu dekodieren: Container, Codec, Größe und die Zeitstempel aller Bilder. */
async function leseVideo(daten) {
  const mb = require('mediabunny');
  const input = new mb.Input({ source: new mb.BufferSource(H.puffer(daten)), formats: mb.ALL_FORMATS });
  try {
    const spur = (await input.getVideoTracks())[0];
    const zeiten = [];
    for await (const p of new mb.EncodedPacketSink(spur).packets()) zeiten.push(p.timestamp);
    return { mime: await input.getMimeType(), codec: await spur.getCodec(), breite: await spur.getCodedWidth(), hoehe: await spur.getCodedHeight(), zeiten: zeiten.sort((a, b) => a - b) };
  } finally {
    input.dispose();
  }
}

function freierPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function dateienUnter(ordner, vor = '') {
  if (!fs.existsSync(ordner)) return [];
  return fs
    .readdirSync(ordner, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? dateienUnter(path.join(ordner, e.name), `${vor}${e.name}/`) : [`${vor}${e.name}`]))
    .sort();
}

/** Kopiert einen Ordner ohne die Zwischenablage von Python – wie beim Kopieren aus einem frischen Checkout. */
function kopiere(von, nach) {
  fs.cpSync(von, nach, { recursive: true, filter: (quelle) => path.basename(quelle) !== '__pycache__' });
}

// ---------------------------------------------------------------------------------------------
// ComfyUI starten und ansprechen
// ---------------------------------------------------------------------------------------------

function findePython(ordner) {
  const kandidaten = [
    process.env.PREVIS_COMFYUI_PYTHON,
    path.join(ordner, 'venv', 'bin', 'python'),
    path.join(ordner, '.venv', 'bin', 'python'),
    path.join(ordner, 'venv', 'Scripts', 'python.exe'),
    path.join(ordner, '.venv', 'Scripts', 'python.exe'),
    'python3',
    'python',
  ].filter(Boolean);
  for (const programm of kandidaten) {
    if (path.isAbsolute(programm) && !fs.existsSync(programm)) continue;
    const r = spawnSync(programm, ['-c', 'import torch, aiohttp, numpy, PIL; print(torch.__version__)'], { encoding: 'utf8' });
    if (r.status === 0) return { programm, torch: r.stdout.trim() };
    if (programm === process.env.PREVIS_COMFYUI_PYTHON) {
      throw new Error(`PREVIS_COMFYUI_PYTHON (${programm}) bringt die Pakete von ComfyUI nicht mit: ${String(r.stderr || r.error || '').trim().split('\n').pop()}`);
    }
  }
  return null;
}

/**
 * Startet ComfyUI mit eigenem Arbeitsordner. `optionen.env` setzt Umgebungsvariablen des Pakets,
 * `optionen.args` weitere Startoptionen (zum Beispiel --enable-cors-header).
 */
function starteComfy(installation, python, arbeitsordner, optionen = {}) {
  const args = ['main.py', '--listen', '127.0.0.1', '--port', String(optionen.port), '--base-directory', arbeitsordner, '--disable-auto-launch', ...(optionen.start ?? []), ...(optionen.args ?? [])];
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1' };
  for (const name of Object.keys(env)) if (name.startsWith('PREVIS_BRIDGE_')) delete env[name];
  Object.assign(env, optionen.env ?? {});
  const kind = spawn(python, args, { cwd: installation, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let protokoll = '';
  let beendet = false;
  const ende = new Promise((resolve) =>
    kind.once('exit', (code) => {
      beendet = true;
      resolve(code);
    }),
  );
  const stop = async () => {
    if (beendet) return;
    kind.kill('SIGTERM');
    const zeit = setTimeout(() => kind.kill('SIGKILL'), 10000);
    await ende;
    clearTimeout(zeit);
  };
  const url = `http://127.0.0.1:${optionen.port}`;
  return new Promise((resolve, reject) => {
    const zeit = setTimeout(() => {
      kind.kill('SIGKILL');
      reject(new Error(`ComfyUI ist nicht innerhalb von fünf Minuten gestartet. Letzte Zeilen:\n${protokoll.trim().split('\n').slice(-12).join('\n')}`));
    }, 300000);
    const lies = (d) => {
      protokoll += String(d).replace(/\u001b\[[0-9;]*m/g, '');
      if (protokoll.includes(`To see the GUI go to: ${url}`)) {
        clearTimeout(zeit);
        resolve({ url, protokoll: () => protokoll, stop });
      }
    };
    kind.stdout.on('data', lies);
    kind.stderr.on('data', lies);
    kind.once('error', (e) => {
      clearTimeout(zeit);
      reject(new Error(`ComfyUI ließ sich nicht starten (${python}): ${e.message}`));
    });
    kind.once('exit', (code) => {
      clearTimeout(zeit);
      reject(new Error(`ComfyUI hat sich beim Start beendet (${code}). Letzte Zeilen:\n${protokoll.trim().split('\n').slice(-12).join('\n')}`));
    });
  });
}

async function hole(url) {
  const antwort = await fetch(url);
  const text = await antwort.text();
  let daten = null;
  try {
    daten = JSON.parse(text);
  } catch {
    daten = null;
  }
  return { status: antwort.status, typ: antwort.headers.get('content-type') ?? '', text, daten };
}

/** Reiht einen Workflow (API-Format) ein. */
async function reihe(comfy, workflow) {
  const antwort = await fetch(`${comfy.url}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: workflow, client_id: 'previs-pruefung' }) });
  const daten = await antwort.json().catch(() => ({}));
  return { status: antwort.status, id: daten.prompt_id ?? null, fehler: daten.error ?? null, nodeFehler: daten.node_errors ?? {} };
}

/** Wartet, bis ein eingereihter Workflow beendet ist, und liefert seinen Eintrag im Verlauf von ComfyUI. */
async function warteAufLauf(comfy, id, timeout = 120000) {
  const ende = Date.now() + timeout;
  while (Date.now() < ende) {
    const r = await hole(`${comfy.url}/history/${id}`);
    const eintrag = r.daten && r.daten[id];
    if (eintrag && eintrag.status && (eintrag.status.completed || eintrag.status.status_str === 'error')) {
      const meldungen = eintrag.status.messages ?? [];
      const fehler = meldungen.find((m) => m[0] === 'execution_error');
      const zwischenspeicher = meldungen.filter((m) => m[0] === 'execution_cached').flatMap((m) => m[1].nodes ?? []);
      return { ok: eintrag.status.status_str === 'success', fehler: fehler ? String(fehler[1].exception_message ?? '').trim() : null, fehlerNode: fehler ? String(fehler[1].node_id) : null, ausgaben: eintrag.outputs ?? {}, ausZwischenspeicher: zwischenspeicher.map(String) };
    }
    await warte(250);
  }
  throw new Error(`Der Workflow ${id} ist nicht innerhalb von ${Math.round(timeout / 1000)} Sekunden fertig geworden.`);
}

/** Reiht ein, wartet und liefert das Ergebnis; ein abgelehnter Workflow erscheint als Fehler. */
async function fuehreAus(comfy, workflow, timeout) {
  const r = await reihe(comfy, workflow);
  if (!r.id) return { ok: false, fehler: `abgelehnt: ${JSON.stringify(r.fehler ?? r.nodeFehler).slice(0, 400)}`, ausgaben: {}, ausZwischenspeicher: [], id: null };
  return { ...(await warteAufLauf(comfy, r.id, timeout)), id: r.id };
}

/** Was die Prüfsenke abgenommen hat: Name des Ausgangs → Beschreibung. */
function abgenommen(lauf, nodeId, namen) {
  const roh = lauf.ausgaben?.[nodeId]?.previs_pruefung?.[0];
  if (!roh) return {};
  const werte = JSON.parse(roh);
  return Object.fromEntries(namen.map((name, i) => [name, werte['wert' + (i + 1)]]));
}

/** Bridge-Node und Prüfsenke für die genannten Ausgänge. */
function senkenWorkflow(kanal, namen, eingaben = {}) {
  const abnehmer = {};
  namen.forEach((name, i) => {
    abnehmer['wert' + (i + 1)] = ['1', AUSGAENGE.indexOf(name)];
  });
  return { 1: { class_type: 'PrevisBridge', inputs: { kanal, stand: 'aktuell', maske: '', kamera: '', ...eingaben } }, 2: { class_type: 'PrevisPruefSenke', inputs: abnehmer } };
}

// ---------------------------------------------------------------------------------------------
// Ablauf
// ---------------------------------------------------------------------------------------------

async function main() {
  const installation = process.env.PREVIS_COMFYUI ? path.resolve(process.env.PREVIS_COMFYUI) : '';
  if (!installation || !fs.existsSync(path.join(installation, 'main.py'))) {
    console.error(
      'Diese Prüfung braucht eine ComfyUI-Installation:\n\n  PREVIS_COMFYUI=/pfad/zu/ComfyUI npm run test:comfyui\n\n' +
        (installation ? `Im Ordner ${installation} liegt keine main.py.\n` : '') +
        'Mit PREVIS_COMFYUI_PYTHON lässt sich das Python der Installation angeben (Vorgabe: venv bzw. .venv im Ordner, sonst python3).\n' +
        'Die Installation bleibt unberührt – ComfyUI startet mit einem eigenen, leeren Arbeitsordner.',
    );
    process.exit(2);
  }
  const python = findePython(installation);
  if (!python) {
    console.error('Kein Python mit den Paketen von ComfyUI gefunden (torch, aiohttp, numpy, Pillow). Bitte mit PREVIS_COMFYUI_PYTHON angeben.');
    process.exit(2);
  }
  const startOptionen = (process.env.PREVIS_COMFYUI_ARGS ?? '--cpu').split(/\s+/).filter(Boolean);
  const bilderAblage = process.env.PREVIS_BILDER && fs.existsSync(process.env.PREVIS_BILDER) ? path.join(process.env.PREVIS_BILDER, 'comfyui') : null;
  if (bilderAblage) fs.mkdirSync(bilderAblage, { recursive: true });

  let fehler = 0;
  let anzahl = 0;
  const check = (titel, ok, detail = '') => {
    anzahl++;
    if (!ok) fehler++;
    console.log(`  ${ok ? '✔' : '✘'} ${titel}${detail ? ` – ${detail}` : ''}`);
  };
  /** Prüfung aus benannten Teilbedingungen: Im Fehlerfall nennt die Zeile, welche nicht erfüllt sind. */
  const checkTeile = (titel, teile, detail = '') => {
    const offen = Object.keys(teile).filter((k) => !teile[k]);
    check(titel, offen.length === 0, offen.length ? `nicht erfüllt: ${offen.join('; ')}${detail ? ` · ${detail}` : ''}` : detail);
  };
  const nur = process.env.PREVIS_NUR ?? '';
  const abschnitt = async (titel, lauf) => {
    if (nur && !titel.includes(nur)) return;
    console.log(`\n── ${titel}`);
    try {
      await lauf();
    } catch (e) {
      check(`Abschnitt „${titel}“ läuft ohne Abbruch durch`, false, e && e.message ? e.message.split('\n')[0] : String(e));
    }
  };

  // Arbeitsordner: das Paket so, wie die Anleitung es beschreibt, dazu die Hilfs-Nodes der Prüfung
  const arbeitsordner = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-comfyui-'));
  for (const name of ['custom_nodes', 'input', 'output', 'temp', 'user', 'models']) fs.mkdirSync(path.join(arbeitsordner, name));
  kopiere(PAKET, path.join(arbeitsordner, 'custom_nodes', 'previs_bridge'));
  kopiere(PRUEFNODES, path.join(arbeitsordner, 'custom_nodes', 'previs_pruefnodes'));
  const ablage = path.join(arbeitsordner, 'input', 'previs_bridge');
  const paketVersion = /__version__ = "([^"]+)"/.exec(fs.readFileSync(path.join(PAKET, '__init__.py'), 'utf8'))?.[1] ?? '?';

  const playwright = H.ladePlaywright();
  const server = await H.starteServer();
  const browser = await H.starteBrowser(playwright);
  let comfy = null;
  try {
    console.log('Prüfung gegen ein echtes ComfyUI');
    console.log(`Installation: ${installation} · Python: ${python.programm} (PyTorch ${python.torch}) · Startoptionen: ${startOptionen.join(' ') || '–'}`);
    console.log(`Editor: ${server.url}${server.extern ? '' : ' (eigener Entwicklungsserver)'}`);

    const port = await freierPort();
    const bridgePort = await freierPort();
    const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
    comfy = await starteComfy(installation, python.programm, arbeitsordner, { port, start: startOptionen, env: { PREVIS_BRIDGE_PORT: String(bridgePort) } });
    const system = (await hole(`${comfy.url}/system_stats`)).daten?.system ?? {};
    const comfyVersion = String(system.comfyui_version ?? '');

    // --- Der Editor ------------------------------------------------------------------------------
    const { page, konsole } = await H.oeffneApp(browser, server.url);
    const h = {
      konsole,
      ev: (fn, arg) => page.evaluate(fn, arg),
      tid: (id) => page.locator(`[data-testid="${id}"]`),
      wait: (ms) => page.waitForTimeout(ms),
      exportiere: (patch, size) => page.evaluate(([p, s]) => window.__abnahme.exportiere(p, s), [patch, size]),
    };
    const text = async (id) => (await h.tid(id).innerText()).replace(/\s+/g, ' ').trim();
    const feld = async (id, wert) => {
      const f = h.tid(id);
      await f.click();
      await f.fill(String(wert));
      await f.press('Enter');
      await h.wait(120);
    };
    /** Dieselben Werkzeuge, mit denen die KI-Anbindung den Editor bedient – hier zum Aufbau der Szene. */
    const werkzeug = (name, args = {}) =>
      page.evaluate(async ([n, a]) => (await window.__previs.mcp.executeTool(n, a, { client: 'Prüfung', signal: new AbortController().signal, attachments: [], readOnly: false, openFileJob: null })).data, [name, args]);
    const verbindung = async (zustand, timeout = 30000) => {
      await page.waitForSelector(`[data-testid="bridge-status"][data-state="${zustand}"]`, { timeout });
      return { text: await text('bridge-status'), code: await h.tid('bridge-status').getAttribute('data-code') };
    };
    const pruefeVerbindung = async (zustand = 'ok') => {
      await h.tid('bridge-check').click();
      await h.wait(250);
      return verbindung(zustand);
    };
    const sende = async (timeout = 240000) => {
      await h.ev(() => window.__previs.exportFlow.resetExportState());
      await h.wait(150);
      await h.tid('export-start').click();
      await page.waitForSelector('[data-testid="export-result"]', { timeout });
      const e = h.tid('export-result');
      return { status: await e.getAttribute('data-status'), art: await e.getAttribute('data-kind'), stand: await e.getAttribute('data-revision'), text: await text('export-result') };
    };
    /** Vergebliche Verbindungsversuche meldet der Browser in der Konsole; das sind keine Fehler der Anwendung. */
    const erwarteteNetzfehler = () => {
      for (let i = konsole.length - 1; i >= 0; i--) if (/Failed to load resource|net::ERR_|CORS policy|Access to fetch/.test(konsole[i])) konsole.splice(i, 1);
    };
    const oeffneDialog = async () => {
      if ((await h.tid('export-dialog').count()) > 0) return;
      await h.tid('menu-project').click();
      await h.wait(150);
      await h.tid('menu-comfyui').click();
      await page.waitForSelector('[data-testid="export-dialog"]');
    };

    // Szene: eine winkende Figur, eine Kiste, die in sechs Bildern durchs Bild fährt, eine zweite Kamera
    const KANAL = 'Echt Probe';
    const SLUG = 'echt_probe';
    await werkzeug('new_project', { discard_changes: true, name: 'ComfyUI Probe' });
    await werkzeug('update_scene', { output: { aspect: '16:9', width: 640, height: 360 } });
    await werkzeug('add_objects', {
      objects: [
        { kind: 'figure', name: 'Anna', pose: 'wave', floor_position: [0.7, 0, 0] },
        { kind: 'box', name: 'Kiste', floor_position: [-2.2, 0, 0], color: '#c8502a' },
        { kind: 'camera', name: 'Seite', position: [4.6, 1.5, 0.4], look_at_id: 'Anna', focal_length_mm: 35 },
      ],
    });
    await werkzeug('set_timeline', { duration_s: 0.25, fps: 24 });
    await werkzeug('set_keyframes', {
      keyframes: [
        { id: 'Kiste', frame: 0, position: [-2.2, 0.5, 0] },
        { id: 'Kiste', frame: 5, position: [-0.7, 0.5, 0], interpolation: 'linear' },
      ],
      go_to_frame: 2,
    });
    await werkzeug('update_export_settings', {
      passes: DURCHLAEUFE,
      range: { mode: 'all' },
      cameras: { mode: 'active' },
      depth: { bit_depth: 16, fit: true },
      mask: { layers: [{ name: 'Figur', ids: ['Anna'] }, { name: 'Kiste', ids: ['Kiste'] }] },
    });
    await werkzeug('select_objects', { ids: [] });
    await h.ev(([adresse, kanal]) => window.__previs.bridge.updateBridgeSettings({ address: adresse, channel: kanal, token: '', run: false }), [bridgeUrl, KANAL]);
    const hauptkamera = await h.ev(() => {
      const s = window.__previs.store.useStore.getState();
      return s.doc.nodes[s.doc.activeCameraId].name;
    });

    /** Prüfsummen der sechs Bilder eines Ordners aus einem Export des Editors. */
    const summen = (exportiert, ordner, summe = farbSumme) => FRAMES.map((f) => summe(exportiert.files[bildName(ordner, f)]));
    const gleich = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    /** Was die Node für einen Export aller Durchläufe liefern muss: Prüfsummen je Ausgang, aus den PNG-Dateien des Editors gebildet. */
    const soll = (exportiert) => {
      const je = (ordner, summe) => summen(exportiert, ordner, summe);
      return {
        rgb: je('rgb', farbSumme),
        depth16: je('depth', grau16Summe),
        pose: je('pose', farbSumme),
        mask: je('mask_figur', grauSumme),
        maskKiste: je('mask_kiste', grauSumme),
        normal: je('normal', farbSumme),
        object_id: je('object_id', farbSumme),
        contour: je('contour', farbSumme),
        lineart: je('lineart', farbSumme),
        canny: je('canny', farbSumme),
      };
    };

    await abschnitt('Start: ComfyUI lädt das Paket', async () => {
      const log = comfy.protokoll();
      const zeile = log.split('\n').find((z) => z.includes('[Previs Bridge] Version')) ?? '';
      checkTeile(
        `ComfyUI ${comfyVersion} startet mit dem Paket im Ordner custom_nodes; das Startprotokoll nennt Version, Adresse für den Editor und Ablage`,
        {
          'Zeile des Pakets': zeile.includes(`[Previs Bridge] Version ${paketVersion} bereit. Adresse für den Editor: ${bridgeUrl} · Ablage: ${ablage}`),
          'kein fehlgeschlagener Import': !/IMPORT FAILED/.test(log) && !/Traceback/.test(log),
          'keine Warnung des Pakets': !/\[Previs Bridge\].*(nicht nutzbar|ließen sich nicht|konnte nicht)/.test(log),
          'ComfyUI-Version bekannt': /^\d+\.\d+/.test(comfyVersion),
        },
        // Ohne add_on_prompt_handler (ältere ComfyUI-Versionen) legt das Paket den Stand erst bei der Ausführung fest und sagt das im Protokoll.
        `${zeile.replace(/^.*\[Previs Bridge\] /, '').trim()} · Der Stand wird ${log.includes('bietet keine Festlegung beim Einreihen') ? 'bei der Ausführung' : 'beim Einreihen'} festgelegt`,
      );

      const info = (await hole(`${comfy.url}/object_info/PrevisBridge`)).daten?.PrevisBridge;
      checkTeile(
        'Die Node „Previs Bridge“ ist in ComfyUI angemeldet: vier Eingabefelder, 14 Ausgänge in der dokumentierten Reihenfolge und mit den dokumentierten Typen',
        {
          'Node vorhanden': !!info,
          Eingänge: !!info && JSON.stringify(info.input_order) === JSON.stringify({ required: ['kanal', 'stand'], optional: ['maske', 'kamera'], hidden: ['prompt', 'unique_id'] }),
          'Namen der Ausgänge': !!info && JSON.stringify(info.output_name) === JSON.stringify(AUSGAENGE),
          'Typen der Ausgänge': !!info && JSON.stringify(info.output) === JSON.stringify(TYPEN),
          'Name und Kategorie': !!info && info.display_name === 'Previs Bridge (Previs Studio)' && info.category === 'Previs Studio' && info.output_node === false,
        },
        info ? `${info.display_name} · ${info.python_module}` : 'object_info kennt die Node nicht',
      );

      const erweiterungen = (await hole(`${comfy.url}/extensions`)).daten ?? [];
      const skript = await hole(`${comfy.url}/extensions/previs_bridge/previs_bridge.js`);
      const vorlagen = (await hole(`${comfy.url}/api/workflow_templates`)).daten ?? {};
      const vorlage = await hole(`${comfy.url}/api/workflow_templates/previs_bridge/previs_bridge_vorschau.json`);
      const sprachen = (await hole(`${comfy.url}/api/i18n`)).daten ?? {};
      // Die Oberfläche sucht die Hilfeseite zuerst in ihrer Sprache (…/PrevisBridge/en.md), dann die allgemeine.
      const hilfe = await hole(`${comfy.url}/extensions/previs_bridge/docs/PrevisBridge.md`);
      const hilfeJeSprache = await hole(`${comfy.url}/extensions/previs_bridge/docs/PrevisBridge/en.md`);
      const hinweise = info ? [...Object.values(info.input.required ?? {}), ...Object.values(info.input.optional ?? {})].map((eingang) => eingang[1]?.tooltip ?? '') : [];
      checkTeile(
        'ComfyUI liefert die Erweiterung der Oberfläche, die drei Beispielworkflows als Vorlagen und die deutsche Hilfeseite der Node aus; Übersetzungen, die die deutschen Texte der Node verdrängen würden, bringt das Paket nicht mit',
        {
          Erweiterung: erweiterungen.includes('/extensions/previs_bridge/previs_bridge.js') && skript.status === 200 && skript.text === fs.readFileSync(path.join(PAKET, 'web', 'previs_bridge.js'), 'utf8'),
          Vorlagen: JSON.stringify([...(vorlagen.previs_bridge ?? [])].sort()) === JSON.stringify(['previs_bridge_controlnet_sd15', 'previs_bridge_video_wan_vace', 'previs_bridge_vorschau']) && vorlage.status === 200 && Array.isArray(vorlage.daten?.nodes),
          'Hilfeseite auf Deutsch': hilfe.status === 200 && hilfe.text.includes('Stellt die Referenzbilder bereit'),
          'keine Hilfeseite je Sprache': hilfeJeSprache.status !== 200 || hilfeJeSprache.typ.includes('text/html'),
          'keine Übersetzungsdateien': !JSON.stringify(sprachen).includes('PrevisBridge'),
          'Beschreibung und Hinweistexte auf Deutsch': !!info && String(info.description).startsWith('Stellt die Referenzbilder bereit') && hinweise.length === 4 && hinweise.every((text) => text.length > 20) && hinweise[0].startsWith('Kanal, an den der Editor sendet'),
        },
        `Vorlagen: ${(vorlagen.previs_bridge ?? []).join(', ')}`,
      );

      const eigen = (await hole(`${bridgeUrl}/previs_bridge/v1/status`)).daten ?? {};
      const ueberComfy = (await hole(`${comfy.url}/previs_bridge/v1/status`)).daten ?? {};
      checkTeile(
        'Der Bridge-Server antwortet auf seinem eigenen Port und auf dem Port von ComfyUI und nennt die umgebende ComfyUI-Instanz',
        {
          'eigener Port': eigen.ok === true && eigen.bridge?.version === paketVersion && eigen.listening === bridgeUrl,
          'Port von ComfyUI': ueberComfy.ok === true && ueberComfy.bridge?.version === paketVersion,
          'ComfyUI erkannt': eigen.comfyui?.running === true && eigen.comfyui.port === port && eigen.comfyui.version === comfyVersion && eigen.comfyui.clients === 0,
          'noch kein Kanal': Array.isArray(eigen.channels) && eigen.channels.length === 0,
        },
        `ComfyUI ${eigen.comfyui?.version} an Port ${eigen.comfyui?.port}, ${eigen.comfyui?.clients} Fenster`,
      );
    });

    // Ergebnisse, die spätere Abschnitte brauchen
    let export1 = null;

    await abschnitt('Editor: verbinden und senden', async () => {
      await oeffneDialog();
      let v = await verbindung('ok');
      checkTeile(
        'Der Exportdialog meldet „Verbunden“ und nennt die Version des Pakets und die des echten ComfyUI',
        {
          Verbunden: v.text.includes('Verbunden') && v.text.includes(`Previs Bridge ${paketVersion}`),
          'ComfyUI-Version': v.text.includes(`in ComfyUI ${comfyVersion}`),
          'leerer Kanal': v.text.includes(`Im Kanal „${SLUG}“ liegt noch kein Stand`),
        },
        v.text.slice(0, 150),
      );

      export1 = await h.exportiere({ target: 'zip' });
      const e = await sende();
      checkTeile(
        'Senden aller neun Durchläufe: „Übertragung abgeschlossen“ – Stand 000001 mit sechs Bildern je Ausgang',
        {
          abgeschlossen: e.status === 'done' && e.art === 'comfyui' && e.stand === '000001',
          'Kanal und Adresse': e.text.includes(`Kanal „${SLUG}“ · Stand 000001`) && e.text.includes(bridgeUrl),
          'Angaben für den Workflow': e.text.includes('6 Bilder je Ausgang') && e.text.includes('640 × 360') && e.text.includes('24 Bilder/s'),
        },
        e.text.slice(0, 200),
      );

      // Ablage im Eingabeordner von ComfyUI: derselbe Inhalt wie ein Export des Editors
      const ordner = path.join(ablage, SLUG, '000001');
      const liegen = dateienUnter(ordner);
      const bilder = Object.keys(export1.files).filter((n) => n.endsWith('.png'));
      const abweichend = bilder.filter((n) => !liegen.includes(n) || !fs.readFileSync(path.join(ordner, n)).equals(H.puffer(export1.files[n])));
      checkTeile(
        'Der Stand liegt vollständig im Eingabeordner von ComfyUI (input/previs_bridge/<kanal>/<stand>) – Bild für Bild dieselben Dateien wie ein Export des Editors',
        {
          'zehn Bildordner mit je sechs Bildern': bilder.length === 60 && ['rgb', 'depth', 'pose', 'mask_figur', 'mask_kiste', 'normal', 'object_id', 'contour', 'lineart', 'canny'].every((o) => FRAMES.every((f) => liegen.includes(bildName(o, f)))),
          'Dateien gleich': abweichend.length === 0,
          Metadaten: liegen.includes('metadata.json') && liegen.includes('LIESMICH.txt'),
          'nichts Halbes': dateienUnter(ablage).every((n) => n.startsWith(`${SLUG}/000001/`) || !/\.png$/.test(n)),
        },
        `${liegen.length} Dateien in ${path.relative(arbeitsordner, ordner)}${abweichend.length ? ` · abweichend: ${abweichend.slice(0, 3).join(', ')}` : ''}`,
      );
      v = await pruefeVerbindung();
      check('Der Status zeigt danach den Stand des Kanals', (await h.tid('bridge-channel-state').getAttribute('data-revision')) === '000001' && v.text.includes('Stand 000001') && v.text.includes('6 Frames (0–5)') && v.text.includes('ComfyUI Probe'), v.text.slice(0, 220));
    });

    await abschnitt('Ausführung: die Node im echten ComfyUI', async () => {
      if (!export1) throw new Error('Ohne gesendeten Stand lässt sich die Ausführung nicht prüfen.');
      const erwartet = soll(export1);

      // --- Alle Ausgänge, genau verglichen --------------------------------------------------------
      let lauf = await fuehreAus(comfy, senkenWorkflow(KANAL, AUSGAENGE));
      let w = abgenommen(lauf, '2', AUSGAENGE);
      const form = (name) => JSON.stringify(w[name]?.shape);
      const bildAusgaenge = ['rgb', 'pose', 'normal', 'object_id', 'contour', 'lineart', 'canny'];
      checkTeile(
        'Ein Workflow mit der Bridge-Node läuft im echten ComfyUI durch; alle neun Bildausgänge kommen als Stapel der sechs Frames an – Bildpunkt für Bildpunkt wie die PNG-Dateien des Editors',
        {
          'Lauf erfolgreich': lauf.ok,
          'Bilder [6, 360, 640, 3] als float32': ['depth', ...bildAusgaenge].every((n) => form(n) === '[6,360,640,3]' && w[n].dtype === 'torch.float32' && w[n].min >= 0 && w[n].max <= 1),
          'Maske [6, 360, 640]': form('mask') === '[6,360,640]' && w.mask?.dtype === 'torch.float32',
          ...Object.fromEntries(bildAusgaenge.map((n) => [`${n} gleich`, JSON.stringify(w[n]?.sha8) === JSON.stringify(erwartet[n])])),
          'Maske der ersten Ebene gleich': JSON.stringify(w.mask?.sha8) === JSON.stringify(erwartet.mask),
          'Depth in 16 Bit gleich': JSON.stringify(w.depth?.sha16) === JSON.stringify(erwartet.depth16),
          'Frames verschieden': new Set(w.rgb?.sha8 ?? []).size === 6,
        },
        lauf.ok ? `${Object.keys(w).length} Ausgänge abgenommen` : String(lauf.fehler),
      );
      checkTeile(
        'Bildrate, Bildzahl, Bildgröße und Beschreibung des Stands kommen als FLOAT, INT und STRING an',
        {
          fps: w.fps === 24,
          frame_count: w.frame_count === 6,
          Bildgröße: w.width === 640 && w.height === 360,
          info: typeof w.info === 'string' && w.info.includes('Projekt „ComfyUI Probe“') && w.info.includes(`Kanal ${SLUG}`) && w.info.includes('Stand 000001') && w.info.includes(`Kamera „${hauptkamera}“`) && w.info.includes('6 Frames (0–5)') && w.info.includes('24 fps') && w.info.includes('640×360'),
        },
        String(w.info ?? '').slice(0, 170),
      );

      lauf = await fuehreAus(comfy, senkenWorkflow(KANAL, ['mask'], { maske: 'Kiste' }));
      w = abgenommen(lauf, '2', ['mask']);
      check('Das Feld „maske“ wählt die Maskenebene', lauf.ok && JSON.stringify(w.mask?.sha8) === JSON.stringify(erwartet.maskKiste) && JSON.stringify(erwartet.maskKiste) !== JSON.stringify(erwartet.mask), lauf.ok ? '' : String(lauf.fehler));

      // --- Mit den Nodes von ComfyUI: Bilder speichern, Maske umwandeln, leeres Bild in Bildgröße und Bildzahl ---
      lauf = await fuehreAus(comfy, {
        1: { class_type: 'PrevisBridge', inputs: { kanal: KANAL, stand: 'aktuell', maske: '', kamera: '' } },
        2: { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'previs_pruefung/rgb' } },
        3: { class_type: 'MaskToImage', inputs: { mask: ['1', 3] } },
        4: { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: 'previs_pruefung/maske' } },
        5: { class_type: 'EmptyImage', inputs: { width: ['1', 11], height: ['1', 12], batch_size: ['1', 10], color: 0 } },
        6: { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: 'previs_pruefung/leer' } },
        7: { class_type: 'PreviewAny', inputs: { source: ['1', 13] } },
      });
      const gespeichert = (id) => (lauf.ausgaben?.[id]?.images ?? []).map((b) => path.join(arbeitsordner, b.type === 'temp' ? 'temp' : 'output', b.subfolder ?? '', b.filename));
      const rgbDateien = gespeichert('2');
      const maskenDateien = gespeichert('4');
      const leereDateien = gespeichert('6');
      const vorhanden = (liste) => liste.length === 6 && liste.every((d) => fs.existsSync(d));
      const anzeige = JSON.stringify(lauf.ausgaben?.['7'] ?? {});
      checkTeile(
        'Die Ausgänge passen an die Nodes von ComfyUI: „Save Image“ schreibt die sechs RGB-Bilder unverändert, „Convert Mask to Image“ die Maske; Bildgröße und Bildzahl steuern „EmptyImage“, die Beschreibung erscheint in „Preview as Text“',
        {
          'Lauf erfolgreich': lauf.ok,
          'RGB pixelgleich gespeichert': vorhanden(rgbDateien) && JSON.stringify(rgbDateien.map((d) => farbSumme(fs.readFileSync(d)))) === JSON.stringify(erwartet.rgb),
          'Maske als Bild gespeichert': vorhanden(maskenDateien) && JSON.stringify(maskenDateien.map((d) => grauSumme(fs.readFileSync(d)))) === JSON.stringify(erwartet.mask),
          'leere Bilder in Größe und Zahl des Stands': vorhanden(leereDateien) && leereDateien.every((d) => H.pngKopf(fs.readFileSync(d)).width === 640 && H.pngKopf(fs.readFileSync(d)).height === 360),
          'Beschreibung angezeigt': anzeige.includes('Stand 000001') && anzeige.includes('ComfyUI Probe'),
        },
        lauf.ok ? `${rgbDateien.length + maskenDateien.length + leereDateien.length} Dateien im Ausgabeordner von ComfyUI` : String(lauf.fehler),
      );

      // --- Kein neuer Stand: ComfyUI rechnet die Node nicht erneut ---------------------------------
      const erster = await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb', 'info']));
      const zweiter = await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb', 'info']));
      checkTeile(
        'Ohne neuen Stand rechnet ComfyUI die Bridge-Node beim nächsten Lauf nicht erneut',
        { 'beide Läufe erfolgreich': erster.ok && zweiter.ok, 'Node aus dem Zwischenspeicher': zweiter.ausZwischenspeicher.includes('1') },
        `aus dem Zwischenspeicher: ${zweiter.ausZwischenspeicher.join(', ') || '–'}`,
      );

      // --- Ein Stand je Ausführung: Der Editor sendet während des Laufs ---------------------------
      // Node 1 lädt sofort, Node 4 erst nach der Wartezeit von Node 2 – in dieser Zeit kommt der neue Stand an.
      const mitWartezeit = {
        1: { class_type: 'PrevisBridge', inputs: { kanal: KANAL, stand: 'aktuell', maske: '', kamera: '' } },
        2: { class_type: 'PrevisPruefWarte', inputs: { sekunden: 12, text: '', nach: ['1', 13] } },
        3: { class_type: 'PrevisPruefSenke', inputs: { wert1: ['1', 0], wert2: ['1', 13] } },
        4: { class_type: 'PrevisBridge', inputs: { kanal: KANAL, stand: 'aktuell', maske: ['2', 0], kamera: '' } },
        5: { class_type: 'PrevisPruefSenke', inputs: { wert1: ['4', 2], wert2: ['4', 13] } },
      };
      await werkzeug('update_objects', { updates: [{ id: 'Anna', position: [1.3, 0, 0.4] }] });
      const export2 = await h.exportiere({ target: 'zip' });
      const erwartet2 = soll(export2);
      const eingereiht = await reihe(comfy, mitWartezeit);
      await warte(1500);
      const gesendet = await sende();
      const laeuftNoch = ((await hole(`${comfy.url}/queue`)).daten?.queue_running ?? []).some((eintrag) => eintrag[1] === eingereiht.id);
      const waehrend = eingereiht.id ? await warteAufLauf(comfy, eingereiht.id, 120000) : { ok: false, fehler: 'abgelehnt', ausgaben: {} };
      const a = abgenommen(waehrend, '3', ['rgb', 'info']);
      const b = abgenommen(waehrend, '5', ['pose', 'info']);
      const danach = await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb', 'pose', 'info']));
      const d = abgenommen(danach, '2', ['rgb', 'pose', 'info']);
      checkTeile(
        'Ein Stand je Ausführung: Sendet der Editor während des Laufs einen neuen Stand, liefern beide Bridge-Nodes weiter den Stand vom Einreihen; erst der nächste Lauf verwendet den neuen',
        {
          'neuer Stand kam an, während der Lauf noch lief': gesendet.status === 'done' && gesendet.stand === '000002' && laeuftNoch,
          'Lauf erfolgreich': waehrend.ok,
          'erste Node: Stand 000001': String(a.info).includes('Stand 000001') && JSON.stringify(a.rgb?.sha8) === JSON.stringify(erwartet.rgb),
          'zweite Node nach der Wartezeit: Stand 000001': String(b.info).includes('Stand 000001') && JSON.stringify(b.pose?.sha8) === JSON.stringify(erwartet.pose),
          'nächster Lauf: Stand 000002': danach.ok && String(d.info).includes('Stand 000002') && JSON.stringify(d.rgb?.sha8) === JSON.stringify(erwartet2.rgb) && JSON.stringify(d.pose?.sha8) === JSON.stringify(erwartet2.pose),
          'Stände unterscheiden sich': JSON.stringify(erwartet.rgb) !== JSON.stringify(erwartet2.rgb),
        },
        `während des Laufs: ${String(a.info).match(/Stand \d+/)?.[0]} / ${String(b.info).match(/Stand \d+/)?.[0]} · danach: ${String(d.info).match(/Stand \d+/)?.[0]}${waehrend.ok ? '' : ` · ${waehrend.fehler}`}`,
      );
      const fest = await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb', 'info'], { stand: '000001' }));
      const f = abgenommen(fest, '2', ['rgb', 'info']);
      check('Eine Nummer im Feld „stand“ hält einen früheren Stand fest', fest.ok && String(f.info).includes('Stand 000001') && JSON.stringify(f.rgb?.sha8) === JSON.stringify(erwartet.rgb), fest.ok ? '' : String(fest.fehler));

      // --- Mehrere Kameras in einem Stand ----------------------------------------------------------
      const export3 = await h.exportiere({ target: 'zip', passes: Object.fromEntries(DURCHLAEUFE.map((p) => [p, p === 'rgb'])), cameras: { mode: 'multi', ids: null } });
      await werkzeug('update_export_settings', { passes: ['rgb'], cameras: { mode: 'multi', ids: [hauptkamera, 'Seite'] } });
      const beide = await h.exportiere({ target: 'zip' });
      const dritter = await sende();
      const ordnerVon = (name) => beide.kameras.find((k) => k.name === name)?.folder ?? '';
      const proKamera = (name) => FRAMES.map((fr) => farbSumme(beide.files[`${ordnerVon(name)}/${bildName('rgb', fr)}`]));
      const ohneAngabe = abgenommen(await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb', 'info'])), '2', ['rgb', 'info']);
      const perName = abgenommen(await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb', 'info'], { kamera: 'Seite' })), '2', ['rgb', 'info']);
      const perNummer = abgenommen(await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb'], { kamera: '2' })), '2', ['rgb']);
      checkTeile(
        'Mehrere Kameras in einem Stand: Das Feld „kamera“ wählt die Kamera nach Name oder Nummer, leer bedeutet die erste',
        {
          'Stand mit zwei Kameras gesendet': dritter.status === 'done' && dritter.stand === '000003' && beide.kameras.length === 2 && !!export3,
          'leer: erste Kamera': JSON.stringify(ohneAngabe.rgb?.sha8) === JSON.stringify(proKamera(hauptkamera)) && String(ohneAngabe.info).includes(`Kamera „${hauptkamera}“`),
          'Name: „Seite“': JSON.stringify(perName.rgb?.sha8) === JSON.stringify(proKamera('Seite')) && String(perName.info).includes('Kamera „Seite“'),
          'Nummer: 2': JSON.stringify(perNummer.rgb?.sha8) === JSON.stringify(proKamera('Seite')),
          'Kameras zeigen Verschiedenes': JSON.stringify(proKamera('Seite')) !== JSON.stringify(proKamera(hauptkamera)),
        },
        `${dritter.text.slice(0, 110)}`,
      );

      // --- Fehlermeldungen der Node im echten ComfyUI -----------------------------------------------
      const unbekannteKamera = await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb'], { kamera: 'Drohne' }));
      const fehlenderDurchlauf = await fuehreAus(comfy, senkenWorkflow(KANAL, ['depth']));
      const leererKanal = await fuehreAus(comfy, senkenWorkflow('Niemand', ['rgb']));
      const falscherStand = await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb'], { stand: 'gestern' }));
      checkTeile(
        'Fehler der Node erscheinen in ComfyUI als verständliche Meldung an der Node: unbekannte Kamera, nicht gesendeter Durchlauf, leerer Kanal, unbrauchbare Angabe im Feld „stand“',
        {
          'unbekannte Kamera': !unbekannteKamera.ok && unbekannteKamera.fehlerNode === '1' && String(unbekannteKamera.fehler).includes('Die Kamera „Drohne“ ist im Stand 000003') && String(unbekannteKamera.fehler).includes('„Seite“'),
          'fehlender Durchlauf': !fehlenderDurchlauf.ok && String(fehlenderDurchlauf.fehler).includes('Der Ausgang „depth“ ist verbunden') && String(fehlenderDurchlauf.fehler).includes('Im Editor im Exportdialog diesen Durchlauf einschalten'),
          'leerer Kanal': !leererKanal.ok && String(leererKanal.fehler).includes('Im Kanal „niemand“ liegt noch kein Referenzstand') && String(leererKanal.fehler).includes(`„${SLUG}“`),
          'Feld „stand“': !falscherStand.ok && String(falscherStand.fehler).includes('Im Feld „stand“ steht „gestern“'),
        },
        `„${String(unbekannteKamera.fehler).slice(0, 120)}“`,
      );

      // Für die folgenden Abschnitte wieder eine Kamera und die Durchläufe der Vorschau
      await werkzeug('update_export_settings', { passes: ['rgb', 'depth', 'pose', 'mask'], cameras: { mode: 'active' } });

      // --- Derselbe Weg über die KI-Anbindung: run_export mit dem Ziel ComfyUI ---------------------
      await page.keyboard.press('Escape');
      await h.wait(200);
      const exportKi = await h.exportiere({ target: 'zip' });
      // Der Editor meldet den Start sofort; auf das Ende wartet sonst der MCP-Server mit get_export_status.
      let ki = await werkzeug('run_export', { target: 'comfyui' });
      for (let i = 0; i < 400 && ki?.status === 'running'; i++) {
        await warte(250);
        ki = await werkzeug('get_export_status');
      }
      const nachKi = await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb', 'depth', 'pose', 'mask', 'info']));
      const k = abgenommen(nachKi, '2', ['rgb', 'depth', 'pose', 'mask', 'info']);
      checkTeile(
        'Auch das Werkzeug der KI-Anbindung (run_export mit dem Ziel ComfyUI) überträgt an das echte ComfyUI; die Node liefert diesen Stand',
        {
          'Ergebnis des Werkzeugs': ki?.status === 'done' && ki.target === 'comfyui' && ki.result?.channel === SLUG && ki.result?.revision === '000004' && ki.result?.address === bridgeUrl,
          'Lauf erfolgreich': nachKi.ok,
          'Bilder gleich': gleich(k.rgb?.sha8, summen(exportKi, 'rgb')) && gleich(k.depth?.sha16, summen(exportKi, 'depth', grau16Summe)) && gleich(k.pose?.sha8, summen(exportKi, 'pose')) && gleich(k.mask?.sha8, summen(exportKi, 'mask_figur', grauSumme)),
          'Stand 000004': String(k.info).includes('Stand 000004'),
        },
        `Kanal ${ki?.result?.channel} · Stand ${ki?.result?.revision}${nachKi.ok ? '' : ` · ${nachKi.fehler}`}`,
      );
    });

    await abschnitt('Oberfläche von ComfyUI', async () => {
      const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: bilderAblage ? 2 : 1 });
      const cpage = await context.newPage();
      const meldungen = [];
      cpage.on('console', (m) => {
        if ((m.type() === 'error' || m.type() === 'warning') && /previs/i.test(m.text())) meldungen.push(`${m.type()}: ${m.text().slice(0, 200)}`);
      });
      cpage.on('pageerror', (e) => {
        if (/previs/i.test(`${e.message} ${e.stack ?? ''}`)) meldungen.push(`Ausnahme: ${e.message}`);
      });
      try {
        await cpage.goto(`${comfy.url}/`, { waitUntil: 'load' });
        await cpage.waitForFunction(() => window.app && (window.app.rootGraph || window.app.graph) && window.app.extensionManager && window.LiteGraph, null, { timeout: 180000 });
        await cpage.waitForFunction(() => (window.app.extensions ?? []).some((e) => e.name === 'PrevisStudio.PrevisBridge') && !!window.LiteGraph.registered_node_types.PrevisBridge, null, { timeout: 60000 }).catch(() => {});
        await cpage.waitForTimeout(1500);
        const oberflaeche = await cpage.evaluate(() => {
          const app = window.app;
          const lies = (id) => {
            try {
              return app.extensionManager.setting.get(id);
            } catch (e) {
              return `Fehler: ${e.message}`;
            }
          };
          return {
            version: window.__COMFYUI_FRONTEND_VERSION__ ?? null,
            erweiterung: (app.extensions ?? []).some((e) => e.name === 'PrevisStudio.PrevisBridge'),
            node: !!window.LiteGraph.registered_node_types.PrevisBridge,
            start: lies('PrevisBridge.Verbindung.StartErlauben'),
            meldungen: lies('PrevisBridge.Verbindung.Meldungen'),
          };
        });
        checkTeile(
          'Die Oberfläche von ComfyUI lädt die Erweiterung des Pakets ohne Fehlermeldung; Node und Einstellungen sind angemeldet',
          { 'Erweiterung angemeldet': oberflaeche.erweiterung, 'Node bekannt': oberflaeche.node, 'Einstellungen mit Vorgabe „ein“': oberflaeche.start === true && oberflaeche.meldungen === true, 'keine Meldung in der Konsole': meldungen.length === 0 },
          meldungen.slice(0, 2).join(' | '),
        );

        /** Lädt einen Workflow in die Oberfläche und beschreibt seine Nodes. */
        const lade = (datei) =>
          cpage.evaluate(async (workflow) => {
            const app = window.app;
            await app.loadGraphData(workflow);
            await new Promise((r) => setTimeout(r, 600));
            const graph = app.rootGraph ?? app.graph;
            const nodes = (graph.nodes ?? graph._nodes ?? []).map((n) => ({
              id: String(n.id),
              typ: n.comfyClass ?? n.type,
              bekannt: !!window.LiteGraph.registered_node_types[n.type],
              modus: n.mode,
              widgets: (n.widgets ?? []).map((w) => ({ name: w.name, anzeige: w.label ?? w.name, typ: w.type, wert: typeof w.value === 'object' ? null : w.value })),
            }));
            const p = await app.graphToPrompt();
            return { nodes, prompt: p.output, gespeichert: (p.workflow.nodes ?? []).map((n) => ({ id: String(n.id), typ: n.type, widgets: n.widgets_values ?? null })) };
          }, JSON.parse(fs.readFileSync(path.join(PAKET, 'example_workflows', datei), 'utf8')));
        /**
         * Misst die Anordnung des geladenen Workflows so, wie die Oberfläche sie zeichnet: Überdecken sich Nodes,
         * verdeckt eine Node einen Gruppentitel, passt der Titel in seine Gruppe, ist der Text der Notiz abgeschnitten?
         */
        const anordnung = async () => {
          await cpage.evaluate(() => {
            const app = window.app;
            const graph = app.rootGraph ?? app.graph;
            const notiz = (graph.nodes ?? graph._nodes ?? []).find((n) => n.type === 'MarkdownNote');
            // Die Notiz in voller Größe ins Bild holen – stark verkleinert zeichnet die Oberfläche ihren Text nicht.
            app.canvas.ds.scale = 1;
            app.canvas.ds.offset[0] = 140 - (notiz ? notiz.pos[0] : 0);
            app.canvas.ds.offset[1] = 160 - (notiz ? notiz.pos[1] : 0);
            app.canvas.setDirty(true, true);
          });
          await cpage.waitForTimeout(700);
          return cpage.evaluate(() => {
            const graph = window.app.rootGraph ?? window.app.graph;
            const titel = window.LiteGraph.NODE_TITLE_HEIGHT ?? 30;
            const nodes = (graph.nodes ?? graph._nodes ?? []).map((n) => ({ name: n.title || n.type, r: [n.pos[0], n.pos[1] - titel, n.size[0], n.size[1] + titel] }));
            const stift = document.createElement('canvas').getContext('2d');
            const gruppen = (graph.groups ?? graph._groups ?? []).map((g) => {
              stift.font = `${g.font_size ?? 24}px Inter, Arial, sans-serif`;
              return { name: g.title, r: [g.pos[0], g.pos[1], g.size[0], g.size[1]], titel: g.titleHeight ?? (g.font_size ?? 24) * 1.4, breite: stift.measureText(g.title).width };
            });
            const schneiden = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
            const maengel = [];
            nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => schneiden(a.r, b.r) && maengel.push(`„${a.name}“ und „${b.name}“ überdecken sich`)));
            for (const g of gruppen) {
              for (const n of nodes) if (schneiden(n.r, [g.r[0], g.r[1], g.r[2], g.titel])) maengel.push(`„${n.name}“ verdeckt den Titel der Gruppe „${g.name}“`);
              if (g.breite + 24 > g.r[2]) maengel.push(`der Titel der Gruppe „${g.name}“ ist breiter als die Gruppe`);
            }
            const notizen = [...document.querySelectorAll('.comfy-markdown .tiptap')].map((e) => ({ hoch: e.clientHeight, ueber: e.scrollHeight - e.clientHeight }));
            for (const notiz of notizen) if (notiz.ueber > 2) maengel.push(`der Text der Notiz ist um ${notiz.ueber} Bildpunkte abgeschnitten`);
            return { maengel, nodes: nodes.length, gruppen: gruppen.length, notizen: notizen.filter((n) => n.hoch > 40).length };
          });
        };
        /** Holt den ganzen Workflow ins Bild – für das Übersichtsfoto, wahlweise ohne die Übersichtskarte der Oberfläche. */
        const zeigeGanz = (karte) =>
          cpage.evaluate(async (mitKarte) => {
            const app = window.app;
            const graph = app.rootGraph ?? app.graph;
            const titel = window.LiteGraph.NODE_TITLE_HEIGHT ?? 30;
            const flaechen = [
              ...(graph.nodes ?? graph._nodes ?? []).map((n) => [n.pos[0], n.pos[1] - titel, n.size[0], n.size[1] + titel]),
              ...(graph.groups ?? graph._groups ?? []).map((g) => [g.pos[0], g.pos[1], g.size[0], g.size[1]]),
            ];
            const links = Math.min(...flaechen.map((f) => f[0]));
            const oben = Math.min(...flaechen.map((f) => f[1]));
            const breite = Math.max(...flaechen.map((f) => f[0] + f[2])) - links;
            const hoehe = Math.max(...flaechen.map((f) => f[1] + f[3])) - oben;
            // Frei ist, was Seitenleiste und Kopfzeile der Oberfläche nicht belegen.
            const frei = { x: 96, y: 124, b: window.innerWidth - 124, h: window.innerHeight - 152 };
            const massstab = Math.min(1, frei.b / breite, frei.h / hoehe);
            try {
              await app.extensionManager.setting.set('Comfy.Minimap.Visible', mitKarte);
            } catch {
              /* ältere Oberflächen kennen die Einstellung nicht */
            }
            app.canvas.ds.scale = massstab;
            app.canvas.ds.offset[0] = (frei.x + (frei.b - breite * massstab) / 2) / massstab - links;
            app.canvas.ds.offset[1] = (frei.y + (frei.h - hoehe * massstab) / 2) / massstab - oben;
            app.canvas.setDirty(true, true);
          }, karte);
        const schliesseDialoge = async () => {
          for (let i = 0; i < 3; i++) {
            await cpage.keyboard.press('Escape');
            await cpage.waitForTimeout(150);
          }
        };
        const zeigt = (stueck, timeout = 20000) =>
          cpage
            .waitForFunction((t) => document.body.innerText.includes(t), stueck, { timeout })
            .then(() => true)
            .catch(() => false);

        // --- Beispielworkflow „Vorschau“ --------------------------------------------------------------
        await schliesseDialoge();
        const vorschau = await lade('previs_bridge_vorschau.json');
        await schliesseDialoge();
        const geordnet = { 'Vorschau': await anordnung() };
        const bridgeNode = vorschau.nodes.find((n) => n.typ === 'PrevisBridge');
        const bridgePrompt = Object.values(vorschau.prompt).find((n) => n.class_type === 'PrevisBridge');
        const bridgeGespeichert = vorschau.gespeichert.find((n) => n.typ === 'PrevisBridge');
        checkTeile(
          'Der Beispielworkflow „Vorschau“ lässt sich in ComfyUI laden: Alle Nodes sind bekannt, die Bridge-Node zeigt ihre vier Felder und den Knopf „Verbindung prüfen“',
          {
            'alle Nodes bekannt': vorschau.nodes.length === 10 && vorschau.nodes.every((n) => n.bekannt),
            'vier Felder mit den Vorgaben': !!bridgeNode && JSON.stringify(bridgeNode.widgets.filter((w) => w.typ !== 'button').map((w) => [w.name, w.wert])) === JSON.stringify([['kanal', 'standard'], ['stand', 'aktuell'], ['maske', ''], ['kamera', '']]),
            Knopf: !!bridgeNode && bridgeNode.widgets.some((w) => w.typ === 'button' && w.name === 'Verbindung prüfen'),
            'Knopf wird nicht mitgesendet': !!bridgePrompt && JSON.stringify(Object.keys(bridgePrompt.inputs).sort()) === JSON.stringify(['kamera', 'kanal', 'maske', 'stand']),
            'Knopf wird nicht gespeichert': !!bridgeGespeichert && JSON.stringify(bridgeGespeichert.widgets) === JSON.stringify(['standard', 'aktuell', '', '']),
          },
          `${vorschau.nodes.length} Nodes: ${[...new Set(vorschau.nodes.map((n) => n.typ))].join(', ')}`,
        );

        // Kanal der Node auf den Kanal der Prüfung stellen – wie es ein Benutzer im Feld „kanal“ einträgt
        await cpage.evaluate((kanal) => {
          const graph = window.app.rootGraph ?? window.app.graph;
          const node = (graph.nodes ?? graph._nodes).find((n) => (n.comfyClass ?? n.type) === 'PrevisBridge');
          const widget = node.widgets.find((w) => w.name === 'kanal');
          widget.value = kanal;
          widget.callback?.(kanal);
        }, KANAL);

        // --- Der Editor sieht das geöffnete Fenster ----------------------------------------------------
        const status = (await hole(`${bridgeUrl}/previs_bridge/v1/status`)).daten ?? {};
        check('Der Bridge-Server zählt das geöffnete ComfyUI-Fenster', status.comfyui?.clients === 1, `${status.comfyui?.clients} Fenster`);

        // --- Knopf an der Node -------------------------------------------------------------------------
        await cpage.evaluate(() => {
          const graph = window.app.rootGraph ?? window.app.graph;
          const node = (graph.nodes ?? graph._nodes).find((n) => (n.comfyClass ?? n.type) === 'PrevisBridge');
          node.widgets.find((w) => w.name === 'Verbindung prüfen').callback();
        });
        const knopfMeldung = await zeigt(`Kanal „${SLUG}“: Stand 000004`);
        check('Der Knopf „Verbindung prüfen“ an der Node meldet in ComfyUI den Stand des Kanals und die Adresse für den Editor', knopfMeldung && (await zeigt(`Adresse für den Editor: ${bridgeUrl}`, 3000)), knopfMeldung ? '' : 'keine Meldung erschienen');

        // --- Senden ohne Startwunsch: Meldung in ComfyUI, kein Lauf ------------------------------------
        const verlaufIds = async () => Object.keys((await hole(`${comfy.url}/history`)).daten ?? {});
        await oeffneDialog();
        const vorher = await verlaufIds();
        const exportOhneStart = await h.exportiere({ target: 'zip' });
        const ohneStart = await sende();
        const hinweis = await zeigt('Neuer Referenzstand aus Previs Studio');
        await warte(1500);
        check(
          'Senden ohne Startwunsch: ComfyUI zeigt den neuen Stand an und startet nichts',
          ohneStart.status === 'done' && ohneStart.stand === '000005' && hinweis && (await verlaufIds()).length === vorher.length && ((await hole(`${comfy.url}/queue`)).daten?.queue_running ?? []).length === 0,
          ohneStart.text.slice(0, 120),
        );

        // --- „Nach dem Senden den in ComfyUI geöffneten Workflow ausführen“ -----------------------------
        // Die Szene ändert sich vorher, damit sich der neue Stand an seinen Bildern erkennen lässt.
        await werkzeug('update_objects', { updates: [{ id: 'Anna', position: [0.1, 0, -0.6] }] });
        await h.ev(() => window.__previs.bridge.updateBridgeSettings({ run: true }));
        await h.wait(300);
        const vPruef = await pruefeVerbindung();
        const exportStart = await h.exportiere({ target: 'zip' });
        const mitStart = await sende();
        const gestartet = await zeigt('Der Workflow wurde auf Wunsch des Editors gestartet');
        let neu = [];
        for (let i = 0; i < 80 && neu.length === 0; i++) {
          await warte(250);
          neu = (await verlaufIds()).filter((id) => !vorher.includes(id));
        }
        const laufVonSelbst = neu.length === 1 ? await warteAufLauf(comfy, neu[0], 180000) : { ok: false, fehler: `${neu.length} neue Läufe`, ausgaben: {} };
        const alleAusgaben = Object.values(laufVonSelbst.ausgaben ?? {}).flatMap((o) => Object.values(o).flat()).filter((o) => o && typeof o === 'object' && typeof o.filename === 'string');
        const videoEintrag = alleAusgaben.find((o) => /\.(mp4|webm|mkv|mov)$/i.test(o.filename));
        const videoDatei = videoEintrag ? path.join(arbeitsordner, videoEintrag.type === 'temp' ? 'temp' : 'output', videoEintrag.subfolder ?? '', videoEintrag.filename) : '';
        const video = videoDatei && fs.existsSync(videoDatei) ? await leseVideo(fs.readFileSync(videoDatei)) : null;
        const vorschauBilder = alleAusgaben.filter((o) => /\.png$/i.test(o.filename));
        const vorschauOrdner = (o) => path.join(arbeitsordner, o.type === 'temp' ? 'temp' : 'output', o.subfolder ?? '', o.filename);
        const vorschauSummen = vorschauBilder.map((o) => (fs.existsSync(vorschauOrdner(o)) ? farbSumme(fs.readFileSync(vorschauOrdner(o))) : ''));
        const enthaelt = (erwartet) => erwartet.every((summe) => vorschauSummen.includes(summe));
        // Die Beschreibung des Stands in »Geladener Stand« muss ohne Rollen zu lesen sein (Textfeld der Node).
        await cpage.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => (t.value ?? '').includes('Stand 000006')), null, { timeout: 10000 }).catch(() => {});
        const standText = await cpage.evaluate(() => [...document.querySelectorAll('textarea')].filter((t) => (t.value ?? '').startsWith('Previs Studio · Projekt')).map((t) => ({ ueber: t.scrollHeight - t.clientHeight, text: t.value })));
        checkTeile(
          '„Nach dem Senden den in ComfyUI geöffneten Workflow ausführen“: ComfyUI startet den geöffneten Beispielworkflow von selbst, und er läuft mit dem neuen Stand durch – Vorschaubilder für RGB, Depth und Pose, dazu ein Video mit der Bildrate des Editors',
          {
            'Editor: Startwunsch übermittelt': mitStart.status === 'done' && mitStart.stand === '000006' && mitStart.text.includes('ComfyUI wurde gebeten, den geöffneten Workflow auszuführen'),
            'Editor: kein Hinweis auf fehlendes Fenster': !vPruef.text.includes('kein ComfyUI-Fenster'),
            'ComfyUI: Meldung über den Start': gestartet,
            'genau ein neuer Lauf': neu.length === 1,
            'Lauf erfolgreich': laufVonSelbst.ok,
            '18 Vorschaubilder (RGB, Depth, Pose)': vorschauBilder.length === 18,
            'RGB- und Pose-Vorschau zeigen den neuen Stand': enthaelt(summen(exportStart, 'rgb')) && enthaelt(summen(exportStart, 'pose')),
            'nicht die Bilder des Stands davor': !gleich(summen(exportStart, 'rgb'), summen(exportOhneStart, 'rgb')) && !summen(exportOhneStart, 'rgb').some((summe) => vorschauSummen.includes(summe)),
            '„Geladener Stand“ nennt Stand 000006': JSON.stringify(laufVonSelbst.ausgaben ?? {}).includes('Stand 000006'),
            // Zeichnet eine Oberfläche den Text nicht in einem Textfeld, entfällt die Messung (steht dann in der Zeile darunter).
            ...(standText.length === 0 ? {} : { '„Geladener Stand“ zeigt den ganzen Text': standText.length === 1 && standText[0].ueber <= 2 && standText[0].text.includes('Stand 000006') }),
            'Video mit sechs Bildern in 640 × 360': !!video && video.zeiten.length === 6 && video.breite === 640 && video.hoehe === 360,
            'Video mit 24 Bildern je Sekunde': !!video && video.zeiten.every((z, i) => Math.abs(z - i / 24) < 0.002),
          },
          `${laufVonSelbst.ok ? '' : `${laufVonSelbst.fehler} · `}${vorschauBilder.length} Vorschaubilder · Video: ${video ? `${path.basename(videoDatei)}, ${video.codec}, ${video.zeiten.length} Bilder` : 'keines'}${standText.length === 0 ? ' · Textfeld von „Geladener Stand“ nicht gefunden' : ''}`,
        );
        if (bilderAblage) {
          await cpage.waitForTimeout(2500);
          await cpage.screenshot({ path: path.join(bilderAblage, 'vorschau-workflow.png') });
          // Übersicht für die Anleitung: der ganze Workflow nach dem Lauf, sobald die Meldungen der Oberfläche verschwunden sind.
          await cpage.waitForFunction(() => !/Der Workflow wurde auf Wunsch des Editors gestartet|Job queued/.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});
          await zeigeGanz(false);
          await cpage.waitForTimeout(1500);
          await cpage.screenshot({ path: path.join(bilderAblage, 'vorschau-uebersicht.png') });
          await zeigeGanz(true);
        }
        await h.ev(() => window.__previs.bridge.updateBridgeSettings({ run: false }));

        // --- Fehler der Node: Der Grund steht sofort als Meldung in ComfyUI -------------------------------
        const stelleKanal = (kanal) =>
          cpage.evaluate((name) => {
            const graph = window.app.rootGraph ?? window.app.graph;
            const node = (graph.nodes ?? graph._nodes).find((n) => (n.comfyClass ?? n.type) === 'PrevisBridge');
            const widget = node.widgets.find((w) => w.name === 'kanal');
            widget.value = name;
            widget.callback?.(name);
          }, kanal);
        await stelleKanal('Niemand');
        const vorFehler = await verlaufIds();
        await cpage.evaluate(() => window.app.queuePrompt(0, 1));
        const grund = await zeigt(`Im Kanal „niemand“ liegt noch kein Referenzstand. In Previs Studio im Exportdialog das Ziel „ComfyUI“ wählen und senden – oder im Feld „kanal“ einen dieser Kanäle eintragen: „${SLUG}“.`);
        let gescheitert = [];
        for (let i = 0; i < 40 && gescheitert.length === 0; i++) {
          await warte(250);
          gescheitert = (await verlaufIds()).filter((id) => !vorFehler.includes(id));
        }
        const fehlLauf = gescheitert.length === 1 ? await warteAufLauf(comfy, gescheitert[0], 30000) : { ok: true, fehler: '' };
        check(
          'Scheitert die Node (hier: Kanal ohne Stand), steht der Grund sofort als Meldung „Previs Bridge“ in ComfyUI – nicht erst unter „View details“',
          grund && !fehlLauf.ok && String(fehlLauf.fehler).includes('Im Kanal „niemand“ liegt noch kein Referenzstand'),
          grund ? '' : 'die Meldung ist nicht erschienen',
        );
        if (bilderAblage) await cpage.screenshot({ path: path.join(bilderAblage, 'fehlermeldung.png') });
        await stelleKanal(KANAL);

        // --- Die Beispielworkflows mit Modellen ---------------------------------------------------------
        const bekannteNodes = Object.keys((await hole(`${comfy.url}/object_info`)).daten ?? {});
        for (const [datei, name] of [
          ['previs_bridge_controlnet_sd15.json', 'ControlNet mit Stable Diffusion 1.5'],
          ['previs_bridge_video_wan_vace.json', 'Video mit Wan 2.1 VACE'],
        ]) {
          const w = await lade(datei);
          await schliesseDialoge();
          geordnet[name] = await anordnung();
          if (bilderAblage) await cpage.screenshot({ path: path.join(bilderAblage, `${datei.replace('.json', '')}.png`) });
          const klassen = [...new Set(Object.values(w.prompt).map((n) => n.class_type))];
          const antwort = await reihe(comfy, w.prompt);
          if (antwort.id) {
            // Die Modelle sind vorhanden: nicht rechnen lassen, nur die Annahme des Workflows zählt.
            await fetch(`${comfy.url}/queue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delete: [antwort.id] }) });
            await fetch(`${comfy.url}/interrupt`, { method: 'POST' });
          }
          const beanstandet = Object.entries(antwort.nodeFehler).flatMap(([id, n]) => (n.errors ?? []).map((e) => ({ id, klasse: n.class_type, art: e.type, eingang: e.extra_info?.input_name ?? '', text: `${e.message}: ${e.details}` })));
          const andere = beanstandet.filter((e) => e.art !== 'value_not_in_list');
          checkTeile(
            `Der Beispielworkflow „${name}“ lässt sich laden; ComfyUI kennt alle Nodes und nimmt alle Verbindungen und Einstellungen an – beanstandet werden höchstens fehlende Modelldateien`,
            {
              'alle Nodes in der Oberfläche bekannt': w.nodes.length > 5 && w.nodes.every((n) => n.bekannt),
              'alle Nodes im Server bekannt': klassen.every((k) => bekannteNodes.includes(k)),
              'Bridge-Node enthalten': klassen.includes('PrevisBridge'),
              'nur fehlende Modelle beanstandet': andere.length === 0 && (antwort.id !== null || beanstandet.length > 0),
              'Bridge-Node nicht beanstandet': !beanstandet.some((e) => e.klasse === 'PrevisBridge'),
            },
            antwort.id ? 'angenommen (Modelle vorhanden), Lauf wieder entfernt' : `fehlende Modelle: ${[...new Set(beanstandet.filter((e) => e.art === 'value_not_in_list').map((e) => `${e.klasse}.${e.eingang}`))].join(', ')}${andere.length ? ` · sonst: ${andere.slice(0, 2).map((e) => `${e.klasse}.${e.eingang} ${e.text}`).join(' | ').slice(0, 300)}` : ''}`,
          );
        }
        const maengel = Object.entries(geordnet).flatMap(([name, a]) => [...a.maengel.map((m) => `${name}: ${m}`), ...(a.notizen === 1 ? [] : [`${name}: ${a.notizen} Notizen gemessen statt einer`])]);
        check(
          'Anordnung der drei Beispielworkflows, gemessen in der Oberfläche von ComfyUI: Keine Nodes überdecken sich, kein Gruppentitel ist verdeckt oder zu breit, der Text der Notizen ist vollständig zu sehen',
          maengel.length === 0 && Object.keys(geordnet).length === 3,
          maengel.length ? maengel.slice(0, 4).join(' | ') : Object.entries(geordnet).map(([name, a]) => `${name}: ${a.nodes} Nodes, ${a.gruppen} ${a.gruppen === 1 ? 'Gruppe' : 'Gruppen'}`).join(' · '),
        );

        // --- Texte der Node in der Oberfläche ----------------------------------------------------------
        // ComfyUI bietet kein Deutsch an. Die Node zeigt deshalb in jeder Sprache ihre eigenen Texte: die Feldnamen
        // aus Anleitung und Fehlermeldungen, Beschreibung und Hilfeseite auf Deutsch.
        const hilfeAnfragen = [];
        const merkeHilfe = (antwort) => {
          if (antwort.url().includes('/extensions/previs_bridge/docs/')) hilfeAnfragen.push(`${antwort.status()} ${antwort.url().split('/extensions/previs_bridge/docs/')[1]}`);
        };
        cpage.on('response', merkeHilfe);
        const texte = await cpage.evaluate(async () => {
          const app = window.app;
          const graph = app.rootGraph ?? app.graph;
          const node = (graph.nodes ?? graph._nodes).find((n) => (n.comfyClass ?? n.type) === 'PrevisBridge');
          // Die Node an eine feste Stelle des Fensters holen, damit sie sich wie von Hand anklicken lässt.
          app.canvas.ds.scale = 1;
          app.canvas.ds.offset[0] = 320 - node.pos[0];
          app.canvas.ds.offset[1] = 320 - node.pos[1];
          app.canvas.setDirty(true, true);
          await new Promise((r) => setTimeout(r, 500));
          const flaeche = app.canvas.canvas.getBoundingClientRect();
          return {
            sprache: app.extensionManager.setting.get('Comfy.Locale'),
            felder: node.widgets.filter((w) => w.type !== 'button').map((w) => w.label ?? w.name),
            knopf: node.widgets.filter((w) => w.type === 'button').map((w) => w.label ?? w.name),
            beschreibung: window.LiteGraph.registered_node_types.PrevisBridge?.nodeData?.description ?? '',
            titel: [flaeche.left + 320 + 110, flaeche.top + 320 - (window.LiteGraph.NODE_TITLE_HEIGHT ?? 30) / 2],
          };
        });
        // Hilfeseite: Node anklicken, in der Seitenleiste den Reiter »Info« öffnen – so, wie es ein Benutzer tut.
        await cpage.mouse.click(texte.titel[0], texte.titel[1]);
        await cpage.waitForTimeout(900);
        let reiter = cpage.getByRole('tab', { name: 'Info', exact: true }).or(cpage.getByText('Info', { exact: true })).first();
        if ((await reiter.count()) === 0) {
          const knopf = cpage.getByRole('button', { name: 'Node Info' }).first();
          if ((await knopf.count()) > 0) await knopf.click().catch(() => {});
          await cpage.waitForTimeout(700);
          reiter = cpage.getByRole('tab', { name: 'Info', exact: true }).or(cpage.getByText('Info', { exact: true })).first();
        }
        let hilfeText = null;
        if ((await reiter.count()) > 0) {
          await reiter.click().catch(() => {});
          await cpage.waitForFunction(() => /Ein Stand je Ausführung|One revision per run/.test(document.body.innerText), null, { timeout: 10000 }).catch(() => {});
          hilfeText = await cpage.evaluate(() => document.body.innerText);
        }
        cpage.off('response', merkeHilfe);
        if (bilderAblage) await cpage.screenshot({ path: path.join(bilderAblage, 'hilfeseite.png') });
        // Einstellungen des Pakets: im Einstellungsdialog unter »Previs Bridge«, Abschnitt »Verbindung«.
        await cpage.keyboard.press('Control+,');
        const rubrik = cpage.getByRole('dialog').getByText('Previs Bridge', { exact: true }).first();
        let einstellungen = null;
        if (await rubrik.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)) {
          await rubrik.click().catch(() => {});
          await cpage.waitForTimeout(800);
          einstellungen = await cpage.evaluate(() => (document.querySelector('[role="dialog"]') ?? document.body).innerText);
          if (bilderAblage) await cpage.screenshot({ path: path.join(bilderAblage, 'einstellungen.png') });
        }
        await schliesseDialoge();
        checkTeile(
          'Die Oberfläche zeigt die Node mit den Feldnamen aus Anleitung und Fehlermeldungen (kanal, stand, maske, kamera) und mit ihren deutschen Texten – auch die Hilfeseite im Reiter „Info“ und die Einstellungen unter „Previs Bridge“',
          {
            Feldnamen: JSON.stringify(texte.felder) === JSON.stringify(['kanal', 'stand', 'maske', 'kamera']) && JSON.stringify(texte.knopf) === JSON.stringify(['Verbindung prüfen']),
            'Beschreibung auf Deutsch': texte.beschreibung.startsWith('Stellt die Referenzbilder bereit'),
            // Oberflächen ohne Reiter »Info« oder mit anderem Einstellungsdialog: Dann zählen die Prüfung der Adressen im
            // Abschnitt »Start« und die Anmeldung der Einstellungen weiter oben; der Befund steht in der Zeile darunter.
            ...(hilfeText === null ? {} : { 'Hilfeseite auf Deutsch': hilfeText.includes('Ein Stand je Ausführung') && hilfeText.includes('Wenn etwas fehlt') && !hilfeText.includes('One revision per run') }),
            ...(einstellungen === null ? {} : { 'Einstellungen im Abschnitt „Verbindung“': einstellungen.includes('Verbindung') && einstellungen.includes('Start des Workflows durch den Editor erlauben') && einstellungen.includes('Meldungen über neue und geladene Referenzstände anzeigen') }),
          },
          [
            `Sprache der Oberfläche: ${texte.sprache}`,
            hilfeText === null ? 'Reiter „Info“ nicht gefunden – die Hilfeseite ist nur über ihre Adresse geprüft' : `Anfragen der Hilfeseite: ${hilfeAnfragen.join(', ') || 'keine'}`,
            einstellungen === null ? 'Einstellungsdialog nicht gefunden' : 'Einstellungen: Previs Bridge › Verbindung',
          ].join(' · '),
        );
        check('Die Erweiterung des Pakets hinterlässt während der ganzen Prüfung keine Fehlermeldung in der Konsole von ComfyUI', meldungen.length === 0, meldungen.slice(0, 3).join(' | '));
      } finally {
        await context.close().catch(() => {});
      }
    });

    await abschnitt('Über den Port von ComfyUI (--enable-cors-header)', async () => {
      // Ohne die Startoption weist ComfyUI Anfragen einer anderen Herkunft ab – der Editor erklärt das.
      await oeffneDialog();
      await feld('bridge-address', comfy.url);
      let v = await verbindung('error');
      check('Ohne die Startoption: Der Editor erklärt, dass ComfyUI die Anfrage abweist, und nennt beide Auswege', v.text.includes('--enable-cors-header') && v.text.includes('8189'), v.text.slice(0, 230));
      erwarteteNetzfehler();

      // Neustart mit der Option, abgeschaltetem eigenem Port und einem Zugangsschlüssel
      await comfy.stop();
      const port2 = await freierPort();
      const SCHLUESSEL = 'Probe-Schluessel_123';
      comfy = await starteComfy(installation, python.programm, arbeitsordner, { port: port2, start: startOptionen, args: ['--enable-cors-header'], env: { PREVIS_BRIDGE_ENABLED: 'false', PREVIS_BRIDGE_TOKEN: SCHLUESSEL } });
      const zeile = comfy.protokoll().split('\n').find((z) => z.includes('[Previs Bridge] Version')) ?? '';
      await feld('bridge-address', comfy.url);
      v = await verbindung('ok');
      const ohneSchluessel = await sende();
      await feld('bridge-token', 'falsch');
      const falscherSchluessel = await verbindung('error');
      erwarteteNetzfehler();
      checkTeile(
        'Mit --enable-cors-header und abgeschaltetem eigenem Port verbindet sich der Editor über die Adresse von ComfyUI; ein im Paket festgelegter Zugangsschlüssel wird verlangt und geprüft',
        {
          'Startprotokoll nennt den abgeschalteten Port': zeile.includes('eigener Port abgeschaltet, erreichbar über den ComfyUI-Port'),
          Verbunden: v.text.includes('Verbunden') && v.text.includes(`in ComfyUI ${comfyVersion}`),
          'frühere Stände nach dem Neustart noch da': v.text.includes('Stand 000006'),
          'Hinweis auf den Schlüssel': v.text.includes('Der Bridge-Server verlangt zum Senden einen Zugangsschlüssel'),
          'Senden ohne Schlüssel scheitert mit Erklärung': ohneSchluessel.status === 'error' && ohneSchluessel.text.includes('Der Bridge-Server verlangt einen Zugangsschlüssel') && !fs.existsSync(path.join(ablage, SLUG, '000007')),
          'falscher Schlüssel wird gemeldet': falscherSchluessel.code === 'token' && falscherSchluessel.text.includes('Der Zugangsschlüssel stimmt nicht mit dem des Bridge-Servers überein'),
        },
        `${zeile.replace(/^.*\[Previs Bridge\] /, '').trim().slice(0, 100)} · ohne Schlüssel: ${ohneSchluessel.text.slice(0, 120)}`,
      );

      await feld('bridge-token', SCHLUESSEL);
      v = await verbindung('ok');
      const exportiert = await h.exportiere({ target: 'zip' });
      const e = await sende();
      const lauf = await fuehreAus(comfy, senkenWorkflow(KANAL, ['rgb', 'depth', 'info']));
      const w = abgenommen(lauf, '2', ['rgb', 'depth', 'info']);
      checkTeile(
        'Mit dem richtigen Schlüssel sendet der Editor über den Port von ComfyUI, und die Node liefert den Stand',
        {
          Verbunden: v.text.includes('Verbunden') && !v.text.includes('verlangt zum Senden'),
          gesendet: e.status === 'done' && e.stand === '000007' && e.text.includes(comfy.url),
          'Lauf erfolgreich': lauf.ok,
          'Bilder gleich': gleich(w.rgb?.sha8, summen(exportiert, 'rgb')) && gleich(w.depth?.sha16, summen(exportiert, 'depth', grau16Summe)) && String(w.info).includes('Stand 000007'),
        },
        `${e.text.slice(0, 130)}${lauf.ok ? '' : ` · ${lauf.fehler}`}`,
      );
      await h.ev(() => window.__previs.bridge.updateBridgeSettings({ token: '' }));
      await page.keyboard.press('Escape');
    });

    console.log('');
    erwarteteNetzfehler();
    check('Keine Fehlermeldungen in der Browser-Konsole des Editors', konsole.length === 0, konsole.slice(0, 4).join(' | '));
    const log = comfy.protokoll();
    check('ComfyUI meldet im ganzen Lauf keinen Fehler des Pakets', !/\[Previs Bridge\].*(nicht nutzbar|ließen sich nicht|konnte nicht)/.test(log), (log.split('\n').find((z) => /\[Previs Bridge\].*(nicht nutzbar|ließen sich nicht|konnte nicht)/.test(z)) ?? '').slice(0, 200));
  } finally {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
    if (comfy) await comfy.stop().catch(() => {});
    fs.rmSync(arbeitsordner, { recursive: true, force: true });
  }
  console.log(`\n${anzahl} Prüfungen, ${fehler} Fehler.`);
  process.exit(fehler ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
