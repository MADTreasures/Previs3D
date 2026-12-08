import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Armchair,
  Box,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileBox,
  Folder,
  FolderPlus,
  Lamp,
  Lightbulb,
  Lock,
  LockOpen,
  PersonStanding,
  Sun,
  Video,
} from 'lucide-react';
import type { ProjectDoc, SceneNode } from '../../core/types';
import { makeGroup } from '../../core/defaults';
import { isAncestor, topLevelIds } from '../../core/document';
import { hasAnimation } from '../../core/animation/tracks';
import {
  addNode,
  beginTransaction,
  endTransaction,
  moveNode,
  renameNode,
  requestRename,
  requestFocus,
  select,
  setActiveCamera,
  setNodeFlag,
  isPosable,
  setPoseMode,
  useStore,
} from '../../state/store';
import { IconButton, cx } from '../components/controls';

const DRAG_TYPE = 'application/x-previs-node';

function nodeIcon(node: SceneNode): React.ReactNode {
  switch (node.type) {
    case 'group':
      return <Folder size={14} />;
    case 'primitive':
      return <Box size={14} />;
    case 'prop':
      return <Armchair size={14} />;
    case 'figure':
      return <PersonStanding size={14} />;
    case 'asset':
      return <FileBox size={14} />;
    case 'light':
      return node.kind === 'directional' ? <Sun size={14} /> : node.kind === 'spot' ? <Lamp size={14} /> : <Lightbulb size={14} />;
    case 'camera':
      return <Video size={14} />;
  }
}

interface FlatRow {
  id: string;
  depth: number;
  hasChildren: boolean;
}

function flatten(doc: ProjectDoc, collapsed: ReadonlySet<string>): FlatRow[] {
  const out: FlatRow[] = [];
  const walk = (ids: readonly string[], depth: number) => {
    for (const id of ids) {
      const node = doc.nodes[id];
      if (!node) continue;
      out.push({ id, depth, hasChildren: node.children.length > 0 });
      if (node.children.length > 0 && !collapsed.has(id)) walk(node.children, depth + 1);
    }
  };
  walk(doc.rootIds, 0);
  return out;
}

type DropZone = 'before' | 'inside' | 'after';

export function SceneTree() {
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; zone: DropZone } | null>(null);
  const anchor = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Umbenennen per Tastatur (F2): der Auftrag kommt über den Zustand und wird hier eingelöst.
  const renameRequest = useStore((s) => s.renameRequest);
  useEffect(() => {
    if (!renameRequest) return;
    setRenaming(renameRequest);
    requestRename(null);
  }, [renameRequest]);

  const rows = useMemo(() => flatten(doc, collapsed), [doc, collapsed]);
  const selected = useMemo(() => new Set(selection), [selection]);
  const primary = selection[selection.length - 1];

  // Zur Auswahl scrollen, wenn sie im Viewport geändert wurde; eingeklappte Eltern öffnen.
  useEffect(() => {
    if (!primary) return;
    const node = doc.nodes[primary];
    if (!node) return;
    let parent = node.parentId;
    let changed = false;
    const next = new Set(collapsed);
    while (parent) {
      if (next.delete(parent)) changed = true;
      parent = doc.nodes[parent]?.parentId ?? null;
    }
    if (changed) setCollapsed(next);
    const el = listRef.current?.querySelector(`[data-node-id="${primary}"]`);
    el?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primary]);

  const onRowClick = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && anchor.current && doc.nodes[anchor.current]) {
      const a = rows.findIndex((r) => r.id === anchor.current);
      const b = rows.findIndex((r) => r.id === id);
      if (a >= 0 && b >= 0) {
        const range = rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.id);
        select(range, e.ctrlKey || e.metaKey ? 'add' : 'replace');
        return;
      }
    }
    anchor.current = id;
    select([id], e.ctrlKey || e.metaKey ? 'toggle' : 'replace');
  };

  const toggle = (id: string) => {
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const onDragStart = (e: React.DragEvent, id: string) => {
    const ids = selected.has(id) ? topLevelIds(doc, selection) : [id];
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
    e.dataTransfer.effectAllowed = 'move';
  };

  const zoneOf = (e: React.DragEvent): DropZone => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = (e.clientY - rect.top) / rect.height;
    return t < 0.28 ? 'before' : t > 0.72 ? 'after' : 'inside';
  };

  const onDragOver = (e: React.DragEvent, id: string) => {
    if (!Array.from(e.dataTransfer.types).includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const zone = zoneOf(e);
    if (!drop || drop.id !== id || drop.zone !== zone) setDrop({ id, zone });
  };

  const onDrop = (e: React.DragEvent, targetId: string | null) => {
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    setDrop(null);
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    let ids: string[];
    try {
      ids = JSON.parse(raw) as string[];
    } catch {
      return;
    }
    const zone: DropZone = targetId ? zoneOf(e) : 'inside';
    const current = useStore.getState().doc;
    ids = ids.filter((id) => current.nodes[id] && id !== targetId && !(targetId && isAncestor(current, id, targetId)));
    if (ids.length === 0) return;
    beginTransaction('Hierarchie ändern');
    const ordered = zone === 'after' ? [...ids].reverse() : ids;
    for (const id of ordered) {
      const d = useStore.getState().doc;
      if (!targetId) {
        moveNode(id, null);
        continue;
      }
      const target = d.nodes[targetId];
      if (!target) continue;
      if (zone === 'inside') {
        moveNode(id, targetId);
        continue;
      }
      const siblings = (target.parentId ? d.nodes[target.parentId].children : d.rootIds).filter((s) => s !== id);
      const index = siblings.indexOf(targetId) + (zone === 'after' ? 1 : 0);
      moveNode(id, target.parentId, index, target.parentJoint ?? null);
    }
    endTransaction();
    if (zone === 'inside' && targetId) {
      setCollapsed((c) => {
        const next = new Set(c);
        next.delete(targetId);
        return next;
      });
    }
  };

  const total = Object.keys(doc.nodes).length;

  return (
    <div className="tree" data-testid="scene-tree">
      <div className="panel-title">
        <span>Szene · {total} Elemente</span>
        <div className="inline-actions">
          <IconButton icon={<FolderPlus size={15} />} label="Leere Gruppe anlegen" onClick={() => addNode(makeGroup('Gruppe'), { keepTransform: true })} tip="left" />
        </div>
      </div>
      <div
        className="panel-scroll"
        ref={listRef}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes(DRAG_TYPE)) e.preventDefault();
        }}
        onDrop={(e) => onDrop(e, null)}
        onClick={(e) => {
          if (e.target === e.currentTarget) select([]);
        }}
      >
        {rows.length === 0 ? (
          <div className="tree-empty">Die Szene ist leer. Oben lassen sich Figuren, Formen und eigene Modelle hinzufügen.</div>
        ) : (
          <div className="tree-list" onDragLeave={() => setDrop(null)}>
            {rows.map((row) => {
              const node = doc.nodes[row.id];
              const isSelected = selected.has(row.id);
              const animated = hasAnimation(doc, row.id);
              const isActiveCamera = node.type === 'camera' && doc.activeCameraId === row.id;
              return (
                <div
                  key={row.id}
                  className={cx('tree-row', isSelected && 'is-selected', !node.visible && 'is-hidden', drop?.id === row.id && `drop-${drop.zone}`)}
                  style={{ paddingLeft: 4 + row.depth * 14 }}
                  data-node-id={row.id}
                  data-node-type={node.type}
                  data-testid="tree-row"
                  draggable={renaming !== row.id}
                  onDragStart={(e) => onDragStart(e, row.id)}
                  onDragOver={(e) => onDragOver(e, row.id)}
                  onDrop={(e) => onDrop(e, row.id)}
                  onClick={(e) => onRowClick(e, row.id)}
                  onDoubleClick={() => {
                    if (isPosable(useStore.getState().doc, node)) {
                      select([row.id]);
                      setPoseMode(true);
                    } else requestFocus();
                  }}
                >
                  {row.hasChildren ? (
                    <button
                      type="button"
                      className="tree-caret"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(row.id);
                      }}
                      aria-label={collapsed.has(row.id) ? 'Aufklappen' : 'Einklappen'}
                    >
                      {collapsed.has(row.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    </button>
                  ) : (
                    <span className="tree-caret" />
                  )}
                  <span className="tree-icon">{nodeIcon(node)}</span>
                  {renaming === row.id ? (
                    <input
                      className="tree-rename"
                      autoFocus
                      defaultValue={node.name}
                      spellCheck={false}
                      onClick={(e) => e.stopPropagation()}
                      onFocus={(e) => e.target.select()}
                      onBlur={(e) => {
                        renameNode(row.id, e.target.value);
                        setRenaming(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        if (e.key === 'Escape') setRenaming(null);
                        e.stopPropagation();
                      }}
                    />
                  ) : (
                    <span
                      className="tree-name"
                      title={`${node.name} – Doppelklick auf den Namen: umbenennen`}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setRenaming(row.id);
                      }}
                    >
                      {node.name}
                    </span>
                  )}
                  {isActiveCamera && (
                    <span className="tree-tag" title="Aktive Ausgabekamera">
                      Ausgabe
                    </span>
                  )}
                  {node.type === 'camera' && !isActiveCamera && (
                    <button
                      type="button"
                      className="tree-flag"
                      title="Als Ausgabekamera verwenden"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveCamera(row.id);
                      }}
                    >
                      <Video size={13} />
                    </button>
                  )}
                  {animated && (
                    <span className="tree-tag anim" title="Besitzt Keyframes">
                      Anim
                    </span>
                  )}
                  <button
                    type="button"
                    className={cx('tree-flag', node.locked && 'is-set')}
                    title={node.locked ? 'Gesperrt – klicken zum Entsperren' : 'Sperren (im Viewport nicht mehr anklickbar)'}
                    data-testid="tree-lock"
                    onClick={(e) => {
                      e.stopPropagation();
                      setNodeFlag(isSelected ? selection : [row.id], 'locked', !node.locked);
                    }}
                  >
                    {node.locked ? <Lock size={13} /> : <LockOpen size={13} />}
                  </button>
                  <button
                    type="button"
                    className={cx('tree-flag', !node.visible && 'is-set')}
                    title={node.visible ? 'Ausblenden' : 'Ausgeblendet – klicken zum Einblenden'}
                    data-testid="tree-visible"
                    onClick={(e) => {
                      e.stopPropagation();
                      setNodeFlag(isSelected ? selection : [row.id], 'visible', !node.visible);
                    }}
                  >
                    {node.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
