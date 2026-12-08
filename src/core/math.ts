import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { Quat, Transform, Vec3 } from './types';

export const IDENTITY_QUAT: Quat = [0, 0, 0, 1];
export const ZERO_VEC3: Vec3 = [0, 0, 0];
export const ONE_VEC3: Vec3 = [1, 1, 1];

export type EulerOrder = 'XYZ' | 'YXZ' | 'ZXY' | 'ZYX' | 'YZX' | 'XZY';

const _e = new Euler();
const _q1 = new Quaternion();
const _q2 = new Quaternion();
const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();

export const DEG = MathUtils.DEG2RAD;
export const RAD = MathUtils.RAD2DEG;

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function identityTransform(): Transform {
  return { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
}

export function cloneTransform(t: Transform): Transform {
  return { position: [...t.position], rotation: [...t.rotation], scale: [...t.scale] };
}

export function toQuaternion(q: Quat, out = new Quaternion()): Quaternion {
  return out.set(q[0], q[1], q[2], q[3]);
}

export function fromQuaternion(q: Quaternion): Quat {
  return [q.x, q.y, q.z, q.w];
}

export function toVector3(v: Vec3, out = new Vector3()): Vector3 {
  return out.set(v[0], v[1], v[2]);
}

export function fromVector3(v: Vector3): Vec3 {
  return [v.x, v.y, v.z];
}

export function quatFromEulerDeg(x: number, y: number, z: number, order: EulerOrder = 'XYZ'): Quat {
  _e.set(x * DEG, y * DEG, z * DEG, order);
  _q1.setFromEuler(_e);
  return [_q1.x, _q1.y, _q1.z, _q1.w];
}

export function eulerDegFromQuat(q: Quat, order: EulerOrder = 'XYZ'): Vec3 {
  _q1.set(q[0], q[1], q[2], q[3]);
  _e.setFromQuaternion(_q1, order);
  return [_e.x * RAD, _e.y * RAD, _e.z * RAD];
}

export function quatFromAxisAngleDeg(axis: Vec3, deg: number): Quat {
  _v1.set(axis[0], axis[1], axis[2]).normalize();
  _q1.setFromAxisAngle(_v1, deg * DEG);
  return [_q1.x, _q1.y, _q1.z, _q1.w];
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  _q1.set(a[0], a[1], a[2], a[3]);
  _q2.set(b[0], b[1], b[2], b[3]);
  _q1.multiply(_q2);
  return [_q1.x, _q1.y, _q1.z, _q1.w];
}

export function quatInvert(a: Quat): Quat {
  return [-a[0], -a[1], -a[2], a[3]];
}

export function quatNormalize(a: Quat): Quat {
  const l = Math.hypot(a[0], a[1], a[2], a[3]);
  if (l < 1e-12) return [0, 0, 0, 1];
  return [a[0] / l, a[1] / l, a[2] / l, a[3] / l];
}

export function quatDot(a: Quat, b: Quat): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}

/**
 * Sphärische Interpolation auf dem kürzesten Weg (kein Umschlagen bei q und −q).
 * Für t außerhalb von 0 … 1 wird die Drehung auf demselben Bogen fortgesetzt (Ausholen, Überschwingen).
 */
export function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  if (t < 0 || t > 1) return quatSlerpUnclamped(a, b, t);
  _q1.set(a[0], a[1], a[2], a[3]);
  _q2.set(b[0], b[1], b[2], b[3]);
  _q1.slerp(_q2, t);
  return [_q1.x, _q1.y, _q1.z, _q1.w];
}

function quatSlerpUnclamped(a: Quat, b: Quat, t: number): Quat {
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cos < 0) {
    cos = -cos;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let sa = 1 - t;
  let sb = t;
  if (cos < 0.999999) {
    const theta = Math.acos(Math.min(1, cos));
    const sin = Math.sin(theta);
    sa = Math.sin((1 - t) * theta) / sin;
    sb = Math.sin(t * theta) / sin;
  }
  return quatNormalize([a[0] * sa + bx * sb, a[1] * sa + by * sb, a[2] * sa + bz * sb, a[3] * sa + bw * sb]);
}

/** Winkel zwischen zwei Rotationen in Grad. */
export function quatAngleDeg(a: Quat, b: Quat): number {
  const d = Math.min(1, Math.abs(quatDot(quatNormalize(a), quatNormalize(b))));
  return 2 * Math.acos(d) * RAD;
}

/** Rotation, die den Einheitsvektor `from` auf dem kürzesten Weg nach `to` dreht. */
export function quatFromUnitVectors(from: Vec3, to: Vec3): Quat {
  _v1.set(from[0], from[1], from[2]).normalize();
  _v2.set(to[0], to[1], to[2]).normalize();
  _q1.setFromUnitVectors(_v1, _v2);
  return [_q1.x, _q1.y, _q1.z, _q1.w];
}

export function rotateVec3(q: Quat, v: Vec3): Vec3 {
  _q1.set(q[0], q[1], q[2], q[3]);
  _v1.set(v[0], v[1], v[2]).applyQuaternion(_q1);
  return [_v1.x, _v1.y, _v1.z];
}

/** Spiegelung einer Rotation an der YZ-Ebene (x → −x). */
export function mirrorQuatX(q: Quat): Quat {
  return [q[0], -q[1], -q[2], q[3]];
}

export function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vec3Scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function vec3Lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function vec3Length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function vec3Distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function vec3Equals(a: Vec3, b: Vec3, eps = 1e-9): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps && Math.abs(a[2] - b[2]) <= eps;
}

export function quatEquals(a: Quat, b: Quat, eps = 1e-9): boolean {
  return (
    Math.abs(a[0] - b[0]) <= eps &&
    Math.abs(a[1] - b[1]) <= eps &&
    Math.abs(a[2] - b[2]) <= eps &&
    Math.abs(a[3] - b[3]) <= eps
  );
}

export function composeMatrix(t: Transform, out = new Matrix4()): Matrix4 {
  _v1.set(t.position[0], t.position[1], t.position[2]);
  _q1.set(t.rotation[0], t.rotation[1], t.rotation[2], t.rotation[3]);
  _v2.set(t.scale[0], t.scale[1], t.scale[2]);
  return out.compose(_v1, _q1, _v2);
}

export function decomposeMatrix(m: Matrix4): Transform {
  m.decompose(_v1, _q1, _v3);
  return {
    position: [_v1.x, _v1.y, _v1.z],
    rotation: [_q1.x, _q1.y, _q1.z, _q1.w],
    scale: [_v3.x, _v3.y, _v3.z],
  };
}

/** Blickrichtung einer Kamera (−Z) vom Standort auf einen Zielpunkt, mit optionalem Rollwinkel. */
export function lookAtQuat(position: Vec3, target: Vec3, rollDeg = 0): Quat {
  const m = new Matrix4();
  _v1.set(position[0], position[1], position[2]);
  _v2.set(target[0], target[1], target[2]);
  if (_v1.distanceToSquared(_v2) < 1e-12) return [0, 0, 0, 1];
  _v3.set(0, 1, 0);
  // Blick senkrecht nach oben/unten: Ersatz-Hochachse, damit die Matrix definiert bleibt.
  const dir = _v2.clone().sub(_v1).normalize();
  if (Math.abs(dir.y) > 0.9999) _v3.set(0, 0, dir.y > 0 ? 1 : -1);
  m.lookAt(_v1, _v2, _v3);
  _q1.setFromRotationMatrix(m);
  if (rollDeg !== 0) {
    _q2.setFromAxisAngle(new Vector3(0, 0, 1), rollDeg * DEG);
    _q1.multiply(_q2);
  }
  return [_q1.x, _q1.y, _q1.z, _q1.w];
}

export function roundTo(v: number, digits: number): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Brennweite in Millimetern für ein vertikales Sichtfeld, bezogen auf 24 mm
 * Sensorhöhe (Kleinbild-/Vollformat 36 × 24 mm): f = 12 / tan(vFOV / 2).
 * Die Definition ist unabhängig vom Seitenverhältnis der Ausgabe.
 */
export const SENSOR_HEIGHT_MM = 24;

export function fovToFocalLength(fovDeg: number): number {
  return SENSOR_HEIGHT_MM / 2 / Math.tan((fovDeg * DEG) / 2);
}

export function focalLengthToFov(focalMm: number): number {
  return 2 * Math.atan(SENSOR_HEIGHT_MM / 2 / focalMm) * RAD;
}
