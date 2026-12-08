import type { FacePose, HandPose, JointId, Pose, Quat, Vec3 } from '../types';
import { JOINT_IDS } from '../types';
import { IDENTITY_QUAT, mirrorQuatX, quatNormalize, quatSlerp, vec3Lerp } from '../math';
import { MIRROR_JOINT, jointSide } from './rig';
import { clampJointRotation } from './limits';
import { blendHand, cloneHand, handsEqual, isRestHand, sanitizeHand, type HandSide } from './hands';
import { blendFace, cloneFace, facesEqual, isNeutralFace, mirrorFace, sanitizeFace } from './face';

export function emptyPose(): Pose {
  return { joints: {}, rootOffset: [0, 0, 0] };
}

/**
 * Hände und Gesicht einer Pose in kompakter Form: Hände in Ruhe und ein neutrales Gesicht
 * werden weggelassen – so bleiben Posen ohne Finger- und Gesichtsangaben, wie sie waren.
 */
function detail(hands: Pose['hands'], face: FacePose | undefined | null): Pick<Pose, 'hands' | 'face'> {
  const out: Pick<Pose, 'hands' | 'face'> = {};
  const l = hands?.l && !isRestHand(hands.l) ? cloneHand(hands.l) : null;
  const r = hands?.r && !isRestHand(hands.r) ? cloneHand(hands.r) : null;
  if (l || r) {
    out.hands = {};
    if (l) out.hands.l = l;
    if (r) out.hands.r = r;
  }
  if (face && !isNeutralFace(face)) out.face = cloneFace(face);
  return out;
}

export function clonePose(pose: Pose): Pose {
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const q = pose.joints[id];
    if (q) joints[id] = [q[0], q[1], q[2], q[3]];
  }
  return { joints, rootOffset: [pose.rootOffset[0], pose.rootOffset[1], pose.rootOffset[2]], ...detail(pose.hands, pose.face) };
}

export function getJointRotation(pose: Pose, joint: JointId): Quat {
  return pose.joints[joint] ?? IDENTITY_QUAT;
}

export function withJointRotation(pose: Pose, joint: JointId, rotation: Quat): Pose {
  return { ...pose, joints: { ...pose.joints, [joint]: quatNormalize(rotation) } };
}

export function withRootOffset(pose: Pose, rootOffset: Vec3): Pose {
  return { ...pose, rootOffset: [rootOffset[0], rootOffset[1], rootOffset[2]] };
}

export function getHand(pose: Pose, side: HandSide): HandPose | undefined {
  return pose.hands?.[side];
}

/** Neue Pose mit geänderter Haltung einer Hand (null = flache Hand). */
export function withHand(pose: Pose, side: HandSide, hand: HandPose | null): Pose {
  const { hands: _hands, face: _face, ...body } = pose;
  return { ...body, ...detail({ ...pose.hands, [side]: hand ?? undefined }, pose.face) };
}

/** Neue Pose mit geändertem Gesichtsausdruck (null = neutral). */
export function withFace(pose: Pose, face: FacePose | null): Pose {
  const { hands: _hands, face: _face, ...body } = pose;
  return { ...body, ...detail(pose.hands, face) };
}

/** Übernimmt Hände und Gesicht aus `source` in die Körperpose `body` – etwa wenn das Skelett seine Gelenke zurückliest. */
export function keepHandsAndFace(body: Pose, source: Pose): Pose {
  return { joints: body.joints, rootOffset: body.rootOffset, ...detail(source.hands, source.face) };
}

/** Spiegelt die gesamte Pose: links und rechts werden getauscht. */
export function mirrorPose(pose: Pose): Pose {
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const q = pose.joints[id];
    if (q) joints[MIRROR_JOINT[id]] = mirrorQuatX(q);
  }
  return {
    joints,
    rootOffset: [-pose.rootOffset[0], pose.rootOffset[1], pose.rootOffset[2]],
    ...detail({ l: pose.hands?.r, r: pose.hands?.l }, pose.face ? mirrorFace(pose.face) : undefined),
  };
}

/** Überträgt eine Körperseite spiegelbildlich auf die andere. */
export function symmetrizePose(pose: Pose, from: 'l' | 'r'): Pose {
  const joints: Partial<Record<JointId, Quat>> = { ...pose.joints };
  for (const id of JOINT_IDS) {
    if (jointSide(id) !== from) continue;
    const target = MIRROR_JOINT[id];
    const q = pose.joints[id];
    if (q) joints[target] = mirrorQuatX(q);
    else delete joints[target];
  }
  const hand = pose.hands?.[from];
  let face = pose.face;
  if (face) {
    face = from === 'l' ? { ...face, browR: face.browL, eyeR: face.eyeL } : { ...face, browL: face.browR, eyeL: face.eyeR };
  }
  return { joints, rootOffset: pose.rootOffset, ...detail({ l: hand, r: hand }, face) };
}

export function clampPose(pose: Pose): Pose {
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const q = pose.joints[id];
    if (q) joints[id] = clampJointRotation(id, q);
  }
  return { joints, rootOffset: pose.rootOffset, ...detail(pose.hands, pose.face) };
}

/** Lineare Überblendung zweier Posen (Slerp je Gelenk, kürzester Weg; Hände und Gesicht Wert für Wert). */
export function blendPose(a: Pose, b: Pose, t: number): Pose {
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const qa = a.joints[id];
    const qb = b.joints[id];
    if (!qa && !qb) continue;
    joints[id] = quatSlerp(qa ?? IDENTITY_QUAT, qb ?? IDENTITY_QUAT, t);
  }
  const out: Pose = { joints, rootOffset: vec3Lerp(a.rootOffset, b.rootOffset, t) };
  if (a.hands || b.hands) {
    Object.assign(
      out,
      detail(
        {
          l: a.hands?.l || b.hands?.l ? blendHand(a.hands?.l, b.hands?.l, t) : undefined,
          r: a.hands?.r || b.hands?.r ? blendHand(a.hands?.r, b.hands?.r, t) : undefined,
        },
        undefined,
      ),
    );
  }
  if (a.face || b.face) {
    const face = blendFace(a.face, b.face, t);
    if (!isNeutralFace(face)) out.face = face;
  }
  return out;
}

export function isPose(value: unknown): value is Pose {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return !!v.joints && typeof v.joints === 'object' && Array.isArray(v.rootOffset) && v.rootOffset.length === 3;
}

/**
 * Liest Hände und Gesicht aus beliebigen Daten (Projektdatei, Posen-Sammlung): gültige Werte in
 * ihren Bereichen, alles andere in Ruhe.
 */
export function sanitizePoseDetail(value: unknown): Pick<Pose, 'hands' | 'face'> {
  if (!value || typeof value !== 'object') return {};
  const v = value as Record<string, unknown>;
  const hands = v.hands && typeof v.hands === 'object' ? (v.hands as Record<string, unknown>) : null;
  return detail(hands ? { l: sanitizeHand(hands.l) ?? undefined, r: sanitizeHand(hands.r) ?? undefined } : undefined, sanitizeFace(v.face));
}

export function posesEqual(a: Pose, b: Pose, eps = 1e-7): boolean {
  for (let i = 0; i < 3; i++) if (Math.abs(a.rootOffset[i] - b.rootOffset[i]) > eps) return false;
  for (const id of JOINT_IDS) {
    const qa = a.joints[id] ?? IDENTITY_QUAT;
    const qb = b.joints[id] ?? IDENTITY_QUAT;
    const dot = Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]);
    if (1 - dot > eps) return false;
  }
  if (!handsEqual(a.hands?.l, b.hands?.l, eps) || !handsEqual(a.hands?.r, b.hands?.r, eps)) return false;
  return facesEqual(a.face, b.face, eps);
}
