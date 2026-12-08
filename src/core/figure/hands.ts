import type { FingerId, FingerSlot, HandPose, Quat, Vec3 } from '../types';
import { FINGER_IDS, FINGER_SLOTS } from '../types';
import { clamp, mirrorQuatX, quatFromAxisAngleDeg, quatMultiply } from '../math';

/**
 * Hände der Standardfigur.
 *
 * Jede Hand hat fünf Finger mit je drei Gliedern. Die Haltung wird nicht je Gelenk gespeichert,
 * sondern mit wenigen Werten je Finger (`HandPose`): Beugung im Grundgelenk, Krümmung der beiden
 * äußeren Gelenke und eine gemeinsame Spreizung. Daraus entstehen hier die Drehungen der Glieder.
 *
 * Alle Angaben gelten für die LINKE Hand im System des Handgelenks (X = zu den Fingerspitzen,
 * Y = Handrücken, Z = Daumenseite); die rechte Hand ist ihr Spiegelbild. Längen in Rig-Einheiten
 * bei Handmaßstab 1.
 */

export type HandSide = 'l' | 'r';
export const HAND_SIDES: readonly HandSide[] = ['l', 'r'];
export const HAND_SIDE_LABELS: Record<HandSide, string> = { l: 'links', r: 'rechts' };

export const FINGER_LABELS: Record<FingerId, string> = {
  thumb: 'Daumen',
  index: 'Zeigefinger',
  middle: 'Mittelfinger',
  ring: 'Ringfinger',
  pinky: 'Kleiner Finger',
};

export type FingerSegment = 1 | 2 | 3;
export const FINGER_SEGMENTS: readonly FingerSegment[] = [1, 2, 3];
export type FingerBoneId = FingerSlot;

export const fingerBoneId = (finger: FingerId, segment: FingerSegment, side: HandSide): FingerBoneId => `${finger}${segment}_${side}`;

/** Alle Fingerknochen: je Seite, je Finger, vom Handteller zur Spitze. */
export const FINGER_BONE_IDS: readonly FingerBoneId[] = FINGER_SLOTS;

export interface FingerDef {
  /** Ursprung des ersten Glieds im System des Handgelenks. */
  origin: Vec3;
  /** Länge der drei Glieder, vom Handteller zur Spitze. */
  lengths: [number, number, number];
  /** Radius am Anfang jedes Glieds und an der Fingerspitze. */
  radii: [number, number, number, number];
}

export const FINGER_DEFS: Record<FingerId, FingerDef> = {
  thumb: { origin: [0.03, -0.008, 0.0245], lengths: [0.036, 0.031, 0.026], radii: [0.0142, 0.0124, 0.011, 0.0094] },
  index: { origin: [0.091, 0.0005, 0.0285], lengths: [0.04, 0.024, 0.021], radii: [0.0104, 0.0097, 0.0089, 0.0077] },
  middle: { origin: [0.095, 0.001, 0.0095], lengths: [0.044, 0.028, 0.022], radii: [0.0107, 0.01, 0.0091, 0.0078] },
  ring: { origin: [0.09, 0.0002, -0.0095], lengths: [0.041, 0.026, 0.021], radii: [0.01, 0.0093, 0.0085, 0.0073] },
  pinky: { origin: [0.081, -0.0015, -0.0275], lengths: [0.032, 0.019, 0.019], radii: [0.0088, 0.0081, 0.0074, 0.0064] },
};

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];
/** Beugeachse der Finger: dreht die Fingerspitze zur Handfläche (−Y). */
const FLEX: Vec3 = [0, 0, -1];
const mul = (...qs: Quat[]): Quat => qs.reduce((a, b) => quatMultiply(a, b));
const aa = quatFromAxisAngleDeg;

/** Größte Winkel der Fingergelenke in Grad. */
const MCP_MAX = 90;
const PIP_MAX = 105;
const DIP_MAX = 72;
/** Spreizung je Finger in Grad um die Achse des Handrückens (negativ = zur Daumenseite). */
const SPREAD_DEG: Record<FingerId, number> = { thumb: -42, index: -17, middle: -4, ring: 9, pinky: 23 };

/**
 * Ruhelage des Daumens: In der flachen Hand liegt er schräg neben dem Zeigefinger, um seine
 * Längsachse gedreht – er beugt sich deshalb nicht wie die Finger zur Handfläche, sondern schräg
 * vor sie.
 */
const THUMB_REST: Quat = mul(aa(Y, -34), aa(Z, -10), aa(X, 52));
/** Opposition: Achse (im System der Hand) und größter Winkel, um den der Daumen vor die Handfläche schwenkt. */
const THUMB_OPPOSE_AXIS: Vec3 = [0.94, 0.12, -0.32];
const THUMB_OPPOSE_MAX = 72;
/** Zusätzliche Drehung um die Längsachse bei voller Opposition. */
const THUMB_OPPOSE_ROLL = 34;
const THUMB_CURL: [number, number, number] = [14, 55, 78];

export function emptyHand(): HandPose {
  return { base: [0, 0, 0, 0, 0], curl: [0, 0, 0, 0, 0], spread: 0 };
}

const REST: HandPose = Object.freeze(emptyHand()) as HandPose;

export function cloneHand(hand: HandPose): HandPose {
  return { base: [...hand.base], curl: [...hand.curl], spread: hand.spread };
}

function fiveNumbers(value: unknown): number[] {
  const list = Array.isArray(value) ? value : [];
  return FINGER_IDS.map((_, i) => {
    const v = list[i];
    return typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 1) : 0;
  });
}

/** Übernimmt gültige Werte (je 0 … 1); alles andere wird 0. Kein Objekt → null. */
export function sanitizeHand(value: unknown): HandPose | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const spread = typeof raw.spread === 'number' && Number.isFinite(raw.spread) ? clamp(raw.spread, 0, 1) : 0;
  return { base: fiveNumbers(raw.base), curl: fiveNumbers(raw.curl), spread };
}

export function isRestHand(hand: HandPose | undefined | null, eps = 1e-9): boolean {
  if (!hand) return true;
  return Math.abs(hand.spread) <= eps && hand.base.every((v) => Math.abs(v) <= eps) && hand.curl.every((v) => Math.abs(v) <= eps);
}

export function handsEqual(a: HandPose | undefined, b: HandPose | undefined, eps = 1e-7): boolean {
  const ha = a ?? REST;
  const hb = b ?? REST;
  if (Math.abs(ha.spread - hb.spread) > eps) return false;
  for (let i = 0; i < FINGER_IDS.length; i++) {
    if (Math.abs((ha.base[i] ?? 0) - (hb.base[i] ?? 0)) > eps) return false;
    if (Math.abs((ha.curl[i] ?? 0) - (hb.curl[i] ?? 0)) > eps) return false;
  }
  return true;
}

export function blendHand(a: HandPose | undefined, b: HandPose | undefined, t: number): HandPose {
  const ha = a ?? REST;
  const hb = b ?? REST;
  const mix = (x: number, y: number): number => x + (y - x) * t;
  return {
    base: FINGER_IDS.map((_, i) => mix(ha.base[i] ?? 0, hb.base[i] ?? 0)),
    curl: FINGER_IDS.map((_, i) => mix(ha.curl[i] ?? 0, hb.curl[i] ?? 0)),
    spread: mix(ha.spread, hb.spread),
  };
}

/** Neue Haltung mit geändertem Wert eines Fingers. */
export function withFinger(hand: HandPose | undefined, finger: FingerId, patch: { base?: number; curl?: number }): HandPose {
  const out = cloneHand(hand ?? REST);
  const i = FINGER_IDS.indexOf(finger);
  if (patch.base !== undefined) out.base[i] = clamp(patch.base, 0, 1);
  if (patch.curl !== undefined) out.curl[i] = clamp(patch.curl, 0, 1);
  return out;
}

/**
 * Drehungen der drei Glieder eines Fingers der linken Hand. Das erste Glied des Daumens enthält
 * seine Ruhelage; alle anderen Glieder sind in der flachen Hand unverdreht.
 */
export function fingerRotations(finger: FingerId, hand: HandPose | undefined | null): [Quat, Quat, Quat] {
  const h = hand ?? REST;
  const i = FINGER_IDS.indexOf(finger);
  const base = clamp(h.base[i] ?? 0, 0, 1);
  const curl = clamp(h.curl[i] ?? 0, 0, 1);
  const spread = clamp(h.spread, 0, 1);
  if (finger === 'thumb') {
    return [
      mul(aa(Y, SPREAD_DEG.thumb * spread), aa(THUMB_OPPOSE_AXIS, THUMB_OPPOSE_MAX * base), THUMB_REST, aa(X, THUMB_OPPOSE_ROLL * base), aa(FLEX, THUMB_CURL[0] * curl)),
      aa(FLEX, THUMB_CURL[1] * curl),
      aa(FLEX, THUMB_CURL[2] * curl),
    ];
  }
  // Gebeugte Finger lassen sich kaum spreizen.
  const fan = SPREAD_DEG[finger] * spread * (1 - 0.8 * base);
  return [mul(aa(Y, fan), aa(FLEX, MCP_MAX * base)), aa(FLEX, PIP_MAX * curl), aa(FLEX, DIP_MAX * curl)];
}

/** Dasselbe für die angegebene Körperseite. */
export function fingerRotationsFor(side: HandSide, finger: FingerId, hand: HandPose | undefined | null): [Quat, Quat, Quat] {
  const left = fingerRotations(finger, hand);
  return side === 'l' ? left : [mirrorQuatX(left[0]), mirrorQuatX(left[1]), mirrorQuatX(left[2])];
}

/** Lage eines Punkts der linken Hand auf der angegebenen Seite (Spiegelung an der Körpermitte). */
export const sided = (side: HandSide, v: Vec3): Vec3 => (side === 'l' ? v : [-v[0], v[1], v[2]]);

// ---------------------------------------------------------------------------
// Vorlagen
// ---------------------------------------------------------------------------

export interface HandPreset {
  id: string;
  label: string;
  hint?: string;
  hand: HandPose;
}

const preset = (id: string, label: string, base: number[], curl: number[], spread: number, hint?: string): HandPreset => ({
  id,
  label,
  hint,
  hand: { base, curl, spread },
});

/** Reihenfolge der Werte: Daumen, Zeigefinger, Mittelfinger, Ringfinger, kleiner Finger. */
export const HAND_PRESETS: HandPreset[] = [
  preset('flat', 'Flach', [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], 0, 'Flache Hand, Finger geschlossen'),
  preset('relaxed', 'Entspannt', [0.3, 0.16, 0.2, 0.25, 0.3], [0.2, 0.24, 0.3, 0.36, 0.42], 0.2, 'Locker hängende Hand'),
  preset('spread', 'Gespreizt', [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], 1, 'Alle Finger weit gespreizt'),
  preset('fist', 'Faust', [0.66, 0.95, 0.97, 0.97, 0.95], [0.72, 1, 1, 1, 1], 0),
  preset('point', 'Zeigen', [0.8, 0.02, 0.96, 0.97, 0.95], [0.66, 0, 1, 1, 1], 0, 'Zeigefinger gestreckt'),
  preset('grip', 'Greifen', [0.5, 0.25, 0.27, 0.3, 0.33], [0.1, 0.32, 0.34, 0.38, 0.42], 0.3, 'Um einen runden Gegenstand, etwa ein Glas'),
  preset('pinch', 'Fassen', [0.73, 0.44, 0.2, 0.14, 0.1], [0.3, 0.58, 0.18, 0.15, 0.14], 0.3, 'Daumen und Zeigefinger berühren sich'),
  preset('thumb', 'Daumen hoch', [0, 0.95, 0.97, 0.97, 0.95], [0, 1, 1, 1, 1], 1, 'Faust mit abgespreiztem Daumen'),
  preset('victory', 'Victory', [0.85, 0, 0, 0.97, 0.95], [0.7, 0, 0, 1, 1], 0.8, 'Zeige- und Mittelfinger gestreckt und gespreizt'),
  preset('claw', 'Kralle', [0.35, 0.08, 0.08, 0.08, 0.08], [0.5, 0.8, 0.8, 0.8, 0.8], 0.6, 'Finger gespreizt und stark gekrümmt'),
];

export function handPreset(id: string): HandPose {
  const found = HAND_PRESETS.find((p) => p.id === id);
  return cloneHand(found?.hand ?? REST);
}

// ---------------------------------------------------------------------------
// Handpunkte (OpenPose, 21 je Hand)
// ---------------------------------------------------------------------------

export const HAND_POINT_COUNT = 21;

/**
 * Handpunkt → Knochen. Index 0 ist das Handgelenk; je Finger folgen vier Punkte:
 * die Ursprünge der drei Glieder und die Fingerspitze (Ende des dritten Glieds).
 */
export const HAND_POINTS: readonly ({ wrist: true } | { finger: FingerId; segment: FingerSegment; tip: boolean })[] = [
  { wrist: true },
  ...FINGER_IDS.flatMap((finger) => [
    { finger, segment: 1 as FingerSegment, tip: false },
    { finger, segment: 2 as FingerSegment, tip: false },
    { finger, segment: 3 as FingerSegment, tip: false },
    { finger, segment: 3 as FingerSegment, tip: true },
  ]),
];

export const HAND_POINT_NAMES: readonly string[] = [
  'wrist',
  ...FINGER_IDS.flatMap((finger) =>
    finger === 'thumb' ? ['thumb_cmc', 'thumb_mcp', 'thumb_ip', 'thumb_tip'] : [`${finger}_mcp`, `${finger}_pip`, `${finger}_dip`, `${finger}_tip`],
  ),
];
