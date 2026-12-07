import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Path,
  PlaneGeometry,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PrimitiveShape, PropKind } from '../../core/types';
import { PRIMITIVES, PROPS, sanitizeParams } from '../../core/shapes';

/**
 * Prozedurale Geometrie der eingebauten Formen und Requisiten.
 * Formen mit restY = 0 stehen mit dem Ursprung auf dem Boden, alle anderen haben
 * den Ursprung im Mittelpunkt. Vorderseite von Möbeln: +Z.
 */

type P = Record<string, number>;

/** Vereinheitlicht eine Teilgeometrie für das Zusammenfügen (ohne Index, ohne UV). */
function plain(geometry: BufferGeometry): BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  }
  return g;
}

function box(w: number, h: number, d: number, x = 0, y = 0, z = 0, bevel = 0): BufferGeometry {
  const r = Math.min(bevel, Math.min(w, h, d) / 2 - 1e-4);
  const g = r > 5e-4 ? new RoundedBoxGeometry(w, h, d, 3, r) : new BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return plain(g);
}

function cylinder(rTop: number, rBottom: number, h: number, x = 0, y = 0, z = 0, segments = 40): BufferGeometry {
  const g = new CylinderGeometry(rTop, rBottom, h, segments);
  g.translate(x, y, z);
  return plain(g);
}

function merge(parts: BufferGeometry[]): BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

function rampGeometry(w: number, l: number, h: number): BufferGeometry {
  const A = [-w / 2, 0, -l / 2];
  const B = [w / 2, 0, -l / 2];
  const C = [w / 2, 0, l / 2];
  const D = [-w / 2, 0, l / 2];
  const E = [-w / 2, h, l / 2];
  const F = [w / 2, h, l / 2];
  const tris = [A, B, C, A, C, D, D, C, F, D, F, E, A, E, F, A, F, B, A, D, E, B, F, C];
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(tris.flat()), 3));
  geometry.computeVertexNormals();
  return geometry;
}

export function buildPrimitiveGeometry(shape: PrimitiveShape, rawParams: P): BufferGeometry {
  const p = sanitizeParams(PRIMITIVES[shape], rawParams);
  switch (shape) {
    case 'box':
      return box(p.width, p.height, p.depth, 0, 0, 0, p.bevel);
    case 'sphere':
      return new SphereGeometry(p.radius, 56, 36);
    case 'cylinder':
      return new CylinderGeometry(p.radius, p.radius, p.height, 56);
    case 'cone':
      return new ConeGeometry(p.radius, p.height, 56);
    case 'capsule':
      return new CapsuleGeometry(p.radius, Math.max(0.0001, p.height - 2 * p.radius), 12, 40);
    case 'torus': {
      const g = new TorusGeometry(p.radius, Math.min(p.tube, p.radius), 28, 72);
      g.rotateX(Math.PI / 2);
      return g;
    }
    case 'plane': {
      const g = new PlaneGeometry(p.width, p.depth);
      g.rotateX(-Math.PI / 2);
      return g;
    }
    case 'wall':
      return box(p.width, p.height, p.thickness, 0, p.height / 2, 0);
    case 'ramp':
      return rampGeometry(p.width, p.length, p.height);
  }
}

function tableParts(p: P): BufferGeometry[] {
  const top = 0.04;
  const leg = 0.055;
  const inset = 0.07;
  const lx = Math.max(leg / 2, p.width / 2 - inset);
  const lz = Math.max(leg / 2, p.depth / 2 - inset);
  const legH = Math.max(0.01, p.height - top);
  const parts = [box(p.width, top, p.depth, 0, p.height - top / 2, 0, 0.008)];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(leg, legH, leg, sx * lx, legH / 2, sz * lz, 0.006));
  // Zarge unter der Platte
  parts.push(box(lx * 2, 0.07, 0.02, 0, p.height - top - 0.035, lz), box(lx * 2, 0.07, 0.02, 0, p.height - top - 0.035, -lz));
  parts.push(box(0.02, 0.07, lz * 2, lx, p.height - top - 0.035, 0), box(0.02, 0.07, lz * 2, -lx, p.height - top - 0.035, 0));
  return parts;
}

function chairParts(p: P): BufferGeometry[] {
  const seat = 0.04;
  const leg = 0.038;
  const lx = p.width / 2 - leg / 2 - 0.01;
  const lz = p.depth / 2 - leg / 2 - 0.01;
  const legH = Math.max(0.01, p.seatHeight - seat);
  const parts = [box(p.width, seat, p.depth, 0, p.seatHeight - seat / 2, 0, 0.012)];
  for (const sx of [-1, 1]) {
    parts.push(box(leg, legH, leg, sx * lx, legH / 2, lz, 0.005));
    // Hintere Beine laufen als Lehnenpfosten durch.
    const backH = legH + seat + p.backHeight;
    parts.push(box(leg, backH, leg, sx * lx, backH / 2, -lz, 0.005));
  }
  if (p.backHeight > 0.05) {
    const panelH = Math.max(0.04, p.backHeight * 0.55);
    parts.push(box(p.width - 0.02, panelH, 0.022, 0, p.seatHeight + p.backHeight - panelH / 2, -lz, 0.008));
  }
  return parts;
}

function stoolParts(p: P): BufferGeometry[] {
  const seat = 0.045;
  const parts = [cylinder(p.radius, p.radius * 0.96, seat, 0, p.height - seat / 2, 0)];
  const legH = p.height - seat;
  const r = p.radius * 0.72;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    parts.push(cylinder(0.016, 0.016, legH, Math.cos(a) * r, legH / 2, Math.sin(a) * r, 14));
  }
  const ring = new TorusGeometry(r, 0.01, 8, 40);
  ring.rotateX(Math.PI / 2);
  ring.translate(0, legH * 0.38, 0);
  parts.push(plain(ring));
  return parts;
}

function benchParts(p: P): BufferGeometry[] {
  const seat = 0.055;
  const legH = Math.max(0.01, p.height - seat);
  const lx = Math.max(0.03, p.width / 2 - 0.12);
  return [
    box(p.width, seat, p.depth, 0, p.height - seat / 2, 0, 0.012),
    box(0.06, legH, p.depth * 0.88, lx, legH / 2, 0, 0.008),
    box(0.06, legH, p.depth * 0.88, -lx, legH / 2, 0, 0.008),
    box(lx * 2, 0.05, 0.04, 0, legH * 0.45, 0),
  ];
}

function sofaParts(p: P): BufferGeometry[] {
  const arm = 0.17;
  const back = 0.2;
  const feet = 0.06;
  const baseH = Math.max(0.05, p.seatHeight - 0.16 - feet);
  const innerW = Math.max(0.1, p.width - 2 * arm);
  const seatD = Math.max(0.1, p.depth - back);
  const parts = [
    box(p.width, baseH, p.depth, 0, feet + baseH / 2, 0, 0.02),
    // Rückenlehne und Armlehnen
    box(p.width, p.seatHeight + 0.42 - feet, back, 0, feet + (p.seatHeight + 0.42 - feet) / 2, -p.depth / 2 + back / 2, 0.05),
    box(arm, p.seatHeight + 0.2 - feet, p.depth, p.width / 2 - arm / 2, feet + (p.seatHeight + 0.2 - feet) / 2, 0, 0.05),
    box(arm, p.seatHeight + 0.2 - feet, p.depth, -p.width / 2 + arm / 2, feet + (p.seatHeight + 0.2 - feet) / 2, 0, 0.05),
  ];
  const cushions = innerW > 1.3 ? (innerW > 2.1 ? 3 : 2) : 1;
  const cw = innerW / cushions;
  for (let i = 0; i < cushions; i++) {
    const x = -innerW / 2 + cw * (i + 0.5);
    parts.push(box(cw - 0.012, 0.16, seatD - 0.01, x, p.seatHeight - 0.08, -p.depth / 2 + back + seatD / 2, 0.045));
    parts.push(box(cw - 0.012, 0.36, 0.13, x, p.seatHeight + 0.2, -p.depth / 2 + back + 0.055, 0.05));
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) parts.push(cylinder(0.025, 0.02, feet, sx * (p.width / 2 - 0.08), feet / 2, sz * (p.depth / 2 - 0.08), 12));
  }
  return parts;
}

function bedParts(p: P): BufferGeometry[] {
  const mattress = 0.2;
  const frameTop = Math.max(0.08, p.height - mattress);
  const frameH = Math.min(0.22, frameTop * 0.7);
  const legH = frameTop - frameH;
  const parts = [
    box(p.width, frameH, p.length, 0, legH + frameH / 2, 0, 0.012),
    box(p.width - 0.05, mattress, p.length - 0.05, 0, frameTop + mattress / 2, 0, 0.06),
    // Kopfteil am hinteren Ende (−Z)
    box(p.width, p.height + 0.45, 0.06, 0, (p.height + 0.45) / 2, -p.length / 2 - 0.03, 0.015),
  ];
  if (legH > 0.01) {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) parts.push(box(0.07, legH, 0.07, sx * (p.width / 2 - 0.06), legH / 2, sz * (p.length / 2 - 0.06)));
    }
  }
  const pillows = p.width > 1.25 ? 2 : 1;
  const pw = Math.min(0.7, (p.width - 0.1) / pillows - 0.04);
  for (let i = 0; i < pillows; i++) {
    const x = pillows === 1 ? 0 : (i === 0 ? -1 : 1) * (pw / 2 + 0.03);
    parts.push(box(pw, 0.11, 0.42, x, p.height + 0.05, -p.length / 2 + 0.3, 0.05));
  }
  return parts;
}

/**
 * Zieht einen ebenen Umriss (mit optionalen Löchern) zu einem Körper aus. Der Umriss liegt in der
 * XY-Ebene, die Tiefe läuft von z = 0 bis z = depth. Im Unterschied zu aneinandergesetzten Quadern
 * entstehen keine innenliegenden Stoßflächen, die im Bild als feine Linien durchscheinen könnten.
 */
function extrude(outline: [number, number][], depth: number, holes: [number, number][][] = []): BufferGeometry {
  const shape = new Shape(outline.map(([x, y]) => new Vector2(x, y)));
  for (const hole of holes) shape.holes.push(new Path(hole.map(([x, y]) => new Vector2(x, y))));
  return plain(new ExtrudeGeometry(shape, { depth, bevelEnabled: false, steps: 1, curveSegments: 1 }));
}

/**
 * Treppe als durchgehender Körper: Seitenprofil über die Breite ausgezogen. Die unterste Stufe
 * liegt vorn (+Z), die Treppe steigt nach hinten (−Z) an – von der Standardkamera aus blickt man
 * also auf die Stufen.
 */
function stairsParts(p: P): BufferGeometry[] {
  const total = p.steps * p.stepDepth;
  const s0 = -total / 2;
  const outline: [number, number][] = [[s0, 0]];
  for (let i = 0; i < p.steps; i++) {
    outline.push([s0 + p.stepDepth * i, p.stepHeight * (i + 1)], [s0 + p.stepDepth * (i + 1), p.stepHeight * (i + 1)]);
  }
  outline.push([s0 + total, 0]);
  const g = extrude(outline, p.width);
  // Umriss-X → Welt −Z, Auszugsrichtung → Welt +X (mittig)
  g.rotateY(Math.PI / 2);
  g.translate(-p.width / 2, 0, 0);
  return [g];
}

/**
 * Wand mit rechteckiger Öffnung als ein durchgehender Körper; bottom = 0 ergibt eine Türöffnung
 * (Ausschnitt bis zum Boden), sonst ein Fenster (Loch).
 */
function wallWithOpening(w: number, h: number, t: number, ow: number, oh: number, offset: number, bottom: number): BufferGeometry[] {
  const openW = Math.min(ow, w - 0.1);
  const maxOffset = Math.max(0, w / 2 - openW / 2 - 0.05);
  const cx = Math.max(-maxOffset, Math.min(maxOffset, offset));
  const b = Math.max(0, Math.min(bottom, h - 0.1));
  const top = Math.min(h - 0.02, b + oh);
  const x1 = cx - openW / 2;
  const x2 = cx + openW / 2;
  let g: BufferGeometry;
  if (top - b < 1e-3 || openW < 1e-3) {
    g = extrude([[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]], t);
  } else if (b < 1e-3) {
    g = extrude([[-w / 2, 0], [x1, 0], [x1, top], [x2, top], [x2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]], t);
  } else {
    g = extrude([[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]], t, [[[x1, b], [x1, top], [x2, top], [x2, b]]]);
  }
  g.translate(0, 0, -t / 2);
  return [g];
}

/**
 * Raum-Set: Rück- und Seitenwände als ein U-förmiger, durchgehend ausgezogener Körper, der Boden
 * liegt als Platte dazwischen. Die Oberkante des Bodens liegt exakt auf Bodenhöhe.
 */
function roomParts(p: P): BufferGeometry[] {
  const t = p.thickness;
  const w = p.width / 2;
  const d = p.depth / 2;
  // Umriss in der Draufsicht; Umriss-Y entspricht −Z der Welt.
  const walls = extrude(
    [
      [-w - t, -d],
      [-w, -d],
      [-w, d],
      [w, d],
      [w, -d],
      [w + t, -d],
      [w + t, d + t],
      [-w - t, d + t],
    ],
    p.height + t,
  );
  walls.rotateX(-Math.PI / 2);
  walls.translate(0, -t, 0);
  return [walls, box(p.width, t, p.depth, 0, -t / 2, 0)];
}

function columnParts(p: P): BufferGeometry[] {
  const capH = Math.min(0.14, p.height * 0.08);
  const r = p.radius;
  return [
    cylinder(r * 1.35, r * 1.45, capH, 0, capH / 2, 0, 48),
    cylinder(r * 1.12, r * 1.3, capH * 0.5, 0, capH * 1.25, 0, 48),
    cylinder(r * 0.94, r, p.height - capH * 3, 0, p.height / 2, 0, 48),
    cylinder(r * 1.3, r * 1.02, capH * 0.5, 0, p.height - capH * 1.25, 0, 48),
    cylinder(r * 1.45, r * 1.35, capH, 0, p.height - capH / 2, 0, 48),
  ];
}

function crateParts(p: P): BufferGeometry[] {
  const s = p.size;
  const slat = Math.max(0.02, s * 0.11);
  const inner = s - slat * 0.5;
  const parts = [box(inner, inner, inner, 0, s / 2, 0)];
  const e = s / 2 - slat / 2;
  for (const a of [-1, 1]) {
    for (const b of [-1, 1]) {
      parts.push(box(s, slat, slat, 0, s / 2 + a * e, b * e, 0.004));
      parts.push(box(slat, s, slat, a * e, s / 2, b * e, 0.004));
      parts.push(box(slat, slat, s, a * e, s / 2 + b * e, 0, 0.004));
    }
  }
  return parts;
}

export function buildPropGeometry(kind: PropKind, rawParams: P): BufferGeometry {
  const p = sanitizeParams(PROPS[kind], rawParams);
  switch (kind) {
    case 'table':
      return merge(tableParts(p));
    case 'chair':
      return merge(chairParts(p));
    case 'stool':
      return merge(stoolParts(p));
    case 'bench':
      return merge(benchParts(p));
    case 'sofa':
      return merge(sofaParts(p));
    case 'bed':
      return merge(bedParts(p));
    case 'podium':
      return box(p.width, p.height, p.depth, 0, p.height / 2, 0, 0.01);
    case 'roundPodium':
      return cylinder(p.radius, p.radius, p.height, 0, p.height / 2, 0, 72);
    case 'stairs':
      return merge(stairsParts(p));
    case 'doorWall':
      return merge(wallWithOpening(p.width, p.height, p.thickness, p.doorWidth, p.doorHeight, p.doorOffset, 0));
    case 'windowWall':
      return merge(wallWithOpening(p.width, p.height, p.thickness, p.windowWidth, p.windowHeight, p.windowOffset, p.sillHeight));
    case 'room':
      return merge(roomParts(p));
    case 'column':
      return merge(columnParts(p));
    case 'crate':
      return merge(crateParts(p));
  }
}
