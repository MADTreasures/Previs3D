import type { ExportSettings, MaskLayer, ProjectDoc } from '../core/types';
import { ID_PREFIX, newId } from '../core/ids';
import { lastFrame } from '../core/timeline';
import { BridgeClient } from '../bridge/client';
import { buildBridgeManifest } from '../bridge/manifest';
import { channelSlug, getBridgeSettings } from '../bridge/settings';
import { BridgeSink } from '../bridge/sink';
import { PASS_ORDER, selectPasses, slugify, type ExportPlan } from '../export/plan';
import type { ExportSink, SinkResult } from '../export/sinks';
import { cancelExport, fitDepthRange, getExportState, startExportTo, subscribeExport, timestamp, updateExportSettings, type ExportRunState } from '../state/exportFlow';
import { buildProjectPackage } from '../state/project';
import { markSaved, useStore } from '../state/store';
import { Reader, ToolError, round, type Json } from './args';
import { describeExport, describePlan } from './describe';
import { resolveNodes } from './scene';
import { answer, toolError, type FileJob, type ToolAnswer, type ToolContext } from './types';

/**
 * Werkzeuge der KI-Anbindung rund um den Export: Einstellungen, Exportlauf in einen Ordner des
 * MCP-Servers oder direkt an ComfyUI, Stand und Abbruch sowie das Speichern des Projekts.
 * Gerendert wird mit demselben Exporter und denselben Einstellungen wie im Exportdialog.
 */

const SETTING_KEYS = ['passes', 'range', 'cameras', 'rgb', 'depth', 'pose', 'mask', 'lines', 'canny', 'video'] as const;
/** Angaben, die run_export für einen einzelnen Lauf abweichend zulässt. */
const RUN_KEYS = ['passes', 'range', 'cameras'] as const;

// ---------------------------------------------------------------------------
// Einstellungen
// ---------------------------------------------------------------------------

function applyRange(settings: ExportSettings, range: Reader, doc: ProjectDoc): void {
  range.only(['mode', 'start_frame', 'end_frame']);
  const last = lastFrame(doc.timeline);
  const start = range.number('start_frame', { min: 0, integer: true });
  const end = range.number('end_frame', { min: 0, integer: true });
  // Wer Grenzen nennt, meint den eigenen Bereich – auch ohne mode.
  const mode = range.enum('mode', ['all', 'custom', 'current'] as const) ?? (start !== undefined || end !== undefined ? 'custom' : settings.range.mode);
  for (const [key, value] of [
    ['start_frame', start],
    ['end_frame', end],
  ] as const) {
    if (value !== undefined && value > last) {
      throw new ToolError(`„${range.label(key)}“: Frame ${value} liegt hinter dem Ende der Timeline (letzter Frame: ${last}). Mit set_timeline lässt sie sich verlängern.`);
    }
  }
  if (start !== undefined && end !== undefined && start > end) throw new ToolError(`„${range.label('start_frame')}“ (${start}) darf nicht hinter „${range.label('end_frame')}“ (${end}) liegen.`);
  settings.range.mode = mode;
  if (mode === 'custom' || start !== undefined || end !== undefined) {
    // Wie im Exportdialog: Grenzen bleiben in der Timeline, das Ende nie vor dem Anfang.
    let first = start ?? Math.max(0, Math.min(last, settings.range.startFrame));
    let final = end ?? Math.min(last, settings.range.endFrame || last);
    if (start !== undefined && end === undefined) final = Math.max(first, final);
    if (end !== undefined && start === undefined) first = Math.min(first, final);
    settings.range.startFrame = first;
    settings.range.endFrame = Math.max(first, final);
  }
}

function applyCameras(settings: ExportSettings, cameras: Reader, doc: ProjectDoc): void {
  cameras.only(['mode', 'ids']);
  const refs = cameras.strings('ids', { max: 32 });
  let ids: string[] | undefined;
  if (refs) {
    const nodes = resolveNodes(doc, refs, cameras.label('ids'));
    const wrong = nodes.find((node) => node.type !== 'camera');
    if (wrong) throw new ToolError(`„${cameras.label('ids')}“: „${wrong.name}“ ist keine Kamera.`);
    ids = nodes.map((node) => node.id);
  }
  const mode = cameras.enum('mode', ['active', 'single', 'multi'] as const) ?? (ids === undefined ? undefined : ids.length > 1 ? 'multi' : ids.length === 1 ? 'single' : 'active');
  if (mode === undefined) throw new ToolError(`„${cameras.path}“ nennt weder mode noch ids.`);
  if (mode === 'active') {
    if (ids && ids.length > 0) throw new ToolError(`„${cameras.label('ids')}“ passt nicht zu mode = active: Die Ausgabekamera wird mit set_camera (make_active: true) festgelegt.`);
    settings.multiCamera = false;
    settings.cameraId = null;
  } else if (mode === 'single') {
    if (ids && ids.length !== 1) throw new ToolError(`„${cameras.label('ids')}“ muss bei mode = single genau eine Kamera nennen (angegeben: ${ids.length}).`);
    const id = ids?.[0] ?? (settings.cameraId && doc.nodes[settings.cameraId]?.type === 'camera' ? settings.cameraId : undefined);
    if (!id) throw new ToolError(`„${cameras.label('ids')}“ fehlt: Bei mode = single muss die Kamera genannt werden.`);
    settings.multiCamera = false;
    settings.cameraId = id;
  } else {
    const chosen = ids ?? settings.cameraIds.filter((id) => doc.nodes[id]?.type === 'camera');
    if (chosen.length === 0) throw new ToolError(`„${cameras.label('ids')}“ fehlt: Bei mode = multi müssen die Kameras genannt werden.`);
    settings.multiCamera = true;
    settings.cameraIds = chosen;
  }
}

function applyMaskLayers(settings: ExportSettings, layers: Reader[], doc: ProjectDoc): void {
  const previous = [...settings.mask.layers];
  const next: MaskLayer[] = [];
  for (const layer of layers) {
    layer.only(['name', 'ids']);
    const name = layer.requireString('name', { max: 80 });
    if (next.some((other) => other.name === name)) throw new ToolError(`„${layer.label('name')}“: Den Namen „${name}“ gibt es in der Liste schon – jede Maskenebene braucht einen eigenen Namen (er wird zum Ordnernamen).`);
    const refs = layer.strings('ids', { max: 200 });
    if (!refs) throw new ToolError(`„${layer.label('ids')}“ fehlt.`);
    const nodeIds = [...new Set(resolveNodes(doc, refs, layer.label('ids')).map((node) => node.id))];
    // Eine Ebene, die es unter diesem Namen schon gibt, behält ihre Kennung.
    const known = previous.findIndex((other) => other.name === name);
    const id = known >= 0 ? previous.splice(known, 1)[0].id : newId(ID_PREFIX.mask);
    next.push({ id, name, nodeIds });
  }
  settings.mask.layers = next;
}

/**
 * Überträgt die Angaben eines Werkzeugaufrufs in eine Kopie der Exporteinstellungen. Nicht
 * genannte Werte bleiben unverändert. Grenzen wie im Exportdialog.
 */
function applyExportPatch(settings: ExportSettings, r: Reader, doc: ProjectDoc, keys: readonly string[]): void {
  const want = (key: string): boolean => keys.includes(key);

  if (want('passes')) {
    const passes = r.enums('passes', PASS_ORDER);
    if (passes) {
      if (passes.length === 0) throw new ToolError(`„${r.label('passes')}“ ist leer – mindestens ein Durchlauf muss eingeschaltet sein (${PASS_ORDER.join(', ')}).`);
      settings.passes = selectPasses(...passes);
    }
  }
  const range = want('range') ? r.object('range') : undefined;
  if (range) applyRange(settings, range, doc);
  const cameras = want('cameras') ? r.object('cameras') : undefined;
  if (cameras) applyCameras(settings, cameras, doc);

  const rgb = want('rgb') ? r.object('rgb') : undefined;
  if (rgb) {
    rgb.only(['transparent_background']);
    const transparent = rgb.boolean('transparent_background');
    if (transparent !== undefined) settings.rgb.transparentBackground = transparent;
  }

  const depth = want('depth') ? r.object('depth') : undefined;
  if (depth) {
    depth.only(['near', 'far', 'fit', 'invert', 'curve', 'bit_depth', 'include_ground']);
    const near = depth.number('near', { min: 0.01, max: 5000 });
    const far = depth.number('far', { min: 0.02, max: 10000 });
    if (near !== undefined) settings.depth.near = near;
    if (far !== undefined) settings.depth.far = far;
    if ((near !== undefined || far !== undefined) && !(settings.depth.far > settings.depth.near)) {
      throw new ToolError(`„${depth.path}“: Die ferne Tiefengrenze (far = ${round(settings.depth.far)}) muss größer sein als die nahe (near = ${round(settings.depth.near)}).`);
    }
    const invert = depth.boolean('invert');
    if (invert !== undefined) settings.depth.invert = invert;
    const curve = depth.enum('curve', ['linear', 'inverse'] as const);
    if (curve !== undefined) settings.depth.curve = curve;
    const bits = depth.number('bit_depth', { integer: true });
    if (bits !== undefined) {
      if (bits !== 8 && bits !== 16) throw new ToolError(`„${depth.label('bit_depth')}“ muss 8 oder 16 sein, nicht ${bits}.`);
      settings.depth.bitDepth = bits;
    }
    const ground = depth.boolean('include_ground');
    if (ground !== undefined) settings.depth.includeGround = ground;
    depth.boolean('fit'); // Form prüfen; ausgeführt wird die Anpassung vom Werkzeug selbst.
  }

  const pose = want('pose') ? r.object('pose') : undefined;
  if (pose) {
    pose.only(['line_scale', 'occlusion', 'include_mapped_assets', 'write_json', 'hands', 'face', 'pupils']);
    const lineScale = pose.number('line_scale', { min: 0.25, max: 3 });
    if (lineScale !== undefined) settings.pose.lineScale = lineScale;
    const occlusion = pose.enum('occlusion', ['none', 'face', 'all'] as const);
    if (occlusion !== undefined) settings.pose.occlusion = occlusion;
    const mapped = pose.boolean('include_mapped_assets');
    if (mapped !== undefined) settings.pose.includeMappedAssets = mapped;
    const json = pose.boolean('write_json');
    if (json !== undefined) settings.pose.writeJson = json;
    const hands = pose.boolean('hands');
    if (hands !== undefined) settings.pose.hands = hands;
    const face = pose.boolean('face');
    if (face !== undefined) settings.pose.face = face;
    const pupils = pose.boolean('pupils');
    if (pupils !== undefined) settings.pose.pupils = pupils;
  }

  const mask = want('mask') ? r.object('mask') : undefined;
  if (mask) {
    mask.only(['antialias', 'layers']);
    const antialias = mask.boolean('antialias');
    if (antialias !== undefined) settings.mask.antialias = antialias;
    const layers = mask.objects('layers', { max: 32 });
    if (layers) applyMaskLayers(settings, layers, doc);
  }

  const lines = want('lines') ? r.object('lines') : undefined;
  if (lines) {
    lines.only(['width', 'invert', 'inner_contours', 'crease_angle']);
    const width = lines.number('width', { min: 0.5, max: 8 });
    if (width !== undefined) settings.lines.width = width;
    const invert = lines.boolean('invert');
    if (invert !== undefined) settings.lines.invert = invert;
    const inner = lines.boolean('inner_contours');
    if (inner !== undefined) settings.lines.innerContours = inner;
    const crease = lines.number('crease_angle', { min: 5, max: 120 });
    if (crease !== undefined) settings.lines.creaseAngle = crease;
  }

  const canny = want('canny') ? r.object('canny') : undefined;
  if (canny) {
    canny.only(['low', 'high']);
    const low = canny.number('low', { min: 0, max: 2000 });
    const high = canny.number('high', { min: 0, max: 2000 });
    if (low !== undefined) settings.canny.low = low;
    if (high !== undefined) settings.canny.high = high;
    if (settings.canny.low > settings.canny.high) {
      throw new ToolError(`„${canny.path}“: Die untere Schwelle (low = ${settings.canny.low}) darf nicht über der oberen (high = ${settings.canny.high}) liegen.`);
    }
  }

  const video = want('video') ? r.object('video') : undefined;
  if (video) {
    video.only(['enabled', 'format', 'passes', 'quality', 'only']);
    const enabled = video.boolean('enabled');
    if (enabled !== undefined) settings.video.enabled = enabled;
    const format = video.enum('format', ['auto', 'mp4', 'webm'] as const);
    if (format !== undefined) settings.video.format = format;
    const passes = video.enums('passes', PASS_ORDER);
    if (passes) settings.video.passes = PASS_ORDER.filter((pass) => passes.includes(pass));
    const quality = video.enum('quality', ['low', 'medium', 'high'] as const);
    if (quality !== undefined) settings.video.quality = quality;
    const only = video.boolean('only');
    if (only !== undefined) settings.video.only = only;
  }
}

export function getExportSettingsTool(r: Reader): ToolAnswer {
  r.only([]);
  return answer(describeExport());
}

export async function updateExportSettingsTool(r: Reader): Promise<ToolAnswer> {
  r.only(SETTING_KEYS);
  if (r.keys().length === 0) throw new ToolError(`Es ist keine Einstellung angegeben. Möglich sind: ${SETTING_KEYS.join(', ')}.`);
  const doc = useStore.getState().doc;
  const next = structuredClone(doc.exportSettings) as ExportSettings;
  applyExportPatch(next, r, doc, SETTING_KEYS);
  if (JSON.stringify(next) !== JSON.stringify(doc.exportSettings)) {
    updateExportSettings((settings) => {
      Object.assign(settings, next);
    });
  }
  const out = describeExport();
  if (r.object('depth')?.boolean('fit') === true) {
    if (await fitDepthRange()) {
      Object.assign(out, describeExport());
    } else {
      out.note =
        getExportState().status === 'running'
          ? 'Die Tiefengrenzen wurden nicht angepasst, weil gerade ein Export läuft.'
          : 'Die Tiefengrenzen ließen sich nicht anpassen: Es gibt keine Kamera für den Export oder nichts Sichtbares im Bild.';
    }
  }
  return answer(out);
}

// ---------------------------------------------------------------------------
// Exportlauf
// ---------------------------------------------------------------------------

type RunTarget = 'folder' | 'comfyui';

/** Ein über die KI-Anbindung gestarteter Export. */
interface McpRun {
  target: RunTarget;
  startedAt: number;
  plan: ExportPlan;
  /** Letzter bekannter Zustand dieses Laufs. */
  state: ExportRunState;
}

/** Der laufende oder zuletzt beendete Export der KI-Anbindung. */
let lastRun: McpRun | null = null;

/**
 * Hält den Zustand eines Laufs fest. Der Exportdialog setzt den gemeinsamen Zustand beim Öffnen
 * und Schließen zurück – das Ergebnis des Laufs soll danach trotzdem abfragbar bleiben.
 */
function track(run: McpRun): void {
  lastRun = run;
  if (run.state.status !== 'running') return;
  const stop = subscribeExport(() => {
    const current = getExportState();
    if (current.status === 'idle') {
      stop();
      return;
    }
    run.state = current;
    if (current.status !== 'running') stop();
  });
}

/** Ist der gerade laufende Export über die KI-Anbindung gestartet worden? */
const ownRunActive = (): boolean => lastRun?.state.status === 'running' && getExportState().status === 'running';

/** Schreibt die Dateien eines Exports in einen Ordner des MCP-Servers. */
class ServerFolderSink implements ExportSink {
  files = 0;
  bytes = 0;

  constructor(private readonly job: FileJob) {}

  async write(path: string, data: Uint8Array): Promise<void> {
    await this.job.write(path, data);
    this.files++;
    this.bytes += data.length;
  }

  async close(): Promise<SinkResult> {
    const written = await this.job.commit();
    return { kind: 'folder', name: written.name, files: written.files, bytes: written.bytes, path: written.path };
  }

  async abort(): Promise<void> {
    await this.job.abort();
  }
}

const seconds = (ms: number): number => Math.round(ms / 100) / 10;

function describeRun(run: McpRun): Json {
  const s = run.state;
  const out: Json = { status: s.status, target: run.target, started_at: new Date(run.startedAt).toISOString() };
  if (s.status === 'running') {
    const p = s.progress;
    out.progress = p
      ? {
          phase: p.phase,
          frames_done: p.done,
          frames_total: p.total,
          files: p.files,
          bytes: p.bytes,
          elapsed_s: seconds(p.elapsedMs),
          remaining_s: p.remainingMs === null ? null : seconds(p.remainingMs),
        }
      : { phase: 'prepare', frames_done: 0, frames_total: run.plan.frames.length * Math.max(1, run.plan.cameras.length) };
    out.note = 'Der Export läuft. Mit get_export_status (wait_seconds) lässt sich auf das Ende warten, mit cancel_export abbrechen.';
  }
  if (s.status === 'done' && s.result) {
    const result = s.result;
    if (result.bridge) {
      const b = result.bridge;
      out.result = {
        address: b.address,
        channel: b.channel,
        revision: b.revision,
        files: result.files,
        bytes: result.bytes,
        workflow_requested: b.runRequested,
        comfyui_running: b.comfyRunning,
        comfyui_windows: b.clients,
      };
      out.note = !b.runRequested
        ? 'Die Referenzen liegen in ComfyUI bereit; die Node „Previs Bridge“ verwendet sie bei der nächsten Ausführung des Workflows.'
        : !b.comfyRunning
          ? 'Der Bridge-Server läuft ohne ComfyUI – ein Workflow wurde deshalb nicht gestartet.'
          : b.clients === 0
            ? 'Der Start des Workflows war gewünscht, es ist aber kein ComfyUI-Fenster geöffnet. Der Benutzer muss den Workflow dort von Hand starten.'
            : 'ComfyUI wurde gebeten, den geöffneten Workflow auszuführen; ob er gestartet ist, zeigt ComfyUI.';
    } else {
      out.result = { path: result.path ?? result.name, folder: result.name, files: result.files, bytes: result.bytes };
    }
  }
  if (s.status === 'done' && s.summary) {
    const sum = s.summary;
    out.summary = {
      frames: sum.frames,
      first_frame: sum.firstFrame,
      last_frame: sum.lastFrame,
      width: sum.width,
      height: sum.height,
      fps: sum.fps,
      cameras: sum.cameras.map((camera) => ({ id: camera.id, name: camera.name, ...(camera.folder ? { folder: camera.folder } : {}) })),
      outputs: sum.outputs.map((output) => ({ pass: output.pass, folder: output.folder })),
      videos: sum.videos.map((video) => ({ file: video.file, pass: video.pass, codec: video.codec, frames: video.frames, bytes: video.bytes })),
      image_sequences: sum.imageSequences,
      elapsed_s: seconds(sum.elapsedMs),
    };
  }
  if (s.status === 'error') out.error = s.error ?? 'Der Export ist fehlgeschlagen.';
  if (s.status === 'cancelled') out.note = `Der Export wurde abgebrochen.${s.note ? ` ${s.note}` : ''}`;
  if (run.plan.warnings.length > 0) out.warnings = run.plan.warnings;
  return out;
}

export async function runExportTool(r: Reader, ctx: ToolContext): Promise<ToolAnswer> {
  r.only(['target', ...RUN_KEYS, 'folder_name', 'run_workflow', 'wait_seconds']);
  r.number('wait_seconds', { min: 0, max: 100 }); // Das Warten übernimmt der MCP-Server.
  const target: RunTarget = r.enum('target', ['folder', 'comfyui'] as const) ?? 'folder';
  const folderName = r.string('folder_name', { max: 80 });
  const runWorkflow = r.boolean('run_workflow');
  if (target !== 'folder' && folderName !== undefined) throw new ToolError('„folder_name“ gilt nur für target = folder.');
  if (target !== 'comfyui' && runWorkflow !== undefined) throw new ToolError('„run_workflow“ gilt nur für target = comfyui.');
  if (getExportState().status === 'running') {
    throw new ToolError('Es läuft bereits ein Export. Bitte dessen Ende abwarten (get_export_status) oder ihn abbrechen (cancel_export).');
  }
  const openFileJob = ctx.openFileJob;
  if (target === 'folder' && !openFileJob) throw new ToolError('Ohne Verbindung zum MCP-Server gibt es keinen Zielordner für den Export.');

  const doc = useStore.getState().doc;
  const settings = structuredClone(doc.exportSettings) as ExportSettings;
  applyExportPatch(settings, r, doc, RUN_KEYS);
  // Das im Projekt gespeicherte Ziel gilt für den Dialog; dieser Lauf hat sein eigenes.
  settings.target = target;

  const started = await startExportTo({
    settings,
    cancelNote: target === 'folder' ? 'Der angefangene Ordner wurde entfernt; es wurde nichts gespeichert.' : 'Die angefangene Übertragung wurde verworfen. ComfyUI verwendet weiter den bisherigen Stand.',
    createSink: async (context) => {
      if (target === 'comfyui') {
        const bridge = getBridgeSettings();
        const client = new BridgeClient({ address: bridge.address, token: bridge.token });
        return BridgeSink.create(
          client,
          { channel: channelSlug(bridge.channel), manifest: () => buildBridgeManifest(context.doc, context.plan, context.settings), run: runWorkflow ?? bridge.run },
          context.signal,
        );
      }
      const job = await openFileJob!('export', folderName ?? `${slugify(context.doc.meta.name, 'projekt')}_${timestamp()}`);
      return new ServerFolderSink(job);
    },
  });
  if (!started.ok) {
    throw new ToolError(target === 'comfyui' ? `Der Export an ComfyUI hat nicht begonnen: ${started.error}` : `Der Export hat nicht begonnen: ${started.error}`);
  }
  const run: McpRun = { target, startedAt: Date.now(), plan: started.plan, state: getExportState() };
  track(run);
  return answer({ ...describeRun(run), plan: describePlan(started.plan) });
}

export function exportStatusTool(r: Reader): ToolAnswer {
  r.only(['wait_seconds']);
  r.number('wait_seconds', { min: 0, max: 100 }); // Das Warten übernimmt der MCP-Server.
  const editorRunning = getExportState().status === 'running';
  if (!lastRun) {
    return answer({
      status: 'idle',
      note: editorRunning
        ? 'Über die KI-Anbindung wurde noch kein Export gestartet. Im Editor läuft gerade ein Export, den der Benutzer selbst gestartet hat.'
        : 'Über die KI-Anbindung wurde noch kein Export gestartet (run_export).',
    });
  }
  const out = describeRun(lastRun);
  if (editorRunning && lastRun.state.status !== 'running') out.editor_export_running = true;
  return answer(out);
}

export function cancelExportTool(r: Reader): ToolAnswer {
  r.only([]);
  if (getExportState().status !== 'running') return answer({ cancelled: false, note: 'Es läuft kein Export.' });
  if (!ownRunActive()) {
    return answer({ cancelled: false, note: 'Im Editor läuft ein Export, den der Benutzer selbst gestartet hat. Diesen bricht nur der Benutzer im Exportdialog ab.' });
  }
  cancelExport();
  return answer({ cancelled: true, note: 'Der Abbruch ist angefordert; get_export_status zeigt, sobald der Export beendet ist.' });
}

// ---------------------------------------------------------------------------
// Projekt speichern
// ---------------------------------------------------------------------------

export async function saveProjectTool(r: Reader, ctx: ToolContext): Promise<ToolAnswer> {
  r.only(['file_name', 'overwrite']);
  const fileName = r.string('file_name', { max: 100 });
  const overwrite = r.boolean('overwrite') === true;
  if (!ctx.openFileJob) throw new ToolError('Ohne Verbindung zum MCP-Server gibt es keinen Projektordner zum Speichern.');
  const before = useStore.getState().doc;
  let packed: Awaited<ReturnType<typeof buildProjectPackage>>;
  try {
    packed = await buildProjectPackage();
  } catch (e) {
    throw new ToolError(`Das Projekt ließ sich nicht verpacken: ${toolError(e).message}`);
  }
  const data = new Uint8Array(await packed.blob.arrayBuffer());
  let job: FileJob;
  try {
    job = await ctx.openFileJob('project', fileName ?? packed.fileName, { overwrite });
  } catch (e) {
    // Etwa: Die Datei gibt es schon, oder der Name ist nicht verwendbar – die Meldung kommt vom Server.
    throw toolError(e);
  }
  let written: Awaited<ReturnType<FileJob['commit']>>;
  try {
    await job.write('projekt.previs', data);
    written = await job.commit();
  } catch (e) {
    await job.abort().catch(() => undefined);
    throw toolError(e);
  }
  // Nur als gespeichert kennzeichnen, wenn sich das Projekt seit dem Verpacken nicht geändert hat.
  if (useStore.getState().doc === before) markSaved();
  const out: Json = { saved: written.name, path: written.path, bytes: written.bytes };
  if (packed.missing.length > 0) {
    out.missing_asset_files = packed.missing.slice(0, 20);
    out.note = `${packed.missing.length} Datei(en) importierter Modelle fehlten im lokalen Speicher des Browsers und sind nicht im Paket enthalten.`;
  }
  return answer(out);
}
