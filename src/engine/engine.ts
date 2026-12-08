import {
  Box3,
  Camera,
  Color,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Scene,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  WebGLRenderer,
  type Material,
} from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { JointId, ProjectDoc, QualityLevel } from '../core/types';
import { isEffectivelyLocked } from '../core/document';
import type { AssetFileStore } from '../storage/idb';
import { AssetManager } from './assets/manager';
import { Environment } from './environment';
import {
  DepthMaterials,
  FlatMaterials,
  NormalMaterials,
  SideVariants,
  isSolidForData,
  visitMeshes,
  withMaterialOverride,
} from './materials';
import { COLORS, Overlay } from './overlay';
import { RenderPipeline, createByteTarget, readPixels, type BackgroundSpec } from './pipeline';
import { installSoftShadows } from './shadows';
import { SceneSync } from './sceneSync';

/** Rechteck in Gerätepixeln, Ursprung unten links (OpenGL-Konvention). */
export interface ViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewParams {
  camera: Camera;
  rect: ViewRect;
  slot: string;
  /** Editorhilfen (Raster, Symbole, Griffe) mitzeichnen. */
  overlay: boolean;
  /** Knoten, die eine Auswahlkontur erhalten. */
  outlineIds?: ReadonlySet<string> | null;
}

export type PickResult =
  | { type: 'node'; nodeId: string; point: Vector3; distance: number }
  | { type: 'joint'; joint: JointId; point: Vector3 }
  | { type: 'bone'; bone: string; point: Vector3 }
  | { type: 'cameraTarget'; nodeId: string; point: Vector3 };

/** Rolle der Bodenfläche in einem Daten-Durchlauf, siehe `Engine.groundRole`. */
type GroundRole = 'draw' | 'occlude' | 'hide';

export const MSAA_SAMPLES: Record<QualityLevel, number> = { draft: 0, standard: 4, high: 8 };
export const MAX_PIXEL_RATIO: Record<QualityLevel, number> = { draft: 1, standard: 2, high: 2 };

export function backgroundOf(doc: ProjectDoc): BackgroundSpec {
  const bg = doc.environment.background;
  return bg.mode === 'gradient' ? { top: bg.colorTop, bottom: bg.colorBottom } : { top: bg.color, bottom: bg.color };
}

/**
 * Laufzeit der 3D-Darstellung: Renderer, Szenenabgleich, Umgebung, Editorhilfen und
 * die Render-Durchläufe für Viewport und Export. Kennt weder React noch den Zustandsspeicher.
 */
export class Engine {
  readonly renderer: WebGLRenderer;
  readonly sync: SceneSync;
  readonly overlay = new Overlay();
  readonly env: Environment;
  readonly pipeline: RenderPipeline;
  readonly assets: AssetManager;
  readonly bounds = new Box3();

  private readonly clay = new SideVariants((side) => new MeshStandardMaterial({ side, roughness: 0.82, metalness: 0 }));
  private readonly clayJoint = new SideVariants((side) => new MeshStandardMaterial({ side, roughness: 0.7, metalness: 0 }));
  private readonly flat = new FlatMaterials();
  private readonly depthMaterials = new DepthMaterials();
  private readonly normalMaterials = new NormalMaterials();
  private readonly raycaster = new Raycaster();
  private outlineTarget: WebGLRenderTarget | null = null;
  private preparedVersion = -1;
  private environmentRef: unknown = null;
  private renderRef: unknown = null;
  private clayColor = '';
  private thumbScene: Scene | null = null;
  private thumbTarget: WebGLRenderTarget | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    store: AssetFileStore,
  ) {
    installSoftShadows();
    this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.pipeline = new RenderPipeline(this.renderer);
    this.assets = new AssetManager(store, this.renderer);
    this.assets.thumbnailer = (object, bounds) => this.thumbnail(object, bounds);
    this.sync = new SceneSync(this.assets);
    this.env = new Environment(this.renderer, this.sync.content);
  }

  // -------------------------------------------------------------------------
  // Zustand
  // -------------------------------------------------------------------------

  /** Übernimmt ein (für einen Zeitpunkt ausgewertetes) Dokument. Liefert true bei sichtbarer Änderung. */
  applyDocument(doc: ProjectDoc, time: number): boolean {
    this.assets.ensureLoaded(doc.assets);
    let changed = this.sync.sync(doc, time, this.assets.version);
    if (doc.environment !== this.environmentRef || doc.render !== this.renderRef) {
      this.env.update(doc.environment, doc.render);
      this.renderer.shadowMap.enabled = doc.render.shadows;
      if (doc.render.clayColor !== this.clayColor) {
        this.clayColor = doc.render.clayColor;
        this.clay.forEach((m) => m.color.set(doc.render.clayColor));
        this.clayJoint.forEach((m) => m.color.set(doc.render.clayColor).multiplyScalar(0.62));
      }
      this.environmentRef = doc.environment;
      this.renderRef = doc.render;
      this.preparedVersion = -1;
      changed = true;
    }
    return changed;
  }

  /** Aktualisiert Schattenbereiche und Kontaktschatten, falls sich der Bildinhalt geändert hat. */
  prepare(force = false): void {
    if (!force && this.preparedVersion === this.sync.version) return;
    this.preparedVersion = this.sync.version;
    this.sync.fitShadows();
    this.sync.computeBounds(this.bounds);
    this.env.renderContactShadows(this.bounds);
    this.renderer.shadowMap.needsUpdate = true;
  }

  get doc(): ProjectDoc {
    const doc = this.sync.doc;
    if (!doc) throw new Error('Engine: noch kein Dokument gesetzt');
    return doc;
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
  }

  // -------------------------------------------------------------------------
  // Bildaufbau
  // -------------------------------------------------------------------------

  /** Zeichnet den Bildinhalt in das aktuell gebundene Ziel (berücksichtigt den Ton-Modus). */
  readonly drawContent = (camera: Camera): void => {
    const scene = this.sync.content;
    if (this.doc.render.displayMode !== 'clay') {
      this.renderer.render(scene, camera);
      return;
    }
    withMaterialOverride(
      scene,
      (mesh, _id, original) => {
        if (mesh.userData.keepMaterial) return original;
        if (!isSolidForData(original)) return null;
        return mesh.userData.clayRole === 'joint' ? this.clayJoint.get(original) : this.clay.get(original);
      },
      () => this.renderer.render(scene, camera),
      false,
    );
  };

  /** Leert die gesamte Zeichenfläche (Bereich außerhalb der Ansichten). */
  clearScreen(color: string): void {
    const r = this.renderer;
    r.setRenderTarget(null);
    r.setScissorTest(false);
    const size = r.getSize(_size2);
    r.setViewport(0, 0, size.x, size.y);
    r.setClearColor(color, 1);
    r.clear(true, true, true);
  }

  /** Zeichnet eine Ansicht auf den Bildschirm. */
  renderView(p: ViewParams): void {
    const doc = this.doc;
    const { renderer } = this;
    const width = Math.max(1, Math.round(p.rect.width));
    const height = Math.max(1, Math.round(p.rect.height));
    const ids = p.outlineIds && p.outlineIds.size > 0 ? p.outlineIds : null;
    if (ids) {
      if (!this.outlineTarget) this.outlineTarget = createByteTarget(width, height, this.pipeline.clampSamples(4));
      else if (this.outlineTarget.width !== width || this.outlineTarget.height !== height) this.outlineTarget.setSize(width, height);
    }
    const outlineTarget = ids ? this.outlineTarget : null;
    this.pipeline.render({
      slot: p.slot,
      camera: p.camera,
      width,
      height,
      samples: MSAA_SAMPLES[doc.render.quality],
      output: null,
      screenRect: p.rect,
      background: backgroundOf(doc),
      toneMapping: doc.render.toneMapping,
      exposure: doc.render.exposure,
      outline: outlineTarget ? { mask: outlineTarget.texture, color: COLORS.accent, width: 2 * renderer.getPixelRatio() } : null,
      dither: true,
      draw: (camera) => {
        this.drawContent(camera);
        if (p.overlay) renderer.render(this.overlay.scene, camera);
        if (ids && outlineTarget) {
          // Silhouette der Auswahl; erst nach dem Hauptbild, damit die Schatten vollständig berechnet sind.
          renderer.setRenderTarget(outlineTarget);
          renderer.setViewport(0, 0, width, height);
          renderer.setClearColor(0x000000, 1);
          renderer.clear(true, true, true);
          withMaterialOverride(
            this.sync.content,
            (_mesh, nodeId, original) => (nodeId && ids.has(nodeId) && isSolidForData(original) ? this.flat.get(255, 255, 255, original) : null),
            () => renderer.render(this.sync.content, camera),
          );
        }
      },
    });
  }

  /** RGB-/Beauty-Bild in ein 8-Bit-Ziel (für den Export). */
  renderBeauty(camera: Camera, target: WebGLRenderTarget, transparent: boolean): void {
    const doc = this.doc;
    this.pipeline.render({
      slot: 'export',
      camera,
      width: target.width,
      height: target.height,
      samples: Math.max(4, MSAA_SAMPLES[doc.render.quality]),
      output: target,
      background: transparent ? null : backgroundOf(doc),
      toneMapping: doc.render.toneMapping,
      exposure: doc.render.exposure,
      outline: null,
      dither: false,
      draw: this.drawContent,
    });
  }

  /**
   * Rolle der Bodenfläche in einem Daten-Durchlauf. Grundsatz: Was der Boden im Farbbild verdeckt,
   * verdeckt er in allen Daten-Durchläufen – unabhängig davon, ob er selbst einen Wert erhält.
   * - `draw`: Der Boden erhält wie jedes Objekt den Wert des Durchlaufs.
   * - `occlude`: Der Boden erhält den Hintergrundwert, verdeckt aber, was unter ihm liegt.
   * - `hide`: Der Boden fehlt (kein Boden oder reiner Schattenfänger, der nichts verdeckt).
   */
  private groundRole(wanted: 'value' | 'occluder'): GroundRole {
    const surface = this.env.groundSurface;
    if (surface === 'none') return 'hide';
    if (wanted === 'value') return 'draw';
    return surface === 'solid' ? 'occlude' : 'hide';
  }

  private dataPass(
    camera: Camera,
    target: WebGLRenderTarget,
    clear: [number, number, number],
    ground: GroundRole,
    pick: (mesh: Mesh, nodeId: string | null, original: Material) => Material | null,
  ): void {
    const { renderer } = this;
    const groundMesh = this.env.ground;
    this.env.setDataMode(true, ground !== 'hide');
    this.sync.content.updateMatrixWorld(true);
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    try {
      renderer.setRenderTarget(target);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, target.width, target.height);
      _clear.setRGB(clear[0] / 255, clear[1] / 255, clear[2] / 255, 'srgb-linear');
      renderer.setClearColor(_clear, 1);
      renderer.clear(true, true, true);
      withMaterialOverride(
        this.sync.content,
        (mesh, nodeId, original) => {
          if (mesh !== groundMesh) return pick(mesh, nodeId, original);
          return ground === 'draw' ? pick(mesh, nodeId, original) : this.flat.get(clear[0], clear[1], clear[2], original);
        },
        () => renderer.render(this.sync.content, camera),
      );
    } finally {
      renderer.shadowMap.enabled = shadows;
      this.env.setDataMode(false);
      this.sync.content.updateMatrixWorld(true);
    }
  }

  /**
   * Tiefenbild: lineare Tiefe entlang der Kameraachse, 0 = `near`, 1 = `far`, auf 24 Bit (RGB) verteilt.
   * Der Hintergrund erhält den Wert für `far`. Ohne `includeGround` erhält auch eine deckende
   * Bodenfläche den Hintergrundwert; sie verdeckt aber weiterhin, was unter ihr liegt.
   */
  renderDepth(camera: Camera, target: WebGLRenderTarget, near: number, far: number, includeGround: boolean): void {
    this.depthMaterials.setRange(near, far);
    this.dataPass(camera, target, [255, 255, 255], this.groundRole(includeGround ? 'value' : 'occluder'), (_mesh, _id, original) =>
      isSolidForData(original) ? this.depthMaterials.get(original) : null,
    );
  }

  /**
   * Tiefenbild für den Verdeckungstest des Pose-Durchlaufs: enthält genau das, was im Farbbild
   * verdeckt – also auch eine deckende Bodenfläche, nicht aber einen reinen Schattenfänger.
   */
  renderOcclusionDepth(camera: Camera, target: WebGLRenderTarget, near: number, far: number): void {
    this.depthMaterials.setRange(near, far);
    const ground: GroundRole = this.env.groundSurface === 'solid' ? 'draw' : 'hide';
    this.dataPass(camera, target, [255, 255, 255], ground, (_mesh, _id, original) =>
      isSolidForData(original) ? this.depthMaterials.get(original) : null,
    );
  }

  /** Maske: gewählte Knoten weiß, alles andere schwarz – verdeckende Objekte verdecken auch in der Maske. */
  renderMask(camera: Camera, target: WebGLRenderTarget, ids: ReadonlySet<string>): void {
    this.dataPass(camera, target, [0, 0, 0], this.groundRole('occluder'), (_mesh, nodeId, original) => {
      if (!isSolidForData(original)) return null;
      return nodeId && ids.has(nodeId) ? this.flat.get(255, 255, 255, original) : this.flat.get(0, 0, 0, original);
    });
  }

  /** Objekt-ID-Bild: jede Farbe steht für einen Knoten; Hintergrund und Boden schwarz. */
  renderObjectId(camera: Camera, target: WebGLRenderTarget, colorOf: (nodeId: string) => readonly [number, number, number] | null): void {
    this.dataPass(camera, target, [0, 0, 0], this.groundRole('occluder'), (_mesh, nodeId, original) => {
      if (!isSolidForData(original)) return null;
      const c = nodeId ? colorOf(nodeId) : null;
      return c ? this.flat.get(c[0], c[1], c[2], original) : this.flat.get(0, 0, 0, original);
    });
  }

  /**
   * Kennbild für Konturen und Lineart: wie das Objekt-ID-Bild, die Farbe wird aber je Netz erfragt.
   * So lassen sich neben den Objekten auch Bereiche eines Objekts unterscheiden (Arme, Beine und
   * Rumpf einer Figur, siehe `lineRegion`). Hintergrund und Boden schwarz; der Boden verdeckt.
   */
  renderLineIds(camera: Camera, target: WebGLRenderTarget, colorOf: (nodeId: string, region: number) => readonly [number, number, number] | null): void {
    this.dataPass(camera, target, [0, 0, 0], this.groundRole('occluder'), (mesh, nodeId, original) => {
      if (!isSolidForData(original)) return null;
      const region = typeof mesh.userData.lineRegion === 'number' ? mesh.userData.lineRegion : 0;
      const c = nodeId ? colorOf(nodeId, region) : null;
      return c ? this.flat.get(c[0], c[1], c[2], original) : this.flat.get(0, 0, 0, original);
    });
  }

  /**
   * Normalenbild im Kameraraum: RGB = Normale · 0,5 + 0,5; Hintergrund (128, 128, 255).
   * Für den Boden gilt dasselbe wie beim Tiefenbild.
   */
  renderNormal(camera: Camera, target: WebGLRenderTarget, includeGround: boolean): void {
    this.dataPass(camera, target, [128, 128, 255], this.groundRole(includeGround ? 'value' : 'occluder'), (_mesh, _id, original) =>
      isSolidForData(original) ? this.normalMaterials.get(original) : null,
    );
  }

  readTarget(target: WebGLRenderTarget, out?: Uint8Array): Uint8Array {
    return readPixels(this.renderer, target, out);
  }

  // -------------------------------------------------------------------------
  // Treffer
  // -------------------------------------------------------------------------

  /** Ermittelt, was unter einem Bildpunkt liegt. `ndc` in normierten Gerätekoordinaten (−1 … 1). */
  pick(camera: Camera, ndc: { x: number; y: number }, includeHandles = true): PickResult | null {
    const doc = this.sync.doc;
    if (!doc) return null;
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(_ndc.set(ndc.x, ndc.y), camera);
    if (includeHandles) {
      const handles = this.raycaster.intersectObjects(this.overlay.poseHandles, false);
      if (handles.length > 0) {
        const data = handles[0].object.userData as { jointId?: JointId; boneName?: string };
        if (data.boneName !== undefined) return { type: 'bone', bone: data.boneName, point: handles[0].point.clone() };
        return { type: 'joint', joint: data.jointId as JointId, point: handles[0].point.clone() };
      }
    }
    const proxies = this.raycaster.intersectObjects(this.overlay.pickables as Object3D[], false);
    for (const hit of proxies) {
      const targetOf = hit.object.userData.cameraTargetOf as string | undefined;
      if (targetOf && !isEffectivelyLocked(doc, targetOf)) return { type: 'cameraTarget', nodeId: targetOf, point: hit.point.clone() };
    }
    const meshes: Object3D[] = [];
    const locked = new Map<string, boolean>();
    const isLocked = (id: string): boolean => {
      let v = locked.get(id);
      if (v === undefined) locked.set(id, (v = isEffectivelyLocked(doc, id)));
      return v;
    };
    visitMeshes(this.sync.content, (mesh, nodeId) => {
      if (nodeId && !isLocked(nodeId)) meshes.push(mesh);
    });
    const hits = this.raycaster.intersectObjects(meshes, false);
    let best: PickResult | null = null;
    if (hits.length > 0) {
      const nodeId = this.sync.nodeIdOf(hits[0].object);
      if (nodeId) best = { type: 'node', nodeId, point: hits[0].point.clone(), distance: hits[0].distance };
    }
    for (const hit of proxies) {
      const nodeId = this.sync.nodeIdOf(hit.object);
      if (!nodeId || hit.object.userData.cameraTargetOf || isLocked(nodeId)) continue;
      if (!best || (best.type === 'node' && hit.distance < best.distance)) {
        best = { type: 'node', nodeId, point: hit.point.clone(), distance: hit.distance };
      }
      break;
    }
    return best;
  }

  /** Schnittpunkt des Sehstrahls mit einer waagerechten Ebene (Standard: Boden). */
  groundPoint(camera: Camera, ndc: { x: number; y: number }, height = 0): Vector3 | null {
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(_ndc.set(ndc.x, ndc.y), camera);
    _plane.set(_up, -height);
    const point = this.raycaster.ray.intersectPlane(_plane, new Vector3());
    if (!point || point.distanceTo(this.raycaster.ray.origin) > 500) return null;
    return point;
  }

  /** Sehstrahl durch einen Bildpunkt (für eigene Zieh-Interaktionen). */
  rayFrom(camera: Camera, ndc: { x: number; y: number }) {
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(_ndc.set(ndc.x, ndc.y), camera);
    return this.raycaster.ray;
  }

  // -------------------------------------------------------------------------
  // Vorschaubilder
  // -------------------------------------------------------------------------

  /** Rendert ein kleines Vorschaubild eines Objekts (Data-URL) mit transparentem Hintergrund. */
  thumbnail(source: Object3D, bounds: Box3, size = 192): string | null {
    if (!this.thumbScene) {
      this.thumbScene = new Scene();
      this.thumbScene.environment = this.sync.content.environment;
      this.thumbScene.environmentIntensity = 0.7;
      const key = new DirectionalLight(0xffffff, 2.4);
      key.position.set(2, 4, 3);
      this.thumbScene.add(key, new HemisphereLight(0xffffff, 0x444444, 0.5));
    }
    if (!this.thumbTarget || this.thumbTarget.width !== size) {
      this.thumbTarget?.dispose();
      this.thumbTarget = createByteTarget(size, size, 0, false);
    }
    const scene = this.thumbScene;
    const object = cloneSkinned(source);
    scene.add(object);
    try {
      const sphere = bounds.getBoundingSphere(new Sphere());
      const camera = new PerspectiveCamera(28, 1, 0.01, 1000);
      const distance = (sphere.radius / Math.sin((camera.fov * Math.PI) / 360)) * 1.02;
      camera.position.copy(sphere.center).add(new Vector3(0.75, 0.45, 1).normalize().multiplyScalar(distance));
      camera.near = Math.max(0.001, distance - sphere.radius * 1.5);
      camera.far = distance + sphere.radius * 2;
      camera.lookAt(sphere.center);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      this.pipeline.render({
        slot: 'thumbnail',
        camera,
        width: size,
        height: size,
        samples: 4,
        output: this.thumbTarget,
        background: null,
        toneMapping: 'neutral',
        exposure: 1,
        dither: false,
        draw: (cam) => this.renderer.render(scene, cam),
      });
      const pixels = readPixels(this.renderer, this.thumbTarget);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const image = ctx.createImageData(size, size);
      const row = size * 4;
      for (let y = 0; y < size; y++) image.data.set(pixels.subarray((size - 1 - y) * row, (size - y) * row), y * row);
      ctx.putImageData(image, 0, 0);
      const webp = canvas.toDataURL('image/webp', 0.86);
      return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
    } finally {
      scene.remove(object);
      this.renderer.setRenderTarget(null);
    }
  }

  /** Technische Angaben für den Diagnosebereich. */
  diagnostics(): Record<string, string | number> {
    const gl = this.renderer.getContext();
    const info = this.renderer.info;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      Grafikkarte: ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unbekannt',
      'Max. Texturgröße': this.renderer.capabilities.maxTextureSize,
      'Max. Kantenglättung': this.renderer.capabilities.maxSamples,
      Geometrien: info.memory.geometries,
      Texturen: info.memory.textures,
      'Zeichenaufrufe (letztes Bild)': info.render.calls,
      'Dreiecke (letztes Bild)': info.render.triangles,
      Szenenobjekte: this.sync.objects.size,
    };
  }

  dispose(): void {
    this.sync.dispose();
    this.env.dispose();
    this.overlay.dispose();
    this.assets.dispose();
    this.pipeline.dispose();
    this.clay.dispose();
    this.clayJoint.dispose();
    this.flat.dispose();
    this.depthMaterials.dispose();
    this.normalMaterials.dispose();
    this.outlineTarget?.dispose();
    this.thumbTarget?.dispose();
    this.renderer.dispose();
  }
}

const _ndc = new Vector2();
const _size2 = new Vector2();
const _plane = new Plane();
const _up = new Vector3(0, 1, 0);
const _clear = new Color();
