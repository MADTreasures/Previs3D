import { Box3, Quaternion, Vector3, type Camera, type WebGLRenderTarget } from 'three';
import type { CameraNode, ChannelValue, ExportSettings, ProjectDoc } from '../core/types';
import { evaluateDocument } from '../core/animation/tracks';
import { frameToTime } from '../core/timeline';
import type { Engine } from '../engine/engine';
import { createByteTarget } from '../engine/pipeline';
import { canny, detectLines, drawLines, lineSupersampling, lineWidthPx, resolveLines, type LineSources } from './edges';
import { buildExportIndex, buildIndexReadme, buildMetadata, buildReadme, type CameraFrameState, type CameraSetInfo, type PosePersonInfo, type VideoFileInfo } from './metadata';
import { drawPose, toOpenPoseJson } from './openpose';
import { METADATA_FILE, PASS_FOLDERS, README_FILE, buildObjectIdMap, cameraPath, outputPath, type ExportPlan, type PassId, type PlannedCamera, type PlannedVideo } from './plan';
import { collectPoseSubjects, createDepthSampler, createProjection, projectSubjects, type DepthSampler } from './poseExtract';
import { encodePng, type PngImage, type PngOptions } from './png';
import type { ExportSink } from './sinks';
import { VideoWriter, imageToVideoRgba, resolveVideoTarget, videoUnavailableMessage, type VideoTarget } from './video';

/**
 * Führt einen Export aus.
 *
 * Grundsätze:
 *  - Zeitbasis ist ausschließlich die Frame-Nummer: t = Frame / Bilder pro Sekunde. Die
 *    Echtzeit-Wiedergabe im Editor spielt keine Rolle.
 *  - Je Frame wird das beim Start festgehaltene Dokument für diesen Zeitpunkt ausgewertet
 *    und einmal in die Engine übernommen. Danach entstehen alle Durchläufe hintereinander
 *    aus genau diesem Zustand, mit derselben Kamera, Projektion und Auflösung.
 *  - Mehrere Kameras: Aus demselben Zustand entstehen nacheinander die Durchläufe jeder Kamera.
 *    Jede Kamera erhält ihren eigenen Ordner, der für sich dem Export einer einzelnen Kamera
 *    entspricht; eine Übersicht im Paket nennt Kameras und Ordner.
 *  - Erst wenn alle Bilder einer Kamera für einen Frame ausgelesen sind, wird kodiert und geschrieben.
 *  - Es liegen immer nur die Bilder einer Kamera für einen Frame im Arbeitsspeicher; die Dateien
 *    gehen sofort an das Ziel.
 *  - Konturen und Lineart werden aus Objekt-IDs, Tiefe und Normalen desselben Frames berechnet,
 *    Canny-Kanten aus dem Farbbild desselben Frames.
 *  - Vorschauvideos entstehen aus genau den Pixeln, die auch als PNG geschrieben werden; Bild i
 *    der Sequenz liegt im Video bei i ÷ Bilder pro Sekunde.
 */

export interface ExportRequest {
  /** Basisdokument zum Startzeitpunkt. Unveränderlich; spätere Änderungen im Editor wirken nicht. */
  doc: ProjectDoc;
  settings: ExportSettings;
  plan: ExportPlan;
  /**
   * Noch nicht als Keyframe gespeicherte Änderungen. Sie gelten nur für den Frame, an dem sie
   * entstanden sind, und werden deshalb nur beim Einzelbild-Export berücksichtigt.
   */
  pending?: Readonly<Record<string, ChannelValue>> | null;
  /** Abweichende Bildgröße (verkleinerte Vorschau im Dialog). */
  size?: { width: number; height: number };
  /** metadata.json und LIESMICH.txt schreiben (Standard: ja). */
  writeInfoFiles?: boolean;
  /** PNG-Kompressionsstufe 0–9 (Standard 4). */
  pngLevel?: number;
}

export interface ExportProgress {
  phase: 'prepare' | 'render' | 'video' | 'finish';
  /** Anzahl vollständig geschriebener Frames. */
  done: number;
  total: number;
  /** Timeline-Frame, der gerade bearbeitet wird. */
  frame: number;
  files: number;
  bytes: number;
  elapsedMs: number;
  /** Geschätzte Restzeit oder null, solange keine Schätzung möglich ist. */
  remainingMs: number | null;
}

export interface ExportSummary {
  frames: number;
  firstFrame: number;
  lastFrame: number;
  /** Kameras des Exports. `folder` ist leer, wenn nur eine Kamera exportiert wurde. */
  cameras: PlannedCamera[];
  /** Ausgabeordner – bei mehreren Kameras je Kamera, in deren Ordner. */
  outputs: { pass: PassId; folder: string; label: string }[];
  /** Geschriebene Vorschauvideos (Pfade im Paket, bei mehreren Kameras mit dem Ordner der Kamera). */
  videos: VideoFileInfo[];
  /** false beim reinen Video-Export: Es wurden keine Bildfolgen geschrieben. */
  imageSequences: boolean;
  files: number;
  bytes: number;
  elapsedMs: number;
  width: number;
  height: number;
  fps: number;
}

export class ExportCancelled extends Error {
  constructor() {
    super('Der Export wurde abgebrochen.');
    this.name = 'ExportCancelled';
  }
}

export interface ExportOptions {
  onProgress?: (progress: ExportProgress) => void;
  signal?: AbortSignal;
}

// Gibt dem Browser Gelegenheit, die Oberfläche zu aktualisieren. Ein MessageChannel wird –
// anders als Timer und requestAnimationFrame – in Hintergrund-Tabs nicht ausgebremst.
let yieldChannel: MessageChannel | null = null;
function yieldToBrowser(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise((resolve) => setTimeout(resolve, 0));
  return new Promise((resolve) => {
    yieldChannel ??= new MessageChannel();
    yieldChannel.port1.onmessage = () => resolve();
    yieldChannel.port2.postMessage(0);
  });
}

interface RawImage {
  /** Ausgabeordner des Durchlaufs (bei Masken der Ordner der Ebene). */
  folder: string;
  /** Pfad innerhalb der Kamera, z. B. „depth/frame_000012.png“. */
  path: string;
  image: PngImage;
  options: PngOptions;
}

/** Zustand einer Kamera während des Exports. */
interface CameraRun {
  planned: PlannedCamera;
  /** Die Kamera im ersten exportierten Frame (Angaben für die Metadaten). */
  node: CameraNode | null;
  frames: CameraFrameState[];
  /** Dateien und Bytes im Ordner dieser Kamera. */
  files: number;
  bytes: number;
  /** Vorschauvideos dieser Kamera: je Ordner einer Bildfolge ein Encoder. */
  videoJobs: Map<string, { video: PlannedVideo; writer: VideoWriter }>;
  /** Geschriebene Videos; Pfade relativ zum Ordner der Kamera. */
  videoFiles: VideoFileInfo[];
}

/** Kehrt die Zeilenfolge um (OpenGL liefert von unten nach oben) und wählt Kanäle aus. */
function extractChannels(pixels: Uint8Array, width: number, height: number, channels: 1 | 3 | 4): Uint8Array {
  const out = new Uint8Array(width * height * channels);
  const rowIn = width * 4;
  let o = 0;
  for (let y = height - 1; y >= 0; y--) {
    let i = y * rowIn;
    if (channels === 4) {
      out.set(pixels.subarray(i, i + rowIn), o);
      o += rowIn;
    } else if (channels === 3) {
      for (let x = 0; x < width; x++, i += 4) {
        out[o++] = pixels[i];
        out[o++] = pixels[i + 1];
        out[o++] = pixels[i + 2];
      }
    } else {
      for (let x = 0; x < width; x++, i += 4) out[o++] = pixels[i];
    }
  }
  return out;
}

/**
 * Wandelt das 24-Bit-Tiefenbild der Engine (0 = near, 16777215 = far, Zeilen von unten nach
 * oben) in das Graustufenbild der Datei um. Siehe `depthFormula` in metadata.ts.
 */
export function encodeDepthValues(
  pixels: Uint8Array,
  width: number,
  height: number,
  settings: ExportSettings['depth'],
): Uint8Array | Uint16Array {
  const max = settings.bitDepth === 16 ? 65535 : 255;
  const out = settings.bitDepth === 16 ? new Uint16Array(width * height) : new Uint8Array(width * height);
  const { near, far, invert } = settings;
  const inverse = settings.curve === 'inverse';
  const invNear = 1 / near;
  const invFar = 1 / far;
  const invSpan = invNear - invFar;
  let o = 0;
  for (let y = height - 1; y >= 0; y--) {
    let i = y * width * 4;
    for (let x = 0; x < width; x++, i += 4) {
      const d = (pixels[i] * 65536 + pixels[i + 1] * 256 + pixels[i + 2]) / 16777215;
      let t: number;
      if (inverse) {
        const z = near + d * (far - near);
        t = (1 / z - invFar) / invSpan;
      } else {
        t = 1 - d;
      }
      if (invert) t = 1 - t;
      out[o++] = Math.round(Math.min(1, Math.max(0, t)) * max);
    }
  }
  return out;
}

/**
 * Wandelt das 24-Bit-Tiefenbild der Engine in den Kehrwert der Entfernung um (Zeilenfolge bleibt).
 * Der Kehrwert ändert sich auf einer ebenen Fläche im perspektivischen Bild gleichmäßig von
 * Bildpunkt zu Bildpunkt – Grundlage für die Suche nach Tiefensprüngen.
 */
export function decodeInverseDepth(pixels: Uint8Array, out: Float32Array, near: number, far: number): Float32Array {
  const span = (far - near) / 16777215;
  for (let i = 0, o = 0; o < out.length; i += 4, o++) {
    out[o] = 1 / (near + (pixels[i] * 65536 + pixels[i + 1] * 256 + pixels[i + 2]) * span);
  }
  return out;
}

let poseCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;

function getPoseContext(width: number, height: number): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
  if (!poseCanvas) poseCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
  if (poseCanvas.width !== width) poseCanvas.width = width;
  if (poseCanvas.height !== height) poseCanvas.height = height;
  const ctx = poseCanvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!ctx) throw new Error('Das Pose-Bild kann in diesem Browser nicht gezeichnet werden (2D-Zeichenfläche fehlt).');
  return ctx;
}

function rgbaToRgb(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 3);
  for (let i = 0, o = 0; i < data.length; i += 4) {
    out[o++] = data[i];
    out[o++] = data[i + 1];
    out[o++] = data[i + 2];
  }
  return out;
}

function cameraState(camera: Camera, node: CameraNode, frame: number, time: number): CameraFrameState {
  const position = new Vector3();
  const quaternion = new Quaternion();
  camera.matrixWorld.decompose(position, quaternion, new Vector3());
  return {
    frame,
    time,
    position: [position.x, position.y, position.z],
    quaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
    fovVertical: node.fov,
    orthoHeight: node.orthoHeight,
  };
}

export async function runExport(engine: Engine, request: ExportRequest, sink: ExportSink, options: ExportOptions = {}): Promise<ExportSummary> {
  const { doc, settings, plan } = request;
  const { signal, onProgress } = options;
  if (plan.problems.length > 0) throw new Error(plan.problems[0]);
  if (plan.cameras.length === 0) throw new Error('Keine Ausgabekamera vorhanden.');
  const width = request.size?.width ?? plan.width;
  const height = request.size?.height ?? plan.height;
  const aspect = plan.width / plan.height;
  const level = request.pngLevel ?? 4;
  const frames = plan.frames;
  const started = performance.now();
  const usePending = settings.range.mode === 'current' && !!request.pending;

  const report = (phase: ExportProgress['phase'], done: number, frame: number): void => {
    if (!onProgress) return;
    const elapsedMs = performance.now() - started;
    onProgress({
      phase,
      done,
      total: frames.length,
      frame,
      files: sink.files,
      bytes: sink.bytes,
      elapsedMs,
      remainingMs: done > 0 ? (elapsedMs / done) * (frames.length - done) : null,
    });
  };
  const checkCancelled = (): void => {
    if (signal?.aborted) throw new ExportCancelled();
  };

  report('prepare', 0, frames[0] ?? 0);
  await engine.assets.whenLoaded(doc.assets);
  checkCancelled();

  const enabled = new Set(plan.outputs.map((o) => o.pass));
  const wantContour = enabled.has('contour');
  const wantLineart = enabled.has('lineart');
  const wantLines = wantContour || wantLineart;
  const wantCanny = enabled.has('canny');
  const objectIds = enabled.has('objectId') || wantLines ? buildObjectIdMap(doc) : [];
  const idColors = new Map(objectIds.map((entry) => [entry.id, entry.color] as const));
  // Kennfarben für Konturen und Lineart: Rot und Grün tragen die Nummer des Objekts, Blau den Bereich darin.
  const lineNumbers = new Map(objectIds.map((entry, index) => [entry.id, index + 1] as const));
  const lineColor = (nodeId: string, region: number): [number, number, number] | null => {
    const number = lineNumbers.get(nodeId);
    return number === undefined ? null : [number & 255, (number >> 8) & 255, region & 255];
  };
  const maskSets = plan.maskLayers.map((layer) => new Set(layer.resolvedIds));
  const needOcclusion = enabled.has('pose') && settings.pose.occlusion !== 'none';

  // Zielbilder: Farbbild (Kantenglättung übernimmt die Pipeline), Datenbild ohne Kantenglättung,
  // geglättetes Datenbild für Masken (optional) und Normalen.
  const targets: WebGLRenderTarget[] = [];
  const make = (samples: number, depth: boolean, scale = 1): WebGLRenderTarget => {
    const target = createByteTarget(width * scale, height * scale, engine.pipeline.clampSamples(samples), depth);
    targets.push(target);
    return target;
  };
  const beautyTarget = enabled.has('rgb') || wantCanny ? make(0, false) : null;
  const dataTarget = make(0, true);
  const smoothTarget = enabled.has('normal') || (enabled.has('mask') && settings.mask.antialias) ? make(4, true) : null;
  const pixels = new Uint8Array(width * height * 4);

  // Konturen und Lineart: Die Daten entstehen ohne Kantenglättung, bis Full HD in doppelter
  // Auflösung. Geglättet wird erst beim Verkleinern des fertigen Linienbilds.
  const lineScale = wantLines && lineSupersampling(width, height) === 2 && 2 * Math.max(width, height) <= engine.renderer.capabilities.maxTextureSize ? 2 : 1;
  const lineWidth = width * lineScale;
  const lineHeight = height * lineScale;
  const lineTarget = wantLines ? (lineScale === 1 ? dataTarget : make(0, true, lineScale)) : null;
  const lineSources: LineSources | null = wantLines
    ? { width: lineWidth, height: lineHeight, ids: new Uint8Array(lineWidth * lineHeight * 4), inverseDepth: new Float32Array(lineWidth * lineHeight), normals: null }
    : null;
  const lineScratch = wantLines ? (lineScale === 1 ? pixels : new Uint8Array(lineWidth * lineHeight * 4)) : null;

  // Je Kamera ein eigener Zustand: Kameradaten je Frame, Zähler der Dateien und die Videos.
  const runs: CameraRun[] = plan.cameras.map((planned) => ({ planned, node: null, frames: [], files: 0, bytes: 0, videoJobs: new Map(), videoFiles: [] }));
  const multi = runs.length > 1;
  const write = async (run: CameraRun, path: string, data: Uint8Array): Promise<void> => {
    await sink.write(cameraPath(run.planned, path), data);
    run.files++;
    run.bytes += data.length;
  };
  let posePeople: PosePersonInfo[] = [];

  // Vorschauvideos: je Kamera und Ordner ein Encoder. Ob und in welchem Format der Browser
  // kodieren kann, wird geklärt, bevor das erste Bild entsteht.
  const videoWidth = width - (width % 2);
  const videoHeight = height - (height % 2);
  let videoTarget: VideoTarget | null = null;

  try {
    if (plan.videos.length > 0) {
      videoTarget = await resolveVideoTarget(settings.video.format, videoWidth, videoHeight, plan.fps, settings.video.quality);
      if (!videoTarget) throw new Error(videoUnavailableMessage(settings.video.format, videoWidth, videoHeight));
      for (const run of runs) {
        for (const video of plan.videos) {
          const writer = await VideoWriter.create({ target: videoTarget, width: videoWidth, height: videoHeight, fps: plan.fps, quality: settings.video.quality });
          run.videoJobs.set(video.folder, { video, writer });
        }
      }
      checkCancelled();
    }

    for (let index = 0; index < frames.length; index++) {
      checkCancelled();
      const frame = frames[index];
      const time = frameToTime(frame, plan.fps);
      report('render', index, frame);

      // --- 1. Szenenzustand für exakt diesen Zeitpunkt -------------------------------------
      // Er gilt für alle Kameras dieses Frames. Schattenbereiche und Kontaktschatten hängen nur
      // von der Szene ab, nicht von der Kamera, und werden deshalb einmal je Frame berechnet.
      const evaluated = evaluateDocument(doc, time, usePending ? request.pending : null);
      engine.applyDocument(evaluated, time);
      if (beautyTarget) engine.prepare(true);
      const subjects = enabled.has('pose') ? collectPoseSubjects(engine.sync, evaluated, settings.pose) : [];
      if (enabled.has('pose') && index === 0) {
        posePeople = subjects.map((s) => ({
          id: s.id,
          name: s.name,
          source: s.source,
          faceEstimated: s.faceEstimated,
          hands: Boolean(s.handLeft || s.handRight),
          face: Boolean(s.face),
        }));
      }

      for (const run of runs) {
        const cameraObject = engine.sync.getCamera(run.planned.id);
        const node = evaluated.nodes[run.planned.id];
        if (!cameraObject || node?.type !== 'camera') {
          throw new Error(multi ? `Die Kamera „${run.planned.name}“ ist nicht mehr vorhanden.` : 'Die Ausgabekamera ist nicht mehr vorhanden.');
        }
        run.node ??= node;
        const camera = cameraObject.getCamera(aspect);
        run.frames.push(cameraState(camera, node, frame, time));

        // --- 2. Alle Durchläufe dieser Kamera aus dem Zustand rendern und auslesen -----------
        const images: RawImage[] = [];
        let poseJson: string | null = null;
        /** Farbbild mit deckendem Hintergrund (RGB, Zeilen von oben nach unten) – Grundlage der Canny-Kanten. */
        let opaqueRgb: Uint8Array | null = null;

        if (beautyTarget) {
          if (enabled.has('rgb')) {
            engine.renderBeauty(camera, beautyTarget, settings.rgb.transparentBackground);
            engine.readTarget(beautyTarget, pixels);
            const channels = settings.rgb.transparentBackground ? 4 : 3;
            const data = extractChannels(pixels, width, height, channels);
            if (channels === 3) opaqueRgb = data;
            images.push({
              folder: PASS_FOLDERS.rgb,
              path: outputPath(PASS_FOLDERS.rgb, frame),
              image: { width, height, channels, bitDepth: 8, data },
              options: { level, filter: 'adaptive', srgb: true },
            });
          }
          if (wantCanny && !opaqueRgb) {
            engine.renderBeauty(camera, beautyTarget, false);
            engine.readTarget(beautyTarget, pixels);
            opaqueRgb = extractChannels(pixels, width, height, 3);
          }
        }

        if (enabled.has('depth')) {
          engine.renderDepth(camera, dataTarget, settings.depth.near, settings.depth.far, settings.depth.includeGround);
          engine.readTarget(dataTarget, pixels);
          images.push({
            folder: PASS_FOLDERS.depth,
            path: outputPath(PASS_FOLDERS.depth, frame),
            image: { width, height, channels: 1, bitDepth: settings.depth.bitDepth, data: encodeDepthValues(pixels, width, height, settings.depth) },
            options: { level, filter: 'up' },
          });
        }

        if (enabled.has('pose')) {
          let sampler: DepthSampler | null = null;
          if (needOcclusion && subjects.length > 0) {
            // Eigenes Tiefenbild über den gesamten Sichtbereich der Kamera für den Verdeckungstest.
            engine.renderOcclusionDepth(camera, dataTarget, node.near, node.far);
            engine.readTarget(dataTarget, pixels);
            sampler = createDepthSampler(pixels, width, height, node.near, node.far);
          }
          const projection = createProjection(camera, width, height);
          const projected = projectSubjects(subjects, projection, settings.pose.occlusion, sampler);
          const ctx = getPoseContext(width, height);
          drawPose(ctx, projected.draw, projection, { lineScale: settings.pose.lineScale });
          images.push({
            folder: PASS_FOLDERS.pose,
            path: outputPath(PASS_FOLDERS.pose, frame),
            image: { width, height, channels: 3, bitDepth: 8, data: rgbaToRgb(ctx.getImageData(0, 0, width, height).data, width, height) },
            options: { level, filter: 'up' },
          });
          if (plan.poseJson) poseJson = JSON.stringify(toOpenPoseJson(projected.people, width, height, frame, time, settings.pose));
        }

        if (enabled.has('mask')) {
          const target = settings.mask.antialias && smoothTarget ? smoothTarget : dataTarget;
          plan.maskLayers.forEach((layer, i) => {
            engine.renderMask(camera, target, maskSets[i]);
            engine.readTarget(target, pixels);
            images.push({
              folder: layer.folder,
              path: outputPath(layer.folder, frame),
              image: { width, height, channels: 1, bitDepth: 8, data: extractChannels(pixels, width, height, 1) },
              options: { level, filter: 'up' },
            });
          });
        }

        if (enabled.has('normal') && smoothTarget) {
          engine.renderNormal(camera, smoothTarget, settings.depth.includeGround);
          engine.readTarget(smoothTarget, pixels);
          images.push({
            folder: PASS_FOLDERS.normal,
            path: outputPath(PASS_FOLDERS.normal, frame),
            image: { width, height, channels: 3, bitDepth: 8, data: extractChannels(pixels, width, height, 3) },
            options: { level, filter: 'sub' },
          });
        }

        if (enabled.has('objectId')) {
          engine.renderObjectId(camera, dataTarget, (id) => idColors.get(id) ?? null);
          engine.readTarget(dataTarget, pixels);
          images.push({
            folder: PASS_FOLDERS.objectId,
            path: outputPath(PASS_FOLDERS.objectId, frame),
            image: { width, height, channels: 3, bitDepth: 8, data: extractChannels(pixels, width, height, 3) },
            options: { level, filter: 'up' },
          });
        }

        if (lineTarget && lineSources && lineScratch) {
          engine.renderLineIds(camera, lineTarget, lineColor);
          engine.readTarget(lineTarget, lineSources.ids);
          // Tiefe über den gesamten Sichtbereich der Kamera – unabhängig von den Grenzen des Depth-Durchlaufs.
          engine.renderOcclusionDepth(camera, lineTarget, node.near, node.far);
          engine.readTarget(lineTarget, lineScratch);
          decodeInverseDepth(lineScratch, lineSources.inverseDepth, node.near, node.far);
          if (wantLineart) {
            engine.renderNormal(camera, lineTarget, true);
            engine.readTarget(lineTarget, lineScratch);
            lineSources.normals = lineScratch;
          }
          const strokeWidth = lineWidthPx(width, height, settings.lines.width) * lineScale;
          const lineImage = (pass: 'contour' | 'lineart', inner: boolean, creaseAngle: number | null): void => {
            const mask = detectLines(lineSources, { inner, creaseAngle });
            const data = resolveLines(drawLines(mask, lineWidth, lineHeight, strokeWidth), lineWidth, lineHeight, lineScale, settings.lines.invert);
            images.push({
              folder: PASS_FOLDERS[pass],
              path: outputPath(PASS_FOLDERS[pass], frame),
              image: { width, height, channels: 1, bitDepth: 8, data },
              options: { level, filter: 'up' },
            });
          };
          if (wantContour) lineImage('contour', settings.lines.innerContours, null);
          if (wantLineart) lineImage('lineart', true, settings.lines.creaseAngle);
          await yieldToBrowser();
          checkCancelled();
        }

        if (wantCanny && opaqueRgb) {
          images.push({
            folder: PASS_FOLDERS.canny,
            path: outputPath(PASS_FOLDERS.canny, frame),
            image: { width, height, channels: 1, bitDepth: 8, data: canny(opaqueRgb, width, height, 3, settings.canny.low, settings.canny.high) },
            options: { level, filter: 'up' },
          });
        }

        // --- 3. Kodieren und schreiben ----------------------------------------------------
        for (const raw of images) {
          if (plan.writeImages) await write(run, raw.path, encodePng(raw.image, raw.options));
          const job = run.videoJobs.get(raw.folder);
          if (job) await job.writer.add(imageToVideoRgba(raw.image, videoWidth, videoHeight));
          await yieldToBrowser();
          checkCancelled();
        }
        if (poseJson !== null && plan.poseJson) await write(run, outputPath(PASS_FOLDERS.poseJson, frame, 'json'), new TextEncoder().encode(poseJson));
      }
      report('render', index + 1, frame);
    }

    // --- 4. Videos abschließen und schreiben ---------------------------------------------
    if (videoTarget && runs.some((run) => run.videoJobs.size > 0)) {
      report('video', frames.length, frames[frames.length - 1] ?? 0);
      for (const run of runs) {
        for (const { video, writer } of run.videoJobs.values()) {
          const finished = await writer.finish();
          const file = `${video.base}.${videoTarget.extension}`;
          await write(run, file, finished.data);
          run.videoFiles.push({
            file,
            pass: video.pass,
            folder: video.folder,
            container: videoTarget.container,
            codec: videoTarget.codec,
            mimeType: finished.mimeType,
            width: videoWidth,
            height: videoHeight,
            fps: plan.fps,
            frames: finished.frames,
            bytes: finished.data.length,
          });
          checkCancelled();
        }
      }
    }

    // --- 5. Beschreibung des Pakets -------------------------------------------------------
    // Je Kamera dieselben Angaben wie beim Export einer einzelnen Kamera; bei mehreren
    // zusätzlich eine Übersicht, die Kameras und Ordner nennt.
    report('finish', frames.length, frames[frames.length - 1] ?? 0);
    if (request.writeInfoFiles !== false && runs.every((run) => run.node)) {
      const encoder = new TextEncoder();
      const createdAt = new Date().toISOString();
      for (let position = 0; position < runs.length; position++) {
        const run = runs[position];
        const camera = run.node as CameraNode;
        const cameraSet: CameraSetInfo | undefined = multi ? { folder: run.planned.folder, position: position + 1, count: runs.length } : undefined;
        await write(run, README_FILE, encoder.encode(buildReadme({ doc, plan, settings, videos: run.videoFiles, camera, cameraSet })));
        const metadata = buildMetadata({
          doc,
          settings,
          plan,
          camera,
          cameraFrames: run.frames,
          objectIds,
          posePeople,
          videos: run.videoFiles,
          createdAt,
          files: { count: run.files, bytes: run.bytes },
          cameraSet,
        });
        await write(run, METADATA_FILE, encoder.encode(JSON.stringify(metadata, null, 2)));
      }
      if (multi) {
        const cameras = runs.map((run) => ({
          id: run.planned.id,
          name: run.planned.name,
          folder: run.planned.folder,
          node: run.node as CameraNode,
          videos: run.videoFiles,
          files: { count: run.files, bytes: run.bytes },
        }));
        await sink.write(README_FILE, encoder.encode(buildIndexReadme({ doc, plan, settings, cameras })));
        const index = buildExportIndex({ doc, settings, plan, cameras, createdAt, files: { count: sink.files, bytes: sink.bytes } });
        await sink.write(METADATA_FILE, encoder.encode(JSON.stringify(index, null, 2)));
      }
    }
  } finally {
    // Nach einem Abbruch oder Fehler offene Encoder schließen (nach `finish` ohne Wirkung).
    for (const run of runs) for (const { writer } of run.videoJobs.values()) await writer.cancel();
    for (const target of targets) target.dispose();
    engine.pipeline.releaseSlot('export');
    engine.renderer.setRenderTarget(null);
  }

  return {
    frames: frames.length,
    firstFrame: frames[0] ?? 0,
    lastFrame: frames[frames.length - 1] ?? 0,
    cameras: plan.cameras.map((camera) => ({ ...camera })),
    outputs: plan.outputs.map((o) => ({ pass: o.pass, folder: o.folder, label: o.label })),
    videos: runs.flatMap((run) => run.videoFiles.map((video) => ({ ...video, file: cameraPath(run.planned, video.file) }))),
    imageSequences: plan.writeImages,
    files: sink.files,
    bytes: sink.bytes,
    elapsedMs: performance.now() - started,
    width,
    height,
    fps: plan.fps,
  };
}

/**
 * Schlägt Tiefengrenzen vor, die den Bildinhalt über alle zu exportierenden Frames einschließen.
 * Gemessen wird die Ausdehnung der Objekte (ohne Boden) entlang der Kameraachse – bei mehreren
 * Kameras über alle hinweg, weil die Grenzen für den ganzen Export gelten.
 */
export async function measureDepthRange(engine: Engine, doc: ProjectDoc, plan: ExportPlan): Promise<{ near: number; far: number } | null> {
  if (plan.cameras.length === 0 || plan.frames.length === 0) return null;
  await engine.assets.whenLoaded(doc.assets);
  const box = new Box3();
  const corner = new Vector3();
  let min = Infinity;
  let max = -Infinity;
  let minCameraNear = Infinity;
  // Höchstens etwa 48 gleichmäßig verteilte Frames prüfen – der erste und letzte sind immer dabei.
  const step = Math.max(1, Math.ceil(plan.frames.length / 48));
  const samples: number[] = [];
  for (let i = 0; i < plan.frames.length; i += step) samples.push(plan.frames[i]);
  const lastFrame = plan.frames[plan.frames.length - 1];
  if (samples[samples.length - 1] !== lastFrame) samples.push(lastFrame);
  for (const frame of samples) {
    const time = frameToTime(frame, plan.fps);
    const evaluated = evaluateDocument(doc, time);
    engine.applyDocument(evaluated, time);
    engine.sync.computeBounds(box);
    // Nahgrenze der Kameras im zuletzt geprüften Frame; bei mehreren zählt die kleinste.
    let frameNear = Infinity;
    for (const planned of plan.cameras) {
      const cameraObject = engine.sync.getCamera(planned.id);
      const node = evaluated.nodes[planned.id];
      if (!cameraObject || node?.type !== 'camera') return null;
      frameNear = Math.min(frameNear, node.near);
      if (box.isEmpty()) continue;
      const camera = cameraObject.getCamera(plan.width / plan.height);
      for (let c = 0; c < 8; c++) {
        corner.set(c & 1 ? box.max.x : box.min.x, c & 2 ? box.max.y : box.min.y, c & 4 ? box.max.z : box.min.z);
        const depth = -corner.applyMatrix4(camera.matrixWorldInverse).z;
        if (depth < min) min = depth;
        if (depth > max) max = depth;
      }
    }
    minCameraNear = frameNear;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  const pad = Math.max(0.05, (max - min) * 0.04);
  const near = Math.max(Number.isFinite(minCameraNear) ? minCameraNear : 0.01, min - pad, 0.01);
  const far = Math.max(near + 0.1, max + pad);
  const round = (v: number, up: boolean): number => (up ? Math.ceil(v * 20) / 20 : Math.max(0.01, Math.floor(v * 20) / 20));
  return { near: round(near, false), far: round(far, true) };
}

