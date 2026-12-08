import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Camera,
  Color,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  OctahedronGeometry,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SphereGeometry,
  Vector3,
} from 'three';
import type { JointId, ProjectDoc } from '../core/types';
import { FINGER_IDS, JOINT_IDS } from '../core/types';
import { FACE_CONTOURS, faceLandmarks } from '../core/figure/face';
import { FINGER_SEGMENTS, HAND_SIDES, fingerBoneId } from '../core/figure/hands';
import { JOINT_PARENT, REF, limbOfEndJoint } from '../core/figure/rig';
import { DEG } from '../core/math';
import { isEffectivelyVisible } from '../core/document';
import { AssetObject, CameraObject, FigureObject, LightObject } from './nodes';
import type { SceneSync } from './sceneSync';
import { GridHelper3 } from './environment';

/**
 * Editorhilfen: Raster, Achsen, Licht- und Kamerasymbole, Skelettansicht und Pose-Griffe.
 * Alles liegt in einer eigenen Szene, die nur der Viewport zeichnet.
 */

export interface OverlayState {
  doc: ProjectDoc;
  selection: ReadonlySet<string>;
  /** Kamera, durch die gerade geblickt wird (ihr eigenes Symbol wird ausgeblendet). */
  viewCameraId: string | null;
  showGrid: boolean;
  showAxes: boolean;
  showSkeleton: boolean;
  showHelpers: boolean;
  /** Figur im Pose-Modus. */
  poseFigureId: string | null;
  /** Importiertes Modell im Pose-Modus (Knochen statt Gelenke). */
  poseAssetId: string | null;
  /** Gewähltes bzw. überfahrenes Gelenk (Figur) oder Knochenname (Modell). */
  selectedJoint: string | null;
  hoverJoint: string | null;
  /** Kamera, deren Zielpunkt gerade gewählt ist. */
  targetSelectedId: string | null;
  outputAspect: number;
}

export const COLORS = {
  accent: '#ff9f43',
  light: '#f2cf6b',
  camera: '#93a4bd',
  cameraActive: '#63d29a',
  missing: '#e2646b',
  loading: '#8b93a3',
  skeleton: '#e8f1ff',
  joint: '#7db4ff',
  jointIk: '#62dba2',
  jointRoot: '#ffd166',
  bone: '#9db0cc',
};

function lines(points: number[], color: string, depthTest = true, opacity = 1): LineSegments {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(points), 3));
  const material = new LineBasicMaterial({ color, depthTest, transparent: true, opacity, toneMapped: false });
  const object = new LineSegments(geometry, material);
  object.frustumCulled = false;
  return object;
}

function circle(out: number[], r: number, plane: 'xy' | 'xz' | 'yz', offset = 0, segments = 32): void {
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    for (const a of [a0, a1]) {
      const c = Math.cos(a) * r;
      const s = Math.sin(a) * r;
      if (plane === 'xy') out.push(c, s, offset);
      else if (plane === 'xz') out.push(c, offset, s);
      else out.push(offset, c, s);
    }
  }
}

function lightIcon(kind: string, angleDeg: number): number[] {
  const p: number[] = [];
  if (kind === 'directional') {
    circle(p, 0.13, 'xy');
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      p.push(Math.cos(a) * 0.17, Math.sin(a) * 0.17, 0, Math.cos(a) * 0.25, Math.sin(a) * 0.25, 0);
    }
    p.push(0, 0, 0, 0, 0, -0.75, 0, 0, -0.75, 0.05, 0, -0.62, 0, 0, -0.75, -0.05, 0, -0.62);
  } else if (kind === 'spot') {
    const d = 0.55;
    const r = Math.min(0.7, Math.tan((Math.min(170, angleDeg) * DEG) / 2) * d);
    circle(p, r, 'xy', -d);
    for (const [x, y] of [
      [r, 0],
      [-r, 0],
      [0, r],
      [0, -r],
    ]) {
      p.push(0, 0, 0, x, y, -d);
    }
    circle(p, 0.05, 'xy', 0, 12);
  } else {
    circle(p, 0.12, 'xy');
    circle(p, 0.12, 'xz');
    circle(p, 0.12, 'yz');
    for (const [x, y, z] of [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]) {
      p.push(x * 0.16, y * 0.16, z * 0.16, x * 0.23, y * 0.23, z * 0.23);
    }
  }
  return p;
}

function boxEdges(out: number[], min: [number, number, number], max: [number, number, number]): void {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const c = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const e = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
  for (const i of e) out.push(c[i][0], c[i][1], c[i][2]);
}

function cameraIcon(fov: number, aspect: number, ortho: boolean, orthoHeight: number): number[] {
  const p: number[] = [];
  boxEdges(p, [-0.07, -0.06, 0.02], [0.07, 0.06, 0.24]);
  const d = 0.6;
  let hh: number;
  let nearScale: number;
  if (ortho) {
    hh = Math.min(0.5, orthoHeight / 2);
    nearScale = 1;
  } else {
    hh = Math.tan((fov * DEG) / 2) * d;
    nearScale = 0;
  }
  const hw = hh * aspect;
  const far = [
    [-hw, -hh, -d],
    [hw, -hh, -d],
    [hw, hh, -d],
    [-hw, hh, -d],
  ];
  for (let i = 0; i < 4; i++) {
    const a = far[i];
    const b = far[(i + 1) % 4];
    p.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    p.push(a[0] * nearScale, a[1] * nearScale, 0, a[0], a[1], a[2]);
  }
  // Dreieck markiert die Oberseite des Bildes.
  p.push(-hw * 0.3, hh * 1.06, -d, hw * 0.3, hh * 1.06, -d, hw * 0.3, hh * 1.06, -d, 0, hh * 1.06 + hw * 0.22, -d, 0, hh * 1.06 + hw * 0.22, -d, -hw * 0.3, hh * 1.06, -d);
  return p;
}

interface NodeHelper {
  group: Group;
  key: string;
  lines: LineSegments;
  proxy: Mesh;
  target?: Mesh;
  targetLine?: LineSegments;
}

const PROXY_MATERIAL = new MeshBasicMaterial({ visible: false });
const UNIT_SPHERE = new SphereGeometry(1, 16, 12);
const UNIT_BOX = new BoxGeometry(1, 1, 1);
const UNIT_OCTA = new OctahedronGeometry(1);

/** Weltgröße eines Bildschirmpixels an der Stelle `position`. */
export function worldPerPixel(camera: Camera, position: Vector3, viewportHeight: number): number {
  if ((camera as PerspectiveCamera).isPerspectiveCamera) {
    const cam = camera as PerspectiveCamera;
    const depth = _v1.copy(position).applyMatrix4(cam.matrixWorldInverse).z;
    return (2 * Math.max(0.01, -depth) * Math.tan((cam.fov * DEG) / 2)) / viewportHeight;
  }
  const cam = camera as OrthographicCamera;
  return (cam.top - cam.bottom) / cam.zoom / viewportHeight;
}

const SKELETON_EXTRA: { joint: JointId; offset: [number, number, number]; head?: boolean }[] = [
  { joint: 'head', offset: [0, REF.headTop, 0], head: true },
  { joint: 'foot_l', offset: [0, -0.06, 0.19] },
  { joint: 'foot_r', offset: [0, -0.06, 0.19] },
];
/** Je Finger vier Strecken: Handgelenk → erstes Glied → zweites → drittes → Fingerspitze. */
const FINGER_LINE_SEGMENTS = HAND_SIDES.length * FINGER_IDS.length * (FINGER_SEGMENTS.length + 1);
/** Gesichtslinien als Punktpaare (Indizes der Gesichtspunkte). */
const FACE_LINE_PAIRS: [number, number][] = FACE_CONTOURS.flatMap((contour) => {
  const pairs: [number, number][] = [];
  for (let i = 0; i + 1 < contour.points.length; i++) pairs.push([contour.points[i], contour.points[i + 1]]);
  if (contour.closed) pairs.push([contour.points[contour.points.length - 1], contour.points[0]]);
  return pairs;
});
/** Pupillen als kleine Kreuze: zwei Strecken je Auge. */
const PUPIL_INDICES = [68, 69];
const PUPIL_CROSS = 0.0028;
const FACE_LINE_SEGMENTS = FACE_LINE_PAIRS.length + PUPIL_INDICES.length * 2;
const SKELETON_SEGMENTS = JOINT_IDS.filter((j) => JOINT_PARENT[j]).length + SKELETON_EXTRA.length + FINGER_LINE_SEGMENTS + FACE_LINE_SEGMENTS;

export class Overlay {
  readonly scene = new Scene();
  readonly grid = new GridHelper3();
  private readonly helpers = new Map<string, NodeHelper>();
  private readonly skeletons = new Map<string, LineSegments>();
  private readonly handles = {} as Record<JointId, Mesh>;
  private readonly handleGroup = new Group();
  /** Griffe für die Knochen eines importierten Modells (wachsender Vorrat, je nach Knochenzahl). */
  private readonly boneHandles: Mesh[] = [];
  private readonly boneGroup = new Group();
  private boneHandleCount = 0;
  private readonly axisY: LineSegments;
  private readonly pickList: Object3D[] = [];

  constructor() {
    this.scene.name = 'Editorhilfen';
    this.scene.add(this.grid.mesh);
    this.axisY = lines([0, 0, 0, 0, 1.2, 0], '#58c878', true, 0.9);
    this.scene.add(this.axisY);
    for (const joint of JOINT_IDS) {
      const material = new MeshBasicMaterial({ color: COLORS.joint, depthTest: false, transparent: true, opacity: 0.92, toneMapped: false });
      const handle = new Mesh(UNIT_SPHERE, material);
      handle.renderOrder = 900;
      handle.userData.jointId = joint;
      this.handles[joint] = handle;
      this.handleGroup.add(handle);
    }
    this.handleGroup.visible = false;
    this.scene.add(this.handleGroup);
    this.boneGroup.visible = false;
    this.scene.add(this.boneGroup);
  }

  /** Objekte, die per Klick getroffen werden können (Symbole, Platzhalter, Zielpunkte). */
  get pickables(): readonly Object3D[] {
    return this.pickList;
  }

  /** Sichtbare Pose-Griffe (für die Trefferprüfung). */
  get poseHandles(): Mesh[] {
    if (this.handleGroup.visible) return JOINT_IDS.map((j) => this.handles[j]);
    if (this.boneGroup.visible) return this.boneHandles.slice(0, this.boneHandleCount);
    return [];
  }

  update(sync: SceneSync, state: OverlayState, camera: Camera, viewportHeight: number, viewDistance: number): void {
    camera.updateMatrixWorld();
    const camPos = _v2.setFromMatrixPosition(camera.matrixWorld);
    this.grid.mesh.visible = state.showGrid;
    this.grid.update(camPos, viewDistance, state.showAxes);
    this.axisY.visible = state.showAxes;

    this.pickList.length = 0;
    const seen = new Set<string>();
    for (const [id, object] of sync.objects) {
      const isLight = object instanceof LightObject;
      const isCamera = object instanceof CameraObject;
      const isPlaceholder = object instanceof AssetObject && !object.instance;
      if (!isLight && !isCamera && !isPlaceholder) continue;
      const visible = state.showHelpers && isEffectivelyVisible(state.doc, id) && id !== state.viewCameraId;
      if (!visible) continue;
      seen.add(id);
      const selected = state.selection.has(id);
      let key: string;
      if (object instanceof LightObject) key = `light:${object.node.kind}:${object.node.angle}`;
      else if (object instanceof CameraObject) {
        const n = object.node;
        key = `camera:${n.projection}:${n.fov.toFixed(2)}:${n.orthoHeight.toFixed(3)}:${state.outputAspect.toFixed(4)}`;
      } else {
        const size = state.doc.assets[(object as AssetObject).node.assetId]?.size ?? [1, 1, 1];
        key = `asset:${size.join(',')}`;
      }
      let helper = this.helpers.get(id);
      if (!helper || helper.key !== key) {
        if (helper) this.removeHelper(id);
        helper = this.createHelper(id, key, object, state);
        this.helpers.set(id, helper);
      }
      // Symbole folgen dem Knoten, übernehmen aber dessen Skalierung nicht.
      object.root.matrixWorld.decompose(_p, _q, _s);
      if (isPlaceholder) helper.group.matrix.copy(object.root.matrixWorld);
      else helper.group.matrix.compose(_p, _q, _one);
      helper.group.updateMatrixWorld(true);
      helper.group.visible = true;

      let color = COLORS.light;
      if (isCamera) color = id === state.doc.activeCameraId ? COLORS.cameraActive : COLORS.camera;
      if (isPlaceholder) color = COLORS.missing;
      if (selected) color = COLORS.accent;
      (helper.lines.material as LineBasicMaterial).color.set(color);
      this.pickList.push(helper.proxy);

      if (helper.target && helper.targetLine && object instanceof CameraObject) {
        const node = object.node;
        const show = node.useTarget && (selected || state.targetSelectedId === id);
        helper.target.visible = show;
        helper.targetLine.visible = show;
        if (show) {
          const t = _v3.set(node.target[0], node.target[1], node.target[2]);
          const s = worldPerPixel(camera, t, viewportHeight) * (state.targetSelectedId === id ? 9 : 7);
          helper.target.position.copy(t);
          helper.target.scale.setScalar(s);
          helper.target.updateMatrixWorld(true);
          (helper.target.material as MeshBasicMaterial).color.set(state.targetSelectedId === id ? COLORS.accent : COLORS.cameraActive);
          const pos = helper.targetLine.geometry.getAttribute('position') as BufferAttribute;
          pos.setXYZ(0, _p.x, _p.y, _p.z);
          pos.setXYZ(1, t.x, t.y, t.z);
          pos.needsUpdate = true;
          this.pickList.push(helper.target);
        }
      }
    }
    for (const id of [...this.helpers.keys()]) {
      if (!seen.has(id)) this.removeHelper(id);
    }

    this.updateSkeletons(sync, state, camera);
    this.updateHandles(sync, state, camera, viewportHeight);
  }

  private createHelper(id: string, key: string, object: LightObject | CameraObject | AssetObject, state: OverlayState): NodeHelper {
    const group = new Group();
    group.matrixAutoUpdate = false;
    group.userData.nodeId = id;
    let points: number[];
    const proxy: Mesh = new Mesh<BufferGeometry>(UNIT_SPHERE, PROXY_MATERIAL);
    let target: Mesh | undefined;
    let targetLine: LineSegments | undefined;
    if (object instanceof LightObject) {
      points = lightIcon(object.node.kind, object.node.angle);
      proxy.scale.setScalar(0.2);
    } else if (object instanceof CameraObject) {
      const n = object.node;
      points = cameraIcon(n.fov, state.outputAspect, n.projection === 'orthographic', n.orthoHeight);
      proxy.geometry = UNIT_BOX;
      proxy.scale.set(0.26, 0.22, 0.5);
      proxy.position.set(0, 0, -0.02);
      target = new Mesh(UNIT_OCTA, new MeshBasicMaterial({ color: COLORS.cameraActive, depthTest: false, transparent: true, toneMapped: false }));
      target.renderOrder = 890;
      target.userData.cameraTargetOf = id;
      targetLine = lines([0, 0, 0, 0, 0, 0], COLORS.cameraActive, false, 0.55);
      this.scene.add(target, targetLine);
    } else {
      const size = state.doc.assets[object.node.assetId]?.size ?? [1, 1, 1];
      points = [];
      boxEdges(points, [-size[0] / 2, 0, -size[2] / 2], [size[0] / 2, size[1], size[2] / 2]);
      proxy.geometry = UNIT_BOX;
      proxy.scale.set(size[0], size[1], size[2]);
      proxy.position.set(0, size[1] / 2, 0);
    }
    const icon = lines(points, COLORS.light);
    group.add(icon, proxy);
    this.scene.add(group);
    return { group, key, lines: icon, proxy, target, targetLine };
  }

  private removeHelper(id: string): void {
    const helper = this.helpers.get(id);
    if (!helper) return;
    helper.group.removeFromParent();
    helper.lines.geometry.dispose();
    (helper.lines.material as LineBasicMaterial).dispose();
    if (helper.target) {
      helper.target.removeFromParent();
      (helper.target.material as MeshBasicMaterial).dispose();
    }
    if (helper.targetLine) {
      helper.targetLine.removeFromParent();
      helper.targetLine.geometry.dispose();
      (helper.targetLine.material as LineBasicMaterial).dispose();
    }
    this.helpers.delete(id);
  }

  private updateSkeletons(sync: SceneSync, state: OverlayState, camera: Camera): void {
    const seen = new Set<string>();
    for (const [id, object] of sync.objects) {
      if (!(object instanceof FigureObject)) continue;
      const show = (state.showSkeleton || id === state.poseFigureId) && isEffectivelyVisible(state.doc, id);
      if (!show) continue;
      seen.add(id);
      let skeleton = this.skeletons.get(id);
      if (!skeleton) {
        skeleton = lines(new Array(SKELETON_SEGMENTS * 6).fill(0), COLORS.skeleton, false, 0.75);
        skeleton.renderOrder = 880;
        this.scene.add(skeleton);
        this.skeletons.set(id, skeleton);
      }
      const pos = skeleton.geometry.getAttribute('position') as BufferAttribute;
      let i = 0;
      for (const joint of JOINT_IDS) {
        const parent = JOINT_PARENT[joint];
        if (!parent) continue;
        _v1.setFromMatrixPosition(object.skeleton.bones[parent].matrixWorld);
        _v3.setFromMatrixPosition(object.skeleton.bones[joint].matrixWorld);
        pos.setXYZ(i++, _v1.x, _v1.y, _v1.z);
        pos.setXYZ(i++, _v3.x, _v3.y, _v3.z);
      }
      for (const extra of SKELETON_EXTRA) {
        const bone = object.skeleton.bones[extra.joint];
        const k = extra.head ? object.skeleton.metrics.proportions.headSize : 1;
        _v1.setFromMatrixPosition(bone.matrixWorld);
        _v3.set(extra.offset[0] * k, extra.offset[1] * k, extra.offset[2] * k).applyMatrix4(bone.matrixWorld);
        pos.setXYZ(i++, _v1.x, _v1.y, _v1.z);
        pos.setXYZ(i++, _v3.x, _v3.y, _v3.z);
      }
      // Finger: vom Handgelenk durch die drei Glieder bis zur Fingerspitze.
      for (const side of HAND_SIDES) {
        const hand = object.skeleton.bones[side === 'l' ? 'hand_l' : 'hand_r'];
        for (const finger of FINGER_IDS) {
          _v1.setFromMatrixPosition(hand.matrixWorld);
          let last: Object3D = hand;
          for (const segment of FINGER_SEGMENTS) {
            last = object.skeleton.fingerBones[fingerBoneId(finger, segment, side)];
            _v3.setFromMatrixPosition(last.matrixWorld);
            pos.setXYZ(i++, _v1.x, _v1.y, _v1.z);
            pos.setXYZ(i++, _v3.x, _v3.y, _v3.z);
            _v1.copy(_v3);
          }
          object.skeleton.fingerTip(finger, side, _v3).applyMatrix4(last.matrixWorld);
          pos.setXYZ(i++, _v1.x, _v1.y, _v1.z);
          pos.setXYZ(i++, _v3.x, _v3.y, _v3.z);
        }
      }
      // Gesicht: Linienzüge durch die Gesichtspunkte, Pupillen als Kreuze. Blickt der Kopf von der
      // Kamera weg, entfallen sie – die Linien liegen sonst spiegelverkehrt auf dem Hinterkopf.
      const head = object.skeleton.bones.head;
      const e = head.matrixWorld.elements;
      _v1.setFromMatrixPosition(head.matrixWorld);
      if ((camera as OrthographicCamera).isOrthographicCamera) camera.getWorldDirection(_v2).negate();
      else _v2.setFromMatrixPosition(camera.matrixWorld).sub(_v1).normalize();
      const forwardLength = Math.hypot(e[8], e[9], e[10]) || 1;
      const facing = (e[8] * _v2.x + e[9] * _v2.y + e[10] * _v2.z) / forwardLength > -0.2;
      if (facing) {
        const k = object.skeleton.metrics.proportions.headSize;
        const points = faceLandmarks(object.skeleton.facePose);
        const put = (x: number, y: number, z: number): void => {
          _v3.set(x * k, y * k, z * k).applyMatrix4(head.matrixWorld);
          pos.setXYZ(i++, _v3.x, _v3.y, _v3.z);
        };
        for (const [a, b] of FACE_LINE_PAIRS) {
          put(points[a][0], points[a][1], points[a][2]);
          put(points[b][0], points[b][1], points[b][2]);
        }
        for (const index of PUPIL_INDICES) {
          const [x, y, z] = points[index];
          put(x - PUPIL_CROSS, y, z);
          put(x + PUPIL_CROSS, y, z);
          put(x, y - PUPIL_CROSS, z);
          put(x, y + PUPIL_CROSS, z);
        }
      } else {
        for (let n = 0; n < FACE_LINE_SEGMENTS * 2; n++) pos.setXYZ(i++, _v1.x, _v1.y, _v1.z);
      }
      pos.needsUpdate = true;
    }
    for (const [id, object] of sync.objects) {
      if (!(object instanceof AssetObject) || !object.instance) continue;
      const record = state.doc.assets[object.node.assetId];
      if (!record || record.boneNames.length === 0) continue;
      const show = (state.showSkeleton || id === state.poseAssetId) && isEffectivelyVisible(state.doc, id);
      if (!show) continue;
      const bones = object.getSkeleton(record.boneNames).filter((b) => b.parent);
      if (bones.length === 0) continue;
      seen.add(id);
      let skeleton = this.skeletons.get(id);
      if (skeleton && skeleton.geometry.getAttribute('position').count !== bones.length * 2) {
        skeleton.removeFromParent();
        skeleton.geometry.dispose();
        (skeleton.material as LineBasicMaterial).dispose();
        skeleton = undefined;
      }
      if (!skeleton) {
        skeleton = lines(new Array(bones.length * 6).fill(0), COLORS.skeleton, false, 0.75);
        skeleton.renderOrder = 880;
        this.scene.add(skeleton);
        this.skeletons.set(id, skeleton);
      }
      const pos = skeleton.geometry.getAttribute('position') as BufferAttribute;
      let i = 0;
      for (const bone of bones) {
        _v1.setFromMatrixPosition(bone.parent!.matrixWorld);
        _v3.setFromMatrixPosition(bone.object.matrixWorld);
        pos.setXYZ(i++, _v1.x, _v1.y, _v1.z);
        pos.setXYZ(i++, _v3.x, _v3.y, _v3.z);
      }
      pos.needsUpdate = true;
    }
    for (const [id, skeleton] of this.skeletons) {
      if (seen.has(id)) continue;
      skeleton.removeFromParent();
      skeleton.geometry.dispose();
      (skeleton.material as LineBasicMaterial).dispose();
      this.skeletons.delete(id);
    }
  }

  private updateBoneHandles(sync: SceneSync, state: OverlayState, camera: Camera, viewportHeight: number): void {
    const object = state.poseAssetId ? sync.getObject(state.poseAssetId) : null;
    const asset = object instanceof AssetObject && object.instance ? object : null;
    const record = asset ? state.doc.assets[asset.node.assetId] : undefined;
    this.boneGroup.visible = !!asset && !!record && isEffectivelyVisible(state.doc, state.poseAssetId!);
    this.boneHandleCount = 0;
    if (!asset || !record || !this.boneGroup.visible) return;
    const bones = asset.getSkeleton(record.boneNames);
    const mapped = new Set(Object.values(record.humanoidMap));
    while (this.boneHandles.length < bones.length) {
      const material = new MeshBasicMaterial({ color: COLORS.bone, depthTest: false, transparent: true, opacity: 0.92, toneMapped: false });
      const handle = new Mesh(UNIT_SPHERE, material);
      handle.renderOrder = 900;
      this.boneHandles.push(handle);
      this.boneGroup.add(handle);
    }
    this.boneHandleCount = bones.length;
    for (let i = 0; i < this.boneHandles.length; i++) {
      const handle = this.boneHandles[i];
      handle.visible = i < bones.length;
      if (!handle.visible) continue;
      const bone = bones[i];
      handle.userData.boneName = bone.name;
      handle.position.setFromMatrixPosition(bone.object.matrixWorld);
      // Dem Humanoid zugeordnete Knochen sind etwas größer; Finger, Haare usw. bleiben dezent.
      let px = mapped.has(bone.name) ? 5.5 : 3.6;
      let color = mapped.has(bone.name) ? COLORS.joint : COLORS.bone;
      if (!bone.parent) {
        px = 7;
        color = COLORS.jointRoot;
      }
      if (bone.name === state.hoverJoint) px *= 1.3;
      if (bone.name === state.selectedJoint) {
        px = Math.max(px, 5.5) * 1.2;
        color = COLORS.accent;
      }
      handle.scale.setScalar(worldPerPixel(camera, handle.position, viewportHeight) * px);
      (handle.material as MeshBasicMaterial).color.set(color);
      handle.updateMatrixWorld(true);
    }
  }

  private updateHandles(sync: SceneSync, state: OverlayState, camera: Camera, viewportHeight: number): void {
    this.updateBoneHandles(sync, state, camera, viewportHeight);
    const figure = state.poseFigureId ? sync.getFigure(state.poseFigureId) : null;
    this.handleGroup.visible = !!figure && isEffectivelyVisible(state.doc, state.poseFigureId!);
    if (!figure || !this.handleGroup.visible) return;
    for (const joint of JOINT_IDS) {
      const handle = this.handles[joint];
      handle.position.setFromMatrixPosition(figure.skeleton.bones[joint].matrixWorld);
      const selected = joint === state.selectedJoint;
      const ik = limbOfEndJoint(joint) !== null;
      let px = joint.startsWith('clavicle') ? 4 : 5.5;
      let color = COLORS.joint;
      if (ik) {
        px = 7;
        color = COLORS.jointIk;
      }
      if (joint === 'pelvis') {
        px = 7.5;
        color = COLORS.jointRoot;
      }
      if (joint === state.hoverJoint) px *= 1.25;
      if (selected) {
        px *= 1.2;
        color = COLORS.accent;
      }
      handle.scale.setScalar(worldPerPixel(camera, handle.position, viewportHeight) * px);
      (handle.material as MeshBasicMaterial).color.set(color);
      handle.updateMatrixWorld(true);
    }
  }

  dispose(): void {
    for (const id of [...this.helpers.keys()]) this.removeHelper(id);
    for (const skeleton of this.skeletons.values()) {
      skeleton.geometry.dispose();
      (skeleton.material as LineBasicMaterial).dispose();
    }
    this.skeletons.clear();
    for (const joint of JOINT_IDS) (this.handles[joint].material as MeshBasicMaterial).dispose();
    for (const handle of this.boneHandles) (handle.material as MeshBasicMaterial).dispose();
    this.grid.dispose();
    this.axisY.geometry.dispose();
    (this.axisY.material as LineBasicMaterial).dispose();
  }
}

const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _p = new Vector3();
const _q = new Quaternion();
const _s = new Vector3();
const _one = new Vector3(1, 1, 1);

export type { Matrix4, Color };
