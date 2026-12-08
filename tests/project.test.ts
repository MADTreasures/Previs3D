import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { AssetRecord, FigureNode, ProjectDoc } from '../src/core/types';
import { PROJECT_FORMAT, SCHEMA_VERSION } from '../src/core/types';
import {
  createEmptyProject,
  makeAssetInstance,
  makeCamera,
  makeFigure,
  makeGroup,
  makeLight,
  makePrimitive,
  makeProp,
} from '../src/core/defaults';
import { insertNode } from '../src/core/document';
import { upsertKey } from '../src/core/animation/tracks';
import { makeClipLayer, makePlayback } from '../src/core/animation/clips';
import { getPresetPose } from '../src/core/figure/presets';
import { ProjectFormatError, parseProject, serializeProject } from '../src/core/project/serialize';
import { assetFileKey, packageFileName, readPackage, writePackage } from '../src/core/project/package';
import { quatFromEulerDeg } from '../src/core/math';

function sampleAsset(): AssetRecord {
  return {
    id: 'asset_test000001',
    name: 'Roboter',
    format: 'gltf',
    rootFile: 'roboter.gltf',
    files: [
      { path: 'roboter.gltf', size: 12, mime: 'model/gltf+json' },
      { path: 'roboter.bin', size: 4, mime: 'application/octet-stream' },
      { path: 'textures/haut farbe.png', size: 3, mime: 'image/png' },
    ],
    importScale: 0.01,
    importRotation: [-90, 0, 0],
    rigClass: 'humanoid',
    humanoidMap: { hips: 'Hips', head: 'Head' },
    boneNames: ['Hips', 'Head'],
    clips: [{ name: 'Walk', duration: 1.2, tracks: 40 }],
    stats: { meshes: 2, triangles: 1200, materials: 1, textures: 1, bones: 2 },
    size: [0.5, 1.8, 0.3],
    thumbnail: 'data:image/png;base64,AAAA',
    importedAt: '2026-01-01T00:00:00.000Z',
  };
}

function buildProject(): ProjectDoc {
  const doc = createEmptyProject('Testszene');
  const group = makeGroup('Set');
  insertNode(doc, group);
  insertNode(doc, makeProp('table'), group.id);
  insertNode(doc, makeProp('doorWall'), group.id);
  const box = makePrimitive('box');
  box.transform.rotation = quatFromEulerDeg(10, 20, 30);
  box.material.color = '#aa3311';
  insertNode(doc, box);

  const figure = makeFigure('Heldin', 'sit');
  figure.proportions.height = 1.62;
  figure.proportions.legLength = 1.1;
  insertNode(doc, figure);
  const second = makeFigure('Statist', 'walk');
  insertNode(doc, second);

  const cam = makeCamera();
  insertNode(doc, cam);
  doc.activeCameraId = cam.id;
  insertNode(doc, makeLight('spot'));

  const asset = sampleAsset();
  doc.assets[asset.id] = asset;
  const instance = makeAssetInstance(asset);
  instance.playback = makePlayback({ clip: 'Walk', start: 0.5, speed: 1.5, loop: false, weight: 0.8, fadeOut: 0.25 });
  instance.clipLayers = [makeClipLayer({ clip: 'Walk', start: 2, fadeIn: 0.4, duration: 1.5 })];
  insertNode(doc, instance);

  upsertKey(doc, cam.id, 'position', 0, [0, 1.5, 6], 'spline');
  upsertKey(doc, cam.id, 'position', 5, [2, 1.6, 3], 'spline');
  upsertKey(doc, cam.id, 'fov', 0, 40, 'smooth');
  upsertKey(doc, cam.id, 'fov', 5, 28, 'smooth');
  upsertKey(doc, figure.id, 'pose', 0, getPresetPose('sit'));
  upsertKey(doc, figure.id, 'pose', 2, getPresetPose('wave'));

  doc.timeline = { duration: 5, fps: 24, loop: false };
  doc.output = { aspect: '9:16', width: 720, height: 1280 };
  doc.exportSettings.depth = { near: 1, far: 9, invert: true, curve: 'inverse', bitDepth: 16, includeGround: false };
  doc.exportSettings.mask.layers.push({ id: 'mask_1', name: 'Heldin', nodeIds: [figure.id] });
  doc.poseLibrary.push({ id: 'pose_1', name: 'Meine Pose', pose: getPresetPose('fight') });
  doc.environment.ground.mode = 'shadow';
  doc.render.displayMode = 'clay';
  return doc;
}

describe('Projekt speichern und laden', () => {
  it('stellt ein Projekt nach dem Speichern vollständig und unverändert wieder her', () => {
    const doc = buildProject();
    const { doc: loaded, warnings } = parseProject(serializeProject(doc));
    expect(warnings).toEqual([]);
    expect(loaded).toEqual(JSON.parse(JSON.stringify(doc)));
  });

  it('bleibt über mehrere Speicherzyklen stabil', () => {
    const first = serializeProject(parseProject(serializeProject(buildProject())).doc);
    const second = serializeProject(parseProject(first).doc);
    expect(second).toBe(first);
  });

  it('erhält unabhängige Posen jeder Figur', () => {
    const { doc } = parseProject(serializeProject(buildProject()));
    const figures = Object.values(doc.nodes).filter((n): n is FigureNode => n.type === 'figure');
    expect(figures.length).toBe(2);
    expect(figures[0].pose).not.toEqual(figures[1].pose);
    expect(figures.find((f) => f.name === 'Heldin')!.proportions.height).toBe(1.62);
  });

  it('trägt Formatkennung und Schema-Version', () => {
    const raw = JSON.parse(serializeProject(buildProject()));
    expect(raw.format).toBe(PROJECT_FORMAT);
    expect(raw.schemaVersion).toBe(SCHEMA_VERSION);
  });
});

describe('Fehlerhafte Projektdateien', () => {
  const expectError = (input: string | unknown, pattern: RegExp) => {
    let error: unknown;
    try {
      parseProject(input);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ProjectFormatError);
    expect((error as Error).message).toMatch(pattern);
  };

  it('meldet leere und abgeschnittene Dateien verständlich', () => {
    expectError('', /leer/);
    expectError(serializeProject(buildProject()).slice(0, 400), /beschädigt/);
    expectError('[1,2,3]', /gültigen Aufbau/);
  });

  it('erkennt ComfyUI-Workflows und weist sie mit Erklärung zurück', () => {
    expectError({ last_node_id: 12, nodes: [], links: [] }, /ComfyUI-Workflow/);
    expectError({ '3': { class_type: 'KSampler', inputs: {} } }, /ComfyUI-Workflow/);
  });

  it('weist fremde Dateien und neuere Formatversionen zurück', () => {
    expectError({ hallo: 'welt' }, /kein Previs-Studio-Projekt/);
    expectError({ format: PROJECT_FORMAT, schemaVersion: SCHEMA_VERSION + 1, nodes: {} }, /neueren Version/);
    expectError({ format: PROJECT_FORMAT, schemaVersion: 1 }, /unvollständig/);
  });

  it('nennt ungültige Elemente beim Namen', () => {
    const raw = JSON.parse(serializeProject(buildProject()));
    const id = Object.keys(raw.nodes)[0];
    raw.nodes[id].type = 'hologramm';
    raw.nodes[id].name = 'Kaputt';
    try {
      parseProject(raw);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ProjectFormatError);
      expect((e as ProjectFormatError).details.join(' ')).toMatch(/Kaputt.*hologramm/);
    }
  });

  it('ergänzt fehlende Einstellungen mit Standardwerten und meldet das', () => {
    const raw = JSON.parse(serializeProject(buildProject()));
    delete raw.timeline;
    delete raw.environment;
    delete raw.exportSettings;
    const { doc, warnings } = parseProject(raw);
    expect(doc.timeline.fps).toBe(24);
    expect(doc.environment.ground.mode).toBe('solid');
    expect(doc.exportSettings.passes.rgb).toBe(true);
    expect(warnings.join(' ')).toMatch(/Timeline/);
  });

  it('repariert hängende Verweise, statt Elemente zu verlieren', () => {
    const raw = JSON.parse(serializeProject(buildProject()));
    const orphan = raw.rootIds.pop();
    raw.tracks.kaputt = { nodeId: 'gibt_es_nicht', channel: 'position', keys: [{ id: 'k', time: 0, value: [0, 0, 0], interp: 'linear' }] };
    raw.activeCameraId = 'gibt_es_nicht';
    const { doc, warnings } = parseProject(raw);
    expect(doc.rootIds).toContain(orphan);
    expect(doc.tracks.kaputt).toBeUndefined();
    expect(doc.activeCameraId).toBeNull();
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('verwirft ungültige Zahlenwerte und begrenzt Einstellungen', () => {
    const raw = JSON.parse(serializeProject(buildProject()));
    const figureId = Object.keys(raw.nodes).find((id) => raw.nodes[id].type === 'figure')!;
    raw.nodes[figureId].transform.position = [1, 'zwei', null];
    raw.nodes[figureId].transform.scale = [0, 1, 1];
    raw.nodes[figureId].proportions.height = 99;
    raw.timeline.fps = -5;
    const { doc } = parseProject(raw);
    expect(doc.nodes[figureId].transform.position).toEqual([0, 0, 0]);
    expect(doc.nodes[figureId].transform.scale[0]).toBeGreaterThan(0);
    expect((doc.nodes[figureId] as FigureNode).proportions.height).toBe(3);
    expect(doc.timeline.fps).toBe(1);
  });
});

describe('Projektpaket (.previs)', () => {
  const files: Record<string, Uint8Array> = {
    [assetFileKey('asset_test000001', 'roboter.gltf')]: strToU8('{"asset":{"version":"2.0"}}'),
    [assetFileKey('asset_test000001', 'roboter.bin')]: new Uint8Array([1, 2, 3, 4]),
    [assetFileKey('asset_test000001', 'textures/haut farbe.png')]: new Uint8Array([137, 80, 78]),
  };
  const reader = async (assetId: string, path: string) => files[assetFileKey(assetId, path)] ?? null;

  it('enthält Szene und alle importierten Dateien und stellt sie bytegenau wieder her', async () => {
    const doc = buildProject();
    const { blob, missing } = await writePackage(doc, reader);
    expect(missing).toEqual([]);
    const result = readPackage(new Uint8Array(await blob.arrayBuffer()));
    expect(result.warnings).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.doc).toEqual(JSON.parse(JSON.stringify(doc)));
    expect(result.files.size).toBe(3);
    for (const [key, bytes] of Object.entries(files)) expect(Array.from(result.files.get(key)!)).toEqual(Array.from(bytes));
  });

  it('meldet fehlende Assetdateien beim Schreiben und beim Lesen', async () => {
    const doc = buildProject();
    const partial = async (assetId: string, path: string) => (path.endsWith('.bin') ? null : reader(assetId, path));
    const { blob, missing } = await writePackage(doc, partial);
    expect(missing).toEqual([assetFileKey('asset_test000001', 'roboter.bin')]);
    const result = readPackage(new Uint8Array(await blob.arrayBuffer()));
    expect(result.missing).toEqual([assetFileKey('asset_test000001', 'roboter.bin')]);
    expect(result.warnings.join(' ')).toMatch(/fehl/);
  });

  it('akzeptiert eine reine Projekt-JSON und weist auf fehlende Modelle hin', () => {
    const result = readPackage(strToU8(serializeProject(buildProject())));
    expect(Object.keys(result.doc.nodes).length).toBeGreaterThan(5);
    expect(result.warnings.join(' ')).toMatch(/Platzhalter/);
  });

  it('weist fremde ZIP-Archive und beschädigte Pakete verständlich zurück', async () => {
    const foreign = zipSync({ 'rgb/frame_000000.png': new Uint8Array([1]) });
    expect(() => readPackage(foreign)).toThrow(/project\.json/);
    const { blob } = await writePackage(buildProject(), reader);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(() => readPackage(bytes.slice(0, Math.floor(bytes.length / 2)))).toThrow(ProjectFormatError);
    expect(() => readPackage(new Uint8Array(0))).toThrow(/leer/);
    expect(() => readPackage(new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x81]))).toThrow(ProjectFormatError);
  });

  it('lässt keine Pfade aus dem Asset-Ordner ausbrechen', () => {
    const doc = createEmptyProject();
    const evil = zipSync({
      'project.json': strToU8(serializeProject(doc)),
      'assets/asset_x/../../etc/passwd': new Uint8Array([1]),
      'assets/asset_x/ok.bin': new Uint8Array([2]),
    });
    const result = readPackage(evil);
    for (const key of result.files.keys()) expect(key).not.toMatch(/\.\./);
    expect(result.files.has('asset_x/ok.bin')).toBe(true);
  });

  it('erzeugt sichere Dateinamen', () => {
    expect(packageFileName('Mein Projekt: Szene 1/2')).toBe('Mein Projekt_ Szene 1_2.previs');
    expect(packageFileName('   ')).toBe('Projekt.previs');
  });
});
