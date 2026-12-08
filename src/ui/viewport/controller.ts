import {
  Box3,
  Camera,
  MathUtils,
  Matrix4,
  type Mesh,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  Quaternion,
  Sphere,
  Vector2,
  Vector3,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { AssetNode, BonePose, CameraNode, FigureNode, JointId, Pose, ProjectDoc, SavedView, Vec3 } from '../../core/types';
import { getParentWorldMatrix, getWorldMatrix, isEffectivelyLocked, topLevelIds } from '../../core/document';
import { fromQuaternion, fromVector3, lookAtQuat } from '../../core/math';
import { FigureSkeleton } from '../../core/figure/skeleton';
import { clampJointRotation } from '../../core/figure/limits';
import { withJointRotation } from '../../core/figure/pose';
import { withBoneRotation } from '../../core/assets/bones';
import { LIMBS, limbOfEndJoint } from '../../core/figure/rig';
import { frameToTime, lastFrame, timeToFrame } from '../../core/timeline';
import { Engine, MAX_PIXEL_RATIO, type ViewRect } from '../../engine/engine';
import { AssetObject } from '../../engine/nodes';
import type { AssetFileStore } from '../../storage/idb';
import {
  beginTransaction,
  clearSelection,
  endTransaction,
  evaluatedDoc,
  isPosable,
  select,
  selectionWithDescendants,
  setPlaying,
  setPoseMode,
  setSub,
  setTime,
  updateNode,
  useStore,
  writeChannels,
  type AppState,
  type ChannelWrite,
} from '../../state/store';

export interface CssRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ViewportLayout {
  /** Bereich der Hauptansicht innerhalb des Viewports (CSS-Pixel). */
  frame: CssRect;
  /** Bereich der kleinen Ausgabevorschau oder null. */
  preview: CssRect | null;
  /** true, wenn die Hauptansicht durch die Ausgabekamera blickt. */
  cameraView: boolean;
}

export type EditorViewPreset = 'perspective' | 'front' | 'back' | 'left' | 'right' | 'top';

const VIEW_BACKGROUND = '#14161a';
const _scratch = new FigureSkeleton();

/**
 * Entfernt die gespiegelten Griffe (Pfeile bzw. Würfel in negativer Achsrichtung) aus dem
 * Verschiebe- und Skaliergizmo. Übrig bleibt pro Achse genau ein Griff – das ist ruhiger
 * und eindeutiger als die Standarddarstellung von three.js.
 */
function simplifyGizmo(gizmo: TransformControls): void {
  const root = (gizmo as unknown as { _gizmo?: { gizmo?: Record<string, Object3D>; picker?: Record<string, Object3D> } })._gizmo;
  if (!root) return;
  const center = new Vector3();
  for (const group of [root.gizmo, root.picker]) {
    for (const mode of ['translate', 'scale']) {
      const parent = group?.[mode];
      if (!parent) continue;
      for (const child of [...parent.children]) {
        if (child.name !== 'X' && child.name !== 'Y' && child.name !== 'Z') continue;
        const geometry = (child as Mesh).geometry;
        if (!geometry) continue;
        geometry.computeBoundingBox();
        geometry.boundingBox?.getCenter(center);
        const along = child.name === 'X' ? center.x : child.name === 'Y' ? center.y : center.z;
        if (along < -0.2) parent.remove(child);
      }
    }
  }
}

/**
 * Verbindet Zustandsspeicher und Engine: Bildschleife, Navigation, Auswahl per Klick,
 * Transformations-Gizmo, Pose-Griffe mit IK und die Steuerung der Ausgabekamera.
 */
export class ViewportController {
  readonly engine: Engine;
  layout: ViewportLayout = { frame: { left: 0, top: 0, width: 1, height: 1 }, preview: null, cameraView: false };

  private readonly perspective = new PerspectiveCamera(42, 1, 0.05, 2000);
  private readonly orthographic = new OrthographicCamera(-1, 1, 1, -1, -500, 2000);
  private editorCamera: PerspectiveCamera | OrthographicCamera = this.perspective;
  private viewCamera: Camera = this.perspective;
  private readonly orbit: OrbitControls;
  private readonly navCamera = new PerspectiveCamera(40, 1, 0.05, 2000);
  private readonly navOrbit: OrbitControls;
  private readonly gizmo: TransformControls;
  private readonly proxy = new Object3D();
  private readonly layoutListeners = new Set<(l: ViewportLayout) => void>();
  private readonly cleanup: (() => void)[] = [];
  private raf = 0;
  private dirty = true;
  private disposed = false;
  private size = { width: 1, height: 1 };
  private lastFocusRequest = 0;

  // Wiedergabe
  private playAnchor = 0;
  private playTime = -1;

  // Gizmo-Zustand
  private gizmoDrag: GizmoDrag | null = null;
  private navDrag: { position: Vec3; target: Vec3; distance: number; orthoHeight: number } | null = null;
  private navSyncKey = '';
  private navSyncing = false;
  private suspended = false;

  // Klick / direktes Ziehen
  private pointer: { x: number; y: number; id: number; moved: boolean; handle: PoseHandle | null } | null = null;
  private handleDrag: HandleDrag | null = null;
  /** Überfahrener Pose-Griff: Gelenk einer Figur oder Knochenname eines Modells. */
  private hoverJoint: string | null = null;
  private lastClick = { time: 0, nodeId: '' };

  constructor(
    private readonly container: HTMLElement,
    canvas: HTMLCanvasElement,
    private readonly surface: HTMLElement,
    storage: AssetFileStore,
  ) {
    this.engine = new Engine(canvas, storage);
    this.perspective.position.set(4.4, 2.5, 6.4);

    // Eigene Zeiger-Ereignisse zuerst registrieren (Capture), damit Pose-Griffe Vorrang vor der Navigation haben.
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, capture = false) => {
      surface.addEventListener(type, fn, { capture });
      this.cleanup.push(() => surface.removeEventListener(type, fn, { capture }));
    };
    on('pointerdown', this.onPointerDown, true);
    on('pointermove', this.onPointerMove);
    on('pointerup', this.onPointerUp);
    on('pointercancel', this.onPointerUp);
    on('dblclick', this.onDoubleClick);
    on('contextmenu', (e) => e.preventDefault());

    this.orbit = new OrbitControls(this.perspective, surface);
    this.orbit.target.set(0, 0.95, 0);
    this.orbit.zoomToCursor = true;
    this.orbit.minDistance = 0.15;
    this.orbit.maxDistance = 400;
    this.orbit.update();
    this.orbit.addEventListener('change', this.invalidate);

    this.navOrbit = new OrbitControls(this.navCamera, surface);
    this.navOrbit.enabled = false;
    this.navOrbit.minDistance = 0.1;
    this.navOrbit.addEventListener('start', this.onNavStart);
    this.navOrbit.addEventListener('change', this.onNavChange);
    this.navOrbit.addEventListener('end', this.onNavEnd);

    this.gizmo = new TransformControls(this.perspective, surface);
    this.gizmo.setSize(0.85);
    simplifyGizmo(this.gizmo);
    this.engine.overlay.scene.add(this.proxy);
    this.engine.overlay.scene.add(this.gizmo.getHelper());
    this.gizmo.attach(this.proxy);
    this.gizmo.addEventListener('dragging-changed', (e) => {
      const dragging = !!(e as unknown as { value: boolean }).value;
      this.orbit.enabled = !dragging && !this.layout.cameraView;
      if (dragging) this.navOrbit.enabled = false;
    });
    this.gizmo.addEventListener('mouseDown', this.onGizmoStart);
    this.gizmo.addEventListener('objectChange', this.onGizmoChange);
    this.gizmo.addEventListener('mouseUp', this.onGizmoEnd);
    this.gizmo.addEventListener('change', this.invalidate);

    const observer = new ResizeObserver(() => this.resize());
    observer.observe(container);
    this.cleanup.push(() => observer.disconnect());
    this.cleanup.push(useStore.subscribe(this.invalidate));
    this.cleanup.push(this.engine.assets.onChange(this.invalidate));
    this.resize();
    this.raf = requestAnimationFrame(this.loop);
  }

  // -------------------------------------------------------------------------
  // Öffentliche Schnittstelle
  // -------------------------------------------------------------------------

  readonly invalidate = (): void => {
    this.dirty = true;
  };

  onLayout(listener: (l: ViewportLayout) => void): () => void {
    this.layoutListeners.add(listener);
    listener(this.layout);
    return () => this.layoutListeners.delete(listener);
  }

  /** Kamera, mit der die Hauptansicht gerade gezeichnet wird. */
  get currentCamera(): Camera {
    return this.viewCamera;
  }

  setEditorView(preset: EditorViewPreset): void {
    const target = this.orbit.target;
    const distance = Math.max(1.5, this.editorCamera.position.distanceTo(target));
    if (preset === 'perspective') {
      if (this.editorCamera !== this.perspective) {
        this.perspective.position.copy(this.orthographic.position).sub(target).setLength(distance).add(target);
        this.perspective.quaternion.copy(this.orthographic.quaternion);
        this.useEditorCamera(this.perspective);
      }
      this.invalidate();
      return;
    }
    const dirs: Record<Exclude<EditorViewPreset, 'perspective'>, [number, number, number]> = {
      front: [0, 0, 1],
      back: [0, 0, -1],
      left: [1, 0, 0],
      right: [-1, 0, 0],
      top: [0, 1, 0.0001],
    };
    const d = dirs[preset];
    this.setOrthoSize(distance);
    this.orthographic.position.set(d[0], d[1], d[2]).normalize().multiplyScalar(Math.max(distance, 50)).add(target);
    this.orthographic.up.set(0, 1, 0);
    this.orthographic.lookAt(target);
    this.orthographic.zoom = 1;
    this.useEditorCamera(this.orthographic);
    this.invalidate();
  }

  /** Wechselt zwischen perspektivischer und orthografischer Editoransicht (gleicher Blickwinkel). */
  toggleOrthographic(): void {
    const target = this.orbit.target;
    if (this.editorCamera === this.perspective) {
      const distance = this.perspective.position.distanceTo(target);
      this.setOrthoSize(distance);
      this.orthographic.position.copy(this.perspective.position).sub(target).setLength(Math.max(distance, 50)).add(target);
      this.orthographic.quaternion.copy(this.perspective.quaternion);
      this.orthographic.zoom = 1;
      this.useEditorCamera(this.orthographic);
    } else {
      this.setEditorView('perspective');
    }
    this.invalidate();
  }

  get isOrthographic(): boolean {
    return this.editorCamera === this.orthographic;
  }

  private setOrthoSize(distance: number): void {
    const half = distance * Math.tan(MathUtils.degToRad(this.perspective.fov / 2));
    const aspect = this.layout.frame.width / Math.max(1, this.layout.frame.height);
    this.orthographic.top = half;
    this.orthographic.bottom = -half;
    this.orthographic.left = -half * aspect;
    this.orthographic.right = half * aspect;
    this.orthographic.updateProjectionMatrix();
  }

  private useEditorCamera(camera: PerspectiveCamera | OrthographicCamera): void {
    this.editorCamera = camera;
    this.orbit.object = camera;
    this.orbit.update();
  }

  /** Richtet die Editoransicht auf die Auswahl (oder die ganze Szene) aus. */
  focusSelection(): void {
    const s = useStore.getState();
    // Gerade erst hinzugefügte Objekte müssen in der Engine angekommen sein, damit ihre Ausdehnung bekannt ist.
    this.engine.applyDocument(evaluatedDoc(s), s.time);
    const box = new Box3();
    const ids = s.selection.length > 0 ? [...selectionWithDescendants(s.doc, s.selection)] : undefined;
    this.engine.sync.computeBounds(box, ids);
    if (box.isEmpty()) {
      // Lichter, Kameras oder leere Gruppen: auf den Ursprung der Auswahl zielen.
      const doc = evaluatedDoc(s);
      for (const id of s.selection) {
        if (!doc.nodes[id]) continue;
        const m = getWorldMatrix(doc, id);
        box.expandByPoint(new Vector3().setFromMatrixPosition(m));
      }
      if (box.isEmpty()) box.set(new Vector3(-1, 0, -1), new Vector3(1, 1.8, 1));
      box.expandByScalar(0.5);
    }
    const sphere = box.getBoundingSphere(new Sphere());
    const radius = Math.max(0.25, sphere.radius);
    const direction = this.editorCamera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(sphere.center);
    if (this.editorCamera === this.perspective) {
      const distance = (radius / Math.sin(MathUtils.degToRad(this.perspective.fov / 2))) * 1.15;
      this.perspective.position.copy(sphere.center).addScaledVector(direction, distance);
    } else {
      this.orthographic.position.copy(sphere.center).addScaledVector(direction, Math.max(50, radius * 4));
      this.setOrthoSize(radius * 2.6);
      this.orthographic.zoom = 1;
      this.orthographic.updateProjectionMatrix();
    }
    this.orbit.update();
    this.invalidate();
  }

  /** Punkt auf dem Boden in der Mitte der aktuellen Ansicht (für neue Objekte). */
  viewCenterOnGround(): Vec3 {
    const p = this.engine.groundPoint(this.viewCamera, { x: 0, y: -0.15 });
    if (!p || p.length() > 60) return [0, 0, 0];
    return [Math.round(p.x * 10) / 10, 0, Math.round(p.z * 10) / 10];
  }

  getEditorView(): SavedView {
    return {
      id: 'view_current',
      name: 'Editoransicht',
      position: fromVector3(this.editorCamera.position),
      target: fromVector3(this.orbit.target),
      orthographic: this.editorCamera === this.orthographic,
      zoom: this.editorCamera === this.orthographic ? (this.orthographic.top - this.orthographic.bottom) / this.orthographic.zoom : this.perspective.fov,
    };
  }

  applyEditorView(view: SavedView | null): void {
    if (!view) {
      this.perspective.position.set(4.4, 2.5, 6.4);
      this.orbit.target.set(0, 0.95, 0);
      this.useEditorCamera(this.perspective);
      this.invalidate();
      return;
    }
    this.orbit.target.set(view.target[0], view.target[1], view.target[2]);
    if (view.orthographic) {
      const half = view.zoom / 2;
      const aspect = this.layout.frame.width / Math.max(1, this.layout.frame.height);
      this.orthographic.top = half;
      this.orthographic.bottom = -half;
      this.orthographic.left = -half * aspect;
      this.orthographic.right = half * aspect;
      this.orthographic.zoom = 1;
      this.orthographic.position.set(view.position[0], view.position[1], view.position[2]);
      this.orthographic.updateProjectionMatrix();
      this.useEditorCamera(this.orthographic);
    } else {
      this.perspective.position.set(view.position[0], view.position[1], view.position[2]);
      this.useEditorCamera(this.perspective);
    }
    this.invalidate();
  }

  /**
   * Setzt die gewählten Knoten auf den Boden (tiefster Punkt auf Höhe 0).
   * Arbeitet mit der tatsächlich dargestellten Geometrie.
   */
  dropToGround(): void {
    const s = useStore.getState();
    const doc = evaluatedDoc(s);
    const top = topLevelIds(doc, s.selection).filter((id) => !isEffectivelyLocked(doc, id));
    const writes: ChannelWrite[] = [];
    for (const id of top) {
      const object = this.engine.sync.getObject(id);
      const node = doc.nodes[id];
      if (!object || !node) continue;
      const box = new Box3().setFromObject(object.root, true);
      if (box.isEmpty() || Math.abs(box.min.y) < 1e-5) continue;
      const world = getWorldMatrix(doc, id);
      world.elements[13] -= box.min.y;
      const local = new Matrix4().copy(getParentWorldMatrix(doc, id)).invert().multiply(world);
      writes.push({ nodeId: id, channel: 'position', value: fromVector3(new Vector3().setFromMatrixPosition(local)) });
    }
    if (writes.length > 0) writeChannels('Auf Boden setzen', writes);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const fn of this.cleanup) fn();
    this.gizmo.detach();
    this.gizmo.dispose();
    this.orbit.dispose();
    this.navOrbit.dispose();
    this.engine.dispose();
    this.layoutListeners.clear();
  }

  // -------------------------------------------------------------------------
  // Bildschleife
  // -------------------------------------------------------------------------

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.size = { width, height };
    this.invalidate();
  }

  /**
   * Hält das Zeichnen des Viewports an (während eines Exports gehört die Engine allein dem
   * Exporter). Beim Fortsetzen wird der aktuelle Editorzustand wiederhergestellt.
   */
  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    if (!suspended) this.invalidate();
  }

  private readonly loop = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const s = useStore.getState();
    if (s.playing) this.advancePlayback(s, now);
    else this.playTime = -1;
    if (s.focusRequest !== this.lastFocusRequest) {
      this.lastFocusRequest = s.focusRequest;
      this.focusSelection();
    }
    if (!this.dirty || this.suspended) return;
    this.dirty = false;
    try {
      this.render(useStore.getState());
    } catch (e) {
      console.error('Fehler beim Zeichnen des Viewports', e);
    }
  };

  private advancePlayback(s: AppState, now: number): void {
    const { fps, loop } = s.doc.timeline;
    const last = lastFrame(s.doc.timeline);
    if (this.playTime !== s.time) {
      // Start oder Sprung von außen (Scrubben): Uhr neu verankern.
      this.playAnchor = now - s.time * 1000;
    }
    let frame = Math.floor(((now - this.playAnchor) / 1000) * fps + 1e-6);
    if (frame > last) {
      if (loop && last > 0) {
        this.playAnchor = now;
        frame = 0;
      } else {
        frame = last;
        setPlaying(false);
      }
    }
    if (frame !== timeToFrame(s.time, fps)) setTime(frameToTime(frame, fps));
    this.playTime = useStore.getState().time;
  }

  private computeLayout(s: AppState, doc: ProjectDoc): ViewportLayout {
    const { width: W, height: H } = this.size;
    const aspect = doc.output.width / Math.max(1, doc.output.height);
    const hasCamera = !!this.engine.sync.getCamera(doc.activeCameraId);
    const cameraView = s.viewMode === 'camera' && hasCamera;
    let frame: CssRect = { left: 0, top: 0, width: W, height: H };
    let preview: CssRect | null = null;
    if (cameraView) {
      const marginX = 24;
      const top = 54;
      const bottom = 26;
      const availW = Math.max(40, W - marginX * 2);
      const availH = Math.max(40, H - top - bottom);
      const w = Math.min(availW, availH * aspect);
      const h = w / aspect;
      frame = { left: Math.round((W - w) / 2), top: Math.round(top + (availH - h) / 2), width: Math.round(w), height: Math.round(h) };
    } else if (s.view.preview && hasCamera) {
      let w = Math.min(340, Math.max(190, W * 0.25));
      let h = w / aspect;
      const maxH = Math.max(110, H * 0.36);
      if (h > maxH) {
        h = maxH;
        w = h * aspect;
      }
      preview = { left: Math.round(W - w - 14), top: Math.round(H - h - 14), width: Math.round(w), height: Math.round(h) };
    }
    return { frame, preview, cameraView };
  }

  private toDevice(rect: CssRect, pixelRatio: number): ViewRect {
    return {
      x: Math.round(rect.left * pixelRatio),
      y: Math.round((this.size.height - rect.top - rect.height) * pixelRatio),
      width: Math.max(1, Math.round(rect.width * pixelRatio)),
      height: Math.max(1, Math.round(rect.height * pixelRatio)),
    };
  }

  private render(s: AppState): void {
    const { engine } = this;
    const doc = evaluatedDoc(s);
    engine.applyDocument(doc, s.time);

    const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO[doc.render.quality]);
    const current = engine.renderer.getSize(_v2size);
    if (current.x !== this.size.width || current.y !== this.size.height || engine.renderer.getPixelRatio() !== pixelRatio) {
      engine.setSize(this.size.width, this.size.height, pixelRatio);
    }

    const layout = this.computeLayout(s, doc);
    const changedLayout = JSON.stringify(layout) !== JSON.stringify(this.layout);
    this.layout = layout;
    if (changedLayout) {
      const f = layout.frame;
      Object.assign(this.surface.style, { left: `${f.left}px`, top: `${f.top}px`, width: `${f.width}px`, height: `${f.height}px` });
      for (const listener of this.layoutListeners) listener(layout);
    }

    const outputAspect = doc.output.width / Math.max(1, doc.output.height);
    const cameraObject = engine.sync.getCamera(doc.activeCameraId);
    const frameAspect = layout.frame.width / Math.max(1, layout.frame.height);
    let viewDistance: number;
    if (layout.cameraView && cameraObject) {
      this.viewCamera = cameraObject.getCamera(outputAspect);
      const node = cameraObject.node;
      viewDistance = Math.hypot(node.target[0] - node.transform.position[0], node.target[1] - node.transform.position[1], node.target[2] - node.transform.position[2]);
    } else {
      if (this.editorCamera === this.perspective) {
        if (Math.abs(this.perspective.aspect - frameAspect) > 1e-6) {
          this.perspective.aspect = frameAspect;
          this.perspective.updateProjectionMatrix();
        }
      } else {
        const half = (this.orthographic.top - this.orthographic.bottom) / 2;
        this.orthographic.left = -half * frameAspect;
        this.orthographic.right = half * frameAspect;
        this.orthographic.updateProjectionMatrix();
      }
      this.editorCamera.updateMatrixWorld();
      this.viewCamera = this.editorCamera;
      viewDistance = this.editorCamera.position.distanceTo(this.orbit.target);
      if (this.editorCamera === this.orthographic) viewDistance = (this.orthographic.top - this.orthographic.bottom) / this.orthographic.zoom;
    }
    this.orbit.enabled = !layout.cameraView && !this.gizmo.dragging && !this.handleDrag;
    this.updateNavigation(s, doc, layout);
    this.updateGizmo(s, doc);

    const poseNode = s.poseMode && s.selection.length === 1 ? doc.nodes[s.selection[0]] : null;
    const poseFigureId = poseNode?.type === 'figure' ? poseNode.id : null;
    const poseAssetId = poseNode?.type === 'asset' && isPosable(doc, poseNode) ? poseNode.id : null;
    engine.overlay.update(
      engine.sync,
      {
        doc,
        selection: new Set(s.selection),
        viewCameraId: layout.cameraView ? doc.activeCameraId : null,
        showGrid: s.view.grid,
        showAxes: s.view.axes,
        showSkeleton: s.view.skeleton,
        showHelpers: s.view.helpers,
        poseFigureId,
        poseAssetId,
        selectedJoint: s.sub?.kind === 'joint' ? s.sub.joint : s.sub?.kind === 'bone' ? s.sub.bone : null,
        hoverJoint: this.hoverJoint,
        targetSelectedId: s.sub?.kind === 'cameraTarget' ? s.sub.nodeId : null,
        outputAspect,
      },
      this.viewCamera,
      layout.frame.height,
      viewDistance,
    );

    engine.prepare();
    engine.clearScreen(VIEW_BACKGROUND);
    engine.renderView({
      camera: this.viewCamera,
      rect: this.toDevice(layout.frame, pixelRatio),
      slot: 'view',
      overlay: true,
      outlineIds: poseFigureId || poseAssetId ? null : selectionWithDescendants(doc, s.selection),
    });
    if (layout.preview && cameraObject) {
      engine.renderView({ camera: cameraObject.getCamera(outputAspect), rect: this.toDevice(layout.preview, pixelRatio), slot: 'preview', overlay: false });
    }
  }

  // -------------------------------------------------------------------------
  // Ausgabekamera mit der Maus führen (nur Kameraansicht, nur wenn ausdrücklich aktiviert)
  // -------------------------------------------------------------------------

  private activeCameraNode(doc: ProjectDoc): CameraNode | null {
    const node = doc.activeCameraId ? doc.nodes[doc.activeCameraId] : null;
    return node && node.type === 'camera' ? node : null;
  }

  private updateNavigation(s: AppState, doc: ProjectDoc, layout: ViewportLayout): void {
    const node = this.activeCameraNode(doc);
    const allowed = layout.cameraView && s.cameraControl && !!node && !isEffectivelyLocked(doc, node.id) && !this.gizmo.dragging && !this.handleDrag;
    this.navOrbit.enabled = allowed;
    if (!allowed || !node || this.navDrag) return;
    // Hilfskamera an den aktuellen Stand der Ausgabekamera angleichen.
    const world = getWorldMatrix(doc, node.id);
    const position = new Vector3().setFromMatrixPosition(world);
    const key = `${node.id}|${world.elements.join(',')}|${node.target.join(',')}|${node.fov}`;
    if (key === this.navSyncKey) return;
    this.navSyncKey = key;
    const target = new Vector3();
    if (node.useTarget) target.set(node.target[0], node.target[1], node.target[2]);
    else {
      const forward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().setFromRotationMatrix(world));
      const previous = this.navOrbit.target.clone().sub(position);
      const distance = previous.length() > 0.2 && previous.normalize().dot(forward) > 0.999 ? this.navOrbit.target.distanceTo(position) : 4;
      target.copy(position).addScaledVector(forward, distance);
    }
    this.navCamera.position.copy(position);
    this.navCamera.fov = node.fov;
    this.navCamera.aspect = layout.frame.width / Math.max(1, layout.frame.height);
    this.navCamera.updateProjectionMatrix();
    this.navOrbit.target.copy(target);
    // Das Angleichen selbst darf nicht als Benutzereingabe gelten (sonst entstünde ein zweiter Verlaufsschritt).
    this.navSyncing = true;
    try {
      this.navOrbit.update();
    } finally {
      this.navSyncing = false;
    }
  }

  private readonly onNavStart = (): void => {
    const doc = evaluatedDoc();
    const node = this.activeCameraNode(doc);
    if (!node) return;
    this.navDrag = {
      position: fromVector3(this.navCamera.position),
      target: fromVector3(this.navOrbit.target),
      distance: this.navCamera.position.distanceTo(this.navOrbit.target),
      orthoHeight: node.orthoHeight,
    };
    beginTransaction('Kamera bewegen');
  };

  private readonly onNavChange = (): void => {
    const doc = evaluatedDoc();
    const node = this.activeCameraNode(doc);
    if (!node || !this.navOrbit.enabled || this.navSyncing) return;
    const single = !this.navDrag;
    const start = this.navDrag ?? {
      position: fromVector3(this.navCamera.position),
      target: fromVector3(this.navOrbit.target),
      distance: this.navCamera.position.distanceTo(this.navOrbit.target),
      orthoHeight: node.orthoHeight,
    };
    const parentInverse = getParentWorldMatrix(doc, node.id).invert();
    const local = this.navCamera.position.clone().applyMatrix4(parentInverse);
    const target = fromVector3(this.navOrbit.target);
    const writes: ChannelWrite[] = [{ nodeId: node.id, channel: 'position', value: fromVector3(local) }];
    if (node.useTarget) writes.push({ nodeId: node.id, channel: 'target', value: target });
    else {
      const worldQuat = new Quaternion().fromArray(lookAtQuat(fromVector3(this.navCamera.position), target, 0));
      const parentQuat = new Quaternion().setFromRotationMatrix(getParentWorldMatrix(doc, node.id));
      writes.push({ nodeId: node.id, channel: 'rotation', value: fromQuaternion(parentQuat.invert().multiply(worldQuat)) });
    }
    // Mausrad (ohne Start/Ende-Ereignis) ergibt einen eigenen, zusammengefassten Verlaufsschritt.
    writeChannels('Kamera bewegen', writes, single ? `nav:${node.id}` : undefined);
    if (node.projection === 'orthographic' && start.distance > 1e-6) {
      // Orthografische Kamera: Heranfahren verändert die sichtbare Bildhöhe.
      const distance = this.navCamera.position.distanceTo(this.navOrbit.target);
      const height = Math.max(0.05, start.orthoHeight * (distance / start.distance));
      updateNode<CameraNode>(node.id, 'Kamera bewegen', (n) => {
        n.orthoHeight = height;
      });
    }
    this.navSyncKey = '';
  };

  private readonly onNavEnd = (): void => {
    if (!this.navDrag) return;
    this.navDrag = null;
    endTransaction();
  };

  // -------------------------------------------------------------------------
  // Gizmo
  // -------------------------------------------------------------------------

  private gizmoTarget(s: AppState, doc: ProjectDoc): GizmoTarget | null {
    if (s.sub?.kind === 'cameraTarget') {
      const node = doc.nodes[s.sub.nodeId];
      if (node?.type === 'camera' && node.useTarget && !isEffectivelyLocked(doc, node.id)) return { kind: 'cameraTarget', nodeId: node.id };
      return null;
    }
    if (s.poseMode) {
      if (s.sub?.kind === 'bone') {
        const node = doc.nodes[s.sub.nodeId];
        if (node?.type !== 'asset' || isEffectivelyLocked(doc, node.id)) return null;
        return { kind: 'boneRotate', nodeId: node.id, bone: s.sub.bone };
      }
      if (s.sub?.kind !== 'joint') return null;
      const node = doc.nodes[s.sub.nodeId];
      if (node?.type !== 'figure' || isEffectivelyLocked(doc, node.id)) return null;
      const joint = s.sub.joint;
      const movable = joint === 'pelvis' || limbOfEndJoint(joint) !== null;
      if (s.tool === 'move' && movable) return { kind: 'jointMove', nodeId: node.id, joint };
      return { kind: 'jointRotate', nodeId: node.id, joint };
    }
    if (s.tool === 'select') return null;
    const ids = topLevelIds(doc, s.selection).filter((id) => !isEffectivelyLocked(doc, id));
    if (ids.length === 0) return null;
    const primary = ids.includes(s.selection[s.selection.length - 1]) ? s.selection[s.selection.length - 1] : ids[ids.length - 1];
    return { kind: 'nodes', ids, primary, mode: s.tool === 'move' ? 'translate' : s.tool === 'rotate' ? 'rotate' : 'scale' };
  }

  private updateGizmo(s: AppState, doc: ProjectDoc): void {
    const gizmo = this.gizmo;
    gizmo.camera = this.viewCamera;
    if (this.gizmoDrag) return;
    const target = this.gizmoTarget(s, doc);
    const helper = gizmo.getHelper();
    if (!target) {
      gizmo.enabled = false;
      helper.visible = false;
      return;
    }
    gizmo.enabled = true;
    helper.visible = true;
    const proxy = this.proxy;
    proxy.scale.set(1, 1, 1);
    proxy.quaternion.identity();
    let mode: 'translate' | 'rotate' | 'scale' = 'translate';
    let space: 'local' | 'world' = s.space;
    if (target.kind === 'cameraTarget') {
      const node = doc.nodes[target.nodeId] as CameraNode;
      proxy.position.set(node.target[0], node.target[1], node.target[2]);
      space = 'world';
    } else if (target.kind === 'nodes') {
      const world = getWorldMatrix(doc, target.primary);
      world.decompose(proxy.position, _q, _s);
      mode = target.mode;
      if (mode === 'scale') space = 'local';
      if (space === 'local') proxy.quaternion.copy(_q);
    } else if (target.kind === 'boneRotate') {
      const bone = this.assetBone(target.nodeId, target.bone);
      if (!bone) {
        gizmo.enabled = false;
        helper.visible = false;
        return;
      }
      bone.updateWorldMatrix(true, false);
      bone.matrixWorld.decompose(proxy.position, _q, _s);
      mode = 'rotate';
      if (space === 'local') proxy.quaternion.copy(_q);
    } else {
      const figure = this.engine.sync.getFigure(target.nodeId);
      if (!figure) {
        gizmo.enabled = false;
        helper.visible = false;
        return;
      }
      const bone = figure.skeleton.bones[target.joint];
      bone.updateWorldMatrix(true, false);
      bone.matrixWorld.decompose(proxy.position, _q, _s);
      if (target.kind === 'jointRotate') {
        mode = 'rotate';
        if (space === 'local') proxy.quaternion.copy(_q);
      } else {
        space = 'world';
      }
    }
    proxy.updateMatrixWorld(true);
    if (gizmo.mode !== mode) gizmo.setMode(mode);
    if (gizmo.space !== space) gizmo.setSpace(space);
    gizmo.setSize(target.kind === 'jointRotate' || target.kind === 'boneRotate' ? 0.55 : target.kind === 'jointMove' ? 0.6 : 0.85);
    gizmo.setTranslationSnap(s.snap.enabled ? s.snap.translate : null);
    gizmo.setRotationSnap(s.snap.enabled ? MathUtils.degToRad(s.snap.rotate) : null);
    gizmo.setScaleSnap(s.snap.enabled ? s.snap.scale : null);
  }

  private readonly onGizmoStart = (): void => {
    const s = useStore.getState();
    const doc = evaluatedDoc(s);
    const target = this.gizmoTarget(s, doc);
    if (!target) return;
    this.proxy.updateMatrixWorld(true);
    const drag: GizmoDrag = {
      target,
      startProxy: this.proxy.matrixWorld.clone(),
      startProxyInverse: this.proxy.matrixWorld.clone().invert(),
      startQuat: this.proxy.quaternion.clone(),
      pivot: this.proxy.position.clone(),
      nodes: [],
      figure: null,
      bone: null,
      startWorldQuat: new Quaternion(),
    };
    if (target.kind === 'nodes') {
      for (const id of target.ids) {
        const node = doc.nodes[id];
        drag.nodes.push({
          id,
          world: getWorldMatrix(doc, id),
          parentInverse: getParentWorldMatrix(doc, id).invert(),
          scale: [...node.transform.scale],
          position: [...node.transform.position],
          camera: node.type === 'camera' && node.useTarget ? { target: [...node.target] } : null,
        });
      }
      beginTransaction(target.mode === 'translate' ? 'Verschieben' : target.mode === 'rotate' ? 'Drehen' : 'Skalieren');
    } else if (target.kind === 'cameraTarget') {
      beginTransaction('Zielpunkt verschieben');
    } else if (target.kind === 'boneRotate') {
      drag.bone = this.captureBone(doc, target.nodeId, target.bone);
      if (!drag.bone) return;
      drag.startWorldQuat.copy(drag.bone.worldQuat);
      beginTransaction('Knochen drehen');
    } else {
      drag.figure = this.captureFigure(doc, target.nodeId);
      const object = this.engine.sync.getFigure(target.nodeId);
      if (object) {
        object.skeleton.bones[target.joint].updateWorldMatrix(true, false);
        object.skeleton.bones[target.joint].matrixWorld.decompose(_p, drag.startWorldQuat, _s);
      }
      beginTransaction(target.kind === 'jointRotate' ? 'Gelenk drehen' : target.joint === 'pelvis' ? 'Becken verschieben' : 'Gliedmaße bewegen');
    }
    this.gizmoDrag = drag;
  };

  private readonly onGizmoChange = (): void => {
    const drag = this.gizmoDrag;
    if (!drag) return;
    const proxy = this.proxy;
    proxy.updateMatrixWorld(true);
    const target = drag.target;
    if (target.kind === 'cameraTarget') {
      writeChannels('Zielpunkt verschieben', [{ nodeId: target.nodeId, channel: 'target', value: fromVector3(proxy.position) }]);
      return;
    }
    if (target.kind === 'jointRotate' && drag.figure) {
      this.applyJointRotation(drag.figure, target.joint, this.draggedWorldQuat(drag));
      return;
    }
    if (target.kind === 'boneRotate' && drag.bone) {
      this.applyBoneRotation(drag.bone, this.draggedWorldQuat(drag));
      return;
    }
    if (target.kind === 'jointMove' && drag.figure) {
      this.applyJointMove(drag.figure, target.joint, proxy.position);
      return;
    }
    if (target.kind !== 'nodes') return;
    const writes: ChannelWrite[] = [];
    if (target.mode === 'scale') {
      const s = proxy.scale;
      const rot = drag.startQuat;
      const inv = rot.clone().invert();
      for (const n of drag.nodes) {
        writes.push({ nodeId: n.id, channel: 'scale', value: [n.scale[0] * s.x, n.scale[1] * s.y, n.scale[2] * s.z] });
        if (drag.nodes.length > 1) {
          const start = new Vector3().setFromMatrixPosition(n.world);
          const rel = start.sub(drag.pivot).applyQuaternion(inv).multiply(s).applyQuaternion(rot).add(drag.pivot);
          writes.push({ nodeId: n.id, channel: 'position', value: fromVector3(rel.applyMatrix4(n.parentInverse)) });
        }
      }
    } else {
      const delta = _m1.multiplyMatrices(proxy.matrixWorld, drag.startProxyInverse);
      for (const n of drag.nodes) {
        const local = _m2.multiplyMatrices(delta, n.world).premultiply(n.parentInverse);
        local.decompose(_p, _q, _s);
        writes.push({ nodeId: n.id, channel: 'position', value: fromVector3(_p) });
        if (target.mode === 'rotate') {
          if (n.camera) {
            // Zielkamera: Drehen verlagert den Zielpunkt statt einer eigenen Rotation.
            const world = _m3.multiplyMatrices(delta, n.world);
            const position = new Vector3().setFromMatrixPosition(world);
            const startPosition = new Vector3().setFromMatrixPosition(n.world);
            const offset = new Vector3(n.camera.target[0], n.camera.target[1], n.camera.target[2]).sub(startPosition);
            offset.applyQuaternion(new Quaternion().setFromRotationMatrix(delta));
            writes.push({ nodeId: n.id, channel: 'target', value: fromVector3(position.add(offset)) });
          } else {
            writes.push({ nodeId: n.id, channel: 'rotation', value: fromQuaternion(_q.normalize()) });
          }
        }
      }
    }
    writeChannels('Transformieren', writes);
  };

  private readonly onGizmoEnd = (): void => {
    if (!this.gizmoDrag) return;
    this.gizmoDrag = null;
    endTransaction();
    this.invalidate();
  };

  // -------------------------------------------------------------------------
  // Posieren
  // -------------------------------------------------------------------------

  private captureFigure(doc: ProjectDoc, nodeId: string): FigureDrag | null {
    const node = doc.nodes[nodeId];
    const object = this.engine.sync.getFigure(nodeId);
    if (!node || node.type !== 'figure' || !object) return null;
    object.root.updateWorldMatrix(true, true);
    _scratch.setProportions(node.proportions);
    _scratch.applyPose(node.pose);
    const feet = {
      l: { position: _scratch.getRigPosition('foot_l'), rotation: _scratch.getRigQuaternion('foot_l') },
      r: { position: _scratch.getRigPosition('foot_r'), rotation: _scratch.getRigQuaternion('foot_r') },
    };
    return {
      nodeId,
      node,
      pose: node.pose,
      rigInverse: object.skeleton.rigRoot.matrixWorld.clone().invert(),
      feet,
    };
  }

  /**
   * Neue Weltdrehung des gezogenen Gelenks: die Drehung des Gizmos seit Beginn des Ziehens,
   * angewendet auf die Ausgangsdrehung. Gilt für lokale wie globale Achsen (bei globalen
   * Achsen beginnt das Gizmo ohne Drehung und liefert nur den Unterschied).
   */
  private draggedWorldQuat(drag: GizmoDrag): Quaternion {
    return _qDrag.copy(this.proxy.quaternion).multiply(_qInv.copy(drag.startQuat).invert()).multiply(drag.startWorldQuat).normalize();
  }

  private assetObject(nodeId: string): AssetObject | null {
    const object = this.engine.sync.getObject(nodeId);
    return object instanceof AssetObject && object.instance ? object : null;
  }

  private assetBone(nodeId: string, bone: string): Object3D | null {
    return this.assetObject(nodeId)?.getBone(bone) ?? null;
  }

  private captureBone(doc: ProjectDoc, nodeId: string, boneName: string): BoneDrag | null {
    const node = doc.nodes[nodeId];
    const object = this.assetObject(nodeId);
    const bone = object?.getBone(boneName);
    if (!node || node.type !== 'asset' || !object || !bone || !bone.parent) return null;
    bone.updateWorldMatrix(true, false);
    const worldQuat = new Quaternion();
    bone.matrixWorld.decompose(_p, worldQuat, _s);
    const parentQuat = new Quaternion();
    bone.parent.matrixWorld.decompose(_p, parentQuat, _s);
    const base = object.getBoneBase(boneName);
    if (!base) return null;
    return { nodeId, bone: boneName, pose: (node as AssetNode).bonePose, worldQuat, parentInverse: parentQuat.invert(), baseInverse: base.clone().invert() };
  }

  /** Setzt die Zusatzdrehung so, dass der Knochen die gewünschte Weltdrehung erhält. */
  private applyBoneRotation(bone: BoneDrag, worldQuat: Quaternion): void {
    // lokal = Grundlage · Zusatzdrehung  ⇒  Zusatzdrehung = Grundlage⁻¹ · Eltern⁻¹ · Welt
    const delta = _qInv.copy(bone.baseInverse).multiply(_q.copy(bone.parentInverse)).multiply(worldQuat).normalize();
    writeChannels('Knochen drehen', [{ nodeId: bone.nodeId, channel: 'bones', value: withBoneRotation(bone.pose, bone.bone, fromQuaternion(delta)) }]);
  }

  private applyJointRotation(figure: FigureDrag, joint: JointId, worldQuat: Quaternion): void {
    const object = this.engine.sync.getFigure(figure.nodeId);
    if (!object) return;
    const parent = object.skeleton.bones[joint].parent!;
    parent.updateWorldMatrix(true, false);
    parent.matrixWorld.decompose(_p, _q, _s);
    const local = _q.invert().multiply(worldQuat).normalize();
    let rotation = fromQuaternion(local);
    if (useStore.getState().jointLimits) rotation = clampJointRotation(joint, rotation);
    writeChannels('Gelenk drehen', [{ nodeId: figure.nodeId, channel: 'pose', value: withJointRotation(figure.pose, joint, rotation) }]);
  }

  /** Verschiebt Hand/Fuß per IK oder das Becken (optional mit fixierten Füßen). */
  private applyJointMove(figure: FigureDrag, joint: JointId, worldPosition: Vector3): void {
    const state = useStore.getState();
    const target = worldPosition.clone().applyMatrix4(figure.rigInverse);
    _scratch.setProportions(figure.node.proportions);
    _scratch.applyPose(figure.pose);
    let pose: Pose;
    if (joint === 'pelvis') {
      const rest = _scratch.metrics.offsets.pelvis;
      const moved: Pose = { joints: figure.pose.joints, rootOffset: [target.x - rest[0], target.y - rest[1], target.z - rest[2]] };
      if (state.pinFeet) {
        _scratch.applyPose(moved);
        _scratch.solveLimb('leg_l', figure.feet.l.position, { keepEndRotation: figure.feet.l.rotation, respectLimits: state.jointLimits });
        _scratch.solveLimb('leg_r', figure.feet.r.position, { keepEndRotation: figure.feet.r.rotation, respectLimits: state.jointLimits });
        pose = _scratch.readPose();
      } else {
        pose = moved;
      }
    } else {
      const limb = limbOfEndJoint(joint);
      if (!limb) return;
      const keep = _scratch.getRigQuaternion(LIMBS[limb].end);
      _scratch.solveLimb(limb, target, { keepEndRotation: keep, respectLimits: state.jointLimits });
      pose = _scratch.readPose();
    }
    writeChannels('Pose ändern', [{ nodeId: figure.nodeId, channel: 'pose', value: pose }]);
  }

  // -------------------------------------------------------------------------
  // Zeiger
  // -------------------------------------------------------------------------

  private ndc(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.surface.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1, y: -((e.clientY - r.top) / Math.max(1, r.height)) * 2 + 1 };
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const s = useStore.getState();
    let handle: PoseHandle | null = null;
    if (s.poseMode) {
      const hit = this.engine.pick(this.viewCamera, this.ndc(e), true);
      if (hit?.type === 'joint' || hit?.type === 'bone') {
        handle = hit.type === 'joint' ? { kind: 'joint', joint: hit.joint } : { kind: 'bone', bone: hit.bone };
        // Gelenkgriffe haben Vorrang vor Drehringen und Navigation: Für diese Geste beides sperren.
        // (Dieser Listener läuft in der Capture-Phase und damit vor dem des Gizmos.)
        this.gizmo.enabled = false;
        this.gizmo.axis = null;
        this.orbit.enabled = false;
        this.navOrbit.enabled = false;
      }
    }
    this.pointer = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, handle };
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const s = useStore.getState();
    const p = this.pointer;
    if (p && p.id === e.pointerId && !p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 4) {
      p.moved = true;
      if (p.handle?.kind === 'joint' && !this.gizmo.dragging) this.startHandleDrag(s, p.handle.joint, e);
    }
    if (this.handleDrag) {
      const ray = this.engine.rayFrom(this.viewCamera, this.ndc(e));
      const point = ray.intersectPlane(this.handleDrag.plane, new Vector3());
      if (point) this.applyJointMove(this.handleDrag.figure, this.handleDrag.joint, point);
      return;
    }
    if (s.poseMode && !p) {
      const hit = this.engine.pick(this.viewCamera, this.ndc(e), true);
      const joint = hit?.type === 'joint' ? hit.joint : hit?.type === 'bone' ? hit.bone : null;
      // Über einem Griff reagiert das Gizmo nicht (sein Hover-Listener läuft nach diesem).
      if (joint) {
        this.gizmo.enabled = false;
        if (this.gizmo.axis) {
          this.gizmo.axis = null;
          this.invalidate();
        }
      } else {
        this.gizmo.enabled = this.gizmo.getHelper().visible;
      }
      if (joint !== this.hoverJoint) {
        this.hoverJoint = joint;
        this.surface.style.cursor = joint ? 'pointer' : '';
        this.invalidate();
      }
    } else if (!s.poseMode && this.hoverJoint) {
      this.hoverJoint = null;
      this.surface.style.cursor = '';
    }
  };

  private startHandleDrag(s: AppState, joint: JointId, e: PointerEvent): void {
    const movable = joint === 'pelvis' || limbOfEndJoint(joint) !== null;
    const nodeId = s.selection[0];
    if (!movable || !nodeId) return;
    const doc = evaluatedDoc(s);
    if (isEffectivelyLocked(doc, nodeId)) return;
    const figure = this.captureFigure(doc, nodeId);
    const object = this.engine.sync.getFigure(nodeId);
    if (!figure || !object) return;
    const origin = new Vector3().setFromMatrixPosition(object.skeleton.bones[joint].matrixWorld);
    const normal = new Vector3();
    this.viewCamera.getWorldDirection(normal);
    this.handleDrag = { joint, figure, plane: new Plane().setFromNormalAndCoplanarPoint(normal, origin) };
    setSub({ kind: 'joint', nodeId, joint });
    beginTransaction(joint === 'pelvis' ? 'Becken verschieben' : 'Gliedmaße bewegen');
    try {
      this.surface.setPointerCapture(e.pointerId);
    } catch {
      // ohne Zeigerbindung funktioniert das Ziehen weiterhin innerhalb der Fläche
    }
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    const p = this.pointer;
    this.pointer = null;
    if (this.handleDrag) {
      this.handleDrag = null;
      endTransaction();
      this.invalidate();
      return;
    }
    if (!p || p.id !== e.pointerId || e.button !== 0) return;
    this.invalidate();
    if (p.moved || this.gizmo.dragging || this.gizmoDrag) return;
    // Ein Klick auf eine Gizmo-Achse ohne Bewegung ist keine Auswahl.
    if (this.gizmo.enabled && this.gizmo.axis) return;
    this.handleClick(e);
  };

  private handleClick(e: PointerEvent): void {
    const s = useStore.getState();
    const hit = this.engine.pick(this.viewCamera, this.ndc(e), s.poseMode);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!hit) {
      if (s.poseMode) setSub(null);
      else if (!additive) clearSelection();
      return;
    }
    if (hit.type === 'joint') {
      setSub({ kind: 'joint', nodeId: s.selection[0], joint: hit.joint });
      return;
    }
    if (hit.type === 'bone') {
      setSub({ kind: 'bone', nodeId: s.selection[0], bone: hit.bone });
      return;
    }
    if (hit.type === 'cameraTarget') {
      setSub({ kind: 'cameraTarget', nodeId: hit.nodeId });
      if (s.tool === 'select') useStore.setState({ tool: 'move' });
      return;
    }
    const doc = s.doc;
    let id = hit.nodeId;
    if (s.poseMode) {
      if (id === s.selection[0]) return;
      if (isPosable(doc, doc.nodes[id])) {
        select([id]);
        setPoseMode(true);
        return;
      }
      setPoseMode(false);
    }
    if (additive) {
      select([id], 'toggle');
      return;
    }
    // Erneuter Klick auf das bereits allein gewählte Objekt wählt die übergeordnete Gruppe.
    if (s.selection.length === 1 && s.selection[0] === id) {
      const parentId = doc.nodes[id]?.parentId;
      if (parentId && Date.now() - this.lastClick.time > 350) id = parentId;
    }
    this.lastClick = { time: Date.now(), nodeId: id };
    select([id]);
  }

  private readonly onDoubleClick = (e: MouseEvent): void => {
    const s = useStore.getState();
    const hit = this.engine.pick(this.viewCamera, this.ndc(e), false);
    if (hit?.type !== 'node') return;
    const node = s.doc.nodes[hit.nodeId];
    if (node && isPosable(s.doc, node)) {
      select([node.id]);
      setPoseMode(true);
    } else {
      select([hit.nodeId]);
      this.focusSelection();
    }
  };
}

type GizmoTarget =
  | { kind: 'nodes'; ids: string[]; primary: string; mode: 'translate' | 'rotate' | 'scale' }
  | { kind: 'cameraTarget'; nodeId: string }
  | { kind: 'jointRotate'; nodeId: string; joint: JointId }
  | { kind: 'jointMove'; nodeId: string; joint: JointId }
  | { kind: 'boneRotate'; nodeId: string; bone: string };

type PoseHandle = { kind: 'joint'; joint: JointId } | { kind: 'bone'; bone: string };

interface BoneDrag {
  nodeId: string;
  bone: string;
  /** Knochenpose zu Beginn des Ziehens (ausgewerteter Stand). */
  pose: BonePose;
  worldQuat: Quaternion;
  parentInverse: Quaternion;
  /** Kehrwert der Grundlage (Ruhepose bzw. Clip) in lokalen Koordinaten des Knochens. */
  baseInverse: Quaternion;
}

interface FigureDrag {
  nodeId: string;
  node: FigureNode;
  pose: Pose;
  rigInverse: Matrix4;
  feet: Record<'l' | 'r', { position: Vector3; rotation: Quaternion }>;
}

interface GizmoDrag {
  target: GizmoTarget;
  startProxy: Matrix4;
  startProxyInverse: Matrix4;
  startQuat: Quaternion;
  pivot: Vector3;
  nodes: {
    id: string;
    world: Matrix4;
    parentInverse: Matrix4;
    scale: Vec3;
    position: Vec3;
    camera: { target: Vec3 } | null;
  }[];
  figure: FigureDrag | null;
  bone: BoneDrag | null;
  /** Weltdrehung des Gelenks bzw. Knochens zu Beginn des Ziehens. */
  startWorldQuat: Quaternion;
}

interface HandleDrag {
  joint: JointId;
  figure: FigureDrag;
  plane: Plane;
}

const _m1 = new Matrix4();
const _m2 = new Matrix4();
const _m3 = new Matrix4();
const _p = new Vector3();
const _q = new Quaternion();
const _qDrag = new Quaternion();
const _qInv = new Quaternion();
const _s = new Vector3();
const _v2size = new Vector2();
