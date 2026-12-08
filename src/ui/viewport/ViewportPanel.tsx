import { useEffect, useRef, useState } from 'react';
import {
  Axis3d,
  Bone,
  Box,
  Camera,
  Eye,
  Grid3x3,
  Lightbulb,
  Lock,
  LockOpen,
  PictureInPicture2,
  Video,
} from 'lucide-react';
import { fovToFocalLength } from '../../core/math';
import { initStorage, registerController } from '../../state/project';
import {
  discardPending,
  keyPending,
  setCameraControl,
  setView,
  setViewMode,
  updateDoc,
  useEvaluatedDoc,
  useStore,
  type GuideMode,
} from '../../state/store';
import { IconButton, Menu, Select, cx } from '../components/controls';
import { ViewportController, type CssRect, type EditorViewPreset, type ViewportLayout } from './controller';

function rectStyle(r: CssRect): React.CSSProperties {
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function Guides({ mode }: { mode: GuideMode }) {
  if (mode === 'none') return null;
  const lines: [number, number, number, number][] = [];
  if (mode === 'thirds') {
    for (const t of [1 / 3, 2 / 3]) lines.push([t, 0, t, 1], [0, t, 1, t]);
  } else if (mode === 'golden') {
    for (const t of [0.382, 0.618]) lines.push([t, 0, t, 1], [0, t, 1, t]);
  } else {
    lines.push([0.5, 0, 0.5, 1], [0, 0.5, 1, 0.5]);
  }
  return (
    <svg className="guides" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
      {lines.map((l, i) => (
        <line key={i} x1={l[0]} y1={l[1]} x2={l[2]} y2={l[3]} vectorEffect="non-scaling-stroke" />
      ))}
      {mode === 'center' && <rect x={0.05} y={0.05} width={0.9} height={0.9} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

const VIEW_PRESETS: { id: EditorViewPreset; label: string; shortcut: string }[] = [
  { id: 'perspective', label: 'Perspektive', shortcut: '0' },
  { id: 'front', label: 'Von vorn', shortcut: '1' },
  { id: 'back', label: 'Von hinten', shortcut: '' },
  { id: 'right', label: 'Von rechts', shortcut: '3' },
  { id: 'left', label: 'Von links', shortcut: '' },
  { id: 'top', label: 'Von oben', shortcut: '7' },
];

export function ViewportPanel({ onReady }: { onReady: (controller: ViewportController) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<ViewportController | null>(null);
  const [layout, setLayout] = useState<ViewportLayout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    let disposed = false;
    let off: (() => void) | null = null;
    void (async () => {
      try {
        const storage = await initStorage();
        if (disposed || !containerRef.current || !canvasRef.current || !surfaceRef.current) return;
        const controller = new ViewportController(containerRef.current, canvasRef.current, surfaceRef.current, storage);
        controllerRef.current = controller;
        registerController(controller);
        off = controller.onLayout(setLayout);
        onReadyRef.current(controller);
      } catch (e) {
        console.error(e);
        setError(
          'Die 3D-Ansicht konnte nicht gestartet werden. Vermutlich steht WebGL 2 in diesem Browser nicht zur Verfügung ' +
            `(Hardwarebeschleunigung aktivieren oder einen aktuellen Browser verwenden). Details: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    })();
    return () => {
      disposed = true;
      off?.();
      registerController(null);
      controllerRef.current?.dispose();
      controllerRef.current = null;
    };
  }, []);

  const viewMode = useStore((s) => s.viewMode);
  const cameraControl = useStore((s) => s.cameraControl);
  const view = useStore((s) => s.view);
  const poseMode = useStore((s) => s.poseMode);
  const poseAsset = useStore((s) => s.poseMode && s.selection.length === 1 && s.doc.nodes[s.selection[0]]?.type === 'asset');
  const pendingCount = useStore((s) => Object.keys(s.pending).length);
  // Der Bedienhinweis zum Pose-Modus blendet sich nach kurzer Zeit aus, damit er das Bild nicht verdeckt.
  const [poseHint, setPoseHint] = useState(false);
  useEffect(() => {
    setPoseHint(poseMode);
    if (!poseMode) return;
    const timer = window.setTimeout(() => setPoseHint(false), 9000);
    return () => window.clearTimeout(timer);
  }, [poseMode]);
  const doc = useEvaluatedDoc();
  const camera = doc.activeCameraId ? doc.nodes[doc.activeCameraId] : null;
  const cameraNode = camera?.type === 'camera' ? camera : null;
  const cameraView = !!layout?.cameraView;
  const cameraLabel = cameraNode
    ? `${cameraNode.name} · ${doc.output.width} × ${doc.output.height} · ${
        cameraNode.projection === 'perspective' ? `${fovToFocalLength(cameraNode.fov).toFixed(0)} mm` : 'orthografisch'
      }`
    : '';

  return (
    <div className="viewport" ref={containerRef} data-testid="viewport">
      <canvas ref={canvasRef} className="viewport-canvas" />
      <div ref={surfaceRef} className="viewport-surface" data-testid="viewport-surface" />

      {error && <div className="viewport-error">{error}</div>}

      {layout && cameraView && (
        <div className="frame-outline" style={rectStyle(layout.frame)}>
          <Guides mode={view.guides} />
          <div className="frame-label">
            <Video size={12} /> {cameraLabel}
          </div>
        </div>
      )}
      {layout?.preview && (
        <button type="button" className="preview-outline" style={rectStyle(layout.preview)} onClick={() => setViewMode('camera')} title="Zur Kameraansicht wechseln">
          <span className="frame-label">
            <Video size={12} /> Ausgabe · {cameraNode?.name}
          </span>
        </button>
      )}

      <div className="viewport-bar viewport-bar-left">
        <div className="segmented">
          <button type="button" className={cx(viewMode === 'editor' && 'is-active')} onClick={() => setViewMode('editor')} title="Freie Editoransicht – verändert die Ausgabekamera nicht (C)" data-testid="view-editor">
            <Eye size={14} /> Editor
          </button>
          <button type="button" className={cx(viewMode === 'camera' && 'is-active')} onClick={() => setViewMode('camera')} title="Blick durch die Ausgabekamera (C)" data-testid="view-camera">
            <Camera size={14} /> Kamera
          </button>
        </div>
        {!cameraView && (
          <Menu
            trigger={<span>Ansicht</span>}
            items={[
              ...VIEW_PRESETS.map((p) => ({ label: p.label, shortcut: p.shortcut, onClick: () => controllerRef.current?.setEditorView(p.id) })),
              { separator: true, label: '' },
              { label: 'Perspektivisch / orthografisch umschalten', shortcut: '5', onClick: () => controllerRef.current?.toggleOrthographic() },
              { label: 'Auswahl fokussieren', shortcut: 'F', onClick: () => controllerRef.current?.focusSelection() },
            ]}
          />
        )}
        {cameraView && (
          <button
            type="button"
            className={cx('chip', cameraControl && 'is-warning')}
            onClick={() => setCameraControl(!cameraControl)}
            title={
              cameraControl
                ? 'Die Maus bewegt jetzt die Ausgabekamera. Klicken, um die Kamera wieder zu sperren.'
                : 'Die Ausgabekamera ist gegen versehentliches Verstellen gesperrt. Klicken, um sie mit der Maus zu führen.'
            }
            data-testid="camera-control"
          >
            {cameraControl ? <LockOpen size={13} /> : <Lock size={13} />}
            {cameraControl ? 'Maus führt Kamera' : 'Kamera gesperrt'}
          </button>
        )}
      </div>

      <div className="viewport-bar viewport-bar-right">
        <IconButton icon={<Grid3x3 size={15} />} label="Bodenraster" active={view.grid} onClick={() => setView({ grid: !view.grid })} tip="bottom" testId="view-grid" />
        <IconButton icon={<Axis3d size={15} />} label="Achsen" active={view.axes} onClick={() => setView({ axes: !view.axes })} testId="view-axes" />
        <IconButton icon={<Bone size={15} />} label="Skelettansicht der Figuren" active={view.skeleton} onClick={() => setView({ skeleton: !view.skeleton })} testId="view-skeleton" />
        <IconButton icon={<Lightbulb size={15} />} label="Licht- und Kamerasymbole" active={view.helpers} onClick={() => setView({ helpers: !view.helpers })} testId="view-helpers" />
        <IconButton icon={<PictureInPicture2 size={15} />} label="Ausgabevorschau in der Editoransicht" active={view.preview} onClick={() => setView({ preview: !view.preview })} testId="view-preview" />
        <IconButton
          icon={<Box size={15} />}
          label={doc.render.displayMode === 'clay' ? 'Ton-Modus aktiv – zu Originalmaterialien wechseln' : 'Neutralen Ton-Modus einschalten'}
          active={doc.render.displayMode === 'clay'}
          onClick={() =>
            updateDoc('Darstellung ändern', (d) => {
              d.render.displayMode = d.render.displayMode === 'clay' ? 'original' : 'clay';
            })
          }
          testId="toggle-clay"
        />
        {cameraView && (
          <Select<GuideMode>
            value={view.guides}
            title="Kompositionshilfe"
            onChange={(guides) => setView({ guides })}
            options={[
              { value: 'none', label: 'Ohne Hilfslinien' },
              { value: 'thirds', label: 'Drittelregel' },
              { value: 'golden', label: 'Goldener Schnitt' },
              { value: 'center', label: 'Mitte + Sicherheitsrand' },
            ]}
          />
        )}
      </div>

      {pendingCount > 0 && (
        <div className="viewport-notice" data-testid="pending-notice">
          <span>Diese Änderung ist noch nicht als Keyframe gespeichert und verfällt beim Wechsel des Zeitpunkts.</span>
          <button type="button" className="btn btn-primary" onClick={keyPending}>
            Keyframe setzen
          </button>
          <button type="button" className="btn btn-ghost" onClick={discardPending}>
            Verwerfen
          </button>
        </div>
      )}
      {poseMode && poseHint && pendingCount === 0 && (
        <div className={cx('viewport-hint', layout?.preview && 'beside-preview')}>
          {poseAsset ? (
            <>Pose-Modus · Knochen anklicken und am Ring drehen · Winkel und Zurücksetzen rechts unter „Pose“ · Esc beendet</>
          ) : (
            <>
              Pose-Modus · Gelenk anklicken und am Ring drehen · <b className="c-ik">Hände/Füße</b> und <b className="c-root">Becken</b> direkt ziehen · Esc beendet
            </>
          )}
        </div>
      )}
    </div>
  );
}
