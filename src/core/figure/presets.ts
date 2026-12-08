import { Quaternion, Vector3 } from 'three';
import type { FigureProportions, HandPose, JointId, Pose, Quat, Vec3 } from '../types';
import { mirrorQuatX, quatFromAxisAngleDeg, quatFromUnitVectors, quatMultiply } from '../math';
import { FigureSkeleton } from './skeleton';
import { MIRROR_JOINT, jointSide, type LimbId } from './rig';
import { clonePose, withHand } from './pose';
import { cloneHand, handPreset } from './hands';

/**
 * Grundposen der Standardfigur.
 *
 * Posen werden mit einem kleinen Baukasten beschrieben: Richtungen für Arme und
 * Beine, Beugewinkel für Ellbogen und Knie, optional Zielpunkte für Hände (per IK).
 * Beim Anwenden wird die Pose für die Proportionen der jeweiligen Figur auf den
 * Boden gestellt, damit z. B. die Füße nach "Sitzen" wirklich aufsetzen.
 *
 * Jede Vorlage bringt auch eine Handhaltung mit: ohne Angabe locker entspannte Hände,
 * sonst eine Hand-Vorlage oder eigene Werte. Das Gesicht gehört nicht zur Vorlage.
 */

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];

const mul = (...qs: Quat[]): Quat => qs.reduce((a, b) => quatMultiply(a, b));
const aa = quatFromAxisAngleDeg;

/** Linker Oberarm: zeigt in Richtung `dir`; twist > 0 dreht den Arm nach innen. */
export const armL = (dir: Vec3, twist = 0): Quat => mul(quatFromUnitVectors(X, dir), aa(X, twist));
/** Linker Ellbogen: Beugewinkel, optional Unterarmdrehung. */
export const elbowL = (flex: number, twist = 0): Quat => mul(aa([0, -1, 0], flex), aa(X, twist));
/** Linkes Bein: Oberschenkel zeigt in Richtung `dir`; turnOut > 0 dreht die Fußspitze nach außen. */
export const legL = (dir: Vec3, turnOut = 0): Quat => mul(quatFromUnitVectors([0, -1, 0], dir), aa(Y, turnOut));
export const knee = (flex: number): Quat => aa(X, flex);
/** Fuß: pitch > 0 senkt die Fußspitze. */
export const foot = (pitch: number, yaw = 0, roll = 0): Quat => mul(aa(X, pitch), aa(Y, yaw), aa(Z, roll));
/** Rumpf/Hals/Kopf: forward > 0 beugt nach vorn, turnLeft > 0 dreht nach links, leanRight > 0 neigt nach rechts. */
export const bend = (forward: number, turnLeft = 0, leanRight = 0): Quat =>
  mul(aa(Y, turnLeft), aa(X, forward), aa(Z, leanRight));
/** Linke Hand: flex > 0 beugt die Hand zur Handfläche. */
export const handL = (flex: number, side = 0, twist = 0): Quat => mul(aa(Z, -flex), aa(Y, side), aa(X, twist));

const mirrorDir = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];

class PoseBuilder {
  readonly skeleton = new FigureSkeleton();

  set(joint: JointId, q: Quat): this {
    this.skeleton.bones[joint].quaternion.set(q[0], q[1], q[2], q[3]).normalize();
    return this;
  }

  /** Setzt ein linkes Gelenk und spiegelbildlich das rechte. */
  both(leftJoint: JointId, q: Quat): this {
    this.set(leftJoint, q);
    this.set(MIRROR_JOINT[leftJoint], mirrorQuatX(q));
    return this;
  }

  /** Setzt ein rechtes Gelenk aus der Beschreibung für die linke Seite. */
  right(leftJoint: JointId, q: Quat): this {
    return this.set(MIRROR_JOINT[leftJoint], mirrorQuatX(q));
  }

  root(x: number, y: number, z: number): this {
    const rest = this.skeleton.metrics.offsets.pelvis;
    this.skeleton.bones.pelvis.position.set(rest[0] + x, rest[1] + y, rest[2] + z);
    return this;
  }

  /** Führt Hand oder Fuß per IK an einen Punkt im Rig-Raum. */
  reach(limb: LimbId, target: Vec3, pole?: Vec3): this {
    this.skeleton.solveLimb(limb, new Vector3(...target), {
      pole: pole ? new Vector3(...pole) : null,
      respectLimits: true,
    });
    return this;
  }

  /** Führt beide Hände spiegelbildlich an Zielpunkte (Angabe für links). */
  reachBothHands(target: Vec3, pole?: Vec3): this {
    this.reach('arm_l', target, pole);
    this.reach('arm_r', mirrorDir(target), pole ? mirrorDir(pole) : undefined);
    return this;
  }

  /** Richtet das Endgelenk einer Gliedmaße im Rig-Raum aus. */
  orientEnd(joint: JointId, rigRotation: Quat): this {
    this.skeleton.updateRigSpace();
    const bone = this.skeleton.bones[joint];
    const parent = bone.parent!;
    const parentQuat = this.skeleton.getRigQuaternion(parent.userData.jointId as JointId);
    const q = parentQuat.invert().multiply(new Quaternion(...rigRotation));
    bone.quaternion.copy(q).normalize();
    return this;
  }

  build(): Pose {
    return this.skeleton.readPose();
  }
}

/** Handhaltung einer Vorlage: Kennung einer Hand-Vorlage oder eigene Werte. */
export type HandSpec = string | HandPose;

/** Hand-Vorlage, die gilt, wenn eine Körperpose nichts anderes angibt. */
export const DEFAULT_HAND_ID = 'relaxed';

/** Offene Hand mit leicht gespreizten Fingern – zum Winken oder Hochreißen der Arme. */
const OPEN_HAND: HandPose = { base: [0.1, 0, 0, 0, 0], curl: [0.05, 0.04, 0.04, 0.05, 0.06], spread: 0.45 };

export interface PosePreset {
  id: string;
  label: string;
  group: 'Grundposen' | 'Bewegung' | 'Gesten';
  hint?: string;
  /** Nach dem Anwenden auf den Boden stellen (Standard: ja). */
  ground?: boolean;
  /** Haltung beider Hände oder je Seite; nicht genannte Hände sind locker entspannt. */
  hands?: HandSpec | { l?: HandSpec; r?: HandSpec };
  build: (b: PoseBuilder) => void;
}

const relaxedArms = (b: PoseBuilder): void => {
  b.both('upperarm_l', armL([0.13, -1, 0.02], 10));
  b.both('forearm_l', elbowL(14));
  b.both('hand_l', handL(6));
};

const relaxedLegs = (b: PoseBuilder): void => {
  b.both('thigh_l', legL([0.035, -1, 0], 6));
};

export const POSE_PRESETS: PosePreset[] = [
  {
    id: 'stand',
    label: 'Stehen',
    group: 'Grundposen',
    hint: 'Entspannter Stand, Arme locker am Körper',
    build: (b) => {
      relaxedArms(b);
      relaxedLegs(b);
    },
  },
  {
    id: 'tpose',
    label: 'Arme ausgestreckt (T-Pose)',
    group: 'Grundposen',
    hint: 'Ruhepose des Rigs',
    hands: 'flat',
    build: () => {},
  },
  {
    id: 'apose',
    label: 'A-Pose',
    group: 'Grundposen',
    hands: 'flat',
    build: (b) => {
      b.both('upperarm_l', armL([1, -1, 0]));
      b.both('thigh_l', legL([0.08, -1, 0], 4));
    },
  },
  {
    id: 'sit',
    label: 'Sitzen',
    group: 'Grundposen',
    hint: 'Passend zu einer Sitzhöhe von ca. 46 cm',
    build: (b) => {
      b.root(0, -0.375, 0);
      b.set('spine', bend(5));
      b.set('chest', bend(-2));
      b.both('thigh_l', legL([0.06, -0.108, 0.994], 0));
      b.both('shin_l', knee(83.8));
      b.both('upperarm_l', armL([0.1, -1, 0.34], 12));
      b.both('forearm_l', elbowL(52));
      b.both('hand_l', handL(10));
    },
  },
  {
    id: 'sitFloor',
    label: 'Sitzen am Boden',
    group: 'Grundposen',
    build: (b) => {
      b.root(0, -0.8, 0);
      b.set('pelvis', bend(-8));
      b.set('spine', bend(10));
      b.set('chest', bend(6));
      b.both('thigh_l', legL([0.12, -0.2, 0.97], 8));
      b.both('shin_l', knee(22));
      b.both('foot_l', foot(-5));
      b.both('upperarm_l', armL([0.3, -0.85, -0.42], 0));
      b.both('forearm_l', elbowL(8));
      b.both('hand_l', handL(-55));
    },
  },
  {
    id: 'kneel',
    label: 'Knien',
    group: 'Grundposen',
    build: (b) => {
      b.root(0, -0.44, 0);
      b.both('thigh_l', legL([0.03, -1, 0.02], 0));
      b.both('shin_l', knee(102));
      b.both('foot_l', foot(62));
      relaxedArms(b);
    },
  },
  {
    id: 'kneelOne',
    label: 'Halbkniestand',
    group: 'Grundposen',
    hint: 'Rechtes Knie am Boden, linker Fuß aufgestellt',
    build: (b) => {
      b.root(0, -0.44, 0);
      b.set('spine', bend(4));
      b.set('thigh_l', legL([0.06, -0.04, 1], 0));
      b.set('shin_l', knee(88));
      b.right('thigh_l', legL([0.03, -1, -0.06], 0));
      b.right('shin_l', knee(104));
      b.right('foot_l', foot(60));
      b.set('upperarm_l', armL([0.12, -0.8, 0.6], 14));
      b.set('forearm_l', elbowL(46));
      b.right('upperarm_l', armL([0.13, -1, 0.02], 10));
      b.right('forearm_l', elbowL(14));
    },
  },
  {
    id: 'crouch',
    label: 'Hocken',
    group: 'Grundposen',
    build: (b) => {
      b.root(0, -0.62, -0.1);
      b.set('pelvis', bend(18));
      b.set('spine', bend(14));
      b.set('chest', bend(8));
      b.set('neck', bend(-14));
      b.set('head', bend(-12));
      b.both('thigh_l', legL([0.22, 0.32, 0.92], 14));
      b.both('shin_l', knee(138));
      b.both('foot_l', foot(-28));
      b.both('upperarm_l', armL([0.12, -0.55, 0.82], 20));
      b.both('forearm_l', elbowL(38));
    },
  },
  {
    id: 'lie',
    label: 'Liegen (Rücken)',
    group: 'Grundposen',
    build: (b) => {
      b.root(0, -0.85, -0.08);
      b.set('pelvis', aa(X, -90));
      b.both('thigh_l', legL([0.06, -1, 0], 10));
      b.both('foot_l', foot(18));
      b.both('upperarm_l', armL([0.3, -1, 0], 0));
      b.both('forearm_l', elbowL(8));
    },
  },
  {
    id: 'lieProne',
    label: 'Liegen (Bauch)',
    group: 'Grundposen',
    build: (b) => {
      b.root(0, -0.85, 0.08);
      b.set('pelvis', aa(X, 90));
      b.set('neck', bend(-18));
      b.set('head', bend(-22));
      b.both('thigh_l', legL([0.06, -1, 0], 4));
      b.both('foot_l', foot(55));
      b.both('upperarm_l', armL([0.62, 0.72, 0.3], -20));
      b.both('forearm_l', elbowL(95));
    },
  },
  {
    id: 'walk',
    label: 'Gehen',
    group: 'Bewegung',
    hint: 'Schrittstellung, linkes Bein vorn',
    build: (b) => {
      b.set('pelvis', bend(2, -5));
      b.set('spine', bend(2, 4));
      b.set('chest', bend(2, 7));
      b.set('neck', bend(-3, -4));
      b.set('thigh_l', legL([0.02, -0.906, 0.423], 3));
      b.set('shin_l', knee(9));
      b.set('foot_l', foot(-12));
      b.right('thigh_l', legL([0.02, -0.951, -0.309], 3));
      b.right('shin_l', knee(24));
      b.right('foot_l', foot(24));
      b.set('upperarm_l', armL([0.14, -0.95, -0.3], 10));
      b.set('forearm_l', elbowL(14));
      b.right('upperarm_l', armL([0.12, -0.9, 0.4], 12));
      b.right('forearm_l', elbowL(30));
    },
  },
  {
    id: 'run',
    label: 'Laufen',
    group: 'Bewegung',
    hint: 'Laufschritt, linkes Knie vorn',
    build: (b) => {
      b.set('pelvis', bend(10, -8));
      b.set('spine', bend(6, 6));
      b.set('chest', bend(6, 10));
      b.set('neck', bend(-10, -6));
      b.set('head', bend(-8));
      b.set('thigh_l', legL([0.02, -0.56, 0.83], 0));
      b.set('shin_l', knee(92));
      b.set('foot_l', foot(12));
      b.right('thigh_l', legL([0.02, -0.9, -0.44], 0));
      b.right('shin_l', knee(48));
      b.right('foot_l', foot(40));
      b.set('upperarm_l', armL([0.16, -0.78, -0.6], 6));
      b.set('forearm_l', elbowL(88));
      b.right('upperarm_l', armL([0.1, -0.62, 0.78], 20));
      b.right('forearm_l', elbowL(96));
    },
  },
  {
    id: 'jump',
    label: 'Sprung',
    group: 'Bewegung',
    ground: false,
    build: (b) => {
      b.root(0, 0.35, 0);
      b.set('spine', bend(-6));
      b.set('chest', bend(-8));
      b.set('head', bend(-10));
      b.set('thigh_l', legL([0.08, -0.72, 0.69], 0));
      b.set('shin_l', knee(100));
      b.set('foot_l', foot(35));
      b.right('thigh_l', legL([0.1, -0.96, -0.26], 0));
      b.right('shin_l', knee(70));
      b.right('foot_l', foot(45));
      b.both('upperarm_l', armL([0.62, 0.72, 0.1], -70));
      b.both('forearm_l', elbowL(35));
    },
  },
  {
    id: 'fight',
    label: 'Kampfhaltung',
    group: 'Bewegung',
    hands: 'fist',
    build: (b) => {
      b.set('pelvis', bend(6, -28));
      b.set('spine', bend(6, 8));
      b.set('chest', bend(4, 10));
      b.set('neck', bend(4, 10));
      b.set('thigh_l', legL([0.2, -0.86, 0.46], 18));
      b.set('shin_l', knee(42));
      b.set('foot_l', foot(-8, 6));
      b.right('thigh_l', legL([0.22, -0.88, -0.42], 26));
      b.right('shin_l', knee(46));
      b.right('foot_l', foot(18));
      b.set('upperarm_l', armL([0.22, -0.5, 0.84], 36));
      b.set('forearm_l', elbowL(104));
      b.set('hand_l', handL(20));
      b.right('upperarm_l', armL([0.3, -0.88, 0.36], 40));
      b.right('forearm_l', elbowL(128));
      b.right('hand_l', handL(20));
    },
  },
  {
    id: 'wave',
    label: 'Winken',
    group: 'Gesten',
    hint: 'Rechter Arm erhoben',
    hands: { r: OPEN_HAND },
    build: (b) => {
      relaxedLegs(b);
      b.set('upperarm_l', armL([0.13, -1, 0.02], 10));
      b.set('forearm_l', elbowL(14));
      b.set('head', bend(0, -8, 4));
      b.right('upperarm_l', armL([0.86, 0.36, 0.12], -82));
      b.right('forearm_l', elbowL(72));
      b.right('hand_l', handL(-10));
    },
  },
  {
    id: 'armsUp',
    label: 'Arme hoch',
    group: 'Gesten',
    hands: OPEN_HAND,
    build: (b) => {
      relaxedLegs(b);
      b.set('chest', bend(-6));
      b.set('head', bend(-10));
      b.both('clavicle_l', aa(Z, 22));
      b.both('upperarm_l', armL([0.42, 1, 0.06], -70));
      b.both('forearm_l', elbowL(18));
    },
  },
  {
    id: 'armsFront',
    label: 'Arme nach vorn',
    group: 'Gesten',
    hands: 'flat',
    build: (b) => {
      relaxedLegs(b);
      b.both('upperarm_l', armL([0.06, -0.06, 1], 0));
      b.both('forearm_l', elbowL(6));
    },
  },
  {
    id: 'hipsHands',
    label: 'Hände in die Hüften',
    group: 'Gesten',
    build: (b) => {
      b.both('thigh_l', legL([0.07, -1, 0], 10));
      b.reachBothHands([0.2, 1.0, 0.03], [0.55, -0.1, -0.75]);
      b.both('hand_l', handL(30, 0, 0));
    },
  },
  {
    id: 'point',
    label: 'Zeigen',
    group: 'Gesten',
    hint: 'Rechter Arm zeigt nach vorn',
    hands: { r: 'point' },
    build: (b) => {
      relaxedLegs(b);
      b.set('upperarm_l', armL([0.13, -1, 0.02], 10));
      b.set('forearm_l', elbowL(14));
      b.set('chest', bend(0, 10));
      b.set('head', bend(0, -6));
      b.right('upperarm_l', armL([0.2, 0.05, 1], -10));
      b.right('forearm_l', elbowL(6));
    },
  },
  {
    id: 'think',
    label: 'Nachdenken',
    group: 'Gesten',
    hint: 'Rechte Hand am Kinn, linker Arm stützt',
    build: (b) => {
      relaxedLegs(b);
      b.set('head', bend(8, 0, -6));
      b.reach('arm_l', [-0.1, 1.17, 0.19], [0.5, -0.6, -0.3]);
      b.reach('arm_r', [-0.03, 1.5, 0.15], [-0.6, -0.7, 0.2]);
    },
  },
];

const presetCache = new Map<string, Pose>();

/** Liefert die Pose einer Vorlage für die Referenzfigur. */
export function getPresetPose(id: string): Pose {
  const cached = presetCache.get(id);
  if (cached) return clonePose(cached);
  const preset = POSE_PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error(`Unbekannte Pose-Vorlage: ${id}`);
  const builder = new PoseBuilder();
  preset.build(builder);
  const spec = preset.hands;
  const sides = typeof spec === 'string' || (spec !== undefined && 'curl' in spec) ? { l: spec, r: spec } : (spec ?? {});
  let pose = builder.build();
  pose = withHand(pose, 'l', resolveHand(sides.l));
  pose = withHand(pose, 'r', resolveHand(sides.r));
  presetCache.set(id, pose);
  return clonePose(pose);
}

function resolveHand(spec: HandSpec | undefined): HandPose {
  if (spec === undefined) return handPreset(DEFAULT_HAND_ID);
  return typeof spec === 'string' ? handPreset(spec) : cloneHand(spec);
}

/**
 * Passt eine Pose an die Proportionen einer Figur an und stellt sie auf den Boden.
 * Die Gelenkrotationen bleiben unverändert; nur die Beckenhöhe wird korrigiert.
 */
export function groundPoseFor(pose: Pose, proportions: Partial<FigureProportions> | undefined): Pose {
  const skeleton = new FigureSkeleton(proportions);
  skeleton.applyPose(pose);
  skeleton.groundPose();
  return skeleton.readPose();
}

export function resolvePreset(id: string, proportions?: Partial<FigureProportions>): Pose {
  const preset = POSE_PRESETS.find((p) => p.id === id);
  const pose = getPresetPose(id);
  if (preset?.ground === false) return pose;
  return groundPoseFor(pose, proportions);
}

export const DEFAULT_POSE_ID = 'stand';

export { jointSide };
