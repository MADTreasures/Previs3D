// Erzeugt die mitgelieferten Beispielmodelle in `beispiel-assets/` vollständig aus Programmcode:
//
//   blockfigur.glb          Figur mit Skelett (Knochennamen nach Mixamo-Schema), eingebetteter
//                           Textur und zwei Animationsclips ("Winken", "Kniebeuge")
//   fahne.glb               Fahne mit eigenem, nicht menschlichem Skelett und Clip "Wehen"
//   kiste/kiste.gltf        Kiste ohne Skelett; Geometrie (.bin) und Textur (.png) als Begleitdateien
//
// Aufruf:  node scripts/make-test-assets.mjs
//
// Es werden keine fremden Daten verwendet; die Dateien sind eigene Erzeugnisse dieses Projekts.

import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'beispiel-assets');

// ---------------------------------------------------------------------------
// PNG (8 Bit RGBA)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * stride + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // Bittiefe
  header[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

/** Zeichenfläche mit einfachen Füllfunktionen. */
function canvas(width, height) {
  const data = new Uint8Array(width * height * 4);
  const set = (x, y, [r, g, b]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };
  return {
    width,
    height,
    data,
    set,
    rect(x0, y0, w, h, color) {
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) set(x, y, color);
    },
    png: () => encodePng(width, height, data),
  };
}

const shade = (color, f) => color.map((v) => Math.max(0, Math.min(255, Math.round(v * f))));

// ---------------------------------------------------------------------------
// Mathematik
// ---------------------------------------------------------------------------

const DEG = Math.PI / 180;

/** Quaternion [x, y, z, w] aus Achse und Winkel in Grad. */
function axisAngle(axis, degrees) {
  const half = (degrees * DEG) / 2;
  const s = Math.sin(half);
  const length = Math.hypot(...axis);
  return [(axis[0] / length) * s, (axis[1] / length) * s, (axis[2] / length) * s, Math.cos(half)];
}

const X = [1, 0, 0];
const Y = [0, 1, 0];
const Z = [0, 0, 1];

// ---------------------------------------------------------------------------
// glTF-Aufbau
// ---------------------------------------------------------------------------

const FLOAT = 5126;
const UBYTE = 5121;
const USHORT = 5123;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

class GltfBuilder {
  constructor(name) {
    this.json = {
      asset: { version: '2.0', generator: 'Previs Studio (scripts/make-test-assets.mjs)', copyright: 'Eigenes Beispielmodell von Previs Studio, frei verwendbar (CC0 1.0)' },
      scene: 0,
      scenes: [{ name, nodes: [] }],
      nodes: [],
      meshes: [],
      materials: [],
      accessors: [],
      bufferViews: [],
      buffers: [],
    };
    this.chunks = [];
    this.length = 0;
  }

  view(typed, target) {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) {
      this.chunks.push(Buffer.alloc(pad));
      this.length += pad;
    }
    const view = { buffer: 0, byteOffset: this.length, byteLength: bytes.length };
    if (target) view.target = target;
    this.chunks.push(bytes);
    this.length += bytes.length;
    this.json.bufferViews.push(view);
    return this.json.bufferViews.length - 1;
  }

  accessor(typed, type, { target, minMax = false } = {}) {
    const componentType = typed instanceof Float32Array ? FLOAT : typed instanceof Uint16Array ? USHORT : UBYTE;
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    const accessor = { bufferView: this.view(typed, target), componentType, count: typed.length / size, type };
    if (minMax) {
      const min = new Array(size).fill(Infinity);
      const max = new Array(size).fill(-Infinity);
      for (let i = 0; i < typed.length; i++) {
        min[i % size] = Math.min(min[i % size], typed[i]);
        max[i % size] = Math.max(max[i % size], typed[i]);
      }
      // Als Float32 gerundete Grenzen, damit sie exakt zu den gespeicherten Werten passen.
      accessor.min = min.map((v) => Math.fround(v));
      accessor.max = max.map((v) => Math.fround(v));
    }
    this.json.accessors.push(accessor);
    return this.json.accessors.length - 1;
  }

  node(node, parent = null) {
    this.json.nodes.push(node);
    const index = this.json.nodes.length - 1;
    if (parent === null) this.json.scenes[0].nodes.push(index);
    else (this.json.nodes[parent].children ??= []).push(index);
    return index;
  }

  material(material) {
    this.json.materials.push(material);
    return this.json.materials.length - 1;
  }

  /** Textur aus PNG-Daten; `uri` = null bettet das Bild in den Binärteil ein. */
  texture(png, uri = null, nearest = false) {
    this.json.images ??= [];
    this.json.textures ??= [];
    this.json.samplers ??= [];
    this.json.images.push(uri ? { uri, name: uri } : { bufferView: this.view(png), mimeType: 'image/png' });
    this.json.samplers.push({ magFilter: nearest ? 9728 : 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 });
    this.json.textures.push({ source: this.json.images.length - 1, sampler: this.json.samplers.length - 1 });
    return this.json.textures.length - 1;
  }

  binary() {
    return Buffer.concat(this.chunks);
  }

  /** Eine einzige .glb-Datei mit eingebettetem Binärteil. */
  toGlb() {
    const bin = this.binary();
    const binPad = (4 - (bin.length % 4)) % 4;
    this.json.buffers = [{ byteLength: bin.length }];
    let json = Buffer.from(JSON.stringify(this.json), 'utf8');
    const jsonPad = (4 - (json.length % 4)) % 4;
    if (jsonPad) json = Buffer.concat([json, Buffer.alloc(jsonPad, 0x20)]);
    const total = 12 + 8 + json.length + 8 + bin.length + binPad;
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546c67, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(total, 8);
    const jsonHead = Buffer.alloc(8);
    jsonHead.writeUInt32LE(json.length, 0);
    jsonHead.writeUInt32LE(0x4e4f534a, 4);
    const binHead = Buffer.alloc(8);
    binHead.writeUInt32LE(bin.length + binPad, 0);
    binHead.writeUInt32LE(0x004e4942, 4);
    return Buffer.concat([header, jsonHead, json, binHead, bin, Buffer.alloc(binPad)]);
  }

  /** .gltf-Datei (JSON) mit Verweis auf eine externe .bin-Datei. */
  toGltf(binUri) {
    const bin = this.binary();
    this.json.buffers = [{ byteLength: bin.length, uri: binUri }];
    return { json: Buffer.from(JSON.stringify(this.json, null, 2), 'utf8'), bin };
  }
}

/** Sammelt Dreiecke mit Normalen, Texturkoordinaten und optionaler Skelettbindung. */
class MeshData {
  constructor(skinned) {
    this.skinned = skinned;
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.joints = [];
    this.weights = [];
    this.indices = [];
  }

  vertex(position, normal, uv, influences = [[0, 1]]) {
    this.positions.push(...position);
    this.normals.push(...normal);
    this.uvs.push(...uv);
    if (this.skinned) {
      const j = [0, 0, 0, 0];
      const w = [0, 0, 0, 0];
      influences.slice(0, 4).forEach(([joint, weight], i) => {
        j[i] = joint;
        w[i] = weight;
      });
      this.joints.push(...j);
      this.weights.push(...w);
    }
    return this.positions.length / 3 - 1;
  }

  /**
   * Quader um `center`. `tile` = [Spalte, Zeile] im Texturatlas mit `atlas` Kacheln je Seite;
   * jede Fläche zeigt die ganze Kachel.
   */
  box(center, size, joint, tile, atlas = 4) {
    const [cx, cy, cz] = center;
    const [hx, hy, hz] = size.map((v) => v / 2);
    const inset = 0.5 / 64;
    const u0 = tile[0] / atlas + inset;
    const u1 = (tile[0] + 1) / atlas - inset;
    const v0 = tile[1] / atlas + inset;
    const v1 = (tile[1] + 1) / atlas - inset;
    // Je Fläche: Normale und zwei Tangenten (rechts, oben), so dass rechts × oben = Normale.
    const faces = [
      [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
      [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
      [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
      [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
      [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
      [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
    ];
    for (const [n, r, u] of faces) {
      const corner = (sr, su) => [
        cx + (n[0] + r[0] * sr + u[0] * su) * hx,
        cy + (n[1] + r[1] * sr + u[1] * su) * hy,
        cz + (n[2] + r[2] * sr + u[2] * su) * hz,
      ];
      const a = this.vertex(corner(-1, -1), n, [u0, v1], [[joint, 1]]);
      const b = this.vertex(corner(1, -1), n, [u1, v1], [[joint, 1]]);
      const c = this.vertex(corner(1, 1), n, [u1, v0], [[joint, 1]]);
      const d = this.vertex(corner(-1, 1), n, [u0, v0], [[joint, 1]]);
      this.indices.push(a, b, c, a, c, d);
    }
  }

  primitive(builder, material) {
    const attributes = {
      POSITION: builder.accessor(new Float32Array(this.positions), 'VEC3', { target: ARRAY_BUFFER, minMax: true }),
      NORMAL: builder.accessor(new Float32Array(this.normals), 'VEC3', { target: ARRAY_BUFFER }),
      TEXCOORD_0: builder.accessor(new Float32Array(this.uvs), 'VEC2', { target: ARRAY_BUFFER }),
    };
    if (this.skinned) {
      attributes.JOINTS_0 = builder.accessor(new Uint8Array(this.joints), 'VEC4', { target: ARRAY_BUFFER });
      attributes.WEIGHTS_0 = builder.accessor(new Float32Array(this.weights), 'VEC4', { target: ARRAY_BUFFER });
    }
    return { attributes, indices: builder.accessor(new Uint16Array(this.indices), 'SCALAR', { target: ELEMENT_ARRAY_BUFFER }), material, mode: 4 };
  }
}

/**
 * Legt Skelettknoten an. `bones`: Liste aus { name, parent (Name oder null), position (Welt) }.
 * Liefert die Knotennummern und die Skin-Beschreibung.
 */
function buildSkeleton(builder, armatureName, bones) {
  const armature = builder.node({ name: armatureName });
  const nodeOf = new Map();
  const worldOf = new Map();
  for (const bone of bones) {
    const parentWorld = bone.parent ? worldOf.get(bone.parent) : [0, 0, 0];
    const translation = bone.position.map((v, i) => +(v - parentWorld[i]).toFixed(6));
    nodeOf.set(bone.name, builder.node({ name: bone.name, translation }, bone.parent ? nodeOf.get(bone.parent) : armature));
    worldOf.set(bone.name, bone.position);
  }
  const inverse = new Float32Array(bones.length * 16);
  bones.forEach((bone, i) => {
    // Bindepose ohne Drehung: die Umkehrung ist eine reine Verschiebung.
    inverse.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -bone.position[0], -bone.position[1], -bone.position[2], 1], i * 16);
  });
  builder.json.skins = [
    {
      name: armatureName,
      joints: bones.map((b) => nodeOf.get(b.name)),
      skeleton: nodeOf.get(bones[0].name),
      inverseBindMatrices: builder.accessor(inverse, 'MAT4'),
    },
  ];
  const jointIndex = new Map(bones.map((b, i) => [b.name, i]));
  return { nodeOf, jointIndex, worldOf };
}

/** Fügt einen Animationsclip hinzu. `tracks`: Liste aus { node, path, times, values (verschachtelt) }. */
function addClip(builder, name, tracks) {
  const animation = { name, samplers: [], channels: [] };
  const timeAccessors = new Map();
  for (const track of tracks) {
    const key = track.times.join(',');
    if (!timeAccessors.has(key)) timeAccessors.set(key, builder.accessor(new Float32Array(track.times), 'SCALAR', { minMax: true }));
    const output = builder.accessor(new Float32Array(track.values.flat()), track.path === 'rotation' ? 'VEC4' : 'VEC3');
    animation.samplers.push({ input: timeAccessors.get(key), output, interpolation: 'LINEAR' });
    animation.channels.push({ sampler: animation.samplers.length - 1, target: { node: track.node, path: track.path } });
  }
  (builder.json.animations ??= []).push(animation);
}

// ---------------------------------------------------------------------------
// 1. Blockfigur (Humanoid-Skelett, Textur, zwei Clips)
// ---------------------------------------------------------------------------

function makeBlockfigur() {
  const builder = new GltfBuilder('Blockfigur');

  // Texturatlas 4 × 4 Kacheln zu je 16 Pixeln
  const atlas = canvas(64, 64);
  const tiles = {
    torso: [0, 0, [62, 110, 180]],
    pelvis: [1, 0, [48, 62, 92]],
    skin: [2, 0, [226, 190, 160]],
    arm: [3, 0, [74, 128, 198]],
    forearm: [0, 1, [226, 190, 160]],
    leg: [1, 1, [58, 66, 84]],
    shin: [2, 1, [70, 80, 102]],
    shoe: [3, 1, [190, 76, 60]],
    face: [0, 2, [226, 190, 160]],
    accent: [1, 2, [240, 196, 80]],
  };
  for (const [name, [tx, ty, color]] of Object.entries(tiles)) {
    const x0 = tx * 16;
    const y0 = ty * 16;
    atlas.rect(x0, y0, 16, 16, color);
    // feiner dunkler Rand, damit die Flächen im Bild ablesbar sind
    for (let i = 0; i < 16; i++) {
      atlas.set(x0 + i, y0, shade(color, 0.82));
      atlas.set(x0 + i, y0 + 15, shade(color, 0.82));
      atlas.set(x0, y0 + i, shade(color, 0.82));
      atlas.set(x0 + 15, y0 + i, shade(color, 0.82));
    }
    if (name === 'torso') atlas.rect(x0 + 6, y0 + 2, 4, 12, [240, 196, 80]);
    if (name === 'face') {
      atlas.rect(x0 + 3, y0 + 5, 3, 3, [40, 44, 56]);
      atlas.rect(x0 + 10, y0 + 5, 3, 3, [40, 44, 56]);
      atlas.rect(x0 + 5, y0 + 11, 6, 1, [150, 70, 70]);
    }
  }
  const material = builder.material({
    name: 'Blockfigur',
    pbrMetallicRoughness: { baseColorTexture: { index: builder.texture(atlas.png(), null, true) }, metallicFactor: 0, roughnessFactor: 0.75 },
  });

  const bones = [{ name: 'mixamorig:Hips', parent: null, position: [0, 0.95, 0] }];
  const bone = (name, parent, position) => bones.push({ name: `mixamorig:${name}`, parent: `mixamorig:${parent}`, position });
  bone('Spine', 'Hips', [0, 1.03, 0]);
  bone('Spine1', 'Spine', [0, 1.17, 0]);
  bone('Spine2', 'Spine1', [0, 1.31, 0]);
  bone('Neck', 'Spine2', [0, 1.47, 0]);
  bone('Head', 'Neck', [0, 1.55, 0]);
  for (const [side, s] of [
    ['Left', 1],
    ['Right', -1],
  ]) {
    bone(`${side}Shoulder`, 'Spine2', [0.05 * s, 1.43, 0]);
    bone(`${side}Arm`, `${side}Shoulder`, [0.2 * s, 1.43, 0]);
    bone(`${side}ForeArm`, `${side}Arm`, [0.47 * s, 1.43, 0]);
    bone(`${side}Hand`, `${side}ForeArm`, [0.72 * s, 1.43, 0]);
    bone(`${side}UpLeg`, 'Hips', [0.09 * s, 0.9, 0]);
    bone(`${side}Leg`, `${side}UpLeg`, [0.09 * s, 0.5, 0]);
    bone(`${side}Foot`, `${side}Leg`, [0.09 * s, 0.09, 0]);
    bone(`${side}ToeBase`, `${side}Foot`, [0.09 * s, 0.02, 0.12]);
  }
  const { nodeOf, jointIndex } = buildSkeleton(builder, 'Armature', bones);
  const J = (name) => jointIndex.get(`mixamorig:${name}`);
  const N = (name) => nodeOf.get(`mixamorig:${name}`);
  const tile = (name) => tiles[name].slice(0, 2);

  const mesh = new MeshData(true);
  mesh.box([0, 0.95, 0], [0.3, 0.16, 0.18], J('Hips'), tile('pelvis'));
  mesh.box([0, 1.1, 0], [0.26, 0.14, 0.16], J('Spine'), tile('torso'));
  mesh.box([0, 1.24, 0], [0.3, 0.14, 0.18], J('Spine1'), tile('torso'));
  mesh.box([0, 1.39, 0], [0.34, 0.16, 0.2], J('Spine2'), tile('torso'));
  mesh.box([0, 1.51, 0], [0.09, 0.08, 0.09], J('Neck'), tile('skin'));
  mesh.box([0, 1.66, 0.01], [0.18, 0.22, 0.2], J('Head'), tile('face'));
  mesh.box([0, 1.64, 0.12], [0.03, 0.04, 0.03], J('Head'), tile('skin'));
  for (const [side, s] of [
    ['Left', 1],
    ['Right', -1],
  ]) {
    mesh.box([0.185 * s, 1.43, 0], [0.07, 0.1, 0.1], J(`${side}Shoulder`), tile('accent'));
    mesh.box([0.335 * s, 1.43, 0], [0.27, 0.085, 0.085], J(`${side}Arm`), tile('arm'));
    mesh.box([0.595 * s, 1.43, 0], [0.25, 0.075, 0.075], J(`${side}ForeArm`), tile('forearm'));
    mesh.box([0.79 * s, 1.43, 0], [0.14, 0.035, 0.085], J(`${side}Hand`), tile('skin'));
    mesh.box([0.09 * s, 0.7, 0], [0.12, 0.4, 0.12], J(`${side}UpLeg`), tile('leg'));
    mesh.box([0.09 * s, 0.295, 0], [0.1, 0.41, 0.1], J(`${side}Leg`), tile('shin'));
    mesh.box([0.09 * s, 0.045, 0.05], [0.1, 0.09, 0.24], J(`${side}Foot`), tile('shoe'));
  }
  builder.json.meshes.push({ name: 'Blockfigur', primitives: [mesh.primitive(builder, material)] });
  builder.node({ name: 'Blockfigur', mesh: 0, skin: 0 });

  // --- Clip "Winken" (2 s): rechter Arm hebt sich, Unterarm winkt zweimal, Arm senkt sich --------
  addClip(builder, 'Winken', [
    { node: N('RightArm'), path: 'rotation', times: [0, 0.4, 1.6, 2], values: [axisAngle(Z, 0), axisAngle(Z, -75), axisAngle(Z, -75), axisAngle(Z, 0)] },
    {
      node: N('RightForeArm'),
      path: 'rotation',
      times: [0, 0.4, 0.7, 1, 1.3, 1.6, 2],
      values: [axisAngle(Z, 0), axisAngle(Z, -35), axisAngle(Z, -65), axisAngle(Z, -10), axisAngle(Z, -65), axisAngle(Z, -35), axisAngle(Z, 0)],
    },
    { node: N('Head'), path: 'rotation', times: [0, 0.5, 1.5, 2], values: [axisAngle(Z, 0), axisAngle(Z, -7), axisAngle(Z, -7), axisAngle(Z, 0)] },
  ]);

  // --- Clip "Kniebeuge" (1,6 s): Becken senkt sich linear von 0,95 m auf 0,544 m (bei 0,8 s) ------
  const legKeys = (deg) => [axisAngle(X, 0), axisAngle(X, deg), axisAngle(X, 0)];
  const squatTimes = [0, 0.8, 1.6];
  const squat = [
    { node: N('Hips'), path: 'translation', times: squatTimes, values: [[0, 0.95, 0], [0, 0.544, -0.027], [0, 0.95, 0]] },
    { node: N('Spine'), path: 'rotation', times: squatTimes, values: legKeys(22) },
    { node: N('LeftArm'), path: 'rotation', times: squatTimes, values: [axisAngle(Y, 0), axisAngle(Y, -80), axisAngle(Y, 0)] },
    { node: N('RightArm'), path: 'rotation', times: squatTimes, values: [axisAngle(Y, 0), axisAngle(Y, 80), axisAngle(Y, 0)] },
  ];
  for (const side of ['Left', 'Right']) {
    squat.push({ node: N(`${side}UpLeg`), path: 'rotation', times: squatTimes, values: legKeys(-65) });
    squat.push({ node: N(`${side}Leg`), path: 'rotation', times: squatTimes, values: legKeys(120) });
    squat.push({ node: N(`${side}Foot`), path: 'rotation', times: squatTimes, values: legKeys(-55) });
  }
  addClip(builder, 'Kniebeuge', squat);

  return builder.toGlb();
}

// ---------------------------------------------------------------------------
// 2. Fahne (Skelett ohne Humanoid-Zuordnung, weiche Gewichte, Clip "Wehen")
// ---------------------------------------------------------------------------

function makeFahne() {
  const builder = new GltfBuilder('Fahne');
  const tex = canvas(64, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) tex.set(x, y, y < 11 ? [200, 60, 56] : y < 21 ? [238, 236, 228] : [56, 96, 170]);
  for (let i = 0; i < 64; i += 8) tex.rect(i, 15, 3, 2, [240, 196, 80]);
  const cloth = builder.material({
    name: 'Tuch',
    doubleSided: true,
    pbrMetallicRoughness: { baseColorTexture: { index: builder.texture(tex.png()) }, metallicFactor: 0, roughnessFactor: 0.9 },
  });
  const metal = builder.material({ name: 'Mast', pbrMetallicRoughness: { baseColorFactor: [0.55, 0.57, 0.6, 1], metallicFactor: 0.6, roughnessFactor: 0.45 } });

  const segments = 4;
  const length = 1.2;
  const bones = [{ name: 'Mast', parent: null, position: [0, 0, 0] }];
  for (let i = 0; i < segments; i++) bones.push({ name: `Tuch_${i + 1}`, parent: i === 0 ? 'Mast' : `Tuch_${i}`, position: [0.03 + (length / segments) * i, 1.7, 0] });
  const { nodeOf, jointIndex } = buildSkeleton(builder, 'Fahnen_Rig', bones);

  const pole = new MeshData(true);
  pole.box([0, 1.1, 0], [0.05, 2.2, 0.05], jointIndex.get('Mast'), [0, 0], 1);
  pole.box([0, 0.02, 0], [0.4, 0.04, 0.4], jointIndex.get('Mast'), [0, 0], 1);

  const flag = new MeshData(true);
  const columns = 16;
  const rows = 4;
  const top = 2.1;
  const bottom = 1.3;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const u = c / columns;
      const v = r / rows;
      // Gewichte weich zwischen den beiden benachbarten Tuch-Knochen überblenden
      const f = Math.min(segments - 1, u * segments - 0.5);
      const a = Math.max(0, Math.floor(f));
      const b = Math.min(segments - 1, a + 1);
      const t = Math.max(0, Math.min(1, f - a));
      const influences = a === b || t === 0 ? [[jointIndex.get(`Tuch_${a + 1}`), 1]] : [[jointIndex.get(`Tuch_${a + 1}`), 1 - t], [jointIndex.get(`Tuch_${b + 1}`), t]];
      flag.vertex([0.03 + length * u, top - (top - bottom) * v, 0], [0, 0, 1], [u, v], influences);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const a = r * (columns + 1) + c;
      const b = a + 1;
      const d = a + columns + 1;
      const e = d + 1;
      flag.indices.push(a, d, b, b, d, e);
    }
  }
  builder.json.meshes.push({ name: 'Fahne', primitives: [pole.primitive(builder, metal), flag.primitive(builder, cloth)] });
  builder.node({ name: 'Fahne', mesh: 0, skin: 0 });

  const duration = 2;
  const steps = 16;
  const times = Array.from({ length: steps + 1 }, (_, i) => +((duration * i) / steps).toFixed(4));
  const tracks = [];
  for (let i = 0; i < segments; i++) {
    tracks.push({
      node: nodeOf.get(`Tuch_${i + 1}`),
      path: 'rotation',
      times,
      values: times.map((t) => axisAngle(Y, (10 + i * 5) * Math.sin((2 * Math.PI * t) / duration - i * 0.9))),
    });
  }
  addClip(builder, 'Wehen', tracks);
  return builder.toGlb();
}

// ---------------------------------------------------------------------------
// 3. Kiste (ohne Skelett; .gltf mit externer .bin-Datei und externer Textur)
// ---------------------------------------------------------------------------

function makeKiste() {
  const builder = new GltfBuilder('Kiste');
  const tex = canvas(128, 128);
  const wood = [156, 112, 68];
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const plank = Math.floor(y / 21);
      const grain = Math.sin(x * 0.19 + plank * 2.1) * 0.035 + Math.sin(x * 0.045 + y * 0.6 + plank) * 0.03;
      const gap = y % 21 === 0 ? 0.62 : 1;
      tex.set(x, y, shade(wood, (0.92 + (plank % 2) * 0.07 + grain) * gap));
    }
  }
  // Rahmenleisten und Diagonale
  const frame = shade(wood, 0.72);
  tex.rect(0, 0, 128, 12, frame);
  tex.rect(0, 116, 128, 12, frame);
  tex.rect(0, 0, 12, 128, frame);
  tex.rect(116, 0, 12, 128, frame);
  for (let i = 12; i < 116; i++) tex.rect(i - 5, i - 5, 10, 10, frame);
  for (const [x, y] of [
    [5, 5],
    [121, 5],
    [5, 121],
    [121, 121],
  ])
    tex.rect(x - 1, y - 1, 3, 3, [60, 60, 66]);

  const material = builder.material({
    name: 'Kistenholz',
    pbrMetallicRoughness: { baseColorTexture: { index: builder.texture(tex.png(), 'kiste_farbe.png') }, metallicFactor: 0, roughnessFactor: 0.85 },
  });
  const body = new MeshData(false);
  body.box([0, 0.3, 0], [0.6, 0.6, 0.6], 0, [0, 0], 1);
  const lid = new MeshData(false);
  lid.box([0, 0, 0], [0.66, 0.05, 0.66], 0, [0, 0], 1);
  builder.json.meshes.push({ name: 'Korpus', primitives: [body.primitive(builder, material)] });
  builder.json.meshes.push({ name: 'Deckel', primitives: [lid.primitive(builder, material)] });
  const root = builder.node({ name: 'Kiste', mesh: 0 });
  builder.node({ name: 'Deckel', mesh: 1, translation: [0, 0.625, 0] }, root);
  return { ...builder.toGltf('kiste.bin'), png: tex.png() };
}

// ---------------------------------------------------------------------------

mkdirSync(resolve(OUT, 'kiste'), { recursive: true });
const written = [];
const write = (path, data) => {
  writeFileSync(resolve(OUT, path), data);
  written.push(`${path} (${data.length} Byte)`);
};
write('blockfigur.glb', makeBlockfigur());
write('fahne.glb', makeFahne());
const kiste = makeKiste();
write('kiste/kiste.gltf', kiste.json);
write('kiste/kiste.bin', kiste.bin);
write('kiste/kiste_farbe.png', kiste.png);
console.log(`Beispielmodelle in ${OUT}:\n  ` + written.join('\n  '));
