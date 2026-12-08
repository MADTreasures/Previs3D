import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CircleCheck, CircleX, Crosshair, Download, Plus, Replace, Send, Trash2, TriangleAlert } from 'lucide-react';
import type { DepthCurve, ExportSettings, ExportTarget, MaskLayer, PoseOcclusionRule, ProjectDoc, VideoFormat, VideoQuality } from '../../core/types';
import { orderedNodeIds } from '../../core/document';
import { ID_PREFIX, newId } from '../../core/ids';
import { formatTimecode, frameFileName, frameToTime, lastFrame } from '../../core/timeline';
import { lineWidthPx } from '../../export/edges';
import { METADATA_FILE, PASS_FOLDERS, README_FILE, allPasses, isRenderableNode, planExport, slugify, type ExportPlan, type PassId, type PlannedOutput } from '../../export/plan';
import { canPickDirectory, canPickSaveFile } from '../../export/sinks';
import { VIDEO_CODEC_LABELS, VIDEO_QUALITY_LABELS, resolveVideoTarget, videoUnavailableMessage, type VideoTarget } from '../../export/video';
import {
  cancelExport,
  fitDepthRange,
  getExportState,
  renderExportPreview,
  resetExportState,
  startExport,
  subscribeExport,
  updateExportSettings,
  type ExportRunState,
  type PreviewImage,
} from '../../state/exportFlow';
import { currentFrame, discardPending, keyPending, setDialog, setFrame, toast, useStore } from '../../state/store';
import { Button, Dialog, IconButton, Menu, NumberField, Row, Segmented, Select, Slider, TextField, Toggle, cx, type MenuItem } from '../components/controls';
import { OutputSection } from '../panels/inspector/SceneSettings';
import { BridgeTarget } from './BridgeTarget';

/** Längere Bildseite der Vorschau im Dialog (Pixel). */
const PREVIEW_SIDE = 448;

const ALL_PASSES: ExportSettings['passes'] = allPasses();

/** Kurznamen aller Durchläufe (Auswahl für das Vorschauvideo). */
const PASS_NAMES: Record<PassId, string> = {
  rgb: 'RGB',
  depth: 'Depth',
  pose: 'Pose',
  mask: 'Masken',
  normal: 'Normalen',
  objectId: 'Objekt-IDs',
  contour: 'Konturen',
  lineart: 'Lineart',
  canny: 'Canny',
};

const SHORT_LABELS: Record<Exclude<PassId, 'mask'>, string> = {
  rgb: 'RGB',
  depth: 'Depth',
  pose: 'Pose',
  normal: 'Normalen',
  objectId: 'Objekt-IDs',
  contour: 'Konturen',
  lineart: 'Lineart',
  canny: 'Canny',
};

// ---------------------------------------------------------------------------
// Darstellung von Zahlen
// ---------------------------------------------------------------------------

function de(value: number, digits = 0): string {
  return value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Byte`;
  if (bytes < 1024 ** 2) return `${de(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${de(bytes / 1024 ** 2, 1)} MB`;
  return `${de(bytes / 1024 ** 3, 2)} GB`;
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, '0')} min` : `${seconds} s`;
}

const plural = (count: number, one: string, many: string): string => `${de(count)} ${count === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Vorschau
// ---------------------------------------------------------------------------

/**
 * Hält die Vorschaubilder aktuell: Nach jeder Änderung an Projekt, Zeitpunkt oder offenen
 * Änderungen wird – kurz verzögert und nie überlappend – neu gerendert.
 */
function useExportPreview(enabled: boolean, cameraId: string | null): { images: PreviewImage[]; busy: boolean } {
  const doc = useStore((s) => s.doc);
  const time = useStore((s) => s.time);
  const pending = useStore((s) => s.pending);
  const [images, setImages] = useState<PreviewImage[]>([]);
  const [busy, setBusy] = useState(false);
  const shown = useRef<PreviewImage[]>([]);
  const working = useRef(false);
  const again = useRef(false);
  const alive = useRef(true);
  // Immer die zuletzt gewählte Kamera rendern, auch wenn gerade noch eine Vorschau läuft.
  const camera = useRef(cameraId);
  camera.current = cameraId;

  const refresh = useCallback(async () => {
    if (working.current) {
      again.current = true;
      return;
    }
    working.current = true;
    setBusy(true);
    try {
      do {
        again.current = false;
        const result = await renderExportPreview(PREVIEW_SIDE, camera.current);
        if (!result) continue;
        if (!alive.current) {
          result.forEach((image) => URL.revokeObjectURL(image.url));
          return;
        }
        const previous = shown.current;
        shown.current = result;
        setImages(result);
        // Alte Adressen erst freigeben, wenn die neuen Bilder sicher angezeigt werden.
        window.setTimeout(() => previous.forEach((image) => URL.revokeObjectURL(image.url)), 2000);
      } while (again.current && alive.current);
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => void refresh(), 120);
    return () => window.clearTimeout(timer);
  }, [enabled, doc, time, pending, cameraId, refresh]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      shown.current.forEach((image) => URL.revokeObjectURL(image.url));
      shown.current = [];
    };
  }, []);

  return { images, busy };
}

// ---------------------------------------------------------------------------
// Vorschauvideo
// ---------------------------------------------------------------------------

interface VideoSupport {
  state: 'off' | 'checking' | 'ok' | 'unsupported';
  target: VideoTarget | null;
  /** Meldung, wenn der Browser das Video nicht kodieren kann. */
  message: string;
}

/** Fragt den Browser, in welchem Format er das Vorschauvideo in dieser Größe kodieren kann. */
function useVideoSupport(enabled: boolean, format: VideoFormat, width: number, height: number, fps: number, quality: VideoQuality): VideoSupport {
  const [support, setSupport] = useState<VideoSupport>({ state: enabled ? 'checking' : 'off', target: null, message: '' });
  useEffect(() => {
    if (!enabled) {
      setSupport({ state: 'off', target: null, message: '' });
      return;
    }
    let stale = false;
    setSupport({ state: 'checking', target: null, message: '' });
    resolveVideoTarget(format, width, height, fps, quality)
      .then((target) => {
        if (stale) return;
        setSupport(target ? { state: 'ok', target, message: '' } : { state: 'unsupported', target: null, message: videoUnavailableMessage(format, width, height) });
      })
      .catch((e: unknown) => {
        if (!stale) setSupport({ state: 'unsupported', target: null, message: `Die Videokodierung konnte nicht geladen werden (${e instanceof Error ? e.message : String(e)}).` });
      });
    return () => {
      stale = true;
    };
  }, [enabled, format, width, height, fps, quality]);
  return support;
}

// ---------------------------------------------------------------------------
// Bausteine
// ---------------------------------------------------------------------------

function PassCard({
  pass,
  title,
  on,
  onToggle,
  description,
  children,
}: {
  pass: PassId;
  title: ReactNode;
  on: boolean;
  onToggle: (on: boolean) => void;
  description: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={cx('pass-card', on && 'is-on')} data-testid={`pass-card-${pass}`}>
      <Toggle checked={on} onChange={onToggle} testId={`pass-${pass}`} />
      <div className="pass-title">{title}</div>
      <div className="note">{description}</div>
      {on && children && <div className="pass-options">{children}</div>}
    </div>
  );
}

/** Gemeinsame Darstellung von Konturen und Lineart (dieselben Einstellungen in beiden Karten). */
function LineOptions({ settings, set, testId }: { settings: ExportSettings; set: (recipe: (s: ExportSettings) => void) => void; testId: string }) {
  const plan = useStore((s) => s.doc.output);
  const px = lineWidthPx(plan.width, plan.height, settings.lines.width);
  return (
    <>
      <Row label="Linienstärke" title="Bezogen auf 512 Pixel kurze Bildseite; wächst mit der Auflösung, mindestens ein Pixel">
        <Slider value={settings.lines.width} min={0.5} max={8} step={0.25} precision={2} testId={`${testId}-width`} onChange={(v) => set((s) => void (s.lines.width = v))} />
      </Row>
      <Row label="Darstellung">
        <Segmented<'light' | 'dark'>
          value={settings.lines.invert ? 'dark' : 'light'}
          options={[
            { value: 'light', label: 'Weiß auf Schwarz', title: 'Üblich für Lineart- und Kanten-ControlNets' },
            { value: 'dark', label: 'Schwarz auf Weiß', title: 'Wie eine Zeichnung auf Papier' },
          ]}
          onChange={(v) => set((s) => void (s.lines.invert = v === 'dark'))}
        />
      </Row>
      <div className="note" data-testid={`${testId}-line-note`}>
        Linienstärke im Export: {de(px, px < 10 ? 1 : 0)} Pixel bei {plan.width} × {plan.height}. Stärke und Darstellung gelten für Konturen und Lineart gemeinsam.
      </div>
    </>
  );
}

function describeMembers(doc: ProjectDoc, layer: MaskLayer): string {
  const names = layer.nodeIds.filter((id) => doc.nodes[id]).map((id) => doc.nodes[id].name);
  if (names.length === 0) return 'Keine Objekte – diese Maske bleibt schwarz.';
  return names.join(', ');
}

function MaskLayers({ doc, settings }: { doc: ProjectDoc; settings: ExportSettings }) {
  const selection = useStore((s) => s.selection);
  const layers = settings.mask.layers;

  const candidates = useMemo(
    () =>
      orderedNodeIds(doc)
        .map((id) => doc.nodes[id])
        .filter((node) => isRenderableNode(node) || node.type === 'group'),
    [doc],
  );
  const figures = candidates.filter((node) => node.type === 'figure' || node.type === 'asset');
  const selected = selection.filter((id) => doc.nodes[id] && (isRenderableNode(doc.nodes[id]) || doc.nodes[id].type === 'group'));

  const uniqueName = (wanted: string, taken: readonly string[]): string => {
    let name = wanted;
    for (let n = 2; taken.includes(name); n++) name = `${wanted} ${n}`;
    return name;
  };

  const addLayer = (name: string, nodeIds: string[]) =>
    updateExportSettings((s) => {
      s.mask.layers.push({ id: newId(ID_PREFIX.mask), name: uniqueName(name, s.mask.layers.map((l) => l.name)), nodeIds });
    });

  const items: MenuItem[] = [
    {
      label: selected.length > 0 ? `Aus der Auswahl im Editor (${plural(selected.length, 'Objekt', 'Objekte')})` : 'Aus der Auswahl im Editor (nichts ausgewählt)',
      disabled: selected.length === 0,
      testId: 'mask-add-selection',
      onClick: () => addLayer(selected.length === 1 ? doc.nodes[selected[0]].name : 'Auswahl', [...selected]),
    },
    {
      label: 'Alle Figuren und Modelle gemeinsam',
      disabled: figures.length === 0,
      testId: 'mask-add-all-figures',
      onClick: () =>
        addLayer(
          'Alle Figuren',
          figures.map((f) => f.id),
        ),
    },
    {
      label: 'Je Figur eine eigene Ebene',
      disabled: figures.length === 0,
      testId: 'mask-add-each-figure',
      onClick: () =>
        updateExportSettings((s) => {
          for (const figure of figures) {
            const exists = s.mask.layers.some((l) => l.nodeIds.length === 1 && l.nodeIds[0] === figure.id);
            if (!exists) s.mask.layers.push({ id: newId(ID_PREFIX.mask), name: uniqueName(figure.name, s.mask.layers.map((l) => l.name)), nodeIds: [figure.id] });
          }
        }),
    },
    { label: '', separator: true },
    ...candidates.slice(0, 28).map((node) => ({ label: node.name, onClick: () => addLayer(node.name, [node.id]) })),
  ];

  return (
    <>
      {layers.length === 0 ? (
        <div className="note">
          Ohne eigene Ebenen entsteht automatisch die Maske <b>Figuren</b> mit allen Figuren und importierten Modellen (Ordner <code>mask_figuren</code>).
        </div>
      ) : (
        <div className="mask-layers">
          {layers.map((layer) => (
            <div className="mask-layer" key={layer.id} data-testid="mask-layer">
              <TextField
                value={layer.name}
                onChange={(name) =>
                  updateExportSettings((s) => {
                    const target = s.mask.layers.find((l) => l.id === layer.id);
                    if (target && name.trim()) target.name = name.trim();
                  })
                }
              />
              <IconButton
                icon={<Replace size={14} />}
                label={selected.length > 0 ? 'Inhalt durch die Auswahl im Editor ersetzen' : 'Inhalt ersetzen: zuerst im Editor Objekte auswählen'}
                disabled={selected.length === 0}
                tip="left"
                onClick={() =>
                  updateExportSettings((s) => {
                    const target = s.mask.layers.find((l) => l.id === layer.id);
                    if (target) target.nodeIds = [...selected];
                  })
                }
              />
              <IconButton
                icon={<Trash2 size={14} />}
                label="Ebene entfernen"
                tip="left"
                danger
                onClick={() =>
                  updateExportSettings((s) => {
                    s.mask.layers = s.mask.layers.filter((l) => l.id !== layer.id);
                  })
                }
              />
              <div className={cx('members', layer.nodeIds.every((id) => !doc.nodes[id]) && 'is-empty')} title={describeMembers(doc, layer)}>
                {describeMembers(doc, layer)}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="inline-row">
        <Menu
          testId="mask-add"
          items={items}
          trigger={
            <>
              <Plus size={13} /> Ebene hinzufügen
            </>
          }
        />
      </div>
      <Toggle
        checked={settings.mask.antialias}
        label="Kanten glätten (Zwischenwerte am Rand statt hartem Schwarz/Weiß)"
        onChange={(v) =>
          updateExportSettings((s) => {
            s.mask.antialias = v;
          })
        }
      />
    </>
  );
}

interface TreeLine {
  path: string;
  detail: string;
  /** Eingerückt: Inhalt eines Kameraordners (Export mit mehreren Kameras). */
  nested?: boolean;
}

/** Dateien je Kamera: Bilder, Pose-JSON, Videos, Metadaten und Liesmich. */
function filesPerCamera(plan: ExportPlan): number {
  return (plan.writeImages ? plan.outputs.length * plan.frames.length : 0) + (plan.poseJson ? plan.frames.length : 0) + plan.videos.length + 2;
}

/** Beschreibt Ordner und Dateien, die der Export schreibt. */
function describeFiles(plan: ExportPlan, video: VideoTarget | null): TreeLine[] {
  const count = plan.frames.length;
  const range = count === 1 ? frameFileName(plan.first) : `${frameFileName(plan.first)} … ${frameFileName(plan.last)}`;
  const multi = plan.cameras.length > 1;
  const content: TreeLine[] = plan.writeImages ? plan.outputs.map((output) => ({ path: `${output.folder}/`, detail: `${de(count)} × PNG · ${range}` })) : [];
  if (plan.poseJson) content.push({ path: `${PASS_FOLDERS.poseJson}/`, detail: `${de(count)} × JSON · ${range}` });
  for (const v of plan.videos) {
    content.push({
      path: `${v.base}.${video ? video.extension : '…'}`,
      detail: `Vorschauvideo${video ? ` · ${VIDEO_CODEC_LABELS[video.codec]}` : ''} · ${de(count)} Bilder · ${plan.videoSize.width} × ${plan.videoSize.height}`,
    });
  }
  content.push({ path: METADATA_FILE, detail: multi ? 'Angaben zu dieser Kamera: Auflösung, Bildrate, Kodierungen, IDs' : 'Auflösung, Bildrate, Kamera, Kodierungen, IDs' });
  content.push({ path: README_FILE, detail: multi ? 'Kurzbeschreibung des Kameraordners' : 'Kurzbeschreibung des Pakets' });
  if (!multi) return content;
  // Mehrere Kameras: je Kamera ein Ordner mit demselben Inhalt, dazu die Übersicht des Pakets.
  const each = filesPerCamera(plan);
  return [
    ...plan.cameras.map((camera) => ({ path: `${camera.folder}/`, detail: `Kamera „${camera.name}“ · ${plural(each, 'Datei', 'Dateien')}` })),
    { path: 'in jedem Kameraordner:', detail: '' },
    ...content.map((line) => ({ ...line, nested: true })),
    { path: METADATA_FILE, detail: 'Übersicht: Kameras, Ordner und gemeinsame Angaben' },
    { path: README_FILE, detail: 'Kurzbeschreibung des Pakets' },
  ];
}

function thumbLabel(output: PlannedOutput): string {
  return output.pass === 'mask' ? `Maske: ${output.layer?.name ?? ''}` : SHORT_LABELS[output.pass];
}

function ResultPanel({ run, direct, onAgain }: { run: ExportRunState; direct: boolean; onAgain: () => void }) {
  if (run.status === 'done' && run.result && run.summary) {
    const { result, summary } = run;
    const delivery = result.kind === 'comfyui' ? result.bridge : undefined;
    const where = delivery
      ? `Übertragen an ComfyUI (${delivery.address}): ${result.name}.`
      : result.kind === 'zip-file'
        ? `Gespeichert als „${result.name}“.`
        : result.kind === 'folder'
          ? `Geschrieben in den Ordner „${result.path ?? result.name}“.`
          : `Als Download „${result.name}“ übergeben – die Datei liegt im Download-Ordner des Browsers.`;
    const videoLine =
      summary.videos.length > 0
        ? summary.videos.map((v) => `${result.kind === 'video-download' ? result.name : v.file} (${VIDEO_CODEC_LABELS[v.codec as keyof typeof VIDEO_CODEC_LABELS] ?? v.codec}, ${v.width} × ${v.height}, ${formatBytes(v.bytes)})`).join(' · ')
        : null;
    return (
      <div className="result-item is-ok" data-testid="export-result" data-status="done" data-kind={result.kind} data-revision={delivery?.revision}>
        <strong className="result-title">
          <CircleCheck size={15} /> {delivery ? 'Übertragung abgeschlossen' : 'Export abgeschlossen'}
        </strong>
        <div>
          {summary.cameras.length > 1 ? `${plural(summary.cameras.length, 'Kamera', 'Kameras')} · ` : ''}
          {plural(summary.frames, 'Frame', 'Frames')} · {plural(result.files, 'Datei', 'Dateien')} · {formatBytes(result.bytes)} · {formatDuration(summary.elapsedMs)}
        </div>
        <div className="note">{where}</div>
        {videoLine && (
          <div className="note" data-testid="export-result-videos">
            {plural(summary.videos.length, 'Vorschauvideo', 'Vorschauvideos')}: {videoLine}
          </div>
        )}
        {delivery ? (
          <div className="note" data-testid="export-result-bridge">
            Die Node <b>Previs Bridge</b> mit dem Kanal „{delivery.channel}“ liefert ab dem nächsten Lauf des Workflows diesen Stand: {plural(summary.frames, 'Bild', 'Bilder')} je Ausgang,{' '}
            {summary.width} × {summary.height} Pixel, {de(summary.fps, summary.fps % 1 ? 2 : 0)} Bilder/s.{' '}
            {summary.cameras.length > 1 && (
              <span data-testid="export-result-cameras">
                Der Stand enthält {summary.cameras.length} Kameras ({summary.cameras.map((camera) => `„${camera.name}“`).join(', ')}). Welche die Node ausgibt, bestimmt ihr Feld <b>kamera</b>:
                Name, Ordner oder laufende Nummer – leer bedeutet die erste. Für mehrere Kameras im selben Workflow je Kamera eine Node anlegen.{' '}
              </span>
            )}
            {!delivery.runRequested
              ? 'Ein Lauf, der schon eingereiht ist, behält seinen bisherigen Stand.'
              : !delivery.comfyRunning
                ? 'Der Bridge-Server läuft ohne ComfyUI – ein Workflow wurde deshalb nicht gestartet.'
                : delivery.clients === 0
                  ? 'Der Start des Workflows war gewünscht, es ist aber kein ComfyUI-Fenster geöffnet. Bitte den Workflow dort von Hand starten.'
                  : 'ComfyUI wurde gebeten, den geöffneten Workflow auszuführen; ob er gestartet ist, zeigt die Meldung in ComfyUI.'}
          </div>
        ) : result.kind === 'video-download' || !summary.imageSequences ? (
          <div className="note">
            Das Video ist zum Sichten und Weitergeben gedacht. Als Referenz für ComfyUI eignen sich die Bildfolgen besser (verlustfrei); ein Videoknoten kann die Datei aber ebenfalls laden.
          </div>
        ) : result.kind === 'png-download' ? (
          <div className="note">
            Das Bild lässt sich in ComfyUI mit einem Bild-Ladeknoten verwenden. Für Pakete mit Metadaten mehrere Durchläufe oder eine Sequenz exportieren; Einzelheiten in{' '}
            <code>docs/COMFYUI.md</code>.
          </div>
        ) : (
          <details className="next-steps">
            <summary>So geht es in ComfyUI weiter</summary>
            <ol>
              {result.kind !== 'folder' && <li>ZIP-Datei entpacken.</li>}
              {summary.cameras.length > 1 && (
                <li>
                  Jede Kamera liegt in einem eigenen Ordner ({summary.cameras.map((camera) => camera.folder).join(', ')}); die Übersicht steht in <code>{METADATA_FILE}</code> im obersten Ordner.
                </li>
              )}
              <li>
                {summary.cameras.length > 1 ? 'Im Ordner der gewünschten Kamera jeden' : 'Jeden'} Ordner als Bildfolge laden: <code>rgb</code> als Bild- oder Videovorlage, <code>depth</code>, <code>pose</code> und <code>normal</code> als Steuerbilder,{' '}
                <code>mask_…</code> als Masken.
              </li>
              <li>
                Im Workflow dieselben Werte einstellen: {summary.width} × {summary.height} Pixel, {plural(summary.frames, 'Bild', 'Bilder')}, {de(summary.fps, summary.fps % 1 ? 2 : 0)} Bilder/s.
              </li>
            </ol>
            <div className="note">
              Welche Referenzen ausgewertet werden, hängt vom Videomodell und vom Workflow ab. Die Referenzen lenken das Ergebnis, garantieren aber kein identisches Bild. Alle Kodierungen stehen in{' '}
              <code>{METADATA_FILE}</code>; Einzelheiten in <code>docs/COMFYUI.md</code>.
            </div>
          </details>
        )}
        <div className="inline-row">
          <Button onClick={onAgain}>{delivery ? 'Weitere Übertragung vorbereiten' : 'Weiteren Export vorbereiten'}</Button>
        </div>
      </div>
    );
  }
  if (run.status === 'cancelled') {
    return (
      <div className="result-item" data-testid="export-result" data-status="cancelled">
        <strong className="result-title">
          <CircleX size={15} /> {direct ? 'Übertragung abgebrochen' : 'Export abgebrochen'}
        </strong>
        <div className="note">{run.note}</div>
      </div>
    );
  }
  if (run.status === 'error') {
    return (
      <div className="result-item is-error" data-testid="export-result" data-status="error">
        <strong className="result-title">
          <TriangleAlert size={15} /> {direct ? 'Übertragung nicht möglich' : 'Export nicht möglich'}
        </strong>
        <div>{run.error}</div>
      </div>
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

export function ExportDialog() {
  const doc = useStore((s) => s.doc);
  const frame = useStore((s) => currentFrame(s));
  const pendingCount = useStore((s) => Object.keys(s.pending).length);
  const run = useSyncExternalStore(subscribeExport, getExportState);
  const settings = doc.exportSettings;
  const running = run.status === 'running';

  const [selectedFolder, setSelectedFolder] = useState<string>(PASS_FOLDERS.rgb);
  const [subfolder, setSubfolder] = useState(true);
  const [fitting, setFitting] = useState(false);
  /** Kamera der Vorschau bei einem Export mit mehreren Kameras (sonst die Kamera des Exports). */
  const [previewCameraId, setPreviewCameraId] = useState<string | null>(null);

  const plan = useMemo(() => planExport(doc, settings, frame), [doc, settings, frame]);
  const previewPlan = useMemo(() => planExport(doc, { ...settings, passes: ALL_PASSES, range: { ...settings.range, mode: 'current' } }, frame), [doc, settings, frame]);
  const multiCamera = plan.cameras.length > 1;
  const previewCamera = plan.cameras.find((camera) => camera.id === previewCameraId) ?? plan.cameras[0] ?? null;
  const { images, busy } = useExportPreview(!running, previewCamera?.id ?? null);
  const videoSupport = useVideoSupport(plan.videos.length > 0, settings.video.format, plan.videoSize.width, plan.videoSize.height, plan.fps, settings.video.quality);
  /** Der Browser kann das verlangte Video nicht kodieren: Der Export würde scheitern. */
  const videoBlocked = plan.videos.length > 0 && videoSupport.state === 'unsupported';

  // Beim Öffnen und Schließen steht kein altes Ergebnis mehr im Dialog.
  useEffect(() => {
    resetExportState();
    return () => resetExportState();
  }, []);

  const set = (recipe: (s: ExportSettings) => void) => updateExportSettings(recipe);
  const close = () => setDialog(null);

  const timeline = doc.timeline;
  const maxFrame = lastFrame(timeline);
  const cameras = useMemo(
    () =>
      orderedNodeIds(doc)
        .map((id) => doc.nodes[id])
        .filter((node) => node.type === 'camera'),
    [doc],
  );
  const activeCamera = doc.activeCameraId ? doc.nodes[doc.activeCameraId] : null;
  const chosenCameras = new Set(settings.cameraIds);
  const baseName = slugify(doc.meta.name, 'projekt');

  const fileSaveAvailable = canPickSaveFile();
  const folderAvailable = canPickDirectory();
  /** Gewähltes Ziel; „Ordner“ fällt auf „ZIP-Datei“ zurück, wenn der Browser nicht in Ordner schreiben kann. */
  const target: ExportTarget = settings.target === 'comfyui' ? 'comfyui' : settings.target === 'folder' && folderAvailable ? 'folder' : 'zip';
  const direct = target === 'comfyui';
  const sequence = plan.frames.length > 1;
  const enabledFolders = new Set(plan.outputs.map((o) => o.folder));
  const selected = previewPlan.outputs.find((o) => o.folder === selectedFolder) ?? previewPlan.outputs[0] ?? null;
  const selectedImage = selected ? images.find((image) => image.folder === selected.folder) : undefined;
  const outsideRange = settings.range.mode !== 'current' && (frame < plan.first || frame > plan.last);

  const scopeNote =
    settings.range.mode === 'current'
      ? `Nur Frame ${frame} (Zeit ${de(frameToTime(frame, timeline.fps), 3)} s) – genau das Bild, das der Editor gerade zeigt.`
      : `${plural(plan.frames.length, 'Bild', 'Bilder')} je Durchlauf${multiCamera ? ' und Kamera' : ''} · Frames ${plan.first} bis ${plan.last} · ${de(plan.frames.length / timeline.fps, 2)} s bei ${de(timeline.fps, timeline.fps % 1 ? 2 : 0)} Bildern/s`;

  const startLabel = direct
    ? 'An ComfyUI senden'
    : plan.singleImage
      ? 'Bild speichern'
      : plan.singleVideo
        ? 'Video speichern'
        : !plan.writeImages
          ? 'Videos exportieren'
          : sequence
            ? 'Sequenz exportieren'
            : 'Bilder exportieren';
  const videoExtension = videoSupport.target?.extension ?? (settings.video.format === 'webm' ? 'webm' : 'mp4');
  const toggleVideoPass = (pass: PassId) =>
    set((s) => {
      s.video.passes = s.video.passes.includes(pass) ? s.video.passes.filter((p) => p !== pass) : [...s.video.passes, pass];
    });

  const fit = async () => {
    setFitting(true);
    try {
      const ok = await fitDepthRange();
      if (!ok) toast('info', 'Es wurden keine Objekte gefunden, an die sich der Tiefenbereich anpassen ließe.');
    } finally {
      setFitting(false);
    }
  };

  const progress = run.progress;
  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const progressText = !progress
    ? direct
      ? 'Die Verbindung zu ComfyUI wird aufgebaut …'
      : 'Export wird vorbereitet …'
    : progress.phase === 'prepare'
      ? 'Modelle und Texturen werden vorbereitet …'
      : progress.phase === 'video'
        ? 'Vorschauvideo wird fertiggestellt …'
        : progress.phase === 'finish'
          ? direct
            ? 'Der Stand wird in ComfyUI veröffentlicht …'
            : 'Metadaten werden geschrieben …'
        : [
            `Frame ${progress.frame}`,
            `${de(progress.done)} von ${de(progress.total)} Frames fertig`,
            plural(progress.files, 'Datei', 'Dateien'),
            formatBytes(progress.bytes),
            progress.remainingMs !== null ? `noch etwa ${formatDuration(progress.remainingMs)}` : null,
          ]
            .filter(Boolean)
            .join(' · ');

  const footer = running ? (
    <>
      <div className="export-progress" data-testid="export-progress">
        <div className="progress">
          <div style={{ width: `${percent}%` }} />
        </div>
        <div className="note">{progressText}</div>
      </div>
      <Button variant="danger" onClick={cancelExport} testId="export-cancel">
        Abbrechen
      </Button>
    </>
  ) : (
    <>
      <div className="note export-foot-note" data-testid="export-summary">
        {plan.problems.length > 0
          ? plan.problems[0]
          : videoBlocked
            ? videoSupport.message
            : plan.singleImage
              ? `Eine PNG-Datei · ${plan.width} × ${plan.height} Pixel`
              : plan.singleVideo
                ? `Eine Videodatei · ${plural(plan.frames.length, 'Bild', 'Bilder')} · ${plan.videoSize.width} × ${plan.videoSize.height} Pixel`
                : !plan.writeImages
                  ? `${plural(plan.totalFiles, 'Datei', 'Dateien')} · ${multiCamera ? `${plural(plan.cameras.length, 'Kamera', 'Kameras')} × ` : ''}${plural(plan.videos.length, 'Video', 'Videos')} mit je ${plural(plan.frames.length, 'Bild', 'Bildern')} · ${plan.videoSize.width} × ${plan.videoSize.height} Pixel`
                  : `${plural(plan.totalFiles, 'Datei', 'Dateien')} · ${multiCamera ? `${plural(plan.cameras.length, 'Kamera', 'Kameras')} × ` : ''}${plural(plan.outputs.length, 'Bildordner', 'Bildordner')} × ${plural(plan.frames.length, 'Frame', 'Frames')}${
                      plan.videos.length > 0 ? ` · ${plural(plan.videos.length * plan.cameras.length, 'Video', 'Videos')}` : ''
                    } · ${plan.width} × ${plan.height} Pixel${direct ? ' · direkt an ComfyUI' : ''}`}
      </div>
      <span className="spacer" />
      <Button onClick={close}>Schließen</Button>
      <Button variant="primary" icon={direct ? <Send size={14} /> : <Download size={14} />} disabled={plan.problems.length > 0 || videoBlocked} onClick={() => void startExport({ subfolder })} testId="export-start">
        {startLabel}
      </Button>
    </>
  );

  return (
    <Dialog title="Referenzbilder exportieren" onClose={running ? undefined : close} width={1120} footer={footer} testId="export-dialog" bodyClass="is-flush">
      <div className="export-layout">
        {/* ------------------------------------------------------------ Einstellungen */}
        <fieldset className="export-settings" disabled={running}>
          <div className="export-group">
            <h3>Umfang</h3>
            <Segmented<ExportSettings['range']['mode']>
              value={settings.range.mode}
              options={[
                { value: 'current', label: 'Aktueller Frame', title: 'Ein einzelnes Bild je Durchlauf' },
                { value: 'all', label: 'Gesamte Timeline', title: 'Alle Frames der Timeline' },
                { value: 'custom', label: 'Bereich', title: 'Frames von … bis …' },
              ]}
              onChange={(mode) =>
                set((s) => {
                  s.range.mode = mode;
                  if (mode === 'custom') {
                    s.range.startFrame = Math.max(0, Math.min(maxFrame, s.range.startFrame));
                    s.range.endFrame = Math.max(s.range.startFrame, Math.min(maxFrame, s.range.endFrame || maxFrame));
                  }
                })
              }
            />
            {settings.range.mode === 'custom' && (
              <Row label="Frames">
                <NumberField
                  label="von"
                  value={plan.first}
                  min={0}
                  max={maxFrame}
                  step={1}
                  precision={0}
                  integer
                  testId="range-start"
                  onChange={(v) =>
                    set((s) => {
                      s.range.startFrame = v;
                      s.range.endFrame = Math.max(v, s.range.endFrame);
                    })
                  }
                />
                <NumberField
                  label="bis"
                  value={plan.last}
                  min={0}
                  max={maxFrame}
                  step={1}
                  precision={0}
                  integer
                  testId="range-end"
                  onChange={(v) =>
                    set((s) => {
                      s.range.endFrame = v;
                      s.range.startFrame = Math.min(v, s.range.startFrame);
                    })
                  }
                />
              </Row>
            )}
            <div className="note" data-testid="scope-note">
              {scopeNote}
            </div>
            {pendingCount > 0 && (
              <div className="callout warn" data-testid="export-pending">
                <TriangleAlert size={14} />
                <div>
                  {sequence
                    ? `${plural(pendingCount, 'Änderung ist', 'Änderungen sind')} noch nicht als Keyframe gespeichert und ${pendingCount === 1 ? 'fließt' : 'fließen'} deshalb nicht in die Sequenz ein.`
                    : `${plural(pendingCount, 'Änderung ist', 'Änderungen sind')} noch nicht als Keyframe gespeichert. Im Einzelbild ${pendingCount === 1 ? 'ist sie' : 'sind sie'} enthalten.`}
                  <div className="inline-row">
                    <Button onClick={keyPending}>Als Keyframe setzen</Button>
                    <Button variant="ghost" onClick={discardPending}>
                      Verwerfen
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="export-group">
            <h3>Kamera und Bildgröße</h3>
            <Segmented<'single' | 'multi'>
              value={settings.multiCamera ? 'multi' : 'single'}
              testId="export-camera-mode"
              options={[
                { value: 'single', label: 'Eine Kamera', title: 'Alle Durchläufe aus einer Kamera' },
                { value: 'multi', label: 'Mehrere Kameras', title: 'Alle Durchläufe je angekreuzter Kamera – in einem Exportlauf, je Frame aus demselben Szenenzustand' },
              ]}
              onChange={(mode) =>
                set((s) => {
                  s.multiCamera = mode === 'multi';
                  // Beim ersten Umschalten ist die bisherige Kamera des Exports angekreuzt.
                  if (s.multiCamera && s.cameraIds.length === 0) {
                    const current = s.cameraId && doc.nodes[s.cameraId]?.type === 'camera' ? s.cameraId : doc.activeCameraId;
                    if (current && doc.nodes[current]?.type === 'camera') s.cameraIds = [current];
                  }
                })
              }
            />
            {settings.multiCamera ? (
              <>
                <div className="camera-picks" data-testid="export-cameras">
                  {cameras.length === 0 && <div className="note">Die Szene enthält keine Kamera.</div>}
                  {cameras.map((camera) => {
                    const planned = plan.cameras.find((entry) => entry.id === camera.id);
                    return (
                      <div className="camera-pick" key={camera.id} data-testid="export-camera-pick" data-camera={camera.id}>
                        <Toggle
                          checked={chosenCameras.has(camera.id)}
                          label={camera.name}
                          testId={`export-camera-pick-${camera.id}`}
                          onChange={(on) =>
                            set((s) => {
                              s.cameraIds = on ? [...s.cameraIds.filter((id) => id !== camera.id), camera.id] : s.cameraIds.filter((id) => id !== camera.id);
                            })
                          }
                        />
                        {camera.id === doc.activeCameraId && <span className="camera-tag">aktiv</span>}
                        {planned?.folder ? <code title="Ordner dieser Kamera im Paket">{planned.folder}/</code> : null}
                      </div>
                    );
                  })}
                </div>
                {cameras.length > 1 && (
                  <div className="inline-row">
                    <Button variant="ghost" testId="export-cameras-all" onClick={() => set((s) => void (s.cameraIds = cameras.map((camera) => camera.id)))}>
                      Alle ankreuzen
                    </Button>
                    <Button variant="ghost" testId="export-cameras-none" onClick={() => set((s) => void (s.cameraIds = []))}>
                      Keine
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <Row label="Kamera">
                <Select<string>
                  value={settings.cameraId && doc.nodes[settings.cameraId]?.type === 'camera' ? settings.cameraId : ''}
                  testId="export-camera"
                  options={[
                    { value: '', label: activeCamera ? `Aktive Ausgabekamera (${activeCamera.name})` : 'Aktive Ausgabekamera (keine vorhanden)' },
                    ...cameras.map((camera) => ({ value: camera.id, label: camera.name })),
                  ]}
                  onChange={(value) =>
                    set((s) => {
                      s.cameraId = value || null;
                    })
                  }
                />
              </Row>
            )}
            <div className="note" data-testid="export-camera-note">
              {!settings.multiCamera
                ? 'Alle Durchläufe verwenden dieselbe Kamera, Projektion und Auflösung.'
                : multiCamera
                  ? `Jede der ${plan.cameras.length} Kameras erhält alle Durchläufe in einem eigenen Ordner – je Frame aus demselben Szenenzustand, mit derselben Bildgröße und Bildrate. Reihenfolge wie im Szenenbaum.`
                  : plan.cameras.length === 1
                    ? 'Mit einer angekreuzten Kamera entsteht dasselbe Paket wie bei „Eine Kamera“ – ohne Kameraordner.'
                    : 'Bitte mindestens eine Kamera ankreuzen.'}
            </div>
            <OutputSection />
          </div>

          <div className="export-group">
            <h3>Durchläufe</h3>

            <PassCard
              pass="rgb"
              title="RGB / Beauty"
              on={settings.passes.rgb}
              onToggle={(v) => set((s) => void (s.passes.rgb = v))}
              description="Farbbild mit Materialien, Licht und Schatten – wie in der Kameraansicht, ohne Raster, Gizmos oder Auswahlrahmen."
            >
              <Toggle checked={settings.rgb.transparentBackground} label="Transparenter Hintergrund (PNG mit Alphakanal)" testId="rgb-transparent" onChange={(v) => set((s) => void (s.rgb.transparentBackground = v))} />
            </PassCard>

            <PassCard
              pass="depth"
              title="Depth (Tiefe)"
              on={settings.passes.depth}
              onToggle={(v) => set((s) => void (s.passes.depth = v))}
              description={`Graustufenbild der Entfernung entlang der Blickrichtung: nah = ${settings.depth.invert ? 'dunkel' : 'hell'}, fern = ${settings.depth.invert ? 'hell' : 'dunkel'}. Ohne Licht und Effekte.`}
            >
              <Row label="Bereich" title="Entfernungen entlang der Blickrichtung, die auf den Graustufenbereich verteilt werden">
                <NumberField label="nah" value={settings.depth.near} min={0.01} max={5000} step={0.05} precision={2} unit="m" testId="depth-near" onChange={(v) => set((s) => void (s.depth.near = v))} />
                <NumberField label="fern" value={settings.depth.far} min={0.02} max={10000} step={0.05} precision={2} unit="m" testId="depth-far" onChange={(v) => set((s) => void (s.depth.far = v))} />
              </Row>
              <div className="inline-row">
                <Button
                  icon={<Crosshair size={13} />}
                  disabled={fitting}
                  onClick={() => void fit()}
                  testId="depth-fit"
                  title="Setzt die Grenzen so, dass alle Objekte in allen zu exportierenden Frames dazwischen liegen"
                >
                  An Szene anpassen
                </Button>
              </div>
              <Row label="Verlauf">
                <Segmented<DepthCurve>
                  value={settings.depth.curve}
                  options={[
                    { value: 'linear', label: 'Linear', title: 'Gleichmäßig in Metern zwischen nah und fern' },
                    {
                      value: 'inverse',
                      label: 'Invers (Disparität)',
                      title: 'Gleichmäßig im Kehrwert der Entfernung: nahe Bereiche erhalten mehr Abstufungen – ähnlich den Tiefenkarten von MiDaS oder Depth Anything',
                    },
                  ]}
                  onChange={(v) => set((s) => void (s.depth.curve = v))}
                />
              </Row>
              <Row label="Helligkeit">
                <Segmented<'bright' | 'dark'>
                  value={settings.depth.invert ? 'dark' : 'bright'}
                  options={[
                    { value: 'bright', label: 'Nah = hell', title: 'Üblich für Depth-ControlNets' },
                    { value: 'dark', label: 'Nah = dunkel' },
                  ]}
                  onChange={(v) => set((s) => void (s.depth.invert = v === 'dark'))}
                />
              </Row>
              <Row label="Bittiefe">
                <Segmented<'8' | '16'>
                  value={settings.depth.bitDepth === 16 ? '16' : '8'}
                  options={[
                    { value: '8', label: '8 Bit', title: '256 Stufen – von allen Programmen lesbar' },
                    { value: '16', label: '16 Bit', title: '65 536 Stufen als echtes 16-Bit-Graustufen-PNG' },
                  ]}
                  onChange={(v) => set((s) => void (s.depth.bitDepth = v === '16' ? 16 : 8))}
                />
              </Row>
              <Toggle
                checked={settings.depth.includeGround}
                label="Boden einbeziehen (gilt auch für Normalen)"
                title="Ausgeschaltet erhält der Boden den Hintergrundwert. Ein sichtbarer Boden verdeckt weiterhin – wie im Farbbild –, was unter ihm liegt."
                testId="depth-ground"
                onChange={(v) => set((s) => void (s.depth.includeGround = v))}
              />
              <div className="note">Die Grenzen gelten unverändert für die ganze Sequenz. Werte außerhalb werden auf nah bzw. fern begrenzt; der Hintergrund erhält den Wert für fern.</div>
            </PassCard>

            <PassCard
              pass="pose"
              title="Pose (OpenPose BODY_18)"
              on={settings.passes.pose}
              onToggle={(v) => set((s) => void (s.passes.pose = v))}
              description="Skelettbild mit 18 Körperpunkten je Figur auf schwarzem Grund, auf Wunsch mit Hand- und Gesichtspunkten – berechnet aus den 3D-Gelenken und der Ausgabekamera."
            >
              <Row label="Linienstärke">
                <Slider value={settings.pose.lineScale} min={0.25} max={3} step={0.05} precision={2} onChange={(v) => set((s) => void (s.pose.lineScale = v))} />
              </Row>
              <Row label="Verdeckung">
                <Select<PoseOcclusionRule>
                  value={settings.pose.occlusion}
                  testId="pose-occlusion"
                  options={[
                    { value: 'none', label: 'Alle Punkte zeichnen, auch verdeckte' },
                    { value: 'face', label: 'Verdeckte Gesichtspunkte weglassen' },
                    { value: 'all', label: 'Alle verdeckten Punkte weglassen' },
                  ]}
                  onChange={(v) => set((s) => void (s.pose.occlusion = v))}
                />
              </Row>
              <Toggle
                checked={settings.pose.includeMappedAssets}
                label="Importierte Figuren mit erkanntem Skelett einbeziehen"
                onChange={(v) => set((s) => void (s.pose.includeMappedAssets = v))}
              />
              <Toggle
                checked={settings.pose.hands}
                label="Hände: 21 Punkte je Hand"
                title="Handgelenk, Fingergelenke und Fingerspitzen mit farbigen Verbindungen, wie OpenPose und DWPose sie zeichnen"
                testId="pose-hands"
                onChange={(v) => set((s) => void (s.pose.hands = v))}
              />
              <Toggle
                checked={settings.pose.face}
                label="Gesicht: 68 Punkte"
                title="Kontur, Brauen, Nase, Augen und Lippen als weiße Punkte; sie folgen dem Gesichtsausdruck der Figur"
                testId="pose-face"
                onChange={(v) => set((s) => void (s.pose.face = v))}
              />
              <Toggle
                checked={settings.pose.pupils}
                disabled={!settings.pose.face}
                label="Pupillen: 2 weitere Gesichtspunkte"
                title="Mit Pupillen sind es die 70 Gesichtspunkte von OpenPose, ohne die 68 von DWPose"
                testId="pose-pupils"
                onChange={(v) => set((s) => void (s.pose.pupils = v))}
              />
              <Toggle checked={settings.pose.writeJson} label="Punkte zusätzlich als JSON speichern (Ordner pose_keypoints)" testId="pose-json" onChange={(v) => set((s) => void (s.pose.writeJson = v))} />
              <div className="note">
                Punkte außerhalb des Bildes oder hinter der Kamera werden nicht gezeichnet. Hand- und Gesichtspunkte liefert die Standardfigur; importierte Figuren liefern Handpunkte, wenn ihre
                Fingerknochen zugeordnet sind.
              </div>
            </PassCard>

            <PassCard
              pass="mask"
              title="Masken"
              on={settings.passes.mask}
              onToggle={(v) => set((s) => void (s.passes.mask = v))}
              description="Schwarz-Weiß-Bild je Ebene: weiß ist der sichtbare Teil der gewählten Objekte. Was davor steht, verdeckt auch in der Maske."
            >
              <MaskLayers doc={doc} settings={settings} />
            </PassCard>

            <PassCard
              pass="normal"
              title="Normalen"
              on={settings.passes.normal}
              onToggle={(v) => set((s) => void (s.passes.normal = v))}
              description="Flächenrichtung im Kameraraum als Farbe (X rechts = Rot, Y oben = Grün, Z zur Kamera = Blau). Hintergrund (128, 128, 255)."
            />

            <PassCard
              pass="objectId"
              title="Objekt-IDs"
              on={settings.passes.objectId}
              onToggle={(v) => set((s) => void (s.passes.objectId = v))}
              description="Jedes Objekt in einer festen, eindeutigen Farbe; die Zuordnung steht in metadata.json. Hintergrund und Boden sind schwarz."
            />

            <PassCard
              pass="contour"
              title="Konturen"
              on={settings.passes.contour}
              onToggle={(v) => set((s) => void (s.passes.contour = v))}
              description="Umrisslinien der Objekte, aus der Geometrie berechnet – unabhängig von Licht, Schatten, Farben und Texturen."
            >
              <Toggle
                checked={settings.lines.innerContours}
                label="Innere Konturen zeichnen"
                title="Linien auch dort, wo sich Teile eines Objekts überdecken – etwa ein Arm vor dem Körper. Bei Standardfiguren werden Arme, Beine und Rumpf immer voneinander abgegrenzt."
                testId="lines-inner"
                onChange={(v) => set((s) => void (s.lines.innerContours = v))}
              />
              <LineOptions settings={settings} set={set} testId="contour" />
            </PassCard>

            <PassCard
              pass="lineart"
              title="Lineart"
              on={settings.passes.lineart}
              onToggle={(v) => set((s) => void (s.passes.lineart = v))}
              description="Linienzeichnung der Szene: Umrisse, innere Konturen und zusätzlich die Kanten der Formen (Flächenknicke), ebenfalls aus der Geometrie berechnet."
            >
              <Row label="Knickwinkel" title="Eine Kante wird gezeichnet, wenn zwei benachbarte Flächen um mehr als diesen Winkel gegeneinander geneigt sind. Kleinere Werte zeigen mehr Kanten.">
                <Slider value={settings.lines.creaseAngle} min={5} max={120} step={1} precision={0} unit="°" testId="lines-crease" onChange={(v) => set((s) => void (s.lines.creaseAngle = v))} />
              </Row>
              <LineOptions settings={settings} set={set} testId="lineart" />
            </PassCard>

            <PassCard
              pass="canny"
              title="Canny-Kanten"
              on={settings.passes.canny}
              onToggle={(v) => set((s) => void (s.passes.canny = v))}
              description="Kanten des Farbbilds nach dem Canny-Verfahren – Bildpunkt für Bildpunkt dasselbe Ergebnis wie cv2.Canny (OpenCV) mit denselben Schwellen."
            >
              <Row label="Schwellen" title="Wie bei cv2.Canny: Kanten oberhalb der oberen Schwelle zählen sicher, Kanten zwischen den Schwellen nur, wenn sie an einer sicheren Kante hängen.">
                <NumberField label="untere" value={settings.canny.low} min={0} max={2000} step={5} precision={0} testId="canny-low" onChange={(v) => set((s) => void (s.canny.low = v))} />
                <NumberField label="obere" value={settings.canny.high} min={0} max={2000} step={5} precision={0} testId="canny-high" onChange={(v) => set((s) => void (s.canny.high = v))} />
              </Row>
              <div className="note" data-testid="canny-note">
                Anders als Konturen und Lineart hängt das Ergebnis von Licht, Schatten, Farben und Texturen ab. Gerechnet wird auf dem Farbbild in Ausgabeauflösung, immer mit deckendem
                Hintergrund. Die Vorschau rechts entsteht aus dem verkleinerten Bild und zeigt deshalb weniger Einzelheiten als der Export.
              </div>
            </PassCard>
          </div>

          <div className="export-group" data-testid="export-video">
            <h3>Vorschauvideo</h3>
            <Toggle
              checked={settings.video.enabled}
              label="Aus den Bildern zusätzlich ein Video erzeugen"
              title="Das Video entsteht aus genau den exportierten Bildern – Bild für Bild, mit der Bildrate der Timeline."
              testId="video-enabled"
              onChange={(v) => set((s) => void (s.video.enabled = v))}
            />
            {settings.video.enabled && (
              <>
                <Row label="Format">
                  <Select<VideoFormat>
                    value={settings.video.format}
                    testId="video-format"
                    options={[
                      { value: 'auto', label: 'Automatisch (MP4, ersatzweise WebM)' },
                      { value: 'mp4', label: 'MP4 (H.264)' },
                      { value: 'webm', label: 'WebM (VP9)' },
                    ]}
                    onChange={(v) => set((s) => void (s.video.format = v))}
                  />
                </Row>
                <Row label="Qualität">
                  <Select<VideoQuality>
                    value={settings.video.quality}
                    testId="video-quality"
                    options={(Object.keys(VIDEO_QUALITY_LABELS) as VideoQuality[]).map((q) => ({ value: q, label: VIDEO_QUALITY_LABELS[q] }))}
                    onChange={(v) => set((s) => void (s.video.quality = v))}
                  />
                </Row>
                <Row label="Video aus" title="Je gewähltem Durchlauf entsteht eine Videodatei. Ausgeschaltete Durchläufe ergeben kein Video.">
                  <div className="video-passes">
                    {(Object.keys(PASS_NAMES) as PassId[]).map((pass) => {
                      const chosen = settings.video.passes.includes(pass);
                      return (
                        <button
                          type="button"
                          key={pass}
                          className={cx('video-pass', chosen && 'is-on', !settings.passes[pass] && 'is-off')}
                          aria-pressed={chosen}
                          title={settings.passes[pass] ? undefined : 'Dieser Durchlauf ist ausgeschaltet – es entsteht kein Video.'}
                          data-testid={`video-pass-${pass}`}
                          onClick={() => toggleVideoPass(pass)}
                        >
                          {PASS_NAMES[pass]}
                        </button>
                      );
                    })}
                  </div>
                </Row>
                <Toggle
                  checked={settings.video.only}
                  label="Nur das Video speichern (ohne Bildfolgen)"
                  title="Für eine schnelle Vorschau zum Ansehen und Weitergeben. Die Durchläufe werden wie gewohnt gerendert, aber nicht als PNG geschrieben."
                  testId="video-only"
                  onChange={(v) => set((s) => void (s.video.only = v))}
                />
                <div className={cx('note', videoBlocked && 'warn')} data-testid="video-support" data-state={videoSupport.state}>
                  {!sequence
                    ? 'Ein Video entsteht nur aus mehreren Frames – bitte unter „Umfang“ die Timeline oder einen Bereich wählen.'
                    : plan.videos.length === 0
                      ? 'Kein Durchlauf für das Video gewählt.'
                      : videoSupport.state === 'checking'
                        ? 'Der Browser wird nach seinen Video-Encodern gefragt …'
                        : videoSupport.state === 'unsupported'
                          ? videoSupport.message
                          : `Dieser Browser kodiert ${videoSupport.target?.label ?? ''} · ${plan.videoSize.width} × ${plan.videoSize.height} Pixel · ${de(plan.fps, plan.fps % 1 ? 2 : 0)} Bilder/s · ${de(plan.frames.length / plan.fps, 2)} s. Das Video ist verlustbehaftet; maßgebliche Referenz bleiben die Bildfolgen.`}
                </div>
              </>
            )}
          </div>

          <div className="export-group" data-testid="export-target-group">
            <h3>Ziel</h3>
            <Segmented<ExportTarget>
              value={target}
              testId="export-target"
              options={[
                { value: 'zip', label: 'ZIP-Datei', title: 'Ein Archiv mit einem Ordner je Durchlauf' },
                { value: 'folder', label: 'Ordner', title: folderAvailable ? 'Dateien direkt in einen Ordner schreiben' : 'In diesem Browser nicht verfügbar' },
                { value: 'comfyui', label: 'ComfyUI', title: 'Referenzen ohne Umweg über Dateien an ComfyUI übertragen (Custom-Node-Paket „Previs Bridge“)' },
              ]}
              onChange={(value) => {
                if (value === 'folder' && !folderAvailable) {
                  toast('info', 'Dieser Browser kann nicht direkt in Ordner schreiben. Verfügbar in Chrome und Edge.');
                  return;
                }
                set((s) => void (s.target = value));
              }}
            />
            {direct ? (
              <BridgeTarget startLabel={startLabel} refreshKey={run.status === 'done' ? (run.result?.bridge?.revision ?? '') : ''} />
            ) : plan.singleImage ? (
              <div className="note">
                Ein einzelnes Bild wird direkt als PNG gespeichert: <code>{`${baseName}_${plan.outputs[0]?.folder ?? 'rgb'}_${frameFileName(plan.first)}.png`}</code>
              </div>
            ) : plan.singleVideo ? (
              <div className="note">
                Das Video wird direkt als Datei gespeichert: <code>{`${baseName}_${plan.videos[0].folder}.${videoExtension}`}</code>
              </div>
            ) : target === 'folder' ? (
              <>
                <Toggle checked={subfolder} label={`Neuen Unterordner anlegen (${baseName}_Datum-Uhrzeit)`} onChange={setSubfolder} />
                <div className="note">Nach dem Klick auf „{startLabel}“ fragt der Browser nach dem Zielordner und der Schreiberlaubnis. Die Bilder werden einzeln geschrieben.</div>
              </>
            ) : fileSaveAvailable ? (
              <div className="note">Nach dem Klick auf „{startLabel}“ fragt der Browser nach dem Speicherort. Das Archiv wird fortlaufend auf den Datenträger geschrieben.</div>
            ) : (
              <div className="note">
                Dieser Browser kann nicht direkt auf den Datenträger schreiben: Das Archiv entsteht im Arbeitsspeicher und wird am Ende heruntergeladen. Für lange Sequenzen in hoher Auflösung
                eignen sich Chrome oder Edge besser.
              </div>
            )}
          </div>
        </fieldset>

        {/* ------------------------------------------------------------------ Vorschau */}
        <div className="export-side">
          {run.status !== 'idle' && run.status !== 'running' && <ResultPanel run={run} direct={direct} onAgain={resetExportState} />}

          <div className="export-group">
            <h3>
              Vorschau
              <span className="h3-info" data-testid="export-preview-info">
                {previewCamera ? previewCamera.name : 'keine Kamera'} · {plan.width} × {plan.height}
              </span>
            </h3>
            {multiCamera && previewCamera && (
              <Row label="Kamera" title="Die Vorschau zeigt eine Kamera; exportiert werden alle angekreuzten.">
                <Select<string>
                  value={previewCamera.id}
                  testId="export-preview-camera"
                  options={plan.cameras.map((camera) => ({ value: camera.id, label: camera.name }))}
                  onChange={setPreviewCameraId}
                />
              </Row>
            )}
            <div className={cx('export-preview-main', selected?.pass === 'rgb' && settings.rgb.transparentBackground && 'is-alpha', busy && 'is-busy')} data-testid="export-preview">
              {selectedImage ? <img src={selectedImage.url} alt={selected ? thumbLabel(selected) : ''} draggable={false} /> : <div className="note">{plan.cameraId ? 'Vorschau wird berechnet …' : 'Keine Ausgabekamera vorhanden.'}</div>}
              {selected && <span className="preview-label">{selected.label}</span>}
            </div>
            <div className="export-scrub">
              <input
                type="range"
                min={0}
                max={maxFrame}
                step={1}
                value={frame}
                disabled={running || pendingCount > 0 || maxFrame === 0}
                title={pendingCount > 0 ? 'Zuerst die offenen Änderungen als Keyframe setzen oder verwerfen' : 'Frame der Vorschau wählen (bewegt auch die Timeline)'}
                data-testid="export-scrub"
                onChange={(e) => setFrame(Number(e.target.value))}
              />
              <span>
                Frame {frame} · {formatTimecode(frameToTime(frame, timeline.fps), timeline.fps)}
              </span>
            </div>
            {outsideRange && <div className="note warn">Dieser Frame liegt außerhalb des gewählten Exportbereichs.</div>}
            <div className="export-thumbs">
              {previewPlan.outputs.map((output) => {
                const image = images.find((i) => i.folder === output.folder);
                const enabled = enabledFolders.has(output.folder);
                return (
                  <button
                    type="button"
                    key={output.folder}
                    className={cx('export-thumb', selected?.folder === output.folder && 'is-selected', !enabled && 'is-off')}
                    title={enabled ? output.label : `${output.label} – wird nicht exportiert`}
                    data-testid={`thumb-${output.folder}`}
                    onClick={() => setSelectedFolder(output.folder)}
                  >
                    {image ? <img src={image.url} alt="" draggable={false} /> : <div className="thumb-empty" />}
                    <span>{thumbLabel(output)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {plan.problems.map((problem) => (
            <div className="callout error" key={problem} data-testid="export-problem">
              <TriangleAlert size={14} />
              <div>{problem}</div>
            </div>
          ))}
          {plan.warnings.map((warning) => (
            <div className="callout warn" key={warning} data-testid="export-warning">
              <TriangleAlert size={14} />
              <div>{warning}</div>
            </div>
          ))}

          {videoBlocked && (
            <div className="callout error" data-testid="export-problem">
              <TriangleAlert size={14} />
              <div>{videoSupport.message}</div>
            </div>
          )}

          {!plan.singleImage && !plan.singleVideo && plan.problems.length === 0 && (
            <div className="export-group">
              <h3>
                {direct ? 'Inhalt der Übertragung' : 'Inhalt des Pakets'}
                <span className="h3-info">{plural(plan.totalFiles, 'Datei', 'Dateien')}</span>
              </h3>
              <ul className="file-tree" data-testid="export-files">
                {describeFiles(plan, videoSupport.target).map((line, index) =>
                  line.detail === '' ? (
                    <li key={index} className="is-heading">
                      {line.path}
                    </li>
                  ) : (
                    <li key={index} className={cx(line.nested && 'is-nested')}>
                      <code>{line.path}</code>
                      <span>{line.detail}</span>
                    </li>
                  ),
                )}
              </ul>
              <div className="note">
                Alle Bilder eines Frames tragen dieselbe Nummer und stammen aus demselben Szenenzustand{multiCamera ? ' – auch über die Kameras hinweg' : ''}. Die Nummer entspricht dem
                Timeline-Frame; der Zeitpunkt ist Frame ÷ Bilder pro Sekunde.
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
