/*
 * Prüfung der Erweiterungen ab Version 0.2 – Aufruf: npm run test:erweiterungen
 *
 * Bedient die echte Anwendung in einem Browser ohne Fenster und prüft die Funktionen, die nach den
 * ersten beiden Ausbaustufen hinzugekommen sind: importierte Skelette posieren und Gelenke von Hand
 * zuordnen, Kurveneditor und Clip-Überblendung, Vorschauvideo, FBX- und OBJ-Import, Konturen,
 * Lineart und Canny, direkte Übertragung an ComfyUI, mehrere Kameras in einem Exportlauf, Finger und Gesicht,
 * KI-Anbindung über den MCP-Server (echter Serverprozess, MCP-Client des offiziellen SDK).
 *
 * Voraussetzungen und Umgebungsvariablen wie bei der Abnahmeprüfung (siehe abnahme.cjs).
 * PREVIS_NUR=<Text> beschränkt den Lauf auf Abschnitte, deren Titel den Text enthält.
 * PREVIS_PYTHON=<Programm> nennt ein Python mit OpenCV für den Gegenversuch zu den Canny-Kanten.
 * PREVIS_BRIDGE_PYTHON=<Programm> nennt ein Python mit numpy, Pillow und aiohttp (wie ComfyUI es
 * mitbringt) für die Prüfung der ComfyUI-Übertragung; ohne ein solches Python entfällt dieser Teil.
 * PREVIS_BILDER=<Ordner> legt einzelne Pose-Bilder der Hand- und Gesichtsprüfung und die Vorschaubilder
 * der KI-Anbindung zur Ansicht ab.
 */

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const H = require('./hilfen.cjs');

const BEISPIELE = path.join(H.ROOT, 'beispiel-assets');
const A = (page, name, ...args) => page.evaluate(([n, a]) => window.__abnahme[n](...a), [name, args]);
const zeile = (page, id) => page.locator(`[data-testid="tree-row"][data-node-id="${id}"]`);
const GRAD = Math.PI / 180;

// ---------------------------------------------------------------------------------------------
// Hilfen
// ---------------------------------------------------------------------------------------------

async function neuesProjekt(h) {
  await h.ev(() => window.__previs.project.newProject());
  await h.wait(300);
}

/** Trägt einen Wert in ein Eingabefeld ein und bestätigt mit der Eingabetaste. */
async function feld(h, id, wert) {
  const f = typeof id === 'string' ? h.tid(id) : id;
  await f.click();
  await f.fill(String(wert));
  await f.press('Enter');
  await h.wait(120);
}

const zustand = (h) => h.ev(() => {
  const s = window.__previs.store.useStore.getState();
  return { poseMode: s.poseMode, sub: s.sub, auswahl: s.selection, dialog: s.dialog, space: s.space, tool: s.tool, zeit: s.time, frame: Math.round(s.time * s.doc.timeline.fps) };
});

const stand = (h) =>
  h.ev(() => {
    const s = window.__previs.store.useStore.getState();
    return {
      dialog: s.dialog,
      auswahl: s.selection,
      berichte: window.__previs.project.getImportState().outcomes.map((o) => ({ datei: o.fileName, fehler: o.error ?? null, hinweise: o.warnings })),
      assets: Object.values(s.doc.assets).map((a) => ({ id: a.id, name: a.name, format: a.format, dateien: a.files.map((f) => f.path), skelett: a.rigClass, knochen: a.boneNames, zuordnung: a.humanoidMap, clips: a.clips.map((c) => c.name), texturen: a.stats.textures })),
      instanzen: Object.values(s.doc.nodes)
        .filter((n) => n.type === 'asset')
        .map((n) => ({ id: n.id, assetId: n.assetId, name: n.name, ort: n.transform.position })),
    };
  });

/** Legt Dateien per Drag-and-drop ab und wartet, bis der Import abgeschlossen ist. Eine Datei ist ein Pfad oder { name, daten: Buffer }. */
async function ablegen(page, h, dateien) {
  const daten = dateien.map((d) => (typeof d === 'string' ? { name: path.basename(d), b64: fs.readFileSync(d).toString('base64') } : { name: d.name, b64: Buffer.from(d.daten).toString('base64') }));
  await page.evaluate(() => {
    window.__vorImport = window.__previs.project.getImportState().outcomes;
  });
  await page.evaluate((liste) => {
    const dt = new DataTransfer();
    for (const d of liste) dt.items.add(new File([Uint8Array.from(atob(d.b64), (c) => c.charCodeAt(0))], d.name));
    for (const art of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(art, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, daten);
  await page.waitForFunction(
    () => {
      const s = window.__previs.project.getImportState();
      return !s.active && s.outcomes !== window.__vorImport && s.outcomes.length > 0;
    },
    null,
    { timeout: 120000 },
  );
  await h.wait(400);
  const e = await stand(h);
  if (e.dialog === 'import') {
    await h.tid('import-close').click();
    await h.wait(150);
  }
  await A(page, 'assetStatus');
  return e;
}

/** Benennt in einer GLB-Datei Knoten um (z. B. Knochen), ohne die Daten sonst zu verändern. */
function glbUmbenennen(daten, umbenennen) {
  const jsonLaenge = daten.readUInt32LE(12);
  const json = JSON.parse(daten.subarray(20, 20 + jsonLaenge).toString('utf8'));
  for (const node of json.nodes ?? []) if (node.name) node.name = umbenennen(node.name);
  let text = Buffer.from(JSON.stringify(json), 'utf8');
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
  const rest = daten.subarray(20 + jsonLaenge);
  const kopf = Buffer.alloc(20);
  daten.copy(kopf, 0, 0, 12);
  kopf.writeUInt32LE(20 + text.length + rest.length, 8);
  kopf.writeUInt32LE(text.length, 12);
  kopf.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([kopf, text, rest]);
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const laenge = (v) => Math.hypot(v[0], v[1], v[2]);
const abstand = (a, b) => laenge(sub(a, b));
const fest = (v, n = 4) => v.map((x) => x.toFixed(n)).join(', ');
const winkelXY = (v) => Math.atan2(v[1], v[0]) / GRAD;
/** Winkelunterschied in Grad, auf (−180, 180] gebracht. */
const winkelDiff = (a, b) => {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
};
const drehZ = (v, grad) => [v[0] * Math.cos(grad * GRAD) - v[1] * Math.sin(grad * GRAD), v[0] * Math.sin(grad * GRAD) + v[1] * Math.cos(grad * GRAD), v[2]];

/** Sucht entlang einer Linie von Weltpunkten die Stelle, an der der Gizmo-Griff der gewünschten Achse unter der Maus liegt. */
async function sucheGriff(page, h, achse, punktBei, von = 0.04, bis = 2.5, schritt = 0.02) {
  for (let d = von; d < bis; d += schritt) {
    const pt = await h.project(punktBei(d));
    await page.mouse.move(pt.x, pt.y);
    await h.wait(25);
    const axis = await h.ev(() => window.__previs.controller.gizmo.axis);
    if (axis === achse) return { pt, d };
  }
  return null;
}

async function zieheVonNach(page, h, von, nach) {
  await page.mouse.move(von.x, von.y);
  await h.wait(80);
  await page.mouse.down();
  await page.mouse.move((von.x + nach.x) / 2, (von.y + nach.y) / 2, { steps: 4 });
  await page.mouse.move(nach.x, nach.y, { steps: 6 });
  await page.mouse.up();
  await h.wait(250);
}

/** Pose-Export des aktuellen Frames: JSON und Metadaten. */
async function poseExport(h, groesse = { width: 640, height: 360 }) {
  const ex = await h.exportiere({ range: { mode: 'current' }, passes: { rgb: false, depth: false, pose: true, mask: false, normal: false, objectId: false }, pose: { includeMappedAssets: true, writeJson: true } }, groesse);
  const namen = Object.keys(ex.files);
  const json = JSON.parse(Buffer.from(ex.files[namen.find((n) => n.startsWith('pose') && n.endsWith('.json'))], 'base64').toString('utf8'));
  const meta = JSON.parse(Buffer.from(ex.files['metadata.json'], 'base64').toString('utf8'));
  return { json, meta, namen, ...groesse };
}

// ---------------------------------------------------------------------------------------------
// 1. Importierte Skelette posieren, Gelenke von Hand zuordnen
// ---------------------------------------------------------------------------------------------

async function rigs(page, h, check) {
  const K = (n) => `mixamorig${n}`;
  const welt = (id, name) => A(page, 'knochenWelt', id, name);
  const knochenPose = async (id) => (await A(page, 'knotenDaten', id)).bonePose;

  await neuesProjekt(h);
  let e = await ablegen(page, h, [path.join(BEISPIELE, 'blockfigur.glb')]);
  const figur = e.instanzen[0]?.id;
  const asset = e.assets[0];
  check('Modell mit Skelett importiert', !!figur && asset.skelett === 'humanoid' && asset.knochen.length === 22, `${asset?.knochen.length} Knochen, Einordnung ${asset?.skelett}`);

  // --- Pose-Abschnitt und Pose-Modus --------------------------------------------------------------
  await zeile(page, figur).click();
  await h.wait(200);
  check('Die Eigenschaften zeigen für das Modell den Abschnitt „Pose“ mit allen Knochen zur Auswahl', (await h.tid('bone-select').locator('option').count()) === asset.knochen.length + 1);
  check('Der Pose-Schalter in der Werkzeugleiste ist für das Modell verfügbar', await h.tid('pose-mode').isEnabled());
  await h.tid('viewport-surface').hover();
  await page.keyboard.press('f');
  await h.wait(700);
  await page.keyboard.press('p');
  await h.wait(300);
  let z = await zustand(h);
  check('P schaltet den Pose-Modus für das importierte Modell ein', z.poseMode === true && z.auswahl.join() === figur);

  // --- Knochen im Viewport anklicken ---------------------------------------------------------------
  const unterarm = await welt(figur, K('LeftForeArm'));
  const hand0 = await welt(figur, K('LeftHand'));
  const v0 = sub(hand0, unterarm);
  let pt = await h.project(unterarm);
  await page.mouse.move(pt.x, pt.y);
  await h.wait(120);
  await page.mouse.click(pt.x, pt.y);
  await h.wait(250);
  z = await zustand(h);
  check('Ein Klick auf einen Knochenpunkt im Viewport wählt diesen Knochen', z.sub?.kind === 'bone' && z.sub.bone === K('LeftForeArm') && z.sub.nodeId === figur, JSON.stringify(z.sub));
  check('Die Knochenauswahl in den Eigenschaften folgt dem Klick', (await h.tid('bone-select').inputValue()) === K('LeftForeArm'));

  // --- Drehen per Zahleneingabe -------------------------------------------------------------------
  await feld(h, 'bone-rot-2', 60);
  let pose = await knochenPose(figur);
  const q = pose[K('LeftForeArm')] ?? [0, 0, 0, 1];
  check('Drehung per Zahleneingabe wird als Zusatzdrehung des Knochens gespeichert (60° um Z)', Math.abs(q[2] - Math.sin(30 * GRAD)) < 1e-6 && Math.abs(q[3] - Math.cos(30 * GRAD)) < 1e-6 && Object.keys(pose).length === 1, fest(q));
  let hand = await welt(figur, K('LeftHand'));
  let v1 = sub(hand, await welt(figur, K('LeftForeArm')));
  check('Das Skelett folgt: Die Hand schwenkt um 60° um das Ellbogengelenk', abstand(v1, drehZ(v0, 60)) < 1e-5, `Unterarm→Hand ${fest(v0)} → ${fest(v1)}`);
  check('Die Anzeige nennt die Zahl der gedrehten Knochen', (await h.tid('bone-count').innerText()).includes('1 Knochen'));

  // --- Drehen am Ring: lokale Achsen ---------------------------------------------------------------
  await h.tid('space-local').click();
  await h.wait(200);
  const c = Math.SQRT1_2;
  let mitte = await welt(figur, K('LeftForeArm'));
  let griff = await sucheGriff(page, h, 'Z', (d) => [mitte[0] - d * c, mitte[1] + d * c, mitte[2]]);
  if (!griff) throw new Error('Dreh-Ring (Z) am Knochen nicht gefunden');
  let ziel = await h.project([mitte[0] - griff.d * c - 0.12 * c, mitte[1] + griff.d * c - 0.12 * c, mitte[2]]);
  await zieheVonNach(page, h, griff.pt, ziel);
  pose = await knochenPose(figur);
  const q2 = pose[K('LeftForeArm')] ?? [0, 0, 0, 1];
  const winkel2 = (2 * Math.atan2(q2[2], q2[3])) / GRAD;
  check('Ziehen am Ring dreht den Knochen um seine eigene Achse (lokal, Z)', Math.abs(q2[0]) < 1e-6 && Math.abs(q2[1]) < 1e-6 && Math.abs(winkelDiff(winkel2, 60)) > 3, `60,0° → ${winkel2.toFixed(1)}°`);
  hand = await welt(figur, K('LeftHand'));
  mitte = await welt(figur, K('LeftForeArm'));
  v1 = sub(hand, mitte);
  check('Die Knochenlänge bleibt beim Drehen erhalten', Math.abs(laenge(v1) - laenge(v0)) < 1e-6, `${laenge(v0).toFixed(5)} m → ${laenge(v1).toFixed(5)} m`);

  // --- Drehen am Ring: globale Achsen (Knochen ist bereits verdreht) ---------------------------------
  await h.tid('space-world').click();
  await h.wait(200);
  griff = await sucheGriff(page, h, 'Y', (d) => [mitte[0] + d * c, mitte[1], mitte[2] + d * c]);
  if (!griff) throw new Error('Dreh-Ring (Y) am Knochen nicht gefunden');
  ziel = await h.project([mitte[0] + griff.d * c + 0.12 * c, mitte[1], mitte[2] + griff.d * c - 0.12 * c]);
  await zieheVonNach(page, h, griff.pt, ziel);
  const hand2 = await welt(figur, K('LeftHand'));
  const v2 = sub(hand2, await welt(figur, K('LeftForeArm')));
  const gedreht = Math.abs(winkelDiff(Math.atan2(v2[2], v2[0]) / GRAD, Math.atan2(v1[2], v1[0]) / GRAD));
  check(
    'Globale Achsen: Drehen um Y schwenkt den bereits verdrehten Knochen um die senkrechte Weltachse (Höhe der Hand bleibt)',
    Math.abs(v2[1] - v1[1]) < 1e-5 && Math.abs(laenge(v2) - laenge(v1)) < 1e-6 && gedreht > 3 && Math.abs(v1[1]) > 0.05,
    `Unterarm→Hand ${fest(v1)} → ${fest(v2)} (${gedreht.toFixed(1)}° um Y)`,
  );

  // --- Rückgängig / Wiederholen --------------------------------------------------------------------
  const poseNachDrehen = await knochenPose(figur);
  await h.tid('undo').click();
  await h.wait(200);
  const v3 = sub(await welt(figur, K('LeftHand')), await welt(figur, K('LeftForeArm')));
  check('Rückgängig nimmt die letzte Drehung am Ring in einem Schritt zurück', abstand(v3, v1) < 1e-6, fest(v3));
  await h.tid('redo').click();
  await h.wait(200);
  check('Wiederholen stellt sie wieder her', JSON.stringify(await knochenPose(figur)) === JSON.stringify(poseNachDrehen));
  await h.tid('space-local').click();

  // --- Einzelnen Knochen und alles zurücksetzen ---------------------------------------------------
  await h.tid('bone-select').selectOption(K('Head'));
  await h.wait(150);
  z = await zustand(h);
  check('Knochen lassen sich auch über die Liste wählen', z.sub?.bone === K('Head') && z.poseMode);
  await feld(h, 'bone-rot-1', 35);
  check('Zweiter Knochen gedreht', Object.keys(await knochenPose(figur)).length === 2);
  await h.tid('bone-reset').click();
  await h.wait(150);
  pose = await knochenPose(figur);
  check('„Diesen Knochen zurücksetzen“ entfernt nur dessen Drehung', Object.keys(pose).join() === K('LeftForeArm'));
  await h.tid('bone-reset-all').click();
  await h.wait(150);
  check('„Zurücksetzen“ stellt die Ruhepose wieder her', Object.keys(await knochenPose(figur)).length === 0 && abstand(await welt(figur, K('LeftHand')), hand0) < 1e-6);

  // --- Pose über einem laufenden Animationsclip ---------------------------------------------------
  const frames = [0, 6, 12, 20, 9, 30, 12, 47];
  const armWinkel = async () => winkelXY(sub(await welt(figur, K('RightHand')), await welt(figur, K('RightForeArm'))));
  await h.tid('clip-select').selectOption('Winken');
  await h.wait(200);
  const ohne = [];
  for (const f of frames) {
    await h.ev((n) => window.__previs.store.setFrame(n), f);
    ohne.push({ f, winkel: await armWinkel(), linkeHand: await welt(figur, K('LeftHand')) });
  }
  check('Der Clip „Winken“ bewegt den rechten Unterarm', Math.abs(winkelDiff(ohne[2].winkel, ohne[0].winkel)) > 20, ohne.map((o) => `${o.f}: ${o.winkel.toFixed(1)}°`).join(', '));
  await h.tid('bone-select').selectOption(K('RightForeArm'));
  await feld(h, 'bone-rot-2', 30);
  const mit = [];
  for (const f of frames) {
    await h.ev((n) => window.__previs.store.setFrame(n), f);
    mit.push({ f, winkel: await armWinkel(), linkeHand: await welt(figur, K('LeftHand')) });
  }
  const versatz = mit.map((m, i) => winkelDiff(m.winkel, ohne[i].winkel));
  check(
    'Die Knochendrehung wirkt zusätzlich zum Clip: In jedem Frame liegt der Unterarm genau 30° über der Clip-Bewegung',
    versatz.every((d) => Math.abs(d - 30) < 1e-3),
    versatz.map((d, i) => `${frames[i]}: +${d.toFixed(3)}°`).join(', '),
  );
  check('Wiederholtes Anfahren desselben Frames liefert dieselbe Haltung (nichts summiert sich auf)', Math.abs(mit[2].winkel - mit[6].winkel) < 1e-9);
  check('Nicht gedrehte Knochen folgen weiter unverändert dem Clip', mit.every((m, i) => abstand(m.linkeHand, ohne[i].linkeHand) < 1e-9));
  await h.tid('bone-reset-all').click();
  await h.wait(150);
  await h.ev(() => window.__previs.store.setFrame(12));
  check('Nach dem Zurücksetzen zeigt das Modell wieder die reine Clip-Bewegung', Math.abs((await armWinkel()) - ohne[2].winkel) < 1e-9);
  await h.tid('clip-select').selectOption('');
  await h.wait(150);
  await h.ev(() => window.__previs.store.setFrame(0));

  // --- Knochenpose als Keyframes ---------------------------------------------------------------------
  const hals = await welt(figur, K('Neck'));
  const kopf0 = sub(await welt(figur, K('Head')), hals);
  await h.tid('bone-select').selectOption(K('Neck'));
  await h.wait(150);
  await h.tid('key-bones').click();
  await h.wait(150);
  await h.ev(() => window.__previs.store.setFrame(24));
  await feld(h, 'bone-rot-2', 60);
  await h.tid('key-bones').click();
  await h.wait(150);
  const spur = await h.ev((id) => {
    const s = window.__previs.store.useStore.getState();
    const t = Object.values(s.doc.tracks).find((x) => x.nodeId === id && x.channel === 'bones');
    return t ? t.keys.map((k) => ({ frame: Math.round(k.time * s.doc.timeline.fps), knochen: Object.keys(k.value).length })) : null;
  }, figur);
  check('Zwei Keyframes der Knochenpose gespeichert (Frame 0 Ruhepose, Frame 24 gedreht)', !!spur && spur.length === 2 && spur[0].frame === 0 && spur[0].knochen === 0 && spur[1].frame === 24 && spur[1].knochen === 1, JSON.stringify(spur));
  const kopfBei = async (f) => {
    await h.ev((n) => window.__previs.store.setFrame(n), f);
    return sub(await welt(figur, K('Head')), await welt(figur, K('Neck')));
  };
  const k12 = await kopfBei(12);
  const k6 = winkelDiff(winkelXY(await kopfBei(6)), winkelXY(kopf0));
  const k24 = await kopfBei(24);
  check(
    'Zwischen den Keyframes wird die Knochendrehung interpoliert (Mitte = halber Winkel)',
    abstand(k12, drehZ(kopf0, 30)) < 1e-5 && abstand(k24, drehZ(kopf0, 60)) < 1e-5 && k6 > 2 && k6 < 28,
    `Frame 6: ${k6.toFixed(2)}°, Frame 12: ${winkelDiff(winkelXY(k12), winkelXY(kopf0)).toFixed(2)}°, Frame 24: ${winkelDiff(winkelXY(k24), winkelXY(kopf0)).toFixed(2)}°`,
  );
  const spurZeile = await page.locator('.track-name.is-channel', { hasText: 'Knochenpose' }).count();
  check('Die Timeline führt die Spur „Knochenpose“', spurZeile >= 1);

  // --- Speichern und Öffnen ------------------------------------------------------------------------
  await h.ev(() => window.__previs.store.setFrame(24));
  const vorher = await A(page, 'dokument');
  const kopfVorher = await welt(figur, K('Head'));
  const paket = await h.ev(async () => {
    const { blob } = await window.__previs.project.buildProjectPackage();
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  });
  await neuesProjekt(h);
  const geoeffnet = await h.ev(async (b64) => window.__previs.project.openProjectData(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), 'Rig-Test'), paket);
  await h.wait(500);
  await A(page, 'assetStatus');
  await h.ev(() => window.__previs.store.setFrame(24));
  const nachher = await A(page, 'dokument');
  const diff = H.vergleiche(vorher, nachher);
  check('Projekt speichern und öffnen erhält Knochenposen, Keyframes und Gelenkzuordnung', geoeffnet === true && diff.length === 0, diff.slice(0, 3).join('; '));
  check('Nach dem Öffnen steht das Skelett wieder in derselben Haltung', abstand(await welt(figur, K('Head')), kopfVorher) < 1e-6);

  // --- Gelenkzuordnung: lösen, automatisch erkennen ------------------------------------------------
  await h.ev(() => window.__previs.store.setFrame(0));
  await zeile(page, figur).click();
  await h.wait(200);
  let ex = await poseExport(h);
  check('Als Humanoid erkanntes Modell erscheint im Pose-Export', ex.json.people.length === 1);
  await h.tid('rigmap-open').click();
  await h.wait(250);
  check('„Gelenkzuordnung …“ öffnet den Zuordnungsdialog mit der erkannten Zuordnung', (await h.tid('rigmap-dialog').count()) === 1 && (await h.tid('rigmap-status').getAttribute('data-rig')) === 'humanoid' && (await h.tid('rigmap-hand_l').inputValue()) === K('LeftHand'));
  await h.tid('rigmap-clear').click();
  await h.wait(150);
  const fehlt = await h.tid('rigmap-status').innerText();
  check('„Alle lösen“ meldet die fehlenden Pflichtgelenke', (await h.tid('rigmap-status').getAttribute('data-rig')) === 'unmapped' && /Es fehlen 15 von 15 Pflichtgelenken/.test(fehlt), fehlt.slice(0, 90));
  await h.tid('rigmap-apply').click();
  await h.wait(250);
  e = await stand(h);
  ex = await poseExport(h);
  check('Ohne Zuordnung gilt das Modell nicht mehr als Humanoid und fehlt im Pose-Export', e.assets[0].skelett === 'unmapped' && ex.json.people.length === 0 && e.dialog === null);
  await h.tid('rigmap-open').click();
  await h.wait(250);
  await h.tid('rigmap-auto').click();
  await h.wait(150);
  check('„Automatisch erkennen“ schlägt die Zuordnung anhand der Knochennamen wieder vor', (await h.tid('rigmap-status').getAttribute('data-rig')) === 'humanoid' && (await h.tid('rigmap-thigh_r').inputValue()) === K('RightUpLeg'));
  await h.tid('rigmap-apply').click();
  await h.wait(250);
  e = await stand(h);
  ex = await poseExport(h);
  check('Nach dem Übernehmen ist das Modell wieder Humanoid und im Pose-Export enthalten', e.assets[0].skelett === 'humanoid' && ex.json.people.length === 1);

  // --- Gelenkzuordnung von Hand: Modell mit unbekannten Knochennamen -------------------------------
  const namen = {};
  const fremd = glbUmbenennen(fs.readFileSync(path.join(BEISPIELE, 'blockfigur.glb')), (name) => {
    if (!name.startsWith('mixamorig:')) return name;
    namen[name.slice(10)] = `Glied${String(Object.keys(namen).length + 1).padStart(2, '0')}`;
    return namen[name.slice(10)];
  });
  e = await ablegen(page, h, [{ name: 'gliederpuppe.glb', daten: fremd }]);
  const puppeAsset = e.assets.find((a) => a.name === 'gliederpuppe');
  const puppe = e.instanzen.find((i) => i.assetId === puppeAsset?.id)?.id;
  check('Modell mit unbekannten Knochennamen wird als „Skelett ohne Zuordnung“ importiert', !!puppe && puppeAsset.skelett === 'unmapped' && puppeAsset.knochen.length === 22 && Object.keys(puppeAsset.zuordnung).length === 0, `${puppeAsset?.knochen.slice(0, 4).join(', ')} …`);
  ex = await poseExport(h);
  check('Vor der Zuordnung erscheint nur die Blockfigur im Pose-Export', ex.json.people.length === 1);
  await zeile(page, puppe).click();
  await h.wait(200);
  await h.tid('rigmap-open').click();
  await h.wait(250);
  const ZUORDNUNG = {
    hips: 'Hips', spine: 'Spine', chest: 'Spine2', neck: 'Neck', head: 'Head',
    shoulder_l: 'LeftShoulder', upperarm_l: 'LeftArm', forearm_l: 'LeftForeArm', hand_l: 'LeftHand',
    shoulder_r: 'RightShoulder', upperarm_r: 'RightArm', forearm_r: 'RightForeArm', hand_r: 'RightHand',
    thigh_l: 'LeftUpLeg', shin_l: 'LeftLeg', foot_l: 'LeftFoot',
    thigh_r: 'RightUpLeg', shin_r: 'RightLeg', foot_r: 'RightFoot',
  };
  const slots = Object.keys(ZUORDNUNG);
  for (const slot of slots.slice(0, -1)) await h.tid(`rigmap-${slot}`).selectOption(namen[ZUORDNUNG[slot]]);
  await h.wait(150);
  z = await zustand(h);
  check('Beim Zuordnen wird der gewählte Knochen im Viewport markiert', z.poseMode === true && z.sub?.kind === 'bone' && z.sub.nodeId === puppe && z.sub.bone === namen.RightLeg, JSON.stringify(z.sub));
  let status = await h.tid('rigmap-status').innerText();
  check('Solange ein Pflichtgelenk fehlt, nennt der Dialog es beim Namen', (await h.tid('rigmap-status').getAttribute('data-rig')) === 'unmapped' && /Es fehlen 1 von 15 Pflichtgelenken: Fuß rechts/.test(status), status);
  await h.tid('rigmap-foot_r').selectOption(namen.LeftFoot);
  await h.wait(150);
  status = await h.tid('rigmap-status').innerText();
  check('Ein doppelt vergebener Knochen wird gemeldet', (await h.tid('rigmap-status').getAttribute('data-rig')) === 'unmapped' && status.includes('Mehrfach vergeben') && status.includes(namen.LeftFoot), status);
  await h.tid('rigmap-foot_r').selectOption(namen.RightFoot);
  await h.wait(150);
  check('Mit allen Pflichtgelenken meldet der Dialog „vollständig“', (await h.tid('rigmap-status').getAttribute('data-rig')) === 'humanoid');
  await h.tid('rigmap-apply').click();
  await h.wait(300);
  e = await stand(h);
  const puppeNeu = e.assets.find((a) => a.id === puppeAsset.id);
  check('Die Zuordnung von Hand macht das Modell zum Humanoid', puppeNeu.skelett === 'humanoid' && Object.keys(puppeNeu.zuordnung).length === slots.length && e.dialog === null);

  // --- Pose-Export folgt der Zuordnung und der Knochenpose -----------------------------------------
  const PUNKTE = { 3: 'RightForeArm', 4: 'RightHand', 6: 'LeftForeArm', 7: 'LeftHand', 9: 'RightLeg', 10: 'RightFoot', 12: 'LeftLeg', 13: 'LeftFoot' };
  const abweichung = async () => {
    const x = await poseExport(h);
    const person = x.json.previs.people.find((p) => p.id === puppe);
    if (!person) return { personen: x.json.people.length, max: Infinity, x };
    let max = 0;
    for (const [index, knochen] of Object.entries(PUNKTE)) {
      const p = H.projiziere(x.meta.camera.frames[0], x.width, x.height, await welt(puppe, namen[knochen]));
      const k = person.keypoints[Number(index)];
      max = Math.max(max, Math.hypot(k.x - p[0], k.y - p[1]));
    }
    return { personen: x.json.people.length, max, x, person };
  };
  let a1 = await abweichung();
  check('Das von Hand zugeordnete Modell erscheint im Pose-Export; Ellbogen, Hände, Knie und Füße liegen auf seinen Knochen', a1.personen === 2 && a1.max < 0.75, `${a1.personen} Personen, größte Abweichung ${a1.max.toFixed(3)} px`);
  const handVor = a1.person ? [a1.person.keypoints[7].x, a1.person.keypoints[7].y] : [0, 0];
  await h.tid('bone-select').selectOption(namen.LeftForeArm);
  await feld(h, 'bone-rot-2', 70);
  const a2 = await abweichung();
  const handNach = a2.person ? [a2.person.keypoints[7].x, a2.person.keypoints[7].y] : [0, 0];
  check('Eine Knochendrehung verändert den Pose-Export entsprechend (linkes Handgelenk wandert mit dem Knochen)', a2.max < 0.75 && Math.hypot(handNach[0] - handVor[0], handNach[1] - handVor[1]) > 8, `Handgelenk ${handVor.map((v) => v.toFixed(1)).join(' / ')} → ${handNach.map((v) => v.toFixed(1)).join(' / ')} px, Abweichung ${a2.max.toFixed(3)} px`);

  // --- Kopieren und Einfügen zwischen Instanzen desselben Modells -----------------------------------
  await h.tid('bone-copy').click();
  await h.ev((id) => window.__previs.project.addAssetInstance(id), puppeAsset.id);
  await h.wait(400);
  e = await stand(h);
  const zweite = e.instanzen.find((i) => i.assetId === puppeAsset.id && i.id !== puppe)?.id;
  await zeile(page, zweite).click();
  await h.wait(200);
  await h.tid('bone-paste').click();
  await h.wait(150);
  check('Die Pose lässt sich auf eine zweite Instanz desselben Modells übertragen', JSON.stringify(await knochenPose(zweite)) === JSON.stringify(await knochenPose(puppe)) && Object.keys(await knochenPose(zweite)).length === 1);
  await zeile(page, figur).click();
  await h.wait(200);
  await h.tid('bone-paste').click();
  await h.wait(150);
  const warnung = (await A(page, 'meldungen')).filter((m) => m.art === 'warning').pop();
  check('Auf ein anderes Modell wird die Pose nicht übertragen; eine Meldung erklärt warum', Object.keys(await knochenPose(figur)).length <= 1 && !!warnung && warnung.text.includes('anderen Modell'), warnung?.text ?? '');

  // --- Skelett ohne Menschengestalt ----------------------------------------------------------------
  e = await ablegen(page, h, [path.join(BEISPIELE, 'fahne.glb')]);
  const fahneAsset = e.assets.find((a) => a.name === 'fahne');
  const fahne = e.instanzen.find((i) => i.assetId === fahneAsset?.id)?.id;
  await zeile(page, fahne).click();
  await h.wait(200);
  const letzter = fahneAsset.knochen[fahneAsset.knochen.length - 1];
  const vorletzter = fahneAsset.knochen[fahneAsset.knochen.length - 2];
  const spitze0 = await welt(fahne, letzter);
  await h.tid('bone-select').selectOption(vorletzter);
  await feld(h, 'bone-rot-1', 45);
  const spitze1 = await welt(fahne, letzter);
  ex = await poseExport(h);
  check('Auch ein Skelett ohne Menschengestalt lässt sich posieren; im Pose-Export erscheint es nicht', abstand(spitze0, spitze1) > 0.01 && fahneAsset.skelett === 'unmapped' && ex.json.people.length === 3 && !ex.json.previs.people.some((p) => p.id === fahne), `${fahneAsset.knochen.length} Knochen, Ende bewegt um ${abstand(spitze0, spitze1).toFixed(3)} m`);
  await h.tid('viewport-surface').hover();
  await page.locator('body').evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('Escape');
  await h.wait(200);
  const nachEsc1 = await zustand(h);
  await page.keyboard.press('Escape');
  await h.wait(200);
  z = await zustand(h);
  check('Esc hebt erst die Knochenauswahl auf und beendet dann den Pose-Modus', nachEsc1.sub === null && nachEsc1.poseMode === true && z.poseMode === false);

  // --- Standardfigur: Gelenk mit globalen Achsen drehen --------------------------------------------
  await neuesProjekt(h);
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  const fig = (await A(page, 'knoten')).find((n) => n.type === 'figure').id;
  await zeile(page, fig).click();
  await h.tid('viewport-surface').hover();
  await page.keyboard.press('f');
  await h.wait(700);
  await page.keyboard.press('p');
  await h.wait(300);
  const schulter = await A(page, 'gelenkWelt', fig, 'upperarm_l');
  pt = await h.project(schulter);
  await page.mouse.click(pt.x, pt.y);
  await h.wait(250);
  z = await zustand(h);
  if (z.sub?.joint !== 'upperarm_l') await h.ev((id) => window.__previs.store.setSub({ kind: 'joint', nodeId: id, joint: 'upperarm_l' }), fig);
  await feld(h, 'joint-rot-2', 40);
  const s0 = await A(page, 'gelenkWelt', fig, 'upperarm_l');
  const w0 = sub(await A(page, 'gelenkWelt', fig, 'forearm_l'), s0);
  await h.tid('space-world').click();
  await h.wait(200);
  griff = await sucheGriff(page, h, 'Y', (d) => [s0[0] + d * c, s0[1], s0[2] + d * c]);
  if (!griff) throw new Error('Dreh-Ring (Y) am Gelenk nicht gefunden');
  ziel = await h.project([s0[0] + griff.d * c + 0.12 * c, s0[1], s0[2] + griff.d * c - 0.12 * c]);
  await zieheVonNach(page, h, griff.pt, ziel);
  const w1 = sub(await A(page, 'gelenkWelt', fig, 'forearm_l'), await A(page, 'gelenkWelt', fig, 'upperarm_l'));
  const umY = Math.abs(winkelDiff(Math.atan2(w1[2], w1[0]) / GRAD, Math.atan2(w0[2], w0[0]) / GRAD));
  check(
    'Standardfigur: Mit globalen Achsen dreht der Y-Ring den Oberarm um die senkrechte Weltachse (Höhe des Ellbogens bleibt)',
    Math.abs(w1[1] - w0[1]) < 1e-5 && Math.abs(laenge(w1) - laenge(w0)) < 1e-6 && umY > 3,
    `Schulter→Ellbogen ${fest(w0)} → ${fest(w1)} (${umY.toFixed(1)}° um Y)`,
  );
  await h.tid('space-local').click();
  await page.keyboard.press('Escape');
}

// ---------------------------------------------------------------------------------------------
// 2. Kurveneditor und Überblenden mehrerer Animationsclips
// ---------------------------------------------------------------------------------------------

/** Lokale Drehung und Position eines Knochens einer Instanz, passend zum aktuellen Projektstand. */
const knochenLokal = (page, id, name) =>
  page.evaluate(
    ([nodeId, bone]) => {
      window.__abnahme.knochenWelt(nodeId, bone); // gleicht die 3D-Szene mit dem Projektstand ab
      const o = window.__previs.controller.engine.sync.getObject(nodeId).getBone(bone);
      return { q: [o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w], p: [o.position.x, o.position.y, o.position.z] };
    },
    [id, name],
  );
/**
 * Winkel zwischen zwei Drehungen in Grad. Gerechnet über Differenz und Summe der normierten
 * Quaternionen: Das bleibt auch bei nahezu gleichen Drehungen genau (anders als der Arkuskosinus
 * des Skalarprodukts) und verträgt Quaternionen, die nur auf Float32-Genauigkeit normiert sind.
 */
const drehwinkel = (a, b) => {
  const la = Math.hypot(a[0], a[1], a[2], a[3]) || 1;
  const lb = Math.hypot(b[0], b[1], b[2], b[3]) || 1;
  const n = a.map((v) => v / la);
  let m = b.map((v) => v / lb);
  if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] + n[3] * m[3] < 0) m = m.map((v) => -v);
  const d = Math.hypot(n[0] - m[0], n[1] - m[1], n[2] - m[2], n[3] - m[3]);
  const su = Math.hypot(n[0] + m[0], n[1] + m[1], n[2] + m[2], n[3] + m[3]);
  return (4 * Math.atan2(d, su)) / GRAD;
};
const setzeFrame = (h, f) => h.ev((n) => window.__previs.store.setFrame(n), f);
const mitte = async (locator) => {
  const b = await locator.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

async function kurven(page, h, check) {
  const spur = (id, kanal) =>
    h.ev(
      ([nodeId, channel]) => {
        const s = window.__previs.store.useStore.getState();
        const t = Object.values(s.doc.tracks).find((x) => x.nodeId === nodeId && x.channel === channel);
        return t ? { id: t.id, keys: t.keys.map((k) => ({ id: k.id, frame: Math.round(k.time * s.doc.timeline.fps), value: k.value, interp: k.interp, ease: k.ease ?? null })) } : null;
      },
      [id, kanal],
    );
  const wertBei = (id, f) =>
    h.ev(
      ([nodeId, frame]) => {
        const { store } = window.__previs;
        store.setFrame(frame);
        return JSON.parse(JSON.stringify(store.evaluatedDoc(store.useStore.getState()).nodes[nodeId].transform.position));
      },
      [id, f],
    );
  /** Abbildung der Kurvenfläche: Wert je Pixel und Lage der Nulllinie, aus den Angaben der Zeichenfläche. */
  const flaeche = async () => {
    const svg = h.tid('curve-svg');
    const b = await svg.boundingBox();
    const min = Number(await svg.getAttribute('data-min'));
    const max = Number(await svg.getAttribute('data-max'));
    const pxProEinheit = (b.height - 26) / (max - min);
    return { b, min, max, pxProEinheit, wertBeiY: (y) => max - (y - b.y - 12) / pxProEinheit };
  };
  const key = (kurve, frame) => page.locator('[data-testid="curve-key"][data-curve="' + kurve + '"][data-frame="' + frame + '"]');

  await neuesProjekt(h);
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.wait(300);
  const box = (await A(page, 'knoten')).find((n) => n.type === 'primitive').id;
  await setzeFrame(h, 0);
  await feld(h, 'pos-0', 0);
  await h.tid('key-position').click();
  await setzeFrame(h, 24);
  await feld(h, 'pos-0', 2);
  await h.tid('key-position').click();
  await h.wait(150);
  let t = await spur(box, 'position');
  check('Zwei Positions-Keyframes über die Oberfläche gesetzt', !!t && t.keys.length === 2 && t.keys[0].value[0] === 0 && t.keys[1].value[0] === 2 && t.keys[1].frame === 24, JSON.stringify(t?.keys.map((k) => [k.frame, k.value[0]])));

  // --- Kurvenansicht --------------------------------------------------------------------------------
  await h.tid('tl-mode-curves').click();
  await h.wait(300);
  const pfade = await h.tid('curve-path').count();
  const punkte = await h.tid('curve-key').count();
  check('Die Kurvenansicht zeigt je Komponente eine Kurve mit ihren Keyframes', (await h.tid('curve-editor').count()) === 1 && pfade === 3 && punkte === 6, pfade + ' Kurven, ' + punkte + ' Keyframe-Punkte');
  const kx = t.id + ':0';
  let f = await flaeche();
  const p0 = await mitte(key(kx, 0));
  const p24 = await mitte(key(kx, 24));
  check('Keyframes liegen an der Stelle ihres Werts und ihres Frames', Math.abs(f.wertBeiY(p0.y) - 0) < 0.03 && Math.abs(f.wertBeiY(p24.y) - 2) < 0.03 && p24.x > p0.x + 50, 'Frame 0: ' + f.wertBeiY(p0.y).toFixed(3) + ' m, Frame 24: ' + f.wertBeiY(p24.y).toFixed(3) + ' m');
  const pxProFrame = (p24.x - p0.x) / 24;

  // --- Keyframe in Zeit und Wert ziehen -------------------------------------------------------------
  await zieheVonNach(page, h, p24, { x: p24.x + 3 * pxProFrame, y: p24.y - 30 });
  t = await spur(box, 'position');
  const erwartet = 2 + 30 / f.pxProEinheit;
  check(
    'Ziehen im Kurveneditor verschiebt den Keyframe in der Zeit (ganze Frames) und ändert seinen Wert',
    t.keys[1].frame === 27 && Math.abs(t.keys[1].value[0] - erwartet) < 0.02 && t.keys[1].value[1] === t.keys[0].value[1],
    'Frame 24 → ' + t.keys[1].frame + ', X 2,000 → ' + t.keys[1].value[0].toFixed(3) + ' m (erwartet ' + erwartet.toFixed(3) + ')',
  );
  await h.tid('undo').click();
  await h.wait(200);
  t = await spur(box, 'position');
  check('Rückgängig nimmt das Ziehen in einem Schritt zurück', t.keys[1].frame === 24 && t.keys[1].value[0] === 2);

  // --- Übergang mit den Anfassern formen ------------------------------------------------------------
  const vorher12 = (await wertBei(box, 12))[0];
  await page.mouse.click(p0.x, p0.y);
  await h.wait(250);
  const gewaehlt = await h.ev(() => window.__previs.store.useStore.getState().selectedKeys);
  const anfasser = h.tid('curve-handle');
  check('Der gewählte Keyframe zeigt zwei Anfasser für den Übergang zum nächsten', gewaehlt.join() === t.keys[0].id && (await anfasser.count()) === 2, (await anfasser.count()) + ' Anfasser');
  f = await flaeche();
  const a1 = await mitte(anfasser.nth(0));
  const segment = p24.x - p0.x;
  await zieheVonNach(page, h, a1, { x: a1.x + 0.4 * segment, y: a1.y });
  t = await spur(box, 'position');
  const ease = t.keys[0].ease ?? [0, 0, 0, 0];
  const nachher12 = (await wertBei(box, 12))[0];
  check(
    'Ziehen am ersten Anfasser macht aus dem Übergang eine frei geformte Kurve',
    t.keys[0].interp === 'bezier' && Math.abs(ease[0] - (1 / 3 + 0.4)) < 0.03 && Math.abs(ease[1]) < 0.06 && Math.abs(ease[2] - 2 / 3) < 1e-6 && ease[3] === 1,
    'Verlauf ' + ease.map((v) => v.toFixed(3)).join(' / '),
  );
  check('Der geformte Übergang wirkt auf die Bewegung (späteres Anfahren)', Math.abs(vorher12 - 1) < 1e-9 && nachher12 < 0.8 && nachher12 > 0, 'X bei Frame 12: ' + vorher12.toFixed(3) + ' → ' + nachher12.toFixed(3) + ' m');
  await h.tid('undo').click();
  await h.wait(150);
  t = await spur(box, 'position');
  check('Auch das Formen ist ein einzelner Schritt im Verlauf', t.keys[0].interp === 'smooth' && t.keys[0].ease === null);

  // --- Verlaufsvorlagen -----------------------------------------------------------------------------
  await page.mouse.click(p0.x, p0.y);
  await h.wait(200);
  await h.tid('tl-ease').selectOption('overshoot');
  await h.wait(200);
  t = await spur(box, 'position');
  let max = 0;
  for (let i = 1; i < 24; i++) max = Math.max(max, (await wertBei(box, i))[0]);
  check('Die Vorlage „Überschwingen“ lässt den Wert über das Ziel hinausgehen', t.keys[0].interp === 'bezier' && max > 2.03 && Math.abs((await wertBei(box, 24))[0] - 2) < 1e-9, 'größter Wert ' + max.toFixed(3) + ' m bei Ziel 2,000 m');
  check('Die Auswahlfelder zeigen Übergang „Kurve“ und die gewählte Vorlage', (await h.tid('tl-interp').inputValue()) === 'bezier' && (await h.tid('tl-ease').inputValue()) === 'overshoot');
  await h.tid('tl-mode-tracks').click();
  await h.wait(200);
  const marke = await page.locator('[data-testid="keyframe"][data-frame="0"]').first().getAttribute('class');
  check('In der Spuransicht trägt der Keyframe die Kennzeichnung „Kurve“', /interp-bezier/.test(marke ?? ''), marke ?? '');
  await h.tid('tl-interp').selectOption('linear');
  await h.wait(150);
  t = await spur(box, 'position');
  check('Zurück auf „Linear“ entfernt den geformten Verlauf', t.keys[0].interp === 'linear' && t.keys[0].ease === null && Math.abs((await wertBei(box, 12))[0] - 1) < 1e-9);

  // --- Kurven ein- und ausblenden ------------------------------------------------------------------
  await setzeFrame(h, 0);
  await h.tid('key-rotation').click();
  await setzeFrame(h, 24);
  await feld(h, 'rot-1', 90);
  await h.tid('key-rotation').click();
  await h.tid('tl-mode-curves').click();
  await h.wait(250);
  const alle = await h.tid('curve-path').count();
  await page.locator('[data-testid="curve-solo"][data-channel="rotation"]').click();
  await h.wait(150);
  const solo = await h.tid('curve-path').count();
  await page.locator('[data-testid="curve-toggle"]').nth(3).click();
  await h.wait(150);
  const ohneEine = await h.tid('curve-path').count();
  check('Kanäle lassen sich einzeln zeigen, Komponenten ein- und ausblenden', alle === 6 && solo === 3 && ohneEine === 2, alle + ' → ' + solo + ' → ' + ohneEine + ' Kurven');
  const rot = await spur(box, 'rotation');
  const ry = rot.id + ':1';
  f = await flaeche();
  const r24 = await mitte(key(ry, 24));
  check('Drehungen erscheinen als Winkel in Grad', Math.abs(f.wertBeiY(r24.y) - 90) < 1.5, 'Y bei Frame 24: ' + f.wertBeiY(r24.y).toFixed(1) + '°');
  await zieheVonNach(page, h, r24, { x: r24.x, y: r24.y + 40 });
  const rotNeu = await spur(box, 'rotation');
  const q = rotNeu.keys[1].value;
  const yGrad = (2 * Math.atan2(q[1], q[3])) / GRAD;
  check('Ziehen an einer Drehkurve ändert den Winkel des Keyframes', Math.abs(yGrad - (90 - 40 / f.pxProEinheit)) < 1.5 && Math.abs(q[0]) < 1e-6 && Math.abs(q[2]) < 1e-6, '90,0° → ' + yGrad.toFixed(1) + '°');

  // --- Pose als Verlaufskurve -----------------------------------------------------------------------
  await h.tid('tl-mode-tracks').click();
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  const fig = (await A(page, 'knoten')).find((n) => n.type === 'figure').id;
  await zeile(page, fig).click();
  await h.wait(200);
  await setzeFrame(h, 0);
  await h.tid('key-pose').click();
  await setzeFrame(h, 24);
  await h.tid('preset-tpose').click();
  await h.wait(150);
  await h.tid('key-pose').click();
  await h.wait(150);
  await h.tid('tl-mode-curves').click();
  await h.wait(250);
  const pose = await spur(fig, 'pose');
  const kp = pose.id + ':0';
  check('Eine Pose-Spur erscheint als Verlaufskurve von Keyframe zu Keyframe', (await h.tid('curve-path').count()) === 1 && (await key(kp, 0).getAttribute('data-value')) === '0' && (await key(kp, 24).getAttribute('data-value')) === '1');
  const k0 = await mitte(key(kp, 0));
  const k24 = await mitte(key(kp, 24));
  const armBei = async (frame) => {
    await setzeFrame(h, frame);
    const g = await A(page, 'gelenkeWelt', fig);
    return g.hand_l[1];
  };
  const weich6 = await armBei(6);
  await page.mouse.click(k0.x, k0.y);
  await h.wait(250);
  const a2 = await mitte(h.tid('curve-handle').nth(1));
  await zieheVonNach(page, h, a2, { x: a2.x - 0.5 * (k24.x - k0.x), y: a2.y });
  const poseNeu = await spur(fig, 'pose');
  const hoehe0 = await armBei(0);
  const hoehe6 = await armBei(6);
  const hoehe24 = await armBei(24);
  // Der Arm schwenkt auf einem Bogen nach oben; verglichen wird deshalb mit dem weichen Standardübergang.
  check(
    'Auch Posen-Übergänge lassen sich formen: Mit früh ansteigendem Verlauf ist die Hand nach einem Viertel der Zeit deutlich weiter gehoben als beim weichen Übergang',
    poseNeu.keys[0].interp === 'bezier' && Math.abs(poseNeu.keys[0].ease[2] - (2 / 3 - 0.5)) < 0.03 && hoehe24 - hoehe0 > 0.3 && weich6 - hoehe0 > 0.002 && hoehe6 - hoehe0 > 2.5 * (weich6 - hoehe0),
    'Verlauf ' + poseNeu.keys[0].ease.map((v) => v.toFixed(2)).join(' / ') + '; Handhöhe Frame 0/6/24: ' + [hoehe0, hoehe6, hoehe24].map((v) => v.toFixed(3)).join(' / ') + ' m, weich bei Frame 6: ' + weich6.toFixed(3) + ' m',
  );
  await zieheVonNach(page, h, k24, { x: k24.x, y: k24.y + 40 });
  const poseFest = await spur(fig, 'pose');
  check('Der Wert einer Pose lässt sich in der Kurve nicht verziehen (nur der Zeitpunkt)', JSON.stringify(poseFest.keys[1].value) === JSON.stringify(poseNeu.keys[1].value) && poseFest.keys[1].frame === 24);
  await h.tid('tl-mode-tracks').click();

  // --- Export verwendet denselben Verlauf -----------------------------------------------------------
  const cam = (await A(page, 'knoten')).find((n) => n.type === 'camera').id;
  await h.ev((id) => {
    const { store } = window.__previs;
    const node = store.useStore.getState().doc.nodes[id];
    const p = node.transform.position;
    store.select([id]);
    store.setFrame(0);
    store.addKeyframes([id], ['position']);
    store.setFrame(24);
    store.writeChannel('Kamera verschieben', id, 'position', [p[0] + 1, p[1], p[2]]);
    store.addKeyframes([id], ['position']);
    const t = Object.values(store.useStore.getState().doc.tracks).find((x) => x.nodeId === id && x.channel === 'position');
    store.setKeysEase([t.keys[0].id], [0.3, 0, 0.5, 1.5]);
  }, cam);
  const ex = await h.exportiere({ range: { mode: 'custom', startFrame: 0, endFrame: 24 }, passes: { rgb: false, depth: true, pose: false, mask: false, normal: false, objectId: false } }, { width: 96, height: 54 });
  const meta = JSON.parse(Buffer.from(ex.files['metadata.json'], 'base64').toString('utf8'));
  const xs = meta.camera.frames.map((c) => c.position[0]);
  const editor = [];
  for (let i = 0; i <= 24; i++) editor.push((await wertBei(cam, i))[0]);
  const abw = Math.max(...xs.map((x, i) => Math.abs(x - editor[i])));
  check(
    'Der Export wertet geformte Übergänge genauso aus wie der Editor (Kamerafahrt mit Überschwingen)',
    xs.length === 25 && abw < 1e-5 && Math.max(...xs) > xs[24] + 0.02,
    xs.length + ' Frames, größte Abweichung ' + abw.toExponential(1) + ' m, Überschwingen um ' + (Math.max(...xs) - xs[24]).toFixed(3) + ' m',
  );
}

async function clips(page, h, check) {
  const K = (n) => 'mixamorig' + n;
  await neuesProjekt(h);
  const e = await ablegen(page, h, [path.join(BEISPIELE, 'blockfigur.glb')]);
  const id = e.instanzen[0].id;
  await zeile(page, id).click();
  await h.wait(200);
  const daten = async () => {
    const n = await A(page, 'knotenDaten', id);
    return { basis: n.playback, ebenen: n.clipLayers };
  };

  // Bezugswerte: jeder Clip für sich allein
  await h.tid('clip-select').selectOption('Winken');
  await h.wait(150);
  const winken = {};
  for (const f of [0, 6, 12, 18, 21]) {
    await setzeFrame(h, f);
    winken[f] = (await knochenLokal(page, id, K('RightArm'))).q;
  }
  await h.tid('clip-select').selectOption('Kniebeuge');
  await h.wait(150);
  const beuge = {};
  for (const f of [0, 12, 24, 30, 36, 42, 45, 48]) {
    await setzeFrame(h, f);
    beuge[f] = { arm: (await knochenLokal(page, id, K('RightArm'))).q, becken: (await knochenLokal(page, id, K('Hips'))).p, bein: (await knochenLokal(page, id, K('LeftUpLeg'))).q, kopf: (await knochenLokal(page, id, K('Head'))).q };
  }
  check('Grundclip „Kniebeuge“ bewegt Becken, Beine und Arme', beuge[12].becken[1] < beuge[0].becken[1] - 0.1 && drehwinkel(beuge[12].bein, beuge[0].bein) > 20);

  // --- Zweiten Clip darüberlegen ------------------------------------------------------------------
  await setzeFrame(h, 24);
  await h.tid('clip-add-layer').click();
  await h.wait(200);
  let d = await daten();
  check('„Clip überblenden“ legt einen zweiten Clip am aktuellen Zeitpunkt über den Grundclip', d.ebenen.length === 1 && d.ebenen[0].clip === 'Winken' && Math.abs(d.ebenen[0].start - 1) < 1e-9 && d.ebenen[0].fadeIn > 0 && (await h.tid('layer-0-select').inputValue()) === 'Winken', JSON.stringify(d.ebenen[0]));
  await feld(h, 'layer-0-fadein', '0,5');
  d = await daten();
  check('Einblendzeit eingestellt', Math.abs(d.ebenen[0].fadeIn - 0.5) < 1e-9);

  const stand = async (f) => {
    await setzeFrame(h, f);
    return { arm: (await knochenLokal(page, id, K('RightArm'))).q, becken: (await knochenLokal(page, id, K('Hips'))).p, bein: (await knochenLokal(page, id, K('LeftUpLeg'))).q, kopf: (await knochenLokal(page, id, K('Head'))).q };
  };
  const vor = await stand(12);
  check('Vor seiner Startzeit wirkt der zweite Clip nicht', drehwinkel(vor.arm, beuge[12].arm) < 1e-4 && Math.abs(vor.becken[1] - beuge[12].becken[1]) < 1e-9);
  // Mitte der Einblendzeit: Timeline 1,25 s = Frame 30; Winken lokal 0,25 s = Frame 6
  const mitteBlende = await stand(30);
  const gesamt = drehwinkel(beuge[30].arm, winken[6]);
  check(
    'In der Mitte der Einblendzeit liegt der Arm genau zwischen beiden Clips',
    gesamt > 20 && Math.abs(drehwinkel(mitteBlende.arm, beuge[30].arm) - gesamt / 2) < 0.05 && Math.abs(drehwinkel(mitteBlende.arm, winken[6]) - gesamt / 2) < 0.05,
    'Abstand der Clips ' + gesamt.toFixed(2) + '°, zum Grundclip ' + drehwinkel(mitteBlende.arm, beuge[30].arm).toFixed(2) + '°, zum zweiten Clip ' + drehwinkel(mitteBlende.arm, winken[6]).toFixed(2) + '°',
  );
  // Nach der Einblendzeit: Timeline 1,5 s = Frame 36; Winken lokal 0,5 s = Frame 12
  const nach = await stand(36);
  check('Nach der Einblendzeit bestimmt der zweite Clip den Arm vollständig', drehwinkel(nach.arm, winken[12]) < 1e-3, drehwinkel(nach.arm, winken[12]).toExponential(1) + '°');
  check(
    'Knochen, die der zweite Clip nicht bewegt, folgen weiter dem Grundclip (Becken und Beine der Kniebeuge)',
    Math.abs(nach.becken[1] - beuge[36].becken[1]) < 1e-9 && drehwinkel(nach.bein, beuge[36].bein) < 1e-4 && Math.abs(mitteBlende.becken[1] - beuge[30].becken[1]) < 1e-9,
    'Beckenhöhe ' + nach.becken[1].toFixed(4) + ' m wie im Grundclip',
  );

  // --- Gewicht ------------------------------------------------------------------------------------
  await h.ev((nodeId) => window.__previs.store.updateNode(nodeId, 'Gewicht', (n) => { n.clipLayers[0].weight = 0.5; }), id);
  const halb = await stand(36);
  const gesamt36 = drehwinkel(beuge[36].arm, winken[12]);
  check('Gewicht 0,5 mischt beide Clips dauerhaft zur Hälfte', Math.abs(drehwinkel(halb.arm, beuge[36].arm) - gesamt36 / 2) < 0.05, drehwinkel(halb.arm, beuge[36].arm).toFixed(2) + '° von ' + gesamt36.toFixed(2) + '°');
  await h.ev((nodeId) => window.__previs.store.updateNode(nodeId, 'Gewicht', (n) => { n.clipLayers[0].weight = 1; }), id);

  // --- Timeline: Balken je Clip, verschiebbar -----------------------------------------------------
  const balken = h.tid('clip-bar');
  check('Die Timeline zeigt je Clip einen Balken', (await balken.count()) === 2 && (await balken.nth(1).getAttribute('data-layer')) === '1');
  const b1 = await balken.nth(1).boundingBox();
  const lineal = await h.tid('ruler').boundingBox();
  const frames = await h.ev(() => { const t = window.__previs.store.useStore.getState().doc.timeline; return Math.round(t.duration * t.fps); });
  const pxProFrame = (lineal.width - 28) / (frames - 1);
  await zieheVonNach(page, h, { x: b1.x + 30, y: b1.y + b1.height / 2 }, { x: b1.x + 30 + 12 * pxProFrame, y: b1.y + b1.height / 2 });
  d = await daten();
  check('Ziehen am Balken verschiebt den Clip auf der Timeline', Math.abs(d.ebenen[0].start - 1.5) < 1e-6, 'Start 1,000 s → ' + d.ebenen[0].start.toFixed(3) + ' s');
  await h.tid('undo').click();
  await h.wait(150);
  d = await daten();
  check('Das Verschieben lässt sich zurücknehmen', Math.abs(d.ebenen[0].start - 1) < 1e-9);

  // --- Dauer und Ausblenden -----------------------------------------------------------------------
  await page.locator('label.toggle', { has: page.locator('[data-testid="layer-0-limit"]') }).click();
  await h.wait(150);
  await feld(h, 'layer-0-duration', 1);
  await feld(h, 'layer-0-fadeout', '0,25');
  d = await daten();
  check('Dauer und Ausblendzeit eingestellt', d.ebenen[0].duration === 1 && Math.abs(d.ebenen[0].fadeOut - 0.25) < 1e-9, JSON.stringify(d.ebenen[0]));
  const ende = await stand(48);
  check('Nach Dauer und Ausblenden übernimmt wieder der Grundclip', drehwinkel(ende.arm, beuge[48].arm) < 1e-4 && drehwinkel(ende.kopf, beuge[48].kopf) < 1e-4, 'Arm ' + drehwinkel(ende.arm, beuge[48].arm).toExponential(1) + '°, Kopf ' + drehwinkel(ende.kopf, beuge[48].kopf).toExponential(1) + '°');
  // Mitten im Ausblenden: Timeline 1,875 s = Frame 45, halbe Ausblendzeit → Gewicht 0,5; Winken lokal Frame 21
  const aus = await stand(45);
  const gesamt45 = drehwinkel(beuge[45].arm, winken[21]);
  check('In der Mitte der Ausblendzeit liegt der Arm wieder genau zwischen beiden Clips', gesamt45 > 5 && Math.abs(drehwinkel(aus.arm, beuge[45].arm) - gesamt45 / 2) < 0.05, drehwinkel(aus.arm, beuge[45].arm).toFixed(2) + '° von ' + gesamt45.toFixed(2) + '°');

  // --- Wiederholbarkeit und Export ----------------------------------------------------------------
  const bild = async () => {
    const ex = await h.exportiere({ range: { mode: 'current' }, passes: { rgb: true, depth: false, pose: true, mask: false, normal: false, objectId: false }, pose: { includeMappedAssets: true, writeJson: true } }, { width: 320, height: 180 });
    return Object.fromEntries(Object.entries(ex.files).filter(([n]) => n.endsWith('.png') || n.endsWith('.json')).filter(([n]) => n !== 'metadata.json').map(([n, v]) => [n, H.pruefsumme(v)]));
  };
  await setzeFrame(h, 30);
  const erst = await bild();
  await setzeFrame(h, 5);
  await setzeFrame(h, 44);
  await setzeFrame(h, 30);
  const zweit = await bild();
  check('Derselbe Frame liefert nach Sprüngen auf der Timeline bytegleiche Bilder (RGB, Pose)', Object.keys(erst).length >= 2 && JSON.stringify(erst) === JSON.stringify(zweit), Object.keys(erst).join(', '));

  // --- Speichern und Öffnen -----------------------------------------------------------------------
  const vorher = await A(page, 'dokument');
  const paket = await h.ev(async () => {
    const { blob } = await window.__previs.project.buildProjectPackage();
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  });
  await neuesProjekt(h);
  await h.ev(async (b64) => window.__previs.project.openProjectData(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), 'Clip-Test'), paket);
  await h.wait(500);
  await A(page, 'assetStatus');
  const diff = H.vergleiche(vorher, await A(page, 'dokument'));
  check('Speichern und Öffnen erhält die Clip-Ebenen samt Gewicht, Blenden und Dauer', diff.length === 0, diff.slice(0, 3).join('; '));
  const wieder = await stand(30);
  check('Nach dem Öffnen ergibt die Mischung dieselbe Haltung', drehwinkel(wieder.arm, mitteBlende.arm) < 1e-4 && drehwinkel(wieder.bein, beuge[30].bein) < 1e-4, 'Arm ' + drehwinkel(wieder.arm, mitteBlende.arm).toExponential(1) + '°, Bein ' + drehwinkel(wieder.bein, beuge[30].bein).toExponential(1) + '°');

  // --- Entfernen ----------------------------------------------------------------------------------
  await zeile(page, id).click();
  await h.wait(200);
  await h.tid('layer-0-remove').click();
  await h.wait(150);
  d = await daten();
  const allein = await stand(36);
  check('Nach dem Entfernen des zweiten Clips läuft wieder nur der Grundclip', d.ebenen.length === 0 && drehwinkel(allein.arm, beuge[36].arm) < 1e-4 && (await h.tid('clip-bar').count()) === 1);
}

// ---------------------------------------------------------------------------------------------
// Vorschauvideo
// ---------------------------------------------------------------------------------------------

/** Liest eine Videodatei aus, ohne sie zu dekodieren: Container, Codec, Größe und die Zeitstempel aller Bilder. */
async function leseVideo(daten) {
  const mb = require('mediabunny');
  const input = new mb.Input({ source: new mb.BufferSource(H.puffer(daten)), formats: mb.ALL_FORMATS });
  try {
    const spuren = await input.getVideoTracks();
    const spur = spuren[0];
    const pakete = [];
    for await (const p of new mb.EncodedPacketSink(spur).packets()) pakete.push({ zeit: p.timestamp, dauer: p.duration, art: p.type });
    return { mime: await input.getMimeType(), spuren: spuren.length, codec: await spur.getCodec(), breite: await spur.getCodedWidth(), hoehe: await spur.getCodedHeight(), pakete };
  } finally {
    input.dispose();
  }
}

const hatFfmpeg = () => spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0;

/** Dekodiert alle Bilder eines Videos mit ffmpeg (unabhängig vom Browser) zu RGBA-Bildern. */
function dekodiere(daten, endung) {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-video-'));
  try {
    const datei = path.join(ordner, 'video.' + endung);
    fs.writeFileSync(datei, H.puffer(daten));
    const ziel = path.join(ordner, 'bild_%04d.png');
    let r = spawnSync('ffmpeg', ['-v', 'error', '-i', datei, '-fps_mode', 'passthrough', ziel], { encoding: 'utf8' });
    if (r.status !== 0) r = spawnSync('ffmpeg', ['-v', 'error', '-i', datei, '-vsync', '0', ziel], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('ffmpeg: ' + String(r.stderr).trim().split('\n')[0]);
    return fs
      .readdirSync(ordner)
      .filter((n) => n.startsWith('bild_'))
      .sort()
      .map((n) => H.lesePng(fs.readFileSync(path.join(ordner, n))));
  } finally {
    fs.rmSync(ordner, { recursive: true, force: true });
  }
}

/**
 * Abweichung zweier Bilder: Wurzel der mittleren quadratischen Abweichung je Farbkanal (0 … 255).
 * Das Maß gewichtet örtlich große Unterschiede (verschobene Kanten) stärker als das gleichmäßige Rauschen der Kompression.
 * `b` darf rechts und unten größer sein.
 */
function bildAbstand(a, b) {
  if (a.width > b.width || a.height > b.height) return NaN;
  let summe = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      const k = (y * b.width + x) * 4;
      const r = a.data[i] - b.data[k];
      const g = a.data[i + 1] - b.data[k + 1];
      const bl = a.data[i + 2] - b.data[k + 2];
      summe += r * r + g * g + bl * bl;
    }
  }
  return Math.sqrt(summe / (a.width * a.height * 3));
}

const bildName = (ordner, f) => `${ordner}/frame_${String(f).padStart(6, '0')}.png`;

async function video(page, h, check) {
  const schalter = (id) => page.locator('label.toggle', { has: page.locator(`[data-testid="${id}"]`) });
  const text = async (id) => (await h.tid(id).innerText()).replace(/\s+/g, ' ').trim();
  const FRAMES = 24;
  const GROESSE = { width: 640, height: 360 };

  // Szene: ein großer Würfel, der in einer Sekunde quer durchs Bild fährt und sich dabei dreht – benachbarte Bilder unterscheiden sich deutlich.
  await neuesProjekt(h);
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.wait(300);
  for (const achse of [0, 1, 2]) await feld(h, 'scale-' + achse, 2);
  await h.ev(() => window.__previs.store.setTimelineSettings({ duration: 1 }));
  await setzeFrame(h, 0);
  await feld(h, 'pos-0', -1.8);
  await feld(h, 'rot-1', 0);
  await h.tid('key-position').click();
  await h.tid('key-rotation').click();
  await setzeFrame(h, FRAMES - 1);
  await feld(h, 'pos-0', 1.8);
  await feld(h, 'rot-1', 170);
  await h.tid('key-position').click();
  await h.tid('key-rotation').click();
  await setzeFrame(h, 5);
  const fps = await h.ev(() => window.__previs.store.useStore.getState().doc.timeline.fps);
  check('Vorbereitung: Sequenz mit 24 Bildern bei 24 Bildern/s', fps === 24 && (await h.ev(() => Math.round(window.__previs.store.useStore.getState().doc.timeline.duration * 24))) === FRAMES);

  // --- Dialog -------------------------------------------------------------------------------------
  await h.tid('open-export').click();
  await page.waitForSelector('[data-testid="export-dialog"]');
  await h.tid('export-video').scrollIntoViewIfNeeded();
  check('Der Exportdialog hat eine Gruppe „Vorschauvideo“, zunächst ausgeschaltet', (await h.tid('video-enabled').isChecked()) === false && (await h.tid('video-format').count()) === 0 && !(await text('export-files')).includes('video'));
  await schalter('video-enabled').click();
  await page.waitForSelector('[data-testid="video-support"][data-state="ok"]', { timeout: 20000 });
  const hinweis = await text('video-support');
  check('Nach dem Einschalten meldet der Dialog, womit der Browser kodiert, samt Größe, Bildrate und Dauer', /kodiert (MP4 \(H\.264\)|WebM \((VP9|VP8)\))/.test(hinweis) && hinweis.includes('1280 × 720') && hinweis.includes('24 Bilder/s') && hinweis.includes('1,00 s'), hinweis);
  const autoEndung = hinweis.includes('MP4') ? 'mp4' : 'webm';
  let dateien = await text('export-files');
  check('Die Paketvorschau führt das Video unter video/ auf, die Bildfolgen bleiben', dateien.includes('video/rgb.' + autoEndung) && dateien.includes('Vorschauvideo') && /rgb\/ 24 × PNG/.test(dateien), dateien.slice(0, 260));
  check('Vorgewählt ist ein Video aus dem RGB-Durchlauf', (await h.tid('video-pass-rgb').getAttribute('aria-pressed')) === 'true' && (await h.tid('video-pass-depth').getAttribute('aria-pressed')) === 'false');
  await h.tid('video-pass-depth').click();
  await h.wait(200);
  dateien = await text('export-files');
  check('Ein weiterer gewählter Durchlauf ergibt eine weitere Videodatei', dateien.includes('depth.' + autoEndung) && (await text('export-summary')).includes('2 Videos'), await text('export-summary'));
  await h.tid('video-pass-depth').click();
  await h.tid('video-format').selectOption('webm');
  await page.waitForFunction(() => /WebM/.test(document.querySelector('[data-testid="video-support"]')?.textContent ?? ''), null, { timeout: 20000 });
  dateien = await text('export-files');
  check('Format „WebM“ stellt Dateiendung und Hinweis um', dateien.includes('rgb.webm') && !dateien.includes('rgb.mp4') && /WebM \((VP9|VP8)\)/.test(await text('video-support')), await text('video-support'));

  // Einzelbild: kein Video
  await page.locator('[data-testid="export-dialog"] button', { hasText: 'Aktueller Frame' }).click();
  await h.wait(250);
  check('Für einen einzelnen Frame entsteht kein Video – der Dialog sagt das', (await text('video-support')).includes('nur aus mehreren Frames') && !(await text('export-files')).includes('rgb.webm'), await text('video-support'));
  await page.locator('[data-testid="export-dialog"] button', { hasText: 'Gesamte Timeline' }).click();
  await h.wait(250);

  // Nur Video: eine einzelne Datei über den echten Download
  await h.ev(() =>
    window.__previs.store.commit('Auflösung', (d) => {
      d.output.width = 640;
      d.output.height = 360;
    }),
  );
  await schalter('video-only').click();
  await page.waitForSelector('[data-testid="video-support"][data-state="ok"]', { timeout: 20000 });
  const fuss = await text('export-summary');
  check('„Nur das Video speichern“: der Dialog kündigt genau eine Videodatei an', fuss.includes('Eine Videodatei') && fuss.includes('24 Bilder') && fuss.includes('640 × 360') && (await text('export-start')) === 'Video speichern', `${fuss} | Knopf „${await text('export-start')}“`);
  const vorher = JSON.stringify(await A(page, 'dokument'));
  const download = page.waitForEvent('download', { timeout: 120000 });
  await h.tid('export-start').click();
  const datei = await download;
  const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-download-'));
  let geladen;
  try {
    const pfad = path.join(ablage, datei.suggestedFilename());
    await datei.saveAs(pfad);
    geladen = fs.readFileSync(pfad);
  } finally {
    fs.rmSync(ablage, { recursive: true, force: true });
  }
  await page.waitForSelector('[data-testid="export-result"]', { timeout: 60000 });
  const ergebnis = await text('export-result');
  const direkt = await leseVideo(geladen);
  check(
    'Der Export über den Dialog liefert eine WebM-Datei als Download – ohne ZIP',
    (await h.tid('export-result').getAttribute('data-status')) === 'done' && /_rgb\.webm$/.test(datei.suggestedFilename()) && direkt.mime.startsWith('video/webm') && direkt.pakete.length === FRAMES && direkt.breite === 640 && direkt.hoehe === 360,
    `${datei.suggestedFilename()}, ${(geladen.length / 1024).toFixed(0)} KB, ${direkt.codec}, ${direkt.breite} × ${direkt.hoehe}, ${direkt.pakete.length} Bilder`,
  );
  check('Die Erfolgsmeldung nennt das Video mit Codec und Größe', ergebnis.includes('Export abgeschlossen') && /Vorschauvideo: .*_rgb\.webm \((VP9|VP8), 640 × 360/.test(ergebnis), ergebnis.slice(0, 220));
  const danach = await zustand(h);
  check('Der Export lässt Projekt und Zeitpunkt unverändert', JSON.stringify(await A(page, 'dokument')) === vorher && danach.frame === 5);
  await page.keyboard.press('Escape');
  await h.wait(200);
  if ((await zustand(h)).dialog) await h.ev(() => window.__previs.store.setDialog(null));

  // --- Inhalt der Dateien ------------------------------------------------------------------------
  const basis = { range: { mode: 'all' }, passes: { rgb: true, depth: true, pose: false, mask: false, normal: false, objectId: false } };
  const pruefeVideo = async (name, format, erwartet) => {
    const r = await h.exportiere({ ...basis, video: { enabled: true, format, passes: ['rgb', 'depth'], quality: 'high', only: false } }, GROESSE);
    const namen = Object.keys(r.files);
    const videos = namen.filter((n) => n.startsWith('video/')).sort();
    const meta = JSON.parse(H.puffer(r.files['metadata.json']).toString('utf8'));
    check(
      `${name}: das Paket enthält die Bildfolgen und je gewähltem Durchlauf ein Video`,
      videos.join(',') === `video/depth.${erwartet.endung},video/rgb.${erwartet.endung}` && namen.filter((n) => n.startsWith('rgb/')).length === FRAMES && namen.filter((n) => n.startsWith('depth/')).length === FRAMES,
      videos.join(', '),
    );
    const eintraege = meta.videos ? meta.videos.files : [];
    const eintrag = eintraege.find((v) => v.file === `video/rgb.${erwartet.endung}`);
    check(
      `${name}: metadata.json beschreibt die Videos (Datei, Codec, Größe, Bildrate, Bildzahl)`,
      eintraege.length === 2 && !!eintrag && eintrag.container === erwartet.endung && erwartet.codecs.includes(eintrag.codec) && eintrag.width === 640 && eintrag.height === 360 && eintrag.fps === 24 && eintrag.frames === FRAMES && eintrag.sourceFolder === 'rgb' && eintrag.bytes === H.puffer(r.files[eintrag.file]).length && meta.imageSequences === true,
      eintrag ? `${eintrag.file}: ${eintrag.codec}, ${eintrag.width} × ${eintrag.height}, ${eintrag.frames} Bilder, ${eintrag.bytes} Bytes` : 'kein Eintrag',
    );
    const liesmich = H.puffer(r.files['LIESMICH.txt']).toString('utf8');
    check(`${name}: LIESMICH.txt führt die Videodateien auf`, liesmich.includes(`video/rgb.${erwartet.endung}`) && liesmich.includes(`video/depth.${erwartet.endung}`));
    for (const ordner of ['rgb', 'depth']) {
      const daten = r.files[`video/${ordner}.${erwartet.endung}`];
      const v = await leseVideo(daten);
      const zeitFehler = Math.max(...v.pakete.map((p, i) => Math.abs(p.zeit - i / 24)));
      check(
        `${name}, ${ordner}: gültige Datei mit ${FRAMES} Bildern in 640 × 360, Bild i bei i/24 s, erstes Bild ist ein Schlüsselbild`,
        v.mime.startsWith(erwartet.mime) && v.spuren === 1 && erwartet.codecs.includes(v.codec) && v.breite === 640 && v.hoehe === 360 && v.pakete.length === FRAMES && zeitFehler < 0.00101 && v.pakete[0].art === 'key',
        `${v.mime}, ${v.codec}, ${v.pakete.length} Bilder, größte Zeitabweichung ${(zeitFehler * 1000).toFixed(2)} ms`,
      );
    }
    return r;
  };
  const mp4Moeglich = autoEndung === 'mp4';
  if (!mp4Moeglich) h.log('Dieser Browser kodiert kein H.264 – „Automatisch“ weicht auf WebM aus; die MP4-Prüfungen entfallen.');
  const auto = await pruefeVideo('Automatisch', 'auto', mp4Moeglich ? { endung: 'mp4', mime: 'video/mp4', codecs: ['avc'] } : { endung: 'webm', mime: 'video/webm', codecs: ['vp9', 'vp8'] });
  const webm = await pruefeVideo('WebM', 'webm', { endung: 'webm', mime: 'video/webm', codecs: ['vp9', 'vp8'] });

  // Bildinhalt und Reihenfolge: unabhängig mit ffmpeg dekodieren und mit den PNG-Bildern vergleichen
  if (hatFfmpeg()) {
    for (const [name, r, endung] of [
      ['Automatisch', auto, autoEndung],
      ['WebM', webm, 'webm'],
    ]) {
      for (const ordner of ['rgb', 'depth']) {
        const bilder = dekodiere(r.files[`video/${ordner}.${endung}`], endung);
        const png = [];
        for (let f = 0; f < FRAMES; f++) png.push(H.lesePng(r.files[bildName(ordner, f)]));
        let groesste = 0;
        let knapp = Infinity;
        let falsch = 0;
        if (bilder.length === FRAMES) {
          for (let f = 0; f < FRAMES; f++) {
            const eigen = bildAbstand(bilder[f], png[f]);
            const nachbarn = [f - 1, f + 1].filter((k) => k >= 0 && k < FRAMES).map((k) => bildAbstand(bilder[f], png[k]));
            groesste = Math.max(groesste, eigen);
            knapp = Math.min(knapp, Math.min(...nachbarn) / Math.max(eigen, 1e-6));
            if (!(eigen < Math.min(...nachbarn))) falsch++;
          }
        }
        check(
          `${name}, ${ordner}: jedes dekodierte Videobild entspricht dem PNG desselben Frames (Reihenfolge und Farben stimmen)`,
          bilder.length === FRAMES && falsch === 0 && groesste < 6 && knapp > 2,
          `${bilder.length} Bilder dekodiert, größte Abweichung ${groesste.toFixed(2)} von 255 (quadratisches Mittel), Nachbarbilder mindestens ${knapp.toFixed(1)}-mal weiter entfernt${falsch ? `, ${falsch} Bilder näher an einem Nachbarbild` : ''}`,
        );
      }
    }
  } else {
    h.log('ffmpeg ist nicht installiert – der Bildvergleich der dekodierten Videos entfällt (Aufbau und Zeitstempel sind oben geprüft).');
  }

  // Bildfolgen bleiben unverändert, ob mit oder ohne Video
  const ohne = await h.exportiere({ ...basis, video: { enabled: false, format: 'auto', passes: ['rgb'], quality: 'medium', only: false } }, GROESSE);
  const bildDateien = (r) => Object.fromEntries(Object.entries(r.files).filter(([n]) => n.endsWith('.png')));
  const abweichend = H.abweichendeDateien(bildDateien(ohne), bildDateien(webm));
  check('Die PNG-Bildfolgen sind mit und ohne Video Byte für Byte gleich', abweichend.length === 0 && Object.keys(bildDateien(ohne)).length === 2 * FRAMES && !Object.keys(ohne.files).some((n) => n.startsWith('video/')), abweichend.slice(0, 3).join(', '));
  check('Ohne Video nennt metadata.json keine Videos', JSON.parse(H.puffer(ohne.files['metadata.json']).toString('utf8')).videos === null);

  // Nur Video (mehrere Durchläufe): Videos und Begleitdateien, aber keine Bilder
  const nur = await h.exportiere({ ...basis, video: { enabled: true, format: 'webm', passes: ['rgb', 'depth'], quality: 'low', only: true } }, GROESSE);
  const nurNamen = Object.keys(nur.files).sort();
  const nurMeta = JSON.parse(H.puffer(nur.files['metadata.json']).toString('utf8'));
  check('„Nur Video“ mit zwei Durchläufen: zwei Videos, metadata.json und LIESMICH.txt – keine PNG-Dateien', nurNamen.join(',') === 'LIESMICH.txt,metadata.json,video/depth.webm,video/rgb.webm' && nurMeta.imageSequences === false && nurMeta.videos.files.length === 2, nurNamen.join(', '));
  const klein = H.puffer(nur.files['video/rgb.webm']).length;
  const gross = H.puffer(webm.files['video/rgb.webm']).length;
  check('Qualität „Klein“ ergibt eine kleinere Datei als „Hoch“', klein < gross * 0.8, `${(klein / 1024).toFixed(0)} KB gegenüber ${(gross / 1024).toFixed(0)} KB`);

  // Ungerade Auflösung: Video wird auf gerade Pixelzahlen beschnitten, die Bilder bleiben unbeschnitten
  const ungerade = await h.exportiere({ ...basis, passes: { ...basis.passes, depth: false }, video: { enabled: true, format: 'auto', passes: ['rgb'], quality: 'medium', only: false } }, { width: 641, height: 361 });
  const uVideo = await leseVideo(ungerade.files[`video/rgb.${autoEndung}`]);
  const uBild = H.pngKopf(ungerade.files[bildName('rgb', 0)]);
  check('Ungerade Auflösung 641 × 361: das Video hat 640 × 360, die Bilder behalten 641 × 361', uVideo.breite === 640 && uVideo.hoehe === 360 && uVideo.pakete.length === FRAMES && uBild.width === 641 && uBild.height === 361, `Video ${uVideo.breite} × ${uVideo.hoehe}, Bild ${uBild.width} × ${uBild.height}`);

  // Einstellungen im Projekt
  await h.ev(() =>
    window.__previs.exportFlow.updateExportSettings((s) => {
      s.video = { enabled: true, format: 'webm', passes: ['rgb', 'pose'], quality: 'high', only: false };
    }),
  );
  const gespeichert = await A(page, 'dokument');
  const paket = await h.ev(async () => {
    const { blob } = await window.__previs.project.buildProjectPackage();
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  });
  await neuesProjekt(h);
  await h.ev(async (b64) => window.__previs.project.openProjectData(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), 'Video-Test'), paket);
  await h.wait(500);
  const geoeffnet = await A(page, 'dokument');
  const diff = H.vergleiche(gespeichert, geoeffnet);
  check('Speichern und Öffnen erhält die Videoeinstellungen', diff.length === 0 && geoeffnet.exportSettings.video.format === 'webm' && geoeffnet.exportSettings.video.passes.join(',') === 'rgb,pose', diff.slice(0, 3).join('; '));
}

// ---------------------------------------------------------------------------------------------
// FBX und OBJ
// ---------------------------------------------------------------------------------------------

const MODELLE = path.join(__dirname, 'modelle');

/** Rendert den aktuellen Frame: Farbbild und Objekt-ID-Bild (Silhouetten). */
async function einzelbild(h, groesse = { width: 640, height: 360 }) {
  const r = await h.exportiere({ range: { mode: 'current' }, passes: { rgb: true, depth: false, pose: false, mask: false, normal: false, objectId: true } }, groesse);
  const namen = Object.keys(r.files);
  const rgb = H.lesePng(r.files[namen.find((n) => n.startsWith('rgb/'))]);
  const ids = H.lesePng(r.files[namen.find((n) => n.startsWith('object_id/'))]);
  return { rgb, silhouette: H.maske(ids, (rr, g, b) => rr + g + b > 0) };
}

/** Mittlere Farbe eines Bildes innerhalb einer Maske. */
function mittlereFarbe(bild, maske) {
  const summe = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < maske.length; i++) {
    if (!maske[i]) continue;
    n++;
    for (let k = 0; k < 3; k++) summe[k] += bild.data[i * 4 + k];
  }
  return summe.map((v) => (n ? v / n : 0));
}

/** Mittlere Abweichung zweier Bilder je Farbkanal innerhalb einer Maske (0 … 255). */
function farbAbstand(a, b, maske) {
  let summe = 0;
  let n = 0;
  for (let i = 0; i < maske.length; i++) {
    if (!maske[i]) continue;
    n++;
    for (let k = 0; k < 3; k++) summe += Math.abs(a.data[i * 4 + k] - b.data[i * 4 + k]);
  }
  return n ? summe / (n * 3) : NaN;
}

const farbe = (c) => c.map((v) => Math.round(v)).join('/');

/** Speichert das Projekt als Paket und öffnet es in einem leeren Projekt wieder. */
async function speichernUndOeffnen(page, h, name) {
  const paket = await h.ev(async () => {
    const { blob } = await window.__previs.project.buildProjectPackage();
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  });
  await neuesProjekt(h);
  await h.ev(async ([b64, n]) => window.__previs.project.openProjectData(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), n), [paket, name]);
  await h.wait(500);
  const status = await A(page, 'assetStatus');
  const { unzipSync } = require('fflate');
  return { status, dateien: Object.keys(unzipSync(new Uint8Array(Buffer.from(paket, 'base64')))).filter((n) => !n.endsWith('/')) };
}

async function formate(page, h, check) {
  const K = (n) => 'mixamorig' + n;
  const welt = (id, name) => A(page, 'knochenWelt', id, name);
  const insZentrum = async (id) => {
    await zeile(page, id).click();
    await h.wait(150);
    await feld(h, 'pos-0', 0);
    await feld(h, 'pos-2', 0);
  };
  // Bezug aus Blender: Gelenklagen je Clip und Frame, mit denen blockfigur.fbx geschrieben wurde.
  // three.js entfernt beim Laden den Doppelpunkt aus Knochennamen („mixamorig:Hips“ → „mixamorigHips“).
  const blender = JSON.parse(fs.readFileSync(path.join(MODELLE, 'blockfigur-fbx-gelenke.json'), 'utf8')).clips;
  const bezug = (clip) => Object.fromEntries(Object.entries(blender[clip]).map(([f, lagen]) => [f, Object.fromEntries(Object.entries(lagen).map(([n, p]) => [n.replace(':', ''), p]))]));
  const KNOCHEN = Object.keys(bezug('Winken')[0]);
  const FRAMES_WINKEN = Object.keys(blender.Winken).map(Number);
  const FRAMES_BEUGE = Object.keys(blender.Kniebeuge).map(Number);
  /** Gelenklagen einer Instanz zu mehreren Zeitpunkten eines Clips (Frame → Knochenname → Weltlage). */
  const gelenkVerlauf = async (id, clip, frames) => {
    await zeile(page, id).click();
    await h.wait(150);
    await h.tid('clip-select').selectOption(clip);
    await h.wait(150);
    const out = {};
    for (const f of frames) {
      await setzeFrame(h, f);
      out[f] = {};
      for (const n of KNOCHEN) out[f][n] = await welt(id, n);
    }
    return out;
  };
  const groessteAbweichung = (a, b, frames = Object.keys(a)) => {
    let max = 0;
    let wo = '';
    for (const f of frames) {
      for (const n of KNOCHEN) {
        const d = a[f][n] && b[f][n] ? abstand(a[f][n], b[f][n]) : Infinity;
        if (d > max) {
          max = d;
          wo = `${n.replace('mixamorig', '')} bei Frame ${f}`;
        }
      }
    }
    return { max, wo };
  };
  const mm = (v) => (v * 1000).toFixed(2);

  // --- Bezug: die GLB-Fassung der Blockfigur -------------------------------------------------------
  await neuesProjekt(h);
  let e = await ablegen(page, h, [path.join(BEISPIELE, 'blockfigur.glb')]);
  const glbId = e.instanzen[0].id;
  await insZentrum(glbId);
  await setzeFrame(h, 0);
  const glbRuhe = await einzelbild(h);
  const glbBeuge = await gelenkVerlauf(glbId, 'Kniebeuge', FRAMES_BEUGE);
  await setzeFrame(h, 12);
  const glbBildBeuge = await einzelbild(h);
  const glbWinken = await gelenkVerlauf(glbId, 'Winken', FRAMES_WINKEN);
  await setzeFrame(h, 12);
  const glbPose = await poseExport(h);
  const glbBildWinken = await einzelbild(h);

  // --- FBX: Figur mit Skelett, eingebetteter Textur und zwei Clips (Blender-Export) ---------------
  await neuesProjekt(h);
  e = await ablegen(page, h, [path.join(BEISPIELE, 'blockfigur.fbx')]);
  let asset = e.assets[0];
  check('FBX: Die Figur wird importiert und als FBX geführt', e.berichte.length === 1 && e.berichte[0].fehler === null && e.assets.length === 1 && asset.format === 'fbx' && asset.dateien.join() === 'blockfigur.fbx' && e.instanzen.length === 1, e.berichte[0].fehler ?? asset.dateien.join(', '));
  check('FBX: Skelett als Humanoid erkannt, alle 22 Knochen vorhanden', asset.skelett === 'humanoid' && asset.knochen.length === 22 && asset.knochen.includes(K('Hips')) && asset.knochen.includes(K('RightHand')), `${asset.skelett}, ${asset.knochen.length} Knochen`);
  check('FBX: beide Clips mit ihren Namen übernommen (ohne den Blender-Vorsatz „Armature|“)', asset.clips.join() === 'Winken,Kniebeuge', asset.clips.join(', '));
  check('FBX: eingebettete Textur geladen', asset.texturen === 1, `${asset.texturen} Texturen`);
  const fbxInfo = await h.ev(() => {
    const a = Object.values(window.__previs.store.useStore.getState().doc.assets)[0];
    return { scale: a.importScale, size: a.size, clips: a.clips };
  });
  check(
    'FBX: Die Einheit der Datei (Zentimeter) wird umgerechnet – die Figur ist 1,77 m groß, der Bericht nennt den Maßstab',
    Math.abs(fbxInfo.scale - 0.01) < 1e-9 && Math.abs(fbxInfo.size[1] - 1.77) < 0.02 && e.berichte[0].hinweise.some((t) => t.includes('Zentimeter') && t.includes('1 %')),
    `Maßstab ${fbxInfo.scale}, Höhe ${fbxInfo.size[1].toFixed(3)} m – „${e.berichte[0].hinweise.join(' | ')}“`,
  );
  check('FBX: Clipdauern stimmen (Winken 2,0 s, Kniebeuge 1,6 s auf ganze Frames gerundet)', Math.abs(fbxInfo.clips[0].duration - 2) < 0.01 && Math.abs(fbxInfo.clips[1].duration - 1.6) < 0.05, fbxInfo.clips.map((c) => `${c.name} ${c.duration.toFixed(3)} s`).join(', '));
  const fbxId = e.instanzen[0].id;
  await insZentrum(fbxId);
  await setzeFrame(h, 0);
  const fbxRuhe = await einzelbild(h);
  const flaeche = H.zaehle(glbRuhe.silhouette);
  const umriss = H.unterschied(glbRuhe.silhouette, fbxRuhe.silhouette) / flaeche;
  check('FBX: Die Silhouette der Figur deckt sich mit der GLB-Fassung', flaeche > 3000 && umriss < 0.02, `${flaeche} Bildpunkte, Abweichung ${(umriss * 100).toFixed(2)} %`);
  const gemeinsam = glbRuhe.silhouette.map((v, i) => (v && fbxRuhe.silhouette[i] ? 1 : 0));
  const abstandFarbe = farbAbstand(glbRuhe.rgb, fbxRuhe.rgb, gemeinsam);
  check('FBX: Farben und Textur entsprechen der GLB-Fassung (Textur richtig herum, nicht abgedunkelt)', abstandFarbe < 14, `mittlere Abweichung ${abstandFarbe.toFixed(1)} von 255; mittlere Farbe GLB ${farbe(mittlereFarbe(glbRuhe.rgb, gemeinsam))}, FBX ${farbe(mittlereFarbe(fbxRuhe.rgb, gemeinsam))}`);
  const fbxBeuge = await gelenkVerlauf(fbxId, 'Kniebeuge', FRAMES_BEUGE);
  await setzeFrame(h, 12);
  const fbxBildBeuge = await einzelbild(h);
  const fbxWinken = await gelenkVerlauf(fbxId, 'Winken', FRAMES_WINKEN);
  // Die Datei selbst: Blender hat jeden Frame ausgewertet und geschrieben – genau diese Lagen müssen erscheinen.
  const dWinken = groessteAbweichung(bezug('Winken'), fbxWinken);
  const dBeuge = groessteAbweichung(bezug('Kniebeuge'), fbxBeuge);
  check(
    'FBX: Beide Clips stellen alle 22 Knochen zu jedem Zeitpunkt so, wie Blender sie beim Schreiben der Datei ausgewertet hat',
    KNOCHEN.length === 22 && FRAMES_WINKEN.length >= 8 && FRAMES_BEUGE.length >= 7 && dWinken.max < 0.0005 && dBeuge.max < 0.0005,
    `${KNOCHEN.length} Knochen; Winken (${FRAMES_WINKEN.length} Zeitpunkte) höchstens ${mm(dWinken.max)} mm, Kniebeuge (${FRAMES_BEUGE.length} Zeitpunkte) höchstens ${mm(dBeuge.max)} mm`,
  );
  // Gegen die GLB-Fassung: An Stützstellen des Clips, die auf ganze Frames fallen, ist die Pose dieselbe. Dazwischen
  // weicht sie leicht ab, weil Blender Drehungen beim Umwandeln komponentenweise interpoliert, glTF dagegen sphärisch.
  const bewegt = abstand(fbxWinken[0][K('RightHand')], fbxWinken[12][K('RightHand')]);
  let stuetz = groessteAbweichung(glbWinken, fbxWinken, [0, 12, 24, 36]);
  let d = groessteAbweichung(glbWinken, fbxWinken);
  check(
    'FBX: Clip „Winken“ bewegt die Gelenke wie in der GLB-Fassung',
    bewegt > 0.2 && stuetz.max < 0.001 && d.max < 0.02,
    `Hand bewegt sich ${bewegt.toFixed(3)} m; an den Stützstellen (Frames 0, 12, 24, 36) höchstens ${mm(stuetz.max)} mm, dazwischen ${mm(d.max)} mm (${d.wo})`,
  );
  const senkung = fbxBeuge[0][K('Hips')][1] - fbxBeuge[12][K('Hips')][1];
  stuetz = groessteAbweichung(glbBeuge, fbxBeuge, [0]);
  d = groessteAbweichung(glbBeuge, fbxBeuge);
  check(
    'FBX: Clip „Kniebeuge“ ebenso (Becken, Beine, Arme)',
    senkung > 0.1 && Math.abs(senkung - (glbBeuge[0][K('Hips')][1] - glbBeuge[12][K('Hips')][1])) < 0.005 && stuetz.max < 0.001 && d.max < 0.02,
    `Becken senkt sich um ${senkung.toFixed(3)} m; an der Stützstelle (Frame 0) höchstens ${mm(stuetz.max)} mm, dazwischen ${mm(d.max)} mm (${d.wo})`,
  );
  await setzeFrame(h, 12);
  const fbxPose = await poseExport(h);
  const personGlb = glbPose.json.people[0];
  const personFbx = fbxPose.json.people[0];
  let poseAbstand = 0;
  let punkte = 0;
  if (personGlb && personFbx) {
    for (let i = 0; i < 18; i++) {
      if (personGlb.pose_keypoints_2d[i * 3 + 2] > 0 && personFbx.pose_keypoints_2d[i * 3 + 2] > 0) {
        punkte++;
        poseAbstand = Math.max(poseAbstand, Math.hypot(personGlb.pose_keypoints_2d[i * 3] - personFbx.pose_keypoints_2d[i * 3], personGlb.pose_keypoints_2d[i * 3 + 1] - personFbx.pose_keypoints_2d[i * 3 + 1]));
      }
    }
  }
  check('FBX: Die Figur erscheint im Pose-Export; ihre Körperpunkte liegen wie bei der GLB-Fassung (Frame 12 von „Winken“)', fbxPose.json.people.length === 1 && punkte >= 14 && poseAbstand < 0.5, `${punkte} gemeinsame Punkte, größter Abstand ${poseAbstand.toFixed(2)} Bildpunkte`);
  const fbxBildWinken = await einzelbild(h);
  const umrissWinken = H.unterschied(glbBildWinken.silhouette, fbxBildWinken.silhouette) / H.zaehle(glbBildWinken.silhouette);
  const umrissBeuge = H.unterschied(glbBildBeuge.silhouette, fbxBildBeuge.silhouette) / H.zaehle(glbBildBeuge.silhouette);
  check(
    'FBX: Auch in der Bewegung deckt sich die Silhouette mit der GLB-Fassung – die Haut folgt dem Skelett',
    H.unterschied(glbRuhe.silhouette, glbBildWinken.silhouette) / flaeche > 0.05 && umrissWinken < 0.02 && umrissBeuge < 0.04,
    `Abweichung bei „Winken“ (Frame 12) ${(umrissWinken * 100).toFixed(2)} %, bei „Kniebeuge“ (Frame 12, zwischen zwei Stützstellen) ${(umrissBeuge * 100).toFixed(2)} %`,
  );

  // Knochen posieren wie bei jedem importierten Skelett
  await zeile(page, fbxId).click();
  await h.wait(150);
  await setzeFrame(h, 0);
  const handVor = await welt(fbxId, K('RightHand'));
  await h.ev(([id, name]) => window.__previs.store.updateNode(id, 'Knochen drehen', (n) => void (n.bonePose[name] = [0, 0, 0.38268343, 0.92387953])), [fbxId, K('RightArm')]);
  await h.wait(200);
  const handNach = await welt(fbxId, K('RightHand'));
  check('FBX: Knochen lassen sich posieren (Oberarm gedreht, Hand wandert)', abstand(handVor, handNach) > 0.2, `Hand bewegt um ${abstand(handVor, handNach).toFixed(3)} m`);
  await h.ev(() => window.__previs.store.undo());
  await h.wait(150);

  // Speichern und Öffnen
  await setzeFrame(h, 12);
  const vorher = await einzelbild(h);
  const dokVorher = await A(page, 'dokument');
  let wieder = await speichernUndOeffnen(page, h, 'FBX-Test');
  check('FBX: Das Projektpaket enthält die FBX-Datei; nach dem Öffnen ist das Modell wieder geladen', wieder.dateien.some((n) => n.endsWith('/blockfigur.fbx')) && wieder.status.length === 1 && wieder.status[0].status === 'ready', wieder.status.map((a) => `${a.name}: ${a.status}${a.fehler ? ' – ' + a.fehler : ''}`).join('; '));
  let diff = H.vergleiche(dokVorher, await A(page, 'dokument'));
  await setzeFrame(h, 12); // ein geöffnetes Projekt beginnt bei Frame 0
  const nachher = await einzelbild(h);
  const bildGleich = Buffer.compare(Buffer.from(vorher.rgb.data), Buffer.from(nachher.rgb.data)) === 0;
  check('FBX: Projekt und Bild (Frame 12 des Clips) sind nach dem Öffnen unverändert', diff.length === 0 && bildGleich, diff.length ? diff.slice(0, 3).join('; ') : bildGleich ? '' : 'das Bild weicht ab');

  // --- FBX mit Textur als eigener Datei ----------------------------------------------------------
  const kisteFbx = path.join(MODELLE, 'kiste-textur.fbx');
  const kisteTextur = path.join(MODELLE, 'kiste-textur.fbm', 'kiste_farbe.png');
  await neuesProjekt(h);
  e = await ablegen(page, h, [kisteFbx]);
  asset = e.assets[0];
  check(
    'FBX ohne seine Textur: Das Modell wird trotzdem importiert, der Bericht nennt die fehlende Datei',
    e.berichte[0].fehler === null && !!asset && asset.texturen === 0 && asset.dateien.join() === 'kiste-textur.fbx' && e.berichte[0].hinweise.some((t) => t.includes('fehlt') && t.includes('kiste_farbe.png')),
    e.berichte[0].fehler ?? e.berichte[0].hinweise.join(' | '),
  );
  await insZentrum(e.instanzen[0].id);
  const ohneTextur = await einzelbild(h);
  const farbeOhne = mittlereFarbe(ohneTextur.rgb, ohneTextur.silhouette);
  check('FBX ohne seine Textur: Die Flächen erscheinen in der Grundfarbe, nicht schwarz', H.zaehle(ohneTextur.silhouette) > 1500 && Math.min(...farbeOhne) > 70, `mittlere Farbe ${farbe(farbeOhne)}`);

  await neuesProjekt(h);
  e = await ablegen(page, h, [kisteFbx, kisteTextur]);
  asset = e.assets[0];
  check(
    'FBX mit Textur als eigener Datei: Die Textur wird über ihren Dateinamen zugeordnet und mit dem Modell gespeichert',
    e.berichte[0].fehler === null && asset.texturen === 1 && asset.dateien.join() === 'kiste-textur.fbx,kiste-textur.fbm/kiste_farbe.png' && !e.berichte[0].hinweise.some((t) => t.includes('fehlt')),
    `${asset.dateien.join(', ')} – ${e.berichte[0].hinweise.join(' | ') || 'keine Hinweise außer dem Maßstab'}`,
  );
  check('FBX: Verzeichnisse des Rechners, auf dem die Datei entstand, gelangen nicht in die Dateiliste', asset.dateien.every((n) => !n.includes('home') && !n.startsWith('/') && !n.includes(':')), asset.dateien.join(', '));
  const kisteId = e.instanzen[0].id;
  await insZentrum(kisteId);
  const mitTextur = await einzelbild(h);
  const farbeMit = mittlereFarbe(mitTextur.rgb, mitTextur.silhouette);
  check('FBX mit Textur: Die Kiste zeigt ihre Holztextur (deutlich mehr Rot als Blau)', farbeMit[0] > farbeMit[2] + 40 && farbeOhne[0] - farbeOhne[2] < 25, `mit Textur ${farbe(farbeMit)}, ohne ${farbe(farbeOhne)}`);
  wieder = await speichernUndOeffnen(page, h, 'FBX-Textur');
  const nachOeffnen = await einzelbild(h);
  check(
    'FBX mit Textur: Paket enthält Modell und Textur; nach dem Öffnen dasselbe Bild',
    wieder.dateien.some((n) => n.endsWith('/kiste-textur.fbx')) && wieder.dateien.some((n) => n.endsWith('/kiste-textur.fbm/kiste_farbe.png')) && wieder.status[0].status === 'ready' && Buffer.compare(Buffer.from(mitTextur.rgb.data), Buffer.from(nachOeffnen.rgb.data)) === 0,
    wieder.dateien.filter((n) => n.includes('kiste')).join(', '),
  );

  // Ordnerstruktur wie beim Ablegen eines ganzen Ordners
  await neuesProjekt(h);
  const ordner = await h.ev(
    async (liste) => {
      const files = liste.map((d) => {
        const f = new File([Uint8Array.from(atob(d.b64), (c) => c.charCodeAt(0))], d.name);
        Object.defineProperty(f, 'relativePath', { value: d.pfad, configurable: true });
        return f;
      });
      const out = await window.__previs.project.importAssets(files);
      return out.map((o) => ({ fehler: o.error ?? null, hinweise: o.warnings, dateien: o.record ? o.record.files.map((f) => f.path) : [], texturen: o.record ? o.record.stats.textures : 0 }));
    },
    [
      { name: 'kiste-textur.fbx', pfad: 'export/kiste-textur.fbx', b64: fs.readFileSync(kisteFbx).toString('base64') },
      { name: 'kiste_farbe.png', pfad: 'export/kiste-textur.fbm/kiste_farbe.png', b64: fs.readFileSync(kisteTextur).toString('base64') },
      { name: 'kiste_farbe.png', pfad: 'export/alt/kiste_farbe.png', b64: Buffer.from('keine Bilddatei').toString('base64') },
    ],
  );
  await h.wait(300);
  if ((await zustand(h)).dialog === 'import') await h.tid('import-close').click();
  check('FBX im Ordner: Die Textur wird über ihren Pfad relativ zur FBX-Datei gefunden, nicht über eine gleichnamige Datei nebenan', ordner.length === 1 && ordner[0].fehler === null && ordner[0].texturen === 1 && !ordner[0].hinweise.some((t) => t.includes('nicht lesen')), JSON.stringify(ordner[0]));

  // --- FBX als Textdatei (aus Assimp): Zahlenlisten mit Leerzeichen, Einheit „Zentimeter“ bei Maßen in Metern ---
  await neuesProjekt(h);
  e = await ablegen(page, h, [path.join(MODELLE, 'kiste-text.fbx'), kisteTextur]);
  asset = e.assets[0];
  const textInfo = await h.ev(() => {
    const a = Object.values(window.__previs.store.useStore.getState().doc.assets)[0];
    return a ? { scale: a.importScale, size: a.size } : null;
  });
  check(
    'FBX als Textdatei: wird gelesen; beide Teile der Kiste stehen an ihrem Platz (0,66 × 0,65 × 0,66 m), die Textur ist zugeordnet',
    e.berichte[0].fehler === null && !!asset && asset.format === 'fbx' && asset.texturen === 1 && asset.dateien.join() === 'kiste-text.fbx,kiste_farbe.png' && !!textInfo && abstand(textInfo.size, [0.66, 0.65, 0.66]) < 0.002,
    e.berichte[0].fehler ?? `${asset.dateien.join(', ')}; Größe ${textInfo ? fest(textInfo.size, 3) : '–'} m`,
  );
  check(
    'FBX als Textdatei: Die Datei nennt Zentimeter, ist aber in Metern modelliert – sie wird in Metern übernommen, der Bericht erklärt es',
    !!textInfo && textInfo.scale === 1 && e.berichte[0].hinweise.some((t) => t.includes('Zentimeter') && t.includes('in Metern übernommen')),
    `Maßstab ${textInfo ? textInfo.scale : '–'} – „${e.berichte[0].hinweise.join(' | ')}“`,
  );
  await insZentrum(e.instanzen[0].id);
  const textBild = await einzelbild(h);
  const umrissText = H.unterschied(mitTextur.silhouette, textBild.silhouette) / H.zaehle(mitTextur.silhouette);
  const inBeiden = mitTextur.silhouette.map((v, i) => (v && textBild.silhouette[i] ? 1 : 0));
  const abstandText = farbAbstand(mitTextur.rgb, textBild.rgb, inBeiden);
  // Die Farben weichen etwas ab, weil beide Programme den Glanzwert des Materials verschieden schreiben.
  check('FBX als Textdatei: Die Kiste sieht aus wie die binäre Fassung aus Blender (Umriss und Farben)', umrissText < 0.02 && abstandText < 20, `Umriss weicht um ${(umrissText * 100).toFixed(2)} % ab, Farben im Mittel um ${abstandText.toFixed(1)} von 255`);

  // Skelett ohne Humanoid-Zuordnung
  await neuesProjekt(h);
  e = await ablegen(page, h, [path.join(MODELLE, 'fahne.fbx')]);
  asset = e.assets[0];
  const fahneId = e.instanzen[0].id;
  await zeile(page, fahneId).click();
  await h.wait(150);
  await setzeFrame(h, 0);
  const spitze = asset.knochen[asset.knochen.length - 1];
  const spitze0 = await welt(fahneId, spitze);
  await setzeFrame(h, 12);
  const spitze12 = await welt(fahneId, spitze);
  check('FBX mit eigenem Skelett (Fahne): „Skelett nicht zugeordnet“, der Clip „Wehen“ bewegt die Knochen', e.berichte[0].fehler === null && asset.skelett === 'unmapped' && asset.clips.join() === 'Wehen' && abstand(spitze0, spitze12) > 0.02, `${asset.skelett}, Clips ${asset.clips.join(', ')}, Knochen „${spitze}“ bewegt um ${abstand(spitze0, spitze12).toFixed(3)} m`);

  // --- OBJ ---------------------------------------------------------------------------------------
  await neuesProjekt(h);
  e = await ablegen(page, h, [path.join(BEISPIELE, 'kiste', 'kiste.gltf'), path.join(BEISPIELE, 'kiste', 'kiste.bin'), path.join(BEISPIELE, 'kiste', 'kiste_farbe.png')]);
  await insZentrum(e.instanzen[0].id);
  const kisteGltf = await einzelbild(h);

  const objOrdner = path.join(BEISPIELE, 'kiste-obj');
  await neuesProjekt(h);
  e = await ablegen(page, h, [path.join(objOrdner, 'kiste.obj'), path.join(objOrdner, 'kiste.mtl'), path.join(objOrdner, 'kiste_farbe.png')]);
  asset = e.assets[0];
  check(
    'OBJ: Modell mit Materialdatei und Textur wird importiert; alle drei Dateien gehören zum Asset',
    e.berichte[0].fehler === null && asset.format === 'obj' && asset.dateien.join() === 'kiste.obj,kiste.mtl,kiste_farbe.png' && asset.texturen === 1 && asset.skelett === 'none' && e.berichte[0].hinweise.length === 0,
    e.berichte[0].fehler ?? `${asset.dateien.join(', ')}; Hinweise: ${e.berichte[0].hinweise.join(' | ') || 'keine'}`,
  );
  await insZentrum(e.instanzen[0].id);
  const kisteObj = await einzelbild(h);
  const umrissObj = H.unterschied(kisteGltf.silhouette, kisteObj.silhouette) / H.zaehle(kisteGltf.silhouette);
  const beide = kisteGltf.silhouette.map((v, i) => (v && kisteObj.silhouette[i] ? 1 : 0));
  const abstandObj = farbAbstand(kisteGltf.rgb, kisteObj.rgb, beide);
  check('OBJ: Form und Textur entsprechen der glTF-Fassung der Kiste', umrissObj < 0.02 && abstandObj < 14, `Silhouette ${(umrissObj * 100).toFixed(2)} % Abweichung, Farbe ${abstandObj.toFixed(1)} von 255`);
  const objVorher = await einzelbild(h);
  wieder = await speichernUndOeffnen(page, h, 'OBJ-Test');
  const objNachher = await einzelbild(h);
  check(
    'OBJ: Paket enthält .obj, .mtl und Textur; nach dem Öffnen dasselbe Bild',
    ['kiste.obj', 'kiste.mtl', 'kiste_farbe.png'].every((n) => wieder.dateien.some((d) => d.endsWith('/' + n))) && wieder.status[0].status === 'ready' && Buffer.compare(Buffer.from(objVorher.rgb.data), Buffer.from(objNachher.rgb.data)) === 0,
    wieder.status.map((a) => `${a.name}: ${a.status}${a.fehler ? ' – ' + a.fehler : ''}`).join('; '),
  );

  await neuesProjekt(h);
  e = await ablegen(page, h, [path.join(objOrdner, 'kiste.obj')]);
  check('OBJ ohne Materialdatei: Import mit neutralem Material, der Bericht nennt die fehlende .mtl-Datei', e.berichte[0].fehler === null && e.assets[0].texturen === 0 && e.berichte[0].hinweise.some((t) => t.includes('kiste.mtl') && t.includes('fehlt')), e.berichte[0].fehler ?? e.berichte[0].hinweise.join(' | '));
  await insZentrum(e.instanzen[0].id);
  const neutral = await einzelbild(h);
  const farbeNeutral = mittlereFarbe(neutral.rgb, neutral.silhouette);
  check('OBJ ohne Materialdatei: Die Kiste erscheint hell und farbneutral', Math.min(...farbeNeutral) > 90 && Math.max(...farbeNeutral) - Math.min(...farbeNeutral) < 30, `mittlere Farbe ${farbe(farbeNeutral)}`);

  await neuesProjekt(h);
  e = await ablegen(page, h, [path.join(objOrdner, 'kiste.obj'), path.join(objOrdner, 'kiste.mtl')]);
  check('OBJ mit Materialdatei, aber ohne Textur: Import gelingt, der Bericht nennt die fehlende Bilddatei', e.berichte[0].fehler === null && e.assets[0].dateien.join() === 'kiste.obj,kiste.mtl' && e.berichte[0].hinweise.some((t) => t.includes('kiste_farbe.png') && t.includes('fehlt')), e.berichte[0].fehler ?? e.berichte[0].hinweise.join(' | '));

  // Von Hand geschriebene OBJ-Dateien: Vierecke ohne Normalen, Farben aus der .mtl, Texturpfad eines fremden Rechners
  const wuerfel = (s) => {
    const z = [];
    for (const [x, y, zz] of [[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1], [-1, 2, -1], [1, 2, -1], [1, 2, 1], [-1, 2, 1]]) z.push(`v ${(x * s) / 2} ${(y * s) / 2} ${(zz * s) / 2}`);
    return z;
  };
  const SEITEN = ['f 4 3 2 1', 'f 5 6 7 8', 'f 1 2 6 5', 'f 2 3 7 6', 'f 3 4 8 7', 'f 4 1 5 8'];
  const rot = ['# rot', 'mtllib Meine Farben.mtl', 'o Block', ...wuerfel(0.8), 'usemtl Rot', 's off', ...SEITEN].join('\r\n');
  await neuesProjekt(h);
  e = await ablegen(page, h, [
    { name: 'block.obj', daten: Buffer.from(rot) },
    { name: 'Meine Farben.mtl', daten: Buffer.from('newmtl Rot\r\nKd 0.85 0.08 0.06\r\nNs 250\r\nd 1\r\n') },
  ]);
  asset = e.assets[0];
  await insZentrum(e.instanzen[0].id);
  const rotBild = await einzelbild(h);
  const farbeRot = mittlereFarbe(rotBild.rgb, rotBild.silhouette);
  check('OBJ von Hand: Vierecke ohne Normalen, Materialdatei mit Leerzeichen im Namen – der Block erscheint in der Farbe aus der .mtl-Datei', e.berichte[0].fehler === null && asset.dateien.join() === 'block.obj,Meine Farben.mtl' && H.zaehle(rotBild.silhouette) > 1500 && farbeRot[0] > 2 * farbeRot[1] && farbeRot[0] > 2 * farbeRot[2] && farbeRot[0] > 90, `mittlere Farbe ${farbe(farbeRot)}, ${H.zaehle(rotBild.silhouette)} Bildpunkte`);

  const mitPfad = ['mtllib block.mtl', ...wuerfel(0.8), 'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'usemtl Holz', 'f 4/1 3/2 2/3 1/4', 'f 5/1 6/2 7/3 8/4', 'f 1/1 2/2 6/3 5/4', 'f 2/1 3/2 7/3 6/4', 'f 3/1 4/2 8/3 7/4', 'f 4/1 1/2 5/3 8/4'].join('\n');
  await neuesProjekt(h);
  e = await ablegen(page, h, [
    { name: 'block.obj', daten: Buffer.from(mitPfad) },
    { name: 'block.mtl', daten: Buffer.from('newmtl Holz\nKd 0.3 0.3 0.3\nmap_Kd -s 1 1 1 C:\\Users\\Anna Beispiel\\Projekte\\Kiste\\kiste_farbe.png\n') },
    path.join(objOrdner, 'kiste_farbe.png'),
  ]);
  asset = e.assets[0];
  await insZentrum(e.instanzen[0].id);
  const pfadBild = await einzelbild(h);
  const farbePfad = mittlereFarbe(pfadBild.rgb, pfadBild.silhouette);
  check(
    'OBJ von Hand: Ein Texturpfad eines fremden Rechners („C:\\Users\\…“) wird über den Dateinamen aufgelöst; gespeichert wird nur der Dateiname',
    e.berichte[0].fehler === null && asset.texturen === 1 && asset.dateien.join() === 'block.obj,block.mtl,kiste_farbe.png' && e.berichte[0].hinweise.length === 0,
    `${asset ? asset.dateien.join(', ') : ''}; Hinweise: ${e.berichte[0].hinweise.join(' | ') || 'keine'}`,
  );
  // Gegenprobe: derselbe Block mit Kd 1 1 1. Ersetzt die Textur die Grundfarbe, entsteht dasselbe Bild.
  await neuesProjekt(h);
  e = await ablegen(page, h, [
    { name: 'block.obj', daten: Buffer.from(mitPfad) },
    { name: 'block.mtl', daten: Buffer.from('newmtl Holz\nKd 1 1 1\nmap_Kd kiste_farbe.png\n') },
    path.join(objOrdner, 'kiste_farbe.png'),
  ]);
  await insZentrum(e.instanzen[0].id);
  const hellBild = await einzelbild(h);
  const farbeHell = mittlereFarbe(hellBild.rgb, hellBild.silhouette);
  const abstandKd = farbAbstand(pfadBild.rgb, hellBild.rgb, pfadBild.silhouette);
  check(
    'OBJ von Hand: Die Textur ersetzt die Grundfarbe – „Kd 0.3“ dunkelt sie nicht ab (gleiches Bild wie mit „Kd 1“)',
    H.zaehle(pfadBild.silhouette) > 1500 && farbePfad[0] > farbePfad[2] + 40 && abstandKd < 0.5,
    `mittlere Farbe ${farbe(farbePfad)}, mit Kd 1: ${farbe(farbeHell)}; mittlere Abweichung ${abstandKd.toFixed(2)} von 255`,
  );

  // Texturformat TGA (liest nicht der Browser, sondern ein eigener Decoder): 4 × 4 Bildpunkte in Grün, von Hand geschrieben
  const tgaKopf = Buffer.alloc(18);
  tgaKopf[2] = 2; // unkomprimiert, Echtfarben
  tgaKopf.writeUInt16LE(4, 12);
  tgaKopf.writeUInt16LE(4, 14);
  tgaKopf[16] = 24;
  const tga = Buffer.concat([tgaKopf, Buffer.from(Array.from({ length: 16 }, () => [50, 210, 40]).flat())]); // Reihenfolge Blau, Grün, Rot
  await neuesProjekt(h);
  e = await ablegen(page, h, [
    { name: 'block.obj', daten: Buffer.from(mitPfad) },
    { name: 'block.mtl', daten: Buffer.from('newmtl Holz\nKd 1 1 1\nmap_Kd gruen.tga\n') },
    { name: 'gruen.tga', daten: tga },
  ]);
  asset = e.assets[0];
  await insZentrum(e.instanzen[0].id);
  const tgaBild = await einzelbild(h);
  const farbeTga = mittlereFarbe(tgaBild.rgb, tgaBild.silhouette);
  check(
    'OBJ mit TGA-Textur: Die Textur wird gelesen und mit dem Modell gespeichert',
    e.berichte[0].fehler === null && asset.texturen === 1 && asset.dateien.join() === 'block.obj,block.mtl,gruen.tga' && e.berichte[0].hinweise.length === 0 && farbeTga[1] > 2 * farbeTga[0] && farbeTga[1] > 2 * farbeTga[2] && farbeTga[1] > 80,
    `${asset.dateien.join(', ')}; mittlere Farbe ${farbe(farbeTga)}; Hinweise: ${e.berichte[0].hinweise.join(' | ') || 'keine'}`,
  );

  // Beschädigte Bilddatei: Das Modell kommt trotzdem, in seiner Grundfarbe, und der Bericht nennt die Datei
  await neuesProjekt(h);
  e = await ablegen(page, h, [
    { name: 'block.obj', daten: Buffer.from(mitPfad) },
    { name: 'block.mtl', daten: Buffer.from('newmtl Holz\nKd 0.1 0.25 0.9\nmap_Kd kaputt.png\n') },
    { name: 'kaputt.png', daten: Buffer.from('Das ist keine Bilddatei.') },
  ]);
  asset = e.assets[0];
  const kaputtOk = e.berichte[0].fehler === null && !!asset;
  let farbeKaputt = [0, 0, 0];
  if (kaputtOk) {
    await insZentrum(e.instanzen[0].id);
    const kaputtBild = await einzelbild(h);
    farbeKaputt = mittlereFarbe(kaputtBild.rgb, kaputtBild.silhouette);
  }
  check(
    'OBJ mit beschädigter Textur: Import gelingt, der Bericht nennt die unlesbare Datei, die Flächen zeigen die Grundfarbe',
    kaputtOk && asset.texturen === 0 && e.berichte[0].hinweise.some((t) => t.includes('kaputt.png') && t.includes('nicht lesen')) && farbeKaputt[2] > 2 * farbeKaputt[0] && farbeKaputt[2] > 60,
    `${e.berichte[0].fehler ?? e.berichte[0].hinweise.join(' | ')}; mittlere Farbe ${farbe(farbeKaputt)}`,
  );

  // Maßstab: Modell in Zentimetern
  await neuesProjekt(h);
  e = await ablegen(page, h, [{ name: 'gross.obj', daten: Buffer.from([...wuerfel(180), ...SEITEN].join('\n')) }]);
  const gross = await h.ev(() => {
    const a = Object.values(window.__previs.store.useStore.getState().doc.assets)[0];
    return { scale: a.importScale, size: a.size };
  });
  check('OBJ in Zentimetern (180 Einheiten hoch): wird auf 1 % skaliert, der Bericht sagt es', Math.abs(gross.scale - 0.01) < 1e-9 && Math.abs(gross.size[1] - 1.8) < 1e-6 && e.berichte[0].hinweise.some((t) => t.includes('1 %')), `Maßstab ${gross.scale}, Höhe ${gross.size[1].toFixed(2)} m`);

  // --- Fehlerfälle -------------------------------------------------------------------------------
  const abgelehnt = async (titel, dateien, muster) => {
    await neuesProjekt(h);
    const r = await ablegen(page, h, dateien);
    const fehler = r.berichte.map((b) => b.fehler).filter(Boolean);
    check(titel, r.assets.length === 0 && r.instanzen.length === 0 && fehler.length === 1 && muster.every((m) => fehler[0].includes(m)), fehler[0] ?? 'kein Fehler gemeldet');
  };
  const echtesFbx = fs.readFileSync(path.join(BEISPIELE, 'blockfigur.fbx'));
  await abgelehnt('Eine Textdatei mit der Endung .fbx wird verständlich abgelehnt', [{ name: 'notiz.fbx', daten: Buffer.from('Das ist kein Modell.') }], ['Keine gültige FBX-Datei']);
  await abgelehnt('Eine abgeschnittene FBX-Datei wird verständlich abgelehnt', [{ name: 'halb.fbx', daten: echtesFbx.subarray(0, 3000) }], ['FBX-Datei', 'beschädigt']);
  await abgelehnt(
    'Eine veraltete FBX-Textdatei (Version 6.1) wird mit Hinweis auf die Version abgelehnt',
    [{ name: 'alt.fbx', daten: Buffer.from('; FBX 6.1.0 project file\n; ----------------------------------------------------\n\nFBXHeaderExtension:  {\n\tFBXHeaderVersion: 1003\n\tFBXVersion: 6100\n}\n') }],
    ['FBX-Version 6.1', 'nicht unterstützt'],
  );
  await abgelehnt('Eine OBJ-Datei ohne Flächen wird abgelehnt', [{ name: 'leer.obj', daten: Buffer.from('# nichts\nKein Modell, nur Text.\n') }], ['keine Flächen']);
  await abgelehnt('Eine OBJ-Datei nur aus Linien wird abgelehnt', [{ name: 'linien.obj', daten: Buffer.from('v 0 0 0\nv 1 0 0\nv 1 1 0\nl 1 2 3\n') }], ['nur Linien oder Punkte']);
  await abgelehnt('Eine OBJ-Datei mit unlesbaren Koordinaten wird abgelehnt, statt ein Modell ohne Größe anzulegen', [{ name: 'kaputt.obj', daten: Buffer.from('v 0 0 0\nv 1 x 0\nv 1 1 0\nf 1 2 3\n') }], ['ungültige Zahlenwerte']);
  await abgelehnt('Collada (.dae) ist weiterhin nicht verfügbar – der Bericht nennt das Format und die unterstützten', [{ name: 'modell.dae', daten: Buffer.from('<COLLADA/>') }], ['Collada', 'noch nicht unterstützt', 'FBX', 'OBJ']);

  // Mehrere Formate auf einmal
  await neuesProjekt(h);
  e = await ablegen(page, h, [path.join(BEISPIELE, 'blockfigur.glb'), path.join(BEISPIELE, 'blockfigur.fbx'), path.join(objOrdner, 'kiste.obj'), path.join(objOrdner, 'kiste.mtl'), path.join(objOrdner, 'kiste_farbe.png')]);
  check('GLB, FBX und OBJ lassen sich in einem Zug ablegen: drei Modelle, drei Instanzen', e.assets.length === 3 && e.instanzen.length === 3 && e.assets.map((a) => a.format).sort().join() === 'fbx,glb,obj' && e.berichte.every((b) => b.fehler === null), e.assets.map((a) => `${a.name} (${a.format})`).join(', '));

  // Oberfläche
  await h.tid('library-tab-assets').click();
  await h.wait(200);
  const karten = await page.locator('.asset-card').allInnerTexts();
  check('Die Asset-Übersicht nennt das Format jedes Modells', ['GLB', 'FBX', 'OBJ'].every((f) => karten.some((t) => t.includes(f))), karten.map((t) => t.replace(/\s+/g, ' ').slice(0, 40)).join(' | '));
  const bibliothek = (await h.tid('library').innerText()).replace(/\s+/g, ' ');
  check('Die Bibliothek nennt FBX und OBJ als unterstützt; als ausstehend bleiben nur andere Formate', /GLB, glTF, FBX oder OBJ/.test(bibliothek) && /Collada \(DAE\).*ausstehend/i.test(bibliothek) && !/FBX, OBJ, Collada/.test(bibliothek), bibliothek.slice(bibliothek.indexOf('Weitere Formate'), bibliothek.indexOf('Weitere Formate') + 120));
}

// ---------------------------------------------------------------------------------------------
// Ablauf
// ---------------------------------------------------------------------------------------------
// 6. Konturen, Lineart und Canny exportieren
// ---------------------------------------------------------------------------------------------

/** Python mit OpenCV für den Gegenversuch zu den Canny-Kanten: PREVIS_PYTHON oder python3, sofern `import cv2` gelingt. */
function pythonMitOpenCv() {
  for (const programm of [process.env.PREVIS_PYTHON, 'python3', 'python'].filter(Boolean)) {
    const r = spawnSync(programm, ['-c', 'import cv2, numpy; print(cv2.__version__)'], { encoding: 'utf8' });
    if (r.status === 0) return { programm, version: r.stdout.trim() };
  }
  return null;
}

/** Rechnet `cv2.Canny` auf einer PNG-Datei und liefert das Kantenbild als Graustufenwerte. */
function cannyMitOpenCv(python, rgbPng, low, high) {
  const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-canny-'));
  try {
    const ein = path.join(ablage, 'rgb.png');
    const aus = path.join(ablage, 'canny.png');
    fs.writeFileSync(ein, H.puffer(rgbPng));
    const skript = [
      'import sys, cv2',
      'bild = cv2.cvtColor(cv2.imread(sys.argv[1], cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)',
      'cv2.imwrite(sys.argv[2], cv2.Canny(bild, float(sys.argv[3]), float(sys.argv[4])))',
    ].join('\n');
    const r = spawnSync(python.programm, ['-c', skript, ein, aus, String(low), String(high)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('OpenCV: ' + String(r.stderr).trim().split('\n').pop());
    return H.lesePng(fs.readFileSync(aus));
  } finally {
    fs.rmSync(ablage, { recursive: true, force: true });
  }
}

async function linien(page, h, check) {
  const schalter = (id) => page.locator('label.toggle', { has: page.locator(`[data-testid="${id}"]`) });
  const text = async (id) => (await h.tid(id).innerText()).replace(/\s+/g, ' ').trim();
  const ALLE = ['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId', 'contour', 'lineart', 'canny'];
  const NUR = (...an) => Object.fromEntries(ALLE.map((pass) => [pass, an.includes(pass)]));
  const W = 640;
  const HH = 360;

  // Szene: links ein gedrehter Würfel (drei sichtbare Flächen), in der Mitte eine Figur, rechts eine Kugel.
  await neuesProjekt(h);
  await h.ev(() =>
    window.__previs.store.commit('Auflösung', (d) => {
      d.output.aspect = '16:9';
      d.output.width = 640;
      d.output.height = 360;
    }),
  );
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.wait(250);
  await feld(h, 'pos-0', -1.7);
  await feld(h, 'pos-2', 0);
  await feld(h, 'rot-1', 30);
  const wuerfel = (await zustand(h)).auswahl[0];
  await h.tid('add-shape-sphere').click();
  await h.wait(250);
  await feld(h, 'pos-0', 1.7);
  await feld(h, 'pos-2', 0);
  const kugel = (await zustand(h)).auswahl[0];
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  await feld(h, 'pos-0', 0);
  await feld(h, 'pos-2', 0);
  const figur = (await zustand(h)).auswahl[0];
  await h.ev(() => window.__previs.store.clearSelection());

  const exportiere = async (patch) => {
    const r = await h.exportiere({ range: { mode: 'current' }, ...patch });
    const namen = Object.keys(r.files);
    const datei = (ordner, frame = null) => {
      const name = namen.find((n) => n.startsWith(ordner + '/') && (frame === null || n.includes(String(frame).padStart(6, '0'))));
      return name ? r.files[name] : null;
    };
    const meta = r.files['metadata.json'] ? JSON.parse(Buffer.from(r.files['metadata.json'], 'base64').toString('utf8')) : null;
    return { r, namen, datei, meta };
  };
  /** Graustufenwerte einer PNG-Datei (ein Wert je Bildpunkt). */
  const grau = (daten) => {
    const bild = H.lesePng(daten);
    const out = new Uint8Array(bild.width * bild.height);
    for (let i = 0; i < out.length; i++) out[i] = bild.data[i * 4];
    return out;
  };
  const ab = (werte, schwelle) => {
    const out = new Uint8Array(werte.length);
    for (let i = 0; i < werte.length; i++) out[i] = werte[i] >= schwelle ? 1 : 0;
    return out;
  };
  const summe = (werte) => werte.reduce((n, v) => n + v, 0);
  const gemeinsam = (a, b) => {
    let n = 0;
    for (let i = 0; i < a.length; i++) if (a[i] && b[i]) n++;
    return n;
  };
  const gleich = (a, b) => !!a && !!b && H.puffer(a).equals(H.puffer(b));

  // --- Grundlage: alle drei Linienbilder samt Objekt-IDs und Farbbild aus einem Lauf --------------
  const basis = await exportiere({ passes: NUR('rgb', 'objectId', 'contour', 'lineart', 'canny') });
  const koepfe = ['contour', 'lineart', 'canny'].map((ordner) => (basis.datei(ordner) ? H.pngKopf(basis.datei(ordner)) : null));
  check(
    'Konturen, Lineart und Canny entstehen als eigene Ordner mit 8-Bit-Graustufenbildern in Ausgabegröße',
    koepfe.every((k) => k && k.width === W && k.height === HH && k.bitDepth === 8 && k.colorType === 0),
    basis.namen.filter((n) => n.endsWith('.png')).join(', '),
  );
  const ids = H.lesePng(basis.datei('object_id'));
  const farben = Object.fromEntries(basis.meta.passes.objectId.objects.map((o) => [o.id, o.color]));
  const maskeVon = (id) => H.maske(ids, (r, g, b) => r === farben[id][0] && g === farben[id][1] && b === farben[id][2]);
  const kennung = new Int32Array(W * HH);
  for (let i = 0; i < kennung.length; i++) kennung[i] = (ids.data[i * 4] << 16) | (ids.data[i * 4 + 1] << 8) | ids.data[i * 4 + 2];
  // Ränder im Objekt-ID-Bild: Bildpunkte, deren Kennung von einem der vier Nachbarn abweicht.
  const rand = new Uint8Array(W * HH);
  const randObjekt = new Uint8Array(W * HH);
  for (let y = 0; y < HH; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const anders = (x > 0 && kennung[i - 1] !== kennung[i]) || (x + 1 < W && kennung[i + 1] !== kennung[i]) || (y > 0 && kennung[i - W] !== kennung[i]) || (y + 1 < HH && kennung[i + W] !== kennung[i]);
      if (anders) rand[i] = 1;
      if (anders && kennung[i] !== 0) randObjekt[i] = 1;
    }
  }
  const objekte = H.maske(ids, (r, g, b) => r + g + b > 0);
  const kontur = grau(basis.datei('contour'));
  const lineart = grau(basis.datei('lineart'));
  const kanten = grau(basis.datei('canny'));

  // --- Konturen ------------------------------------------------------------------------------------
  const ohneInnen = await exportiere({ passes: NUR('contour'), lines: { innerContours: false } });
  const umriss = grau(ohneInnen.datei('contour'));
  const fremd = H.ausserhalb(ab(umriss, 128), H.dilatiere(rand, W, HH, 2));
  const offen = H.ausserhalb(randObjekt, H.dilatiere(ab(umriss, 40), W, HH, 2));
  check(
    'Konturen ohne innere Linien: Jede Linie liegt auf einem Objektrand, und jeder Objektrand trägt eine Linie',
    H.zaehle(ab(umriss, 128)) > 800 && fremd === 0 && offen <= H.zaehle(randObjekt) * 0.005,
    `${H.zaehle(ab(umriss, 128))} Linienpunkte, ${fremd} abseits der Ränder, ${offen} von ${H.zaehle(randObjekt)} Randpunkten ohne Linie`,
  );
  let innen = 0;
  let gesamt = 0;
  for (let i = 0; i < umriss.length; i++) {
    gesamt += umriss[i];
    if (objekte[i]) innen += umriss[i];
  }
  check('Die Linie sitzt auf dem Rand des Objekts: Ihr größerer Teil liegt innerhalb, nicht daneben auf dem Hintergrund', innen / gesamt > 0.6, `${((100 * innen) / gesamt).toFixed(0)} % der Linienhelligkeit innerhalb der Objekte`);
  check('Der Boden und der Horizont ergeben keine Linie', fremd === 0 && H.ausserhalb(ab(umriss, 40), H.dilatiere(rand, W, HH, 3)) === 0);

  const figurInnen = H.erodiere(maskeVon(figur), W, HH, 3);
  const innenMit = gemeinsam(ab(kontur, 128), figurInnen);
  const innenOhne = gemeinsam(ab(umriss, 128), figurInnen);
  check('Innere Konturen grenzen Arme und Beine der Figur vom Rumpf ab – ohne die Option bleibt nur der Umriss', innenMit > 40 && innenOhne === 0, `${innenMit} Linienpunkte im Inneren der Figur, ohne die Option ${innenOhne}`);

  // --- Lineart -------------------------------------------------------------------------------------
  let darunter = 0;
  for (let i = 0; i < kontur.length; i++) if (lineart[i] < kontur[i]) darunter++;
  const wuerfelInnen = H.erodiere(maskeVon(wuerfel), W, HH, 3);
  const kugelInnen = H.erodiere(maskeVon(kugel), W, HH, 3);
  const kantenLineart = gemeinsam(ab(lineart, 128), wuerfelInnen);
  const kantenKontur = gemeinsam(ab(kontur, 128), wuerfelInnen);
  check('Lineart enthält alle Konturlinien', darunter === 0 && summe(lineart) > summe(kontur));
  check('Die Kanten des Würfels erscheinen nur im Lineart, nicht in den Konturen', kantenLineart > 60 && kantenKontur === 0, `${kantenLineart} Linienpunkte im Inneren des Würfels, in den Konturen ${kantenKontur}`);
  check('Die gewölbte Kugel bleibt im Inneren frei von Linien', gemeinsam(ab(lineart, 64), kugelInnen) === 0 && H.zaehle(kugelInnen) > 2000, `${H.zaehle(kugelInnen)} Bildpunkte geprüft`);
  const stumpf = await exportiere({ passes: NUR('lineart'), lines: { creaseAngle: 100 } });
  check('Mit einem Knickwinkel über 90° verschwinden die Würfelkanten wieder', gemeinsam(ab(grau(stumpf.datei('lineart')), 128), wuerfelInnen) === 0);

  // --- Darstellung: Umkehrung und Linienstärke -----------------------------------------------------
  const invertiert = await exportiere({ passes: NUR('contour', 'lineart', 'canny'), lines: { invert: true } });
  const konturInv = grau(invertiert.datei('contour'));
  const lineartInv = grau(invertiert.datei('lineart'));
  let abweichung = 0;
  for (let i = 0; i < kontur.length; i++) if (konturInv[i] !== 255 - kontur[i] || lineartInv[i] !== 255 - lineart[i]) abweichung++;
  check('„Schwarz auf Weiß“ kehrt Konturen und Lineart genau um; Canny bleibt davon unberührt', abweichung === 0 && gleich(invertiert.datei('canny'), basis.datei('canny')));
  const duenn = summe(grau((await exportiere({ passes: NUR('contour'), lines: { width: 0.5 } })).datei('contour')));
  const dick = summe(grau((await exportiere({ passes: NUR('contour'), lines: { width: 4.5 } })).datei('contour')));
  check('Die dreifache Linienstärke ergibt etwa dreimal so viel Linie; dünner als ein Bildpunkt wird sie nie', dick / summe(kontur) > 2.3 && dick / summe(kontur) < 3.4 && duenn / summe(kontur) > 0.9, `×${(dick / summe(kontur)).toFixed(2)} bei 4,5 statt 1,5; ×${(duenn / summe(kontur)).toFixed(2)} bei 0,5`);
  await h.ev(() =>
    window.__previs.store.commit('Auflösung', (d) => {
      d.output.width = 1280;
      d.output.height = 720;
    }),
  );
  const gross = await exportiere({ passes: NUR('contour') });
  const grossBild = grau(gross.datei('contour'));
  check(
    'Bei doppelter Auflösung werden die Linien doppelt so breit (gleiche Wirkung im Bild)',
    Math.abs(gross.meta.passes.contour.lineWidthPx - (1.5 * 720) / 512) < 0.01 && summe(grossBild) / summe(kontur) > 3.3 && summe(grossBild) / summe(kontur) < 4.7,
    `${gross.meta.passes.contour.lineWidthPx} px bei 1280 × 720 gegenüber ${basis.meta.passes.contour.lineWidthPx} px; Linienmenge ×${(summe(grossBild) / summe(kontur)).toFixed(2)}`,
  );
  await h.ev(() =>
    window.__previs.store.commit('Auflösung', (d) => {
      d.output.width = 640;
      d.output.height = 360;
    }),
  );

  // --- Canny ---------------------------------------------------------------------------------------
  let andere = 0;
  for (let i = 0; i < kanten.length; i++) if (kanten[i] !== 0 && kanten[i] !== 255) andere++;
  check('Canny: Das Bild enthält nur Schwarz und Weiß', andere === 0 && H.zaehle(ab(kanten, 255)) > 300, `${H.zaehle(ab(kanten, 255))} Kantenpunkte`);
  const python = pythonMitOpenCv();
  if (python) {
    const vergleich = cannyMitOpenCv(python, basis.datei('rgb'), 100, 200);
    let verschieden = 0;
    for (let i = 0; i < kanten.length; i++) if (vergleich.data[i * 4] !== kanten[i]) verschieden++;
    check('Canny: Bildpunkt für Bildpunkt dasselbe wie cv2.Canny auf dem exportierten Farbbild', vergleich.width === W && vergleich.height === HH && verschieden === 0, `OpenCV ${python.version}, ${verschieden} abweichende Bildpunkte`);
  } else {
    h.log('Kein Python mit OpenCV gefunden (PREVIS_PYTHON) – der Gegenversuch mit cv2.Canny am exportierten Bild entfällt; die Modultests vergleichen das Verfahren mit gespeicherten OpenCV-Ergebnissen.');
  }
  const fein = await exportiere({ passes: NUR('rgb', 'canny'), canny: { low: 20, high: 60 } });
  const feinBild = grau(fein.datei('canny'));
  let verloren = 0;
  for (let i = 0; i < kanten.length; i++) if (kanten[i] && !feinBild[i]) verloren++;
  check('Canny: Niedrigere Schwellen ergeben mehr Kanten und behalten alle bisherigen', verloren === 0 && H.zaehle(ab(feinBild, 255)) > H.zaehle(ab(kanten, 255)), `${H.zaehle(ab(kanten, 255))} → ${H.zaehle(ab(feinBild, 255))} Kantenpunkte`);
  if (python) {
    const vergleich = cannyMitOpenCv(python, fein.datei('rgb'), 20, 60);
    let verschieden = 0;
    for (let i = 0; i < feinBild.length; i++) if (vergleich.data[i * 4] !== feinBild[i]) verschieden++;
    check('Canny: auch mit den Schwellen 20 und 60 deckungsgleich mit cv2.Canny', verschieden === 0, `${verschieden} abweichende Bildpunkte`);
  }
  const kugelRand = new Uint8Array(W * HH);
  const kugelMaske = maskeVon(kugel);
  for (let i = 0; i < kugelRand.length; i++) kugelRand[i] = kugelMaske[i] && randObjekt[i] ? 1 : 0;
  const getroffen = H.zaehle(kugelRand) - H.ausserhalb(kugelRand, H.dilatiere(ab(feinBild, 255), W, HH, 2));
  check('Canny: Der Umriss der Kugel wird gefunden', getroffen / H.zaehle(kugelRand) > 0.8, `${getroffen} von ${H.zaehle(kugelRand)} Randpunkten`);
  const vertauscht = await exportiere({ passes: NUR('canny'), canny: { low: 200, high: 100 } });
  check('Canny: Vertauschte Schwellen werden geordnet; ohne RGB-Durchlauf entsteht dasselbe Bild', gleich(vertauscht.datei('canny'), basis.datei('canny')) && vertauscht.meta.passes.canny.lowThreshold === 100 && vertauscht.meta.passes.canny.highThreshold === 200);
  const transparent = await exportiere({ passes: NUR('rgb', 'canny'), rgb: { transparentBackground: true } });
  check('Canny: Auch bei transparent exportiertem RGB wird mit deckendem Hintergrund gerechnet', gleich(transparent.datei('canny'), basis.datei('canny')) && H.pngKopf(transparent.datei('rgb')).colorType === 6);

  // --- Unabhängigkeit von Licht, Farben und Schatten -----------------------------------------------
  await h.ev(([id]) => {
    window.__previs.store.commit('Licht und Farben ändern', (d) => {
      for (const node of Object.values(d.nodes)) {
        if (node.type !== 'light') continue;
        node.intensity *= 0.3;
        node.color = '#ff7040';
      }
      d.nodes[id].material.color = '#b01818';
      d.environment.background = { mode: 'color', color: '#e8e8e8', colorTop: '#e8e8e8', colorBottom: '#e8e8e8' };
      d.render.shadows = !d.render.shadows;
    });
  }, [wuerfel]);
  const anderesLicht = await exportiere({ passes: NUR('rgb', 'contour', 'lineart', 'canny') });
  check(
    'Konturen und Lineart hängen nicht von Licht, Farben, Schatten und Hintergrund ab – Farbbild und Canny schon',
    gleich(anderesLicht.datei('contour'), basis.datei('contour')) && gleich(anderesLicht.datei('lineart'), basis.datei('lineart')) && !gleich(anderesLicht.datei('rgb'), basis.datei('rgb')) && !gleich(anderesLicht.datei('canny'), basis.datei('canny')),
  );
  await h.ev(() => window.__previs.store.undo());

  // --- Sequenz -------------------------------------------------------------------------------------
  await h.ev(([id]) => window.__previs.store.select([id]), [wuerfel]);
  await h.wait(150);
  await setzeFrame(h, 0);
  await h.tid('key-position').click();
  await setzeFrame(h, 2);
  await feld(h, 'pos-0', -1.3);
  await h.tid('key-position').click();
  await h.ev(() => window.__previs.store.clearSelection());
  await setzeFrame(h, 1);
  const folge = await exportiere({ passes: NUR('contour', 'lineart', 'canny'), range: { mode: 'custom', startFrame: 0, endFrame: 2 } });
  const jeOrdner = ['contour', 'lineart', 'canny'].map((ordner) => folge.namen.filter((n) => n.startsWith(ordner + '/')).length);
  check('Sequenz: je Frame ein Bild in jedem der drei Ordner, fortlaufend nummeriert', jeOrdner.every((n) => n === 3) && ['contour/frame_000000.png', 'lineart/frame_000001.png', 'canny/frame_000002.png'].every((n) => folge.namen.includes(n)), folge.namen.filter((n) => n.endsWith('.png')).join(', '));
  check('Sequenz: Die Linien folgen der Bewegung', !gleich(folge.datei('contour', 0), folge.datei('contour', 2)) && !gleich(folge.datei('canny', 0), folge.datei('canny', 2)));
  const einzeln = await exportiere({ passes: NUR('contour', 'lineart', 'canny') });
  check(
    'Sequenz und Einzelbild desselben Frames sind Byte für Byte gleich',
    gleich(einzeln.datei('contour'), folge.datei('contour', 1)) && gleich(einzeln.datei('lineart'), folge.datei('lineart', 1)) && gleich(einzeln.datei('canny'), folge.datei('canny', 1)),
  );
  const m = folge.meta.passes;
  const liesmich = Buffer.from(folge.r.files['LIESMICH.txt'], 'base64').toString('utf8');
  check(
    'metadata.json beschreibt die drei Durchläufe (Linienstärke, Knickwinkel, Schwellen, Herkunft)',
    !!m.contour && !!m.lineart && !!m.canny && Math.abs(m.contour.lineWidthPx - (1.5 * 360) / 512) < 0.01 && m.contour.innerContours === true && m.lineart.creaseAngle === 30 && m.canny.lowThreshold === 100 && m.canny.highThreshold === 200 && m.contour.files === 'contour/frame_%06d.png' && /cv2\.Canny/.test(m.canny.method),
    m.contour ? `Linienstärke ${m.contour.lineWidthPx} px, Knickwinkel ${m.lineart.creaseAngle}°, Schwellen ${m.canny.lowThreshold}/${m.canny.highThreshold}` : '',
  );
  check('LIESMICH.txt nennt die drei Ordner', /contour\/\s+Konturen/.test(liesmich) && /lineart\/\s+Lineart/.test(liesmich) && /canny\/\s+Canny-Kanten/.test(liesmich));

  // --- Exportdialog --------------------------------------------------------------------------------
  await h.tid('open-export').click();
  await page.waitForSelector('[data-testid="export-dialog"]');
  await h.tid('pass-card-contour').scrollIntoViewIfNeeded();
  const anfangs = [];
  for (const pass of ['contour', 'lineart', 'canny']) anfangs.push(await h.tid(`pass-${pass}`).isChecked());
  check('Der Exportdialog führt Konturen, Lineart und Canny als eigene Durchläufe – in einem neuen Projekt ausgeschaltet', anfangs.every((v) => v === false) && !(await text('export-files')).includes('contour/'));
  await page.waitForSelector('[data-testid="thumb-contour"] img, [data-testid="thumb-contour"]', { timeout: 30000 });
  check('Die Vorschau zeigt alle drei Linienbilder, auch solange sie ausgeschaltet sind', (await h.tid('thumb-contour').count()) === 1 && (await h.tid('thumb-lineart').count()) === 1 && (await h.tid('thumb-canny').count()) === 1);
  for (const pass of ['contour', 'lineart', 'canny']) await schalter(`pass-${pass}`).click();
  await h.wait(300);
  const liste = await text('export-files');
  check('Eingeschaltet erscheinen die Ordner contour/, lineart/ und canny/ im Paket', ['contour/', 'lineart/', 'canny/'].every((o) => liste.includes(o)), liste.slice(0, 300));
  const hinweis = await text('contour-line-note');
  check('Der Dialog nennt die Linienstärke in Bildpunkten für die gewählte Auflösung', hinweis.includes('1,1 Pixel bei 640 × 360'), hinweis);
  await h.tid('pass-card-contour').locator('button', { hasText: 'Schwarz auf Weiß' }).click();
  await schalter('lines-inner').click();
  await feld(h, 'canny-low', 50);
  await feld(h, 'canny-high', 150);
  await h.wait(200);
  let einstellungen = await h.ev(() => {
    const e = window.__previs.store.useStore.getState().doc.exportSettings;
    return { lines: e.lines, canny: e.canny, passes: e.passes };
  });
  check(
    'Die Einstellungen im Dialog wirken auf das Projekt (Darstellung, innere Konturen, Schwellen)',
    einstellungen.lines.invert === true && einstellungen.lines.innerContours === false && einstellungen.canny.low === 50 && einstellungen.canny.high === 150 && einstellungen.passes.contour && einstellungen.passes.lineart && einstellungen.passes.canny,
    JSON.stringify(einstellungen.lines) + ' ' + JSON.stringify(einstellungen.canny),
  );
  check('Die Darstellung gilt für beide Linienbilder: auch die Lineart-Karte zeigt „Schwarz auf Weiß“', (await h.tid('pass-card-lineart').locator('button[aria-pressed="true"], button.is-active', { hasText: 'Schwarz auf Weiß' }).count()) === 1);

  // Einzelbild über den echten Download: nur Konturen, aktueller Frame
  for (const pass of ['rgb', 'depth', 'pose', 'lineart', 'canny']) if (await h.tid(`pass-${pass}`).isChecked()) await schalter(`pass-${pass}`).click();
  await page.locator('[data-testid="export-dialog"] button', { hasText: 'Aktueller Frame' }).click();
  await h.wait(300);
  const knopf = await text('export-start');
  const download = page.waitForEvent('download', { timeout: 120000 });
  await h.tid('export-start').click();
  const datei = await download;
  const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-download-'));
  let geladen;
  try {
    const pfad = path.join(ablage, datei.suggestedFilename());
    await datei.saveAs(pfad);
    geladen = fs.readFileSync(pfad);
  } finally {
    fs.rmSync(ablage, { recursive: true, force: true });
  }
  await page.waitForSelector('[data-testid="export-result"]', { timeout: 60000 });
  const kopf = H.pngKopf(geladen);
  const erwartet = await exportiere({});
  check(
    'Ein einzelnes Konturbild wird über den Dialog als PNG-Datei gespeichert – dunkle Linien auf weißem Grund',
    /_contour_frame_000001\.png$/.test(datei.suggestedFilename()) && kopf.width === W && kopf.height === HH && kopf.colorType === 0 && gleich(geladen, erwartet.datei('contour')) && grau(geladen)[0] === 255,
    `${datei.suggestedFilename()}, Knopf „${knopf}“`,
  );
  await page.keyboard.press('Escape');
  await h.wait(200);
  if ((await zustand(h)).dialog) await h.ev(() => window.__previs.store.setDialog(null));

  // --- Speichern und Öffnen ------------------------------------------------------------------------
  const vorher = await h.ev(() => {
    const e = window.__previs.store.useStore.getState().doc.exportSettings;
    return JSON.stringify({ lines: e.lines, canny: e.canny, passes: e.passes });
  });
  await speichernUndOeffnen(page, h, 'linien.previs');
  const nachher = await h.ev(() => {
    const e = window.__previs.store.useStore.getState().doc.exportSettings;
    return JSON.stringify({ lines: e.lines, canny: e.canny, passes: e.passes });
  });
  check('Speichern und Öffnen erhält die Einstellungen der Linienbilder', vorher === nachher && JSON.parse(nachher).passes.contour === true && JSON.parse(nachher).lines.invert === true, nachher);
}

// ---------------------------------------------------------------------------------------------
// 7. Direkte Übertragung an ComfyUI (Custom-Node-Paket „Previs Bridge“)
// ---------------------------------------------------------------------------------------------

/** Python für das Custom-Node-Paket: mit numpy, Pillow und aiohttp, wie ComfyUI sie mitbringt. */
function pythonFuerBridge() {
  const probe = 'import numpy, PIL, aiohttp\ntry:\n    import torch\n    print("torch", torch.__version__)\nexcept Exception:\n    print("ohne")';
  for (const programm of [process.env.PREVIS_BRIDGE_PYTHON, process.env.PREVIS_PYTHON, 'python3', 'python'].filter(Boolean)) {
    const r = spawnSync(programm, ['-c', probe], { encoding: 'utf8' });
    if (r.status === 0) return { programm, torch: r.stdout.trim().startsWith('torch') ? r.stdout.trim().slice(6) : null };
  }
  return null;
}

/**
 * Startet den Ersatz-Wirt comfyui/tests/mini_comfy.py: Er lädt das Paket so, wie ComfyUI es lädt,
 * öffnet den Bridge-Server und einen zweiten Port, der sich wie der von ComfyUI verhält (eigene
 * Herkunftsprüfung bzw. --enable-cors-header), und führt Workflows mit der Bridge-Node aus.
 */
function starteWirt(python, optionen = {}) {
  const eingang = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-bridge-'));
  const args = [path.join(H.ROOT, 'comfyui', 'tests', 'mini_comfy.py'), 'serve', '--package', path.join(H.ROOT, 'comfyui', 'previs_bridge'), '--input', eingang];
  if (optionen.cors) args.push('--cors', optionen.cors);
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of Object.keys(env)) if (name.startsWith('PREVIS_BRIDGE_')) delete env[name];
  Object.assign(env, optionen.env ?? {});
  const kind = spawn(python.programm, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let beendet = false;
  const ende = new Promise((resolve) =>
    kind.once('exit', () => {
      beendet = true;
      resolve();
    }),
  );
  const stop = async () => {
    if (!beendet) {
      kind.stdin.end();
      const zeit = setTimeout(() => kind.kill(), 8000);
      await ende;
      clearTimeout(zeit);
    }
    fs.rmSync(eingang, { recursive: true, force: true });
  };
  return new Promise((resolve, reject) => {
    let aus = '';
    let fehler = '';
    const letzte = () => fehler.trim().split('\n').pop() ?? '';
    const zeit = setTimeout(() => {
      kind.kill();
      reject(new Error('Der Ersatz-Wirt für ComfyUI ist nicht gestartet. ' + letzte()));
    }, 180000);
    kind.stderr.on('data', (d) => {
      fehler += d;
    });
    kind.stdout.on('data', (d) => {
      aus += d;
      const umbruch = aus.indexOf('\n');
      if (umbruch < 0) return;
      clearTimeout(zeit);
      try {
        resolve({ info: JSON.parse(aus.slice(0, umbruch)), eingang, stop });
      } catch {
        reject(new Error('Unerwartete Ausgabe des Ersatz-Wirts: ' + aus.slice(0, 200)));
      }
    });
    kind.once('exit', (code) => {
      clearTimeout(zeit);
      reject(new Error(`Der Ersatz-Wirt für ComfyUI hat sich beendet (${code}). ${letzte()}`));
    });
  });
}

/** Ausgänge der Node „Previs Bridge“ in ihrer Reihenfolge. */
const BRIDGE_AUSGAENGE = ['rgb', 'depth', 'pose', 'mask', 'normal', 'object_id', 'contour', 'lineart', 'canny', 'fps', 'frame_count', 'width', 'height', 'info'];

/** Workflow im API-Format von ComfyUI: die Bridge-Node und ein Abnehmer für die genannten Ausgänge. */
function bridgeWorkflow(kanal, ausgaenge, eingaben = {}) {
  const abnehmer = {};
  ausgaenge.forEach((name, i) => {
    abnehmer['wert' + (i + 1)] = ['1', BRIDGE_AUSGAENGE.indexOf(name)];
  });
  return { 1: { class_type: 'PrevisBridge', inputs: { kanal, stand: 'aktuell', maske: '', kamera: '', ...eingaben } }, 2: { class_type: 'MiniSink', inputs: abnehmer } };
}

async function wirtAnfrage(wirt, pfad, daten) {
  const antwort = await fetch(wirt.info.comfy + pfad, daten === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(daten) });
  return antwort.json();
}

/** Führt einen Workflow mit der Bridge-Node im Ersatz-Wirt aus und liefert die abgenommenen Ausgänge nach Namen. */
async function fuehreAus(wirt, ausgaenge, workflow) {
  const antwort = await wirtAnfrage(wirt, '/mini/prompt', { prompt: workflow });
  if (!antwort.ok) return { fehler: antwort.error.message, ausgefuehrt: [], werte: {} };
  const abgenommen = antwort.results['2'] ?? {};
  return { fehler: null, ausgefuehrt: antwort.executed, werte: Object.fromEntries(ausgaenge.map((name, i) => [name, abgenommen['wert' + (i + 1)]])) };
}

const sha256 = (daten) => crypto.createHash('sha256').update(daten).digest('hex');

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

/** Ein Port auf diesem Rechner, an dem gerade nichts lauscht. */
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

async function bridge(page, h, check) {
  const schalter = (id) => page.locator('label.toggle', { has: page.locator(`[data-testid="${id}"]`) });
  const text = async (id) => (await h.tid(id).innerText()).replace(/\s+/g, ' ').trim();
  const ALLE = ['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId', 'contour', 'lineart', 'canny'];
  const NUR = (...an) => Object.fromEntries(ALLE.map((pass) => [pass, an.includes(pass)]));
  const bildName = (ordner, frame) => `${ordner}/frame_${String(frame).padStart(6, '0')}.png`;
  /** Meldungen des Browsers über erwartete Fehlversuche (kein Server, abgelehnte Anfrage) sind keine Fehler der Anwendung. */
  const erwarteteNetzfehler = () => {
    for (let i = h.konsole.length - 1; i >= 0; i--) if (/Failed to load resource|net::ERR_|CORS policy|Access to fetch/.test(h.konsole[i])) h.konsole.splice(i, 1);
  };
  const verbindung = async (zustand, timeout = 30000) => {
    await page.waitForSelector(`[data-testid="bridge-status"][data-state="${zustand}"]`, { timeout });
    return { text: await text('bridge-status'), code: await h.tid('bridge-status').getAttribute('data-code') };
  };
  const sende = async (timeout = 240000) => {
    await h.ev(() => window.__previs.exportFlow.resetExportState());
    await h.wait(150);
    await h.tid('export-start').click();
    await page.waitForSelector('[data-testid="export-result"]', { timeout });
    const e = h.tid('export-result');
    return { status: await e.getAttribute('data-status'), art: await e.getAttribute('data-kind'), stand: await e.getAttribute('data-revision'), text: await text('export-result') };
  };
  const stelleEin = (patch) =>
    h.ev((p) => {
      const merge = (ziel, quelle) => {
        for (const k of Object.keys(quelle)) {
          const v = quelle[k];
          if (v && typeof v === 'object' && !Array.isArray(v)) merge(ziel[k], v);
          else ziel[k] = v;
        }
      };
      window.__previs.exportFlow.updateExportSettings((s) => merge(s, p));
    }, patch);

  // --- Szene: eine Figur, daneben ein Würfel, der in sechs Bildern durchs Bild fährt ---------------
  await neuesProjekt(h);
  await h.ev(() => {
    window.__previs.bridge.updateBridgeSettings({ address: 'http://127.0.0.1:8189', channel: 'standard', token: '', run: false });
    window.__previs.store.commit('Auflösung', (d) => {
      d.output.aspect = '16:9';
      d.output.width = 640;
      d.output.height = 360;
    });
    window.__previs.store.setTimelineSettings({ duration: 0.25 });
    window.__previs.store.renameProject('Bridge Probe');
  });
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  await feld(h, 'pos-0', 0.7);
  await feld(h, 'pos-2', 0);
  const figur = (await zustand(h)).auswahl[0];
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.wait(300);
  await setzeFrame(h, 0);
  await feld(h, 'pos-0', -2.2);
  await feld(h, 'pos-2', 0);
  await h.tid('key-position').click();
  await setzeFrame(h, 5);
  await feld(h, 'pos-0', -0.7);
  await h.tid('key-position').click();
  await setzeFrame(h, 2);
  await h.ev(() => window.__previs.store.clearSelection());
  await stelleEin({ passes: NUR('rgb', 'depth', 'pose', 'mask', 'contour'), range: { mode: 'all' }, depth: { bitDepth: 16 }, target: 'zip' });

  // --- Menü und Dialog ----------------------------------------------------------------------------
  await h.tid('menu-project').click();
  await h.wait(150);
  const eintrag = h.tid('menu-comfyui');
  check('Projektmenü: „An ComfyUI senden …“ ist ein benutzbarer Eintrag ohne die Marke „ausstehend“', (await eintrag.count()) === 1 && (await eintrag.isEnabled()) && (await eintrag.locator('.badge-pending').count()) === 0, (await eintrag.innerText()).trim());
  await eintrag.click();
  await page.waitForSelector('[data-testid="export-dialog"]');
  check(
    'Der Eintrag öffnet den Exportdialog mit dem Ziel „ComfyUI“ und der Schaltfläche „An ComfyUI senden“',
    (await h.tid('export-target-comfyui').getAttribute('aria-checked')) === 'true' && (await text('export-start')) === 'An ComfyUI senden' && (await h.tid('bridge-target').count()) === 1,
    await text('export-start'),
  );
  check(
    'Vorgaben der Verbindung: Adresse http://127.0.0.1:8189, Kanal „standard“, kein Schlüssel, kein automatischer Start',
    (await h.tid('bridge-address').inputValue()) === 'http://127.0.0.1:8189' && (await h.tid('bridge-channel').inputValue()) === 'standard' && (await h.tid('bridge-token').inputValue()) === '' && !(await h.tid('bridge-run').isChecked()),
  );
  check('Der Zugangsschlüssel wird verdeckt eingegeben', (await h.tid('bridge-token').getAttribute('type')) === 'password');
  const inhalt = await text('export-files');
  const fuss = await text('export-summary');
  check(
    'Der Dialog kündigt die Übertragung an: fünf Bildordner mit je sechs Bildern, Pose-JSON und Metadaten – direkt an ComfyUI',
    ['rgb/', 'depth/', 'pose/', 'mask_figuren/', 'contour/', 'pose_keypoints/', 'metadata.json'].every((t) => inhalt.includes(t)) && /rgb\/ 6 × PNG/.test(inhalt) && fuss.includes('direkt an ComfyUI') && fuss.includes('38 Dateien'),
    fuss,
  );

  // --- Kein Server: verständliche Meldung ---------------------------------------------------------
  const zu = await freierPort();
  await feld(h, 'bridge-address', `http://127.0.0.1:${zu}`);
  let v = await verbindung('error');
  check('Kein Server unter der Adresse: Der Status sagt das und nennt, was zu prüfen ist', v.code === 'nicht_erreichbar' && v.text.includes('antwortet kein Server') && v.text.includes('Previs Bridge') && v.text.includes('http://127.0.0.1:8189'), v.text.slice(0, 200));
  let e = await sende(60000);
  check('Senden ohne erreichbaren Server: „Übertragung nicht möglich“ mit derselben Meldung, es wird nichts gerendert', e.status === 'error' && e.text.includes('Übertragung nicht möglich') && e.text.includes('antwortet kein Server'), e.text.slice(0, 160));
  await feld(h, 'bridge-address', 'ftp://127.0.0.1');
  v = await verbindung('error');
  check('Eine unbrauchbare Adresse wird als solche gemeldet', v.code === 'adresse' && v.text.includes('http://'), v.text.slice(0, 160));
  erwarteteNetzfehler();

  const python = pythonFuerBridge();
  if (!python) {
    h.log('Kein Python mit numpy, Pillow und aiohttp gefunden (PREVIS_BRIDGE_PYTHON) – die Übertragung an den Bridge-Server und die Prüfung der Node entfallen. Das Paket selbst prüft: python -m unittest discover -s comfyui/tests');
    await page.keyboard.press('Escape');
    return;
  }
  h.log(`Ersatz-Wirt für ComfyUI: ${python.programm}${python.torch ? ` mit PyTorch ${python.torch}` : ' ohne PyTorch (die Node liefert dann Zahlenfelder statt Tensoren)'}`);

  const wirt = await starteWirt(python);
  let wirtMitSchluessel = null;
  try {
    check(
      'Der Ersatz-Wirt lädt das Paket wie ComfyUI: Bridge-Server und Anbindung stehen',
      /^http:\/\/127\.0\.0\.1:\d+$/.test(wirt.info.bridge ?? '') && wirt.info.hooks && wirt.info.hooks.routes === true && wirt.info.hooks.pinning === true,
      `${wirt.info.bridge} · ${JSON.stringify(wirt.info.hooks)}`,
    );

    // --- Verbindung -------------------------------------------------------------------------------
    await feld(h, 'bridge-address', wirt.info.bridge.replace('http://', ''));
    v = await verbindung('ok');
    check('Adresse ohne „http://“ genügt: Der Status meldet „Verbunden“ samt Version des Pakets', v.text.includes('Verbunden') && /Previs Bridge \d+\.\d+\.\d+/.test(v.text) && v.text.includes('in ComfyUI'), v.text.slice(0, 160));
    check('Ein leerer Kanal wird als solcher gemeldet', v.text.includes('Im Kanal „standard“ liegt noch kein Stand'), v.text.slice(0, 200));
    await feld(h, 'bridge-channel', 'Szene Ä 1');
    await h.wait(400);
    v = await verbindung('ok');
    check('Kanalnamen werden in die gemeinsame Schreibweise gebracht („Szene Ä 1“ → szene_ae_1)', v.text.includes('Im Kanal „szene_ae_1“') && (await text('bridge-target')).includes('szene_ae_1'), v.text.slice(0, 200));

    // --- Erste Übertragung --------------------------------------------------------------------------
    const dokVorher = JSON.stringify(await A(page, 'dokument'));
    e = await sende();
    check('Senden: „Übertragung abgeschlossen“ – Kanal szene_ae_1, Stand 000001', e.status === 'done' && e.art === 'comfyui' && e.stand === '000001' && e.text.includes('Kanal „szene_ae_1“ · Stand 000001') && e.text.includes(wirt.info.bridge), e.text.slice(0, 220));
    check('Das Ergebnis nennt Bildzahl, Größe und Bildrate für den Workflow', e.text.includes('6 Bilder je Ausgang') && e.text.includes('640 × 360') && e.text.includes('24 Bilder/s'), e.text.slice(0, 320));
    check('Das Senden verändert das Projekt nicht', JSON.stringify(await A(page, 'dokument')) === dokVorher);
    v = await verbindung('ok');
    check('Der Status zeigt danach den neuen Stand des Kanals', (await h.tid('bridge-channel-state').getAttribute('data-revision')) === '000001' && v.text.includes('Stand 000001') && v.text.includes('6 Frames (0–5)') && v.text.includes('640 × 360') && v.text.includes('Bridge Probe'), v.text.slice(0, 260));

    // Ablage: derselbe Aufbau wie ein Ordner-Export, vollständig, nichts Halbes
    const standOrdner = (kanal, stand) => path.join(wirt.info.ablage, kanal, stand);
    const liste = (ordner) => (fs.existsSync(ordner) ? fs.readdirSync(ordner).sort() : []);
    const ordner1 = standOrdner('szene_ae_1', '000001');
    const bilder = ['rgb', 'depth', 'pose', 'mask_figuren', 'contour'];
    check(
      'Im Eingabeordner von ComfyUI liegt der Stand vollständig: je Durchlauf sechs Bilder, dazu Pose-JSON, Metadaten und Manifest',
      bilder.every((o) => liste(path.join(ordner1, o)).join() === [0, 1, 2, 3, 4, 5].map((f) => `frame_00000${f}.png`).join()) && liste(path.join(ordner1, 'pose_keypoints')).length === 6 && ['LIESMICH.txt', 'manifest.json', 'metadata.json'].every((n) => liste(ordner1).includes(n)),
      liste(ordner1).join(', '),
    );
    check('Es bleibt keine angefangene Übertragung liegen', liste(path.join(wirt.info.ablage, '.staging')).length === 0);
    const manifest = JSON.parse(fs.readFileSync(path.join(ordner1, 'manifest.json'), 'utf8'));
    check(
      'Das Manifest nennt Frames in ihrer Reihenfolge, Bildrate, Größe, Kamera und die Durchläufe (Depth mit 16 Bit, Maske mit Ebenennamen)',
      manifest.frames.join() === '0,1,2,3,4,5' && manifest.fps === 24 && manifest.width === 640 && manifest.height === 360 && manifest.project === 'Bridge Probe' && manifest.views.length === 1 && manifest.views[0].camera.name.length > 0 &&
        manifest.views[0].passes.map((p) => p.id).join() === 'rgb,depth,pose,mask,contour' && manifest.views[0].passes[1].bitDepth === 16 && manifest.views[0].passes[3].layer === 'Figuren' && manifest.views[0].passes[3].folder === 'mask_figuren',
      JSON.stringify(manifest.views[0].passes),
    );
    // Dieselben Bilder wie ein gewöhnlicher Export desselben Projekts
    const vergleich = await h.exportiere({ target: 'zip' });
    const abweichend = [];
    for (const name of Object.keys(vergleich.files)) {
      if (name === 'metadata.json') continue;
      const datei = path.join(ordner1, ...name.split('/'));
      if (!fs.existsSync(datei) || !fs.readFileSync(datei).equals(H.puffer(vergleich.files[name]))) abweichend.push(name);
    }
    check('Übertragen wurden Byte für Byte dieselben Dateien, die ein Export als ZIP oder Ordner schreibt', abweichend.length === 0 && Object.keys(vergleich.files).length === 38, abweichend.slice(0, 4).join(', ') || `${Object.keys(vergleich.files).length} Dateien verglichen`);

    // --- Die Node in ComfyUI ------------------------------------------------------------------------
    const lies = (ordner, datei) => fs.readFileSync(path.join(ordner, ...datei.split('/')));
    const erwartet = (ordner, unterordner, summe) => [0, 1, 2, 3, 4, 5].map((f) => summe(lies(ordner, bildName(unterordner, f))));
    const alleAusgaenge = ['rgb', 'depth', 'pose', 'mask', 'contour', 'fps', 'frame_count', 'width', 'height', 'info'];
    let lauf = await fuehreAus(wirt, alleAusgaenge, bridgeWorkflow('Szene Ä 1', alleAusgaenge));
    let w = lauf.werte;
    check('Die Node „Previs Bridge“ läuft im Workflow und findet den Kanal unter dem eingegebenen Namen', lauf.fehler === null && lauf.ausgefuehrt.includes('1'), lauf.fehler ?? lauf.ausgefuehrt.join(','));
    if (lauf.fehler === null) {
      check('RGB als IMAGE: sechs Bilder 640 × 360 mit drei Kanälen, Werte 0 bis 1', w.rgb.shape.join() === '6,360,640,3' && /float32/.test(w.rgb.dtype) && w.rgb.min >= 0 && w.rgb.max <= 1, `${w.rgb.shape.join('×')} ${w.rgb.dtype}`);
      const rgbSoll = erwartet(ordner1, 'rgb', farbSumme);
      check('RGB: jedes Bild entspricht Bildpunkt für Bildpunkt der übertragenen Datei – in der Reihenfolge der Frames', w.rgb.sha8.join() === rgbSoll.join() && new Set(rgbSoll).size === 6, `${new Set(rgbSoll).size} verschiedene Bilder`);
      check('Depth als IMAGE: die 16-Bit-Werte kommen unverkürzt an', w.depth.shape.join() === '6,360,640,3' && w.depth.sha16.join() === erwartet(ordner1, 'depth', grau16Summe).join() && H.pngKopf(lies(ordner1, bildName('depth', 0))).bitDepth === 16);
      check('Pose als IMAGE: stimmt mit den übertragenen Dateien überein', w.pose.shape.join() === '6,360,640,3' && w.pose.sha8.join() === erwartet(ordner1, 'pose', farbSumme).join());
      check('Maske als MASK: sechs Bilder 640 × 360 ohne Farbkanal, gleich den übertragenen Dateien', w.mask.shape.join() === '6,360,640' && w.mask.sha8.join() === erwartet(ordner1, 'mask_figuren', grauSumme).join() && w.mask.max === 1 && w.mask.min === 0, w.mask.shape.join('×'));
      check('Konturen als IMAGE: Graustufen auf drei Kanälen', w.contour.shape.join() === '6,360,640,3' && w.contour.sha8.join() === erwartet(ordner1, 'contour', farbSumme).join());
      check('Bildrate, Bildzahl und Größe stehen als eigene Ausgänge bereit', w.fps === 24 && w.frame_count === 6 && w.width === 640 && w.height === 360, `${w.fps} fps, ${w.frame_count} Bilder, ${w.width} × ${w.height}`);
      check('Der Ausgang „info“ beschreibt den Stand', ['Bridge Probe', 'szene_ae_1', '000001', '6 Frames'].every((t) => String(w.info).includes(t)), String(w.info));
    }
    lauf = await fuehreAus(wirt, ['normal'], bridgeWorkflow('Szene Ä 1', ['normal']));
    check('Ein verbundener Ausgang ohne übertragenen Durchlauf ergibt eine verständliche Fehlermeldung der Node', lauf.fehler !== null && lauf.fehler.includes('Normalen') && lauf.fehler.includes('szene_ae_1'), lauf.fehler ?? 'kein Fehler');
    lauf = await fuehreAus(wirt, ['rgb'], bridgeWorkflow('gibt es nicht', ['rgb']));
    check('Ein Kanal ohne Stand ergibt eine verständliche Fehlermeldung der Node', lauf.fehler !== null && lauf.fehler.includes('gibt_es_nicht'), lauf.fehler ?? 'kein Fehler');
    let ereignisse = (await wirtAnfrage(wirt, '/mini/events')).events;
    const gemeldet = ereignisse.filter((x) => x.event === 'previs_bridge.stand');
    check('ComfyUI erfährt vom neuen Stand (Meldung an die Oberfläche), ohne dass ein Workflow gestartet wird', gemeldet.length === 1 && gemeldet[0].data.revision === '000001' && gemeldet[0].data.name === 'szene_ae_1' && gemeldet[0].data.run === false, JSON.stringify(gemeldet.map((x) => [x.data.revision, x.data.run])));

    // --- Gezielt aktualisieren; ein Lauf behält seinen Stand -------------------------------------------
    const eingereiht = await wirtAnfrage(wirt, '/mini/queue', { prompt: bridgeWorkflow('Szene Ä 1', ['rgb', 'mask']) });
    check('Beim Einreihen eines Workflows wird der Stand festgeschrieben', eingereiht.ok && eingereiht.prompt['1'].inputs.stand === '000001|rgb,mask', eingereiht.prompt?.['1']?.inputs?.stand);
    await page.keyboard.press('Escape');
    await h.wait(250);
    // Die Figur hat keine Keyframes: Ihr neuer Platz gilt für jedes Bild der Sequenz.
    await zeile(page, figur).click();
    await h.wait(200);
    await feld(h, 'pos-0', 1.5);
    await h.ev(() => window.__previs.store.clearSelection());
    await h.tid('open-export').click();
    await page.waitForSelector('[data-testid="export-dialog"]');
    check('Verbindung und Ziel bleiben über das Schließen des Dialogs erhalten', (await h.tid('export-target-comfyui').getAttribute('aria-checked')) === 'true' && (await h.tid('bridge-channel').inputValue()) === 'Szene Ä 1' && (await h.tid('bridge-address').inputValue()) === wirt.info.bridge.replace('http://', ''));
    e = await sende();
    check('Nach einer Änderung der Szene ergibt erneutes Senden den Stand 000002', e.status === 'done' && e.stand === '000002', e.text.slice(0, 140));
    const ordner2 = standOrdner('szene_ae_1', '000002');
    const rgb1 = erwartet(ordner1, 'rgb', farbSumme);
    const rgb2 = erwartet(ordner2, 'rgb', farbSumme);
    lauf = await fuehreAus(wirt, ['rgb', 'mask'], eingereiht.prompt);
    check('Der zuvor eingereihte Workflow erhält weiter Stand 000001 – vollständig und unverändert', lauf.fehler === null && lauf.werte.rgb.sha8.join() === rgb1.join() && lauf.werte.mask.sha8.join() === erwartet(ordner1, 'mask_figuren', grauSumme).join(), lauf.fehler ?? '');
    const frisch = bridgeWorkflow('Szene Ä 1', ['rgb', 'frame_count', 'info']);
    lauf = await fuehreAus(wirt, ['rgb', 'frame_count', 'info'], frisch);
    check('Ein neu gestarteter Workflow erhält Stand 000002 mit den geänderten Bildern', lauf.fehler === null && lauf.ausgefuehrt.includes('1') && lauf.werte.rgb.sha8.join() === rgb2.join() && rgb2.every((s, i) => s !== rgb1[i]) && String(lauf.werte.info).includes('000002'), lauf.fehler ?? String(lauf.werte.info));
    lauf = await fuehreAus(wirt, ['rgb', 'frame_count', 'info'], frisch);
    check('Ohne neuen Stand rechnet ComfyUI die Node nicht erneut (das Ergebnis bleibt zwischengespeichert)', lauf.fehler === null && lauf.ausgefuehrt.length === 0 && lauf.werte.rgb.sha8.join() === rgb2.join(), `ausgeführt: ${lauf.ausgefuehrt.join(',') || 'nichts'}`);

    // --- Einzelbild; automatischer Start ------------------------------------------------------------
    await stelleEin({ passes: NUR('rgb'), range: { mode: 'current' } });
    await h.wait(300);
    check('Auch ein einzelnes Bild geht an ComfyUI (statt als PNG-Download gespeichert zu werden)', (await text('export-start')) === 'An ComfyUI senden' && (await text('export-summary')).includes('direkt an ComfyUI'), await text('export-summary'));
    await schalter('bridge-run').click();
    await h.wait(300);
    e = await sende();
    check('Einzelbild mit „Workflow ausführen“: Stand 000003; der Dialog sagt, dass kein ComfyUI-Fenster geöffnet ist', e.status === 'done' && e.stand === '000003' && e.text.includes('kein ComfyUI-Fenster geöffnet'), e.text.slice(0, 400));
    lauf = await fuehreAus(wirt, ['rgb', 'frame_count', 'fps'], bridgeWorkflow('szene_ae_1', ['rgb', 'frame_count', 'fps']));
    const ordner3 = standOrdner('szene_ae_1', '000003');
    check('Die Node liefert das Einzelbild als Folge mit einem Bild (Frame 2)', lauf.fehler === null && lauf.werte.rgb.shape.join() === '1,360,640,3' && lauf.werte.frame_count === 1 && lauf.werte.rgb.sha8[0] === farbSumme(lies(ordner3, bildName('rgb', 2))) && liste(path.join(ordner3, 'rgb')).join() === 'frame_000002.png', lauf.fehler ?? lauf.werte.rgb.shape.join('×'));
    ereignisse = (await wirtAnfrage(wirt, '/mini/events')).events.filter((x) => x.event === 'previs_bridge.stand');
    check('Der Wunsch, den Workflow zu starten, erreicht ComfyUI mit dem neuen Stand', ereignisse.length === 3 && ereignisse[2].data.revision === '000003' && ereignisse[2].data.run === true && ereignisse[1].data.run === false);
    await schalter('bridge-run').click();

    // --- Abbrechen ----------------------------------------------------------------------------------
    await h.ev(() => window.__previs.store.setTimelineSettings({ duration: 4 }));
    await stelleEin({ passes: NUR('rgb', 'depth', 'pose'), range: { mode: 'all' } });
    await h.wait(300);
    await h.ev(() => window.__previs.exportFlow.resetExportState());
    await h.tid('export-start').click();
    await page.waitForFunction(() => /\d+ von 96 Frames fertig/.test(document.querySelector('[data-testid="export-progress"]')?.textContent ?? '') && !/ 0 von 96/.test(document.querySelector('[data-testid="export-progress"]')?.textContent ?? ''), null, { timeout: 120000 });
    await h.tid('export-cancel').click();
    await page.waitForSelector('[data-testid="export-result"]', { timeout: 60000 });
    const abbruch = await text('export-result');
    await h.wait(800);
    const statusNachAbbruch = await (await fetch(wirt.info.bridge + '/previs_bridge/v1/status')).json();
    check(
      'Abbrechen während der Übertragung: Die angefangene Übertragung wird verworfen, ComfyUI behält Stand 000003',
      (await h.tid('export-result').getAttribute('data-status')) === 'cancelled' && abbruch.includes('Übertragung abgebrochen') && abbruch.includes('bisherigen Stand') && statusNachAbbruch.uploads === 0 && statusNachAbbruch.channels[0].revision === '000003' &&
        liste(path.join(wirt.info.ablage, '.staging')).length === 0,
      `${abbruch.slice(0, 120)} · offene Übertragungen: ${statusNachAbbruch.uploads}`,
    );
    await h.ev(() => window.__previs.store.setTimelineSettings({ duration: 0.25 }));

    // --- Projektdatei: Ziel ja, Verbindung nein -----------------------------------------------------
    await page.keyboard.press('Escape');
    await h.wait(200);
    const paket = await speichernUndOeffnen(page, h, 'bridge.previs');
    const nachOeffnen = await h.ev(() => ({ ziel: window.__previs.store.useStore.getState().doc.exportSettings.target, bridge: window.__previs.bridge.getBridgeSettings(), gespeichert: localStorage.getItem('previs-studio.bridge.v1') }));
    const paketDaten = await h.ev(async () => {
      const { blob } = await window.__previs.project.buildProjectPackage();
      const u8 = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(bin);
    });
    const { unzipSync } = require('fflate');
    const projektText = Object.values(unzipSync(new Uint8Array(Buffer.from(paketDaten, 'base64'))))
      .map((d) => Buffer.from(d).toString('utf8'))
      .join('\n');
    const adresse = wirt.info.bridge.replace('http://', '');
    check(
      'Speichern und Öffnen erhält das Ziel „ComfyUI“; Adresse und Kanal stehen im Browser, nicht in der Projektdatei',
      paket.dateien.length > 0 && nachOeffnen.ziel === 'comfyui' && /"target":\s*"comfyui"/.test(projektText) && nachOeffnen.bridge.channel === 'Szene Ä 1' && (nachOeffnen.gespeichert ?? '').includes(adresse) && !projektText.includes(adresse) && !projektText.includes('Szene Ä 1'),
      `Ziel ${nachOeffnen.ziel}`,
    );

    // --- Über den Port von ComfyUI ------------------------------------------------------------------
    await h.tid('open-export').click();
    await page.waitForSelector('[data-testid="export-dialog"]');
    await feld(h, 'bridge-address', wirt.info.comfy);
    v = await verbindung('error');
    check(
      'Adresse von ComfyUI selbst statt der des Bridge-Servers: Der Status erklärt, dass der Browser die Antwort nicht lesen darf, und nennt beide Auswege',
      v.code === 'gesperrt' && v.text.includes('--enable-cors-header') && v.text.includes('Startprotokoll'),
      v.text.slice(0, 220),
    );
    erwarteteNetzfehler();

    // --- Zugangsschlüssel; ComfyUI mit --enable-cors-header ------------------------------------------
    wirtMitSchluessel = await starteWirt(python, { cors: '*', env: { PREVIS_BRIDGE_TOKEN: 'geheim-123' } });
    await feld(h, 'bridge-channel', 'standard');
    await feld(h, 'bridge-address', wirtMitSchluessel.info.bridge);
    v = await verbindung('error');
    check('Bridge-Server mit Zugangsschlüssel, im Editor keiner eingetragen: Die Meldung sagt, wo er einzutragen ist', v.code === 'token' && v.text.includes('verlangt einen Zugangsschlüssel'), v.text.slice(0, 160));
    await feld(h, 'bridge-token', 'falsch');
    v = await verbindung('error');
    check('Falscher Zugangsschlüssel: eigene Meldung', v.code === 'token' && v.text.includes('stimmt nicht'), v.text.slice(0, 160));
    e = await sende(60000);
    check('Senden mit falschem Schlüssel scheitert vor dem Rendern mit derselben Meldung', e.status === 'error' && e.text.includes('stimmt nicht'), e.text.slice(0, 160));
    await feld(h, 'bridge-token', 'geheim-123');
    v = await verbindung('ok');
    check('Mit dem richtigen Schlüssel steht die Verbindung', v.text.includes('Verbunden'), v.text.slice(0, 120));
    await stelleEin({ passes: NUR('rgb', 'mask'), range: { mode: 'all' } });
    await h.wait(300);
    e = await sende();
    check('… und die Übertragung gelingt (auch mit Schlüssel: Stand 000001 im Kanal „standard“)', e.status === 'done' && e.stand === '000001' && e.text.includes('Kanal „standard“'), e.text.slice(0, 140));
    await feld(h, 'bridge-address', wirtMitSchluessel.info.comfy);
    v = await verbindung('ok');
    check('Über den Port von ComfyUI (mit --enable-cors-header gestartet) antwortet dasselbe Paket und zeigt denselben Stand', v.text.includes('Verbunden') && v.text.includes('Stand 000001'), v.text.slice(0, 200));
    e = await sende();
    const ordnerB = path.join(wirtMitSchluessel.info.ablage, 'standard', '000002');
    lauf = await fuehreAus(wirtMitSchluessel, ['rgb', 'mask', 'fps'], bridgeWorkflow('standard', ['rgb', 'mask', 'fps']));
    check(
      'Übertragung über den Port von ComfyUI: Stand 000002, die Node liefert RGB und Maske daraus',
      e.status === 'done' && e.stand === '000002' && lauf.fehler === null && lauf.werte.rgb.sha8.join() === [0, 1, 2, 3, 4, 5].map((f) => farbSumme(fs.readFileSync(path.join(ordnerB, 'rgb', `frame_00000${f}.png`)))).join() && lauf.werte.mask.shape.join() === '6,360,640' && lauf.werte.fps === 24,
      lauf.fehler ?? e.text.slice(0, 140),
    );
    await feld(h, 'bridge-token', '');
    v = await verbindung('ok');
    const ohne = await sende(60000);
    check(
      'Über den Port von ComfyUI ohne Schlüssel: Der Status bleibt lesbar und warnt, das Senden wird abgelehnt',
      v.text.includes('verlangt zum Senden einen Zugangsschlüssel') && ohne.status === 'error' && ohne.text.includes('Zugangsschlüssel'),
      ohne.text.slice(0, 160),
    );
    erwarteteNetzfehler();

    // --- Server fällt weg ---------------------------------------------------------------------------
    await feld(h, 'bridge-address', wirt.info.bridge);
    await feld(h, 'bridge-channel', 'Szene Ä 1');
    v = await verbindung('ok');
    await wirt.stop();
    await h.tid('bridge-check').click();
    v = await verbindung('error');
    check('Wird ComfyUI beendet, meldet „Verbindung prüfen“ das', v.code === 'nicht_erreichbar' && v.text.includes('antwortet kein Server'), v.text.slice(0, 140));
    erwarteteNetzfehler();
  } finally {
    await wirt.stop().catch(() => {});
    if (wirtMitSchluessel) await wirtMitSchluessel.stop().catch(() => {});
    erwarteteNetzfehler();
    await h.ev(() => {
      window.__previs.bridge.updateBridgeSettings({ address: 'http://127.0.0.1:8189', channel: 'standard', token: '', run: false });
      window.__previs.exportFlow.resetExportState();
    });
  }
}

// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Mehrere Kameras in einem Exportlauf
// ---------------------------------------------------------------------------------------------

async function kameras(page, h, check) {
  const schalter = (id) => page.locator('label.toggle', { has: page.locator(`[data-testid="${id}"]`) });
  const text = async (id) => (await h.tid(id).innerText()).replace(/\s+/g, ' ').trim();
  const ALLE = ['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId', 'contour', 'lineart', 'canny'];
  const NUR = (...an) => Object.fromEntries(ALLE.map((pass) => [pass, an.includes(pass)]));
  const FRAMES = [0, 1, 2, 3, 4, 5];
  const json = (daten) => JSON.parse(H.puffer(daten).toString('utf8'));
  const einstellungen = () => h.ev(() => JSON.parse(JSON.stringify(window.__previs.store.useStore.getState().doc.exportSettings)));
  const stelleEin = (patch) =>
    h.ev((p) => {
      const merge = (ziel, quelle) => {
        for (const k of Object.keys(quelle)) {
          const v = quelle[k];
          if (v && typeof v === 'object' && !Array.isArray(v)) merge(ziel[k], v);
          else ziel[k] = v;
        }
      };
      window.__previs.exportFlow.updateExportSettings((s) => merge(s, p));
    }, patch);
  /** Dateien eines Kameraordners ohne dessen Namen davor. */
  const ordnerInhalt = (dateien, ordner) => Object.fromEntries(Object.entries(dateien).filter(([name]) => name.startsWith(ordner + '/')).map(([name, daten]) => [name.slice(ordner.length + 1), daten]));
  const kameraListe = async () => (await A(page, 'knoten')).filter((n) => n.type === 'camera').map((n) => n.id);
  const stelleKamera = async (id, ort, ziel) => {
    await zeile(page, id).click();
    await h.wait(200);
    if (!(await h.tid('camera-use-target').isChecked())) await h.tid('camera-use-target').locator('xpath=..').click();
    for (const achse of [0, 1, 2]) await feld(h, 'pos-' + achse, ort[achse]);
    for (const achse of [0, 1, 2]) await feld(h, 'camera-target-' + achse, ziel[achse]);
  };

  // --- Szene: eine Figur, ein Würfel, der in sechs Bildern durchs Bild fährt, drei Kameras ---------
  await neuesProjekt(h);
  await h.ev(() => {
    window.__previs.bridge.updateBridgeSettings({ address: 'http://127.0.0.1:8189', channel: 'standard', token: '', run: false });
    window.__previs.store.commit('Auflösung', (d) => {
      d.output.aspect = '16:9';
      d.output.width = 640;
      d.output.height = 360;
    });
    window.__previs.store.setTimelineSettings({ duration: 0.25 });
    window.__previs.store.renameProject('Kameraprobe');
  });
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  await feld(h, 'pos-0', 0.7);
  await feld(h, 'pos-2', 0);
  const figur = (await zustand(h)).auswahl[0];
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.wait(300);
  const wuerfel = (await zustand(h)).auswahl[0];
  await setzeFrame(h, 0);
  await feld(h, 'pos-0', -2.2);
  await feld(h, 'pos-2', 0);
  await h.tid('key-position').click();
  await setzeFrame(h, 5);
  await feld(h, 'pos-0', -0.7);
  await h.tid('key-position').click();
  await setzeFrame(h, 0);

  const k1 = (await kameraListe())[0];
  await h.tid('library-tab-lights').click();
  await h.tid('add-camera').click();
  await h.wait(300);
  const k2 = (await kameraListe()).find((id) => id !== k1);
  await h.tid('add-camera').click();
  await h.wait(300);
  const k3 = (await kameraListe()).find((id) => id !== k1 && id !== k2);
  // „Seite“ fährt während der Sequenz; „Von oben“ steht fest.
  await stelleKamera(k2, [-5, 1.6, 3], [-0.5, 0.8, 0]);
  await h.tid('key-position').click();
  await setzeFrame(h, 5);
  await feld(h, 'pos-0', -3.6);
  await feld(h, 'pos-2', 4.4);
  await h.tid('key-position').click();
  await setzeFrame(h, 0);
  await stelleKamera(k3, [-0.5, 7, 0.6], [-0.5, 0, 0]);
  await h.ev(([a, b]) => {
    window.__previs.store.renameNode(a, 'Seite');
    window.__previs.store.renameNode(b, 'Von oben');
    window.__previs.store.clearSelection();
  }, [k2, k3]);
  await setzeFrame(h, 2);
  const start = await h.ev(() => {
    const s = window.__previs.store.useStore.getState();
    return { aktiv: s.doc.activeCameraId, offen: Object.keys(s.pending).length, frames: Math.round(s.doc.timeline.duration * s.doc.timeline.fps), modus: s.doc.exportSettings.multiCamera, gewaehlt: s.doc.exportSettings.cameraIds };
  });
  const namen = Object.fromEntries((await A(page, 'knoten')).map((n) => [n.id, n.name]));
  check(
    'Vorbereitung: drei Kameras – „Kamera 1“ als Ausgabekamera, „Seite“ mit Kamerafahrt, „Von oben“ – und eine Sequenz mit sechs Bildern',
    !!k2 && !!k3 && start.aktiv === k1 && start.offen === 0 && start.frames === 6 && namen[k2] === 'Seite' && namen[k3] === 'Von oben',
    [k1, k2, k3].map((id) => namen[id]).join(' · '),
  );
  check('Ein neues Projekt exportiert mit einer Kamera; angekreuzt ist noch nichts', start.modus === false && start.gewaehlt.length === 0);
  await stelleEin({ passes: NUR('rgb', 'depth', 'pose', 'mask', 'contour'), range: { mode: 'all' }, target: 'zip' });

  // --- Dialog: Umschalter und Ankreuzliste ---------------------------------------------------------
  await h.tid('open-export').click();
  await page.waitForSelector('[data-testid="export-dialog"]');
  const gruppe = page.locator('.export-group', { has: h.tid('export-camera-mode') });
  check(
    'Der Exportdialog bietet „Eine Kamera“ und „Mehrere Kameras“ – nichts davon trägt mehr die Marke „ausstehend“',
    (await h.tid('export-camera-mode-single').getAttribute('aria-checked')) === 'true' && (await h.tid('export-camera-mode-multi').isEnabled()) && (await gruppe.locator('.badge-pending').count()) === 0 && (await h.tid('export-camera').count()) === 1,
    (await h.tid('export-camera-mode').locator('button').allTextContents()).join(' · '),
  );
  const einzelInhalt = await text('export-files');
  const einzelFuss = await text('export-summary');
  await h.tid('export-camera-mode-multi').click();
  await h.wait(250);
  let wahl = await einstellungen();
  const zeilen = await h.tid('export-camera-pick').evaluateAll((els) => els.map((el) => el.getAttribute('data-camera')));
  check(
    'Nach dem Umschalten stehen alle Kameras der Szene zum Ankreuzen bereit – angekreuzt ist die bisherige Kamera des Exports',
    wahl.multiCamera === true && wahl.cameraIds.join() === k1 && zeilen.join() === [k1, k2, k3].join() && (await h.tid(`export-camera-pick-${k1}`).isChecked()) && !(await h.tid(`export-camera-pick-${k2}`).isChecked()) && (await h.tid('export-camera').count()) === 0,
    (await text('export-cameras')).slice(0, 120),
  );
  check(
    'Mit einer angekreuzten Kamera bleibt das Paket, wie es war: dieselben Dateien, kein Kameraordner',
    (await text('export-files')) === einzelInhalt && (await text('export-summary')) === einzelFuss && (await text('export-camera-note')).includes('ohne Kameraordner') && (await h.tid('export-preview-camera').count()) === 0,
    await text('export-camera-note'),
  );
  await schalter(`export-camera-pick-${k3}`).click();
  await schalter(`export-camera-pick-${k2}`).click();
  await h.wait(300);
  wahl = await einstellungen();
  let inhalt = await text('export-files');
  let fuss = await text('export-summary');
  // je Kamera: 5 Bildordner × 6 Bilder, 6 Pose-JSON, metadata.json, LIESMICH.txt – dazu die Übersicht
  const JE_KAMERA = 5 * 6 + 6 + 2;
  check(
    'Drei angekreuzte Kameras: Der Dialog kündigt je Kamera einen Ordner in der Reihenfolge des Szenenbaums an – unabhängig von der Reihenfolge des Ankreuzens',
    wahl.cameraIds.length === 3 && wahl.cameraIds.join() !== [k1, k2, k3].join() && inhalt.indexOf('kamera_1/') >= 0 && inhalt.indexOf('kamera_1/') < inhalt.indexOf('seite/') && inhalt.indexOf('seite/') < inhalt.indexOf('von_oben/') && inhalt.includes('in jedem Kameraordner:'),
    inhalt.slice(0, 150),
  );
  check(
    'Dateizahl und Fußzeile rechnen je Kamera und nennen die Übersicht des Pakets dazu',
    fuss.includes(`${3 * JE_KAMERA + 2} Dateien`) && fuss.includes('3 Kameras × 5 Bildordner × 6 Frames') && inhalt.includes(`Kamera „Seite“ · ${JE_KAMERA} Dateien`) && inhalt.includes('Übersicht: Kameras, Ordner und gemeinsame Angaben') && (await text('scope-note')).includes('je Durchlauf und Kamera'),
    fuss,
  );
  check('Der Hinweis nennt, was „Mehrere Kameras“ bedeutet: je Kamera ein Ordner, je Frame derselbe Szenenzustand', (await text('export-camera-note')).includes('Jede der 3 Kameras') && (await text('export-camera-note')).includes('demselben Szenenzustand'), await text('export-camera-note'));
  const ordnerCodes = await h.tid('export-cameras').locator('code').allTextContents();
  check('Neben jeder angekreuzten Kamera steht ihr Ordner im Paket', ordnerCodes.join() === 'kamera_1/,seite/,von_oben/', ordnerCodes.join(' '));

  // --- Vorschau: eine Kamera zur Zeit ---------------------------------------------------------------
  const vorschau = h.tid('export-preview').locator('img');
  const ladeVorschau = async () => {
    await page.waitForFunction(() => !document.querySelector('[data-testid="export-preview"]').classList.contains('is-busy') && !!document.querySelector('[data-testid="export-preview"] img'), null, { timeout: 30000 });
    await h.wait(400);
    await page.waitForFunction(() => !document.querySelector('[data-testid="export-preview"]').classList.contains('is-busy'), null, { timeout: 30000 });
    const src = await vorschau.getAttribute('src');
    const b64 = await h.ev(async (url) => {
      const u8 = new Uint8Array(await (await fetch(url)).arrayBuffer());
      let bin = '';
      for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(bin);
    }, src);
    return { src, bild: H.lesePng(b64) };
  };
  const vergleichsbild = async (kamera) => {
    const r = await h.exportiere({ multiCamera: false, cameraId: kamera, passes: NUR('rgb'), range: { mode: 'current' }, video: { enabled: false } }, { width: 448, height: 252 });
    return H.lesePng(r.files[Object.keys(r.files).find((n) => n.startsWith('rgb/'))]);
  };
  const gleich = (a, b) => a.width === b.width && a.height === b.height && Buffer.compare(Buffer.from(a.data.buffer, a.data.byteOffset, a.data.length), Buffer.from(b.data.buffer, b.data.byteOffset, b.data.length)) === 0;
  const optionen = await h.tid('export-preview-camera').locator('option').allTextContents();
  let v = await ladeVorschau();
  check(
    'Die Vorschau zeigt eine Kamera – zunächst die erste – und bietet die angekreuzten zur Wahl',
    optionen.join() === 'Kamera 1,Seite,Von oben' && (await h.tid('export-preview-camera').inputValue()) === k1 && (await text('export-preview-info')).startsWith('Kamera 1') && gleich(v.bild, await vergleichsbild(k1)),
    `${optionen.join(' · ')} – ${await text('export-preview-info')}`,
  );
  await h.tid('export-preview-camera').selectOption(k3);
  await page.waitForFunction((alt) => document.querySelector('[data-testid="export-preview"] img')?.getAttribute('src') !== alt, v.src, { timeout: 30000 });
  const v3 = await ladeVorschau();
  check(
    'Nach der Wahl von „Von oben“ zeigt die Vorschau Bildpunkt für Bildpunkt das Bild dieser Kamera',
    (await text('export-preview-info')).startsWith('Von oben') && gleich(v3.bild, await vergleichsbild(k3)) && !gleich(v3.bild, v.bild),
    await text('export-preview-info'),
  );
  check('Die Wahl der Vorschaukamera ändert weder das Projekt noch den Umfang des Exports', (await einstellungen()).cameraIds.length === 3 && (await text('export-summary')) === fuss);

  // --- Keine Kamera angekreuzt -----------------------------------------------------------------------
  await h.tid('export-cameras-none').click();
  await h.wait(250);
  const problem = (await h.tid('export-problem').allTextContents()).join(' ');
  check(
    '„Keine“: Der Dialog nennt das Problem und lässt den Export nicht starten',
    problem.includes('keine Kamera angekreuzt') && (await h.tid('export-start').isDisabled()) && (await text('export-summary')).includes('keine Kamera angekreuzt') && (await text('export-camera-note')).includes('mindestens eine Kamera'),
    problem,
  );
  await h.tid('export-cameras-all').click();
  await h.wait(250);
  check('„Alle ankreuzen“ wählt wieder alle drei Kameras', (await einstellungen()).cameraIds.join() === [k1, k2, k3].join() && (await h.tid('export-start').isEnabled()) && (await text('export-summary')) === fuss);

  // --- Export über den Dialog: ZIP mit einem Ordner je Kamera, dazu ein Video je Kamera ------------
  await h.tid('export-video').scrollIntoViewIfNeeded();
  await schalter('video-enabled').click();
  await page.waitForSelector('[data-testid="video-support"][data-state="ok"]', { timeout: 20000 });
  fuss = await text('export-summary');
  inhalt = await text('export-files');
  const endung = /video\/rgb\.mp4/.test(inhalt) ? 'mp4' : 'webm';
  const ERWARTET = 3 * (JE_KAMERA + 1) + 2;
  check('Mit Vorschauvideo: ein Video je Kamera, in deren Ordner unter video/', fuss.includes(`${ERWARTET} Dateien`) && fuss.includes('3 Videos') && inhalt.includes(`video/rgb.${endung}`), fuss);
  const dokVorher = JSON.stringify(await A(page, 'dokument'));
  const download = page.waitForEvent('download', { timeout: 180000 });
  await h.tid('export-start').click();
  const datei = await download;
  const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-download-'));
  let zip;
  try {
    const pfad = path.join(ablage, datei.suggestedFilename());
    await datei.saveAs(pfad);
    const { unzipSync } = require('fflate');
    zip = unzipSync(new Uint8Array(fs.readFileSync(pfad)));
  } finally {
    fs.rmSync(ablage, { recursive: true, force: true });
  }
  await page.waitForSelector('[data-testid="export-result"]', { timeout: 60000 });
  const ergebnis = await text('export-result');
  const pfade = Object.keys(zip).filter((n) => !n.endsWith('/'));
  const ORDNER = ['kamera_1', 'seite', 'von_oben'];
  const IDS = [k1, k2, k3];
  const bildOrdner = ['rgb', 'depth', 'pose', 'mask_figuren', 'contour'];
  const jeOrdner = (ordner) =>
    bildOrdner.every((o) => FRAMES.every((f) => `${ordner}/${bildName(o, f)}` in zip)) &&
    FRAMES.every((f) => `${ordner}/pose_keypoints/frame_00000${f}.json` in zip) &&
    `${ordner}/video/rgb.${endung}` in zip &&
    `${ordner}/metadata.json` in zip &&
    `${ordner}/LIESMICH.txt` in zip &&
    pfade.filter((n) => n.startsWith(ordner + '/')).length === JE_KAMERA + 1;
  check(
    'Der Export über den Dialog liefert ein ZIP mit je einem vollständigen Ordner je Kamera und der Übersicht im obersten Ordner',
    (await h.tid('export-result').getAttribute('data-status')) === 'done' && /_referenzen\.zip$/.test(datei.suggestedFilename()) && ORDNER.every(jeOrdner) && 'metadata.json' in zip && 'LIESMICH.txt' in zip && pfade.length === ERWARTET,
    `${datei.suggestedFilename()}: ${pfade.length} Dateien, oberste Ebene: ${[...new Set(pfade.map((n) => n.split('/')[0]))].join(', ')}`,
  );
  check(
    'Die Erfolgsmeldung nennt Kameras, Frames, Dateien und die Videos samt Kameraordner',
    ergebnis.includes('Export abgeschlossen') && ergebnis.includes('3 Kameras') && ergebnis.includes('6 Frames') && ergebnis.includes(`${ERWARTET} Dateien`) && ergebnis.includes('3 Vorschauvideos') && ORDNER.every((o) => ergebnis.includes(`${o}/video/rgb.${endung}`)),
    ergebnis.slice(0, 260),
  );
  check('Der Export verändert das Projekt nicht', JSON.stringify(await A(page, 'dokument')) === dokVorher);
  const videos = [];
  for (const ordner of ORDNER) videos.push(await leseVideo(zip[`${ordner}/video/rgb.${endung}`]));
  check(
    'Jede Kamera hat ihr eigenes Video mit sechs Bildern in Ausgabegröße – die drei Videos unterscheiden sich',
    videos.every((x) => x.pakete.length === 6 && x.breite === 640 && x.hoehe === 360) && new Set(ORDNER.map((o) => sha256(zip[`${o}/video/rgb.${endung}`]))).size === 3,
    videos.map((x) => `${x.codec} ${x.breite}×${x.hoehe}, ${x.pakete.length} Bilder`).join(' | '),
  );

  // Übersicht und Beschreibung je Kamera
  const uebersicht = json(zip['metadata.json']);
  const groesse = (ordner) => pfade.filter((n) => n.startsWith(ordner + '/')).reduce((summe, n) => summe + zip[n].length, 0);
  check(
    'Die Übersicht (metadata.json im obersten Ordner) hat ein eigenes Format und nennt Kameras, Ordner, Bildgröße, Bildrate und Frames',
    uebersicht.format === 'previs-studio-export-index' && uebersicht.cameras.map((c) => c.id).join() === IDS.join() && uebersicht.cameras.map((c) => c.folder).join() === ORDNER.join() && uebersicht.cameras.map((c) => c.position).join() === '1,2,3' &&
      uebersicht.resolution.width === 640 && uebersicht.resolution.height === 360 && uebersicht.fps === 24 && uebersicht.frames.count === 6 && uebersicht.passes.map((x) => x.folder).join() === bildOrdner.join(),
    `${uebersicht.format}: ${uebersicht.cameras.map((c) => `${c.name} → ${c.folder}/`).join(', ')}`,
  );
  check(
    'Die Übersicht verweist auf vorhandene Dateien und zählt richtig: Dateien und Bytes je Kamera, Dateien insgesamt',
    uebersicht.cameras.every((c) => c.metadata in zip && c.readme in zip && c.videos.length === 1 && c.videos[0] in zip && c.files.count === JE_KAMERA + 1 && c.files.bytes === groesse(c.folder)) && uebersicht.files.count === pfade.length &&
      uebersicht.files.bytesWithoutIndex === pfade.filter((n) => n !== 'metadata.json').reduce((summe, n) => summe + zip[n].length, 0),
    `${uebersicht.files.count} Dateien, je Kamera ${uebersicht.cameras.map((c) => c.files.count).join('/')}`,
  );
  const metas = ORDNER.map((o) => json(zip[`${o}/metadata.json`]));
  check(
    'Jeder Kameraordner trägt eine eigene metadata.json im Format eines Einzelexports – mit seiner Kamera, sechs Kamerazuständen und dem Verweis auf die Übersicht',
    metas.every((m, i) => m.format === 'previs-studio-export' && m.camera.id === IDS[i] && m.camera.frames.length === 6 && m.cameraSet.folder === ORDNER[i] && m.cameraSet.position === i + 1 && m.cameraSet.count === 3 && m.cameraSet.index === '../metadata.json' && m.files.count === JE_KAMERA + 1 && m.passes.rgb.files === 'rgb/frame_%06d.png'),
    metas.map((m) => `${m.camera.name}: ${m.files.count} Dateien`).join(' · '),
  );
  const weg = (m) => abstand(m.camera.frames[0].position, m.camera.frames[5].position);
  check(
    'Die Kamerafahrt steht nur bei „Seite“ in den Metadaten; die beiden anderen Kameras stehen fest',
    weg(metas[0]) < 1e-6 && weg(metas[1]) > 1.5 && weg(metas[2]) < 1e-6 && abstand(metas[1].camera.frames[0].position, [-5, 1.6, 3]) < 1e-4 && abstand(metas[1].camera.frames[5].position, [-3.6, 1.6, 4.4]) < 1e-4,
    `Weg: ${metas.map((m) => weg(m).toFixed(3)).join(' / ')} m`,
  );
  check(
    'Tiefengrenzen, Maskenebenen und Objektfarben gelten für alle Kameras gemeinsam',
    metas.every((m) => m.passes.depth.near === metas[0].passes.depth.near && m.passes.depth.far === metas[0].passes.depth.far && JSON.stringify(m.passes.mask.layers) === JSON.stringify(metas[0].passes.mask.layers)),
    `Depth ${metas[0].passes.depth.near} m bis ${metas[0].passes.depth.far} m`,
  );
  const liesmich = H.puffer(zip['LIESMICH.txt']).toString('utf8');
  const liesmichSeite = H.puffer(zip['seite/LIESMICH.txt']).toString('utf8');
  check(
    'LIESMICH.txt erklärt den Aufbau: oben die Kameraordner, im Ordner die Kamera und ihre Stellung im Export',
    liesmich.includes('mit 3 Kameras') && ORDNER.every((o) => liesmich.includes(`  ${o}/`)) && liesmich.includes('In jedem Kameraordner:') && liesmichSeite.includes('Kamera: „Seite“ (Kamera 2 von 3 dieses Exports)'),
    liesmichSeite.split('\r\n')[4] ?? '',
  );
  await page.keyboard.press('Escape');
  await h.wait(250);
  if ((await zustand(h)).dialog) await h.ev(() => window.__previs.store.setDialog(null));

  // --- Jede Kamera wie ihr Einzelexport; je Frame derselbe Szenenzustand -----------------------------
  const alles = { passes: NUR(...ALLE), range: { mode: 'all' }, video: { enabled: false }, target: 'zip' };
  const mehr = await h.exportiere({ ...alles, multiCamera: true, cameraIds: [k3, k1, k2] });
  const JE_KAMERA_ALLE = 9 * 6 + 6 + 2;
  check(
    'Export aller neun Durchläufe für drei Kameras in einem Lauf: je Kamera ein Ordner, Dateizahl wie angekündigt',
    mehr.kameras.map((k) => k.folder).join() === ORDNER.join() && Object.keys(mehr.files).length === 3 * JE_KAMERA_ALLE + 2 && mehr.angekuendigt === Object.keys(mehr.files).length,
    `${Object.keys(mehr.files).length} Dateien`,
  );
  const einzeln = [];
  for (const id of IDS) einzeln.push(await h.exportiere({ ...alles, multiCamera: false, cameraId: id }));
  const abweichend = [];
  let verglichen = 0;
  ORDNER.forEach((ordner, i) => {
    const teil = ordnerInhalt(mehr.files, ordner);
    for (const name of new Set([...Object.keys(teil), ...Object.keys(einzeln[i].files)])) {
      if (name === 'metadata.json' || name === 'LIESMICH.txt') continue;
      verglichen++;
      if (!(name in teil) || !(name in einzeln[i].files) || !H.puffer(teil[name]).equals(H.puffer(einzeln[i].files[name]))) abweichend.push(`${ordner}/${name}`);
    }
  });
  check(
    'Jeder Kameraordner enthält Byte für Byte dieselben Bilder und Pose-Dateien wie der Einzelexport dieser Kamera',
    abweichend.length === 0 && verglichen === 3 * (9 * 6 + 6),
    abweichend.slice(0, 4).join(', ') || `${verglichen} Dateien verglichen`,
  );
  const metaUnterschiede = ORDNER.map((ordner, i) => {
    const a = json(mehr.files[`${ordner}/metadata.json`]);
    const b = json(einzeln[i].files['metadata.json']);
    // Erwartete Unterschiede: Zeitpunkt, Verweis auf die Übersicht samt Hinweis, Größe der Liesmich-Datei
    delete a.cameraSet;
    for (const m of [a, b]) {
      delete m.createdAt;
      delete m.notes;
      delete m.files.bytesWithoutMetadata;
    }
    return H.vergleiche(a, b);
  });
  check('Die metadata.json jeder Kamera stimmt sonst mit der ihres Einzelexports überein', metaUnterschiede.every((u) => u.length === 0), metaUnterschiede.flat().slice(0, 3).join(' | '));

  // Der Würfel steht in jedem Frame bei allen Kameras an der Stelle, die sein Ort in diesem Frame vorgibt.
  const mehrMeta = ORDNER.map((o) => json(mehr.files[`${o}/metadata.json`]));
  const wuerfelFarbe = mehrMeta[0].passes.objectId.objects.find((o) => o.id === wuerfel).color;
  const treffer = [];
  for (const f of [0, 2, 5]) {
    await setzeFrame(h, f);
    const ort = (await A(page, 'ausgewertet', wuerfel)).transform.position;
    ORDNER.forEach((ordner, i) => {
      const [x, y] = H.projiziere(mehrMeta[i].camera.frames[f], 640, 360, ort);
      const bild = H.lesePng(mehr.files[`${ordner}/${bildName('object_id', f)}`]);
      const px = Math.floor(x);
      const py = Math.floor(y);
      const p = (py * 640 + px) * 4;
      const ok = px >= 0 && px < 640 && py >= 0 && py < 360 && bild.data[p] === wuerfelFarbe[0] && bild.data[p + 1] === wuerfelFarbe[1] && bild.data[p + 2] === wuerfelFarbe[2];
      treffer.push({ ok, text: `${ordner}@${f}: ${px}/${py}` });
    });
  }
  await setzeFrame(h, 2);
  check(
    'Alle Kameras zeigen je Frame denselben Szenenzustand: Der fahrende Würfel liegt in jedem Bild dort, wo ihn die Kameradaten aus metadata.json erwarten lassen',
    treffer.length === 9 && treffer.every((t) => t.ok),
    treffer.filter((t) => !t.ok).map((t) => t.text).join(', ') || treffer.map((t) => t.text).slice(0, 3).join(', '),
  );
  const silhouette = (ordner, f) => H.maske(H.lesePng(mehr.files[`${ordner}/${bildName('object_id', f)}`]), (r, g, b) => (r | g | b) !== 0);
  const verschieden = [H.unterschied(silhouette('kamera_1', 2), silhouette('seite', 2)), H.unterschied(silhouette('kamera_1', 2), silhouette('von_oben', 2)), H.unterschied(silhouette('seite', 2), silhouette('von_oben', 2))];
  check('Die drei Kameras liefern deutlich verschiedene Bilder derselben Szene', verschieden.every((n) => n > 2000), `${verschieden.join(' / ')} abweichende Bildpunkte der Silhouetten`);

  // Pose: jede Kamera mit ihrer eigenen Projektion
  const schultern = [await A(page, 'gelenkWelt', figur, 'upperarm_r'), await A(page, 'gelenkWelt', figur, 'upperarm_l')];
  const hals = [0, 1, 2].map((a) => (schultern[0][a] + schultern[1][a]) / 2);
  const poseFehler = ORDNER.map((ordner, i) => {
    const person = json(mehr.files[`${ordner}/pose_keypoints/frame_000002.json`]).people[0];
    const [x, y] = H.projiziere(mehrMeta[i].camera.frames[2], 640, 360, hals);
    const k = person.pose_keypoints_2d;
    return k[5] === 1 ? Math.hypot(k[3] - x, k[4] - y) : null;
  });
  check(
    'Pose je Kamera: Der Hals der Figur liegt im Pose-JSON jeder Kamera dort, wohin ihn deren Kameradaten projizieren',
    poseFehler.filter((d) => d !== null).length >= 2 && poseFehler.every((d) => d === null || d < 1.5),
    poseFehler.map((d) => (d === null ? 'nicht sichtbar' : `${d.toFixed(2)} px`)).join(' / '),
  );

  // --- Tiefenbereich anpassen: über alle Kameras ----------------------------------------------------
  const bereich = async (patch) => {
    await stelleEin({ passes: NUR('rgb', 'depth'), range: { mode: 'all' }, ...patch });
    const ok = await h.ev(() => window.__previs.exportFlow.fitDepthRange());
    const d = (await einstellungen()).depth;
    return ok ? [d.near, d.far] : null;
  };
  const einzelBereiche = [];
  for (const id of IDS) einzelBereiche.push(await bereich({ multiCamera: false, cameraId: id }));
  const umfasst = (g, teile) => {
    const nah = Math.min(...teile.map((b) => b[0]));
    const fern = Math.max(...teile.map((b) => b[1]));
    return !!g && g[0] <= nah && g[1] >= fern && g[0] > nah - 0.8 && g[1] < fern + 0.8;
  };
  const gemeinsam = await bereich({ multiCamera: true, cameraIds: IDS });
  // „Kamera 1“ steht weit vor der Szene, „Von oben“ hoch darüber: Erst beide zusammen brauchen den größeren Bereich.
  const zuZweien = await bereich({ multiCamera: true, cameraIds: [k1, k3] });
  const paar = [einzelBereiche[0], einzelBereiche[2]];
  check(
    '„An Szene anpassen“ berücksichtigt alle angekreuzten Kameras: Die Grenzen schließen den Bereich jeder einzelnen Kamera ein',
    einzelBereiche.every(Boolean) && umfasst(gemeinsam, einzelBereiche) && umfasst(zuZweien, paar) && zuZweien[1] - zuZweien[0] > Math.max(...paar.map((b) => b[1] - b[0])) + 0.3,
    `einzeln ${einzelBereiche.map((b) => (b ? b.join('–') : '?')).join(' · ')} m → alle drei ${gemeinsam ? gemeinsam.join('–') : '?'} m, „Kamera 1“ mit „Von oben“ ${zuZweien ? zuZweien.join('–') : '?'} m`,
  );

  // --- Ordnernamen: gleiche Namen, Namen von Durchläufen ---------------------------------------------
  await h.ev(([a, b]) => {
    window.__previs.store.renameNode(a, 'Depth');
    window.__previs.store.renameNode(b, 'Depth');
  }, [k2, k3]);
  const probe = await h.exportiere({ passes: NUR('depth'), range: { mode: 'current' }, multiCamera: true, cameraIds: IDS });
  check(
    'Gleichnamige Kameras und Namen, die wie ein Durchlauf heißen, ergeben eindeutige, unverwechselbare Ordner',
    probe.kameras.map((k) => k.folder).join() === 'kamera_1,kamera_depth,kamera_depth_2' && 'kamera_depth/depth/frame_000002.png' in probe.files && 'kamera_depth_2/depth/frame_000002.png' in probe.files,
    probe.kameras.map((k) => `${k.name} → ${k.folder}/`).join(', '),
  );
  await h.ev(([a, b]) => {
    window.__previs.store.renameNode(a, 'Seite');
    window.__previs.store.renameNode(b, 'Von oben');
  }, [k2, k3]);

  // --- Direkt an ComfyUI: je Kamera eine Ansicht, die Node wählt über „kamera“ -----------------------
  const python = pythonFuerBridge();
  if (!python) {
    h.log('Kein Python mit numpy, Pillow und aiohttp gefunden (PREVIS_BRIDGE_PYTHON) – die Übertragung mehrerer Kameras an den Bridge-Server und die Kamerawahl der Node entfallen.');
  } else {
    const wirt = await starteWirt(python);
    try {
      await stelleEin({ passes: NUR('rgb', 'depth', 'mask'), range: { mode: 'all' }, multiCamera: true, cameraIds: IDS, video: { enabled: false }, target: 'comfyui' });
      await h.ev((adresse) => window.__previs.bridge.updateBridgeSettings({ address: adresse, channel: 'Kameras', token: '', run: false }), wirt.info.bridge);
      await h.tid('open-export').click();
      await page.waitForSelector('[data-testid="export-dialog"]');
      await page.waitForSelector('[data-testid="bridge-status"][data-state="ok"]', { timeout: 30000 });
      fuss = await text('export-summary');
      const JE_KAMERA_BRIDGE = 3 * 6 + 2;
      check('Ziel „ComfyUI“ mit drei Kameras: Der Dialog kündigt die Übertragung je Kamera an', fuss.includes(`${3 * JE_KAMERA_BRIDGE + 2} Dateien`) && fuss.includes('3 Kameras') && fuss.includes('direkt an ComfyUI') && (await text('export-start')) === 'An ComfyUI senden', fuss);
      await h.ev(() => window.__previs.exportFlow.resetExportState());
      await h.wait(150);
      await h.tid('export-start').click();
      await page.waitForSelector('[data-testid="export-result"]', { timeout: 240000 });
      const gesendet = await text('export-result');
      check(
        'Senden: „Übertragung abgeschlossen“ – das Ergebnis nennt die drei Kameras und das Feld „kamera“ der Node',
        (await h.tid('export-result').getAttribute('data-status')) === 'done' && (await h.tid('export-result').getAttribute('data-revision')) === '000001' && gesendet.includes('Kanal „kameras“ · Stand 000001') && (await h.tid('export-result-cameras').count()) === 1 &&
          gesendet.includes('3 Kameras („Kamera 1“, „Seite“, „Von oben“)') && gesendet.includes('kamera'),
        gesendet.slice(0, 240),
      );
      const standOrdner = path.join(wirt.info.ablage, 'kameras', '000001');
      const liste = (ordner) => (fs.existsSync(ordner) ? fs.readdirSync(ordner).sort() : []);
      check(
        'Im Eingabeordner von ComfyUI liegt der Stand mit je einem Ordner je Kamera – vollständig, samt Übersicht und Manifest',
        ORDNER.every((o) => ['rgb', 'depth', 'mask_figuren'].every((d) => liste(path.join(standOrdner, o, d)).length === 6) && liste(path.join(standOrdner, o)).includes('metadata.json')) && ['LIESMICH.txt', 'manifest.json', 'metadata.json'].every((n) => liste(standOrdner).includes(n)) &&
          liste(path.join(wirt.info.ablage, '.staging')).length === 0,
        liste(standOrdner).join(', '),
      );
      const manifest = JSON.parse(fs.readFileSync(path.join(standOrdner, 'manifest.json'), 'utf8'));
      check(
        'Das Manifest führt je Kamera eine Ansicht mit eigenem Ordner und denselben Durchläufen',
        manifest.views.length === 3 && manifest.views.map((x) => x.folder).join() === ORDNER.join() && manifest.views.map((x) => x.camera.name).join() === 'Kamera 1,Seite,Von oben' && manifest.views.every((x) => x.passes.map((p) => p.id).join() === 'rgb,depth,mask') && manifest.frames.join() === '0,1,2,3,4,5',
        manifest.views.map((x) => `${x.camera.name} → ${x.folder}/`).join(', '),
      );
      const soll = (ordner, durchlauf, summe) => FRAMES.map((f) => summe(fs.readFileSync(path.join(standOrdner, ordner, ...bildName(durchlauf, f).split('/')))));
      const laufMit = async (kamera) => fuehreAus(wirt, ['rgb', 'mask', 'frame_count', 'info'], bridgeWorkflow('Kameras', ['rgb', 'mask', 'frame_count', 'info'], { kamera }));
      const rgbSoll = ORDNER.map((o) => soll(o, 'rgb', farbSumme));
      let lauf = await laufMit('');
      check(
        'Node „Previs Bridge“ mit leerem Feld „kamera“: liefert die erste Kamera – sechs Bilder in der Reihenfolge der Frames',
        lauf.fehler === null && lauf.werte.rgb.shape.join() === '6,360,640,3' && lauf.werte.rgb.sha8.join() === rgbSoll[0].join() && lauf.werte.frame_count === 6 && String(lauf.werte.info).includes('Kamera „Kamera 1“') && new Set(rgbSoll.flat()).size === 18,
        lauf.fehler ?? String(lauf.werte.info),
      );
      lauf = await laufMit('Von oben');
      check(
        'Feld „kamera“ mit dem Namen der Kamera: Bilder und Maske stammen von „Von oben“',
        lauf.fehler === null && lauf.werte.rgb.sha8.join() === rgbSoll[2].join() && lauf.werte.mask.sha8.join() === soll('von_oben', 'mask_figuren', grauSumme).join() && String(lauf.werte.info).includes('Kamera „Von oben“'),
        lauf.fehler ?? String(lauf.werte.info),
      );
      const perOrdner = await laufMit('seite');
      const perNummer = await laufMit('3');
      check(
        'Die Kamera lässt sich auch über ihren Ordner oder ihre laufende Nummer wählen',
        perOrdner.fehler === null && perOrdner.werte.rgb.sha8.join() === rgbSoll[1].join() && perNummer.fehler === null && perNummer.werte.rgb.sha8.join() === rgbSoll[2].join(),
        perOrdner.fehler ?? perNummer.fehler ?? '',
      );
      lauf = await laufMit('Kran');
      check(
        'Eine Kamera, die der Stand nicht enthält, ergibt eine verständliche Fehlermeldung mit den vorhandenen Namen',
        lauf.fehler !== null && lauf.fehler.includes('„Kran“') && ['„Kamera 1“', '„Seite“', '„Von oben“'].every((t) => lauf.fehler.includes(t)),
        lauf.fehler ?? 'kein Fehler',
      );
      // Zwei Nodes im selben Workflow: zwei Kameras desselben Stands nebeneinander
      const beide = {
        1: { class_type: 'PrevisBridge', inputs: { kanal: 'Kameras', stand: 'aktuell', maske: '', kamera: 'Kamera 1' } },
        3: { class_type: 'PrevisBridge', inputs: { kanal: 'Kameras', stand: 'aktuell', maske: '', kamera: 'Seite' } },
        2: { class_type: 'MiniSink', inputs: { wert1: ['1', 0], wert2: ['3', 0] } },
      };
      const antwort = await wirtAnfrage(wirt, '/mini/prompt', { prompt: beide });
      const zwei = antwort.ok ? antwort.results['2'] : null;
      check(
        'Zwei Nodes im selben Workflow liefern zwei Kameras desselben Stands nebeneinander',
        !!zwei && zwei.wert1.sha8.join() === rgbSoll[0].join() && zwei.wert2.sha8.join() === rgbSoll[1].join(),
        antwort.ok ? '' : antwort.error.message,
      );
      await page.keyboard.press('Escape');
      await h.wait(250);
    } finally {
      await wirt.stop();
      await stelleEin({ target: 'zip' });
    }
  }
  if ((await zustand(h)).dialog) await h.ev(() => window.__previs.store.setDialog(null));

  // --- Speichern und Öffnen; Kamera löschen ------------------------------------------------------------
  await stelleEin({ passes: NUR('rgb'), range: { mode: 'current' }, multiCamera: true, cameraIds: [k3, k1, k2], target: 'zip' });
  await setzeFrame(h, 2);
  const vorSpeichern = await h.exportiere({});
  await speichernUndOeffnen(page, h, 'kameraprobe.previs');
  await setzeFrame(h, 2);
  wahl = await einstellungen();
  const nachOeffnen = await h.exportiere({});
  const bildVon = (r, ordner) => r.files[`${ordner}/rgb/frame_000002.png`];
  check(
    'Speichern und Öffnen: Modus und angekreuzte Kameras bleiben erhalten, der Export liefert dieselben Bilder',
    wahl.multiCamera === true && wahl.cameraIds.join() === [k3, k1, k2].join() && nachOeffnen.kameras.map((k) => k.folder).join() === ORDNER.join() &&
      ORDNER.every((o) => !!bildVon(nachOeffnen, o) && !!bildVon(vorSpeichern, o) && H.puffer(bildVon(nachOeffnen, o)).equals(H.puffer(bildVon(vorSpeichern, o)))),
    `${wahl.cameraIds.length} Kameras angekreuzt, Ordner ${nachOeffnen.kameras.map((k) => k.folder).join(', ')}`,
  );
  await h.ev((id) => window.__previs.store.deleteNodes([id]), k3);
  await h.wait(200);
  wahl = await einstellungen();
  const zuZweit = await h.exportiere({});
  check(
    'Eine gelöschte Kamera verschwindet aus der Auswahl; exportiert werden die übrigen',
    wahl.cameraIds.join() === [k1, k2].join() && zuZweit.kameras.map((k) => k.folder).join() === 'kamera_1,seite' && !Object.keys(zuZweit.files).some((n) => n.startsWith('von_oben/')),
    zuZweit.kameras.map((k) => k.name).join(' · '),
  );
  await h.ev(() => window.__previs.store.undo());
  await h.wait(200);
  check('Rückgängig stellt Kamera und Auswahl wieder her', (await einstellungen()).cameraIds.join() === [k3, k1, k2].join() && (await kameraListe()).includes(k3));

  // Eine angekreuzte Kamera: dasselbe Paket wie im Modus „Eine Kamera“
  const eine = await h.exportiere({ passes: NUR('rgb', 'depth', 'pose'), range: { mode: 'all' }, multiCamera: true, cameraIds: [k2] });
  const klassisch = await h.exportiere({ passes: NUR('rgb', 'depth', 'pose'), range: { mode: 'all' }, multiCamera: false, cameraId: k2 });
  const anders = H.abweichendeDateien(eine.files, klassisch.files).filter((n) => n !== 'metadata.json');
  const m1 = json(eine.files['metadata.json']);
  const m2 = json(klassisch.files['metadata.json']);
  delete m1.createdAt;
  delete m2.createdAt;
  check(
    'Mit genau einer angekreuzten Kamera entsteht dasselbe Paket wie im Modus „Eine Kamera“: keine Kameraordner, keine Übersicht',
    anders.length === 0 && eine.kameras.length === 1 && eine.kameras[0].folder === '' && H.vergleiche(m1, m2).length === 0 && m1.cameraSet === undefined && m1.format === 'previs-studio-export' && Object.keys(eine.files).length === 3 * 6 + 6 + 2,
    anders.join(', ') || `${Object.keys(eine.files).length} Dateien`,
  );

  // Zurück zu „Eine Kamera“: Die Auswahl bleibt für später erhalten
  await stelleEin({ passes: NUR('rgb', 'depth'), range: { mode: 'all' }, multiCamera: true, cameraIds: [k1, k2, k3] });
  await h.tid('open-export').click();
  await page.waitForSelector('[data-testid="export-dialog"]');
  await h.tid('export-camera-mode-single').click();
  await h.wait(250);
  const zurueck = await einstellungen();
  const einzelText = await text('export-files');
  await h.tid('export-camera-mode-multi').click();
  await h.wait(250);
  check(
    'Zurück zu „Eine Kamera“ exportiert wieder ohne Kameraordner; die angekreuzten Kameras bleiben für das nächste Umschalten erhalten',
    zurueck.multiCamera === false && zurueck.cameraIds.length === 3 && !einzelText.includes('kamera_1/') && (await h.tid('export-camera').count()) === 0 && (await einstellungen()).multiCamera === true && (await text('export-files')).includes('kamera_1/'),
    einzelText.slice(0, 80),
  );
  await page.keyboard.press('Escape');
  await h.wait(200);
}

// ---------------------------------------------------------------------------------------------
// 8. Finger- und Gesichtssteuerung, Hand- und Gesichtspunkte im Pose-Export
// ---------------------------------------------------------------------------------------------

const FINGER_NAMEN = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
/** Lage der Fingerknochen der linken Hand relativ zum Vorgänger: je Finger drei Glieder und das Endglied (rechts gespiegelt). */
const FINGER_LAGE = {
  Thumb: [[0.03, -0.01, 0.03], [0.03, 0, 0.012], [0.028, 0, 0.008], [0.024, 0, 0.006]],
  Index: [[0.09, 0, 0.03], [0.035, 0, 0], [0.025, 0, 0], [0.02, 0, 0]],
  Middle: [[0.095, 0, 0.01], [0.04, 0, 0], [0.028, 0, 0], [0.022, 0, 0]],
  Ring: [[0.09, 0, -0.01], [0.036, 0, 0], [0.026, 0, 0], [0.02, 0, 0]],
  Pinky: [[0.082, 0, -0.03], [0.028, 0, 0], [0.02, 0, 0], [0.018, 0, 0]],
};

/**
 * Ergänzt die Blockfigur um Fingerknochen, benannt wie bei Mixamo (LeftHandIndex1 … LeftHandIndex4):
 * 40 neue Knoten unter den beiden Handknochen, in die Hautbindung aufgenommen (ohne Gewichte – die
 * Haut bleibt, wie sie ist). Die Knochen der Blockfigur sind reine Verschiebungen; die inverse
 * Bindematrix eines neuen Knochens ist deshalb die Verschiebung um seine negative Weltposition.
 */
function glbMitFingern(daten) {
  const jsonLaenge = daten.readUInt32LE(12);
  const json = JSON.parse(daten.subarray(20, 20 + jsonLaenge).toString('utf8'));
  const binLaenge = daten.readUInt32LE(20 + jsonLaenge);
  let bin = daten.subarray(28 + jsonLaenge, 28 + jsonLaenge + binLaenge);
  const skin = json.skins[0];
  const eltern = new Map();
  json.nodes.forEach((n, i) => (n.children ?? []).forEach((kind) => eltern.set(kind, i)));
  const welt = (i) => {
    const t = json.nodes[i].translation ?? [0, 0, 0];
    const e = eltern.has(i) ? welt(eltern.get(i)) : [0, 0, 0];
    return [e[0] + t[0], e[1] + t[1], e[2] + t[2]];
  };
  const neu = [];
  for (const [seite, vorzeichen] of [['Left', 1], ['Right', -1]]) {
    const hand = json.nodes.findIndex((n) => n.name === `mixamorig:${seite}Hand`);
    const handOrt = welt(hand);
    for (const finger of FINGER_NAMEN) {
      let vorgaenger = hand;
      let ort = handOrt;
      FINGER_LAGE[finger].forEach((lage, glied) => {
        const t = [lage[0] * vorzeichen, lage[1], lage[2]];
        const index = json.nodes.length;
        json.nodes.push({ name: `mixamorig:${seite}Hand${finger}${glied + 1}`, translation: t });
        const knoten = json.nodes[vorgaenger];
        knoten.children = [...(knoten.children ?? []), index];
        ort = [ort[0] + t[0], ort[1] + t[1], ort[2] + t[2]];
        skin.joints.push(index);
        neu.push(ort);
        vorgaenger = index;
      });
    }
  }
  // Inverse Bindematrizen: die vorhandenen übernehmen, die neuen anhängen
  const alt = json.accessors[skin.inverseBindMatrices];
  const sicht = json.bufferViews[alt.bufferView];
  const altStart = (sicht.byteOffset ?? 0) + (alt.byteOffset ?? 0);
  const matrizen = Buffer.alloc((alt.count + neu.length) * 64);
  bin.copy(matrizen, 0, altStart, altStart + alt.count * 64);
  neu.forEach((ort, i) => {
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -ort[0], -ort[1], -ort[2], 1];
    m.forEach((wert, k) => matrizen.writeFloatLE(wert, (alt.count + i) * 64 + k * 4));
  });
  const versatz = bin.length + ((4 - (bin.length % 4)) % 4);
  bin = Buffer.concat([bin, Buffer.alloc(versatz - bin.length), matrizen]);
  json.bufferViews.push({ buffer: 0, byteOffset: versatz, byteLength: matrizen.length });
  json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType: 5126, count: alt.count + neu.length, type: 'MAT4' });
  skin.inverseBindMatrices = json.accessors.length - 1;
  json.buffers[0].byteLength = bin.length;
  let text = Buffer.from(JSON.stringify(json), 'utf8');
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
  const kopf = Buffer.alloc(20);
  kopf.writeUInt32LE(0x46546c67, 0);
  kopf.writeUInt32LE(2, 4);
  kopf.writeUInt32LE(20 + text.length + 8 + bin.length, 8);
  kopf.writeUInt32LE(text.length, 12);
  kopf.writeUInt32LE(0x4e4f534a, 16);
  const binKopf = Buffer.alloc(8);
  binKopf.writeUInt32LE(bin.length, 0);
  binKopf.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([kopf, text, binKopf, bin]);
}

async function haende(page, h, check) {
  const ALLE = ['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId', 'contour', 'lineart', 'canny'];
  const NUR = (...an) => Object.fromEntries(ALLE.map((pass) => [pass, an.includes(pass)]));
  const FINGER = ['thumb', 'index', 'middle', 'ring', 'pinky'];
  const SPITZEN = [4, 8, 12, 16, 20];
  const json = (daten) => JSON.parse(H.puffer(daten).toString('utf8'));
  const pose = async (id) => (await A(page, 'knotenDaten', id)).pose;
  const gleich = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const cm = (liste) => liste.map((v) => (v * 100).toFixed(1)).join(' / ');
  const mittel = (liste) => liste.reduce((s, v) => s + v, 0) / liste.length;
  const abschnittAuf = async (titel) => {
    const kopf = page.locator('.section-toggle', { hasText: titel }).first();
    if ((await kopf.getAttribute('aria-expanded')) !== 'true') await kopf.click();
    await h.wait(120);
  };
  /** Stellt einen Schieberegler ohne Zahlenfeld. */
  const regler = async (id, wert) => {
    await h.tid(id).fill(String(wert));
    await h.wait(80);
  };
  /** Abstand der fünf Fingerspitzen vom Handgelenk in Metern, gemessen am Skelett der Figur im Viewport. */
  const spitzen = async (id, seite) => {
    const p = await A(page, 'handWelt', id, seite);
    return SPITZEN.map((i) => abstand(p[i], p[0]));
  };
  /** Pose-Export des aktuellen Frames: Bild, JSON und Metadaten; ohne weitere Angabe werden alle Punkte gezeichnet. */
  const exportiere = async (patch = {}, groesse = { width: 1280, height: 720 }) => {
    const ex = await h.exportiere(
      { range: { mode: 'current' }, passes: NUR('pose'), multiCamera: false, ...patch, pose: { lineScale: 1, includeMappedAssets: true, writeJson: true, occlusion: 'none', hands: true, face: true, pupils: true, ...(patch.pose ?? {}) } },
      groesse,
    );
    const namen = Object.keys(ex.files);
    const bildName = namen.find((n) => n.startsWith('pose/') && n.endsWith('.png'));
    return { ex, namen, png: ex.files[bildName], bild: H.lesePng(ex.files[bildName]), json: json(ex.files[namen.find((n) => n.startsWith('pose_keypoints/') && n.endsWith('.json'))]), meta: json(ex.files['metadata.json']), ...groesse };
  };
  /** Legt ein Bild zur Ansicht ab, wenn PREVIS_BILDER einen Ordner nennt. */
  const ablegenBild = (name, png) => {
    if (process.env.PREVIS_BILDER) fs.writeFileSync(path.join(process.env.PREVIS_BILDER, name), H.puffer(png));
  };
  const sichtbar = (punkte) => (punkte ?? []).filter((k) => k.state === 'visible').length;
  const person = (x, id) => x.json.previs.people.find((p) => p.id === id);
  const roh = (x, id) => x.json.people[x.json.previs.people.findIndex((p) => p.id === id)];

  // --- Szene: eine Figur, eine Kamera ---------------------------------------------------------------
  await neuesProjekt(h);
  await h.ev(() => {
    window.__previs.store.commit('Auflösung', (d) => {
      d.output.aspect = '16:9';
      d.output.width = 1280;
      d.output.height = 720;
    });
    window.__previs.store.renameProject('Handprobe');
  });
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  await feld(h, 'pos-0', 0);
  await feld(h, 'pos-2', 0);
  const figur = (await zustand(h)).auswahl[0];
  const kamera = (await A(page, 'knoten')).find((n) => n.type === 'camera').id;
  const stelleKamera = async (ort, ziel, fov = 30) => {
    await h.ev(
      ([id, o, z, f]) =>
        window.__previs.store.updateNode(id, 'Kamera stellen', (n) => {
          n.transform.position = o;
          n.useTarget = true;
          n.target = z;
          n.fov = f;
        }),
      [kamera, ort, ziel, fov],
    );
    await h.wait(120);
  };
  const VORN = [[0, 1.0, 4.6], [0, 0.95, 0]];
  await stelleKamera(...VORN);

  // --- Hände im Eigenschaften-Panel -----------------------------------------------------------------
  let p = await pose(figur);
  check(
    'Eine neue Figur steht mit lockeren Händen und neutralem Gesicht da',
    !!p.hands?.l && gleich(p.hands.l, p.hands.r) && p.hands.l.curl.every((v) => v > 0.1 && v < 0.6) && p.face === undefined,
    `Krümmung der Finger ${p.hands?.l?.curl.join(' / ')}`,
  );
  await abschnittAuf('Hände');
  check(
    'Abschnitt „Hände“: zehn Vorlagen, zwei Regler je Finger, Ziel „Beide“',
    (await page.locator('[data-testid^="hand-preset-"]').count()) === 10 && (await h.tid('finger-grid').locator('input[type="range"]').count()) === 10 && (await h.tid('hand-target-both').getAttribute('aria-checked')) === 'true',
    (await page.locator('[data-testid^="hand-preset-"]').allInnerTexts()).join(' · '),
  );
  await h.tid('hand-preset-flat').click();
  await h.wait(120);
  p = await pose(figur);
  const flach = { l: await spitzen(figur, 'l'), r: await spitzen(figur, 'r') };
  check(
    'Vorlage „Flach“: Die Pose führt keine Handhaltung mehr, die Finger beider Hände sind gestreckt',
    p.hands === undefined && flach.l.every((d, i) => Math.abs(d - flach.r[i]) < 1e-6) && flach.l[2] > 0.15,
    `Fingerspitzen ${cm(flach.l)} cm vom Handgelenk`,
  );
  await h.tid('hand-preset-fist').click();
  await h.wait(120);
  p = await pose(figur);
  const faust = { l: await spitzen(figur, 'l'), r: await spitzen(figur, 'r') };
  check(
    'Vorlage „Faust“ schließt beide Hände: Die Fingerspitzen liegen am Handteller',
    !!p.hands && gleich(p.hands.l, p.hands.r) && [1, 2, 3, 4].every((i) => faust.l[i] < flach.l[i] * 0.62 && Math.abs(faust.l[i] - faust.r[i]) < 1e-6),
    `Fingerspitzen ${cm(faust.l)} cm statt ${cm(flach.l)} cm vom Handgelenk`,
  );

  await h.tid('hand-target-l').click();
  await h.tid('hand-preset-point').click();
  await h.wait(120);
  p = await pose(figur);
  let links = await spitzen(figur, 'l');
  let rechts = await spitzen(figur, 'r');
  check(
    'Ziel „Links“: „Zeigen“ streckt nur den linken Zeigefinger, die rechte Hand bleibt Faust',
    links[1] > flach.l[1] * 0.97 && links[2] < flach.l[2] * 0.62 && rechts.every((d, i) => Math.abs(d - faust.r[i]) < 1e-6) && !gleich(p.hands.l, p.hands.r),
    `links ${cm(links)} cm, rechts ${cm(rechts)} cm`,
  );
  await regler('finger-middle-base', 0);
  await regler('finger-middle-curl', 0);
  p = await pose(figur);
  links = await spitzen(figur, 'l');
  check(
    'Regler je Finger: Grundgelenk und Krümmung des Mittelfingers auf 0 strecken genau diesen Finger',
    p.hands.l.base[2] === 0 && p.hands.l.curl[2] === 0 && Math.abs(links[2] - flach.l[2]) < 1e-6 && links[3] < flach.l[3] * 0.62 && Math.abs(links[3] - faust.l[3]) < 1e-6,
    `Mittelfinger ${cm([links[2]])} cm, Ringfinger ${cm([links[3]])} cm`,
  );
  await regler('finger-ring-curl', 0.5);
  const halb = (await spitzen(figur, 'l'))[3];
  check('Ein Regler auf 0,5 krümmt den Finger teilweise', (await pose(figur)).hands.l.curl[3] === 0.5 && halb > faust.l[3] + 0.005 && halb < flach.l[3] - 0.01, `Ringfinger ${cm([halb])} cm`);
  await h.tid('undo').click();
  await h.wait(150);
  const zurueck = await pose(figur);
  await h.tid('redo').click();
  await h.wait(150);
  check('Rückgängig und Wiederholen wirken auf einzelne Fingeränderungen', zurueck.hands.l.curl[3] === 1 && zurueck.hands.l.curl[2] === 0 && (await pose(figur)).hands.l.curl[3] === 0.5);

  await h.tid('hand-target-r').click();
  await feld(h, 'hand-close', 0.5);
  p = await pose(figur);
  rechts = await spitzen(figur, 'r');
  check(
    '„Schließen“ auf 0,5 stellt die rechte Hand zwischen flach und Faust; die linke bleibt',
    p.hands.r.curl.slice(1).every((v) => Math.abs(v - 0.5) < 1e-9) && [1, 2, 3, 4].every((i) => rechts[i] < flach.r[i] - 0.01 && rechts[i] > faust.r[i] + 0.01) && p.hands.l.curl[3] === 0.5 && p.hands.l.curl[4] === 1,
    `rechts ${cm(rechts)} cm`,
  );
  await h.tid('hand-target-both').click();
  await h.tid('hand-preset-flat').click();
  await h.wait(120);
  const zu = await A(page, 'handWelt', figur, 'l');
  await feld(h, 'hand-spread', 1);
  const auf = await A(page, 'handWelt', figur, 'l');
  check(
    '„Spreizung“ fächert die Finger auf: Der Abstand Zeigefinger – kleiner Finger wächst, die Finger bleiben gestreckt',
    (await pose(figur)).hands.l.spread === 1 && abstand(auf[8], auf[20]) > abstand(zu[8], zu[20]) + 0.04 && Math.abs(abstand(auf[8], auf[5]) - abstand(zu[8], zu[5])) < 1e-6,
    `${cm([abstand(zu[8], zu[20])])} cm → ${cm([abstand(auf[8], auf[20])])} cm`,
  );
  await h.tid('hand-target-l').click();
  await h.tid('hand-preset-victory').click();
  await h.tid('hand-copy-lr').click();
  await h.wait(120);
  p = await pose(figur);
  const lr = gleich(p.hands.l, p.hands.r) && p.hands.r.curl[3] === 1 && p.hands.r.curl[1] === 0;
  await h.tid('hand-target-r').click();
  await h.tid('hand-preset-claw').click();
  await h.tid('hand-copy-rl').click();
  await h.wait(120);
  p = await pose(figur);
  check('Die Haltung einer Hand lässt sich auf die andere übertragen (links → rechts, rechts → links)', lr && gleich(p.hands.l, p.hands.r) && p.hands.l.curl[1] === 0.8);
  await h.tid('hand-target-both').click();
  await h.tid('hand-reset').click();
  await h.wait(120);
  check('„Zurücksetzen“ im Abschnitt Hände führt zur flachen Hand zurück', (await pose(figur)).hands === undefined);

  // --- Gesicht im Eigenschaften-Panel ---------------------------------------------------------------
  await abschnittAuf('Gesicht');
  const vorschau = () => h.tid('face-preview').locator('path').evaluateAll((els) => els.map((el) => el.getAttribute('d')).join(' '));
  const neutral = await vorschau();
  check(
    'Abschnitt „Gesicht“: Vorschau von vorn, zehn Vorlagen, neun Regler',
    neutral.length > 200 && (await page.locator('[data-testid^="face-preset-"]').count()) === 10 && (await page.locator('[data-testid^="face-"]:not([data-testid^="face-preset-"]):not([data-testid="face-preview"]):not([data-testid="face-mirror"]):not([data-testid="face-reset"])').count()) === 9 && (await h.tid('face-reset').isDisabled()),
    (await page.locator('[data-testid^="face-preset-"]').allInnerTexts()).join(' · '),
  );
  await h.tid('face-preset-laugh').click();
  await h.wait(120);
  p = await pose(figur);
  const lachen = await vorschau();
  check('Vorlage „Lachen“ öffnet den Mund und hebt die Mundwinkel; die Vorschau zeigt es', !!p.face && p.face.mouthOpen > 0.3 && p.face.smile > 0.5 && lachen !== neutral, JSON.stringify(p.face));
  await feld(h, 'face-mouthOpen', 1);
  await feld(h, 'face-browL', 1);
  await feld(h, 'face-browR', -0.5);
  await feld(h, 'face-eyeL', 0.75);
  await feld(h, 'face-gazeX', 5);
  p = await pose(figur);
  check('Regler des Gesichts schreiben in die Pose; Werte außerhalb des Bereichs werden begrenzt', p.face.mouthOpen === 1 && p.face.browL === 1 && p.face.browR === -0.5 && p.face.eyeL === 0.75 && p.face.gazeX === 1, JSON.stringify(p.face));
  await h.tid('face-mirror').click();
  await h.wait(120);
  p = await pose(figur);
  check('„Spiegeln“ tauscht die Gesichtshälften: Brauen, Lider und Blickrichtung', p.face.browL === -0.5 && p.face.browR === 1 && p.face.eyeL === 0.35 && p.face.eyeR === 0.75 && p.face.gazeX === -1 && p.face.mouthOpen === 1, JSON.stringify(p.face));

  // Grundposen bringen ihre Hände mit und lassen das Gesicht stehen
  const gesicht = p.face;
  await h.tid('preset-fight').click();
  await h.wait(120);
  p = await pose(figur);
  const kampf = !!p.hands && gleich(p.hands.l, p.hands.r) && p.hands.l.curl[2] === 1 && gleich(p.face, gesicht);
  await h.tid('preset-wave').click();
  await h.wait(120);
  p = await pose(figur);
  check(
    'Grundposen bringen ihre Handhaltung mit (Kampfstellung: Fäuste, Winken: offene rechte Hand) und lassen den Gesichtsausdruck stehen',
    kampf && !gleich(p.hands.l, p.hands.r) && p.hands.r.curl.every((v) => v < 0.1) && p.hands.l.curl[2] > 0.1 && gleich(p.face, gesicht),
    `Winken: rechts gekrümmt ${p.hands.r.curl.join(' / ')}, links ${p.hands.l.curl.join(' / ')}`,
  );
  const winken = p;
  await h.tid('pose-mirror').click();
  await h.wait(120);
  p = await pose(figur);
  check('„Pose spiegeln“ tauscht auch die Hände und spiegelt das Gesicht', gleich(p.hands.l, winken.hands.r) && gleich(p.hands.r, winken.hands.l) && p.face.browL === winken.face.browR && p.face.gazeX === -winken.face.gazeX);
  await h.tid('pose-copy').click();
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  const zweite = (await zustand(h)).auswahl[0];
  await h.tid('pose-paste').click();
  await h.wait(150);
  const eingefuegt = await pose(zweite);
  check('Kopieren und Einfügen überträgt Hände und Gesicht auf eine andere Figur', zweite !== figur && gleich(eingefuegt.hands, p.hands) && gleich(eingefuegt.face, p.face));
  await h.ev((id) => window.__previs.store.deleteNodes([id]), zweite);
  await zeile(page, figur).click();
  await h.wait(200);
  await h.tid('face-reset').click();
  await h.wait(120);
  const ohneGesicht = (await pose(figur)).face === undefined;
  await h.tid('face-preset-smile').click();
  await h.tid('pose-reset').click();
  await h.wait(120);
  p = await pose(figur);
  check('„Zurücksetzen“ im Gesicht führt zum neutralen Ausdruck; „Zurücksetzen“ der Pose zu lockeren Händen und neutralem Gesicht', ohneGesicht && p.face === undefined && gleich(p.hands.l, p.hands.r) && p.hands.l.curl[1] > 0.1 && p.hands.l.curl[1] < 0.6);

  // --- Pose-Export: Punkte liegen auf der Figur ------------------------------------------------------
  await h.tid('preset-tpose').click();
  await h.tid('hand-preset-spread').click();
  await h.wait(150);
  let x = await exportiere({ passes: NUR('pose', 'mask'), mask: { layers: [{ id: 'mask_figur', name: 'Figur', nodeIds: [figur] }], antialias: false } });
  let wer = person(x, figur);
  let zahlen = roh(x, figur);
  check(
    'Pose-JSON führt je Person 21 Punkte je Hand und 70 Gesichtspunkte – in den OpenPose-Feldern und mit Namen im Block „previs“',
    x.json.people.length === 1 && zahlen.pose_keypoints_2d.length === 54 && zahlen.hand_left_keypoints_2d.length === 63 && zahlen.hand_right_keypoints_2d.length === 63 && zahlen.face_keypoints_2d.length === 210 && x.json.previs.hands === 'HAND_21' && x.json.previs.face === 'FACE_70' && wer.handLeft.length === 21 && wer.handRight.length === 21 && wer.face.length === 70 && wer.handLeft[0].name === 'wrist' && wer.handLeft[8].name === 'index_tip' && wer.handLeft[20].name === 'pinky_tip',
    `${zahlen.hand_left_keypoints_2d.length} + ${zahlen.hand_right_keypoints_2d.length} + ${zahlen.face_keypoints_2d.length} Zahlen`,
  );
  const felderGleich = (feld2d, punkte) =>
    punkte.every((k, i) => (k.state === 'visible' ? Math.abs(feld2d[i * 3] - k.x) < 0.002 && Math.abs(feld2d[i * 3 + 1] - k.y) < 0.002 && feld2d[i * 3 + 2] === 1 : feld2d[i * 3] === 0 && feld2d[i * 3 + 1] === 0 && feld2d[i * 3 + 2] === 0));
  check(
    'Die OpenPose-Felder und der Block „previs“ nennen dieselben Punkte; alle sind sichtbar (Verdeckung „keine“)',
    felderGleich(zahlen.hand_left_keypoints_2d, wer.handLeft) && felderGleich(zahlen.hand_right_keypoints_2d, wer.handRight) && felderGleich(zahlen.face_keypoints_2d, wer.face) && sichtbar(wer.handLeft) === 21 && sichtbar(wer.handRight) === 21 && sichtbar(wer.face) === 70,
  );
  let groesste = 0;
  for (const [seite, punkte] of [['l', wer.handLeft], ['r', wer.handRight]]) {
    const welt = await A(page, 'handWelt', figur, seite);
    welt.forEach((ort, i) => {
      const soll = H.projiziere(x.meta.camera.frames[0], x.width, x.height, ort);
      groesste = Math.max(groesste, Math.hypot(punkte[i].x - soll[0], punkte[i].y - soll[1]));
    });
  }
  const koerper = wer.keypoints;
  check(
    'Die Handpunkte liegen auf den Fingergelenken der Figur (Projektion mit den Kameradaten aus metadata.json); Punkt 0 ist das Handgelenk des Körpers',
    groesste < 0.75 && Math.hypot(wer.handLeft[0].x - koerper[7].x, wer.handLeft[0].y - koerper[7].y) < 0.01 && Math.hypot(wer.handRight[0].x - koerper[4].x, wer.handRight[0].y - koerper[4].y) < 0.01 && wer.handLeft[0].x > wer.handRight[0].x,
    `größte Abweichung ${groesste.toFixed(3)} px`,
  );
  const maske = H.lesePng(x.ex.files[x.namen.find((n) => n.startsWith('mask') && n.endsWith('.png'))]);
  const aufMaske = (k) => {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const px = Math.round(k.x - 0.5) + dx;
        const py = Math.round(k.y - 0.5) + dy;
        if (px >= 0 && py >= 0 && px < maske.width && py < maske.height && maske.data[(py * maske.width + px) * 4] > 127) return true;
      }
    }
    return false;
  };
  const handAuf = [...wer.handLeft, ...wer.handRight].filter(aufMaske).length;
  const gesichtAuf = wer.face.filter(aufMaske).length;
  check('Alle Hand- und Gesichtspunkte liegen auf der Maske der Figur', handAuf === 42 && gesichtAuf === 70, `${handAuf} von 42 Handpunkten, ${gesichtAuf} von 70 Gesichtspunkten`);
  const f = wer.face;
  const xMittel = (von, bis) => mittel(f.slice(von, bis + 1).map((k) => k.x));
  const yMittel = (von, bis) => mittel(f.slice(von, bis + 1).map((k) => k.y));
  check(
    'Das Gesicht ist richtig angeordnet: linkes Auge der Figur rechts im Bild, Brauen über den Augen, Nase darunter, dann Mund und Kinn; Nasenspitze und Pupillen passen zu Nase und Augen des Körpers',
    xMittel(42, 47) > xMittel(36, 41) + 5 && yMittel(22, 26) < yMittel(42, 47) && yMittel(17, 21) < yMittel(36, 41) && yMittel(36, 47) < f[30].y && f[30].y < yMittel(48, 59) && yMittel(48, 59) < f[8].y && Math.hypot(f[30].x - koerper[0].x, f[30].y - koerper[0].y) < 6 && Math.hypot(f[68].x - koerper[14].x, f[68].y - koerper[14].y) < 4 && Math.hypot(f[69].x - koerper[15].x, f[69].y - koerper[15].y) < 4,
    `Nasenspitze ${Math.hypot(f[30].x - koerper[0].x, f[30].y - koerper[0].y).toFixed(1)} px von der Nase des Körpers, Pupillen ${Math.hypot(f[68].x - koerper[14].x, f[68].y - koerper[14].y).toFixed(1)} und ${Math.hypot(f[69].x - koerper[15].x, f[69].y - koerper[15].y).toFixed(1)} px von den Augen`,
  );

  // --- Schalter: Hände, Gesicht, Pupillen -----------------------------------------------------------
  const ganz = await exportiere();
  const ohneHaende = await exportiere({ pose: { hands: false } });
  const ohneGesichtX = await exportiere({ pose: { face: false } });
  const ohnePupillen = await exportiere({ pose: { pupils: false } });
  const nurKoerper = await exportiere({ pose: { hands: false, face: false } });
  const zahlenVon = (e) => roh(e, figur);
  check(
    'Hände abgeschaltet: leere Handfelder, „previs.hands“ ist null, das Gesicht bleibt',
    zahlenVon(ohneHaende).hand_left_keypoints_2d.length === 0 && zahlenVon(ohneHaende).hand_right_keypoints_2d.length === 0 && zahlenVon(ohneHaende).face_keypoints_2d.length === 210 && ohneHaende.json.previs.hands === null && person(ohneHaende, figur).handLeft === undefined && ohneHaende.meta.passes.pose.hands === null && !!ohneHaende.meta.passes.pose.face,
  );
  check(
    'Gesicht abgeschaltet: leeres Gesichtsfeld, „previs.face“ ist null, die Hände bleiben',
    zahlenVon(ohneGesichtX).face_keypoints_2d.length === 0 && zahlenVon(ohneGesichtX).hand_left_keypoints_2d.length === 63 && ohneGesichtX.json.previs.face === null && person(ohneGesichtX, figur).face === undefined && ohneGesichtX.meta.passes.pose.face === null && !!ohneGesichtX.meta.passes.pose.hands,
  );
  check(
    'Pupillen abgeschaltet: 68 statt 70 Gesichtspunkte (wie DWPose), die übrigen Punkte bleiben gleich',
    zahlenVon(ohnePupillen).face_keypoints_2d.length === 204 && ohnePupillen.json.previs.face === 'FACE_68' && ohnePupillen.meta.passes.pose.face.points === 68 && ohnePupillen.meta.passes.pose.face.pupils === false && gleich(zahlenVon(ohnePupillen).face_keypoints_2d, zahlenVon(ganz).face_keypoints_2d.slice(0, 204)),
    ohnePupillen.meta.passes.pose.face.topology,
  );
  check(
    'Die 18 Körperpunkte sind in allen Fassungen dieselben',
    [ohneHaende, ohneGesichtX, ohnePupillen, nurKoerper].every((e) => gleich(zahlenVon(e).pose_keypoints_2d, zahlenVon(ganz).pose_keypoints_2d)) && zahlenVon(nurKoerper).hand_left_keypoints_2d.length === 0 && zahlenVon(nurKoerper).face_keypoints_2d.length === 0,
  );
  // Das Bild ändert sich nur dort, wo Hand- und Gesichtspunkte und die Handlinien liegen.
  const regel = ganz.meta.passes.pose;
  const ganzPerson = person(ganz, figur);
  let anders = 0;
  let fremd = 0;
  for (let py = 0; py < ganz.height; py++) {
    for (let px = 0; px < ganz.width; px++) {
      const j = (py * ganz.width + px) * 4;
      if (ganz.bild.data[j] === nurKoerper.bild.data[j] && ganz.bild.data[j + 1] === nurKoerper.bild.data[j + 1] && ganz.bild.data[j + 2] === nurKoerper.bild.data[j + 2]) continue;
      anders++;
      const nah =
        ganzPerson.face.some((k) => Math.hypot(k.x - (px + 0.5), k.y - (py + 0.5)) <= regel.face.pointRadiusPx + 1.5) ||
        [ganzPerson.handLeft, ganzPerson.handRight].some(
          (hand) => hand.some((k) => Math.hypot(k.x - (px + 0.5), k.y - (py + 0.5)) <= regel.hands.pointRadiusPx + 1.5) || regel.hands.edges.some((kante) => H.abstandZurStrecke(px + 0.5, py + 0.5, hand[kante.from], hand[kante.to]) <= regel.hands.lineWidthPx / 2 + 1.5),
        );
      if (!nah) fremd++;
    }
  }
  check('Hände und Gesicht verändern das Pose-Bild nur an ihren Punkten und Linien; der Körper wird gezeichnet wie zuvor', anders > 500 && fremd === 0, `${anders} geänderte Bildpunkte, ${fremd} davon abseits von Hand und Gesicht`);
  check(
    'metadata.json beschreibt Hände und Gesicht: Punktnamen, 20 Verbindungen mit Farben, Gruppen der Gesichtspunkte; die Figur ist mit Händen und Gesicht geführt',
    regel.hands.topology === 'OpenPose HAND_21' && regel.hands.keypoints.length === 21 && regel.hands.edges.length === 20 && gleich(regel.hands.edges[0].color, [255, 0, 0]) && gleich(regel.hands.pointColor, [0, 0, 255]) && regel.face.topology === 'OpenPose FACE_70' && gleich(regel.face.groups.lipsOuter, [48, 59]) && gleich(regel.face.pointColor, [255, 255, 255]) && regel.people[0].hands === true && regel.people[0].face === true,
    `Linienbreite ${regel.hands.lineWidthPx} px, Punktradius Hand ${regel.hands.pointRadiusPx} px, Gesicht ${regel.face.pointRadiusPx} px`,
  );

  // --- Farben und Zeichenreihenfolge in Nahaufnahmen -------------------------------------------------
  const handgelenk = await A(page, 'gelenkWelt', figur, 'hand_l');
  const handMitte = [handgelenk[0] + 0.09, handgelenk[1], handgelenk[2]];
  await stelleKamera([handMitte[0], handMitte[1] + 0.55, handMitte[2] + 0.05], handMitte);
  x = await exportiere();
  let e = H.pruefePoseBild(x.bild, x.json, x.meta.passes.pose);
  ablegenBild('pose-hand.png', x.png);
  check(
    'Nahaufnahme der linken Hand: Jeder frei liegende Handpunkt ist blau, jede der 20 Verbindungen trägt ihre dokumentierte Farbe (Verlauf von Rot am Daumen bis Magenta am kleinen Finger)',
    e.hand[0] >= 18 && e.hand[1] === e.hand[0] && e.linie[0] >= 18 && e.linie[1] === e.linie[0],
    `${e.hand[1]} von ${e.hand[0]} Punkten, ${e.linie[1]} von ${e.linie[0]} Linien${e.falsch.length ? ' · ' + e.falsch.slice(0, 3).join(' · ') : ''}`,
  );
  const kopf = await A(page, 'gelenkWelt', figur, 'head');
  const kopfMitte = [kopf[0], kopf[1] + 0.1, kopf[2]];
  const NAH = [[kopfMitte[0], kopfMitte[1], kopfMitte[2] + 0.9], kopfMitte];
  await stelleKamera(...NAH);
  x = await exportiere();
  e = H.pruefePoseBild(x.bild, x.json, x.meta.passes.pose);
  ablegenBild('pose-gesicht.png', x.png);
  check(
    'Nahaufnahme des Kopfes: Jeder frei liegende Gesichtspunkt ist weiß; die Gesichtspunkte liegen über den Körperpunkten',
    e.gesicht[0] >= 40 && e.gesicht[1] === e.gesicht[0] && e.körper[1] === e.körper[0],
    `${e.gesicht[1]} von ${e.gesicht[0]} Gesichtspunkten, ${e.körper[1]} von ${e.körper[0]} Körperpunkten${e.falsch.length ? ' · ' + e.falsch.slice(0, 3).join(' · ') : ''}`,
  );

  // --- Der Gesichtsausdruck bewegt die Punkte --------------------------------------------------------
  const gesichtBei = async (werte) => {
    await h.tid('face-preset-neutral').click();
    for (const [name, wert] of Object.entries(werte)) await feld(h, `face-${name}`, wert);
    return person(await exportiere(), figur).face;
  };
  const ruhe = await gesichtBei({});
  const ver = (a, b, von, bis) => Math.max(...a.slice(von, bis + 1).map((k, i) => Math.hypot(k.x - b[von + i].x, k.y - b[von + i].y)));
  let g = await gesichtBei({ mouthOpen: 1 });
  const spalt = (punkte) => punkte[66].y - punkte[62].y;
  check(
    '„Mund öffnen“ senkt Unterlippe und Kinn; Augen, Brauen und Nase bleiben',
    spalt(g) > spalt(ruhe) + 15 && g[8].y > ruhe[8].y + 10 && ver(g, ruhe, 17, 47) < 0.01,
    `Lippenspalt ${spalt(ruhe).toFixed(1)} → ${spalt(g).toFixed(1)} px, Kinn ${(g[8].y - ruhe[8].y).toFixed(1)} px tiefer`,
  );
  g = await gesichtBei({ smile: 1 });
  const laecheln = [ruhe[48].y - g[48].y, ruhe[54].y - g[54].y, g[54].x - g[48].x - (ruhe[54].x - ruhe[48].x)];
  g = await gesichtBei({ smile: -1 });
  check(
    '„Mundwinkel“ hebt die Mundwinkel zum Lächeln und zieht sie breiter; negative Werte senken sie',
    laecheln[0] > 3 && laecheln[1] > 3 && laecheln[2] > 2 && g[48].y > ruhe[48].y + 2 && g[54].y > ruhe[54].y + 2,
    `Mundwinkel ${laecheln[0].toFixed(1)} und ${laecheln[1].toFixed(1)} px höher, Mund ${laecheln[2].toFixed(1)} px breiter`,
  );
  g = await gesichtBei({ pucker: 1 });
  check('„Lippen spitzen“ macht den Mund schmaler', g[54].x - g[48].x < (ruhe[54].x - ruhe[48].x) * 0.8, `Mundbreite ${(ruhe[54].x - ruhe[48].x).toFixed(1)} → ${(g[54].x - g[48].x).toFixed(1)} px`);
  g = await gesichtBei({ browL: 1 });
  const yVon = (punkte, von, bis) => mittel(punkte.slice(von, bis + 1).map((k) => k.y));
  check(
    '„Braue links“ hebt nur die linke Braue der Figur (im Bild rechts)',
    yVon(ruhe, 22, 26) - yVon(g, 22, 26) > 3 && ver(g, ruhe, 17, 21) < 0.01 && ver(g, ruhe, 27, 67) < 0.01,
    `${(yVon(ruhe, 22, 26) - yVon(g, 22, 26)).toFixed(1)} px höher`,
  );
  g = await gesichtBei({ eyeL: 1 });
  const lid = (punkte, oben, unten) => punkte[unten].y - punkte[oben].y;
  check(
    '„Lid links“ schließt nur das linke Auge',
    lid(ruhe, 44, 46) > 4 && lid(g, 44, 46) < 2.5 && Math.abs(lid(g, 38, 40) - lid(ruhe, 38, 40)) < 0.01,
    `Lidspalt links ${lid(ruhe, 44, 46).toFixed(1)} → ${lid(g, 44, 46).toFixed(1)} px, rechts ${lid(g, 38, 40).toFixed(1)} px`,
  );
  g = await gesichtBei({ gazeX: 1, gazeY: 1 });
  const blick = [g[68].x - ruhe[68].x, g[69].x - ruhe[69].x, ruhe[68].y - g[68].y, ruhe[69].y - g[69].y];
  check(
    '„Blick“ verschiebt nur die beiden Pupillen – beide in dieselbe Richtung',
    Math.abs(blick[0]) > 2 && Math.sign(blick[0]) === Math.sign(blick[1]) && Math.abs(blick[0] - blick[1]) < 0.5 && blick[2] > 1 && Math.abs(blick[2] - blick[3]) < 0.5 && ver(g, ruhe, 0, 67) < 0.01,
    `Pupillen ${blick[0].toFixed(1)} px zur Seite, ${blick[2].toFixed(1)} px nach oben`,
  );
  await h.tid('face-preset-neutral').click();

  // --- Verdeckung ------------------------------------------------------------------------------------
  await stelleKamera(...VORN);
  const alleVorn = person(await exportiere({ pose: { occlusion: 'all' } }), figur);
  check(
    'Verdeckung „alle“ von vorn: Das Gesicht ist ganz zu sehen, beide Hände gleich weit (die hinteren Finger liegen hinter den vorderen)',
    sichtbar(alleVorn.face) === 70 && Math.abs(sichtbar(alleVorn.handLeft) - sichtbar(alleVorn.handRight)) <= 2 && sichtbar(alleVorn.handLeft) >= 5 && sichtbar(alleVorn.handLeft) < 21,
    `${sichtbar(alleVorn.face)} Gesichtspunkte, ${sichtbar(alleVorn.handLeft)} und ${sichtbar(alleVorn.handRight)} Handpunkte sichtbar`,
  );
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.wait(300);
  const wand = (await zustand(h)).auswahl[0];
  await h.ev(
    ([id, ort]) =>
      window.__previs.store.updateNode(id, 'Wand stellen', (n) => {
        n.transform.position = ort;
        n.transform.scale = [0.5, 0.5, 0.1];
      }),
    // auf der Sichtlinie von der Kamera zur Hand, 0,6 m vor der Figur
    [wand, [handMitte[0] * (4 / 4.6), 1.0 + (handMitte[1] - 1.0) * (4 / 4.6), 0.6]],
  );
  await h.wait(150);
  const mitWand = {};
  for (const regelName of ['all', 'face', 'none']) mitWand[regelName] = person(await exportiere({ pose: { occlusion: regelName } }), figur);
  check(
    'Ein Kasten vor der linken Hand: Bei „alle“ entfallen ihre 21 Punkte, die rechte Hand bleibt; bei „Gesicht“ und „keine“ werden Handpunkte nicht geprüft',
    sichtbar(mitWand.all.handLeft) === 0 && mitWand.all.handLeft.every((k) => k.state === 'occluded') && sichtbar(mitWand.all.handRight) === sichtbar(alleVorn.handRight) && sichtbar(mitWand.face.handLeft) === 21 && sichtbar(mitWand.none.handLeft) === 21,
    `links sichtbar: alle ${sichtbar(mitWand.all.handLeft)}, Gesicht ${sichtbar(mitWand.face.handLeft)}, keine ${sichtbar(mitWand.none.handLeft)}`,
  );
  await h.ev((id) => window.__previs.store.deleteNodes([id]), wand);
  await stelleKamera([0, 1.0, -4.6], [0, 0.95, 0]);
  const hinten = {};
  for (const regelName of ['face', 'none']) hinten[regelName] = await exportiere({ pose: { occlusion: regelName } });
  const hintenWer = person(hinten.face, figur);
  e = H.pruefePoseBild(hinten.face.bild, hinten.face.json, hinten.face.meta.passes.pose);
  check(
    'Von hinten mit Verdeckung „Gesicht“: Kein Gesichtspunkt wird gezeichnet (alle verdeckt), die Hände bleiben; bei „keine“ erscheinen alle 70',
    sichtbar(hintenWer.face) === 0 && hintenWer.face.every((k) => k.state === 'occluded') && roh(hinten.face, figur).face_keypoints_2d.every((v, i) => i % 3 !== 2 || v === 0) && sichtbar(hintenWer.handLeft) === 21 && sichtbar(hintenWer.handRight) === 21 && sichtbar(person(hinten.none, figur).face) === 70 && e.gesicht[0] === 0 && e.richtig === e.geprueft,
    `${sichtbar(hintenWer.face)} Gesichtspunkte sichtbar, ${sichtbar(hintenWer.handLeft) + sichtbar(hintenWer.handRight)} Handpunkte`,
  );
  await stelleKamera(...VORN);

  // --- Anzeige im Viewport ---------------------------------------------------------------------------
  await h.ev(() => window.__previs.store.clearSelection());
  await h.ev(([ort, ziel]) => {
    const c = window.__previs.controller;
    const cam = c.currentCamera;
    cam.position.set(ort[0], ort[1], ort[2]);
    cam.lookAt(ziel[0], ziel[1], ziel[2]);
    cam.updateMatrixWorld(true);
    if (c.orbit) {
      c.orbit.target.set(ziel[0], ziel[1], ziel[2]);
      if (c.orbit.update) c.orbit.update();
    }
    if (c.requestRender) c.requestRender();
  }, [[kopfMitte[0] + 0.2, kopfMitte[1] + 0.05, kopfMitte[2] + 0.8], kopfMitte]);
  await h.wait(400);
  const schirm = async () => H.lesePng(await h.tid('viewport-surface').screenshot());
  const unterschied = (a, b) => {
    let n = 0;
    for (let i = 0; i < a.data.length; i += 4) if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 60) n++;
    return n;
  };
  const UEBERRASCHT = { mouthOpen: 0.6, smile: 0, pucker: 0.35, browL: 1, browR: 1, eyeL: 0, eyeR: 0, gazeX: 0, gazeY: 0 };
  const setzeGesicht = async (ausdruck) => {
    await h.ev(
      ([id, face]) =>
        window.__previs.store.updateNode(id, 'Gesicht', (n) => {
          if (face) n.pose.face = face;
          else delete n.pose.face;
        }),
      [figur, ausdruck],
    );
    await h.wait(250);
  };
  const skelettAn = await h.ev(() => window.__previs.store.useStore.getState().view.skeleton);
  if (skelettAn) await h.tid('view-skeleton').click();
  await h.wait(200);
  const ohne0 = await schirm();
  await setzeGesicht(UEBERRASCHT);
  const ohne1 = await schirm();
  await setzeGesicht(null);
  await h.tid('view-skeleton').click();
  await h.wait(250);
  const mit0 = await schirm();
  await setzeGesicht(UEBERRASCHT);
  const mit1 = await schirm();
  await setzeGesicht(null);
  check(
    'Skelettansicht im Viewport: Finger und Gesichtslinien werden gezeichnet und folgen dem Ausdruck; ohne Skelettansicht bleibt der Kopf unverändert (er ist starr)',
    unterschied(ohne0, mit0) > 300 && unterschied(mit0, mit1) > 60 && unterschied(ohne0, ohne1) === 0,
    `Skelettansicht an/aus: ${unterschied(ohne0, mit0)} Bildpunkte; Ausdruck geändert: ${unterschied(mit0, mit1)} mit, ${unterschied(ohne0, ohne1)} ohne Skelettansicht`,
  );
  await h.tid('view-skeleton').click();

  // --- Hände und Gesicht in Keyframes ----------------------------------------------------------------
  await zeile(page, figur).click();
  await h.wait(200);
  await feld(h, 'frame-field', 0);
  await h.tid('hand-preset-flat').click();
  await h.tid('key-pose').click();
  await feld(h, 'frame-field', 24);
  await h.tid('hand-preset-fist').click();
  await h.tid('face-preset-laugh').click();
  await h.wait(150);
  await h.tid('key-pose').click();
  await h.wait(150);
  const verlauf = [];
  for (const frame of [0, 12, 24]) {
    await feld(h, 'frame-field', frame);
    const a = (await A(page, 'ausgewertet', figur)).pose;
    verlauf.push({ kruemmung: a.hands?.l?.curl[2] ?? 0, mund: a.face?.mouthOpen ?? 0, spitze: (await spitzen(figur, 'l'))[2] });
  }
  check(
    'Pose-Keyframes blenden Hände und Gesicht über: flache Hand → Faust, neutral → Lachen',
    verlauf[0].kruemmung === 0 && verlauf[2].kruemmung === 1 && Math.abs(verlauf[1].kruemmung - 0.5) < 0.05 && verlauf[0].mund === 0 && verlauf[1].mund > 0.1 && verlauf[1].mund < verlauf[2].mund - 0.1 && verlauf[1].spitze < verlauf[0].spitze - 0.01 && verlauf[1].spitze > verlauf[2].spitze + 0.01,
    `Mittelfinger bei Frame 0 / 12 / 24: Krümmung ${verlauf.map((v) => v.kruemmung.toFixed(2)).join(' / ')}, Spitze ${cm(verlauf.map((v) => v.spitze))} cm; Mund ${verlauf.map((v) => v.mund.toFixed(2)).join(' / ')}`,
  );
  const folge = await h.exportiere({ range: { mode: 'custom', startFrame: 0, endFrame: 24 }, passes: NUR('pose'), multiCamera: false, pose: { lineScale: 1, includeMappedAssets: true, writeJson: true, occlusion: 'none', hands: true, face: true, pupils: true } }, { width: 640, height: 360 });
  const reihe = [];
  for (let frame = 0; frame <= 24; frame++) {
    const daten = json(folge.files[`pose_keypoints/frame_${String(frame).padStart(6, '0')}.json`]).previs.people[0];
    reihe.push({ hand: Math.hypot(daten.handLeft[12].x - daten.handLeft[0].x, daten.handLeft[12].y - daten.handLeft[0].y), mund: daten.face[66].y - daten.face[62].y });
  }
  const steigt = (werte) => werte.every((v, i) => i === 0 || v >= werte[i - 1] - 1e-6);
  check(
    'Bildfolge: Über 25 Frames schließt sich die Hand, und der Mund öffnet sich stetig',
    reihe.length === 25 && reihe[0].hand > reihe[12].hand + 1 && reihe[12].hand > reihe[24].hand + 1 && reihe[0].hand > reihe[24].hand * 1.5 && steigt(reihe.map((r) => r.mund)) && reihe[24].mund > reihe[0].mund + 1,
    `Abstand Mittelfingerspitze – Handgelenk bei Frame 0 / 12 / 24: ${[0, 12, 24].map((n) => reihe[n]?.hand.toFixed(1)).join(' / ')} px, Lippenspalt ${reihe[0].mund.toFixed(1)} → ${reihe[24].mund.toFixed(1)} px`,
  );

  // --- Projektdatei ----------------------------------------------------------------------------------
  await h.ev(() => window.__previs.exportFlow.updateExportSettings((s) => void ((s.pose.pupils = false), (s.pose.hands = true), (s.pose.face = true))));
  const vorher = await A(page, 'dokument');
  await speichernUndOeffnen(page, h, 'Handprobe');
  const nachher = await A(page, 'dokument');
  const diff = H.vergleiche(vorher, nachher);
  const spurPose = Object.values(nachher.tracks).find((t) => t.nodeId === figur && t.channel === 'pose');
  check(
    'Speichern und Öffnen erhält Hände und Gesicht in Pose und Keyframes sowie die Schalter des Pose-Exports',
    diff.length === 0 && spurPose?.keys.length === 2 && spurPose.keys[1].value.hands.l.curl[2] === 1 && spurPose.keys[1].value.face.mouthOpen > 0.3 && nachher.exportSettings.pose.pupils === false && nachher.exportSettings.pose.hands === true,
    diff.slice(0, 3).join('; '),
  );

  // --- Importiertes Modell mit Fingerknochen ---------------------------------------------------------
  await neuesProjekt(h);
  await h.ev(() => {
    window.__previs.store.commit('Auflösung', (d) => {
      d.output.aspect = '16:9';
      d.output.width = 1280;
      d.output.height = 720;
    });
  });
  const kamera2 = (await A(page, 'knoten')).find((n) => n.type === 'camera').id;
  const stelleKamera2 = async (ort, ziel) => {
    await h.ev(
      ([id, o, z]) =>
        window.__previs.store.updateNode(id, 'Kamera stellen', (n) => {
          n.transform.position = o;
          n.useTarget = true;
          n.target = z;
          n.fov = 30;
        }),
      [kamera2, ort, ziel],
    );
    await h.wait(120);
  };
  await stelleKamera2([0, 1.1, 5.4], [0, 0.95, 0]);
  const K = (n) => `mixamorig${n}`;
  let stand1 = await ablegen(page, h, [{ name: 'fingerfigur.glb', daten: glbMitFingern(fs.readFileSync(path.join(BEISPIELE, 'blockfigur.glb'))) }]);
  const fingerAsset = stand1.assets.find((a) => a.name === 'fingerfigur');
  const fingerfigur = stand1.instanzen.find((i) => i.assetId === fingerAsset?.id)?.id;
  const fingerPlaetze = Object.keys(fingerAsset?.zuordnung ?? {}).filter((slot) => /^(thumb|index|middle|ring|pinky)[123]_[lr]$/.test(slot));
  check(
    'Import eines Modells mit Fingerknochen (Benennung wie Mixamo): Der Import läuft fehlerfrei, das Skelett gilt als Humanoid, alle 30 Fingerglieder sind zugeordnet',
    stand1.berichte.every((b) => !b.fehler) && fingerAsset?.skelett === 'humanoid' && fingerAsset.knochen.length === 62 && fingerPlaetze.length === 30 && fingerAsset.zuordnung.index1_l === K('LeftHandIndex1') && fingerAsset.zuordnung.thumb3_r === K('RightHandThumb3') && fingerAsset.zuordnung.pinky2_l === K('LeftHandPinky2') && !Object.values(fingerAsset.zuordnung).some((name) => /4$/.test(name)),
    `${fingerAsset?.knochen.length} Knochen, ${fingerPlaetze.length} Fingerglieder zugeordnet`,
  );
  stand1 = await ablegen(page, h, [path.join(BEISPIELE, 'blockfigur.glb')]);
  const blockAsset = stand1.assets.find((a) => a.name === 'blockfigur');
  const blockfigur = stand1.instanzen.find((i) => i.assetId === blockAsset?.id)?.id;
  await h.ev(([a, b]) => {
    window.__previs.store.updateNode(a, 'Stellen', (n) => void (n.transform.position = [-0.9, 0, 0]));
    window.__previs.store.updateNode(b, 'Stellen', (n) => void (n.transform.position = [0.9, 0, 0]));
  }, [fingerfigur, blockfigur]);
  await h.wait(200);
  const handPunkteVon = async (id, seite) => {
    const S = seite === 'l' ? 'Left' : 'Right';
    const orte = [await A(page, 'knochenWelt', id, K(`${S}Hand`))];
    for (const finger of FINGER_NAMEN) for (const glied of [1, 2, 3, 4]) orte.push(await A(page, 'knochenWelt', id, K(`${S}Hand${finger}${glied}`)));
    return orte;
  };
  const abweichungHand = async (ex, id) => {
    let max = 0;
    for (const [seite, punkte] of [['l', person(ex, id).handLeft], ['r', person(ex, id).handRight]]) {
      const orte = await handPunkteVon(id, seite);
      orte.forEach((ort, i) => {
        if (punkte[i].state !== 'visible') return;
        const soll = H.projiziere(ex.meta.camera.frames[0], ex.width, ex.height, ort);
        max = Math.max(max, Math.hypot(punkte[i].x - soll[0], punkte[i].y - soll[1]));
      });
    }
    return max;
  };
  x = await exportiere();
  let mitFingern = person(x, fingerfigur);
  const ohneFinger = person(x, blockfigur);
  let abw = mitFingern?.handLeft ? await abweichungHand(x, fingerfigur) : Infinity;
  check(
    'Pose-Export: Das Modell mit Fingerknochen liefert 21 Punkte je Hand auf seinen Knochen (Spitze = Endglied); ein Modell ohne Fingerknochen liefert keine Handpunkte; Gesichtspunkte liefert keins von beiden',
    x.json.people.length === 2 && sichtbar(mitFingern?.handLeft) === 21 && sichtbar(mitFingern?.handRight) === 21 && abw < 0.75 && roh(x, fingerfigur).hand_left_keypoints_2d.length === 63 && mitFingern.face === undefined && roh(x, fingerfigur).face_keypoints_2d.length === 0 && ohneFinger.handLeft === undefined && roh(x, blockfigur).hand_left_keypoints_2d.length === 0 && roh(x, blockfigur).hand_right_keypoints_2d.length === 0,
    `größte Abweichung ${abw.toFixed(3)} px`,
  );
  const leute = x.meta.passes.pose.people;
  check(
    'metadata.json führt je Person, ob Hände und Gesicht geliefert werden',
    leute.find((l) => l.id === fingerfigur)?.hands === true && leute.find((l) => l.id === fingerfigur)?.face === false && leute.find((l) => l.id === blockfigur)?.hands === false,
    leute.map((l) => `${l.name}: Hände ${l.hands ? 'ja' : 'nein'}, Gesicht ${l.face ? 'ja' : 'nein'}`).join(' · '),
  );
  const handOrt = await A(page, 'knochenWelt', fingerfigur, K('LeftHand'));
  const FERN = [[0, 1.1, 5.4], [0, 0.95, 0]];
  await stelleKamera2([handOrt[0] + 0.08, handOrt[1] + 0.5, handOrt[2] + 0.05], [handOrt[0] + 0.08, handOrt[1], handOrt[2]]);
  const nah = await exportiere();
  ablegenBild('pose-hand-import.png', nah.png);
  e = H.pruefePoseBild(nah.bild, nah.json, nah.meta.passes.pose);
  check(
    'Nahaufnahme: Im Pose-Bild tragen die Handpunkte und -linien des importierten Modells die dokumentierten Farben',
    e.hand[0] >= 18 && e.linie[0] >= 18 && e.richtig === e.geprueft,
    `${e.hand[1]} von ${e.hand[0]} Punkten, ${e.linie[1]} von ${e.linie[0]} Linien${e.falsch.length ? ' · ' + e.falsch.slice(0, 3).join(' · ') : ''}`,
  );
  await stelleKamera2(...FERN);

  // Zuordnung von Hand: Fingerglieder sind freiwillig
  await zeile(page, fingerfigur).click();
  await h.wait(200);
  await h.tid('rigmap-open').click();
  await h.wait(250);
  const zahl = async (seite) => (await h.tid(`rigmap-fingers-${seite}-count`).innerText()).replace(/\s+/g, ' ').trim();
  const offenVorher = await h.tid('rigmap-fingers-l').evaluate((el) => el.open);
  const zaehlung = [await zahl('l'), await zahl('r')];
  if (!(await h.tid('rigmap-fingers-r').evaluate((el) => el.open))) await h.tid('rigmap-fingers-r').locator('summary').click();
  await h.wait(120);
  const vorgabe = await h.tid('rigmap-pinky3_r').inputValue();
  await h.tid('rigmap-pinky3_r').selectOption('');
  await h.wait(150);
  check(
    'Zuordnungsdialog: Die Finger stehen in zwei zugeklappten Gruppen mit Zähler; ein gelöstes Fingerglied lässt die Zuordnung vollständig',
    offenVorher === false && zaehlung.every((t) => /15 von 15/.test(t)) && vorgabe === K('RightHandPinky3') && /14 von 15/.test(await zahl('r')) && (await h.tid('rigmap-status').getAttribute('data-rig')) === 'humanoid',
    `${zaehlung.join(' · ')} → ${await zahl('r')}`,
  );
  await h.tid('rigmap-apply').click();
  await h.wait(300);
  x = await exportiere();
  mitFingern = person(x, fingerfigur);
  check(
    'Ohne das Endglied des kleinen Fingers fehlen genau dessen Gelenk und Spitze; die übrigen 19 Punkte der Hand bleiben',
    sichtbar(mitFingern.handRight) === 19 && mitFingern.handRight[19].state === 'missing' && mitFingern.handRight[20].state === 'missing' && sichtbar(mitFingern.handLeft) === 21 && roh(x, fingerfigur).hand_right_keypoints_2d.length === 63 && roh(x, fingerfigur).hand_right_keypoints_2d.slice(57).every((v) => v === 0),
    `rechts ${sichtbar(mitFingern.handRight)} von 21 Punkten`,
  );
  // Ein gedrehter Fingerknochen nimmt seine Punkte mit
  const vorDrehung = person(x, fingerfigur).handLeft.map((k) => [k.x, k.y]);
  await h.tid('bone-select').selectOption(K('LeftHandIndex1'));
  await feld(h, 'bone-rot-2', 70);
  x = await exportiere();
  mitFingern = person(x, fingerfigur);
  abw = await abweichungHand(x, fingerfigur);
  const bewegt = mitFingern.handLeft.map((k, i) => Math.hypot(k.x - vorDrehung[i][0], k.y - vorDrehung[i][1]));
  check(
    'Ein gedrehter Fingerknochen des importierten Modells nimmt die folgenden Handpunkte mit; die anderen Finger bleiben',
    abw < 0.75 && bewegt[5] < 0.01 && bewegt[6] > 2 && bewegt[8] > bewegt[6] && [0, 1, 2, 3, 4, 9, 12, 16, 20].every((i) => bewegt[i] < 0.01),
    `Zeigefinger: Gelenke ${bewegt.slice(5, 9).map((v) => v.toFixed(1)).join(' / ')} px bewegt, Abweichung ${abw.toFixed(3)} px`,
  );
}

// ---------------------------------------------------------------------------------------------
// KI-Anbindung (MCP)
// ---------------------------------------------------------------------------------------------

/** Alle Dateien unterhalb eines Ordners, mit Schrägstrichen und sortiert. */
function dateienUnter(ordner, vor = '') {
  return fs
    .readdirSync(ordner, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? dateienUnter(path.join(ordner, e.name), `${vor}${e.name}/`) : [`${vor}${e.name}`]))
    .sort();
}

/**
 * Der echte Editor im Browser, ein echter MCP-Serverprozess und ein MCP-Client des offiziellen SDK:
 * derselbe Weg, den ChatGPT und Claude nehmen.
 */
async function ki(page, h, check) {
  const { pathToFileURL } = require('url');
  const { parseArgs, run, VERSION } = await import(pathToFileURL(path.join(H.ROOT, 'mcp', 'previs-mcp.mjs')).href);
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');

  const text = async (id) => (await h.tid(id).innerText()).replace(/\s+/g, ' ').trim();
  const schalter = (id) => page.locator('label.toggle', { has: page.locator(`[data-testid="${id}"]`) });
  const zeigt = (zustand, timeout = 30000) => page.waitForSelector(`[data-testid="mcp-status"][data-status="${zustand}"]`, { timeout });
  const lampe = () => h.tid('mcp-indicator').getAttribute('data-status');
  const verbunden = (seite = page, timeout = 30000) => seite.waitForFunction(() => window.__previs.mcp.getLinkState().status === 'connected', null, { timeout });
  /** Vergebliche Verbindungsversuche (kein Server) meldet der Browser in der Konsole; das sind keine Fehler der Anwendung. */
  const erwarteteNetzfehler = () => {
    for (let i = h.konsole.length - 1; i >= 0; i--) if (/WebSocket connection to|Failed to load resource|net::ERR_/.test(h.konsole[i])) h.konsole.splice(i, 1);
  };
  const editor = () =>
    h.ev(() => {
      const P = window.__previs;
      const s = P.store.useStore.getState();
      return {
        name: s.doc.meta.name,
        knoten: Object.values(s.doc.nodes).map((n) => ({ id: n.id, name: n.name, type: n.type })),
        verlauf: s.past.map((e) => e.label),
        wiederholbar: s.future.length,
        auswahl: s.selection,
        ansicht: s.viewMode,
        frame: P.store.currentFrame(s),
        ungespeichert: P.store.isDirty(),
        export: JSON.stringify(s.doc.exportSettings),
        spuren: Object.keys(s.doc.tracks).length,
      };
    });
  const baum = async () => (await page.locator('[data-testid="tree-row"]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  const idVon = async (name) => (await editor()).knoten.find((n) => n.name === name)?.id;
  const bilderAblage = process.env.PREVIS_BILDER ? path.join(process.env.PREVIS_BILDER, 'ki') : null;
  if (bilderAblage) fs.mkdirSync(bilderAblage, { recursive: true });
  let bildNr = 0;

  /** Ruft ein Werkzeug über einen MCP-Client auf. */
  const rufe = async (client, name, args = {}, optionen = {}) => {
    let ergebnis;
    try {
      ergebnis = await client.callTool({ name, arguments: args }, { timeout: 240000, ...optionen });
    } catch (e) {
      return { fehler: true, text: e && e.message ? e.message : String(e), daten: null, bilder: [], texte: [] };
    }
    const texte = ergebnis.content.filter((b) => b.type === 'text').map((b) => b.text);
    const roh = ergebnis.content.filter((b) => b.type === 'image');
    if (bilderAblage) for (const b of roh) fs.writeFileSync(path.join(bilderAblage, `${String(++bildNr).padStart(2, '0')}-${name}.png`), Buffer.from(b.data, 'base64'));
    const fehler = ergebnis.isError === true;
    let daten = null;
    if (!fehler) {
      try {
        daten = JSON.parse(texte[0]);
      } catch {
        daten = null;
      }
    }
    return { fehler, text: texte[0] ?? '', daten, bilder: roh.map((b) => H.lesePng(b.data)), texte, mime: roh.map((b) => b.mimeType) };
  };
  /** Anteil der Pixel, die (fast) schwarz sind. */
  const schwarz = (bild) => H.zaehle(H.maske(bild, (r, g, b) => r + g + b < 24)) / (bild.width * bild.height);
  /** Anzahl deutlich verschiedener Farben – ein leeres oder einfarbiges Bild hat eine. */
  const farben = (bild) => {
    const menge = new Set();
    for (let i = 0; i < bild.data.length; i += 4) menge.add(((bild.data[i] >> 3) << 10) | ((bild.data[i + 1] >> 3) << 5) | (bild.data[i + 2] >> 3));
    return menge.size;
  };

  await neuesProjekt(h);
  await h.ev(() => window.__previs.mcp.updateMcpSettings({ enabled: false, address: '', key: '', readOnly: false }));
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-mcp-e2e-'));
  const protokoll = [];
  const starte = (editorPort = 0) => run(parseArgs(['--http', '--port', '0', '--editor-port', String(editorPort), '--dir', ordner]), { log: (m) => protokoll.push(m) });
  const clients = [];
  const verbinde = async (port, info, optionen) => {
    const client = new Client(info, optionen);
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    return client;
  };
  let server = null;
  let zweites = null;
  try {
    // --- Dialog: ausgeschaltet, kein Server, ungültige Adresse, verbunden --------------------------
    await h.tid('open-mcp').click();
    await page.waitForSelector('[data-testid="mcp-dialog"]');
    await zeigt('off');
    const hinweise = await text('mcp-dialog');
    check(
      'Der Dialog „KI-Anbindung (MCP)“ öffnet sich aus der Kopfleiste; die Verbindung ist zunächst ausgeschaltet',
      /Ausgeschaltet/.test(await text('mcp-status')) && (await lampe()) === 'off' && !(await h.tid('mcp-enabled').isChecked()) && (await h.tid('mcp-activity-empty').count()) === 1 && (await h.tid('mcp-address').getAttribute('placeholder')) === '127.0.0.1:8190' &&
        // Die Hinweise nennen beide Startwege – als lesbarer Text (kein Wort klebt an einem Befehl).
        hinweise.includes('eingetragen ist (node mcp/previs-mcp.mjs). Als HTTP-Adresse') && hinweise.includes('läuft er mit npm run mcp:http. Der Editor muss dabei geöffnet bleiben') && hinweise.includes('Einrichtung in Claude und ChatGPT: docs/MCP.md'),
      await text('mcp-status'),
    );
    await feld(h, 'mcp-address', '192.168.1.20:8190');
    const fremd = (await h.tid('mcp-remote-warning').count()) === 1 ? await text('mcp-remote-warning') : '';
    const leer = await freierPort();
    await feld(h, 'mcp-address', `127.0.0.1:${leer}`);
    const ohneWarnung = (await h.tid('mcp-remote-warning').count()) === 0;
    await schalter('mcp-enabled').click();
    await zeigt('waiting');
    const wartet = await text('mcp-status');
    check(
      'Ohne laufenden MCP-Server sagt der Dialog, wie er gestartet wird, und versucht es von selbst weiter; eine Adresse außerhalb dieses Rechners bekommt einen Hinweis',
      wartet.includes(`Unter 127.0.0.1:${leer} antwortet kein MCP-Server`) && wartet.includes('npm run mcp') && wartet.includes('Der nächste Versuch folgt von selbst') && (await h.tid('mcp-reconnect').count()) === 1 && (await lampe()) === 'waiting' && fremd.includes('zeigt nicht auf diesen Rechner') && ohneWarnung,
      wartet,
    );
    await feld(h, 'mcp-address', 'ftp://localhost');
    await zeigt('invalid');
    const ungueltig = await text('mcp-status');
    server = await starte();
    const editorPort = server.backend.editorPort;
    await feld(h, 'mcp-address', `127.0.0.1:${editorPort}`);
    await zeigt('connected');
    erwarteteNetzfehler();
    const stand1 = await (await fetch(`http://127.0.0.1:${editorPort}/status`)).json();
    const verbundenText = await text('mcp-status');
    check(
      'Mit der Adresse des Servers verbindet sich der Editor; der Dialog nennt Version, Übertragungsweg und die Ordner für Exporte und Projekte',
      ungueltig.length > 10 && verbundenText.includes(`Verbunden mit dem MCP-Server ${VERSION} unter 127.0.0.1:${editorPort} (HTTP)`) && (await text('mcp-folder-exports')) === path.join(ordner, 'exporte') && (await text('mcp-folder-projects')) === path.join(ordner, 'projekte') && (await lampe()) === 'connected' && stand1.editor.connected === true && stand1.editor.project === (await editor()).name,
      `ungültige Adresse: „${ungueltig}“ · ${verbundenText.slice(0, 90)}`,
    );
    await h.tid('mcp-close').click();
    await h.wait(150);

    // --- Ein Client des Stands 2026-07-28 baut eine Szene ------------------------------------------
    const client = await verbinde(server.port, { name: 'previs-e2e', title: 'Regie-KI', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
    const K = (name, args, optionen) => rufe(client, name, args, optionen);
    const werkzeuge = (await client.listTools()).tools;
    let r = await K('get_status');
    check(
      'Ein MCP-Client (Protokollstand 2026-07-28) sieht 30 Werkzeuge und den verbundenen Editor mit bereiter 3D-Ansicht',
      client.getNegotiatedProtocolVersion() === '2026-07-28' && werkzeuge.length === 30 && werkzeuge.every((w) => w.description && w.inputSchema && w.annotations) && r.daten.editor.connected === true && r.daten.editor.viewport_ready === true && r.daten.editor.read_only === false && r.daten.server.export_folder === path.join(ordner, 'exporte') && r.daten.server.transport === 'http',
      `Protokoll ${client.getNegotiatedProtocolVersion()}, ${werkzeuge.length} Werkzeuge, Editor ${r.daten.editor.app_version}`,
    );

    r = await K('new_project', { template: 'starter', name: 'KI-Szene', discard_changes: true });
    const groesse = await K('update_scene', { output: { width: 640, height: 360, aspect: '16:9' } });
    const neu = await K('add_objects', {
      objects: [
        { kind: 'chair', name: 'Stuhl', floor_position: [0, 0, 0] },
        { kind: 'figure', name: 'Anna', pose: 'sit', floor_position: [0, 0.45, 0.05] },
        { kind: 'figure', name: 'Ben', pose: 'wave', floor_position: [1.4, 0, 0.3], rotation_deg: [0, -40, 0], figure: { height: 1.9 } },
        { kind: 'light_spot', name: 'Spot', position: [2, 3.5, 2.5], light: { look_at: [0, 1, 0], intensity: 220 } },
      ],
    });
    let e = await editor();
    const zeilen = await baum();
    check(
      'new_project und add_objects wirken im Editor: Projektname, Objekte im Szenenbaum, ein Schritt „KI: Objekte hinzufügen“ im Verlauf',
      !r.fehler && !neu.fehler && e.name === 'KI-Szene' && (await h.tid('project-name').inputValue()) === 'KI-Szene' && ['Stuhl', 'Anna', 'Ben', 'Spot'].every((n) => zeilen.some((z) => z.includes(n))) && e.knoten.length === 8 &&
        JSON.stringify(e.verlauf) === JSON.stringify(['KI: Szene einstellen', 'KI: Objekte hinzufügen']) && (await h.tid('undo').getAttribute('aria-label')) === 'Rückgängig: KI: Objekte hinzufügen' && groesse.daten.output.width === 640 && e.auswahl.length === 0,
      `Baum: ${zeilen.join(' | ')} · Verlauf: ${e.verlauf.join(', ')}`,
    );
    const stuhl = await idVon('Stuhl');
    const anna = await idVon('Anna');
    const ben = await idVon('Ben');

    r = await K('get_objects', { ids: ['Stuhl', 'Anna', 'Ben'] });
    const [oStuhl, oAnna, oBen] = r.daten.objects;
    const handBen = await A(page, 'gelenkWelt', ben, 'hand_r');
    const kopfAnna = await A(page, 'gelenkWelt', anna, 'head');
    check(
      'floor_position stellt Objekte mit ihrer Unterkante auf die gewünschte Höhe (gemessen an der 3D-Szene); get_objects nennt Ausdehnung und Gelenkpositionen wie die 3D-Ansicht',
      Math.abs(oStuhl.bounds.min[1]) < 0.01 && Math.abs(oAnna.bounds.min[1] - 0.45) < 0.02 && Math.abs(oBen.bounds.min[1]) < 0.02 && oBen.bounds.max[1] > 1.8 && oBen.figure.height === 1.9 && abstand(oBen.joint_positions.hand_r, handBen) < 0.01 && abstand(oAnna.joint_positions.head, kopfAnna) < 0.01,
      `Unterkanten: Stuhl ${oStuhl.bounds.min[1]}, Anna ${oAnna.bounds.min[1]}, Ben ${oBen.bounds.min[1]} m · Hand rechts (Ben): Werkzeug ${fest(oBen.joint_positions.hand_r, 3)} / 3D ${fest(handBen, 3)}`,
    );

    r = await K('set_camera', { position: [2.6, 1.6, 4.2], look_at_id: 'Anna', focal_length_mm: 40, look_through: true });
    e = await editor();
    const mitteAnna = [0, 1, 2].map((i) => (oAnna.bounds.min[i] + oAnna.bounds.max[i]) / 2);
    check(
      'set_camera richtet die Ausgabekamera auf die Mitte eines Objekts und schaltet den Editor auf den Blick durch die Kamera',
      !r.fehler && r.daten.view === 'camera' && e.ansicht === 'camera' && abstand(r.daten.camera.target, mitteAnna) < 0.02 && r.daten.camera.active === true && e.verlauf[e.verlauf.length - 1] === 'KI: Kamera einstellen',
      `Ziel ${fest(r.daten.camera.target, 3)} · Mitte von Anna ${fest(mitteAnna, 3)}`,
    );

    const pose = await K('set_pose', { id: 'Ben', joints: { head: [0, -30, 0] }, hands: { right: 'flat', left: 'fist' }, face: 'smile' });
    const vorher = (await K('get_objects', { ids: ['Anna'] })).daten.objects[0].joint_positions.hand_r;
    const hand = await K('move_limb', { id: 'Anna', limb: 'hand_r', position: [0, 0.22, 0.15], relative: true });
    const handAnna = await A(page, 'gelenkWelt', anna, 'hand_r');
    const benDaten = await A(page, 'knotenDaten', ben);
    check(
      'set_pose und move_limb posieren die Figuren: Kopf, Hände und Gesicht wie verlangt, die Hand erreicht ihr Ziel auch in der 3D-Ansicht',
      !pose.fehler && pose.daten.pose.hands.left.preset === 'fist' && pose.daten.pose.face.preset === 'smile' && benDaten.pose.face.smile > 0.5 && Math.abs(pose.daten.pose.joints.head[1] + 30) < 0.2 &&
        hand.daten.reached === true && abstand(hand.daten.position, [vorher[0], vorher[1] + 0.22, vorher[2] + 0.15]) < 0.01 && abstand(handAnna, hand.daten.position) < 0.01,
      `Kopf ${pose.daten?.pose?.joints?.head} · Hand von ${fest(vorher, 3)} nach ${fest(hand.daten.position, 3)} · 3D ${fest(handAnna, 3)}`,
    );

    // --- Der Benutzer arbeitet weiter: gemeinsamer Stand, gemeinsamer Verlauf ----------------------
    await zeile(page, stuhl).click();
    await h.wait(200);
    await feld(h, 'pos-0', -1.5);
    const verschoben = (await K('get_objects', { ids: ['Stuhl'] })).daten.objects[0].position;
    const auswahl = (await K('get_status')).daten.editor.selection;
    const zurueck = await K('undo');
    const wiederDa = (await A(page, 'knotenDaten', stuhl)).transform.position;
    await K('add_objects', { objects: [{ kind: 'box', name: 'Kiste KI', floor_position: [-1.2, 0, 1] }] });
    const mitKiste = (await baum()).some((z) => z.includes('Kiste KI'));
    await h.tid('undo').click();
    await h.wait(250);
    const ohneKiste = !(await K('get_scene')).daten.objects.some((o) => o.name === 'Kiste KI') && !(await baum()).some((z) => z.includes('Kiste KI'));
    const wiederholt = await K('redo');
    check(
      'Benutzer und KI arbeiten am selben Stand: Eine Änderung im Inspektor und die Auswahl sind für die KI sichtbar; „Rückgängig“ wirkt in beiden Richtungen auf denselben Verlauf',
      Math.abs(verschoben[0] + 1.5) < 1e-6 && auswahl.length === 1 && auswahl[0].name === 'Stuhl' && zurueck.daten.undone.length === 1 && !zurueck.daten.undone[0].startsWith('KI:') && Math.abs(wiederDa[0]) < 1e-6 && mitKiste && ohneKiste &&
        JSON.stringify(wiederholt.daten.redone) === JSON.stringify(['KI: Objekte hinzufügen']) && (await baum()).some((z) => z.includes('Kiste KI')),
      `Stuhl bei x = ${verschoben[0]}, zurückgenommen: „${zurueck.daten.undone[0]}“ · wiederholt: „${wiederholt.daten.redone[0]}“`,
    );

    // --- Auswahl fokussieren und die Editoransicht in die Ausgabekamera übernehmen -----------------
    const editorBlick = () =>
      h.ev(() => {
        const v = window.__previs.controller.getEditorView();
        return { position: v.position, target: v.target };
      });
    const ausgabekamera = () =>
      h.ev(() => {
        const s = window.__previs.store.useStore.getState();
        const k = s.doc.nodes[s.doc.activeCameraId];
        return { id: k.id, position: k.transform.position, target: k.target, mitZiel: k.useTarget };
      });
    const richtung = (b) => {
      const d = sub(b.position, b.target);
      const l = laenge(d);
      return d.map((x) => x / l);
    };
    const kiste = (await K('get_objects', { ids: ['Kiste KI'] })).daten.objects[0];
    const mitteKiste = [0, 1, 2].map((i) => (kiste.bounds.min[i] + kiste.bounds.max[i]) / 2);
    const blickVor = await editorBlick();
    const kameraVor = await ausgabekamera();
    const fokus = await K('select_objects', { ids: ['Kiste KI'], focus: true });
    const blickNach = await editorBlick();
    const uebernommen = await K('set_camera', { from_editor_view: true });
    const kameraNach = await ausgabekamera();
    const verlaufKamera = (await editor()).verlauf;
    const kameraZurueck = await K('undo');
    const kameraWieder = await ausgabekamera();
    const fokusTeile = {
      'Auswahl gesetzt': !fokus.fehler && fokus.daten.selection.length === 1 && fokus.daten.selection[0].name === 'Kiste KI',
      'Ansicht zielt auf die Mitte der Kiste': abstand(blickNach.target, mitteKiste) < 0.01,
      'Blickrichtung bleibt': abstand(richtung(blickNach), richtung(blickVor)) < 1e-4,
      'Ansicht hat sich bewegt': abstand(blickNach.target, blickVor.target) > 0.5 && abstand(blickNach.position, blickVor.position) > 0.5,
      'Kiste ganz im Bild': laenge(sub(blickNach.position, blickNach.target)) > laenge(sub(kiste.bounds.max, kiste.bounds.min)) / 2,
      'Kamera steht am Ort der Editoransicht': !uebernommen.fehler && kameraNach.mitZiel === true && abstand(kameraNach.position, blickNach.position) < 1e-6 && abstand(kameraNach.target, blickNach.target) < 1e-6,
      'Antwort nennt denselben Ort': !uebernommen.fehler && abstand(uebernommen.daten.camera.position, blickNach.position) < 0.002 && abstand(uebernommen.daten.camera.target, blickNach.target) < 0.002 && uebernommen.daten.camera.id === kameraVor.id,
      'ein Schritt im Verlauf': verlaufKamera[verlaufKamera.length - 1] === 'KI: Kamera einstellen',
      'Rückgängig stellt die Kamera wieder her': JSON.stringify(kameraZurueck.daten?.undone) === JSON.stringify(['KI: Kamera einstellen']) && JSON.stringify(kameraWieder) === JSON.stringify(kameraVor),
    };
    check(
      'select_objects mit focus richtet die Editoransicht auf die Auswahl aus; set_camera übernimmt diese Ansicht mit from_editor_view in die Ausgabekamera, „Rückgängig“ nimmt es zurück',
      Object.values(fokusTeile).every(Boolean),
      `Ansicht: Ziel ${fest(blickNach.target, 3)}, Mitte der Kiste ${fest(mitteKiste, 3)} · Kamera ${fest(kameraNach.position, 3)} → ${fest(kameraNach.target ?? [0, 0, 0], 3)}` +
        (Object.values(fokusTeile).every(Boolean) ? '' : ` · nicht erfüllt: ${Object.keys(fokusTeile).filter((k) => !fokusTeile[k]).join('; ')}`),
    );

    await K('delete_objects', { ids: ['Kiste KI'] });
    await K('select_objects', { ids: [] });

    // --- Vorschaubilder -----------------------------------------------------------------------------
    const vorBild = await editor();
    const lauf = K('render_preview', { passes: ['rgb', 'depth', 'pose', 'contour'], max_side: 640 });
    const beschaeftigt = await page
      .waitForSelector('[data-testid="mcp-indicator"][data-busy="true"]', { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    const vorschau = await lauf;
    const nachBild = await editor();
    const eigene = await h.exportiere({ range: { mode: 'current' }, passes: { rgb: true, depth: true, pose: true, mask: false, normal: false, objectId: false, contour: true, lineart: false, canny: false } });
    const eigenesBild = (ordnerName) => H.lesePng(eigene.files[bildName(ordnerName, 0)]);
    const abweichung = vorschau.fehler ? [NaN] : ['rgb', 'depth', 'pose', 'contour'].map((pass, i) => bildAbstand(vorschau.bilder[i], eigenesBild(pass)));
    check(
      'render_preview liefert RGB, Depth, Pose und Konturen aus der Ausgabekamera als PNG – dieselben Bilder wie der Export des Editors; Ansicht, Auswahl und Verlauf bleiben unberührt',
      !vorschau.fehler && vorschau.bilder.length === 4 && vorschau.bilder.every((b) => b.width === 640 && b.height === 360) && vorschau.mime.every((m) => m === 'image/png') && JSON.stringify(vorschau.daten.images.map((b) => b.pass)) === JSON.stringify(['rgb', 'depth', 'pose', 'contour']) &&
        vorschau.texte[1].startsWith('RGB') && vorschau.texte[1].endsWith(' · Frame 0 · Kamera') && abweichung.every((a) => a < 1.5) && farben(vorschau.bilder[0]) > 40 && schwarz(vorschau.bilder[2]) > 0.8 && schwarz(vorschau.bilder[2]) < 0.999 &&
        JSON.stringify({ ...nachBild, export: '' }) === JSON.stringify({ ...vorBild, export: '' }) && nachBild.export === vorBild.export && beschaeftigt,
      `${vorschau.texte.slice(1).join(' | ')} · Abweichung zum Export ${abweichung.map((a) => a.toFixed(2)).join(' / ')} · Anzeige „führt einen Auftrag aus“: ${beschaeftigt ? 'ja' : 'nein'}`,
    );
    const uebersicht = await K('render_preview', { view: 'overview', max_side: 512 });
    const oben = await K('render_preview', { view: 'top', passes: ['rgb', 'depth'], max_side: 512 });
    const eigenerBlick = await K('render_preview', { custom_view: { position: [-3, 2, 3], target: [0.5, 1, 0], fov_deg: 35 }, passes: ['rgb', 'object_id'], max_side: 384 });
    const falscherPass = eigenerBlick.fehler ? eigenerBlick.text : '';
    const blick = await K('render_preview', { custom_view: { position: [-3, 2, 3], target: [0.5, 1, 0], fov_deg: 35 }, passes: ['rgb', 'objectId'], max_side: 384 });
    const kleinVorschau = await K('render_preview', { max_side: 512 });
    e = await editor();
    check(
      'render_preview zeigt auch Kontrollansichten (Übersicht, von oben, frei gewählter Blick), ohne eine Kamera anzulegen; die Tiefengrenzen passen sich der Kontrollansicht an',
      !uebersicht.fehler && !oben.fehler && !blick.fehler && uebersicht.bilder[0].width === 512 && uebersicht.bilder[0].height === 288 && oben.bilder.length === 2 && blick.bilder.length === 2 && blick.bilder[0].width === 384 &&
        farben(uebersicht.bilder[0]) > 40 && bildAbstand(uebersicht.bilder[0], kleinVorschau.bilder[0]) > 6 && bildAbstand(oben.bilder[0], uebersicht.bilder[0]) > 6 && (oben.daten.notes ?? []).some((n) => n.startsWith('Depth: Für diese Kontrollansicht')) &&
        farben(oben.bilder[1]) > 8 && blick.daten.fov_deg === 35 && e.knoten.length === nachBild.knoten.length && e.verlauf.length === nachBild.verlauf.length && e.ansicht === 'camera',
      `Übersicht aus ${fest(uebersicht.daten.position, 2)} · von oben: ${(oben.daten.notes ?? []).join(' ')} · ${falscherPass ? `unbekannter Durchlauf abgelehnt: ${falscherPass.slice(0, 110)}` : ''}`,
    );

    // --- Animation ----------------------------------------------------------------------------------
    const start = (await K('get_objects', { ids: ['Ben'] })).daten.objects[0].position;
    const ziel = [start[0] - 0.6, start[1], start[2] + 0.9];
    await K('set_timeline', { duration_s: 0.5, fps: 12 });
    const keys = await K('set_keyframes', {
      keyframes: [
        { id: 'Ben', frame: 0, position: start, channels: ['pose'] },
        { id: 'Ben', frame: 5, position: ziel, pose: { preset: 'walk' }, interpolation: 'linear' },
      ],
      go_to_frame: 3,
    });
    const animation = await K('get_animation', { ids: ['Ben'], include_values: true });
    e = await editor();
    const benMitte = (await A(page, 'ausgewertet', ben)).transform.position;
    const szene = (await K('get_scene')).daten;
    const benInSzene = szene.objects.find((o) => o.name === 'Ben');
    await K('set_timeline', { frame: 5 });
    const benEnde = (await A(page, 'ausgewertet', ben)).transform.position;
    check(
      'set_timeline und set_keyframes animieren: Keyframes für Position und Pose stehen im Projekt, der Editor springt an den gewünschten Frame und zeigt den Zwischenstand',
      !keys.fehler && JSON.stringify(keys.daten.keyframes_set.map((k) => [k.frame, [...k.channels].sort()])) === JSON.stringify([[0, ['pose', 'position']], [5, ['pose', 'position']]]) && e.frame === 3 && e.spuren === 2 &&
        animation.daten.objects[0].keyframes.position.length === 2 && animation.daten.objects[0].keyframes.pose.length === 2 && animation.daten.timeline.frames === 6 &&
        benMitte[0] < start[0] - 0.05 && benMitte[0] > ziel[0] + 0.05 && abstand(benInSzene.position, benMitte) < 0.002 && JSON.stringify([...benInSzene.animated].sort()) === JSON.stringify(['pose', 'position']) && abstand(benEnde, ziel) < 1e-6,
      `Ben bei Frame 0 ${fest(start, 2)}, Frame 3 ${fest(benMitte, 2)}, Frame 5 ${fest(benEnde, 2)}`,
    );

    // --- Export in den Ordner des Servers -----------------------------------------------------------
    const eingestellt = await K('update_export_settings', { passes: ['rgb', 'depth', 'pose', 'contour'], range: { mode: 'all' }, depth: { fit: true }, pose: { write_json: true } });
    const fortschritt = [];
    const exportiert = await K('run_export', { folder_name: 'KI Export', wait_seconds: 100 }, { onprogress: (p) => fortschritt.push(p), resetTimeoutOnProgress: true });
    const ziel1 = exportiert.daten?.result?.path ?? '';
    const dateien = ziel1 && fs.existsSync(ziel1) ? dateienUnter(ziel1) : [];
    const erwartet = ['rgb', 'depth', 'pose', 'contour'].flatMap((o) => [0, 1, 2, 3, 4, 5].map((f) => bildName(o, f)));
    const meta = dateien.includes('metadata.json') ? JSON.parse(fs.readFileSync(path.join(ziel1, 'metadata.json'), 'utf8')) : null;
    const bytes = dateien.reduce((summe, d) => summe + fs.statSync(path.join(ziel1, d)).size, 0);
    check(
      'run_export schreibt die Referenzbilder aller Frames in einen neuen Ordner beim MCP-Server und wartet auf das Ende; Fortschritt und Ergebnis kommen beim Client an',
      !eingestellt.fehler && eingestellt.daten.note === undefined && eingestellt.daten.settings.depth.near < eingestellt.daten.settings.depth.far && eingestellt.daten.settings.depth.far < 60 && !exportiert.fehler && exportiert.daten.status === 'done' &&
        ziel1 === path.join(ordner, 'exporte', 'KI Export') && erwartet.every((d) => dateien.includes(d)) && dateien.filter((d) => /^pose_keypoints\/frame_00000[0-5]\.json$/.test(d)).length === 6 && dateien.includes('LIESMICH.txt') && dateien.length === 32 && meta !== null &&
        exportiert.daten.result.files === dateien.length && exportiert.daten.result.bytes === bytes && exportiert.daten.summary.frames === 6 && exportiert.daten.summary.width === 640 && exportiert.daten.summary.fps === 12 && exportiert.daten.plan.frames === 6 && fortschritt.length >= 1,
      `${dateien.length} Dateien, ${(bytes / 1024).toFixed(0)} KiB in ${exportiert.daten?.summary?.elapsed_s} s · ${fortschritt.length} Fortschrittsmeldungen · Tiefe ${eingestellt.daten?.settings?.depth?.near}–${eingestellt.daten?.settings?.depth?.far} m · ${dateien.filter((d) => !d.endsWith('.png')).slice(0, 4).join(', ')}`,
    );
    const frame3 = await K('render_preview', { frame: 3, passes: ['rgb', 'depth', 'pose'], max_side: 640 });
    const vomOrdner = (o) => H.lesePng(fs.readFileSync(path.join(ziel1, bildName(o, 3))));
    const gleich = frame3.fehler || dateien.length === 0 ? [NaN] : ['rgb', 'depth', 'pose'].map((o, i) => bildAbstand(frame3.bilder[i], vomOrdner(o)));
    const kopf = dateien.length ? H.pngKopf(fs.readFileSync(path.join(ziel1, bildName('rgb', 0)))) : {};
    check(
      'Die exportierten Dateien sind die Bilder der Szene: Größe wie eingestellt, Frame 3 im Ordner gleicht dem Vorschaubild desselben Frames, die Metadaten nennen Frames und Bildrate',
      kopf.width === 640 && kopf.height === 360 && gleich.every((a) => a < 1.5) && meta !== null && JSON.stringify(meta).includes('"fps":12') && bildAbstand(vomOrdner('rgb'), H.lesePng(fs.readFileSync(path.join(ziel1, bildName('rgb', 0))))) > 2,
      `Abweichung Vorschau ↔ Datei: ${gleich.map((a) => a.toFixed(2)).join(' / ')}`,
    );
    const vorZweitem = await editor();
    const zweiter = await K('run_export', { folder_name: 'KI Export', range: { mode: 'current' }, passes: ['rgb'], wait_seconds: 100 });
    const nachZweitem = await editor();
    const standExport = await K('get_export_status');
    const zweiteDateien = zweiter.daten?.result?.path && fs.existsSync(zweiter.daten.result.path) ? dateienUnter(zweiter.daten.result.path) : [];
    check(
      'Ein zweiter Export überschreibt nichts (neuer Ordner „KI Export-2“); Angaben nur für diesen Lauf ändern die Exporteinstellungen des Projekts nicht',
      zweiter.daten?.status === 'done' && zweiter.daten.result.path === path.join(ordner, 'exporte', 'KI Export-2') && zweiteDateien.filter((d) => d.endsWith('.png')).length === 1 && zweiteDateien.includes(bildName('rgb', 5)) &&
        nachZweitem.export === vorZweitem.export && nachZweitem.verlauf.length === vorZweitem.verlauf.length && standExport.daten.status === 'done' && standExport.daten.result.folder === 'KI Export-2' && fs.readdirSync(path.join(ordner, 'exporte')).sort().join() === 'KI Export,KI Export-2',
      `${zweiteDateien.join(', ')}`,
    );
    // --- Export an ComfyUI: derselbe Weg wie „An ComfyUI senden“ im Editor ------------------------
    const pythonBridge = pythonFuerBridge();
    if (pythonBridge) {
      const ohneServer = await freierPort();
      await h.ev((adresse) => window.__previs.bridge.updateBridgeSettings({ address: adresse, channel: 'KI Szene', token: '', run: false }), `http://127.0.0.1:${ohneServer}`);
      const ohneBridge = await K('run_export', { target: 'comfyui', wait_seconds: 60 });
      erwarteteNetzfehler();
      const wirt = await starteWirt(pythonBridge);
      try {
        await h.ev((adresse) => window.__previs.bridge.updateBridgeSettings({ address: adresse }), wirt.info.bridge);
        const vorSenden = await editor();
        const gesendet = await K('run_export', { target: 'comfyui', wait_seconds: 100 });
        const nachSenden = await editor();
        const standOrdner = path.join(wirt.info.ablage, 'ki_szene', '000001');
        const angekommen = fs.existsSync(standOrdner) ? dateienUnter(standOrdner) : [];
        const ausgaenge = ['rgb', 'depth', 'pose', 'contour', 'fps', 'frame_count', 'width', 'height'];
        const lauf = await fuehreAus(wirt, ausgaenge, bridgeWorkflow('KI Szene', ausgaenge));
        const w = lauf.werte;
        const soll = (o, summe) => [0, 1, 2, 3, 4, 5].map((f) => summe(fs.readFileSync(path.join(ziel1, bildName(o, f))))).join();
        const einzeln = await K('run_export', { target: 'comfyui', range: { mode: 'current' }, passes: ['rgb'], run_workflow: true, wait_seconds: 100 });
        const statusBridge = await (await fetch(wirt.info.bridge + '/previs_bridge/v1/status')).json();
        const teile = {
          'Meldung ohne Server': ohneBridge.fehler && ohneBridge.text.startsWith('Der Export an ComfyUI hat nicht begonnen:') && ohneBridge.text.includes(`127.0.0.1:${ohneServer}`),
          'Ergebnis des Werkzeugs':
            !gesendet.fehler && gesendet.daten.status === 'done' && gesendet.daten.target === 'comfyui' && gesendet.daten.result.channel === 'ki_szene' && gesendet.daten.result.revision === '000001' && gesendet.daten.result.address === wirt.info.bridge &&
            gesendet.daten.result.workflow_requested === false && gesendet.daten.summary.frames === 6,
          'Dateien im Eingang von ComfyUI': erwartet.every((d) => angekommen.includes(d)) && angekommen.filter((d) => /^pose_keypoints\/frame_00000[0-5]\.json$/.test(d)).length === 6,
          'Ausgänge der Node':
            lauf.fehler === null && w.rgb.shape.join() === '6,360,640,3' && w.rgb.sha8.join() === soll('rgb', farbSumme) && w.depth.sha8.join() === soll('depth', farbSumme) && w.pose.sha8.join() === soll('pose', farbSumme) &&
            w.contour.sha8.join() === soll('contour', farbSumme) && w.fps === 12 && w.frame_count === 6 && w.width === 640 && w.height === 360,
          'Projekt unverändert': nachSenden.export === vorSenden.export && nachSenden.verlauf.length === vorSenden.verlauf.length,
          'Einzelbild mit Workflow-Start':
            einzeln.daten?.status === 'done' && einzeln.daten.result.revision === '000002' && einzeln.daten.result.workflow_requested === true && einzeln.daten.result.comfyui_windows === 0 && einzeln.daten.note.includes('kein ComfyUI-Fenster geöffnet'),
          'Stand im Bridge-Server': statusBridge.uploads === 0 && statusBridge.channels.length === 1 && statusBridge.channels[0].revision === '000002',
        };
        const offen = Object.keys(teile).filter((name) => !teile[name]);
        check(
          'run_export mit target „comfyui“ überträgt die Referenzen an die Node „Previs Bridge“: dieselben Bilder wie der Export in den Ordner, in der Reihenfolge der Frames und mit Bildrate; ohne Bridge-Server nennt das Werkzeug den Grund',
          offen.length === 0,
          offen.length > 0
            ? `nicht erfüllt: ${offen.join(', ')} · ${JSON.stringify(gesendet.daten?.result ?? gesendet.text).slice(0, 200)} · ${angekommen.length} Dateien · Node: ${lauf.fehler ?? JSON.stringify({ rgb: w.rgb?.sha8?.join() === soll('rgb', farbSumme), depth: w.depth?.sha8?.join() === soll('depth', farbSumme), pose: w.pose?.sha8?.join() === soll('pose', farbSumme), contour: w.contour?.sha8?.join() === soll('contour', farbSumme), fps: w.fps, bilder: w.frame_count, breite: w.width, hoehe: w.height, form: w.rgb?.shape })}`
            : `ohne Server: „${ohneBridge.text.slice(0, 110)} …“ · Kanal ${gesendet.daten.result.channel}, Stand ${gesendet.daten.result.revision}, ${gesendet.daten.result.files} Dateien · Node: ${w.rgb.shape.join('×')}, ${w.fps} fps · mit Workflow-Start: ${einzeln.daten.note}`,
        );
      } finally {
        await wirt.stop();
        await h.ev(() => window.__previs.bridge.updateBridgeSettings({ address: 'http://127.0.0.1:8189', channel: 'standard', token: '', run: false }));
      }
    } else {
      console.log('  · run_export an ComfyUI: nicht geprüft – kein Python mit numpy, Pillow und aiohttp gefunden (PREVIS_BRIDGE_PYTHON)');
    }

    // --- Mehrere Kameras und Vorschauvideo in einem Lauf --------------------------------------------
    const nah = await K('add_objects', { objects: [{ kind: 'camera', name: 'Nah', position: [-2.2, 1.5, 2.6], look_at_id: 'Ben', focal_length_mm: 60 }] });
    const mitVideo = await K('update_export_settings', { video: { enabled: true, format: 'webm', passes: ['rgb'], quality: 'high' } });
    const beide = await K('run_export', { folder_name: 'KI Kameras', passes: ['rgb', 'pose'], cameras: { mode: 'multi', ids: [kameraVor.id, 'Nah'] }, wait_seconds: 100 });
    const ziel3 = beide.daten?.result?.path ?? '';
    const dateien3 = ziel3 && fs.existsSync(ziel3) ? dateienUnter(ziel3) : [];
    const laufKameras = beide.daten?.summary?.cameras ?? [];
    const laufVideos = beide.daten?.summary?.videos ?? [];
    const alleFrames = [0, 1, 2, 3, 4, 5];
    const bildfolgenDa = laufKameras.length === 2 && laufKameras.every((k) => ['rgb', 'pose'].every((o) => alleFrames.every((f) => dateien3.includes(`${k.folder}/${bildName(o, f)}`))));
    const bildVon = (kamera, f) => H.lesePng(fs.readFileSync(path.join(ziel3, kamera.folder, bildName('rgb', f))));
    const videoDaten = [];
    for (const v of laufVideos) {
      const datei = path.join(ziel3, v.file);
      if (!fs.existsSync(datei)) continue;
      const daten = fs.readFileSync(datei);
      videoDaten.push({ eintrag: v, bytes: daten.length, daten, inhalt: await leseVideo(daten) });
    }
    // Bildinhalt der Videos: unabhängig vom Browser mit ffmpeg dekodieren und mit den PNG-Bildern derselben Kamera vergleichen
    let videoBilder = 'ffmpeg fehlt – Bildinhalt der Videos nicht verglichen';
    let videoBilderGut = true;
    if (hatFfmpeg() && bildfolgenDa && videoDaten.length === 2) {
      let groesste = 0;
      let falsch = 0;
      let anzahl = 0;
      for (const [i, v] of videoDaten.entries()) {
        const bilder = dekodiere(v.daten, 'webm');
        anzahl += bilder.length;
        if (bilder.length !== 6) continue;
        for (const f of alleFrames) {
          const eigen = bildAbstand(bilder[f], bildVon(laufKameras[i], f));
          const nachbarn = [f - 1, f + 1].filter((k) => k >= 0 && k < 6).map((k) => bildAbstand(bilder[f], bildVon(laufKameras[i], k)));
          groesste = Math.max(groesste, eigen);
          if (!(eigen < Math.min(...nachbarn))) falsch++;
        }
      }
      videoBilderGut = anzahl === 12 && falsch === 0 && groesste < 8;
      videoBilder = `${anzahl} Videobilder dekodiert, größte Abweichung zum PNG ${groesste.toFixed(2)} von 255${falsch ? `, ${falsch} näher an einem Nachbarbild` : ''}`;
    }
    const kamerasZurueck = await K('undo', { steps: 2 });
    const nachKameras = await editor();
    const kameraTeile = {
      'zweite Kamera angelegt': !nah.fehler,
      'Video eingeschaltet': !mitVideo.fehler && mitVideo.daten.settings.video.enabled === true && mitVideo.daten.settings.video.format === 'webm',
      'Lauf beendet': !beide.fehler && beide.daten.status === 'done' && ziel3 === path.join(ordner, 'exporte', 'KI Kameras') && beide.daten.plan.frames === 6,
      'zwei Kameras mit eigenem Ordner':
        laufKameras.length === 2 && laufKameras[0].id === kameraVor.id && laufKameras[1].name === 'Nah' && !!laufKameras[0].folder && !!laufKameras[1].folder && laufKameras[0].folder !== laufKameras[1].folder,
      'Bildfolgen je Kamera vollständig': bildfolgenDa,
      'Ausgabekamera zeigt dasselbe Bild wie der erste Export': bildfolgenDa && bildAbstand(bildVon(laufKameras[0], 3), H.lesePng(fs.readFileSync(path.join(ziel1, bildName('rgb', 3))))) < 1.5,
      'zweite Kamera zeigt ein anderes Bild': bildfolgenDa && bildAbstand(bildVon(laufKameras[1], 3), bildVon(laufKameras[0], 3)) > 5,
      'je Kamera ein Video': laufVideos.length === 2 && videoDaten.length === 2 && laufKameras.every((k, i) => laufVideos[i].file === `${k.folder}/video/rgb.webm` && laufVideos[i].pass === 'rgb'),
      'Videos sind gültige WebM-Dateien mit sechs Bildern':
        videoDaten.length === 2 &&
        videoDaten.every(
          (v) =>
            v.eintrag.bytes === v.bytes && v.eintrag.frames === 6 && v.inhalt.mime.startsWith('video/webm') && v.inhalt.spuren === 1 && v.inhalt.breite === 640 && v.inhalt.hoehe === 360 && v.inhalt.pakete.length === 6 && v.inhalt.pakete[0].art === 'key' &&
            Math.max(...v.inhalt.pakete.map((p, i) => Math.abs(p.zeit - i / 12))) < 0.00101,
        ),
      'Videobilder entsprechen den PNG-Bildern': videoBilderGut,
      'Dateizahl und Größe stimmen': dateien3.length > 0 && beide.daten?.result?.files === dateien3.length && beide.daten.result.bytes === dateien3.reduce((summe, d) => summe + fs.statSync(path.join(ziel3, d)).size, 0),
      'Rückgängig nimmt Kamera und Einstellung zurück':
        JSON.stringify(kamerasZurueck.daten?.undone) === JSON.stringify(['KI: Exporteinstellungen ändern', 'KI: Objekte hinzufügen']) && !nachKameras.knoten.some((n) => n.name === 'Nah') && JSON.parse(nachKameras.export).video.enabled === false,
    };
    const kamerasOffen = Object.keys(kameraTeile).filter((k) => !kameraTeile[k]);
    check(
      'run_export mit mehreren Kameras und eingeschaltetem Vorschauvideo: je Kamera ein Ordner mit Bildfolgen und Video beim MCP-Server; die Ausgabekamera liefert dieselben Bilder wie der Einzelexport',
      kamerasOffen.length === 0,
      `${laufKameras.map((k) => k.folder).join(' + ')} · ${dateien3.length} Dateien · ${laufVideos.map((v) => `${v.file} (${v.codec}, ${v.frames} Bilder, ${(v.bytes / 1024).toFixed(0)} KiB)`).join(', ')} · ${videoBilder}` +
        (kamerasOffen.length ? ` · nicht erfüllt: ${kamerasOffen.join('; ')} · ${String(beide.text ?? '').slice(0, 200)}` : ''),
    );

    // Abbrechen: ein längerer Lauf, der sofort zurückkehrt
    await K('set_timeline', { duration_s: 10 });
    const langer = await K('run_export', { folder_name: 'Abgebrochen', wait_seconds: 0 });
    const laeuft = (await K('get_status')).daten.editor.export_running;
    const abbruch = await K('cancel_export');
    const beendet = await K('get_export_status', { wait_seconds: 60 });
    await h.wait(400);
    const ordnerDanach = fs.readdirSync(path.join(ordner, 'exporte')).sort();
    const nichtsLaeuft = await K('cancel_export');
    check(
      'Ein Export ohne Wartezeit kehrt sofort zurück und lässt sich mit cancel_export abbrechen; ein halbfertiger Ordner bleibt nicht zurück',
      langer.daten?.status === 'running' && langer.daten.plan.frames === 120 && laeuft === true && abbruch.daten.cancelled === true && beendet.daten.status === 'cancelled' && beendet.daten.note.startsWith('Der Export wurde abgebrochen.') &&
        ordnerDanach.join() === 'KI Export,KI Export-2,KI Kameras' && nichtsLaeuft.daten.cancelled === false,
      `${langer.daten?.note ?? langer.text} → ${beendet.daten?.note ?? beendet.text} · Ordner: ${ordnerDanach.join(', ')}`,
    );
    const zeitZurueck = await K('undo');

    // --- Speichern und Öffnen -----------------------------------------------------------------------
    const gespeichert = await K('save_project');
    const datei = path.join(ordner, 'projekte', 'KI-Szene.previs');
    const istPaket = fs.existsSync(datei) && fs.readFileSync(datei).subarray(0, 2).toString('latin1') === 'PK';
    const sauber = !(await editor()).ungespeichert;
    const nochmal = await K('save_project');
    await K('delete_objects', { ids: ['Stuhl'] });
    const verweigert = await K('open_project', { file_name: 'KI-Szene' });
    const ohneStuhl = !(await baum()).some((z) => z.includes('Stuhl'));
    const geoeffnet = await K('open_project', { file_name: 'KI-Szene', discard_changes: true });
    e = await editor();
    const projektDateien = (await K('get_status')).daten.server.project_files;
    check(
      'save_project legt das Projekt als Paket im Projektordner des Servers ab und überschreibt nicht ungefragt; open_project stellt es wieder her und schützt ungespeicherte Änderungen',
      JSON.stringify(zeitZurueck.daten.undone) === JSON.stringify(['KI: Timeline einstellen']) && gespeichert.daten?.saved === 'KI-Szene.previs' && gespeichert.daten.path === datei && istPaket && gespeichert.daten.bytes === fs.statSync(datei).size && sauber &&
        nochmal.fehler && nochmal.text.includes('overwrite: true') && verweigert.fehler && verweigert.text.includes('ungespeicherte Änderungen') && ohneStuhl && geoeffnet.daten?.opened === 'KI-Szene.previs' && geoeffnet.daten.project.objects === 8 &&
        (await baum()).some((z) => z.includes('Stuhl')) && e.name === 'KI-Szene' && e.spuren === 2 && e.verlauf.length === 0 && !e.ungespeichert && projektDateien.length === 1 && projektDateien[0].file_name === 'KI-Szene.previs',
      `${gespeichert.daten?.saved} (${gespeichert.daten?.bytes} Bytes) · zweites Speichern: „${nochmal.text.slice(0, 80)}“`,
    );

    // --- Nur lesen und das Protokoll im Dialog ------------------------------------------------------
    await h.tid('open-mcp').click();
    await page.waitForSelector('[data-testid="mcp-dialog"]');
    await schalter('mcp-readonly').click();
    await h.wait(150);
    const abgelehnt = await K('delete_objects', { ids: ['Anna'] });
    const lesen = await K('get_scene');
    const bildNurLesen = await K('render_preview', { max_side: 256 });
    const nurLesenStatus = (await K('get_status')).daten.editor.read_only;
    await h.wait(200);
    const eintraege = page.locator('[data-testid="mcp-activity"]');
    const liste = [];
    for (let i = 0; i < Math.min(4, await eintraege.count()); i++) {
      liste.push({ werkzeug: await eintraege.nth(i).getAttribute('data-tool'), zustand: await eintraege.nth(i).getAttribute('data-state'), text: (await eintraege.nth(i).innerText()).replace(/\s+/g, ' ').trim() });
    }
    const kopfzeile = (await page.locator('.mcp-log-head').innerText()).replace(/\s+/g, ' ').trim();
    await schalter('mcp-readonly').click();
    await h.wait(150);
    const wiederErlaubt = await K('update_objects', { updates: [{ id: 'Spot', light: { intensity: 240 } }] });
    check(
      '„Nur lesen“ lehnt Änderungen mit einer verständlichen Meldung ab, Lesen und Vorschaubilder bleiben möglich; der Dialog führt Protokoll über die Aufträge und ihren Auftraggeber',
      abgelehnt.fehler && abgelehnt.text.includes('Der Editor steht auf „Nur lesen“') && (await baum()).some((z) => z.includes('Anna')) && !lesen.fehler && bildNurLesen.bilder.length === 1 && nurLesenStatus === true && !wiederErlaubt.fehler &&
        liste.length === 4 && liste[0].werkzeug === 'get_status' && liste[1].werkzeug === 'render_preview' && liste[1].zustand === 'ok' && liste[1].text.includes('Vorschaubild rendern · Regie-KI') && liste[3].werkzeug === 'delete_objects' && liste[3].zustand === 'error' &&
        liste[3].text.includes('abgelehnt') && liste[3].text.includes('Nur lesen') && /Letzte Aufträge · \d+ seit dem Laden der Seite/.test(kopfzeile),
      `${kopfzeile} · ${liste.map((l) => `${l.werkzeug}: ${l.zustand}`).join(', ')} · „${abgelehnt.text.slice(0, 90)}“`,
    );
    if (bilderAblage) await page.screenshot({ path: path.join(bilderAblage, 'dialog.png') });

    // --- Ältere Clients und ein zweiter Serverprozess (stdio, wie Claude Desktop ihn startet) -------
    const alt = await verbinde(server.port, { name: 'aelterer-client', version: '1.0.0' });
    const altSzene = await rufe(alt, 'get_scene');
    const stdio = new Client({ name: 'claude-desktop-probe', version: '1.0.0' });
    clients.push(stdio);
    await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(H.ROOT, 'mcp', 'previs-mcp.mjs'), '--editor-port', String(editorPort), '--dir', ordner], stderr: 'ignore' }));
    const stdioStatus = await rufe(stdio, 'get_status');
    const ball = await rufe(stdio, 'add_objects', { objects: [{ kind: 'sphere', name: 'Ball', floor_position: [-1, 0, 1], color: '#cc3322' }] });
    const stdioBild = await rufe(stdio, 'render_preview', { view: 'overview', max_side: 256 });
    await h.wait(200);
    const erster = { werkzeug: await eintraege.nth(0).getAttribute('data-tool'), text: (await eintraege.nth(0).innerText()).replace(/\s+/g, ' ').trim() };
    const durchgereicht = (await text('mcp-status')).includes('Ein weiterer Serverprozess reicht');
    await stdio.close();
    check(
      'Auch ein Client des bisherigen Protokollstands und ein zweiter Serverprozess über stdio (wie Claude Desktop ihn startet) erreichen denselben Editor – samt Bildern',
      /^20(24|25)-/.test(alt.getNegotiatedProtocolVersion()) && !altSzene.fehler && altSzene.daten.project.name === 'KI-Szene' && stdioStatus.daten.server.other_server_processes === 1 && stdioStatus.daten.editor.connected === true && !ball.fehler &&
        (await baum()).some((z) => z.includes('Ball')) && stdioBild.bilder.length === 1 && stdioBild.bilder[0].width === 256 && erster.werkzeug === 'render_preview' && erster.text.includes('claude-desktop-probe'),
      `älterer Client: Protokoll ${alt.getNegotiatedProtocolVersion()} · stdio: ${stdioStatus.daten?.server?.other_server_processes} weiterer Prozess, „${erster.text}“${durchgereicht ? ' · Dialog nennt den zweiten Prozess' : ''}`,
    );

    // --- Zweites Editorfenster ----------------------------------------------------------------------
    zweites = await page.context().newPage();
    await zweites.goto(page.url(), { waitUntil: 'load' });
    await H.warteAufApp(zweites, 180000);
    await verbunden(zweites);
    await zeigt('replaced');
    const abgeloest = await text('mcp-status');
    const lampeAbgeloest = await lampe();
    const imZweiten = (await K('get_status')).daten.editor.project.name;
    const nameZweites = await zweites.evaluate(() => window.__previs.store.useStore.getState().doc.meta.name);
    await h.tid('mcp-reconnect').click();
    await zeigt('connected');
    await zweites.waitForFunction(() => window.__previs.mcp.getLinkState().status === 'replaced', null, { timeout: 20000 });
    const zurueckgeholt = (await K('get_status')).daten.editor.project.name;
    await zweites.close();
    zweites = null;
    check(
      'Ein zweites Editorfenster übernimmt die Verbindung; das erste zeigt das an, versucht es nicht von selbst wieder und holt sie auf Knopfdruck zurück',
      abgeloest.includes('Ein anderes Editorfenster hat die Verbindung übernommen.') && abgeloest.includes('Verbindung in dieses Fenster holen') && lampeAbgeloest === 'replaced' && imZweiten === nameZweites && zurueckgeholt === 'KI-Szene',
      `„${abgeloest}“ · Aufträge gingen an „${imZweiten}“, danach wieder an „${zurueckgeholt}“`,
    );

    // --- Server beendet und neu gestartet; Seite neu geladen ----------------------------------------
    await server.close();
    server = null;
    await zeigt('waiting');
    const unterbrochen = await text('mcp-status');
    server = await starte(editorPort);
    await zeigt('connected', 40000);
    erwarteteNetzfehler();
    const neuerClient = await verbinde(server.port, { name: 'previs-e2e', title: 'Regie-KI', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
    const nachNeustart = await rufe(neuerClient, 'get_scene');
    await h.tid('mcp-close').click();
    await rufe(neuerClient, 'save_project', { overwrite: true });
    await page.reload({ waitUntil: 'load' });
    await H.warteAufApp(page, 180000);
    await verbunden();
    const nachLaden = await rufe(neuerClient, 'get_status');
    check(
      'Endet der MCP-Server, sagt der Editor das und verbindet sich von selbst wieder, sobald er läuft; die Einstellung überdauert das Neuladen der Seite',
      unterbrochen.includes('Der MCP-Server wurde beendet.') && unterbrochen.includes('Es wird neu verbunden, sobald er wieder läuft.') && !nachNeustart.fehler && nachNeustart.daten.objects.some((o) => o.name === 'Ball') && (await lampe()) === 'connected' &&
        nachLaden.daten.editor.connected === true && nachLaden.daten.editor.viewport_ready === true,
      `„${unterbrochen.slice(0, 100)}“ · nach dem Neuladen verbunden mit Projekt „${nachLaden.daten?.editor?.project?.name}“`,
    );
  } finally {
    await h.ev(() => window.__previs.mcp.updateMcpSettings({ enabled: false, readOnly: false })).catch(() => {});
    for (const c of clients) await c.close().catch(() => {});
    if (zweites) await zweites.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await h.wait(300);
    erwarteteNetzfehler();
    fs.rmSync(ordner, { recursive: true, force: true });
  }
}

const ABSCHNITTE = [
  { titel: 'Importierte Skelette posieren, Gelenke von Hand zuordnen', lauf: rigs },
  { titel: 'Kurveneditor: Wertverlauf bearbeiten, Übergänge formen', lauf: kurven },
  { titel: 'Animationsclips überblenden', lauf: clips },
  { titel: 'Vorschauvideo exportieren', lauf: video },
  { titel: 'Weitere Importformate: FBX und OBJ', lauf: formate },
  { titel: 'Konturen, Lineart und Canny exportieren', lauf: linien },
  { titel: 'Direkte Übertragung an ComfyUI (Bridge-Node)', lauf: bridge },
  { titel: 'Mehrere Kameras in einem Exportlauf', lauf: kameras },
  { titel: 'Finger- und Gesichtssteuerung, Hand- und Gesichtspunkte im Pose-Export', lauf: haende },
  { titel: 'KI-Anbindung (MCP): ChatGPT und Claude steuern den Editor', lauf: ki },
].filter((a) => !process.env.PREVIS_NUR || a.titel.includes(process.env.PREVIS_NUR));

async function main() {
  const playwright = H.ladePlaywright();
  const server = await H.starteServer();
  const browser = await H.starteBrowser(playwright);
  let fehler = 0;
  let anzahl = 0;
  const pruefe = (titel, ok, detail = '') => {
    anzahl++;
    if (!ok) fehler++;
    console.log(`  ${ok ? '✔' : '✘'} ${titel}${detail ? ` – ${detail}` : ''}`);
  };
  try {
    const { page, konsole, dialoge } = await H.oeffneApp(browser, server.url);
    const h = {
      dialoge,
      konsole,
      ev: (fn, arg) => page.evaluate(fn, arg),
      tid: (id) => page.locator(`[data-testid="${id}"]`),
      log: (...a) => console.log('  ·', ...a),
      wait: (ms) => page.waitForTimeout(ms),
      /** Bildschirmposition eines Weltpunkts in der gerade gezeigten Ansicht. */
      project: (punkt) => page.evaluate((p) => window.__abnahme.bildpunkt(p), punkt),
      exportiere: (patch, size) => page.evaluate(([p, s]) => window.__abnahme.exportiere(p, s), [patch, size]),
    };
    console.log('Prüfung der Erweiterungen');
    console.log(`Anwendung: ${server.url}${server.extern ? '' : ' (eigener Entwicklungsserver)'}`);
    for (const abschnitt of ABSCHNITTE) {
      console.log(`\n── ${abschnitt.titel}`);
      try {
        await abschnitt.lauf(page, h, pruefe);
      } catch (e) {
        pruefe(`Abschnitt „${abschnitt.titel}“ läuft ohne Abbruch durch`, false, e && e.message ? e.message.split('\n')[0] : String(e));
      }
      // Offene Dialoge und Menüs schließen, damit der nächste Abschnitt sauber beginnt
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    }
    console.log('');
    pruefe('Keine Fehlermeldungen in der Browser-Konsole', konsole.length === 0, konsole.slice(0, 4).join(' | '));
  } finally {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
  console.log(`\n${anzahl} Prüfungen, ${fehler} Fehler.`);
  process.exit(fehler ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
