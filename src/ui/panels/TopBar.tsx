import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowDownToLine,
  Bot,
  Bug,
  CircleHelp,
  Clapperboard,
  Copy,
  Download,
  FilePlus2,
  FolderOpen,
  Globe,
  Group,
  ListChecks,
  LocateFixed,
  Magnet,
  MousePointer2,
  Move3d,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PersonStanding,
  Redo2,
  Rotate3d,
  Save,
  Scale3d,
  Send,
  Sparkles,
  Trash2,
  Undo2,
  Ungroup,
  Upload,
  Box,
} from 'lucide-react';
import { getLinkState, subscribeLink, type LinkStatus } from '../../mcp/link';
import { updateExportSettings } from '../../state/exportFlow';
import { getController, importAssets, loadSample, newProject, openProjectFile, saveProject } from '../../state/project';
import {
  deleteSelection,
  duplicateSelection,
  groupSelection,
  isDirty,
  redo,
  renameProject,
  requestFocus,
  setDialog,
  setPanels,
  isPosable,
  setPoseMode,
  setSnap,
  setSpace,
  setTool,
  undo,
  ungroupSelection,
  useStore,
  type Tool,
} from '../../state/store';
import { IconButton, Menu, NumberField, Row, Toggle, cx } from '../components/controls';
import { MODEL_ACCEPT, PROJECT_ACCEPT, pickFiles } from '../files';

const LINK_LABELS: Record<LinkStatus, string> = {
  off: 'ausgeschaltet',
  connecting: 'wird verbunden …',
  connected: 'verbunden',
  waiting: 'wartet auf den MCP-Server',
  rejected: 'vom MCP-Server abgelehnt',
  replaced: 'von einem anderen Editorfenster übernommen',
  invalid: 'Adresse ungültig',
};

/** Zustand der KI-Anbindung in der Kopfleiste; öffnet den Dialog dazu. */
function McpIndicator() {
  const link = useSyncExternalStore(subscribeLink, getLinkState);
  const busy = link.activity[0]?.state === 'running';
  return (
    <IconButton
      icon={
        <>
          <Bot size={16} />
          <span className="mcp-dot" data-status={link.status} data-busy={busy} data-testid="mcp-indicator" aria-hidden />
        </>
      }
      label={`KI-Anbindung (MCP): ${busy ? 'führt einen Auftrag aus' : LINK_LABELS[link.status]}`}
      active={link.status === 'connected'}
      onClick={() => setDialog('mcp')}
      testId="open-mcp"
    />
  );
}

/** Öffnet den Exportdialog mit dem Ziel „ComfyUI“ (direkte Übertragung an die Bridge-Node). */
export function openComfyUiTransfer(): void {
  if (useStore.getState().doc.exportSettings.target !== 'comfyui') updateExportSettings((s) => void (s.target = 'comfyui'));
  setDialog('export');
}

export async function chooseAndOpenProject(): Promise<void> {
  const [file] = await pickFiles({ accept: PROJECT_ACCEPT });
  if (file) await openProjectFile(file);
}

export async function chooseAndImportModels(directory = false): Promise<void> {
  const files = await pickFiles({ accept: directory ? undefined : MODEL_ACCEPT, multiple: true, directory });
  if (files.length > 0) await importAssets(files);
}

const TOOLS: { id: Tool; label: string; shortcut: string; icon: React.ReactNode }[] = [
  { id: 'select', label: 'Auswählen', shortcut: 'Q', icon: <MousePointer2 size={16} /> },
  { id: 'move', label: 'Verschieben', shortcut: 'W', icon: <Move3d size={16} /> },
  { id: 'rotate', label: 'Drehen', shortcut: 'E', icon: <Rotate3d size={16} /> },
  { id: 'scale', label: 'Skalieren', shortcut: 'R', icon: <Scale3d size={16} /> },
];

function SnapPopover() {
  const snap = useStore((s) => s.snap);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <div className="toolgroup">
        <IconButton icon={<Magnet size={16} />} label="Einrasten an Raster und Winkel" active={snap.enabled} onClick={() => setSnap({ enabled: !snap.enabled })} testId="snap-toggle" />
        <button type="button" className={cx('icon-btn', open && 'is-active')} onClick={() => setOpen((o) => !o)} aria-label="Rasterweiten einstellen" title="Rasterweiten einstellen">
          <span style={{ fontSize: 10 }}>▾</span>
        </button>
      </div>
      {open && (
        <div className="menu-list" style={{ padding: 10, width: 250 }}>
          <Row label="Einrasten">
            <Toggle checked={snap.enabled} onChange={(enabled) => setSnap({ enabled })} />
          </Row>
          <Row label="Verschieben">
            <NumberField value={snap.translate} min={0.01} max={10} step={0.05} precision={2} unit="m" onChange={(translate) => setSnap({ translate })} />
          </Row>
          <Row label="Drehen">
            <NumberField value={snap.rotate} min={1} max={90} step={1} precision={0} unit="°" onChange={(rotate) => setSnap({ rotate })} />
          </Row>
          <Row label="Skalieren">
            <NumberField value={snap.scale} min={0.01} max={1} step={0.05} precision={2} onChange={(scale) => setSnap({ scale })} />
          </Row>
        </div>
      )}
    </div>
  );
}

export function TopBar() {
  const name = useStore((s) => s.doc.meta.name);
  const dirty = useStore((s) => isDirty(s));
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const undoLabel = useStore((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useStore((s) => s.future[s.future.length - 1]?.label);
  const tool = useStore((s) => s.tool);
  const space = useStore((s) => s.space);
  const poseMode = useStore((s) => s.poseMode);
  const hasSelection = useStore((s) => s.selection.length > 0);
  const hasGroup = useStore((s) => s.selection.some((id) => s.doc.nodes[id]?.type === 'group'));
  const hasFigure = useStore((s) => s.selection.some((id) => isPosable(s.doc, s.doc.nodes[id])));
  const panels = useStore((s) => s.panels);
  const diagnostics = panels.diagnostics;
  const autosavedAt = useStore((s) => s.autosavedAt);
  const persistent = useStore((s) => s.storagePersistent);
  const [text, setText] = useState<string | null>(null);
  // Esc verwirft die Eingabe im Namensfeld; das folgende „blur“ darf sie dann nicht übernehmen.
  const nameCancelled = useRef(false);

  const saveHint = !persistent
    ? 'Der Browser stellt keinen dauerhaften Speicher bereit – Projekt bitte regelmäßig als Datei speichern.'
    : dirty
      ? `Ungespeicherte Änderungen${autosavedAt ? ` · lokal gesichert um ${new Date(autosavedAt).toLocaleTimeString('de-DE')}` : ''}`
      : 'Alle Änderungen sind in der Projektdatei gespeichert.';

  return (
    <header className="topbar" data-testid="topbar">
      <div className="brand">
        <span className="brand-mark">
          <Clapperboard size={14} />
        </span>
        Previs Studio
      </div>

      <Menu
        testId="menu-project"
        trigger={<span>Projekt</span>}
        items={[
          { label: 'Neues Projekt', icon: <FilePlus2 size={14} />, onClick: newProject, testId: 'menu-new' },
          { label: 'Beispielszene laden', icon: <Sparkles size={14} />, onClick: loadSample, testId: 'menu-sample' },
          { separator: true, label: '' },
          { label: 'Projekt öffnen …', icon: <FolderOpen size={14} />, shortcut: 'Strg+O', onClick: () => void chooseAndOpenProject(), testId: 'menu-open' },
          { label: 'Projekt speichern (.previs)', icon: <Save size={14} />, shortcut: 'Strg+S', onClick: () => void saveProject(), testId: 'menu-save' },
          { separator: true, label: '' },
          { label: '3D-Modell importieren (GLB, glTF, FBX, OBJ) …', icon: <Upload size={14} />, onClick: () => void chooseAndImportModels(false), testId: 'menu-import' },
          { label: 'Modellordner importieren …', icon: <Upload size={14} />, onClick: () => void chooseAndImportModels(true), testId: 'menu-import-folder' },
          { separator: true, label: '' },
          { label: 'Referenzbilder exportieren …', icon: <Download size={14} />, shortcut: 'Strg+E', onClick: () => setDialog('export'), testId: 'menu-export' },
          { label: 'An ComfyUI senden …', icon: <Send size={14} />, onClick: openComfyUiTransfer, testId: 'menu-comfyui' },
          { separator: true, label: '' },
          { label: 'KI-Anbindung (MCP) …', icon: <Bot size={14} />, onClick: () => setDialog('mcp'), testId: 'menu-mcp' },
        ]}
      />

      <input
        className="project-name"
        value={text ?? name}
        spellCheck={false}
        aria-label="Projektname"
        title="Projektname"
        data-testid="project-name"
        onFocus={() => setText(name)}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text !== null && !nameCancelled.current) renameProject(text);
          nameCancelled.current = false;
          setText(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            nameCancelled.current = true;
            (e.target as HTMLInputElement).blur();
          }
          e.stopPropagation();
        }}
      />
      <span className={cx('dirty-dot')} style={{ background: dirty ? 'var(--warn)' : 'var(--ok)' }} title={saveHint} data-testid="dirty-dot" data-dirty={dirty} />

      <span className="sep" />

      <IconButton icon={<Undo2 size={16} />} label={undoLabel ? `Rückgängig: ${undoLabel}` : 'Rückgängig'} shortcut="Strg+Z" disabled={!canUndo} onClick={undo} testId="undo" />
      <IconButton icon={<Redo2 size={16} />} label={redoLabel ? `Wiederholen: ${redoLabel}` : 'Wiederholen'} shortcut="Strg+Umschalt+Z" disabled={!canRedo} onClick={redo} testId="redo" />

      <span className="sep" />

      <div className="toolgroup" role="toolbar" aria-label="Werkzeuge">
        {TOOLS.map((t) => (
          <IconButton key={t.id} icon={t.icon} label={t.label} shortcut={t.shortcut} active={tool === t.id} onClick={() => setTool(t.id)} testId={`tool-${t.id}`} />
        ))}
      </div>

      <div className="toolgroup">
        <IconButton icon={<Globe size={16} />} label="Globale Achsen" active={space === 'world'} onClick={() => setSpace('world')} testId="space-world" />
        <IconButton icon={<Box size={16} />} label="Lokale Achsen des Objekts" active={space === 'local'} onClick={() => setSpace('local')} testId="space-local" />
      </div>

      <SnapPopover />

      <span className="sep" />

      <IconButton icon={<ArrowDownToLine size={16} />} label="Auswahl auf den Boden setzen" shortcut="G" disabled={!hasSelection} onClick={() => getController()?.dropToGround()} testId="drop-ground" />
      <IconButton icon={<LocateFixed size={16} />} label="Auswahl fokussieren" shortcut="F" onClick={requestFocus} testId="focus" />
      <IconButton icon={<Copy size={16} />} label="Duplizieren" shortcut="Strg+D" disabled={!hasSelection} onClick={duplicateSelection} testId="duplicate" />
      <IconButton icon={<Group size={16} />} label="Gruppieren" shortcut="Strg+G" disabled={!hasSelection} onClick={groupSelection} testId="group" />
      <IconButton icon={<Ungroup size={16} />} label="Gruppierung aufheben" shortcut="Strg+Umschalt+G" disabled={!hasGroup} onClick={ungroupSelection} testId="ungroup" />
      <IconButton icon={<Trash2 size={16} />} label="Löschen" shortcut="Entf" disabled={!hasSelection} onClick={deleteSelection} danger testId="delete" />

      <span className="sep" />

      <IconButton
        icon={<PersonStanding size={16} />}
        label={poseMode ? 'Pose-Modus beenden' : 'Figur oder Modell mit Skelett posieren (Gelenke bearbeiten)'}
        shortcut="P"
        active={poseMode}
        disabled={!hasFigure && !poseMode}
        onClick={() => setPoseMode(!poseMode)}
        testId="pose-mode"
      >
        Posieren
      </IconButton>

      <span className="spacer" />

      <div className="toolgroup" aria-label="Bereiche ein- und ausblenden">
        <IconButton icon={<PanelLeft size={16} />} label="Linke Leiste (Bibliothek, Szenenbaum)" active={panels.left} onClick={() => setPanels({ left: !panels.left })} testId="toggle-left" />
        <IconButton icon={<PanelBottom size={16} />} label="Timeline" active={panels.timeline} onClick={() => setPanels({ timeline: !panels.timeline })} testId="toggle-timeline" />
        <IconButton icon={<PanelRight size={16} />} label="Rechte Leiste (Eigenschaften)" active={panels.right} onClick={() => setPanels({ right: !panels.right })} testId="toggle-right" />
      </div>
      <span className="sep" />
      <McpIndicator />
      <IconButton icon={<ListChecks size={16} />} label="Funktionsübersicht: verfügbar und ausstehend" onClick={() => setDialog('functions')} testId="open-functions" tip="bottom" />
      <IconButton icon={<Bug size={16} />} label="Diagnose ein-/ausblenden" active={diagnostics} onClick={() => setPanels({ diagnostics: !diagnostics })} testId="toggle-diagnostics" />
      <IconButton icon={<CircleHelp size={16} />} label="Hilfe und Tastenkürzel" shortcut="F1" onClick={() => setDialog('help')} testId="open-help" />
      <button type="button" className="btn btn-primary" onClick={() => setDialog('export')} data-testid="open-export" title="Referenzbilder und Sequenzen exportieren (Strg+E)">
        <Download size={15} />
        <span>Exportieren</span>
      </button>
    </header>
  );
}
