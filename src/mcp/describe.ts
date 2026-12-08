import type { AssetNode, AssetRecord, CameraNode, ChannelId, ChannelValue, ClipPlayback, ExportSettings, Keyframe, LightNode, MaterialSpec, Pose, ProjectDoc, Quat, SceneNode, Vec3 } from '../core/types';
import { APP_VERSION, HUMANOID_BODY_SLOTS, JOINT_IDS } from '../core/types';
import { CHANNEL_KIND, CHANNEL_LABELS, INTERPOLATION_LABELS } from '../core/animation/interpolate';
import { channelsForNode, findTrack, tracksOfNode } from '../core/animation/tracks';
import { getDescendants, isEffectivelyLocked, isEffectivelyVisible, orderedNodeIds } from '../core/document';
import { FACE_KEYS, FACE_LABELS, FACE_PRESETS, FACE_RANGE } from '../core/figure/face';
import { HAND_PRESETS } from '../core/figure/hands';
import { JOINT_LIMITS } from '../core/figure/limits';
import { POSE_PRESETS } from '../core/figure/presets';
import { JOINT_LABELS, JOINT_PARENT, PROPORTION_LIMITS } from '../core/figure/rig';
import { eulerDegFromQuat, fovToFocalLength, lookAtQuat, rotateVec3 } from '../core/math';
import { PRIMITIVES, PROPS, type ShapeDef } from '../core/shapes';
import { lastFrame, timeToFrame, totalFrames } from '../core/timeline';
import { PASS_FOLDERS, PASS_LABELS, PASS_ORDER, planExport, type ExportPlan } from '../export/plan';
import { getExportState } from '../state/exportFlow';
import { getController } from '../state/project';
import { currentFrame, evaluatedDoc, isDirty, useStore } from '../state/store';
import { round, roundVec3, type Json } from './args';
import { describeBonePose, describePose, jointWorldPositions } from './posing';
import { brief, kindOf, measureBounds, worldPositionOf, type Bounds } from './scene';

/**
 * Auskünfte der KI-Anbindung: Zustand, Szene, Objekte, Katalog, Animation und Export in einer
 * Form, mit der ein Sprachmodell arbeiten kann – Meter, Grad und Frames, gerundete Zahlen,
 * dieselben Namen wie in den Eingaben der ändernden Werkzeuge.
 */

const eulerOf = (q: Quat): Vec3 => roundVec3(eulerDegFromQuat(q), 2);

function describeMaterial(m: MaterialSpec): Json {
  return {
    color: m.color,
    roughness: round(m.roughness),
    metalness: round(m.metalness),
    opacity: round(m.opacity),
    emissive: m.emissive,
    emissive_intensity: round(m.emissiveIntensity),
  };
}

export function describeClip(p: ClipPlayback): Json {
  return {
    name: p.clip ?? '',
    start_s: round(p.start),
    speed: round(p.speed),
    loop: p.loop,
    weight: round(p.weight ?? 1),
    fade_in_s: round(p.fadeIn ?? 0),
    fade_out_s: round(p.fadeOut ?? 0),
    duration_s: round(p.duration ?? 0),
  };
}

function animatedChannels(doc: ProjectDoc, id: string): ChannelId[] {
  return tracksOfNode(doc, id)
    .filter((track) => track.keys.length > 0)
    .map((track) => track.channel);
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export function describeStatus(options: { readOnly: boolean }): Json {
  const state = useStore.getState();
  const doc = state.doc;
  const run = getExportState();
  const lastPast = state.past[state.past.length - 1];
  const lastFuture = state.future[state.future.length - 1];
  return {
    app_version: APP_VERSION,
    viewport_ready: getController() !== null,
    read_only: options.readOnly,
    project: { name: doc.meta.name, objects: Object.keys(doc.nodes).length, unsaved_changes: isDirty(state) },
    selection: state.selection.filter((id) => doc.nodes[id]).map((id) => brief(doc.nodes[id])),
    frame: currentFrame(state),
    frames: totalFrames(doc.timeline),
    fps: doc.timeline.fps,
    playing: state.playing,
    view: state.viewMode,
    pose_mode: state.poseMode,
    undo: { steps: state.past.length, next: lastPast?.label ?? null },
    redo: { steps: state.future.length, next: lastFuture?.label ?? null },
    export_running: run.status === 'running',
  };
}

// ---------------------------------------------------------------------------
// Szene
// ---------------------------------------------------------------------------

export function describeTimeline(): Json {
  const state = useStore.getState();
  const timeline = state.doc.timeline;
  return {
    duration_s: round(timeline.duration),
    fps: timeline.fps,
    frames: totalFrames(timeline),
    last_frame: lastFrame(timeline),
    frame: currentFrame(state),
    loop: timeline.loop,
    playing: state.playing,
    auto_key: state.autoKey,
  };
}

function describeAssetRecord(doc: ProjectDoc, record: AssetRecord): Json {
  return {
    id: record.id,
    name: record.name,
    format: record.format,
    rig: record.rigClass,
    bones: record.boneNames.length,
    clips: record.clips.map((clip) => ({ name: clip.name, duration_s: round(clip.duration) })),
    size_m: roundVec3(record.size, 2),
    instances: Object.values(doc.nodes).filter((n) => n.type === 'asset' && n.assetId === record.id).length,
  };
}

export function describeScene(include: readonly string[]): Json {
  const state = useStore.getState();
  const doc = state.doc;
  const evaluated = evaluatedDoc(state);
  const objects = orderedNodeIds(doc).map((id) => {
    const node = evaluated.nodes[id];
    const animated = animatedChannels(doc, id);
    const entry: Json = { id, name: node.name, kind: kindOf(node) };
    if (node.parentId) entry.parent_id = node.parentId;
    if (node.parentJoint) entry.attach_joint = node.parentJoint;
    entry.position = roundVec3(worldPositionOf(evaluated, id));
    if (!node.visible) entry.visible = false;
    else if (!isEffectivelyVisible(doc, id)) entry.visible = 'hidden_by_parent';
    if (node.locked) entry.locked = true;
    if (animated.length > 0) entry.animated = animated;
    if (node.type === 'asset') entry.asset_id = node.assetId;
    if (node.type === 'camera' && doc.activeCameraId === id) entry.active = true;
    return entry;
  });
  const out: Json = {
    project: { name: doc.meta.name, unsaved_changes: isDirty(state) },
    conventions: 'Meter, Grad, Frames. Y zeigt nach oben, der Boden liegt bei y = 0. position ist die Weltposition des Objektursprungs im aktuellen Frame. Nicht genannt: visible = true, locked = false.',
    objects,
    active_camera_id: doc.activeCameraId,
    selection: state.selection.filter((id) => doc.nodes[id]),
    timeline: describeTimeline(),
    output: { width: doc.output.width, height: doc.output.height, aspect: doc.output.aspect },
    assets: Object.values(doc.assets).map((record) => describeAssetRecord(doc, record)),
  };
  if (include.includes('environment')) {
    const env = doc.environment;
    out.environment = {
      background: { mode: env.background.mode, color: env.background.color, color_top: env.background.colorTop, color_bottom: env.background.colorBottom },
      ground: { mode: env.ground.mode, color: env.ground.color, roughness: round(env.ground.roughness), size: round(env.ground.size) },
      lighting: { studio_intensity: round(env.envIntensity), ambient_intensity: round(env.ambientIntensity), ambient_sky: env.ambientSky, ambient_ground: env.ambientGround },
    };
  }
  if (include.includes('render')) {
    const r = doc.render;
    out.render = {
      quality: r.quality,
      display_mode: r.displayMode,
      clay_color: r.clayColor,
      tone_mapping: r.toneMapping,
      exposure: round(r.exposure),
      shadows: r.shadows,
      contact_shadows: r.contactShadows,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Objekte
// ---------------------------------------------------------------------------

function describeCamera(doc: ProjectDoc, evaluated: ProjectDoc, node: CameraNode): Json {
  const position = worldPositionOf(evaluated, node.id);
  const rotation = node.useTarget ? lookAtQuat(position, node.target, node.roll) : node.transform.rotation;
  const out: Json = {
    active: doc.activeCameraId === node.id,
    use_target: node.useTarget,
    fov_deg: round(node.fov, 2),
    focal_length_mm: round(fovToFocalLength(node.fov), 1),
    projection: node.projection,
    near: round(node.near),
    far: round(node.far),
    view_direction: roundVec3(rotateVec3(rotation, [0, 0, -1])),
  };
  if (node.useTarget) {
    out.target = roundVec3(node.target);
    out.roll_deg = round(node.roll, 2);
  }
  if (node.projection === 'orthographic') out.ortho_height = round(node.orthoHeight);
  return out;
}

function describeLight(node: LightNode): Json {
  const out: Json = {
    kind: `light_${node.kind}`,
    color: node.color,
    intensity: round(node.intensity),
    cast_shadow: node.castShadow,
    shadow_softness: round(node.shadowSoftness),
  };
  if (node.kind !== 'point') out.direction = roundVec3(rotateVec3(node.transform.rotation, [0, 0, -1]));
  if (node.kind === 'spot') {
    out.angle_deg = round(node.angle, 1);
    out.penumbra = round(node.penumbra);
  }
  if (node.kind !== 'directional') out.distance = round(node.distance);
  return out;
}

function describeAssetNode(doc: ProjectDoc, node: AssetNode, allBones: boolean): Json {
  const record = doc.assets[node.assetId];
  const out: Json = { asset_id: node.assetId, clip: describeClip(node.playback), cast_shadow: node.castShadow, receive_shadow: node.receiveShadow };
  if (node.clipLayers.length > 0) out.additional_clip_layers = node.clipLayers.map((layer) => describeClip(layer));
  if (!record) {
    out.note = 'Das zugehörige Modell fehlt im Projekt; angezeigt wird ein Platzhalter.';
    return out;
  }
  out.asset_name = record.name;
  out.rig = record.rigClass;
  out.clips = record.clips.map((clip) => ({ name: clip.name, duration_s: round(clip.duration) }));
  out.bone_count = record.boneNames.length;
  if (record.boneNames.length > 0) {
    const humanoid: Record<string, string> = {};
    for (const slot of HUMANOID_BODY_SLOTS) {
      const bone = record.humanoidMap[slot];
      if (bone) humanoid[slot] = bone;
    }
    if (Object.keys(humanoid).length > 0) out.humanoid_bones = humanoid;
    out.posed_bones = describeBonePose(node.bonePose);
    if (allBones) out.bones = record.boneNames;
  }
  return out;
}

function describeNode(doc: ProjectDoc, evaluated: ProjectDoc, id: string, options: { bones: boolean }, bounds: Bounds | null): Json {
  const node = evaluated.nodes[id];
  const out: Json = { id, name: node.name, kind: kindOf(node), parent_id: node.parentId };
  if (node.parentJoint) out.attach_joint = node.parentJoint;
  if (node.children.length > 0) out.children = node.children.map((child) => brief(evaluated.nodes[child]));
  out.position = roundVec3(node.transform.position);
  if (node.parentId) out.world_position = roundVec3(worldPositionOf(evaluated, id));
  if (!(node.type === 'camera' && node.useTarget)) out.rotation_deg = eulerOf(node.transform.rotation);
  out.scale = roundVec3(node.transform.scale);
  out.visible = node.visible;
  if (node.visible && !isEffectivelyVisible(doc, id)) out.hidden_by_parent = true;
  out.locked = node.locked;
  if (!node.locked && isEffectivelyLocked(doc, id)) out.locked_by_parent = true;
  const animated = animatedChannels(doc, id);
  if (animated.length > 0) out.animated = animated;
  if (node.type !== 'light' && node.type !== 'camera') {
    out.bounds = bounds
      ? {
          min: roundVec3(bounds.min),
          max: roundVec3(bounds.max),
          size: roundVec3([bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]]),
        }
      : null;
  }
  switch (node.type) {
    case 'primitive':
    case 'prop':
      out.params = Object.fromEntries(Object.entries(node.params).map(([key, value]) => [key, round(value)]));
      out.material = describeMaterial(node.material);
      out.cast_shadow = node.castShadow;
      out.receive_shadow = node.receiveShadow;
      break;
    case 'figure': {
      const p = node.proportions;
      out.figure = {
        height: round(p.height),
        leg_length: round(p.legLength),
        torso_length: round(p.torsoLength),
        arm_length: round(p.armLength),
        shoulder_width: round(p.shoulderWidth),
        hip_width: round(p.hipWidth),
        head_size: round(p.headSize),
        bulk: round(p.bulk),
        joint_color: node.jointColor,
      };
      out.material = describeMaterial(node.material);
      out.pose = describePose(node.pose);
      out.joint_positions = jointWorldPositions(evaluated, node);
      break;
    }
    case 'camera':
      Object.assign(out, describeCamera(doc, evaluated, node));
      break;
    case 'light':
      out.light = describeLight(node);
      break;
    case 'asset':
      Object.assign(out, describeAssetNode(doc, node, options.bones));
      break;
    case 'group':
      out.descendants = getDescendants(doc, id).length;
      break;
  }
  return out;
}

export function describeObjects(nodes: readonly SceneNode[], options: { bones: boolean }): Json {
  const state = useStore.getState();
  const evaluated = evaluatedDoc(state);
  const bounds = measureBounds(nodes.map((node) => node.id));
  return { frame: currentFrame(state), objects: nodes.map((node, index) => describeNode(state.doc, evaluated, node.id, options, bounds[index])) };
}

// ---------------------------------------------------------------------------
// Katalog
// ---------------------------------------------------------------------------

function describeShape(kind: string, def: ShapeDef, origin: string): Json {
  return {
    kind,
    label: def.label,
    description: def.description,
    origin,
    params: def.params.map((p) => ({ key: p.key, label: p.label, default: p.default, min: p.min, max: p.max, ...(p.integer ? { integer: true } : {}) })),
  };
}

function describeLimit(joint: (typeof JOINT_IDS)[number]): Json {
  const limit = JOINT_LIMITS[joint];
  if (limit.type === 'free') return { type: 'free' };
  if (limit.type === 'euler') return { type: 'euler', order: limit.order, min_deg: limit.min, max_deg: limit.max };
  return { type: 'swing_twist', max_swing_deg: limit.maxSwing, twist_min_deg: limit.twistMin, twist_max_deg: limit.twistMax };
}

const CATALOG: Record<string, (doc: ProjectDoc) => unknown> = {
  objects: () => ({
    figure: {
      kind: 'figure',
      label: 'Standardfigur',
      origin: 'Unterseite (zwischen den Füßen)',
      proportions: Object.fromEntries(
        (
          [
            ['height', 'height'],
            ['leg_length', 'legLength'],
            ['torso_length', 'torsoLength'],
            ['arm_length', 'armLength'],
            ['shoulder_width', 'shoulderWidth'],
            ['hip_width', 'hipWidth'],
            ['head_size', 'headSize'],
            ['bulk', 'bulk'],
          ] as const
        ).map(([key, source]) => [key, { min: PROPORTION_LIMITS[source][0], max: PROPORTION_LIMITS[source][1] }]),
      ),
    },
    primitives: Object.entries(PRIMITIVES).map(([kind, def]) => describeShape(kind, def, def.restY(Object.fromEntries(def.params.map((p) => [p.key, p.default]))) > 0 ? 'Mitte' : 'Unterseite')),
    props: Object.entries(PROPS).map(([kind, def]) => describeShape(kind, def, 'Unterseite')),
    lights: [
      { kind: 'light_directional', label: 'Richtungslicht', note: 'Paralleles Licht wie die Sonne; Stärke etwa 0–10' },
      { kind: 'light_spot', label: 'Spotlicht', note: 'Lichtkegel; Stärke in Candela, etwa 50–1500' },
      { kind: 'light_point', label: 'Punktlicht', note: 'Strahlt in alle Richtungen; Stärke in Candela' },
    ],
    other: [
      { kind: 'camera', label: 'Kamera', note: 'Blickt entlang ihrer lokalen −Z-Achse; mit target folgt sie einem Zielpunkt' },
      { kind: 'group', label: 'Gruppe', note: 'Fasst Objekte zusammen' },
      { kind: 'asset', label: 'Importiertes Modell', note: 'Instanz eines Modells aus dem Abschnitt assets (asset_id)' },
    ],
  }),
  poses: () => POSE_PRESETS.map((p) => ({ id: p.id, label: p.label, group: p.group, ...(p.hint ? { hint: p.hint } : {}) })),
  hands: () => ({
    presets: HAND_PRESETS.map((p) => ({ id: p.id, label: p.label, ...(p.hint ? { hint: p.hint } : {}) })),
    values: 'base und curl je Finger 0–1 in der Reihenfolge Daumen, Zeigefinger, Mittelfinger, Ringfinger, kleiner Finger; spread 0–1; close 0–1 schließt alle Finger gemeinsam.',
  }),
  face: () => ({
    presets: FACE_PRESETS.map((p) => ({ id: p.id, label: p.label, ...(p.hint ? { hint: p.hint } : {}) })),
    controls: FACE_KEYS.map((key) => ({ key, label: FACE_LABELS[key].label, min: FACE_RANGE[key][0], max: FACE_RANGE[key][1], hint: FACE_LABELS[key].hint })),
  }),
  joints: () => ({
    note: 'Drehungen als Euler-Winkel [x, y, z] in Grad relativ zur T-Pose (Arme seitlich ausgestreckt). _l = linke Körperseite der Figur. Ohne Drehung der Figur zeigt +X zu ihrer Linken, +Y nach oben, +Z nach vorn.',
    joints: JOINT_IDS.map((joint) => ({ id: joint, label: JOINT_LABELS[joint], parent: JOINT_PARENT[joint], limit: describeLimit(joint) })),
  }),
  assets: (doc) => Object.values(doc.assets).map((record) => describeAssetRecord(doc, record)),
  export: () => ({
    passes: PASS_ORDER.map((pass) => ({ id: pass, label: PASS_LABELS[pass], folder: pass === 'mask' ? `${PASS_FOLDERS.maskPrefix}<ebene>` : PASS_FOLDERS[pass] })),
    targets: [
      { id: 'folder', note: 'Ordner im Exportverzeichnis des MCP-Servers' },
      { id: 'comfyui', note: 'Direkt an ComfyUI über das Custom-Node-Paket „Previs Bridge“' },
    ],
    files: 'Je Durchlauf ein Ordner mit frame_000000.png …; dazu metadata.json und LIESMICH.txt. Bei mehreren Kameras je Kamera ein Ordner.',
  }),
  animation: () => ({
    channels: (Object.keys(CHANNEL_LABELS) as ChannelId[]).map((channel) => ({ id: channel, label: CHANNEL_LABELS[channel], value: CHANNEL_KIND[channel] })),
    channels_by_kind: {
      figure: ['position', 'rotation', 'scale', 'pose'],
      asset: ['position', 'rotation', 'scale', 'bones'],
      camera: 'mit Zielpunkt: position, target, fov – frei drehbar: position, rotation, fov',
      light: ['position', 'rotation', 'intensity'],
      other: ['position', 'rotation', 'scale'],
    },
    interpolations: (Object.keys(INTERPOLATION_LABELS) as (keyof typeof INTERPOLATION_LABELS)[]).map((id) => ({ id, label: INTERPOLATION_LABELS[id] })),
  }),
};

export const CATALOG_SECTIONS = Object.keys(CATALOG);

export function describeCatalog(sections: readonly string[]): Json {
  const doc = useStore.getState().doc;
  const wanted = sections.length > 0 ? sections : CATALOG_SECTIONS;
  return Object.fromEntries(wanted.map((section) => [section, CATALOG[section](doc)]));
}

// ---------------------------------------------------------------------------
// Animation
// ---------------------------------------------------------------------------

/** Wert eines Kanals in der Schreibweise der Werkzeuge. */
export function describeChannelValue(channel: ChannelId, value: ChannelValue): unknown {
  switch (CHANNEL_KIND[channel]) {
    case 'vec3':
      return roundVec3(value as Vec3);
    case 'quat':
      return eulerOf(value as Quat);
    case 'number':
      return round(value as number);
    case 'pose':
      return describePose(value as Pose);
    case 'bones':
      return describeBonePose(value as Record<string, Quat>);
  }
}

/** Name, unter dem ein Kanal in set_keyframes angegeben wird. */
export const CHANNEL_ARGUMENT: Record<ChannelId, string> = {
  position: 'position',
  rotation: 'rotation_deg',
  scale: 'scale',
  pose: 'pose',
  bones: 'bones',
  fov: 'fov_deg',
  target: 'target',
  intensity: 'intensity',
};

function describeKey(channel: ChannelId, key: Keyframe, fps: number, includeValues: boolean): Json {
  const out: Json = { frame: timeToFrame(key.time, fps), interpolation: key.interp };
  if (Math.abs(key.time * fps - Math.round(key.time * fps)) > 1e-4) out.time_s = round(key.time, 4);
  if (key.interp === 'bezier' && key.ease) out.ease = key.ease.map((v) => round(v));
  if (includeValues) out[CHANNEL_ARGUMENT[channel]] = describeChannelValue(channel, key.value);
  return out;
}

export function describeAnimation(nodes: readonly SceneNode[] | null, includeValues: boolean): Json {
  const state = useStore.getState();
  const doc = state.doc;
  const fps = doc.timeline.fps;
  const ids = nodes ? nodes.map((node) => node.id) : orderedNodeIds(doc);
  const objects: Json[] = [];
  for (const id of ids) {
    const node = doc.nodes[id];
    const channels: Record<string, Json[]> = {};
    for (const channel of channelsForNode(node)) {
      const track = findTrack(doc, id, channel);
      if (track && track.keys.length > 0) channels[channel] = track.keys.map((key) => describeKey(channel, key, fps, includeValues));
    }
    const hasClip = node.type === 'asset' && (node.playback.clip !== null || node.clipLayers.length > 0);
    if (!nodes && Object.keys(channels).length === 0 && !hasClip) continue;
    const entry: Json = { id, name: node.name, kind: kindOf(node), keyframes: channels };
    if (node.type === 'asset') entry.clip = describeClip(node.playback);
    objects.push(entry);
  }
  const pending = Object.keys(state.pending);
  return {
    timeline: describeTimeline(),
    objects,
    ...(pending.length > 0 ? { unsaved_changes: pending, unsaved_note: 'Änderungen des Benutzers an animierten Kanälen, die noch nicht als Keyframe gesichert sind; sie verfallen beim Wechsel des Frames.' } : {}),
  };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export function describeExportSettings(doc: ProjectDoc, s: ExportSettings): Json {
  const cameraMode = s.multiCamera ? 'multi' : s.cameraId && doc.nodes[s.cameraId]?.type === 'camera' ? 'single' : 'active';
  return {
    passes: PASS_ORDER.filter((pass) => s.passes[pass]),
    range: { mode: s.range.mode, start_frame: s.range.startFrame, end_frame: s.range.endFrame },
    cameras: { mode: cameraMode, ids: cameraMode === 'multi' ? s.cameraIds.filter((id) => doc.nodes[id]?.type === 'camera') : cameraMode === 'single' ? [s.cameraId] : [] },
    rgb: { transparent_background: s.rgb.transparentBackground },
    depth: { near: round(s.depth.near), far: round(s.depth.far), invert: s.depth.invert, curve: s.depth.curve, bit_depth: s.depth.bitDepth, include_ground: s.depth.includeGround },
    pose: {
      line_scale: round(s.pose.lineScale),
      occlusion: s.pose.occlusion,
      include_mapped_assets: s.pose.includeMappedAssets,
      write_json: s.pose.writeJson,
      hands: s.pose.hands,
      face: s.pose.face,
      pupils: s.pose.pupils,
    },
    mask: { antialias: s.mask.antialias, layers: s.mask.layers.map((layer) => ({ name: layer.name, ids: layer.nodeIds.filter((id) => doc.nodes[id]) })) },
    lines: { width: round(s.lines.width), invert: s.lines.invert, inner_contours: s.lines.innerContours, crease_angle: round(s.lines.creaseAngle, 1) },
    canny: { low: s.canny.low, high: s.canny.high },
    video: { enabled: s.video.enabled, format: s.video.format, passes: s.video.passes, quality: s.video.quality, only: s.video.only },
  };
}

export function describePlan(plan: ExportPlan): Json {
  return {
    frames: plan.frames.length,
    first_frame: plan.first,
    last_frame: plan.last,
    fps: plan.fps,
    width: plan.width,
    height: plan.height,
    cameras: plan.cameras.map((camera) => ({ id: camera.id, name: camera.name, ...(camera.folder ? { folder: camera.folder } : {}) })),
    outputs: plan.outputs.map((output) => ({ pass: output.pass, folder: output.folder, label: output.label })),
    videos: plan.videos.map((video) => ({ pass: video.pass, file: `${video.base}.(mp4|webm)` })),
    images: plan.totalImages,
    problems: plan.problems,
    warnings: plan.warnings,
  };
}

export function describeExport(): Json {
  const state = useStore.getState();
  const doc = state.doc;
  // Über die KI-Anbindung geht ein Export in einen Ordner oder an ComfyUI – der Plan zeigt den Ordner-Export.
  const settings: ExportSettings = { ...doc.exportSettings, target: 'folder' };
  const plan = planExport(doc, settings, currentFrame(state));
  return { settings: describeExportSettings(doc, doc.exportSettings), plan: describePlan(plan) };
}
