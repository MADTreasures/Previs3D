import {
  DataTexture,
  LoadingManager,
  MeshStandardMaterial,
  type AnimationClip,
  type Group,
  type Light,
  type Line,
  type Material,
  type Mesh,
  type MeshLambertMaterial,
  type MeshPhongMaterial,
  type Object3D,
  type Points,
  type Texture,
} from 'three';
import { baseName, normalizeUri, sniffFbx } from '../../core/assets/analyze';

/**
 * Laden von FBX- und OBJ-Dateien.
 *
 * Anders als glTF nennen diese Formate ihre Texturen oft mit Pfaden des Rechners, auf dem sie
 * entstanden sind, und die Lader von three.js holen die Bilder nebenher, ohne auf sie zu warten.
 * `ResourceSession` vermittelt deshalb zwischen Lader und gelieferten Dateien: Sie merkt sich, was
 * verlangt wurde, was davon vorhanden war und was sich nicht lesen ließ, und meldet, wann alle
 * Bilder fertig sind. Fehlende Texturen brechen den Import nicht ab – das Modell erscheint ohne sie.
 */

export interface LoadedModel {
  scene: Object3D;
  clips: AnimationClip[];
  /** Meter je Einheit laut Datei; `null`, wenn die Datei keine Einheit nennt. */
  unitScale: number | null;
  /** Bezeichnung der Einheit für den Importbericht. */
  unitName: string | null;
  /** Hinweise für den Importbericht. */
  notes: string[];
}

/** Sucht zu einem vom Lader verlangten Namen die gelieferte Datei; `key` ist ihr Speicherpfad im Projekt. */
export type CompanionLookup = (requested: string) => { key: string; blob: Blob } | null;

/** 1 × 1 Pixel, durchsichtig: steht für eine fehlende Bilddatei, damit keine Netzwerkanfrage entsteht. */
const MISSING_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';

const SETTLE_TIMEOUT_MS = 120_000;

export class ResourceSession {
  readonly manager = new LoadingManager();
  /** Verwendete Begleitdateien: Speicherpfad → Datei. */
  readonly used = new Map<string, Blob>();
  /** Verlangte, aber nicht gelieferte Dateien (Dateinamen). */
  readonly missing: string[] = [];
  /** Gelieferte Dateien, die sich nicht lesen ließen (Speicherpfade). */
  readonly unreadable = new Set<string>();

  private readonly urlByKey = new Map<string, string>();
  private readonly keyByUrl = new Map<string, string>();
  private readonly seenMissing = new Set<string>();
  private pending = 0;
  private waiting: (() => void)[] = [];

  constructor(private readonly lookup: CompanionLookup) {
    const manager = this.manager;
    manager.setURLModifier((url) => this.resolve(url));
    const start = manager.itemStart;
    const end = manager.itemEnd;
    manager.itemStart = (url: string) => {
      this.pending++;
      start(url);
    };
    manager.itemEnd = (url: string) => {
      end(url);
      this.pending = Math.max(0, this.pending - 1);
      if (this.pending === 0) this.flush();
    };
    manager.onError = (url: string) => this.noteFailure(url);
  }

  private flush(): void {
    const waiting = this.waiting;
    this.waiting = [];
    for (const resolve of waiting) resolve();
  }

  private noteMissing(requested: string): void {
    const name = baseName(normalizeUri(requested)) || requested;
    if (this.seenMissing.has(name.toLowerCase())) return;
    this.seenMissing.add(name.toLowerCase());
    this.missing.push(name);
  }

  /** Liefert die Datei zu einem verlangten Namen und verzeichnet sie als verwendet; `null`, wenn sie fehlt. */
  take(requested: string): Blob | null {
    const hit = this.lookup(requested);
    if (!hit) return null;
    if (!this.used.has(hit.key)) this.used.set(hit.key, hit.blob);
    return this.used.get(hit.key) ?? hit.blob;
  }

  private resolve(url: string): string {
    if (/^(data|blob):/i.test(url)) return url;
    const hit = this.lookup(url);
    if (!hit) {
      this.noteMissing(url);
      return MISSING_IMAGE;
    }
    let objectUrl = this.urlByKey.get(hit.key);
    if (!objectUrl) {
      objectUrl = URL.createObjectURL(hit.blob);
      this.urlByKey.set(hit.key, objectUrl);
      this.keyByUrl.set(objectUrl, hit.key);
      this.used.set(hit.key, hit.blob);
    }
    return objectUrl;
  }

  /** Ob zu diesem Namen keine Datei geliefert wurde. */
  isMissing(requested: string): boolean {
    return this.manager.resolveURL(requested) === MISSING_IMAGE;
  }

  /** Verzeichnet eine Datei, die sich nicht lesen ließ (aufgelöste oder verlangte Adresse). */
  noteFailure(url: string): void {
    const key = this.keyByUrl.get(url) ?? this.keyByUrl.get(this.manager.resolveURL(url));
    if (key) this.unreadable.add(key);
  }

  /** Wartet, bis alle vom Lader angestoßenen Bilder geladen oder fehlgeschlagen sind. */
  async settled(): Promise<void> {
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    while (this.pending > 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        this.waiting.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  dispose(): void {
    for (const url of this.urlByKey.values()) URL.revokeObjectURL(url);
    this.urlByKey.clear();
    this.keyByUrl.clear();
    this.flush();
  }
}

// ---------------------------------------------------------------------------
// Texturen und Materialien
// ---------------------------------------------------------------------------

/** Ob eine Textur tatsächlich Bilddaten trägt (nicht fehlend, nicht fehlgeschlagen). */
function isUsableTexture(texture: Texture | null | undefined): texture is Texture {
  if (!texture) return false;
  const image = texture.image as { data?: unknown; width?: number; height?: number; src?: string; complete?: boolean; naturalWidth?: number } | null | undefined;
  if (!image) return false;
  if ((texture as DataTexture).isDataTexture || (texture as { isCompressedTexture?: boolean }).isCompressedTexture) {
    return image.data != null && (image.width ?? 0) > 0 && (image.height ?? 0) > 0;
  }
  if (typeof image.src === 'string') {
    if (image.src === MISSING_IMAGE) return false;
    return image.complete !== false && (image.naturalWidth ?? image.width ?? 0) > 0;
  }
  return (image.width ?? 0) > 0 && (image.height ?? 0) > 0;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

interface PbrHint {
  roughness?: number;
  metalness?: number;
}

/**
 * Wandelt die Phong- und Lambert-Materialien der Lader in PBR-Materialien um, damit das Modell auf
 * Szenenlicht und Studiolicht wie alle anderen Objekte reagiert.
 *
 * `shininessMax` ist der Wert, der im jeweiligen Format „spiegelglatt“ bedeutet (FBX 100, MTL 1000);
 * die Rauheit folgt der Umrechnung, die Blender beim Schreiben dieser Formate verwendet.
 *
 * Liefert die Zahl der Texturen, die ein Material vorsieht, die aber keine Bilddaten tragen (fehlend,
 * unlesbar oder in einem nicht unterstützten Format eingebettet); sie werden vom Material gelöst.
 */
export function convertMaterials(scene: Object3D, shininessMax: number, hints?: (name: string) => PbrHint | undefined): number {
  const converted = new Map<Material, Material>();
  let dropped = 0;
  /** Wie `isUsableTexture`; zählt dabei Texturen, die vorgesehen, aber nicht brauchbar sind. */
  const usable = (texture: Texture | null | undefined): texture is Texture => {
    if (!texture) return false;
    if (isUsableTexture(texture)) return true;
    dropped++;
    return false;
  };
  const convert = (source: Material): Material => {
    const known = converted.get(source);
    if (known) return known;
    const phong = source as MeshPhongMaterial;
    const lambert = source as MeshLambertMaterial;
    let result: Material = source;
    if (phong.isMeshPhongMaterial || lambert.isMeshLambertMaterial) {
      const hint = hints?.(source.name);
      const m = new MeshStandardMaterial();
      m.name = source.name;
      m.color.copy(phong.color);
      if (usable(phong.map)) {
        m.map = phong.map;
        // Eine Textur ersetzt in FBX und MTL die Grundfarbe; three.js würde beide miteinander multiplizieren.
        m.color.setRGB(1, 1, 1);
      }
      if (usable(phong.alphaMap)) m.alphaMap = phong.alphaMap;
      if (usable(phong.normalMap)) {
        m.normalMap = phong.normalMap;
        m.normalScale.copy(phong.normalScale);
      }
      if (usable(phong.bumpMap)) {
        m.bumpMap = phong.bumpMap;
        m.bumpScale = phong.bumpScale;
      }
      if (usable(phong.aoMap)) {
        m.aoMap = phong.aoMap;
        m.aoMapIntensity = phong.aoMapIntensity;
      }
      if (usable(phong.displacementMap)) {
        m.displacementMap = phong.displacementMap;
        m.displacementScale = phong.displacementScale;
        m.displacementBias = phong.displacementBias;
      }
      m.emissive.copy(phong.emissive);
      m.emissiveIntensity = phong.emissiveIntensity;
      if (usable(phong.emissiveMap)) {
        m.emissiveMap = phong.emissiveMap;
        if (m.emissive.r + m.emissive.g + m.emissive.b === 0) m.emissive.setRGB(1, 1, 1);
      }
      m.opacity = source.opacity;
      m.transparent = source.transparent;
      m.alphaTest = source.alphaTest;
      m.side = source.side;
      m.vertexColors = source.vertexColors;
      m.flatShading = phong.flatShading;
      m.wireframe = phong.wireframe;
      m.visible = source.visible;
      m.depthTest = source.depthTest;
      m.depthWrite = source.depthWrite;
      m.metalness = clamp(hint?.metalness ?? 0, 0, 1);
      const shininess = phong.isMeshPhongMaterial ? clamp(phong.shininess, 0, shininessMax) : 0;
      m.roughness = clamp(hint?.roughness ?? 1 - Math.sqrt(shininess / shininessMax), 0.04, 1);
      m.userData = { ...source.userData };
      source.dispose();
      result = m;
    } else {
      // Andere Materialien bleiben; nur unbrauchbare Texturen werden gelöst (sonst erschiene die Fläche schwarz).
      const slots = source as unknown as Record<string, unknown>;
      for (const key of Object.keys(slots)) {
        const value = slots[key] as Texture | null;
        if (value && (value as Texture).isTexture && !usable(value)) {
          slots[key] = null;
          source.needsUpdate = true;
        }
      }
    }
    converted.set(source, result);
    return result;
  };
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(convert) : convert(mesh.material);
  });
  return dropped;
}

/** Entfernt Linien und Punkte; liefert ihre Anzahl. */
function removeLinesAndPoints(scene: Object3D): number {
  const found: Object3D[] = [];
  scene.traverse((o) => {
    if ((o as Line).isLine || (o as Points).isPoints) found.push(o);
  });
  for (const o of found) {
    o.removeFromParent();
    (o as Line).geometry?.dispose();
  }
  return found.length;
}

/**
 * Bricht ab, wenn Punktkoordinaten keine Zahlen sind (beschädigte oder falsch geschriebene Datei).
 * Sonst entstünde ein Modell ohne bestimmbare Größe.
 */
function assertFinitePositions(scene: Object3D): void {
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const position = mesh.geometry?.getAttribute('position');
    const values = position?.array;
    if (!values) return;
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(values[i])) {
        throw new Error('Die Datei enthält ungültige Zahlenwerte in den Punktkoordinaten. Möglicherweise ist sie beschädigt oder unvollständig.');
      }
    }
  });
}

function countMeshes(scene: Object3D): number {
  let n = 0;
  scene.traverse((o) => {
    if ((o as Mesh).isMesh) n++;
  });
  return n;
}

function list(names: readonly string[], max = 6): string {
  return names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} und ${names.length - max} weitere`;
}

function textureNotes(session: ResourceSession, notes: string[]): void {
  const images = session.missing.filter((name) => !/\.mtl$/i.test(name));
  if (images.length > 0) {
    notes.push(
      `${images.length === 1 ? 'Eine Texturdatei fehlt' : `${images.length} Texturdateien fehlen`}: ${list(images)}. ` +
        'Das Modell erscheint ohne sie. Für die vollständige Darstellung die Texturen zusammen mit der Modelldatei auswählen oder den ganzen Ordner ablegen.',
    );
  }
  if (session.unreadable.size > 0) {
    const names = [...session.unreadable].map((key) => baseName(key));
    notes.push(
      `${names.length === 1 ? 'Eine Textur ließ' : `${names.length} Texturen ließen`} sich nicht lesen: ${list(names)}. ` +
        'Der Browser liest PNG, JPEG, WebP, AVIF, BMP und GIF, dazu TGA; andere Formate (etwa TIFF, PSD, DDS, EXR) bitte vorher umwandeln.',
    );
  }
}

/**
 * Eingebettete Bilder gehen nicht über die gelieferten Dateien. Entfallen Texturen, ohne dass eine fehlende
 * oder unlesbare Datei es erklärt, nennt der Bericht das allgemein.
 */
function droppedTextureNote(dropped: number, session: ResourceSession, notes: string[]): void {
  if (dropped === 0 || session.unreadable.size > 0 || session.missing.some((name) => !/\.mtl$/i.test(name))) return;
  notes.push(
    `${dropped === 1 ? 'Eine Textur des Modells ließ' : `${dropped} Texturen des Modells ließen`} sich nicht lesen ` +
      '(zum Beispiel ein eingebettetes Bild in einem Format wie TIFF, PSD oder DDS). Das Modell erscheint ohne sie.',
  );
}

/** Ergänzt die TGA-Unterstützung: Viele FBX- und OBJ-Pakete liefern ihre Texturen in diesem Format. */
async function enableTga(session: ResourceSession): Promise<void> {
  const { TGALoader } = await import('three/examples/jsm/loaders/TGALoader.js');
  class QuietTgaLoader extends TGALoader {
    override load(url: string, onLoad?: (texture: DataTexture, texData: object) => void, onProgress?: (event: ProgressEvent) => void, onError?: (err: unknown) => void): DataTexture {
      // Fehlende Datei: gar nicht erst laden – die leere Textur wird später vom Material gelöst.
      if (session.isMissing(url)) return new DataTexture();
      return super.load(url, onLoad, onProgress, (err) => {
        session.noteFailure(url);
        onError?.(err);
      });
    }
  }
  session.manager.addHandler(/\.tga$/i, new QuietTgaLoader(session.manager));
}

// ---------------------------------------------------------------------------
// FBX
// ---------------------------------------------------------------------------

function describeFbxError(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const version = /FBX version not supported, FileVersion: (\d+)/i.exec(message);
  if (version) {
    const v = Number(version[1]);
    return `FBX-Version ${(v / 1000).toFixed(1)} wird nicht unterstützt. Bitte die Datei als FBX 7.4 (FBX 2014) oder neuer exportieren.`;
  }
  if (/Unknown format/i.test(message)) return 'Keine gültige FBX-Datei: Der Inhalt beginnt weder mit der binären FBX-Kennung noch mit einem FBX-Textkopf.';
  return `Die FBX-Datei ließ sich nicht lesen (${message.replace(/^THREE\.FBXLoader:\s*/i, '')}). Möglicherweise ist sie beschädigt oder unvollständig.`;
}

/** Bezeichnung einer FBX-Einheit; `factor` = Zentimeter je Einheit. */
function fbxUnitName(factor: number): string {
  const known: [number, string][] = [
    [0.1, 'Millimeter'],
    [1, 'Zentimeter'],
    [2.54, 'Zoll'],
    [10, 'Dezimeter'],
    [30.48, 'Fuß'],
    [91.44, 'Yard'],
    [100, 'Meter'],
    [100000, 'Kilometer'],
  ];
  for (const [value, name] of known) if (Math.abs(factor - value) <= value * 1e-4) return name;
  return `${factor} cm je Einheit`;
}

/**
 * Blender nennt Clips „<Objekt>|<Aktion>“ (etwa „Armature|Gehen“). Tragen alle Clips denselben Vorsatz,
 * bleibt nur der Name der Aktion.
 */
export function stripCommonClipPrefix(names: readonly string[]): string[] {
  if (names.length === 0) return [];
  const cut = names[0].indexOf('|');
  if (cut <= 0) return [...names];
  const prefix = names[0].slice(0, cut + 1);
  if (!names.every((name) => name.startsWith(prefix) && name.length > prefix.length)) return [...names];
  return names.map((name) => name.slice(prefix.length));
}

/**
 * FBX-Textdateien: Manche Programme (etwa Assimp) schreiben die Zahlen einer Eigenschaft mit Leerzeichen
 * („"A", 0, 0.625, 0“). Der Lader von three erwartet sie ohne („"A",0,0.625,0“) und läse sonst NaN.
 * Verändert wird nur der Zahlenteil hinter dem letzten Anführungszeichen einer `P:`-Zeile.
 */
export function normalizeAsciiFbx(text: string): string {
  return text.replace(/^([ \t]*P:.*")([^"\r\n]*)(\r?)$/gm, (_all, head: string, tail: string, end: string) => head + tail.replace(/[ \t]+/g, '') + end);
}

export async function loadFbx(data: ArrayBuffer, session: ResourceSession): Promise<LoadedModel> {
  const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
  await enableTga(session);
  let group: Group;
  try {
    const isText = sniffFbx(new Uint8Array(data)) === 'ascii';
    const input = isText ? (new TextEncoder().encode(normalizeAsciiFbx(new TextDecoder().decode(data))).buffer as ArrayBuffer) : data;
    group = new FBXLoader(session.manager).parse(input, '');
  } catch (e) {
    throw new Error(describeFbxError(e));
  }
  await session.settled();
  // Die „Umgebungsfarbe“ der Datei legt der Lader als Licht an; sie ist kein Licht des Modells.
  for (const child of [...group.children]) {
    if ((child as Light & { isAmbientLight?: boolean }).isAmbientLight) group.remove(child);
  }
  assertFinitePositions(group);
  const notes: string[] = [];
  textureNotes(session, notes);
  droppedTextureNote(convertMaterials(group, 100), session, notes);
  const clips = (group.animations ?? []).filter((clip) => clip.tracks.length > 0 && clip.duration > 0);
  const names = stripCommonClipPrefix(clips.map((clip) => clip.name));
  clips.forEach((clip, i) => (clip.name = names[i]));
  const factor = Number((group.userData as { unitScaleFactor?: unknown }).unitScaleFactor);
  const hasUnit = Number.isFinite(factor) && factor > 0;
  return { scene: group, clips, unitScale: hasUnit ? factor / 100 : null, unitName: hasUnit ? fbxUnitName(factor) : null, notes };
}

// ---------------------------------------------------------------------------
// OBJ (+ MTL)
// ---------------------------------------------------------------------------

export interface ObjLibrary {
  name: string;
  /** Inhalt der Materialdatei; `null`, wenn sie nicht geliefert wurde. */
  text: string | null;
}

export async function loadObj(text: string, libraries: readonly ObjLibrary[], session: ResourceSession): Promise<LoadedModel> {
  const [{ OBJLoader }, { MTLLoader }] = await Promise.all([import('three/examples/jsm/loaders/OBJLoader.js'), import('three/examples/jsm/loaders/MTLLoader.js')]);
  await enableTga(session);
  const notes: string[] = [];
  const available = libraries.filter((l): l is { name: string; text: string } => l.text !== null);
  const absent = libraries.filter((l) => l.text === null).map((l) => baseName(normalizeUri(l.name)) || l.name);
  const loader = new OBJLoader(session.manager);
  let info: Record<string, Record<string, unknown>> = {};
  if (available.length > 0) {
    const creator = new MTLLoader(session.manager).parse(available.map((l) => l.text).join('\n'), '');
    creator.preload();
    loader.setMaterials(creator);
    info = creator.materialsInfo as Record<string, Record<string, unknown>>;
  }
  let group: Group;
  try {
    group = loader.parse(text);
  } catch (e) {
    throw new Error(`Die OBJ-Datei ließ sich nicht lesen (${e instanceof Error ? e.message : String(e)}). Möglicherweise ist sie beschädigt oder unvollständig.`);
  }
  await session.settled();
  const extras = removeLinesAndPoints(group);
  if (countMeshes(group) === 0) {
    throw new Error(
      extras > 0
        ? 'Die OBJ-Datei enthält nur Linien oder Punkte, aber keine Flächen.'
        : 'Die OBJ-Datei enthält keine Flächen. Möglicherweise ist sie beschädigt, leer oder keine Wavefront-OBJ-Datei.',
    );
  }
  assertFinitePositions(group);
  if (extras > 0) notes.push('Linien und Punkte der Datei werden nicht übernommen; importiert werden nur Flächen.');
  if (absent.length > 0) {
    notes.push(
      `${absent.length === 1 ? `Die Materialdatei „${absent[0]}“ fehlt` : `Die Materialdateien ${list(absent)} fehlen`}. ` +
        'Das Modell erhält ein neutrales Material. Für Farben und Texturen die .mtl-Datei und die Bilddateien zusammen mit der .obj-Datei auswählen.',
    );
  }
  textureNotes(session, notes);
  const number = (value: unknown): number | undefined => {
    const n = typeof value === 'string' ? parseFloat(value) : NaN;
    return Number.isFinite(n) ? n : undefined;
  };
  // Blender und andere schreiben Rauheit und Metallanteil als Erweiterung „Pr“/„Pm“ in die MTL-Datei.
  const dropped = convertMaterials(group, 1000, (name) => {
    const entry = info[name];
    return entry ? { roughness: number(entry.pr), metalness: number(entry.pm) } : undefined;
  });
  droppedTextureNote(dropped, session, notes);
  return { scene: group, clips: [], unitScale: null, unitName: null, notes };
}
