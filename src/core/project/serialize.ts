import {
  HUMANOID_SLOTS,
  JOINT_IDS,
  PROJECT_FORMAT,
  SCHEMA_VERSION,
  type AssetRecord,
  type BonePose,
  type ChannelId,
  type ClipLayer,
  type ClipPlayback,
  type HumanoidSlot,
  type Interpolation,
  type JointId,
  type Keyframe,
  type MaterialSpec,
  type NodeType,
  type Pose,
  type ProjectDoc,
  type Quat,
  type SceneNode,
  type Track,
  type Transform,
  type Vec3,
} from '../types';
import {
  DEFAULT_MATERIAL,
  FIGURE_JOINT_COLOR,
  FIGURE_MATERIAL,
  createEmptyProject,
  defaultEnvironment,
  defaultExportSettings,
  defaultOutput,
  defaultRender,
  defaultTimeline,
} from '../defaults';
import { PRIMITIVES, PROPS, sanitizeParams } from '../shapes';
import { sanitizeProportions } from '../figure/rig';
import { sanitizePoseDetail } from '../figure/pose';
import { CHANNEL_KIND, DEFAULT_EASE, clampEase, isEase } from '../animation/interpolate';
import { MAX_CLIP_LAYERS } from '../animation/clips';
import { channelsForNode } from '../animation/tracks';
import { repairDocument } from '../document';
import { MAX_DURATION, MAX_FPS, MIN_DURATION, MIN_FPS } from '../timeline';
import { clamp, quatNormalize } from '../math';
import { SUPPORTED_EXTENSIONS, extensionOf } from '../assets/analyze';

/** Fehler beim Lesen einer Projektdatei – die Meldung ist für Anwender formuliert. */
export class ProjectFormatError extends Error {
  readonly details: string[];
  constructor(message: string, details: string[] = []) {
    super(message);
    this.name = 'ProjectFormatError';
    this.details = details;
  }
}

export interface ParsedProject {
  doc: ProjectDoc;
  /** Hinweise auf automatisch korrigierte oder ergänzte Angaben. */
  warnings: string[];
}

export function serializeProject(doc: ProjectDoc): string {
  return JSON.stringify(doc, null, 1);
}

// ---------------------------------------------------------------------------
// Migrationen: Schlüssel = Ausgangsversion, Funktion hebt auf Version + 1.
// ---------------------------------------------------------------------------

type RawDoc = Record<string, unknown>;
const MIGRATIONS: Record<number, (doc: RawDoc) => RawDoc> = {
  // 1 → 2: Knochenposen importierter Modelle. Neue Angaben erhalten beim Einlesen Standardwerte;
  // die Versionsnummer verhindert, dass ältere Programmversionen sie stillschweigend verwerfen.
  1: (doc) => ({ ...doc, schemaVersion: 2 }),
};

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function num(v: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  return isNum(v) ? clamp(v, min, max) : fallback;
}
function str(v: unknown, fallback: string): string {
  return isStr(v) ? v : fallback;
}
function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return isStr(v) && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}
function vec3(v: unknown, fallback: Vec3): Vec3 {
  if (Array.isArray(v) && v.length === 3 && v.every(isNum)) return [v[0], v[1], v[2]];
  return [...fallback];
}
/**
 * Übernimmt eine Rotation unverändert, wenn sie bereits (praktisch) normiert ist –
 * so bleibt ein Projekt über beliebig viele Speicherzyklen bitgenau gleich.
 */
function unitQuat(x: number, y: number, z: number, w: number): Quat {
  const l = Math.hypot(x, y, z, w);
  if (Math.abs(l - 1) < 1e-6) return [x, y, z, w];
  return quatNormalize([x, y, z, w]);
}
function quat(v: unknown, fallback: Quat = [0, 0, 0, 1]): Quat {
  if (Array.isArray(v) && v.length === 4 && v.every(isNum)) return unitQuat(v[0], v[1], v[2], v[3]);
  return [...fallback];
}
function color(v: unknown, fallback: string): string {
  return isStr(v) && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback;
}

function transform(v: unknown): Transform {
  const t = isObject(v) ? v : {};
  const scale = vec3(t.scale, [1, 1, 1]);
  return {
    position: vec3(t.position, [0, 0, 0]),
    rotation: quat(t.rotation),
    // Skalierung 0 würde die Matrix unbrauchbar machen.
    scale: scale.map((s) => (Math.abs(s) < 1e-6 ? 1e-6 : s)) as Vec3,
  };
}

function material(v: unknown, fallback: MaterialSpec): MaterialSpec {
  const m = isObject(v) ? v : {};
  return {
    color: color(m.color, fallback.color),
    roughness: num(m.roughness, fallback.roughness, 0, 1),
    metalness: num(m.metalness, fallback.metalness, 0, 1),
    opacity: num(m.opacity, fallback.opacity, 0, 1),
    emissive: color(m.emissive, fallback.emissive),
    emissiveIntensity: num(m.emissiveIntensity, fallback.emissiveIntensity, 0, 100),
  };
}

function pose(v: unknown): Pose | null {
  if (!isObject(v) || !isObject(v.joints)) return null;
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const q = (v.joints as Record<string, unknown>)[id];
    if (Array.isArray(q) && q.length === 4 && q.every(isNum)) joints[id] = unitQuat(q[0], q[1], q[2], q[3]);
  }
  return { joints, rootOffset: vec3(v.rootOffset, [0, 0, 0]), ...sanitizePoseDetail(v) };
}


/** Wiedergabeangaben eines Clips; fehlende Angaben älterer Projekte erhalten die Standardwerte. */
function clipPlayback(p: Record<string, unknown>, loopDefault: boolean): ClipPlayback {
  return {
    clip: isStr(p.clip) ? p.clip : null,
    start: num(p.start, 0, -MAX_DURATION, MAX_DURATION),
    speed: num(p.speed, 1, 0, 100),
    loop: bool(p.loop, loopDefault),
    weight: num(p.weight, 1, 0, 1),
    fadeIn: num(p.fadeIn, 0, 0, MAX_DURATION),
    fadeOut: num(p.fadeOut, 0, 0, MAX_DURATION),
    duration: isNum(p.duration) ? Math.min(MAX_DURATION, Math.max(0, p.duration)) : null,
  };
}

/** Knochenpose: nur gültige Rotationen; Einträge ohne Wirkung entfallen. */
function bonePose(v: unknown): BonePose {
  const out: BonePose = {};
  if (!isObject(v)) return out;
  for (const name of Object.keys(v).sort()) {
    const q = v[name];
    if (!Array.isArray(q) || q.length !== 4 || !q.every(isNum)) continue;
    const unit = unitQuat(q[0], q[1], q[2], q[3]);
    if (Math.abs(unit[0]) > 1e-7 || Math.abs(unit[1]) > 1e-7 || Math.abs(unit[2]) > 1e-7) out[name] = unit;
  }
  return out;
}

const NODE_TYPES: readonly NodeType[] = ['group', 'primitive', 'prop', 'figure', 'asset', 'light', 'camera'];

function normalizeNode(id: string, raw: unknown, problems: string[]): SceneNode | null {
  if (!isObject(raw)) {
    problems.push(`Element „${id}“ ist kein gültiger Eintrag.`);
    return null;
  }
  const type = raw.type;
  if (!isStr(type) || !(NODE_TYPES as readonly string[]).includes(type)) {
    problems.push(`Element „${str(raw.name, id)}“ hat den unbekannten Typ „${String(type)}“.`);
    return null;
  }
  const baseNode = {
    id,
    name: str(raw.name, id),
    parentId: isStr(raw.parentId) ? raw.parentId : null,
    children: Array.isArray(raw.children) ? raw.children.filter(isStr) : [],
    transform: transform(raw.transform),
    visible: bool(raw.visible, true),
    locked: bool(raw.locked, false),
    ...(isStr(raw.parentJoint) && (JOINT_IDS as readonly string[]).includes(raw.parentJoint)
      ? { parentJoint: raw.parentJoint as JointId }
      : {}),
  };

  switch (type as NodeType) {
    case 'group':
      return { ...baseNode, type: 'group' };
    case 'primitive': {
      if (!isStr(raw.shape) || !(raw.shape in PRIMITIVES)) {
        problems.push(`Form „${baseNode.name}“ verwendet die unbekannte Grundform „${String(raw.shape)}“.`);
        return null;
      }
      const shape = raw.shape as keyof typeof PRIMITIVES;
      return {
        ...baseNode,
        type: 'primitive',
        shape,
        params: sanitizeParams(PRIMITIVES[shape], raw.params as Record<string, number> | undefined),
        material: material(raw.material, DEFAULT_MATERIAL),
        castShadow: bool(raw.castShadow, true),
        receiveShadow: bool(raw.receiveShadow, true),
      };
    }
    case 'prop': {
      if (!isStr(raw.kind) || !(raw.kind in PROPS)) {
        problems.push(`Requisite „${baseNode.name}“ verwendet den unbekannten Baustein „${String(raw.kind)}“.`);
        return null;
      }
      const kind = raw.kind as keyof typeof PROPS;
      return {
        ...baseNode,
        type: 'prop',
        kind,
        params: sanitizeParams(PROPS[kind], raw.params as Record<string, number> | undefined),
        material: material(raw.material, DEFAULT_MATERIAL),
        castShadow: bool(raw.castShadow, true),
        receiveShadow: bool(raw.receiveShadow, true),
      };
    }
    case 'figure':
      return {
        ...baseNode,
        type: 'figure',
        rig: 'mannequin',
        proportions: sanitizeProportions(isObject(raw.proportions) ? (raw.proportions as never) : undefined),
        pose: pose(raw.pose) ?? { joints: {}, rootOffset: [0, 0, 0] },
        material: material(raw.material, FIGURE_MATERIAL),
        jointColor: color(raw.jointColor, FIGURE_JOINT_COLOR),
      };
    case 'asset': {
      if (!isStr(raw.assetId)) {
        problems.push(`Asset-Instanz „${baseNode.name}“ verweist auf kein Asset.`);
        return null;
      }
      const clipLayers: ClipLayer[] = [];
      for (const l of Array.isArray(raw.clipLayers) ? raw.clipLayers : []) {
        if (!isObject(l) || clipLayers.length >= MAX_CLIP_LAYERS) continue;
        clipLayers.push({ id: str(l.id, `${baseNode.id}_clip${clipLayers.length + 1}`), ...clipPlayback(l, false) });
      }
      return {
        ...baseNode,
        type: 'asset',
        assetId: raw.assetId,
        playback: clipPlayback(isObject(raw.playback) ? raw.playback : {}, true),
        clipLayers,
        bonePose: bonePose(raw.bonePose),
        castShadow: bool(raw.castShadow, true),
        receiveShadow: bool(raw.receiveShadow, true),
      };
    }
    case 'light':
      return {
        ...baseNode,
        type: 'light',
        kind: oneOf(raw.kind, ['directional', 'spot', 'point'] as const, 'directional'),
        color: color(raw.color, '#ffffff'),
        intensity: num(raw.intensity, 1, 0, 100000),
        castShadow: bool(raw.castShadow, true),
        shadowSoftness: num(raw.shadowSoftness, 3, 0, 20),
        distance: num(raw.distance, 0, 0, 10000),
        angle: num(raw.angle, 50, 1, 170),
        penumbra: num(raw.penumbra, 0.6, 0, 1),
      };
    case 'camera':
      return {
        ...baseNode,
        type: 'camera',
        projection: oneOf(raw.projection, ['perspective', 'orthographic'] as const, 'perspective'),
        fov: num(raw.fov, 37.8, 1, 170),
        orthoHeight: num(raw.orthoHeight, 3, 0.01, 10000),
        near: num(raw.near, 0.05, 0.001, 1000),
        far: num(raw.far, 500, 0.01, 100000),
        useTarget: bool(raw.useTarget, false),
        target: vec3(raw.target, [0, 1, 0]),
        roll: num(raw.roll, 0, -360, 360),
      };
  }
}

const CHANNELS: readonly ChannelId[] = ['position', 'rotation', 'scale', 'pose', 'bones', 'fov', 'target', 'intensity'];
const INTERPS: readonly Interpolation[] = ['linear', 'smooth', 'spline', 'step', 'bezier'];

function normalizeTrack(id: string, raw: unknown, nodes: Record<string, SceneNode>, warnings: string[]): Track | null {
  if (!isObject(raw) || !isStr(raw.nodeId) || !isStr(raw.channel)) return null;
  const node = nodes[raw.nodeId];
  if (!node) return null;
  if (!(CHANNELS as readonly string[]).includes(raw.channel)) {
    warnings.push(`Animationsspur mit unbekanntem Kanal „${raw.channel}“ wurde übersprungen.`);
    return null;
  }
  const channel = raw.channel as ChannelId;
  // Kanäle, die zum Knotentyp nie passen (z. B. Pose an einem Würfel), werden verworfen.
  const everValid = channel === 'rotation' || channel === 'target' || channelsForNode(node).includes(channel);
  if (!everValid) {
    warnings.push(`Animationsspur „${channel}“ passt nicht zu „${node.name}“ und wurde übersprungen.`);
    return null;
  }
  const kind = CHANNEL_KIND[channel];
  const keys: Keyframe[] = [];
  for (const k of Array.isArray(raw.keys) ? raw.keys : []) {
    if (!isObject(k) || !isNum(k.time)) continue;
    let value: Keyframe['value'] | null = null;
    if (kind === 'number') value = isNum(k.value) ? k.value : null;
    else if (kind === 'vec3') value = Array.isArray(k.value) && k.value.length === 3 && k.value.every(isNum) ? vec3(k.value, [0, 0, 0]) : null;
    else if (kind === 'quat') value = Array.isArray(k.value) && k.value.length === 4 && k.value.every(isNum) ? quat(k.value) : null;
    else if (kind === 'bones') value = isObject(k.value) ? bonePose(k.value) : null;
    else value = pose(k.value);
    if (value === null) {
      warnings.push(`Ein ungültiger Keyframe von „${node.name}“ wurde übersprungen.`);
      continue;
    }
    const interp = oneOf(k.interp, INTERPS, 'smooth');
    keys.push({
      id: str(k.id, `${id}_${keys.length}`),
      time: Math.max(0, k.time),
      value,
      interp,
      ...(interp === 'bezier' ? { ease: clampEase(isEase(k.ease) ? k.ease : DEFAULT_EASE) } : {}),
    });
  }
  keys.sort((a, b) => a.time - b.time);
  // Höchstens ein Keyframe pro Zeitpunkt.
  const unique = keys.filter((k, i) => i === 0 || k.time - keys[i - 1].time > 1e-6);
  if (unique.length === 0) return null;
  return { id, nodeId: raw.nodeId, channel, keys: unique };
}

function normalizeAsset(id: string, raw: unknown): AssetRecord | null {
  if (!isObject(raw) || !isStr(raw.rootFile)) return null;
  const files = (Array.isArray(raw.files) ? raw.files : [])
    .filter((f): f is Record<string, unknown> => isObject(f) && isStr(f.path))
    .map((f) => ({ path: f.path as string, size: num(f.size, 0, 0), mime: str(f.mime, 'application/octet-stream') }));
  const humanoidMap: Partial<Record<HumanoidSlot, string>> = {};
  if (isObject(raw.humanoidMap)) {
    for (const slot of HUMANOID_SLOTS) {
      const bone = raw.humanoidMap[slot];
      if (isStr(bone)) humanoidMap[slot] = bone;
    }
  }
  const stats = isObject(raw.stats) ? raw.stats : {};
  return {
    id,
    name: str(raw.name, raw.rootFile),
    format: oneOf(raw.format, SUPPORTED_EXTENSIONS, oneOf(extensionOf(raw.rootFile), SUPPORTED_EXTENSIONS, 'glb')),
    rootFile: raw.rootFile,
    files,
    importScale: num(raw.importScale, 1, 1e-6, 1e6),
    importRotation: vec3(raw.importRotation, [0, 0, 0]),
    rigClass: oneOf(raw.rigClass, ['none', 'unmapped', 'humanoid'] as const, 'none'),
    humanoidMap,
    boneNames: Array.isArray(raw.boneNames) ? raw.boneNames.filter(isStr) : [],
    clips: (Array.isArray(raw.clips) ? raw.clips : [])
      .filter((c): c is Record<string, unknown> => isObject(c) && isStr(c.name))
      .map((c) => ({ name: c.name as string, duration: num(c.duration, 0, 0), tracks: num(c.tracks, 0, 0) })),
    stats: {
      meshes: num(stats.meshes, 0, 0),
      triangles: num(stats.triangles, 0, 0),
      materials: num(stats.materials, 0, 0),
      textures: num(stats.textures, 0, 0),
      bones: num(stats.bones, 0, 0),
    },
    size: vec3(raw.size, [1, 1, 1]),
    thumbnail: isStr(raw.thumbnail) && raw.thumbnail.startsWith('data:image/') ? raw.thumbnail : null,
    importedAt: str(raw.importedAt, new Date(0).toISOString()),
  };
}

function looksLikeComfyWorkflow(raw: Record<string, unknown>): boolean {
  if (Array.isArray(raw.nodes) && (Array.isArray(raw.links) || 'last_node_id' in raw)) return true;
  const values = Object.values(raw);
  return values.length > 0 && values.every((v) => isObject(v) && isStr(v.class_type));
}

/**
 * Liest und prüft ein Projekt. Wirft `ProjectFormatError` mit verständlicher Meldung,
 * wenn die Datei nicht verwendbar ist. Fehlende optionale Angaben werden mit
 * Standardwerten ergänzt und als Hinweis gemeldet.
 */
export function parseProject(input: string | unknown): ParsedProject {
  let raw: unknown = input;
  if (typeof input === 'string') {
    if (input.trim() === '') throw new ProjectFormatError('Die Projektdatei ist leer.');
    try {
      raw = JSON.parse(input);
    } catch (error) {
      throw new ProjectFormatError('Die Projektdatei ist beschädigt: Der Inhalt ist kein gültiges JSON.', [
        error instanceof Error ? error.message : String(error),
      ]);
    }
  }
  if (!isObject(raw)) throw new ProjectFormatError('Die Projektdatei hat keinen gültigen Aufbau.');

  if (raw.format !== PROJECT_FORMAT) {
    if (looksLikeComfyWorkflow(raw)) {
      throw new ProjectFormatError(
        'Diese Datei ist ein ComfyUI-Workflow und kein Previs-Studio-Projekt. Workflows werden in ComfyUI geöffnet; Previs Studio liest nur eigene Projektdateien (.previs).',
      );
    }
    throw new ProjectFormatError('Diese Datei ist kein Previs-Studio-Projekt (Formatkennung fehlt oder ist unbekannt).');
  }
  if (!isNum(raw.schemaVersion) || raw.schemaVersion < 1) {
    throw new ProjectFormatError('Die Projektdatei enthält keine gültige Formatversion.');
  }
  if (raw.schemaVersion > SCHEMA_VERSION) {
    throw new ProjectFormatError(
      `Dieses Projekt wurde mit einer neueren Version von Previs Studio gespeichert (Formatversion ${raw.schemaVersion}, unterstützt wird bis ${SCHEMA_VERSION}). Bitte die Anwendung aktualisieren.`,
    );
  }

  const warnings: string[] = [];
  let data: RawDoc = raw;
  for (let v = raw.schemaVersion as number; v < SCHEMA_VERSION; v++) {
    const migrate = MIGRATIONS[v];
    if (!migrate) throw new ProjectFormatError(`Für Formatversion ${v} ist keine Umwandlung vorhanden.`);
    data = migrate(data);
    warnings.push(`Projekt wurde von Formatversion ${v} auf ${v + 1} angehoben.`);
  }

  if (!isObject(data.nodes)) throw new ProjectFormatError('Die Projektdatei ist unvollständig: Die Szenenelemente fehlen.');

  const doc = createEmptyProject();
  const meta = isObject(data.meta) ? data.meta : {};
  doc.meta = {
    id: str(meta.id, doc.meta.id),
    name: str(meta.name, 'Unbenanntes Projekt'),
    createdAt: str(meta.createdAt, doc.meta.createdAt),
    modifiedAt: str(meta.modifiedAt, doc.meta.modifiedAt),
    appVersion: str(meta.appVersion, doc.meta.appVersion),
  };

  const problems: string[] = [];
  for (const [id, rawNode] of Object.entries(data.nodes)) {
    const node = normalizeNode(id, rawNode, problems);
    if (node) doc.nodes[id] = node;
  }
  if (problems.length > 0) {
    throw new ProjectFormatError(
      `Die Projektdatei enthält ${problems.length === 1 ? 'ein ungültiges Element' : `${problems.length} ungültige Elemente`} und kann nicht geöffnet werden.`,
      problems,
    );
  }
  doc.rootIds = Array.isArray(data.rootIds) ? data.rootIds.filter(isStr).filter((id) => !!doc.nodes[id]) : [];

  if (isObject(data.assets)) {
    for (const [id, rawAsset] of Object.entries(data.assets)) {
      const asset = normalizeAsset(id, rawAsset);
      if (asset) doc.assets[id] = asset;
      else warnings.push(`Asset-Eintrag „${id}“ ist unvollständig und wurde übersprungen.`);
    }
  }
  for (const node of Object.values(doc.nodes)) {
    if (node.type === 'asset' && !doc.assets[node.assetId]) {
      warnings.push(`„${node.name}“ verweist auf ein Asset, das im Projekt nicht mehr vorhanden ist. Es wird als Platzhalter angezeigt.`);
    }
  }

  if (isObject(data.tracks)) {
    for (const [id, rawTrack] of Object.entries(data.tracks)) {
      const track = normalizeTrack(id, rawTrack, doc.nodes, warnings);
      if (track) doc.tracks[id] = track;
    }
  }

  doc.activeCameraId = isStr(data.activeCameraId) && doc.nodes[data.activeCameraId]?.type === 'camera' ? data.activeCameraId : null;

  const tl = isObject(data.timeline) ? data.timeline : null;
  const tlDefault = defaultTimeline();
  if (!tl) warnings.push('Timeline-Einstellungen fehlten und wurden auf Standardwerte gesetzt.');
  doc.timeline = {
    duration: num(tl?.duration, tlDefault.duration, MIN_DURATION, MAX_DURATION),
    fps: num(tl?.fps, tlDefault.fps, MIN_FPS, MAX_FPS),
    loop: bool(tl?.loop, tlDefault.loop),
  };

  const envD = defaultEnvironment();
  const env = isObject(data.environment) ? data.environment : {};
  const bg = isObject(env.background) ? env.background : {};
  const ground = isObject(env.ground) ? env.ground : {};
  doc.environment = {
    background: {
      mode: oneOf(bg.mode, ['color', 'gradient'] as const, envD.background.mode),
      color: color(bg.color, envD.background.color),
      colorTop: color(bg.colorTop, envD.background.colorTop),
      colorBottom: color(bg.colorBottom, envD.background.colorBottom),
    },
    envIntensity: num(env.envIntensity, envD.envIntensity, 0, 10),
    ambientIntensity: num(env.ambientIntensity, envD.ambientIntensity, 0, 10),
    ambientSky: color(env.ambientSky, envD.ambientSky),
    ambientGround: color(env.ambientGround, envD.ambientGround),
    ground: {
      mode: oneOf(ground.mode, ['solid', 'shadow', 'none'] as const, envD.ground.mode),
      color: color(ground.color, envD.ground.color),
      roughness: num(ground.roughness, envD.ground.roughness, 0, 1),
      size: num(ground.size, envD.ground.size, 1, 2000),
    },
  };

  const rD = defaultRender();
  const r = isObject(data.render) ? data.render : {};
  doc.render = {
    quality: oneOf(r.quality, ['draft', 'standard', 'high'] as const, rD.quality),
    displayMode: oneOf(r.displayMode, ['original', 'clay'] as const, rD.displayMode),
    clayColor: color(r.clayColor, rD.clayColor),
    toneMapping: oneOf(r.toneMapping, ['neutral', 'aces', 'agx', 'none'] as const, rD.toneMapping),
    exposure: num(r.exposure, rD.exposure, 0.05, 10),
    shadows: bool(r.shadows, rD.shadows),
    contactShadows: bool(r.contactShadows, rD.contactShadows),
  };

  const oD = defaultOutput();
  const o = isObject(data.output) ? data.output : {};
  doc.output = {
    aspect: oneOf(o.aspect, ['16:9', '9:16', '1:1', 'custom'] as const, oD.aspect),
    width: Math.round(num(o.width, oD.width, 16, 8192)),
    height: Math.round(num(o.height, oD.height, 16, 8192)),
  };

  const eD = defaultExportSettings();
  const e = isObject(data.exportSettings) ? data.exportSettings : {};
  const passes = isObject(e.passes) ? e.passes : {};
  const range = isObject(e.range) ? e.range : {};
  const depth = isObject(e.depth) ? e.depth : {};
  const poseSettings = isObject(e.pose) ? e.pose : {};
  const mask = isObject(e.mask) ? e.mask : {};
  const video = isObject(e.video) ? e.video : {};
  const lines = isObject(e.lines) ? e.lines : {};
  const cannySettings = isObject(e.canny) ? e.canny : {};
  const passIds = Object.keys(eD.passes) as (keyof typeof eD.passes)[];
  const near = num(depth.near, eD.depth.near, 0.001, 100000);
  doc.exportSettings = {
    passes: {
      rgb: bool(passes.rgb, eD.passes.rgb),
      depth: bool(passes.depth, eD.passes.depth),
      pose: bool(passes.pose, eD.passes.pose),
      mask: bool(passes.mask, eD.passes.mask),
      normal: bool(passes.normal, eD.passes.normal),
      objectId: bool(passes.objectId, eD.passes.objectId),
      contour: bool(passes.contour, eD.passes.contour),
      lineart: bool(passes.lineart, eD.passes.lineart),
      canny: bool(passes.canny, eD.passes.canny),
    },
    range: {
      mode: oneOf(range.mode, ['all', 'custom', 'current'] as const, eD.range.mode),
      startFrame: Math.round(num(range.startFrame, eD.range.startFrame, 0)),
      endFrame: Math.round(num(range.endFrame, eD.range.endFrame, 0)),
    },
    rgb: { transparentBackground: bool(isObject(e.rgb) ? e.rgb.transparentBackground : undefined, false) },
    depth: {
      near,
      far: Math.max(near + 0.001, num(depth.far, eD.depth.far, 0.002, 1000000)),
      invert: bool(depth.invert, eD.depth.invert),
      curve: oneOf(depth.curve, ['linear', 'inverse'] as const, eD.depth.curve),
      bitDepth: depth.bitDepth === 16 ? 16 : 8,
      includeGround: bool(depth.includeGround, eD.depth.includeGround),
    },
    pose: {
      lineScale: num(poseSettings.lineScale, eD.pose.lineScale, 0.1, 10),
      occlusion: oneOf(poseSettings.occlusion, ['none', 'face', 'all'] as const, eD.pose.occlusion),
      includeMappedAssets: bool(poseSettings.includeMappedAssets, eD.pose.includeMappedAssets),
      writeJson: bool(poseSettings.writeJson, eD.pose.writeJson),
      hands: bool(poseSettings.hands, eD.pose.hands),
      face: bool(poseSettings.face, eD.pose.face),
      pupils: bool(poseSettings.pupils, eD.pose.pupils),
    },
    mask: {
      layers: (Array.isArray(mask.layers) ? mask.layers : [])
        .filter((l): l is Record<string, unknown> => isObject(l) && isStr(l.id))
        .map((l) => ({
          id: l.id as string,
          name: str(l.name, 'Maske'),
          nodeIds: Array.isArray(l.nodeIds) ? l.nodeIds.filter(isStr) : [],
        })),
      antialias: bool(mask.antialias, eD.mask.antialias),
    },
    lines: {
      width: num(lines.width, eD.lines.width, 0.5, 20),
      invert: bool(lines.invert, eD.lines.invert),
      innerContours: bool(lines.innerContours, eD.lines.innerContours),
      creaseAngle: num(lines.creaseAngle, eD.lines.creaseAngle, 1, 180),
    },
    canny: {
      low: num(cannySettings.low, eD.canny.low, 0, 2000),
      high: num(cannySettings.high, eD.canny.high, 0, 2000),
    },
    video: {
      enabled: bool(video.enabled, eD.video.enabled),
      format: oneOf(video.format, ['auto', 'mp4', 'webm'] as const, eD.video.format),
      passes: Array.isArray(video.passes) ? passIds.filter((p) => (video.passes as unknown[]).includes(p)) : [...eD.video.passes],
      quality: oneOf(video.quality, ['low', 'medium', 'high'] as const, eD.video.quality),
      only: bool(video.only, eD.video.only),
    },
    target: oneOf(e.target, ['zip', 'folder', 'comfyui'] as const, eD.target),
    cameraId: isStr(e.cameraId) && doc.nodes[e.cameraId]?.type === 'camera' ? e.cameraId : null,
    multiCamera: bool(e.multiCamera, eD.multiCamera),
    cameraIds: [...new Set((Array.isArray(e.cameraIds) ? e.cameraIds : []).filter((id): id is string => isStr(id) && doc.nodes[id]?.type === 'camera'))],
  };

  doc.poseLibrary = (Array.isArray(data.poseLibrary) ? data.poseLibrary : [])
    .map((p) => {
      if (!isObject(p) || !isStr(p.id)) return null;
      const value = pose(p.pose);
      return value ? { id: p.id, name: str(p.name, 'Pose'), pose: value } : null;
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const editor = isObject(data.editor) ? data.editor : {};
  const view = (v: unknown) => {
    if (!isObject(v)) return null;
    return {
      id: str(v.id, 'view'),
      name: str(v.name, 'Ansicht'),
      position: vec3(v.position, [4, 3, 6]),
      target: vec3(v.target, [0, 1, 0]),
      orthographic: bool(v.orthographic, false),
      zoom: num(v.zoom, 45, 0.001, 100000),
    };
  };
  doc.editor = {
    view: view(editor.view),
    savedViews: (Array.isArray(editor.savedViews) ? editor.savedViews : []).map(view).filter((v): v is NonNullable<typeof v> => v !== null),
  };

  warnings.push(...repairDocument(doc));
  return { doc, warnings };
}
