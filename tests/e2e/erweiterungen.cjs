/*
 * Prüfung der Erweiterungen ab Version 0.2 – Aufruf: npm run test:erweiterungen
 *
 * Bedient die echte Anwendung in einem Browser ohne Fenster und prüft die Funktionen, die nach den
 * ersten beiden Ausbaustufen hinzugekommen sind: importierte Skelette posieren und Gelenke von Hand
 * zuordnen, Kurveneditor und Clip-Überblendung, Vorschauvideo, FBX- und OBJ-Import, Konturen,
 * Lineart und Canny, mehrere Kameras in einem Exportlauf, Finger und Gesicht.
 *
 * Voraussetzungen und Umgebungsvariablen wie bei der Abnahmeprüfung (siehe abnahme.cjs).
 * PREVIS_NUR=<Text> beschränkt den Lauf auf Abschnitte, deren Titel den Text enthält.
 */

const fs = require('fs');
const path = require('path');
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
// Ablauf
// ---------------------------------------------------------------------------------------------

const ABSCHNITTE = [{ titel: 'Importierte Skelette posieren, Gelenke von Hand zuordnen', lauf: rigs }].filter((a) => !process.env.PREVIS_NUR || a.titel.includes(process.env.PREVIS_NUR));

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
