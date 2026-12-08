import type { FacePose, Vec3 } from '../types';
import { clamp } from '../math';
import { HEAD_NOSE, faceFrontZ, headFrontZ, headOutline, headRingAt } from './head';

/**
 * Gesichtssteuerung der Standardfigur.
 *
 * Das Gesicht wird durch 70 Punkte beschrieben – die 68 Gesichtspunkte von OpenPose (Kontur,
 * Brauen, Nase, Augen, Lippen) und die beiden Pupillen. Sie liegen auf der Oberfläche des Kopfs
 * und folgen dem Gesichtsausdruck (`FacePose`): Unterkiefer, Mundwinkel, Brauen, Lider und
 * Pupillen verschieben sich. Das Kopfmesh selbst bleibt starr – bei geöffnetem Mund liegen die
 * Punkte von Kinn und Unterlippe deshalb unterhalb der Kinnfläche.
 *
 * Reihenfolge (Index → Bedeutung), „rechts/links“ = Körperseite der Figur:
 *    0–16  Kontur vom rechten Ohr über das Kinn (8) zum linken Ohr
 *   17–21  rechte Braue (außen → innen)     22–26  linke Braue (innen → außen)
 *   27–30  Nasenrücken (oben → Spitze)       31–35  Nasenunterkante (rechts → links)
 *   36–41  rechtes Auge                      42–47  linkes Auge
 *   48–59  Lippen außen                      60–67  Lippen innen
 *   68     rechte Pupille                    69     linke Pupille
 *
 * Koordinaten: lokales System des Kopfgelenks, Rig-Einheiten bei Kopfgröße 1.
 */

export const FACE_POINT_COUNT = 70;
/** Punkte ohne Pupillen (so liefert sie DWPose). */
export const FACE_CONTOUR_POINT_COUNT = 68;

export const FACE_KEYS = ['mouthOpen', 'smile', 'pucker', 'browL', 'browR', 'eyeL', 'eyeR', 'gazeX', 'gazeY'] as const;
export type FaceKey = (typeof FACE_KEYS)[number];

/** Wertebereich je Regler. */
export const FACE_RANGE: Record<FaceKey, readonly [number, number]> = {
  mouthOpen: [0, 1],
  smile: [-1, 1],
  pucker: [0, 1],
  browL: [-1, 1],
  browR: [-1, 1],
  eyeL: [0, 1],
  eyeR: [0, 1],
  gazeX: [-1, 1],
  gazeY: [-1, 1],
};

export const FACE_LABELS: Record<FaceKey, { label: string; hint: string }> = {
  mouthOpen: { label: 'Mund öffnen', hint: 'Unterkiefer senken: 0 = geschlossen, 1 = weit geöffnet' },
  smile: { label: 'Mundwinkel', hint: 'Nach links: Mundwinkel nach unten. Nach rechts: Lächeln' },
  pucker: { label: 'Lippen spitzen', hint: 'Lippen schmaler und nach vorn – zusammen mit „Mund öffnen“ ein rundes O' },
  browL: { label: 'Braue links', hint: 'Linke Augenbraue: negativ = zusammengezogen und gesenkt, positiv = gehoben' },
  browR: { label: 'Braue rechts', hint: 'Rechte Augenbraue: negativ = zusammengezogen und gesenkt, positiv = gehoben' },
  eyeL: { label: 'Lid links', hint: 'Linkes Auge schließen: 0 = offen, 1 = geschlossen' },
  eyeR: { label: 'Lid rechts', hint: 'Rechtes Auge schließen: 0 = offen, 1 = geschlossen' },
  gazeX: { label: 'Blick seitlich', hint: 'Negativ: zur rechten Körperseite der Figur. Positiv: zur linken' },
  gazeY: { label: 'Blick auf/ab', hint: 'Negativ: nach unten. Positiv: nach oben' },
};

export function neutralFace(): FacePose {
  return { mouthOpen: 0, smile: 0, pucker: 0, browL: 0, browR: 0, eyeL: 0, eyeR: 0, gazeX: 0, gazeY: 0 };
}

/** Übernimmt gültige Werte in ihren Bereichen; alles andere wird neutral. Kein Objekt → null. */
export function sanitizeFace(value: unknown): FacePose | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const out = neutralFace();
  for (const key of FACE_KEYS) {
    const v = raw[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = clamp(v, FACE_RANGE[key][0], FACE_RANGE[key][1]);
  }
  return out;
}

export function cloneFace(face: FacePose): FacePose {
  return { ...face };
}

export function isNeutralFace(face: FacePose | undefined | null, eps = 1e-9): boolean {
  if (!face) return true;
  return FACE_KEYS.every((key) => Math.abs(face[key]) <= eps);
}

export function facesEqual(a: FacePose | undefined, b: FacePose | undefined, eps = 1e-7): boolean {
  const fa = a ?? NEUTRAL;
  const fb = b ?? NEUTRAL;
  return FACE_KEYS.every((key) => Math.abs(fa[key] - fb[key]) <= eps);
}

export function blendFace(a: FacePose | undefined, b: FacePose | undefined, t: number): FacePose {
  const fa = a ?? NEUTRAL;
  const fb = b ?? NEUTRAL;
  const out = neutralFace();
  for (const key of FACE_KEYS) out[key] = fa[key] + (fb[key] - fa[key]) * t;
  return out;
}

/** Spiegelt den Ausdruck: links und rechts getauscht, Blick zur anderen Seite. */
export function mirrorFace(face: FacePose): FacePose {
  return { ...face, browL: face.browR, browR: face.browL, eyeL: face.eyeR, eyeR: face.eyeL, gazeX: -face.gazeX };
}

const NEUTRAL: FacePose = Object.freeze(neutralFace());

// ---------------------------------------------------------------------------
// Vorlagen
// ---------------------------------------------------------------------------

export interface FacePreset {
  id: string;
  label: string;
  hint?: string;
  face: Partial<FacePose>;
}

export const FACE_PRESETS: FacePreset[] = [
  { id: 'neutral', label: 'Neutral', face: {} },
  { id: 'smile', label: 'Lächeln', face: { smile: 0.75, browL: 0.1, browR: 0.1, eyeL: 0.12, eyeR: 0.12 } },
  { id: 'laugh', label: 'Lachen', face: { smile: 1, mouthOpen: 0.55, browL: 0.25, browR: 0.25, eyeL: 0.35, eyeR: 0.35 } },
  { id: 'surprised', label: 'Überrascht', face: { mouthOpen: 0.6, pucker: 0.35, browL: 1, browR: 1 } },
  { id: 'angry', label: 'Ärgerlich', face: { smile: -0.55, mouthOpen: 0.08, browL: -1, browR: -1, eyeL: 0.15, eyeR: 0.15 } },
  { id: 'sad', label: 'Traurig', face: { smile: -0.8, browL: -0.3, browR: -0.3, eyeL: 0.3, eyeR: 0.3, gazeY: -0.6 } },
  { id: 'talk', label: 'Sprechen', hint: 'Mund halb geöffnet', face: { mouthOpen: 0.35, pucker: 0.1 } },
  { id: 'ooh', label: 'Staunen', hint: 'Rundes O', face: { mouthOpen: 0.45, pucker: 0.9, browL: 0.5, browR: 0.5 } },
  { id: 'closed', label: 'Augen zu', face: { eyeL: 1, eyeR: 1 } },
  { id: 'wink', label: 'Zwinkern', hint: 'Linkes Auge zu, leichtes Lächeln', face: { eyeL: 1, smile: 0.45, browR: 0.3 } },
];

export function facePreset(id: string): FacePose {
  const preset = FACE_PRESETS.find((p) => p.id === id);
  return { ...neutralFace(), ...(preset?.face ?? {}) };
}

// ---------------------------------------------------------------------------
// Gesichtspunkte
// ---------------------------------------------------------------------------

/** Linienzüge durch die Gesichtspunkte – für die Anzeige im Editor (im Export stehen nur die Punkte). */
export const FACE_CONTOURS: readonly { name: string; points: readonly number[]; closed: boolean }[] = [
  { name: 'Kontur', points: range(0, 16), closed: false },
  { name: 'Braue rechts', points: range(17, 21), closed: false },
  { name: 'Braue links', points: range(22, 26), closed: false },
  { name: 'Nasenrücken', points: range(27, 30), closed: false },
  { name: 'Nasenunterkante', points: range(31, 35), closed: false },
  { name: 'Auge rechts', points: range(36, 41), closed: true },
  { name: 'Auge links', points: range(42, 47), closed: true },
  { name: 'Lippen außen', points: range(48, 59), closed: true },
  { name: 'Lippen innen', points: range(60, 67), closed: true },
];

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i <= to; i++) out.push(i);
  return out;
}

/** Maße des Gesichts (Rig-Einheiten bei Kopfgröße 1). */
const EYE_X = 0.032;
const EYE_Y = 0.0885;
const EYE_HALF_WIDTH = 0.0135;
const EYE_HALF_HEIGHT = 0.0052;
const MOUTH_Y = 0.004;
const MOUTH_HALF_WIDTH = 0.024;
/** Höhe, in der die Kontur an den Ohren beginnt. */
const CONTOUR_TOP = 0.088;
/** Weg des Unterkiefers bei ganz geöffnetem Mund: nach unten und – weil er sich dabei dreht – etwas nach hinten. */
const JAW_DROP = 0.021;
const JAW_BACK = 0.007;
/** Abstand der Punkte über der Oberfläche, damit sie nicht im Mesh verschwinden. */
const LIFT = 0.0012;

/** Anteil, mit dem die Konturpunkte 0–16 dem Unterkiefer folgen: am Kinn ganz, zu den Ohren hin gar nicht. */
const JAW_FOLLOW = [0, 0, 0.1, 0.3, 0.55, 0.75, 0.9, 1, 1, 1, 0.9, 0.75, 0.55, 0.3, 0.1, 0, 0];

interface Draft {
  x: number;
  y: number;
  /** Zusätzlicher Abstand vor der Oberfläche. */
  lift: number;
  /** Anteil der Unterkieferbewegung, 0 … 1. */
  jaw: number;
  /** Feste Tiefe statt der Oberfläche (Nasenpunkte). */
  z?: number;
}

const point = (x: number, y: number, lift = LIFT, jaw = 0, z?: number): Draft => ({ x, y, lift, jaw, z });

/** Neutrale Lage der Konturpunkte: der Umriss des Kopfs, vom rechten Ohr über das Kinn zum linken. */
const CONTOUR_HALF = headOutline(CONTOUR_TOP, 9);

/**
 * Lage der 70 Gesichtspunkte für einen Ausdruck. Ohne Angabe: neutrales Gesicht.
 * Ergebnis im lokalen System des Kopfgelenks (Rig-Einheiten bei Kopfgröße 1); für andere
 * Kopfgrößen alle drei Koordinaten mit der Kopfgröße multiplizieren.
 */
export function faceLandmarks(face?: FacePose | null): Vec3[] {
  const f = face ?? NEUTRAL;
  const drafts: Draft[] = [];

  // 0–16 Kontur. Die Punkte sitzen knapp vor der breitesten Stelle des Kopfs.
  for (let i = 0; i <= 16; i++) {
    const side = i < 8 ? -1 : 1;
    const o = CONTOUR_HALF[Math.abs(i - 8)];
    drafts.push(point(side * o.x * 0.985, o.y, 0.0008, JAW_FOLLOW[i]));
  }

  // 17–26 Brauen.
  const brow = (side: number, amount: number): Draft[] => {
    // außen → innen
    const base: [number, number, number, number][] = [
      // x, y, Anteil beim Heben, Anteil beim Senken
      [0.0525, 0.1035, 0.55, 0.15],
      [0.0445, 0.1095, 0.9, 0.45],
      [0.0345, 0.1118, 1, 0.75],
      [0.0245, 0.111, 0.95, 1],
      [0.0155, 0.1085, 0.8, 1.15],
    ];
    return base.map(([x, y, up, down], index) => {
      const raise = amount >= 0 ? amount * 0.0095 * up : amount * 0.0062 * down;
      // Beim Zusammenziehen rücken die inneren Enden zur Mitte.
      const pinch = amount < 0 ? -amount * 0.0032 * (index / 4) : 0;
      return point(side * (x - pinch), y + raise, 0.0018);
    });
  };
  drafts.push(...brow(-1, f.browR));
  drafts.push(...brow(1, f.browL).reverse());

  // 27–30 Nasenrücken, 31–35 Nasenunterkante.
  const [, noseY, noseZ] = HEAD_NOSE.center;
  const tipZ = noseZ + HEAD_NOSE.radii[2];
  const bridgeTop = 0.0905;
  const tipY = noseY + 0.005;
  for (let i = 0; i < 4; i++) {
    const u = i / 3;
    const y = bridgeTop + (tipY - bridgeTop) * u;
    const top = headFrontZ(0, bridgeTop) + LIFT;
    drafts.push(point(0, y, 0, 0, top + (tipZ - top) * u ** 1.15));
  }
  const baseY = 0.036;
  for (const x of [-0.0125, -0.0065, 0, 0.0065, 0.0125]) {
    drafts.push(point(x, baseY + Math.abs(x) * 0.18, 0, 0, faceFrontZ(x, baseY + Math.abs(x) * 0.18) + LIFT));
  }

  // 36–47 Augen. Reihenfolge je Auge wie bei OpenPose: rechtes Auge außen → oben → innen → unten,
  // linkes Auge innen → oben → außen → unten.
  const eye = (side: number, closed: number): Draft[] => {
    const lidDrop = closed * (EYE_HALF_HEIGHT * 2 - 0.0012);
    const upper = EYE_Y + EYE_HALF_HEIGHT - lidDrop;
    const lower = EYE_Y - EYE_HALF_HEIGHT + closed * 0.0006;
    const cx = side * EYE_X;
    const outer = point(cx + side * EYE_HALF_WIDTH, EYE_Y - closed * 0.002);
    const inner = point(cx - side * EYE_HALF_WIDTH, EYE_Y - 0.0006 - closed * 0.002);
    const upperOuter = point(cx + side * EYE_HALF_WIDTH * 0.36, upper);
    const upperInner = point(cx - side * EYE_HALF_WIDTH * 0.36, upper);
    const lowerInner = point(cx - side * EYE_HALF_WIDTH * 0.36, lower);
    const lowerOuter = point(cx + side * EYE_HALF_WIDTH * 0.36, lower);
    return side < 0
      ? [outer, upperOuter, upperInner, inner, lowerInner, lowerOuter]
      : [inner, upperInner, upperOuter, outer, lowerOuter, lowerInner];
  };
  drafts.push(...eye(-1, f.eyeR));
  drafts.push(...eye(1, f.eyeL));

  // 48–67 Lippen.
  const smileUp = f.smile >= 0 ? f.smile * 0.0075 : f.smile * 0.006;
  const smileOut = Math.abs(f.smile) * (f.smile >= 0 ? 0.0055 : 0.002);
  const narrow = 1 - 0.38 * f.pucker;
  const lip = (x: number, y: number, jaw: number, corner: number, upperLip: boolean): Draft => {
    const sign = Math.sign(x);
    const px = (x + sign * smileOut * corner) * narrow;
    const py = y + smileUp * corner + (upperLip ? 0.0016 : -0.002) * f.pucker * (1 - corner);
    const forward = 0.0024 + 0.006 * f.pucker * (1 - Math.abs(x) / MOUTH_HALF_WIDTH) - 0.0012 * Math.abs(f.smile) * corner;
    return point(px, py, forward, jaw);
  };
  const w = MOUTH_HALF_WIDTH;
  // außen: rechter Mundwinkel → Oberlippe → linker Mundwinkel → Unterlippe zurück
  drafts.push(
    lip(-w, MOUTH_Y, 0.5, 1, true),
    lip(-w * 0.62, MOUTH_Y + 0.0046, 0, 0.42, true),
    lip(-w * 0.25, MOUTH_Y + 0.0066, 0, 0.12, true),
    lip(0, MOUTH_Y + 0.0056, 0, 0, true),
    lip(w * 0.25, MOUTH_Y + 0.0066, 0, 0.12, true),
    lip(w * 0.62, MOUTH_Y + 0.0046, 0, 0.42, true),
    lip(w, MOUTH_Y, 0.5, 1, true),
    lip(w * 0.62, MOUTH_Y - 0.0056, 1, 0.5, false),
    lip(w * 0.25, MOUTH_Y - 0.0082, 1, 0.15, false),
    lip(0, MOUTH_Y - 0.0088, 1, 0, false),
    lip(-w * 0.25, MOUTH_Y - 0.0082, 1, 0.15, false),
    lip(-w * 0.62, MOUTH_Y - 0.0056, 1, 0.5, false),
  );
  // innen: rechter Winkel → Oberlippe → linker Winkel → Unterlippe zurück
  const wi = w * 0.8;
  drafts.push(
    lip(-wi, MOUTH_Y, 0.5, 1, true),
    lip(-wi * 0.42, MOUTH_Y + 0.0012, 0, 0.2, true),
    lip(0, MOUTH_Y + 0.0008, 0, 0, true),
    lip(wi * 0.42, MOUTH_Y + 0.0012, 0, 0.2, true),
    lip(wi, MOUTH_Y, 0.5, 1, true),
    lip(wi * 0.42, MOUTH_Y - 0.0012, 1, 0.2, false),
    lip(0, MOUTH_Y - 0.0014, 1, 0, false),
    lip(-wi * 0.42, MOUTH_Y - 0.0012, 1, 0.2, false),
  );

  // 68, 69 Pupillen.
  const gx = f.gazeX * 0.0072;
  const gy = f.gazeY * 0.0034;
  drafts.push(point(-EYE_X + gx, EYE_Y + gy), point(EYE_X + gx, EYE_Y + gy));

  return drafts.map((d) => {
    const open = f.mouthOpen * d.jaw;
    const z = d.z ?? surfaceZ(d.x, d.y) + d.lift;
    return [d.x, d.y - JAW_DROP * open, z - JAW_BACK * open] as Vec3;
  });
}

/** Oberfläche des Schädels; an der breitesten Stelle des Kopfs wenigstens die Kopfmitte. */
function surfaceZ(x: number, y: number): number {
  const ring = headRingAt(y);
  const limit = ring.a * 0.999;
  return headFrontZ(clamp(x, -limit, limit), y);
}
