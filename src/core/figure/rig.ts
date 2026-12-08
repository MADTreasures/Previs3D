import type { FigureProportions, JointId, Vec3 } from '../types';
import { JOINT_IDS } from '../types';
import { clamp } from '../math';

/**
 * Rig der eingebauten Standardfigur ("Mannequin").
 *
 * Ruhepose ist die T-Pose. In der Ruhepose sind die lokalen Achsen ALLER Gelenke
 * parallel zu den Achsen der Figur (X = links, Y = oben, Z = vorn). Dadurch gilt:
 *  - eine Pose ist einfach eine Rotation pro Gelenk relativ zur T-Pose,
 *  - Spiegeln ist exakt (x, y, z, w) → (x, −y, −z, w) plus Tausch links/rechts.
 *
 * Alle Längen sind in "Rig-Einheiten" angegeben: Meter für die 1,75 m große
 * Referenzfigur. Die tatsächliche Körpergröße entsteht durch eine einheitliche
 * Skalierung des gesamten Rigs (`RigMetrics.scale`).
 */

export const REF_HEIGHT = 1.75;

export const JOINT_PARENT: Record<JointId, JointId | null> = {
  pelvis: null,
  spine: 'pelvis',
  chest: 'spine',
  neck: 'chest',
  head: 'neck',
  clavicle_l: 'chest',
  upperarm_l: 'clavicle_l',
  forearm_l: 'upperarm_l',
  hand_l: 'forearm_l',
  clavicle_r: 'chest',
  upperarm_r: 'clavicle_r',
  forearm_r: 'upperarm_r',
  hand_r: 'forearm_r',
  thigh_l: 'pelvis',
  shin_l: 'thigh_l',
  foot_l: 'shin_l',
  thigh_r: 'pelvis',
  shin_r: 'thigh_r',
  foot_r: 'shin_r',
};

export const JOINT_LABELS: Record<JointId, string> = {
  pelvis: 'Becken',
  spine: 'Wirbelsäule (Taille)',
  chest: 'Brustkorb',
  neck: 'Hals',
  head: 'Kopf',
  clavicle_l: 'Schulter links',
  upperarm_l: 'Oberarm links',
  forearm_l: 'Ellbogen links',
  hand_l: 'Handgelenk links',
  clavicle_r: 'Schulter rechts',
  upperarm_r: 'Oberarm rechts',
  forearm_r: 'Ellbogen rechts',
  hand_r: 'Handgelenk rechts',
  thigh_l: 'Hüfte links',
  shin_l: 'Knie links',
  foot_l: 'Fußgelenk links',
  thigh_r: 'Hüfte rechts',
  shin_r: 'Knie rechts',
  foot_r: 'Fußgelenk rechts',
};

export const MIRROR_JOINT: Record<JointId, JointId> = {
  pelvis: 'pelvis',
  spine: 'spine',
  chest: 'chest',
  neck: 'neck',
  head: 'head',
  clavicle_l: 'clavicle_r',
  upperarm_l: 'upperarm_r',
  forearm_l: 'forearm_r',
  hand_l: 'hand_r',
  clavicle_r: 'clavicle_l',
  upperarm_r: 'upperarm_l',
  forearm_r: 'forearm_l',
  hand_r: 'hand_l',
  thigh_l: 'thigh_r',
  shin_l: 'shin_r',
  foot_l: 'foot_r',
  thigh_r: 'thigh_l',
  shin_r: 'shin_l',
  foot_r: 'foot_l',
};

export function jointSide(joint: JointId): 'l' | 'r' | 'c' {
  if (joint.endsWith('_l')) return 'l';
  if (joint.endsWith('_r')) return 'r';
  return 'c';
}

/** Maße der Referenzfigur (1,75 m) in Metern. */
export const REF = {
  ankleHeight: 0.08,
  shin: 0.42,
  thigh: 0.42,
  /** Abstand Beckengelenk → Hüftgelenke (nach unten). */
  hipDrop: 0.04,
  hipHalfWidth: 0.09,
  spine: 0.11,
  chest: 0.15,
  neckBase: 0.265,
  neckBack: -0.012,
  headJoint: 0.08,
  headForward: 0.006,
  /** Kopfgelenk → Scheitel. */
  headTop: 0.185,
  clavicle: [0.025, 0.21, 0.02] as Vec3,
  shoulder: [0.16, -0.015, -0.02] as Vec3,
  upperArm: 0.295,
  forearm: 0.255,
  hand: 0.185,
  footFront: 0.2,
  footBack: 0.06,
} as const;

export const DEFAULT_PROPORTIONS: FigureProportions = {
  height: 1.75,
  legLength: 1,
  torsoLength: 1,
  armLength: 1,
  shoulderWidth: 1,
  hipWidth: 1,
  headSize: 1,
  bulk: 1,
};

export const PROPORTION_LIMITS: Record<keyof FigureProportions, [number, number]> = {
  height: [0.5, 3],
  legLength: [0.7, 1.35],
  torsoLength: [0.75, 1.3],
  armLength: [0.7, 1.35],
  shoulderWidth: [0.7, 1.4],
  hipWidth: [0.7, 1.4],
  headSize: [0.75, 1.5],
  bulk: [0.6, 1.8],
};

export function sanitizeProportions(p: Partial<FigureProportions> | undefined): FigureProportions {
  const out = { ...DEFAULT_PROPORTIONS };
  if (!p) return out;
  for (const key of Object.keys(out) as (keyof FigureProportions)[]) {
    const v = p[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      const [min, max] = PROPORTION_LIMITS[key];
      out[key] = clamp(v, min, max);
    }
  }
  return out;
}

export interface RigMetrics {
  proportions: FigureProportions;
  /** Einheitliche Skalierung von Rig-Einheiten auf Meter. */
  scale: number;
  /** Lokale Ruheverschiebung jedes Gelenks gegenüber seinem Elterngelenk (Rig-Einheiten). */
  offsets: Record<JointId, Vec3>;
  /** Höhe der Figur in Rig-Einheiten vor der einheitlichen Skalierung. */
  rawHeight: number;
  /** Maßstab der Hände gegenüber der Referenzfigur (wächst mit der Armlänge). */
  handScale: number;
  lengths: {
    thigh: number;
    shin: number;
    upperArm: number;
    forearm: number;
    hand: number;
  };
}

export function computeRigMetrics(input: Partial<FigureProportions> | undefined): RigMetrics {
  const p = sanitizeProportions(input);
  const thigh = REF.thigh * p.legLength;
  const shin = REF.shin * p.legLength;
  const upperArm = REF.upperArm * p.armLength;
  const forearm = REF.forearm * p.armLength;
  const handScale = 0.5 + 0.5 * p.armLength;
  const hand = REF.hand * handScale;
  const spine = REF.spine * p.torsoLength;
  const chest = REF.chest * p.torsoLength;
  const neckBase = REF.neckBase * p.torsoLength;

  const pelvisY = REF.ankleHeight + shin + thigh + REF.hipDrop;
  const rawHeight = pelvisY + spine + chest + neckBase + REF.headJoint + REF.headTop * p.headSize;

  const hipX = REF.hipHalfWidth * p.hipWidth;
  const clavX = REF.clavicle[0];
  const shoulderX = REF.shoulder[0] * p.shoulderWidth;

  const offsets: Record<JointId, Vec3> = {
    pelvis: [0, pelvisY, 0],
    spine: [0, spine, 0],
    chest: [0, chest, 0],
    neck: [0, neckBase, REF.neckBack],
    head: [0, REF.headJoint, REF.headForward],
    clavicle_l: [clavX, REF.clavicle[1] * p.torsoLength, REF.clavicle[2]],
    upperarm_l: [shoulderX, REF.shoulder[1], REF.shoulder[2]],
    forearm_l: [upperArm, 0, 0],
    hand_l: [forearm, 0, 0],
    clavicle_r: [-clavX, REF.clavicle[1] * p.torsoLength, REF.clavicle[2]],
    upperarm_r: [-shoulderX, REF.shoulder[1], REF.shoulder[2]],
    forearm_r: [-upperArm, 0, 0],
    hand_r: [-forearm, 0, 0],
    thigh_l: [hipX, -REF.hipDrop, 0],
    shin_l: [0, -thigh, 0],
    foot_l: [0, -shin, 0],
    thigh_r: [-hipX, -REF.hipDrop, 0],
    shin_r: [0, -thigh, 0],
    foot_r: [0, -shin, 0],
  };

  return {
    proportions: p,
    scale: p.height / rawHeight,
    offsets,
    rawHeight,
    handScale,
    lengths: { thigh, shin, upperArm, forearm, hand },
  };
}

// ---------------------------------------------------------------------------
// Gliedmaßen für inverse Kinematik
// ---------------------------------------------------------------------------

export type LimbId = 'arm_l' | 'arm_r' | 'leg_l' | 'leg_r';

export interface LimbDef {
  root: JointId;
  mid: JointId;
  end: JointId;
  /** Knochenrichtung von root und mid im lokalen Ruhesystem. */
  axis: Vec3;
  /** Scharnierachse des mittleren Gelenks; positive Drehung = Beugen. */
  hinge: Vec3;
  /** Bevorzugte Richtung des mittleren Gelenks (Ellbogen/Knie) im Rig-Raum, falls gestreckt. */
  defaultPole: Vec3;
  label: string;
  /** Maximaler Beugewinkel in Grad. */
  maxFlex: number;
}

export const LIMBS: Record<LimbId, LimbDef> = {
  arm_l: {
    root: 'upperarm_l',
    mid: 'forearm_l',
    end: 'hand_l',
    axis: [1, 0, 0],
    hinge: [0, -1, 0],
    defaultPole: [0.35, -0.5, -0.8],
    label: 'Hand links',
    maxFlex: 150,
  },
  arm_r: {
    root: 'upperarm_r',
    mid: 'forearm_r',
    end: 'hand_r',
    axis: [-1, 0, 0],
    hinge: [0, 1, 0],
    defaultPole: [-0.35, -0.5, -0.8],
    label: 'Hand rechts',
    maxFlex: 150,
  },
  leg_l: {
    root: 'thigh_l',
    mid: 'shin_l',
    end: 'foot_l',
    axis: [0, -1, 0],
    hinge: [1, 0, 0],
    defaultPole: [0.05, 0, 1],
    label: 'Fuß links',
    maxFlex: 155,
  },
  leg_r: {
    root: 'thigh_r',
    mid: 'shin_r',
    end: 'foot_r',
    axis: [0, -1, 0],
    hinge: [1, 0, 0],
    defaultPole: [-0.05, 0, 1],
    label: 'Fuß rechts',
    maxFlex: 155,
  },
};

export const LIMB_IDS = Object.keys(LIMBS) as LimbId[];

export function limbOfEndJoint(joint: JointId): LimbId | null {
  for (const id of LIMB_IDS) if (LIMBS[id].end === joint) return id;
  return null;
}

// ---------------------------------------------------------------------------
// Anatomische Messpunkte für die 2D-Pose (OpenPose BODY_18)
// ---------------------------------------------------------------------------

export interface Landmark {
  joint: JointId;
  /** Versatz im lokalen System des Gelenks (Rig-Einheiten); Kopfpunkte skalieren mit der Kopfgröße. */
  offset: Vec3;
  scalesWithHead: boolean;
  /**
   * Abstand des Punkts zur Körperoberfläche (Rig-Einheiten). Dient als Toleranz
   * beim Verdeckungstest: Gelenkzentren liegen im Inneren des Körpers.
   */
  surfaceDepth: number;
}

export const HEAD_LANDMARKS = {
  nose: { joint: 'head', offset: [0, 0.058, 0.128], scalesWithHead: true, surfaceDepth: 0.02 },
  eye_l: { joint: 'head', offset: [0.032, 0.088, 0.104], scalesWithHead: true, surfaceDepth: 0.03 },
  eye_r: { joint: 'head', offset: [-0.032, 0.088, 0.104], scalesWithHead: true, surfaceDepth: 0.03 },
  ear_l: { joint: 'head', offset: [0.08, 0.072, 0.018], scalesWithHead: true, surfaceDepth: 0.03 },
  ear_r: { joint: 'head', offset: [-0.08, 0.072, 0.018], scalesWithHead: true, surfaceDepth: 0.03 },
} satisfies Record<string, Landmark>;

export { JOINT_IDS };

// ---------------------------------------------------------------------------
// Kontaktkugeln: grobe Körperhülle für Bodenkontakt (Rig-Einheiten)
// ---------------------------------------------------------------------------

export interface ContactSphere {
  joint: JointId;
  offset: Vec3;
  radius: number;
  /** Radius wächst mit der Kräftigkeit der Figur. */
  bulk: boolean;
  /** Versatz und Radius skalieren mit der Kopfgröße. */
  head?: boolean;
}

const footContacts = (joint: JointId): ContactSphere[] => [
  { joint, offset: [0, -0.06, -0.055], radius: 0.02, bulk: false },
  { joint, offset: [0, -0.066, 0.185], radius: 0.014, bulk: false },
  { joint, offset: [0.04, -0.066, 0.12], radius: 0.014, bulk: false },
  { joint, offset: [-0.04, -0.066, 0.12], radius: 0.014, bulk: false },
];

export const CONTACT_SPHERES: ContactSphere[] = [
  ...footContacts('foot_l'),
  ...footContacts('foot_r'),
  { joint: 'shin_l', offset: [0, 0, 0], radius: 0.055, bulk: true },
  { joint: 'shin_r', offset: [0, 0, 0], radius: 0.055, bulk: true },
  { joint: 'shin_l', offset: [0, -0.2, -0.01], radius: 0.05, bulk: true },
  { joint: 'shin_r', offset: [0, -0.2, -0.01], radius: 0.05, bulk: true },
  { joint: 'thigh_l', offset: [0, 0, 0], radius: 0.088, bulk: true },
  { joint: 'thigh_r', offset: [0, 0, 0], radius: 0.088, bulk: true },
  { joint: 'thigh_l', offset: [0, -0.2, 0], radius: 0.075, bulk: true },
  { joint: 'thigh_r', offset: [0, -0.2, 0], radius: 0.075, bulk: true },
  { joint: 'pelvis', offset: [0, -0.04, 0], radius: 0.105, bulk: true },
  { joint: 'spine', offset: [0, 0.06, 0], radius: 0.09, bulk: true },
  { joint: 'chest', offset: [0, 0.1, 0.005], radius: 0.112, bulk: true },
  { joint: 'head', offset: [0, 0.085, 0.018], radius: 0.097, bulk: false, head: true },
  { joint: 'upperarm_l', offset: [0, 0, 0], radius: 0.058, bulk: true },
  { joint: 'upperarm_r', offset: [0, 0, 0], radius: 0.058, bulk: true },
  { joint: 'forearm_l', offset: [0, 0, 0], radius: 0.04, bulk: true },
  { joint: 'forearm_r', offset: [0, 0, 0], radius: 0.04, bulk: true },
  { joint: 'hand_l', offset: [0, 0, 0], radius: 0.027, bulk: false },
  { joint: 'hand_r', offset: [0, 0, 0], radius: 0.027, bulk: false },
  { joint: 'hand_l', offset: [0.15, 0, 0], radius: 0.018, bulk: false },
  { joint: 'hand_r', offset: [-0.15, 0, 0], radius: 0.018, bulk: false },
];
