import { Matrix4, Object3D, Vector3, type Camera, type OrthographicCamera, type PerspectiveCamera } from 'three';
import type { HumanoidSlot, JointId, PoseOcclusionRule, ProjectDoc } from '../core/types';
import { isEffectivelyVisible, orderedNodeIds } from '../core/document';
import { HEAD_LANDMARKS } from '../core/figure/rig';
import { FigureSkeleton } from '../core/figure/skeleton';
import { AssetObject, FigureObject } from '../engine/nodes';
import type { SceneSync } from '../engine/sceneSync';
import {
  OPENPOSE_FACE_INDICES,
  OPENPOSE_KEYPOINT_COUNT,
  classifyInFrame,
  type DrawPerson,
  type PoseKeypoint,
  type PosePerson,
  type PoseProjection,
  type ViewPoint,
} from './openpose';

/**
 * Ermittelt die 2D-Pose (OpenPose BODY_18) aus den 3D-Gelenken der Figuren und der
 * Ausgabekamera.
 *
 * Herkunft der 18 Punkte bei der Standardfigur:
 *   Schultern, Ellbogen, Handgelenke, Hüften, Knie, Fußgelenke = Gelenkzentren des Rigs;
 *   Hals = Mitte zwischen beiden Schultergelenken (Definition von OpenPose);
 *   Nase, Augen, Ohren = feste Messpunkte auf dem Kopf, die jede Kopfdrehung mitmachen.
 *
 * Importierte Modelle mit erkanntem Humanoid-Skelett liefern dieselben Körperpunkte aus
 * ihren Knochen. Nase, Augen und Ohren besitzen sie in der Regel nicht; sie werden aus
 * Kopfknochen und Körpermaßen geschätzt (`faceEstimated`).
 */

export interface PoseSubject {
  id: string;
  name: string;
  source: 'mannequin' | 'asset';
  /** true, wenn die Kopfpunkte geschätzt statt gemessen sind. */
  faceEstimated: boolean;
  /** Weltpositionen der 18 Keypoints; null = Punkt existiert nicht. */
  world: (Vector3 | null)[];
  /** Zulässiger Abstand hinter der sichtbaren Oberfläche je Keypoint (Meter), siehe Verdeckungsregel. */
  tolerance: number[];
}

/** Keypoint-Index → Gelenk der Standardfigur (Körperpunkte). */
const MANNEQUIN_JOINTS: (JointId | null)[] = [
  null, // 0 Nase
  null, // 1 Hals (berechnet)
  'upperarm_r',
  'forearm_r',
  'hand_r',
  'upperarm_l',
  'forearm_l',
  'hand_l',
  'thigh_r',
  'shin_r',
  'foot_r',
  'thigh_l',
  'shin_l',
  'foot_l',
  null,
  null,
  null,
  null,
];

/** Keypoint-Index → Humanoid-Gelenk eines importierten Rigs. */
const ASSET_SLOTS: (HumanoidSlot | null)[] = [
  null,
  null,
  'upperarm_r',
  'forearm_r',
  'hand_r',
  'upperarm_l',
  'forearm_l',
  'hand_l',
  'thigh_r',
  'shin_r',
  'foot_r',
  'thigh_l',
  'shin_l',
  'foot_l',
  null,
  null,
  null,
  null,
];

/** Keypoint-Index → Messpunkt am Kopf. */
const FACE_LANDMARKS: Record<number, keyof typeof HEAD_LANDMARKS> = { 0: 'nose', 14: 'eye_r', 15: 'eye_l', 16: 'ear_r', 17: 'ear_l' };

/**
 * Abstand der Gelenkzentren zur Körperoberfläche (Meter bei 1,75 m Körpergröße).
 * Gelenkzentren liegen im Körperinneren; ohne diese Toleranz gälte jedes Gelenk als verdeckt.
 */
const BODY_SURFACE_DEPTH = [0, 0.13, 0.085, 0.065, 0.055, 0.085, 0.065, 0.055, 0.13, 0.085, 0.07, 0.13, 0.085, 0.07, 0, 0, 0, 0];

const _a = new Vector3();
const _b = new Vector3();
const _scale = new Vector3();

function worldOf(object: Object3D): Vector3 {
  return new Vector3().setFromMatrixPosition(object.matrixWorld);
}

function mannequinSubject(id: string, name: string, figure: FigureObject): PoseSubject {
  const { skeleton } = figure;
  const metrics = skeleton.metrics;
  const world: (Vector3 | null)[] = new Array(OPENPOSE_KEYPOINT_COUNT).fill(null);
  const tolerance: number[] = new Array(OPENPOSE_KEYPOINT_COUNT).fill(0);
  // Maßstab Rig-Einheit → Meter in der Welt (Körpergröße und Skalierung des Objekts).
  const worldScale = skeleton.bones.head.getWorldScale(_scale).x;
  const bulk = Math.max(1, metrics.proportions.bulk);
  for (let i = 0; i < OPENPOSE_KEYPOINT_COUNT; i++) {
    const joint = MANNEQUIN_JOINTS[i];
    if (joint) {
      world[i] = worldOf(skeleton.bones[joint]);
      tolerance[i] = (BODY_SURFACE_DEPTH[i] * bulk * worldScale) / REFERENCE.scale;
    }
  }
  world[1] = new Vector3().addVectors(world[2]!, world[5]!).multiplyScalar(0.5);
  tolerance[1] = (BODY_SURFACE_DEPTH[1] * bulk * worldScale) / REFERENCE.scale;
  const head = skeleton.bones.head;
  for (const [index, key] of Object.entries(FACE_LANDMARKS)) {
    const mark = HEAD_LANDMARKS[key];
    const k = mark.scalesWithHead ? metrics.proportions.headSize : 1;
    world[Number(index)] = head.localToWorld(new Vector3(mark.offset[0] * k, mark.offset[1] * k, mark.offset[2] * k));
    tolerance[Number(index)] = mark.surfaceDepth * k * worldScale;
  }
  return { id, name, source: 'mannequin', faceEstimated: false, world, tolerance };
}

/** Maße der Standardfigur in Ruhehaltung als Vergleichsgröße für fremde Rigs. */
const REFERENCE = (() => {
  const s = new FigureSkeleton();
  s.updateRigSpace();
  const shoulders = s.getRigPosition('upperarm_l').add(s.getRigPosition('upperarm_r')).multiplyScalar(0.5);
  const hips = s.getRigPosition('thigh_l').add(s.getRigPosition('thigh_r')).multiplyScalar(0.5);
  return { scale: s.metrics.scale, torso: shoulders.distanceTo(hips) * s.metrics.scale };
})();

interface AssetFaceModel {
  /** Messpunkte im lokalen System des Kopfknochens (aus der Ruhehaltung der Vorlage). */
  local: Record<number, Vector3>;
  /** Größenverhältnis zur Standardfigur. */
  ratio: number;
}

/** Je Vorlage das Kopfmodell zur jeweiligen Gelenkzuordnung (eine geänderte Zuordnung berechnet es neu). */
const faceModels = new WeakMap<Object3D, { map: object; model: AssetFaceModel | null }>();

/**
 * Schätzt die Kopfpunkte eines fremden Humanoid-Rigs: Aus der Ruhehaltung der Vorlage werden
 * Körperachsen (oben, links, vorn) und Rumpflänge bestimmt, die Messpunkte der Standardfigur
 * entsprechend skaliert am Kopfknochen angesetzt und in dessen lokalem System gespeichert.
 * Dadurch folgen sie später jeder Kopfbewegung.
 */
function assetFaceModel(template: Object3D, map: Partial<Record<HumanoidSlot, string>>): AssetFaceModel | null {
  const cached = faceModels.get(template);
  if (cached && cached.map === map) return cached.model;
  const find = (slot: HumanoidSlot): Object3D | null => {
    const name = map[slot];
    return name ? (template.getObjectByName(name) ?? null) : null;
  };
  let model: AssetFaceModel | null = null;
  const head = find('head');
  const sl = find('upperarm_l');
  const sr = find('upperarm_r');
  const hl = find('thigh_l');
  const hr = find('thigh_r');
  if (head && sl && sr && hl && hr) {
    template.updateMatrixWorld(true);
    const pSl = worldOf(sl);
    const pSr = worldOf(sr);
    const shoulders = new Vector3().addVectors(pSl, pSr).multiplyScalar(0.5);
    const hips = new Vector3().addVectors(worldOf(hl), worldOf(hr)).multiplyScalar(0.5);
    const torso = shoulders.distanceTo(hips);
    const up = new Vector3().subVectors(shoulders, hips).normalize();
    const left = new Vector3().subVectors(pSl, pSr);
    left.addScaledVector(up, -left.dot(up)).normalize();
    const forward = new Vector3().crossVectors(left, up).normalize();
    if (torso > 1e-6 && left.lengthSq() > 0.5 && forward.lengthSq() > 0.5) {
      const ratio = torso / REFERENCE.torso;
      const k = REFERENCE.scale * ratio;
      const origin = worldOf(head);
      const inverse = new Matrix4().copy(head.matrixWorld).invert();
      const local: Record<number, Vector3> = {};
      for (const [index, key] of Object.entries(FACE_LANDMARKS)) {
        const o = HEAD_LANDMARKS[key].offset;
        local[Number(index)] = origin
          .clone()
          .addScaledVector(left, o[0] * k)
          .addScaledVector(up, o[1] * k)
          .addScaledVector(forward, o[2] * k)
          .applyMatrix4(inverse);
      }
      model = { local, ratio };
    }
  }
  faceModels.set(template, { map, model });
  return model;
}

function assetSubject(id: string, name: string, asset: AssetObject, map: Partial<Record<HumanoidSlot, string>>): PoseSubject | null {
  if (!asset.instance || !asset.template) return null;
  const world: (Vector3 | null)[] = new Array(OPENPOSE_KEYPOINT_COUNT).fill(null);
  const tolerance: number[] = new Array(OPENPOSE_KEYPOINT_COUNT).fill(0);
  const face = assetFaceModel(asset.template.scene, map);
  const headBone = map.head ? asset.getBone(map.head) : null;
  // Größenverhältnis zur Standardfigur einschließlich Importkorrektur und Skalierung des Objekts.
  const ratio = (face?.ratio ?? 1) * (headBone ? headBone.getWorldScale(_scale).x : 1);
  let found = 0;
  for (let i = 0; i < OPENPOSE_KEYPOINT_COUNT; i++) {
    const slot = ASSET_SLOTS[i];
    if (!slot) continue;
    const boneName = map[slot];
    const bone = boneName ? asset.getBone(boneName) : null;
    if (!bone) continue;
    world[i] = worldOf(bone);
    tolerance[i] = BODY_SURFACE_DEPTH[i] * 1.3 * ratio;
    found++;
  }
  if (found === 0) return null;
  if (world[2] && world[5]) {
    world[1] = new Vector3().addVectors(world[2], world[5]).multiplyScalar(0.5);
    tolerance[1] = BODY_SURFACE_DEPTH[1] * 1.3 * ratio;
  }
  let faceEstimated = false;
  if (face && headBone) {
    faceEstimated = true;
    for (const [index, local] of Object.entries(face.local)) {
      world[Number(index)] = headBone.localToWorld(local.clone());
      tolerance[Number(index)] = 0.06 * ratio;
    }
    // Sind Augenknochen zugeordnet, ersetzen sie die geschätzten Augenpunkte.
    const eyeL = map.eye_l ? asset.getBone(map.eye_l) : null;
    const eyeR = map.eye_r ? asset.getBone(map.eye_r) : null;
    if (eyeL) world[15] = worldOf(eyeL);
    if (eyeR) world[14] = worldOf(eyeR);
  }
  return { id, name, source: 'asset', faceEstimated, world, tolerance };
}

/**
 * Alle Figuren, die im Pose-Bild erscheinen, in fester Reihenfolge (Szenenbaum).
 * Die Weltmatrizen der Szene müssen aktuell sein (nach `Engine.applyDocument`).
 */
export function collectPoseSubjects(sync: SceneSync, doc: ProjectDoc, includeMappedAssets: boolean): PoseSubject[] {
  sync.content.updateMatrixWorld(true);
  const subjects: PoseSubject[] = [];
  for (const id of orderedNodeIds(doc)) {
    const node = doc.nodes[id];
    if (!isEffectivelyVisible(doc, id)) continue;
    if (node.type === 'figure') {
      const figure = sync.getFigure(id);
      if (figure) subjects.push(mannequinSubject(id, node.name, figure));
    } else if (node.type === 'asset' && includeMappedAssets) {
      const record = doc.assets[node.assetId];
      const object = sync.getObject(id);
      if (record?.rigClass === 'humanoid' && object instanceof AssetObject) {
        const subject = assetSubject(id, node.name, object, record.humanoidMap);
        if (subject) subjects.push(subject);
      }
    }
  }
  return subjects;
}

// ---------------------------------------------------------------------------
// Projektion
// ---------------------------------------------------------------------------

export interface CameraProjection extends PoseProjection {
  /** Weltpunkt → Kameraraum (x rechts, y oben, sichtbar ist z < 0). */
  toView(world: Vector3): ViewPoint;
}

/**
 * Pixelkoordinaten: Ursprung an der oberen linken Bildecke, x nach rechts, y nach unten;
 * die Mitte des ersten Pixels liegt bei (0,5 | 0,5).
 */
export function createProjection(camera: Camera, width: number, height: number): CameraProjection {
  camera.updateMatrixWorld(true);
  const viewMatrix = new Matrix4().copy(camera.matrixWorld).invert();
  const p = camera.projectionMatrix.elements;
  const cam = camera as PerspectiveCamera | OrthographicCamera;
  const orthographic = (cam as OrthographicCamera).isOrthographicCamera === true;
  const near = cam.near;
  return {
    width,
    height,
    near: orthographic ? -Infinity : near,
    toView(world) {
      _a.copy(world).applyMatrix4(viewMatrix);
      return { x: _a.x, y: _a.y, z: _a.z };
    },
    project(v) {
      if (!orthographic && v.z > -near + 1e-9) return null;
      const cx = p[0] * v.x + p[4] * v.y + p[8] * v.z + p[12];
      const cy = p[1] * v.x + p[5] * v.y + p[9] * v.z + p[13];
      const cw = p[3] * v.x + p[7] * v.y + p[11] * v.z + p[15];
      if (Math.abs(cw) < 1e-12) return null;
      return { x: (cx / cw / 2 + 0.5) * width, y: (0.5 - cy / cw / 2) * height };
    },
  };
}

// ---------------------------------------------------------------------------
// Verdeckung
// ---------------------------------------------------------------------------

/** Liefert die Entfernung der vordersten Oberfläche an einem Bildpunkt (Meter entlang der Kameraachse). */
export type DepthSampler = (x: number, y: number) => number;

/**
 * Tiefenabfrage auf einem 24-Bit-Tiefenbild der Engine (Zeilen von unten nach oben,
 * 0 = near, 16777215 = far bzw. Hintergrund). Aus einer 3×3-Umgebung zählt der fernste
 * Wert, damit Punkte an Silhouettenkanten nicht fälschlich als verdeckt gelten.
 */
export function createDepthSampler(pixels: Uint8Array, width: number, height: number, near: number, far: number): DepthSampler {
  return (x, y) => {
    const px = Math.min(width - 1, Math.max(0, Math.floor(x)));
    const py = Math.min(height - 1, Math.max(0, Math.floor(y)));
    let max = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = py + dy;
      if (yy < 0 || yy >= height) continue;
      const row = (height - 1 - yy) * width;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = px + dx;
        if (xx < 0 || xx >= width) continue;
        const i = (row + xx) * 4;
        const v = pixels[i] * 65536 + pixels[i + 1] * 256 + pixels[i + 2];
        if (v > max) max = v;
      }
    }
    return max >= 16777215 ? Infinity : near + (max / 16777215) * (far - near);
  };
}

export interface ProjectedPose {
  people: PosePerson[];
  draw: DrawPerson[];
}

/**
 * Regel für jeden Keypoint, in dieser Reihenfolge:
 *  1. Punkt existiert nicht                         → 'missing'
 *  2. Punkt liegt hinter der Nahebene der Kamera     → 'behind'
 *  3. Projektion liegt außerhalb des Bildes          → 'outside'
 *  4. Verdeckungsregel trifft zu und eine Oberfläche liegt um mehr als die
 *     Toleranz des Punkts näher an der Kamera        → 'occluded'
 *  5. sonst                                          → 'visible'
 * Verdeckungsregel: 'none' prüft nie, 'face' nur Nase/Augen/Ohren, 'all' alle Punkte.
 * Gezeichnet werden nur sichtbare Punkte; Verbindungen enden an sichtbaren Punkten oder
 * laufen zu Punkten außerhalb des Bildes weiter (am Bildrand abgeschnitten).
 */
export function projectSubjects(
  subjects: readonly PoseSubject[],
  projection: CameraProjection,
  rule: PoseOcclusionRule,
  sampler: DepthSampler | null,
): ProjectedPose {
  const people: PosePerson[] = [];
  const draw: DrawPerson[] = [];
  for (const subject of subjects) {
    const keypoints: PoseKeypoint[] = [];
    const view: (ViewPoint | null)[] = [];
    for (let i = 0; i < OPENPOSE_KEYPOINT_COUNT; i++) {
      const world = subject.world[i];
      if (!world) {
        keypoints.push({ x: 0, y: 0, depth: 0, state: 'missing' });
        view.push(null);
        continue;
      }
      const v = projection.toView(_b.copy(world));
      view.push(v);
      const depth = -v.z;
      const p = projection.project(v);
      if (!p) {
        keypoints.push({ x: 0, y: 0, depth, state: 'behind' });
        continue;
      }
      let state: PoseKeypoint['state'] = classifyInFrame(p.x, p.y, projection.width, projection.height);
      if (state === 'visible' && sampler && (rule === 'all' || (rule === 'face' && OPENPOSE_FACE_INDICES.includes(i)))) {
        if (sampler(p.x, p.y) < depth - subject.tolerance[i] - 0.005) state = 'occluded';
      }
      keypoints.push({ x: p.x, y: p.y, depth, state });
    }
    people.push({ id: subject.id, name: subject.name, keypoints });
    draw.push({ keypoints, view });
  }
  return { people, draw };
}
