import { BufferGeometry, CapsuleGeometry, Matrix4, SphereGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { JointId } from '../../core/types';
import type { RigMetrics } from '../../core/figure/rig';
import { buildLoft, mirrorGeometryX, ring } from '../geometry/loft';

/**
 * Prozedurale Geometrie der Standardfigur im Stil einer Gliederpuppe.
 *
 * Jedes Körperteil ist ein starres, glatt geformtes Mesh, das an genau einem Gelenk
 * hängt. Kugeln an den Gelenken schließen die Übergänge. Dadurch bleibt die Figur
 * in jeder Pose sauber (keine Verzerrungen wie bei Hautgewichten) und die
 * Gelenkbewegung ist gut ablesbar.
 *
 * Alle Maße in Rig-Einheiten (Meter der 1,75-m-Referenzfigur).
 */

export interface FigurePart {
  joint: JointId;
  geometry: BufferGeometry;
  material: 'body' | 'joint';
  name: string;
}

const M = new Matrix4();
const rotZ = (geometry: BufferGeometry, angle: number): BufferGeometry => geometry.applyMatrix4(M.makeRotationZ(angle));
const rotX = (geometry: BufferGeometry, angle: number): BufferGeometry => geometry.applyMatrix4(M.makeRotationX(angle));

function sphere(radius: number, segments = 24): BufferGeometry {
  const g = new SphereGeometry(radius, segments, Math.round(segments * 0.66));
  g.deleteAttribute('uv');
  return g;
}

function ellipsoid(rx: number, ry: number, rz: number, x: number, y: number, z: number): BufferGeometry {
  const g = sphere(1, 16);
  g.scale(rx, ry, rz);
  g.translate(x, y, z);
  return g;
}

function buildHead(): BufferGeometry {
  const skull = buildLoft(
    [
      ring(-0.05, 0.027, 0.031, 0, 0.053),
      ring(-0.03, 0.049, 0.057, 0, 0.041),
      ring(0.0, 0.065, 0.08, 0, 0.028),
      ring(0.04, 0.0735, 0.093, 0, 0.02),
      ring(0.085, 0.0775, 0.098, 0, 0.016),
      ring(0.115, 0.0745, 0.0945, 0, 0.014),
      ring(0.14, 0.066, 0.084, 0, 0.012),
      ring(0.16, 0.0535, 0.068, 0, 0.011),
      ring(0.175, 0.036, 0.046, 0, 0.01),
    ],
    { radial: 36, subdivisions: 5, capStart: 0.012, capEnd: 0.011 },
  );
  // Dezente Nase und Ohren: machen die Blickrichtung des Kopfs eindeutig ablesbar.
  const nose = ellipsoid(0.0125, 0.021, 0.02, 0, 0.05, 0.106);
  const earL = ellipsoid(0.011, 0.027, 0.018, 0.076, 0.066, 0.014);
  const earR = ellipsoid(0.011, 0.027, 0.018, -0.076, 0.066, 0.014);
  // Die weichen Normalen der Einzelteile bleiben beim Zusammenfügen erhalten.
  return mergeGeometries([skull, nose, earL, earR].map((g) => (g.index ? g.toNonIndexed() : g)));
}

function buildHandL(scale: number): BufferGeometry {
  const palm = buildLoft(
    [
      ring(0.0, 0.02, 0.026, 0, 0, 2.4),
      ring(0.03, 0.017, 0.039, 0, 0.002, 3),
      ring(0.075, 0.016, 0.045, 0, 0.003, 3.2),
      ring(0.125, 0.0135, 0.042, 0, 0.002, 3.2),
      ring(0.165, 0.0105, 0.035, 0, 0.001, 3),
    ],
    { radial: 24, subdivisions: 4, capStart: 0.012, capEnd: 0.02 },
  );
  // Aufbau entlang +Y, dann nach +X drehen: Ringachse a (X) wird zur Handdicke (−Y).
  rotZ(palm, -Math.PI / 2);
  const thumb = new CapsuleGeometry(0.0115, 0.045, 6, 12);
  thumb.deleteAttribute('uv');
  thumb.translate(0, 0.03, 0);
  const dir = new Vector3(0.6, -0.16, 0.78).normalize();
  thumb.applyMatrix4(new Matrix4().lookAt(new Vector3(), dir, new Vector3(0, 1, 0)).multiply(new Matrix4().makeRotationX(-Math.PI / 2)));
  thumb.translate(0.03, -0.004, 0.032);
  const merged = mergeGeometries([palm.toNonIndexed(), thumb.index ? thumb.toNonIndexed() : thumb]);
  merged.scale(scale, scale, scale);
  return merged;
}

function buildFoot(): BufferGeometry {
  const foot = buildLoft(
    [
      ring(-0.05, 0.03, 0.03, 0, 0.05, 2.4),
      ring(-0.02, 0.038, 0.037, 0, 0.043, 2.5),
      ring(0.03, 0.042, 0.036, 0, 0.044, 2.6),
      ring(0.09, 0.047, 0.027, 0, 0.053, 2.8),
      ring(0.15, 0.05, 0.019, 0, 0.061, 2.8),
      ring(0.19, 0.04, 0.015, 0, 0.065, 2.6),
    ],
    { radial: 28, subdivisions: 4, capStart: 0.02, capEnd: 0.013 },
  );
  // Aufbau entlang +Y, dann nach +Z kippen: Ringachse b (Z) zeigt danach nach −Y (Sohle unten).
  rotX(foot, Math.PI / 2);
  return foot;
}

/** Erzeugt alle Körperteile für die gegebenen Proportionen. */
export function buildFigureParts(metrics: RigMetrics): FigurePart[] {
  const p = metrics.proportions;
  const k = p.bulk;
  // Rumpf reagiert etwas schwächer auf "Kräftigkeit" als die Gliedmaßen.
  const kt = 1 + (k - 1) * 0.8;
  const ks = 1 + (k - 1) * 0.5;
  const kT = p.torsoLength;
  const kH = 1 + (p.hipWidth - 1) * 0.9;
  const kS = 1 + (p.shoulderWidth - 1) * 0.8;
  const { thigh, shin, upperArm, forearm } = metrics.lengths;
  const parts: FigurePart[] = [];
  const body = (joint: JointId, name: string, geometry: BufferGeometry) => parts.push({ joint, name, geometry, material: 'body' });
  const ball = (joint: JointId, name: string, radius: number) =>
    parts.push({ joint, name, geometry: sphere(radius, 24), material: 'joint' });

  // --- Rumpf -------------------------------------------------------------
  body(
    'pelvis',
    'Becken',
    buildLoft(
      [
        ring(-0.15, 0.062 * kH * kt, 0.06 * kt, 0, 0.004, 2.2),
        ring(-0.105, 0.136 * kH * kt, 0.092 * kt, 0, 0.003, 2.4),
        ring(-0.05, 0.168 * kH * kt, 0.106 * kt, 0, 0, 2.5),
        ring(0.01, 0.16 * kH * kt, 0.102 * kt, 0, 0, 2.5),
        ring(0.07, 0.142 * kt * (0.5 + 0.5 * kH), 0.094 * kt, 0, 0, 2.4),
        ring(0.115, 0.13 * kt, 0.088 * kt, 0, 0, 2.4),
      ],
      { radial: 36, subdivisions: 5, capStart: 0.03, capEnd: 0.03 },
    ),
  );
  body(
    'spine',
    'Bauch',
    buildLoft(
      [
        ring(-0.04, 0.132 * kt, 0.09 * kt, 0, 0, 2.4),
        ring(0.02 * kT, 0.126 * kt, 0.086 * kt, 0, 0.002, 2.4),
        ring(0.085 * kT, 0.134 * kt, 0.091 * kt, 0, 0.004, 2.4),
        ring(0.165 * kT, 0.148 * kt, 0.099 * kt, 0, 0.004, 2.5),
      ],
      { radial: 36, subdivisions: 5, capStart: 0.03, capEnd: 0.03 },
    ),
  );
  body(
    'chest',
    'Brustkorb',
    buildLoft(
      [
        ring(-0.035, 0.14 * kt, 0.094 * kt, 0, 0, 2.5),
        ring(0.04 * kT, 0.16 * kt * kS, 0.108 * kt, 0, 0.006, 2.6),
        ring(0.115 * kT, 0.172 * kt * kS, 0.114 * kt, 0, 0.01, 2.7),
        ring(0.185 * kT, 0.168 * kt * kS, 0.103 * kt, 0, 0.004, 2.6),
        ring(0.232 * kT, 0.105 * kt * (0.5 + 0.5 * kS), 0.078 * kt, 0, -0.004, 2.2),
        ring(0.262 * kT, 0.058 * ks, 0.056 * ks, 0, -0.01, 2),
      ],
      { radial: 40, subdivisions: 5, capStart: 0.03, capEnd: 0.012 },
    ),
  );
  body(
    'neck',
    'Hals',
    buildLoft([ring(-0.03, 0.058 * ks, 0.056 * ks), ring(0.03, 0.052 * ks, 0.052 * ks), ring(0.1, 0.05 * ks, 0.052 * ks, 0, 0.004)], {
      radial: 24,
      subdivisions: 3,
      capStart: 0.02,
      capEnd: 0.02,
    }),
  );
  const head = buildHead();
  head.scale(p.headSize, p.headSize, p.headSize);
  body('head', 'Kopf', head);

  // --- Arme (links aufbauen, rechts spiegeln) ------------------------------
  const upperArmL = rotZ(
    buildLoft(
      [
        ring(0, 0.05 * k, 0.054 * k),
        ring(upperArm * 0.25, 0.05 * k, 0.055 * k),
        ring(upperArm * 0.6, 0.043 * k, 0.047 * k),
        ring(upperArm, 0.037 * k, 0.039 * k),
      ],
      { radial: 24, subdivisions: 5 },
    ),
    -Math.PI / 2,
  );
  const forearmL = rotZ(
    buildLoft(
      [
        ring(0, 0.037 * k, 0.039 * k),
        ring(forearm * 0.22, 0.04 * k, 0.044 * k),
        ring(forearm * 0.6, 0.032 * k, 0.036 * k),
        ring(forearm, 0.024 * ks, 0.029 * ks),
      ],
      { radial: 24, subdivisions: 5 },
    ),
    -Math.PI / 2,
  );
  const handL = buildHandL(0.5 + 0.5 * p.armLength);

  ball('upperarm_l', 'Schultergelenk links', 0.06 * k);
  body('upperarm_l', 'Oberarm links', upperArmL);
  ball('forearm_l', 'Ellbogengelenk links', 0.04 * k);
  body('forearm_l', 'Unterarm links', forearmL);
  ball('hand_l', 'Handgelenk links', 0.027 * ks);
  body('hand_l', 'Hand links', handL);

  ball('upperarm_r', 'Schultergelenk rechts', 0.06 * k);
  body('upperarm_r', 'Oberarm rechts', mirrorGeometryX(upperArmL));
  ball('forearm_r', 'Ellbogengelenk rechts', 0.04 * k);
  body('forearm_r', 'Unterarm rechts', mirrorGeometryX(forearmL));
  ball('hand_r', 'Handgelenk rechts', 0.027 * ks);
  body('hand_r', 'Hand rechts', mirrorGeometryX(handL));

  // --- Beine ---------------------------------------------------------------
  const thighGeo = buildLoft(
    [
      ring(-thigh, 0.052 * k, 0.054 * k),
      ring(-thigh * 0.62, 0.066 * k, 0.07 * k, 0, 0.004),
      ring(-thigh * 0.25, 0.083 * k, 0.086 * k, 0, 0.004),
      ring(0, 0.088 * k, 0.09 * k),
    ],
    { radial: 28, subdivisions: 5 },
  );
  const shinGeo = buildLoft(
    [
      ring(-shin, 0.034 * ks, 0.036 * ks),
      ring(-shin * 0.62, 0.043 * k, 0.047 * k, 0, -0.004),
      ring(-shin * 0.28, 0.054 * k, 0.06 * k, 0, -0.012),
      ring(0, 0.05 * k, 0.052 * k),
    ],
    { radial: 28, subdivisions: 5 },
  );
  const footGeo = buildFoot();
  for (const side of ['l', 'r'] as const) {
    const label = side === 'l' ? 'links' : 'rechts';
    // Etwas kleiner als der Oberschenkelansatz, damit die Kugel nicht durch die Oberfläche stößt.
    ball(`thigh_${side}`, `Hüftgelenk ${label}`, 0.081 * k);
    body(`thigh_${side}`, `Oberschenkel ${label}`, thighGeo);
    ball(`shin_${side}`, `Kniegelenk ${label}`, 0.055 * k);
    body(`shin_${side}`, `Unterschenkel ${label}`, shinGeo);
    ball(`foot_${side}`, `Fußgelenk ${label}`, 0.036 * ks);
    body(`foot_${side}`, `Fuß ${label}`, footGeo);
  }
  return parts;
}

// ---------------------------------------------------------------------------
// Zwischenspeicher: Figuren mit gleichen Proportionen teilen sich die Geometrie
// ---------------------------------------------------------------------------

interface CacheEntry {
  parts: FigurePart[];
  users: number;
}
const cache = new Map<string, CacheEntry>();

export function figureGeometryKey(metrics: RigMetrics): string {
  const { height: _height, ...shape } = metrics.proportions;
  return JSON.stringify(shape);
}

export function acquireFigureParts(metrics: RigMetrics): { key: string; parts: FigurePart[] } {
  const key = figureGeometryKey(metrics);
  let entry = cache.get(key);
  if (!entry) {
    entry = { parts: buildFigureParts(metrics), users: 0 };
    cache.set(key, entry);
  }
  entry.users++;
  return { key, parts: entry.parts };
}

export function releaseFigureParts(key: string): void {
  const entry = cache.get(key);
  if (!entry) return;
  entry.users--;
  if (entry.users <= 0) {
    const disposed = new Set<BufferGeometry>();
    for (const part of entry.parts) {
      if (!disposed.has(part.geometry)) {
        part.geometry.dispose();
        disposed.add(part.geometry);
      }
    }
    cache.delete(key);
  }
}
