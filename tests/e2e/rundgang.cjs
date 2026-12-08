/*
 * Rundgang durch die Editor-Funktionen – Aufruf: npm run test:rundgang
 *
 * Bedient die echte Anwendung in einem Browser ohne Fenster und prüft Abläufe, die über die zehn
 * Abnahmekriterien (abnahme.cjs) hinausgehen: Umbenennen, Gruppen, Szenenbaum, Einrasten, Posen
 * spiegeln und übertragen, Kameras und Ansichten, Darstellung, Keyframes bearbeiten, Heften an
 * Gelenke, eigene Modelle per Drag-and-drop samt Importkorrektur, die Exportziele „ZIP-Datei“ und
 * „Ordner“, lokale Sicherung.
 *
 * Voraussetzungen und Umgebungsvariablen wie bei der Abnahmeprüfung (siehe abnahme.cjs).
 * PREVIS_NUR=<Text> beschränkt den Lauf auf Abschnitte, deren Titel den Text enthält.
 */

const fs = require('fs');
const path = require('path');
const H = require('./hilfen.cjs');

// ---------------------------------------------------------------------------------------------
// Szene und Editor
// ---------------------------------------------------------------------------------------------

async function editor(page, h, check) {
  const st = (fn, arg) => h.ev(fn, arg);
  const nodes = () => st(() => Object.values(window.__previs.store.useStore.getState().doc.nodes).map((n) => ({ id: n.id, name: n.name, type: n.type, parentId: n.parentId, pos: n.transform.position, rot: n.transform.rotation, scale: n.transform.scale, visible: n.visible, locked: n.locked })));
  const byName = async (name) => (await nodes()).find((n) => n.name === name);
  const selection = () => st(() => window.__previs.store.useStore.getState().selection);
  const worldPos = (id) =>
    st((nodeId) => {
      const o = window.__previs.controller.engine.sync.getObject(nodeId).root;
      o.updateWorldMatrix(true, false);
      const e = o.matrixWorld.elements;
      return [e[12], e[13], e[14]];
    }, id);
  const row = (id) => page.locator(`[data-testid="tree-row"][data-node-id="${id}"]`);
  const near = (a, b, eps = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < eps);

  await st(() => window.__previs.project.newProject());
  await h.wait(300);

  // Objekte über die Bibliothek anlegen
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.tid('add-shape-box').click();
  await h.tid('add-shape-sphere').click();
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  let all = await nodes();
  const boxes = all.filter((n) => n.type === 'primitive' && /Würfel|Quader/.test(n.name));
  const sphere = all.find((n) => n.type === 'primitive' && /Kugel/.test(n.name));
  const figure = all.find((n) => n.type === 'figure');
  check('Vier Objekte über die Bibliothek angelegt', boxes.length === 2 && !!sphere && !!figure, all.filter((n) => !['light', 'camera'].includes(n.type)).map((n) => n.name).join(', '));
  const distinct = new Set(all.filter((n) => !['light', 'camera'].includes(n.type)).map((n) => `${n.pos[0].toFixed(2)},${n.pos[2].toFixed(2)}`));
  check('Neue Objekte bekommen jeweils einen freien Platz', distinct.size === 4, [...distinct].join(' | '));

  // --- Umbenennen mit F2 ---------------------------------------------------------------------
  await row(boxes[0].id).click();
  await page.keyboard.press('F2');
  await h.wait(200);
  let input = page.locator('.tree-rename');
  check('F2 öffnet das Namensfeld im Szenenbaum', (await input.count()) === 1 && (await input.evaluate((el) => el === document.activeElement)));
  await page.keyboard.type('Sockel');
  await page.keyboard.press('Enter');
  await h.wait(200);
  check('Neuer Name übernommen', (await byName('Sockel'))?.id === boxes[0].id);
  await page.keyboard.press('F2');
  await h.wait(150);
  await page.keyboard.type('Verworfen');
  await page.keyboard.press('Escape');
  await h.wait(150);
  check('Esc verwirft die Eingabe', (await byName('Sockel'))?.id === boxes[0].id && !(await byName('Verworfen')));
  check('Auswahl bleibt nach Esc im Namensfeld erhalten', (await selection()).includes(boxes[0].id));
  await h.tid('toggle-left').click();
  await h.wait(200);
  await page.keyboard.press('F2');
  await h.wait(300);
  input = page.locator('.tree-rename');
  check('F2 blendet die linke Leiste bei Bedarf ein', (await input.count()) === 1);
  await page.keyboard.type('Sockel A');
  await page.keyboard.press('Enter');
  await h.wait(200);
  check('Umbenennen nach dem Einblenden', !!(await byName('Sockel A')));
  // Doppelklick auf den Namen
  await row(boxes[1].id).locator('.tree-name').dblclick();
  await h.wait(150);
  await page.keyboard.type('Sockel B');
  await page.keyboard.press('Enter');
  await h.wait(150);
  check('Doppelklick auf den Namen benennt um', (await byName('Sockel B'))?.id === boxes[1].id);
  // Name im Eigenschaftenfeld
  await row(sphere.id).click();
  const nameField = h.tid('node-name');
  await nameField.fill('Ball');
  await nameField.press('Enter');
  await h.wait(150);
  check('Umbenennen im Eigenschaftenbereich', (await byName('Ball'))?.id === sphere.id);

  // --- Zahleneingabe --------------------------------------------------------------------------
  const px = h.tid('pos-0');
  await px.fill('2,5');
  await px.press('Enter');
  await h.wait(150);
  check('Position per Zahleneingabe (deutsches Komma)', Math.abs((await byName('Ball')).pos[0] - 2.5) < 1e-9, String((await byName('Ball')).pos));
  const ry = h.tid('rot-1');
  await ry.fill('90');
  await ry.press('Enter');
  await h.wait(150);
  const q = (await byName('Ball')).rot;
  check('Drehung per Zahleneingabe (90° um Y)', near(q, [0, Math.SQRT1_2, 0, Math.SQRT1_2], 1e-6), q.map((v) => v.toFixed(4)).join(', '));
  const sx = h.tid('scale-0');
  await sx.fill('2');
  await sx.press('Enter');
  await h.wait(150);
  const sc = (await byName('Ball')).scale;
  check('Skalierung per Zahleneingabe (verknüpft = gleichmäßig)', near(sc, [2, 2, 2], 1e-9), String(sc));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await h.wait(150);

  // --- Gruppieren ------------------------------------------------------------------------------
  await row(boxes[0].id).click();
  await row(boxes[1].id).click({ modifiers: ['Control'] });
  check('Mehrfachauswahl im Szenenbaum (Strg + Klick)', (await selection()).length === 2);
  const before = [await worldPos(boxes[0].id), await worldPos(boxes[1].id)];
  await page.keyboard.press('Control+g');
  await h.wait(250);
  all = await nodes();
  const group = all.find((n) => n.type === 'group');
  check('Strg + G legt eine Gruppe an', !!group && all.find((n) => n.id === boxes[0].id).parentId === group.id && all.find((n) => n.id === boxes[1].id).parentId === group.id);
  check('Gruppe ist danach ausgewählt', (await selection()).join() === group.id);
  check('Gruppieren verändert die Lage der Objekte nicht', near(await worldPos(boxes[0].id), before[0], 1e-6) && near(await worldPos(boxes[1].id), before[1], 1e-6));
  // Gruppe verschieben und drehen → Kinder folgen
  await h.tid('pos-0').fill(String(group.pos[0] + 1));
  await h.tid('pos-0').press('Enter');
  await h.wait(200);
  const movedA = await worldPos(boxes[0].id);
  check('Kinder folgen der Gruppe', Math.abs(movedA[0] - before[0][0] - 1) < 1e-6, `${before[0].map((v) => v.toFixed(2))} → ${movedA.map((v) => v.toFixed(2))}`);
  // Klick auf ein Kind im Viewport wählt zuerst das Kind, zweiter Klick die Gruppe
  await st(() => { window.__previs.store.clearSelection(); window.__previs.store.requestFocus(); });
  await h.wait(500);
  // Auswahlwerkzeug: ohne Gizmo, das sonst an dieser Stelle Vorrang hätte
  await page.keyboard.press('q');
  const wA = await worldPos(boxes[0].id);
  const pA = await h.project([wA[0] - 0.38, wA[1] - 0.3, wA[2]]);
  await page.mouse.click(pA.x, pA.y);
  await h.wait(600);
  const first = await selection();
  await page.mouse.click(pA.x, pA.y);
  await h.wait(250);
  const second = await selection();
  check('Klick wählt das Objekt, zweiter Klick die Gruppe', first.join() === boxes[0].id && second.join() === group.id, `${first} → ${second}`);
  await st((id) => window.__previs.store.select([id]), group.id);
  const beforeUngroup = [await worldPos(boxes[0].id), await worldPos(boxes[1].id)];
  await page.keyboard.press('Control+Shift+g');
  await h.wait(250);
  all = await nodes();
  check('Strg + Umschalt + G löst die Gruppe auf', !all.find((n) => n.type === 'group') && all.find((n) => n.id === boxes[0].id).parentId === null);
  check('Auflösen erhält die Lage der Objekte', near(await worldPos(boxes[0].id), beforeUngroup[0], 1e-6) && near(await worldPos(boxes[1].id), beforeUngroup[1], 1e-6));
  await page.keyboard.press('Control+z');
  await h.wait(250);
  all = await nodes();
  const group2 = all.find((n) => n.type === 'group');
  check('Rückgängig stellt die Gruppe wieder her', !!group2 && all.find((n) => n.id === boxes[0].id).parentId === group2.id);

  // --- Drag-and-drop im Szenenbaum --------------------------------------------------------------
  const sphereWorld = await worldPos(sphere.id);
  const groupRow = row(group2.id);
  const gb = await groupRow.boundingBox();
  await row(sphere.id).dragTo(groupRow, { targetPosition: { x: gb.width / 2, y: gb.height / 2 } });
  await h.wait(300);
  all = await nodes();
  check('Ziehen auf eine Gruppe ordnet das Objekt unter', all.find((n) => n.id === sphere.id).parentId === group2.id);
  check('Unterordnen erhält die Lage im Raum', near(await worldPos(sphere.id), sphereWorld, 1e-6));
  // wieder heraus: vor die Figur ziehen (oberer Rand der Zeile)
  const figRow = row(figure.id);
  await row(sphere.id).dragTo(figRow, { targetPosition: { x: 60, y: 2 } });
  await h.wait(300);
  all = await nodes();
  check('Ziehen an den Zeilenrand holt das Objekt aus der Gruppe', all.find((n) => n.id === sphere.id).parentId === null);
  check('Herausziehen erhält die Lage im Raum', near(await worldPos(sphere.id), sphereWorld, 1e-6));
  const order = await st(() => window.__previs.store.useStore.getState().doc.rootIds);
  check('Objekt steht direkt vor der Zielzeile', order.indexOf(sphere.id) === order.indexOf(figure.id) - 1, order.join(','));
  // Eine Gruppe lässt sich nicht in sich selbst ziehen
  const childRow = row(boxes[0].id);
  await groupRow.dragTo(childRow, { targetPosition: { x: 80, y: 12 } });
  await h.wait(300);
  all = await nodes();
  check('Gruppe lässt sich nicht in ihr eigenes Kind ziehen', all.find((n) => n.id === group2.id).parentId === null);

  // --- Einrasten -------------------------------------------------------------------------------
  await st((id) => { const { store } = window.__previs; store.updateNode(id, 'Test', (n) => { n.transform.position = [0.13, n.transform.position[1], 0.07]; n.transform.rotation = [0, 0, 0, 1]; }); store.select([id]); store.requestFocus(); }, sphere.id);
  await h.wait(500);
  await h.tid('snap-toggle').click();
  await page.keyboard.press('w');
  await h.wait(250);
  const probe = async (wanted, pointAt) => {
    for (let d = 0.1; d < 3; d += 0.03) {
      const pt = await h.project(pointAt(d));
      await page.mouse.move(pt.x, pt.y);
      await h.wait(25);
      const axis = await st(() => window.__previs.controller.gizmo.axis);
      if (axis === wanted) return { pt, d };
    }
    return null;
  };
  let sp = (await byName('Ball')).pos;
  let hit = await probe('X', (d) => [sp[0] + d, sp[1], sp[2]]);
  if (!hit) throw new Error('Verschiebe-Griff nicht gefunden');
  await page.mouse.down();
  let to = await h.project([sp[0] + hit.d + 0.62, sp[1], sp[2]]);
  await page.mouse.move((hit.pt.x + to.x) / 2, (hit.pt.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await h.wait(200);
  const snapped = (await byName('Ball')).pos;
  const onGrid = Math.abs(snapped[0] / 0.25 - Math.round(snapped[0] / 0.25)) < 1e-6;
  check('Einrasten: Position liegt auf dem 0,25-m-Raster', onGrid && Math.abs(snapped[0] - sp[0]) > 0.3, `x ${sp[0]} → ${snapped[0]}`);
  await page.keyboard.press('e');
  await h.wait(250);
  sp = snapped;
  const c = Math.SQRT1_2;
  hit = await probe('Y', (d) => [sp[0] + d * c, sp[1], sp[2] + d * c]);
  if (!hit) throw new Error('Dreh-Ring nicht gefunden');
  await page.mouse.down();
  to = await h.project([sp[0] + hit.d * c + 0.3 * c, sp[1], sp[2] + hit.d * c - 0.3 * c]);
  await page.mouse.move((hit.pt.x + to.x) / 2, (hit.pt.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await h.wait(200);
  const rq = (await byName('Ball')).rot;
  const yawDeg = (Math.atan2(2 * (rq[3] * rq[1] + rq[0] * rq[2]), 1 - 2 * (rq[1] * rq[1] + rq[0] * rq[0])) * 180) / Math.PI;
  check('Einrasten: Drehung in 15°-Schritten', Math.abs(yawDeg) > 1 && Math.abs(yawDeg / 15 - Math.round(yawDeg / 15)) < 1e-4, `${yawDeg.toFixed(3)}°`);
  await h.tid('snap-toggle').click();
  await page.keyboard.press('q');

  // --- Lokale / globale Achsen -------------------------------------------------------------------
  await page.keyboard.press('w');
  await page.keyboard.press('l');
  await h.wait(150);
  const space1 = await st(() => ({ store: window.__previs.store.useStore.getState().space, gizmo: window.__previs.controller.gizmo.space }));
  await page.keyboard.press('l');
  await h.wait(150);
  const space2 = await st(() => ({ store: window.__previs.store.useStore.getState().space, gizmo: window.__previs.controller.gizmo.space }));
  check('L schaltet zwischen lokalen und globalen Achsen', space1.store === 'local' && space1.gizmo === 'local' && space2.store === 'world' && space2.gizmo === 'world', `${JSON.stringify(space1)} ${JSON.stringify(space2)}`);

  // --- Auf den Boden setzen ----------------------------------------------------------------------
  await st((id) => window.__previs.store.updateNode(id, 'Test', (n) => { n.transform.position[1] = 1.37; }), sphere.id);
  await h.wait(150);
  await page.keyboard.press('g');
  await h.wait(250);
  const minY = (id) => st((nodeId) => {
    const { controller } = window.__previs;
    const o = controller.engine.sync.getObject(nodeId).root;
    let min = Infinity;
    o.updateWorldMatrix(true, true);
    o.traverse((m) => {
      if (!m.isMesh) return;
      const g = m.geometry;
      const pos = g.getAttribute('position');
      const e = m.matrixWorld.elements;
      for (let i = 0; i < pos.count; i++) {
        const y = e[1] * pos.getX(i) + e[5] * pos.getY(i) + e[9] * pos.getZ(i) + e[13];
        if (y < min) min = y;
      }
    });
    return min;
  }, id);
  check('G setzt die Kugel auf den Boden', Math.abs(await minY(sphere.id)) < 1e-4, `tiefster Punkt ${(await minY(sphere.id)).toExponential(2)} m`);
  // gekippter Quader
  await st((id) => { const { store } = window.__previs; const a = Math.PI / 5; store.updateNode(id, 'Test', (n) => { n.transform.rotation = [0, 0, Math.sin(a / 2), Math.cos(a / 2)]; n.transform.position[1] = 2; }); store.select([id]); }, boxes[0].id);
  await h.wait(150);
  await h.tid('drop-ground').click();
  await h.wait(250);
  check('Gekippter Quader (in Gruppe) steht mit der tiefsten Kante auf dem Boden', Math.abs(await minY(boxes[0].id)) < 1e-4, `tiefster Punkt ${(await minY(boxes[0].id)).toExponential(2)} m`);

  // --- Duplizieren --------------------------------------------------------------------------------
  await row(figure.id).click();
  const countBefore = (await nodes()).length;
  await page.keyboard.press('Control+d');
  await h.wait(250);
  all = await nodes();
  const dupId = (await selection())[0];
  const dup = all.find((n) => n.id === dupId);
  check('Strg + D dupliziert die Figur', all.length === countBefore + 1 && dup && dup.id !== figure.id && dup.type === 'figure', dup ? `${dup.name} (${dup.id})` : '');
  check('Das Duplikat steht versetzt', dup && Math.hypot(dup.pos[0] - figure.pos[0], dup.pos[2] - figure.pos[2]) > 0.1);
  // unabhängige Pose
  const poseDiff = await st(({ a, b }) => {
    const { store, presets } = window.__previs;
    const s0 = store.useStore.getState();
    const equalBefore = JSON.stringify(s0.doc.nodes[a].pose) === JSON.stringify(s0.doc.nodes[b].pose);
    store.updateNode(b, 'Test', (n) => { n.pose = presets.resolvePreset('sit', n.proportions); });
    const s1 = store.useStore.getState();
    return { equalBefore, differentAfter: JSON.stringify(s1.doc.nodes[a].pose) !== JSON.stringify(s1.doc.nodes[b].pose) };
  }, { a: figure.id, b: dupId });
  check('Duplikat übernimmt die Pose und ist danach unabhängig', poseDiff.equalBefore && poseDiff.differentAfter);

  // --- Ausblenden, Sperren -------------------------------------------------------------------------
  await row(sphere.id).click();
  await page.keyboard.press('h');
  await h.wait(200);
  const hidden = await st((id) => ({ doc: window.__previs.store.useStore.getState().doc.nodes[id].visible, obj: window.__previs.controller.engine.sync.getObject(id).root.visible }), sphere.id);
  check('H blendet die Auswahl aus', hidden.doc === false && hidden.obj === false);
  await page.keyboard.press('h');
  await h.wait(200);
  check('H blendet wieder ein', (await byName('Ball')).visible === true);
  await st((id) => { window.__previs.store.setNodeFlag([id], 'locked', true); window.__previs.store.clearSelection(); }, sphere.id);
  await h.wait(200);
  const ps = await h.project(await worldPos(sphere.id));
  await page.mouse.click(ps.x, ps.y);
  await h.wait(250);
  check('Gesperrtes Objekt lässt sich im Viewport nicht auswählen', !(await selection()).includes(sphere.id), String(await selection()));
  await row(sphere.id).click();
  await h.wait(150);
  check('Im Szenenbaum bleibt es auswählbar', (await selection()).includes(sphere.id));
  const lockedPos = (await byName('Ball')).pos;
  await page.keyboard.press('Delete');
  await h.wait(200);
  const stillThere = !!(await byName('Ball'));
  const toastText = await page.locator('[data-testid="toast"]').allTextContents();
  check('Gesperrtes Objekt wird mit Entf nicht gelöscht (mit Hinweis)', stillThere && toastText.some((t) => t.includes('gesperrt')), toastText.join(' | '));
  await st((id) => window.__previs.store.setNodeFlag([id], 'locked', false), sphere.id);

  // --- Löschen -------------------------------------------------------------------------------------
  await row(dupId).click();
  await page.keyboard.press('Delete');
  await h.wait(200);
  check('Entf löscht die Auswahl', !(await nodes()).find((n) => n.id === dupId));
  await page.keyboard.press('Control+z');
  await h.wait(200);
  check('Rückgängig stellt das gelöschte Objekt wieder her', !!(await nodes()).find((n) => n.id === dupId));
  // Gruppe löschen entfernt die Kinder mit
  await row(group2.id).click();
  await page.keyboard.press('Delete');
  await h.wait(200);
  all = await nodes();
  check('Gruppe löschen entfernt auch ihre Kinder', !all.find((n) => n.id === group2.id) && !all.find((n) => n.id === boxes[0].id));
  await page.keyboard.press('Control+z');
  await h.wait(200);
  all = await nodes();
  check('Rückgängig stellt Gruppe und Kinder wieder her', !!all.find((n) => n.id === group2.id) && all.find((n) => n.id === boxes[0].id)?.parentId === group2.id);

}

// ---------------------------------------------------------------------------------------------
// Gemeinsame Hilfen der folgenden Abschnitte
// ---------------------------------------------------------------------------------------------

const BEISPIELE = path.join(H.ROOT, 'beispiel-assets');
const A = (page, name, ...args) => page.evaluate(([n, a]) => window.__abnahme[n](...a), [name, args]);
const zeile = (page, id) => page.locator(`[data-testid="tree-row"][data-node-id="${id}"]`);
const abstand = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const zahl = (text) => Number(String(text).replace(',', '.'));
const m = (v, n = 2) => (Array.isArray(v) ? `[${v.map((x) => x.toFixed(n)).join(', ')}]` : v.toFixed(n));

/** Erste Stelle, an der sich zwei Datenstrukturen unterscheiden (die Reihenfolge der Schlüssel zählt nicht), sonst null. */
function ersterUnterschied(a, b, pfad = '') {
  if (a === b) return null;
  const istObjekt = (v) => v !== null && typeof v === 'object';
  if (!istObjekt(a) || !istObjekt(b) || Array.isArray(a) !== Array.isArray(b)) return `${pfad || 'Wurzel'}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`;
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const d = ersterUnterschied(a[k], b[k], pfad ? `${pfad}.${k}` : k);
    if (d) return d.length > 220 ? `${d.slice(0, 220)} …` : d;
  }
  return null;
}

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

/** Stellt einen beschrifteten Schalter auf den gewünschten Zustand. */
async function schalter(page, h, beschriftung, an) {
  const label = page.locator('label.toggle', { hasText: beschriftung });
  const kasten = label.locator('input[type="checkbox"]');
  if ((await kasten.isChecked()) !== an) await label.click();
  await h.wait(100);
  return (await kasten.isChecked()) === an;
}

/** Klappt einen Abschnitt der Eigenschaften auf, falls er zu ist. */
async function abschnittAuf(page, h, titel) {
  const kopf = page.locator('.section-toggle', { hasText: titel }).first();
  if ((await kopf.getAttribute('aria-expanded')) !== 'true') await kopf.click();
  await h.wait(120);
}

async function ziehe(page, h, von, nach) {
  await page.mouse.move(von.x, von.y);
  await h.wait(120);
  await page.mouse.down();
  await page.mouse.move(von.x + (nach.x - von.x) * 0.35, von.y + (nach.y - von.y) * 0.35, { steps: 4 });
  await page.mouse.move(nach.x, nach.y, { steps: 8 });
  await page.mouse.up();
  await h.wait(250);
}

/** Lage eines Objekts in der 3D-Szene (Weltkoordinaten), passend zum aktuellen Projektstand. */
const weltLage = (h, id) =>
  h.ev((nodeId) => {
    const { controller, store } = window.__previs;
    const s = store.useStore.getState();
    controller.engine.applyDocument(store.evaluatedDoc(s), s.time);
    const o = controller.engine.sync.getObject(nodeId).root;
    o.updateWorldMatrix(true, false);
    const e = o.matrixWorld.elements;
    return [e[12], e[13], e[14]];
  }, id);

/** Exportiert den aktuellen Frame (RGB und Objekt-IDs) und liefert Bilder, Metadaten und Auswertungen je Objekt. */
async function bild(h, patch = {}, size = { width: 480, height: 270 }) {
  const ex = await h.exportiere({ range: { mode: 'current' }, passes: { rgb: true, depth: false, pose: false, mask: false, normal: false, objectId: true }, ...patch }, size);
  const datei = (ordner) => Buffer.from(ex.files[Object.keys(ex.files).find((k) => k.startsWith(`${ordner}/`))], 'base64');
  const meta = JSON.parse(Buffer.from(ex.files['metadata.json'], 'base64').toString('utf8'));
  const rgb = H.lesePng(datei('rgb'));
  const ids = H.lesePng(datei('object_id'));
  const maskeVon = (id) => {
    const o = meta.passes.objectId.objects.find((e) => e.id === id);
    return o ? H.maske(ids, (r, g, b) => r === o.color[0] && g === o.color[1] && b === o.color[2]) : new Uint8Array(ids.width * ids.height);
  };
  const flaeche = (id) => H.zaehle(maskeVon(id));
  /** Mittlere Farbe des RGB-Bilds innerhalb der Fläche eines Objekts. */
  const farbe = (id) => {
    const maske = maskeVon(id);
    const s = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < maske.length; i++) {
      if (!maske[i]) continue;
      n++;
      for (let k = 0; k < 3; k++) s[k] += rgb.data[i * 4 + k];
    }
    return n ? s.map((v) => v / n) : [0, 0, 0];
  };
  const punkt = (x, y) => [0, 1, 2].map((k) => rgb.data[(y * rgb.width + x) * 4 + k]);
  return { meta, rgb, ids, flaeche, farbe, punkt, breite: rgb.width, hoehe: rgb.height };
}

// ---------------------------------------------------------------------------------------------
// Figuren und Posen
// ---------------------------------------------------------------------------------------------

async function posen(page, h, check) {
  const pose = async (id) => (await A(page, 'knotenDaten', id)).pose;
  const gelenke = (id) => A(page, 'gelenkeWelt', id);
  const q = (p, j) => p.joints[j] ?? [0, 0, 0, 1];
  /** Gleiche Gelenkdrehungen (q und −q beschreiben dieselbe Drehung). */
  const gleichePose = (a, b, eps = 1e-6) =>
    [...new Set([...Object.keys(a.joints), ...Object.keys(b.joints)])].every((j) => Math.abs(Math.abs(q(a, j).reduce((s, v, i) => s + v * q(b, j)[i], 0)) - 1) < eps);

  await neuesProjekt(h);
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  const figs = (await A(page, 'knoten')).filter((n) => n.type === 'figure').map((n) => n.id);
  check('Zwei Figuren angelegt', figs.length === 2);

  // --- Alle Grundposen ------------------------------------------------------------------------------
  await zeile(page, figs[0]).click();
  await h.wait(200);
  const vorlagen = await page.locator('[data-testid^="preset-"]').evaluateAll((els) => els.map((el) => el.dataset.testid));
  const haltungen = new Set();
  for (const vorlage of vorlagen) {
    await h.tid(vorlage).click();
    await h.wait(60);
    const p = await pose(figs[0]);
    haltungen.add(JSON.stringify([Object.keys(p.joints).sort().map((j) => [j, ...p.joints[j].map((v) => v.toFixed(4))]), p.rootOffset.map((v) => v.toFixed(4))]));
  }
  check('20 Grundposen stehen zur Wahl, jede ergibt eine andere Haltung', vorlagen.length === 20 && haltungen.size === 20, `${vorlagen.length} Vorlagen, ${haltungen.size} verschiedene Haltungen`);

  // --- Grundpose und Spiegeln ------------------------------------------------------------------
  await h.tid('preset-wave').click();
  await h.wait(200);
  const winken = await pose(figs[0]);
  const g0 = await gelenke(figs[0]);
  const ursprungX = (await A(page, 'knotenDaten', figs[0])).transform.position[0];
  check('Grundpose „Winken“: eine Hand ist deutlich höher als die andere', Math.abs(g0.hand_l[1] - g0.hand_r[1]) > 0.3, `links ${m(g0.hand_l[1])} m, rechts ${m(g0.hand_r[1])} m`);
  await h.tid('pose-mirror').click();
  await h.wait(200);
  const g1 = await gelenke(figs[0]);
  check(
    '„Spiegeln“ tauscht die Körperseiten',
    Math.abs(g1.hand_l[1] - g0.hand_r[1]) < 0.01 && Math.abs(g1.hand_r[1] - g0.hand_l[1]) < 0.01 && Math.abs(g1.hand_l[0] - ursprungX + (g0.hand_r[0] - ursprungX)) < 0.01,
    `Handhöhen links/rechts ${m(g0.hand_l[1])}/${m(g0.hand_r[1])} m → ${m(g1.hand_l[1])}/${m(g1.hand_r[1])} m`,
  );
  await h.tid('pose-mirror').click();
  await h.wait(200);
  check('Zweimal spiegeln ergibt wieder die Ausgangspose', gleichePose(await pose(figs[0]), winken));

  // --- Kopieren, Einfügen, Zurücksetzen, Übertragen ------------------------------------------------
  await h.tid('pose-copy').click();
  await zeile(page, figs[1]).click();
  await h.tid('pose-paste').click();
  await h.wait(200);
  check('Pose kopiert und in die zweite Figur eingefügt', gleichePose(await pose(figs[1]), winken));
  await h.tid('pose-reset').click();
  await h.wait(200);
  check('„Zurücksetzen“ wirkt nur auf die gewählte Figur', !gleichePose(await pose(figs[1]), winken, 1e-3) && gleichePose(await pose(figs[0]), winken));
  await zeile(page, figs[0]).click();
  await page.locator('.row', { hasText: 'Übertragen auf' }).locator('select').selectOption(figs[1]);
  await h.wait(200);
  check('„Übertragen auf“ gibt die Pose an die gewählte Figur weiter', gleichePose(await pose(figs[1]), winken));

  // --- Eigene Posen ----------------------------------------------------------------------------
  await h.tid('pose-name').fill('Gruß');
  await h.tid('pose-save').click();
  await h.wait(250);
  const bibliothek = await h.ev(() => window.__previs.store.useStore.getState().doc.poseLibrary.map((p) => p.name));
  check('Eigene Pose „Gruß“ in der Projektbibliothek gespeichert', bibliothek.join() === 'Gruß' && (await h.tid('pose-entry').count()) === 1, bibliothek.join(', '));
  await zeile(page, figs[1]).click();
  await h.tid('pose-reset').click();
  await h.wait(150);
  await h.tid('pose-entry').filter({ hasText: 'Gruß' }).getByRole('button', { name: 'Anwenden' }).click();
  await h.wait(200);
  check('Gespeicherte Pose auf die andere Figur angewendet', gleichePose(await pose(figs[1]), winken));

  // --- Gelenkgrenzen ---------------------------------------------------------------------------
  await h.tid('pose-reset').click();
  await h.tid('joint-shin_l').click();
  await h.wait(250);
  const beuge = async (grad) => {
    await feld(h, 'joint-rot-0', grad);
    return zahl(await h.tid('joint-rot-0').inputValue());
  };
  const mitGrenzen = [await beuge(170), await beuge(-170)];
  check(
    'Gelenkgrenzen: Das Knie lässt sich nur in eine Richtung beugen und nicht um 170°',
    Math.min(...mitGrenzen.map(Math.abs)) < 30 && Math.max(...mitGrenzen.map(Math.abs)) < 169,
    `eingegeben +170° und −170°, übernommen ${mitGrenzen[0]}° und ${mitGrenzen[1]}°`,
  );
  await schalter(page, h, 'Gelenkgrenzen beachten', false);
  const ohneGrenzen = [await beuge(170), await beuge(-170)];
  check('Ohne „Gelenkgrenzen beachten“ wird die Eingabe unverändert übernommen', Math.abs(ohneGrenzen[0] - 170) < 0.6 && Math.abs(ohneGrenzen[1] + 170) < 0.6, `${ohneGrenzen[0]}° und ${ohneGrenzen[1]}°`);
  await schalter(page, h, 'Gelenkgrenzen beachten', true);
  await h.tid('pose-reset').click();
  await h.wait(200);

  // --- Becken und Füße ziehen (IK) -----------------------------------------------------------------
  await h.tid('viewport').hover();
  await page.keyboard.press('f');
  await h.wait(700);
  await page.keyboard.press('Escape'); // Gelenkauswahl aufheben, Pose-Modus bleibt
  await h.wait(150);
  if (!(await A(page, 'zustand')).poseModus) {
    await zeile(page, figs[1]).click();
    await page.keyboard.press('p');
    await h.wait(300);
  }
  const fuesseFix = 'beim Ziehen des Beckens fixieren';
  const ausgangslage = await h.ev(() => window.__previs.store.useStore.getState().pinFeet);
  check('Füße fixieren ist zunächst ausgeschaltet und lässt sich einschalten', ausgangslage === false && (await schalter(page, h, fuesseFix, true)));
  let vor = await gelenke(figs[1]);
  let griff = await h.project(vor.pelvis);
  await ziehe(page, h, griff, { x: griff.x, y: griff.y + 70 });
  let nach = await gelenke(figs[1]);
  check(
    'Becken nach unten gezogen: Die Füße bleiben stehen, die Beine beugen sich',
    vor.pelvis[1] - nach.pelvis[1] > 0.05 && abstand(vor.foot_l, nach.foot_l) < 0.02 && abstand(vor.foot_r, nach.foot_r) < 0.02 && nach.shin_l[1] < vor.shin_l[1] - 0.01,
    `Becken ${m(vor.pelvis[1])} → ${m(nach.pelvis[1])} m, Füße bewegt um ${m(abstand(vor.foot_l, nach.foot_l) * 1000, 1)} und ${m(abstand(vor.foot_r, nach.foot_r) * 1000, 1)} mm`,
  );
  await page.keyboard.press('Control+z');
  await h.wait(200);
  await schalter(page, h, fuesseFix, false);
  vor = await gelenke(figs[1]);
  griff = await h.project(vor.pelvis);
  await ziehe(page, h, griff, { x: griff.x, y: griff.y - 60 });
  nach = await gelenke(figs[1]);
  const hub = nach.pelvis[1] - vor.pelvis[1];
  check('Ohne fixierte Füße hebt das Ziehen am Becken die ganze Figur', hub > 0.05 && Math.abs(nach.foot_l[1] - vor.foot_l[1] - hub) < 0.02, `Becken +${m(hub)} m, Fuß +${m(nach.foot_l[1] - vor.foot_l[1])} m`);
  await page.keyboard.press('Control+z');
  await h.wait(200);
  vor = await gelenke(figs[1]);
  griff = await h.project(vor.foot_l);
  await ziehe(page, h, griff, { x: griff.x + 25, y: griff.y - 55 });
  nach = await gelenke(figs[1]);
  check(
    'Fuß gezogen (IK): Der Fuß folgt, Becken und anderer Fuß bleiben an ihrem Platz',
    abstand(vor.foot_l, nach.foot_l) > 0.08 && abstand(vor.pelvis, nach.pelvis) < 0.01 && abstand(vor.foot_r, nach.foot_r) < 0.01,
    `Fuß bewegt um ${m(abstand(vor.foot_l, nach.foot_l))} m, Becken um ${m(abstand(vor.pelvis, nach.pelvis) * 1000, 1)} mm`,
  );
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await h.wait(250);

  // --- Körpergröße und Farbe -------------------------------------------------------------------
  await zeile(page, figs[1]).click();
  await h.tid('pose-reset').click();
  await h.wait(200);
  const klein = await gelenke(figs[1]);
  await abschnittAuf(page, h, 'Körper');
  await feld(h, page.locator('.row', { hasText: 'Körpergröße' }).locator('input:not([type="range"])'), '1,95');
  await h.wait(200);
  const gross = await gelenke(figs[1]);
  const faktor = 1.95 / 1.75;
  check(
    'Körpergröße von 1,75 m auf 1,95 m gestellt: Kopf und Knöchel liegen im selben Verhältnis höher',
    Math.abs(gross.head[1] / klein.head[1] - faktor) < 0.03 && Math.abs(gross.foot_l[1] / klein.foot_l[1] - faktor) < 0.06,
    `Kopfgelenk ${m(klein.head[1])} → ${m(gross.head[1])} m, Knöchel ${m(klein.foot_l[1], 3)} → ${m(gross.foot_l[1], 3)} m`,
  );
  const groessen = [(await A(page, 'knotenDaten', figs[0])).proportions.height, (await A(page, 'knotenDaten', figs[1])).proportions.height];
  check('Die andere Figur behält ihre Größe', groessen[0] === 1.75 && groessen[1] === 1.95, `${groessen[0]} m und ${groessen[1]} m`);
  await abschnittAuf(page, h, 'Material');
  await feld(h, 'material-color', '#2255cc');
  await h.wait(200);
  await h.ev(() => window.__previs.store.requestFocus());
  await h.wait(500);
  const b = await bild(h);
  const blau = b.farbe(figs[1]);
  const anders = b.farbe(figs[0]);
  check(
    'Farbe der Figur geändert: Im exportierten Farbbild ist nur diese Figur blau',
    b.flaeche(figs[1]) > 100 && blau[2] > blau[0] + 40 && Math.abs(anders[2] - anders[0]) < 40,
    `mittlere Farbe ${m(blau, 0)} gegenüber ${m(anders, 0)} bei der anderen Figur`,
  );
}

// ---------------------------------------------------------------------------------------------
// Kameras, Ansichten und Darstellung
// ---------------------------------------------------------------------------------------------

async function kameras(page, h, check) {
  const doc = () => h.ev(() => JSON.parse(JSON.stringify(window.__previs.store.useStore.getState().doc)));
  const ansicht = () => h.ev(() => window.__previs.controller.getEditorView());
  const ohneAuswahl = async () => {
    await h.ev(() => window.__previs.store.clearSelection());
    await h.wait(150);
  };

  await neuesProjekt(h);
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.tid('add-shape-box').click();
  await h.wait(300);
  let knoten = await A(page, 'knoten');
  const boxen = knoten.filter((n) => n.type === 'primitive').map((n) => n.id);
  const kamera1 = knoten.find((n) => n.type === 'camera').id;
  const stelle = async (id, x, z) => {
    await zeile(page, id).click();
    await feld(h, 'pos-0', x);
    await feld(h, 'pos-2', z);
  };
  await stelle(boxen[0], -1.2, 2);
  await stelle(boxen[1], 1.2, -4);
  await zeile(page, kamera1).click();
  if (!(await h.tid('camera-use-target').isChecked())) await h.tid('camera-use-target').locator('xpath=..').click();
  await feld(h, 'pos-0', 0);
  await feld(h, 'pos-1', 1.5);
  await feld(h, 'pos-2', 8);
  await feld(h, 'camera-target-0', 0);
  await feld(h, 'camera-target-1', 0.5);
  await feld(h, 'camera-target-2', 0);

  // --- Projektion und Sichtfeld ----------------------------------------------------------------
  let b = await bild(h);
  const persp = boxen.map((id) => b.flaeche(id));
  check('Perspektivische Kamera: Der nähere Würfel erscheint deutlich größer', b.meta.camera.projection === 'perspective' && persp[0] > persp[1] * 2 && persp[1] > 50, `${persp[0]} und ${persp[1]} Bildpunkte`);
  await page.getByRole('radio', { name: 'Orthografisch' }).click();
  await h.wait(250);
  b = await bild(h);
  const ortho = boxen.map((id) => b.flaeche(id));
  check(
    'Orthografische Kamera: Beide Würfel erscheinen gleich groß',
    b.meta.camera.projection === 'orthographic' && ortho[0] > 100 && Math.abs(ortho[0] - ortho[1]) / ortho[0] < 0.05,
    `${ortho[0]} und ${ortho[1]} Bildpunkte`,
  );
  await page.getByRole('radio', { name: 'Perspektive' }).click();
  await h.wait(200);
  const fovVorher = zahl(await h.tid('camera-fov').inputValue());
  await feld(h, 'camera-fov', 20);
  b = await bild(h);
  const tele = b.flaeche(boxen[1]);
  const brennweite = 12 / Math.tan((10 * Math.PI) / 180);
  check(
    `Sichtfeld von ${fovVorher}° auf 20° verkleinert: Das Motiv wird größer, die Brennweite steht in den Metadaten`,
    fovVorher > 25 && tele > persp[1] * 1.5 && b.meta.camera.fovVertical === 20 && Math.abs(b.meta.camera.focalLengthMm - brennweite) < 0.05,
    `hinterer Würfel ${persp[1]} → ${tele} Bildpunkte, ${b.meta.camera.focalLengthMm} mm`,
  );
  await feld(h, 'camera-fov', fovVorher);

  // --- Mehrere Kameras -------------------------------------------------------------------------
  await h.tid('library-tab-lights').click();
  await h.tid('add-camera').click();
  await h.wait(300);
  knoten = await A(page, 'knoten');
  const kamera2 = knoten.filter((n) => n.type === 'camera').map((n) => n.id).find((id) => id !== kamera1);
  await zeile(page, kamera2).click();
  if (!(await h.tid('camera-use-target').isChecked())) await h.tid('camera-use-target').locator('xpath=..').click();
  await feld(h, 'pos-0', 7);
  await feld(h, 'pos-1', 1.5);
  await feld(h, 'pos-2', -1);
  await feld(h, 'camera-target-0', 0);
  await feld(h, 'camera-target-1', 0.5);
  await feld(h, 'camera-target-2', -1);
  await ohneAuswahl();
  await h.tid('active-camera').selectOption(kamera1);
  await h.wait(150);
  const vonEins = await bild(h);
  await h.tid('active-camera').selectOption(kamera2);
  await h.wait(150);
  const vonZwei = await bild(h);
  check(
    'Zweite Kamera als Ausgabekamera gewählt: Der Export stammt von ihr',
    !!kamera2 && (await doc()).activeCameraId === kamera2 && vonEins.meta.camera.id === kamera1 && vonZwei.meta.camera.id === kamera2 && H.unterschied(H.maske(vonEins.ids, (r, g, bl) => (r | g | bl) !== 0), H.maske(vonZwei.ids, (r, g, bl) => (r | g | bl) !== 0)) > 200,
    `${vonEins.meta.camera.name} → ${vonZwei.meta.camera.name}`,
  );
  await zeile(page, kamera1).click();
  await h.tid('camera-make-active').click();
  await h.wait(150);
  check('„Als Ausgabekamera verwenden“ macht die erste Kamera wieder aktiv', (await doc()).activeCameraId === kamera1);
  await h.tid('open-export').click();
  await h.tid('export-dialog').waitFor();
  await h.tid('export-camera').selectOption(kamera2);
  await h.wait(150);
  await page.keyboard.press('Escape');
  await h.wait(250);
  b = await bild(h);
  check('Im Exportdialog lässt sich eine andere Kamera als die Ausgabekamera wählen', b.meta.camera.id === kamera2 && (await doc()).activeCameraId === kamera1, b.meta.camera.name);
  await h.tid('open-export').click();
  await h.tid('export-dialog').waitFor();
  await h.tid('export-camera').selectOption('');
  await page.keyboard.press('Escape');
  await h.wait(250);

  // --- Editoransicht: Standardansichten, gespeicherte Ansichten, Kamera aus Ansicht --------------
  await ohneAuswahl();
  await h.tid('viewport').hover();
  const frei = await ansicht();
  await h.tid('save-view').click();
  await h.wait(200);
  check('Editoransicht gemerkt', (await h.tid('saved-view').count()) === 1 && (await doc()).editor.savedViews.length === 1);
  await h.tid('viewport').hover();
  await page.keyboard.press('7');
  await h.wait(500);
  const oben = await ansicht();
  const hoehe = oben.position[1] - oben.target[1];
  check(
    'Taste 7 zeigt die Szene von oben',
    hoehe > 1 && Math.hypot(oben.position[0] - oben.target[0], oben.position[2] - oben.target[2]) < hoehe * 0.02,
    `Standpunkt ${m(oben.position)}, Blickziel ${m(oben.target)}`,
  );
  await page.keyboard.press('1');
  await h.wait(500);
  const vorn = await ansicht();
  check(
    'Taste 1 zeigt die Szene von vorn',
    vorn.position[2] - vorn.target[2] > 1 && Math.abs(vorn.position[0] - vorn.target[0]) < 0.05 && Math.abs(vorn.position[1] - vorn.target[1]) < 0.05,
    `Standpunkt ${m(vorn.position)}, Blickziel ${m(vorn.target)}`,
  );
  await h.tid('saved-view').first().getByRole('button', { name: 'Anzeigen' }).click();
  await h.wait(500);
  const zurueck = await ansicht();
  check('Die gemerkte Ansicht stellt Standpunkt und Blickziel wieder her', abstand(zurueck.position, frei.position) < 1e-3 && abstand(zurueck.target, frei.target) < 1e-3, `Standpunkt ${m(zurueck.position)}`);
  await zeile(page, kamera2).click();
  await h.tid('camera-from-view').click();
  await h.wait(200);
  const k2 = (await doc()).nodes[kamera2];
  check('„Kamera ← Editoransicht“ setzt die Kamera an den Standpunkt der Ansicht', abstand(k2.transform.position, frei.position) < 1e-3, `Kamera ${m(k2.transform.position)}`);

  // --- Bildrahmen, Kompositionshilfe, Seitenverhältnis und Auflösung -----------------------------
  await ohneAuswahl();
  await h.tid('view-camera').click();
  await h.wait(400);
  let rahmen = await page.locator('.frame-outline').boundingBox();
  check('Kameraansicht zeigt den Bildrahmen im Seitenverhältnis 16:9', !!rahmen && Math.abs(rahmen.width / rahmen.height - 16 / 9) < 0.02, rahmen ? `${Math.round(rahmen.width)} × ${Math.round(rahmen.height)} Pixel` : 'kein Rahmen');
  await page.locator('select[title="Kompositionshilfe"]').selectOption('thirds');
  await h.wait(200);
  check('Kompositionshilfe „Drittelregel“ zeichnet vier Linien in den Rahmen', (await page.locator('.frame-outline svg.guides line').count()) === 4);
  await page.locator('select[title="Kompositionshilfe"]').selectOption('none');
  await page.getByRole('radio', { name: '9:16' }).click();
  await h.wait(400);
  rahmen = await page.locator('.frame-outline').boundingBox();
  b = await bild(h, {}, null);
  check(
    'Seitenverhältnis 9:16: Rahmen und exportiertes Bild sind hochkant',
    !!rahmen && Math.abs(rahmen.width / rahmen.height - 9 / 16) < 0.02 && Math.abs(b.breite / b.hoehe - 9 / 16) < 0.005,
    `Export ${b.breite} × ${b.hoehe}`,
  );
  await page.getByRole('radio', { name: '1:1' }).click();
  await h.wait(300);
  b = await bild(h, {}, null);
  check('Seitenverhältnis 1:1: Das exportierte Bild ist quadratisch', b.breite === b.hoehe, `Export ${b.breite} × ${b.hoehe}`);
  await page.getByRole('radio', { name: 'Frei' }).click();
  await feld(h, 'output-width', 800);
  await feld(h, 'output-height', 300);
  b = await bild(h, {}, null);
  check('Freies Format 800 × 300: Der Export hat genau diese Größe, unabhängig vom Fenster', b.breite === 800 && b.hoehe === 300, `Export ${b.breite} × ${b.hoehe}`);
  await page.getByRole('radio', { name: '16:9' }).click();
  await h.wait(200);
  const vorgabe = await h.tid('resolution-preset').evaluate((el) => el.options[el.selectedIndex].textContent);
  const groesse = (await doc()).output;
  check(
    'Zurück auf 16:9 wird die nächstliegende Vorgabe gewählt; Größen, die das Format nur annähernd treffen, sind gekennzeichnet',
    groesse.width === 832 && groesse.height === 480 && vorgabe.includes('≈ 16:9'),
    vorgabe,
  );
  await h.tid('view-editor').click();
  await h.wait(300);

  // --- Darstellung: Ton-Modus, Qualität, Hintergrund -----------------------------------------------
  await zeile(page, boxen[0]).click();
  await abschnittAuf(page, h, 'Material');
  await feld(h, 'material-color', '#d02020');
  await ohneAuswahl();
  b = await bild(h);
  const rot = b.farbe(boxen[0]);
  await h.tid('toggle-clay').click();
  await h.wait(250);
  b = await bild(h);
  const ton = b.farbe(boxen[0]);
  check(
    'Ton-Modus: Der rote Würfel erscheint im Export in neutralem Ton, das Projekt behält seine Farbe',
    rot[0] - rot[2] > 60 && Math.abs(ton[0] - ton[2]) < 40 && (await doc()).nodes[boxen[0]].material.color === '#d02020' && (await doc()).render.displayMode === 'clay',
    `Originalmaterial ${m(rot, 0)} → Ton ${m(ton, 0)}`,
  );
  await h.tid('toggle-clay').click();
  await h.wait(200);

  // --- Schatten -----------------------------------------------------------------------------------
  await abschnittAuf(page, h, 'Darstellung');
  const schatten = {};
  for (const [name, licht, kontakt] of [
    ['beide', true, true],
    ['keine', false, false],
    ['licht', true, false],
    ['kontakt', false, true],
  ]) {
    await schalter(page, h, 'Lichtschatten', licht);
    await schalter(page, h, 'Kontaktschatten', kontakt);
    await h.wait(150);
    schatten[name] = await bild(h);
  }
  await schalter(page, h, 'Lichtschatten', true);
  await schalter(page, h, 'Kontaktschatten', true);
  /** Bodenpunkte (kein Objekt), die in `a` deutlich dunkler sind als in `vergleich`. */
  const dunkler = (a, vergleich) => {
    let n = 0;
    for (let i = 0; i < a.breite * a.hoehe; i++) {
      if (a.ids.data[i * 4] | a.ids.data[i * 4 + 1] | a.ids.data[i * 4 + 2]) continue;
      const hier = a.rgb.data[i * 4] + a.rgb.data[i * 4 + 1] + a.rgb.data[i * 4 + 2];
      const dort = vergleich.rgb.data[i * 4] + vergleich.rgb.data[i * 4 + 1] + vergleich.rgb.data[i * 4 + 2];
      if (dort - hier > 18) n++;
    }
    return n;
  };
  const durchLicht = dunkler(schatten.licht, schatten.keine);
  const durchKontakt = dunkler(schatten.kontakt, schatten.keine);
  const umgekehrt = dunkler(schatten.keine, schatten.beide);
  check('Lichtschatten: Die Würfel werfen Schatten auf den Boden', durchLicht > 150 && umgekehrt === 0, `${durchLicht} Bodenpunkte dunkler als ohne Schatten`);
  check('Kontaktschatten dunkeln den Boden unmittelbar an den Würfeln ab', durchKontakt > 20, `${durchKontakt} Bodenpunkte dunkler als ohne Schatten`);

  // --- Ausgabevorschau in der Editoransicht -----------------------------------------------------------
  const vorschau = page.locator('.preview-outline');
  const vorschauKnopf = h.tid('view-preview');
  if ((await vorschauKnopf.getAttribute('aria-pressed')) !== 'true') await vorschauKnopf.click();
  await h.wait(400);
  const kasten = (await vorschau.count()) ? await vorschau.boundingBox() : null;
  // Wo liegt der rote Würfel im Bild der Ausgabekamera? An derselben Stelle muss die Vorschau rot sein.
  const vergleichsbild = schatten.beide;
  const kennfarbe = vergleichsbild.meta.passes.objectId.objects.find((o) => o.id === boxen[0]).color;
  const mitte = [0, 0, 0];
  for (let i = 0; i < vergleichsbild.breite * vergleichsbild.hoehe; i++) {
    if (vergleichsbild.ids.data[i * 4] !== kennfarbe[0] || vergleichsbild.ids.data[i * 4 + 1] !== kennfarbe[1] || vergleichsbild.ids.data[i * 4 + 2] !== kennfarbe[2]) continue;
    mitte[0] += i % vergleichsbild.breite;
    mitte[1] += Math.floor(i / vergleichsbild.breite);
    mitte[2]++;
  }
  let probe = [0, 0, 0];
  if (kasten && mitte[2]) {
    const foto = H.lesePng(await page.screenshot({ clip: kasten }));
    const px = Math.min(foto.width - 1, Math.round(((mitte[0] / mitte[2] + 0.5) / vergleichsbild.breite) * foto.width));
    const py = Math.min(foto.height - 1, Math.round(((mitte[1] / mitte[2] + 0.5) / vergleichsbild.hoehe) * foto.height));
    probe = [0, 1, 2].map((k) => foto.data[(py * foto.width + px) * 4 + k]);
  }
  const ausgabe = (await doc()).output;
  check(
    'Die Editoransicht zeigt eine Vorschau der Ausgabekamera: Seitenverhältnis der Ausgabe, der rote Würfel an derselben Stelle wie im Export',
    !!kasten && Math.abs(kasten.width / kasten.height - ausgabe.width / ausgabe.height) < 0.02 && probe[0] - probe[2] > 60,
    kasten ? `${Math.round(kasten.width)} × ${Math.round(kasten.height)} Pixel bei Ausgabe ${ausgabe.width} × ${ausgabe.height}, Farbe an der Würfelmitte ${m(probe, 0)}` : 'keine Vorschau',
  );
  await vorschauKnopf.click();
  await h.wait(250);
  const ausgeblendet = (await vorschau.count()) === 0;
  await vorschauKnopf.click();
  await h.wait(250);
  await vorschau.click();
  await h.wait(300);
  check('Die Vorschau lässt sich ausblenden; ein Klick auf sie wechselt zur Kameraansicht', ausgeblendet && (await A(page, 'zustand')).ansicht === 'camera');
  await h.tid('view-editor').click();
  await h.wait(300);

  const schattenkarte = () =>
    h.ev(() => {
      let size = 0;
      window.__previs.controller.engine.sync.content.traverse((o) => {
        if (o.isDirectionalLight && o.castShadow) size = Math.max(size, o.shadow.mapSize.x);
      });
      return size;
    });
  const karten = {};
  for (const stufe of ['Entwurf', 'Hoch', 'Standard']) {
    await page.getByRole('radio', { name: stufe, exact: true }).click();
    await h.wait(400);
    karten[stufe] = await schattenkarte();
  }
  check('Qualitätsstufen ändern die Auflösung der Schatten (Entwurf < Standard < Hoch)', karten.Entwurf < karten.Standard && karten.Standard < karten.Hoch, `${karten.Entwurf}, ${karten.Standard}, ${karten.Hoch} Bildpunkte`);
  await abschnittAuf(page, h, 'Umgebung');
  await page.getByRole('radio', { name: 'Farbe', exact: true }).click();
  await h.wait(150);
  const hintergrund = page
    .locator('section.section', { has: page.locator('.section-toggle', { hasText: 'Umgebung' }) })
    .locator('.row')
    .filter({ has: page.locator('.row-label', { hasText: /^Farbe$/ }) })
    .first()
    .locator('.color input[type="text"]');
  await feld(h, hintergrund, '#2040c0');
  b = await bild(h);
  const eckeBlau = b.punkt(3, 3);
  await feld(h, hintergrund, '#c04020');
  b = await bild(h);
  const eckeRot = b.punkt(3, 3);
  check('Hintergrundfarbe: Der Bildhintergrund des Exports folgt der gewählten Farbe', eckeBlau[2] > eckeBlau[0] + 60 && eckeRot[0] > eckeRot[2] + 60, `Ecke ${m(eckeBlau, 0)} bei Blau, ${m(eckeRot, 0)} bei Rot`);
}

// ---------------------------------------------------------------------------------------------
// Animation: Keyframes bearbeiten
// ---------------------------------------------------------------------------------------------

async function animation(page, h, check) {
  const spur = (id, kanal) =>
    h.ev(
      ([nodeId, channel]) => {
        const doc = window.__previs.store.useStore.getState().doc;
        const track = Object.values(doc.tracks).find((t) => t.nodeId === nodeId && t.channel === channel);
        return track ? track.keys.map((k) => ({ id: k.id, frame: Math.round(k.time * doc.timeline.fps), wert: k.value, interp: k.interp })) : [];
      },
      [id, kanal],
    );
  const frames = (keys) => keys.map((k) => k.frame).join(',');
  const taste = (keyId) => page.locator(`[data-testid="keyframe"][data-key-id="${keyId}"]`);
  const ausgewertet = async (id, frame) => {
    await feld(h, 'frame-field', frame);
    return A(page, 'ausgewertet', id);
  };

  await neuesProjekt(h);
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.wait(300);
  const knoten = await A(page, 'knoten');
  const box = knoten.find((n) => n.type === 'primitive').id;
  const licht = knoten.find((n) => n.type === 'light').id;

  // --- Keyframes setzen ------------------------------------------------------------------------
  await zeile(page, box).click();
  await feld(h, 'frame-field', 0);
  await feld(h, 'pos-0', 0);
  await h.tid('key-position').click();
  await feld(h, 'frame-field', 24);
  await feld(h, 'pos-0', 2);
  const offen = (await A(page, 'zustand')).offen.length;
  await h.tid('key-position').click();
  await h.wait(200);
  let keys = await spur(box, 'position');
  check('Manueller Modus: Eine Änderung bei Frame 24 bleibt offen, bis sie als Keyframe gespeichert wird', offen === 1 && (await A(page, 'zustand')).offen.length === 0);
  check('Zwei Positions-Keyframes gesetzt (Frame 0 und 24)', frames(keys) === '0,24' && keys[1].wert[0] === 2, `Frames ${frames(keys)}`);
  check('Die Timeline zeigt beide Keyframes', keys.length === 2 && (await taste(keys[0].id).count()) === 1 && (await taste(keys[1].id).count()) === 1);

  // --- Übergänge -------------------------------------------------------------------------------
  const viertel = {};
  for (const art of ['linear', 'step', 'smooth', 'spline']) {
    await taste(keys[0].id).click();
    await h.wait(120);
    await h.tid('tl-interp').selectOption(art);
    await h.wait(120);
    viertel[art] = (await ausgewertet(box, 6)).transform.position[0];
  }
  check('Übergang „linear“: nach einem Viertel der Zeit ein Viertel des Wegs', Math.abs(viertel.linear - 0.5) < 1e-6, `x = ${m(viertel.linear, 4)} m bei Frame 6`);
  check('Übergang „weich“: langsamer Beginn', viertel.smooth > 0.01 && viertel.smooth < 0.45, `x = ${m(viertel.smooth, 4)} m bei Frame 6`);
  check('Übergang „fließend“: zwischen nur zwei Keyframes derselbe Verlauf wie „weich“', Math.abs(viertel.spline - viertel.smooth) < 1e-6, `x = ${m(viertel.spline, 4)} m bei Frame 6`);
  await taste(keys[0].id).click();
  await h.tid('tl-interp').selectOption('step');
  const halten = [(await ausgewertet(box, 23)).transform.position[0], (await ausgewertet(box, 24)).transform.position[0]];
  check('Übergang „halten“: Der Wert springt erst am nächsten Keyframe', viertel.step === 0 && halten[0] === 0 && halten[1] === 2, `Frame 6: ${viertel.step}, Frame 23: ${halten[0]}, Frame 24: ${halten[1]}`);

  // Mit einem dritten Keyframe zeigt sich der Unterschied zwischen „weich“ und „fließend“ am mittleren Keyframe.
  await feld(h, 'frame-field', 48);
  await feld(h, 'pos-0', 4);
  await h.tid('key-position').click();
  await h.wait(200);
  const drei = await spur(box, 'position');
  const keineKeys = () => h.ev(() => window.__previs.store.selectKeys([]));
  /** Wählt die ersten beiden Keyframes: Klick, dann Umschalt-Klick (ein zweiter Umschalt-Klick würde wieder abwählen). */
  const beide = async () => {
    await keineKeys();
    await taste(drei[0].id).click();
    await taste(drei[1].id).click({ modifiers: ['Shift'] });
    await h.wait(120);
    return (await A(page, 'zustand')).gewaehlteKeys;
  };
  const weg = {};
  let mehrfach = 0;
  for (const art of ['smooth', 'spline']) {
    mehrfach = await beide();
    await h.tid('tl-interp').selectOption(art);
    await h.wait(120);
    weg[art] = (await ausgewertet(box, 25)).transform.position[0] - (await ausgewertet(box, 23)).transform.position[0];
  }
  check('Mit Umschalt-Klick lassen sich mehrere Keyframes wählen und gemeinsam umstellen', frames(drei) === '0,24,48' && mehrfach === 2 && (await spur(box, 'position')).slice(0, 2).every((k) => k.interp === 'spline'));
  check(
    'Drei Keyframes: „fließend“ läuft am mittleren Keyframe ohne Halt durch, „weich“ bremst dort ab',
    weg.spline > 0.12 && weg.smooth > 0 && weg.smooth < 0.05,
    `Weg von Frame 23 bis 25: fließend ${m(weg.spline, 3)} m, weich ${m(weg.smooth, 3)} m`,
  );
  await taste(drei[2].id).click();
  await h.tid('tl-delete').click();
  await h.wait(200);
  await beide();
  await h.tid('tl-interp').selectOption('linear');
  await h.wait(120);
  await keineKeys(); // sonst zöge der nächste Schritt beide gewählten Keyframes gemeinsam
  keys = await spur(box, 'position');
  check('Dritter Keyframe wieder gelöscht, beide übrigen stehen auf „linear“', frames(keys) === '0,24' && keys.every((k) => k.interp === 'linear'));

  // --- Verschieben, Kopieren, Löschen ------------------------------------------------------------
  const k0 = await taste(keys[0].id).boundingBox();
  const k1 = await taste(keys[1].id).boundingBox();
  const proFrame = (k1.x - k0.x) / 24;
  const start = { x: k1.x + k1.width / 2, y: k1.y + k1.height / 2 };
  await ziehe(page, h, start, { x: start.x + proFrame * 12, y: start.y });
  keys = await spur(box, 'position');
  const mitte = (await ausgewertet(box, 18)).transform.position[0];
  check('Keyframe in der Timeline von Frame 24 auf Frame 36 gezogen', frames(keys) === '0,36' && keys[1].wert[0] === 2 && Math.abs(mitte - 1) < 1e-6, `Frames ${frames(keys)}, x bei Frame 18: ${m(mitte, 4)} m`);
  await taste(keys[1].id).click();
  await h.tid('tl-copy').click();
  await feld(h, 'frame-field', 60);
  await h.tid('tl-paste').click();
  await h.wait(200);
  keys = await spur(box, 'position');
  check('Keyframe kopiert und bei Frame 60 eingefügt', frames(keys) === '0,36,60' && keys[2].wert[0] === 2, `Frames ${frames(keys)}`);
  await taste(keys[2].id).click();
  await h.tid('tl-delete').click();
  await h.wait(200);
  check('Gewählter Keyframe gelöscht', frames(await spur(box, 'position')) === '0,36');
  await page.keyboard.press('Control+z');
  await h.wait(200);
  check('„Rückgängig“ stellt den Keyframe wieder her', frames(await spur(box, 'position')) === '0,36,60');

  // --- Auto-Key --------------------------------------------------------------------------------
  await h.tid('autokey').click();
  await feld(h, 'frame-field', 90);
  await zeile(page, box).click();
  await feld(h, 'pos-0', -1);
  keys = await spur(box, 'position');
  check('Auto-Key: Eine Änderung bei Frame 90 wird sofort zum Keyframe', (await h.tid('autokey').getAttribute('data-on')) === 'true' && frames(keys) === '0,36,60,90' && keys[3].wert[0] === -1, `Frames ${frames(keys)}`);
  await h.tid('autokey').click();

  // --- Drehung, Skalierung, Lichtstärke ------------------------------------------------------------
  await feld(h, 'frame-field', 0);
  await h.tid('key-rotation').click();
  await h.tid('key-scale').click();
  await feld(h, 'frame-field', 24);
  await feld(h, 'rot-1', 90);
  await h.tid('key-rotation').click();
  await feld(h, 'scale-0', 2);
  await h.tid('key-scale').click();
  await h.wait(150);
  const halb = (await ausgewertet(box, 12)).transform;
  const gier = (2 * Math.atan2(halb.rotation[1], halb.rotation[3]) * 180) / Math.PI;
  check(
    'Drehung und Skalierung werden zwischen ihren Keyframes überblendet',
    frames(await spur(box, 'rotation')) === '0,24' && frames(await spur(box, 'scale')) === '0,24' && Math.abs(gier - 45) < 0.5 && Math.abs(halb.scale[0] - 1.5) < 0.01 && Math.abs(halb.scale[1] - 1.5) < 0.01,
    `Frame 12: ${m(gier, 1)}° um Y, Faktor ${m(halb.scale[0], 3)}`,
  );
  await zeile(page, licht).click();
  const staerke = page
    .locator('.row')
    .filter({ has: page.locator('.row-label', { hasText: /^Stärke$/ }) })
    .locator('input:not([type="range"])');
  await feld(h, 'frame-field', 0);
  const hell = zahl(await staerke.inputValue());
  await h.tid('key-intensity').click();
  await feld(h, 'frame-field', 24);
  await feld(h, staerke, hell / 2);
  await h.tid('key-intensity').click();
  await h.wait(150);
  const dazwischen = (await ausgewertet(licht, 12)).intensity;
  check('Lichtstärke ist animierbar', frames(await spur(licht, 'intensity')) === '0,24' && Math.abs(dazwischen - hell * 0.75) < hell * 0.02, `${hell} → ${hell / 2}, bei Frame 12: ${m(dazwischen, 3)}`);

  // --- Pose, Sichtfeld und Zielpunkt der Kamera -----------------------------------------------------
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.wait(300);
  const figur = (await A(page, 'knoten')).find((n) => n.type === 'figure').id;
  await zeile(page, figur).click();
  await feld(h, 'frame-field', 0);
  await h.tid('key-pose').click();
  await feld(h, 'frame-field', 24);
  await h.tid('preset-armsUp').click();
  await h.wait(150);
  await h.tid('key-pose').click();
  await h.wait(150);
  const handhoehe = [];
  for (const f of [0, 12, 24]) {
    await feld(h, 'frame-field', f);
    handhoehe.push((await A(page, 'gelenkeWelt', figur)).hand_l[1]);
  }
  check(
    'Pose-Keyframes: Die Figur geht von einer Pose in die andere über',
    frames(await spur(figur, 'pose')) === '0,24' && handhoehe[1] > handhoehe[0] + 0.15 && handhoehe[1] < handhoehe[2] - 0.15,
    `Höhe der linken Hand bei Frame 0, 12 und 24: ${handhoehe.map((v) => m(v)).join(', ')} m`,
  );
  const kamera = knoten.find((n) => n.type === 'camera').id;
  await zeile(page, kamera).click();
  if (!(await h.tid('camera-use-target').isChecked())) await h.tid('camera-use-target').locator('xpath=..').click();
  await feld(h, 'frame-field', 0);
  await feld(h, 'camera-fov', 50);
  await h.tid('key-fov').click();
  await feld(h, 'camera-target-0', -2);
  await h.tid('key-target').click();
  await feld(h, 'frame-field', 24);
  await feld(h, 'camera-fov', 20);
  await h.tid('key-fov').click();
  await feld(h, 'camera-target-0', 2);
  await h.tid('key-target').click();
  await h.wait(150);
  const kameraMitte = await ausgewertet(kamera, 12);
  const einzelbild = await bild(h);
  const imExport = einzelbild.meta.camera.frames[0];
  check(
    'Sichtfeld und Zielpunkt der Kamera sind animierbar; der Export von Frame 12 verwendet den Zwischenwert',
    frames(await spur(kamera, 'fov')) === '0,24' && frames(await spur(kamera, 'target')) === '0,24' && Math.abs(kameraMitte.fov - 35) < 0.01 && Math.abs(kameraMitte.target[0]) < 0.01 && imExport.frame === 12 && Math.abs(imExport.fovVertical - 35) < 0.01,
    `Frame 12: Sichtfeld ${m(kameraMitte.fov, 2)}°, Ziel x = ${m(kameraMitte.target[0], 3)} m; im Export ${imExport.fovVertical}°`,
  );

  await zeile(page, box).click();
  await page.getByRole('button', { name: 'Animation entfernen' }).click();
  await h.wait(200);
  const rest = await h.ev((id) => Object.values(window.__previs.store.useStore.getState().doc.tracks).filter((t) => t.nodeId === id).length, box);
  check('„Animation entfernen“ löscht alle Keyframes des Objekts', rest === 0);
}

// ---------------------------------------------------------------------------------------------
// Objekte an Figurengelenke heften
// ---------------------------------------------------------------------------------------------

async function heften(page, h, check) {
  await neuesProjekt(h);
  await h.tid('library-tab-figures').click();
  await h.tid('add-figure-stand').click();
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-box').click();
  await h.wait(300);
  const knoten = await A(page, 'knoten');
  const figur = knoten.find((n) => n.type === 'figure').id;
  const box = knoten.find((n) => n.type === 'primitive').id;
  await zeile(page, box).click();
  await feld(h, 'scale-0', 0.15);
  const frei = await weltLage(h, box);

  const zr = await zeile(page, figur).boundingBox();
  await zeile(page, box).dragTo(zeile(page, figur), { targetPosition: { x: zr.width / 2, y: zr.height / 2 } });
  await h.wait(300);
  let daten = await A(page, 'knotenDaten', box);
  check('Objekt im Szenenbaum auf die Figur gezogen: Es ist ihr untergeordnet und bleibt an seinem Platz', daten.parentId === figur && abstand(await weltLage(h, box), frei) < 1e-4);

  await zeile(page, box).click();
  const auswahl = page.locator('.row', { hasText: 'Angeheftet an' }).locator('select');
  await auswahl.selectOption('hand_r');
  await h.wait(250);
  daten = await A(page, 'knotenDaten', box);
  const anHand = await weltLage(h, box);
  check('„Angeheftet an: Hand rechts“ gewählt – das Objekt bleibt dabei an seinem Platz', daten.parentJoint === 'hand_r' && abstand(anHand, frei) < 1e-3, `verschoben um ${m(abstand(anHand, frei) * 1000, 2)} mm`);

  const hand0 = (await A(page, 'gelenkeWelt', figur)).hand_r;
  await zeile(page, figur).click();
  await h.tid('preset-armsUp').click();
  await h.wait(250);
  const hand1 = (await A(page, 'gelenkeWelt', figur)).hand_r;
  const box1 = await weltLage(h, box);
  check(
    'Pose geändert: Das Objekt folgt der Hand',
    abstand(hand0, hand1) > 0.3 && Math.abs(abstand(box1, hand1) - abstand(anHand, hand0)) < 1e-3,
    `Hand bewegt um ${m(abstand(hand0, hand1))} m, Abstand Objekt–Hand ${m(abstand(anHand, hand0), 3)} → ${m(abstand(box1, hand1), 3)} m`,
  );
  const b = await bild(h);
  check('Figur und angeheftetes Objekt erscheinen im Export als getrennte Objekte', b.flaeche(figur) > 100 && b.flaeche(box) > 3, `${b.flaeche(figur)} und ${b.flaeche(box)} Bildpunkte`);

  await zeile(page, box).click();
  await auswahl.selectOption('');
  await h.wait(250);
  daten = await A(page, 'knotenDaten', box);
  check('„Figur (Ursprung)“ löst das Objekt vom Gelenk, ohne es zu verschieben', !daten.parentJoint && daten.parentId === figur && abstand(await weltLage(h, box), box1) < 1e-3);
}

// ---------------------------------------------------------------------------------------------
// Eigene Modelle: Ablegen, Übersicht, Importkorrektur
// ---------------------------------------------------------------------------------------------

async function modelle(page, h, check) {
  const KNOCHEN = ['mixamorigHips', 'mixamorigHead', 'mixamorigLeftHand', 'mixamorigRightHand', 'mixamorigLeftFoot', 'mixamorigRightFoot'];

  /** Zieht Dateien über das Fenster und legt sie ab, wie aus dem Dateimanager. Eine Datei ist ein Pfad oder { name, text }. */
  const ziehen = async (dateien, ablegen) => {
    const daten = dateien.map((d) => (typeof d === 'string' ? { name: path.basename(d), b64: fs.readFileSync(d).toString('base64') } : { name: d.name, b64: Buffer.from(d.text, 'utf8').toString('base64') }));
    await page.evaluate(
      ([liste, drop]) => {
        const dt = new DataTransfer();
        for (const d of liste) dt.items.add(new File([Uint8Array.from(atob(d.b64), (c) => c.charCodeAt(0))], d.name));
        const sende = (art) => document.body.dispatchEvent(new DragEvent(art, { dataTransfer: dt, bubbles: true, cancelable: true }));
        sende('dragenter');
        sende('dragover');
        if (drop) sende('drop');
      },
      [daten, ablegen],
    );
  };
  const stand = () =>
    h.ev(() => {
      const s = window.__previs.store.useStore.getState();
      return {
        dialog: s.dialog,
        auswahl: s.selection,
        berichte: window.__previs.project.getImportState().outcomes.map((o) => ({ datei: o.fileName, fehler: o.error ?? null, hinweise: o.warnings })),
        assets: Object.values(s.doc.assets).map((a) => ({ id: a.id, name: a.name, dateien: a.files.map((f) => f.path), skelett: a.rigClass, texturen: a.stats.textures, skalierung: a.importScale, drehung: a.importRotation })),
        instanzen: Object.values(s.doc.nodes)
          .filter((n) => n.type === 'asset')
          .map((n) => ({ id: n.id, assetId: n.assetId, name: n.name, ort: n.transform.position })),
      };
    });
  /** Legt Dateien ab und wartet, bis der Import abgeschlossen ist. */
  const ablegen = async (dateien) => {
    await page.evaluate(() => {
      window.__vorImport = window.__previs.project.getImportState().outcomes;
    });
    await ziehen(dateien, true);
    await page.waitForFunction(
      () => {
        const s = window.__previs.project.getImportState();
        return !s.active && s.outcomes !== window.__vorImport && s.outcomes.length > 0;
      },
      null,
      { timeout: 120000 },
    );
    await h.wait(400);
    return stand();
  };
  const berichtZu = async () => {
    if ((await A(page, 'zustand')).dialog === 'import') await h.tid('import-close').click();
    await h.wait(150);
  };
  const meldung = (e) => e.berichte[0]?.fehler ?? '';

  await neuesProjekt(h);

  // --- Verständliche Fehlermeldungen ---------------------------------------------------------------
  let e = await ablegen([path.join(BEISPIELE, 'kiste', 'kiste.gltf')]);
  check(
    'glTF ohne seine Begleitdateien: Der Importbericht nennt die fehlenden Dateien, nichts wird übernommen',
    e.dialog === 'import' && e.assets.length === 0 && e.instanzen.length === 0 && meldung(e).includes('kiste.bin') && meldung(e).includes('kiste_farbe.png') && (await h.tid('import-outcome').first().getAttribute('data-ok')) === 'false',
    meldung(e),
  );
  await berichtZu();
  e = await ablegen([{ name: 'kaputt.glb', text: 'Das ist kein 3D-Modell.' }]);
  check('Eine beschädigte GLB-Datei wird mit einer verständlichen Meldung abgelehnt', e.assets.length === 0 && meldung(e).startsWith('Keine gültige GLB-Datei'), meldung(e));
  await berichtZu();
  e = await ablegen([{ name: 'figur.dae', text: '<?xml version="1.0"?><COLLADA version="1.4.1"></COLLADA>' }]);
  check('Collada (.dae) wird als noch nicht unterstützt gemeldet, statt einen Import vorzutäuschen', e.assets.length === 0 && /Collada.*noch nicht unterstützt/.test(meldung(e)), meldung(e));
  await berichtZu();
  e = await ablegen([{ name: 'figur.fbx', text: 'Kaydara FBX Binary' }]);
  check('Eine beschädigte FBX-Datei wird mit einer verständlichen Meldung abgelehnt', e.assets.length === 0 && /FBX-Datei/.test(meldung(e)) && !/noch nicht unterstützt/.test(meldung(e)), meldung(e));
  await berichtZu();

  // --- Ablegen mit der Maus ------------------------------------------------------------------------
  const kiste = ['kiste.gltf', 'kiste.bin', 'kiste_farbe.png'].map((f) => path.join(BEISPIELE, 'kiste', f));
  await ziehen(kiste, false);
  await h.wait(200);
  const hinweis = await page.locator('.drop-overlay').count();
  e = await ablegen(kiste);
  check('Beim Ziehen von Dateien über das Fenster erscheint der Ablagehinweis; nach dem Ablegen verschwindet er', hinweis === 1 && (await page.locator('.drop-overlay').count()) === 0);
  check('glTF mit Begleitdateien per Drag-and-drop importiert', e.assets.length === 1 && e.assets[0].dateien.length === 3 && e.assets[0].texturen === 1 && e.berichte[0].fehler === null, e.assets[0]?.dateien.join(', '));
  check('Eine Instanz steht in der Szene und ist ausgewählt', e.instanzen.length === 1 && e.auswahl.join() === e.instanzen[0].id);
  check('Ohne Besonderheiten schließt sich der Importbericht von selbst', e.berichte[0].hinweise.length === 0 && e.dialog === null, e.berichte[0].hinweise.join(' | '));
  await berichtZu();
  e = await ablegen([path.join(BEISPIELE, 'blockfigur.glb'), path.join(BEISPIELE, 'fahne.glb')]);
  check('Zwei Modelle in einem Zug abgelegt', e.assets.length === 3 && e.instanzen.length === 3 && e.berichte.length === 2 && e.berichte.every((b) => !b.fehler), e.berichte.map((b) => b.datei).join(', '));
  const skelett = Object.fromEntries(e.assets.map((a) => [a.name, a.skelett]));
  check(
    'Die Skelette werden eingeordnet: Humanoid erkannt, Skelett ohne Zuordnung, ohne Skelett',
    skelett.blockfigur === 'humanoid' && skelett.fahne === 'unmapped' && skelett.kiste === 'none',
    Object.entries(skelett)
      .map(([name, art]) => `${name}: ${art}`)
      .join(', '),
  );
  await berichtZu();

  // --- Asset-Übersicht -----------------------------------------------------------------------------
  await h.tid('library-tab-assets').click();
  await h.wait(300);
  const karten = await h.tid('asset-card').evaluateAll((els) =>
    els.map((el) => {
      const img = el.querySelector('.asset-thumb img');
      return { name: el.querySelector('.asset-name').textContent, bild: !!img && img.complete && img.naturalWidth > 0 };
    }),
  );
  check('Die Asset-Übersicht zeigt jedes Modell mit Namen und Vorschaubild', karten.length === 3 && karten.every((k) => k.name && k.bild), karten.map((k) => `${k.name}${k.bild ? '' : ' (ohne Bild)'}`).join(', '));
  const figur = e.assets.find((a) => a.name === 'blockfigur');
  const karte = page.locator(`[data-testid="asset-card"][data-asset-id="${figur.id}"]`);
  await karte.locator('[data-testid="asset-add"]').click();
  await h.wait(300);
  await karte.locator('.asset-thumb').click();
  await h.wait(400);
  const instanzen = (await stand()).instanzen.filter((n) => n.assetId === figur.id);
  const orte = new Set(instanzen.map((n) => n.ort.map((v) => v.toFixed(2)).join(',')));
  check('Weitere Instanzen über die Übersicht (Knopf und Vorschaubild); sie stehen nicht aufeinander', instanzen.length === 3 && orte.size === 3, instanzen.map((n) => n.name).join(', '));
  check('Die Übersicht zählt die Instanzen', (await karte.textContent()).includes('3× in Szene'));

  // --- Importkorrektur: wirkt auf alle Instanzen, das Rig bleibt unberührt -----------------------------
  const ids = instanzen.map((n) => n.id);
  const ursprung = (i) => [-1.6 + i * 1.6, 0, 0.6];
  await h.ev((liste) => {
    const { store } = window.__previs;
    liste.forEach((id, i) =>
      store.updateNode(id, 'Aufstellen', (n) => {
        n.transform.position = [-1.6 + i * 1.6, 0, 0.6];
        n.transform.rotation = [0, 0, 0, 1];
        n.transform.scale = [1, 1, 1];
        n.playback = { clip: 'Winken', start: 0, speed: 1, loop: true };
      }),
    );
  }, ids);
  await feld(h, 'frame-field', 11);
  const knochen = () =>
    h.ev(
      ([liste, namen]) => {
        const { controller, store } = window.__previs;
        const s = store.useStore.getState();
        controller.engine.applyDocument(store.evaluatedDoc(s), s.time);
        return liste.map((id) => {
          const objekt = controller.engine.sync.getObject(id);
          const welt = {};
          const lokal = {};
          for (const name of namen) {
            const bone = objekt.getBone(name);
            bone.updateWorldMatrix(true, false);
            const el = bone.matrixWorld.elements;
            welt[name] = [el[12], el[13], el[14]];
            lokal[name] = [...bone.position.toArray(), ...bone.quaternion.toArray(), ...bone.scale.toArray()];
          }
          return { welt, lokal };
        });
      },
      [ids, KNOCHEN],
    );
  /** Größte Abweichung der Knochenlagen von der Erwartung und ob die Knochen selbst unverändert sind. */
  const vergleiche = (ist, basis, erwartet) => {
    let abweichung = 0;
    let rigGleich = true;
    ist.forEach((instanz, i) => {
      for (const name of KNOCHEN) {
        const rel = [0, 1, 2].map((k) => basis[i].welt[name][k] - ursprung(i)[k]);
        const soll = erwartet(rel).map((v, k) => v + ursprung(i)[k]);
        for (let k = 0; k < 3; k++) abweichung = Math.max(abweichung, Math.abs(instanz.welt[name][k] - soll[k]));
        for (let k = 0; k < 10; k++) if (Math.abs(instanz.lokal[name][k] - basis[i].lokal[name][k]) > 1e-9) rigGleich = false;
      }
    });
    return { abweichung, rigGleich };
  };
  /** Pose-Export aller Instanzen: Liegen die Keypoints auf den Masken derselben Figuren? */
  const poseAufHaut = async () => {
    const ex = await h.exportiere(
      {
        range: { mode: 'current' },
        passes: { rgb: false, depth: false, pose: true, mask: true, normal: false, objectId: false },
        pose: { includeMappedAssets: true, writeJson: true },
        mask: { layers: ids.map((id, i) => ({ id: `mask_t${i}`, name: `Instanz ${i + 1}`, nodeIds: [id] })), antialias: false },
      },
      { width: 640, height: 360 },
    );
    const namen = Object.keys(ex.files);
    const json = JSON.parse(Buffer.from(ex.files[namen.find((n) => n.startsWith('pose') && n.endsWith('.json'))], 'base64').toString('utf8'));
    const masken = namen.filter((n) => n.startsWith('mask') && n.endsWith('.png')).map((n) => H.lesePng(ex.files[n]));
    const personen = json.people ?? [];
    let sichtbar = 0;
    let auf = 0;
    for (const person of personen) {
      const kp = person.pose_keypoints_2d;
      for (let i = 0; i < kp.length; i += 3) {
        if (kp[i + 2] <= 0) continue;
        sichtbar++;
        let treffer = false;
        for (const maske of masken) {
          for (let dy = -2; dy <= 2 && !treffer; dy++) {
            for (let dx = -2; dx <= 2 && !treffer; dx++) {
              const x = Math.round(kp[i]) + dx;
              const y = Math.round(kp[i + 1]) + dy;
              if (x >= 0 && y >= 0 && x < maske.width && y < maske.height && maske.data[(y * maske.width + x) * 4] > 127) treffer = true;
            }
          }
        }
        if (treffer) auf++;
      }
    }
    return { personen: personen.length, masken: masken.length, sichtbar, auf, ok: personen.length === 3 && masken.length === 3 && sichtbar > 30 && auf === sichtbar, text: `${personen.length} Personen, ${auf} von ${sichtbar} sichtbaren Punkten auf den Masken` };
  };

  const basis = await knochen();
  let p = await poseAufHaut();
  check('Pose-Export erfasst alle drei Instanzen der importierten Figur; die Punkte liegen auf ihren Masken', p.ok, p.text);

  await zeile(page, ids[0]).click();
  await h.wait(250);
  await abschnittAuf(page, h, 'Importkorrektur');
  const korrektur = page.locator('section.section', { has: page.locator('.section-toggle', { hasText: 'Importkorrektur' }) });
  const reihe = (name) => korrektur.locator('.row').filter({ has: page.locator('.row-label', { hasText: new RegExp(`^${name}$`) }) });
  await feld(h, reihe('Skalierung').locator('input').first(), '0,5');
  await h.wait(300);
  let v = vergleiche(await knochen(), basis, (rel) => rel.map((x) => x * 0.5));
  p = await poseAufHaut();
  check('Importskalierung 0,5 im Feld eingetragen: Alle Instanzen sind genau halb so groß', (await stand()).assets.find((a) => a.id === figur.id).skalierung === 0.5 && v.abweichung < 1e-6, `größte Abweichung ${v.abweichung.toExponential(1)} m`);
  check('Die Knochen des Modells bleiben dabei unverändert; Skelett und Haut passen weiter zusammen', v.rigGleich && p.ok, p.text);
  await feld(h, reihe('Drehung').locator('input').nth(1), 90);
  await h.wait(300);
  // +90° um die Hochachse: (x, y, z) → (z, y, −x)
  v = vergleiche(await knochen(), basis, (rel) => [rel[2] * 0.5, rel[1] * 0.5, -rel[0] * 0.5]);
  p = await poseAufHaut();
  check('Importdrehung 90° um die Hochachse: Alle Instanzen drehen sich um ihren Ursprung, das Rig bleibt unverändert', v.abweichung < 1e-6 && v.rigGleich && p.ok, `größte Abweichung ${v.abweichung.toExponential(1)} m; ${p.text}`);
  const gedreht = await knochen();
  await feld(h, 'frame-field', 30);
  const spaeter = await knochen();
  const handweg = abstand(spaeter[0].welt.mixamorigRightHand, gedreht[0].welt.mixamorigRightHand) + abstand(spaeter[0].welt.mixamorigLeftHand, gedreht[0].welt.mixamorigLeftHand);
  check('Der Animationsclip läuft nach der Importkorrektur weiter', handweg > 0.01, `Hände bewegt um ${m(handweg, 3)} m zwischen Frame 11 und 30`);
  await feld(h, 'frame-field', 11);
  await korrektur.getByRole('button', { name: 'Zurücksetzen' }).click();
  await h.wait(300);
  v = vergleiche(await knochen(), basis, (rel) => rel);
  check('„Zurücksetzen“ stellt die ursprüngliche Größe und Ausrichtung wieder her', v.abweichung < 1e-6 && v.rigGleich, `größte Abweichung ${v.abweichung.toExponential(1)} m`);
  await h.tid('undo').click();
  await h.wait(300);
  const zurueck = (await stand()).assets.find((a) => a.id === figur.id);
  check('„Rückgängig“ nimmt das Zurücksetzen zurück', zurueck.skalierung === 0.5 && zurueck.drehung.join() === '0,90,0', `Skalierung ${zurueck.skalierung}, Drehung ${zurueck.drehung.join('/')}°`);

  // --- Asset entfernen ----------------------------------------------------------------------------
  const fahne = e.assets.find((a) => a.name === 'fahne');
  const fragen = h.dialoge.length;
  await page.locator(`[data-testid="asset-card"][data-asset-id="${fahne.id}"] button[aria-label="Asset aus dem Projekt entfernen"]`).click();
  await h.wait(400);
  let danach = await stand();
  check(
    'Ein verwendetes Asset wird erst nach einer Rückfrage entfernt – samt seiner Instanz',
    h.dialoge.length === fragen + 1 && h.dialoge[fragen].includes('fahne') && !danach.assets.some((a) => a.id === fahne.id) && !danach.instanzen.some((n) => n.assetId === fahne.id),
    h.dialoge[fragen] ?? 'keine Rückfrage',
  );
  await h.tid('undo').click();
  await h.wait(600);
  danach = await stand();
  const status = (await A(page, 'assetStatus')).find((a) => a.id === fahne.id);
  check('„Rückgängig“ stellt Asset und Instanz wieder her', danach.assets.some((a) => a.id === fahne.id) && danach.instanzen.filter((n) => n.assetId === fahne.id).length === 1 && status?.status === 'ready', status ? `${status.name}: ${status.status}` : 'Asset fehlt');
}

// ---------------------------------------------------------------------------------------------
// Exportziele: ZIP-Datei und Ordner auf dem Datenträger
// ---------------------------------------------------------------------------------------------

async function exportziele(page, h, check) {
  const { unzipSync } = require('fflate');
  const BEREICH = { mode: 'custom', startFrame: 10, endFrame: 21 };
  const PASSES = { rgb: true, depth: true, pose: true, mask: true, normal: false, objectId: false };

  await h.tid('menu-project').click();
  await h.tid('menu-sample').click();
  await h.wait(800);
  // Die Auswahldialoge des Browsers lassen sich nicht fernbedienen. Für diesen Abschnitt liefern sie eine Datei und
  // einen Ordner aus dem privaten Dateisystem des Browsers (OPFS). Geschrieben wird darin auf demselben Weg wie auf
  // den Datenträger (FileSystemWritableFileStream); nur die Auswahl selbst ist ersetzt.
  await h.ev(
    async ([bereich, passes]) => {
      const { store, exportFlow } = window.__previs;
      const root = await navigator.storage.getDirectory();
      for await (const name of root.keys()) await root.removeEntry(name, { recursive: true });
      window.__gefragt = [];
      window.showSaveFilePicker = async (o) => {
        window.__gefragt.push(`Datei ${o && o.suggestedName}`);
        return root.getFileHandle((o && o.suggestedName) || 'export.zip', { create: true });
      };
      window.showDirectoryPicker = async () => {
        window.__gefragt.push('Ordner');
        return root.getDirectoryHandle('zielordner', { create: true });
      };
      store.updateDoc('Ausgabe verkleinern', (d) => {
        d.output.aspect = 'custom';
        d.output.width = 416;
        d.output.height = 240;
      });
      exportFlow.updateExportSettings((einstellungen) => {
        einstellungen.passes = passes;
        einstellungen.range = bereich;
        einstellungen.target = 'zip';
      });
      exportFlow.resetExportState();
    },
    [BEREICH, PASSES],
  );
  /** Alle Dateien unterhalb eines Pfads im privaten Dateisystem: { pfad: base64 }. */
  const lies = (unter = '') =>
    h.ev(async (prefix) => {
      const out = {};
      const base64 = (u8) => {
        let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(bin);
      };
      const lauf = async (dir, pfad) => {
        for await (const [name, handle] of dir.entries()) {
          if (handle.kind === 'directory') await lauf(handle, `${pfad}${name}/`);
          else if (`${pfad}${name}`.startsWith(prefix)) out[`${pfad}${name}`] = base64(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
        }
      };
      await lauf(await navigator.storage.getDirectory(), '');
      return out;
    }, unter);
  const ergebnis = async () => {
    const r = h.tid('export-result');
    await r.waitFor({ timeout: 300000 });
    return { status: await r.getAttribute('data-status'), text: (await r.innerText()).replace(/\s*\n\s*/g, ' · ') };
  };
  /** Abweichende Dateien zweier Pakete; der Zeitstempel in metadata.json zählt nicht. */
  const abweichend = (a, b) =>
    H.abweichendeDateien(a, b).filter((name) => {
      if (name !== 'metadata.json') return true;
      const ohneZeit = (daten) => {
        const meta = JSON.parse(H.puffer(daten).toString('utf8'));
        delete meta.createdAt;
        return JSON.stringify(meta);
      };
      return ohneZeit(a[name]) !== ohneZeit(b[name]);
    });
  const anzahl = (paket, ordner, endung) => Object.keys(paket).filter((n) => n.startsWith(`${ordner}/`) && n.endsWith(endung)).length;

  try {
    // --- ZIP-Datei, fortlaufend geschrieben ------------------------------------------------------------
    await h.tid('open-export').click();
    await h.tid('export-dialog').waitFor();
    await h.wait(400);
    const dialogtext = await h.tid('export-dialog').innerText();
    check('Der Exportdialog bietet „ZIP-Datei“ und „Ordner“ an und kündigt das fortlaufende Schreiben an', (await page.getByRole('radio', { name: 'Ordner' }).count()) === 1 && dialogtext.includes('fortlaufend auf den Datenträger geschrieben'));
    await h.tid('export-start').click();
    let r = await ergebnis();
    let gefragt = await h.ev(() => window.__gefragt);
    const ablage = await lies();
    const zipName = Object.keys(ablage).find((n) => n.endsWith('.zip'));
    const zip = zipName ? unzipSync(new Uint8Array(Buffer.from(ablage[zipName], 'base64'))) : {};
    check(
      'ZIP-Datei: Der Browser fragt nach dem Speicherort, das Archiv wird dorthin geschrieben',
      gefragt.length === 1 && gefragt[0].startsWith('Datei ') && gefragt[0].endsWith('_referenzen.zip') && r.status === 'done' && r.text.includes('Gespeichert als') && !!zipName,
      r.text.split(' · ').slice(1, 3).join(' · '),
    );
    const masken = [...new Set(Object.keys(zip).filter((n) => n.startsWith('mask_')).map((n) => n.split('/')[0]))];
    const bildordner = ['rgb', 'depth', 'pose', ...masken];
    const kopf = zip['rgb/frame_000010.png'] ? H.pngKopf(zip['rgb/frame_000010.png']) : { width: 0, height: 0 };
    check(
      'Das Archiv enthält je Durchlauf die 12 Bilder von Frame 10 bis 21, die Keypoint-Dateien, metadata.json und LIESMICH.txt',
      masken.length === 2 && bildordner.every((o) => anzahl(zip, o, '.png') === 12 && zip[`${o}/frame_000010.png`] && zip[`${o}/frame_000021.png`]) && anzahl(zip, 'pose_keypoints', '.json') === 12 && !!zip['metadata.json'] && !!zip['LIESMICH.txt'] && kopf.width === 416 && kopf.height === 240,
      `${Object.keys(zip).length} Dateien in ${bildordner.length + 1} Ordnern, Bilder ${kopf.width} × ${kopf.height}`,
    );
    const speicher = (await h.exportiere({}, null)).files;
    let anders = abweichend(zip, speicher);
    check('Der Inhalt ist bytegleich mit einem Export in den Arbeitsspeicher', Object.keys(speicher).length === Object.keys(zip).length && anders.length === 0, anders.slice(0, 4).join(', '));

    // --- Ordner ---------------------------------------------------------------------------------------
    await page.getByRole('button', { name: 'Weiteren Export vorbereiten' }).click();
    await page.getByRole('radio', { name: 'Ordner' }).click();
    await h.wait(300);
    await h.tid('export-start').click();
    r = await ergebnis();
    gefragt = await h.ev(() => window.__gefragt);
    let imOrdner = await lies('zielordner/');
    const unterordner = Object.keys(imOrdner)[0]?.split('/')[1] ?? '';
    const ordner = Object.fromEntries(Object.entries(imOrdner).map(([n, d]) => [n.split('/').slice(2).join('/'), d]));
    check(
      'Ordner: Der Browser fragt nach dem Zielordner; die Dateien liegen einzeln in einem neuen Unterordner',
      gefragt.length === 2 && gefragt[1] === 'Ordner' && r.status === 'done' && r.text.includes('Geschrieben in den Ordner') && /_\d{8}-\d{6}$/.test(unterordner) && Object.keys(imOrdner).every((n) => n.startsWith(`zielordner/${unterordner}/`)),
      `zielordner/${unterordner}, ${Object.keys(ordner).length} Dateien`,
    );
    anders = abweichend(ordner, zip);
    check('Die Dateien im Ordner sind bytegleich mit dem Inhalt des ZIP-Archivs', Object.keys(ordner).length === Object.keys(zip).length && anders.length === 0, anders.slice(0, 4).join(', '));
    await page.getByRole('button', { name: 'Weiteren Export vorbereiten' }).click();
    await schalter(page, h, 'Neuen Unterordner anlegen', false);
    await h.tid('export-start').click();
    r = await ergebnis();
    imOrdner = await lies('zielordner/');
    check('Ohne „Neuen Unterordner anlegen“ landen die Durchlauf-Ordner direkt im gewählten Ordner', r.status === 'done' && !!imOrdner['zielordner/rgb/frame_000010.png'] && !!imOrdner['zielordner/metadata.json']);

    // --- Abbruch während des Schreibens -------------------------------------------------------------------
    await page.getByRole('button', { name: 'Weiteren Export vorbereiten' }).click();
    await page.getByRole('radio', { name: 'ZIP-Datei' }).click();
    await page.getByRole('radio', { name: 'Gesamte Timeline' }).click();
    await h.ev(async (name) => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(name).catch(() => {});
    }, zipName);
    await h.wait(300);
    await h.tid('export-start').click();
    await h.tid('export-progress').waitFor();
    await page.waitForFunction(() => (window.__previs.exportFlow.getExportState().progress?.filesWritten ?? window.__previs.exportFlow.getExportState().progress?.files ?? 0) >= 10, null, { timeout: 120000 }).catch(() => {});
    const fortschritt = (await h.tid('export-progress').innerText()).replace(/\s*\n\s*/g, ' ');
    await h.tid('export-cancel').click();
    r = await ergebnis();
    const nachAbbruch = Object.keys(await lies()).filter((n) => n.endsWith('.zip'));
    const zustand = await h.ev(() => ({ angehalten: window.__previs.controller.suspended, status: window.__previs.exportFlow.getExportState().status }));
    check(
      'Abbruch beim Schreiben einer ZIP-Datei: Das angefangene Archiv wird verworfen, die Ansicht läuft weiter',
      r.status === 'cancelled' && r.text.includes('verworfen') && nachAbbruch.length === 0 && zustand.angehalten === false,
      `abgebrochen bei „${fortschritt}“`,
    );

    // --- Auswahldialog geschlossen -------------------------------------------------------------------------
    await h.ev(() => {
      window.showSaveFilePicker = async () => {
        throw new DOMException('The user aborted a request.', 'AbortError');
      };
      window.__previs.exportFlow.resetExportState();
    });
    await h.wait(200);
    await h.tid('export-start').click();
    await h.wait(700);
    const still = await h.ev(() => window.__previs.exportFlow.getExportState().status);
    check('Wird die Dateiauswahl des Browsers geschlossen, startet kein Export und es erscheint keine Fehlermeldung', still === 'idle' && (await h.tid('export-result').count()) === 0 && Object.keys(await lies()).filter((n) => n.endsWith('.zip')).length === 0, `Zustand: ${still}`);
  } finally {
    // Wie in den übrigen Abschnitten: ohne Auswahldialoge (Export als Download)
    await h.ev(async () => {
      window.showSaveFilePicker = undefined;
      window.showDirectoryPicker = undefined;
      window.__previs.exportFlow.resetExportState();
      const root = await navigator.storage.getDirectory();
      for await (const name of root.keys()) await root.removeEntry(name, { recursive: true });
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Lokale Sicherung
// ---------------------------------------------------------------------------------------------

async function sicherung(page, h, check) {
  await neuesProjekt(h);
  await page.evaluate(() => {
    window.__vorImport = window.__previs.project.getImportState().outcomes;
  });
  const wahl = page.waitForEvent('filechooser');
  await h.tid('menu-project').click();
  await h.tid('menu-import').click();
  await (await wahl).setFiles([path.join(BEISPIELE, 'blockfigur.glb')]);
  await page.waitForFunction(
    () => {
      const s = window.__previs.project.getImportState();
      return !s.active && s.outcomes !== window.__vorImport && s.outcomes.length > 0;
    },
    null,
    { timeout: 120000 },
  );
  await h.wait(400);
  if ((await A(page, 'zustand')).dialog === 'import') await h.tid('import-close').click();
  await h.tid('library-tab-shapes').click();
  await h.tid('add-shape-sphere').click();
  await h.wait(200);
  await feld(h, 'pos-0', 1.5);
  const vorher = await A(page, 'dokument');
  const modell = (await A(page, 'knoten')).find((n) => n.type === 'asset');
  check('Projekt mit importiertem Modell und einer Kugel vorbereitet', !!modell && Object.values(vorher.nodes).some((n) => n.type === 'primitive'));

  await h.wait(2600); // die Sicherung schreibt 1,5 s nach der letzten Änderung
  await page.reload({ waitUntil: 'load' });
  await H.warteAufApp(page);
  const nachher = await A(page, 'dokument');
  const abweichung = ersterUnterschied(vorher, nachher);
  check('Nach dem Neuladen der Seite ist der Arbeitsstand wieder da', abweichung === null, abweichung ?? `${Object.keys(nachher.nodes).length} Objekte, Projekt unverändert`);
  const status = await A(page, 'assetStatus');
  const texturen = modell ? await A(page, 'texturen', modell.id) : [];
  check(
    'Das importierte Modell wird samt Textur aus dem lokalen Speicher des Browsers geladen',
    status.length === 1 && status[0].status === 'ready' && texturen.length > 0 && texturen.every((t) => t.breite > 0),
    status.map((s) => `${s.name}: ${s.status}`).join(', '),
  );
}

// ---------------------------------------------------------------------------------------------
// Ablauf
// ---------------------------------------------------------------------------------------------

const ABSCHNITTE = [
  { titel: 'Szene und Editor', lauf: editor },
  { titel: 'Figuren und Posen', lauf: posen },
  { titel: 'Kameras, Ansichten und Darstellung', lauf: kameras },
  { titel: 'Animation: Keyframes bearbeiten', lauf: animation },
  { titel: 'Objekte an Figurengelenke heften', lauf: heften },
  { titel: 'Eigene Modelle: Ablegen, Übersicht, Importkorrektur', lauf: modelle },
  { titel: 'Exportziele: ZIP-Datei und Ordner auf dem Datenträger', lauf: exportziele },
  { titel: 'Lokale Sicherung', lauf: sicherung },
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
      /** Rückfragen des Browsers (confirm); sie werden automatisch bestätigt und hier mitgeschrieben. */
      dialoge,
      ev: (fn, arg) => page.evaluate(fn, arg),
      tid: (id) => page.locator(`[data-testid="${id}"]`),
      log: (...a) => console.log('  ·', ...a),
      wait: (ms) => page.waitForTimeout(ms),
      /** Bildschirmposition eines Weltpunkts in der gerade gezeigten Ansicht. */
      project: (punkt) => page.evaluate((p) => window.__abnahme.bildpunkt(p), punkt),
      exportiere: (patch, size) => page.evaluate(([p, s]) => window.__abnahme.exportiere(p, s), [patch, size]),
    };
    console.log('Rundgang durch die Editor-Funktionen');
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
