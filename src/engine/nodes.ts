import {
  AnimationAction,
  AnimationClip,
  AnimationMixer,
  Box3,
  BufferGeometry,
  Camera,
  DirectionalLight,
  DoubleSide,
  FrontSide,
  Group,
  Light,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  PointLight,
  Quaternion,
  SkinnedMesh,
  SpotLight,
  Vector3,
} from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type {
  AssetNode,
  AssetRecord,
  CameraNode,
  FigureNode,
  GroupNode,
  JointId,
  LightNode,
  PrimitiveNode,
  ProjectDoc,
  PropNode,
  QualityLevel,
  SceneNode,
} from '../core/types';
import { DEG, lookAtQuat, toQuaternion } from '../core/math';
import { FigureSkeleton } from '../core/figure/skeleton';
import { clipLocalTime } from '../core/timeline';
import { applyMaterialSpec, createMaterial } from './materials';
import { acquireFigureParts, figureGeometryKey, releaseFigureParts } from './figure/mannequin';
import { buildPrimitiveGeometry, buildPropGeometry } from './geometry/shapes';
import { useThinSurfaceShadows } from './shadows';

// ---------------------------------------------------------------------------
// Gemeinsame Schnittstellen
// ---------------------------------------------------------------------------

/** Geladenes Asset: Vorlage, von der jede Instanz eine eigene Kopie erhält. */
export interface AssetTemplate {
  assetId: string;
  scene: Object3D;
  clips: AnimationClip[];
  /** Ausdehnung der Vorlage in ihrem eigenen Koordinatensystem (ohne Importkorrektur). */
  bounds: Box3;
}

export interface AssetProvider {
  getTemplate(assetId: string): AssetTemplate | null;
}

export interface SyncContext {
  doc: ProjectDoc;
  time: number;
  assets: AssetProvider;
  quality: QualityLevel;
  shadows: boolean;
}

const SHADOW_MAP_SIZE: Record<QualityLevel, number> = { draft: 1024, standard: 2048, high: 4096 };
/** Punkt- und Spotlicht: Stärke in Candela (wie in three.js), Richtungslicht: Beleuchtungsstärke. */
export const POINT_LIGHT_FACTOR = 1;

export abstract class NodeObject<T extends SceneNode = SceneNode> {
  readonly root = new Group();
  node: T;
  private applied = false;

  constructor(node: T) {
    this.node = node;
    this.root.userData.nodeId = node.id;
  }

  /** Objekt, an das Kindknoten gehängt werden. */
  attachPoint(_joint?: JointId | null): Object3D {
    return this.root;
  }

  needsUpdate(node: T, _ctx: SyncContext): boolean {
    return !this.applied || node !== this.node;
  }

  apply(node: T, ctx: SyncContext): void {
    const prev = this.applied ? this.node : null;
    const t = node.transform;
    this.root.position.set(t.position[0], t.position[1], t.position[2]);
    this.root.quaternion.set(t.rotation[0], t.rotation[1], t.rotation[2], t.rotation[3]);
    this.root.scale.set(t.scale[0], t.scale[1], t.scale[2]);
    this.root.visible = node.visible;
    this.root.name = node.name;
    this.update(node, prev, ctx);
    this.node = node;
    this.applied = true;
  }

  protected abstract update(node: T, prev: T | null, ctx: SyncContext): void;

  /** Wird bei jedem Abgleich aufgerufen (z. B. für zeitabhängige Clips). */
  tick(_ctx: SyncContext): void {}

  dispose(): void {
    this.root.removeFromParent();
  }
}

export class GroupObject extends NodeObject<GroupNode> {
  protected update(): void {}
}

// ---------------------------------------------------------------------------
// Geometrie-Zwischenspeicher für Formen und Requisiten
// ---------------------------------------------------------------------------

const geometryCache = new Map<string, { geometry: BufferGeometry; users: number }>();

function acquireGeometry(key: string, build: () => BufferGeometry): BufferGeometry {
  let entry = geometryCache.get(key);
  if (!entry) geometryCache.set(key, (entry = { geometry: build(), users: 0 }));
  entry.users++;
  return entry.geometry;
}

function releaseGeometry(key: string | null): void {
  if (!key) return;
  const entry = geometryCache.get(key);
  if (!entry) return;
  if (--entry.users <= 0) {
    entry.geometry.dispose();
    geometryCache.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Formen und Requisiten
// ---------------------------------------------------------------------------

export class ShapeObject extends NodeObject<PrimitiveNode | PropNode> {
  private readonly material: MeshStandardMaterial;
  private readonly mesh: Mesh;
  private geometryKey: string | null = null;

  constructor(node: PrimitiveNode | PropNode) {
    super(node);
    const doubleSided = node.type === 'primitive' && node.shape === 'plane';
    this.material = createMaterial(node.material, doubleSided ? DoubleSide : FrontSide);
    this.mesh = new Mesh(new BufferGeometry(), this.material);
    if (doubleSided) useThinSurfaceShadows(this.mesh);
    this.root.add(this.mesh);
  }

  protected update(node: PrimitiveNode | PropNode, prev: PrimitiveNode | PropNode | null): void {
    const key =
      node.type === 'primitive'
        ? `primitive:${node.shape}:${JSON.stringify(node.params)}`
        : `prop:${node.kind}:${JSON.stringify(node.params)}`;
    if (key !== this.geometryKey) {
      const geometry = acquireGeometry(key, () =>
        node.type === 'primitive' ? buildPrimitiveGeometry(node.shape, node.params) : buildPropGeometry(node.kind, node.params),
      );
      if (this.geometryKey === null) this.mesh.geometry.dispose();
      releaseGeometry(this.geometryKey);
      this.geometryKey = key;
      this.mesh.geometry = geometry;
    }
    if (!prev || prev.material !== node.material) applyMaterialSpec(this.material, node.material);
    this.mesh.castShadow = node.castShadow;
    this.mesh.receiveShadow = node.receiveShadow;
  }

  override dispose(): void {
    super.dispose();
    releaseGeometry(this.geometryKey);
    this.geometryKey = null;
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// Standardfigur
// ---------------------------------------------------------------------------

export class FigureObject extends NodeObject<FigureNode> {
  readonly skeleton: FigureSkeleton;
  private readonly body: MeshStandardMaterial;
  private readonly joint: MeshStandardMaterial;
  private meshes: Mesh[] = [];
  private partsKey: string | null = null;

  constructor(node: FigureNode) {
    super(node);
    this.skeleton = new FigureSkeleton(node.proportions);
    this.root.add(this.skeleton.rigRoot);
    this.body = createMaterial(node.material);
    this.joint = createMaterial(node.material);
  }

  override attachPoint(joint?: JointId | null): Object3D {
    return joint ? this.skeleton.bones[joint] : this.root;
  }

  protected update(node: FigureNode, prev: FigureNode | null): void {
    let poseDirty = !prev || prev.pose !== node.pose;
    if (!prev || prev.proportions !== node.proportions) {
      if (this.skeleton.setProportions(node.proportions)) poseDirty = true;
      const key = figureGeometryKey(this.skeleton.metrics);
      if (key !== this.partsKey) this.rebuildMeshes();
    }
    if (poseDirty) this.skeleton.applyPose(node.pose);
    if (!prev || prev.material !== node.material || prev.jointColor !== node.jointColor) {
      applyMaterialSpec(this.body, node.material);
      applyMaterialSpec(this.joint, { ...node.material, color: node.jointColor });
    }
  }

  private rebuildMeshes(): void {
    for (const mesh of this.meshes) mesh.removeFromParent();
    this.meshes = [];
    const previous = this.partsKey;
    const { key, parts } = acquireFigureParts(this.skeleton.metrics);
    if (previous) releaseFigureParts(previous);
    this.partsKey = key;
    for (const part of parts) {
      const mesh = new Mesh(part.geometry, part.material === 'joint' ? this.joint : this.body);
      mesh.name = part.name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (part.material === 'joint') mesh.userData.clayRole = 'joint';
      this.skeleton.bones[part.joint].add(mesh);
      this.meshes.push(mesh);
    }
  }

  override dispose(): void {
    super.dispose();
    for (const mesh of this.meshes) mesh.removeFromParent();
    this.meshes = [];
    if (this.partsKey) releaseFigureParts(this.partsKey);
    this.partsKey = null;
    this.body.dispose();
    this.joint.dispose();
  }
}

// ---------------------------------------------------------------------------
// Importierte Assets
// ---------------------------------------------------------------------------

/** Knochen einer Asset-Instanz samt nächstem Elternknochen (für Skelettansicht und Pose-Griffe). */
export interface AssetBone {
  name: string;
  object: Object3D;
  parent: Object3D | null;
}

export class AssetObject extends NodeObject<AssetNode> {
  /** Hüllknoten für Importkorrekturen; das Rig darunter bleibt unverändert. */
  readonly fix = new Group();
  template: AssetTemplate | null = null;
  instance: Object3D | null = null;
  private record: AssetRecord | undefined;
  private mixer: AnimationMixer | null = null;
  private action: AnimationAction | null = null;
  private clipName: string | null = null;
  private lastClipTime = NaN;
  private bones: Map<string, Object3D> | null = null;
  /** Knochen mit manueller Zusatzdrehung → ihre Grundlage (Ruhepose bzw. Clip) vor der Zusatzdrehung. */
  private readonly posed = new Map<Object3D, Quaternion>();
  private skeleton: { names: readonly string[]; bones: AssetBone[] } | null = null;

  constructor(node: AssetNode) {
    super(node);
    this.fix.name = 'Importkorrektur';
    this.root.add(this.fix);
  }

  override needsUpdate(node: AssetNode, ctx: SyncContext): boolean {
    return (
      super.needsUpdate(node, ctx) ||
      ctx.doc.assets[node.assetId] !== this.record ||
      ctx.assets.getTemplate(node.assetId) !== this.template
    );
  }

  protected update(node: AssetNode, prev: AssetNode | null, ctx: SyncContext): void {
    const record = ctx.doc.assets[node.assetId];
    const template = record ? ctx.assets.getTemplate(node.assetId) : null;
    let rebuilt = false;
    if (template !== this.template) {
      this.clearInstance();
      this.template = template;
      if (template) {
        this.instance = cloneSkinned(template.scene);
        this.instance.traverse((o) => {
          // Animierte Skelette verlassen ihre Ruhe-Hüllkugel; daher nie anhand dieser aussortieren.
          if ((o as SkinnedMesh).isSkinnedMesh) o.frustumCulled = false;
          // Stoff, Haare, Blätter: einzelne beidseitige Flächen dürfen sich nicht selbst verschatten.
          if ((o as Mesh).isMesh) useThinSurfaceShadows(o as Mesh);
        });
        this.fix.add(this.instance);
        if (template.clips.length > 0) this.mixer = new AnimationMixer(this.instance);
        rebuilt = true;
      }
    }
    this.record = record;
    if (record) {
      this.fix.scale.setScalar(record.importScale);
      this.fix.rotation.set(record.importRotation[0] * DEG, record.importRotation[1] * DEG, record.importRotation[2] * DEG);
    }
    if (this.instance && (rebuilt || !prev || prev.castShadow !== node.castShadow || prev.receiveShadow !== node.receiveShadow)) {
      this.instance.traverse((o) => {
        if ((o as Mesh).isMesh) {
          o.castShadow = node.castShadow;
          o.receiveShadow = node.receiveShadow;
        }
      });
    }
    this.lastClipTime = NaN;
  }

  override tick(ctx: SyncContext): void {
    if (!this.instance) return;
    // Zusatzdrehungen des letzten Abgleichs zurücknehmen: Der Mixer sieht stets die unveränderte
    // Grundlage (Ruhepose bzw. Clip) und merkt sich nie eine bereits posierte Ruhestellung.
    for (const [bone, base] of this.posed) bone.quaternion.copy(base);
    this.posed.clear();
    this.evaluateClip(ctx.time);
    const pose = this.node.bonePose;
    for (const name in pose) {
      const bone = this.getBone(name);
      if (!bone) continue;
      const q = pose[name];
      this.posed.set(bone, bone.quaternion.clone());
      bone.quaternion.multiply(_boneDelta.set(q[0], q[1], q[2], q[3])).normalize();
    }
  }

  private evaluateClip(time: number): void {
    if (!this.mixer || !this.template) return;
    const playback = this.node.playback;
    const clip = playback.clip ? (this.template.clips.find((c) => c.name === playback.clip) ?? null) : null;
    if ((clip?.name ?? null) !== this.clipName) {
      this.mixer.stopAllAction();
      this.action = clip ? this.mixer.clipAction(clip) : null;
      this.action?.play();
      this.clipName = clip?.name ?? null;
      this.lastClipTime = NaN;
    }
    if (!this.action || !clip) return;
    // Der Clip wird stets für einen exakten Zeitpunkt ausgewertet, nie fortlaufend abgespielt.
    const local = clipLocalTime(playback, clip.duration, time);
    if (local === this.lastClipTime) return;
    this.lastClipTime = local;
    this.action.time = local;
    this.mixer.update(0);
  }

  /** Knochen der Instanz nach Namen (für Pose-Export zugeordneter Humanoid-Rigs). */
  getBone(name: string): Object3D | null {
    if (!this.instance) return null;
    if (!this.bones) {
      this.bones = new Map();
      this.instance.traverse((o) => {
        if (o.name && !this.bones!.has(o.name)) this.bones!.set(o.name, o);
      });
    }
    return this.bones.get(name) ?? null;
  }

  /**
   * Knochen in der Reihenfolge von `boneNames` mit ihrem nächsten Elternknochen.
   * Namen ohne passendes Objekt in der Instanz entfallen.
   */
  getSkeleton(boneNames: readonly string[]): AssetBone[] {
    if (!this.instance) return [];
    if (this.skeleton && this.skeleton.names === boneNames) return this.skeleton.bones;
    const objects = new Map<Object3D, string>();
    for (const name of boneNames) {
      const object = this.getBone(name);
      if (object) objects.set(object, name);
    }
    const bones: AssetBone[] = [];
    for (const [object, name] of objects) {
      let parent = object.parent;
      while (parent && parent !== this.instance && !objects.has(parent)) parent = parent.parent;
      bones.push({ name, object, parent: parent && objects.has(parent) ? parent : null });
    }
    this.skeleton = { names: boneNames, bones };
    return bones;
  }

  /**
   * Grundlage eines Knochens ohne manuelle Zusatzdrehung (Ruhepose bzw. Clip zum aktuellen Zeitpunkt),
   * als lokale Rotation.
   */
  getBoneBase(name: string, out = new Quaternion()): Quaternion | null {
    const bone = this.getBone(name);
    if (!bone) return null;
    return out.copy(this.posed.get(bone) ?? bone.quaternion);
  }

  private clearInstance(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      if (this.instance) this.mixer.uncacheRoot(this.instance);
    }
    this.mixer = null;
    this.action = null;
    this.clipName = null;
    this.bones = null;
    this.skeleton = null;
    this.posed.clear();
    if (this.instance) this.instance.removeFromParent();
    this.instance = null;
  }

  override dispose(): void {
    super.dispose();
    this.clearInstance();
    this.template = null;
  }
}

const _boneDelta = new Quaternion();

// ---------------------------------------------------------------------------
// Lichtquellen
// ---------------------------------------------------------------------------

export class LightObject extends NodeObject<LightNode> {
  light: Light | null = null;
  private target: Object3D | null = null;
  private quality: QualityLevel | null = null;
  private shadowsOn = true;
  private softness = 3;

  override needsUpdate(node: LightNode, ctx: SyncContext): boolean {
    return super.needsUpdate(node, ctx) || ctx.quality !== this.quality || ctx.shadows !== this.shadowsOn;
  }

  protected update(node: LightNode, prev: LightNode | null, ctx: SyncContext): void {
    if (!this.light || !prev || prev.kind !== node.kind) this.createLight(node);
    const light = this.light!;
    light.color.set(node.color);
    light.intensity = node.kind === 'directional' ? node.intensity : node.intensity * POINT_LIGHT_FACTOR;
    if (light instanceof SpotLight) {
      light.angle = Math.min(Math.PI / 2 - 0.01, (Math.max(1, node.angle) * DEG) / 2);
      light.penumbra = node.penumbra;
      light.distance = node.distance;
    } else if (light instanceof PointLight) {
      light.distance = node.distance;
    }
    const shadowLight = light as DirectionalLight | SpotLight | PointLight;
    const cast = node.castShadow && ctx.shadows;
    const size = light instanceof PointLight ? Math.min(1024, SHADOW_MAP_SIZE[ctx.quality]) : SHADOW_MAP_SIZE[ctx.quality];
    if (shadowLight.shadow.mapSize.x !== size) {
      shadowLight.shadow.mapSize.set(size, size);
      shadowLight.shadow.map?.dispose();
      shadowLight.shadow.map = null;
    }
    shadowLight.castShadow = cast;
    this.softness = node.shadowSoftness;
    // Spot- und Punktlicht: Filterradius in Texeln. Richtungslicht: siehe fitShadow (Zentimeter).
    if (!(light instanceof DirectionalLight)) shadowLight.shadow.radius = Math.min(10, 0.75 + node.shadowSoftness * 0.5);
    shadowLight.shadow.bias = light instanceof DirectionalLight ? -0.0002 : -0.0008;
    shadowLight.shadow.normalBias = 0.012;
    if (light instanceof SpotLight) {
      light.shadow.camera.near = 0.1;
      light.shadow.camera.far = node.distance > 0 ? node.distance : 60;
    } else if (light instanceof PointLight) {
      light.shadow.camera.near = 0.05;
      light.shadow.camera.far = node.distance > 0 ? node.distance : 60;
    }
    this.quality = ctx.quality;
    this.shadowsOn = ctx.shadows;
  }

  private createLight(node: LightNode): void {
    this.disposeLight();
    if (node.kind === 'directional') {
      const light = new DirectionalLight();
      this.target = light.target;
      this.light = light;
    } else if (node.kind === 'spot') {
      const light = new SpotLight();
      light.decay = 2;
      this.target = light.target;
      this.light = light;
    } else {
      const light = new PointLight();
      light.decay = 2;
      this.target = null;
      this.light = light;
    }
    // three.js setzt Richtungs- und Spotlichter standardmäßig auf (0, 1, 0); hier sitzt das
    // Licht genau im Knotenursprung.
    this.light.position.set(0, 0, 0);
    this.root.add(this.light);
    if (this.target) {
      // Das Licht strahlt entlang der lokalen −Z-Achse des Knotens.
      this.target.position.set(0, 0, -1);
      this.root.add(this.target);
    }
  }

  /** Passt den Schattenbereich eines Richtungslichts an die Szenenausdehnung an. */
  fitShadow(center: Vector3, radius: number): void {
    const light = this.light;
    if (!(light instanceof DirectionalLight) || !light.castShadow) return;
    const cam = light.shadow.camera;
    this.root.updateWorldMatrix(true, true);
    // Schattenkamera wie im Renderer platzieren und den Szenenmittelpunkt in ihr System bringen.
    light.shadow.updateMatrices(light);
    const c = _v1.copy(center).applyMatrix4(cam.matrixWorldInverse);
    cam.left = c.x - radius;
    cam.right = c.x + radius;
    cam.bottom = c.y - radius;
    cam.top = c.y + radius;
    cam.near = -c.z - radius - 1;
    cam.far = -c.z + radius + 1;
    cam.updateProjectionMatrix();
    // Weichheit in Zentimetern → Filterradius in Texeln der Schattenkarte.
    const texel = (2 * radius) / light.shadow.mapSize.x;
    light.shadow.radius = Math.min(14, Math.max(0.75, (this.softness * 0.01) / texel));
  }

  private disposeLight(): void {
    if (this.light) {
      this.light.removeFromParent();
      this.light.dispose();
    }
    if (this.target) this.target.removeFromParent();
    this.light = null;
    this.target = null;
  }

  override dispose(): void {
    super.dispose();
    this.disposeLight();
  }
}

// ---------------------------------------------------------------------------
// Kameras
// ---------------------------------------------------------------------------

export class CameraObject extends NodeObject<CameraNode> {
  private readonly perspective = new PerspectiveCamera();
  private readonly orthographic = new OrthographicCamera();

  constructor(node: CameraNode) {
    super(node);
    this.root.add(this.perspective, this.orthographic);
  }

  protected update(): void {}

  /** Richtet eine Zielkamera auf ihren Zielpunkt aus. Benötigt aktuelle Weltmatrizen der Eltern. */
  orient(): void {
    const node = this.node;
    if (!node.useTarget) return;
    const parent = this.root.parent;
    if (!parent) return;
    parent.updateWorldMatrix(true, false);
    const world = _v1.copy(this.root.position).applyMatrix4(parent.matrixWorld);
    const q = toQuaternion(lookAtQuat([world.x, world.y, world.z], node.target, node.roll), _q1);
    parent.matrixWorld.decompose(_v2, _q2, _v3);
    this.root.quaternion.copy(_q2.invert()).multiply(q);
  }

  /** Liefert die Ausgabekamera für das gegebene Seitenverhältnis (Breite / Höhe). */
  getCamera(aspect: number): Camera {
    const node = this.node;
    this.root.updateWorldMatrix(true, false);
    if (node.projection === 'orthographic') {
      const cam = this.orthographic;
      const h = node.orthoHeight / 2;
      cam.left = -h * aspect;
      cam.right = h * aspect;
      cam.top = h;
      cam.bottom = -h;
      cam.near = node.near;
      cam.far = node.far;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      return cam;
    }
    const cam = this.perspective;
    cam.fov = node.fov;
    cam.aspect = aspect;
    cam.near = node.near;
    cam.far = node.far;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    return cam;
  }
}

export type AnyNodeObject = GroupObject | ShapeObject | FigureObject | AssetObject | LightObject | CameraObject;

export function createNodeObject(node: SceneNode): AnyNodeObject {
  switch (node.type) {
    case 'group':
      return new GroupObject(node);
    case 'primitive':
    case 'prop':
      return new ShapeObject(node);
    case 'figure':
      return new FigureObject(node);
    case 'asset':
      return new AssetObject(node);
    case 'light':
      return new LightObject(node);
    case 'camera':
      return new CameraObject(node);
  }
}

const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _q1 = new Quaternion();
const _q2 = new Quaternion();
