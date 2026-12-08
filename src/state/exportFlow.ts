import type { ExportSettings } from '../core/types';
import { ExportCancelled, measureDepthRange, runExport, type ExportProgress, type ExportSummary } from '../export/exporter';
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
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = engineQueue.then(job, job);
  engineQueue = run.catch(() => undefined);
  return run;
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

function timestamp(date = new Date()): string {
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
  await exclusive(async () => {
    controller.setSuspended(true);
    try {
      const summary = await runExport(
        controller.engine,
        { doc, settings, plan, pending: state.pending, writeInfoFiles: !plan.singleImage && !plan.singleVideo },
        sink,
        { signal: abort.signal, onProgress: (progress) => setRunState({ progress }) },
      );
      let result = await sink.close();
      if (plan.singleImage && sink instanceof MemorySink) {
        const [path, data] = [...sink.entries.entries()][0];
        const name = `${baseName}_${path.replace('/', '_')}`;
        const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: 'image/png' });
        result = { kind: 'png-download', name, files: 1, bytes: data.length, blob };
      } else if (plan.singleVideo && sink instanceof MemorySink) {
        // Reiner Video-Export mit genau einem Video: direkt als Videodatei speichern.
        const video = summary.videos[0];
        const data = video ? sink.entries.get(video.file) : undefined;
        if (!video || !data) throw new Error('Das Video wurde nicht erzeugt.');
        const name = `${baseName}_${video.folder}.${video.container}`;
        const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: video.container === 'mp4' ? 'video/mp4' : 'video/webm' });
        result = { kind: 'video-download', name, files: 1, bytes: data.length, blob };
      }
      if (result.blob) downloadBlob(result.blob, result.name);
      setRunState({ status: 'done', summary, result: { ...result, blob: undefined } });
    } catch (e) {
      await sink.abort().catch(() => undefined);
      if (e instanceof ExportCancelled) {
        setRunState({
          status: 'cancelled',
          note: plan.singleImage || plan.singleVideo
            ? 'Es wurde keine Datei gespeichert.'
            : sink instanceof BridgeSink
              ? 'Die angefangene Übertragung wurde verworfen. ComfyUI verwendet weiter den bisherigen Stand.'
            : sink instanceof FolderSink
              ? 'Bereits geschriebene Dateien bleiben im Zielordner liegen; die Sequenz ist unvollständig.'
              : 'Das angefangene ZIP-Archiv wurde verworfen; es wurde keine Datei gespeichert.',
        });
      } else {
        console.error('Export fehlgeschlagen', e);
        setRunState({ status: 'error', error: describeError(e) });
      }
    } finally {
      abortController = null;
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
