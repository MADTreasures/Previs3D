import type { JointId, Pose, Quat, Vec3 } from '../types';
import { JOINT_IDS } from '../types';
import { IDENTITY_QUAT, mirrorQuatX, quatNormalize, quatSlerp, vec3Lerp } from '../math';
import { MIRROR_JOINT, jointSide } from './rig';
import { clampJointRotation } from './limits';

export function emptyPose(): Pose {
  return { joints: {}, rootOffset: [0, 0, 0] };
}

export function clonePose(pose: Pose): Pose {
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const q = pose.joints[id];
    if (q) joints[id] = [q[0], q[1], q[2], q[3]];
  }
  return { joints, rootOffset: [pose.rootOffset[0], pose.rootOffset[1], pose.rootOffset[2]] };
}

export function getJointRotation(pose: Pose, joint: JointId): Quat {
  return pose.joints[joint] ?? IDENTITY_QUAT;
}

export function withJointRotation(pose: Pose, joint: JointId, rotation: Quat): Pose {
  return { joints: { ...pose.joints, [joint]: quatNormalize(rotation) }, rootOffset: pose.rootOffset };
}

export function withRootOffset(pose: Pose, rootOffset: Vec3): Pose {
  return { joints: pose.joints, rootOffset: [rootOffset[0], rootOffset[1], rootOffset[2]] };
}

/** Spiegelt die gesamte Pose: links und rechts werden getauscht. */
export function mirrorPose(pose: Pose): Pose {
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const q = pose.joints[id];
    if (q) joints[MIRROR_JOINT[id]] = mirrorQuatX(q);
  }
  return { joints, rootOffset: [-pose.rootOffset[0], pose.rootOffset[1], pose.rootOffset[2]] };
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
  return { joints, rootOffset: pose.rootOffset };
}

export function clampPose(pose: Pose): Pose {
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const q = pose.joints[id];
    if (q) joints[id] = clampJointRotation(id, q);
  }
  return { joints, rootOffset: pose.rootOffset };
}

/** Lineare Überblendung zweier Posen (Slerp je Gelenk, kürzester Weg). */
export function blendPose(a: Pose, b: Pose, t: number): Pose {
  const joints: Partial<Record<JointId, Quat>> = {};
  for (const id of JOINT_IDS) {
    const qa = a.joints[id];
    const qb = b.joints[id];
    if (!qa && !qb) continue;
    joints[id] = quatSlerp(qa ?? IDENTITY_QUAT, qb ?? IDENTITY_QUAT, t);
  }
  return { joints, rootOffset: vec3Lerp(a.rootOffset, b.rootOffset, t) };
}

export function isPose(value: unknown): value is Pose {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return !!v.joints && typeof v.joints === 'object' && Array.isArray(v.rootOffset) && v.rootOffset.length === 3;
}

export function posesEqual(a: Pose, b: Pose, eps = 1e-7): boolean {
  for (let i = 0; i < 3; i++) if (Math.abs(a.rootOffset[i] - b.rootOffset[i]) > eps) return false;
  for (const id of JOINT_IDS) {
    const qa = a.joints[id] ?? IDENTITY_QUAT;
    const qb = b.joints[id] ?? IDENTITY_QUAT;
    const dot = Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]);
    if (1 - dot > eps) return false;
  }
  return true;
}
