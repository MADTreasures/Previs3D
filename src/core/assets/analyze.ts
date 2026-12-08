import type { FingerId, FingerSlot, HumanoidBodySlot, HumanoidSlot, RigClass } from '../types';
import { FINGER_IDS, FINGER_SLOTS } from '../types';
import { FINGER_LABELS } from '../figure/hands';

/**
 * Reine Hilfsfunktionen für den Asset-Import (ohne Browser- oder Three.js-Abhängigkeit):
 * Dateigruppen bilden, Begleitdateien einer Modelldatei auflösen, Skelette einordnen.
 */

/** Dateiendungen, die als Modell importiert werden. */
export const SUPPORTED_EXTENSIONS = ['glb', 'gltf', 'fbx', 'obj'] as const;
export type ModelFormat = (typeof SUPPORTED_EXTENSIONS)[number];
export const FORMAT_LABELS: Record<ModelFormat, string> = { glb: 'GLB', gltf: 'glTF', fbx: 'FBX', obj: 'OBJ' };

export function isModelFile(name: string): boolean {
  return (SUPPORTED_EXTENSIONS as readonly string[]).includes(extensionOf(name));
}

/** Formate, die erkannt, aber (noch) nicht importiert werden. */
export const PENDING_FORMATS: Record<string, string> = {
  dae: 'Collada (DAE)',
  blend: 'Blender-Dateien',
  usdz: 'USDZ',
  usd: 'USD',
  stl: 'STL',
  ply: 'PLY',
  vrm: 'VRM',
};

export function extensionOf(name: string): string {
  const clean = name.split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  return dot < 0 ? '' : clean.slice(dot + 1).toLowerCase();
}

export function baseName(path: string): string {
  const clean = path.replace(/\\/g, '/');
  return clean.slice(clean.lastIndexOf('/') + 1);
}

export function dirName(path: string): string {
  const clean = path.replace(/\\/g, '/');
  const slash = clean.lastIndexOf('/');
  return slash < 0 ? '' : clean.slice(0, slash + 1);
}

export function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? name : name.slice(0, dot);
}

const MIME: Record<string, string> = {
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  bin: 'application/octet-stream',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  ktx2: 'image/ktx2',
  basis: 'image/basis',
  fbx: 'application/octet-stream',
  obj: 'model/obj',
  mtl: 'model/mtl',
  tga: 'image/x-tga',
  bmp: 'image/bmp',
  gif: 'image/gif',
};

export function mimeOf(path: string): string {
  return MIME[extensionOf(path)] ?? 'application/octet-stream';
}

/** Vereinheitlicht eine URI aus einer glTF-Datei zu einem relativen Pfad. */
export function normalizeUri(uri: string): string {
  let path = uri.split(/[?#]/)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    // ungültige Prozentkodierung: unverändert verwenden
  }
  path = path.replace(/\\/g, '/');
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

export function isExternalUri(uri: unknown): uri is string {
  return typeof uri === 'string' && uri.length > 0 && !/^data:/i.test(uri) && !/^blob:/i.test(uri);
}

export function isRemoteUri(uri: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(uri);
}

/** Alle externen Dateien, auf die eine glTF-JSON-Struktur verweist (in Reihenfolge, ohne Duplikate). */
export function listGltfDependencies(json: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const root = json as { buffers?: { uri?: unknown }[]; images?: { uri?: unknown }[] } | null;
  if (!root || typeof root !== 'object') return out;
  for (const list of [root.buffers, root.images]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const uri = entry?.uri;
      if (!isExternalUri(uri) || isRemoteUri(uri)) continue;
      const path = normalizeUri(uri);
      if (path && !seen.has(path)) {
        seen.add(path);
        out.push(path);
      }
    }
  }
  return out;
}

/**
 * Materialdateien, auf die eine OBJ-Datei verweist (`mtllib …`), in Reihenfolge und ohne Duplikate.
 * Der Rest der Zeile gilt als ein Dateiname – Namen mit Leerzeichen sind verbreitet.
 */
export function listObjLibraries(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!/^mtllib\s/i.test(line)) continue;
    const name = line.slice(6).trim();
    const key = name.toLowerCase();
    if (name && !seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/**
 * Speicherpfad einer Begleitdatei, die FBX-, OBJ- oder MTL-Dateien verlangen.
 * Solche Dateien nennen Texturen oft mit dem vollständigen Pfad des Rechners, auf dem sie entstanden
 * sind („C:\\Users\\…“). Davon bleibt nur der Dateiname; ein sauberer relativer Pfad bleibt erhalten.
 */
export function companionKey(requested: string): string {
  const raw = requested.trim().replace(/\\/g, '/');
  const absolute = /^[a-z]:/i.test(raw) || raw.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(raw) || isRemoteUri(raw);
  const path = normalizeUri(raw);
  return absolute ? baseName(path) : path;
}

/** Erkennt FBX-Dateien am Anfang ihres Inhalts: binär („Kaydara FBX Binary“) oder Text. */
export function sniffFbx(data: Uint8Array): 'binary' | 'ascii' | null {
  const magic = 'Kaydara FBX Binary';
  if (data.length >= magic.length) {
    let binary = true;
    for (let i = 0; i < magic.length; i++) {
      if (data[i] !== magic.charCodeAt(i)) {
        binary = false;
        break;
      }
    }
    if (binary) return 'binary';
  }
  const head = new TextDecoder().decode(data.subarray(0, Math.min(data.length, 4096)));
  return /FBXHeaderExtension|FBXVersion|;\s*FBX\s/i.test(head) ? 'ascii' : null;
}

/** Liest den JSON-Teil einer GLB-Datei. Wirft bei ungültigem Aufbau. */
export function readGlbJson(data: Uint8Array): unknown {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) {
    throw new Error('Die Datei beginnt nicht mit der GLB-Kennung „glTF“.');
  }
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error(`GLB-Version ${version} wird nicht unterstützt (erwartet: 2).`);
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== 0x4e4f534a || 20 + chunkLength > data.byteLength) {
    throw new Error('Der JSON-Abschnitt der GLB-Datei fehlt oder ist beschädigt.');
  }
  const text = new TextDecoder().decode(data.subarray(20, 20 + chunkLength));
  return JSON.parse(text);
}

export interface CandidateFile {
  /** Dateiname ohne Verzeichnis. */
  name: string;
  /** Relativer Pfad, falls bekannt (z. B. beim Ablegen eines Ordners), sonst gleich `name`. */
  path: string;
}

/**
 * Sucht zu einer von der glTF-Datei verlangten Begleitdatei die passende gelieferte Datei.
 * Zuerst über den Pfad relativ zur glTF-Datei, dann über den reinen Dateinamen
 * (Groß-/Kleinschreibung egal) – so funktioniert auch eine flache Mehrfachauswahl.
 */
export function resolveCompanion<T extends CandidateFile>(dependency: string, rootPath: string, candidates: readonly T[]): T | null {
  const wanted = normalizeUri(dirName(rootPath) + dependency).toLowerCase();
  for (const c of candidates) {
    if (normalizeUri(c.path).toLowerCase() === wanted) return c;
  }
  const name = baseName(dependency).toLowerCase();
  const byName = candidates.filter((c) => c.name.toLowerCase() === name);
  return byName.length > 0 ? byName[0] : null;
}

// ---------------------------------------------------------------------------
// Skelett-Einordnung
// ---------------------------------------------------------------------------

/** Gelenke, die für eine vollständige Humanoid-Zuordnung vorhanden sein müssen. */
export const REQUIRED_HUMANOID_SLOTS: HumanoidSlot[] = [
  'hips',
  'spine',
  'head',
  'upperarm_l',
  'forearm_l',
  'hand_l',
  'upperarm_r',
  'forearm_r',
  'hand_r',
  'thigh_l',
  'shin_l',
  'foot_l',
  'thigh_r',
  'shin_r',
  'foot_r',
];

const BODY_SLOT_LABELS: Record<HumanoidBodySlot, string> = {
  hips: 'Becken',
  spine: 'Wirbelsäule',
  chest: 'Brustkorb',
  neck: 'Hals',
  head: 'Kopf',
  shoulder_l: 'Schlüsselbein links',
  upperarm_l: 'Oberarm links',
  forearm_l: 'Unterarm links',
  hand_l: 'Hand links',
  shoulder_r: 'Schlüsselbein rechts',
  upperarm_r: 'Oberarm rechts',
  forearm_r: 'Unterarm rechts',
  hand_r: 'Hand rechts',
  thigh_l: 'Oberschenkel links',
  shin_l: 'Unterschenkel links',
  foot_l: 'Fuß links',
  thigh_r: 'Oberschenkel rechts',
  shin_r: 'Unterschenkel rechts',
  foot_r: 'Fuß rechts',
  eye_l: 'Auge links',
  eye_r: 'Auge rechts',
};

/** Finger, Glied und Seite eines Fingerglieds, z. B. `index2_l` → Zeigefinger, 2, links. */
export function parseFingerSlot(slot: string): { finger: FingerId; segment: 1 | 2 | 3; side: 'l' | 'r' } | null {
  const match = /^([a-z]+)([123])_([lr])$/.exec(slot);
  if (!match || !(FINGER_IDS as readonly string[]).includes(match[1])) return null;
  return { finger: match[1] as FingerId, segment: Number(match[2]) as 1 | 2 | 3, side: match[3] as 'l' | 'r' };
}

/** Beschriftungen aller Gelenke; Fingerglieder zählen vom Handteller (1) zur Spitze (3). */
export const HUMANOID_SLOT_LABELS: Record<HumanoidSlot, string> = {
  ...BODY_SLOT_LABELS,
  ...(Object.fromEntries(
    FINGER_SLOTS.map((slot) => {
      const part = parseFingerSlot(slot)!;
      return [slot, `${FINGER_LABELS[part.finger]} ${part.side === 'l' ? 'links' : 'rechts'} ${part.segment}`];
    }),
  ) as Record<FingerSlot, string>),
};

type Side = 'l' | 'r' | '';

interface ParsedBone {
  name: string;
  base: string;
  side: Side;
}

function parseBoneName(name: string): ParsedBone {
  let n = name.trim();
  // Gängige Präfixe von Exportern entfernen.
  n = n.replace(/^.*[|:]/, '');
  const prefix = /^(mixamorig\d*|bip0*1|bip|def|org|mch|jnt|joint|bone|rig|character\d*|armature)/i.exec(n);
  if (prefix) {
    // Nur dann ein Präfix, wenn danach ein Trennzeichen oder ein neuer Wortanfang folgt –
    // sonst würde z. B. „RightArm“ als „Rig“ + „htArm“ gelesen.
    const rest = n.slice(prefix[0].length);
    if (/^[\s_.-]+/.test(rest)) n = rest.replace(/^[\s_.-]+/, '');
    else if (/^[A-Z]/.test(rest)) n = rest;
  }
  let side: Side = '';
  const patterns: [RegExp, Side][] = [
    [/^(left)[\s_.-]*/i, 'l'],
    [/^(right)[\s_.-]*/i, 'r'],
    [/[\s_.-]*(left)$/i, 'l'],
    [/[\s_.-]*(right)$/i, 'r'],
    [/^l[\s_.-]+/i, 'l'],
    [/^r[\s_.-]+/i, 'r'],
    [/[\s_.-]+l$/i, 'l'],
    [/[\s_.-]+r$/i, 'r'],
    [/^L(?=[A-Z])/, 'l'],
    [/^R(?=[A-Z])/, 'r'],
    [/(?<=[a-z])L$/, 'l'],
    [/(?<=[a-z])R$/, 'r'],
  ];
  for (const [pattern, s] of patterns) {
    if (pattern.test(n)) {
      n = n.replace(pattern, '');
      side = s;
      break;
    }
  }
  const base = n.toLowerCase().replace(/[^a-z0-9]/g, '');
  return { name, base, side };
}

const CENTER_SYNONYMS: Record<string, string[]> = {
  hips: ['hips', 'hip', 'pelvis'],
  neck: ['neck', 'neck1', 'neck01'],
  head: ['head'],
  chest: ['upperchest', 'chest', 'ribcage', 'thorax'],
};

const SIDE_SYNONYMS: Record<string, string[]> = {
  shoulder: ['shoulder', 'clavicle', 'collar', 'collarbone'],
  upperarm: ['upperarm', 'arm', 'uparm', 'armupper'],
  forearm: ['forearm', 'lowerarm', 'armlower', 'elbow'],
  hand: ['hand', 'wrist'],
  thigh: ['upleg', 'thigh', 'upperleg', 'legupper'],
  shin: ['leg', 'shin', 'calf', 'lowerleg', 'leglower', 'knee'],
  foot: ['foot', 'ankle'],
  eye: ['eye'],
};

/** Bezeichnungen der Finger in Knochennamen. */
const FINGER_WORDS: Record<FingerId, string[]> = {
  thumb: ['thumb'],
  index: ['index', 'pointer', 'forefinger'],
  middle: ['middle', 'mid'],
  ring: ['ring'],
  pinky: ['pinky', 'pinkie', 'little'],
};
const FINGER_OF_WORD = new Map<string, FingerId>(FINGER_IDS.flatMap((finger) => FINGER_WORDS[finger].map((word) => [word, finger] as const)));
/** „HandIndex1“, „IndexProximal“, „f_index.01“, „index_01“ … – Gruppe 1: Finger, Gruppe 2: Glied. */
const FINGER_PATTERN = new RegExp(`^(?:hand)?(?:f|finger)?(${[...FINGER_OF_WORD.keys()].sort((a, b) => b.length - a.length).join('|')})(?:finger)?(\\d+|metacarpal|proximal|intermediate|distal)$`);

/**
 * Ordnet die Fingerknochen einer Hand zu: je Finger die ersten drei verschieden benannten Glieder
 * in Hierarchiereihenfolge. Mittelhandknochen der vier Finger zählen nicht mit (beim Daumen ist
 * er das erste Glied); ein viertes Glied ist das Fingerende und bleibt ohne Zuordnung.
 */
function classifyFingers(parsed: readonly ParsedBone[], map: Partial<Record<HumanoidSlot, string>>): void {
  for (const side of ['l', 'r'] as const) {
    const found = new Map<FingerId, Map<string, string>>();
    for (const bone of parsed) {
      if (bone.side !== side) continue;
      const match = FINGER_PATTERN.exec(bone.base);
      if (!match) continue;
      const finger = FINGER_OF_WORD.get(match[1])!;
      if (finger !== 'thumb' && match[2] === 'metacarpal') continue;
      let segments = found.get(finger);
      if (!segments) found.set(finger, (segments = new Map()));
      if (!segments.has(match[2])) segments.set(match[2], bone.name);
    }
    for (const [finger, segments] of found) {
      [...segments.values()].slice(0, 3).forEach((name, index) => {
        map[`${finger}${(index + 1) as 1 | 2 | 3}_${side}`] = name;
      });
    }
  }
}

export interface RigClassification {
  rigClass: RigClass;
  humanoidMap: Partial<Record<HumanoidSlot, string>>;
  /** Pflichtgelenke ohne Zuordnung (leer bei 'humanoid' und 'none'). */
  missing: HumanoidSlot[];
}

/**
 * Ordnet Knochennamen den Humanoid-Gelenken zu (Namensheuristik für gängige Rigs wie
 * Mixamo, Unity-Humanoid/VRM, Rigify, Bip01). `boneNames` in Hierarchiereihenfolge.
 * Fingerknochen werden mit zugeordnet, soweit ihre Namen den Finger nennen; sie sind nie Pflicht.
 */
export function classifyRig(boneNames: readonly string[]): RigClassification {
  if (boneNames.length === 0) return { rigClass: 'none', humanoidMap: {}, missing: [] };
  const parsed = boneNames.map(parseBoneName);
  const map: Partial<Record<HumanoidSlot, string>> = {};

  for (const [slot, names] of Object.entries(CENTER_SYNONYMS)) {
    for (const wanted of names) {
      const hit = parsed.find((b) => b.side === '' && b.base === wanted);
      if (hit) {
        map[slot as HumanoidSlot] = hit.name;
        break;
      }
    }
  }
  // Wirbelsäulenkette: erstes Glied = Wirbelsäule, letztes = Brustkorb (falls nicht eigens benannt).
  const spines = parsed.filter((b) => b.side === '' && /^(spine|spine\d+|abdomen|waist|torso)$/.test(b.base));
  if (spines.length > 0) {
    map.spine = spines[0].name;
    if (!map.chest && spines.length > 1) map.chest = spines[spines.length - 1].name;
  } else if (map.chest) {
    map.spine = map.chest;
  }
  for (const [slot, names] of Object.entries(SIDE_SYNONYMS)) {
    for (const side of ['l', 'r'] as const) {
      for (const wanted of names) {
        const hit = parsed.find((b) => b.side === side && b.base === wanted);
        if (hit) {
          map[`${slot}_${side}` as HumanoidSlot] = hit.name;
          break;
        }
      }
    }
  }
  classifyFingers(parsed, map);
  const missing = REQUIRED_HUMANOID_SLOTS.filter((slot) => !map[slot]);
  return { rigClass: missing.length === 0 ? 'humanoid' : 'unmapped', humanoidMap: map, missing };
}
