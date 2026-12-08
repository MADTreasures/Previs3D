import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import type { FacePose, FigureNode, HandPose, Keyframe, Pose } from '../src/core/types';
import { FINGER_IDS, FINGER_SLOTS, HUMANOID_SLOTS } from '../src/core/types';
import { createEmptyProject, defaultExportSettings, makeFigure } from '../src/core/defaults';
import { insertNode } from '../src/core/document';
import { cloneValue, sampleKeys } from '../src/core/animation/interpolate';
import { HUMANOID_SLOT_LABELS, classifyRig, parseFingerSlot } from '../src/core/assets/analyze';
import { checkHumanoidMap } from '../src/core/assets/bones';
import {
  FACE_CONTOURS,
  FACE_KEYS,
  FACE_POINT_COUNT,
  FACE_PRESETS,
  FACE_RANGE,
  faceLandmarks,
  facePreset,
  isNeutralFace,
  mirrorFace,
  neutralFace,
  sanitizeFace,
} from '../src/core/figure/face';
import {
  FINGER_BONE_IDS,
  FINGER_DEFS,
  HAND_POINTS,
  HAND_POINT_COUNT,
  HAND_POINT_NAMES,
  HAND_PRESETS,
  emptyHand,
  fingerBoneId,
  fingerRotations,
  handPreset,
  isRestHand,
  sanitizeHand,
  withFinger,
  type HandSide,
} from '../src/core/figure/hands';
import { HEAD_BOTTOM, HEAD_TOP, faceFrontZ, headRingAt } from '../src/core/figure/head';
import { blendPose, clonePose, emptyPose, getHand, mirrorPose, posesEqual, symmetrizePose, withFace, withHand } from '../src/core/figure/pose';
import { POSE_PRESETS, getPresetPose, groundPoseFor, resolvePreset } from '../src/core/figure/presets';
import { FigureSkeleton } from '../src/core/figure/skeleton';
import { parseProject, serializeProject } from '../src/core/project/serialize';
import {
  OPENPOSE_FACE_INDICES,
  OPENPOSE_HAND_EDGES,
  OPENPOSE_HAND_POINT_NAMES,
  OPENPOSE_KEYPOINT_COUNT,
  drawPose,
  handEdgeColor,
  stickHalfWidth,
  toOpenPoseJson,
  type DrawPerson,
  type KeypointState,
  type PoseKeypoint,
  type PoseProjection,
  type ViewPoint,
} from '../src/export/openpose';
import { FACE_AWAY_DOT, createProjection, projectSubjects, type PoseSubject } from '../src/export/poseExtract';

const FIST = handPreset('fist');
const PINCH = handPreset('pinch');

/** Spitze eines Fingers im Rig-Raum (die Figur steht dafür in der T-Pose, sofern keine Pose gesetzt ist). */
function tip(skeleton: FigureSkeleton, finger: (typeof FINGER_IDS)[number], side: HandSide): Vector3 {
  skeleton.rigRoot.updateMatrixWorld(true);
  return skeleton.fingerBones[fingerBoneId(finger, 3, side)].localToWorld(skeleton.fingerTip(finger, side));
}

/** Derselbe Punkt im System des Handgelenks. */
function tipInHand(skeleton: FigureSkeleton, finger: (typeof FINGER_IDS)[number], side: HandSide): Vector3 {
  const world = tip(skeleton, finger, side);
  return skeleton.bones[side === 'l' ? 'hand_l' : 'hand_r'].worldToLocal(world);
}

function withHands(hand: HandPose | null, right: HandPose | null = hand): Pose {
  return withHand(withHand(emptyPose(), 'l', hand), 'r', right);
}

// ---------------------------------------------------------------------------
// Hände
// ---------------------------------------------------------------------------

describe('Hände der Standardfigur', () => {
  it('kennt zehn Vorlagen mit gültigen Werten', () => {
    expect(HAND_PRESETS.map((p) => p.id)).toEqual(['flat', 'relaxed', 'spread', 'fist', 'point', 'grip', 'pinch', 'thumb', 'victory', 'claw']);
    for (const preset of HAND_PRESETS) {
      expect(preset.label.length, preset.id).toBeGreaterThan(0);
      expect(preset.hand.base, preset.id).toHaveLength(5);
      expect(preset.hand.curl, preset.id).toHaveLength(5);
      for (const v of [...preset.hand.base, ...preset.hand.curl, preset.hand.spread]) {
        expect(v, preset.id).toBeGreaterThanOrEqual(0);
        expect(v, preset.id).toBeLessThanOrEqual(1);
      }
    }
    // Vorlagen sind Kopien: Ändern verändert die Vorlage nicht.
    const copy = handPreset('fist');
    copy.curl[1] = 0;
    expect(handPreset('fist').curl[1]).toBe(1);
    expect(isRestHand(handPreset('flat'))).toBe(true);
    expect(isRestHand(handPreset('unbekannt'))).toBe(true);
  });

  it('führt 30 Fingerknochen und 21 Handpunkte in der Reihenfolge von OpenPose', () => {
    expect(FINGER_BONE_IDS).toHaveLength(30);
    expect(FINGER_BONE_IDS.slice(0, 4)).toEqual(['thumb1_l', 'thumb2_l', 'thumb3_l', 'index1_l']);
    expect(FINGER_BONE_IDS[29]).toBe('pinky3_r');
    expect(HAND_POINT_COUNT).toBe(21);
    expect(HAND_POINTS).toHaveLength(21);
    expect(HAND_POINT_NAMES).toEqual([
      'wrist',
      'thumb_cmc',
      'thumb_mcp',
      'thumb_ip',
      'thumb_tip',
      'index_mcp',
      'index_pip',
      'index_dip',
      'index_tip',
      'middle_mcp',
      'middle_pip',
      'middle_dip',
      'middle_tip',
      'ring_mcp',
      'ring_pip',
      'ring_dip',
      'ring_tip',
      'pinky_mcp',
      'pinky_pip',
      'pinky_dip',
      'pinky_tip',
    ]);
    expect(OPENPOSE_HAND_POINT_NAMES).toBe(HAND_POINT_NAMES);
    expect(HAND_POINTS[0]).toEqual({ wrist: true });
    expect(HAND_POINTS[8]).toEqual({ finger: 'index', segment: 3, tip: true });
    expect(HAND_POINTS[17]).toEqual({ finger: 'pinky', segment: 1, tip: false });
  });

  it('lässt die Finger der flachen Hand gestreckt', () => {
    const isIdentity = (q: readonly number[]): boolean => Math.abs(q[0]) + Math.abs(q[1]) + Math.abs(q[2]) < 1e-12 && Math.abs(q[3] - 1) < 1e-12;
    for (const finger of FINGER_IDS) {
      const [, second, third] = fingerRotations(finger, undefined);
      expect(isIdentity(second), finger).toBe(true);
      expect(isIdentity(third), finger).toBe(true);
    }
    expect(isIdentity(fingerRotations('index', undefined)[0])).toBe(true);
    // Der Daumen liegt schon in Ruhe schräg neben dem Zeigefinger.
    expect(Math.abs(fingerRotations('thumb', undefined)[0][3])).toBeLessThan(0.95);
    const s = new FigureSkeleton();
    for (const finger of ['index', 'middle', 'ring', 'pinky'] as const) {
      const def = FINGER_DEFS[finger];
      const p = tipInHand(s, finger, 'l');
      expect(p.x, finger).toBeCloseTo(def.origin[0] + def.lengths[0] + def.lengths[1] + def.lengths[2], 9);
      expect(p.y, finger).toBeCloseTo(def.origin[1], 9);
      expect(p.z, finger).toBeCloseTo(def.origin[2], 9);
    }
  });

  it('rollt die Finger zur Faust in die Handfläche ein', () => {
    const s = new FigureSkeleton();
    s.applyPose(withHands(FIST));
    for (const finger of ['index', 'middle', 'ring', 'pinky'] as const) {
      const def = FINGER_DEFS[finger];
      const p = tipInHand(s, finger, 'l');
      // unter der Handfläche (−Y) und zurück zum Handteller: näher am Handgelenk als das Grundgelenk
      expect(p.y, finger).toBeLessThan(def.origin[1] - 0.008);
      expect(p.x, finger).toBeLessThan(def.origin[0]);
      // Knochenlängen bleiben erhalten
      s.rigRoot.updateMatrixWorld(true);
      const a = new Vector3().setFromMatrixPosition(s.fingerBones[fingerBoneId(finger, 1, 'l')].matrixWorld);
      const b = new Vector3().setFromMatrixPosition(s.fingerBones[fingerBoneId(finger, 2, 'l')].matrixWorld);
      expect(a.distanceTo(b), finger).toBeCloseTo(def.lengths[0], 9);
    }
    // Der Daumen schwenkt quer über die Handfläche vor die Finger, statt zur Seite abzustehen.
    const flat = tipInHand(new FigureSkeleton(), 'thumb', 'l').clone();
    const closed = tipInHand(s, 'thumb', 'l');
    expect(closed.z).toBeLessThan(flat.z - 0.05);
    expect(closed.x).toBeLessThan(flat.x);
  });

  it('führt beim Fassen Daumen und Zeigefinger zusammen', () => {
    const s = new FigureSkeleton();
    const abstand = (hand: HandPose | null): number => {
      s.applyPose(withHands(hand));
      return tipInHand(s, 'thumb', 'l').clone().distanceTo(tipInHand(s, 'index', 'l'));
    };
    expect(abstand(null)).toBeGreaterThan(0.07);
    // Die Fingerkuppen berühren sich: Abstand der Spitzen höchstens etwa eine Fingerdicke.
    expect(abstand(handPreset('pinch'))).toBeLessThan(0.02);
    // Die Greifhand bleibt offen genug für einen runden Gegenstand.
    const grip = abstand(handPreset('grip'));
    expect(grip).toBeGreaterThan(0.035);
    expect(grip).toBeLessThan(0.07);
    // Daumen hoch: Der Daumen steht deutlich von der Faust ab.
    expect(abstand(handPreset('thumb'))).toBeGreaterThan(0.07);
  });

  it('beugt nur den angesprochenen Finger', () => {
    const s = new FigureSkeleton();
    const flat = FINGER_IDS.map((finger) => tipInHand(s, finger, 'l').clone());
    s.applyPose(withHands(withFinger(undefined, 'middle', { base: 0.5, curl: 0.5 })));
    FINGER_IDS.forEach((finger, i) => {
      const moved = tipInHand(s, finger, 'l').distanceTo(flat[i]);
      if (finger === 'middle') expect(moved).toBeGreaterThan(0.03);
      else expect(moved, finger).toBeLessThan(1e-9);
    });
    // Werte außerhalb des Bereichs werden begrenzt
    expect(withFinger(undefined, 'ring', { base: 7, curl: -3 })).toEqual({ base: [0, 0, 0, 1, 0], curl: [0, 0, 0, 0, 0], spread: 0 });
  });

  it('spreizt die Finger auseinander', () => {
    const s = new FigureSkeleton();
    const closed = tipInHand(s, 'index', 'l').distanceTo(tipInHand(s, 'pinky', 'l'));
    s.applyPose(withHands(handPreset('spread')));
    const open = tipInHand(s, 'index', 'l').distanceTo(tipInHand(s, 'pinky', 'l'));
    expect(open).toBeGreaterThan(closed + 0.03);
    // Der Zeigefinger weicht zur Daumenseite (+Z der linken Hand), der kleine Finger zur anderen.
    expect(tipInHand(s, 'index', 'l').z).toBeGreaterThan(FINGER_DEFS.index.origin[2] + 0.01);
    expect(tipInHand(s, 'pinky', 'l').z).toBeLessThan(FINGER_DEFS.pinky.origin[2] - 0.01);
  });

  it('bildet die rechte Hand als Spiegelbild der linken', () => {
    const s = new FigureSkeleton();
    s.applyPose(withHands(PINCH));
    for (const finger of FINGER_IDS) {
      const l = tip(s, finger, 'l').clone();
      const r = tip(s, finger, 'r');
      expect(r.x, finger).toBeCloseTo(-l.x, 9);
      expect(r.y, finger).toBeCloseTo(l.y, 9);
      expect(r.z, finger).toBeCloseTo(l.z, 9);
    }
    // Jede Hand hat ihre eigene Haltung.
    s.applyPose(withHands(FIST, null));
    expect(tipInHand(s, 'index', 'l').y).toBeLessThan(-0.01);
    expect(tipInHand(s, 'index', 'r').y).toBeCloseTo(FINGER_DEFS.index.origin[1], 9);
  });

  it('lässt die Hand mit der Armlänge wachsen', () => {
    const normal = new FigureSkeleton();
    const long = new FigureSkeleton({ armLength: 1.3 });
    expect(long.metrics.handScale).toBeCloseTo(1.15, 9);
    const def = FINGER_DEFS.middle;
    const reach = def.origin[0] + def.lengths[0] + def.lengths[1] + def.lengths[2];
    expect(tipInHand(normal, 'middle', 'l').x).toBeCloseTo(reach, 9);
    expect(tipInHand(long, 'middle', 'l').x).toBeCloseTo(reach * 1.15, 9);
  });

  it('bereinigt ungültige Angaben', () => {
    expect(sanitizeHand(null)).toBeNull();
    expect(sanitizeHand('faust')).toBeNull();
    expect(sanitizeHand([1, 2])).toBeNull();
    expect(sanitizeHand({})).toEqual(emptyHand());
    expect(sanitizeHand({ base: [2, -1, 'x', NaN, 0.25, 9], curl: 0.5, spread: 3 })).toEqual({ base: [1, 0, 0, 0, 0.25], curl: [0, 0, 0, 0, 0], spread: 1 });
  });
});

// ---------------------------------------------------------------------------
// Gesicht
// ---------------------------------------------------------------------------

const MIRROR_PAIRS: [number, number][] = [
  ...Array.from({ length: 8 }, (_, i): [number, number] => [i, 16 - i]),
  ...Array.from({ length: 5 }, (_, i): [number, number] => [17 + i, 26 - i]),
  [31, 35],
  [32, 34],
  [36, 45],
  [37, 44],
  [38, 43],
  [39, 42],
  [40, 47],
  [41, 46],
  [48, 54],
  [49, 53],
  [50, 52],
  [55, 59],
  [56, 58],
  [60, 64],
  [61, 63],
  [65, 67],
  [68, 69],
];
const MIDLINE = [8, 27, 28, 29, 30, 33, 51, 57, 62, 66];

describe('Gesichtspunkte der Standardfigur', () => {
  it('liefert 70 Punkte, im neutralen Gesicht spiegelbildlich', () => {
    const points = faceLandmarks();
    expect(points).toHaveLength(FACE_POINT_COUNT);
    expect(FACE_POINT_COUNT).toBe(70);
    for (const p of points) expect(p.every(Number.isFinite)).toBe(true);
    for (const [a, b] of MIRROR_PAIRS) {
      expect(points[a][0], `${a}/${b}`).toBeCloseTo(-points[b][0], 9);
      expect(points[a][1], `${a}/${b}`).toBeCloseTo(points[b][1], 9);
      expect(points[a][2], `${a}/${b}`).toBeCloseTo(points[b][2], 9);
    }
    for (const i of MIDLINE) expect(points[i][0], String(i)).toBeCloseTo(0, 9);
    expect(faceLandmarks(neutralFace())).toEqual(points);
    expect(faceLandmarks(null)).toEqual(points);
  });

  it('zählt wie OpenPose: die rechte Gesichtshälfte der Figur zuerst', () => {
    const p = faceLandmarks();
    // X zeigt zur linken Körperseite – rechte Punkte haben negatives x.
    expect(p[0][0]).toBeLessThan(0);
    expect(p[16][0]).toBeGreaterThan(0);
    for (let i = 17; i <= 21; i++) expect(p[i][0]).toBeLessThan(0);
    for (let i = 22; i <= 26; i++) expect(p[i][0]).toBeGreaterThan(0);
    for (let i = 36; i <= 41; i++) expect(p[i][0]).toBeLessThan(0);
    for (let i = 42; i <= 47; i++) expect(p[i][0]).toBeGreaterThan(0);
    expect(p[48][0]).toBeLessThan(0);
    expect(p[54][0]).toBeGreaterThan(0);
    expect(p[68][0]).toBeLessThan(0);
    expect(p[69][0]).toBeGreaterThan(0);
    // Kinn unten, Brauen über den Augen, Nase dazwischen, Mund darunter.
    expect(p[8][1]).toBeCloseTo(HEAD_BOTTOM, 6);
    expect(p[19][1]).toBeGreaterThan(p[37][1]);
    expect(p[30][1]).toBeLessThan(p[39][1]);
    expect(p[51][1]).toBeLessThan(p[33][1]);
    expect(p[57][1]).toBeLessThan(p[51][1]);
    expect(p[8][1]).toBeLessThan(p[57][1]);
    // Außen- und Innenwinkel der Augen: 36 und 45 außen, 39 und 42 innen.
    expect(p[36][0]).toBeLessThan(p[39][0]);
    expect(p[42][0]).toBeLessThan(p[45][0]);
    // Jeder Linienzug nennt gültige Punkte; zusammen sind es die 68 Punkte ohne Pupillen.
    expect(FACE_CONTOURS.flatMap((c) => c.points).sort((a, b) => a - b)).toEqual(Array.from({ length: 68 }, (_, i) => i));
  });

  it('legt die Punkte auf die Oberfläche des Kopfs', () => {
    const points = faceLandmarks();
    points.forEach(([x, y, z], i) => {
      expect(y, String(i)).toBeGreaterThanOrEqual(HEAD_BOTTOM - 1e-9);
      expect(y, String(i)).toBeLessThan(HEAD_TOP);
      const ring = headRingAt(y);
      expect(Math.abs(x), String(i)).toBeLessThanOrEqual(ring.a + 1e-9);
      const surface = faceFrontZ(Math.max(-ring.a, Math.min(ring.a, x)), y);
      // knapp vor der Oberfläche, nie dahinter – Nasenrücken und Lippen stehen etwas weiter vor
      expect(z - surface, String(i)).toBeGreaterThan(-0.004);
      expect(z - surface, String(i)).toBeLessThan(0.02);
    });
  });

  it('öffnet den Mund über den Unterkiefer', () => {
    const closed = faceLandmarks();
    const open = faceLandmarks({ ...neutralFace(), mouthOpen: 1 });
    // Unterlippe und Kinn senken sich, die Oberlippe und die Ohrpunkte der Kontur nicht.
    expect(closed[57][1] - open[57][1]).toBeCloseTo(0.021, 6);
    expect(closed[66][1] - open[66][1]).toBeCloseTo(0.021, 6);
    expect(closed[8][1] - open[8][1]).toBeCloseTo(0.021, 6);
    for (const i of [51, 62, 0, 1, 15, 16, 30, 33]) expect(open[i], String(i)).toEqual(closed[i]);
    // Die Mundwinkel gehen halb mit.
    expect(closed[48][1] - open[48][1]).toBeCloseTo(0.0105, 6);
    // Die Öffnung zwischen den inneren Lippenpunkten wächst.
    expect(open[62][1] - open[66][1]).toBeGreaterThan(closed[62][1] - closed[66][1] + 0.02);
    // Halb geöffnet liegt dazwischen.
    const half = faceLandmarks({ ...neutralFace(), mouthOpen: 0.5 });
    expect(half[57][1]).toBeCloseTo((closed[57][1] + open[57][1]) / 2, 9);
  });

  it('bewegt Mundwinkel, Brauen, Lider und Pupillen einzeln', () => {
    const n = faceLandmarks();
    const smile = faceLandmarks({ ...neutralFace(), smile: 1 });
    expect(smile[48][1]).toBeGreaterThan(n[48][1] + 0.005);
    expect(smile[54][1]).toBeGreaterThan(n[54][1] + 0.005);
    expect(smile[54][0]).toBeGreaterThan(n[54][0] + 0.003);
    const frown = faceLandmarks({ ...neutralFace(), smile: -1 });
    expect(frown[48][1]).toBeLessThan(n[48][1] - 0.004);

    const pucker = faceLandmarks({ ...neutralFace(), pucker: 1 });
    expect(pucker[54][0] - pucker[48][0]).toBeLessThan((n[54][0] - n[48][0]) * 0.7);
    expect(pucker[51][2]).toBeGreaterThan(n[51][2] + 0.003);

    // linke Braue heben: nur die Punkte 22–26
    const browL = faceLandmarks({ ...neutralFace(), browL: 1 });
    for (let i = 22; i <= 26; i++) expect(browL[i][1], String(i)).toBeGreaterThan(n[i][1] + 0.004);
    for (let i = 17; i <= 21; i++) expect(browL[i], String(i)).toEqual(n[i]);
    const browDown = faceLandmarks({ ...neutralFace(), browR: -1 });
    for (let i = 18; i <= 21; i++) expect(browDown[i][1], String(i)).toBeLessThan(n[i][1]);
    // zusammengezogen: das innere Ende (21) rückt zur Mitte
    expect(browDown[21][0]).toBeGreaterThan(n[21][0]);

    // linkes Auge schließen: Oberlid (43, 44) sinkt auf das Unterlid (47, 46)
    const wink = faceLandmarks({ ...neutralFace(), eyeL: 1 });
    expect(n[43][1] - n[47][1]).toBeGreaterThan(0.008);
    expect(wink[43][1] - wink[47][1]).toBeLessThan(0.0015);
    expect(wink[44][1] - wink[46][1]).toBeLessThan(0.0015);
    for (let i = 36; i <= 41; i++) expect(wink[i], String(i)).toEqual(n[i]);

    // Blick: beide Pupillen wandern gemeinsam, sonst bewegt sich nichts
    const gaze = faceLandmarks({ ...neutralFace(), gazeX: 1, gazeY: -1 });
    for (const i of [68, 69]) {
      expect(gaze[i][0]).toBeGreaterThan(n[i][0] + 0.005);
      expect(gaze[i][1]).toBeLessThan(n[i][1] - 0.002);
    }
    expect(gaze.slice(0, 68)).toEqual(n.slice(0, 68));
    // Die Pupillen bleiben innerhalb der Augenwinkel.
    expect(gaze[69][0]).toBeLessThan(n[45][0]);
    expect(gaze[68][0]).toBeLessThan(n[39][0]);
  });

  it('bringt zehn Vorlagen mit Werten in den Reglerbereichen mit', () => {
    expect(FACE_PRESETS.map((p) => p.id)).toEqual(['neutral', 'smile', 'laugh', 'surprised', 'angry', 'sad', 'talk', 'ooh', 'closed', 'wink']);
    for (const preset of FACE_PRESETS) {
      const face = facePreset(preset.id);
      for (const key of FACE_KEYS) {
        expect(face[key], `${preset.id}.${key}`).toBeGreaterThanOrEqual(FACE_RANGE[key][0]);
        expect(face[key], `${preset.id}.${key}`).toBeLessThanOrEqual(FACE_RANGE[key][1]);
      }
      expect(isNeutralFace(face), preset.id).toBe(preset.id === 'neutral');
    }
    expect(facePreset('unbekannt')).toEqual(neutralFace());
  });

  it('bereinigt und spiegelt Ausdrücke', () => {
    expect(sanitizeFace(undefined)).toBeNull();
    expect(sanitizeFace([])).toBeNull();
    expect(sanitizeFace({ mouthOpen: 4, smile: -9, browL: 'hoch', gazeX: NaN, fremd: 1 })).toEqual({ ...neutralFace(), mouthOpen: 1, smile: -1 });
    const wink: FacePose = { ...neutralFace(), eyeL: 1, browR: 0.3, gazeX: 0.5, smile: 0.4 };
    expect(mirrorFace(wink)).toEqual({ ...neutralFace(), eyeR: 1, browL: 0.3, gazeX: -0.5, smile: 0.4 });
    expect(mirrorFace(mirrorFace(wink))).toEqual(wink);
    // Der gespiegelte Ausdruck ergibt das gespiegelte Punktbild.
    const a = faceLandmarks(wink);
    const b = faceLandmarks(mirrorFace(wink));
    for (const [i, j] of MIRROR_PAIRS) {
      expect(b[j][0], `${i}/${j}`).toBeCloseTo(-a[i][0], 9);
      expect(b[j][1], `${i}/${j}`).toBeCloseTo(a[i][1], 9);
    }
  });
});

// ---------------------------------------------------------------------------
// Pose
// ---------------------------------------------------------------------------

describe('Pose mit Händen und Gesicht', () => {
  const smile = facePreset('smile');

  it('speichert Hände in Ruhe und ein neutrales Gesicht nicht', () => {
    const pose = getPresetPose('tpose');
    expect('hands' in pose).toBe(false);
    expect('face' in pose).toBe(false);
    expect('hands' in withHand(pose, 'l', emptyHand())).toBe(false);
    expect('face' in withFace(pose, neutralFace())).toBe(false);
    const posed = withFace(withHand(pose, 'r', FIST), smile);
    expect(posed.hands).toEqual({ r: FIST });
    expect(posed.face).toEqual(smile);
    // Zurücksetzen entfernt die Angaben wieder.
    const reset = withFace(withHand(posed, 'r', null), null);
    expect('hands' in reset).toBe(false);
    expect('face' in reset).toBe(false);
    expect(posesEqual(reset, pose)).toBe(true);
    // Kopien sind unabhängig.
    const copy = clonePose(posed);
    copy.hands!.r!.curl[1] = 0.1;
    copy.face!.smile = -1;
    expect(posed.hands!.r!.curl[1]).toBe(1);
    expect(posed.face!.smile).toBe(smile.smile);
  });

  it('vergleicht Hände und Gesicht mit', () => {
    const a = withHand(emptyPose(), 'l', FIST);
    expect(posesEqual(a, emptyPose())).toBe(false);
    expect(posesEqual(a, withHand(emptyPose(), 'r', FIST))).toBe(false);
    expect(posesEqual(a, withHand(emptyPose(), 'l', handPreset('fist')))).toBe(true);
    expect(posesEqual(withFace(emptyPose(), smile), emptyPose())).toBe(false);
    // fehlende Angabe = Ruhe
    expect(posesEqual({ ...emptyPose(), hands: { l: emptyHand() }, face: neutralFace() }, emptyPose())).toBe(true);
  });

  it('spiegelt Hände und Gesicht mit der Pose', () => {
    const wink: FacePose = { ...neutralFace(), eyeL: 1, gazeX: 0.4 };
    const pose = withFace(withHand(withHand(getPresetPose('wave'), 'l', FIST), 'r', PINCH), wink);
    const mirrored = mirrorPose(pose);
    expect(getHand(mirrored, 'l')).toEqual(PINCH);
    expect(getHand(mirrored, 'r')).toEqual(FIST);
    expect(mirrored.face).toEqual({ ...neutralFace(), eyeR: 1, gazeX: -0.4 });
    expect(posesEqual(mirrorPose(mirrored), pose)).toBe(true);
    // geometrisch: die Fingerspitzen liegen spiegelbildlich
    const a = new FigureSkeleton();
    const b = new FigureSkeleton();
    a.applyPose(pose);
    b.applyPose(mirrored);
    for (const finger of FINGER_IDS) {
      const l = tip(a, finger, 'l').clone();
      const r = tip(b, finger, 'r');
      expect(r.x, finger).toBeCloseTo(-l.x, 6);
      expect(r.y, finger).toBeCloseTo(l.y, 6);
      expect(r.z, finger).toBeCloseTo(l.z, 6);
    }
  });

  it('überträgt eine Körperseite samt Hand und Gesichtshälfte auf die andere', () => {
    const pose = withFace(withHand(getPresetPose('wave'), 'l', FIST), { ...neutralFace(), eyeL: 1, browL: 0.5, browR: -0.5 });
    const fromLeft = symmetrizePose(pose, 'l');
    expect(getHand(fromLeft, 'r')).toEqual(FIST);
    expect(getHand(fromLeft, 'l')).toEqual(FIST);
    expect(fromLeft.face).toMatchObject({ eyeL: 1, eyeR: 1, browL: 0.5, browR: 0.5 });
    const fromRight = symmetrizePose(pose, 'r');
    expect(getHand(fromRight, 'l')).toEqual(getHand(pose, 'r'));
    expect(fromRight.face).toMatchObject({ eyeL: 0, eyeR: 0, browL: -0.5, browR: -0.5 });
  });

  it('überblendet Hände und Gesicht Wert für Wert', () => {
    const a = emptyPose();
    const b = withFace(withHand(emptyPose(), 'l', FIST), { ...neutralFace(), mouthOpen: 0.8, smile: -1 });
    const half = blendPose(a, b, 0.5);
    expect(half.hands!.l!.curl[1]).toBeCloseTo(0.5, 12);
    expect(half.hands!.l!.base[0]).toBeCloseTo(FIST.base[0] / 2, 12);
    expect(half.hands!.r).toBeUndefined();
    expect(half.face!.mouthOpen).toBeCloseTo(0.4, 12);
    expect(half.face!.smile).toBeCloseTo(-0.5, 12);
    expect(posesEqual(blendPose(a, b, 0), a)).toBe(true);
    expect(posesEqual(blendPose(a, b, 1), b)).toBe(true);
  });

  it('gibt jeder Grundpose eine Handhaltung mit, aber kein Gesicht', () => {
    const relaxed = handPreset('relaxed');
    for (const preset of POSE_PRESETS) expect('face' in getPresetPose(preset.id), preset.id).toBe(false);
    expect(getPresetPose('stand').hands).toEqual({ l: relaxed, r: relaxed });
    expect(getPresetPose('sit').hands).toEqual({ l: relaxed, r: relaxed });
    expect('hands' in getPresetPose('tpose')).toBe(false);
    expect('hands' in getPresetPose('apose')).toBe(false);
    expect(getPresetPose('fight').hands).toEqual({ l: FIST, r: FIST });
    expect(getPresetPose('point').hands).toEqual({ l: relaxed, r: handPreset('point') });
    const wave = getPresetPose('wave').hands!;
    expect(wave.l).toEqual(relaxed);
    expect(wave.r!.spread).toBeGreaterThan(0.3);
    expect(Math.max(...wave.r!.curl)).toBeLessThan(0.1);
    // Neue Figuren stehen mit lockeren Händen da; das Aufsetzen auf den Boden lässt sie unberührt.
    expect(makeFigure().pose.hands).toEqual({ l: relaxed, r: relaxed });
    expect(resolvePreset('point', { legLength: 1.2 }).hands).toEqual(getPresetPose('point').hands);
  });

  it('liest Hände und Gesicht aus dem Skelett unverändert zurück', () => {
    const pose = withFace(withHand(resolvePreset('sit'), 'r', PINCH), smile);
    const s = new FigureSkeleton();
    s.applyPose(pose);
    expect(posesEqual(s.readPose(), pose)).toBe(true);
    expect(s.facePose).toEqual(smile);
    const grounded = groundPoseFor(pose, { legLength: 1.3 });
    expect(grounded.hands).toEqual(pose.hands);
    expect(grounded.face).toEqual(smile);
    // Eine Pose ohne Angaben setzt beides zurück.
    s.applyPose(emptyPose());
    expect('hands' in s.readPose()).toBe(false);
    expect(s.facePose).toBeUndefined();
    expect(tipInHand(s, 'index', 'r').y).toBeCloseTo(FINGER_DEFS.index.origin[1], 9);
  });
});

// ---------------------------------------------------------------------------
// Animation und Projektdatei
// ---------------------------------------------------------------------------

const key = (time: number, value: Keyframe['value'], interp: Keyframe['interp'] = 'linear'): Keyframe => ({ id: `k${time}`, time, value, interp });

describe('Hände und Gesicht in Keyframes', () => {
  const open = getPresetPose('tpose');
  const closed = withFace(withHand(withHand(getPresetPose('tpose'), 'l', FIST), 'r', PINCH), { ...neutralFace(), mouthOpen: 1, smile: -0.6, gazeX: 1 });

  it('überblendet zwischen zwei Pose-Keyframes', () => {
    const half = sampleKeys([key(0, open), key(1, closed)], 0.5, 'pose') as Pose;
    expect(half.hands!.l!.curl[2]).toBeCloseTo(0.5, 9);
    expect(half.hands!.r!.base[1]).toBeCloseTo(PINCH.base[1] / 2, 9);
    expect(half.hands!.r!.spread).toBeCloseTo(PINCH.spread / 2, 9);
    expect(half.face).toMatchObject({ mouthOpen: 0.5, gazeX: 0.5 });
    expect(half.face!.smile).toBeCloseTo(-0.3, 9);
    // an den Keyframes selbst: genau deren Werte
    expect(posesEqual(sampleKeys([key(0, open), key(1, closed)], 1, 'pose') as Pose, closed)).toBe(true);
    expect(posesEqual(sampleKeys([key(0, open), key(1, closed)], 0, 'pose') as Pose, open)).toBe(true);
  });

  it('bleibt bei jeder Interpolationsart in den Reglerbereichen', () => {
    for (const interp of ['linear', 'smooth', 'spline', 'step'] as const) {
      const keys = [key(0, open, interp), key(1, closed, interp), key(2, open, interp), key(3, closed, interp)];
      for (let t = 0; t <= 3; t += 0.125) {
        const pose = sampleKeys(keys, t, 'pose') as Pose;
        for (const hand of [pose.hands?.l, pose.hands?.r]) {
          for (const v of hand ? [...hand.base, ...hand.curl, hand.spread] : []) {
            expect(v, `${interp} ${t}`).toBeGreaterThanOrEqual(0);
            expect(v, `${interp} ${t}`).toBeLessThanOrEqual(1);
          }
        }
        for (const k of FACE_KEYS) {
          const v = pose.face?.[k] ?? 0;
          expect(v, `${interp} ${t} ${k}`).toBeGreaterThanOrEqual(FACE_RANGE[k][0]);
          expect(v, `${interp} ${t} ${k}`).toBeLessThanOrEqual(FACE_RANGE[k][1]);
        }
      }
    }
  });

  it('lässt Posen ohne Hand- und Gesichtsangaben, wie sie waren', () => {
    const a = getPresetPose('tpose');
    const b = withHand(getPresetPose('run'), 'l', null);
    const plain = withHand(b, 'r', null);
    for (const interp of ['linear', 'smooth', 'spline'] as const) {
      const pose = sampleKeys([key(0, a, interp), key(1, plain, interp), key(2, a)], 0.4, 'pose') as Pose;
      expect('hands' in pose, interp).toBe(false);
      expect('face' in pose, interp).toBe(false);
    }
    const copy = cloneValue(closed, 'pose') as Pose;
    expect(copy).toEqual(closed);
    expect(copy.hands!.l).not.toBe(closed.hands!.l);
  });
});

describe('Hände und Gesicht in der Projektdatei', () => {
  it('übersteht Speichern und Laden unverändert', () => {
    const doc = createEmptyProject();
    const figure = makeFigure('Figur');
    figure.pose = withFace(withHand(figure.pose, 'l', PINCH), facePreset('laugh'));
    insertNode(doc, figure);
    const text = serializeProject(doc);
    const { doc: loaded, warnings } = parseProject(text);
    expect(warnings).toEqual([]);
    const pose = (loaded.nodes[figure.id] as FigureNode).pose;
    expect(pose.hands).toEqual({ l: PINCH, r: handPreset('relaxed') });
    expect(pose.face).toEqual(facePreset('laugh'));
    // Ein zweites Speichern und Laden ändert nichts mehr.
    const again = serializeProject(loaded);
    expect(serializeProject(parseProject(again).doc)).toBe(again);
  });

  it('liest Projekte ohne diese Angaben wie bisher und bereinigt fehlerhafte', () => {
    const doc = createEmptyProject();
    const figure = makeFigure('Figur', 'tpose');
    insertNode(doc, figure);
    const raw = JSON.parse(serializeProject(doc));
    expect('hands' in raw.nodes[figure.id].pose).toBe(false);
    // älteres Projekt: keine Schalter für Hände und Gesicht in den Exporteinstellungen
    delete raw.exportSettings.pose.hands;
    delete raw.exportSettings.pose.face;
    delete raw.exportSettings.pose.pupils;
    const old = parseProject(raw).doc;
    expect('hands' in (old.nodes[figure.id] as FigureNode).pose).toBe(false);
    expect(old.exportSettings.pose).toMatchObject({ hands: true, face: true, pupils: true });
    expect(defaultExportSettings().pose).toMatchObject({ hands: true, face: true, pupils: true });

    raw.nodes[figure.id].pose.hands = { l: { base: [5, 0, 0, 0, 0], curl: 'x', spread: -2 }, r: 'faust', m: { base: [1, 1, 1, 1, 1] } };
    raw.nodes[figure.id].pose.face = { mouthOpen: 3, augen: 1 };
    const fixed = (parseProject(raw).doc.nodes[figure.id] as FigureNode).pose;
    expect(fixed.hands).toEqual({ l: { base: [1, 0, 0, 0, 0], curl: [0, 0, 0, 0, 0], spread: 0 } });
    expect(fixed.face).toEqual({ ...neutralFace(), mouthOpen: 1 });
  });
});

// ---------------------------------------------------------------------------
// Pose-Zeichnung und JSON
// ---------------------------------------------------------------------------

const projection: PoseProjection = {
  near: 0.1,
  width: 200,
  height: 200,
  project: (p: ViewPoint) => (p.z > -0.1 ? null : { x: 100 + (p.x / -p.z) * 100, y: 100 - (p.y / -p.z) * 100 }),
};

const point = (x: number, y: number, state: KeypointState = 'visible'): PoseKeypoint => ({ x, y, depth: 3, state });

function body(): DrawPerson {
  const view: ViewPoint[] = [];
  const keypoints: PoseKeypoint[] = [];
  for (let i = 0; i < OPENPOSE_KEYPOINT_COUNT; i++) {
    const v = { x: ((i % 6) - 2.5) * 0.3, y: (Math.floor(i / 6) - 1) * 0.5, z: -3 };
    view.push(v);
    const p = projection.project(v)!;
    keypoints.push(point(p.x, p.y));
  }
  return { keypoints, view };
}

const hand = (x0: number, states: Partial<Record<number, KeypointState>> = {}): PoseKeypoint[] =>
  Array.from({ length: 21 }, (_, i) => point(x0 + i * 2, 50 + (i % 4) * 3, states[i] ?? 'visible'));
const facePoints = (count = 70): PoseKeypoint[] => Array.from({ length: count }, (_, i) => point(60 + (i % 10) * 4, 120 + Math.floor(i / 10) * 4));

type Call = { op: 'rect' | 'ellipse' | 'arc' | 'line'; args: number[]; color: string; width?: number; cap?: string };

function recorder() {
  const calls: Call[] = [];
  let path: number[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    save() {},
    restore() {},
    beginPath() {
      path = [];
    },
    fill() {},
    moveTo(x: number, y: number) {
      path.push(x, y);
    },
    lineTo(x: number, y: number) {
      path.push(x, y);
    },
    stroke() {
      calls.push({ op: 'line', args: path, color: this.strokeStyle, width: this.lineWidth, cap: this.lineCap });
    },
    fillRect(...args: number[]) {
      calls.push({ op: 'rect', args, color: this.fillStyle });
    },
    ellipse(...args: number[]) {
      calls.push({ op: 'ellipse', args, color: this.fillStyle });
    },
    arc(...args: number[]) {
      calls.push({ op: 'arc', args, color: this.fillStyle });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('Pose-Bild mit Händen und Gesicht', () => {
  it('verbindet die Handpunkte wie OpenPose: vom Handgelenk in jeden Finger', () => {
    expect(OPENPOSE_HAND_EDGES).toHaveLength(20);
    expect(OPENPOSE_HAND_EDGES.slice(0, 5)).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [0, 5],
    ]);
    expect(OPENPOSE_HAND_EDGES[19]).toEqual([19, 20]);
    // Jeder Finger ist eine Kette aus vier Verbindungen, die am Handgelenk beginnt.
    for (let finger = 0; finger < 5; finger++) {
      const chain = OPENPOSE_HAND_EDGES.slice(finger * 4, finger * 4 + 4);
      expect(chain[0][0]).toBe(0);
      for (let i = 1; i < 4; i++) expect(chain[i][0]).toBe(chain[i - 1][1]);
      expect(chain[3][1]).toBe(finger * 4 + 4);
    }
    expect(new Set(OPENPOSE_HAND_EDGES.flat()).size).toBe(21);
  });

  it('färbt die Handverbindungen entlang des Farbkreises', () => {
    expect(handEdgeColor(0)).toEqual([255, 0, 0]);
    expect(handEdgeColor(10)).toEqual([0, 255, 255]);
    expect(handEdgeColor(5)).toEqual([128, 255, 0]);
    expect(handEdgeColor(15)).toEqual([128, 0, 255]);
    const colors = OPENPOSE_HAND_EDGES.map((_, i) => handEdgeColor(i));
    expect(new Set(colors.map((c) => c.join(','))).size).toBe(20);
    for (const c of colors) {
      // volle Sättigung und Helligkeit
      expect(Math.max(...c)).toBe(255);
      expect(Math.min(...c)).toBe(0);
    }
    // Daumen rot bis orange, kleiner Finger violett bis magenta
    for (let i = 0; i < 4; i++) expect(colors[i][0]).toBe(255);
    for (let i = 16; i < 20; i++) expect(colors[i][1]).toBe(0);
  });

  it('zeichnet erst die Körper, dann je Person Hände und Gesicht', () => {
    const { ctx, calls } = recorder();
    const person: DrawPerson = { ...body(), handLeft: hand(20), handRight: hand(120), face: facePoints() };
    drawPose(ctx, [person, body()], projection);
    const stick = stickHalfWidth(200, 200);
    const ops = calls.map((c) => c.op);
    expect(ops.filter((o) => o === 'ellipse')).toHaveLength(17 * 2);
    expect(ops.filter((o) => o === 'line')).toHaveLength(20 * 2);
    expect(ops.filter((o) => o === 'arc')).toHaveLength(18 * 2 + 21 * 2 + 70);
    // Reihenfolge: alle Körperverbindungen, alle Körperpunkte, linke Hand, rechte Hand, Gesicht
    const firstLine = ops.indexOf('line');
    expect(ops.lastIndexOf('ellipse')).toBeLessThan(firstLine);
    expect(ops.slice(0, firstLine).filter((o) => o === 'arc')).toHaveLength(36);
    const tail = calls.slice(firstLine);
    expect(tail.slice(0, 20).every((c) => c.op === 'line')).toBe(true);
    expect(tail.slice(20, 41).every((c) => c.op === 'arc' && c.color === 'rgb(0,0,255)')).toBe(true);
    expect(tail.slice(41, 61).every((c) => c.op === 'line')).toBe(true);
    expect(tail.slice(61, 82).every((c) => c.op === 'arc' && c.color === 'rgb(0,0,255)')).toBe(true);
    expect(tail.slice(82).every((c) => c.op === 'arc' && c.color === 'rgb(255,255,255)')).toBe(true);
    expect(tail.slice(82)).toHaveLength(70);
    // Größen im Verhältnis zur Linienstärke des Körpers
    expect(tail[0]).toMatchObject({ width: Math.max(1, stick / 2), cap: 'round', color: 'rgb(255,0,0)' });
    expect(tail[0].args).toEqual([20, 50, 22, 53]);
    expect(tail[19].color).toBe(`rgb(${handEdgeColor(19).join(',')})`);
    expect(tail[20].args.slice(0, 3)).toEqual([20, 50, stick]);
    expect(tail[82].args[2]).toBe(stick * 0.75);
    // Handpunkt 0 der rechten Hand liegt über allem, was vorher dort gezeichnet wurde.
    expect(tail[61].args.slice(0, 2)).toEqual([120, 50]);
  });

  it('skaliert Hand und Gesicht mit Bildgröße und Linienstärke', () => {
    const big: PoseProjection = { ...projection, width: 1024, height: 2048 };
    const { ctx, calls } = recorder();
    drawPose(ctx, [{ ...body(), handLeft: hand(20), face: facePoints(68) }], big, { lineScale: 1.5 });
    const stick = stickHalfWidth(1024, 2048, 1.5);
    expect(stick).toBe(12);
    expect(calls.find((c) => c.op === 'line')!.width).toBe(6);
    const arcs = calls.filter((c) => c.op === 'arc');
    expect(arcs).toHaveLength(18 + 21 + 68);
    expect(arcs[18].args[2]).toBe(12);
    expect(arcs[39].args[2]).toBe(9);
    // sehr kleine Bilder: die Handlinie bleibt mindestens 1 px breit
    const small = recorder();
    drawPose(small.ctx, [{ ...body(), handLeft: hand(20) }], { ...projection, width: 64, height: 64 });
    expect(small.calls.find((c) => c.op === 'line')!.width).toBe(1);
  });

  it('lässt verdeckte Handpunkte samt ihren Verbindungen weg', () => {
    const { ctx, calls } = recorder();
    // Punkt 6 (Zeigefinger, zweites Gelenk) hängt an den Verbindungen 5–6 und 6–7.
    drawPose(ctx, [{ ...body(), handLeft: hand(20, { 6: 'occluded', 12: 'missing', 20: 'behind' }) }], projection);
    expect(calls.filter((c) => c.op === 'line')).toHaveLength(20 - 2 - 1 - 1);
    expect(calls.filter((c) => c.op === 'arc')).toHaveLength(18 + 21 - 3);
  });

  it('führt Handverbindungen bis zum Bildrand, zeichnet aber keine Punkte außerhalb', () => {
    const outside = recorder();
    drawPose(outside.ctx, [{ ...body(), handRight: hand(20, { 4: 'outside' }) }], projection);
    expect(outside.calls.filter((c) => c.op === 'line')).toHaveLength(20);
    expect(outside.calls.filter((c) => c.op === 'arc')).toHaveLength(18 + 20);
    const strict = recorder();
    drawPose(strict.ctx, [{ ...body(), handRight: hand(20, { 4: 'outside' }) }], projection, { drawToOutside: false });
    expect(strict.calls.filter((c) => c.op === 'line')).toHaveLength(19);
  });

  it('schreibt Hand- und Gesichtspunkte in das OpenPose-JSON', () => {
    const base = body();
    const person = { id: 'fig_a', name: 'A', keypoints: base.keypoints, handLeft: hand(20, { 3: 'occluded' }), handRight: hand(120.12345), face: facePoints() };
    const json = toOpenPoseJson([person, { id: 'fig_b', name: 'B', keypoints: base.keypoints }], 200, 200, 3, 0.125);
    const [a, b] = json.people;
    expect(a.pose_keypoints_2d).toHaveLength(54);
    expect(a.hand_left_keypoints_2d).toHaveLength(63);
    expect(a.hand_right_keypoints_2d).toHaveLength(63);
    expect(a.face_keypoints_2d).toHaveLength(210);
    expect(a.hand_left_keypoints_2d.slice(0, 3)).toEqual([20, 50, 1]);
    expect(a.hand_left_keypoints_2d.slice(9, 12)).toEqual([0, 0, 0]);
    expect(a.hand_right_keypoints_2d.slice(0, 3)).toEqual([120.123, 50, 1]);
    expect(a.face_keypoints_2d.slice(207)).toEqual([96, 144, 1]);
    // Eine Person ohne Hände und Gesicht (etwa ein Modell ohne Fingerknochen): leere Listen
    expect(b.hand_left_keypoints_2d).toEqual([]);
    expect(b.hand_right_keypoints_2d).toEqual([]);
    expect(b.face_keypoints_2d).toEqual([]);
    // Zusatzblock: Aufbau und alle Punkte samt Zustand
    expect(json.previs).toMatchObject({ topology: 'BODY_18', hands: 'HAND_21', face: 'FACE_70', frame: 3, time: 0.125 });
    const extra = json.previs.people[0];
    expect(extra.handLeft).toHaveLength(21);
    expect(extra.handLeft![3]).toEqual({ name: 'thumb_ip', x: 26, y: 59, depth: 3, state: 'occluded' });
    expect(extra.handRight![20].name).toBe('pinky_tip');
    expect(extra.face).toHaveLength(70);
    expect(extra.face![0]).toEqual({ x: 60, y: 120, depth: 3, state: 'visible' });
    expect('handLeft' in json.previs.people[1]).toBe(false);
    expect('face' in json.previs.people[1]).toBe(false);
  });

  it('nennt im JSON, welche Teile der Export enthält', () => {
    const base = body();
    const plain = [{ id: 'a', name: 'A', keypoints: base.keypoints }];
    // ohne Angabe: was die Personen mitbringen
    expect(toOpenPoseJson(plain, 10, 10, 0, 0).previs).toMatchObject({ hands: null, face: null });
    expect(toOpenPoseJson([{ ...plain[0], face: facePoints(68) }], 10, 10, 0, 0).previs).toMatchObject({ hands: null, face: 'FACE_68' });
    expect(toOpenPoseJson([{ ...plain[0], face: facePoints(68) }], 10, 10, 0, 0).people[0].face_keypoints_2d).toHaveLength(204);
    // mit Angabe: die Einstellung des Exports, auch wenn im Bild gerade keine Figur steht
    expect(toOpenPoseJson([], 10, 10, 0, 0, { hands: true, face: true, pupils: false }).previs).toMatchObject({ hands: 'HAND_21', face: 'FACE_68' });
    expect(toOpenPoseJson(plain, 10, 10, 0, 0, { hands: false, face: true, pupils: true }).previs).toMatchObject({ hands: null, face: 'FACE_70' });
    expect(toOpenPoseJson(plain, 10, 10, 0, 0, { hands: true, face: false, pupils: true }).previs).toMatchObject({ hands: 'HAND_21', face: null });
  });
});

describe('Verdeckung von Hand- und Gesichtspunkten', () => {
  const camera = new PerspectiveCamera(40, 1, 0.1, 100);
  camera.position.set(0, 0, 5);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const cameraProjection = createProjection(camera, 400, 400);
  const spread = (count: number, y: number): Vector3[] => Array.from({ length: count }, (_, i) => new Vector3(-0.5 + i / count, y, 0));
  const subject: PoseSubject = {
    id: 'fig',
    name: 'Figur',
    source: 'mannequin',
    faceEstimated: false,
    world: spread(18, 0.5),
    tolerance: new Array(18).fill(0.05),
    handLeft: { world: spread(21, 0), tolerance: new Array(21).fill(0.02) },
    handRight: { world: [...spread(20, -0.3), null], tolerance: new Array(21).fill(0.02) },
    face: { world: spread(70, -0.6), tolerance: new Array(70).fill(0.03) },
  };
  /** Eine Fläche 1 m vor allen Punkten: Was geprüft wird, gilt als verdeckt. */
  const wall = () => 4;
  const states = (points: PoseKeypoint[] | undefined) => [...new Set(points!.map((p) => p.state))];

  it('prüft ohne Regel nichts', () => {
    const { people, draw } = projectSubjects([subject], cameraProjection, 'none', wall);
    expect(states(people[0].keypoints)).toEqual(['visible']);
    expect(states(people[0].handLeft)).toEqual(['visible']);
    expect(states(people[0].face)).toEqual(['visible']);
    expect(people[0].handRight![20].state).toBe('missing');
    expect(draw[0].handLeft).toBe(people[0].handLeft);
    expect(people[0].handLeft).toHaveLength(21);
    expect(people[0].face).toHaveLength(70);
  });

  it('prüft mit der Regel „Gesicht“ die Kopfpunkte und die Gesichtspunkte, nicht die Hände', () => {
    const { people } = projectSubjects([subject], cameraProjection, 'face', wall);
    people[0].keypoints.forEach((k, i) => expect(k.state, String(i)).toBe(OPENPOSE_FACE_INDICES.includes(i) ? 'occluded' : 'visible'));
    expect(states(people[0].face)).toEqual(['occluded']);
    expect(states(people[0].handLeft)).toEqual(['visible']);
    expect(states(people[0].handRight!.slice(0, 20))).toEqual(['visible']);
  });

  it('prüft mit der Regel „alle“ auch die Hände', () => {
    const { people } = projectSubjects([subject], cameraProjection, 'all', wall);
    expect(states(people[0].keypoints)).toEqual(['occluded']);
    expect(states(people[0].handLeft)).toEqual(['occluded']);
    expect(states(people[0].face)).toEqual(['occluded']);
    // Die Toleranz zählt je Punkt: eine Fläche knapp davor verdeckt nicht.
    const near = projectSubjects([subject], cameraProjection, 'all', () => 5 - 0.015);
    expect(states(near.people[0].handLeft)).toEqual(['visible']);
    expect(states(near.people[0].face)).toEqual(['visible']);
    const closer = projectSubjects([subject], cameraProjection, 'all', () => 5 - 0.03);
    expect(states(closer.people[0].handLeft)).toEqual(['occluded']);
    expect(states(closer.people[0].face)).toEqual(['visible']);
  });

  it('blendet ein abgewandtes Gesicht ganz aus, auch wenn Randpunkte frei liegen', () => {
    const facing = (forward: Vector3): PoseSubject => ({ ...subject, face: { ...subject.face!, facing: { origin: new Vector3(0, -0.6, 0), forward: forward.clone().normalize() } } });
    const open = () => 100; // nichts davor: der Tiefentest allein ließe jeden Punkt durch
    // zur Kamera gewandt (+Z) und im Profil (+X): sichtbar
    expect(states(projectSubjects([facing(new Vector3(0, 0, 1))], cameraProjection, 'face', open).people[0].face)).toEqual(['visible']);
    expect(states(projectSubjects([facing(new Vector3(1, 0, 0))], cameraProjection, 'face', open).people[0].face)).toEqual(['visible']);
    // knapp vor und knapp hinter der Grenze (Skalarprodukt −0,2 ≈ 101,5°)
    const atAngle = (deg: number) => new Vector3(Math.sin((deg * Math.PI) / 180), 0, Math.cos((deg * Math.PI) / 180));
    expect(states(projectSubjects([facing(atAngle(96))], cameraProjection, 'face', open).people[0].face)).toEqual(['visible']);
    expect(states(projectSubjects([facing(atAngle(108))], cameraProjection, 'face', open).people[0].face)).toEqual(['occluded']);
    // von hinten: bei „Gesicht“ und „alle“ verdeckt, ohne Regel weiterhin gezeichnet
    const away = facing(new Vector3(0, 0, -1));
    expect(states(projectSubjects([away], cameraProjection, 'face', open).people[0].face)).toEqual(['occluded']);
    expect(states(projectSubjects([away], cameraProjection, 'all', open).people[0].face)).toEqual(['occluded']);
    expect(states(projectSubjects([away], cameraProjection, 'none', open).people[0].face)).toEqual(['visible']);
    // Körper und Hände berührt das nicht
    const result = projectSubjects([away], cameraProjection, 'all', open).people[0];
    expect(states(result.keypoints)).toEqual(['visible']);
    expect(states(result.handLeft)).toEqual(['visible']);
    expect(FACE_AWAY_DOT).toBeCloseTo(-0.2, 9);
  });

  it('richtet die Blickrichtung des Gesichts der Standardfigur nach dem Kopf aus', () => {
    const figure = makeFigure('Figur');
    const skeleton = new FigureSkeleton();
    skeleton.applyPose(figure.pose);
    skeleton.rigRoot.updateMatrixWorld(true);
    const head = skeleton.bones.head;
    const forward = new Vector3(0, 0, 1).transformDirection(head.matrixWorld);
    // Im entspannten Stand blickt die Figur nach vorn (+Z).
    expect(forward.z).toBeGreaterThan(0.95);
  });

  it('lässt Personen ohne Hände und Gesicht ohne diese Teile', () => {
    const plain: PoseSubject = { ...subject, handLeft: undefined, handRight: undefined, face: undefined };
    const { people, draw } = projectSubjects([plain], cameraProjection, 'all', null);
    expect('handLeft' in people[0]).toBe(false);
    expect('face' in people[0]).toBe(false);
    expect('handRight' in draw[0]).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Fingerknochen importierter Skelette
// ---------------------------------------------------------------------------

const BODY = ['Hips', 'Spine', 'Head', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot'];

describe('Fingerknochen importierter Skelette', () => {
  it('führt die Fingerglieder als optionale Gelenke', () => {
    expect(FINGER_SLOTS).toHaveLength(30);
    expect(HUMANOID_SLOTS).toHaveLength(21 + 30);
    expect(HUMANOID_SLOTS.slice(0, 21)).not.toContain('thumb1_l');
    expect(HUMANOID_SLOT_LABELS.index2_l).toBe('Zeigefinger links 2');
    expect(HUMANOID_SLOT_LABELS.pinky3_r).toBe('Kleiner Finger rechts 3');
    expect(HUMANOID_SLOT_LABELS.hand_l).toBe('Hand links');
    expect(parseFingerSlot('thumb1_r')).toEqual({ finger: 'thumb', segment: 1, side: 'r' });
    expect(parseFingerSlot('hand_l')).toBeNull();
    expect(parseFingerSlot('nose4_l')).toBeNull();
  });

  it('erkennt die Finger eines Mixamo-Skeletts und lässt die Endglieder aus', () => {
    const names = BODY.map((b) => `mixamorig:${b}`);
    for (const side of ['Left', 'Right']) {
      for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
        for (let i = 1; i <= 4; i++) names.push(`mixamorig:${side}Hand${finger}${i}`);
      }
    }
    const { rigClass, humanoidMap, missing } = classifyRig(names);
    expect(rigClass).toBe('humanoid');
    expect(missing).toEqual([]);
    for (const slot of FINGER_SLOTS) {
      const part = parseFingerSlot(slot)!;
      const finger = part.finger[0].toUpperCase() + part.finger.slice(1);
      expect(humanoidMap[slot], slot).toBe(`mixamorig:${part.side === 'l' ? 'Left' : 'Right'}Hand${finger}${part.segment}`);
    }
    expect(Object.values(humanoidMap)).not.toContain('mixamorig:LeftHandIndex4');
  });

  it('erkennt die Benennungen von Unity, VRM, Rigify und Unreal', () => {
    const unity = classifyRig([...BODY, 'LeftThumbProximal', 'LeftThumbIntermediate', 'LeftThumbDistal', 'LeftIndexProximal', 'LeftIndexIntermediate', 'LeftIndexDistal', 'RightLittleProximal', 'RightLittleIntermediate', 'RightLittleDistal']).humanoidMap;
    expect(unity).toMatchObject({ thumb1_l: 'LeftThumbProximal', thumb3_l: 'LeftThumbDistal', index2_l: 'LeftIndexIntermediate', pinky1_r: 'RightLittleProximal', pinky3_r: 'RightLittleDistal' });
    expect(unity.middle1_l).toBeUndefined();

    // VRM 1.0: der Daumen beginnt mit dem Mittelhandknochen
    const vrm = classifyRig([...BODY, 'leftThumbMetacarpal', 'leftThumbProximal', 'leftThumbDistal']).humanoidMap;
    expect(vrm).toMatchObject({ thumb1_l: 'leftThumbMetacarpal', thumb2_l: 'leftThumbProximal', thumb3_l: 'leftThumbDistal' });

    // Rigify: Steuer- und Hilfsknochen tragen dieselben Namen mit Präfix – der erste Treffer zählt.
    const rigify = classifyRig([...BODY, 'DEF-f_index.01.L', 'DEF-f_index.02.L', 'DEF-f_index.03.L', 'ORG-f_index.01.L', 'ORG-f_index.02.L', 'DEF-thumb.01.R', 'DEF-thumb.02.R', 'DEF-thumb.03.R', 'DEF-f_pinky.01.R']).humanoidMap;
    expect(rigify).toMatchObject({ index1_l: 'DEF-f_index.01.L', index2_l: 'DEF-f_index.02.L', index3_l: 'DEF-f_index.03.L', thumb1_r: 'DEF-thumb.01.R', thumb3_r: 'DEF-thumb.03.R', pinky1_r: 'DEF-f_pinky.01.R' });
    expect(rigify.pinky2_r).toBeUndefined();

    // Unreal: Mittelhandknochen der Finger liegen im Handteller und zählen nicht als Fingerglied.
    const unreal = classifyRig([...BODY, 'index_metacarpal_l', 'index_01_l', 'index_02_l', 'index_03_l', 'thumb_01_l', 'thumb_02_l', 'thumb_03_l', 'middle_01_r', 'middle_02_r', 'middle_03_r', 'ring_01_r']).humanoidMap;
    expect(unreal).toMatchObject({ index1_l: 'index_01_l', index3_l: 'index_03_l', thumb1_l: 'thumb_01_l', middle2_r: 'middle_02_r', ring1_r: 'ring_01_r' });
    expect(Object.values(unreal)).not.toContain('index_metacarpal_l');
  });

  it('verwechselt keine Körperknochen mit Fingern', () => {
    const { humanoidMap } = classifyRig([...BODY, 'LeftHandEnd', 'Ring', 'Index', 'LeftToeBase', 'MiddleSpine1', 'LeftFinger0']);
    for (const slot of FINGER_SLOTS) expect(humanoidMap[slot], slot).toBeUndefined();
    expect(humanoidMap.hand_l).toBe('LeftHand');
  });

  it('prüft eine Zuordnung von Hand: Finger sind nie Pflicht, doppelte Vergabe fällt auf', () => {
    const names = [...BODY, 'LeftHandIndex1', 'LeftHandIndex2', 'LeftHandIndex3'];
    const map = { ...classifyRig(BODY).humanoidMap };
    expect(checkHumanoidMap(names, map)).toMatchObject({ rigClass: 'humanoid', missing: [] });
    const withFingers = checkHumanoidMap(names, { ...map, index1_l: 'LeftHandIndex1', index2_l: 'LeftHandIndex2', index3_l: 'gibtEsNicht' });
    expect(withFingers.rigClass).toBe('humanoid');
    expect(withFingers.humanoidMap).toMatchObject({ index1_l: 'LeftHandIndex1', index2_l: 'LeftHandIndex2' });
    expect('index3_l' in withFingers.humanoidMap).toBe(false);
    const twice = checkHumanoidMap(names, { ...map, index1_l: 'LeftHandIndex1', index2_l: 'LeftHandIndex1' });
    expect(twice.rigClass).toBe('unmapped');
    expect(twice.duplicates).toEqual({ LeftHandIndex1: ['index1_l', 'index2_l'] });
  });
});
