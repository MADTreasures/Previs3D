import { Quaternion, Vector3 } from 'three';
import type {
  AssetNode,
  CameraNode,
  ChannelId,
  ChannelValue,
  ClipPlayback,
  FigureNode,
  FigureProportions,
  Interpolation,
  JointId,
  LightKind,
  LightNode,
  MaterialSpec,
  PrimitiveNode,
  PrimitiveShape,
  PropKind,
  PropNode,
  ProjectDoc,
  Quat,
  SceneNode,
  Vec3,
} from '../core/types';
import { JOINT_IDS } from '../core/types';
import { channelKey, channelsForNode, findTrack, getEffectiveValue, setKeyEase, setKeyInterpolation, upsertKey } from '../core/animation/tracks';
import { CHANNEL_LABELS, clampEase } from '../core/animation/interpolate';
import { makeAssetInstance, makeCamera, makeFigure, makeGroup, makeLight, makePrimitive, makeProp } from '../core/defaults';
import { getParentWorldMatrix, isAncestor, isEffectivelyLocked } from '../core/document';
import { DEFAULT_POSE_ID, POSE_PRESETS } from '../core/figure/presets';
import { PROPORTION_LIMITS } from '../core/figure/rig';
import { focalLengthToFov, fromQuaternion, lookAtQuat, quatFromEulerDeg, rotateVec3 } from '../core/math';
import { ASPECT_RATIO, sizeForAspect } from '../core/output';
import { PRIMITIVES, PROPS, sanitizeParams, type ShapeDef } from '../core/shapes';
import { MAX_DURATION, MAX_FPS, MIN_DURATION, MIN_FPS, frameToTime, lastFrame, timeToFrame } from '../core/timeline';
import { getExportState, isEngineBusy, whenEngineIdle } from '../state/exportFlow';
import { getController, loadProjectData, startProject, type ProjectTemplate } from '../state/project';
import {
  addNode,
  beginTransaction,
  cancelTransaction,
  clearAnimation,
  clearSelection,
  commit,
  currentFrame,
  deleteKeys,
  deleteNodes,
  duplicateNodesById,
  endTransaction,
  evaluatedDoc,
  groupNodesById,
  isDirty,
  isPosable,
  moveNode,
  redo,
  renameNode,
  renameProject,
  requestFocus,
  select,
  setActiveCamera,
  setAutoKey,
  setFigureProportions,
  setFrame,
  setNodeFlag,
  setOutputAspect,
  setOutputSize,
  setPlaying,
  setPoseMode,
  setTimelineSettings,
  setViewMode,
  undo,
  ungroupNodesById,
  updateDoc,
  updateNode,
  useStore,
  writeChannels,
  type ChannelWrite,
} from '../state/store';
import { Reader, ToolError, checkNumber, checkVec3, isRecord, round, roundVec3, type Json } from './args';
import { CATALOG_SECTIONS, CHANNEL_ARGUMENT, describeAnimation, describeCatalog, describeObjects, describeScene, describeStatus, describeTimeline } from './describe';
import { cancelExportTool, exportStatusTool, getExportSettingsTool, runExportTool, saveProjectTool, updateExportSettingsTool } from './exportTools';
import { LIMB_TARGETS, POSE_KEYS, buildBonePose, buildPose, describeBonePose, describePose, moveLimb } from './posing';
import { renderPreviewTool } from './preview';
import { brief, centerOf, describeKind, engineUnavailableReason, kindOf, resolveAsset, resolveNode, resolveNodes, syncEngine, undersideOffset, worldPositionOf, worldToParent } from './scene';
import { answer, toolError, type ToolAnswer, type ToolContext } from './types';

/**
 * Werkzeuge der KI-Anbindung: Jeder Aufruf des MCP-Servers landet hier und wird mit denselben
 * Funktionen ausgeführt, die auch die Oberfläche verwendet (state/store, state/project,
 * state/exportFlow). Änderungen sind deshalb sofort im Editor sichtbar und stehen im Verlauf –
 * je ändernder Aufruf genau ein Schritt mit der Bezeichnung „KI: …“.
 */

const state = () => useStore.getState();

const PRIMITIVE_KINDS = Object.keys(PRIMITIVES) as PrimitiveShape[];
const PROP_KINDS = Object.keys(PROPS) as PropKind[];
const LIGHT_KINDS = ['light_directional', 'light_spot', 'light_point'] as const;
const OBJECT_KINDS: readonly string[] = ['figure', ...PRIMITIVE_KINDS, ...PROP_KINDS, ...LIGHT_KINDS, 'camera', 'group', 'asset'];
const CHANNELS = Object.keys(CHANNEL_LABELS) as ChannelId[];
const INTERPOLATIONS: readonly Interpolation[] = ['linear', 'smooth', 'spline', 'step', 'bezier'];

const OBJECT_KEYS = [
  'name',
  'position',
  'floor_position',
  'rotation_deg',
  'scale',
  'visible',
  'locked',
  'parent_id',
  'attach_joint',
  'params',
  'color',
  'material',
  'cast_shadow',
  'receive_shadow',
  'light',
  'figure',
  'clip',
] as const;
const CAMERA_KEYS = ['target', 'look_at_id', 'fov_deg', 'focal_length_mm', 'roll_deg', 'projection', 'ortho_height', 'near', 'far', 'use_target', 'make_active'] as const;

const POSITION_RANGE = { min: -100000, max: 100000 };
const ANGLE_RANGE = { min: -36000, max: 36000 };

function nodeOf(id: string): SceneNode {
  const node = state().doc.nodes[id];
  if (!node) throw new ToolError(`Das Objekt ${id} gibt es nicht mehr.`);
  return node;
}

/** Kurzangabe zu einem Objekt für Ergebnisse. */
function summary(id: string): Json {
  const evaluated = evaluatedDoc(state());
  const node = evaluated.nodes[id];
  return { id, name: node.name, kind: kindOf(node), position: roundVec3(worldPositionOf(evaluated, id)) };
}

/** Leser ohne bestimmte Angaben – für Eigenschaften, die an anderer Stelle schon verarbeitet wurden. */
function without(r: Reader, keys: readonly string[]): Reader {
  const data: Json = {};
  for (const key of Object.keys(r.data)) if (!keys.includes(key)) data[key] = r.data[key];
  return new Reader(data, r.path);
}

function readScale(r: Reader, key: string): Vec3 | undefined {
  const value = r.raw(key);
  if (value === undefined) return undefined;
  const rule = { above: 0, max: 1000 };
  if (typeof value === 'number') {
    const s = checkNumber(value, r.label(key), rule);
    return [s, s, s];
  }
  return checkVec3(value, r.label(key), rule);
}

const KEY_WRITE = { keyAnimated: true } as const;

/** Schreibt animierbare Werte; animierte Kanäle erhalten einen Keyframe am aktuellen Frame. */
function write(label: string, writes: ChannelWrite[]): void {
  if (writes.length > 0) writeChannels(label, writes, undefined, KEY_WRITE);
}

// ---------------------------------------------------------------------------
// Eigenschaften von Objekten
// ---------------------------------------------------------------------------

function applyParent(id: string, r: Reader): void {
  const doc = state().doc;
  const node = doc.nodes[id];
  const parentRef = r.string('parent_id', { allowEmpty: true });
  const jointArg = r.enum('attach_joint', [...JOINT_IDS, 'none'] as const);
  let parentId = node.parentId;
  if (parentRef !== undefined) parentId = parentRef === '' ? null : resolveNode(doc, parentRef, r.label('parent_id')).id;
  if (parentId === id) throw new ToolError(`„${r.label('parent_id')}“: Ein Objekt kann nicht sein eigenes Elternobjekt sein.`);
  if (parentId && isAncestor(doc, id, parentId)) {
    throw new ToolError(`„${r.label('parent_id')}“: „${doc.nodes[parentId].name}“ liegt selbst unter „${node.name}“ und kann deshalb nicht dessen Elternobjekt werden.`);
  }
  // Ein neues Elternobjekt löst die Bindung an ein Gelenk, sofern nicht wieder eines genannt ist.
  let joint: JointId | null = parentId === node.parentId ? (node.parentJoint ?? null) : null;
  if (jointArg !== undefined) joint = jointArg === 'none' ? null : jointArg;
  if (joint && (!parentId || doc.nodes[parentId].type !== 'figure')) {
    throw new ToolError(`„${r.label('attach_joint')}“ setzt eine Figur als Elternobjekt voraus (parent_id).${parentId ? ` ${describeKind(doc.nodes[parentId])}.` : ''}`);
  }
  if (parentId === node.parentId && joint === (node.parentJoint ?? null)) return;
  moveNode(id, parentId, undefined, joint);
}

function shapeOf(node: SceneNode): ShapeDef | null {
  if (node.type === 'primitive') return PRIMITIVES[node.shape];
  if (node.type === 'prop') return PROPS[node.kind];
  return null;
}

/** Liest Abmessungen und prüft sie gegen die Grenzen der Form. */
function readParams(def: ShapeDef, current: Record<string, number>, params: Reader): Record<string, number> {
  params.only(def.params.map((p) => p.key));
  const next = { ...current };
  for (const p of def.params) {
    const value = params.number(p.key, { min: p.min, max: p.max, integer: p.integer });
    if (value !== undefined) next[p.key] = value;
  }
  return sanitizeParams(def, next);
}

function applyParams(id: string, params: Reader): void {
  const node = nodeOf(id);
  const def = shapeOf(node);
  if (!def || (node.type !== 'primitive' && node.type !== 'prop')) {
    throw new ToolError(`${describeKind(node)} und hat keine Abmessungen („${params.path}“). Abmessungen haben Grundformen und Requisiten.`);
  }
  const next = readParams(def, node.params, params);
  updateNode<PrimitiveNode | PropNode>(id, 'Abmessungen ändern', (n) => {
    n.params = next;
  });
}

function applyMaterial(id: string, material: Reader | undefined, color: string | undefined): void {
  const node = nodeOf(id);
  if (node.type !== 'primitive' && node.type !== 'prop' && node.type !== 'figure') {
    throw new ToolError(`${describeKind(node)} und hat kein einstellbares Material. Material haben Grundformen, Requisiten und Figuren.`);
  }
  material?.only(['color', 'roughness', 'metalness', 'opacity', 'emissive', 'emissive_intensity']);
  const patch: Partial<MaterialSpec> = {};
  if (color !== undefined) patch.color = color;
  if (material) {
    const own = material.color('color');
    if (own !== undefined) patch.color = own;
    const roughness = material.number('roughness', { min: 0, max: 1 });
    if (roughness !== undefined) patch.roughness = roughness;
    const metalness = material.number('metalness', { min: 0, max: 1 });
    if (metalness !== undefined) patch.metalness = metalness;
    const opacity = material.number('opacity', { min: 0.05, max: 1 });
    if (opacity !== undefined) patch.opacity = opacity;
    const emissive = material.color('emissive');
    if (emissive !== undefined) patch.emissive = emissive;
    const emissiveIntensity = material.number('emissive_intensity', { min: 0, max: 5 });
    if (emissiveIntensity !== undefined) patch.emissiveIntensity = emissiveIntensity;
  }
  if (Object.keys(patch).length === 0) return;
  updateNode<PrimitiveNode | PropNode | FigureNode>(id, 'Material ändern', (n) => {
    Object.assign(n.material, patch);
  });
}

/** Drehung im Koordinatensystem des Elternobjekts, mit der das Objekt von `from` auf `to` blickt (−Z voraus). */
function localLookAt(doc: ProjectDoc, id: string, from: Vec3, to: Vec3, roll = 0): Quat {
  const world = lookAtQuat(from, to, roll);
  if (!doc.nodes[id]?.parentId) return world;
  const parentQuat = new Quaternion();
  getParentWorldMatrix(doc, id).decompose(new Vector3(), parentQuat, new Vector3());
  return fromQuaternion(parentQuat.invert().multiply(new Quaternion(world[0], world[1], world[2], world[3])).normalize());
}

function applyLight(id: string, light: Reader | undefined, color: string | undefined, castShadow: boolean | undefined): void {
  const node = nodeOf(id);
  if (node.type !== 'light') throw new ToolError(`${describeKind(node)}; die Angaben unter „${light?.path ?? 'light'}“ gelten nur für Lichter.`);
  light?.only(['kind', 'color', 'intensity', 'angle_deg', 'penumbra', 'distance', 'cast_shadow', 'shadow_softness', 'look_at']);
  const kindArg = light?.enum('kind', LIGHT_KINDS);
  const kind = kindArg ? (kindArg.slice('light_'.length) as LightKind) : undefined;
  const lightColor = light?.color('color') ?? color;
  const angle = light?.number('angle_deg', { min: 2, max: 170 });
  const penumbra = light?.number('penumbra', { min: 0, max: 1 });
  const distance = light?.number('distance', { min: 0, max: 500 });
  const shadow = light?.boolean('cast_shadow') ?? castShadow;
  const softness = light?.number('shadow_softness', { min: 0, max: 20 });
  updateNode<LightNode>(id, 'Licht ändern', (n) => {
    if (kind && kind !== n.kind) {
      // Wie im Inspektor: Die Einheiten der Stärke unterscheiden sich je Lichtart.
      if (n.kind === 'directional' && kind !== 'directional') n.intensity = kind === 'spot' ? 160 : 60;
      if (n.kind !== 'directional' && kind === 'directional') n.intensity = 2.2;
      n.kind = kind;
    }
    if (lightColor !== undefined) n.color = lightColor;
    if (angle !== undefined) n.angle = angle;
    if (penumbra !== undefined) n.penumbra = penumbra;
    if (distance !== undefined) n.distance = distance;
    if (shadow !== undefined) n.castShadow = shadow;
    if (softness !== undefined) n.shadowSoftness = softness;
  });
  const intensity = light?.number('intensity', { min: 0, max: 5000 });
  if (intensity !== undefined) write('Lichtstärke ändern', [{ nodeId: id, channel: 'intensity', value: intensity }]);
  const lookAt = light?.vec3('look_at', POSITION_RANGE);
  if (lookAt) {
    if ((nodeOf(id) as LightNode).kind === 'point') {
      throw new ToolError(`„${light?.label('look_at')}“: Ein Punktlicht strahlt in alle Richtungen und lässt sich nicht ausrichten.`);
    }
    const evaluated = evaluatedDoc(state());
    write('Licht ausrichten', [{ nodeId: id, channel: 'rotation', value: localLookAt(evaluated, id, worldPositionOf(evaluated, id), lookAt) }]);
  }
}

const PROPORTION_ARGS: Record<string, keyof FigureProportions> = {
  height: 'height',
  leg_length: 'legLength',
  torso_length: 'torsoLength',
  arm_length: 'armLength',
  shoulder_width: 'shoulderWidth',
  hip_width: 'hipWidth',
  head_size: 'headSize',
  bulk: 'bulk',
};

function applyFigure(id: string, figure: Reader): void {
  const node = nodeOf(id);
  if (node.type !== 'figure') throw new ToolError(`${describeKind(node)}; die Angaben unter „${figure.path}“ gelten nur für Standardfiguren.`);
  figure.only([...Object.keys(PROPORTION_ARGS), 'joint_color']);
  const patch: Partial<FigureProportions> = {};
  for (const [arg, key] of Object.entries(PROPORTION_ARGS)) {
    const value = figure.number(arg, { min: PROPORTION_LIMITS[key][0], max: PROPORTION_LIMITS[key][1] });
    if (value !== undefined) patch[key] = value;
  }
  if (Object.keys(patch).length > 0) setFigureProportions(id, patch);
  const jointColor = figure.color('joint_color');
  if (jointColor !== undefined) {
    updateNode<FigureNode>(id, 'Gelenkfarbe ändern', (n) => {
      n.jointColor = jointColor;
    });
  }
}

function applyClip(id: string, clip: Reader): void {
  const node = nodeOf(id);
  if (node.type !== 'asset') throw new ToolError(`${describeKind(node)}; die Angaben unter „${clip.path}“ gelten nur für importierte Modelle.`);
  clip.only(['name', 'start_s', 'speed', 'loop', 'weight', 'fade_in_s', 'fade_out_s', 'duration_s']);
  const record = state().doc.assets[node.assetId];
  const patch: Partial<ClipPlayback> = {};
  const name = clip.string('name', { allowEmpty: true });
  if (name !== undefined) {
    if (name === '') {
      patch.clip = null;
    } else {
      const clips = record?.clips ?? [];
      const found = clips.find((c) => c.name === name) ?? clips.find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (!found) {
        throw new ToolError(
          clips.length > 0
            ? `„${clip.label('name')}“: Das Modell „${record?.name ?? node.name}“ hat keinen Clip „${name}“. Vorhanden: ${clips.map((c) => c.name).join(', ')}.`
            : `„${clip.label('name')}“: Das Modell „${record?.name ?? node.name}“ enthält keine Animationsclips.`,
        );
      }
      patch.clip = found.name;
    }
  }
  const start = clip.number('start_s', { min: -MAX_DURATION, max: MAX_DURATION });
  if (start !== undefined) patch.start = start;
  const speed = clip.number('speed', { min: 0.01, max: 20 });
  if (speed !== undefined) patch.speed = speed;
  const loop = clip.boolean('loop');
  if (loop !== undefined) patch.loop = loop;
  const weight = clip.number('weight', { min: 0, max: 1 });
  if (weight !== undefined) patch.weight = weight;
  const fadeIn = clip.number('fade_in_s', { min: 0, max: MAX_DURATION });
  if (fadeIn !== undefined) patch.fadeIn = fadeIn;
  const fadeOut = clip.number('fade_out_s', { min: 0, max: MAX_DURATION });
  if (fadeOut !== undefined) patch.fadeOut = fadeOut;
  const duration = clip.number('duration_s', { min: 0, max: MAX_DURATION });
  if (duration !== undefined) patch.duration = duration === 0 ? null : duration;
  if (Object.keys(patch).length === 0) return;
  updateNode<AssetNode>(id, 'Clip-Wiedergabe ändern', (n) => {
    Object.assign(n.playback, patch);
  });
}

/** Stellt ein Objekt mit seiner Unterseite auf einen Punkt in Weltkoordinaten. */
function placeOnFloor(id: string, point: Vec3): void {
  // Die Unterseite wird an der dargestellten Geometrie gemessen. Während die 3D-Ansicht einen
  // Export rendert, ginge das nur geschätzt – dann lieber eine klare Meldung als eine falsche Höhe.
  if (getController() && isEngineBusy()) {
    throw new ToolError(`floor_position lässt sich gerade nicht berechnen: ${engineUnavailableReason()} Bitte danach wiederholen oder position angeben.`);
  }
  const offset = undersideOffset(id);
  const evaluated = evaluatedDoc(state());
  write('Auf Punkt stellen', [{ nodeId: id, channel: 'position', value: worldToParent(evaluated, id, [point[0], point[1] + offset, point[2]]) }]);
}

/** Wendet die gemeinsamen Eigenschaften von add_objects und update_objects an. */
function applyObjectProps(id: string, r: Reader): void {
  const name = r.string('name', { max: 120 });
  if (name !== undefined) renameNode(id, name);

  if (r.has('parent_id') || r.has('attach_joint')) applyParent(id, r);

  const params = r.object('params');
  if (params) applyParams(id, params);

  const position = r.vec3('position', POSITION_RANGE);
  const floor = r.vec3('floor_position', POSITION_RANGE);
  if (position && floor) throw new ToolError(`„${r.label('position')}“ und „${r.label('floor_position')}“ schließen einander aus – bitte nur eines angeben.`);
  const rotation = r.vec3('rotation_deg', ANGLE_RANGE);
  const scale = readScale(r, 'scale');
  const writes: ChannelWrite[] = [];
  if (position) writes.push({ nodeId: id, channel: 'position', value: position });
  if (rotation) {
    const node = nodeOf(id);
    if (node.type === 'camera' && node.useTarget) {
      throw new ToolError(`„${r.label('rotation_deg')}“: Die Kamera „${node.name}“ blickt auf einen Zielpunkt; ihre Drehung ergibt sich daraus. Mit set_camera lässt sich der Zielpunkt versetzen (target) oder abschalten (use_target: false).`);
    }
    writes.push({ nodeId: id, channel: 'rotation', value: quatFromEulerDeg(rotation[0], rotation[1], rotation[2]) });
  }
  if (scale) {
    const node = nodeOf(id);
    if (node.type === 'light' || node.type === 'camera') throw new ToolError(`„${r.label('scale')}“: ${describeKind(node)} und lässt sich nicht skalieren.`);
    writes.push({ nodeId: id, channel: 'scale', value: scale });
  }
  write('Transformieren', writes);

  const visible = r.boolean('visible');
  if (visible !== undefined && visible !== nodeOf(id).visible) setNodeFlag([id], 'visible', visible);
  const locked = r.boolean('locked');
  if (locked !== undefined && locked !== nodeOf(id).locked) setNodeFlag([id], 'locked', locked);

  const color = r.color('color');
  const material = r.object('material');
  const light = r.object('light');
  const cast = r.boolean('cast_shadow');
  const receive = r.boolean('receive_shadow');
  const isLight = nodeOf(id).type === 'light';
  if (material || (color !== undefined && !isLight)) applyMaterial(id, material, color);
  if (isLight) {
    if (receive !== undefined) throw new ToolError(`„${r.label('receive_shadow')}“: ${describeKind(nodeOf(id))} und empfängt keine Schatten.`);
    if (light || color !== undefined || cast !== undefined) applyLight(id, light, color, cast);
  } else {
    if (light) applyLight(id, light, undefined, undefined);
    if (cast !== undefined || receive !== undefined) {
      const node = nodeOf(id);
      if (node.type !== 'primitive' && node.type !== 'prop' && node.type !== 'asset') {
        throw new ToolError(`${describeKind(node)}; Schattenwurf lässt sich nur bei Grundformen, Requisiten, importierten Modellen und Lichtern einstellen.`);
      }
      updateNode<PrimitiveNode | PropNode | AssetNode>(id, 'Schatten ändern', (n) => {
        if (cast !== undefined) n.castShadow = cast;
        if (receive !== undefined) n.receiveShadow = receive;
      });
    }
  }

  const figure = r.object('figure');
  if (figure) applyFigure(id, figure);
  const clip = r.object('clip');
  if (clip) applyClip(id, clip);

  // Zuletzt, weil die Unterseite von Abmessungen, Skalierung, Drehung und Körperbau abhängt.
  if (floor) placeOnFloor(id, floor);
}

// ---------------------------------------------------------------------------
// Kameras
// ---------------------------------------------------------------------------

function cameraOf(id: string): CameraNode {
  const node = nodeOf(id);
  if (node.type !== 'camera') throw new ToolError(`${describeKind(node)}, keine Kamera.`);
  return node;
}

/** Schaltet zwischen Zielpunkt und freier Drehung um – wie der Schalter im Inspektor. */
function setUseTarget(id: string, useTarget: boolean): void {
  if (cameraOf(id).useTarget === useTarget) return;
  updateNode<CameraNode>(id, 'Zielpunkt umschalten', (n) => {
    if (useTarget) {
      const f = rotateVec3(n.transform.rotation as Quat, [0, 0, -1]);
      const p = n.transform.position;
      n.target = [p[0] + f[0] * 5, p[1] + f[1] * 5, p[2] + f[2] * 5];
      n.roll = 0;
    } else {
      n.transform.rotation = lookAtQuat(n.transform.position as Vec3, n.target as Vec3, n.roll);
    }
    n.useTarget = useTarget;
  });
}

/** Wendet die Kameraangaben von set_camera und add_objects an. */
function applyCamera(id: string, r: Reader): void {
  const target = r.vec3('target', POSITION_RANGE);
  const lookAtId = r.string('look_at_id');
  const rotation = r.vec3('rotation_deg', ANGLE_RANGE);
  const useTargetArg = r.boolean('use_target');
  if (target && lookAtId !== undefined) throw new ToolError(`„${r.label('target')}“ und „${r.label('look_at_id')}“ schließen einander aus – bitte nur eines angeben.`);
  if (rotation && (target || lookAtId !== undefined)) throw new ToolError(`„${r.label('rotation_deg')}“ lässt sich nicht mit einem Zielpunkt (target, look_at_id) verbinden.`);
  if (rotation && useTargetArg === true) throw new ToolError(`„${r.label('rotation_deg')}“ wirkt nur ohne Zielpunkt – bitte use_target weglassen oder auf false setzen.`);

  if (r.boolean('from_editor_view')) {
    const view = getController()?.getEditorView();
    if (!view) throw new ToolError('Die 3D-Ansicht des Editors ist noch nicht bereit; die Editoransicht lässt sich gerade nicht übernehmen.');
    const evaluated = evaluatedDoc(state());
    const position = worldToParent(evaluated, id, view.position);
    if (cameraOf(id).useTarget) {
      write('Kamera auf Editoransicht setzen', [
        { nodeId: id, channel: 'position', value: position },
        { nodeId: id, channel: 'target', value: [...view.target] },
      ]);
    } else {
      write('Kamera auf Editoransicht setzen', [
        { nodeId: id, channel: 'position', value: position },
        { nodeId: id, channel: 'rotation', value: localLookAt(evaluated, id, view.position, view.target) },
      ]);
    }
  }

  const position = r.vec3('position', POSITION_RANGE);
  if (position) write('Kamera versetzen', [{ nodeId: id, channel: 'position', value: worldToParent(evaluatedDoc(state()), id, position) }]);

  let aim: Vec3 | undefined = target;
  if (lookAtId !== undefined) {
    const evaluated = evaluatedDoc(state());
    const other = resolveNode(evaluated, lookAtId, r.label('look_at_id'));
    if (other.id === id) throw new ToolError(`„${r.label('look_at_id')}“: Eine Kamera kann nicht auf sich selbst blicken.`);
    aim = centerOf(evaluated, other.id);
  }

  const useTarget = useTargetArg ?? (aim ? true : rotation ? false : cameraOf(id).useTarget);
  setUseTarget(id, useTarget);
  if (useTarget) {
    if (aim) write('Zielpunkt ändern', [{ nodeId: id, channel: 'target', value: aim }]);
  } else if (rotation) {
    write('Kamera drehen', [{ nodeId: id, channel: 'rotation', value: quatFromEulerDeg(rotation[0], rotation[1], rotation[2]) }]);
  } else if (aim) {
    // Frei drehbare Kamera einmalig auf den Punkt richten.
    const evaluated = evaluatedDoc(state());
    write('Kamera ausrichten', [{ nodeId: id, channel: 'rotation', value: localLookAt(evaluated, id, worldPositionOf(evaluated, id), aim) }]);
  }

  const fov = r.number('fov_deg', { min: 1, max: 150 });
  const focal = r.number('focal_length_mm', { min: 4, max: 1200 });
  if (fov !== undefined && focal !== undefined) throw new ToolError(`„${r.label('fov_deg')}“ und „${r.label('focal_length_mm')}“ schließen einander aus – bitte nur eines angeben.`);
  const nextFov = fov ?? (focal !== undefined ? focalLengthToFov(focal) : undefined);
  if (nextFov !== undefined) write('Sichtfeld ändern', [{ nodeId: id, channel: 'fov', value: Math.min(150, Math.max(1, nextFov)) }]);

  const roll = r.number('roll_deg', { min: -180, max: 180 });
  if (roll !== undefined && !cameraOf(id).useTarget) {
    throw new ToolError(`„${r.label('roll_deg')}“ wirkt nur bei einer Kamera mit Zielpunkt. Bei einer frei drehbaren Kamera steckt die Neigung in rotation_deg (Z-Achse).`);
  }
  const projection = r.enum('projection', ['perspective', 'orthographic'] as const);
  const orthoHeight = r.number('ortho_height', { min: 0.05, max: 500 });
  const near = r.number('near', { min: 0.001, max: 100 });
  const far = r.number('far', { min: 1, max: 10000 });
  if (roll !== undefined || projection !== undefined || orthoHeight !== undefined || near !== undefined || far !== undefined) {
    const current = cameraOf(id);
    if ((near ?? current.near) >= (far ?? current.far)) throw new ToolError('Die nahe Sichtgrenze (near) muss kleiner sein als die ferne (far).');
    updateNode<CameraNode>(id, 'Kamera ändern', (n) => {
      if (roll !== undefined) n.roll = roll;
      if (projection !== undefined) n.projection = projection;
      if (orthoHeight !== undefined) n.orthoHeight = orthoHeight;
      if (near !== undefined) n.near = near;
      if (far !== undefined) n.far = far;
    });
  }

  if (r.boolean('make_active') || r.boolean('look_through')) {
    if (state().doc.activeCameraId !== id) setActiveCamera(id);
  }
}

function describeCameraBrief(id: string): Json {
  const s = state();
  const evaluated = evaluatedDoc(s);
  const node = evaluated.nodes[id] as CameraNode;
  const out: Json = {
    id,
    name: node.name,
    active: s.doc.activeCameraId === id,
    position: roundVec3(worldPositionOf(evaluated, id)),
    use_target: node.useTarget,
    fov_deg: round(node.fov, 2),
    projection: node.projection,
  };
  if (node.useTarget) out.target = roundVec3(node.target);
  return out;
}

// ---------------------------------------------------------------------------
// Werkzeuge: Objekte
// ---------------------------------------------------------------------------

function addObject(spec: Reader): string {
  spec.only(['kind', 'asset_id', 'pose', ...OBJECT_KEYS, ...CAMERA_KEYS]);
  const kind = spec.enum('kind', OBJECT_KINDS);
  if (kind === undefined) throw new ToolError(`„${spec.label('kind')}“ fehlt. Möglich sind: ${OBJECT_KINDS.join(', ')}.`);
  const doc = state().doc;
  const name = spec.string('name', { max: 120 });
  const isCamera = kind === 'camera';
  if (!isCamera) {
    const cameraOnly = CAMERA_KEYS.filter((key) => spec.has(key));
    if (cameraOnly.length > 0) throw new ToolError(`„${spec.label(cameraOnly[0])}“ gilt nur für Kameras (kind: camera), nicht für ${kind}.`);
  }
  if (kind !== 'figure' && spec.has('pose')) throw new ToolError(`„${spec.label('pose')}“ gilt nur für Figuren (kind: figure), nicht für ${kind}.`);
  if (kind !== 'asset' && spec.has('asset_id')) throw new ToolError(`„${spec.label('asset_id')}“ gilt nur für importierte Modelle (kind: asset), nicht für ${kind}.`);

  let node: SceneNode;
  if (kind === 'figure') {
    const poseId = spec.string('pose') ?? DEFAULT_POSE_ID;
    if (!POSE_PRESETS.some((p) => p.id === poseId)) {
      throw new ToolError(`„${spec.label('pose')}“: Es gibt keine Posenvorlage „${poseId}“. Möglich sind: ${POSE_PRESETS.map((p) => p.id).join(', ')}.`);
    }
    node = makeFigure(name ?? 'Figur', poseId);
  } else if ((PRIMITIVE_KINDS as string[]).includes(kind)) {
    node = makePrimitive(kind as PrimitiveShape, name);
  } else if ((PROP_KINDS as string[]).includes(kind)) {
    node = makeProp(kind as PropKind, name);
  } else if (kind.startsWith('light_')) {
    node = makeLight(kind.slice('light_'.length) as LightKind, name);
  } else if (isCamera) {
    node = makeCamera(name ?? 'Kamera');
  } else if (kind === 'group') {
    node = makeGroup(name ?? 'Gruppe');
  } else {
    const assetRef = spec.string('asset_id');
    if (assetRef === undefined) throw new ToolError(`„${spec.label('asset_id')}“ fehlt: Für kind = asset muss das importierte Modell genannt werden (Kennung oder Name, siehe get_scene).`);
    node = makeAssetInstance(resolveAsset(doc, assetRef, spec.label('asset_id')), name);
  }

  // Abmessungen schon vor dem Platzieren, damit das Objekt in der richtigen Höhe aufsteht.
  const params = spec.object('params');
  if (params) {
    const def = shapeOf(node);
    if (!def || (node.type !== 'primitive' && node.type !== 'prop')) throw new ToolError(`„${params.path}“: ${kind} hat keine Abmessungen. Abmessungen haben Grundformen und Requisiten.`);
    node.params = readParams(def, node.params, params);
  }

  // Elternobjekt und Gelenk gleich beim Einfügen; position gilt dann bezogen auf das Elternobjekt.
  const parentRef = spec.string('parent_id', { allowEmpty: true });
  const parent = parentRef ? resolveNode(doc, parentRef, spec.label('parent_id')) : null;
  const jointArg = spec.enum('attach_joint', [...JOINT_IDS, 'none'] as const);
  if (jointArg !== undefined && jointArg !== 'none') {
    if (!parent || parent.type !== 'figure') throw new ToolError(`„${spec.label('attach_joint')}“ setzt eine Figur als Elternobjekt voraus (parent_id).`);
    node.parentJoint = jointArg;
  }

  const position = spec.vec3('position', POSITION_RANGE);
  const floor = spec.vec3('floor_position', POSITION_RANGE);
  if (position && floor) throw new ToolError(`„${spec.label('position')}“ und „${spec.label('floor_position')}“ schließen einander aus – bitte nur eines angeben.`);
  const fixedPlace = node.type === 'light' || node.type === 'camera' || node.type === 'group';
  let id: string;
  if (position) id = addNode(node, { parentId: parent?.id ?? null, position, select: false });
  else if (parent) id = addNode(node, { parentId: parent.id, position: [0, 0, 0], select: false });
  else if (fixedPlace || floor) id = addNode(node, { keepTransform: true, select: false });
  else id = addNode(node, { select: false });

  // Bei Kameras gehört die Drehung zu den Kameraangaben (Zielpunkt oder frei drehbar).
  applyObjectProps(id, without(spec, ['kind', 'asset_id', 'pose', 'name', 'position', 'parent_id', 'attach_joint', 'params', ...CAMERA_KEYS, ...(isCamera ? ['rotation_deg'] : [])]));
  if (isCamera) applyCamera(id, new Reader(Object.fromEntries(['rotation_deg', ...CAMERA_KEYS].map((key) => [key, spec.data[key]])), spec.path));
  return id;
}

function addObjects(r: Reader): ToolAnswer {
  r.only(['objects', 'select']);
  const specs = r.requireObjects('objects', { min: 1, max: 50 });
  const created = specs.map((spec) => addObject(spec));
  if (r.boolean('select')) select(created);
  return answer({ created: created.map(summary) });
}

function updateObjects(r: Reader): ToolAnswer {
  r.only(['updates']);
  const updates = r.requireObjects('updates', { min: 1, max: 100 });
  const touched: string[] = [];
  for (const update of updates) {
    update.only(['id', ...OBJECT_KEYS]);
    const node = resolveNode(state().doc, update.requireString('id'), update.label('id'));
    if (update.keys().length === 1) throw new ToolError(`„${update.path}“ nennt nur das Objekt, aber keine Eigenschaft, die sich ändern soll.`);
    applyObjectProps(node.id, without(update, ['id']));
    if (!touched.includes(node.id)) touched.push(node.id);
  }
  return answer({ updated: touched.map(summary) });
}

function requireIds(r: Reader, max: number): SceneNode[] {
  const refs = r.strings('ids', { min: 1, max });
  if (!refs) throw new ToolError('„ids“ fehlt.');
  return resolveNodes(state().doc, refs);
}

function deleteObjects(r: Reader): ToolAnswer {
  r.only(['ids']);
  const nodes = requireIds(r, 100);
  const doc = state().doc;
  const locked = nodes.filter((node) => isEffectivelyLocked(doc, node.id));
  const free = nodes.filter((node) => !locked.includes(node));
  deleteNodes(free.map((node) => node.id));
  const out: Json = { deleted: free.map(brief) };
  if (locked.length > 0) {
    out.skipped_locked = locked.map(brief);
    out.note = 'Gesperrte Objekte wurden nicht gelöscht. Zum Löschen zuerst mit update_objects entsperren (locked: false).';
  }
  return answer(out);
}

function duplicateObjects(r: Reader): ToolAnswer {
  r.only(['ids', 'offset', 'count']);
  const nodes = requireIds(r, 50);
  const offset = r.vec3('offset', POSITION_RANGE);
  const count = r.number('count', { min: 1, max: 20, integer: true });
  const created = duplicateNodesById(
    nodes.map((node) => node.id),
    { offset, count },
  );
  return answer({ created: created.map(summary) });
}

function groupObjects(r: Reader): ToolAnswer {
  r.only(['ids', 'name']);
  const nodes = requireIds(r, 100);
  const groupId = groupNodesById(
    nodes.map((node) => node.id),
    r.string('name', { max: 120 }),
  );
  if (!groupId) throw new ToolError('Die Objekte ließen sich nicht gruppieren.');
  const group = nodeOf(groupId);
  return answer({ group: summary(groupId), members: group.children.map((id) => brief(nodeOf(id))) });
}

function ungroupObjects(r: Reader): ToolAnswer {
  r.only(['ids']);
  const nodes = requireIds(r, 100);
  const wrong = nodes.find((node) => node.type !== 'group');
  if (wrong) throw new ToolError(`${describeKind(wrong)}, keine Gruppe – auflösen lassen sich nur Gruppen.`);
  const released = ungroupNodesById(nodes.map((node) => node.id));
  return answer({ released: released.filter((id) => state().doc.nodes[id]).map(summary) });
}

function selectObjects(r: Reader): ToolAnswer {
  r.only(['ids', 'focus', 'view', 'pose_mode']);
  const refs = r.strings('ids', { max: 100 });
  const view = r.enum('view', ['editor', 'camera'] as const);
  const poseMode = r.boolean('pose_mode');
  const focus = r.boolean('focus');
  if (refs) {
    const nodes = resolveNodes(state().doc, refs);
    if (nodes.length === 0) clearSelection();
    else select(nodes.map((node) => node.id));
  }
  if (view !== undefined) {
    if (view === 'camera' && !state().doc.activeCameraId) throw new ToolError('Es gibt keine Ausgabekamera. Mit add_objects (kind: camera) lässt sich eine anlegen.');
    setViewMode(view);
  }
  if (poseMode !== undefined) {
    const s = state();
    if (poseMode && !s.selection.some((id) => isPosable(s.doc, s.doc.nodes[id]))) {
      throw new ToolError('Der Pose-Modus braucht eine ausgewählte Figur oder ein importiertes Modell mit Skelett (ids).');
    }
    setPoseMode(poseMode);
  }
  if (focus) {
    const controller = getController();
    // Im Hintergrund-Tab läuft die Zeichenschleife nicht – deshalb direkt statt als Auftrag an sie.
    if (controller && syncEngine()) controller.focusSelection();
    else requestFocus();
  }
  const s = state();
  return answer({ selection: s.selection.filter((id) => s.doc.nodes[id]).map((id) => brief(s.doc.nodes[id])), view: s.viewMode, pose_mode: s.poseMode });
}

// ---------------------------------------------------------------------------
// Werkzeuge: Szene
// ---------------------------------------------------------------------------

function applyOutput(output: Reader): void {
  output.only(['width', 'height', 'aspect']);
  const width = output.number('width', { min: 16, max: 8192, integer: true });
  const height = output.number('height', { min: 16, max: 8192, integer: true });
  const aspectArg = output.enum('aspect', ['16:9', '9:16', '1:1', 'custom'] as const);
  const current = state().doc.output;
  const aspect = aspectArg ?? current.aspect;
  if (width === undefined && height === undefined) {
    if (aspectArg !== undefined && aspectArg !== current.aspect) setOutputAspect(aspectArg);
    return;
  }
  if (aspect === 'custom') {
    if (aspectArg === 'custom' && current.aspect !== 'custom') setOutputAspect('custom');
    setOutputSize(width ?? current.width, height ?? current.height);
    return;
  }
  if (width !== undefined && height !== undefined) {
    const fits = Math.abs(width / height / ASPECT_RATIO[aspect] - 1) < 0.045;
    if (!fits) {
      if (aspectArg !== undefined) {
        throw new ToolError(`„${output.path}“: ${width} × ${height} passt nicht zum Seitenverhältnis ${aspect}. Entweder nur eine Seite angeben oder aspect: custom verwenden.`);
      }
      // Ausdrücklich genannte Größe geht vor: Das Seitenverhältnis wird frei.
      setOutputAspect('custom');
    } else if (aspect !== current.aspect) {
      setOutputAspect(aspect);
    }
    setOutputSize(width, height);
    return;
  }
  if (aspect !== current.aspect) setOutputAspect(aspect);
  const [w, h] = sizeForAspect(aspect, width !== undefined ? { width } : { height });
  setOutputSize(w, h);
}

function updateScene(r: Reader): ToolAnswer {
  r.only(['project_name', 'output', 'background', 'ground', 'lighting', 'render']);
  if (r.keys().length === 0) throw new ToolError('Es ist keine Einstellung angegeben. Möglich sind: project_name, output, background, ground, lighting, render.');
  const projectName = r.string('project_name', { max: 120 });
  if (projectName !== undefined) renameProject(projectName);
  const output = r.object('output');
  if (output) applyOutput(output);

  const background = r.object('background');
  if (background) {
    background.only(['mode', 'color', 'color_top', 'color_bottom']);
    const mode = background.enum('mode', ['color', 'gradient'] as const);
    const color = background.color('color');
    const top = background.color('color_top');
    const bottom = background.color('color_bottom');
    updateDoc('Hintergrund ändern', (d) => {
      const b = d.environment.background;
      if (mode !== undefined) b.mode = mode;
      if (color !== undefined) b.color = color;
      if (top !== undefined) b.colorTop = top;
      if (bottom !== undefined) b.colorBottom = bottom;
    });
  }
  const ground = r.object('ground');
  if (ground) {
    ground.only(['mode', 'color', 'roughness', 'size']);
    const mode = ground.enum('mode', ['solid', 'shadow', 'none'] as const);
    const color = ground.color('color');
    const roughness = ground.number('roughness', { min: 0, max: 1 });
    const size = ground.number('size', { min: 2, max: 400 });
    updateDoc('Boden ändern', (d) => {
      const g = d.environment.ground;
      if (mode !== undefined) g.mode = mode;
      if (color !== undefined) g.color = color;
      if (roughness !== undefined) g.roughness = roughness;
      if (size !== undefined) g.size = size;
    });
  }
  const lighting = r.object('lighting');
  if (lighting) {
    lighting.only(['studio_intensity', 'ambient_intensity', 'ambient_sky', 'ambient_ground']);
    const studio = lighting.number('studio_intensity', { min: 0, max: 4 });
    const ambient = lighting.number('ambient_intensity', { min: 0, max: 4 });
    const sky = lighting.color('ambient_sky');
    const groundColor = lighting.color('ambient_ground');
    updateDoc('Grundlicht ändern', (d) => {
      if (studio !== undefined) d.environment.envIntensity = studio;
      if (ambient !== undefined) d.environment.ambientIntensity = ambient;
      if (sky !== undefined) d.environment.ambientSky = sky;
      if (groundColor !== undefined) d.environment.ambientGround = groundColor;
    });
  }
  const render = r.object('render');
  if (render) {
    render.only(['quality', 'display_mode', 'clay_color', 'tone_mapping', 'exposure', 'shadows', 'contact_shadows']);
    const quality = render.enum('quality', ['draft', 'standard', 'high'] as const);
    const displayMode = render.enum('display_mode', ['original', 'clay'] as const);
    const clayColor = render.color('clay_color');
    const toneMapping = render.enum('tone_mapping', ['neutral', 'aces', 'agx', 'none'] as const);
    const exposure = render.number('exposure', { min: 0.05, max: 8 });
    const shadows = render.boolean('shadows');
    const contact = render.boolean('contact_shadows');
    updateDoc('Darstellung ändern', (d) => {
      if (quality !== undefined) d.render.quality = quality;
      if (displayMode !== undefined) d.render.displayMode = displayMode;
      if (clayColor !== undefined) d.render.clayColor = clayColor;
      if (toneMapping !== undefined) d.render.toneMapping = toneMapping;
      if (exposure !== undefined) d.render.exposure = exposure;
      if (shadows !== undefined) d.render.shadows = shadows;
      if (contact !== undefined) d.render.contactShadows = contact;
    });
  }
  const scene = describeScene(['environment', 'render']);
  return answer({ project: scene.project, output: scene.output, environment: scene.environment, render: scene.render });
}

// ---------------------------------------------------------------------------
// Werkzeuge: Posen
// ---------------------------------------------------------------------------

function setPose(r: Reader): ToolAnswer {
  r.only(['id', ...POSE_KEYS, 'bones', 'reset_bones']);
  const s = state();
  const node = resolveNode(s.doc, r.requireString('id'), 'id');
  const frame = currentFrame(s);
  if (node.type === 'figure') {
    if (r.has('bones') || r.has('reset_bones')) throw new ToolError(`${describeKind(node)}; bones und reset_bones gelten nur für importierte Modelle. Gelenke einer Figur setzt joints.`);
    if (r.keys().length === 1) throw new ToolError('Es ist keine Pose angegeben. Möglich sind: preset, joints, root_offset, hands, face, symmetrize, mirror, ground.');
    const base = getEffectiveValue(s.doc, node.id, 'pose', s.time, s.pending) as FigureNode['pose'];
    const built = buildPose(base, without(r, ['id']), node.proportions);
    write('Pose ändern', [{ nodeId: node.id, channel: 'pose', value: built.pose }]);
    const out: Json = { ...brief(node), frame, pose: describePose(built.pose) };
    if (findTrack(state().doc, node.id, 'pose')?.keys.length) out.keyframe_set_at_frame = frame;
    if (Object.keys(built.limited).length > 0) {
      out.limited_joints = built.limited;
      out.note = 'Die Gelenkgrenzen haben die genannten Drehungen begrenzt (Ergebnis in Grad). Mit respect_limits: false gelten die Angaben unverändert.';
    }
    return answer(out);
  }
  if (node.type === 'asset') {
    const record = s.doc.assets[node.assetId];
    const boneNames = record?.boneNames ?? [];
    const poseKeys = POSE_KEYS.filter((key) => r.has(key));
    if (poseKeys.length > 0) throw new ToolError(`${describeKind(node)}; „${poseKeys[0]}“ gilt nur für Standardfiguren. Knochen eines Modells dreht bones.`);
    if (boneNames.length === 0) throw new ToolError(`Das Modell „${node.name}“ hat kein Skelett und lässt sich nicht posieren.`);
    const reset = r.boolean('reset_bones') === true;
    const bones = r.object('bones');
    if (!bones && !reset) throw new ToolError('Es ist keine Knochendrehung angegeben (bones oder reset_bones).');
    const base = (getEffectiveValue(s.doc, node.id, 'bones', s.time, s.pending) ?? {}) as AssetNode['bonePose'];
    const pose = buildBonePose(base, bones, reset, boneNames);
    write('Knochen drehen', [{ nodeId: node.id, channel: 'bones', value: pose }]);
    const out: Json = { ...brief(node), frame, posed_bones: describeBonePose(pose) };
    if (findTrack(state().doc, node.id, 'bones')?.keys.length) out.keyframe_set_at_frame = frame;
    return answer(out);
  }
  throw new ToolError(`${describeKind(node)} und lässt sich nicht posieren. Posieren lassen sich Standardfiguren und importierte Modelle mit Skelett.`);
}

function moveLimbTool(r: Reader): ToolAnswer {
  r.only(['id', 'limb', 'position', 'relative', 'keep_feet']);
  const s = state();
  const evaluated = evaluatedDoc(s);
  const node = resolveNode(evaluated, r.requireString('id'), 'id');
  if (node.type !== 'figure') throw new ToolError(`${describeKind(node)}; move_limb bewegt Hände, Füße und Becken von Standardfiguren.`);
  const limb = r.enum('limb', LIMB_TARGETS);
  if (!limb) throw new ToolError(`„limb“ fehlt. Möglich sind: ${LIMB_TARGETS.join(', ')}.`);
  const point = r.requireVec3('position', POSITION_RANGE);
  const keepFeet = r.boolean('keep_feet') === true;
  if (keepFeet && limb !== 'pelvis') throw new ToolError('„keep_feet“ wirkt nur zusammen mit limb = pelvis.');
  const move = moveLimb(evaluated, node, limb, point, { relative: r.boolean('relative') === true, keepFeet, respectLimits: s.jointLimits });
  write('Pose ändern', [{ nodeId: node.id, channel: 'pose', value: move.pose }]);
  const out: Json = { ...brief(node), limb, frame: currentFrame(s), reached: move.reached, position: move.position, remaining_distance: move.distance };
  if (!move.reached && limb !== 'pelvis') out.note = 'Der Punkt liegt außerhalb der Reichweite; die Gliedmaße ist so weit wie möglich gestreckt. Näher herankommen lässt sich über das Becken (limb: pelvis) oder die Position der Figur.';
  return answer(out);
}

// ---------------------------------------------------------------------------
// Werkzeuge: Kameras
// ---------------------------------------------------------------------------

function setCamera(r: Reader): ToolAnswer {
  r.only(['id', 'position', 'rotation_deg', ...CAMERA_KEYS, 'look_through', 'from_editor_view']);
  const doc = state().doc;
  const ref = r.string('id');
  let node: SceneNode;
  if (ref !== undefined) {
    node = resolveNode(doc, ref, 'id');
  } else {
    const active = doc.activeCameraId ? doc.nodes[doc.activeCameraId] : undefined;
    if (!active) throw new ToolError('Es gibt keine Ausgabekamera. Mit add_objects (kind: camera) lässt sich eine anlegen; set_camera mit id und make_active: true macht eine vorhandene Kamera zur Ausgabekamera.');
    node = active;
  }
  if (node.type !== 'camera') throw new ToolError(`${describeKind(node)}, keine Kamera.`);
  if (r.keys().filter((key) => key !== 'id').length === 0) throw new ToolError('Es ist keine Einstellung angegeben, die sich ändern soll.');
  applyCamera(node.id, without(r, ['id']));
  const lookThrough = r.boolean('look_through') === true;
  if (lookThrough) setViewMode('camera');
  return answer({ camera: describeCameraBrief(node.id), view: state().viewMode });
}

// ---------------------------------------------------------------------------
// Werkzeuge: Animation
// ---------------------------------------------------------------------------

function setTimeline(r: Reader): ToolAnswer {
  r.only(['duration_s', 'fps', 'loop', 'frame', 'playing', 'auto_key']);
  if (r.keys().length === 0) throw new ToolError('Es ist keine Einstellung angegeben. Möglich sind: duration_s, fps, loop, frame, playing, auto_key.');
  const duration = r.number('duration_s', { min: MIN_DURATION, max: MAX_DURATION });
  const fps = r.number('fps', { min: MIN_FPS, max: MAX_FPS });
  const loop = r.boolean('loop');
  const patch: Partial<ProjectDoc['timeline']> = {};
  if (duration !== undefined) patch.duration = duration;
  if (fps !== undefined) patch.fps = fps;
  if (loop !== undefined) patch.loop = loop;
  if (Object.keys(patch).length > 0) setTimelineSettings(patch);
  const frame = r.number('frame', { min: 0, integer: true });
  if (frame !== undefined) {
    const last = lastFrame(state().doc.timeline);
    if (frame > last) throw new ToolError(`„frame“: Frame ${frame} liegt hinter dem Ende der Timeline (letzter Frame: ${last}). Mit duration_s lässt sie sich verlängern.`);
    setPlaying(false);
    setFrame(frame);
  }
  const autoKey = r.boolean('auto_key');
  if (autoKey !== undefined) setAutoKey(autoKey);
  const playing = r.boolean('playing');
  if (playing !== undefined) setPlaying(playing);
  return answer({ timeline: describeTimeline() });
}

/** Wert eines Kanals aus den Angaben eines Keyframe-Eintrags; undefined, wenn der Kanal nicht genannt ist. */
function keyValue(entry: Reader, channel: ChannelId, node: SceneNode, time: number, usePending: boolean): ChannelValue | undefined {
  const s = state();
  const effective = (): ChannelValue | undefined => getEffectiveValue(s.doc, node.id, channel, time, usePending ? s.pending : null);
  switch (channel) {
    case 'position':
      return entry.vec3('position', POSITION_RANGE);
    case 'rotation': {
      const euler = entry.vec3('rotation_deg', ANGLE_RANGE);
      return euler ? quatFromEulerDeg(euler[0], euler[1], euler[2]) : undefined;
    }
    case 'scale':
      return readScale(entry, 'scale');
    case 'target':
      return entry.vec3('target', POSITION_RANGE);
    case 'intensity':
      return entry.number('intensity', { min: 0, max: 5000 });
    case 'fov': {
      const fov = entry.number('fov_deg', { min: 1, max: 150 });
      const focal = entry.number('focal_length_mm', { min: 4, max: 1200 });
      if (fov !== undefined && focal !== undefined) throw new ToolError(`„${entry.label('fov_deg')}“ und „${entry.label('focal_length_mm')}“ schließen einander aus.`);
      return fov ?? (focal !== undefined ? Math.min(150, Math.max(1, focalLengthToFov(focal))) : undefined);
    }
    case 'pose': {
      const pose = entry.object('pose');
      if (!pose) return undefined;
      if (node.type !== 'figure') throw new ToolError(`„${pose.path}“: ${describeKind(node)}; Posen haben nur Standardfiguren.`);
      const base = effective() as FigureNode['pose'];
      return buildPose(base, pose, node.proportions).pose;
    }
    case 'bones': {
      const bones = entry.object('bones');
      if (!bones) return undefined;
      if (node.type !== 'asset') throw new ToolError(`„${bones.path}“: ${describeKind(node)}; Knochen haben nur importierte Modelle.`);
      const names = s.doc.assets[node.assetId]?.boneNames ?? [];
      if (names.length === 0) throw new ToolError(`„${bones.path}“: Das Modell „${node.name}“ hat kein Skelett.`);
      return buildBonePose((effective() ?? {}) as AssetNode['bonePose'], bones, false, names);
    }
  }
}

function channelHint(node: SceneNode, channel: ChannelId): string {
  if (node.type === 'camera' && channel === 'rotation') return ' Die Kamera blickt auf einen Zielpunkt – statt der Drehung wird target animiert.';
  if (node.type === 'camera' && channel === 'target') return ' Die Kamera ist frei drehbar – statt des Zielpunkts wird rotation_deg animiert (oder zuerst set_camera mit use_target: true).';
  if (node.type === 'camera' && channel === 'scale') return ' Kameras lassen sich nicht skalieren.';
  return '';
}

function setKeyframes(r: Reader): ToolAnswer {
  r.only(['keyframes', 'go_to_frame']);
  const entries = r.requireObjects('keyframes', { min: 1, max: 200 });
  const goTo = r.number('go_to_frame', { min: 0, integer: true });
  const ENTRY_KEYS = ['id', 'frame', 'position', 'rotation_deg', 'scale', 'fov_deg', 'focal_length_mm', 'target', 'intensity', 'pose', 'bones', 'channels', 'interpolation', 'ease'];
  const set: Json[] = [];
  /** Kanäle, die am aktuellen Frame einen Keyframe erhalten haben. */
  const keyedNow: string[] = [];
  for (const entry of entries) {
    entry.only(ENTRY_KEYS);
    const s = state();
    const node = resolveNode(s.doc, entry.requireString('id'), entry.label('id'));
    const frame = entry.requireNumber('frame', { min: 0, integer: true });
    const last = lastFrame(s.doc.timeline);
    if (frame > last) {
      throw new ToolError(`„${entry.label('frame')}“: Frame ${frame} liegt hinter dem Ende der Timeline (letzter Frame: ${last}). Zuerst mit set_timeline die Dauer verlängern.`);
    }
    const time = frameToTime(frame, s.doc.timeline.fps);
    const usePending = frame === currentFrame(s);
    const allowed = channelsForNode(node);
    const values = new Map<ChannelId, ChannelValue>();
    for (const channel of CHANNELS) {
      const value = keyValue(entry, channel, node, time, usePending);
      if (value === undefined) continue;
      if (!allowed.includes(channel)) {
        throw new ToolError(`„${entry.label(CHANNEL_ARGUMENT[channel])}“: ${describeKind(node)} und hat den Kanal „${channel}“ nicht. Möglich sind: ${allowed.join(', ')}.${channelHint(node, channel)}`);
      }
      values.set(channel, value);
    }
    for (const channel of entry.enums('channels', CHANNELS) ?? []) {
      if (!allowed.includes(channel)) {
        throw new ToolError(`„${entry.label('channels')}“: ${describeKind(node)} und hat den Kanal „${channel}“ nicht. Möglich sind: ${allowed.join(', ')}.${channelHint(node, channel)}`);
      }
      if (values.has(channel)) continue;
      const value = getEffectiveValue(s.doc, node.id, channel, time, usePending ? s.pending : null);
      if (value !== undefined) values.set(channel, value);
    }
    if (values.size === 0) throw new ToolError(`„${entry.path}“ nennt weder einen Wert noch channels – es gibt nichts, was als Keyframe gesetzt werden könnte.`);
    const interpolation = entry.enum('interpolation', INTERPOLATIONS);
    const easeRaw = entry.numbers('ease', {}, { length: 4 });
    if (easeRaw && interpolation !== undefined && interpolation !== 'bezier') throw new ToolError(`„${entry.label('ease')}“ wirkt nur mit interpolation = bezier.`);
    if (easeRaw && (easeRaw[0] < 0 || easeRaw[0] > 1 || easeRaw[2] < 0 || easeRaw[2] > 1)) throw new ToolError(`„${entry.label('ease')}“: x1 und x2 müssen zwischen 0 und 1 liegen.`);
    commit('Keyframes setzen', (d) => {
      const draft = d as ProjectDoc;
      const keyIds: string[] = [];
      for (const [channel, value] of values) keyIds.push(upsertKey(draft, node.id, channel, time, value));
      if (interpolation !== undefined) setKeyInterpolation(draft, keyIds, interpolation);
      if (easeRaw) setKeyEase(draft, keyIds, clampEase(easeRaw));
    });
    if (usePending) for (const channel of values.keys()) keyedNow.push(channelKey(node.id, channel));
    set.push({ ...brief(node), frame, channels: [...values.keys()] });
  }
  // Ein Keyframe am aktuellen Frame ersetzt eine dort vorgemerkte, ungesicherte Änderung.
  const stale = keyedNow.filter((key) => key in state().pending);
  if (stale.length > 0) {
    const pending = { ...state().pending };
    for (const key of stale) delete pending[key];
    useStore.setState({ pending });
  }
  if (goTo !== undefined) {
    const last = lastFrame(state().doc.timeline);
    setPlaying(false);
    setFrame(Math.min(goTo, last));
  }
  return answer({ keyframes_set: set, frame: currentFrame(state()) });
}

function deleteKeyframes(r: Reader): ToolAnswer {
  r.only(['id', 'channels', 'frames']);
  const s = state();
  const node = resolveNode(s.doc, r.requireString('id'), 'id');
  const channels = r.enums('channels', CHANNELS, { min: 1 });
  const frames = r.numbers('frames', { min: 0, integer: true }, { min: 1, max: 500 });
  const count = (): number => {
    let n = 0;
    const doc = state().doc;
    for (const id in doc.tracks) if (doc.tracks[id].nodeId === node.id) n += doc.tracks[id].keys.length;
    return n;
  };
  const before = count();
  if (frames) {
    const wanted = new Set(frames);
    const fps = s.doc.timeline.fps;
    const keyIds: string[] = [];
    for (const id in s.doc.tracks) {
      const track = s.doc.tracks[id];
      if (track.nodeId !== node.id || (channels && !channels.includes(track.channel))) continue;
      for (const key of track.keys) if (wanted.has(timeToFrame(key.time, fps))) keyIds.push(key.id);
    }
    deleteKeys(keyIds);
  } else {
    clearAnimation([node.id], channels);
  }
  const remaining: Record<string, number> = {};
  const doc = state().doc;
  for (const id in doc.tracks) {
    const track = doc.tracks[id];
    if (track.nodeId === node.id && track.keys.length > 0) remaining[track.channel] = track.keys.length;
  }
  return answer({ ...brief(node), deleted: before - count(), remaining_keyframes: remaining });
}

// ---------------------------------------------------------------------------
// Werkzeuge: Verlauf und Projekt
// ---------------------------------------------------------------------------

function history(direction: 'undo' | 'redo', r: Reader): ToolAnswer {
  r.only(['steps']);
  const steps = r.number('steps', { min: 1, max: 50, integer: true }) ?? 1;
  const labels: string[] = [];
  for (let i = 0; i < steps; i++) {
    const s = state();
    const list = direction === 'undo' ? s.past : s.future;
    const entry = list[list.length - 1];
    if (!entry) break;
    labels.push(entry.label);
    if (direction === 'undo') undo();
    else redo();
  }
  const s = state();
  const out: Json = { [direction === 'undo' ? 'undone' : 'redone']: labels, undo_steps_left: s.past.length, redo_steps_left: s.future.length };
  if (labels.length === 0) out.note = direction === 'undo' ? 'Es gibt nichts, was sich rückgängig machen ließe.' : 'Es gibt nichts, was sich wiederholen ließe.';
  return answer(out);
}

function refuseWhileExporting(): void {
  if (getExportState().status === 'running') throw new ToolError('Es läuft gerade ein Export. Bitte dessen Ende abwarten (get_export_status) oder ihn abbrechen (cancel_export).');
}

function refuseUnsaved(r: Reader): void {
  if (!isDirty() || r.boolean('discard_changes') === true) return;
  throw new ToolError(
    `Das geöffnete Projekt „${state().doc.meta.name}“ enthält ungespeicherte Änderungen. Bitte den Benutzer fragen, ob sie verworfen werden dürfen (dann discard_changes: true), oder das Projekt zuerst mit save_project sichern.`,
  );
}

function projectSummary(): Json {
  const doc = state().doc;
  return { name: doc.meta.name, objects: Object.keys(doc.nodes).length, active_camera_id: doc.activeCameraId };
}

function newProject(r: Reader): ToolAnswer {
  r.only(['template', 'name', 'discard_changes']);
  const template: ProjectTemplate = r.enum('template', ['starter', 'empty', 'sample'] as const) ?? 'starter';
  const name = r.string('name', { max: 120 });
  refuseWhileExporting();
  refuseUnsaved(r);
  startProject(template, { name });
  return answer({ template, project: projectSummary() });
}

async function openProject(r: Reader, ctx: ToolContext): Promise<ToolAnswer> {
  r.only(['file_name', 'discard_changes']);
  const fileName = r.requireString('file_name', { max: 120 });
  refuseWhileExporting();
  refuseUnsaved(r);
  const file = ctx.attachments[0];
  if (!file) throw new ToolError('Der MCP-Server hat keine Projektdatei mitgeschickt. Projekte öffnet der Server aus seinem Projektordner (siehe get_status).');
  let notes: string[];
  try {
    notes = await loadProjectData(file.data);
  } catch (e) {
    throw new ToolError(`„${file.name || fileName}“ konnte nicht geöffnet werden: ${toolError(e).message}`);
  }
  const out: Json = { opened: file.name || fileName, project: projectSummary() };
  if (notes.length > 0) out.notes = notes;
  return answer(out);
}

// ---------------------------------------------------------------------------
// Tabelle und Ausführung
// ---------------------------------------------------------------------------

type Handler = (r: Reader, ctx: ToolContext) => ToolAnswer | Promise<ToolAnswer>;

interface ToolEntry {
  title: string;
  /** Ändert nichts am Projekt – auch im Modus „Nur lesen“ erlaubt. */
  readOnly?: boolean;
  /** Der Aufruf bildet einen Schritt im Verlauf. */
  transaction?: boolean;
  run: Handler;
}

const TOOL_TABLE: Record<string, ToolEntry> = {
  get_status: {
    title: 'Status abfragen',
    readOnly: true,
    run: (r, ctx) => {
      r.only([]);
      return answer(describeStatus({ readOnly: ctx.readOnly }));
    },
  },
  get_scene: {
    title: 'Szene lesen',
    readOnly: true,
    run: (r) => {
      r.only(['include']);
      return answer(describeScene(r.enums('include', ['environment', 'render'] as const) ?? []));
    },
  },
  get_objects: {
    title: 'Objekte im Detail lesen',
    readOnly: true,
    run: (r) => {
      r.only(['ids', 'bones']);
      return answer(describeObjects(requireIds(r, 50), { bones: r.boolean('bones') === true }));
    },
  },
  list_catalog: {
    title: 'Katalog anzeigen',
    readOnly: true,
    run: (r) => {
      r.only(['sections']);
      return answer(describeCatalog(r.enums('sections', CATALOG_SECTIONS) ?? []));
    },
  },
  add_objects: { title: 'Objekte hinzufügen', transaction: true, run: addObjects },
  update_objects: { title: 'Objekte ändern', transaction: true, run: updateObjects },
  delete_objects: { title: 'Objekte löschen', transaction: true, run: deleteObjects },
  duplicate_objects: { title: 'Objekte duplizieren', transaction: true, run: duplicateObjects },
  group_objects: { title: 'Objekte gruppieren', transaction: true, run: groupObjects },
  ungroup_objects: { title: 'Gruppierung aufheben', transaction: true, run: ungroupObjects },
  select_objects: { title: 'Auswahl und Ansicht setzen', readOnly: true, run: selectObjects },
  update_scene: { title: 'Szene einstellen', transaction: true, run: updateScene },
  set_pose: { title: 'Figur posieren', transaction: true, run: setPose },
  move_limb: { title: 'Hand, Fuß oder Becken bewegen', transaction: true, run: moveLimbTool },
  set_camera: { title: 'Kamera einstellen', transaction: true, run: setCamera },
  get_animation: {
    title: 'Animation lesen',
    readOnly: true,
    run: (r) => {
      r.only(['ids', 'include_values']);
      const refs = r.strings('ids', { max: 100 });
      return answer(describeAnimation(refs && refs.length > 0 ? resolveNodes(state().doc, refs) : null, r.boolean('include_values') === true));
    },
  },
  set_timeline: { title: 'Timeline einstellen', transaction: true, run: setTimeline },
  set_keyframes: { title: 'Keyframes setzen', transaction: true, run: setKeyframes },
  delete_keyframes: { title: 'Keyframes löschen', transaction: true, run: deleteKeyframes },
  get_export_settings: { title: 'Exporteinstellungen lesen', readOnly: true, run: getExportSettingsTool },
  update_export_settings: { title: 'Exporteinstellungen ändern', transaction: true, run: updateExportSettingsTool },
  render_preview: { title: 'Vorschaubild rendern', readOnly: true, run: renderPreviewTool },
  run_export: { title: 'Referenzbilder exportieren', readOnly: true, run: runExportTool },
  get_export_status: { title: 'Stand des Exports abfragen', readOnly: true, run: exportStatusTool },
  cancel_export: { title: 'Export abbrechen', readOnly: true, run: cancelExportTool },
  undo: { title: 'Rückgängig', run: (r) => history('undo', r) },
  redo: { title: 'Wiederholen', run: (r) => history('redo', r) },
  new_project: { title: 'Neues Projekt', run: newProject },
  save_project: { title: 'Projekt speichern', readOnly: true, run: saveProjectTool },
  open_project: { title: 'Projekt öffnen', run: openProject },
};

export const TOOL_NAMES = Object.keys(TOOL_TABLE);
/** Werkzeuge, die das Projekt nicht ändern (auch im Modus „Nur lesen“ erlaubt). */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(TOOL_NAMES.filter((name) => TOOL_TABLE[name].readOnly));
export const toolTitle = (name: string): string => TOOL_TABLE[name]?.title ?? name;

const USER_WAIT_MS = 3000;
const ENGINE_WAIT_MS = 4000;

/** Wartet kurz, falls der Benutzer gerade selbst etwas zieht (Gizmo, Keyframes). */
async function waitForUser(): Promise<void> {
  const deadline = Date.now() + USER_WAIT_MS;
  while (state().transaction) {
    if (Date.now() > deadline) throw new ToolError('Im Editor ist gerade eine Bearbeitung des Benutzers im Gang (eine Ziehbewegung ist nicht abgeschlossen). Bitte gleich noch einmal versuchen.');
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/**
 * Führt ein Werkzeug aus. Ändernde Werkzeuge bilden genau einen Schritt im Verlauf („KI: …“);
 * scheitert der Aufruf, bleibt das Projekt unverändert. Wirft `ToolError` mit einer Meldung für
 * das Modell.
 */
export async function executeTool(name: string, args: unknown, ctx: ToolContext): Promise<ToolAnswer> {
  const tool = TOOL_TABLE[name];
  if (!tool) throw new ToolError(`Der Editor kennt das Werkzeug „${name}“ nicht. Vermutlich sind Editor und MCP-Server nicht auf demselben Stand.`);
  if (ctx.readOnly && !tool.readOnly) {
    throw new ToolError(`Der Editor steht auf „Nur lesen“: „${name}“ würde das Projekt ändern und wurde nicht ausgeführt. Der Benutzer kann das im Editor unter „Projekt → KI-Anbindung (MCP)“ umstellen.`);
  }
  if (args !== undefined && args !== null && !isRecord(args)) throw new ToolError('Die Argumente müssen ein Objekt mit benannten Angaben sein.');
  const reader = new Reader(isRecord(args) ? args : {});
  // Eine kurze Vorschau oder Messung abwarten, damit Maße aus der 3D-Ansicht zur Verfügung stehen.
  // Auf einen laufenden Export wird nicht gewartet – er kann Minuten dauern.
  if (isEngineBusy() && getExportState().status !== 'running') await whenEngineIdle(ENGINE_WAIT_MS);
  // Zieht der Benutzer gerade etwas (Gizmo, Keyframes), kurz warten, statt in seine Bearbeitung zu schreiben.
  if (!tool.readOnly) await waitForUser();
  if (!tool.transaction) {
    try {
      return await tool.run(reader, ctx);
    } catch (e) {
      throw rethrow(e);
    }
  }
  beginTransaction(`KI: ${tool.title}`);
  try {
    const result = await tool.run(reader, ctx);
    endTransaction();
    return result;
  } catch (e) {
    cancelTransaction();
    throw rethrow(e);
  }
}

/** Unerwartete Fehler (Programmfehler) bleiben als solche erkennbar. */
function rethrow(error: unknown): ToolError {
  if (error instanceof ToolError) return error;
  console.error('Fehler in einem Werkzeug der KI-Anbindung', error);
  return new ToolError(`Interner Fehler im Editor: ${error instanceof Error ? error.message : String(error)}`);
}
