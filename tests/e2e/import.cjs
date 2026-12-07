/*
 * Importprüfung für glTF-Varianten – Aufruf: npm run test:import
 *
 * Lädt die Beispielmodelle und Varianten davon über den Importdialog in die echte Anwendung und
 * vergleicht jede Variante mit dem Original: Dreieckszahl, Skelett, Clips, Knochenlage,
 * Silhouette und Farbbild.
 *
 *   – komprimierte Dateien: Draco, Meshopt, KTX2 mit UASTC und ETC1S (tests/e2e/modelle)
 *   – eine Datei mit eingebetteten Lichtern und einer Kamera (wird beim Lauf erzeugt); beides
 *     darf die Szene nicht verändern
 *
 * Voraussetzungen und Umgebungsvariablen wie bei der Abnahmeprüfung (siehe abnahme.cjs).
 * Mit PREVIS_URL lässt sich auch die gebaute Fassung prüfen (npm run build, npm run preview).
 * PREVIS_NUR=<Text> beschränkt den Lauf auf Fälle, deren Name den Text enthält (plus Originale).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('./hilfen.cjs');

const BEISPIELE = path.join(H.ROOT, 'beispiel-assets');
const MODELLE = path.join(__dirname, 'modelle');
const BREITE = 640;
const HOEHE = 360;

const tid = (page, id) => page.locator(`[data-testid="${id}"]`);
const A = (page, name, ...args) => page.evaluate(([n, a]) => window.__abnahme[n](...a), [name, args]);

/** Beim Lauf angelegte Ordner; sie werden am Ende wieder entfernt. */
const TEMP_ORDNER = [];

/**
 * Schreibt die Beispielkiste mit zwei kräftigen farbigen Lichtern (`KHR_lights_punctual`) und
 * einer Kamera in einen temporären Ordner. Würden die Lichter übernommen, wäre das Farbbild
 * deutlich rot und grün eingefärbt.
 */
function kisteMitLichtUndKamera() {
  const quelle = path.join(BEISPIELE, 'kiste');
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'previs-import-'));
  TEMP_ORDNER.push(ordner);
  const json = JSON.parse(fs.readFileSync(path.join(quelle, 'kiste.gltf'), 'utf8'));
  json.extensionsUsed = [...(json.extensionsUsed ?? []), 'KHR_lights_punctual'];
  json.extensions = {
    ...(json.extensions ?? {}),
    KHR_lights_punctual: {
      lights: [
        { name: 'Lampe', type: 'point', color: [1, 0, 0], intensity: 400 },
        { name: 'Sonne', type: 'directional', color: [0, 1, 0], intensity: 6 },
      ],
    },
  };
  json.cameras = [{ name: 'Kamera', type: 'perspective', perspective: { yfov: 0.7, znear: 0.1, zfar: 100, aspectRatio: 1.5 } }];
  const erster = json.nodes.length;
  json.nodes.push(
    { name: 'Lampe', translation: [0.8, 1.6, 1.2], extensions: { KHR_lights_punctual: { light: 0 } } },
    { name: 'Sonne', rotation: [-0.3826834, 0, 0, 0.9238795], extensions: { KHR_lights_punctual: { light: 1 } } },
    { name: 'Kamera', translation: [0, 1, 3], camera: 0 },
  );
  json.scenes[json.scene ?? 0].nodes.push(erster, erster + 1, erster + 2);
  const ziel = path.join(ordner, 'kiste-mit-licht.gltf');
  fs.writeFileSync(ziel, JSON.stringify(json));
  const dateien = [ziel];
  for (const name of ['kiste.bin', 'kiste_farbe.png']) {
    fs.copyFileSync(path.join(quelle, name), path.join(ordner, name));
    dateien.push(path.join(ordner, name));
  }
  return dateien;
}

/**
 * grenze = zulässige mittlere Farbabweichung zum Original in Helligkeitsstufen (0–255);
 * hinweis = Text, den der Importbericht nennen muss.
 */
const FAELLE = [
  { name: 'blockfigur Original', gruppe: 'blockfigur', dateien: [path.join(BEISPIELE, 'blockfigur.glb')] },
  { name: 'blockfigur Draco', gruppe: 'blockfigur', grenze: 1.5, dateien: [path.join(MODELLE, 'blockfigur-draco.glb')] },
  { name: 'blockfigur Meshopt', gruppe: 'blockfigur', grenze: 1.5, dateien: [path.join(MODELLE, 'blockfigur-meshopt.glb')] },
  { name: 'blockfigur KTX2 (UASTC)', gruppe: 'blockfigur', grenze: 4, dateien: [path.join(MODELLE, 'blockfigur-ktx2-uastc.glb')] },
  // ETC1S komprimiert stark verlustbehaftet; bei der kleinen Textur verliert ein Farbfeld seinen Ton.
  { name: 'blockfigur KTX2 (ETC1S)', gruppe: 'blockfigur', grenze: 12, dateien: [path.join(MODELLE, 'blockfigur-ktx2-etc1s.glb')] },
  { name: 'kiste Original', gruppe: 'kiste', dateien: ['kiste.gltf', 'kiste.bin', 'kiste_farbe.png'].map((f) => path.join(BEISPIELE, 'kiste', f)) },
  { name: 'kiste Draco', gruppe: 'kiste', grenze: 1.5, dateien: [path.join(MODELLE, 'kiste-draco.glb')] },
  { name: 'kiste Meshopt', gruppe: 'kiste', grenze: 1.5, dateien: [path.join(MODELLE, 'kiste-meshopt.glb')] },
  { name: 'kiste KTX2 (UASTC)', gruppe: 'kiste', grenze: 4, dateien: [path.join(MODELLE, 'kiste-ktx2-uastc.glb')] },
  { name: 'kiste KTX2 (ETC1S)', gruppe: 'kiste', grenze: 12, dateien: [path.join(MODELLE, 'kiste-ktx2-etc1s.glb')] },
  {
    name: 'kiste mit Licht und Kamera',
    gruppe: 'kiste',
    grenze: 0.5,
    hinweis: '2 Lichtquellen und eine Kamera',
    leereKnoten: ['Lampe', 'Sonne', 'Kamera'],
    dateien: kisteMitLichtUndKamera,
  },
].filter((fall) => !process.env.PREVIS_NUR || fall.grenze === undefined || fall.name.includes(process.env.PREVIS_NUR));

async function importiere(page, dateien) {
  await page.evaluate(() => {
    window.__vorImport = window.__previs.project.getImportState().outcomes;
  });
  const wahl = page.waitForEvent('filechooser');
  await tid(page, 'menu-project').click();
  await tid(page, 'menu-import').click();
  await (await wahl).setFiles(dateien);
  await page.waitForFunction(
    () => {
      const s = window.__previs.project.getImportState();
      return !s.active && s.outcomes !== window.__vorImport && s.outcomes.length > 0;
    },
    null,
    { timeout: 120000 },
  );
  await page.waitForTimeout(400);
  const ergebnis = await page.evaluate(() =>
    window.__previs.project.getImportState().outcomes.map((o) => ({
      datei: o.fileName,
      fehler: o.error ?? null,
      hinweise: o.warnings,
      asset: o.record ? { skelett: o.record.rigClass, clips: o.record.clips.map((c) => c.name), dreiecke: o.record.stats.triangles, zuordnung: o.record.humanoidMap } : null,
    })),
  );
  if ((await A(page, 'zustand')).dialog === 'import') await tid(page, 'import-close').click();
  await page.waitForTimeout(200);
  return ergebnis;
}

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
    const { page, konsole } = await H.oeffneApp(browser, server.url);
    console.log('Importprüfung für glTF-Varianten');
    console.log(`Anwendung: ${server.url}${server.extern ? '' : ' (eigener Entwicklungsserver)'}`);

    const ergebnisse = {};
    for (const fall of FAELLE) {
      console.log(`\n── ${fall.name}`);
      await tid(page, 'menu-project').click();
      await tid(page, 'menu-new').click();
      await page.waitForFunction(() => window.__abnahme.knoten().every((n) => n.type === 'light' || n.type === 'camera'), null, { timeout: 15000 });

      const importiert = await importiere(page, typeof fall.dateien === 'function' ? fall.dateien() : fall.dateien);
      const haupt = importiert.find((e) => e.asset);
      pruefe(
        'Import ohne Fehler',
        !!haupt && importiert.every((e) => !e.fehler),
        importiert.map((e) => `${e.datei}${e.fehler ? `: ${e.fehler}` : ''}${e.hinweise.length ? ` [${e.hinweise.join('; ')}]` : ''}`).join(' · '),
      );
      if (!haupt) continue;

      const status = await A(page, 'assetStatus');
      pruefe('Modell in der 3D-Szene geladen', status.length === 1 && status[0].status === 'ready', status.map((s) => `${s.status}${s.fehler ? ` ${s.fehler}` : ''}`).join(', '));
      const knoten = (await A(page, 'knoten')).find((n) => n.type === 'asset');
      const texturen = await A(page, 'texturen', knoten.id);
      pruefe('Textur an den Materialien geladen', texturen.length > 0 && texturen.every((t) => t.breite > 0 && t.hoehe > 0), texturen.map((t) => `${t.breite}×${t.hoehe}`).join(', '));
      const eingebettet = await A(page, 'eingebettet', knoten.id);
      pruefe(
        'Die Instanz bringt weder Licht noch Kamera in die Szene',
        eingebettet.lichter === 0 && eingebettet.kameras === 0,
        `${eingebettet.lichter} Lichter, ${eingebettet.kameras} Kameras unter ${eingebettet.knoten.length} Knoten`,
      );
      if (fall.hinweis) pruefe(`Der Importbericht nennt „${fall.hinweis}“`, haupt.hinweise.some((h) => h.includes(fall.hinweis)), haupt.hinweise.join(' | ') || 'kein Hinweis');
      if (fall.leereKnoten) {
        pruefe(
          `Die Knoten ${fall.leereKnoten.map((n) => `„${n}“`).join(', ')} bleiben als leere Knoten in der Hierarchie`,
          fall.leereKnoten.every((n) => eingebettet.knoten.includes(n)),
          eingebettet.knoten.join(', '),
        );
      }

      // Zeitpunkt mitten im ersten Clip, damit auch die Knochenbewegung verglichen wird
      await page.evaluate(() => window.__previs.store.setFrame(10));
      await page.waitForTimeout(200);
      let knochen = null;
      if (haupt.asset.skelett === 'humanoid') {
        knochen = {
          becken: await A(page, 'knochenWelt', knoten.id, haupt.asset.zuordnung.hips),
          hand: await A(page, 'knochenWelt', knoten.id, haupt.asset.zuordnung.hand_r),
        };
      }
      const exportiert = await A(page, 'exportiere', { range: { mode: 'current' }, passes: { rgb: true, depth: false, pose: false, mask: false, normal: false, objectId: true } }, { width: BREITE, height: HOEHE });
      const datei = (ordner) => Buffer.from(exportiert.files[Object.keys(exportiert.files).find((k) => k.startsWith(`${ordner}/`))], 'base64');
      const maske = H.maske(H.lesePng(datei('object_id')), (r, g, b) => (r | g | b) !== 0);
      ergebnisse[fall.name] = { fall, asset: haupt.asset, knochen, rgb: H.lesePng(datei('rgb')), maske, flaeche: H.zaehle(maske) };
      console.log(`  · ${haupt.asset.dreiecke} Dreiecke · Skelett: ${haupt.asset.skelett} · Clips: ${haupt.asset.clips.join(', ') || '–'} · ${H.zaehle(maske)} Bildpunkte im Bild`);
    }

    console.log('\n── Vergleich mit dem Original');
    for (const e of Object.values(ergebnisse)) {
      if (e.fall.grenze === undefined) continue;
      const o = ergebnisse[`${e.fall.gruppe} Original`];
      if (!o) {
        pruefe(`${e.fall.name}: Original zum Vergleich vorhanden`, false);
        continue;
      }
      pruefe(
        `${e.fall.name}: Dreieckszahl, Skelett und Clips wie das Original`,
        e.asset.dreiecke === o.asset.dreiecke && e.asset.skelett === o.asset.skelett && e.asset.clips.join() === o.asset.clips.join(),
        `${e.asset.dreiecke} Dreiecke, ${e.asset.skelett}, ${e.asset.clips.length} Clip(s)`,
      );
      const silhouette = H.unterschied(e.maske, o.maske);
      pruefe(`${e.fall.name}: Silhouette wie das Original`, o.flaeche > 500 && silhouette <= o.flaeche * 0.01, `${silhouette} abweichende von ${o.flaeche} Bildpunkten`);
      let summe = 0;
      let n = 0;
      for (let i = 0; i < e.maske.length; i++) {
        if (!e.maske[i] || !o.maske[i]) continue;
        for (let k = 0; k < 3; k++) summe += Math.abs(e.rgb.data[i * 4 + k] - o.rgb.data[i * 4 + k]);
        n += 3;
      }
      const mittel = summe / Math.max(1, n);
      pruefe(`${e.fall.name}: Farbbild wie das Original`, mittel < e.fall.grenze, `mittlere Abweichung ${mittel.toFixed(2)} Stufen (zulässig ${e.fall.grenze})`);
      if (e.knochen && o.knochen) {
        const abstand = Math.max(...['becken', 'hand'].map((k) => Math.hypot(...e.knochen[k].map((v, i) => v - o.knochen[k][i]))));
        pruefe(`${e.fall.name}: Der Clip bewegt die Knochen wie beim Original (Frame 10)`, abstand < 0.002, `größte Abweichung ${(abstand * 1000).toFixed(3)} mm`);
      }
    }
    console.log('');
    pruefe('Keine Fehlermeldungen in der Browser-Konsole', konsole.length === 0, konsole.slice(0, 4).join(' | '));
  } finally {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
    for (const ordner of TEMP_ORDNER) fs.rmSync(ordner, { recursive: true, force: true });
  }
  console.log(`\n${anzahl} Prüfungen, ${fehler} Fehler.`);
  process.exit(fehler ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
