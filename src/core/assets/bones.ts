import type { AssetRecord, BonePose, HumanoidSlot, Quat, RigClass } from '../types';
import { HUMANOID_SLOTS } from '../types';
import { IDENTITY_QUAT, quatNormalize, quatSlerp } from '../math';
import { REQUIRED_HUMANOID_SLOTS } from './analyze';

/**
 * Manuelle Knochenposen importierter Modelle und die Humanoid-Zuordnung von Hand.
 * Alles hier ist reine Datenlogik ohne Three.js-Szene und damit direkt testbar.
 */

const EPS = 1e-7;

export function isIdentityQuat(q: Quat, eps = EPS): boolean {
  return Math.abs(q[0]) <= eps && Math.abs(q[1]) <= eps && Math.abs(q[2]) <= eps;
}

export function cloneBonePose(pose: BonePose): BonePose {
  const out: BonePose = {};
  for (const name in pose) {
    const q = pose[name];
    out[name] = [q[0], q[1], q[2], q[3]];
  }
  return out;
}

/** Entfernt Einträge ohne Wirkung und normiert die übrigen. */
export function cleanBonePose(pose: BonePose): BonePose {
  const out: BonePose = {};
  for (const name of Object.keys(pose).sort()) {
    const q = quatNormalize(pose[name]);
    if (!isIdentityQuat(q)) out[name] = q;
  }
  return out;
}

export function getBoneRotation(pose: BonePose, bone: string): Quat {
  return pose[bone] ?? IDENTITY_QUAT;
}

/** Neue Pose mit geänderter Zusatzdrehung eines Knochens (Identität entfernt den Eintrag). */
export function withBoneRotation(pose: BonePose, bone: string, rotation: Quat): BonePose {
  const out = cloneBonePose(pose);
  const q = quatNormalize(rotation);
  if (isIdentityQuat(q)) delete out[bone];
  else out[bone] = q;
  return out;
}

export function bonePoseEquals(a: BonePose, b: BonePose, eps = 1e-9): boolean {
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const name of names) {
    const qa = a[name] ?? IDENTITY_QUAT;
    const qb = b[name] ?? IDENTITY_QUAT;
    // q und −q beschreiben dieselbe Drehung.
    const dot = Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]);
    if (Math.abs(1 - dot) > eps) return false;
  }
  return true;
}

/** Überblendet zwei Knochenposen; Knochen, die nur in einer Pose vorkommen, blenden gegen „unverändert“. */
export function blendBonePose(a: BonePose, b: BonePose, t: number): BonePose {
  const out: BonePose = {};
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const name of [...names].sort()) {
    const q = quatSlerp(a[name] ?? IDENTITY_QUAT, b[name] ?? IDENTITY_QUAT, t);
    if (!isIdentityQuat(q)) out[name] = q;
  }
  return out;
}

export function isBonePose(value: unknown): value is BonePose {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const q of Object.values(value as Record<string, unknown>)) {
    if (!Array.isArray(q) || q.length !== 4 || !q.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  }
  return true;
}

/** Sortierte Vereinigung aller Knochennamen (einheitliche Reihenfolge für die Spline-Interpolation). */
export function boneLayout(poses: readonly (BonePose | null | undefined)[]): string[] {
  const names = new Set<string>();
  for (const pose of poses) if (pose) for (const name in pose) names.add(name);
  return [...names].sort();
}

// ---------------------------------------------------------------------------
// Humanoid-Zuordnung von Hand
// ---------------------------------------------------------------------------

export interface MappingCheck {
  rigClass: RigClass;
  /** Bereinigte Zuordnung: nur bekannte Gelenke und vorhandene Knochen. */
  humanoidMap: Partial<Record<HumanoidSlot, string>>;
  /** Pflichtgelenke ohne Zuordnung. */
  missing: HumanoidSlot[];
  /** Knochen, die mehreren Gelenken zugeordnet sind (Knochenname → Gelenke). */
  duplicates: Record<string, HumanoidSlot[]>;
}

/**
 * Prüft eine (von Hand bearbeitete) Humanoid-Zuordnung gegen die Knochen eines Modells.
 * 'humanoid' gilt erst, wenn alle Pflichtgelenke einem vorhandenen Knochen zugeordnet sind
 * und kein Knochen doppelt vergeben ist – die Wirbelsäule darf als einzige Ausnahme
 * denselben Knochen wie der Brustkorb verwenden (Rigs mit nur einem Rumpfknochen).
 */
export function checkHumanoidMap(boneNames: readonly string[], map: Partial<Record<string, string | null | undefined>>): MappingCheck {
  if (boneNames.length === 0) return { rigClass: 'none', humanoidMap: {}, missing: [], duplicates: {} };
  const known = new Set(boneNames);
  const humanoidMap: Partial<Record<HumanoidSlot, string>> = {};
  for (const slot of HUMANOID_SLOTS) {
    const bone = map[slot];
    if (typeof bone === 'string' && known.has(bone)) humanoidMap[slot] = bone;
  }
  const users = new Map<string, HumanoidSlot[]>();
  for (const slot of HUMANOID_SLOTS) {
    const bone = humanoidMap[slot];
    if (!bone) continue;
    const list = users.get(bone);
    if (list) list.push(slot);
    else users.set(bone, [slot]);
  }
  const duplicates: Record<string, HumanoidSlot[]> = {};
  for (const [bone, slots] of users) {
    if (slots.length < 2) continue;
    if (slots.length === 2 && slots.includes('spine') && slots.includes('chest')) continue;
    duplicates[bone] = slots;
  }
  const missing = REQUIRED_HUMANOID_SLOTS.filter((slot) => !humanoidMap[slot]);
  const complete = missing.length === 0 && Object.keys(duplicates).length === 0;
  return { rigClass: complete ? 'humanoid' : 'unmapped', humanoidMap, missing, duplicates };
}

/** Gelenk, dem ein Knochen zugeordnet ist (für Beschriftungen), oder null. */
export function slotOfBone(record: Pick<AssetRecord, 'humanoidMap'>, bone: string): HumanoidSlot | null {
  for (const slot of HUMANOID_SLOTS) if (record.humanoidMap[slot] === bone) return slot;
  return null;
}
