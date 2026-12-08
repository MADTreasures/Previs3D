import type { ExportPassId, ExportSettings, MaskLayer, ProjectDoc, SceneNode } from '../core/types';
import { getDescendants, orderedNodeIds } from '../core/document';
import { frameFileName, frameToTime, resolveExportFrames } from '../core/timeline';

/**
 * Exportplan: legt – ohne etwas zu rendern – fest, welche Frames, Durchläufe, Ordner und
 * Dateien ein Export erzeugt. Reine Logik, damit Dialog, Exporter, Metadaten und Tests
 * dieselbe Quelle verwenden.
 */

export type PassId = ExportPassId;

export const PASS_ORDER: readonly PassId[] = ['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId', 'contour', 'lineart', 'canny'];

/** Auswahl der Durchläufe: die genannten eingeschaltet, alle anderen aus. */
export function selectPasses(...ids: PassId[]): Record<PassId, boolean> {
  const wanted = new Set<PassId>(ids);
  return Object.fromEntries(PASS_ORDER.map((pass) => [pass, wanted.has(pass)])) as Record<PassId, boolean>;
}

/** Alle Durchläufe eingeschaltet (Vorschau im Exportdialog). */
export const allPasses = (): Record<PassId, boolean> => selectPasses(...PASS_ORDER);

export const PASS_LABELS: Record<PassId, string> = {
  rgb: 'RGB / Beauty',
  depth: 'Depth (Tiefe)',
  pose: 'Pose (OpenPose BODY_18)',
  mask: 'Masken',
  normal: 'Normalen',
  objectId: 'Objekt-IDs',
  contour: 'Konturen',
  lineart: 'Lineart',
  canny: 'Canny-Kanten',
};

/** Ordnernamen im Exportpaket. */
export const PASS_FOLDERS = {
  rgb: 'rgb',
  depth: 'depth',
  pose: 'pose',
  poseJson: 'pose_keypoints',
  normal: 'normal',
  objectId: 'object_id',
  contour: 'contour',
  lineart: 'lineart',
  canny: 'canny',
  maskPrefix: 'mask_',
} as const;

export const METADATA_FILE = 'metadata.json';
export const README_FILE = 'LIESMICH.txt';
/** Ordner der Vorschauvideos im Exportpaket. */
export const VIDEO_FOLDER = 'video';

/** Eine Kamera des Exports. */
export interface PlannedCamera {
  id: string;
  name: string;
  /** Ordner der Kamera im Paket. Leer, wenn nur eine Kamera exportiert wird: Dann liegen die Durchläufe direkt im Paket. */
  folder: string;
}

/** Ein Ausgabeordner mit genau einem Bild je Frame. */
export interface PlannedOutput {
  pass: PassId;
  folder: string;
  label: string;
  /** Nur bei Masken: die Ebene, die dieser Ordner enthält. */
  layer?: ResolvedMaskLayer;
}

/** Ein Vorschauvideo: entsteht aus den Bildern genau eines Ausgabeordners. */
export interface PlannedVideo {
  pass: PassId;
  /** Ordner der Bildfolge, aus der das Video entsteht. */
  folder: string;
  /**
   * Pfad ohne Dateiendung, z. B. "video/rgb" – bei mehreren Kameras im Ordner jeder Kamera.
   * Die Endung (mp4 oder webm) steht erst beim Export fest.
   */
  base: string;
  label: string;
}

export interface ResolvedMaskLayer {
  id: string;
  name: string;
  folder: string;
  /** Knoten wie vom Benutzer gewählt (nur noch vorhandene). */
  nodeIds: string[];
  /** Gewählte Knoten samt aller Nachfahren – diese Objekte erscheinen weiß. */
  resolvedIds: string[];
  /** true, wenn die Ebene automatisch gebildet wurde (keine eigenen Ebenen angelegt). */
  automatic: boolean;
}

export interface ObjectIdEntry {
  id: string;
  name: string;
  type: SceneNode['type'];
  color: [number, number, number];
  hex: string;
}

export interface ExportPlan {
  frames: number[];
  first: number;
  last: number;
  fps: number;
  width: number;
  height: number;
  /** Die Kamera des Exports – bei mehreren die erste. */
  cameraId: string | null;
  /**
   * Alle Kameras des Exports in der Reihenfolge des Szenenbaums. Bei mehr als einer erhält jede
   * einen eigenen Ordner mit allen Durchläufen, Videos, `metadata.json` und `LIESMICH.txt`.
   */
  cameras: PlannedCamera[];
  outputs: PlannedOutput[];
  maskLayers: ResolvedMaskLayer[];
  /** Zusätzliche JSON-Datei je Frame mit den Pose-Keypoints. */
  poseJson: boolean;
  /** Vorschauvideos, die aus den Bildern der Durchläufe entstehen (nur bei mehreren Frames). */
  videos: PlannedVideo[];
  /** Bildgröße der Videos: die Ausgabegröße, auf gerade Pixelzahlen gekürzt. */
  videoSize: { width: number; height: number };
  /** Bildfolgen (PNG, JSON) schreiben. false, wenn nur die Videos gespeichert werden. */
  writeImages: boolean;
  /** Bilder je Frame über alle Kameras. */
  imagesPerFrame: number;
  totalImages: number;
  /** Alle Dateien einschließlich JSON, Videos, Metadaten und Liesmich (bei mehreren Kameras je Kamera und zusätzlich die Übersicht). */
  totalFiles: number;
  /** Genau eine Bilddatei und nichts weiter: wird als einzelnes PNG gespeichert. */
  singleImage: boolean;
  /** Genau eine Videodatei und nichts weiter: wird als einzelne Videodatei gespeichert. */
  singleVideo: boolean;
  /** Gründe, aus denen der Export nicht gestartet werden kann. */
  problems: string[];
  /** Hinweise, die den Export nicht verhindern. */
  warnings: string[];
}

export const MAX_EXPORT_SIDE = 8192;

/** Wandelt einen Namen in einen sicheren, lesbaren Ordner-/Dateinamen um. */
export function slugify(name: string, fallback = 'ebene'): string {
  const map: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', Ä: 'ae', Ö: 'oe', Ü: 'ue' };
  const slug = name
    .replace(/[äöüßÄÖÜ]/g, (c) => map[c])
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

/** Namen, die als Ordner einer Kamera nicht taugen: Ordner der Durchläufe und unter Windows gesperrte Namen. */
const CAMERA_FOLDER_TAKEN = new Set<string>([
  PASS_FOLDERS.rgb,
  PASS_FOLDERS.depth,
  PASS_FOLDERS.pose,
  PASS_FOLDERS.poseJson,
  PASS_FOLDERS.normal,
  PASS_FOLDERS.objectId,
  PASS_FOLDERS.contour,
  PASS_FOLDERS.lineart,
  PASS_FOLDERS.canny,
  VIDEO_FOLDER,
  // „mask“ selbst ist kein Ordner eines Durchlaufs, ergäbe mit laufender Nummer aber einen (mask_2).
  'mask',
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

/**
 * Ordnernamen für die Kameras eines Exports mit mehreren Kameras: der Name der Kamera in
 * Kleinbuchstaben (Umlaute umschrieben, Sonderzeichen zu „_“). Gleiche Namen erhalten eine
 * laufende Nummer; ein Name, der mit dem Ordner eines Durchlaufs verwechselt werden könnte,
 * erhält den Vorsatz „kamera_“.
 */
export function cameraFolders(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let base = slugify(name, 'kamera');
    if (CAMERA_FOLDER_TAKEN.has(base) || base.startsWith(PASS_FOLDERS.maskPrefix)) base = `kamera_${base}`;
    let folder = base;
    for (let n = 2; used.has(folder); n++) folder = `${base}_${n}`;
    used.add(folder);
    return folder;
  });
}

/** Pfad einer Datei im Paket: im Ordner der Kamera – oder direkt im Paket, wenn nur eine Kamera exportiert wird. */
export function cameraPath(camera: Pick<PlannedCamera, 'folder'>, path: string): string {
  return camera.folder ? `${camera.folder}/${path}` : path;
}

/** Kameras, die ein Export mit diesen Einstellungen verwendet, in der Reihenfolge des Szenenbaums. */
export function resolveExportCameras(doc: ProjectDoc, settings: Pick<ExportSettings, 'cameraId' | 'multiCamera' | 'cameraIds'>): PlannedCamera[] {
  let ids: string[];
  if (settings.multiCamera) {
    const chosen = new Set(settings.cameraIds ?? []);
    ids = orderedNodeIds(doc).filter((id) => chosen.has(id) && doc.nodes[id].type === 'camera');
  } else {
    const wanted = settings.cameraId && doc.nodes[settings.cameraId]?.type === 'camera' ? settings.cameraId : doc.activeCameraId;
    ids = wanted && doc.nodes[wanted]?.type === 'camera' ? [wanted] : [];
  }
  const folders = ids.length > 1 ? cameraFolders(ids.map((id) => doc.nodes[id].name)) : ids.map(() => '');
  return ids.map((id, index) => ({ id, name: doc.nodes[id].name, folder: folders[index] }));
}

/** Knoten, die im Bild als Fläche erscheinen können (Gruppen, Lichter und Kameras nicht). */
export function isRenderableNode(node: SceneNode): boolean {
  return node.type === 'primitive' || node.type === 'prop' || node.type === 'figure' || node.type === 'asset';
}

/**
 * Maskenebenen wie sie exportiert werden. Ohne eigene Ebenen entsteht automatisch eine
 * Ebene mit allen Figuren und importierten Modellen.
 */
export function resolveMaskLayers(doc: ProjectDoc, layers: readonly MaskLayer[]): ResolvedMaskLayer[] {
  const source: (MaskLayer & { automatic: boolean })[] =
    layers.length > 0
      ? layers.map((l) => ({ ...l, automatic: false }))
      : [
          {
            id: 'auto_figuren',
            name: 'Figuren',
            nodeIds: orderedNodeIds(doc).filter((id) => doc.nodes[id].type === 'figure' || doc.nodes[id].type === 'asset'),
            automatic: true,
          },
        ];
  const used = new Set<string>();
  return source.map((layer) => {
    const nodeIds = layer.nodeIds.filter((id) => !!doc.nodes[id]);
    const resolved = new Set<string>();
    for (const id of nodeIds) {
      resolved.add(id);
      for (const child of getDescendants(doc, id)) resolved.add(child);
    }
    const base = PASS_FOLDERS.maskPrefix + slugify(layer.name);
    let folder = base;
    for (let n = 2; used.has(folder); n++) folder = `${base}_${n}`;
    used.add(folder);
    return { id: layer.id, name: layer.name, folder, nodeIds, resolvedIds: [...resolved], automatic: layer.automatic };
  });
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const [r, g, b] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6];
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

/**
 * Farbe des Objekts Nummer `index` im Objekt-ID-Bild: gut unterscheidbare, kräftige Farben
 * (Farbton im Goldenen Schnitt verteilt, drei Helligkeits-/Sättigungsstufen). Schwarz ist
 * dem Hintergrund vorbehalten und kommt nie vor.
 */
export function objectIdColor(index: number): [number, number, number] {
  const hue = (index * 0.61803398875) % 1;
  const tier = Math.floor(index / 12) % 3;
  return hsvToRgb(hue, [0.85, 0.55, 1][tier], [1, 0.95, 0.62][tier]);
}

const toHex = (c: readonly number[]): string => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');

/**
 * Feste Zuordnung Objekt → Farbe in Baumreihenfolge. Sie hängt nur vom Szenenaufbau ab und
 * bleibt deshalb über die gesamte Sequenz gleich. Farben sind garantiert eindeutig.
 */
export function buildObjectIdMap(doc: ProjectDoc): ObjectIdEntry[] {
  const used = new Set<number>([0]);
  const entries: ObjectIdEntry[] = [];
  let index = 0;
  for (const id of orderedNodeIds(doc)) {
    const node = doc.nodes[id];
    if (!isRenderableNode(node)) continue;
    let color = objectIdColor(index++);
    let key = (color[0] << 16) | (color[1] << 8) | color[2];
    while (used.has(key)) {
      color = objectIdColor(index++);
      key = (color[0] << 16) | (color[1] << 8) | color[2];
    }
    used.add(key);
    entries.push({ id, name: node.name, type: node.type, color, hex: toHex(color) });
  }
  return entries;
}

export function planExport(doc: ProjectDoc, settings: ExportSettings, currentFrame: number): ExportPlan {
  const { frames, first, last } = resolveExportFrames(doc.timeline, settings.range, currentFrame);
  const problems: string[] = [];
  const warnings: string[] = [];

  const cameras = resolveExportCameras(doc, settings);
  const cameraId = cameras[0]?.id ?? null;
  if (!cameraId) {
    const anyCamera = Object.values(doc.nodes).some((node) => node.type === 'camera');
    problems.push(
      settings.multiCamera && anyCamera
        ? 'Für den Export mit mehreren Kameras ist keine Kamera angekreuzt.'
        : 'Es gibt keine Ausgabekamera. Bitte unter „Licht/Kamera“ eine Kamera hinzufügen.',
    );
  }

  const width = Math.round(doc.output.width);
  const height = Math.round(doc.output.height);
  if (!(width >= 16 && height >= 16)) problems.push('Die Ausgabeauflösung ist zu klein (mindestens 16 × 16 Pixel).');
  if (width > MAX_EXPORT_SIDE || height > MAX_EXPORT_SIDE) problems.push(`Die Ausgabeauflösung ist zu groß (höchstens ${MAX_EXPORT_SIDE} Pixel je Seite).`);

  const outputs: PlannedOutput[] = [];
  let maskLayers: ResolvedMaskLayer[] = [];
  for (const pass of PASS_ORDER) {
    if (!settings.passes[pass]) continue;
    if (pass === 'mask') {
      maskLayers = resolveMaskLayers(doc, settings.mask.layers);
      for (const layer of maskLayers) {
        outputs.push({ pass, folder: layer.folder, label: `Maske „${layer.name}“`, layer });
        if (layer.resolvedIds.length === 0) {
          warnings.push(
            layer.automatic
              ? 'Die Szene enthält keine Figuren oder importierten Modelle – die automatische Maske bleibt schwarz.'
              : `Die Maskenebene „${layer.name}“ enthält keine Objekte mehr und bleibt schwarz.`,
          );
        }
      }
    } else {
      outputs.push({ pass, folder: PASS_FOLDERS[pass], label: PASS_LABELS[pass] });
    }
  }
  if (outputs.length === 0) problems.push('Es ist kein Durchlauf ausgewählt.');

  // --- Vorschauvideos -------------------------------------------------------------------------
  // Direkt an ComfyUI gehen immer die Bildfolgen samt Metadaten: kein Video, keine Einzeldatei.
  const direct = settings.target === 'comfyui';
  const sequence = frames.length > 1;
  const videoPasses = new Set<PassId>(settings.video.passes);
  let videos: PlannedVideo[] = [];
  let writeImages = true;
  if (settings.video.enabled && outputs.length > 0) {
    if (direct) {
      warnings.push('An ComfyUI gehen die Bildfolgen – ein Vorschauvideo wird dabei nicht erzeugt. In ComfyUI entsteht ein Video aus dem Bildausgang der Node (zum Beispiel mit „Create Video“).');
    } else if (!sequence) {
      warnings.push('Ein Vorschauvideo entsteht nur aus mehreren Frames – für ein einzelnes Bild wird keines geschrieben.');
    } else {
      videos = outputs.filter((o) => videoPasses.has(o.pass)).map((o) => ({ pass: o.pass, folder: o.folder, base: `${VIDEO_FOLDER}/${o.folder}`, label: o.label }));
      if (videos.length === 0) {
        const text = 'Für das Vorschauvideo ist kein eingeschalteter Durchlauf gewählt.';
        if (settings.video.only) problems.push(text);
        else warnings.push(`${text} Es wird kein Video geschrieben.`);
      } else if (settings.video.only) {
        // Nur das rendern, was in ein Video eingeht.
        writeImages = false;
        for (let i = outputs.length - 1; i >= 0; i--) if (!videoPasses.has(outputs[i].pass)) outputs.splice(i, 1);
        maskLayers = videoPasses.has('mask') ? maskLayers : [];
      }
    }
  }
  const videoSize = { width: width - (width % 2), height: height - (height % 2) };
  if (videos.length > 0 && (videoSize.width !== width || videoSize.height !== height)) {
    warnings.push(`Videos brauchen gerade Pixelzahlen: Das Vorschauvideo wird auf ${videoSize.width} × ${videoSize.height} Pixel beschnitten (rechts bzw. unten eine Pixelreihe).`);
  }

  const figures = Object.values(doc.nodes).filter((n) => n.type === 'figure').length;
  const humanoidAssets = Object.values(doc.nodes).filter((n) => n.type === 'asset' && doc.assets[n.assetId]?.rigClass === 'humanoid').length;
  if (settings.passes.pose && figures + (settings.pose.includeMappedAssets ? humanoidAssets : 0) === 0) {
    warnings.push('Die Szene enthält keine Figur mit unterstütztem Skelett – das Pose-Bild bleibt schwarz.');
  }
  if (settings.passes.depth && !(settings.depth.far > settings.depth.near)) problems.push('Depth: Die ferne Grenze muss größer sein als die nahe.');

  const poseJson = writeImages && settings.passes.pose && settings.pose.writeJson;
  const views = Math.max(1, cameras.length);
  const imagesPerFrame = writeImages ? outputs.length * views : 0;
  const totalImages = imagesPerFrame * frames.length;
  const singleImage = !direct && writeImages && totalImages === 1 && !poseJson;
  const singleVideo = !direct && !writeImages && videos.length === 1 && views === 1;
  // Je Kamera: Bilder, Pose-JSON, Videos, Metadaten und Liesmich. Mehrere Kameras: zusätzlich die Übersicht (zwei Dateien).
  const filesPerCamera = (writeImages ? outputs.length * frames.length : 0) + (poseJson ? frames.length : 0) + videos.length + 2;
  const totalFiles = singleImage || singleVideo ? 1 : views === 1 ? filesPerCamera : views * filesPerCamera + 2;

  return {
    frames,
    first,
    last,
    fps: doc.timeline.fps,
    width,
    height,
    cameraId,
    cameras,
    outputs,
    maskLayers,
    poseJson,
    videos,
    videoSize,
    writeImages,
    imagesPerFrame,
    totalImages,
    totalFiles,
    singleImage,
    singleVideo,
    problems,
    warnings,
  };
}

/** Pfad einer Bilddatei im Paket, z. B. "depth/frame_000012.png". */
export function outputPath(folder: string, frame: number, extension = 'png'): string {
  return `${folder}/${frameFileName(frame)}.${extension}`;
}

/** Zeitpunkt eines Timeline-Frames in Sekunden – die einzige Zeitbasis des Exports. */
export function exportTime(plan: Pick<ExportPlan, 'fps'>, frame: number): number {
  return frameToTime(frame, plan.fps);
}
