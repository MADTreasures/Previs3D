import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  DataTexture,
  DirectionalLight,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshPhongMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  PointLight,
  Texture,
  Vector3,
} from 'three';
import type { AssetRecord } from '../src/core/types';
import {
  FORMAT_LABELS,
  PENDING_FORMATS,
  REQUIRED_HUMANOID_SLOTS,
  SUPPORTED_EXTENSIONS,
  baseName,
  classifyRig,
  companionKey,
  dirName,
  extensionOf,
  isModelFile,
  listGltfDependencies,
  listObjLibraries,
  mimeOf,
  normalizeUri,
  readGlbJson,
  resolveCompanion,
  sniffFbx,
  stripExtension,
} from '../src/core/assets/analyze';
import { convertMaterials, normalizeAsciiFbx, stripCommonClipPrefix } from '../src/engine/assets/formats';
import { parseProject, serializeProject } from '../src/core/project/serialize';
import { assetFileKey, normalizeAssetPath, readPackage, writePackage } from '../src/core/project/package';
import { createEmptyProject, makeAssetInstance } from '../src/core/defaults';
import { insertNode } from '../src/core/document';
import { AssetManager } from '../src/engine/assets/manager';
import { describeEmbedded, replaceEmbeddedLightsAndCameras } from '../src/engine/assets/embedded';
import { IdbStorage, MemoryStorage } from '../src/storage/idb';

const here = dirname(fileURLToPath(import.meta.url));
const sampleFile = (name: string): Uint8Array<ArrayBuffer> => {
  const data = readFileSync(resolve(here, '..', 'beispiel-assets', name));
  const copy = new Uint8Array(new ArrayBuffer(data.length));
  copy.set(data);
  return copy;
};

interface GltfJson {
  asset?: { version?: string; copyright?: string };
  nodes?: { name?: string }[];
  skins?: { joints: number[] }[];
  animations?: { name?: string }[];
  images?: { uri?: string }[];
  buffers?: { uri?: string }[];
}

/** Knochennamen einer glTF-Struktur, wie sie der Loader liefert (Sonderzeichen entfernt). */
function boneNames(json: GltfJson): string[] {
  const joints = new Set<number>();
  for (const skin of json.skins ?? []) for (const j of skin.joints) joints.add(j);
  return (json.nodes ?? []).flatMap((node, index) => (joints.has(index) ? [(node.name ?? '').replace(/[[\].:/]/g, '')] : []));
}

// ---------------------------------------------------------------------------
// Dateien und Begleitdateien
// ---------------------------------------------------------------------------

describe('Dateinamen und Pfade beim Import', () => {
  it('erkennt Endungen unabhängig von Schreibweise und Anhängseln', () => {
    expect(extensionOf('Modell.GLB')).toBe('glb');
    expect(extensionOf('szene.gltf?v=3#x')).toBe('gltf');
    expect(extensionOf('ohne')).toBe('');
    expect(stripExtension('figur.final.glb')).toBe('figur.final');
    expect(stripExtension('.versteckt')).toBe('.versteckt');
    expect(baseName('ordner\\unter/textur.png')).toBe('textur.png');
    expect(dirName('ordner/unter/textur.png')).toBe('ordner/unter/');
    expect(dirName('textur.png')).toBe('');
    expect(mimeOf('a.GLB')).toBe('model/gltf-binary');
    expect(mimeOf('a.gltf')).toBe('model/gltf+json');
    expect(mimeOf('a.jpeg')).toBe('image/jpeg');
    expect(mimeOf('a.unbekannt')).toBe('application/octet-stream');
  });

  it('vereinheitlicht Verweise aus glTF-Dateien', () => {
    expect(normalizeUri('./textures/../textures/Haut%20Farbe.png?x=1')).toBe('textures/Haut Farbe.png');
    expect(normalizeUri('a\\b\\c.bin')).toBe('a/b/c.bin');
    expect(normalizeUri('../../etc/passwd')).toBe('etc/passwd');
    expect(normalizeUri('%E0%A4%A')).toBe('%E0%A4%A');
  });

  it('listet externe Dateien einer glTF-Struktur ohne eingebettete und entfernte Quellen', () => {
    const json = {
      buffers: [{ uri: 'modell.bin' }, { uri: 'data:application/octet-stream;base64,AAAA' }, {}],
      images: [{ uri: 'textures/farbe.png' }, { uri: 'textures/farbe.png' }, { uri: 'https://example.org/fern.png' }, { bufferView: 0 }],
    };
    expect(listGltfDependencies(json)).toEqual(['modell.bin', 'textures/farbe.png']);
    expect(listGltfDependencies(null)).toEqual([]);
    expect(listGltfDependencies({ buffers: 'kaputt' })).toEqual([]);
  });

  it('ordnet Begleitdateien über den Pfad und ersatzweise über den Dateinamen zu', () => {
    const files = [
      { name: 'modell.bin', path: 'robot/modell.bin' },
      { name: 'Farbe.PNG', path: 'robot/textures/Farbe.PNG' },
      { name: 'farbe.png', path: 'anderes/farbe.png' },
    ];
    expect(resolveCompanion('modell.bin', 'robot/robot.gltf', files)).toBe(files[0]);
    // exakter relativer Pfad hat Vorrang vor dem gleichnamigen Treffer in einem anderen Ordner
    expect(resolveCompanion('textures/farbe.png', 'robot/robot.gltf', files)).toBe(files[1]);
    // flache Mehrfachauswahl ohne Ordnerstruktur
    const flat = [{ name: 'farbe.png', path: 'farbe.png' }];
    expect(resolveCompanion('textures/farbe.png', 'robot.gltf', flat)).toBe(flat[0]);
    expect(resolveCompanion('fehlt.bin', 'robot.gltf', flat)).toBeNull();
  });

  it('nennt verbreitete, noch nicht unterstützte Formate beim Namen', () => {
    expect(PENDING_FORMATS.dae).toBe('Collada (DAE)');
    expect(PENDING_FORMATS.vrm).toBe('VRM');
    expect(PENDING_FORMATS.glb).toBeUndefined();
    // FBX und OBJ werden importiert und stehen deshalb nicht mehr auf der Liste
    expect(PENDING_FORMATS.fbx).toBeUndefined();
    expect(PENDING_FORMATS.obj).toBeUndefined();
  });

  it('erkennt Modelldateien der vier unterstützten Formate', () => {
    expect([...SUPPORTED_EXTENSIONS]).toEqual(['glb', 'gltf', 'fbx', 'obj']);
    expect(isModelFile('Figur.FBX')).toBe(true);
    expect(isModelFile('kiste.obj')).toBe(true);
    expect(isModelFile('szene.gltf')).toBe(true);
    expect(isModelFile('kiste.mtl')).toBe(false);
    expect(isModelFile('farbe.png')).toBe(false);
    expect(isModelFile('modell.dae')).toBe(false);
    expect(FORMAT_LABELS.fbx).toBe('FBX');
    expect(FORMAT_LABELS.gltf).toBe('glTF');
    expect(mimeOf('kiste.obj')).toBe('model/obj');
    expect(mimeOf('kiste.mtl')).toBe('model/mtl');
    expect(mimeOf('haut.tga')).toBe('image/x-tga');
  });
});

describe('Begleitdateien von FBX und OBJ', () => {
  it('liest die Materialdateien einer OBJ-Datei, auch mit Leerzeichen im Namen', () => {
    const text = ['# Kommentar', 'mtllib kiste.mtl', 'o Kiste', 'v 0 0 0', '  mtllib  Meine Materialien.mtl  ', 'MTLLIB kiste.mtl', 'usemtl Holz', 'mtllibrary nein.mtl'].join('\r\n');
    expect(listObjLibraries(text)).toEqual(['kiste.mtl', 'Meine Materialien.mtl']);
    expect(listObjLibraries('v 0 0 0\nf 1 1 1\n')).toEqual([]);
  });

  it('behält von fremden Verzeichnispfaden nur den Dateinamen, saubere relative Pfade bleiben', () => {
    expect(companionKey('C:\\Users\\anna\\Projekte\\Figur\\haut.png')).toBe('haut.png');
    expect(companionKey('D:/Assets/tex/Haut farbig.tga')).toBe('Haut farbig.tga');
    expect(companionKey('/home/anna/tex/haut.png')).toBe('haut.png');
    expect(companionKey('..\\..\\tex\\haut.png')).toBe('haut.png');
    expect(companionKey('../tex/haut.png')).toBe('haut.png');
    expect(companionKey('file:///C:/tex/haut.png')).toBe('haut.png');
    expect(companionKey('textures\\haut.png')).toBe('textures/haut.png');
    expect(companionKey('kiste.fbm/kiste_farbe.png')).toBe('kiste.fbm/kiste_farbe.png');
    expect(companionKey('./haut.png')).toBe('haut.png');
    expect(companionKey('  haut.png ')).toBe('haut.png');
    expect(companionKey('')).toBe('');
  });

  it('erkennt binäre und textuelle FBX-Dateien am Inhalt', () => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    expect(sniffFbx(bytes('Kaydara FBX Binary  \0\x1a\0'))).toBe('binary');
    expect(sniffFbx(bytes('; FBX 7.4.0 project file\nFBXHeaderExtension:  {\n'))).toBe('ascii');
    expect(sniffFbx(bytes('FBXHeaderExtension:  {\n\tFBXVersion: 7400\n}'))).toBe('ascii');
    expect(sniffFbx(bytes('Das ist kein Modell.'))).toBeNull();
    expect(sniffFbx(bytes('glTF\x02\0\0\0'))).toBeNull();
    expect(sniffFbx(new Uint8Array(0))).toBeNull();
    expect(sniffFbx(sampleFile('blockfigur.fbx'))).toBe('binary');
    expect(sniffFbx(sampleFile('blockfigur.glb'))).toBeNull();
  });

  it('kürzt Clipnamen aus Blender um den gemeinsamen Objektnamen', () => {
    expect(stripCommonClipPrefix(['Armature|Winken', 'Armature|Kniebeuge'])).toEqual(['Winken', 'Kniebeuge']);
    expect(stripCommonClipPrefix(['Fahnen_Rig|Wehen'])).toEqual(['Wehen']);
    // unterschiedliche Vorsätze, kein Vorsatz oder leerer Rest: Namen bleiben
    expect(stripCommonClipPrefix(['Armature|Gehen', 'Kamera|Fahrt'])).toEqual(['Armature|Gehen', 'Kamera|Fahrt']);
    expect(stripCommonClipPrefix(['mixamo.com', 'Take 001'])).toEqual(['mixamo.com', 'Take 001']);
    expect(stripCommonClipPrefix(['Armature|'])).toEqual(['Armature|']);
    expect(stripCommonClipPrefix([])).toEqual([]);
  });

  it('bringt Zahlenlisten in FBX-Textdateien in die Schreibweise ohne Leerzeichen', () => {
    const zeilen = [
      '\tP: "Lcl Translation", "Lcl Translation", "", "A", 0, 0.625, 0',
      '\t\tP: "DiffuseColor", "Color", "", "A", 0.8, 0.25, 1',
      '\tP: "UnitScaleFactor", "double", "Number", "", 1',
      '\tP: "DefaultCamera", "KString", "", "", "Producer Perspective"',
      '\tP: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1',
      '\tModel: 1000008, "Model::Deckel, links", "Mesh" {',
      '\t\ta: 0.33, -0.025, 0.33',
    ];
    const erwartet = [
      '\tP: "Lcl Translation", "Lcl Translation", "", "A",0,0.625,0',
      '\t\tP: "DiffuseColor", "Color", "", "A",0.8,0.25,1',
      '\tP: "UnitScaleFactor", "double", "Number", "",1',
      // Texte, bereits passende Zeilen und alles außerhalb von Eigenschaften bleiben unverändert
      '\tP: "DefaultCamera", "KString", "", "", "Producer Perspective"',
      '\tP: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1',
      '\tModel: 1000008, "Model::Deckel, links", "Mesh" {',
      '\t\ta: 0.33, -0.025, 0.33',
    ];
    expect(normalizeAsciiFbx(zeilen.join('\n'))).toBe(erwartet.join('\n'));
    // Windows-Zeilenenden bleiben erhalten
    expect(normalizeAsciiFbx(zeilen.join('\r\n') + '\r\n')).toBe(erwartet.join('\r\n') + '\r\n');
  });

  it('wandelt Glanz-Materialien in PBR-Materialien um und löst Texturen ohne Bilddaten', () => {
    const bild = new DataTexture(new Uint8Array([200, 120, 40, 255]), 1, 1);
    const holz = new MeshPhongMaterial({ name: 'Holz', color: 0x4d4d4d, shininess: 25, map: bild });
    const lack = new MeshPhongMaterial({ name: 'Lack', color: 0xcc2211, shininess: 100, map: new Texture(), normalMap: new Texture() });
    const matt = new MeshLambertMaterial({ name: 'Matt', color: 0x336699 });
    const szene = new Group();
    const flaeche = new BoxGeometry(1, 1, 1);
    szene.add(new Mesh(flaeche, holz), new Mesh(flaeche, [lack, matt]), new Mesh(flaeche, holz));

    const ohneBild = convertMaterials(szene, 100, (name) => (name === 'Matt' ? { roughness: 0.3, metalness: 0.8 } : undefined));

    expect(ohneBild).toBe(2); // Farb- und Normalentextur von „Lack“ tragen keine Bilddaten
    const [a, b, c] = szene.children as Mesh[];
    const holzNeu = a.material as MeshStandardMaterial;
    expect(holzNeu.isMeshStandardMaterial).toBe(true);
    expect(c.material).toBe(holzNeu); // dasselbe Material bleibt dasselbe
    expect(holzNeu.name).toBe('Holz');
    expect(holzNeu.map).toBe(bild);
    expect(holzNeu.color.getHex()).toBe(0xffffff); // die Textur ersetzt die Grundfarbe
    expect(holzNeu.roughness).toBeCloseTo(0.5, 6); // 1 − √(25 / 100)
    expect(holzNeu.metalness).toBe(0);
    const [lackNeu, mattNeu] = b.material as MeshStandardMaterial[];
    expect(lackNeu.map).toBeNull();
    expect(lackNeu.normalMap).toBeNull();
    expect(lackNeu.color.getHex()).toBe(0xcc2211); // ohne brauchbare Textur bleibt die Grundfarbe
    expect(lackNeu.roughness).toBeCloseTo(0.04, 6); // spiegelglatt, auf den kleinsten Wert begrenzt
    expect(mattNeu.color.getHex()).toBe(0x336699);
    expect(mattNeu.roughness).toBeCloseTo(0.3, 6);
    expect(mattNeu.metalness).toBeCloseTo(0.8, 6);
  });

  it('speichert das Format FBX und OBJ im Projekt und leitet es bei fehlender Angabe aus dem Dateinamen ab', () => {
    const doc = createEmptyProject();
    const record = (id: string, format: AssetRecord['format'], rootFile: string): AssetRecord => ({
      id,
      name: id,
      format,
      rootFile,
      files: [{ path: rootFile, size: 10, mime: mimeOf(rootFile) }],
      importScale: 0.01,
      importRotation: [0, 0, 0],
      rigClass: 'none',
      humanoidMap: {},
      boneNames: [],
      clips: [],
      stats: { meshes: 1, triangles: 12, materials: 1, textures: 0, bones: 0 },
      size: [1, 1, 1],
      thumbnail: null,
      importedAt: '2026-01-01T00:00:00.000Z',
    });
    doc.assets.a = record('a', 'fbx', 'Figur.fbx');
    doc.assets.b = record('b', 'obj', 'kiste.obj');
    const zurueck = parseProject(serializeProject(doc)).doc;
    expect(zurueck.assets.a.format).toBe('fbx');
    expect(zurueck.assets.b.format).toBe('obj');
    // Unbekannte Formatangabe: aus der Endung der Hauptdatei
    const roh = JSON.parse(serializeProject(doc));
    roh.assets.a.format = 'unbekannt';
    delete roh.assets.b.format;
    const repariert = parseProject(JSON.stringify(roh)).doc;
    expect(repariert.assets.a.format).toBe('fbx');
    expect(repariert.assets.b.format).toBe('obj');
  });
});

describe('GLB-Kopfdaten', () => {
  it('liest den JSON-Teil der mitgelieferten Beispielmodelle', () => {
    const json = readGlbJson(sampleFile('blockfigur.glb')) as GltfJson;
    expect(json.asset?.version).toBe('2.0');
    expect(json.animations?.map((a) => a.name)).toEqual(['Winken', 'Kniebeuge']);
    expect(json.asset?.copyright).toMatch(/CC0/);
  });

  it('weist fremde, abgeschnittene und veraltete Dateien verständlich zurück', () => {
    expect(() => readGlbJson(new TextEncoder().encode('Kaydara FBX Binary  \u0000 und noch etwas mehr'))).toThrow(/GLB-Kennung/);
    expect(() => readGlbJson(new Uint8Array(4))).toThrow(/GLB-Kennung/);
    const good = sampleFile('fahne.glb');
    expect(() => readGlbJson(good.slice(0, 200))).toThrow(/JSON-Abschnitt/);
    const old = good.slice();
    new DataView(old.buffer).setUint32(4, 1, true);
    expect(() => readGlbJson(old)).toThrow(/GLB-Version 1/);
  });
});

// ---------------------------------------------------------------------------
// Skelett-Einordnung
// ---------------------------------------------------------------------------

describe('Einordnung von Skeletten', () => {
  const mixamo = [
    'mixamorig:Hips',
    'mixamorig:Spine',
    'mixamorig:Spine1',
    'mixamorig:Spine2',
    'mixamorig:Neck',
    'mixamorig:Head',
    'mixamorig:LeftShoulder',
    'mixamorig:LeftArm',
    'mixamorig:LeftForeArm',
    'mixamorig:LeftHand',
    'mixamorig:RightShoulder',
    'mixamorig:RightArm',
    'mixamorig:RightForeArm',
    'mixamorig:RightHand',
    'mixamorig:LeftUpLeg',
    'mixamorig:LeftLeg',
    'mixamorig:LeftFoot',
    'mixamorig:RightUpLeg',
    'mixamorig:RightLeg',
    'mixamorig:RightFoot',
  ];

  it('erkennt Mixamo-Rigs vollständig (mit und ohne Doppelpunkt im Namen)', () => {
    for (const names of [mixamo, mixamo.map((n) => n.replace(':', ''))]) {
      const rig = classifyRig(names);
      expect(rig.rigClass).toBe('humanoid');
      expect(rig.missing).toEqual([]);
      expect(rig.humanoidMap.hips).toBe(names[0]);
      expect(rig.humanoidMap.spine).toBe(names[1]);
      expect(rig.humanoidMap.chest).toBe(names[3]);
      expect(rig.humanoidMap.upperarm_l).toBe(names[7]);
      expect(rig.humanoidMap.forearm_r).toBe(names[12]);
      expect(rig.humanoidMap.thigh_l).toBe(names[14]);
      // „LeftLeg“ ist bei Mixamo der Unterschenkel, „LeftUpLeg“ der Oberschenkel
      expect(rig.humanoidMap.shin_l).toBe(names[15]);
      expect(rig.humanoidMap.foot_r).toBe(names[19]);
    }
  });

  it('erkennt gängige Benennungen anderer Programme', () => {
    const unity = ['Hips', 'Spine', 'Chest', 'UpperChest', 'Neck', 'Head', 'LeftUpperArm', 'LeftLowerArm', 'LeftHand', 'RightUpperArm', 'RightLowerArm', 'RightHand', 'LeftUpperLeg', 'LeftLowerLeg', 'LeftFoot', 'RightUpperLeg', 'RightLowerLeg', 'RightFoot'];
    const blender = ['pelvis', 'spine', 'spine.001', 'chest', 'neck', 'head', 'upper_arm.L', 'forearm.L', 'hand.L', 'upper_arm.R', 'forearm.R', 'hand.R', 'thigh.L', 'shin.L', 'foot.L', 'thigh.R', 'shin.R', 'foot.R'];
    const prefixed = ['Armature|Bip01_Pelvis', 'Bip01_Spine', 'Bip01_Neck', 'Bip01_Head', 'Bip01_L_UpperArm', 'Bip01_L_Forearm', 'Bip01_L_Hand', 'Bip01_R_UpperArm', 'Bip01_R_Forearm', 'Bip01_R_Hand', 'Bip01_L_Thigh', 'Bip01_L_Calf', 'Bip01_L_Foot', 'Bip01_R_Thigh', 'Bip01_R_Calf', 'Bip01_R_Foot'];
    for (const names of [unity, blender, prefixed]) {
      const rig = classifyRig(names);
      expect(rig.missing, names[0]).toEqual([]);
      expect(rig.rigClass).toBe('humanoid');
    }
    expect(classifyRig(unity).humanoidMap.chest).toBe('UpperChest');
    expect(classifyRig(blender).humanoidMap.upperarm_l).toBe('upper_arm.L');
    expect(classifyRig(prefixed).humanoidMap.shin_r).toBe('Bip01_R_Calf');
  });

  it('verwechselt die Körperseiten nicht', () => {
    const rig = classifyRig(mixamo);
    for (const [slot, name] of Object.entries(rig.humanoidMap)) {
      if (slot.endsWith('_l')) expect(name).toMatch(/Left/);
      if (slot.endsWith('_r')) expect(name).toMatch(/Right/);
    }
  });

  it('stuft unvollständige und fremde Skelette als „nicht zugeordnet“ ein und nennt, was fehlt', () => {
    const noLegs = mixamo.filter((n) => !/Leg|Foot/.test(n));
    const partial = classifyRig(noLegs);
    expect(partial.rigClass).toBe('unmapped');
    expect(partial.missing).toEqual(expect.arrayContaining(['thigh_l', 'shin_l', 'foot_l', 'thigh_r', 'shin_r', 'foot_r']));
    expect(partial.humanoidMap.hips).toBe('mixamorig:Hips');

    const flag = classifyRig(['Mast', 'Tuch_1', 'Tuch_2', 'Tuch_3', 'Tuch_4']);
    expect(flag.rigClass).toBe('unmapped');
    expect(flag.humanoidMap).toEqual({});
    expect(flag.missing).toEqual(REQUIRED_HUMANOID_SLOTS);
  });

  it('meldet Modelle ohne Knochen als „ohne Skelett“', () => {
    expect(classifyRig([])).toEqual({ rigClass: 'none', humanoidMap: {}, missing: [] });
  });

  it('ordnet die drei mitgelieferten Beispielmodelle wie dokumentiert ein', () => {
    const figure = readGlbJson(sampleFile('blockfigur.glb')) as GltfJson;
    expect(classifyRig(boneNames(figure)).rigClass).toBe('humanoid');
    const flag = readGlbJson(sampleFile('fahne.glb')) as GltfJson;
    expect(boneNames(flag).length).toBeGreaterThan(0);
    expect(classifyRig(boneNames(flag)).rigClass).toBe('unmapped');
    const crate = JSON.parse(new TextDecoder().decode(sampleFile('kiste/kiste.gltf'))) as GltfJson;
    expect(classifyRig(boneNames(crate)).rigClass).toBe('none');
    expect(listGltfDependencies(crate)).toEqual(['kiste.bin', 'kiste_farbe.png']);
    // die Begleitdateien liegen tatsächlich bei
    for (const file of listGltfDependencies(crate)) expect(sampleFile(`kiste/${file}`).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Lokaler Speicher und Projektpaket
// ---------------------------------------------------------------------------

function crateRecord(): AssetRecord {
  return {
    id: 'asset_kiste00001',
    name: 'kiste',
    format: 'gltf',
    rootFile: 'kiste.gltf',
    files: [
      { path: 'kiste.gltf', size: 0, mime: 'model/gltf+json' },
      { path: 'kiste.bin', size: 0, mime: 'application/octet-stream' },
      { path: 'kiste_farbe.png', size: 0, mime: 'image/png' },
    ],
    importScale: 1,
    importRotation: [0, 0, 0],
    rigClass: 'none',
    humanoidMap: {},
    boneNames: [],
    clips: [],
    stats: { meshes: 2, triangles: 24, materials: 1, textures: 1, bones: 0 },
    size: [0.6, 0.6, 0.6],
    thumbnail: null,
    importedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('Lokaler Speicher für Asset-Dateien', () => {
  for (const [label, create] of [
    ['IndexedDB', () => new IdbStorage()],
    ['Arbeitsspeicher (Ersatz)', () => new MemoryStorage()],
  ] as const) {
    it(`${label}: speichert Binärdaten je Asset und Pfad und löscht sie assetweise`, async () => {
      const store = create();
      const a = new Uint8Array([1, 2, 3, 250]);
      const b = new Uint8Array([9, 9]);
      await store.put('asset_a', 'modell.glb', new Blob([a]));
      await store.put('asset_a', 'textures/farbe.png', new Blob([b]));
      await store.put('asset_b', 'modell.glb', new Blob([b]));
      expect(Array.from(new Uint8Array(await (await store.get('asset_a', 'modell.glb'))!.arrayBuffer()))).toEqual([1, 2, 3, 250]);
      expect((await store.get('asset_a', 'textures/farbe.png'))!.size).toBe(2);
      expect(await store.get('asset_a', 'fehlt.bin')).toBeNull();
      expect((await store.listAssetIds()).sort()).toEqual(['asset_a', 'asset_b']);
      await store.deleteAsset('asset_a');
      expect(await store.get('asset_a', 'modell.glb')).toBeNull();
      expect(await store.get('asset_a', 'textures/farbe.png')).toBeNull();
      expect((await store.get('asset_b', 'modell.glb'))!.size).toBe(2);
      expect(await store.listAssetIds()).toEqual(['asset_b']);
      await store.deleteAsset('asset_b');
    });

    it(`${label}: hält den automatisch gesicherten Projektstand`, async () => {
      const store = create();
      expect(await store.getValue('autosave:project')).toBeNull();
      await store.set('autosave:project', { text: '{"a":1}', at: 5 });
      expect(await store.getValue('autosave:project')).toEqual({ text: '{"a":1}', at: 5 });
      await store.delete('autosave:project');
      expect(await store.getValue('autosave:project')).toBeNull();
    });
  }
});

describe('Projektpaket mit importierten Modellen', () => {
  it('übernimmt beim Öffnen alle Dateien eines Pakets wieder in den lokalen Speicher', async () => {
    // Ausgangslage: Projekt mit einem glTF-Modell samt Begleitdateien im Speicher
    const source = new MemoryStorage();
    const record = crateRecord();
    const original: Record<string, Uint8Array<ArrayBuffer>> = {};
    for (const ref of record.files) {
      original[ref.path] = sampleFile(`kiste/${ref.path}`);
      ref.size = original[ref.path].length;
      await source.put(record.id, ref.path, new Blob([original[ref.path]]));
    }
    const doc = createEmptyProject('Mit Modell');
    doc.assets[record.id] = record;
    insertNode(doc, makeAssetInstance(record));
    const saving = new AssetManager(source, null as never);
    const { blob, missing } = await writePackage(doc, (assetId, path) => saving.readFile(assetId, path));
    expect(missing).toEqual([]);

    // Öffnen in einem frischen Profil: leerer Speicher
    const fresh = new MemoryStorage();
    const opening = new AssetManager(fresh, null as never);
    const opened = readPackage(new Uint8Array(await blob.arrayBuffer()));
    expect(opened.missing).toEqual([]);
    expect([...opened.files.keys()].sort()).toEqual(record.files.map((f) => assetFileKey(record.id, normalizeAssetPath(f.path))).sort());
    await opening.adoptFiles(opened.doc.assets, opened.files);

    for (const ref of record.files) {
      const restored = await opening.readFile(record.id, ref.path);
      expect(restored, ref.path).not.toBeNull();
      expect(Array.from(restored!)).toEqual(Array.from(original[ref.path]));
      expect((await fresh.get(record.id, ref.path))!.type).toBe(ref.mime);
    }
    expect(await fresh.listAssetIds()).toEqual([record.id]);
  });

  it('behält Unterordner und Leerzeichen in Dateipfaden', async () => {
    const store = new MemoryStorage();
    const record = crateRecord();
    record.files = [
      { path: 'kiste.gltf', size: 2, mime: 'model/gltf+json' },
      { path: 'textures/haut farbe.png', size: 3, mime: 'image/png' },
    ];
    await store.put(record.id, 'kiste.gltf', new Blob([new Uint8Array([1, 2])]));
    await store.put(record.id, 'textures/haut farbe.png', new Blob([new Uint8Array([3, 4, 5])]));
    const doc = createEmptyProject();
    doc.assets[record.id] = record;
    const manager = new AssetManager(store, null as never);
    const { blob } = await writePackage(doc, (assetId, path) => manager.readFile(assetId, path));
    const opened = readPackage(new Uint8Array(await blob.arrayBuffer()));
    const fresh = new MemoryStorage();
    await new AssetManager(fresh, null as never).adoptFiles(opened.doc.assets, opened.files);
    expect(Array.from(new Uint8Array(await (await fresh.get(record.id, 'textures/haut farbe.png'))!.arrayBuffer()))).toEqual([3, 4, 5]);
  });
});

describe('Lichter und Kameras aus Modelldateien', () => {
  /** Aufbau wie nach dem Einlesen einer glTF-Datei: Lichter und Kameras sind selbst Knoten der Hierarchie. */
  function fileScene() {
    const scene = new Group();
    const lamp = new PointLight(0xff0000, 400);
    lamp.name = 'Lampe';
    lamp.position.set(1, 2, 3);
    lamp.rotation.set(0.2, 0.4, 0);
    lamp.scale.setScalar(2);
    lamp.userData = { herkunft: 'Datei' };
    const shade = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    shade.name = 'Schirm';
    shade.position.set(0, -0.5, 0);
    lamp.add(shade);
    const sun = new DirectionalLight(0x00ff00, 6);
    sun.name = 'Sonne';
    sun.target.position.set(0, 0, -1);
    sun.add(sun.target);
    const camera = new PerspectiveCamera(40, 1.5, 0.1, 100);
    camera.name = 'Kamera';
    camera.position.set(0, 1, 3);
    const first = new Object3D();
    first.name = 'Erster';
    const last = new Object3D();
    last.name = 'Letzter';
    scene.add(first, lamp, sun, camera, last);
    scene.updateMatrixWorld(true);
    return { scene, shade };
  }

  it('ersetzt sie durch leere Knoten und lässt Namen, Lage, Reihenfolge und Kinder unverändert', () => {
    const { scene, shade } = fileScene();
    const before = shade.getWorldPosition(new Vector3());

    expect(replaceEmbeddedLightsAndCameras(scene)).toEqual({ lights: 2, cameras: 1 });

    const kinds: string[] = [];
    scene.traverse((o) => {
      const flags = o as Object3D & { isLight?: boolean; isCamera?: boolean };
      if (flags.isLight) kinds.push('Licht');
      if (flags.isCamera) kinds.push('Kamera');
    });
    expect(kinds).toEqual([]);
    expect(scene.children.map((c) => c.name)).toEqual(['Erster', 'Lampe', 'Sonne', 'Kamera', 'Letzter']);
    expect(scene.children.every((c) => c.parent === scene)).toBe(true);

    const lamp = scene.getObjectByName('Lampe')!;
    expect(lamp.type).toBe('Object3D');
    expect(lamp.position.toArray()).toEqual([1, 2, 3]);
    expect(lamp.scale.toArray()).toEqual([2, 2, 2]);
    expect(lamp.userData).toEqual({ herkunft: 'Datei' });
    expect(shade.parent).toBe(lamp);
    scene.updateMatrixWorld(true);
    expect(shade.getWorldPosition(new Vector3()).distanceTo(before)).toBeLessThan(1e-9);
    // Der Zielpunkt eines Richtlichts gehört zum Licht und entfällt mit ihm.
    expect(scene.getObjectByName('Sonne')!.children).toHaveLength(0);
  });

  it('lässt Modelle ohne Lichter und Kameras unangetastet', () => {
    const scene = new Group();
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    scene.add(mesh);
    expect(replaceEmbeddedLightsAndCameras(scene)).toEqual({ lights: 0, cameras: 0 });
    expect(scene.children).toEqual([mesh]);
  });

  it('nennt im Importbericht, was nicht übernommen wurde', () => {
    expect(describeEmbedded({ lights: 0, cameras: 0 })).toBeNull();
    expect(describeEmbedded({ lights: 1, cameras: 0 })).toBe('Die Datei enthält eine Lichtquelle. Sie wird nicht übernommen: Licht und Kameras werden in der Szene angelegt.');
    expect(describeEmbedded({ lights: 0, cameras: 2 })).toContain('enthält 2 Kameras. Sie werden nicht übernommen');
    expect(describeEmbedded({ lights: 2, cameras: 1 })).toContain('enthält 2 Lichtquellen und eine Kamera. Sie werden nicht übernommen');
  });
});
