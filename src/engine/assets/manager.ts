import { Bone, Box3, LoadingManager, Mesh, Object3D, SkinnedMesh, Texture, Vector3, WebGLRenderer, type Material } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { AssetFileRef, AssetRecord, Vec3 } from '../../core/types';
import { ID_PREFIX, newId } from '../../core/ids';
import {
  PENDING_FORMATS,
  baseName,
  classifyRig,
  extensionOf,
  listGltfDependencies,
  mimeOf,
  normalizeUri,
  readGlbJson,
  resolveCompanion,
  stripExtension,
} from '../../core/assets/analyze';
import { assetFileKey, normalizeAssetPath } from '../../core/project/package';
import type { AssetFileStore } from '../../storage/idb';
import type { AssetProvider, AssetTemplate } from '../nodes';
import { DEG } from '../../core/math';
import { describeEmbedded, replaceEmbeddedLightsAndCameras, type EmbeddedCount } from './embedded';

export type AssetStatus = 'loading' | 'ready' | 'error';

export interface ImportProgress {
  /** Laufende Nummer und Gesamtzahl der Modelle. */
  index: number;
  total: number;
  fileName: string;
  step: string;
}

export interface ImportOutcome {
  fileName: string;
  record?: AssetRecord;
  error?: string;
  warnings: string[];
}

interface SourceFile {
  name: string;
  path: string;
  file: Blob;
}

interface Entry {
  status: AssetStatus;
  template: AssetTemplate | null;
  error: string | null;
  promise: Promise<void> | null;
}

const VENDOR_BASE = `${import.meta.env.BASE_URL}vendor/`;

/**
 * Lädt GLB/glTF-Dateien aus dem lokalen Speicher, hält je Asset eine Vorlage bereit und
 * übernimmt den Import neuer Dateien (inklusive Begleitdateien wie .bin und Texturen).
 */
export class AssetManager implements AssetProvider {
  /** Erhöht sich, sobald ein Asset fertig geladen wurde oder fehlgeschlagen ist. */
  version = 0;
  thumbnailer: ((object: Object3D, bounds: Box3) => string | null) | null = null;

  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private draco: DRACOLoader | null = null;
  private ktx2: KTX2Loader | null = null;

  constructor(
    private readonly store: AssetFileStore,
    private readonly renderer: WebGLRenderer,
  ) {}

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  getTemplate(assetId: string): AssetTemplate | null {
    return this.entries.get(assetId)?.template ?? null;
  }

  getStatus(assetId: string): AssetStatus | null {
    return this.entries.get(assetId)?.status ?? null;
  }

  getError(assetId: string): string | null {
    return this.entries.get(assetId)?.error ?? null;
  }

  /** Stößt das Laden aller noch nicht geladenen Assets an. */
  ensureLoaded(records: Record<string, AssetRecord>): void {
    for (const id in records) {
      if (!this.entries.has(id)) void this.load(records[id]);
    }
  }

  /** Wartet, bis alle angegebenen Assets geladen (oder fehlgeschlagen) sind. */
  async whenLoaded(records: Record<string, AssetRecord>): Promise<void> {
    this.ensureLoaded(records);
    await Promise.all(Object.keys(records).map((id) => this.entries.get(id)?.promise ?? Promise.resolve()));
  }

  /** Verwirft Vorlagen von Assets, die im Projekt nicht mehr vorkommen. */
  retain(assetIds: ReadonlySet<string>): void {
    for (const [id, entry] of this.entries) {
      if (assetIds.has(id) || entry.status === 'loading') continue;
      if (entry.template) disposeTemplate(entry.template);
      this.entries.delete(id);
    }
  }

  private loader(urls: Map<string, string>): GLTFLoader {
    const manager = new LoadingManager();
    manager.setURLModifier((url) => {
      if (/^(data|blob):/i.test(url)) return url;
      const key = normalizeUri(url).toLowerCase();
      return urls.get(key) ?? urls.get(baseName(key)) ?? url;
    });
    if (!this.draco) {
      this.draco = new DRACOLoader();
      this.draco.setDecoderPath(`${VENDOR_BASE}draco/`);
    }
    if (!this.ktx2) {
      this.ktx2 = new KTX2Loader();
      this.ktx2.setTranscoderPath(`${VENDOR_BASE}basis/`);
      try {
        this.ktx2.detectSupport(this.renderer);
      } catch {
        // Ohne erkannte Texturformate schlagen nur KTX2-Texturen fehl.
      }
    }
    const loader = new GLTFLoader(manager);
    loader.setDRACOLoader(this.draco);
    loader.setKTX2Loader(this.ktx2);
    loader.setMeshoptDecoder(MeshoptDecoder);
    return loader;
  }

  private async parse(root: Blob, companions: Map<string, Blob>): Promise<GLTF> {
    const urls = new Map<string, string>();
    const created: string[] = [];
    for (const [path, blob] of companions) {
      const url = URL.createObjectURL(blob);
      created.push(url);
      urls.set(path.toLowerCase(), url);
      const name = baseName(path).toLowerCase();
      if (!urls.has(name)) urls.set(name, url);
    }
    try {
      const data = await root.arrayBuffer();
      return await this.loader(urls).parseAsync(data, '');
    } finally {
      // Die Daten sind nach dem Einlesen in GPU-/Arbeitsspeicher übernommen; die URLs waren nur Transportmittel.
      for (const url of created) URL.revokeObjectURL(url);
    }
  }

  private buildTemplate(assetId: string, gltf: GLTF): { template: AssetTemplate; embedded: EmbeddedCount } {
    const scene = gltf.scene;
    // Licht und Kameras kommen allein aus der Szene, nie aus einer Modelldatei.
    const embedded = replaceEmbeddedLightsAndCameras(scene);
    scene.updateMatrixWorld(true);
    const bounds = new Box3();
    scene.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      if ((mesh as SkinnedMesh).isSkinnedMesh) (mesh as SkinnedMesh).computeBoundingBox();
      const box = (mesh as SkinnedMesh).isSkinnedMesh ? (mesh as SkinnedMesh).boundingBox : (mesh.geometry.computeBoundingBox(), mesh.geometry.boundingBox);
      if (box && !box.isEmpty()) bounds.union(_box.copy(box).applyMatrix4(mesh.matrixWorld));
    });
    if (bounds.isEmpty()) bounds.set(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1, 0.5));
    const clips = gltf.animations.map((clip, i) => {
      if (!clip.name) clip.name = `Clip ${i + 1}`;
      return clip;
    });
    // Eindeutige Clipnamen, damit die Auswahl im Projekt stabil bleibt.
    const seen = new Map<string, number>();
    for (const clip of clips) {
      const n = seen.get(clip.name) ?? 0;
      seen.set(clip.name, n + 1);
      if (n > 0) clip.name = `${clip.name} (${n + 1})`;
    }
    return { template: { assetId, scene, clips, bounds }, embedded };
  }

  private load(record: AssetRecord): Promise<void> {
    const existing = this.entries.get(record.id);
    if (existing?.promise) return existing.promise;
    const entry: Entry = { status: 'loading', template: null, error: null, promise: null };
    this.entries.set(record.id, entry);
    entry.promise = (async () => {
      try {
        const root = await this.store.get(record.id, record.rootFile);
        if (!root) throw new Error(`Die Datei „${record.rootFile}“ fehlt im lokalen Speicher.`);
        const companions = new Map<string, Blob>();
        const missing: string[] = [];
        for (const file of record.files) {
          if (file.path === record.rootFile) continue;
          const blob = await this.store.get(record.id, file.path);
          if (blob) companions.set(file.path, blob);
          else missing.push(file.path);
        }
        if (missing.length > 0) throw new Error(`Es fehlen Begleitdateien: ${missing.join(', ')}`);
        const gltf = await this.parse(root, companions);
        entry.template = this.buildTemplate(record.id, gltf).template;
        entry.status = 'ready';
      } catch (e) {
        entry.status = 'error';
        entry.error = describeError(e);
      }
      this.notify();
    })();
    return entry.promise;
  }

  /** Größe eines Assets nach Importkorrektur (Meter). */
  computeSize(assetId: string, scale: number, rotation: Vec3): Vec3 | null {
    const template = this.getTemplate(assetId);
    if (!template) return null;
    const helper = new Object3D();
    helper.rotation.set(rotation[0] * DEG, rotation[1] * DEG, rotation[2] * DEG);
    helper.scale.setScalar(scale);
    helper.updateMatrix();
    const size = _box.copy(template.bounds).applyMatrix4(helper.matrix).getSize(new Vector3());
    return [size.x, size.y, size.z];
  }

  /**
   * Importiert Modelle aus einer Dateiauswahl. Jede .glb/.gltf-Datei ergibt ein Asset;
   * alle übrigen Dateien gelten als mögliche Begleitdateien (.bin, Texturen).
   */
  async importFiles(files: readonly File[], onProgress?: (p: ImportProgress) => void): Promise<ImportOutcome[]> {
    const sources: SourceFile[] = files.map((file) => ({
      name: file.name,
      // `relativePath` setzt die Oberfläche bei abgelegten Ordnern (siehe ui/files.ts).
      path: normalizeUri((file as File & { relativePath?: string }).relativePath || file.webkitRelativePath || file.name),
      file,
    }));
    const roots = sources.filter((s) => ['glb', 'gltf'].includes(extensionOf(s.name)));
    const outcomes: ImportOutcome[] = [];
    if (roots.length === 0) {
      const pending = sources.map((s) => PENDING_FORMATS[extensionOf(s.name)]).filter(Boolean);
      const hint =
        pending.length > 0
          ? `${[...new Set(pending)].join(', ')} wird noch nicht unterstützt. Bitte das Modell als GLB oder glTF exportieren.`
          : 'Keine .glb- oder .gltf-Datei gefunden. Begleitdateien (.bin, Texturen) bitte zusammen mit der .gltf-Datei auswählen.';
      return [{ fileName: sources.map((s) => s.name).join(', ') || 'Auswahl', error: hint, warnings: [] }];
    }
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      const report = (step: string) => onProgress?.({ index: i, total: roots.length, fileName: root.name, step });
      outcomes.push(await this.importOne(root, sources, report));
    }
    return outcomes;
  }

  private async importOne(root: SourceFile, all: SourceFile[], report: (step: string) => void): Promise<ImportOutcome> {
    const warnings: string[] = [];
    const id = newId(ID_PREFIX.assetRecord);
    const format = extensionOf(root.name) as 'glb' | 'gltf';
    try {
      report('Datei wird gelesen …');
      const bytes = new Uint8Array(await root.file.arrayBuffer());
      let json: unknown;
      try {
        json = format === 'glb' ? readGlbJson(bytes) : JSON.parse(new TextDecoder().decode(bytes));
      } catch (e) {
        throw new Error(
          format === 'glb'
            ? `Keine gültige GLB-Datei. ${describeError(e)}`
            : 'Die .gltf-Datei enthält kein gültiges JSON. Möglicherweise ist die Datei beschädigt oder unvollständig.',
        );
      }
      const version = (json as { asset?: { version?: string } })?.asset?.version;
      if (version && !String(version).startsWith('2')) {
        throw new Error(`glTF-Version ${version} wird nicht unterstützt. Bitte als glTF 2.0 exportieren.`);
      }

      // Begleitdateien zuordnen
      const dependencies = listGltfDependencies(json);
      const others = all.filter((s) => s !== root && !['glb', 'gltf'].includes(extensionOf(s.name)));
      const companions = new Map<string, Blob>();
      const missing: string[] = [];
      for (const dependency of dependencies) {
        const match = resolveCompanion(dependency, root.path, others);
        if (match) companions.set(dependency, match.file);
        else missing.push(dependency);
      }
      if (missing.length > 0) {
        throw new Error(
          `Es fehlen ${missing.length === 1 ? 'eine Begleitdatei' : `${missing.length} Begleitdateien`}: ${missing.join(', ')}. ` +
            'Bitte die .gltf-Datei zusammen mit allen zugehörigen .bin- und Texturdateien auswählen oder den ganzen Ordner ablegen.',
        );
      }

      report('Modell wird aufgebaut …');
      const gltf = await this.parse(root.file, companions);
      const { template, embedded } = this.buildTemplate(id, gltf);

      report('Modell wird analysiert …');
      const stats = collectStats(template.scene);
      const boneNames = collectBoneNames(template.scene);
      const rig = classifyRig(boneNames);
      const size = template.bounds.getSize(new Vector3());
      let importScale = 1;
      const largest = Math.max(size.x, size.y, size.z);
      if (largest > 40) {
        importScale = 0.01;
        warnings.push('Das Modell ist sehr groß (vermutlich Zentimeter als Einheit) und wurde auf 1 % skaliert. Der Wert lässt sich in den Asset-Einstellungen ändern.');
      } else if (largest < 0.02) {
        importScale = 100;
        warnings.push('Das Modell ist sehr klein und wurde um den Faktor 100 vergrößert. Der Wert lässt sich in den Asset-Einstellungen ändern.');
      }
      if (stats.meshes === 0) warnings.push('Das Modell enthält keine sichtbare Geometrie.');
      const embeddedNote = describeEmbedded(embedded);
      if (embeddedNote) warnings.push(embeddedNote);
      if (rig.rigClass === 'unmapped') {
        warnings.push('Skelett gefunden, aber keine vollständige Humanoid-Zuordnung. Das Modell ist als Objekt nutzbar; vorhandene Clips lassen sich abspielen.');
      }

      report('Dateien werden gespeichert …');
      const fileRefs: AssetFileRef[] = [{ path: root.name, size: root.file.size, mime: mimeOf(root.name) }];
      await this.store.put(id, root.name, root.file);
      for (const [path, blob] of companions) {
        await this.store.put(id, path, blob);
        fileRefs.push({ path, size: blob.size, mime: mimeOf(path) });
      }

      report('Vorschaubild wird erzeugt …');
      let thumbnail: string | null = null;
      try {
        thumbnail = this.thumbnailer?.(template.scene, template.bounds) ?? null;
      } catch {
        thumbnail = null;
      }

      const record: AssetRecord = {
        id,
        name: stripExtension(root.name),
        format,
        rootFile: root.name,
        files: fileRefs,
        importScale,
        importRotation: [0, 0, 0],
        rigClass: rig.rigClass,
        humanoidMap: rig.humanoidMap,
        boneNames,
        clips: template.clips.map((c) => ({ name: c.name, duration: c.duration, tracks: c.tracks.length })),
        stats,
        size: [size.x * importScale, size.y * importScale, size.z * importScale],
        thumbnail,
        importedAt: new Date().toISOString(),
      };
      this.entries.set(id, { status: 'ready', template, error: null, promise: Promise.resolve() });
      this.notify();
      return { fileName: root.name, record, warnings };
    } catch (e) {
      await this.store.deleteAsset(id).catch(() => undefined);
      return { fileName: root.name, error: describeError(e), warnings };
    }
  }

  /** Liest eine gespeicherte Asset-Datei (für das Projektpaket). */
  async readFile(assetId: string, path: string): Promise<Uint8Array | null> {
    const blob = await this.store.get(assetId, path);
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  }

  /** Übernimmt Asset-Dateien aus einem geöffneten Projektpaket in den lokalen Speicher. */
  async adoptFiles(records: Record<string, AssetRecord>, files: Map<string, Uint8Array>): Promise<void> {
    for (const record of Object.values(records)) {
      for (const ref of record.files) {
        const data = files.get(assetFileKey(record.id, normalizeAssetPath(ref.path)));
        if (data) await this.store.put(record.id, ref.path, new Blob([data as BlobPart], { type: ref.mime }));
      }
      const entry = this.entries.get(record.id);
      if (entry && entry.status === 'error') this.entries.delete(record.id);
    }
    this.notify();
  }

  dispose(): void {
    for (const entry of this.entries.values()) if (entry.template) disposeTemplate(entry.template);
    this.entries.clear();
    this.draco?.dispose();
    this.ktx2?.dispose();
    this.listeners.clear();
  }
}

const _box = new Box3();

function describeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return 'Unbekannter Fehler';
}

function collectStats(scene: Object3D): AssetRecord['stats'] {
  let meshes = 0;
  let triangles = 0;
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const bones = new Set<Object3D>();
  scene.traverse((o) => {
    if ((o as Bone).isBone) bones.add(o);
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    meshes++;
    const g = mesh.geometry;
    triangles += Math.floor((g.index ? g.index.count : (g.getAttribute('position')?.count ?? 0)) / 3);
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      materials.add(m);
      for (const value of Object.values(m)) {
        if (value && (value as Texture).isTexture) textures.add(value as Texture);
      }
    }
    const skinned = mesh as SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.skeleton) for (const b of skinned.skeleton.bones) bones.add(b);
  });
  return { meshes, triangles, materials: materials.size, textures: textures.size, bones: bones.size };
}

function collectBoneNames(scene: Object3D): string[] {
  const bones = new Set<Object3D>();
  scene.traverse((o) => {
    if ((o as Bone).isBone) bones.add(o);
    const skinned = o as SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.skeleton) for (const b of skinned.skeleton.bones) bones.add(b);
  });
  const names: string[] = [];
  // Hierarchiereihenfolge beibehalten (wichtig für die Erkennung der Wirbelsäulenkette).
  scene.traverse((o) => {
    if (bones.has(o) && o.name) names.push(o.name);
  });
  return names;
}

function disposeTemplate(template: AssetTemplate): void {
  template.scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      for (const value of Object.values(m)) {
        if (value && (value as Texture).isTexture) (value as Texture).dispose();
      }
      m.dispose();
    }
    const skinned = mesh as SkinnedMesh;
    if (skinned.isSkinnedMesh) skinned.skeleton?.dispose();
  });
}
