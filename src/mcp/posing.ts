import { Matrix4, Vector3 } from 'three';
import type { BonePose, FacePose, FigureNode, FigureProportions, HandPose, JointId, Pose, ProjectDoc, Vec3 } from '../core/types';
import { JOINT_IDS } from '../core/types';
import { cleanBonePose, withBoneRotation } from '../core/assets/bones';
import { getWorldMatrix } from '../core/document';
import { FACE_KEYS, FACE_PRESETS, FACE_RANGE, facePreset, facesEqual, neutralFace, sanitizeFace } from '../core/figure/face';
import { HAND_PRESETS, emptyHand, handPreset, handsEqual, sanitizeHand, type HandSide } from '../core/figure/hands';
import { clampJointRotation } from '../core/figure/limits';
import { getHand, getJointRotation, mirrorPose, symmetrizePose, withFace, withHand, withJointRotation, withRootOffset } from '../core/figure/pose';
import { POSE_PRESETS, getPresetPose, groundPoseFor } from '../core/figure/presets';
import { LIMBS, limbOfEndJoint } from '../core/figure/rig';
import { FigureSkeleton } from '../core/figure/skeleton';
import { eulerDegFromQuat, quatAngleDeg, quatFromEulerDeg } from '../core/math';
import { Reader, ToolError, checkVec3, isRecord, round, roundVec3, type Json } from './args';

/**
 * Posen für die KI-Anbindung: aus Angaben wie Vorlage, Gelenkwinkeln, Hand- und Gesichtswerten
 * eine Pose bilden, Posen lesbar ausgeben und Hände, Füße oder das Becken per IK versetzen.
 * Gerechnet wird mit denselben Bausteinen wie im Editor (Vorlagen, Gelenkgrenzen, IK-Löser).
 */

const scratch = new FigureSkeleton();

/** Werte von Daumen und Fingern bei ganz geschlossener Hand – wie der Regler „Hand schließen“. */
const CLOSED_BASE = [0.66, 0.95, 0.97, 0.97, 0.95];
const CLOSED_CURL = [0.72, 1, 1, 1, 1];

export const POSE_KEYS = ['preset', 'joints', 'root_offset', 'hands', 'face', 'mirror', 'symmetrize', 'ground', 'respect_limits'] as const;

// ---------------------------------------------------------------------------
// Ausgabe
// ---------------------------------------------------------------------------

function describeHand(hand: HandPose | undefined): Json {
  const value = hand ?? emptyHand();
  const preset = HAND_PRESETS.find((p) => handsEqual(p.hand, value, 1e-4));
  return {
    ...(preset ? { preset: preset.id } : {}),
    base: value.base.map((v) => round(v, 3)),
    curl: value.curl.map((v) => round(v, 3)),
    spread: round(value.spread, 3),
  };
}

function describeFace(face: FacePose | undefined): Json {
  const value = face ?? neutralFace();
  const preset = FACE_PRESETS.find((p) => facesEqual(facePreset(p.id), value, 1e-4));
  const out: Json = preset ? { preset: preset.id } : {};
  for (const key of FACE_KEYS) out[key] = round(value[key], 3);
  return out;
}

/** Pose in der Schreibweise der Werkzeuge: Gelenke als Euler-Winkel in Grad, Hände und Gesicht als Werte. */
export function describePose(pose: Pose): Json {
  const joints: Record<string, Vec3> = {};
  for (const joint of JOINT_IDS) joints[joint] = roundVec3(eulerDegFromQuat(getJointRotation(pose, joint)), 1);
  return {
    joints,
    root_offset: roundVec3(pose.rootOffset, 3),
    hands: { left: describeHand(pose.hands?.l), right: describeHand(pose.hands?.r) },
    face: describeFace(pose.face),
  };
}

/** Zusatzdrehungen der Knochen eines importierten Modells als Euler-Winkel. */
export function describeBonePose(pose: BonePose): Record<string, Vec3> {
  const out: Record<string, Vec3> = {};
  for (const bone of Object.keys(pose).sort()) out[bone] = roundVec3(eulerDegFromQuat(pose[bone]), 1);
  return out;
}

/** Matrix vom Rig-Raum der Figur (unskaliert, Einheiten der 1,75-m-Figur) in Weltkoordinaten. */
function rigToWorld(doc: ProjectDoc, node: FigureNode): Matrix4 {
  scratch.setProportions(node.proportions);
  const s = scratch.metrics.scale;
  return getWorldMatrix(doc, node.id).multiply(new Matrix4().makeScale(s, s, s));
}

/** Weltpositionen aller Gelenke einer Figur im gegebenen (ausgewerteten) Dokument. */
export function jointWorldPositions(doc: ProjectDoc, node: FigureNode): Record<string, Vec3> {
  const matrix = rigToWorld(doc, node);
  scratch.applyPose(node.pose);
  const out: Record<string, Vec3> = {};
  const v = new Vector3();
  for (const joint of JOINT_IDS) {
    scratch.getRigPosition(joint, v).applyMatrix4(matrix);
    out[joint] = roundVec3([v.x, v.y, v.z], 3);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pose aus Angaben bilden
// ---------------------------------------------------------------------------

function handFromSpec(spec: unknown, current: HandPose | undefined, label: string): HandPose {
  const ids = HAND_PRESETS.map((p) => p.id);
  const byId = (id: string, where: string): HandPose => {
    if (!ids.includes(id)) throw new ToolError(`„${where}“: Es gibt keine Handvorlage „${id}“. Möglich sind: ${ids.join(', ')}.`);
    return handPreset(id);
  };
  if (typeof spec === 'string') return byId(spec.trim(), label);
  if (!isRecord(spec)) throw new ToolError(`„${label}“ muss der Name einer Handvorlage oder ein Objekt mit preset, close, base, curl, spread sein.`);
  const r = new Reader(spec, label);
  r.only(['preset', 'close', 'base', 'curl', 'spread']);
  const presetId = r.string('preset');
  let hand: HandPose = presetId !== undefined ? byId(presetId, r.label('preset')) : (sanitizeHand(current) ?? emptyHand());
  const close = r.number('close', { min: 0, max: 1 });
  if (close !== undefined) hand = { base: CLOSED_BASE.map((b) => b * close), curl: CLOSED_CURL.map((c) => c * close), spread: hand.spread };
  const base = r.numbers('base', { min: 0, max: 1 }, { length: 5 });
  const curl = r.numbers('curl', { min: 0, max: 1 }, { length: 5 });
  const spread = r.number('spread', { min: 0, max: 1 });
  return { base: base ?? hand.base, curl: curl ?? hand.curl, spread: spread ?? hand.spread };
}

function faceFromSpec(spec: unknown, current: FacePose | undefined, label: string): FacePose {
  const ids = FACE_PRESETS.map((p) => p.id);
  const byId = (id: string, where: string): FacePose => {
    if (!ids.includes(id)) throw new ToolError(`„${where}“: Es gibt keine Gesichtsvorlage „${id}“. Möglich sind: ${ids.join(', ')}.`);
    return facePreset(id);
  };
  if (typeof spec === 'string') return byId(spec.trim(), label);
  if (!isRecord(spec)) throw new ToolError(`„${label}“ muss der Name einer Gesichtsvorlage oder ein Objekt mit einzelnen Reglern sein.`);
  const r = new Reader(spec, label);
  r.only(['preset', ...FACE_KEYS]);
  const presetId = r.string('preset');
  const face: FacePose = presetId !== undefined ? byId(presetId, r.label('preset')) : (sanitizeFace(current) ?? neutralFace());
  for (const key of FACE_KEYS) {
    const value = r.number(key, { min: FACE_RANGE[key][0], max: FACE_RANGE[key][1] });
    if (value !== undefined) face[key] = value;
  }
  return face;
}

export interface BuiltPose {
  pose: Pose;
  /** Gelenke, deren angegebene Drehung von den Gelenkgrenzen verändert wurde, mit dem Ergebnis in Grad. */
  limited: Record<string, Vec3>;
}

/**
 * Bildet aus den Angaben eines Werkzeugs eine Pose. Reihenfolge: Vorlage, Gelenke, Becken,
 * Hände, Gesicht, Symmetrie, Spiegeln, Bodenkontakt. Ohne Vorlage ist `base` die Grundlage.
 */
export function buildPose(base: Pose, r: Reader, proportions: FigureProportions): BuiltPose {
  r.only(POSE_KEYS);
  const respectLimits = r.boolean('respect_limits') !== false;
  const limited: Record<string, Vec3> = {};
  let pose = base;
  let ground = r.boolean('ground');

  const presetId = r.string('preset');
  if (presetId !== undefined) {
    const preset = POSE_PRESETS.find((p) => p.id === presetId);
    if (!preset) throw new ToolError(`„${r.label('preset')}“: Es gibt keine Posenvorlage „${presetId}“. Möglich sind: ${POSE_PRESETS.map((p) => p.id).join(', ')}.`);
    // Wie im Editor: Die Vorlage ersetzt Körper und Hände, der Gesichtsausdruck bleibt.
    pose = withFace(getPresetPose(presetId), base.face ?? null);
    if (ground === undefined) ground = preset.ground !== false;
  }

  const joints = r.object('joints');
  if (joints) {
    joints.only(JOINT_IDS);
    for (const key of joints.keys()) {
      const joint = key as JointId;
      const euler = checkVec3(joints.raw(key), joints.label(key), { min: -360, max: 360 });
      const wanted = quatFromEulerDeg(euler[0], euler[1], euler[2]);
      const rotation = respectLimits ? clampJointRotation(joint, wanted) : wanted;
      if (quatAngleDeg(wanted, rotation) > 0.5) limited[joint] = roundVec3(eulerDegFromQuat(rotation), 1);
      pose = withJointRotation(pose, joint, rotation);
    }
  }

  const rootOffset = r.vec3('root_offset', { min: -20, max: 20 });
  if (rootOffset) pose = withRootOffset(pose, rootOffset);

  const hands = r.object('hands');
  if (hands) {
    hands.only(['left', 'right', 'both']);
    const apply = (key: 'left' | 'right' | 'both', sides: HandSide[]): void => {
      const spec = hands.raw(key);
      if (spec === undefined) return;
      for (const side of sides) pose = withHand(pose, side, handFromSpec(spec, getHand(pose, side), hands.label(key)));
    };
    apply('both', ['l', 'r']);
    apply('left', ['l']);
    apply('right', ['r']);
  }

  const face = r.raw('face');
  if (face !== undefined) pose = withFace(pose, faceFromSpec(face, pose.face, r.label('face')));

  const symmetrize = r.enum('symmetrize', ['left_to_right', 'right_to_left'] as const);
  if (symmetrize) pose = symmetrizePose(pose, symmetrize === 'left_to_right' ? 'l' : 'r');
  if (r.boolean('mirror')) pose = mirrorPose(pose);
  if (ground) pose = groundPoseFor(pose, proportions);
  return { pose, limited };
}

/** Knochendrehungen eines importierten Modells aus `{ Knochenname: [x, y, z] }`. */
export function buildBonePose(base: BonePose, bones: Reader | undefined, reset: boolean, boneNames: readonly string[]): BonePose {
  let pose: BonePose = reset ? {} : base;
  if (bones) {
    const lower = new Map(boneNames.map((name) => [name.toLowerCase(), name]));
    for (const key of bones.keys()) {
      const name = boneNames.includes(key) ? key : lower.get(key.toLowerCase());
      if (!name) {
        const needle = key.toLowerCase();
        const similar = boneNames.filter((b) => b.toLowerCase().includes(needle) || needle.includes(b.toLowerCase())).slice(0, 8);
        const hint = similar.length > 0 ? `Ähnlich: ${similar.join(', ')}.` : `Das Modell hat ${boneNames.length} Knochen; die Namen liefert get_objects mit bones: true.`;
        throw new ToolError(`„${bones.label(key)}“: Das Modell hat keinen Knochen „${key}“. ${hint}`);
      }
      const euler = checkVec3(bones.raw(key), bones.label(key), { min: -360, max: 360 });
      pose = withBoneRotation(pose, name, quatFromEulerDeg(euler[0], euler[1], euler[2]));
    }
  }
  return cleanBonePose(pose);
}

// ---------------------------------------------------------------------------
// Hand, Fuß oder Becken an einen Punkt bewegen
// ---------------------------------------------------------------------------

export type LimbTarget = 'hand_l' | 'hand_r' | 'foot_l' | 'foot_r' | 'pelvis';
export const LIMB_TARGETS: readonly LimbTarget[] = ['hand_l', 'hand_r', 'foot_l', 'foot_r', 'pelvis'];

export interface LimbMove {
  pose: Pose;
  /** Erreichte Weltposition des Gelenks. */
  position: Vec3;
  /** Verbleibender Abstand zum Ziel in Metern. */
  distance: number;
  reached: boolean;
}

/**
 * Versetzt ein Endgelenk oder das Becken an einen Punkt in Weltkoordinaten. `doc` ist das
 * ausgewertete Dokument des aktuellen Frames, `node` die Figur darin (mit ihrer wirksamen Pose).
 */
export function moveLimb(
  doc: ProjectDoc,
  node: FigureNode,
  limb: LimbTarget,
  point: Vec3,
  options: { relative: boolean; keepFeet: boolean; respectLimits: boolean },
): LimbMove {
  const matrix = rigToWorld(doc, node);
  const inverse = matrix.clone().invert();
  scratch.applyPose(node.pose);
  const start = scratch.getRigPosition(limb).applyMatrix4(matrix);
  const targetWorld = options.relative ? new Vector3(start.x + point[0], start.y + point[1], start.z + point[2]) : new Vector3(point[0], point[1], point[2]);
  const target = targetWorld.clone().applyMatrix4(inverse);
  let pose: Pose;
  if (limb === 'pelvis') {
    const feet = {
      l: { position: scratch.getRigPosition('foot_l'), rotation: scratch.getRigQuaternion('foot_l') },
      r: { position: scratch.getRigPosition('foot_r'), rotation: scratch.getRigQuaternion('foot_r') },
    };
    const rest = scratch.metrics.offsets.pelvis;
    const moved: Pose = { ...node.pose, rootOffset: [target.x - rest[0], target.y - rest[1], target.z - rest[2]] };
    if (options.keepFeet) {
      scratch.applyPose(moved);
      scratch.solveLimb('leg_l', feet.l.position, { keepEndRotation: feet.l.rotation, respectLimits: options.respectLimits });
      scratch.solveLimb('leg_r', feet.r.position, { keepEndRotation: feet.r.rotation, respectLimits: options.respectLimits });
      pose = scratch.readPose();
    } else {
      pose = moved;
    }
  } else {
    const limbId = limbOfEndJoint(limb);
    if (!limbId) throw new ToolError(`„${limb}“ lässt sich nicht per IK bewegen.`);
    const keep = scratch.getRigQuaternion(LIMBS[limbId].end);
    scratch.solveLimb(limbId, target, { keepEndRotation: keep, respectLimits: options.respectLimits });
    pose = scratch.readPose();
  }
  scratch.applyPose(pose);
  const reachedWorld = scratch.getRigPosition(limb).applyMatrix4(matrix);
  const distance = reachedWorld.distanceTo(targetWorld);
  return {
    pose,
    position: roundVec3([reachedWorld.x, reachedWorld.y, reachedWorld.z], 3),
    distance: round(distance, 3),
    reached: distance < 0.005,
  };
}
