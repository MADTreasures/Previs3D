import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import type { CameraNode, ExportSettings, ProjectDoc } from '../src/core/types';
import { createEmptyProject, defaultExportSettings, makeAssetInstance, makeCamera, makeFigure, makeGroup, makeLight, makePrimitive } from '../src/core/defaults';
import { insertNode, orderedNodeIds, removeNodes } from '../src/core/document';
import { createSampleProject, createStarterProject } from '../src/examples/sample';
import { encodeDepthValues } from '../src/export/exporter';
import { EXPORT_FORMAT, EXPORT_SCHEMA_VERSION, buildMetadata, buildReadme, depthFormula, type CameraFrameState } from '../src/export/metadata';
import {
  OPENPOSE_COLORS,
  OPENPOSE_KEYPOINT_COUNT,
  OPENPOSE_KEYPOINT_NAMES,
  OPENPOSE_LIMBS,
  classifyInFrame,
  clipSegmentToNear,
  drawPose,
  stickHalfWidth,
  toOpenPoseJson,
  type DrawPerson,
  type KeypointState,
  type PoseKeypoint,
  type PoseProjection,
  type ViewPoint,
} from '../src/export/openpose';
import { MAX_EXPORT_SIDE, METADATA_FILE, README_FILE, buildObjectIdMap, objectIdColor, outputPath, planExport, resolveMaskLayers, slugify } from '../src/export/plan';
import { FolderSink, MemorySink, ZipBlobSink, ZipFileSink, type DirectoryHandleLike, type FileHandleLike } from '../src/export/sinks';

const allPasses = (settings: ExportSettings): ExportSettings => {
  settings.passes = { rgb: true, depth: true, pose: true, mask: true, normal: true, objectId: true };
  return settings;
};

function sample(): { doc: ProjectDoc; settings: ExportSettings } {
  const doc = createSampleProject();
  return { doc, settings: allPasses(structuredClone(doc.exportSettings)) };
}

// ---------------------------------------------------------------------------
// Exportplan
// ---------------------------------------------------------------------------

describe('Exportplan', () => {
  it('ergibt bei 5 s und 24 Bildern/s genau 120 Frames und 120 Bilder je Durchlauf', () => {
    const { doc, settings } = sample();
    const plan = planExport(doc, settings, 0);
    expect(plan.problems).toEqual([]);
    expect(plan.frames).toHaveLength(120);
    expect(plan.frames[0]).toBe(0);
    expect(plan.frames[119]).toBe(119);
    expect(plan.frames).toEqual(Array.from({ length: 120 }, (_, i) => i));
    // RGB, Depth, Pose, zwei Maskenebenen der Beispielszene, Normalen, Objekt-IDs
    expect(plan.outputs.map((o) => o.folder)).toEqual(['rgb', 'depth', 'pose', 'mask_alle_figuren', 'mask_figur_gehend', 'normal', 'object_id']);
    expect(plan.imagesPerFrame).toBe(7);
    expect(plan.totalImages).toBe(7 * 120);
    // dazu je Frame eine Pose-JSON sowie metadata.json und LIESMICH.txt
    expect(plan.totalFiles).toBe(7 * 120 + 120 + 2);
    expect(plan.singleImage).toBe(false);
  });

  it('vergibt je Ordner lückenlose, eindeutig sortierbare Dateinamen', () => {
    const { doc, settings } = sample();
    const plan = planExport(doc, settings, 0);
    for (const output of plan.outputs) {
      const names = plan.frames.map((frame) => outputPath(output.folder, frame));
      expect(new Set(names).size).toBe(120);
      expect([...names].sort()).toEqual(names);
      expect(names[0]).toBe(`${output.folder}/frame_000000.png`);
      expect(names[119]).toBe(`${output.folder}/frame_000119.png`);
    }
    expect(outputPath('pose_keypoints', 7, 'json')).toBe('pose_keypoints/frame_000007.json');
  });

  it('richtet die Frame-Zahl nach Dauer und Bildrate', () => {
    const { doc, settings } = sample();
    const cases: [number, number, number][] = [
      [5, 24, 120],
      [2.5, 30, 75],
      [1, 12, 12],
      [10, 25, 250],
      [0.01, 24, 1],
    ];
    for (const [duration, fps, expected] of cases) {
      doc.timeline = { duration, fps, loop: false };
      settings.range = { mode: 'all', startFrame: 0, endFrame: 0 };
      const plan = planExport(doc, settings, 0);
      expect(plan.frames, `${duration} s bei ${fps} B/s`).toHaveLength(expected);
      expect(plan.fps).toBe(fps);
    }
  });

  it('exportiert eigene Bereiche einschließlich beider Grenzen und begrenzt sie auf die Timeline', () => {
    const { doc, settings } = sample();
    settings.range = { mode: 'custom', startFrame: 24, endFrame: 47 };
    let plan = planExport(doc, settings, 0);
    expect(plan.frames).toHaveLength(24);
    expect([plan.first, plan.last]).toEqual([24, 47]);
    settings.range = { mode: 'custom', startFrame: 100, endFrame: 500 };
    plan = planExport(doc, settings, 0);
    expect([plan.first, plan.last, plan.frames.length]).toEqual([100, 119, 20]);
    settings.range = { mode: 'custom', startFrame: 90, endFrame: 10 };
    plan = planExport(doc, settings, 0);
    expect(plan.frames).toEqual([90]);
  });

  it('speichert genau ein Bild ohne weitere Dateien als einzelnes PNG', () => {
    const { doc, settings } = sample();
    settings.range.mode = 'current';
    settings.passes = { rgb: true, depth: false, pose: false, mask: false, normal: false, objectId: false };
    let plan = planExport(doc, settings, 57);
    expect(plan.frames).toEqual([57]);
    expect(plan.singleImage).toBe(true);
    expect(plan.totalFiles).toBe(1);

    // Pose mit Keypoint-JSON besteht aus zwei Dateien und ist deshalb kein Einzelbild
    settings.passes = { rgb: false, depth: false, pose: true, mask: false, normal: false, objectId: false };
    plan = planExport(doc, settings, 57);
    expect(plan.singleImage).toBe(false);
    expect(plan.totalFiles).toBe(1 + 1 + 2);
    settings.pose.writeJson = false;
    plan = planExport(doc, settings, 57);
    expect(plan.singleImage).toBe(true);

    // Der aktuelle Frame wird auf die Timeline begrenzt
    expect(planExport(doc, settings, 9999).frames).toEqual([119]);
    expect(planExport(doc, settings, -3).frames).toEqual([0]);
  });

  it('nennt verständlich, warum ein Export nicht starten kann', () => {
    const empty = createEmptyProject();
    const settings = defaultExportSettings();
    expect(planExport(empty, settings, 0).problems.join(' ')).toMatch(/keine Ausgabekamera/);

    const { doc } = sample();
    const none = structuredClone(doc.exportSettings);
    none.passes = { rgb: false, depth: false, pose: false, mask: false, normal: false, objectId: false };
    expect(planExport(doc, none, 0).problems).toEqual(['Es ist kein Durchlauf ausgewählt.']);

    const depth = structuredClone(doc.exportSettings);
    depth.depth.near = 5;
    depth.depth.far = 5;
    expect(planExport(doc, depth, 0).problems.join(' ')).toMatch(/ferne Grenze/);

    doc.output.width = 8;
    expect(planExport(doc, doc.exportSettings, 0).problems.join(' ')).toMatch(/zu klein/);
    doc.output.width = MAX_EXPORT_SIDE + 1;
    expect(planExport(doc, doc.exportSettings, 0).problems.join(' ')).toMatch(/zu groß/);
  });

  it('weist auf leere Pose- und Maskenbilder hin, ohne den Export zu verhindern', () => {
    const doc = createStarterProject();
    insertNode(doc, makePrimitive('box'));
    const settings = allPasses(defaultExportSettings());
    const plan = planExport(doc, settings, 0);
    expect(plan.problems).toEqual([]);
    expect(plan.warnings.join(' ')).toMatch(/Pose-Bild bleibt schwarz/);
    expect(plan.warnings.join(' ')).toMatch(/automatische Maske bleibt schwarz/);
  });

  it('verwendet die im Export gewählte Kamera, sonst die aktive Ausgabekamera', () => {
    const { doc, settings } = sample();
    const second = makeCamera('Kamera 2');
    insertNode(doc, second);
    expect(planExport(doc, settings, 0).cameraId).toBe(doc.activeCameraId);
    settings.cameraId = second.id;
    expect(planExport(doc, settings, 0).cameraId).toBe(second.id);
    settings.cameraId = 'cam_gibtesnicht';
    expect(planExport(doc, settings, 0).cameraId).toBe(doc.activeCameraId);
    // eine Lichtquelle ist keine Kamera
    const light = makeLight('spot');
    insertNode(doc, light);
    settings.cameraId = light.id;
    expect(planExport(doc, settings, 0).cameraId).toBe(doc.activeCameraId);
  });
});

// ---------------------------------------------------------------------------
// Masken und Objekt-IDs
// ---------------------------------------------------------------------------

describe('Maskenebenen', () => {
  it('bildet ohne eigene Ebenen automatisch eine Ebene mit allen Figuren und Modellen', () => {
    const { doc } = sample();
    const [layer, ...rest] = resolveMaskLayers(doc, []);
    expect(rest).toEqual([]);
    expect(layer.automatic).toBe(true);
    expect(layer.folder).toBe('mask_figuren');
    const figures = orderedNodeIds(doc).filter((id) => doc.nodes[id].type === 'figure');
    expect(figures).toHaveLength(3);
    expect(layer.nodeIds).toEqual(figures);
  });

  it('löst Gruppen in ihre Inhalte auf und lässt gelöschte Objekte weg', () => {
    const doc = createStarterProject();
    const group = makeGroup('Ensemble');
    insertNode(doc, group);
    const a = makeFigure('A', 'stand');
    const b = makeFigure('B', 'sit');
    insertNode(doc, a, group.id);
    insertNode(doc, b, group.id);
    const box = makePrimitive('box');
    insertNode(doc, box);
    const layers = resolveMaskLayers(doc, [{ id: 'mask_1', name: 'Ensemble', nodeIds: [group.id, 'fig_gibtesnicht'] }]);
    expect(layers[0].nodeIds).toEqual([group.id]);
    expect(new Set(layers[0].resolvedIds)).toEqual(new Set([group.id, a.id, b.id]));
    expect(layers[0].automatic).toBe(false);

    removeNodes(doc, [group.id]);
    const after = resolveMaskLayers(doc, [{ id: 'mask_1', name: 'Ensemble', nodeIds: [group.id] }]);
    expect(after[0].resolvedIds).toEqual([]);
    const settings = defaultExportSettings();
    settings.passes.mask = true;
    settings.mask.layers = [{ id: 'mask_1', name: 'Ensemble', nodeIds: [group.id] }];
    expect(planExport(doc, settings, 0).warnings.join(' ')).toMatch(/„Ensemble“ enthält keine Objekte mehr/);
  });

  it('vergibt sichere, eindeutige Ordnernamen', () => {
    const doc = createStarterProject();
    const layers = resolveMaskLayers(doc, [
      { id: 'm1', name: 'Heldin & Tür', nodeIds: [] },
      { id: 'm2', name: 'Heldin & Tür', nodeIds: [] },
      { id: 'm3', name: '  ', nodeIds: [] },
      { id: 'm4', name: '../../etc', nodeIds: [] },
      { id: 'm5', name: 'Größe ÄÖÜ ß', nodeIds: [] },
    ]);
    expect(layers.map((l) => l.folder)).toEqual(['mask_heldin_tuer', 'mask_heldin_tuer_2', 'mask_ebene', 'mask_etc', 'mask_groesse_aeoeue_ss']);
    for (const layer of layers) expect(layer.folder).toMatch(/^mask_[a-z0-9_]+$/);
    expect(slugify('Café Olé')).toBe('cafe_ole');
    expect(slugify('x'.repeat(80)).length).toBe(40);
  });

  it('hängt nur vom Szenenaufbau ab und ist damit für alle Frames gleich', () => {
    const { doc, settings } = sample();
    const first = planExport(doc, { ...settings, range: { mode: 'current', startFrame: 0, endFrame: 0 } }, 0);
    const later = planExport(doc, { ...settings, range: { mode: 'current', startFrame: 0, endFrame: 0 } }, 100);
    expect(later.maskLayers).toEqual(first.maskLayers);
    expect(buildObjectIdMap(doc)).toEqual(buildObjectIdMap(doc));
  });
});

describe('Objekt-ID-Farben', () => {
  it('sind für sehr viele Objekte eindeutig und nie schwarz', () => {
    const doc = createStarterProject();
    for (let i = 0; i < 600; i++) insertNode(doc, makePrimitive('box'));
    const map = buildObjectIdMap(doc);
    expect(map).toHaveLength(600);
    const hex = new Set(map.map((e) => e.hex));
    expect(hex.size).toBe(600);
    expect(hex.has('#000000')).toBe(false);
    for (const entry of map) {
      expect(entry.hex).toBe('#' + entry.color.map((c) => c.toString(16).padStart(2, '0')).join(''));
      // kräftig genug, um sich vom schwarzen Hintergrund abzuheben
      expect(Math.max(...entry.color)).toBeGreaterThan(120);
    }
  });

  it('folgen der Baumreihenfolge und erfassen nur sichtbare Flächen', () => {
    const { doc } = sample();
    const group = makeGroup('Leer');
    insertNode(doc, group);
    const map = buildObjectIdMap(doc);
    const renderable = orderedNodeIds(doc).filter((id) => ['primitive', 'prop', 'figure', 'asset'].includes(doc.nodes[id].type));
    expect(map.map((e) => e.id)).toEqual(renderable);
    expect(map.some((e) => e.type === 'light' || e.type === 'camera' || e.type === 'group')).toBe(false);
    expect(map[0].color).toEqual(objectIdColor(0));
  });

  it('bleiben für vorhandene Objekte gleich, wenn am Ende eines dazukommt', () => {
    const { doc } = sample();
    const before = buildObjectIdMap(doc);
    insertNode(doc, makePrimitive('cone'));
    const after = buildObjectIdMap(doc);
    expect(after.slice(0, before.length)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// Depth
// ---------------------------------------------------------------------------

/** Baut ein Tiefenbild der Engine: 24-Bit-Wert je Pixel, Zeilen von unten nach oben. */
function depthPixels(rowsTopToBottom: number[][]): { pixels: Uint8Array; width: number; height: number } {
  const height = rowsTopToBottom.length;
  const width = rowsTopToBottom[0].length;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const source = rowsTopToBottom[height - 1 - y];
    for (let x = 0; x < width; x++) {
      const v = Math.round(source[x] * 16777215);
      const i = (y * width + x) * 4;
      pixels[i] = (v >> 16) & 255;
      pixels[i + 1] = (v >> 8) & 255;
      pixels[i + 2] = v & 255;
      pixels[i + 3] = 255;
    }
  }
  return { pixels, width, height };
}

describe('Depth-Kodierung', () => {
  const base: ExportSettings['depth'] = { near: 1, far: 9, invert: false, curve: 'linear', bitDepth: 8, includeGround: true };

  it('bildet nah auf hell und fern auf dunkel ab (linear, 8 Bit)', () => {
    const { pixels, width, height } = depthPixels([[0, 0.25, 0.4, 0.75, 1]]);
    const out = encodeDepthValues(pixels, width, height, base);
    expect(out).toBeInstanceOf(Uint8Array);
    expect(Array.from(out)).toEqual([255, 191, 153, 64, 0]);
  });

  it('kehrt die Zuordnung auf Wunsch um', () => {
    const { pixels, width, height } = depthPixels([[0, 0.25, 0.4, 0.75, 1]]);
    const out = encodeDepthValues(pixels, width, height, { ...base, invert: true });
    expect(Array.from(out)).toEqual([0, 64, 102, 191, 255]);
  });

  it('liefert echte 16-Bit-Werte mit voller Auflösung', () => {
    const steps = Array.from({ length: 1000 }, (_, i) => i / 999);
    const { pixels, width, height } = depthPixels([steps]);
    const out16 = encodeDepthValues(pixels, width, height, { ...base, bitDepth: 16 });
    const out8 = encodeDepthValues(pixels, width, height, base);
    expect(out16).toBeInstanceOf(Uint16Array);
    expect(out16[0]).toBe(65535);
    expect(out16[999]).toBe(0);
    expect(new Set(out16).size).toBe(1000);
    expect(new Set(out8).size).toBe(256);
    for (let i = 1; i < out16.length; i++) expect(out16[i]).toBeLessThan(out16[i - 1]);
  });

  it('verteilt beim inversen Verlauf gleichmäßig im Kehrwert der Entfernung', () => {
    // near 1 m, far 9 m: z = 1, 1.8, 3, 9 m → t = 1, 0.5, 0.25, 0
    const zs = [1, 1.8, 3, 9];
    const { pixels, width, height } = depthPixels([zs.map((z) => (z - 1) / 8)]);
    const out = encodeDepthValues(pixels, width, height, { ...base, curve: 'inverse', bitDepth: 16 });
    const expected = zs.map((z) => Math.round(((1 / z - 1 / 9) / (1 - 1 / 9)) * 65535));
    for (let i = 0; i < zs.length; i++) expect(Math.abs(out[i] - expected[i])).toBeLessThanOrEqual(1);
    expect(out[0]).toBe(65535);
    expect(out[3]).toBe(0);
  });

  it('dreht die Zeilen in Bildreihenfolge (oben zuerst)', () => {
    const { pixels, width, height } = depthPixels([
      [0, 0],
      [1, 1],
      [0.4, 0.4],
    ]);
    const out = encodeDepthValues(pixels, width, height, base);
    expect(Array.from(out)).toEqual([255, 255, 0, 0, 153, 153]);
  });

  it('beschreibt die verwendete Formel passend zu den Einstellungen', () => {
    expect(depthFormula(base)).toMatch(/round\(t · 255\)/);
    expect(depthFormula(base)).toMatch(/1 − \(z − near\) \/ \(far − near\)/);
    expect(depthFormula({ ...base, bitDepth: 16, invert: true })).toMatch(/round\(\(1 − t\) · 65535\)/);
    expect(depthFormula({ ...base, curve: 'inverse' })).toMatch(/1\/z − 1\/far/);
  });
});

// ---------------------------------------------------------------------------
// Metadaten
// ---------------------------------------------------------------------------

function metadataFor(doc: ProjectDoc, settings: ExportSettings) {
  const plan = planExport(doc, settings, 0);
  const camera = doc.nodes[plan.cameraId!] as CameraNode;
  const cameraFrames: CameraFrameState[] = plan.frames.map((frame) => ({
    frame,
    time: frame / plan.fps,
    position: [frame * 0.01, 1.5, 6],
    quaternion: [0, 0, 0, 1],
    fovVertical: camera.fov,
    orthoHeight: camera.orthoHeight,
  }));
  const meta = buildMetadata({
    doc,
    settings,
    plan,
    camera,
    cameraFrames,
    objectIds: buildObjectIdMap(doc),
    posePeople: [{ id: 'fig_1', name: 'Figur', source: 'mannequin', faceEstimated: false }],
    createdAt: '2026-01-02T03:04:05.000Z',
    files: { count: plan.totalFiles - 1, bytes: 123456 },
  });
  return { plan, meta: meta as Record<string, any>, camera };
}

describe('metadata.json', () => {
  it('beschreibt Frames, Zeitpunkte und Kamera der ganzen Sequenz', () => {
    const { doc, settings } = sample();
    const { plan, meta, camera } = metadataFor(doc, settings);
    expect(meta.format).toBe(EXPORT_FORMAT);
    expect(meta.schemaVersion).toBe(EXPORT_SCHEMA_VERSION);
    expect(meta.resolution).toEqual({ width: plan.width, height: plan.height });
    expect(meta.fps).toBe(24);
    expect(meta.frames.count).toBe(120);
    expect([meta.frames.first, meta.frames.last]).toEqual([0, 119]);
    expect(meta.frames.fileNameExample).toBe('frame_000000.png');
    expect(meta.frames.timeline).toEqual({ duration: 5, totalFrames: 120 });
    expect(meta.timestamps).toHaveLength(120);
    expect(meta.timestamps[1]).toEqual({ frame: 1, time: 0.041667 });
    expect(meta.timestamps[119]).toEqual({ frame: 119, time: 4.958333 });
    expect(meta.timeRange).toEqual({ start: 0, end: 4.958333, durationIncludingLastFrame: 5 });
    expect(meta.camera.id).toBe(camera.id);
    expect(meta.camera.projection).toBe('perspective');
    expect(meta.camera.frames).toHaveLength(120);
    expect(meta.camera.frames[10].position).toEqual([0.1, 1.5, 6]);
    expect(meta.camera.focalLengthMm).toBeCloseTo(35, 2);
    expect(meta.files).toEqual({ count: plan.totalFiles, bytesWithoutMetadata: 123456, metadata: METADATA_FILE });
  });

  it('dokumentiert jeden aktiven Durchlauf – und nur diese', () => {
    const { doc, settings } = sample();
    const { meta, plan } = metadataFor(doc, settings);
    expect(Object.keys(meta.passes).sort()).toEqual(['depth', 'mask', 'normal', 'objectId', 'pose', 'rgb']);
    expect(meta.passes.rgb.files).toBe('rgb/frame_%06d.png');
    expect(meta.passes.depth).toMatchObject({ near: 2, far: 12, unit: 'Meter', bitDepth: 8, nearIs: 'hell', farIs: 'dunkel', valueAtNear: 255, valueAtFar: 0, backgroundValue: 0, curve: 'linear' });
    expect(meta.passes.pose.keypoints).toHaveLength(18);
    expect(meta.passes.pose.limbs).toHaveLength(17);
    expect(meta.passes.pose.json.files).toBe('pose_keypoints/frame_%06d.json');
    expect(meta.passes.mask.layers.map((l: { folder: string }) => l.folder)).toEqual(plan.maskLayers.map((l) => l.folder));
    expect(meta.passes.mask.values).toBe('ausschließlich 0 und 255');
    expect(meta.passes.objectId.objects).toEqual(buildObjectIdMap(doc));
    expect(meta.passes.normal.background).toEqual([128, 128, 255]);

    const only = structuredClone(doc.exportSettings);
    only.passes = { rgb: false, depth: true, pose: false, mask: false, normal: false, objectId: false };
    only.depth = { ...only.depth, invert: true, bitDepth: 16, curve: 'inverse' };
    const reduced = metadataFor(doc, only).meta;
    expect(Object.keys(reduced.passes)).toEqual(['depth']);
    expect(reduced.passes.depth).toMatchObject({ bitDepth: 16, nearIs: 'dunkel', farIs: 'hell', valueAtNear: 0, valueAtFar: 65535, backgroundValue: 65535, curve: 'inverse' });
  });

  it('ist reines JSON ohne Lücken und nennt die Grenzen der Zusage', () => {
    const { doc, settings } = sample();
    const { meta } = metadataFor(doc, settings);
    const text = JSON.stringify(meta);
    expect(JSON.parse(text)).toEqual(meta);
    expect(text).not.toMatch(/NaN|Infinity|undefined/);
    expect(meta.notes.join(' ')).toMatch(/garantieren aber kein identisches Ergebnis/);
    expect(meta.passes.pose.handsAndFace).toMatch(/nicht ausgegeben/);
  });

  it('legt eine kurze Erklärung in Klartext bei', () => {
    const { doc, settings } = sample();
    const plan = planExport(doc, settings, 0);
    const readme = buildReadme({ doc, plan, settings });
    expect(README_FILE).toBe('LIESMICH.txt');
    for (const output of plan.outputs) expect(readme).toContain(`${output.folder}/`);
    expect(readme).toContain('pose_keypoints/');
    expect(readme).toContain('120 Frame(s), Nummern 0 bis 119');
    expect(readme).toMatch(/kein ComfyUI-Workflow/);
    // Windows-Editor zeigt nur mit CR LF saubere Zeilen
    expect(readme.split('\r\n').length).toBeGreaterThan(8);
    expect(readme.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });
});

// ---------------------------------------------------------------------------
// OpenPose
// ---------------------------------------------------------------------------

const keypoint = (x: number, y: number, state: KeypointState = 'visible', depth = 3): PoseKeypoint => ({ x, y, depth, state });

/** Einfache Lochkamera: 100 px Brennweite, Bildmitte (100, 100). */
const projection: PoseProjection = {
  near: 0.1,
  width: 200,
  height: 200,
  project: (p: ViewPoint) => (p.z > -0.1 ? null : { x: 100 + (p.x / -p.z) * 100, y: 100 - (p.y / -p.z) * 100 }),
};

function person(states: Partial<Record<number, KeypointState>> = {}): DrawPerson {
  const view: ViewPoint[] = [];
  const keypoints: PoseKeypoint[] = [];
  for (let i = 0; i < OPENPOSE_KEYPOINT_COUNT; i++) {
    const v = { x: ((i % 6) - 2.5) * 0.3, y: (Math.floor(i / 6) - 1) * 0.5, z: -3 };
    view.push(v);
    const p = projection.project(v)!;
    keypoints.push(keypoint(p.x, p.y, states[i] ?? 'visible'));
  }
  return { keypoints, view };
}

function recorder() {
  const calls: { op: 'rect' | 'ellipse' | 'arc'; args: number[]; fill: string }[] = [];
  const ctx = {
    fillStyle: '',
    save() {},
    restore() {},
    beginPath() {},
    fill() {},
    fillRect(...args: number[]) {
      calls.push({ op: 'rect', args, fill: this.fillStyle });
    },
    ellipse(...args: number[]) {
      calls.push({ op: 'ellipse', args, fill: this.fillStyle });
    },
    arc(...args: number[]) {
      calls.push({ op: 'arc', args, fill: this.fillStyle });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('Pose im Format OpenPose BODY_18', () => {
  it('verwendet die dokumentierte Reihenfolge von Punkten und Verbindungen', () => {
    expect(OPENPOSE_KEYPOINT_NAMES).toEqual([
      'nose',
      'neck',
      'right_shoulder',
      'right_elbow',
      'right_wrist',
      'left_shoulder',
      'left_elbow',
      'left_wrist',
      'right_hip',
      'right_knee',
      'right_ankle',
      'left_hip',
      'left_knee',
      'left_ankle',
      'right_eye',
      'left_eye',
      'right_ear',
      'left_ear',
    ]);
    expect(OPENPOSE_KEYPOINT_COUNT).toBe(18);
    expect(OPENPOSE_LIMBS).toHaveLength(17);
    expect(OPENPOSE_COLORS).toHaveLength(18);
    for (const [a, b] of OPENPOSE_LIMBS) {
      expect(a).not.toBe(b);
      for (const i of [a, b]) expect(i >= 0 && i < 18 && Number.isInteger(i)).toBe(true);
    }
    // jeder Punkt hängt an mindestens einer Verbindung
    const used = new Set(OPENPOSE_LIMBS.flat());
    expect(used.size).toBe(18);
    // Schulterlinie und rechter Arm wie in der Vorlage
    expect(OPENPOSE_LIMBS.slice(0, 4)).toEqual([
      [1, 2],
      [1, 5],
      [2, 3],
      [3, 4],
    ]);
  });

  it('skaliert Linienstärke und Punktgröße mit der kurzen Bildseite', () => {
    expect(stickHalfWidth(512, 512)).toBe(4);
    expect(stickHalfWidth(1024, 2048)).toBe(8);
    expect(stickHalfWidth(1920, 1080)).toBeCloseTo(8.4375, 6);
    expect(stickHalfWidth(512, 512, 1.5)).toBe(6);
    expect(stickHalfWidth(64, 64)).toBe(1);
  });

  it('schreibt sichtbare Punkte als [x, y, 1] und alle anderen als [0, 0, 0]', () => {
    const keypoints = Array.from({ length: 18 }, (_, i) => keypoint(10.12345 + i, 20.98765 + i));
    keypoints[4] = keypoint(-50, 40, 'outside');
    keypoints[7] = keypoint(60, 70, 'occluded');
    keypoints[10] = keypoint(0, 0, 'behind');
    keypoints[16] = keypoint(0, 0, 'missing');
    const json = toOpenPoseJson([{ id: 'fig_a', name: 'A', keypoints }], 640, 360, 12, 0.5);
    expect(json.canvas_width).toBe(640);
    expect(json.canvas_height).toBe(360);
    expect(json.people).toHaveLength(1);
    const flat = json.people[0].pose_keypoints_2d;
    expect(flat).toHaveLength(54);
    expect(flat.slice(0, 3)).toEqual([10.123, 20.988, 1]);
    for (const i of [4, 7, 10, 16]) expect(flat.slice(i * 3, i * 3 + 3)).toEqual([0, 0, 0]);
    expect(flat.filter((_, i) => i % 3 === 2).reduce((a, b) => a + b, 0)).toBe(14);
    // keine Hand- und Gesichtspunkte: die Figuren besitzen dafür keine Gelenke
    expect(json.people[0].face_keypoints_2d).toEqual([]);
    expect(json.people[0].hand_left_keypoints_2d).toEqual([]);
    expect(json.people[0].hand_right_keypoints_2d).toEqual([]);
    // Zusatzblock: alle Punkte samt Zustand, auch die nicht gezeichneten
    expect(json.previs).toMatchObject({ topology: 'BODY_18', frame: 12, time: 0.5 });
    const extra = json.previs.people[0];
    expect(extra.id).toBe('fig_a');
    expect(extra.keypoints).toHaveLength(18);
    expect(extra.keypoints[4]).toEqual({ name: 'right_wrist', x: -50, y: 40, depth: 3, state: 'outside' });
    expect(extra.keypoints[7].state).toBe('occluded');
  });

  it('führt mehrere Personen unabhängig voneinander', () => {
    const a = Array.from({ length: 18 }, (_, i) => keypoint(i, i));
    const b = Array.from({ length: 18 }, (_, i) => keypoint(100 + i, 50 + i));
    const json = toOpenPoseJson(
      [
        { id: 'fig_a', name: 'A', keypoints: a },
        { id: 'fig_b', name: 'B', keypoints: b },
      ],
      320,
      240,
      0,
      0,
    );
    expect(json.people).toHaveLength(2);
    expect(json.people[1].pose_keypoints_2d.slice(0, 3)).toEqual([100, 50, 1]);
    expect(json.previs.people.map((p) => p.id)).toEqual(['fig_a', 'fig_b']);
  });

  it('ordnet Punkte am Bildrand eindeutig ein', () => {
    expect(classifyInFrame(0, 0, 640, 360)).toBe('visible');
    expect(classifyInFrame(640, 360, 640, 360)).toBe('visible');
    expect(classifyInFrame(-0.01, 10, 640, 360)).toBe('outside');
    expect(classifyInFrame(10, 360.01, 640, 360)).toBe('outside');
  });

  it('schneidet Verbindungen an der Nahebene der Kamera ab', () => {
    const front: ViewPoint = { x: 0, y: 0, z: -2 };
    const back: ViewPoint = { x: 1, y: 2, z: 2 };
    expect(clipSegmentToNear(front, { x: 1, y: 1, z: -4 }, 0.1)).toEqual([front, { x: 1, y: 1, z: -4 }]);
    expect(clipSegmentToNear(back, { x: 0, y: 0, z: 1 }, 0.1)).toBeNull();
    const clipped = clipSegmentToNear(front, back, 0.1)!;
    expect(clipped[0]).toBe(front);
    expect(clipped[1].z).toBeCloseTo(-0.1, 12);
    // linear entlang der Strecke: t = (−0.1 − (−2)) / (2 − (−2)) = 0.475
    expect(clipped[1].x).toBeCloseTo(0.475, 12);
    expect(clipped[1].y).toBeCloseTo(0.95, 12);
    const reversed = clipSegmentToNear(back, front, 0.1)!;
    expect(reversed[1]).toBe(front);
    expect(reversed[0].z).toBeCloseTo(-0.1, 12);
  });

  it('zeichnet zuerst den schwarzen Grund, dann alle Verbindungen, dann alle Punkte', () => {
    const { ctx, calls } = recorder();
    drawPose(ctx, [person(), person()], projection);
    expect(calls[0]).toEqual({ op: 'rect', args: [0, 0, 200, 200], fill: '#000000' });
    const ops = calls.slice(1).map((c) => c.op);
    expect(ops.filter((o) => o === 'ellipse')).toHaveLength(17 * 2);
    expect(ops.filter((o) => o === 'arc')).toHaveLength(18 * 2);
    expect(ops.lastIndexOf('ellipse')).toBeLessThan(ops.indexOf('arc'));
    // Verbindungen mit 60 % Helligkeit, Punkte in voller Farbe
    const limb = calls.find((c) => c.op === 'ellipse')!;
    expect(limb.fill).toBe(`rgb(${OPENPOSE_COLORS[0].map((c) => Math.round(c * 0.6)).join(',')})`);
    const point = calls.find((c) => c.op === 'arc')!;
    expect(point.fill).toBe(`rgb(${OPENPOSE_COLORS[0].join(',')})`);
    // Radius = halbe Linienbreite
    expect(point.args[2]).toBe(stickHalfWidth(200, 200));
    expect(limb.args[3]).toBe(stickHalfWidth(200, 200));
  });

  it('lässt verdeckte Punkte samt ihren Verbindungen weg', () => {
    const { ctx, calls } = recorder();
    // Punkt 3 (rechter Ellbogen) hängt an den Verbindungen 2–3 und 3–4
    drawPose(ctx, [person({ 3: 'occluded' })], projection);
    expect(calls.filter((c) => c.op === 'arc')).toHaveLength(17);
    expect(calls.filter((c) => c.op === 'ellipse')).toHaveLength(15);
  });

  it('zeichnet Verbindungen bis zum Bildrand, aber keine Punkte außerhalb', () => {
    const outside = recorder();
    drawPose(outside.ctx, [person({ 4: 'outside' })], projection);
    expect(outside.calls.filter((c) => c.op === 'arc')).toHaveLength(17);
    expect(outside.calls.filter((c) => c.op === 'ellipse')).toHaveLength(17);
    const strict = recorder();
    drawPose(strict.ctx, [person({ 4: 'outside' })], projection, { drawToOutside: false });
    expect(strict.calls.filter((c) => c.op === 'ellipse')).toHaveLength(16);
  });

  it('überspringt fehlende Punkte fremder Skelette', () => {
    const p = person({ 14: 'missing', 15: 'missing', 16: 'missing', 17: 'missing' });
    for (const i of [14, 15, 16, 17]) p.view[i] = null as unknown as ViewPoint;
    const { ctx, calls } = recorder();
    drawPose(ctx, [p], projection);
    expect(calls.filter((c) => c.op === 'arc')).toHaveLength(14);
    // Nase–Auge und Auge–Ohr auf beiden Seiten entfallen
    expect(calls.filter((c) => c.op === 'ellipse')).toHaveLength(13);
  });
});

// ---------------------------------------------------------------------------
// Ausgabeziele
// ---------------------------------------------------------------------------

const bytes = (...values: number[]) => new Uint8Array(values);

function fakeFile(name: string, options: { failAfter?: number } = {}) {
  const chunks: Uint8Array[] = [];
  const log: string[] = [];
  let writes = 0;
  const handle: FileHandleLike = {
    name,
    async createWritable() {
      log.push('open');
      return {
        async write(data) {
          writes++;
          if (options.failAfter !== undefined && writes > options.failAfter) throw new Error('Datenträger voll');
          chunks.push(new Uint8Array(data as Uint8Array));
          log.push('write');
        },
        async close() {
          log.push('close');
        },
        async abort() {
          log.push('abort');
        },
      };
    },
    async remove() {
      log.push('remove');
    },
  };
  const content = () => {
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  };
  return { handle, log, content };
}

function fakeDirectory(name: string) {
  const files = new Map<string, Uint8Array>();
  const created: string[] = [];
  const make = (path: string, dirName: string): DirectoryHandleLike => ({
    name: dirName,
    async getDirectoryHandle(child) {
      const full = path ? `${path}/${child}` : child;
      created.push(full);
      return make(full, child);
    },
    async getFileHandle(file) {
      const full = path ? `${path}/${file}` : file;
      return {
        name: file,
        async createWritable() {
          return {
            async write(data) {
              files.set(full, new Uint8Array(data as Uint8Array));
            },
            async close() {},
          };
        },
      };
    },
  });
  return { root: make('', name), files, created };
}

describe('Ausgabeziele', () => {
  const entries: [string, Uint8Array][] = [
    ['rgb/frame_000000.png', bytes(137, 80, 78, 71, 1, 2, 3)],
    ['depth/frame_000000.png', bytes(9, 8, 7)],
    ['pose_keypoints/frame_000000.json', new TextEncoder().encode('{"people":[]}')],
    ['metadata.json', new TextEncoder().encode('{"format":"x"}')],
    ['leer.bin', bytes()],
  ];

  it('schreibt ein gültiges ZIP mit getrennten Ordnern (Download)', async () => {
    const sink = new ZipBlobSink('test_referenzen.zip');
    for (const [path, data] of entries) await sink.write(path, data);
    const result = await sink.close();
    expect(result.kind).toBe('zip-download');
    expect(result.name).toBe('test_referenzen.zip');
    expect(result.files).toBe(entries.length);
    expect(result.bytes).toBe(entries.reduce((n, [, d]) => n + d.length, 0));
    expect(result.blob!.type).toBe('application/zip');
    const unzipped = unzipSync(new Uint8Array(await result.blob!.arrayBuffer()));
    expect(Object.keys(unzipped)).toEqual(entries.map(([path]) => path));
    for (const [path, data] of entries) expect(Array.from(unzipped[path])).toEqual(Array.from(data));
  });

  it('legt PNG-Dateien unkomprimiert ab, damit das Packen nichts kostet', async () => {
    const sink = new ZipBlobSink('x.zip');
    const data = new Uint8Array(5000).fill(7);
    await sink.write('rgb/frame_000000.png', data);
    const zip = new Uint8Array(await (await sink.close()).blob!.arrayBuffer());
    // lokaler Dateikopf: Signatur PK\x03\x04, Kompressionsverfahren in Byte 8–9 (0 = gespeichert)
    expect(Array.from(zip.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(zip[8] | (zip[9] << 8)).toBe(0);
    expect(zip.length).toBeGreaterThan(5000);
  });

  it('schreibt das ZIP fortlaufend in eine gewählte Datei', async () => {
    const file = fakeFile('ausgabe.zip');
    const sink = await ZipFileSink.create(file.handle);
    for (const [path, data] of entries) await sink.write(path, data);
    // schon vor dem Abschluss ist der Großteil geschrieben – nichts sammelt sich im Speicher
    expect(file.log.filter((l) => l === 'write').length).toBeGreaterThanOrEqual(entries.length);
    const result = await sink.close();
    expect(result).toMatchObject({ kind: 'zip-file', name: 'ausgabe.zip', files: entries.length });
    expect(file.log[0]).toBe('open');
    expect(file.log[file.log.length - 1]).toBe('close');
    const unzipped = unzipSync(file.content());
    for (const [path, data] of entries) expect(Array.from(unzipped[path])).toEqual(Array.from(data));
  });

  it('verwirft beim Abbruch die angefangene Datei', async () => {
    const file = fakeFile('ausgabe.zip');
    const sink = await ZipFileSink.create(file.handle);
    await sink.write(entries[0][0], entries[0][1]);
    await sink.abort();
    expect(file.log).toContain('abort');
    expect(file.log).toContain('remove');
    expect(file.log).not.toContain('close');
  });

  it('meldet Schreibfehler, statt eine unvollständige Datei als fertig auszugeben', async () => {
    const file = fakeFile('ausgabe.zip', { failAfter: 1 });
    const sink = await ZipFileSink.create(file.handle);
    let error: unknown = null;
    try {
      for (const [path, data] of entries) await sink.write(path, data);
      await sink.close();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Datenträger voll');
    expect(file.log).not.toContain('close');
  });

  it('schreibt einzelne Dateien in Unterordner eines gewählten Ordners', async () => {
    const dir = fakeDirectory('Export');
    const sink = await FolderSink.create(dir.root, 'szene_2026-01-02');
    for (const [path, data] of entries) await sink.write(path, data);
    await sink.write('rgb/frame_000001.png', bytes(1));
    const result = await sink.close();
    expect(result).toMatchObject({ kind: 'folder', name: 'Export/szene_2026-01-02', files: entries.length + 1 });
    expect([...dir.files.keys()].sort()).toEqual(
      [...entries.map(([path]) => `szene_2026-01-02/${path}`), 'szene_2026-01-02/rgb/frame_000001.png'].sort(),
    );
    // jeder Ordner wird nur einmal angelegt
    expect(dir.created.filter((p) => p === 'szene_2026-01-02/rgb')).toHaveLength(1);
    expect(Array.from(dir.files.get('szene_2026-01-02/depth/frame_000000.png')!)).toEqual([9, 8, 7]);

    const flat = fakeDirectory('Direkt');
    const direct = await FolderSink.create(flat.root, null);
    await direct.write('metadata.json', bytes(1, 2));
    expect((await direct.close()).name).toBe('Direkt');
    expect([...flat.files.keys()]).toEqual(['metadata.json']);
  });

  it('hält Dateien für Vorschau und Einzelbild im Arbeitsspeicher', async () => {
    const sink = new MemorySink();
    for (const [path, data] of entries) await sink.write(path, data);
    expect(sink.files).toBe(entries.length);
    expect([...sink.entries.keys()]).toEqual(entries.map(([path]) => path));
    expect((await sink.close()).kind).toBe('memory');
    await sink.abort();
    expect(sink.entries.size).toBe(0);
  });
});
