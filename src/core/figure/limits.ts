import { Euler, Quaternion, Vector3 } from 'three';
import type { JointId, Quat, Vec3 } from '../types';
import { DEG, RAD, clamp, type EulerOrder } from '../math';

/**
 * Gelenkgrenzen der Standardfigur.
 *
 * Zwei Arten:
 *  - 'euler': Zerlegung in drei Winkel. Die Reihenfolge ist je Gelenk so gewählt,
 *    dass die mittlere Achse nur einen kleinen Bereich nutzt (keine Singularität
 *    im erlaubten Bereich). Geeignet für Scharniere, Wirbelsäule, Hüfte, Fuß.
 *  - 'swingTwist': Zerlegung in Verdrehung um die Knochenachse und Schwenk der
 *    Knochenachse. Der Schwenk wird auf einen Kegel um eine Referenzrichtung
 *    begrenzt. Geeignet für die Schulter, die mehr als eine Halbkugel abdeckt.
 *
 * Die Grenzen sind bewusst großzügig: Sie verhindern klar unmögliche Stellungen
 * (durchgedrückte Knie und Ellbogen, verdrehte Gliedmaßen), ohne ausdrucksstarke
 * Posen zu blockieren.
 */
export type JointLimit =
  | { type: 'free' }
  | { type: 'euler'; order: EulerOrder; min: Vec3; max: Vec3 }
  | { type: 'swingTwist'; axis: Vec3; ref: Vec3; maxSwing: number; twistMin: number; twistMax: number };

function mirrorEuler(l: Extract<JointLimit, { type: 'euler' }>): JointLimit {
  return {
    type: 'euler',
    order: l.order,
    min: [l.min[0], -l.max[1], -l.max[2]],
    max: [l.max[0], -l.min[1], -l.min[2]],
  };
}

function mirrorSwingTwist(l: Extract<JointLimit, { type: 'swingTwist' }>): JointLimit {
  return {
    type: 'swingTwist',
    axis: [-l.axis[0], l.axis[1], l.axis[2]],
    ref: [-l.ref[0], l.ref[1], l.ref[2]],
    maxSwing: l.maxSwing,
    // Gespiegelte Verdrehung um die gespiegelte Achse wechselt das Vorzeichen.
    twistMin: -l.twistMax,
    twistMax: -l.twistMin,
  };
}

const clavicleL: Extract<JointLimit, { type: 'euler' }> = {
  type: 'euler',
  order: 'YZX',
  min: [-10, -25, -12],
  max: [10, 25, 38],
};

const upperarmL: Extract<JointLimit, { type: 'swingTwist' }> = {
  type: 'swingTwist',
  axis: [1, 0, 0],
  // Referenzrichtung leicht nach vorn geneigt: Arme können vor den Körper,
  // aber nicht hinter dem Rücken zur Gegenseite geführt werden.
  ref: [0.75, 0, 0.66],
  maxSwing: 128,
  twistMin: -110,
  twistMax: 110,
};

const forearmL: Extract<JointLimit, { type: 'euler' }> = {
  type: 'euler',
  order: 'YZX',
  // Y negativ = Beugen. X = Unterarmdrehung (Pronation/Supination).
  min: [-95, -150, 0],
  max: [95, 3, 0],
};

const handL: Extract<JointLimit, { type: 'euler' }> = {
  type: 'euler',
  order: 'ZYX',
  min: [-35, -35, -80],
  max: [35, 45, 75],
};

const thighL: Extract<JointLimit, { type: 'euler' }> = {
  type: 'euler',
  order: 'XZY',
  // X negativ = Bein nach vorn. Z positiv = Abspreizen (links).
  min: [-130, -50, -35],
  max: [40, 50, 70],
};

const shinL: Extract<JointLimit, { type: 'euler' }> = {
  type: 'euler',
  order: 'XZY',
  min: [-3, -12, 0],
  max: [155, 12, 0],
};

const footL: Extract<JointLimit, { type: 'euler' }> = {
  type: 'euler',
  order: 'XYZ',
  // X positiv = Fußspitze nach unten.
  min: [-35, -35, -28],
  max: [65, 35, 28],
};

export const JOINT_LIMITS: Record<JointId, JointLimit> = {
  pelvis: { type: 'free' },
  spine: { type: 'euler', order: 'XZY', min: [-30, -40, -30], max: [50, 40, 30] },
  chest: { type: 'euler', order: 'XZY', min: [-22, -35, -25], max: [38, 35, 25] },
  neck: { type: 'euler', order: 'XZY', min: [-38, -50, -30], max: [42, 50, 30] },
  head: { type: 'euler', order: 'XZY', min: [-38, -48, -28], max: [38, 48, 28] },
  clavicle_l: clavicleL,
  upperarm_l: upperarmL,
  forearm_l: forearmL,
  hand_l: handL,
  clavicle_r: mirrorEuler(clavicleL),
  upperarm_r: mirrorSwingTwist(upperarmL),
  forearm_r: mirrorEuler(forearmL),
  hand_r: mirrorEuler(handL),
  thigh_l: thighL,
  shin_l: shinL,
  foot_l: footL,
  thigh_r: mirrorEuler(thighL),
  shin_r: mirrorEuler(shinL),
  foot_r: mirrorEuler(footL),
};

const _q = new Quaternion();
const _e = new Euler();
const _axis = new Vector3();
const _ref = new Vector3();
const _dir = new Vector3();
const _n = new Vector3();
const _twist = new Quaternion();
const _swing = new Quaternion();
const EPS = 1e-4;

/** Zerlegt q = swing · twist (Verdrehung um `axis` wird zuerst angewandt). */
export function swingTwistDecompose(
  q: Quaternion,
  axis: Vector3,
  outSwing: Quaternion,
  outTwist: Quaternion,
): void {
  const d = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  outTwist.set(axis.x * d, axis.y * d, axis.z * d, q.w);
  const len = outTwist.length();
  if (len < 1e-8) {
    // 180°-Schwenk: Verdrehung ist nicht definiert, wir wählen keine.
    outTwist.set(0, 0, 0, 1);
  } else {
    outTwist.set(outTwist.x / len, outTwist.y / len, outTwist.z / len, outTwist.w / len);
  }
  outSwing.copy(q).multiply(_q.copy(outTwist).invert());
}

/** Verdrehwinkel (Grad, −180…180) einer reinen Verdrehung um `axis`. */
export function twistAngleDeg(twist: Quaternion, axis: Vector3): number {
  const s = twist.x * axis.x + twist.y * axis.y + twist.z * axis.z;
  let a = 2 * Math.atan2(s, twist.w) * RAD;
  if (a > 180) a -= 360;
  if (a < -180) a += 360;
  return a;
}

/**
 * Begrenzt eine lokale Gelenkrotation auf den zulässigen Bereich.
 * Liegt die Rotation bereits im Bereich, wird sie unverändert zurückgegeben.
 */
export function clampJointRotation(joint: JointId, rotation: Quat): Quat {
  const limit = JOINT_LIMITS[joint];
  if (limit.type === 'free') return rotation;

  if (limit.type === 'euler') {
    _q.set(rotation[0], rotation[1], rotation[2], rotation[3]).normalize();
    _e.setFromQuaternion(_q, limit.order);
    const x = _e.x * RAD;
    const y = _e.y * RAD;
    const z = _e.z * RAD;
    const cx = clamp(x, limit.min[0], limit.max[0]);
    const cy = clamp(y, limit.min[1], limit.max[1]);
    const cz = clamp(z, limit.min[2], limit.max[2]);
    if (Math.abs(cx - x) < EPS && Math.abs(cy - y) < EPS && Math.abs(cz - z) < EPS) return rotation;
    _e.set(cx * DEG, cy * DEG, cz * DEG, limit.order);
    _q.setFromEuler(_e);
    return [_q.x, _q.y, _q.z, _q.w];
  }

  _q.set(rotation[0], rotation[1], rotation[2], rotation[3]).normalize();
  _axis.set(limit.axis[0], limit.axis[1], limit.axis[2]).normalize();
  _ref.set(limit.ref[0], limit.ref[1], limit.ref[2]).normalize();
  swingTwistDecompose(_q, _axis, _swing, _twist);

  let changed = false;
  const twist = twistAngleDeg(_twist, _axis);
  const twistClamped = clamp(twist, limit.twistMin, limit.twistMax);
  if (Math.abs(twistClamped - twist) > EPS) {
    _twist.setFromAxisAngle(_axis, twistClamped * DEG);
    changed = true;
  }

  _dir.copy(_axis).applyQuaternion(_swing).normalize();
  const angle = Math.acos(clamp(_dir.dot(_ref), -1, 1)) * RAD;
  if (angle > limit.maxSwing + EPS) {
    _n.crossVectors(_ref, _dir);
    if (_n.lengthSq() < 1e-10) {
      // Genau entgegengesetzt zur Referenz: beliebige Senkrechte wählen.
      _n.set(0, 1, 0).cross(_ref);
      if (_n.lengthSq() < 1e-10) _n.set(1, 0, 0).cross(_ref);
    }
    _n.normalize();
    _dir.copy(_ref).applyAxisAngle(_n, limit.maxSwing * DEG).normalize();
    _swing.setFromUnitVectors(_axis, _dir);
    changed = true;
  }

  if (!changed) return rotation;
  _q.copy(_swing).multiply(_twist).normalize();
  return [_q.x, _q.y, _q.z, _q.w];
}

/** Prüft, ob eine Rotation die Gelenkgrenzen einhält (für Tests und Diagnose). */
export function isWithinLimits(joint: JointId, rotation: Quat, toleranceDeg = 0.05): boolean {
  const clamped = clampJointRotation(joint, rotation);
  if (clamped === rotation) return true;
  const dot = Math.abs(
    clamped[0] * rotation[0] + clamped[1] * rotation[1] + clamped[2] * rotation[2] + clamped[3] * rotation[3],
  );
  const n = Math.hypot(rotation[0], rotation[1], rotation[2], rotation[3]) || 1;
  return 2 * Math.acos(Math.min(1, dot / n)) * RAD <= toleranceDeg;
}
