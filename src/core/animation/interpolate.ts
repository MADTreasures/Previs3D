import type { BonePose, ChannelId, ChannelValue, Ease, HandPose, Interpolation, JointId, Keyframe, Pose, Quat, Vec3 } from '../types';
import { FINGER_IDS, JOINT_IDS } from '../types';
import { IDENTITY_QUAT, quatSlerp, vec3Lerp } from '../math';
import { blendPose, clonePose } from '../figure/pose';
import { FACE_KEYS, FACE_RANGE, neutralFace } from '../figure/face';
import { blendBonePose, boneLayout, cloneBonePose } from '../assets/bones';

export type ValueKind = 'vec3' | 'quat' | 'number' | 'pose' | 'bones';

export const CHANNEL_KIND: Record<ChannelId, ValueKind> = {
  position: 'vec3',
  rotation: 'quat',
  scale: 'vec3',
  pose: 'pose',
  bones: 'bones',
  fov: 'number',
  target: 'vec3',
  intensity: 'number',
};

export const CHANNEL_LABELS: Record<ChannelId, string> = {
  position: 'Position',
  rotation: 'Rotation',
  scale: 'Skalierung',
  pose: 'Pose',
  bones: 'Knochenpose',
  fov: 'Sichtfeld',
  target: 'Zielpunkt',
  intensity: 'Lichtstärke',
};

export const INTERPOLATION_LABELS: Record<Interpolation, string> = {
  linear: 'Linear',
  smooth: 'Weich',
  spline: 'Fließend',
  step: 'Halten',
  bezier: 'Kurve',
};

// ---------------------------------------------------------------------------
// Frei formbarer Verlauf (kubische Bézierkurve)
// ---------------------------------------------------------------------------

/** Grenzen für die Höhe der Anfasser: darunter holt der Wert aus, darüber schwingt er über. */
export const EASE_Y_MIN = -1;
export const EASE_Y_MAX = 2;

/** Verlauf, der dem Übergang „Weich“ exakt entspricht (3u² − 2u³). */
export const SMOOTH_EASE: Ease = [1 / 3, 0, 2 / 3, 1];
/** Verlauf, der dem Übergang „Linear“ exakt entspricht. */
export const LINEAR_EASE: Ease = [1 / 3, 1 / 3, 2 / 3, 2 / 3];
export const DEFAULT_EASE: Ease = SMOOTH_EASE;

export interface EasePreset {
  id: string;
  label: string;
  ease: Ease;
}

export const EASE_PRESETS: EasePreset[] = [
  { id: 'linear', label: 'Gleichmäßig', ease: LINEAR_EASE },
  { id: 'smooth', label: 'Weich', ease: SMOOTH_EASE },
  { id: 'in', label: 'Sanft anfahren', ease: [0.5, 0, 1, 1] },
  { id: 'out', label: 'Sanft abbremsen', ease: [0, 0, 0.5, 1] },
  { id: 'strong', label: 'Stark weich', ease: [0.7, 0, 0.3, 1] },
  { id: 'overshoot', label: 'Überschwingen', ease: [0.3, 0, 0.5, 1.5] },
  { id: 'anticipate', label: 'Ausholen', ease: [0.5, -0.5, 0.7, 1] },
];

export function clampEase(ease: readonly number[]): Ease {
  const c = (v: number, min: number, max: number) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min);
  return [c(ease[0], 0, 1), c(ease[1], EASE_Y_MIN, EASE_Y_MAX), c(ease[2], 0, 1), c(ease[3], EASE_Y_MIN, EASE_Y_MAX)];
}

export function isEase(value: unknown): value is Ease {
  return Array.isArray(value) && value.length === 4 && value.every((v) => typeof v === 'number' && Number.isFinite(v));
}

export function easeEquals(a: Ease, b: Ease, eps = 1e-6): boolean {
  return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps && Math.abs(a[2] - b[2]) < eps && Math.abs(a[3] - b[3]) < eps;
}

/**
 * Wertanteil y zum Zeitanteil u (0 … 1) einer Bézierkurve mit den Stützpunkten
 * (0, 0), (x1, y1), (x2, y2), (1, 1). Die Kurve wird nach x aufgelöst (Newton, notfalls Bisektion).
 */
export function bezierEase(ease: Ease, u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const [x1, y1, x2, y2] = ease;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const xAt = (t: number) => ((ax * t + bx) * t + cx) * t;
  let t = u;
  let solved = false;
  for (let i = 0; i < 8; i++) {
    const x = xAt(t) - u;
    if (Math.abs(x) < 1e-9) {
      solved = true;
      break;
    }
    const d = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(d) < 1e-9) break;
    t -= x / d;
  }
  if (!solved || t < 0 || t > 1) {
    let lo = 0;
    let hi = 1;
    t = u;
    for (let i = 0; i < 60; i++) {
      const x = xAt(t);
      if (Math.abs(x - u) < 1e-10) break;
      if (x < u) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
  }
  return ((ay * t + by) * t + cy) * t;
}

/** Form des Übergangs nach einem Keyframe als Bézier-Anfasser; null, wenn sie sich so nicht darstellen lässt. */
export function easeOfKey(key: Pick<Keyframe, 'interp' | 'ease'>): Ease | null {
  switch (key.interp) {
    case 'bezier':
      return key.ease ?? DEFAULT_EASE;
    case 'smooth':
      return SMOOTH_EASE;
    case 'linear':
      return LINEAR_EASE;
    default:
      return null;
  }
}

/** Wertanteil (0 = Ausgangswert, 1 = Zielwert) des Übergangs nach `key` zum Zeitanteil u. */
export function easedProgress(key: Pick<Keyframe, 'interp' | 'ease'>, u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  switch (key.interp) {
    case 'step':
      return 0;
    case 'smooth':
      return easeInOut(u);
    case 'bezier':
      return bezierEase(key.ease ?? DEFAULT_EASE, u);
    default:
      return u;
  }
}

/** Weiches Anfahren und Abbremsen (kubisch, Steigung 0 an beiden Enden). */
export function easeInOut(u: number): number {
  return u * u * (3 - 2 * u);
}

/** Index i des Abschnitts mit keys[i].time <= time < keys[i + 1].time; −1 vor dem ersten Key. */
export function findSegment(keys: readonly Keyframe[], time: number): number {
  let lo = 0;
  let hi = keys.length - 1;
  if (hi < 0 || time < keys[0].time) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid].time <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// ---------------------------------------------------------------------------
// Flache Darstellung für die Spline-Interpolation
// ---------------------------------------------------------------------------

/** Je Hand: Grundgelenk und Krümmung je Finger, dazu die Spreizung. */
const HAND_FLAT_LENGTH = FINGER_IDS.length * 2 + 1;
const POSE_BODY_LENGTH = JOINT_IDS.length * 4 + 3;
const POSE_FLAT_LENGTH = POSE_BODY_LENGTH + 2 * HAND_FLAT_LENGTH + FACE_KEYS.length;

function flattenHand(out: number[], offset: number, hand: HandPose | undefined): void {
  for (let i = 0; i < FINGER_IDS.length; i++) {
    out[offset + i] = hand?.base[i] ?? 0;
    out[offset + FINGER_IDS.length + i] = hand?.curl[i] ?? 0;
  }
  out[offset + FINGER_IDS.length * 2] = hand?.spread ?? 0;
}

/** Werte außerhalb des Bereichs (Überschwingen der Kurve) werden begrenzt. */
function unflattenHand(values: number[], offset: number): HandPose {
  const unit = (v: number): number => Math.min(1, Math.max(0, v));
  return {
    base: FINGER_IDS.map((_, i) => unit(values[offset + i])),
    curl: FINGER_IDS.map((_, i) => unit(values[offset + FINGER_IDS.length + i])),
    spread: unit(values[offset + FINGER_IDS.length * 2]),
  };
}

/**
 * Wandelt einen Wert in ein Zahlenfeld. Quaternionen werden so ausgerichtet, dass
 * sie auf derselben Halbkugel wie `reference` liegen (q und −q beschreiben dieselbe
 * Rotation; ohne Ausrichtung würde die Interpolation den langen Weg nehmen).
 */
function flatten(value: ChannelValue, kind: ValueKind, reference: number[] | null, layout: readonly string[] | null = null): number[] {
  if (kind === 'number') return [value as number];
  if (kind === 'vec3') return [...(value as Vec3)];
  if (kind === 'quat') {
    const q = value as Quat;
    const out = [q[0], q[1], q[2], q[3]];
    alignBlock(out, 0, reference);
    return out;
  }
  if (kind === 'bones') {
    // Einheitliche Knochenreihenfolge für alle beteiligten Keyframes; fehlende Knochen = unverändert.
    const bones = value as BonePose;
    const names = layout ?? [];
    const out = new Array<number>(names.length * 4);
    for (let j = 0; j < names.length; j++) {
      const q = bones[names[j]] ?? IDENTITY_QUAT;
      out[j * 4] = q[0];
      out[j * 4 + 1] = q[1];
      out[j * 4 + 2] = q[2];
      out[j * 4 + 3] = q[3];
      alignBlock(out, j * 4, reference);
    }
    return out;
  }
  const pose = value as Pose;
  const out = new Array<number>(POSE_FLAT_LENGTH);
  for (let j = 0; j < JOINT_IDS.length; j++) {
    const q = pose.joints[JOINT_IDS[j]] ?? IDENTITY_QUAT;
    out[j * 4] = q[0];
    out[j * 4 + 1] = q[1];
    out[j * 4 + 2] = q[2];
    out[j * 4 + 3] = q[3];
    alignBlock(out, j * 4, reference);
  }
  const base = JOINT_IDS.length * 4;
  out[base] = pose.rootOffset[0];
  out[base + 1] = pose.rootOffset[1];
  out[base + 2] = pose.rootOffset[2];
  flattenHand(out, POSE_BODY_LENGTH, pose.hands?.l);
  flattenHand(out, POSE_BODY_LENGTH + HAND_FLAT_LENGTH, pose.hands?.r);
  const faceBase = POSE_BODY_LENGTH + 2 * HAND_FLAT_LENGTH;
  for (let i = 0; i < FACE_KEYS.length; i++) out[faceBase + i] = pose.face?.[FACE_KEYS[i]] ?? 0;
  return out;
}

function alignBlock(values: number[], offset: number, reference: number[] | null): void {
  if (!reference) return;
  const dot =
    values[offset] * reference[offset] +
    values[offset + 1] * reference[offset + 1] +
    values[offset + 2] * reference[offset + 2] +
    values[offset + 3] * reference[offset + 3];
  if (dot < 0) {
    values[offset] = -values[offset];
    values[offset + 1] = -values[offset + 1];
    values[offset + 2] = -values[offset + 2];
    values[offset + 3] = -values[offset + 3];
  }
}

function normalizeBlock(values: number[], offset: number): Quat {
  const l = Math.hypot(values[offset], values[offset + 1], values[offset + 2], values[offset + 3]);
  if (l < 1e-12) return [0, 0, 0, 1];
  return [values[offset] / l, values[offset + 1] / l, values[offset + 2] / l, values[offset + 3] / l];
}

function unflatten(values: number[], kind: ValueKind, layout: readonly string[] | null = null): ChannelValue {
  if (kind === 'number') return values[0];
  if (kind === 'vec3') return [values[0], values[1], values[2]];
  if (kind === 'quat') return normalizeBlock(values, 0);
  if (kind === 'bones') {
    const out: BonePose = {};
    const names = layout ?? [];
    for (let j = 0; j < names.length; j++) {
      const q = normalizeBlock(values, j * 4);
      if (Math.abs(q[0]) > 1e-9 || Math.abs(q[1]) > 1e-9 || Math.abs(q[2]) > 1e-9) out[names[j]] = q;
    }
    return out;
  }
  const joints: Partial<Record<JointId, Quat>> = {};
  for (let j = 0; j < JOINT_IDS.length; j++) {
    const q = normalizeBlock(values, j * 4);
    if (Math.abs(q[0]) > 1e-9 || Math.abs(q[1]) > 1e-9 || Math.abs(q[2]) > 1e-9) joints[JOINT_IDS[j]] = q;
  }
  const base = JOINT_IDS.length * 4;
  const face = neutralFace();
  const faceBase = POSE_BODY_LENGTH + 2 * HAND_FLAT_LENGTH;
  for (let i = 0; i < FACE_KEYS.length; i++) {
    const key = FACE_KEYS[i];
    face[key] = Math.min(FACE_RANGE[key][1], Math.max(FACE_RANGE[key][0], values[faceBase + i]));
  }
  // Über clonePose fallen Hände in Ruhe und ein neutrales Gesicht wieder weg.
  return clonePose({
    joints,
    rootOffset: [values[base], values[base + 1], values[base + 2]],
    hands: { l: unflattenHand(values, POSE_BODY_LENGTH), r: unflattenHand(values, POSE_BODY_LENGTH + HAND_FLAT_LENGTH) },
    face,
  });
}

function interpolateSpline(keys: readonly Keyframe[], i: number, u: number, kind: ValueKind): ChannelValue {
  const k1 = keys[i];
  const k2 = keys[i + 1];
  const k0 = i > 0 ? keys[i - 1] : null;
  const k3 = i + 2 < keys.length ? keys[i + 2] : null;

  const layout = kind === 'bones' ? boneLayout([k0?.value as BonePose | undefined, k1.value as BonePose, k2.value as BonePose, k3?.value as BonePose | undefined]) : null;
  const p1 = flatten(k1.value, kind, null, layout);
  const p2 = flatten(k2.value, kind, p1, layout);
  const p0 = k0 ? flatten(k0.value, kind, p1, layout) : null;
  const p3 = k3 ? flatten(k3.value, kind, p2, layout) : null;

  const dt = k2.time - k1.time;
  const n = p1.length;
  const out = new Array<number>(n);

  // Steigung an einem Key: fließend durch Nachbarn, die ebenfalls "fließend" oder
  // "linear" sind; sonst 0 (weiches Anfahren bzw. Abbremsen am Rand der Kurve).
  const beforeMode = k0 ? k0.interp : null;
  const afterMode = k3 ? k2.interp : null;

  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;

  for (let c = 0; c < n; c++) {
    let m1 = 0;
    if (p0 && k0) {
      if (beforeMode === 'spline') m1 = (p2[c] - p0[c]) / (k2.time - k0.time);
      else if (beforeMode === 'linear') m1 = (p1[c] - p0[c]) / (k1.time - k0.time);
    }
    let m2 = 0;
    if (p3 && k3) {
      if (afterMode === 'spline') m2 = (p3[c] - p1[c]) / (k3.time - k1.time);
      else if (afterMode === 'linear') m2 = (p3[c] - p2[c]) / (k3.time - k2.time);
    }
    out[c] = h00 * p1[c] + h10 * dt * m1 + h01 * p2[c] + h11 * dt * m2;
  }
  return unflatten(out, kind, layout);
}

function blend(a: ChannelValue, b: ChannelValue, t: number, kind: ValueKind): ChannelValue {
  switch (kind) {
    case 'number':
      return (a as number) + ((b as number) - (a as number)) * t;
    case 'vec3':
      return vec3Lerp(a as Vec3, b as Vec3, t);
    case 'quat':
      return quatSlerp(a as Quat, b as Quat, t);
    case 'pose':
      return blendPose(a as Pose, b as Pose, t);
    case 'bones':
      return blendBonePose(a as BonePose, b as BonePose, t);
  }
}

/**
 * Wert einer Keyframe-Folge zum Zeitpunkt `time`.
 * Vor dem ersten und nach dem letzten Keyframe wird der Randwert gehalten.
 * Die Auswertung ist rein funktional und hängt nur von (keys, time) ab –
 * unabhängig von Wiedergabegeschwindigkeit oder Bildrate der Vorschau.
 */
export function sampleKeys(keys: readonly Keyframe[], time: number, kind: ValueKind): ChannelValue | undefined {
  const count = keys.length;
  if (count === 0) return undefined;
  if (count === 1 || time <= keys[0].time) return keys[0].value;
  if (time >= keys[count - 1].time) return keys[count - 1].value;

  const i = findSegment(keys, time);
  const k1 = keys[i];
  const k2 = keys[i + 1];
  const span = k2.time - k1.time;
  if (span <= 1e-12) return k2.value;
  const u = (time - k1.time) / span;
  if (u <= 0) return k1.value;

  switch (k1.interp) {
    case 'step':
      return k1.value;
    case 'linear':
      return blend(k1.value, k2.value, u, kind);
    case 'smooth':
      return blend(k1.value, k2.value, easeInOut(u), kind);
    case 'spline':
      return interpolateSpline(keys, i, u, kind);
    case 'bezier':
      return blend(k1.value, k2.value, bezierEase(k1.ease ?? DEFAULT_EASE, u), kind);
    default:
      return blend(k1.value, k2.value, u, kind);
  }
}

export function cloneValue(value: ChannelValue, kind: ValueKind): ChannelValue {
  if (kind === 'number') return value as number;
  if (kind === 'vec3' || kind === 'quat') return [...(value as number[])] as ChannelValue;
  if (kind === 'bones') return cloneBonePose(value as BonePose);
  return clonePose(value as Pose);
}
