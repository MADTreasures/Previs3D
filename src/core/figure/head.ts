/**
 * Form des Kopfs der Standardfigur als Daten: Aus denselben Querschnitten baut die Darstellung
 * das Kopfmesh (engine/figure/mannequin.ts) und liest die Gesichtssteuerung die Lage der
 * Gesichtspunkte ab (face.ts). Dadurch liegen die Punkte in jeder Kopfgröße auf der Oberfläche.
 *
 * Koordinaten: lokales System des Kopfgelenks, Rig-Einheiten bei Kopfgröße 1
 * (X = links, Y = oben, Z = vorn).
 */

/** Querschnitt in der Höhe `y`: halbe Breite `a` (X), halbe Tiefe `b` (Z), Mittelpunkt `cz` in Z. */
export interface HeadRing {
  y: number;
  a: number;
  b: number;
  cz: number;
}

export const HEAD_RINGS: readonly HeadRing[] = [
  { y: -0.05, a: 0.027, b: 0.031, cz: 0.053 },
  { y: -0.03, a: 0.049, b: 0.057, cz: 0.041 },
  { y: 0.0, a: 0.065, b: 0.08, cz: 0.028 },
  { y: 0.04, a: 0.0735, b: 0.093, cz: 0.02 },
  { y: 0.085, a: 0.0775, b: 0.098, cz: 0.016 },
  { y: 0.115, a: 0.0745, b: 0.0945, cz: 0.014 },
  { y: 0.14, a: 0.066, b: 0.084, cz: 0.012 },
  { y: 0.16, a: 0.0535, b: 0.068, cz: 0.011 },
  { y: 0.175, a: 0.036, b: 0.046, cz: 0.01 },
];

/** Höhe der runden Abschlüsse an Kinn und Scheitel. */
export const HEAD_CAP_CHIN = 0.012;
export const HEAD_CAP_TOP = 0.011;

/** Nase der Standardfigur: Ellipsoid mit Mittelpunkt und Halbachsen. */
export const HEAD_NOSE = { center: [0, 0.05, 0.106], radii: [0.0125, 0.021, 0.02] } as const;

/** Tiefster und höchster Punkt des Kopfs. */
export const HEAD_BOTTOM = HEAD_RINGS[0].y - HEAD_CAP_CHIN;
export const HEAD_TOP = HEAD_RINGS[HEAD_RINGS.length - 1].y + HEAD_CAP_TOP;

function catmullRom(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

/**
 * Querschnitt des Kopfs in der Höhe `y` – zwischen den Stützringen so geglättet wie das Mesh,
 * an Kinn und Scheitel entlang der runden Abschlüsse. Außerhalb des Kopfs: Breite und Tiefe 0.
 */
export function headRingAt(y: number): HeadRing {
  const first = HEAD_RINGS[0];
  const last = HEAD_RINGS[HEAD_RINGS.length - 1];
  if (y <= first.y) {
    const s = Math.min(1, (first.y - y) / HEAD_CAP_CHIN);
    const k = Math.sqrt(Math.max(0, 1 - s * s));
    return { y, a: first.a * k, b: first.b * k, cz: first.cz };
  }
  if (y >= last.y) {
    const s = Math.min(1, (y - last.y) / HEAD_CAP_TOP);
    const k = Math.sqrt(Math.max(0, 1 - s * s));
    return { y, a: last.a * k, b: last.b * k, cz: last.cz };
  }
  let i = 0;
  while (i < HEAD_RINGS.length - 2 && HEAD_RINGS[i + 1].y <= y) i++;
  const p0 = HEAD_RINGS[Math.max(0, i - 1)];
  const p1 = HEAD_RINGS[i];
  const p2 = HEAD_RINGS[i + 1];
  const p3 = HEAD_RINGS[Math.min(HEAD_RINGS.length - 1, i + 2)];
  const u = (y - p1.y) / (p2.y - p1.y);
  return {
    y,
    a: Math.max(1e-4, catmullRom(p0.a, p1.a, p2.a, p3.a, u)),
    b: Math.max(1e-4, catmullRom(p0.b, p1.b, p2.b, p3.b, u)),
    cz: catmullRom(p0.cz, p1.cz, p2.cz, p3.cz, u),
  };
}

/** Vordere Oberfläche des Schädels (ohne Nase) an der Stelle (x, y); seitlich außerhalb: Kopfmitte. */
export function headFrontZ(x: number, y: number): number {
  const ring = headRingAt(y);
  if (ring.a <= 1e-9) return ring.cz;
  const k = 1 - (x / ring.a) ** 2;
  return ring.cz + ring.b * Math.sqrt(Math.max(0, k));
}

/** Vordere Oberfläche einschließlich der Nase. */
export function faceFrontZ(x: number, y: number): number {
  const skull = headFrontZ(x, y);
  const [, cy, cz] = HEAD_NOSE.center;
  const [rx, ry, rz] = HEAD_NOSE.radii;
  const k = 1 - (x / rx) ** 2 - ((y - cy) / ry) ** 2;
  return k > 0 ? Math.max(skull, cz + rz * Math.sqrt(k)) : skull;
}

/**
 * Umriss des Kopfs von vorn, vom Kinn (Mitte unten) aufwärts bis zur Höhe `top`, als gleichmäßig
 * verteilte Punkte der linken Kopfseite (x ≥ 0): Index 0 = Kinn, letzter Index = Höhe `top`.
 */
export function headOutline(top: number, count: number): { x: number; y: number }[] {
  const steps = 240;
  const xs: number[] = [];
  const ys: number[] = [];
  const acc: number[] = [0];
  for (let i = 0; i <= steps; i++) {
    const y = HEAD_BOTTOM + ((top - HEAD_BOTTOM) * i) / steps;
    xs.push(headRingAt(y).a);
    ys.push(y);
    if (i > 0) acc.push(acc[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]));
  }
  // Am Kinn beginnt der Umriss in der Mitte (x = 0).
  xs[0] = 0;
  const total = acc[steps];
  const out: { x: number; y: number }[] = [];
  let j = 0;
  for (let n = 0; n < count; n++) {
    const wanted = (total * n) / (count - 1);
    while (j < steps - 1 && acc[j + 1] < wanted) j++;
    const span = acc[j + 1] - acc[j];
    const u = span > 1e-12 ? (wanted - acc[j]) / span : 0;
    out.push({ x: xs[j] + (xs[j + 1] - xs[j]) * u, y: ys[j] + (ys[j + 1] - ys[j]) * u });
  }
  return out;
}
