import type { PrimitiveShape, PropKind } from './types';

/**
 * Beschreibung der einstellbaren Abmessungen eingebauter Formen und Requisiten.
 * Die eigentliche Geometrie erzeugt die Engine (engine/geometry).
 */
export interface ParamDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: 'm' | '';
  integer?: boolean;
}

export interface ShapeDef {
  label: string;
  description: string;
  params: ParamDef[];
  /** Höhe des Objektursprungs über dem Boden, wenn das Objekt gerade aufsteht. */
  restY: (p: Record<string, number>) => number;
}

const m = (key: string, label: string, def: number, min = 0.01, max = 50, step = 0.01): ParamDef => ({
  key,
  label,
  min,
  max,
  step,
  default: def,
  unit: 'm',
});

export const PRIMITIVES: Record<PrimitiveShape, ShapeDef> = {
  box: {
    label: 'Würfel / Quader',
    description: 'Quader mit frei einstellbaren Kanten',
    params: [m('width', 'Breite', 1), m('height', 'Höhe', 1), m('depth', 'Tiefe', 1), m('bevel', 'Kantenrundung', 0.015, 0, 1)],
    restY: (p) => p.height / 2,
  },
  sphere: {
    label: 'Kugel',
    description: 'Kugel',
    params: [m('radius', 'Radius', 0.5)],
    restY: (p) => p.radius,
  },
  cylinder: {
    label: 'Zylinder',
    description: 'Zylinder',
    params: [m('radius', 'Radius', 0.4), m('height', 'Höhe', 1)],
    restY: (p) => p.height / 2,
  },
  cone: {
    label: 'Kegel',
    description: 'Kegel mit Spitze nach oben',
    params: [m('radius', 'Radius', 0.45), m('height', 'Höhe', 1)],
    restY: (p) => p.height / 2,
  },
  capsule: {
    label: 'Kapsel',
    description: 'Zylinder mit runden Enden',
    params: [m('radius', 'Radius', 0.3), m('height', 'Gesamthöhe', 1.4)],
    restY: (p) => Math.max(p.height, p.radius * 2) / 2,
  },
  torus: {
    label: 'Torus',
    description: 'Ring, liegend',
    params: [m('radius', 'Ringradius', 0.5), m('tube', 'Rohrradius', 0.15)],
    restY: (p) => p.tube,
  },
  plane: {
    label: 'Ebene',
    description: 'Flache, beidseitig sichtbare Fläche',
    params: [m('width', 'Breite', 3), m('depth', 'Tiefe', 3)],
    restY: () => 0.004,
  },
  wall: {
    label: 'Wand',
    description: 'Einfache Wandscheibe',
    params: [m('width', 'Breite', 3), m('height', 'Höhe', 2.6), m('thickness', 'Dicke', 0.15)],
    restY: () => 0,
  },
  ramp: {
    label: 'Rampe',
    description: 'Schräge Auffahrt',
    params: [m('width', 'Breite', 1.5), m('length', 'Länge', 3), m('height', 'Höhe', 1)],
    restY: () => 0,
  },
};

export const PROPS: Record<PropKind, ShapeDef> = {
  table: {
    label: 'Tisch',
    description: 'Tisch mit vier Beinen',
    params: [m('width', 'Breite', 1.4), m('depth', 'Tiefe', 0.8), m('height', 'Höhe', 0.75)],
    restY: () => 0,
  },
  chair: {
    label: 'Stuhl',
    description: 'Stuhl mit Lehne',
    params: [
      m('seatHeight', 'Sitzhöhe', 0.46),
      m('width', 'Breite', 0.45),
      m('depth', 'Tiefe', 0.45),
      m('backHeight', 'Lehnenhöhe', 0.45, 0),
    ],
    restY: () => 0,
  },
  stool: {
    label: 'Hocker',
    description: 'Runder Hocker',
    params: [m('height', 'Höhe', 0.46), m('radius', 'Radius', 0.18)],
    restY: () => 0,
  },
  bench: {
    label: 'Bank',
    description: 'Sitzbank ohne Lehne',
    params: [m('width', 'Breite', 1.5), m('depth', 'Tiefe', 0.4), m('height', 'Höhe', 0.45)],
    restY: () => 0,
  },
  sofa: {
    label: 'Sofa',
    description: 'Sofa mit Rücken- und Armlehnen',
    params: [m('width', 'Breite', 1.9), m('depth', 'Tiefe', 0.9), m('seatHeight', 'Sitzhöhe', 0.42)],
    restY: () => 0,
  },
  bed: {
    label: 'Bett',
    description: 'Bett mit Matratze und Kissen',
    params: [m('width', 'Breite', 1.4), m('length', 'Länge', 2), m('height', 'Liegehöhe', 0.5)],
    restY: () => 0,
  },
  podium: {
    label: 'Podest',
    description: 'Rechteckiges Podest',
    params: [m('width', 'Breite', 2), m('depth', 'Tiefe', 2), m('height', 'Höhe', 0.3)],
    restY: () => 0,
  },
  roundPodium: {
    label: 'Rundes Podest',
    description: 'Runde Bühne',
    params: [m('radius', 'Radius', 1), m('height', 'Höhe', 0.3)],
    restY: () => 0,
  },
  stairs: {
    label: 'Treppe',
    description: 'Gerade Treppe, steigt nach hinten an',
    params: [
      { key: 'steps', label: 'Stufen', min: 1, max: 40, step: 1, default: 5, integer: true, unit: '' },
      m('stepHeight', 'Stufenhöhe', 0.18),
      m('stepDepth', 'Stufentiefe', 0.28),
      m('width', 'Breite', 1.2),
    ],
    restY: () => 0,
  },
  doorWall: {
    label: 'Wand mit Tür',
    description: 'Wand mit Türöffnung',
    params: [
      m('width', 'Breite', 4),
      m('height', 'Höhe', 2.6),
      m('thickness', 'Dicke', 0.15),
      m('doorWidth', 'Türbreite', 0.95),
      m('doorHeight', 'Türhöhe', 2.05),
      m('doorOffset', 'Türposition', 0, -20, 20),
    ],
    restY: () => 0,
  },
  windowWall: {
    label: 'Wand mit Fenster',
    description: 'Wand mit Fensteröffnung',
    params: [
      m('width', 'Breite', 4),
      m('height', 'Höhe', 2.6),
      m('thickness', 'Dicke', 0.15),
      m('windowWidth', 'Fensterbreite', 1.4),
      m('windowHeight', 'Fensterhöhe', 1.2),
      m('sillHeight', 'Brüstungshöhe', 0.9, 0),
      m('windowOffset', 'Fensterposition', 0, -20, 20),
    ],
    restY: () => 0,
  },
  room: {
    label: 'Raumkulisse',
    description: 'Boden, Rückwand und zwei Seitenwände; vorn und oben offen',
    params: [m('width', 'Breite', 5), m('depth', 'Tiefe', 4), m('height', 'Höhe', 2.6), m('thickness', 'Wanddicke', 0.12)],
    restY: () => 0,
  },
  column: {
    label: 'Säule',
    description: 'Runde Säule mit Basis und Kapitell',
    params: [m('radius', 'Radius', 0.2), m('height', 'Höhe', 2.6)],
    restY: () => 0,
  },
  crate: {
    label: 'Kiste',
    description: 'Kiste mit Rahmenleisten',
    params: [m('size', 'Kantenlänge', 0.6)],
    restY: () => 0,
  },
};

export function defaultParams(def: ShapeDef): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of def.params) out[p.key] = p.default;
  return out;
}

/** Ergänzt fehlende und begrenzt ungültige Parameter. */
export function sanitizeParams(def: ShapeDef, params: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of def.params) {
    let v = params?.[p.key];
    if (typeof v !== 'number' || !Number.isFinite(v)) v = p.default;
    v = Math.min(p.max, Math.max(p.min, v));
    if (p.integer) v = Math.round(v);
    out[p.key] = v;
  }
  return out;
}
