import { FACE_CONTOUR_POINT_COUNT, FACE_POINT_COUNT } from '../core/figure/face';
import { HAND_POINT_COUNT, HAND_POINT_NAMES } from '../core/figure/hands';

/**
 * 2D-Posedarstellung im Format OpenPose BODY_18 (COCO-18) mit Hand- und Gesichtspunkten, wie
 * sie von ControlNet-/OpenPose-Workflows erwartet wird.
 *
 * Reihenfolge der Körperpunkte (Index → Bedeutung):
 *   0 Nase            1 Hals (Mitte zwischen den Schultern)
 *   2 Schulter rechts 3 Ellbogen rechts  4 Handgelenk rechts
 *   5 Schulter links  6 Ellbogen links   7 Handgelenk links
 *   8 Hüfte rechts    9 Knie rechts     10 Fußgelenk rechts
 *  11 Hüfte links    12 Knie links      13 Fußgelenk links
 *  14 Auge rechts    15 Auge links      16 Ohr rechts       17 Ohr links
 *
 * Hand (21 Punkte je Hand): 0 Handgelenk, danach je Finger vier Punkte vom Handteller zur
 * Spitze – 1–4 Daumen, 5–8 Zeigefinger, 9–12 Mittelfinger, 13–16 Ringfinger, 17–20 kleiner Finger.
 *
 * Gesicht (70 Punkte): 0–16 Kontur, 17–26 Brauen, 27–35 Nase, 36–47 Augen, 48–67 Lippen,
 * 68/69 Pupillen (rechts, links). Ohne Pupillen sind es die 68 Punkte, die DWPose liefert.
 *
 * "Rechts/links" bezieht sich auf die Körperseite der Figur, nicht auf die Bildseite.
 * Koordinaten: Pixel, Ursprung oben links, x nach rechts, y nach unten.
 */

export const OPENPOSE_KEYPOINT_NAMES = [
  'nose',
  'neck',
  'right_shoulder',
  'right_elbow',
  'right_wrist',
  'left_shoulder',
  'left_elbow',
  'left_wrist',
  'right_hip',
  'right_knee',
  'right_ankle',
  'left_hip',
  'left_knee',
  'left_ankle',
  'right_eye',
  'left_eye',
  'right_ear',
  'left_ear',
] as const;

export const OPENPOSE_KEYPOINT_LABELS_DE = [
  'Nase',
  'Hals',
  'Schulter rechts',
  'Ellbogen rechts',
  'Handgelenk rechts',
  'Schulter links',
  'Ellbogen links',
  'Handgelenk links',
  'Hüfte rechts',
  'Knie rechts',
  'Fußgelenk rechts',
  'Hüfte links',
  'Knie links',
  'Fußgelenk links',
  'Auge rechts',
  'Auge links',
  'Ohr rechts',
  'Ohr links',
] as const;

export const OPENPOSE_KEYPOINT_COUNT = 18;

/** Verbindungen (0-basierte Keypoint-Indizes) in der Zeichenreihenfolge von OpenPose. */
export const OPENPOSE_LIMBS: readonly (readonly [number, number])[] = [
  [1, 2],
  [1, 5],
  [2, 3],
  [3, 4],
  [5, 6],
  [6, 7],
  [1, 8],
  [8, 9],
  [9, 10],
  [1, 11],
  [11, 12],
  [12, 13],
  [1, 0],
  [0, 14],
  [14, 16],
  [0, 15],
  [15, 17],
];

/** Farben (RGB, 0–255). Verbindung i nutzt Farbe i (mit 60 % Helligkeit), Keypoint i nutzt Farbe i. */
export const OPENPOSE_COLORS: readonly (readonly [number, number, number])[] = [
  [255, 0, 0],
  [255, 85, 0],
  [255, 170, 0],
  [255, 255, 0],
  [170, 255, 0],
  [85, 255, 0],
  [0, 255, 0],
  [0, 255, 85],
  [0, 255, 170],
  [0, 255, 255],
  [0, 170, 255],
  [0, 85, 255],
  [0, 0, 255],
  [85, 0, 255],
  [170, 0, 255],
  [255, 0, 255],
  [255, 0, 170],
  [255, 0, 85],
];

/** Helligkeit der Verbindungslinien relativ zur Keypoint-Farbe (wie in controlnet_aux). */
export const OPENPOSE_LIMB_BRIGHTNESS = 0.6;
/** Halbe Linienbreite und Punktradius in Pixeln bei 512 px kurzer Bildseite. */
export const OPENPOSE_REF_STICK = 4;
export const OPENPOSE_REF_SHORT_SIDE = 512;

/** Indizes der Kopfpunkte (Nase, Augen, Ohren). */
export const OPENPOSE_FACE_INDICES: readonly number[] = [0, 14, 15, 16, 17];

// ---------------------------------------------------------------------------
// Hände und Gesicht
// ---------------------------------------------------------------------------

export const OPENPOSE_HAND_POINT_COUNT = HAND_POINT_COUNT;
/** wrist, thumb_cmc, thumb_mcp, thumb_ip, thumb_tip, index_mcp, index_pip, index_dip, index_tip, … */
export const OPENPOSE_HAND_POINT_NAMES: readonly string[] = HAND_POINT_NAMES;

/** Verbindungen der Hand in der Zeichenreihenfolge von OpenPose: vom Handgelenk in jeden Finger. */
export const OPENPOSE_HAND_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [0, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [0, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [0, 17],
  [17, 18],
  [18, 19],
  [19, 20],
];

/**
 * Farbe der Handverbindung i (RGB, 0–255): Farbton i/20 des Farbkreises bei voller Sättigung und
 * Helligkeit – von Rot (Daumen) über Gelb, Grün und Blau bis Magenta (kleiner Finger).
 */
export function handEdgeColor(index: number): [number, number, number] {
  const h = (((index / OPENPOSE_HAND_EDGES.length) % 1) + 1) % 1;
  const sector = Math.floor(h * 6);
  const f = h * 6 - sector;
  const up = Math.round(f * 255);
  const down = Math.round((1 - f) * 255);
  switch (sector % 6) {
    case 0:
      return [255, up, 0];
    case 1:
      return [down, 255, 0];
    case 2:
      return [0, 255, up];
    case 3:
      return [0, down, 255];
    case 4:
      return [up, 0, 255];
    default:
      return [255, 0, down];
  }
}

/** Handpunkte sind blau, Gesichtspunkte weiß – jeweils ohne Unterscheidung nach Index. */
export const OPENPOSE_HAND_POINT_COLOR: readonly [number, number, number] = [0, 0, 255];
export const OPENPOSE_FACE_POINT_COLOR: readonly [number, number, number] = [255, 255, 255];

/** Gesichtspunkte mit und ohne Pupillen. */
export const OPENPOSE_FACE_POINT_COUNT = FACE_POINT_COUNT;
export const OPENPOSE_FACE_CONTOUR_COUNT = FACE_CONTOUR_POINT_COUNT;

/**
 * Größen im Verhältnis zur halben Linienbreite des Körpers (bei 512 px kurzer Bildseite 4 px):
 * Handverbindungen 2 px breit, Handpunkte Radius 4 px, Gesichtspunkte Radius 3 px.
 */
export const OPENPOSE_HAND_LINE_RATIO = 0.5;
export const OPENPOSE_HAND_POINT_RATIO = 1;
export const OPENPOSE_FACE_POINT_RATIO = 0.75;

export type KeypointState =
  /** Im Bild und gezeichnet. */
  | 'visible'
  /** Projektion liegt außerhalb des Bildrechtecks. */
  | 'outside'
  /** Durch Geometrie verdeckt (nur wenn die Verdeckungsregel diesen Punkt prüft). */
  | 'occluded'
  /** Hinter der Kamera – nicht projizierbar. */
  | 'behind'
  /** Punkt existiert für diese Figur nicht (z. B. Gesichtspunkt eines fremden Rigs). */
  | 'missing';

export interface PoseKeypoint {
  /** Pixelkoordinaten (können außerhalb des Bildes liegen). */
  x: number;
  y: number;
  /** Abstand entlang der Kameraachse in Metern. */
  depth: number;
  state: KeypointState;
}

/** Hand- und Gesichtspunkte einer Person. Ein fehlender Teil heißt: nicht vorhanden oder abgeschaltet. */
export interface PoseParts {
  /** 21 Punkte der linken bzw. rechten Hand (Körperseite der Figur). */
  handLeft?: PoseKeypoint[];
  handRight?: PoseKeypoint[];
  /** 70 Gesichtspunkte, ohne Pupillen 68. */
  face?: PoseKeypoint[];
}

export interface PosePerson extends PoseParts {
  /** Stabile ID der Figur im Projekt. */
  id: string;
  name: string;
  keypoints: PoseKeypoint[];
}

export interface ViewPoint {
  /** Position im Kameraraum: x rechts, y oben, z zum Betrachter (sichtbar ist z < 0). */
  x: number;
  y: number;
  z: number;
}

export interface PoseProjection {
  /** Projiziert einen Punkt im Kameraraum auf Pixelkoordinaten; null, wenn er hinter der Nahebene liegt. */
  project(p: ViewPoint): { x: number; y: number } | null;
  /** Abstand der Nahebene (positiv). */
  near: number;
  width: number;
  height: number;
}

export function stickHalfWidth(width: number, height: number, lineScale = 1): number {
  return Math.max(1, (Math.min(width, height) / OPENPOSE_REF_SHORT_SIDE) * OPENPOSE_REF_STICK * lineScale);
}

/** Schneidet eine Strecke im Kameraraum an der Nahebene ab. Gibt null zurück, wenn sie ganz dahinter liegt. */
export function clipSegmentToNear(a: ViewPoint, b: ViewPoint, near: number): [ViewPoint, ViewPoint] | null {
  const limit = -near;
  const aIn = a.z <= limit;
  const bIn = b.z <= limit;
  if (!aIn && !bIn) return null;
  if (aIn && bIn) return [a, b];
  const t = (limit - a.z) / (b.z - a.z);
  const p: ViewPoint = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: limit };
  return aIn ? [a, p] : [p, b];
}

export interface PoseDrawOptions {
  lineScale?: number;
  /** Verbindungen auch zu Punkten außerhalb des Bildes zeichnen (am Bildrand abgeschnitten). */
  drawToOutside?: boolean;
}

export interface DrawPerson extends PoseParts {
  keypoints: PoseKeypoint[];
  /** Positionen im Kameraraum, parallel zu keypoints; null wo kein Punkt existiert. */
  view: (ViewPoint | null)[];
}

type Ctx2D = Pick<
  CanvasRenderingContext2D,
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'lineCap'
  | 'beginPath'
  | 'ellipse'
  | 'arc'
  | 'moveTo'
  | 'lineTo'
  | 'fill'
  | 'stroke'
  | 'fillRect'
  | 'save'
  | 'restore'
>;

function rgb(c: readonly [number, number, number], brightness = 1): string {
  return `rgb(${Math.round(c[0] * brightness)},${Math.round(c[1] * brightness)},${Math.round(c[2] * brightness)})`;
}

/** Ein Punkt darf Endpunkt einer Verbindung sein, wenn er existiert und nicht verdeckt ist. */
function usableForLimb(k: PoseKeypoint, drawToOutside: boolean): boolean {
  if (k.state === 'visible') return true;
  if (k.state === 'outside' || k.state === 'behind') return drawToOutside;
  return false;
}

/** Eine Handverbindung braucht zwei Punkte mit Bildkoordinaten; sie darf über den Bildrand hinauslaufen. */
function usableForHandEdge(k: PoseKeypoint | undefined, drawToOutside: boolean): k is PoseKeypoint {
  if (!k) return false;
  return k.state === 'visible' || (k.state === 'outside' && drawToOutside);
}

/**
 * Zeichnet alle Personen auf schwarzem Grund.
 * Verbindungen: gefüllte Ellipse zwischen zwei Punkten (60 % Helligkeit).
 * Keypoints: gefüllter Kreis in voller Helligkeit, über den Verbindungen.
 * Darüber je Person die Hände (farbige Linien, blaue Punkte) und zuletzt das Gesicht (weiße Punkte).
 */
export function drawPose(
  ctx: Ctx2D,
  people: readonly DrawPerson[],
  projection: PoseProjection,
  options: PoseDrawOptions = {},
): void {
  const { width, height } = projection;
  const stick = stickHalfWidth(width, height, options.lineScale ?? 1);
  const drawToOutside = options.drawToOutside !== false;

  ctx.save();
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);

  for (const person of people) {
    for (let i = 0; i < OPENPOSE_LIMBS.length; i++) {
      const [ia, ib] = OPENPOSE_LIMBS[i];
      const ka = person.keypoints[ia];
      const kb = person.keypoints[ib];
      const va = person.view[ia];
      const vb = person.view[ib];
      if (!ka || !kb || !va || !vb) continue;
      if (!usableForLimb(ka, drawToOutside) || !usableForLimb(kb, drawToOutside)) continue;
      const clipped = clipSegmentToNear(va, vb, projection.near);
      if (!clipped) continue;
      const pa = projection.project(clipped[0]);
      const pb = projection.project(clipped[1]);
      if (!pa || !pb) continue;
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const length = Math.hypot(dx, dy);
      if (length < 1e-3) continue;
      ctx.fillStyle = rgb(OPENPOSE_COLORS[i], OPENPOSE_LIMB_BRIGHTNESS);
      ctx.beginPath();
      ctx.ellipse((pa.x + pb.x) / 2, (pa.y + pb.y) / 2, length / 2, stick, Math.atan2(dy, dx), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (const person of people) {
    for (let i = 0; i < person.keypoints.length; i++) {
      const k = person.keypoints[i];
      if (!k || k.state !== 'visible') continue;
      ctx.fillStyle = rgb(OPENPOSE_COLORS[i]);
      ctx.beginPath();
      ctx.arc(k.x, k.y, stick, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const handLine = Math.max(1, stick * OPENPOSE_HAND_LINE_RATIO);
  const handRadius = stick * OPENPOSE_HAND_POINT_RATIO;
  const faceRadius = stick * OPENPOSE_FACE_POINT_RATIO;
  for (const person of people) {
    for (const hand of [person.handLeft, person.handRight]) {
      if (!hand) continue;
      ctx.lineWidth = handLine;
      ctx.lineCap = 'round';
      for (let i = 0; i < OPENPOSE_HAND_EDGES.length; i++) {
        const a = hand[OPENPOSE_HAND_EDGES[i][0]];
        const b = hand[OPENPOSE_HAND_EDGES[i][1]];
        if (!usableForHandEdge(a, drawToOutside) || !usableForHandEdge(b, drawToOutside)) continue;
        ctx.strokeStyle = rgb(handEdgeColor(i));
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.fillStyle = rgb(OPENPOSE_HAND_POINT_COLOR);
      for (const k of hand) {
        if (!k || k.state !== 'visible') continue;
        ctx.beginPath();
        ctx.arc(k.x, k.y, handRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (person.face) {
      ctx.fillStyle = rgb(OPENPOSE_FACE_POINT_COLOR);
      for (const k of person.face) {
        if (!k || k.state !== 'visible') continue;
        ctx.beginPath();
        ctx.arc(k.x, k.y, faceRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

export interface OpenPoseJsonPerson {
  /** [x0, y0, c0, x1, y1, c1, …] – c = 1 für sichtbare Punkte, sonst 0 (dann x = y = 0). */
  pose_keypoints_2d: number[];
  /** Gleiches Format mit 70 Punkten (68 ohne Pupillen); leer, wenn die Person keine Gesichtspunkte hat. */
  face_keypoints_2d: number[];
  /** Gleiches Format mit 21 Punkten; leer, wenn die Person keine Handpunkte hat. */
  hand_left_keypoints_2d: number[];
  hand_right_keypoints_2d: number[];
}

/** Punkt im Zusatzblock: Lage auch dann, wenn er nicht gezeichnet wird. */
export interface PrevisPoint {
  name?: string;
  x: number;
  y: number;
  depth: number;
  state: KeypointState;
}

/** Welche Teile der Export enthält – unabhängig davon, ob im einzelnen Bild eine Figur zu sehen ist. */
export interface PoseJsonParts {
  hands: boolean;
  face: boolean;
  pupils: boolean;
}

export interface OpenPoseFrameJson {
  version: number;
  canvas_width: number;
  canvas_height: number;
  people: OpenPoseJsonPerson[];
  /** Zusatzangaben von Previs Studio; von OpenPose-Lesern ignoriert. */
  previs: {
    topology: 'BODY_18';
    /** Aufbau der Hand- und Gesichtspunkte; null = nicht im Export enthalten. */
    hands: 'HAND_21' | null;
    face: 'FACE_70' | 'FACE_68' | null;
    frame: number;
    time: number;
    people: {
      id: string;
      name: string;
      keypoints: { name: string; x: number; y: number; depth: number; state: KeypointState }[];
      handLeft?: PrevisPoint[];
      handRight?: PrevisPoint[];
      face?: PrevisPoint[];
    }[];
  };
}

const round = (v: number, digits = 3): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/** [x, y, c] je Punkt: sichtbare Punkte mit c = 1, alle anderen als [0, 0, 0]. Ohne Punkte: leere Liste. */
function flatKeypoints(points: readonly PoseKeypoint[] | undefined, count: number): number[] {
  if (!points) return [];
  const flat: number[] = [];
  for (let i = 0; i < count; i++) {
    const k = points[i];
    if (k && k.state === 'visible') flat.push(round(k.x), round(k.y), 1);
    else flat.push(0, 0, 0);
  }
  return flat;
}

function previsPoints(points: readonly PoseKeypoint[], names?: readonly string[]): PrevisPoint[] {
  return points.map((k, i) => ({
    ...(names ? { name: names[i] } : {}),
    x: round(k.x),
    y: round(k.y),
    depth: round(k.depth, 4),
    state: k.state,
  }));
}

/**
 * JSON im OpenPose-Ausgabeformat (Pixelkoordinaten) mit Zusatzblock "previs".
 * `parts` nennt, welche Teile der Export enthält; ohne Angabe gilt, was die Personen mitbringen.
 */
export function toOpenPoseJson(
  people: readonly PosePerson[],
  width: number,
  height: number,
  frame: number,
  time: number,
  parts?: PoseJsonParts,
): OpenPoseFrameJson {
  const hands = parts ? parts.hands : people.some((p) => p.handLeft || p.handRight);
  const face = parts ? parts.face : people.some((p) => p.face);
  const pupils = parts ? parts.pupils : people.some((p) => (p.face?.length ?? 0) > OPENPOSE_FACE_CONTOUR_COUNT);
  return {
    version: 1.3,
    canvas_width: width,
    canvas_height: height,
    people: people.map((person) => ({
      pose_keypoints_2d: flatKeypoints(person.keypoints, OPENPOSE_KEYPOINT_COUNT),
      face_keypoints_2d: flatKeypoints(person.face, person.face?.length ?? 0),
      hand_left_keypoints_2d: flatKeypoints(person.handLeft, OPENPOSE_HAND_POINT_COUNT),
      hand_right_keypoints_2d: flatKeypoints(person.handRight, OPENPOSE_HAND_POINT_COUNT),
    })),
    previs: {
      topology: 'BODY_18',
      hands: hands ? 'HAND_21' : null,
      face: face ? (pupils ? 'FACE_70' : 'FACE_68') : null,
      frame,
      time: round(time, 6),
      people: people.map((person) => ({
        id: person.id,
        name: person.name,
        keypoints: person.keypoints.map((k, i) => ({
          name: OPENPOSE_KEYPOINT_NAMES[i],
          x: round(k.x),
          y: round(k.y),
          depth: round(k.depth, 4),
          state: k.state,
        })),
        ...(person.handLeft ? { handLeft: previsPoints(person.handLeft, OPENPOSE_HAND_POINT_NAMES) } : {}),
        ...(person.handRight ? { handRight: previsPoints(person.handRight, OPENPOSE_HAND_POINT_NAMES) } : {}),
        ...(person.face ? { face: previsPoints(person.face) } : {}),
      })),
    },
  };
}

/** Ordnet einen projizierten Punkt als sichtbar bzw. außerhalb ein. */
export function classifyInFrame(x: number, y: number, width: number, height: number): 'visible' | 'outside' {
  return x >= 0 && y >= 0 && x <= width && y <= height ? 'visible' : 'outside';
}
