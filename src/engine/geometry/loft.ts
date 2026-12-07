import { BufferAttribute, BufferGeometry } from 'three';

/**
 * Querschnitt eines Körperteils an der Stelle `t` entlang der Hauptachse (Y).
 * Der Querschnitt ist eine Superellipse mit den Halbachsen `a` (entlang X) und
 * `b` (entlang Z); `n` = 2 ergibt eine Ellipse, größere Werte ein abgerundetes Rechteck.
 */
export interface Ring {
  t: number;
  a: number;
  b: number;
  /** Verschiebung des Mittelpunkts entlang X bzw. Z. */
  ca?: number;
  cb?: number;
  n?: number;
}

export interface LoftOptions {
  /** Anzahl der Punkte je Querschnitt. */
  radial?: number;
  /** Zwischenschritte zwischen zwei Stützringen (weiche Silhouette). */
  subdivisions?: number;
  /** Höhe der runden Abschlusskappe am Anfang bzw. Ende; 0 = flach geschlossen. */
  capStart?: number;
  capEnd?: number;
}

export const ring = (t: number, a: number, b: number, ca = 0, cb = 0, n = 2): Ring => ({ t, a, b, ca, cb, n });

function catmullRom(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

function interpolateRings(rings: Ring[], subdivisions: number): Required<Ring>[] {
  const full = rings.map((r) => ({ t: r.t, a: r.a, b: r.b, ca: r.ca ?? 0, cb: r.cb ?? 0, n: r.n ?? 2 }));
  if (subdivisions <= 1 || full.length < 2) return full;
  const out: Required<Ring>[] = [];
  const keys = ['t', 'a', 'b', 'ca', 'cb', 'n'] as const;
  for (let i = 0; i < full.length - 1; i++) {
    const p0 = full[Math.max(0, i - 1)];
    const p1 = full[i];
    const p2 = full[i + 1];
    const p3 = full[Math.min(full.length - 1, i + 2)];
    for (let s = 0; s < subdivisions; s++) {
      const u = s / subdivisions;
      const r = {} as Required<Ring>;
      for (const k of keys) r[k] = catmullRom(p0[k], p1[k], p2[k], p3[k], u);
      // Die Hauptachse linear führen, damit Ringe nie ihre Reihenfolge tauschen.
      r.t = p1.t + (p2.t - p1.t) * u;
      r.a = Math.max(1e-4, r.a);
      r.b = Math.max(1e-4, r.b);
      r.n = Math.max(1.5, r.n);
      out.push(r);
    }
  }
  out.push(full[full.length - 1]);
  return out;
}

/**
 * Erzeugt einen glatten, geschlossenen Körper aus Querschnittsringen entlang +Y.
 * Die Normalen sind durchgehend weich, es gibt keine sichtbare Naht.
 */
export function buildLoft(rings: Ring[], options: LoftOptions = {}): BufferGeometry {
  const radial = options.radial ?? 28;
  const capSteps = 5;
  const body = interpolateRings(rings, options.subdivisions ?? 5);

  const all: Required<Ring>[] = [];
  let startPole: { t: number; ca: number; cb: number } | null = null;
  let endPole: { t: number; ca: number; cb: number } | null = null;

  const first = body[0];
  const last = body[body.length - 1];
  const capStart = options.capStart ?? Math.min(first.a, first.b) * 0.9;
  const capEnd = options.capEnd ?? Math.min(last.a, last.b) * 0.9;

  if (capStart > 0) {
    for (let i = capSteps - 1; i >= 1; i--) {
      const phi = (i / capSteps) * (Math.PI / 2);
      all.push({ ...first, t: first.t - capStart * Math.sin(phi), a: first.a * Math.cos(phi), b: first.b * Math.cos(phi) });
    }
    startPole = { t: first.t - capStart, ca: first.ca, cb: first.cb };
  } else {
    startPole = { t: first.t, ca: first.ca, cb: first.cb };
  }
  all.push(...body);
  if (capEnd > 0) {
    for (let i = 1; i < capSteps; i++) {
      const phi = (i / capSteps) * (Math.PI / 2);
      all.push({ ...last, t: last.t + capEnd * Math.sin(phi), a: last.a * Math.cos(phi), b: last.b * Math.cos(phi) });
    }
    endPole = { t: last.t + capEnd, ca: last.ca, cb: last.cb };
  } else {
    endPole = { t: last.t, ca: last.ca, cb: last.cb };
  }

  const ringCount = all.length;
  const vertexCount = ringCount * radial + 2;
  const positions = new Float32Array(vertexCount * 3);
  const indices: number[] = [];

  // Einheits-Superellipse vorab je Winkel berechnen.
  const cos = new Float32Array(radial);
  const sin = new Float32Array(radial);
  for (let j = 0; j < radial; j++) {
    const theta = (j / radial) * Math.PI * 2;
    cos[j] = Math.cos(theta);
    sin[j] = Math.sin(theta);
  }

  for (let i = 0; i < ringCount; i++) {
    const r = all[i];
    const e = 2 / r.n;
    for (let j = 0; j < radial; j++) {
      const c = cos[j];
      const s = sin[j];
      const x = Math.sign(c) * Math.abs(c) ** e;
      const z = Math.sign(s) * Math.abs(s) ** e;
      const o = (i * radial + j) * 3;
      positions[o] = r.ca + r.a * x;
      positions[o + 1] = r.t;
      positions[o + 2] = r.cb + r.b * z;
    }
  }
  const startIndex = ringCount * radial;
  const endIndex = startIndex + 1;
  positions.set([startPole.ca, startPole.t, startPole.cb], startIndex * 3);
  positions.set([endPole.ca, endPole.t, endPole.cb], endIndex * 3);

  // Mantelflächen: Blick von außen, Dreiecke gegen den Uhrzeigersinn.
  for (let i = 0; i < ringCount - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j;
      const b = i * radial + ((j + 1) % radial);
      const c = (i + 1) * radial + j;
      const d = (i + 1) * radial + ((j + 1) % radial);
      indices.push(a, c, b, b, c, d);
    }
  }
  for (let j = 0; j < radial; j++) {
    const next = (j + 1) % radial;
    indices.push(startIndex, j, next);
    const base = (ringCount - 1) * radial;
    indices.push(endIndex, base + next, base + j);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Spiegelt eine Geometrie an der YZ-Ebene. Positionen und Normalen werden gespiegelt,
 * die Umlaufrichtung der Dreiecke wird korrigiert (mit und ohne Index).
 */
export function mirrorGeometryX(source: BufferGeometry): BufferGeometry {
  const geometry = source.clone();
  geometry.scale(-1, 1, 1);
  const index = geometry.getIndex();
  if (index) {
    const array = index.array as Uint16Array | Uint32Array;
    for (let i = 0; i < array.length; i += 3) {
      const tmp = array[i + 1];
      array[i + 1] = array[i + 2];
      array[i + 2] = tmp;
    }
    index.needsUpdate = true;
  } else {
    for (const name of Object.keys(geometry.attributes)) {
      const attribute = geometry.getAttribute(name) as BufferAttribute;
      const array = attribute.array;
      const size = attribute.itemSize;
      for (let i = 0; i + 2 < attribute.count; i += 3) {
        for (let k = 0; k < size; k++) {
          const a = (i + 1) * size + k;
          const b = (i + 2) * size + k;
          const tmp = array[a];
          array[a] = array[b];
          array[b] = tmp;
        }
      }
      attribute.needsUpdate = true;
    }
  }
  return geometry;
}
