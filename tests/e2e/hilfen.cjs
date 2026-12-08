// Hilfsfunktionen für die Abnahmeprüfung (tests/e2e/abnahme.cjs): Server und Browser starten,
// Bilder und Archive auswerten, Bericht schreiben. Reines Node.js (CommonJS), keine Projektlogik.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');

// ---------------------------------------------------------------------------------------------
// Playwright, Server, Browser
// ---------------------------------------------------------------------------------------------

function ladePlaywright() {
  for (const name of ['playwright', '@playwright/test', 'playwright-core']) {
    try {
      const mod = require(name);
      if (mod && mod.chromium) return mod;
    } catch {
      // nächsten Paketnamen versuchen
    }
  }
  throw new Error(
    [
      'Playwright wurde nicht gefunden. Die Abnahmeprüfung steuert einen echten Browser und braucht dafür Playwright mit Chromium:',
      '    npm install --no-save playwright',
      '    npx playwright install chromium',
      'Danach erneut starten:  npm run test:abnahme',
    ].join('\n'),
  );
}

/** Startet den Entwicklungsserver von Vite – oder verwendet die Adresse aus PREVIS_URL. */
async function starteServer() {
  if (process.env.PREVIS_URL) {
    return { url: process.env.PREVIS_URL, extern: true, close: async () => {} };
  }
  const { createServer } = await import('vite');
  const server = await createServer({
    root: ROOT,
    logLevel: 'error',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 5199, strictPort: false, open: false },
  });
  await server.listen();
  const address = server.httpServer.address();
  return { url: `http://127.0.0.1:${address.port}/`, extern: false, close: () => server.close() };
}

async function starteBrowser(playwright) {
  // Ohne Grafikkarte (CI, Container) rendert Chromium WebGL in Software. PREVIS_GPU=1 nutzt die Grafikkarte.
  const args = process.env.PREVIS_GPU === '1' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  return playwright.chromium.launch({ args, headless: process.env.PREVIS_SICHTBAR !== '1' });
}

/** Wird in jeder Seite vor dem Start der Anwendung ausgeführt. */
function seitenVorbereitung() {
  // Ohne die Dateisystem-API des Browsers speichert die Anwendung per Download – das lässt sich prüfen.
  for (const name of ['showSaveFilePicker', 'showDirectoryPicker', 'showOpenFilePicker']) {
    try {
      Object.defineProperty(window, name, { value: undefined, configurable: true, writable: true });
    } catch {
      // nicht veränderbar: dann fragt der Browser nach einem Speicherort (im Test nicht vorgesehen)
    }
  }
  const P = () => window.__previs;
  const S = () => P().store.useStore.getState();
  const base64 = (u8) => {
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const merge = (target, patch) => {
    for (const key of Object.keys(patch)) {
      const value = patch[key];
      const old = target[key];
      if (value && typeof value === 'object' && !Array.isArray(value) && old && typeof old === 'object' && !Array.isArray(old)) merge(old, value);
      else target[key] = value;
    }
  };
  /** Bringt die 3D-Szene auf den Stand des Projekts zum aktuellen Zeitpunkt (wie vor jedem Bild). */
  const abgleichen = () => {
    const s = S();
    P().controller.engine.applyDocument(P().store.evaluatedDoc(s), s.time);
  };
  const position = (object) => {
    object.updateWorldMatrix(true, false);
    const e = object.matrixWorld.elements;
    return [e[12], e[13], e[14]];
  };
  window.__abnahme = {
    zustand: () => {
      const s = S();
      return {
        frame: P().store.currentFrame(s),
        zeit: s.time,
        auswahl: s.selection,
        poseModus: s.poseMode,
        werkzeug: s.tool,
        ansicht: s.viewMode,
        kamerasteuerung: s.cameraControl,
        autoKey: s.autoKey,
        dialog: s.dialog,
        offen: Object.keys(s.pending),
        gewaehlteKeys: s.selectedKeys.length,
        verlauf: s.past.length,
        name: s.doc.meta.name,
      };
    },
    knoten: () => Object.values(S().doc.nodes).map((n) => ({ id: n.id, name: n.name, type: n.type, assetId: n.assetId ?? null, parentId: n.parentId })),
    knotenDaten: (id) => JSON.parse(JSON.stringify(S().doc.nodes[id])),
    ausgewertet: (id) => JSON.parse(JSON.stringify(P().store.evaluatedDoc(S()).nodes[id])),
    dokument: () => {
      const d = JSON.parse(JSON.stringify(S().doc));
      delete d.meta.modifiedAt; // Zeitstempel der letzten Änderung
      delete d.editor; // Editoransicht und Fensterzustand gehören nicht zum Szeneninhalt
      return d;
    },
    /** Export in den Arbeitsspeicher mit demselben Exporter wie im Dialog. `patch` überschreibt Einstellungen. */
    exportiere: async (patch, size) => {
      const r = await P().exportFlow.exportToMemory((s) => merge(s, patch || {}), size || undefined);
      const files = {};
      for (const [k, v] of r.files) files[k] = base64(v);
      return {
        files,
        frames: r.plan.frames,
        outputs: r.plan.outputs.map((o) => ({ pass: o.pass, folder: o.folder })),
        width: r.summary.width,
        height: r.summary.height,
        /** Kameras des Exports samt Ordner (leer bei einer Kamera) und die vorab angekündigte Dateizahl. */
        kameras: r.plan.cameras.map((c) => ({ id: c.id, name: c.name, folder: c.folder })),
        angekuendigt: r.plan.totalFiles,
        videos: r.summary.videos.map((v) => v.file),
      };
    },
    gelenkWelt: (figureId, joint) => {
      abgleichen();
      return position(P().controller.engine.sync.getFigure(figureId).skeleton.bones[joint]);
    },
    gelenkeWelt: (figureId) => {
      abgleichen();
      const bones = P().controller.engine.sync.getFigure(figureId).skeleton.bones;
      const out = {};
      for (const joint of Object.keys(bones)) out[joint] = position(bones[joint]);
      return out;
    },
    /** Weltpunkte einer Hand der Standardfigur in der Reihenfolge HAND_21: Handgelenk, dann je Finger drei Gelenke und die Spitze. */
    handWelt: (figureId, seite) => {
      abgleichen();
      const skeleton = P().controller.engine.sync.getFigure(figureId).skeleton;
      const out = [position(skeleton.bones['hand_' + seite])];
      for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
        for (const glied of [1, 2, 3]) out.push(position(skeleton.fingerBones[`${finger}${glied}_${seite}`]));
        const letztes = skeleton.fingerBones[`${finger}3_${seite}`];
        letztes.updateWorldMatrix(true, false);
        const spitze = skeleton.fingerTip(finger, seite).clone().applyMatrix4(letztes.matrixWorld);
        out.push([spitze.x, spitze.y, spitze.z]);
      }
      return out;
    },
    knochenWelt: (nodeId, name) => {
      abgleichen();
      const bone = P().controller.engine.sync.getObject(nodeId).getBone(name);
      return bone ? position(bone) : null;
    },
    /** Bildschirmposition eines Weltpunkts in der gerade gezeigten Ansicht. */
    bildpunkt: (p) => {
      const cam = P().controller.currentCamera;
      cam.updateMatrixWorld();
      const r = document.querySelector('[data-testid="viewport-surface"]').getBoundingClientRect();
      const mul = (e, v) => [
        e[0] * v[0] + e[4] * v[1] + e[8] * v[2] + e[12] * v[3],
        e[1] * v[0] + e[5] * v[1] + e[9] * v[2] + e[13] * v[3],
        e[2] * v[0] + e[6] * v[1] + e[10] * v[2] + e[14] * v[3],
        e[3] * v[0] + e[7] * v[1] + e[11] * v[2] + e[15] * v[3],
      ];
      const v = mul(cam.projectionMatrix.elements, mul(cam.matrixWorldInverse.elements, [p[0], p[1], p[2], 1]));
      return { x: r.left + ((v[0] / v[3]) * 0.5 + 0.5) * r.width, y: r.top + (1 - ((v[1] / v[3]) * 0.5 + 0.5)) * r.height, w: v[3] };
    },
    assetStatus: async () => {
      const { controller } = P();
      const doc = S().doc;
      await controller.engine.assets.whenLoaded(doc.assets);
      return Object.values(doc.assets).map((a) => ({ id: a.id, name: a.name, status: controller.engine.assets.getStatus(a.id), fehler: controller.engine.assets.getError(a.id) ?? null, dateien: a.files.map((f) => f.path) }));
    },
    /** Texturen, die an den Materialien einer Instanz in der 3D-Szene tatsächlich geladen sind. */
    texturen: (nodeId) => {
      abgleichen();
      const out = [];
      P().controller.engine.sync.getObject(nodeId).root.traverse((o) => {
        const materials = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        for (const m of materials) {
          const image = m.map && m.map.image;
          if (image) out.push({ breite: image.width ?? image.videoWidth ?? 0, hoehe: image.height ?? image.videoHeight ?? 0 });
        }
      });
      return out;
    },
    /** Lichter und Kameras, die eine Asset-Instanz selbst in die 3D-Szene mitbringt, und die Namen ihrer Knoten. */
    eingebettet: (nodeId) => {
      abgleichen();
      const out = { lichter: 0, kameras: 0, knoten: [] };
      P().controller.engine.sync.getObject(nodeId).root.traverse((o) => {
        if (o.isLight) out.lichter++;
        if (o.isCamera) out.kameras++;
        if (o.name) out.knoten.push(o.name);
      });
      return out;
    },
    meldungen: () => S().toasts.map((t) => ({ art: t.kind, text: t.message })),
  };
}

/** Öffnet die Anwendung in einem frischen Browserprofil. */
async function oeffneApp(browser, url, optionen = {}) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  await context.addInitScript(seitenVorbereitung);
  const page = await context.newPage();
  const konsole = [];
  const dialoge = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (text.includes('GPU stall')) return;
    konsole.push(text);
  });
  page.on('pageerror', (e) => konsole.push(`Ausnahme: ${e.message}`));
  page.on('dialog', (d) => {
    dialoge.push(`${d.type()}: ${d.message()}`);
    d.accept().catch(() => {});
  });
  await page.goto(url, { waitUntil: 'load' });
  await warteAufApp(page, optionen.timeout ?? 180000);
  return { context, page, konsole, dialoge };
}

/** Wartet, bis die Anwendung bereit ist – auch wenn der Entwicklungsserver die Seite noch einmal neu lädt. */
async function warteAufApp(page, timeout = 60000) {
  const ende = Date.now() + timeout;
  let stabil = 0;
  while (stabil < 3) {
    if (Date.now() > ende) throw new Error('Die Anwendung wurde nicht rechtzeitig bereit.');
    await page.waitForSelector('[data-testid="app"][data-ready="true"]', { timeout: Math.max(1000, ende - Date.now()) });
    await page.waitForTimeout(400);
    const ok = await page.evaluate(() => !!(window.__previs && window.__abnahme)).catch(() => false);
    stabil = ok ? stabil + 1 : 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Bilder
// ---------------------------------------------------------------------------------------------

function puffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data, 'base64');
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** Liest nur den Kopf einer PNG-Datei (Größe, Bittiefe, Farbtyp). */
function pngKopf(data) {
  const b = puffer(data);
  if (b.length < 26 || b.readUInt32BE(0) !== 0x89504e47) throw new Error('Keine PNG-Datei.');
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bitDepth: b[24], colorType: b[25] };
}

/** Dekodiert eine PNG-Datei nach RGBA (8 Bit je Kanal). */
function lesePng(data) {
  const { PNG } = require('pngjs');
  const png = PNG.sync.read(puffer(data));
  return { width: png.width, height: png.height, data: png.data };
}

/** Maske (0/1) aus einem Bild: `test(r, g, b, a)` entscheidet je Pixel. */
function maske(bild, test) {
  const n = bild.width * bild.height;
  const out = new Uint8Array(n);
  const d = bild.data;
  for (let i = 0, p = 0; i < n; i++, p += 4) out[i] = test(d[p], d[p + 1], d[p + 2], d[p + 3]) ? 1 : 0;
  return out;
}

function dilatiere(m, w, h, r) {
  if (r <= 0) return m.slice();
  const tmp = new Uint8Array(m.length);
  const out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = Math.max(0, x - r), end = Math.min(w - 1, x + r); k <= end; k++) {
        if (m[row + k]) {
          v = 1;
          break;
        }
      }
      tmp[row + x] = v;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let v = 0;
      for (let k = Math.max(0, y - r), end = Math.min(h - 1, y + r); k <= end; k++) {
        if (tmp[k * w + x]) {
          v = 1;
          break;
        }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

/** Erosion; der Bildrand zählt als „innen“, damit angeschnittene Objekte dort nicht schrumpfen. */
function erodiere(m, w, h, r) {
  const inv = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) inv[i] = m[i] ? 0 : 1;
  const d = dilatiere(inv, w, h, r);
  for (let i = 0; i < d.length; i++) d[i] = d[i] ? 0 : 1;
  return d;
}

function zaehle(m) {
  let n = 0;
  for (let i = 0; i < m.length; i++) n += m[i];
  return n;
}

/** Anzahl der Pixel, in denen sich zwei Masken unterscheiden. */
function unterschied(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if ((a[i] ? 1 : 0) !== (b[i] ? 1 : 0)) n++;
  return n;
}

/** Anzahl der Pixel, die in `a` gesetzt sind, in `b` aber nicht. */
function ausserhalb(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] && !b[i]) n++;
  return n;
}

function pruefsumme(data) {
  return crypto.createHash('sha1').update(puffer(data)).digest('hex').slice(0, 16);
}

/** Vergleicht zwei Dateilisten { pfad: daten } byteweise; liefert die abweichenden Pfade. */
function abweichendeDateien(a, b) {
  const out = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!(key in a) || !(key in b)) out.push(`${key} (fehlt)`);
    else if (!puffer(a[key]).equals(puffer(b[key]))) out.push(key);
  }
  return out.sort();
}

// ---------------------------------------------------------------------------------------------
// Geometrie
// ---------------------------------------------------------------------------------------------

/**
 * Projiziert einen Weltpunkt mit den Kameradaten aus metadata.json (camera.frames[i]) ins Bild.
 * Liefert [x, y, tiefe] in Pixeln; Ursprung oben links.
 */
function projiziere(cam, width, height, p) {
  const [qx, qy, qz, qw] = cam.quaternion;
  const d = [p[0] - cam.position[0], p[1] - cam.position[1], p[2] - cam.position[2]];
  // Welt → Kamera: mit der inversen Drehung (konjugiertes Quaternion) drehen
  const ix = -qx;
  const iy = -qy;
  const iz = -qz;
  const tx = 2 * (iy * d[2] - iz * d[1]);
  const ty = 2 * (iz * d[0] - ix * d[2]);
  const tz = 2 * (ix * d[1] - iy * d[0]);
  const c = [d[0] + qw * tx + (iy * tz - iz * ty), d[1] + qw * ty + (iz * tx - ix * tz), d[2] + qw * tz + (ix * ty - iy * tx)];
  const f = height / 2 / Math.tan((cam.fovVertical * Math.PI) / 360);
  return [width / 2 + (c[0] / -c[2]) * f, height / 2 - (c[1] / -c[2]) * f, -c[2]];
}

/** Abstand eines Punkts von der Strecke a–e (alle in Pixeln). */
function abstandZurStrecke(px, py, a, e) {
  const dx = e.x - a.x;
  const dy = e.y - a.y;
  const quadrat = dx * dx + dy * dy;
  const t = quadrat > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / quadrat)) : 0;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

/**
 * Vergleicht ein Pose-Bild mit den Punkten seiner JSON-Datei nach der in metadata.json dokumentierten
 * Zeichenregel (regel = passes.pose): zuerst die Körperpunkte aller Personen (Reihenfolge der Liste, je
 * Person nach Index), darüber je Person linke Hand, rechte Hand (erst die Linien, dann die Punkte) und
 * das Gesicht; später Gezeichnetes überdeckt früheres.
 *
 * Geprüft wird jeder Punkt, dessen Bildpunkt eindeutig – also vollständig – von einem Kreis bedeckt ist
 * und über dem keine später gezeichnete Handlinie liegt, außerdem jede Handlinie an einer Stelle, an der
 * sie frei liegt. Liefert je Art [geprüft, richtig]; „eigene“ zählt die Punkte, die selbst zuoberst liegen.
 */
function pruefePoseBild(bild, json, regel, toleranz = 6) {
  const W = bild.width;
  const Hh = bild.height;
  const farben = regel.keypoints.map((k) => k.color);
  const radius = regel.drawing.stickHalfWidthPx;
  const hand = regel.hands;
  const gesicht = regel.face;
  const zeichenbar = (k) => !!k && (k.state === 'visible' || k.state === 'outside');
  const kreise = [];
  const linien = [];
  for (const p of json.previs.people) p.keypoints.forEach((k, n) => k.state === 'visible' && kreise.push({ art: 'körper', x: k.x, y: k.y, r: radius, farbe: farben[n] }));
  for (const p of json.previs.people) {
    for (const punkte of [p.handLeft, p.handRight]) {
      if (!punkte || !hand) continue;
      for (const kante of hand.edges) {
        const a = punkte[kante.from];
        const e = punkte[kante.to];
        if (zeichenbar(a) && zeichenbar(e)) linien.push({ vor: kreise.length, a, e, halb: hand.lineWidthPx / 2, farbe: kante.color });
      }
      for (const k of punkte) if (k.state === 'visible') kreise.push({ art: 'hand', x: k.x, y: k.y, r: hand.pointRadiusPx, farbe: hand.pointColor });
    }
    if (p.face && gesicht) for (const k of p.face) if (k.state === 'visible') kreise.push({ art: 'gesicht', x: k.x, y: k.y, r: gesicht.pointRadiusPx, farbe: gesicht.pointColor });
  }
  const ergebnis = { körper: [0, 0], hand: [0, 0], gesicht: [0, 0], linie: [0, 0], eigene: 0, geprueft: 0, richtig: 0, falsch: [] };
  const passt = (x, y, soll) => {
    const j = (y * W + x) * 4;
    return Math.abs(bild.data[j] - soll[0]) + Math.abs(bild.data[j + 1] - soll[1]) + Math.abs(bild.data[j + 2] - soll[2]) <= toleranz;
  };
  const zaehle = (art, x, y, soll) => {
    ergebnis[art][0]++;
    ergebnis.geprueft++;
    if (passt(x, y, soll)) {
      ergebnis[art][1]++;
      ergebnis.richtig++;
    } else if (ergebnis.falsch.length < 8) {
      const j = (y * W + x) * 4;
      ergebnis.falsch.push(`${art} bei ${x}/${y}: ${[bild.data[j], bild.data[j + 1], bild.data[j + 2]].join(',')} statt ${soll.join(',')}`);
    }
  };
  kreise.forEach((k, eigener) => {
    const kx = Math.round(k.x - 0.5);
    const ky = Math.round(k.y - 0.5);
    if (kx < 1 || ky < 1 || kx >= W - 1 || ky >= Hh - 1) return;
    let oben = -1;
    let unklar = false;
    kreise.forEach((anderer, n) => {
      const abstand = Math.hypot(anderer.x - (kx + 0.5), anderer.y - (ky + 0.5));
      if (abstand <= anderer.r - 0.75) {
        oben = n;
        unklar = false;
      } else if (abstand < anderer.r + 0.75) unklar = true;
    });
    if (oben < 0 || unklar) return;
    // Eine Handlinie, die nach dem obersten Kreis gezeichnet wurde, darf den Bildpunkt nicht berühren.
    if (linien.some((l) => l.vor > oben && abstandZurStrecke(kx + 0.5, ky + 0.5, l.a, l.e) < l.halb + 0.75)) return;
    if (oben === eigener) ergebnis.eigene++;
    zaehle(k.art, kx, ky, kreise[oben].farbe);
  });
  linien.forEach((l, nr) => {
    // Entlang der Linie die Stelle suchen, deren Bildpunkt am dichtesten an der Achse und frei von später Gezeichnetem liegt.
    let beste = null;
    for (let t = 0.15; t <= 0.851; t += 0.01) {
      const x = Math.round(l.a.x + (l.e.x - l.a.x) * t - 0.5);
      const y = Math.round(l.a.y + (l.e.y - l.a.y) * t - 0.5);
      if (x < 1 || y < 1 || x >= W - 1 || y >= Hh - 1) continue;
      const mitte = abstandZurStrecke(x + 0.5, y + 0.5, l.a, l.e);
      if (mitte + 0.75 > l.halb) continue;
      if (kreise.some((k, n) => n >= l.vor && Math.hypot(k.x - (x + 0.5), k.y - (y + 0.5)) < k.r + 0.75)) continue;
      if (linien.some((andere, m) => m > nr && abstandZurStrecke(x + 0.5, y + 0.5, andere.a, andere.e) < andere.halb + 0.75)) continue;
      if (!beste || mitte < beste.mitte) beste = { x, y, mitte };
    }
    if (beste) zaehle('linie', beste.x, beste.y, l.farbe);
  });
  return ergebnis;
}

/** Drehwinkel um die Y-Achse in Grad aus einem Quaternion [x, y, z, w]. */
function gierwinkel(q) {
  return (Math.atan2(2 * (q[3] * q[1] + q[0] * q[2]), 1 - 2 * (q[1] * q[1] + q[0] * q[0])) * 180) / Math.PI;
}

/** Unterschiede zweier JSON-Strukturen als Pfadliste (Zahlen mit kleiner Toleranz). */
function vergleiche(a, b, pfad = '', out = []) {
  if (out.length >= 12) return out;
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || (a === null) !== (b === null)) out.push(`${pfad || '/'}: Typ`);
  else if (a && typeof a === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) vergleiche(a[k], b[k], `${pfad}/${k}`, out);
  } else if (a !== b && !(typeof a === 'number' && Math.abs(a - b) < 1e-9)) out.push(`${pfad}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Bericht
// ---------------------------------------------------------------------------------------------

class Bericht {
  constructor() {
    this.kriterien = [];
    this.aktuell = null;
    this.start = Date.now();
  }

  /** Beginnt einen Abschnitt – oder setzt ihn fort, wenn er schon begonnen wurde. Nummer 0 = Vorbereitung/Allgemein. */
  kriterium(nr, titel) {
    this.ende();
    let eintrag = this.kriterien.find((k) => k.nr === nr && k.titel === titel);
    if (!eintrag) {
      eintrag = { nr, titel, pruefungen: [], hinweise: [], start: 0, dauer: 0 };
      this.kriterien.push(eintrag);
    }
    eintrag.start = Date.now();
    this.aktuell = eintrag;
    console.log(`\n── ${nr === 0 ? titel : `Kriterium ${nr}: ${titel}`}`);
  }

  ende() {
    if (this.aktuell && this.aktuell.start) {
      this.aktuell.dauer += Date.now() - this.aktuell.start;
      this.aktuell.start = 0;
    }
  }

  pruefe(text, ok, detail = '') {
    const eintrag = { text, ok: !!ok, detail: String(detail ?? '') };
    this.aktuell.pruefungen.push(eintrag);
    console.log(`  ${eintrag.ok ? '✔' : '✘'} ${text}${eintrag.detail ? ` – ${eintrag.detail}` : ''}`);
    return eintrag.ok;
  }

  hinweis(text) {
    this.aktuell.hinweise.push(text);
    console.log(`  · ${text}`);
  }

  get fehler() {
    return this.kriterien.flatMap((k) => k.pruefungen.filter((p) => !p.ok).map((p) => ({ kriterium: k.nr, ...p })));
  }

  get anzahl() {
    return this.kriterien.reduce((n, k) => n + k.pruefungen.length, 0);
  }

  zusammenfassung() {
    const zeilen = [];
    for (const k of this.kriterien) {
      if (k.nr === 0) continue;
      const fehl = k.pruefungen.filter((p) => !p.ok).length;
      const status = k.pruefungen.length === 0 ? 'NICHT GEPRÜFT' : fehl === 0 ? 'ERFÜLLT' : 'NICHT ERFÜLLT';
      zeilen.push(`  ${String(k.nr).padStart(2)}  ${status.padEnd(14)} ${k.titel}  (${k.pruefungen.length - fehl}/${k.pruefungen.length} Prüfungen)`);
    }
    return zeilen.join('\n');
  }

  markdown(kopf) {
    const out = ['# Abnahmeprüfung Previs Studio', '', ...kopf, ''];
    out.push('| Nr. | Kriterium | Ergebnis | Prüfungen |', '| --- | --- | --- | --- |');
    for (const k of this.kriterien) {
      if (k.nr === 0) continue;
      const fehl = k.pruefungen.filter((p) => !p.ok).length;
      const status = k.pruefungen.length === 0 ? 'nicht geprüft' : fehl === 0 ? 'erfüllt' : '**nicht erfüllt**';
      out.push(`| ${k.nr} | ${k.titel} | ${status} | ${k.pruefungen.length - fehl} von ${k.pruefungen.length} |`);
    }
    for (const k of this.kriterien) {
      out.push('', `## ${k.nr === 0 ? k.titel : `Kriterium ${k.nr}: ${k.titel}`}`, '');
      for (const p of k.pruefungen) out.push(`- ${p.ok ? '✔' : '✘ **FEHLER**'} ${p.text}${p.detail ? ` – ${p.detail}` : ''}`);
      for (const h of k.hinweise) out.push(`- Hinweis: ${h}`);
      out.push('', `Dauer: ${(k.dauer / 1000).toFixed(1)} s`);
    }
    out.push('');
    return out.join('\n');
  }
}

module.exports = {
  ROOT,
  ladePlaywright,
  starteServer,
  starteBrowser,
  oeffneApp,
  warteAufApp,
  puffer,
  pngKopf,
  lesePng,
  maske,
  dilatiere,
  erodiere,
  zaehle,
  unterschied,
  ausserhalb,
  pruefsumme,
  abweichendeDateien,
  projiziere,
  abstandZurStrecke,
  pruefePoseBild,
  gierwinkel,
  vergleiche,
  Bericht,
};
