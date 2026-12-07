import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { JOINT_IDS, type JointId } from '../src/core/types';
import { FigureSkeleton } from '../src/core/figure/skeleton';
import { LIMBS, LIMB_IDS, MIRROR_JOINT, REF_HEIGHT, computeRigMetrics } from '../src/core/figure/rig';
import { JOINT_LIMITS, clampJointRotation, isWithinLimits } from '../src/core/figure/limits';
import { clonePose, mirrorPose, posesEqual, symmetrizePose } from '../src/core/figure/pose';
import { POSE_PRESETS, getPresetPose, resolvePreset } from '../src/core/figure/presets';
import { quatFromAxisAngleDeg, quatFromEulerDeg } from '../src/core/math';

describe('Rig der Standardfigur', () => {
  it('ergibt für Standardproportionen genau die Referenzgröße', () => {
    const m = computeRigMetrics(undefined);
    expect(m.rawHeight).toBeCloseTo(REF_HEIGHT, 6);
    expect(m.scale).toBeCloseTo(1, 6);
  });

  it('hält die eingestellte Körpergröße auch bei geänderten Proportionen ein', () => {
    const m = computeRigMetrics({ height: 1.9, legLength: 1.2, torsoLength: 0.9, headSize: 1.2 });
    expect(m.rawHeight * m.scale).toBeCloseTo(1.9, 6);
  });

  it('steht in der T-Pose mit den Fußgelenken auf Knöchelhöhe und symmetrisch', () => {
    const s = new FigureSkeleton();
    s.updateRigSpace();
    const l = s.getRigPosition('foot_l');
    const r = s.getRigPosition('foot_r');
    expect(l.y).toBeCloseTo(0.08, 6);
    expect(l.x).toBeCloseTo(-r.x, 9);
    expect(s.getRigPosition('hand_l').x).toBeGreaterThan(0.7);
  });

  it('listet Gelenke so, dass Eltern stets vor ihren Kindern stehen', () => {
    const s = new FigureSkeleton();
    const seen = new Set<string>();
    for (const id of JOINT_IDS) {
      const parent = s.bones[id].parent!;
      if (parent !== s.rigRoot) expect(seen.has(parent.name)).toBe(true);
      seen.add(id);
    }
  });
});

describe('Unabhängigkeit mehrerer Figuren', () => {
  it('ändert beim Posieren einer Figur keine andere', () => {
    const a = new FigureSkeleton();
    const b = new FigureSkeleton();
    const before = b.readPose();
    a.applyPose(getPresetPose('run'));
    a.solveLimb('arm_l', new Vector3(0.3, 1.2, 0.4));
    expect(posesEqual(b.readPose(), before)).toBe(true);
    expect(a.bones.upperarm_l).not.toBe(b.bones.upperarm_l);
  });
});

describe('Pose spiegeln', () => {
  it('ist nach zweimaligem Spiegeln wieder die Ausgangspose', () => {
    for (const preset of POSE_PRESETS) {
      const pose = getPresetPose(preset.id);
      expect(posesEqual(mirrorPose(mirrorPose(pose)), pose)).toBe(true);
    }
  });

  it('spiegelt die Gelenkpositionen geometrisch an der Körpermitte', () => {
    const pose = getPresetPose('walk');
    const a = new FigureSkeleton();
    const b = new FigureSkeleton();
    a.applyPose(pose);
    b.applyPose(mirrorPose(pose));
    a.updateRigSpace();
    b.updateRigSpace();
    for (const id of JOINT_IDS) {
      const pa = a.getRigPosition(id);
      const pb = b.getRigPosition(MIRROR_JOINT[id]);
      expect(pb.x).toBeCloseTo(-pa.x, 6);
      expect(pb.y).toBeCloseTo(pa.y, 6);
      expect(pb.z).toBeCloseTo(pa.z, 6);
    }
  });

  it('überträgt eine Seite spiegelbildlich auf die andere', () => {
    const pose = symmetrizePose(getPresetPose('wave'), 'r');
    const mirrored = mirrorPose(pose);
    for (const id of JOINT_IDS) {
      if (MIRROR_JOINT[id] === id) continue;
      const a = pose.joints[id] ?? [0, 0, 0, 1];
      const b = mirrored.joints[id] ?? [0, 0, 0, 1];
      expect(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])).toBeCloseTo(1, 6);
    }
    // Die Quellseite bleibt unverändert.
    expect(pose.joints.upperarm_r).toEqual(getPresetPose('wave').joints.upperarm_r);
  });
});

describe('Gelenkgrenzen', () => {
  it('lässt gültige Rotationen unverändert', () => {
    const q = quatFromAxisAngleDeg([1, 0, 0], 60);
    expect(clampJointRotation('shin_l', q)).toBe(q);
  });

  it('verhindert ein nach vorn durchgedrücktes Knie', () => {
    const q = quatFromAxisAngleDeg([1, 0, 0], -60);
    const c = clampJointRotation('shin_l', q);
    expect(isWithinLimits('shin_l', c)).toBe(true);
    const s = new FigureSkeleton();
    s.bones.shin_l.quaternion.set(...c);
    expect(s.getLimbFlex('leg_l')).toBeLessThan(4);
  });

  it('begrenzt den Ellbogen spiegelbildlich für beide Seiten', () => {
    const left = clampJointRotation('forearm_l', quatFromAxisAngleDeg([0, 1, 0], 60));
    const right = clampJointRotation('forearm_r', quatFromAxisAngleDeg([0, 1, 0], -60));
    expect(left[1]).toBeCloseTo(-right[1], 6);
    expect(isWithinLimits('forearm_l', quatFromAxisAngleDeg([0, 1, 0], -120))).toBe(true);
    expect(isWithinLimits('forearm_r', quatFromAxisAngleDeg([0, 1, 0], 120))).toBe(true);
  });

  it('liefert für jedes Gelenk ein begrenztes Ergebnis, das selbst gültig ist', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (const id of JOINT_IDS) {
      if (JOINT_LIMITS[id].type === 'free') continue;
      for (let i = 0; i < 40; i++) {
        const q = quatFromEulerDeg(rnd() * 180, rnd() * 180, rnd() * 180);
        const c = clampJointRotation(id as JointId, q);
        expect(isWithinLimits(id as JointId, c, 0.5)).toBe(true);
      }
    }
  });

  it('enthält alle Grundposen innerhalb der Gelenkgrenzen', () => {
    for (const preset of POSE_PRESETS) {
      const pose = getPresetPose(preset.id);
      for (const id of JOINT_IDS) {
        const q = pose.joints[id];
        if (q) expect(isWithinLimits(id, q, 1), `${preset.id}/${id}`).toBe(true);
      }
    }
  });
});

describe('Inverse Kinematik', () => {
  it('führt Hände und Füße exakt an erreichbare Ziele', () => {
    const targets: Record<string, [number, number, number]> = {
      arm_l: [0.35, 1.25, 0.3],
      arm_r: [-0.3, 1.05, 0.35],
      leg_l: [0.15, 0.3, 0.25],
      leg_r: [-0.12, 0.25, -0.2],
    };
    for (const limb of LIMB_IDS) {
      const s = new FigureSkeleton();
      s.applyPose(getPresetPose('stand'));
      const target = new Vector3(...targets[limb]);
      const result = s.solveLimb(limb, target);
      expect(result.reached, limb).toBe(true);
      expect(s.getRigPosition(LIMBS[limb].end).distanceTo(target)).toBeLessThan(1e-4);
    }
  });

  it('streckt die Gliedmaße bei unerreichbaren Zielen, ohne die Knochenlänge zu ändern', () => {
    const s = new FigureSkeleton();
    const result = s.solveLimb('arm_l', new Vector3(3, 3, 0));
    expect(result.reached).toBe(false);
    const a = s.getRigPosition('upperarm_l');
    const b = s.getRigPosition('forearm_l');
    const c = s.getRigPosition('hand_l');
    expect(a.distanceTo(b)).toBeCloseTo(s.metrics.lengths.upperArm, 6);
    expect(b.distanceTo(c)).toBeCloseTo(s.metrics.lengths.forearm, 6);
    expect(s.getLimbFlex('arm_l')).toBeLessThan(3);
  });

  it('hält Ellbogen und Knie als Scharnier innerhalb des Beugebereichs', () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 60; i++) {
      const s = new FigureSkeleton();
      s.applyPose(getPresetPose('stand'));
      const limb = LIMB_IDS[i % 4];
      const root = s.getRigPosition(LIMBS[limb].root);
      const target = root.clone().add(new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(1.2));
      s.solveLimb(limb, target);
      const mid = LIMBS[limb].mid;
      const q = s.bones[mid].quaternion;
      expect(isWithinLimits(mid, [q.x, q.y, q.z, q.w], 0.6), `${limb} #${i}`).toBe(true);
      expect(s.getLimbFlex(limb)).toBeLessThanOrEqual(LIMBS[limb].maxFlex + 0.5);
    }
  });

  it('beugt das Knie nach vorn und den Ellbogen nach hinten', () => {
    const s = new FigureSkeleton();
    s.applyPose(getPresetPose('stand'));
    const hip = s.getRigPosition('thigh_l');
    s.solveLimb('leg_l', new Vector3(hip.x, hip.y - 0.6, 0));
    expect(s.getRigPosition('shin_l').z).toBeGreaterThan(0.1);
    const shoulder = s.getRigPosition('upperarm_l');
    s.solveLimb('arm_l', new Vector3(shoulder.x + 0.05, shoulder.y - 0.3, 0.2));
    expect(s.getRigPosition('forearm_l').z).toBeLessThan(0.15);
  });

  it('kann die Ausrichtung des Fußes beim Bewegen erhalten', () => {
    const s = new FigureSkeleton();
    s.applyPose(getPresetPose('stand'));
    s.updateRigSpace();
    const keep = s.getRigQuaternion('foot_l');
    s.solveLimb('leg_l', new Vector3(0.1, 0.25, 0.2), { keepEndRotation: keep.clone() });
    const after = s.getRigQuaternion('foot_l');
    expect(Math.abs(after.dot(keep))).toBeGreaterThan(0.999);
  });
});

describe('Grundposen', () => {
  it('stellt jede Bodenpose für jede Körperproportion auf den Boden', () => {
    for (const preset of POSE_PRESETS) {
      if (preset.ground === false) continue;
      for (const proportions of [undefined, { legLength: 1.3, bulk: 1.5 }, { legLength: 0.75, headSize: 1.4, height: 1.2 }]) {
        const s = new FigureSkeleton(proportions);
        s.applyPose(resolvePreset(preset.id, proportions));
        expect(Math.abs(s.lowestPointY()), preset.id).toBeLessThan(1e-6);
      }
    }
  });

  it('liefert Kopien, die sich unabhängig verändern lassen', () => {
    const a = getPresetPose('sit');
    const b = getPresetPose('sit');
    a.rootOffset[1] = 99;
    a.joints.spine = [1, 0, 0, 0];
    expect(b.rootOffset[1]).not.toBe(99);
    expect(posesEqual(clonePose(b), getPresetPose('sit'))).toBe(true);
  });

  it('setzt die Füße im Sitzen flach auf', () => {
    const s = new FigureSkeleton();
    s.applyPose(resolvePreset('sit'));
    s.updateRigSpace();
    const up = new Vector3(0, 1, 0).applyQuaternion(s.getRigQuaternion('foot_l'));
    expect(up.y).toBeGreaterThan(0.995);
    expect(s.getRigPosition('foot_l').y).toBeCloseTo(0.08, 2);
    void new Quaternion();
  });
});
