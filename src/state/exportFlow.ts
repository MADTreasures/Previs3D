import { Box3 } from 'three';
import type { ChannelValue, ExportSettings, ProjectDoc, Vec3 } from '../core/types';
import { ExportCancelled, measureDepthRange, runExport, type ExportProgress, type ExportRequest, type ExportSummary } from '../export/exporter';
import { allPasses, planExport, resolveExportCameras, slugify, type ExportPlan } from '../export/plan';
import {
  FolderSink,
  MemorySink,
  ZipBlobSink,
  ZipFileSink,
  canPickDirectory,
  canPickSaveFile,
  isPickerAbort,
  pickDirectory,
  pickSaveFile,
  type ExportSink,
  type SinkResult,
} from '../export/sinks';
import { BridgeClient } from '../bridge/client';
import { buildBridgeManifest } from '../bridge/manifest';
import { channelSlug, getBridgeSettings } from '../bridge/settings';
import { BridgeSink } from '../bridge/sink';
import type { ViewportController } from '../ui/viewport/controller';
import { downloadBlob, getController } from './project';
import { currentFrame, setPlaying, updateDoc, useStore } from './store';

/**
 * Ablauf eines Exports aus Sicht der Anwendung: Ziel wählen, Viewport anhalten,
 * Exporter ausführen, Ergebnis speichern und den Fortschritt für den Dialog bereitstellen.
 */

export interface ExportRunState {
  status: 'idle' | 'running' | 'done' | 'cancelled' | 'error';
  progress: ExportProgress | null;
  summary: ExportSummary | null;
  result: SinkResult | null;
  error: string | null;
  /** Hinweis nach einem Abbruch, z. B. zu bereits geschriebenen Dateien. */
  note: string | null;
}

const IDLE: ExportRunState = { status: 'idle', progress: null, summary: null, result: null, error: null, note: null };

let runState: ExportRunState = IDLE;
let abortController: AbortController | null = null;
const listeners = new Set<() => void>();

function setRunState(patch: Partial<ExportRunState>): void {
  runState = { ...runState, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeExport(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getExportState(): ExportRunState {
  return runState;
}

// Die Engine gehört immer nur einem Auftrag (Export, Vorschau oder Tiefenmessung). Aufträge
// laufen deshalb strikt nacheinander.
let engineQueue: Promise<unknown> = Promise.resolve();
let engineJobs = 0;
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  engineJobs++;
  const run = engineQueue.then(job, job).finally(() => {
    engineJobs--;
  });
  engineQueue = run.catch(() => undefined);
  return run;
}

/**
 * Die Engine ist gerade an einen Auftrag vergeben (Export, Vorschau, Tiefenmessung) oder einer
 * wartet darauf. Solange darf niemand sonst ihren Zustand ändern – sonst entstünden Bilder aus
 * gemischten Ständen.
 */
export function isEngineBusy(): boolean {
  return engineJobs > 0;
}

/** Wartet, bis die Engine frei ist – höchstens `timeoutMs`. Liefert, ob sie frei ist. */
export async function whenEngineIdle(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (engineJobs > 0) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    await Promise.race([engineQueue, new Promise((resolve) => setTimeout(resolve, left))]);
  }
  return true;
}

export function resetExportState(): void {
  if (runState.status !== 'running') setRunState(IDLE);
}

export function cancelExport(): void {
  abortController?.abort();
}

/** Aktueller Exportplan für den Zustand des Editors. */
export function currentExportPlan(): ExportPlan {
  const state = useStore.getState();
  return planExport(state.doc, state.doc.exportSettings, currentFrame(state));
}

export function updateExportSettings(recipe: (settings: ExportSettings) => void): void {
  updateDoc(
    'Exporteinstellungen ändern',
    (doc) => {
      recipe(doc.exportSettings);
    },
    'export-settings',
  );
}

/** Zeitstempel für Ordner- und Dateinamen, z. B. 20260314-153045. */
export function timestamp(date = new Date()): string {
  const p = (v: number): string => String(v).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function describeError(e: unknown): string {
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError') return 'Der Browser hat den Schreibzugriff verweigert. Bitte den Zugriff erlauben oder ein anderes Ziel wählen.';
    if (e.name === 'QuotaExceededError') return 'Der Datenträger ist voll oder das Speicherkontingent des Browsers ist erschöpft.';
    if (e.name === 'NoModificationAllowedError' || e.name === 'InvalidModificationError') return 'In dieses Ziel kann nicht geschrieben werden (schreibgeschützt oder von einem anderen Programm belegt).';
    return `${e.name}: ${e.message}`;
  }
  if (e instanceof Error) return e.message;
  return String(e);
}

export interface StartExportOptions {
  /** Ordner-Export: Dateien in einen neuen Unterordner (Projektname + Zeitstempel) schreiben. */
  subfolder?: boolean;
}

/**
 * Startet den Export mit den Einstellungen des Projekts. Muss direkt aus einem Klick
 * aufgerufen werden, weil der Browser Auswahldialoge für Datei und Ordner nur dann öffnet.
 */
export async function startExport(options: StartExportOptions = {}): Promise<void> {
  if (runState.status === 'running') return;
  const controller = getController();
  if (!controller) {
    setRunState({ ...IDLE, status: 'error', error: 'Die 3D-Ansicht ist nicht bereit.' });
    return;
  }
  const state = useStore.getState();
  const doc = state.doc;
  const settings = doc.exportSettings;
  const plan = planExport(doc, settings, currentFrame(state));
  if (plan.problems.length > 0) {
    setRunState({ ...IDLE, status: 'error', error: plan.problems.join(' ') });
    return;
  }
  const baseName = slugify(doc.meta.name, 'projekt');

  // --- Ziel wählen (solange die Benutzeraktion noch gilt) ---------------------------------
  const abort = new AbortController();
  let sink: ExportSink;
  try {
    if (plan.singleImage || plan.singleVideo) {
      sink = new MemorySink();
    } else if (settings.target === 'comfyui') {
      // Erst die Verbindung, dann das Rendern: Ist der Bridge-Server nicht erreichbar, steht das sofort fest.
      abortController = abort;
      setRunState({ ...IDLE, status: 'running' });
      const bridge = getBridgeSettings();
      const client = new BridgeClient({ address: bridge.address, token: bridge.token });
      sink = await BridgeSink.create(client, { channel: channelSlug(bridge.channel), manifest: () => buildBridgeManifest(doc, plan, settings), run: bridge.run }, abort.signal);
    } else if (settings.target === 'folder') {
      if (!canPickDirectory()) throw new Error('Dieser Browser kann nicht direkt in einen Ordner schreiben. Bitte „ZIP-Datei“ wählen.');
      const base = await pickDirectory();
      sink = await FolderSink.create(base, options.subfolder === false ? null : `${baseName}_${timestamp()}`);
    } else if (canPickSaveFile()) {
      sink = await ZipFileSink.create(await pickSaveFile(`${baseName}_referenzen.zip`, 'ZIP-Archiv', '.zip', 'application/zip'));
    } else {
      sink = new ZipBlobSink(`${baseName}_referenzen.zip`);
    }
  } catch (e) {
    abortController = null;
    if (isPickerAbort(e)) {
      // Auswahldialog geschlossen: kein Export, keine Meldung. Wurde der Verbindungsaufbau zu
      // ComfyUI abgebrochen, steht der Dialog dagegen schon auf „läuft“ und braucht ein Ergebnis.
      if (getExportState().status === 'running') setRunState({ ...IDLE, status: 'cancelled', note: 'Es wurde nichts übertragen.' });
      return;
    }
    setRunState({ ...IDLE, status: 'error', error: describeError(e) });
    return;
  }

  // --- Ausführen --------------------------------------------------------------------------
  abortController = abort;
  setRunState({ ...IDLE, status: 'running' });
  setPlaying(false);
  await exclusive(() =>
    execute(
      controller,
      { doc, settings, plan, pending: state.pending, writeInfoFiles: !plan.singleImage && !plan.singleVideo },
      sink,
      abort,
      async (summary) => {
        const result = await sink.close();
        if (plan.singleImage && sink instanceof MemorySink) {
          const [path, data] = [...sink.entries.entries()][0];
          const name = `${baseName}_${path.replace('/', '_')}`;
          const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: 'image/png' });
          return { kind: 'png-download', name, files: 1, bytes: data.length, blob };
        }
        if (plan.singleVideo && sink instanceof MemorySink) {
          // Reiner Video-Export mit genau einem Video: direkt als Videodatei speichern.
          const video = summary.videos[0];
          const data = video ? sink.entries.get(video.file) : undefined;
          if (!video || !data) throw new Error('Das Video wurde nicht erzeugt.');
          const name = `${baseName}_${video.folder}.${video.container}`;
          const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: video.container === 'mp4' ? 'video/mp4' : 'video/webm' });
          return { kind: 'video-download', name, files: 1, bytes: data.length, blob };
        }
        return result;
      },
      () =>
        plan.singleImage || plan.singleVideo
          ? 'Es wurde keine Datei gespeichert.'
          : sink instanceof BridgeSink
            ? 'Die angefangene Übertragung wurde verworfen. ComfyUI verwendet weiter den bisherigen Stand.'
            : sink instanceof FolderSink
              ? 'Bereits geschriebene Dateien bleiben im Zielordner liegen; die Sequenz ist unvollständig.'
              : 'Das angefangene ZIP-Archiv wurde verworfen; es wurde keine Datei gespeichert.',
    ),
  );
}

/**
 * Führt einen vorbereiteten Export aus und hält den Zustand für Dialog und KI-Anbindung aktuell.
 * `finish` schließt das Ziel ab und liefert, was am Ende gemeldet wird.
 */
async function execute(
  controller: ViewportController,
  request: ExportRequest,
  sink: ExportSink,
  abort: AbortController,
  finish: (summary: ExportSummary) => Promise<SinkResult>,
  cancelNote: () => string,
): Promise<void> {
  controller.setSuspended(true);
  try {
    const summary = await runExport(controller.engine, request, sink, { signal: abort.signal, onProgress: (progress) => setRunState({ progress }) });
    const result = await finish(summary);
    if (result.blob) downloadBlob(result.blob, result.name);
    setRunState({ status: 'done', summary, result: { ...result, blob: undefined } });
  } catch (e) {
    await sink.abort().catch(() => undefined);
    if (e instanceof ExportCancelled) {
      setRunState({ status: 'cancelled', note: cancelNote() });
    } else {
      console.error('Export fehlgeschlagen', e);
      setRunState({ status: 'error', error: describeError(e) });
    }
  } finally {
    if (abortController === abort) abortController = null;
    controller.setSuspended(false);
  }
}

export interface DirectExportOptions {
  /** Einstellungen dieses Laufs – eine Kopie der Projekteinstellungen, bei Bedarf mit Abweichungen. */
  settings: ExportSettings;
  /** Legt das Ziel an, sobald der Plan feststeht. Scheitert das, beginnt der Export nicht. */
  createSink: (context: { doc: ProjectDoc; settings: ExportSettings; plan: ExportPlan; signal: AbortSignal }) => Promise<ExportSink>;
  /** Hinweis, der nach einem Abbruch gemeldet wird. */
  cancelNote: string;
}

export type DirectExportStart = { ok: true; plan: ExportPlan } | { ok: false; error: string };

/**
 * Startet einen Export in ein vorgegebenes Ziel – ohne Auswahldialog des Browsers, etwa für die
 * KI-Anbindung. Liefert, sobald der Lauf begonnen hat; Fortschritt und Ergebnis stehen im
 * Exportzustand (`getExportState`). Alle Dateien werden geschrieben, auch bei einem Einzelbild.
 */
export async function startExportTo(options: DirectExportOptions): Promise<DirectExportStart> {
  if (runState.status === 'running') return { ok: false, error: 'Es läuft bereits ein Export.' };
  const controller = getController();
  if (!controller) return { ok: false, error: 'Die 3D-Ansicht ist nicht bereit.' };
  const state = useStore.getState();
  const doc = state.doc;
  const settings = options.settings;
  const plan = planExport(doc, settings, currentFrame(state));
  if (plan.problems.length > 0) return { ok: false, error: plan.problems.join(' ') };
  const abort = new AbortController();
  abortController = abort;
  setRunState({ ...IDLE, status: 'running' });
  let sink: ExportSink;
  try {
    sink = await options.createSink({ doc, settings, plan, signal: abort.signal });
  } catch (e) {
    if (abortController === abort) abortController = null;
    const error = describeError(e);
    if (isPickerAbort(e)) setRunState({ ...IDLE, status: 'cancelled', note: 'Es wurde nichts übertragen.' });
    else setRunState({ ...IDLE, status: 'error', error });
    return { ok: false, error };
  }
  setPlaying(false);
  void exclusive(() =>
    execute(
      controller,
      { doc, settings, plan, pending: state.pending, writeInfoFiles: true },
      sink,
      abort,
      () => sink.close(),
      () => options.cancelNote,
    ),
  );
  return { ok: true, plan };
}

export interface RenderImagesRequest {
  /** Dokument, aus dem gerendert wird – darf vom Projekt abweichen, etwa um eine Hilfskamera ergänzt. */
  doc: ProjectDoc;
  settings: ExportSettings;
  /** Frame, der als „aktueller Frame“ gilt (für den Bereich „nur aktueller Frame“). */
  frame: number;
  /** Längere Bildseite in Pixeln; die Ausgabegröße wird im Seitenverhältnis verkleinert. */
  maxSide: number;
  pending?: Readonly<Record<string, ChannelValue>> | null;
  signal?: AbortSignal;
}

/**
 * Rendert Bilder mit dem Exporter in den Arbeitsspeicher (Kontrollbilder der KI-Anbindung).
 * Wartet auf andere Aufträge an die Engine; während eines laufenden Exports wird abgelehnt.
 */
export async function renderImages(request: RenderImagesRequest): Promise<{ files: Map<string, Uint8Array>; plan: ExportPlan; size: { width: number; height: number } }> {
  const controller = getController();
  if (!controller) throw new Error('Die 3D-Ansicht ist nicht bereit.');
  if (runState.status === 'running') throw new Error('Es läuft gerade ein Export. Bitte dessen Ende abwarten (get_export_status) oder ihn abbrechen.');
  return exclusive(async () => {
    if (runState.status === 'running') throw new Error('Es läuft gerade ein Export. Bitte dessen Ende abwarten (get_export_status) oder ihn abbrechen.');
    const plan = planExport(request.doc, request.settings, request.frame);
    if (plan.problems.length > 0) throw new Error(plan.problems.join(' '));
    const scale = Math.min(1, request.maxSide / Math.max(plan.width, plan.height));
    const size = { width: Math.max(16, Math.round(plan.width * scale)), height: Math.max(16, Math.round(plan.height * scale)) };
    const sink = new MemorySink();
    controller.setSuspended(true);
    try {
      await runExport(controller.engine, { doc: request.doc, settings: request.settings, plan, pending: request.pending ?? null, size, writeInfoFiles: false }, sink, { signal: request.signal });
    } finally {
      controller.setSuspended(false);
    }
    return { files: sink.entries, plan, size };
  });
}

/**
 * Ausdehnung der sichtbaren Szene (ohne Lichter und Kameras) für ein bereits ausgewertetes
 * Dokument – etwa um einen Blick auf die ganze Szene einzurichten. null ohne sichtbare Geometrie.
 */
export async function measureSceneBounds(evaluated: ProjectDoc, time: number): Promise<{ min: Vec3; max: Vec3 } | null> {
  const controller = getController();
  if (!controller) throw new Error('Die 3D-Ansicht ist nicht bereit.');
  if (runState.status === 'running') throw new Error('Es läuft gerade ein Export. Bitte dessen Ende abwarten (get_export_status) oder ihn abbrechen.');
  return exclusive(async () => {
    controller.setSuspended(true);
    try {
      await controller.engine.assets.whenLoaded(evaluated.assets);
      controller.engine.applyDocument(evaluated, time);
      const box = new Box3();
      controller.engine.sync.computeBounds(box);
      if (box.isEmpty()) return null;
      return { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] };
    } finally {
      controller.setSuspended(false);
    }
  });
}

/** Passt die Tiefengrenzen an den Bildinhalt der zu exportierenden Frames an. */
export async function fitDepthRange(): Promise<boolean> {
  const controller = getController();
  if (!controller || runState.status === 'running') return false;
  return exclusive(async () => {
    const state = useStore.getState();
    const plan = planExport(state.doc, state.doc.exportSettings, currentFrame(state));
    controller.setSuspended(true);
    try {
      const range = await measureDepthRange(controller.engine, state.doc, plan);
      if (!range) return false;
      updateExportSettings((s) => {
        s.depth.near = range.near;
        s.depth.far = range.far;
      });
      return true;
    } finally {
      controller.setSuspended(false);
    }
  });
}

export interface PreviewImage {
  folder: string;
  url: string;
}

let previewToken = 0;

/**
 * Rendert die gewählten Durchläufe für den aktuellen Frame verkleinert in den Arbeitsspeicher.
 * Die Vorschau durchläuft denselben Exporter wie die Ausgabe und zeigt daher genau, was
 * geschrieben wird. Sie zeigt immer eine Kamera: bei einem Export mit mehreren die gewünschte
 * (`cameraId`), sonst die erste. Liefert null, wenn inzwischen eine neuere Vorschau angefordert wurde.
 */
export async function renderExportPreview(maxSide = 360, cameraId: string | null = null): Promise<PreviewImage[] | null> {
  const controller = getController();
  if (!controller) return null;
  const token = ++previewToken;
  return exclusive(async () => {
    if (runState.status === 'running' || token !== previewToken) return null;
    const state = useStore.getState();
    const doc = state.doc;
    const planned = resolveExportCameras(doc, doc.exportSettings);
    const camera = planned.find((entry) => entry.id === cameraId) ?? planned[0];
    if (!camera) return [];
    const settings: ExportSettings = {
      ...doc.exportSettings,
      multiCamera: false,
      cameraId: camera.id,
      passes: allPasses(),
      range: { ...doc.exportSettings.range, mode: 'current' },
    };
    const plan = planExport(doc, settings, currentFrame(state));
    if (!plan.cameraId || plan.width < 16 || plan.height < 16) return [];
    const scale = Math.min(1, maxSide / Math.max(plan.width, plan.height));
    const size = { width: Math.max(16, Math.round(plan.width * scale)), height: Math.max(16, Math.round(plan.height * scale)) };
    const sink = new MemorySink();
    controller.setSuspended(true);
    try {
      // Offene (nicht als Keyframe gesicherte) Änderungen gelten nur für das Einzelbild – die
      // Vorschau zeigt sie deshalb nur, wenn auch der Export sie berücksichtigen würde.
      const pending = doc.exportSettings.range.mode === 'current' ? state.pending : null;
      await runExport(controller.engine, { doc, settings, plan: { ...plan, problems: [] }, pending, size, writeInfoFiles: false, pngLevel: 1 }, sink);
    } catch (e) {
      console.error('Vorschau fehlgeschlagen', e);
      return [];
    } finally {
      controller.setSuspended(false);
    }
    if (token !== previewToken) return null;
    const images: PreviewImage[] = [];
    for (const [path, data] of sink.entries) {
      if (!path.endsWith('.png')) continue;
      images.push({ folder: path.slice(0, path.indexOf('/')), url: URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'image/png' })) });
    }
    return images;
  });
}

/**
 * Export in den Arbeitsspeicher (für automatische Prüfungen und Diagnose): führt denselben
 * Exporter aus wie der Dialog und liefert alle Dateien samt Zusammenfassung zurück.
 */
export async function exportToMemory(
  overrides: (settings: ExportSettings) => void = () => undefined,
  size?: { width: number; height: number },
): Promise<{ files: Map<string, Uint8Array>; summary: ExportSummary; plan: ExportPlan }> {
  const controller = getController();
  if (!controller) throw new Error('Die 3D-Ansicht ist nicht bereit.');
  return exclusive(async () => {
    const state = useStore.getState();
    const settings = structuredClone(state.doc.exportSettings);
    overrides(settings);
    const plan = planExport(state.doc, settings, currentFrame(state));
    const sink = new MemorySink();
    controller.setSuspended(true);
    try {
      const summary = await runExport(controller.engine, { doc: state.doc, settings, plan, pending: state.pending, size }, sink);
      return { files: sink.entries, summary, plan };
    } finally {
      controller.setSuspended(false);
    }
  });
}
