import { Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import type { FacePose, FigureProportions, FingerId, JointId, Pose, Quat, Vec3 } from '../types';
import { FINGER_IDS, JOINT_IDS } from '../types';
import { DEG, RAD, clamp } from '../math';
import { CONTACT_SPHERES, JOINT_PARENT, LIMBS, computeRigMetrics, type LimbId, type RigMetrics } from './rig';
import { clampJointRotation, swingTwistDecompose, twistAngleDeg } from './limits';
import { FINGER_BONE_IDS, FINGER_DEFS, FINGER_SEGMENTS, HAND_SIDES, fingerBoneId, fingerRotationsFor, sided, type FingerBoneId, type HandSide } from './hands';
import { keepHandsAndFace } from './pose';

const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _q1 = new Quaternion();
const _q2 = new Quaternion();
const _m1 = new Matrix4();
const _m2 = new Matrix4();

export interface IkOptions {
  /** Ausrichtung des Endgelenks (Hand/Fuß) im Rig-Raum, die erhalten bleiben soll. */
  keepEndRotation?: Quaternion | null;
  /** Gewünschte Richtung von Ellbogen bzw. Knie im Rig-Raum. Standard: aktuelle Beugerichtung. */
  pole?: Vector3 | null;
  /** Verdrehung des Wurzelgelenks auf den anatomisch sinnvollen Bereich begrenzen. */
  respectLimits?: boolean;
}

export interface IkResult {
  /** true, wenn das Ziel innerhalb der Reichweite lag und exakt erreicht wurde. */
  reached: boolean;
  /** Abstand zwischen Ziel und tatsächlicher Endposition (Rig-Einheiten). */
  error: number;
}

/** Zulässige Verdrehung des Wurzelgelenks um die Knochenachse beim IK-Lösen (Grad). */
const ROOT_TWIST_LIMIT: Record<LimbId, [number, number]> = {
  arm_l: [-110, 110],
  arm_r: [-110, 110],
  leg_l: [-50, 50],
  leg_r: [-50, 50],
};

/**
 * Skelett einer Standardfigur als Hierarchie von Object3D-Knoten.
 * Enthält keine Geometrie; die Darstellung hängt ihre Meshes an `bones`.
 * Jede Instanz besitzt eigene Knochen – Figuren beeinflussen sich nie gegenseitig.
 */
export class FigureSkeleton {
  /** Wurzel des Rigs; trägt die einheitliche Skalierung auf die Körpergröße. */
  readonly rigRoot = new Object3D();
  readonly bones = {} as Record<JointId, Object3D>;
  /** Fingerglieder: je Hand fünf Finger mit drei Gliedern, das erste hängt am Handgelenk. */
  readonly fingerBones = {} as Record<FingerBoneId, Object3D>;
  metrics: RigMetrics;
  /** Zuletzt angewendete Haltung der Hände und Gesichtsausdruck (Teil der Pose, kein Gelenk). */
  private hands: Pose['hands'];
  private face: Pose['face'];

  private readonly rigPos = {} as Record<JointId, Vector3>;
  private readonly rigQuat = {} as Record<JointId, Quaternion>;
  private proportionsKey = '';

  constructor(proportions?: Partial<FigureProportions>) {
    this.rigRoot.name = 'rig';
    for (const id of JOINT_IDS) {
      const bone = new Object3D();
      bone.name = id;
      bone.userData.jointId = id;
      this.bones[id] = bone;
      this.rigPos[id] = new Vector3();
      this.rigQuat[id] = new Quaternion();
    }
    for (const id of JOINT_IDS) {
      const parent = JOINT_PARENT[id];
      (parent ? this.bones[parent] : this.rigRoot).add(this.bones[id]);
    }
    for (const id of FINGER_BONE_IDS) {
      const bone = new Object3D();
      bone.name = id;
      this.fingerBones[id] = bone;
    }
    for (const side of HAND_SIDES) {
      for (const finger of FINGER_IDS) {
        let parent = this.bones[`hand_${side}`];
        for (const segment of FINGER_SEGMENTS) {
          const bone = this.fingerBones[fingerBoneId(finger, segment, side)];
          parent.add(bone);
          parent = bone;
        }
      }
    }
    this.metrics = computeRigMetrics(proportions);
    this.applyMetrics();
    this.updateRigSpace();
  }

  /** Setzt neue Proportionen. Gibt true zurück, wenn sich etwas geändert hat. */
  setProportions(proportions: Partial<FigureProportions> | undefined): boolean {
    const metrics = computeRigMetrics(proportions);
    const key = JSON.stringify(metrics.proportions);
    if (key === this.proportionsKey) return false;
    const rootOffset = this.getRootOffset();
    this.metrics = metrics;
    this.applyMetrics();
    this.setRootOffset(rootOffset);
    this.updateRigSpace();
    return true;
  }

  private applyMetrics(): void {
    this.proportionsKey = JSON.stringify(this.metrics.proportions);
    this.rigRoot.scale.setScalar(this.metrics.scale);
    for (const id of JOINT_IDS) {
      const o = this.metrics.offsets[id];
      this.bones[id].position.set(o[0], o[1], o[2]);
    }
    const k = this.metrics.handScale;
    for (const side of HAND_SIDES) {
      for (const finger of FINGER_IDS) {
        const def = FINGER_DEFS[finger];
        const origin = sided(side, def.origin);
        this.fingerBones[fingerBoneId(finger, 1, side)].position.set(origin[0] * k, origin[1] * k, origin[2] * k);
        const sign = side === 'l' ? 1 : -1;
        this.fingerBones[fingerBoneId(finger, 2, side)].position.set(sign * def.lengths[0] * k, 0, 0);
        this.fingerBones[fingerBoneId(finger, 3, side)].position.set(sign * def.lengths[1] * k, 0, 0);
      }
    }
    this.applyHands();
  }

  private applyHands(): void {
    for (const side of HAND_SIDES) {
      for (const finger of FINGER_IDS) {
        const rotations = fingerRotationsFor(side, finger, this.hands?.[side]);
        for (const segment of FINGER_SEGMENTS) {
          const q = rotations[segment - 1];
          this.fingerBones[fingerBoneId(finger, segment, side)].quaternion.set(q[0], q[1], q[2], q[3]);
        }
      }
    }
  }

  /** Fingerspitze im lokalen System des dritten Fingerglieds (Rig-Einheiten). */
  fingerTip(finger: FingerId, side: HandSide, out = new Vector3()): Vector3 {
    return out.set((side === 'l' ? 1 : -1) * FINGER_DEFS[finger].lengths[2] * this.metrics.handScale, 0, 0);
  }

  /** Gesichtsausdruck der zuletzt angewendeten Pose. */
  get facePose(): FacePose | undefined {
    return this.face;
  }

  private getRootOffset(): Vec3 {
    const rest = this.metrics.offsets.pelvis;
    const p = this.bones.pelvis.position;
    return [p.x - rest[0], p.y - rest[1], p.z - rest[2]];
  }

  private setRootOffset(offset: Vec3): void {
    const rest = this.metrics.offsets.pelvis;
    this.bones.pelvis.position.set(rest[0] + offset[0], rest[1] + offset[1], rest[2] + offset[2]);
  }

  applyPose(pose: Pose): void {
    for (const id of JOINT_IDS) {
      const q = pose.joints[id];
      if (q) this.bones[id].quaternion.set(q[0], q[1], q[2], q[3]).normalize();
      else this.bones[id].quaternion.identity();
    }
    this.setRootOffset(pose.rootOffset);
    this.hands = pose.hands;
    this.face = pose.face;
    this.applyHands();
    this.updateRigSpace();
  }

  readPose(): Pose {
    const joints: Partial<Record<JointId, Quat>> = {};
    for (const id of JOINT_IDS) {
      const q = this.bones[id].quaternion;
      // Identität wird nicht gespeichert, damit Posen kompakt bleiben.
      if (Math.abs(q.x) > 1e-9 || Math.abs(q.y) > 1e-9 || Math.abs(q.z) > 1e-9) {
        joints[id] = [q.x, q.y, q.z, q.w];
      }
    }
    return keepHandsAndFace({ joints, rootOffset: this.getRootOffset() }, { joints: {}, rootOffset: [0, 0, 0], hands: this.hands, face: this.face });
  }

  /**
   * Berechnet Position und Ausrichtung aller Gelenke im Rig-Raum (ohne Skalierung der Figur).
   * Wird nach `applyPose`, `setProportions` und `solveLimb` automatisch aufgerufen; nur wer
   * Knochen direkt verändert, muss anschließend selbst aktualisieren.
   */
  updateRigSpace(): void {
    for (const id of JOINT_IDS) {
      const bone = this.bones[id];
      const parent = JOINT_PARENT[id];
      if (!parent) {
        this.rigQuat[id].copy(bone.quaternion);
        this.rigPos[id].copy(bone.position);
      } else {
        this.rigQuat[id].copy(this.rigQuat[parent]).multiply(bone.quaternion);
        this.rigPos[id].copy(bone.position).applyQuaternion(this.rigQuat[parent]).add(this.rigPos[parent]);
      }
    }
  }

  /** Gelenkposition im Rig-Raum. Vorher `updateRigSpace()` aufrufen. */
  getRigPosition(joint: JointId, out = new Vector3()): Vector3 {
    return out.copy(this.rigPos[joint]);
  }

  getRigQuaternion(joint: JointId, out = new Quaternion()): Quaternion {
    return out.copy(this.rigQuat[joint]);
  }

  /** Punkt im lokalen System eines Gelenks → Rig-Raum. Vorher `updateRigSpace()` aufrufen. */
  localToRig(joint: JointId, local: Vec3, out = new Vector3()): Vector3 {
    return out.set(local[0], local[1], local[2]).applyQuaternion(this.rigQuat[joint]).add(this.rigPos[joint]);
  }

  /**
   * Analytische Zwei-Knochen-IK: dreht Wurzel- und Mittelgelenk einer Gliedmaße so,
   * dass das Endgelenk `target` (Rig-Raum) erreicht. Das Mittelgelenk bleibt ein
   * reines Scharnier innerhalb seines Beugebereichs.
   */
  solveLimb(limbId: LimbId, target: Vector3, options: IkOptions = {}): IkResult {
    const limb = LIMBS[limbId];
    const respectLimits = options.respectLimits !== false;
    this.updateRigSpace();

    const a = this.rigPos[limb.root].clone();
    const b = this.rigPos[limb.mid];
    const c = this.rigPos[limb.end];
    const l1 = a.distanceTo(b);
    const l2 = b.distanceTo(c);
    const parentJoint = JOINT_PARENT[limb.root]!;
    const parentQuat = this.rigQuat[parentJoint];

    const toTarget = target.clone().sub(a);
    const dist = toTarget.length();
    const n = new Vector3();
    if (dist > 1e-6) n.copy(toTarget).divideScalar(dist);
    else n.copy(c).sub(a).normalize();
    if (n.lengthSq() < 0.5) n.set(limb.axis[0], limb.axis[1], limb.axis[2]).applyQuaternion(parentQuat);

    const maxReach = (l1 + l2) * 0.9999;
    const minReach = Math.sqrt(
      Math.max(0, l1 * l1 + l2 * l2 - 2 * l1 * l2 * Math.cos((180 - limb.maxFlex) * DEG)),
    );
    const d = clamp(dist, minReach, maxReach);

    const axis = new Vector3(limb.axis[0], limb.axis[1], limb.axis[2]);
    const hinge = new Vector3(limb.hinge[0], limb.hinge[1], limb.hinge[2]);
    const flexDir = new Vector3().crossVectors(hinge, axis);

    // Beugerichtung (wohin Ellbogen bzw. Knie zeigen), senkrecht zur Achse Wurzel → Ziel.
    // Ohne Vorgabe folgt sie der aktuellen Verdrehung des Wurzelknochens: Das mittlere
    // Gelenk liegt stets auf der Seite, die der Beugerichtung des Scharniers gegenüberliegt.
    // Das bleibt auch bei gestreckter Gliedmaße eindeutig.
    const pole = new Vector3();
    const projectPole = (): number => pole.addScaledVector(n, -pole.dot(n)).lengthSq();
    let poleOk = false;
    if (options.pole) {
      pole.copy(options.pole);
      poleOk = projectPole() > 1e-8;
    }
    if (!poleOk) {
      pole.copy(flexDir).applyQuaternion(this.rigQuat[limb.root]).negate();
      poleOk = projectPole() > 0.0025;
    }
    if (!poleOk) {
      pole.copy(b).sub(a);
      poleOk = projectPole() > 1e-6 * l1 * l1;
    }
    if (!poleOk) {
      pole.set(limb.defaultPole[0], limb.defaultPole[1], limb.defaultPole[2]).applyQuaternion(parentQuat);
      poleOk = projectPole() > 1e-8;
    }
    if (!poleOk) {
      pole.set(0, 0, 1);
      if (projectPole() < 1e-8) {
        pole.set(1, 0, 0);
        projectPole();
      }
    }
    pole.normalize();

    const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
    const alpha = Math.acos(cosA);
    const interior = Math.acos(clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1));
    const flex = Math.PI - interior;

    const rootRig = new Quaternion();
    const rootLocal = new Quaternion();
    const twistRange = ROOT_TWIST_LIMIT[limbId];
    const swing = new Quaternion();
    const twist = new Quaternion();

    for (let iteration = 0; iteration < 5; iteration++) {
      const sinA = Math.sin(alpha);
      const m1 = _v1.copy(n).multiplyScalar(cosA).addScaledVector(pole, sinA);
      const g = _v2.copy(n).multiplyScalar(sinA).addScaledVector(pole, -cosA);
      const h = _v3.crossVectors(m1, g);
      // Rotation, die (axis, flexDir, hinge) auf (m1, g, h) abbildet.
      _m1.makeBasis(m1, g, h);
      _m2.makeBasis(axis, flexDir, hinge).transpose();
      _m1.multiply(_m2);
      rootRig.setFromRotationMatrix(_m1);
      rootLocal.copy(parentQuat).invert().multiply(rootRig);
      if (!respectLimits) break;
      swingTwistDecompose(rootLocal, axis, swing, twist);
      const angle = twistAngleDeg(twist, axis);
      const excess = angle - clamp(angle, twistRange[0], twistRange[1]);
      if (Math.abs(excess) < 0.5) break;
      // Beugeebene um die Zielachse zurückdrehen, bis die Verdrehung zulässig ist.
      pole.applyAxisAngle(n, -excess * DEG).normalize();
    }

    // Mittelgelenk: reines Scharnier, vorhandene Verdrehung um die Knochenachse bleibt erhalten.
    const midBone = this.bones[limb.mid];
    swingTwistDecompose(midBone.quaternion, axis, swing, twist);
    const midLocal = new Quaternion().setFromAxisAngle(hinge, flex).multiply(twist);

    this.bones[limb.root].quaternion.copy(rootLocal).normalize();
    midBone.quaternion.copy(midLocal).normalize();

    if (options.keepEndRotation) {
      _q1.copy(rootRig).multiply(midLocal).invert();
      const endLocal = _q2.copy(_q1).multiply(options.keepEndRotation).normalize();
      const clamped = respectLimits
        ? clampJointRotation(limb.end, [endLocal.x, endLocal.y, endLocal.z, endLocal.w])
        : null;
      if (clamped) this.bones[limb.end].quaternion.set(clamped[0], clamped[1], clamped[2], clamped[3]);
      else this.bones[limb.end].quaternion.copy(endLocal);
    }

    this.updateRigSpace();
    const error = this.rigPos[limb.end].distanceTo(target);
    return { reached: error < 1e-3, error };
  }

  /**
   * Tiefster Punkt der Körperhülle im Rig-Raum (Y). Grundlage für "auf den Boden stellen":
   * Zieht man diesen Wert von der Beckenhöhe ab, berührt die Figur gerade den Boden.
   */
  lowestPointY(): number {
    this.updateRigSpace();
    const p = this.metrics.proportions;
    let min = Infinity;
    for (const s of CONTACT_SPHERES) {
      const k = s.head ? p.headSize : 1;
      _v1.set(s.offset[0] * k, s.offset[1] * k, s.offset[2] * k)
        .applyQuaternion(this.rigQuat[s.joint])
        .add(this.rigPos[s.joint]);
      const radius = s.radius * (s.bulk ? p.bulk : 1) * k;
      min = Math.min(min, _v1.y - radius);
    }
    return min;
  }

  /** Verschiebt das Becken senkrecht, sodass der tiefste Körperpunkt auf Höhe 0 liegt. */
  groundPose(): void {
    const lowest = this.lowestPointY();
    if (Number.isFinite(lowest)) this.bones.pelvis.position.y -= lowest;
  }

  /** Aktueller Beugewinkel (Grad) des Mittelgelenks einer Gliedmaße. */
  getLimbFlex(limbId: LimbId): number {
    const limb = LIMBS[limbId];
    this.updateRigSpace();
    const a = this.rigPos[limb.root];
    const b = this.rigPos[limb.mid];
    const c = this.rigPos[limb.end];
    _v1.copy(b).sub(a).normalize();
    _v2.copy(c).sub(b).normalize();
    return Math.acos(clamp(_v1.dot(_v2), -1, 1)) * RAD;
  }
}
