import { useCallback, useEffect, useRef, useState } from 'react';
import { PanelLeftOpen, PanelRightOpen } from 'lucide-react';
import * as defaults from '../core/defaults';
import * as presets from '../core/figure/presets';
import { orderedNodeIds } from '../core/document';
import * as sample from '../examples/sample';
import * as bridge from '../bridge/settings';
import { executeTool } from '../mcp/commands';
import * as mcpLink from '../mcp/link';
import * as mcpSettings from '../mcp/settings';
import * as exportFlow from '../state/exportFlow';
import * as project from '../state/project';
import * as store from '../state/store';
import { getController, importAssets, initAutosave, openProjectFile, restoreOrCreate, saveProject } from '../state/project';
import {
  addKeyframes,
  clearSelection,
  copySelectedKeys,
  deleteSelection,
  dismissToast,
  duplicateSelection,
  groupSelection,
  pasteKeysAtTime,
  redo,
  requestFocus,
  requestRename,
  select,
  selectKeys,
  setCameraControl,
  setDialog,
  setFrame,
  setNodeFlag,
  setPanels,
  setPlaying,
  setPoseMode,
  setSpace,
  setSub,
  setTool,
  setViewMode,
  stepFrame,
  undo,
  ungroupSelection,
  useStore,
} from '../state/store';
import { lastFrame } from '../core/timeline';
import { cx } from './components/controls';
import { ExportDialog } from './dialogs/ExportDialog';
import { Diagnostics, FunctionsDialog, HelpDialog, ImportDialog } from './dialogs/InfoDialogs';
import { McpDialog } from './dialogs/McpDialog';
import { RigMappingDialog } from './dialogs/RigMappingDialog';
import { collectDroppedFiles, hasFiles } from './files';
import { Inspector } from './panels/Inspector';
import { LibraryPanel } from './panels/LibraryPanel';
import { SceneTree } from './panels/SceneTree';
import { TopBar, chooseAndOpenProject } from './panels/TopBar';
import { Timeline } from './timeline/Timeline';
import { ViewportPanel } from './viewport/ViewportPanel';
import type { ViewportController } from './viewport/controller';

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'button', 'color'].includes(type);
  }
  return false;
}

function handleShortcut(e: KeyboardEvent): boolean {
  const s = useStore.getState();
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

  if (key === 'F1') {
    setDialog(s.dialog === 'help' ? null : 'help');
    return true;
  }
  if (s.dialog) return false;
  if (key === 'F2') {
    const id = s.selection[s.selection.length - 1];
    if (id) requestRename(id);
    return true;
  }

  if (mod) {
    switch (key) {
      case 'z':
        if (e.shiftKey) redo();
        else undo();
        return true;
      case 'y':
        redo();
        return true;
      case 's':
        void saveProject();
        return true;
      case 'o':
        void chooseAndOpenProject();
        return true;
      case 'e':
        setDialog('export');
        return true;
      case 'd':
        duplicateSelection();
        return true;
      case 'g':
        if (e.shiftKey) ungroupSelection();
        else groupSelection();
        return true;
      case 'a':
        select(orderedNodeIds(s.doc).filter((id) => !s.doc.nodes[id].locked && s.doc.nodes[id].visible));
        return true;
      case 'c':
        if (s.selectedKeys.length > 0) {
          copySelectedKeys();
          return true;
        }
        return false;
      case 'v':
        if (s.keyClipboard.length > 0) {
          pasteKeysAtTime();
          return true;
        }
        return false;
      default:
        return false;
    }
  }
  if (e.altKey) return false;

  const controller = getController();
  switch (key) {
    case 'q':
      setTool('select');
      return true;
    case 'w':
      setTool('move');
      return true;
    case 'e':
      setTool('rotate');
      return true;
    case 'r':
      setTool('scale');
      return true;
    case 'l':
      setSpace(s.space === 'world' ? 'local' : 'world');
      return true;
    case 'f':
    case '.':
      requestFocus();
      return true;
    case 'g':
      controller?.dropToGround();
      return true;
    case 'h':
      if (s.selection.length > 0) {
        const anyVisible = s.selection.some((id) => s.doc.nodes[id]?.visible);
        setNodeFlag(s.selection, 'visible', !anyVisible);
      }
      return true;
    case 'p':
      setPoseMode(!s.poseMode);
      return true;
    case 'k':
      addKeyframes();
      return true;
    case 'c':
      setViewMode(s.viewMode === 'camera' ? 'editor' : 'camera');
      return true;
    case '0':
      setViewMode('editor');
      controller?.setEditorView('perspective');
      return true;
    case '1':
      setViewMode('editor');
      controller?.setEditorView(e.shiftKey ? 'back' : 'front');
      return true;
    case '3':
      setViewMode('editor');
      controller?.setEditorView(e.shiftKey ? 'left' : 'right');
      return true;
    case '7':
      setViewMode('editor');
      controller?.setEditorView('top');
      return true;
    case '5':
      setViewMode('editor');
      controller?.toggleOrthographic();
      return true;
    case ' ':
      setPlaying(!s.playing);
      return true;
    case 'ArrowLeft':
      stepFrame(e.shiftKey ? -10 : -1);
      return true;
    case 'ArrowRight':
      stepFrame(e.shiftKey ? 10 : 1);
      return true;
    case 'Home':
      setFrame(0);
      return true;
    case 'End':
      setFrame(lastFrame(s.doc.timeline));
      return true;
    case 'Delete':
    case 'Backspace':
      deleteSelection();
      return true;
    case 'Escape':
      if (s.playing) setPlaying(false);
      else if (s.selectedKeys.length > 0) selectKeys([]);
      else if (s.cameraControl) setCameraControl(false);
      else if (s.sub) setSub(null);
      else if (s.poseMode) setPoseMode(false);
      else clearSelection();
      return true;
    default:
      return false;
  }
}

function Resizer({ side }: { side: 'left' | 'right' }) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [active, setActive] = useState(false);
  return (
    <div
      className={cx('resizer', active && 'is-active')}
      onPointerDown={(e) => {
        const panels = useStore.getState().panels;
        drag.current = { x: e.clientX, width: side === 'left' ? panels.leftWidth : panels.rightWidth };
        setActive(true);
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const delta = e.clientX - drag.current.x;
        const width = Math.max(230, Math.min(560, drag.current.width + (side === 'left' ? delta : -delta)));
        setPanels(side === 'left' ? { leftWidth: width } : { rightWidth: width });
      }}
      onPointerUp={() => {
        drag.current = null;
        setActive(false);
      }}
    />
  );
}

/** Trennlinie zwischen Bibliothek und Szenenbaum: verschiebt die Aufteilung der linken Leiste. */
function SplitResizer() {
  const [active, setActive] = useState(false);
  return (
    <div
      className={cx('resizer-split', active && 'is-active')}
      title="Aufteilung zwischen Bibliothek und Szenenbaum ändern (Doppelklick: zurücksetzen)"
      data-testid="library-split"
      onPointerDown={(e) => {
        setActive(true);
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!active) return;
        const side = (e.currentTarget as HTMLElement).parentElement;
        if (!side) return;
        const rect = side.getBoundingClientRect();
        if (rect.height <= 0) return;
        setPanels({ librarySplit: Math.max(0.18, Math.min(0.82, (e.clientY - rect.top) / rect.height)) });
      }}
      onPointerUp={() => setActive(false)}
      onPointerCancel={() => setActive(false)}
      onDoubleClick={() => setPanels({ librarySplit: 0.46 })}
    />
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx('toast', `kind-${t.kind}`)} data-testid="toast" data-kind={t.kind}>
          <span>{t.message}</span>
          <button type="button" onClick={() => dismissToast(t.id)} aria-label="Meldung schließen">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

export function App() {
  const panels = useStore((s) => s.panels);
  const dialog = useStore((s) => s.dialog);
  const busy = useStore((s) => s.busy);
  const [dropping, setDropping] = useState(false);
  const [ready, setReady] = useState(false);

  const onReady = useCallback((controller: ViewportController) => {
    // Zugang für Diagnose und automatische Prüfungen (keine öffentliche Schnittstelle).
    const mcp = { ...mcpLink, ...mcpSettings, executeTool };
    (window as unknown as { __previs: unknown }).__previs = { store, project, exportFlow, bridge, mcp, controller, defaults, presets, sample };
    void restoreOrCreate().then(() => {
      initAutosave();
      setReady(true);
      // Erst mit geladenem Projekt nimmt der Editor Aufträge von ChatGPT oder Claude an.
      mcpLink.startLink();
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (handleShortcut(e)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Dateien per Drag-and-drop: Modelle importieren oder Projekt öffnen.
  useEffect(() => {
    let depth = 0;
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDropping(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDropping(false);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      depth = 0;
      setDropping(false);
      void collectDroppedFiles(e.dataTransfer).then((files) => {
        if (files.length === 0) return;
        if (files.length === 1 && /\.(previs|zip|json)$/i.test(files[0].name)) return void openProjectFile(files[0]);
        void importAssets(files);
      });
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  return (
    <div className="app" data-ready={ready} data-testid="app">
      <TopBar />
      <div className="main">
        {panels.left && (
          <aside className="side side-left" style={{ width: panels.leftWidth, ['--library-split' as string]: `${(panels.librarySplit * 100).toFixed(2)}%` }}>
            <LibraryPanel />
            <SplitResizer />
            <SceneTree />
            <Resizer side="left" />
          </aside>
        )}
        <div className="center">
          <ViewportPanel onReady={onReady} />
          {!panels.left && (
            <button type="button" className="collapsed-tab left" onClick={() => setPanels({ left: true })} title="Bibliothek und Szenenbaum einblenden" data-testid="open-left">
              <PanelLeftOpen size={15} />
            </button>
          )}
          {!panels.right && (
            <button type="button" className="collapsed-tab right" onClick={() => setPanels({ right: true })} title="Eigenschaften einblenden" data-testid="open-right">
              <PanelRightOpen size={15} />
            </button>
          )}
          {panels.diagnostics && <Diagnostics />}
        </div>
        {panels.right && (
          <aside className="side side-right" style={{ width: panels.rightWidth }}>
            <div className="panel-title">
              <span>Eigenschaften</span>
            </div>
            <Inspector />
            <Resizer side="right" />
          </aside>
        )}
      </div>
      <Timeline />

      {dialog === 'export' && <ExportDialog />}
      {dialog === 'help' && <HelpDialog />}
      {dialog === 'functions' && <FunctionsDialog />}
      {dialog === 'import' && <ImportDialog />}
      {dialog === 'rigmap' && <RigMappingDialog />}
      {dialog === 'mcp' && <McpDialog />}

      {dropping && (
        <div className="drop-overlay">
          <div>
            Dateien hier ablegen
            <br />
            <span style={{ fontSize: 13, fontWeight: 400 }}>GLB · glTF, FBX, OBJ mit Begleitdateien oder ganzem Ordner · Projektpaket (.previs)</span>
          </div>
        </div>
      )}
      {busy && (
        <div className="busy" data-testid="busy">
          <div>{busy}</div>
        </div>
      )}
      <Toasts />
    </div>
  );
}
