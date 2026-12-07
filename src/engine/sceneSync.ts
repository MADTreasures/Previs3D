import { Box3, Mesh, Object3D, Scene, Sphere, Vector3 } from 'three';
import type { ProjectDoc, QualityLevel } from '../core/types';
import { orderedNodeIds } from '../core/document';
import {
  AssetObject,
  CameraObject,
  FigureObject,
  LightObject,
  createNodeObject,
  type AnyNodeObject,
  type AssetProvider,
  type SyncContext,
} from './nodes';

/**
 * Gleicht die Three.js-Szene mit dem (bereits für einen Zeitpunkt ausgewerteten) Dokument ab.
 * Unveränderte Knoten werden per Referenzvergleich erkannt und nicht angefasst.
 *
 * `content` enthält ausschließlich Bildinhalt. Editorhilfen liegen in einer eigenen Szene
 * und können dadurch nie in einen Export gelangen.
 */
export class SceneSync {
  readonly content = new Scene();
  readonly objects = new Map<string, AnyNodeObject>();
  /** Wird bei jeder sichtbaren Änderung erhöht. */
  version = 0;

  private lastDoc: ProjectDoc | null = null;
  private lastAssetsVersion = -1;
  private lastQuality: QualityLevel | null = null;
  private lastShadows = true;
  private lastTime = NaN;

  constructor(private readonly assets: AssetProvider) {
    this.content.name = 'Szene';
  }

  sync(doc: ProjectDoc, time: number, assetsVersion: number): boolean {
    const ctx: SyncContext = { doc, time, assets: this.assets, quality: doc.render.quality, shadows: doc.render.shadows };
    let changed = false;
    const last = this.lastDoc;
    const structural =
      !last ||
      last.nodes !== doc.nodes ||
      last.assets !== doc.assets ||
      last.rootIds !== doc.rootIds ||
      assetsVersion !== this.lastAssetsVersion ||
      ctx.quality !== this.lastQuality ||
      ctx.shadows !== this.lastShadows;

    if (structural) {
      for (const [id, object] of this.objects) {
        if (!doc.nodes[id]) {
          object.dispose();
          this.objects.delete(id);
          changed = true;
        }
      }
      for (const id of orderedNodeIds(doc)) {
        const node = doc.nodes[id];
        let object = this.objects.get(id);
        if (!object) {
          object = createNodeObject(node);
          this.objects.set(id, object);
          changed = true;
        }
        if ((object as { needsUpdate(n: unknown, c: SyncContext): boolean }).needsUpdate(node, ctx)) {
          (object as { apply(n: unknown, c: SyncContext): void }).apply(node, ctx);
          changed = true;
        }
        const parentObject = node.parentId ? this.objects.get(node.parentId) : undefined;
        const parent = parentObject ? parentObject.attachPoint(node.parentJoint) : this.content;
        if (object.root.parent !== parent) {
          parent.add(object.root);
          changed = true;
        }
      }
    }

    if (structural || time !== this.lastTime) {
      for (const object of this.objects.values()) {
        if (object instanceof AssetObject) object.tick(ctx);
      }
      changed = true;
    }
    if (changed) {
      for (const object of this.objects.values()) {
        if (object instanceof CameraObject) object.orient();
      }
      this.content.updateMatrixWorld(true);
      this.version++;
    }

    this.lastDoc = doc;
    this.lastAssetsVersion = assetsVersion;
    this.lastQuality = ctx.quality;
    this.lastShadows = ctx.shadows;
    this.lastTime = time;
    return changed;
  }

  get doc(): ProjectDoc | null {
    return this.lastDoc;
  }

  getObject(id: string): AnyNodeObject | undefined {
    return this.objects.get(id);
  }

  getFigure(id: string): FigureObject | null {
    const o = this.objects.get(id);
    return o instanceof FigureObject ? o : null;
  }

  getCamera(id: string | null): CameraObject | null {
    if (!id) return null;
    const o = this.objects.get(id);
    return o instanceof CameraObject ? o : null;
  }

  /** ID des Szenenknotens, zu dem ein Three.js-Objekt gehört. */
  nodeIdOf(object: Object3D | null): string | null {
    let o: Object3D | null = object;
    while (o) {
      const id = o.userData.nodeId as string | undefined;
      if (id) return id;
      o = o.parent;
    }
    return null;
  }

  /** Ausdehnung des Bildinhalts ohne Boden, Lichter und Kameras. */
  computeBounds(out: Box3, ids?: Iterable<string>): Box3 {
    out.makeEmpty();
    const list = ids ? [...ids] : [...this.objects.keys()];
    for (const id of list) {
      const object = this.objects.get(id);
      if (!object || object instanceof LightObject || object instanceof CameraObject) continue;
      if (!ids && !isVisibleInTree(object.root)) continue;
      expandByMeshes(out, object.root, !!ids);
    }
    return out;
  }

  /** Passt die Schattenbereiche aller Richtungslichter an den Bildinhalt an. */
  fitShadows(): void {
    const bounds = this.computeBounds(_box);
    if (bounds.isEmpty()) bounds.set(_v.set(-1, 0, -1), _v2.set(1, 2, 1));
    bounds.getBoundingSphere(_sphere);
    const radius = Math.min(60, Math.max(1.5, _sphere.radius * 1.05));
    for (const object of this.objects.values()) {
      if (object instanceof LightObject) object.fitShadow(_sphere.center, radius);
    }
  }

  dispose(): void {
    for (const object of this.objects.values()) object.dispose();
    this.objects.clear();
    this.lastDoc = null;
  }
}

function isVisibleInTree(object: Object3D): boolean {
  let o: Object3D | null = object;
  while (o) {
    if (!o.visible) return false;
    o = o.parent;
  }
  return true;
}

/**
 * Erweitert `box` um die Meshes eines Knotens. Kindknoten werden nur bei ausdrücklicher
 * Auswahl (`includeChildNodes`) einbezogen, damit nichts doppelt gezählt wird.
 */
function expandByMeshes(box: Box3, root: Object3D, includeChildNodes: boolean): void {
  const stack: Object3D[] = [root];
  while (stack.length > 0) {
    const o = stack.pop()!;
    if (!o.visible) continue;
    if (o !== root && o.userData.nodeId && !includeChildNodes) continue;
    const mesh = o as Mesh;
    if (mesh.isMesh && mesh.geometry) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox && !mesh.geometry.boundingBox.isEmpty()) {
        _tmp.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
        box.union(_tmp);
      }
    }
    for (const c of o.children) stack.push(c);
  }
}

const _box = new Box3();
const _tmp = new Box3();
const _sphere = new Sphere();
const _v = new Vector3();
const _v2 = new Vector3();
