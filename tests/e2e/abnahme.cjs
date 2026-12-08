#!/usr/bin/env node
// Abnahmeprüfung für Previs Studio: prüft die zehn Abnahmekriterien der Reihe nach in einem echten
// Browser. Die Szene wird über die Oberfläche aufgebaut (Bibliothek, Menüs, Felder, Maus im Viewport),
// exportiert wird über den Exportdialog; ausgewertet werden die erzeugten Dateien.
//
//   npm run test:abnahme
//
// Voraussetzung: Playwright mit Chromium (siehe README). Umgebungsvariablen:
//   PREVIS_URL=http://…   bereits laufende Anwendung prüfen (z. B. „npm run preview“)
//   PREVIS_GPU=1          Grafikkarte statt Software-Rendering verwenden
//   PREVIS_SICHTBAR=1     Browserfenster anzeigen
//   PREVIS_BIS=k3         nach diesem Schritt aufhören (zum Eingrenzen von Fehlern)
//
// Ergebnisse (Bericht, Projektdatei, ZIP, Beispielbilder) liegen danach in test-results/abnahme/.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const H = require('./hilfen.cjs');

const AUS = path.join(H.ROOT, 'test-results', 'abnahme');
const ASSETS = path.join(H.ROOT, 'beispiel-assets');

const FPS = 24;
const DAUER = 5;
const FRAMES = 120;
const BREITE = 640;
const HOEHE = 360;
const GROSS = { width: 1280, height: 720 };

const FIGUREN = ['stand', 'tpose', 'sit', 'kneel', 'armsUp', 'walk'];
const FORMEN = ['box', 'sphere', 'cylinder', 'cone', 'capsule', 'torus', 'plane', 'wall', 'ramp'];
const REQUISITEN = ['table', 'chair', 'stool', 'bench', 'podium', 'roundPodium', 'stairs', 'doorWall', 'column', 'crate', 'sofa'];

// Aufstellung der Szene (x, z in Metern). Die Kamera blickt von vorn oben auf die Reihen.
const PLATZ = {
  figuren: [[-5.5, 1.6], [-3.3, 1.6], [-1.1, 1.6], [1.1, 1.6], [3.3, 1.6]],
  laeufer: { von: [-4, 5], bis: [4, 5] },
  formen: { box: [-6.6, -0.4], sphere: [-4.4, -0.4], cylinder: [-2.2, -0.4], cone: [0, -0.4], capsule: [2.2, -0.4], torus: [4.4, -0.4], plane: [6.6, -0.4], wall: [-7.2, -4.8], ramp: [-5.5, -2.6] },
  requisiten: { chair: [-3.3, -2.6], stool: [-1.1, -2.6], crate: [1.1, -2.6], podium: [3.3, -2.6], roundPodium: [5.5, -2.6], table: [-4.2, -4.8], bench: [-1.8, -4.8], stairs: [0.6, -4.8], column: [2.6, -4.8], sofa: [4.6, -4.8], doorWall: [7.6, -4.8] },
  blockfigur: [[-2.2, 3.4], [2.2, 3.4]],
  kiste: [5.5, 1.6],
};
const KAMERA = { start: { position: [0, 7.5, 15], fov: 40 }, ende: { position: [0.8, 7.2, 14], fov: 37 }, ziel: [0, 0.6, 0] };
const LAEUFER_FARBE = '#e010e0';

const TITEL = {
  1: 'Sechs Figuren, zwanzig einfache Objekte und ein eigenes GLB in einer Szene',
  2: 'Jede Figur besitzt eine unabhängige Pose',
  3: 'Eigene Assets sind auswählbar, verschiebbar, drehbar, skalierbar und mehrfach instanziierbar',
  4: 'Ein gespeichertes Projekt lässt sich nach dem Schließen wieder öffnen – mit Modellen und Texturen',
  5: 'Die Ausgabekamera behält ihren Bildausschnitt, wenn die Editoransicht bewegt wird',
  6: 'Exporte enthalten keine Editor-Hilfselemente',
  7: 'Fünf Sekunden bei 24 FPS ergeben genau 120 Frames pro Durchlauf',
  8: 'RGB, Depth und Masken zeigen dieselbe Szene zum selben Zeitpunkt mit deckungsgleichem Bildausschnitt',
  9: 'Eine vorhandene GLB-Animation wird beim Scrubben und beim Export zum richtigen Zeitpunkt ausgewertet',
  10: 'Nicht verfügbare Funktionen sind klar als ausstehend gekennzeichnet',
};

// ---------------------------------------------------------------------------------------------
// Bedienung
// ---------------------------------------------------------------------------------------------

const tid = (page, id) => page.locator(`[data-testid="${id}"]`);
const A = (page, name, ...args) => page.evaluate(([n, a]) => window.__abnahme[n](...a), [name, args]);
const pause = (page, ms) => page.waitForTimeout(ms);
const frameName = (f) => `frame_${String(f).padStart(6, '0')}`;
const text = (b64) => Buffer.from(b64, 'base64').toString('utf8');
const fmt = (v, n = 3) => (Array.isArray(v) ? `[${v.map((x) => x.toFixed(n)).join(', ')}]` : v.toFixed(n));

/** Zahl oder Text in ein Feld eintippen und mit Enter übernehmen. */
async function feld(page, id, wert) {
  const f = tid(page, id);
  await f.click();
  await f.fill(String(wert));
  await f.press('Enter');
  await pause(page, 70);
}

const setzeFrame = (page, f) => feld(page, 'frame-field', f);

async function waehleImBaum(page, id, modifiers) {
  await page.locator(`[data-testid="tree-row"][data-node-id="${id}"]`).click(modifiers ? { modifiers } : {});
  await pause(page, 90);
}

/** Verlässt Pose-Modus und Auswahl mit Esc. */
async function auswahlAufheben(page) {
  await tid(page, 'viewport').hover({ position: { x: 30, y: 30 } });
  for (let i = 0; i < 3; i++) {
    const z = await A(page, 'zustand');
    if (!z.poseModus && z.auswahl.length === 0) return;
    await page.keyboard.press('Escape');
    await pause(page, 80);
  }
}

/** Stellt einen Schalter (Kontrollkästchen mit Beschriftung) auf den gewünschten Zustand. */
async function schalter(page, id, an) {
  const s = tid(page, id);
  if ((await s.isChecked()) !== an) await s.locator('xpath=..').click();
  await pause(page, 60);
  return (await s.isChecked()) === an;
}

/** Stellt einen Ansichtsschalter der Viewport-Leiste auf den gewünschten Zustand. */
async function ansichtsschalter(page, name, an) {
  const ist = await page.evaluate((n) => window.__previs.store.useStore.getState().view[n], name);
  if (ist !== an) await tid(page, `view-${name}`).click();
  await pause(page, 60);
}

/** Datei(en) über einen Auswahldialog importieren; `oeffne` löst den Dialog aus. */
async function importiere(page, oeffne, dateien) {
  await page.evaluate(() => {
    window.__abnahmeImport = window.__previs.project.getImportState().outcomes;
  });
  const wahl = page.waitForEvent('filechooser');
  await oeffne();
  await (await wahl).setFiles(dateien);
  await page.waitForFunction(
    () => {
      const s = window.__previs.project.getImportState();
      return !s.active && s.outcomes !== window.__abnahmeImport && s.outcomes.length > 0;
    },
    null,
    { timeout: 120000 },
  );
  await pause(page, 350);
  const ergebnis = await page.evaluate(() => window.__previs.project.getImportState().outcomes.map((o) => ({ datei: o.fileName, fehler: o.error ?? null, hinweise: o.warnings, asset: o.record ? o.record.id : null })));
  if ((await A(page, 'zustand')).dialog === 'import') {
    await tid(page, 'import-close').click();
    await pause(page, 150);
  }
  return ergebnis;
}

const ueberMenue = (page, eintrag) => async () => {
  await tid(page, 'menu-project').click();
  await tid(page, eintrag).click();
};

/** Einzelbild-Export aller Durchläufe in den Arbeitsspeicher; liefert { pfad: base64 }. */
async function exportiereFrame(page, patch = {}, size) {
  const basis = { range: { mode: 'current' } };
  const r = await A(page, 'exportiere', { ...basis, ...patch }, size ?? null);
  return r.files;
}

const NUR = (...an) => Object.fromEntries(['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId'].map((p) => [p, an.includes(p)]));

/** Weltpunkt eines lokalen Punkts für eine Transformation { position, rotation [x,y,z,w], scale }. */
function weltpunkt(t, p) {
  const v = [p[0] * t.scale[0], p[1] * t.scale[1], p[2] * t.scale[2]];
  const [qx, qy, qz, qw] = t.rotation;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    t.position[0] + v[0] + qw * tx + (qy * tz - qz * ty),
    t.position[1] + v[1] + qw * ty + (qz * tx - qx * tz),
    t.position[2] + v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

// Clip „Kniebeuge“ des Beispielmodells (scripts/make-test-assets.mjs): Das Becken senkt sich linear
// von 0,95 m auf 0,544 m (bei 0,8 s) und hebt sich bis 1,6 s wieder.
const CLIP_DAUER = 1.6;
function clipBecken(lokal) {
  const t = lokal <= 0.8 ? lokal / 0.8 : (CLIP_DAUER - lokal) / 0.8;
  return [0, 0.95 - 0.406 * t, -0.027 * t];
}
function clipZeit(wiedergabe, zeit) {
  const lokal = (zeit - wiedergabe.start) * wiedergabe.speed;
  if (lokal <= 0) return 0;
  if (wiedergabe.loop) return lokal % CLIP_DAUER;
  return Math.min(lokal, CLIP_DAUER);
}
/** Erwartete Weltposition des Beckens (plus Versatz im Modellraum) einer Instanz zum Zeitpunkt `zeit`. */
function erwartetesBecken(instanz, zeit, versatz = [0, 0, 0]) {
  const b = clipBecken(clipZeit(instanz.wiedergabe, zeit));
  return weltpunkt(instanz.transform, [b[0] + versatz[0], b[1] + versatz[1], b[2] + versatz[2]]);
}

/** Sucht einen Griff des Transform-Gizmos, indem die Maus entlang einer Weltlinie bewegt wird. */
async function sucheGriff(page, achse, punktBei) {
  for (let d = 0.12; d < 3; d += 0.04) {
    const q = await A(page, 'bildpunkt', punktBei(d));
    await page.mouse.move(q.x, q.y);
    await pause(page, 25);
    const aktiv = await page.evaluate(() => window.__previs.controller.gizmo.axis);
    if (aktiv === achse) return { q, d };
  }
  return null;
}

async function ziehe(page, von, nach) {
  await page.mouse.move(von.x, von.y);
  await page.mouse.down();
  await page.mouse.move((von.x + nach.x) / 2, (von.y + nach.y) / 2, { steps: 4 });
  await page.mouse.move(nach.x, nach.y, { steps: 6 });
  await page.mouse.up();
  await pause(page, 220);
}

// ---------------------------------------------------------------------------------------------
// Kriterium 1
// ---------------------------------------------------------------------------------------------

async function k1(c) {
  const { page, b } = c;
  b.kriterium(1, TITEL[1]);

  await ueberMenue(page, 'menu-new')();
  await page.waitForFunction(() => window.__abnahme.knoten().every((n) => n.type === 'light' || n.type === 'camera'), null, { timeout: 15000 });
  const start = await A(page, 'knoten');
  b.pruefe('Neues Projekt über „Projekt → Neues Projekt“ angelegt', start.some((n) => n.type === 'camera') && start.every((n) => n.type === 'light' || n.type === 'camera'), `${start.length} Objekte: Licht und Ausgabekamera`);

  await tid(page, 'library-tab-figures').click();
  for (const pose of FIGUREN) {
    await tid(page, `add-figure-${pose}`).click();
    await pause(page, 60);
  }
  await tid(page, 'library-tab-shapes').click();
  for (const form of FORMEN) {
    await tid(page, `add-shape-${form}`).click();
    await pause(page, 60);
  }
  await tid(page, 'library-tab-props').click();
  for (const prop of REQUISITEN) {
    await tid(page, `add-prop-${prop}`).click();
    await pause(page, 60);
  }
  let knoten = await A(page, 'knoten');
  const figuren = knoten.filter((n) => n.type === 'figure');
  const einfache = knoten.filter((n) => n.type === 'primitive' || n.type === 'prop');
  b.pruefe('Sechs Figuren über die Bibliothek hinzugefügt', figuren.length === 6, figuren.map((f) => f.name).join(', '));
  b.pruefe('Zwanzig einfache Objekte über die Bibliothek hinzugefügt (9 Formen, 11 Requisiten)', einfache.length === 20 && knoten.filter((n) => n.type === 'primitive').length === 9, `${einfache.length} Objekte`);
  const plaetze = await page.evaluate(() => Object.values(window.__previs.store.useStore.getState().doc.nodes).filter((n) => n.type !== 'light' && n.type !== 'camera').map((n) => `${n.transform.position[0].toFixed(2)}/${n.transform.position[2].toFixed(2)}`));
  b.pruefe('Neue Objekte erhalten eigene, freie Plätze (nichts steht ineinander)', new Set(plaetze).size === plaetze.length, `${new Set(plaetze).size} verschiedene Plätze für ${plaetze.length} Objekte`);

  const glb = await importiere(page, ueberMenue(page, 'menu-import'), [path.join(ASSETS, 'blockfigur.glb')]);
  b.pruefe('Eigenes GLB über „Projekt → 3D-Modell importieren“ geladen', glb.length === 1 && !glb[0].fehler && !!glb[0].asset, glb.map((o) => `${o.datei}${o.fehler ? `: ${o.fehler}` : ''}`).join('; '));
  await tid(page, 'library-tab-assets').click();
  const gltf = await importiere(page, () => tid(page, 'import-files').click(), ['kiste.gltf', 'kiste.bin', 'kiste_farbe.png'].map((f) => path.join(ASSETS, 'kiste', f)));
  b.pruefe('glTF mit Begleitdateien (.bin und Textur) über die Bibliothek geladen', gltf.length === 1 && !gltf[0].fehler && !!gltf[0].asset, gltf.map((o) => `${o.datei}${o.fehler ? `: ${o.fehler}` : ''}`).join('; '));

  knoten = await A(page, 'knoten');
  const modelle = knoten.filter((n) => n.type === 'asset');
  const assets = await A(page, 'assetStatus');
  b.pruefe('Beide Modelle stehen als Instanzen in der Szene und sind geladen', modelle.length === 2 && assets.length === 2 && assets.every((a) => a.status === 'ready'), assets.map((a) => `${a.name}: ${a.status} (${a.dateien.length} Datei${a.dateien.length === 1 ? '' : 'en'})`).join(', '));
  const zeilen = await page.locator('[data-testid="tree-row"]').evaluateAll((els) => els.map((el) => el.dataset.nodeId));
  b.pruefe('Der Szenenbaum zeigt alle Objekte', knoten.every((n) => zeilen.includes(n.id)), `${zeilen.length} Zeilen für ${knoten.length} Objekte`);
  b.pruefe('Alle Objekte haben eindeutige Kennungen und Namen', new Set(knoten.map((n) => n.id)).size === knoten.length && new Set(knoten.map((n) => n.name)).size === knoten.length);

  // Aufstellung und Kamera: reine Vorbereitung für die folgenden Bildprüfungen (per Skript gesetzt).
  c.ids = await page.evaluate((P) => {
    const { store } = window.__previs;
    const doc = store.useStore.getState().doc;
    const nodes = Object.values(doc.nodes);
    const setze = (id, platz, extra) =>
      store.updateNode(id, 'Abnahme: aufstellen', (n) => {
        n.transform.position = [platz[0], n.transform.position[1], platz[1]];
        if (extra) extra(n);
      });
    const figuren = nodes.filter((n) => n.type === 'figure');
    figuren.slice(0, 5).forEach((f, i) => setze(f.id, P.PLATZ.figuren[i]));
    const laeufer = figuren[5];
    setze(laeufer.id, P.PLATZ.laeufer.von, (n) => {
      n.transform.rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2]; // Blick in Laufrichtung (+X)
    });
    for (const n of nodes) {
      if (n.type === 'primitive') setze(n.id, P.PLATZ.formen[n.shape]);
      if (n.type === 'prop') setze(n.id, P.PLATZ.requisiten[n.kind]);
    }
    const assets = Object.values(doc.assets);
    const block = assets.find((a) => a.rootFile.endsWith('.glb'));
    const kiste = assets.find((a) => a.rootFile.endsWith('.gltf'));
    const blockA = nodes.find((n) => n.type === 'asset' && n.assetId === block.id);
    const kisteA = nodes.find((n) => n.type === 'asset' && n.assetId === kiste.id);
    setze(blockA.id, P.PLATZ.blockfigur[0]);
    setze(kisteA.id, P.PLATZ.kiste);
    const kamera = doc.activeCameraId;
    store.updateNode(kamera, 'Abnahme: Kamera', (n) => {
      n.transform.position = P.KAMERA.start.position;
      n.target = P.KAMERA.ziel;
      n.useTarget = true;
      n.fov = P.KAMERA.start.fov;
    });
    store.clearSelection();
    return { figuren: figuren.map((f) => f.id), laeufer: laeufer.id, kamera, blockAsset: block.id, kisteAsset: kiste.id, blockA: blockA.id, kiste: kisteA.id };
  }, { PLATZ, KAMERA });
  await pause(page, 300);

  // Sind wirklich alle Objekte im Bild der Ausgabekamera? → Objekt-ID-Durchlauf auswerten.
  const dateien = await exportiereFrame(page, { passes: NUR('rgb', 'objectId') }, GROSS);
  const meta = JSON.parse(text(dateien['metadata.json']));
  const idPfad = Object.keys(dateien).find((k) => k.startsWith('object_id/'));
  const rgbPfad = Object.keys(dateien).find((k) => k.startsWith('rgb/'));
  fs.writeFileSync(path.join(AUS, 'k1-szene-rgb.png'), H.puffer(dateien[rgbPfad]));
  fs.writeFileSync(path.join(AUS, 'k1-szene-objekt-id.png'), H.puffer(dateien[idPfad]));
  const bild = H.lesePng(dateien[idPfad]);
  const zaehler = new Map();
  for (let i = 0; i < bild.data.length; i += 4) {
    const key = (bild.data[i] << 16) | (bild.data[i + 1] << 8) | bild.data[i + 2];
    zaehler.set(key, (zaehler.get(key) ?? 0) + 1);
  }
  const objekte = meta.passes.objectId.objects.map((o) => ({ ...o, pixel: zaehler.get((o.color[0] << 16) | (o.color[1] << 8) | o.color[2]) ?? 0 }));
  const kleinstes = objekte.reduce((a, o) => (o.pixel < a.pixel ? o : a), objekte[0]);
  b.pruefe('Der Export führt 28 Objekte: 6 Figuren, 20 einfache Objekte, 2 Modelle', objekte.length === 28 && objekte.filter((o) => o.type === 'figure').length === 6 && objekte.filter((o) => o.type === 'asset').length === 2, `${objekte.length} Einträge in metadata.json`);
  b.pruefe('Jedes der 28 Objekte ist im exportierten Bild der Ausgabekamera sichtbar', objekte.every((o) => o.pixel >= 40), `kleinstes Objekt: „${kleinstes.name}“ mit ${kleinstes.pixel} Pixeln (Objekt-ID-Bild ${bild.width} × ${bild.height})`);
  b.pruefe('Jedes Objekt hat im Objekt-ID-Bild eine eigene Farbe', new Set(objekte.map((o) => o.hex)).size === objekte.length);
  await tid(page, 'viewport').screenshot({ path: path.join(AUS, 'k1-editor.png') });
}

// ---------------------------------------------------------------------------------------------
// Kriterium 2
// ---------------------------------------------------------------------------------------------

async function poseExport(page) {
  const dateien = await exportiereFrame(page, { passes: NUR('pose'), pose: { writeJson: true, occlusion: 'none', includeMappedAssets: true } }, GROSS);
  const json = JSON.parse(text(dateien[Object.keys(dateien).find((k) => k.startsWith('pose_keypoints/'))]));
  const personen = new Map(json.previs.people.map((p) => [p.id, JSON.stringify(p.keypoints)]));
  return { json, personen, png: dateien[Object.keys(dateien).find((k) => k.startsWith('pose/'))] };
}

async function k2(c) {
  const { page, b } = c;
  b.kriterium(2, TITEL[2]);
  const figs = c.ids.figuren;
  const posen = () => page.evaluate((ids) => ids.map((id) => JSON.stringify(window.__previs.store.useStore.getState().doc.nodes[id].pose)), figs);
  const nurGeaendert = (vorher, nachher, index) => nachher[index] !== vorher[index] && nachher.every((p, i) => i === index || p === vorher[i]);

  const p0 = await posen();
  b.pruefe('Die sechs Figuren starten mit sechs verschiedenen Posen', new Set(p0).size === 6);
  const export0 = await poseExport(page);
  b.pruefe('Der Pose-Export enthält jede Figur als eigene Person', figs.every((id) => export0.personen.has(id)), `${export0.json.people.length} Personen (6 Figuren und das importierte Modell mit erkanntem Skelett)`);

  // (a) Pose-Vorlage im Eigenschaften-Panel
  await waehleImBaum(page, figs[0]);
  await tid(page, 'preset-wave').click();
  await pause(page, 120);
  const p1 = await posen();
  b.pruefe('Pose-Vorlage „Winken“ auf Figur 1 angewendet – die anderen fünf bleiben unverändert', nurGeaendert(p0, p1, 0));

  // (b) einzelnes Gelenk numerisch drehen
  await waehleImBaum(page, figs[1]);
  await tid(page, 'joint-upperarm_l').click();
  await pause(page, 150);
  await feld(page, 'joint-rot-2', -50);
  const p2 = await posen();
  const arm = JSON.parse(p2[1]).joints.upperarm_l;
  b.pruefe('Linker Oberarm von Figur 2 numerisch gedreht – die anderen fünf bleiben unverändert', nurGeaendert(p1, p2, 1), `Gelenkdrehung jetzt ${fmt(arm)}`);
  await auswahlAufheben(page);

  // (c) Hand mit der Maus ziehen (inverse Kinematik im Pose-Modus)
  await waehleImBaum(page, figs[2]);
  await tid(page, 'viewport').hover();
  await page.keyboard.press('f');
  await pause(page, 700);
  await page.keyboard.press('p');
  await pause(page, 400);
  const zustand = await A(page, 'zustand');
  const hand = await A(page, 'bildpunkt', await A(page, 'gelenkWelt', figs[2], 'hand_r'));
  const ziel = { x: hand.x - 50, y: hand.y - 110 };
  await page.mouse.move(hand.x, hand.y);
  await pause(page, 150);
  await page.mouse.down();
  await page.mouse.move(hand.x - 20, hand.y - 40, { steps: 5 });
  await page.mouse.move(ziel.x, ziel.y, { steps: 8 });
  await tid(page, 'viewport').screenshot({ path: path.join(AUS, 'k2-hand-ziehen.png') });
  await page.mouse.up();
  await pause(page, 250);
  const handNeu = await A(page, 'bildpunkt', await A(page, 'gelenkWelt', figs[2], 'hand_r'));
  const abstand = Math.hypot(handNeu.x - ziel.x, handNeu.y - ziel.y);
  const p3 = await posen();
  b.pruefe('Pose-Modus mit der Taste P gestartet', zustand.poseModus === true);
  b.pruefe('Rechte Hand von Figur 3 mit der Maus gezogen (IK) – die anderen fünf bleiben unverändert', nurGeaendert(p2, p3, 2));
  b.pruefe('Die gezogene Hand folgt dem Mauszeiger', abstand < 15, `Abstand zum Ziel ${abstand.toFixed(1)} Pixel`);
  await auswahlAufheben(page);

  // Export: nur die drei bearbeiteten Figuren dürfen sich geändert haben.
  const export1 = await poseExport(page);
  fs.writeFileSync(path.join(AUS, 'k2-pose.png'), H.puffer(export1.png));
  const geaendert = figs.map((id) => export0.personen.get(id) !== export1.personen.get(id));
  b.pruefe('Im Pose-Export haben sich genau die drei bearbeiteten Figuren geändert', JSON.stringify(geaendert) === JSON.stringify([true, true, true, false, false, false]), `geändert: ${geaendert.map((g) => (g ? 'ja' : 'nein')).join(', ')}`);
  b.pruefe('Alle sechs Figuren haben weiterhin unterschiedliche Posen', new Set(p3).size === 6);
}

// ---------------------------------------------------------------------------------------------
// Kriterium 3
// ---------------------------------------------------------------------------------------------

async function k3(c) {
  const { page, b } = c;
  b.kriterium(3, TITEL[3]);
  const transform = (id) => page.evaluate((i) => JSON.parse(JSON.stringify(window.__previs.store.useStore.getState().doc.nodes[i].transform)), id);

  // Zweite Instanz desselben Modells über die Asset-Übersicht
  await tid(page, 'library-tab-assets').click();
  const karte = page.locator(`[data-testid="asset-card"][data-asset-id="${c.ids.blockAsset}"]`);
  const karten = await page.locator('[data-testid="asset-card"]').evaluateAll((els) => els.map((el) => ({ name: el.querySelector('.asset-name')?.textContent ?? '', bild: !!el.querySelector('.asset-thumb img') })));
  b.pruefe('Die Asset-Übersicht zeigt beide Modelle mit Namen und Vorschaubild', karten.length === 2 && karten.every((k) => k.name && k.bild), karten.map((k) => k.name).join(', '));
  await karte.locator('[data-testid="asset-add"]').click();
  await pause(page, 400);
  const instanzen = (await A(page, 'knoten')).filter((n) => n.type === 'asset' && n.assetId === c.ids.blockAsset);
  b.pruefe('Zweite Instanz desselben Modells über die Asset-Übersicht hinzugefügt', instanzen.length === 2, instanzen.map((n) => n.name).join(', '));
  b.pruefe('Die Übersicht zählt die Instanzen', ((await karte.textContent()) ?? '').includes('2× in Szene'));
  const blockB = instanzen.find((n) => n.id !== c.ids.blockA).id;
  c.ids.blockB = blockB;

  // Numerische Eingabe: an ihren Platz stellen
  const [x0, z0] = PLATZ.blockfigur[1];
  await feld(page, 'pos-0', x0);
  await feld(page, 'pos-1', 0);
  await feld(page, 'pos-2', z0);
  const gesetzt = await transform(blockB);
  b.pruefe('Position der Instanz numerisch gesetzt', Math.hypot(gesetzt.position[0] - x0, gesetzt.position[1], gesetzt.position[2] - z0) < 1e-9, fmt(gesetzt.position, 2));

  // Auswahl per Klick im Viewport
  await tid(page, 'viewport').hover();
  await page.keyboard.press('f');
  await pause(page, 700);
  await auswahlAufheben(page);
  const mitte = await A(page, 'bildpunkt', [x0, 0.95, z0]);
  await page.mouse.click(mitte.x, mitte.y);
  await pause(page, 300);
  let auswahl = (await A(page, 'zustand')).auswahl;
  b.pruefe('Instanz per Klick im Viewport ausgewählt', auswahl.length === 1 && auswahl[0] === blockB);
  const andereVorher = JSON.stringify(await transform(c.ids.blockA));

  // Verschieben am Gizmo (X-Achse)
  await page.keyboard.press('w');
  await pause(page, 250);
  let vorher = await transform(blockB);
  let griff = await sucheGriff(page, 'X', (d) => [x0 + d, 0, z0]);
  if (!griff) throw new Error('Der Verschiebe-Griff (X) des Gizmos wurde nicht gefunden.');
  await ziehe(page, griff.q, await A(page, 'bildpunkt', [x0 + griff.d + 0.5, 0, z0]));
  let nachher = await transform(blockB);
  b.pruefe('Mit dem Gizmo entlang X verschoben', Math.abs(nachher.position[0] - vorher.position[0] - 0.5) < 0.06 && Math.abs(nachher.position[2] - vorher.position[2]) < 1e-6 && Math.abs(nachher.position[1] - vorher.position[1]) < 1e-6, `${fmt(vorher.position, 2)} → ${fmt(nachher.position, 2)}`);
  const pos = nachher.position;

  // Drehen am Gizmo (Ring um Y liegt in der XZ-Ebene)
  await page.keyboard.press('e');
  await pause(page, 250);
  vorher = nachher;
  const w = Math.SQRT1_2;
  griff = await sucheGriff(page, 'Y', (d) => [pos[0] + d * w, pos[1], pos[2] + d * w]);
  if (!griff) throw new Error('Der Dreh-Ring (Y) des Gizmos wurde nicht gefunden.');
  await ziehe(page, griff.q, await A(page, 'bildpunkt', [pos[0] + griff.d * w + 0.45 * w, pos[1], pos[2] + griff.d * w - 0.45 * w]));
  nachher = await transform(blockB);
  const gier = H.gierwinkel(nachher.rotation);
  b.pruefe('Mit dem Gizmo um Y gedreht', Math.abs(gier) > 5 && Math.abs(nachher.rotation[0]) < 1e-6 && Math.abs(nachher.rotation[2]) < 1e-6, `Drehung um Y: ${gier.toFixed(1)}°`);

  // Skalieren am Gizmo
  await page.keyboard.press('r');
  await pause(page, 250);
  vorher = nachher;
  // Der Griff der Hochachse zeigt unabhängig von der Drehung des Objekts nach oben.
  griff = await sucheGriff(page, 'Y', (d) => [pos[0], pos[1] + d, pos[2]]);
  if (!griff) throw new Error('Der Skalier-Griff (Y) des Gizmos wurde nicht gefunden.');
  await ziehe(page, griff.q, await A(page, 'bildpunkt', [pos[0], pos[1] + griff.d + 0.4, pos[2]]));
  nachher = await transform(blockB);
  b.pruefe('Mit dem Gizmo in der Höhe skaliert', nachher.scale[1] > vorher.scale[1] * 1.05 && Math.abs(nachher.scale[0] - vorher.scale[0]) < 1e-9, `${fmt(vorher.scale, 2)} → ${fmt(nachher.scale, 2)}`);
  await tid(page, 'viewport').screenshot({ path: path.join(AUS, 'k3-gizmo.png') });
  await page.keyboard.press('Control+z');
  await pause(page, 200);
  const zurueck = await transform(blockB);
  b.pruefe('„Rückgängig“ nimmt die Skalierung zurück', Math.abs(zurueck.scale[1] - vorher.scale[1]) < 1e-9);
  await page.keyboard.press('Control+Shift+z');
  await pause(page, 200);
  b.pruefe('„Wiederholen“ stellt sie wieder her', Math.abs((await transform(blockB)).scale[1] - nachher.scale[1]) < 1e-9);
  await page.keyboard.press('q');

  b.pruefe('Die erste Instanz bleibt von allem unberührt', JSON.stringify(await transform(c.ids.blockA)) === andereVorher);
  await auswahlAufheben(page);

  // Beide Instanzen erscheinen getrennt im Export
  const dateien = await exportiereFrame(page, { passes: NUR('objectId') }, GROSS);
  const meta = JSON.parse(text(dateien['metadata.json']));
  const bild = H.lesePng(dateien[Object.keys(dateien).find((k) => k.startsWith('object_id/'))]);
  const pixel = (id) => {
    const o = meta.passes.objectId.objects.find((e) => e.id === id);
    return o ? H.zaehle(H.maske(bild, (r, g, bl) => r === o.color[0] && g === o.color[1] && bl === o.color[2])) : 0;
  };
  const pa = pixel(c.ids.blockA);
  const pb = pixel(blockB);
  b.pruefe('Beide Instanzen erscheinen als getrennte Objekte im Export', pa > 200 && pb > 200, `${pa} und ${pb} Pixel im Objekt-ID-Bild`);
}

// ---------------------------------------------------------------------------------------------
// Kriterium 5
// ---------------------------------------------------------------------------------------------

async function k5(c) {
  const { page, b } = c;
  b.kriterium(5, TITEL[5]);
  const kamera = () => page.evaluate((id) => JSON.stringify(window.__previs.store.useStore.getState().doc.nodes[id]), c.ids.kamera);
  const editor = () => page.evaluate(() => JSON.stringify(window.__previs.controller.getEditorView()));
  const rgb = async () => {
    const d = await exportiereFrame(page, { passes: NUR('rgb') }, GROSS);
    return d[Object.keys(d).find((k) => k.startsWith('rgb/'))];
  };

  await auswahlAufheben(page);
  const kamera0 = await kamera();
  const editor0 = await editor();
  const bild0 = await rgb();
  const verlauf0 = (await A(page, 'zustand')).verlauf;
  const schirm0 = await tid(page, 'viewport').screenshot();

  // Editoransicht mit der Maus drehen, zoomen und verschieben
  const vp = await tid(page, 'viewport').boundingBox();
  const cx = vp.x + vp.width / 2;
  const cy = vp.y + vp.height / 2;
  await page.mouse.move(vp.x + vp.width * 0.82, vp.y + vp.height * 0.12);
  await page.mouse.down();
  await page.mouse.move(vp.x + vp.width * 0.62, vp.y + vp.height * 0.3, { steps: 10 });
  await page.mouse.up();
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -500);
  await pause(page, 300);
  await page.mouse.move(vp.x + vp.width * 0.8, vp.y + vp.height * 0.15);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(vp.x + vp.width * 0.7, vp.y + vp.height * 0.25, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await pause(page, 400);
  const editor1 = await editor();
  const schirm1 = await tid(page, 'viewport').screenshot();
  fs.writeFileSync(path.join(AUS, 'k5-editor-bewegt.png'), schirm1);
  const a = JSON.parse(editor0);
  const e = JSON.parse(editor1);
  b.pruefe('Editoransicht mit der Maus gedreht, gezoomt und verschoben', editor0 !== editor1 && !schirm0.equals(schirm1), `Standpunkt ${fmt(a.position, 2)} → ${fmt(e.position, 2)}, Blickziel ${fmt(a.target, 2)} → ${fmt(e.target, 2)}`);
  b.pruefe('Die Ausgabekamera ist unverändert (Position, Ziel, Bildwinkel)', (await kamera()) === kamera0);
  b.pruefe('Das Bewegen der Ansicht erzeugt keinen Eintrag im Verlauf', (await A(page, 'zustand')).verlauf === verlauf0);
  const bild1 = await rgb();
  b.pruefe('Das exportierte RGB-Bild ist bytegleich mit dem Bild vor der Bewegung', bild0 === bild1, `Prüfsumme ${H.pruefsumme(bild0)} / ${H.pruefsumme(bild1)}`);

  // Kameraansicht: ohne ausdrückliche Freigabe lässt sich die Ausgabekamera nicht verstellen
  await tid(page, 'view-camera').click();
  await pause(page, 500);
  const fl = await tid(page, 'viewport-surface').boundingBox();
  const zieheInAnsicht = async () => {
    await page.mouse.move(fl.x + fl.width * 0.85, fl.y + fl.height * 0.1);
    await page.mouse.down();
    await page.mouse.move(fl.x + fl.width * 0.65, fl.y + fl.height * 0.25, { steps: 8 });
    await page.mouse.up();
    await pause(page, 300);
  };
  await zieheInAnsicht();
  b.pruefe('In der Kameraansicht ändert Ziehen mit der Maus die Ausgabekamera nicht', (await kamera()) === kamera0 && (await A(page, 'zustand')).ansicht === 'camera');
  // Gegenprobe: mit eingeschalteter Kamerasteuerung bewegt dieselbe Geste die Kamera.
  await tid(page, 'camera-control').click();
  await pause(page, 200);
  await zieheInAnsicht();
  const bewegt = (await kamera()) !== kamera0;
  b.pruefe('Gegenprobe: mit eingeschalteter Kamerasteuerung bewegt dieselbe Geste die Kamera', bewegt);
  if (bewegt) {
    await page.keyboard.press('Control+z');
    await pause(page, 250);
  }
  if ((await A(page, 'zustand')).kamerasteuerung) await tid(page, 'camera-control').click();
  await tid(page, 'view-editor').click();
  await pause(page, 300);
  b.pruefe('Nach „Rückgängig“ steht die Kamera wieder wie zuvor', (await kamera()) === kamera0);
}

// ---------------------------------------------------------------------------------------------
// Animation einrichten (Voraussetzung für die Kriterien 6 bis 9)
// ---------------------------------------------------------------------------------------------

/** Wählt alle Keyframes eines Objekts in der Timeline aus und stellt den Übergang auf „linear“. */
async function linearisiere(page, id) {
  const keys = page.locator(`.track-row.is-node[data-row*="${id}"] [data-testid="key-summary"]`);
  const n = await keys.count();
  for (let i = 0; i < n; i++) {
    await keys.nth(i).click(i === 0 ? {} : { modifiers: ['Shift'] });
    await pause(page, 80);
  }
  await tid(page, 'tl-interp').selectOption('linear');
  await pause(page, 120);
  return n;
}

const spuren = (page, id) =>
  page.evaluate((nodeId) => {
    const d = window.__previs.store.useStore.getState().doc;
    return Object.values(d.tracks)
      .filter((t) => t.nodeId === nodeId)
      .map((t) => ({ kanal: t.channel, frames: t.keys.map((k) => Math.round(k.time * d.timeline.fps)), uebergang: t.keys.map((k) => k.interp) }));
  }, id);

async function animation(c) {
  const { page, b } = c;
  b.kriterium(7, TITEL[7]);

  // Dauer und Bildrate über die Timeline
  await feld(page, 'tl-duration', 4);
  const kurz = ((await tid(page, 'tl-frames').textContent()) ?? '').trim();
  await feld(page, 'tl-duration', DAUER);
  await tid(page, 'tl-fps').selectOption(String(FPS));
  await pause(page, 100);
  const anzeige = ((await tid(page, 'tl-frames').textContent()) ?? '').trim();
  const tl = await page.evaluate(() => window.__previs.store.useStore.getState().doc.timeline);
  b.pruefe('Dauer 5 s und 24 Bilder/s in der Timeline eingestellt – sie zeigt 120 Frames', tl.duration === DAUER && tl.fps === FPS && anzeige.includes('120') && kurz.includes('96'), `Anzeige bei 4 s: „${kurz}“, bei 5 s: „${anzeige}“`);
  await setzeFrame(page, 500);
  b.pruefe('Der letzte Frame der Timeline ist Frame 119', (await A(page, 'zustand')).frame === FRAMES - 1);

  // Läufer: kräftige Farbe (Farbschlüssel für die RGB-Prüfung), Keyframes bei Frame 0 und 119
  b.kriterium(0, 'Vorbereitung: Animation einrichten (Grundlage für die Kriterien 6 bis 9)');
  await waehleImBaum(page, c.ids.laeufer);
  const material = page.locator('.section', { has: page.locator('.section-toggle', { hasText: /^Material$/ }) });
  if (!(await tid(page, 'material-color').isVisible().catch(() => false))) await material.locator('.section-toggle').click();
  await feld(page, 'material-color', LAEUFER_FARBE);
  await feld(page, 'joint-color', LAEUFER_FARBE);
  await setzeFrame(page, 0);
  await tid(page, 'viewport').hover();
  await page.keyboard.press('k');
  await pause(page, 150);
  await setzeFrame(page, FRAMES - 1);
  await tid(page, 'autokey').click();
  await feld(page, 'pos-0', PLATZ.laeufer.bis[0]);
  await tid(page, 'autokey').click();
  const nLaeufer = await linearisiere(page, c.ids.laeufer);
  const sLaeufer = await spuren(page, c.ids.laeufer);
  const posSpur = sLaeufer.find((s) => s.kanal === 'position');
  b.pruefe(
    'Läufer: Keyframe bei Frame 0 (Taste K) und per Auto-Key bei Frame 119, Übergang linear',
    !!posSpur && JSON.stringify(posSpur.frames) === JSON.stringify([0, FRAMES - 1]) && posSpur.uebergang.every((u) => u === 'linear') && nLaeufer === 2,
    sLaeufer.map((s) => `${s.kanal}: Frames ${s.frames.join('/')}`).join('; '),
  );

  // Kamera: Fahrt und Zoom (Position und Bildwinkel)
  await waehleImBaum(page, c.ids.kamera);
  await setzeFrame(page, 0);
  await tid(page, 'viewport').hover();
  await page.keyboard.press('k');
  await pause(page, 150);
  await setzeFrame(page, FRAMES - 1);
  await tid(page, 'autokey').click();
  await feld(page, 'pos-0', KAMERA.ende.position[0]);
  await feld(page, 'pos-1', KAMERA.ende.position[1]);
  await feld(page, 'pos-2', KAMERA.ende.position[2]);
  await feld(page, 'camera-fov', KAMERA.ende.fov);
  await tid(page, 'autokey').click();
  await linearisiere(page, c.ids.kamera);
  const sKamera = await spuren(page, c.ids.kamera);
  const kanaele = sKamera.filter((s) => JSON.stringify(s.frames) === JSON.stringify([0, FRAMES - 1]) && s.uebergang.every((u) => u === 'linear')).map((s) => s.kanal);
  b.pruefe('Kamera: Fahrt und Zoom mit Keyframes bei Frame 0 und 119 (Position und Bildwinkel)', kanaele.includes('position') && kanaele.includes('fov'), sKamera.map((s) => `${s.kanal}: Frames ${s.frames.join('/')}`).join('; '));
  b.pruefe('Auto-Key ist wieder ausgeschaltet', (await A(page, 'zustand')).autoKey === false);

  // Clips der beiden Modellinstanzen über das Eigenschaften-Panel
  b.kriterium(9, TITEL[9]);
  await waehleImBaum(page, c.ids.blockA);
  await tid(page, 'clip-select').selectOption('Kniebeuge');
  await feld(page, 'clip-start', 0.5);
  await waehleImBaum(page, c.ids.blockB);
  await tid(page, 'clip-select').selectOption('Kniebeuge');
  await feld(page, 'clip-speed', 2);
  await schalter(page, 'clip-loop', false);
  await auswahlAufheben(page);
  c.instanzen = await page.evaluate((ids) => ids.map((id) => {
    const n = window.__previs.store.useStore.getState().doc.nodes[id];
    return { id, name: n.name, transform: JSON.parse(JSON.stringify(n.transform)), wiedergabe: { ...n.playback } };
  }), [c.ids.blockA, c.ids.blockB]);
  const [ia, ib] = c.instanzen;
  b.pruefe(
    'Clip „Kniebeuge“ für beide Instanzen gewählt – mit unterschiedlicher Zeitsteuerung',
    ia.wiedergabe.clip === 'Kniebeuge' && ia.wiedergabe.start === 0.5 && ia.wiedergabe.speed === 1 && ia.wiedergabe.loop === true && ib.wiedergabe.clip === 'Kniebeuge' && ib.wiedergabe.start === 0 && ib.wiedergabe.speed === 2 && ib.wiedergabe.loop === false,
    `Instanz 1: Start 0,5 s, Tempo 1, Schleife · Instanz 2: Start 0 s, Tempo 2, einmal`,
  );
  await setzeFrame(page, 0);

  // Beckenlage des Läufers relativ zu seinem Ursprung (konstant, weil sich nur die Position ändert)
  const becken = await A(page, 'gelenkWelt', c.ids.laeufer, 'pelvis');
  const lp = (await A(page, 'ausgewertet', c.ids.laeufer)).transform.position;
  c.laeufer = { y: lp[1], versatz: [becken[0] - lp[0], becken[1] - lp[1], becken[2] - lp[2]] };
}

/** Erwarteter Beckenpunkt des Läufers in Frame f (linear von x = −4 nach x = 4, Frames 0 bis 119). */
function laeuferBecken(c, f) {
  const u = Math.min(1, Math.max(0, f / (FRAMES - 1)));
  const x = PLATZ.laeufer.von[0] + (PLATZ.laeufer.bis[0] - PLATZ.laeufer.von[0]) * u;
  return [x + c.laeufer.versatz[0], c.laeufer.y + c.laeufer.versatz[1], PLATZ.laeufer.von[1] + c.laeufer.versatz[2]];
}

// ---------------------------------------------------------------------------------------------
// Kriterium 9, Teil 1: Scrubben
// ---------------------------------------------------------------------------------------------

async function k9Scrubben(c) {
  const { page, b } = c;
  b.kriterium(9, TITEL[9]);
  let groesste = 0;
  let schlimmster = '';
  const pruefeFrame = async (f) => {
    for (const inst of c.instanzen) {
      const ist = await A(page, 'knochenWelt', inst.id, 'mixamorigHips');
      const soll = erwartetesBecken(inst, f / FPS);
      const fehler = Math.hypot(ist[0] - soll[0], ist[1] - soll[1], ist[2] - soll[2]);
      if (fehler > groesste) {
        groesste = fehler;
        schlimmster = `Frame ${f}, ${inst.name}: ist ${fmt(ist, 4)}, soll ${fmt(soll, 4)}`;
      }
    }
  };
  const frames = [0, 5, 12, 13, 19, 24, 31, 38, 50, 77, 96, 119];
  for (const f of frames) {
    await setzeFrame(page, f);
    await pruefeFrame(f);
  }
  b.pruefe(`Frame-Feld: Beckenknochen beider Instanzen liegen in ${frames.length} Frames an der berechneten Stelle`, groesste < 1e-4, `größte Abweichung ${(groesste * 1000).toFixed(4)} mm${groesste >= 1e-4 ? ` (${schlimmster})` : ''}`);

  // Unterschiedliche Zeitsteuerung wirkt tatsächlich unterschiedlich: bei Frame 19 (0,792 s) ist
  // Instanz 2 (Tempo 2) fast wieder oben, Instanz 1 (Start 0,5 s) noch auf dem Weg nach unten.
  await setzeFrame(page, 19);
  const ha = (await A(page, 'knochenWelt', c.instanzen[0].id, 'mixamorigHips'))[1] - c.instanzen[0].transform.position[1];
  const hb = (await A(page, 'knochenWelt', c.instanzen[1].id, 'mixamorigHips'))[1] - c.instanzen[1].transform.position[1];
  b.pruefe('Die beiden Instanzen desselben Clips laufen unabhängig voneinander', Math.abs(ha - hb) > 0.05, `Beckenhöhe über dem Objektursprung bei Frame 19: ${ha.toFixed(3)} m und ${hb.toFixed(3)} m`);

  // Scrubben mit der Maus im Zeitlineal
  groesste = 0;
  const lineal = await tid(page, 'ruler').boundingBox();
  const y = lineal.y + lineal.height / 2;
  await page.mouse.move(lineal.x + lineal.width * 0.7, y);
  await page.mouse.down();
  const besucht = [];
  for (const anteil of [0.55, 0.42, 0.3, 0.18]) {
    await page.mouse.move(lineal.x + lineal.width * anteil, y, { steps: 4 });
    await pause(page, 120);
    const f = (await A(page, 'zustand')).frame;
    besucht.push(f);
    await pruefeFrame(f);
  }
  await page.mouse.up();
  b.pruefe('Zeitlineal mit der Maus gezogen: Die Clips folgen in jedem besuchten Frame', new Set(besucht).size >= 3 && groesste < 1e-4, `Frames ${besucht.join(', ')}; größte Abweichung ${(groesste * 1000).toFixed(4)} mm`);

  // Wiedergabe: läuft und hält auf einem ganzen Frame. Die Wiedergabe richtet sich nach der Uhr; mit
  // Software-Rendering entstehen nur wenige Bilder je Sekunde, und am Ende der Timeline beginnt sie von
  // vorn. Beobachtet wird deshalb der Frame-Zähler während der Wiedergabe, nicht der Stand beim Anhalten.
  await setzeFrame(page, 0);
  await tid(page, 'tl-play').click();
  const lauf = await page.evaluate(
    () =>
      new Promise((fertig) => {
        const { store } = window.__previs;
        const frames = [];
        const start = performance.now();
        const lies = () => {
          const s = store.useStore.getState();
          const f = store.currentFrame(s);
          if (frames[frames.length - 1] !== f) frames.push(f);
          if (frames.length >= 4 || performance.now() - start > 20000) fertig({ frames, laeuft: s.playing });
          else requestAnimationFrame(lies);
        };
        lies();
      }),
  );
  await tid(page, 'tl-play').click();
  await pause(page, 200);
  const z = await A(page, 'zustand');
  const haelt = await page.evaluate(() => !window.__previs.store.useStore.getState().playing);
  await pause(page, 300);
  const bleibt = (await A(page, 'zustand')).frame === z.frame;
  groesste = 0;
  await pruefeFrame(z.frame);
  b.pruefe(
    'Wiedergabe gestartet und angehalten: Der Frame-Zähler läuft, der Stand bleibt auf einem ganzen Frame stehen, die Clips passen dazu',
    lauf.laeuft && lauf.frames.length >= 3 && lauf.frames.some((f, i) => i > 0 && f > lauf.frames[i - 1]) && haelt && bleibt && Math.abs(z.zeit * FPS - Math.round(z.zeit * FPS)) < 1e-6 && groesste < 1e-4,
    `während der Wiedergabe gesehen: Frame ${lauf.frames.join(', ')}; angehalten bei Frame ${z.frame}`,
  );
  await setzeFrame(page, 0);
}

// ---------------------------------------------------------------------------------------------
// Kriterium 6
// ---------------------------------------------------------------------------------------------

async function k6(c) {
  const { page, b } = c;
  b.kriterium(6, TITEL[6]);
  await setzeFrame(page, 40);
  const alle = () => exportiereFrame(page, { passes: NUR('rgb', 'depth', 'pose', 'mask', 'normal', 'objectId'), pose: { writeJson: false } }, GROSS);
  const bilder = (d) => Object.fromEntries(Object.entries(d).filter(([k]) => k.endsWith('.png')));

  // Zustand A: alle Hilfen sichtbar, Mehrfachauswahl, Gizmo
  for (const name of ['grid', 'axes', 'skeleton', 'helpers']) await ansichtsschalter(page, name, true);
  await waehleImBaum(page, c.ids.figuren[3]);
  await waehleImBaum(page, c.ids.blockA, ['Control']);
  await tid(page, 'tool-move').click();
  await pause(page, 400);
  const schirmA = await tid(page, 'viewport').screenshot({ path: path.join(AUS, 'k6-editor-mit-hilfen.png') });
  const exportA = bilder(await alle());

  // Zustand B: Pose-Modus mit Gelenkgriffen
  await auswahlAufheben(page);
  await waehleImBaum(page, c.ids.figuren[4]);
  await tid(page, 'inspector-pose-mode').click();
  await pause(page, 400);
  const poseModus = (await A(page, 'zustand')).poseModus;
  const schirmB = await tid(page, 'viewport').screenshot({ path: path.join(AUS, 'k6-editor-pose-modus.png') });
  const exportB = bilder(await alle());

  // Zustand C: alles aus, nichts ausgewählt
  await auswahlAufheben(page);
  await tid(page, 'tool-select').click();
  for (const name of ['grid', 'axes', 'skeleton', 'helpers']) await ansichtsschalter(page, name, false);
  await pause(page, 400);
  const schirmC = await tid(page, 'viewport').screenshot({ path: path.join(AUS, 'k6-editor-ohne-hilfen.png') });
  const exportC = bilder(await alle());

  const pngA = H.lesePng(schirmA);
  const pngC = H.lesePng(schirmC);
  let anders = 0;
  for (let i = 0; i < pngA.data.length; i += 4) if (Math.abs(pngA.data[i] - pngC.data[i]) + Math.abs(pngA.data[i + 1] - pngC.data[i + 1]) + Math.abs(pngA.data[i + 2] - pngC.data[i + 2]) > 24) anders++;
  b.pruefe('Im Editor sind die Hilfen sichtbar (Raster, Achsen, Skelette, Symbole, Auswahl, Gizmo)', anders > 2000 && !schirmA.equals(schirmB), `${anders} Bildpunkte der Editoransicht unterscheiden sich zwischen „mit“ und „ohne“ Hilfen`);
  b.pruefe('Pose-Modus mit Gelenkgriffen war beim zweiten Export aktiv', poseModus === true);
  const namen = Object.keys(exportC).sort();
  b.pruefe('Exportiert wurden alle Durchläufe', namen.length >= 6, namen.map((n) => n.split('/')[0]).join(', '));
  const abwAC = H.abweichendeDateien(exportA, exportC);
  const abwBC = H.abweichendeDateien(exportB, exportC);
  b.pruefe('Export mit allen Hilfen, Auswahl und Gizmo ist bytegleich mit dem Export ohne Hilfen', abwAC.length === 0, abwAC.length ? `abweichend: ${abwAC.join(', ')}` : `${namen.length} Bilder verglichen`);
  b.pruefe('Export im Pose-Modus ist bytegleich mit dem Export ohne Hilfen', abwBC.length === 0, abwBC.length ? `abweichend: ${abwBC.join(', ')}` : `${namen.length} Bilder verglichen`);

  // Inhaltliche Prüfung: Mit transparentem Hintergrund und ohne Boden darf im RGB-Bild nur dort etwas
  // stehen, wo laut Objekt-ID-Bild ein Szenenobjekt liegt – Hilfen wären außerhalb davon sichtbar.
  for (const name of ['grid', 'axes', 'skeleton', 'helpers']) await ansichtsschalter(page, name, true);
  await waehleImBaum(page, c.ids.figuren[3]);
  await tid(page, 'tool-move').click();
  await page.evaluate(() => window.__previs.store.updateDoc('Abnahme: ohne Boden', (d) => {
    d.environment.ground.mode = 'none';
    d.render.contactShadows = false;
  }));
  const frei = await exportiereFrame(page, { passes: NUR('rgb', 'objectId'), rgb: { transparentBackground: true } }, GROSS);
  await page.evaluate(() => window.__previs.store.undo());
  const rgb = H.lesePng(frei[Object.keys(frei).find((k) => k.startsWith('rgb/'))]);
  const id = H.lesePng(frei[Object.keys(frei).find((k) => k.startsWith('object_id/'))]);
  fs.writeFileSync(path.join(AUS, 'k6-rgb-freigestellt.png'), H.puffer(frei[Object.keys(frei).find((k) => k.startsWith('rgb/'))]));
  const objekt = H.maske(id, (r, g, bl) => (r | g | bl) !== 0);
  const sichtbar = H.maske(rgb, (r, g, bl, a) => a > 0);
  const deckend = H.maske(rgb, (r, g, bl, a) => a === 255);
  const draussen = H.ausserhalb(sichtbar, H.dilatiere(objekt, id.width, id.height, 2));
  const innen = H.erodiere(objekt, id.width, id.height, 2);
  const luecken = H.ausserhalb(innen, deckend);
  b.pruefe('Freigestelltes RGB-Bild: außerhalb der Szenenobjekte ist jeder Bildpunkt vollständig transparent', draussen === 0, `${draussen} Bildpunkte außerhalb der Objektsilhouetten (Toleranz 2 Pixel für die Kantenglättung); ${H.zaehle(sichtbar)} sichtbare Bildpunkte`);
  b.pruefe('Freigestelltes RGB-Bild: innerhalb der Szenenobjekte ist es deckend', luecken <= H.zaehle(innen) * 0.0005, `${luecken} von ${H.zaehle(innen)} Bildpunkten nicht deckend`);
  const umgebung = await page.evaluate(() => {
    const d = window.__previs.store.useStore.getState().doc;
    return `${d.environment.ground.mode}/${d.render.contactShadows}`;
  });
  b.pruefe('Boden und Kontaktschatten sind nach der Prüfung wiederhergestellt', umgebung === 'solid/true', umgebung);
  await auswahlAufheben(page);
  await tid(page, 'tool-select').click();
  for (const name of ['grid', 'axes']) await ansichtsschalter(page, name, true);
  for (const name of ['skeleton']) await ansichtsschalter(page, name, false);
}

// ---------------------------------------------------------------------------------------------
// Kriterium 7: Sequenz-Export über den Dialog
// ---------------------------------------------------------------------------------------------

async function k7(c) {
  const { page, b } = c;
  b.kriterium(7, TITEL[7]);

  // Ausgabeauflösung im Eigenschaften-Panel (unabhängig von der Fenstergröße)
  await auswahlAufheben(page);
  await feld(page, 'output-width', BREITE);
  const ausgabe = await page.evaluate(() => window.__previs.store.useStore.getState().doc.output);
  b.pruefe(`Ausgabeauflösung ${BREITE} × ${HOEHE} eingestellt (16:9, Höhe folgt der Breite)`, ausgabe.width === BREITE && ausgabe.height === HOEHE, `${ausgabe.width} × ${ausgabe.height}`);

  // Der Läufer ist ausgewählt, damit er eine eigene Maskenebene erhalten kann.
  await waehleImBaum(page, c.ids.laeufer);
  await setzeFrame(page, 17);
  await tid(page, 'open-export').click();
  await page.waitForSelector('[data-testid="export-dialog"]');
  const dialog = tid(page, 'export-dialog');
  await dialog.getByRole('radio', { name: 'Gesamte Timeline' }).click();
  await dialog.getByRole('radio', { name: 'ZIP-Datei' }).click();
  let alleAn = true;
  for (const pass of ['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId']) alleAn = (await schalter(page, `pass-${pass}`, true)) && alleAn;
  await schalter(page, 'pose-json', true);
  await tid(page, 'pose-occlusion').selectOption('none');
  await schalter(page, 'rgb-transparent', false);
  await schalter(page, 'depth-ground', false);
  await tid(page, 'depth-fit').click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="depth-fit"]').disabled, null, { timeout: 120000 });
  await pause(page, 300);
  await tid(page, 'mask-add').click();
  await tid(page, 'mask-add-selection').click();
  await tid(page, 'mask-add').click();
  await tid(page, 'mask-add-all-figures').click();
  await pause(page, 300);
  const einstellungen = await page.evaluate(() => JSON.parse(JSON.stringify(window.__previs.store.useStore.getState().doc.exportSettings)));
  c.einstellungen = einstellungen;
  b.pruefe('Im Exportdialog alle sechs Durchläufe eingeschaltet, Umfang „Gesamte Timeline“, Ziel „ZIP-Datei“', alleAn && einstellungen.range.mode === 'all' && einstellungen.target === 'zip');
  b.pruefe('Zwei Maskenebenen angelegt: Läufer (aus der Auswahl) und alle Figuren', einstellungen.mask.layers.length === 2 && einstellungen.mask.layers[0].nodeIds.length === 1 && einstellungen.mask.layers[0].nodeIds[0] === c.ids.laeufer, einstellungen.mask.layers.map((l) => `„${l.name}“ (${l.nodeIds.length} Objekt${l.nodeIds.length === 1 ? '' : 'e'})`).join(', '));
  b.pruefe('Tiefenbereich über „An Szene anpassen“ bestimmt', einstellungen.depth.far > einstellungen.depth.near && einstellungen.depth.near > 1, `${einstellungen.depth.near} m bis ${einstellungen.depth.far} m`);
  const vorschau = ((await tid(page, 'export-summary').textContent()) ?? '').replace(/\s+/g, ' ').trim();
  b.hinweis(`Ankündigung im Dialog: ${vorschau}`);
  await page.waitForSelector('[data-testid="export-preview"] img', { timeout: 60000 });
  await tid(page, 'export-dialog').screenshot({ path: path.join(AUS, 'k7-exportdialog.png') });

  // ---- Zusatz: Abbrechen ------------------------------------------------------------------------
  let heruntergeladen = 0;
  const zaehleDownload = () => heruntergeladen++;
  page.on('download', zaehleDownload);
  const vorAbbruch = JSON.stringify(await A(page, 'dokument'));
  await tid(page, 'export-start').click();
  await page.waitForFunction(() => (window.__previs.exportFlow.getExportState().progress?.files ?? 0) >= 16, null, { timeout: 120000 });
  const geschrieben = await page.evaluate(() => window.__previs.exportFlow.getExportState().progress.files);
  await tid(page, 'export-cancel').click();
  await page.waitForSelector('[data-testid="export-result"][data-status="cancelled"]', { timeout: 60000 });
  await pause(page, 800);
  page.off('download', zaehleDownload);
  const abbruchText = (await tid(page, 'export-result').innerText()).replace(/\s*\n\s*/g, ': ').replace(/\s+/g, ' ').trim();
  const nachAbbruch = await A(page, 'zustand');
  b.pruefe(
    'Zusatz: „Abbrechen“ beendet den laufenden Export ohne Datei; Projekt und Zeitpunkt bleiben unverändert, ein neuer Export ist sofort möglich',
    heruntergeladen === 0 && geschrieben < 962 && nachAbbruch.frame === 17 && JSON.stringify(await A(page, 'dokument')) === vorAbbruch && (await tid(page, 'export-start').isEnabled()),
    `abgebrochen nach ${geschrieben} von 962 Dateien – „${abbruchText}“`,
  );

  const beginn = Date.now();
  const download = page.waitForEvent('download', { timeout: 30 * 60 * 1000 });
  await tid(page, 'export-start').click();
  await pause(page, 1200);
  const fortschritt = await tid(page, 'export-progress').isVisible().catch(() => false);
  const abbrechen = await tid(page, 'export-cancel').isVisible().catch(() => false);
  const datei = await download;
  const zipPfad = path.join(AUS, datei.suggestedFilename());
  await datei.saveAs(zipPfad);
  await page.waitForSelector('[data-testid="export-result"]', { timeout: 60000 });
  const status = await tid(page, 'export-result').getAttribute('data-status');
  const sekunden = (Date.now() - beginn) / 1000;
  b.pruefe('Während des Exports sind Fortschritt und „Abbrechen“ sichtbar', fortschritt && abbrechen);
  b.pruefe('Der Export endet erfolgreich mit einer ZIP-Datei', status === 'done' && fs.existsSync(zipPfad), `${path.basename(zipPfad)}, ${(fs.statSync(zipPfad).size / 1e6).toFixed(1)} MB in ${sekunden.toFixed(0)} s`);
  const danach = await A(page, 'zustand');
  b.pruefe('Der Editor steht nach dem Export unverändert auf Frame 17', danach.frame === 17);
  await page.keyboard.press('Escape');
  await pause(page, 200);
  if ((await A(page, 'zustand')).dialog) await page.evaluate(() => window.__previs.store.setDialog(null));
  await auswahlAufheben(page);

  // ---- Archiv auswerten -----------------------------------------------------------------------
  const { unzipSync } = require('fflate');
  const roh = unzipSync(new Uint8Array(fs.readFileSync(zipPfad)));
  const zip = Object.fromEntries(Object.entries(roh).filter(([name]) => !name.endsWith('/')));
  c.zip = zip;
  const meta = JSON.parse(Buffer.from(zip['metadata.json'] ?? []).toString('utf8') || '{}');
  c.meta = meta;
  b.pruefe('Das Archiv enthält metadata.json und LIESMICH.txt', !!zip['metadata.json'] && !!zip['LIESMICH.txt']);
  const ordner = new Map();
  for (const name of Object.keys(zip)) {
    const i = name.indexOf('/');
    if (i < 0) continue;
    const o = name.slice(0, i);
    if (!ordner.has(o)) ordner.set(o, []);
    ordner.get(o).push(name.slice(i + 1));
  }
  const p = meta.passes ?? {};
  const erwartet = [
    [p.rgb?.folder, 'png'],
    [p.depth?.folder, 'png'],
    [p.pose?.folder, 'png'],
    [p.pose?.json?.folder, 'json'],
    ...(p.mask?.layers ?? []).map((l) => [l.folder, 'png']),
    [p.normal?.folder, 'png'],
    [p.objectId?.folder, 'png'],
  ];
  c.ordner = { rgb: p.rgb?.folder, depth: p.depth?.folder, pose: p.pose?.folder, json: p.pose?.json?.folder, normal: p.normal?.folder, id: p.objectId?.folder, masken: p.mask?.layers ?? [] };
  b.pruefe('Je Durchlauf ein eigener Ordner: RGB, Depth, Pose, Pose-JSON, zwei Masken, Normalen, Objekt-ID', erwartet.length === 8 && erwartet.every(([o]) => typeof o === 'string' && ordner.has(o)) && ordner.size === 8, [...ordner.keys()].sort().join(', '));
  const soll = (ext) => Array.from({ length: FRAMES }, (_, f) => `${frameName(f)}.${ext}`);
  const falsch = [];
  for (const [o, ext] of erwartet) {
    const ist = (ordner.get(o) ?? []).slice().sort();
    if (JSON.stringify(ist) !== JSON.stringify(soll(ext))) falsch.push(`${o}: ${ist.length} Dateien`);
  }
  b.pruefe('Jeder Ordner enthält genau 120 Dateien: frame_000000 bis frame_000119, lückenlos', falsch.length === 0, falsch.length ? falsch.join('; ') : [...ordner.entries()].map(([o, l]) => `${o}: ${l.length}`).join(', '));
  b.pruefe('Das Archiv enthält sonst nichts (8 × 120 Dateien + 2)', Object.keys(zip).length === 8 * FRAMES + 2, `${Object.keys(zip).length} Dateien`);
  b.pruefe('metadata.json nennt 120 Frames, 24 Bilder/s und die Auflösung', meta.frames?.count === FRAMES && meta.frames?.first === 0 && meta.frames?.last === FRAMES - 1 && meta.fps === FPS && meta.resolution?.width === BREITE && meta.resolution?.height === HOEHE, `${meta.frames?.count} Frames, ${meta.fps} B/s, ${meta.resolution?.width} × ${meta.resolution?.height}`);
  const zeiten = (meta.timestamps ?? []).every((t, i) => t.frame === i && Math.abs(t.time - i / FPS) < 1e-6);
  b.pruefe('Die Zeitstempel in metadata.json sind exakt Frame / 24', (meta.timestamps ?? []).length === FRAMES && zeiten && (meta.camera?.frames ?? []).length === FRAMES, `letzter Frame: ${meta.timestamps?.[FRAMES - 1]?.time} s`);
  const groessen = new Set();
  for (const [name, data] of Object.entries(zip)) {
    if (!name.endsWith('.png')) continue;
    const kopf = H.pngKopf(data);
    groessen.add(`${kopf.width}×${kopf.height}`);
  }
  b.pruefe(`Alle ${7 * FRAMES} Bilder haben die Ausgabeauflösung`, groessen.size === 1 && groessen.has(`${BREITE}×${HOEHE}`), [...groessen].join(', '));
  const anders = (o) => !H.puffer(zip[`${o}/${frameName(0)}.png`]).equals(H.puffer(zip[`${o}/${frameName(60)}.png`]));
  b.pruefe('Die Bilder ändern sich über die Zeit (Frame 0 ≠ Frame 60 in RGB, Depth, Pose, Maske, Objekt-ID)', [c.ordner.rgb, c.ordner.depth, c.ordner.pose, c.ordner.masken[0]?.folder, c.ordner.id].every(anders));

  // Stichproben: Einzelbild-Export desselben Frames muss dieselben Dateien liefern.
  const abweichend = [];
  let verglichen = 0;
  for (const f of [0, 37, 119]) {
    await setzeFrame(page, f);
    const einzel = await exportiereFrame(page);
    for (const [name, daten] of Object.entries(einzel)) {
      if (!name.includes('/')) continue;
      verglichen++;
      if (!zip[name] || !H.puffer(zip[name]).equals(H.puffer(daten))) abweichend.push(name);
    }
  }
  b.pruefe('Stichprobe: Einzelbild-Exporte der Frames 0, 37 und 119 sind bytegleich mit den Dateien der Sequenz', abweichend.length === 0 && verglichen === 24, abweichend.length ? `abweichend: ${abweichend.join(', ')}` : `${verglichen} Dateien verglichen`);
  for (const [o, f] of [[c.ordner.rgb, 60], [c.ordner.depth, 60], [c.ordner.pose, 60], [c.ordner.normal, 60], [c.ordner.id, 60], [c.ordner.masken[0]?.folder, 60], [c.ordner.masken[1]?.folder, 60]]) {
    if (o && zip[`${o}/${frameName(f)}.png`]) fs.writeFileSync(path.join(AUS, `k7-${o}-${frameName(f)}.png`), H.puffer(zip[`${o}/${frameName(f)}.png`]));
  }
}

// ---------------------------------------------------------------------------------------------
// Kriterium 8: Deckungsgleichheit und gleicher Zeitpunkt
// ---------------------------------------------------------------------------------------------

/** Farbschlüssel des Läufers: kräftiges Magenta (Rot und Blau deutlich über Grün). */
const istMagenta = (r, g, bl) => r > 50 && bl > 50 && g < 0.6 * Math.min(r, bl);

async function k8(c) {
  const { b, zip, meta } = c;
  b.kriterium(8, TITEL[8]);
  if (!zip || !meta?.passes) {
    b.pruefe('Die Dateien des Sequenz-Exports liegen vor', false, 'Kriterium 7 hat kein auswertbares Archiv geliefert');
    return;
  }
  const o = c.ordner;
  const bildVon = (ordner, f) => H.lesePng(zip[`${ordner}/${frameName(f)}.png`]);
  const farbe = new Map(meta.passes.objectId.objects.map((e) => [e.id, (e.color[0] << 16) | (e.color[1] << 8) | e.color[2]]));
  const W = BREITE;
  const Hh = HOEHE;
  const depth = meta.passes.depth;
  b.pruefe('Depth-Einstellungen sind in metadata.json dokumentiert', depth.bitDepth === 8 && depth.curve === 'linear' && depth.nearIs === 'hell' && depth.backgroundValue === 0 && depth.includeGround === false && typeof depth.formula === 'string', `nah ${depth.near} m = hell, fern ${depth.far} m = dunkel, Hintergrund ${depth.backgroundValue}`);

  // ---- Stichproben: Silhouetten aller Durchläufe decken sich -------------------------------------
  const proben = [0, 30, 60, 90, 119];
  const summe = { maske: 0, maskenwerte: 0, depth: 0, normalAussen: 0, normalRand: 0, normalInnen: 0, innen: 0, magentaAussen: 0, magentaInnen: 0, laeuferInnen: 0, gegenprobe: [] };
  for (const f of proben) {
    const id = bildVon(o.id, f);
    const objekt = H.maske(id, (r, g, bl) => (r | g | bl) !== 0);
    // Masken = Vereinigung der Objekt-ID-Flächen ihrer Objekte
    for (const ebene of o.masken) {
      const m = bildVon(ebene.folder, f);
      summe.maskenwerte += H.zaehle(H.maske(m, (r) => r !== 0 && r !== 255));
      const farben = new Set(ebene.resolvedNodeIds.map((n) => farbe.get(n)).filter((v) => v !== undefined));
      const sollMaske = H.maske(id, (r, g, bl) => farben.has((r << 16) | (g << 8) | bl));
      summe.maske += H.unterschied(H.maske(m, (r) => r >= 128), sollMaske);
    }
    // Depth: überall dort ein Wert, wo ein Objekt liegt – und nur dort (Boden ist ausgenommen)
    summe.depth += H.unterschied(H.maske(bildVon(o.depth, f), (r) => r > 0), objekt);
    // Normalen: Hintergrundfarbe genau außerhalb der Objekte (Kanten sind geglättet → 2 Pixel Toleranz)
    const normal = H.maske(bildVon(o.normal, f), (r, g, bl) => !(r === 128 && g === 128 && bl === 255));
    const innen = H.erodiere(objekt, W, Hh, 2);
    const erweitert = H.dilatiere(objekt, W, Hh, 2);
    for (let i = 0; i < normal.length; i++) {
      if (!normal[i] || erweitert[i]) continue;
      // Am äußersten Bildrand kann ein Objekt, das um weniger als einen halben Bildpunkt ins Bild ragt,
      // im geglätteten Normalenbild erscheinen, ohne im ungeglätteten Objekt-ID-Bild einen Bildpunkt zu belegen.
      const x = i % W;
      const y = (i - x) / W;
      if (x === 0 || y === 0 || x === W - 1 || y === Hh - 1) summe.normalRand++;
      else summe.normalAussen++;
    }
    summe.normalInnen += H.ausserhalb(innen, normal);
    summe.innen += H.zaehle(innen);
    // RGB: Der magentafarbene Läufer liegt genau auf seiner Maske
    const rgb = bildVon(o.rgb, f);
    const magenta = H.maske(rgb, istMagenta);
    const laeufer = H.maske(bildVon(o.masken[0].folder, f), (r) => r >= 128);
    const laeuferInnen = H.erodiere(laeufer, W, Hh, 2);
    summe.magentaAussen += H.ausserhalb(magenta, H.dilatiere(laeufer, W, Hh, 2));
    summe.magentaInnen += H.ausserhalb(laeuferInnen, magenta);
    summe.laeuferInnen += H.zaehle(laeuferInnen);
    // Gegenprobe: gegen die Maske eines anderen Zeitpunkts passt das RGB-Bild nicht
    const g = f + 12 < FRAMES ? f + 12 : f - 12;
    const fremd = H.erodiere(H.maske(bildVon(o.masken[0].folder, g), (r) => r >= 128), W, Hh, 2);
    summe.gegenprobe.push(H.ausserhalb(fremd, magenta) / Math.max(1, H.zaehle(fremd)));
  }
  b.pruefe('Masken enthalten nur Schwarz und Weiß', summe.maskenwerte === 0);
  b.pruefe(`Masken sind in ${proben.length} Frames pixelgenau die Vereinigung der Objekt-ID-Flächen ihrer Objekte (sichtbare Bereiche, Verdeckung berücksichtigt)`, summe.maske === 0, `${summe.maske} abweichende Bildpunkte in ${proben.length * o.masken.length} Masken`);
  b.pruefe(`Depth und Objekt-ID decken sich in ${proben.length} Frames pixelgenau`, summe.depth === 0, `${summe.depth} abweichende Bildpunkte`);
  b.pruefe(
    'Normalen und Objekt-ID decken sich (Toleranz 2 Pixel für die Kantenglättung)',
    summe.normalAussen === 0 && summe.normalRand <= 40 && summe.normalInnen <= summe.innen * 0.001,
    `${summe.normalAussen} Bildpunkte außerhalb, ${summe.normalInnen} von ${summe.innen} innen ohne Normale; ${summe.normalRand} geglättete Randpunkte in der äußersten Bildzeile (ein Objekt ragt dort um weniger als einen halben Bildpunkt ins Bild und belegt im ungeglätteten Objekt-ID-Bild keinen Bildpunkt)`,
  );
  b.pruefe(
    'RGB und Maske decken sich: Der magentafarbene Läufer liegt im RGB-Bild genau auf seiner Maske',
    summe.magentaAussen <= summe.laeuferInnen * 0.01 && summe.magentaInnen <= summe.laeuferInnen * 0.02,
    `${summe.magentaAussen} magentafarbene Bildpunkte außerhalb der Maske, ${summe.magentaInnen} von ${summe.laeuferInnen} Maskenpunkten nicht magenta (Toleranz 2 Pixel)`,
  );
  b.pruefe('Gegenprobe: Mit der Maske eines 12 Frames entfernten Zeitpunkts passt das RGB-Bild nicht zusammen', summe.gegenprobe.every((a) => a > 0.5), `Anteil nicht passender Maskenpunkte: ${summe.gegenprobe.map((a) => `${Math.round(a * 100)} %`).join(', ')}`);

  // ---- Alle 120 Frames: Jeder Durchlauf zeigt den Läufer dort, wo er zu dieser Zeit sein muss -----
  const zaehler = { maske: 0, rgb: 0, id: 0, depth: 0, pose: 0, bild: 0 };
  let tiefeMax = 0;
  let poseMax = 0;
  const laeuferFarbe = farbe.get(c.ids.laeufer);
  const handRegel = meta.passes.pose.hands;
  const gesichtRegel = meta.passes.pose.face;
  let punkteGeprueft = 0;
  let punkteFarbe = 0;
  let punkteEigene = 0;
  const jeArt = { körper: [0, 0], hand: [0, 0], gesicht: [0, 0], linie: [0, 0] };
  const falscheFarben = [];
  for (let f = 0; f < FRAMES; f++) {
    const kamera = meta.camera.frames[f];
    const [x, y, z] = H.projiziere(kamera, W, Hh, laeuferBecken(c, f));
    const px = Math.round(x - 0.5);
    const py = Math.round(y - 0.5);
    if (px < 0 || py < 0 || px >= W || py >= Hh) continue;
    zaehler.bild++;
    const i = (py * W + px) * 4;
    if (bildVon(o.masken[0].folder, f).data[i] === 255) zaehler.maske++;
    const rgb = bildVon(o.rgb, f).data;
    if (istMagenta(rgb[i], rgb[i + 1], rgb[i + 2])) zaehler.rgb++;
    const id = bildVon(o.id, f).data;
    if (((id[i] << 16) | (id[i + 1] << 8) | id[i + 2]) === laeuferFarbe) zaehler.id++;
    // Depth: aus dem Grauwert zurückgerechnete Entfernung gegen die berechnete Entfernung des Beckens
    const wert = bildVon(o.depth, f).data[i];
    const gemessen = depth.near + (1 - wert / 255) * (depth.far - depth.near);
    const abw = Math.abs(gemessen - z);
    tiefeMax = Math.max(tiefeMax, abw);
    if (abw < 0.35) zaehler.depth++;
    // Pose: Mitte der beiden Hüftpunkte liegt beim projizierten Becken; Punkte tragen ihre Farbe
    const json = JSON.parse(Buffer.from(zip[`${o.json}/${frameName(f)}.json`]).toString('utf8'));
    const person = json.previs.people.find((e) => e.id === c.ids.laeufer);
    if (person) {
      const l = person.keypoints.find((k) => k.name === 'left_hip');
      const r = person.keypoints.find((k) => k.name === 'right_hip');
      const d = Math.hypot((l.x + r.x) / 2 - x, (l.y + r.y) / 2 - y);
      poseMax = Math.max(poseMax, d);
      if (d < 10 && json.previs.frame === f && Math.abs(json.previs.time - f / FPS) < 1e-6) zaehler.pose++;
    }
    if (f % 10 === 0) {
      // Zeichenregel aus metadata.json: Punkte als Kreise mit dokumentiertem Radius. Zuerst die Körperpunkte
      // aller Personen (Reihenfolge der Personenliste, je Person nach Index), darüber je Person linke Hand,
      // rechte Hand (erst die Linien, dann die Punkte) und das Gesicht; spätere überdecken frühere. Geprüft
      // wird jeder Punkt aller Personen, dessen Bildpunkt eindeutig (vollständig) von einem Kreis bedeckt ist
      // und über dem keine später gezeichnete Handlinie liegt.
      const e = H.pruefePoseBild(bildVon(o.pose, f), json, meta.passes.pose);
      punkteGeprueft += e.geprueft - e.linie[0];
      punkteFarbe += e.richtig - e.linie[1];
      punkteEigene += e.eigene;
      for (const art of Object.keys(jeArt)) {
        jeArt[art][0] += e[art][0];
        jeArt[art][1] += e[art][1];
      }
      falscheFarben.push(...e.falsch.map((text) => `Frame ${f}: ${text}`));
    }
  }
  b.pruefe('Der berechnete Beckenpunkt des Läufers liegt in allen 120 Frames im Bild', zaehler.bild === FRAMES, `${zaehler.bild} Frames`);
  b.pruefe('Maske: In allen 120 Frames ist der berechnete Ort des Läufers weiß', zaehler.maske === FRAMES, `${zaehler.maske} von ${FRAMES}`);
  b.pruefe('RGB: In allen 120 Frames ist dort der magentafarbene Läufer zu sehen', zaehler.rgb === FRAMES, `${zaehler.rgb} von ${FRAMES}`);
  b.pruefe('Objekt-ID: In allen 120 Frames trägt dieser Bildpunkt die Farbe des Läufers', zaehler.id === FRAMES, `${zaehler.id} von ${FRAMES}`);
  b.pruefe('Depth: In allen 120 Frames entspricht der Grauwert dort der berechneten Entfernung zur Kamera', zaehler.depth === FRAMES, `größte Abweichung ${tiefeMax.toFixed(3)} m (Körperdicke und 8-Bit-Stufen: ${((depth.far - depth.near) / 255).toFixed(3)} m)`);
  b.pruefe('Pose: In allen 120 Frames liegen die Hüftpunkte des Läufers am berechneten Becken, Frame und Zeit stimmen', zaehler.pose === FRAMES, `größter Abstand ${poseMax.toFixed(1)} Pixel`);
  b.pruefe(
    'Pose-Bild und Pose-JSON passen zusammen: An jedem eindeutig bedeckten Körper-, Hand- und Gesichtspunkt aller Personen steht die dokumentierte Farbe (nach der dokumentierten Zeichenreihenfolge)',
    punkteGeprueft > 3000 && punkteFarbe === punkteGeprueft && jeArt.körper[0] > 700 && jeArt.hand[0] > 1000 && jeArt.gesicht[0] > 1200,
    `${punkteFarbe} von ${punkteGeprueft} Punkten in 12 Frames (Körper ${jeArt.körper[1]} von ${jeArt.körper[0]}, Hände ${jeArt.hand[1]} von ${jeArt.hand[0]}, Gesicht ${jeArt.gesicht[1]} von ${jeArt.gesicht[0]}); ${punkteEigene} davon liegen selbst zuoberst, die übrigen sind von einem später gezeichneten Nachbarpunkt überdeckt (Hand- und Gesichtspunkte liegen bei dieser Auflösung enger als ihr Radius von ${handRegel?.pointRadiusPx} bzw. ${gesichtRegel?.pointRadiusPx} Pixel)${falscheFarben.length ? ' · ' + falscheFarben.slice(0, 3).join(' · ') : ''}`,
  );
  b.pruefe(
    'metadata.json beschreibt Hand- und Gesichtspunkte: HAND_21 mit 20 farbigen Verbindungen, FACE_70 mit Pupillen',
    handRegel?.topology === 'OpenPose HAND_21' && handRegel.pointsPerHand === 21 && handRegel.edges.length === 20 && gesichtRegel?.topology === 'OpenPose FACE_70' && gesichtRegel.points === 70 && gesichtRegel.pupils === true,
    `Hände: ${handRegel?.topology}, Linienbreite ${handRegel?.lineWidthPx} Pixel · Gesicht: ${gesichtRegel?.topology}, Punktradius ${gesichtRegel?.pointRadiusPx} Pixel`,
  );
  const k0 = meta.camera.frames[0];
  const k1 = meta.camera.frames[FRAMES - 1];
  b.pruefe(
    'Die Kamerafahrt steht je Frame in metadata.json (Start und Ende wie eingestellt)',
    Math.hypot(k0.position[0] - KAMERA.start.position[0], k0.position[1] - KAMERA.start.position[1], k0.position[2] - KAMERA.start.position[2]) < 1e-5 &&
      Math.hypot(k1.position[0] - KAMERA.ende.position[0], k1.position[1] - KAMERA.ende.position[1], k1.position[2] - KAMERA.ende.position[2]) < 1e-5 &&
      Math.abs(k0.fovVertical - KAMERA.start.fov) < 1e-3 &&
      Math.abs(k1.fovVertical - KAMERA.ende.fov) < 1e-3,
    `Frame 0: ${fmt(k0.position, 2)}, ${k0.fovVertical}° · Frame 119: ${fmt(k1.position, 2)}, ${k1.fovVertical}°`,
  );
}

// ---------------------------------------------------------------------------------------------
// Kriterium 9, Teil 2: Export
// ---------------------------------------------------------------------------------------------

async function k9Export(c) {
  const { b, zip, meta } = c;
  b.kriterium(9, TITEL[9]);
  if (!zip || !meta?.passes) {
    b.pruefe('Die Dateien des Sequenz-Exports liegen vor', false, 'Kriterium 7 hat kein auswertbares Archiv geliefert');
    return;
  }
  const personen = meta.passes.pose.people ?? [];
  b.pruefe('Der Pose-Export führt beide Modellinstanzen als Personen (Skelett erkannt)', c.instanzen.every((i) => personen.some((p) => p.id === i.id && p.source === 'asset')), personen.map((p) => `${p.name} (${p.source === 'asset' ? 'Modell' : 'Figur'})`).join(', '));
  let groesste = 0;
  let geprueft = 0;
  let schlimmster = '';
  for (let f = 0; f < FRAMES; f++) {
    const json = JSON.parse(Buffer.from(zip[`${c.ordner.json}/${frameName(f)}.json`]).toString('utf8'));
    const kamera = meta.camera.frames[f];
    for (const inst of c.instanzen) {
      const person = json.previs.people.find((p) => p.id === inst.id);
      if (!person) continue;
      for (const [name, versatz] of [['left_hip', [0.09, -0.05, 0]], ['right_hip', [-0.09, -0.05, 0]]]) {
        const punkt = person.keypoints.find((k) => k.name === name);
        const soll = H.projiziere(kamera, BREITE, HOEHE, erwartetesBecken(inst, f / FPS, versatz));
        const fehler = Math.hypot(punkt.x - soll[0], punkt.y - soll[1]);
        geprueft++;
        if (fehler > groesste) {
          groesste = fehler;
          schlimmster = `Frame ${f}, ${inst.name}, ${name}: ist ${punkt.x}/${punkt.y}, soll ${soll[0].toFixed(2)}/${soll[1].toFixed(2)}`;
        }
      }
    }
  }
  b.pruefe('Export: Die Hüftpunkte beider Instanzen liegen in allen 120 Frames an der aus Clip, Startzeit, Tempo und Kamerafahrt berechneten Stelle', geprueft === FRAMES * 4 && groesste < 0.1, `${geprueft} Punkte, größte Abweichung ${groesste.toFixed(3)} Pixel${groesste >= 0.1 ? ` (${schlimmster})` : ''}`);
  // Sichtbar im Bild: Die Silhouette der Instanz ändert sich mit dem Clip.
  const flaeche = (f, id) => {
    const o = meta.passes.objectId.objects.find((e) => e.id === id);
    const bild = H.lesePng(zip[`${c.ordner.id}/${frameName(f)}.png`]);
    return H.zaehle(H.maske(bild, (r, g, bl) => r === o.color[0] && g === o.color[1] && bl === o.color[2]));
  };
  const oben = flaeche(12, c.instanzen[0].id); // 0,5 s: Clip beginnt gerade (aufrecht)
  const unten = flaeche(31, c.instanzen[0].id); // 1,29 s: tiefster Punkt der Kniebeuge (0,8 s nach Clipstart)
  b.pruefe('Im Bild sichtbar: Die Silhouette der ersten Instanz ist in der Hocke (Frame 31) deutlich anders als aufrecht (Frame 12)', oben > 0 && unten > 0 && Math.abs(oben - unten) > oben * 0.05, `${oben} und ${unten} Bildpunkte im Objekt-ID-Bild`);
}

// ---------------------------------------------------------------------------------------------
// Kriterium 4: Speichern, schließen, öffnen
// ---------------------------------------------------------------------------------------------

async function bilderVonFrame(page, f) {
  await setzeFrame(page, f);
  const d = await exportiereFrame(page, { passes: NUR('rgb', 'depth', 'pose', 'mask', 'normal', 'objectId') });
  return Object.fromEntries(Object.entries(d).filter(([k]) => k.includes('/')));
}

async function k4(c) {
  const { page, b } = c;
  b.kriterium(4, TITEL[4]);
  await auswahlAufheben(page);
  await feld(page, 'project-name', 'Abnahme');
  await tid(page, 'viewport').hover();
  await pause(page, 150);
  b.pruefe('Projektname in der Kopfleiste gesetzt', (await A(page, 'zustand')).name === 'Abnahme');

  const vorher = await A(page, 'dokument');
  const bilderVorher = await bilderVonFrame(page, 31);
  const texturenVorher = { block: await A(page, 'texturen', c.ids.blockA), kiste: await A(page, 'texturen', c.ids.kiste) };
  b.pruefe('Vor dem Speichern tragen beide Modelle ihre Texturen', texturenVorher.block.length > 0 && texturenVorher.kiste.length > 0, `Blockfigur ${texturenVorher.block.map((t) => `${t.breite}×${t.hoehe}`).join(', ')}; Kiste ${texturenVorher.kiste.map((t) => `${t.breite}×${t.hoehe}`).join(', ')}`);

  // Speichern über das Menü
  const download = page.waitForEvent('download', { timeout: 120000 });
  await ueberMenue(page, 'menu-save')();
  const datei = await download;
  const projektPfad = path.join(AUS, datei.suggestedFilename());
  await datei.saveAs(projektPfad);
  await pause(page, 400);
  b.pruefe('„Projekt → Projekt speichern“ liefert eine .previs-Datei', projektPfad.endsWith('.previs') && fs.statSync(projektPfad).size > 10000, `${path.basename(projektPfad)}, ${(fs.statSync(projektPfad).size / 1024).toFixed(0)} KB`);
  b.pruefe('Die Anzeige wechselt auf „gespeichert“', (await tid(page, 'dirty-dot').getAttribute('data-dirty')) === 'false');
  const { unzipSync } = require('fflate');
  const paket = unzipSync(new Uint8Array(fs.readFileSync(projektPfad)));
  const namen = Object.keys(paket).filter((n) => !n.endsWith('/'));
  const endet = (s) => namen.some((n) => n.startsWith('assets/') && n.endsWith(s));
  b.pruefe('Das Paket enthält project.json und alle Modelldateien (GLB, glTF, .bin, Textur)', namen.includes('project.json') && endet('blockfigur.glb') && endet('kiste.gltf') && endet('kiste.bin') && endet('kiste_farbe.png'), namen.join(', '));
  const projekt = JSON.parse(Buffer.from(paket['project.json']).toString('utf8'));
  b.pruefe('project.json trägt Format und Version und enthält keine temporären Browser-Adressen', typeof projekt.format === 'string' && Number.isInteger(projekt.schemaVersion) && !/blob:|objectURL/.test(JSON.stringify(projekt)), `${projekt.format}, Version ${projekt.schemaVersion}`);

  // Zusatz: automatische Sicherung – Seite neu laden, ohne zu speichern
  await page.evaluate((id) => window.__previs.store.updateNode(id, 'Abnahme: ungespeicherte Änderung', (n) => {
    n.transform.position = [n.transform.position[0], n.transform.position[1], n.transform.position[2] + 0.4];
  }), c.ids.kiste);
  await pause(page, 3200);
  const ungespeichert = await A(page, 'dokument');
  await page.reload({ waitUntil: 'load' });
  await H.warteAufApp(page);
  const nachLaden = await A(page, 'dokument');
  const u1 = H.vergleiche(ungespeichert, nachLaden);
  b.pruefe('Zusatz: Nach dem Neuladen der Seite stellt die automatische Sicherung den letzten Stand wieder her (auch Ungespeichertes)', u1.length === 0, u1.length ? u1.slice(0, 3).join('; ') : 'Projektdaten identisch');
  const statusNeu = await A(page, 'assetStatus');
  b.pruefe('Zusatz: Die Modelle kommen dabei aus dem lokalen Browserspeicher', statusNeu.length === 2 && statusNeu.every((a) => a.status === 'ready'), statusNeu.map((a) => `${a.name}: ${a.status}`).join(', '));

  // Browser „schließen“: frisches Profil ohne lokale Daten, Projektdatei über das Menü öffnen
  await c.sitzung.context.close();
  c.sitzung = await H.oeffneApp(c.browser, c.url);
  c.page = c.sitzung.page;
  const neu = c.page;
  const frisch = await A(neu, 'zustand');
  const frischeAssets = await neu.evaluate(() => Object.keys(window.__previs.store.useStore.getState().doc.assets).length);
  b.pruefe('Neues Browserprofil startet ohne die Daten der ersten Sitzung', frisch.name !== 'Abnahme' && frischeAssets === 0, `Start mit „${frisch.name}“`);
  const wahl = neu.waitForEvent('filechooser');
  await ueberMenue(neu, 'menu-open')();
  await (await wahl).setFiles([projektPfad]);
  await neu.waitForFunction(() => window.__abnahme.zustand().name === 'Abnahme', null, { timeout: 60000 });
  await pause(neu, 800);
  const nachher = await A(neu, 'dokument');
  const u2 = H.vergleiche(vorher, nachher);
  b.pruefe('Nach dem Öffnen sind die Projektdaten identisch (Objekte, Posen, Keyframes, Kamera, Exporteinstellungen)', u2.length === 0, u2.length ? u2.slice(0, 4).join('; ') : `${Object.keys(nachher.nodes).length} Objekte, ${Object.keys(nachher.tracks).length} Animationsspuren`);
  const status = await A(neu, 'assetStatus');
  b.pruefe('Beide importierten Modelle sind wieder geladen', status.length === 2 && status.every((a) => a.status === 'ready'), status.map((a) => `${a.name}: ${a.status}${a.fehler ? ` – ${a.fehler}` : ''}`).join(', '));
  const texturenNachher = { block: await A(neu, 'texturen', c.ids.blockA), kiste: await A(neu, 'texturen', c.ids.kiste) };
  b.pruefe('Die Texturen sind wieder da (eingebettet im GLB und als Begleitdatei beim glTF)', JSON.stringify(texturenNachher) === JSON.stringify(texturenVorher), `Blockfigur ${texturenNachher.block.length}, Kiste ${texturenNachher.kiste.length} Textur(en)`);
  const bilderNachher = await bilderVonFrame(neu, 31);
  const abw = H.abweichendeDateien(bilderVorher, bilderNachher);
  b.pruefe('Alle Durchläufe von Frame 31 sind nach dem Öffnen bytegleich mit denen vor dem Speichern', abw.length === 0 && Object.keys(bilderNachher).length === 8, abw.length ? `abweichend: ${abw.join(', ')}` : `${Object.keys(bilderNachher).length} Dateien verglichen`);
  b.pruefe('Das geöffnete Projekt gilt als gespeichert', (await tid(neu, 'dirty-dot').getAttribute('data-dirty')) === 'false');
  await tid(neu, 'viewport').screenshot({ path: path.join(AUS, 'k4-nach-dem-oeffnen.png') });

  // Beschädigte und fremde Dateien: verständliche Meldung, Projekt bleibt erhalten
  const kaputt = path.join(AUS, 'beschaedigt.previs');
  const daten = fs.readFileSync(projektPfad);
  fs.writeFileSync(kaputt, daten.subarray(0, Math.floor(daten.length * 0.6)));
  const fremd = path.join(AUS, 'fremd.previs');
  fs.writeFileSync(fremd, 'Das ist keine Projektdatei.');
  const meldungen = [];
  for (const pfad of [kaputt, fremd]) {
    const w = neu.waitForEvent('filechooser');
    await ueberMenue(neu, 'menu-open')();
    await (await w).setFiles([pfad]);
    await pause(neu, 1200);
    const fehler = (await A(neu, 'meldungen')).filter((m) => m.art === 'error');
    meldungen.push(fehler.length ? fehler[fehler.length - 1].text : '');
  }
  const unveraendert = H.vergleiche(nachher, await A(neu, 'dokument')).length === 0;
  b.pruefe('Beschädigte und fremde Dateien führen zu einer verständlichen Fehlermeldung, das offene Projekt bleibt unverändert', meldungen.every((m) => m.length > 20) && unveraendert, meldungen.map((m) => `„${m}“`).join(' · '));
}

// ---------------------------------------------------------------------------------------------
// Kriterium 10
// ---------------------------------------------------------------------------------------------

async function k10(c) {
  const { page, b } = c;
  b.kriterium(10, TITEL[10]);
  await auswahlAufheben(page);

  // Funktionsübersicht
  await tid(page, 'open-functions').click();
  await page.waitForSelector('[data-testid="functions-dialog"]');
  const zeilen = await page.locator('[data-testid="functions-dialog"] tr[data-status]').evaluateAll((els) => els.map((el) => ({ status: el.dataset.status, text: el.querySelectorAll('td')[1]?.textContent?.replace(/\s+/g, ' ').trim() ?? '', marke: el.querySelector('.badge')?.textContent?.trim() ?? '' })));
  const ausstehend = zeilen.filter((z) => z.status === 'pending');
  const verfuegbar = zeilen.filter((z) => z.status === 'ok');
  b.pruefe('Die Funktionsübersicht trennt „verfügbar“ und „ausstehend“', verfuegbar.length > 10 && ausstehend.length > 3 && ausstehend.every((z) => z.marke === 'ausstehend') && verfuegbar.every((z) => z.marke === 'verfügbar'), `${verfuegbar.length} verfügbar, ${ausstehend.length} ausstehend`);
  b.hinweis(`Als ausstehend geführt: ${ausstehend.map((z) => z.text).join(' · ')}`);
  await tid(page, 'functions-dialog').screenshot({ path: path.join(AUS, 'k10-funktionsuebersicht.png') });
  await page.keyboard.press('Escape');
  await pause(page, 200);

  // Projektmenü: Die direkte Übertragung an ComfyUI war früher ein gesperrter Eintrag – jetzt ist sie benutzbar.
  await tid(page, 'menu-project').click();
  await pause(page, 150);
  const eintraege = await page.locator('.menu-list .menu-item').evaluateAll((els) => els.map((el) => {
    const marke = el.querySelector('.badge-pending');
    const text = (el.textContent ?? '').replace(marke?.textContent ?? '\u0000', ' ').replace(/\s+/g, ' ').trim();
    return { text, gesperrt: el.disabled, marke: !!marke };
  }));
  const markiert = eintraege.filter((e) => e.marke);
  const comfyEintrag = eintraege.filter((e) => e.text.includes('ComfyUI'));
  b.pruefe('Projektmenü: Kein Eintrag trägt mehr die Marke „ausstehend“; „An ComfyUI senden …“ ist benutzbar', markiert.length === 0 && comfyEintrag.length === 1 && !comfyEintrag[0].gesperrt && (await tid(page, 'menu-comfyui').count()) === 1, comfyEintrag.map((e) => e.text).join(' · '));
  b.pruefe('Alle Menüeinträge sind benutzbar', eintraege.length > 5 && eintraege.every((e) => !e.gesperrt), `${eintraege.length} Einträge`);
  await page.locator('.menu-list').first().screenshot({ path: path.join(AUS, 'k10-menue.png') }).catch(() => {});
  await page.keyboard.press('Escape');
  await pause(page, 150);

  // Bibliothek: weitere Formate
  await tid(page, 'library-tab-assets').click();
  const bibliothek = await tid(page, 'library').locator('.badge-pending').count();
  const bibliothekText = (await tid(page, 'library').textContent()) ?? '';
  const hinweis = bibliothekText.includes('Collada') && bibliothekText.includes('USD');
  b.pruefe('Bibliothek „Eigene“: weitere Formate (Collada, USD, VRM …) sind als ausstehend markiert', bibliothek >= 1 && hinweis);

  // Exportdialog
  await tid(page, 'open-export').click();
  await page.waitForSelector('[data-testid="export-dialog"]');
  const exportMarken = await tid(page, 'export-dialog').locator('.badge-pending').evaluateAll((els) => els.map((el) => (el.parentElement?.textContent ?? '').replace(/\s+/g, ' ').trim()));
  const alleTexte = exportMarken.join(' | ');
  // Hand- und Gesichtspunkte waren früher ein ausstehender Hinweis – jetzt sind es Schalter der Pose-Karte.
  const poseWarAn = await tid(page, 'pass-pose').isChecked();
  await schalter(page, 'pass-pose', true);
  const handSchalter = [];
  for (const id of ['pose-hands', 'pose-face', 'pose-pupils']) handSchalter.push((await tid(page, id).count()) === 1 && (await tid(page, id).isEnabled()) && (await tid(page, id).isChecked()));
  b.pruefe('Exportdialog: Hand- und Gesichtspunkte sind nicht mehr ausstehend – Hände, Gesicht und Pupillen lassen sich in der Pose-Karte schalten und sind eingeschaltet', exportMarken.length === 0 && handSchalter.length === 3 && handSchalter.every(Boolean), `Schalter: ${handSchalter.map((an) => (an ? 'an' : 'fehlt oder aus')).join(', ')} · ${exportMarken.length} Marken „ausstehend“ im Dialog`);
  if (!poseWarAn) await schalter(page, 'pass-pose', false);
  // Der Export mit mehreren Kameras war früher ein ausstehender Hinweis – jetzt lässt er sich im Dialog einschalten.
  const mehrKameras = tid(page, 'export-camera-mode-multi');
  b.pruefe('Exportdialog: Der Export mit mehreren Kameras ist nicht mehr ausstehend – „Mehrere Kameras“ lässt sich wählen', !alleTexte.includes('Mehrere Kameras') && (await mehrKameras.count()) === 1 && (await mehrKameras.isEnabled()), `Kameramodus: ${(await tid(page, 'export-camera-mode').locator('button').allTextContents()).join(' · ')}`);
  // Die Direktübergabe war früher ein ausstehender Hinweis – jetzt ist ComfyUI ein wählbares Ziel.
  const zielComfy = tid(page, 'export-target-comfyui');
  b.pruefe('Exportdialog: Die Direktübergabe ist nicht mehr ausstehend – „ComfyUI“ lässt sich als Ziel wählen', !alleTexte.includes('ComfyUI') && (await zielComfy.count()) === 1 && (await zielComfy.isEnabled()), `Ziele: ${(await tid(page, 'export-target').locator('button').allTextContents()).join(' · ')}`);
  // Konturen, Lineart und Canny waren früher eine ausstehende Karte – jetzt sind es einschaltbare Durchläufe.
  const ausstehendeKarten = await tid(page, 'export-dialog').locator('.pass-card.is-pending').count();
  const linienSchalter = [];
  for (const pass of ['contour', 'lineart', 'canny']) linienSchalter.push(await tid(page, `pass-${pass}`).count());
  b.pruefe('Keine Durchlauf-Karte ist mehr ausstehend: Konturen, Lineart und Canny lassen sich einschalten', ausstehendeKarten === 0 && linienSchalter.every((n) => n === 1) && !alleTexte.includes('Canny'), `Schalter: ${linienSchalter.join(', ')}`);
  await page.keyboard.press('Escape');
  await pause(page, 200);
  if ((await A(page, 'zustand')).dialog) await page.evaluate(() => window.__previs.store.setDialog(null));

  // Regel für die ganze Oberfläche: Was die Marke trägt, lässt sich nicht auslösen.
  const ausloesbar = await page.evaluate(() => [...document.querySelectorAll('button .badge-pending, a .badge-pending')].filter((el) => !el.closest('button, a').disabled).length);
  b.pruefe('Keine Schaltfläche mit der Marke „ausstehend“ ist auslösbar', ausloesbar === 0);

  // Ein nicht unterstütztes Format wird beim Import klar abgelehnt
  const dae = path.join(AUS, 'modell.dae');
  fs.writeFileSync(dae, '<?xml version="1.0" encoding="utf-8"?>\n<COLLADA version="1.4.1"><!-- Platzhalter für die Abnahmeprüfung --></COLLADA>\n');
  const vorher = await page.evaluate(() => Object.keys(window.__previs.store.useStore.getState().doc.assets).length);
  const ergebnis = await importiere(page, ueberMenue(page, 'menu-import'), [dae]);
  const nachher = await page.evaluate(() => Object.keys(window.__previs.store.useStore.getState().doc.assets).length);
  b.pruefe('Der Import einer Collada-Datei (.dae) wird mit verständlicher Meldung abgelehnt und legt nichts an', ergebnis.length === 1 && /noch nicht unterstützt/.test(ergebnis[0].fehler ?? '') && vorher === nachher, ergebnis.map((o) => o.fehler).join(' '));

  // Hilfe nennt die Dokumentation
  await tid(page, 'open-help').click();
  await page.waitForSelector('[data-testid="help-dialog"]');
  const hilfe = (await tid(page, 'help-dialog').textContent()) ?? '';
  b.pruefe('Die Hilfe ist auf Deutsch und nennt Tastenkürzel', hilfe.includes('Tastenkürzel') || hilfe.includes('Strg'));
  await page.keyboard.press('Escape');
}

// ---------------------------------------------------------------------------------------------
// Ablauf
// ---------------------------------------------------------------------------------------------

async function main() {
  const playwright = H.ladePlaywright();
  fs.mkdirSync(AUS, { recursive: true });
  const b = new H.Bericht();
  console.log('Abnahmeprüfung Previs Studio');
  const server = await H.starteServer();
  console.log(`Anwendung: ${server.url}${server.extern ? ' (vorgegeben über PREVIS_URL)' : ' (eigener Entwicklungsserver)'}`);
  const browser = await H.starteBrowser(playwright);
  const c = { b, browser, url: server.url, sitzung: null, page: null, ids: null };
  const konsole = [];
  let version = '';
  try {
    c.sitzung = await H.oeffneApp(browser, server.url);
    c.page = c.sitzung.page;
    version = await c.page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
      return `${navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] ?? 'Browser'}; ${info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'WebGL'}`;
    });
    const schritte = [k1, k2, k3, k5, animation, k9Scrubben, k6, k7, k8, k9Export, k4, k10];
    for (const schritt of schritte) {
      const sitzung = c.sitzung;
      try {
        await schritt(c);
      } catch (e) {
        b.pruefe(`Ablauf „${schritt.name}“ vollständig durchlaufen`, false, e && e.message ? e.message.split('\n')[0] : String(e));
        console.log(e && e.stack ? e.stack : e);
        await c.page.screenshot({ path: path.join(AUS, `fehler-${schritt.name}.png`) }).catch(() => {});
        await c.page.keyboard.press('Escape').catch(() => {});
        await c.page.evaluate(() => window.__previs.store.setDialog(null)).catch(() => {});
      }
      b.ende();
      if (sitzung !== c.sitzung) konsole.push(...sitzung.konsole);
      if (process.env.PREVIS_BIS === schritt.name) break;
    }
    konsole.push(...c.sitzung.konsole);
  } finally {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }

  b.kriterium(0, 'Allgemein');
  b.pruefe('Keine Fehlermeldungen in der Browser-Konsole während der gesamten Prüfung', konsole.length === 0, konsole.slice(0, 5).join(' | '));
  b.ende();

  b.kriterien.sort((x, y) => (x.nr || 99) - (y.nr || 99));
  const fehler = b.fehler;
  const dauer = ((Date.now() - b.start) / 1000).toFixed(0);
  const kopf = [
    `Datum: ${new Date().toISOString()}`,
    `Umgebung: ${version}; Node ${process.version}`,
    `Dauer: ${dauer} s · Prüfungen: ${b.anzahl} · Fehler: ${fehler.length}`,
    '',
    'Die Szene wird über die Oberfläche aufgebaut (Bibliothek, Menüs, Eingabefelder, Maus im Viewport). Per Skript gesetzt werden nur die Aufstellung der Objekte und die Startlage der Kamera. Geprüft wird an den exportierten Dateien und am Zustand der 3D-Szene.',
  ];
  fs.writeFileSync(path.join(AUS, 'bericht.md'), b.markdown(kopf));
  console.log('\n════════════════════════════════════════════════════════════════════');
  console.log(b.zusammenfassung());
  console.log('════════════════════════════════════════════════════════════════════');
  console.log(`${b.anzahl} Prüfungen, ${fehler.length} Fehler, ${dauer} s. Bericht und Dateien: ${path.relative(process.cwd(), AUS) || AUS}`);
  if (fehler.length) {
    console.log('\nFehlgeschlagen:');
    for (const f of fehler) console.log(`  [${f.kriterium}] ${f.text}${f.detail ? ` – ${f.detail}` : ''}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e && e.message ? e.message : e);
  process.exit(1);
});
