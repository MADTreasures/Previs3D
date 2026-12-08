import { create } from 'zustand';
import { freeze, produce, type Draft } from 'immer';
import type {
  AspectPreset,
  BonePose,
  ChannelId,
  ChannelValue,
  Ease,
  FigureNode,
  FigureProportions,
  Interpolation,
  JointId,
  Pose,
  ProjectDoc,
  SceneNode,
  Vec3,
} from '../core/types';
import { createEmptyProject } from '../core/defaults';
import {
  duplicateNodes,
  getDescendants,
  groupNodes,
  insertNode,
  isAncestor,
  isEffectivelyLocked,
  moveSibling,
  removeNodes,
  reparentNode,
  topLevelIds,
  ungroupNode,
  uniqueName,
} from '../core/document';
import {
  channelKey,
  channelsForNode,
  copyKeys,
  evaluateDocument,
  findKeyIndexAt,
  findTrack,
  getEffectiveValue,
  locateKey,
  moveKeys,
  pasteKeys,
  removeKeys,
  sampleTrack,
  setBaseValue,
  setKeyEase,
  setKeyInterpolation,
  upsertKey,
  type CopiedKey,
} from '../core/animation/tracks';
import { CHANNEL_KIND, cloneValue } from '../core/animation/interpolate';
import { clampTime, frameToTime, lastFrame, snapTimeToFrame, timeToFrame } from '../core/timeline';
import { PRIMITIVES } from '../core/shapes';
import { FigureSkeleton } from '../core/figure/skeleton';
import { groundPoseFor } from '../core/figure/presets';
import { clampOutputSide, nearestResolutionPreset } from '../core/output';

// ---------------------------------------------------------------------------
// Typen
// ---------------------------------------------------------------------------

export type Tool = 'select' | 'move' | 'rotate' | 'scale';
export type TransformSpace = 'local' | 'world';
export type ViewMode = 'editor' | 'camera';
export type GuideMode = 'none' | 'thirds' | 'center' | 'golden';

export type SubSelection =
  | { kind: 'joint'; nodeId: string; joint: JointId }
  /** Knochen eines importierten Modells (Name wie im Asset). */
  | { kind: 'bone'; nodeId: string; bone: string }
  | { kind: 'cameraTarget'; nodeId: string }
  | null;

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

export type DialogId = null | 'export' | 'help' | 'import' | 'project' | 'functions' | 'rigmap' | 'mcp';

interface HistoryEntry {
  doc: ProjectDoc;
  label: string;
  key?: string;
  at: number;
}

export interface ViewOptions {
  grid: boolean;
  axes: boolean;
  skeleton: boolean;
  helpers: boolean;
  /** Kleine Vorschau der Ausgabekamera in der Editoransicht. */
  preview: boolean;
  guides: GuideMode;
}

export interface SnapSettings {
  enabled: boolean;
  translate: number;
  rotate: number;
  scale: number;
}

export interface PanelState {
  left: boolean;
  right: boolean;
  timeline: boolean;
  diagnostics: boolean;
  leftWidth: number;
  rightWidth: number;
  timelineHeight: number;
  /** Anteil der linken Leiste, den die Bibliothek einnimmt (Rest: Szenenbaum). */
  librarySplit: number;
}

export interface AppState {
  doc: ProjectDoc;
  /** Dokumentstand der letzten Speicherung als Datei (für die Anzeige „ungespeichert“). */
  savedDoc: ProjectDoc | null;
  past: HistoryEntry[];
  future: HistoryEntry[];
  transaction: { label: string; before: ProjectDoc } | null;

  selection: string[];
  sub: SubSelection;
  tool: Tool;
  space: TransformSpace;
  snap: SnapSettings;
  poseMode: boolean;
  jointLimits: boolean;
  pinFeet: boolean;

  time: number;
  playing: boolean;
  autoKey: boolean;
  /** Änderungen an animierten Kanälen, die noch nicht als Keyframe gespeichert sind. */
  pending: Record<string, ChannelValue>;
  selectedKeys: string[];
  keyClipboard: CopiedKey[];

  viewMode: ViewMode;
  /** In der Kameraansicht: Navigation mit der Maus bewegt die Ausgabekamera. */
  cameraControl: boolean;
  view: ViewOptions;
  panels: PanelState;
  dialog: DialogId;
  /** Asset, dessen Gelenkzuordnung im Dialog „rigmap“ bearbeitet wird. */
  dialogAssetId: string | null;
  toasts: Toast[];
  /** Zähler für einmalige Aufträge an den Viewport (z. B. „Auswahl fokussieren“). */
  focusRequest: number;
  /** Knoten, dessen Name im Szenenbaum bearbeitet werden soll (einmaliger Auftrag, z. B. über F2). */
  renameRequest: string | null;
  busy: string | null;
  autosavedAt: number | null;
  storagePersistent: boolean;
}

const HISTORY_LIMIT = 200;
const COALESCE_MS = 900;

function initialState(): AppState {
  return {
    doc: freeze(createEmptyProject(), true),
    savedDoc: null,
    past: [],
    future: [],
    transaction: null,
    selection: [],
    sub: null,
    tool: 'move',
    space: 'world',
    snap: { enabled: false, translate: 0.25, rotate: 15, scale: 0.1 },
    poseMode: false,
    jointLimits: true,
    pinFeet: false,
    time: 0,
    playing: false,
    autoKey: false,
    pending: {},
    selectedKeys: [],
    keyClipboard: [],
    viewMode: 'editor',
    cameraControl: false,
    view: { grid: true, axes: true, skeleton: false, helpers: true, preview: true, guides: 'thirds' },
    panels: { left: true, right: true, timeline: true, diagnostics: false, leftWidth: 292, rightWidth: 352, timelineHeight: 236, librarySplit: 0.46 },
    dialog: null,
    dialogAssetId: null,
    toasts: [],
    focusRequest: 0,
    renameRequest: null,
    busy: null,
    autosavedAt: null,
    storagePersistent: true,
  };
}

export const useStore = create<AppState>(() => initialState());

const get = useStore.getState;
const set = useStore.setState;

// ---------------------------------------------------------------------------
// Abgeleitete Werte
// ---------------------------------------------------------------------------

let evalCache: { doc: ProjectDoc; time: number; pending: unknown; result: ProjectDoc } | null = null;

/** Dokument im Zustand des aktuellen Zeitpunkts (Animation und ungespeicherte Änderungen eingerechnet). */
export function evaluatedDoc(state: AppState = get()): ProjectDoc {
  if (evalCache && evalCache.doc === state.doc && evalCache.time === state.time && evalCache.pending === state.pending) {
    return evalCache.result;
  }
  const result = evaluateDocument(state.doc, state.time, state.pending);
  evalCache = { doc: state.doc, time: state.time, pending: state.pending, result };
  return result;
}

export function useEvaluatedDoc(): ProjectDoc {
  return useStore((s) => evaluatedDoc(s));
}

export function currentFrame(state: AppState = get()): number {
  return timeToFrame(state.time, state.doc.timeline.fps);
}

export function isDirty(state: AppState = get()): boolean {
  return state.savedDoc !== state.doc;
}

/** Auswahl samt aller Unterknoten (z. B. für Kontur und Masken). */
export function selectionWithDescendants(doc: ProjectDoc, selection: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const id of selection) {
    if (!doc.nodes[id]) continue;
    out.add(id);
    for (const d of getDescendants(doc, id)) out.add(d);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Verlauf
// ---------------------------------------------------------------------------

type Recipe = (doc: Draft<ProjectDoc>) => void;

function pushHistory(state: AppState, before: ProjectDoc, label: string, key?: string): Pick<AppState, 'past' | 'future'> {
  const last = state.past[state.past.length - 1];
  const now = Date.now();
  if (key && last && last.key === key && now - last.at < COALESCE_MS) {
    // Schnelle Folgeänderungen desselben Werts (Regler, Farbwähler) bilden einen Schritt.
    const past = state.past.slice(0, -1);
    past.push({ ...last, at: now });
    return { past, future: [] };
  }
  const past = state.past.length >= HISTORY_LIMIT ? state.past.slice(1) : state.past.slice();
  past.push({ doc: before, label, key, at: now });
  return { past, future: [] };
}

function sanitizeSelection(doc: ProjectDoc, state: AppState): Partial<AppState> {
  const selection = state.selection.filter((id) => doc.nodes[id]);
  const sub = state.sub && doc.nodes[state.sub.nodeId] ? state.sub : null;
  const pending: Record<string, ChannelValue> = {};
  let pendingChanged = false;
  for (const key in state.pending) {
    if (doc.nodes[key.slice(0, key.lastIndexOf(':'))] ?? doc.nodes[key.split(':')[0]]) pending[key] = state.pending[key];
    else pendingChanged = true;
  }
  const out: Partial<AppState> = {};
  if (selection.length !== state.selection.length) out.selection = selection;
  if (sub !== state.sub) out.sub = sub;
  if (pendingChanged) out.pending = pending;
  return out;
}

/** Wendet eine Änderung als eigenen Verlaufsschritt an (oder innerhalb einer laufenden Transaktion). */
export function commit(label: string, recipe: Recipe, coalesceKey?: string): boolean {
  const state = get();
  const next = produce(state.doc, recipe);
  if (next === state.doc) return false;
  if (state.transaction) {
    set({ doc: next, ...sanitizeSelection(next, state) });
    return true;
  }
  set({ doc: next, ...pushHistory(state, state.doc, label, coalesceKey), ...sanitizeSelection(next, state) });
  return true;
}

/** Beginnt eine zusammenhängende Bearbeitung (z. B. Ziehen am Gizmo); ergibt einen Verlaufsschritt. */
export function beginTransaction(label: string): void {
  const state = get();
  if (state.transaction) return;
  set({ transaction: { label, before: state.doc } });
}

export function endTransaction(): void {
  const state = get();
  const t = state.transaction;
  if (!t) return;
  if (t.before === state.doc) set({ transaction: null });
  else set({ transaction: null, ...pushHistory(state, t.before, t.label) });
}

export function cancelTransaction(): void {
  const state = get();
  if (!state.transaction) return;
  set({ doc: state.transaction.before, transaction: null, ...sanitizeSelection(state.transaction.before, state) });
}

export function undo(): void {
  const state = get();
  if (state.transaction) cancelTransaction();
  const s = get();
  const entry = s.past[s.past.length - 1];
  if (!entry) return;
  set({
    doc: entry.doc,
    past: s.past.slice(0, -1),
    future: [...s.future, { doc: s.doc, label: entry.label, at: Date.now() }],
    pending: {},
    selectedKeys: [],
    ...sanitizeSelection(entry.doc, { ...s, pending: {} }),
  });
  toast('info', `Rückgängig: ${entry.label}`);
}

export function redo(): void {
  const s = get();
  const entry = s.future[s.future.length - 1];
  if (!entry) return;
  set({
    doc: entry.doc,
    future: s.future.slice(0, -1),
    past: [...s.past, { doc: s.doc, label: entry.label, at: Date.now() }],
    pending: {},
    selectedKeys: [],
    ...sanitizeSelection(entry.doc, { ...s, pending: {} }),
  });
  toast('info', `Wiederholt: ${entry.label}`);
}

/** Ersetzt das gesamte Projekt (Neu, Öffnen, Beispielszene). Der Verlauf beginnt neu. */
export function replaceDocument(doc: ProjectDoc, options: { saved?: boolean } = {}): void {
  const frozen = freeze(doc, true);
  evalCache = null;
  set({
    doc: frozen,
    savedDoc: options.saved ? frozen : null,
    past: [],
    future: [],
    transaction: null,
    selection: [],
    sub: null,
    pending: {},
    selectedKeys: [],
    time: 0,
    playing: false,
    poseMode: false,
    viewMode: 'editor',
  });
}

export function markSaved(): void {
  set({ savedDoc: get().doc });
}

// ---------------------------------------------------------------------------
// Meldungen und Oberfläche
// ---------------------------------------------------------------------------

let toastId = 1;

export function toast(kind: Toast['kind'], message: string, duration = kind === 'error' ? 9000 : 4200): void {
  const id = toastId++;
  set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message }] }));
  if (typeof window !== 'undefined') window.setTimeout(() => dismissToast(id), duration);
}

export function dismissToast(id: number): void {
  set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function setDialog(dialog: DialogId): void {
  set({ dialog });
}

/** Öffnet den Dialog zur Gelenkzuordnung eines importierten Modells. */
export function openRigMapping(assetId: string): void {
  if (!get().doc.assets[assetId]) return;
  set({ dialog: 'rigmap', dialogAssetId: assetId });
}

export function setBusy(busy: string | null): void {
  set({ busy });
}

export function setView(patch: Partial<ViewOptions>): void {
  set((s) => ({ view: { ...s.view, ...patch } }));
}

export function setPanels(patch: Partial<PanelState>): void {
  set((s) => ({ panels: { ...s.panels, ...patch } }));
}

export function setSnap(patch: Partial<SnapSettings>): void {
  set((s) => ({ snap: { ...s.snap, ...patch } }));
}

export function setTool(tool: Tool): void {
  set({ tool });
}

export function setSpace(space: TransformSpace): void {
  set({ space });
}

export function requestFocus(): void {
  set((s) => ({ focusRequest: s.focusRequest + 1 }));
}

/** Öffnet das Namensfeld des Knotens im Szenenbaum; blendet die linke Leiste dafür bei Bedarf ein. */
export function requestRename(id: string | null): void {
  set((s) => (id && s.doc.nodes[id] ? { renameRequest: id, panels: s.panels.left ? s.panels : { ...s.panels, left: true } } : { renameRequest: null }));
}

export function setViewMode(viewMode: ViewMode): void {
  const s = get();
  if (viewMode === 'camera' && !s.doc.activeCameraId) {
    toast('warning', 'Es gibt noch keine Ausgabekamera. Über „Licht & Kamera“ lässt sich eine hinzufügen.');
    return;
  }
  set({ viewMode });
}

export function setCameraControl(cameraControl: boolean): void {
  set({ cameraControl });
}

// ---------------------------------------------------------------------------
// Auswahl
// ---------------------------------------------------------------------------

export type SelectMode = 'replace' | 'add' | 'toggle' | 'range';

export function select(ids: readonly string[], mode: SelectMode = 'replace'): void {
  const s = get();
  const valid = ids.filter((id) => s.doc.nodes[id]);
  let selection: string[];
  if (mode === 'replace') selection = [...valid];
  else if (mode === 'add') selection = [...s.selection.filter((id) => !valid.includes(id)), ...valid];
  else {
    selection = s.selection.slice();
    for (const id of valid) {
      const i = selection.indexOf(id);
      if (i >= 0) selection.splice(i, 1);
      else selection.push(id);
    }
  }
  const single = selection.length === 1 ? s.doc.nodes[selection[0]] : null;
  const keepSub = s.sub && selection.length === 1 && selection[0] === s.sub.nodeId;
  set({
    selection,
    sub: keepSub ? s.sub : null,
    // Der Pose-Modus bleibt nur aktiv, solange genau eine Figur oder ein Modell mit Skelett gewählt ist.
    poseMode: s.poseMode && !!single && isPosable(s.doc, single),
    selectedKeys: [],
  });
}

/** Lässt sich der Knoten im Pose-Modus bearbeiten? Standardfiguren immer, importierte Modelle mit Skelett. */
export function isPosable(doc: ProjectDoc, node: SceneNode | null | undefined): boolean {
  if (!node) return false;
  if (node.type === 'figure') return true;
  return node.type === 'asset' && (doc.assets[node.assetId]?.boneNames.length ?? 0) > 0;
}

export function clearSelection(): void {
  if (get().selection.length > 0 || get().sub) set({ selection: [], sub: null, poseMode: false, selectedKeys: [] });
}

export function setSub(sub: SubSelection): void {
  const s = get();
  if (!sub) {
    if (s.sub) set({ sub: null });
    return;
  }
  set({ sub, selection: [sub.nodeId] });
}

export function setPoseMode(on: boolean): void {
  const s = get();
  if (on) {
    const target = s.selection.map((id) => s.doc.nodes[id]).find((n) => isPosable(s.doc, n));
    if (!target) {
      toast('info', 'Bitte zuerst eine Figur oder ein importiertes Modell mit Skelett auswählen, um sie zu posieren.');
      return;
    }
    const keep = s.sub && s.sub.nodeId === target.id && (s.sub.kind === 'joint' || s.sub.kind === 'bone') ? s.sub : null;
    set({ poseMode: true, selection: [target.id], sub: keep, tool: 'rotate' });
  } else {
    set({ poseMode: false, sub: s.sub?.kind === 'joint' || s.sub?.kind === 'bone' ? null : s.sub });
  }
}

export function primaryNode(state: AppState = get()): SceneNode | null {
  const id = state.selection[state.selection.length - 1];
  return id ? (state.doc.nodes[id] ?? null) : null;
}

// ---------------------------------------------------------------------------
// Knoten
// ---------------------------------------------------------------------------

/** Sucht einen freien Platz am Boden in der Nähe von `start`, damit neue Objekte nicht ineinander stehen. */
export function findFreeSpot(doc: ProjectDoc, start: Vec3 = [0, 0, 0], spacing = 0.9): Vec3 {
  const occupied = doc.rootIds.map((id) => doc.nodes[id]).filter((n) => n && n.type !== 'light' && n.type !== 'camera');
  const taken = (x: number, z: number) =>
    occupied.some((n) => Math.hypot(n.transform.position[0] - x, n.transform.position[2] - z) < spacing * 0.55);
  if (!taken(start[0], start[2])) return start;
  // Spiralförmig nach außen suchen.
  for (let ring = 1; ring < 12; ring++) {
    for (let i = 0; i < ring * 6; i++) {
      const a = (i / (ring * 6)) * Math.PI * 2;
      const x = start[0] + Math.cos(a) * ring * spacing;
      const z = start[2] + Math.sin(a) * ring * spacing;
      if (!taken(x, z)) return [Math.round(x * 100) / 100, start[1], Math.round(z * 100) / 100];
    }
  }
  return start;
}

export function restHeight(node: SceneNode): number {
  if (node.type === 'primitive') return PRIMITIVES[node.shape].restY(node.params);
  return 0;
}

export interface AddOptions {
  label?: string;
  parentId?: string | null;
  /** Position ausdrücklich setzen; sonst wird ein freier Platz gesucht. */
  position?: Vec3;
  keepTransform?: boolean;
  select?: boolean;
}

export function addNode(node: SceneNode, options: AddOptions = {}): string {
  const s = get();
  const doc = s.doc;
  const placed = structuredClone(node);
  placed.name = uniqueName(doc, node.name);
  if (!options.keepTransform) {
    if (options.position) placed.transform.position = [...options.position];
    else if (node.type !== 'light' && node.type !== 'camera') {
      const spot = findFreeSpot(doc, [0, 0, 0], node.type === 'figure' ? 0.8 : 1.1);
      placed.transform.position = [spot[0], restHeight(node), spot[2]];
    }
  }
  commit(options.label ?? `${placed.name} hinzufügen`, (d) => {
    insertNode(d as ProjectDoc, placed, options.parentId ?? null);
    if (placed.type === 'camera' && !d.activeCameraId) d.activeCameraId = placed.id;
  });
  if (options.select !== false) select([placed.id]);
  return placed.id;
}

export function deleteNodes(ids: readonly string[]): void {
  const doc = get().doc;
  const top = topLevelIds(doc, ids.filter((id) => doc.nodes[id]));
  if (top.length === 0) return;
  const label = top.length === 1 ? `${doc.nodes[top[0]].name} löschen` : `${top.length} Elemente löschen`;
  commit(label, (d) => {
    removeNodes(d as ProjectDoc, top);
  });
}

export function deleteSelection(): void {
  const s = get();
  if (s.selectedKeys.length > 0) {
    deleteSelectedKeys();
    return;
  }
  // Sperren schützt auch vor versehentlichem Löschen.
  const existing = s.selection.filter((id) => s.doc.nodes[id]);
  const locked = existing.filter((id) => isEffectivelyLocked(s.doc, id));
  if (locked.length > 0) {
    toast(
      'info',
      locked.length === 1
        ? `„${s.doc.nodes[locked[0]].name}“ ist gesperrt und wurde nicht gelöscht. Zum Löschen zuerst entsperren.`
        : `${locked.length} gesperrte Elemente wurden nicht gelöscht. Zum Löschen zuerst entsperren.`,
    );
  }
  deleteNodes(existing.filter((id) => !locked.includes(id)));
}

/** Versatz, mit dem eine Kopie neben ihrem Original steht. */
export const DUPLICATE_OFFSET: Vec3 = [0.6, 0, 0.3];

/**
 * Dupliziert Knoten samt Unterknoten und Animation. Jede Kopie steht um `offset` neben der
 * vorigen; mit `count` entsteht eine Reihe. Gibt die neuen Knoten zurück – je Original
 * hintereinander, in der Reihenfolge der Reihe.
 */
export function duplicateNodesById(ids: readonly string[], options: { offset?: Vec3; count?: number } = {}): string[] {
  const doc = get().doc;
  const top = topLevelIds(doc, ids.filter((id) => doc.nodes[id]));
  if (top.length === 0) return [];
  const offset = options.offset ?? DUPLICATE_OFFSET;
  const count = Math.max(1, Math.round(options.count ?? 1));
  const created: string[] = [];
  commit(top.length === 1 ? `${doc.nodes[top[0]].name} duplizieren` : `${top.length} Elemente duplizieren`, (d) => {
    const draft = d as ProjectDoc;
    for (const id of top) {
      // Jede Kopie entsteht aus der vorigen: So stehen die Kopien im Szenenbaum in Reihenfolge.
      let source = id;
      for (let i = 0; i < count; i++) {
        const [copy] = duplicateNodes(draft, [source]);
        if (!copy) break;
        const node = draft.nodes[copy];
        node.transform.position = [node.transform.position[0] + offset[0], node.transform.position[1] + offset[1], node.transform.position[2] + offset[2]];
        // Eine animierte Position wandert mit, sonst läge die Kopie beim Abspielen im Original.
        const track = findTrack(draft, copy, 'position');
        for (const key of track?.keys ?? []) {
          const v = key.value as Vec3;
          key.value = [v[0] + offset[0], v[1] + offset[1], v[2] + offset[2]];
        }
        created.push(copy);
        source = copy;
      }
    }
  });
  return created;
}

export function duplicateSelection(): void {
  const created = duplicateNodesById(get().selection);
  if (created.length > 0) select(created);
}

/** Fasst Knoten in einer neuen Gruppe zusammen und gibt deren Kennung zurück. */
export function groupNodesById(ids: readonly string[], name = 'Gruppe'): string | null {
  const doc = get().doc;
  const top = topLevelIds(doc, ids.filter((id) => doc.nodes[id]));
  if (top.length === 0) return null;
  let groupId: string | null = null;
  commit('Gruppieren', (d) => {
    groupId = groupNodes(d as ProjectDoc, top, uniqueName(d as ProjectDoc, name.trim() || 'Gruppe'));
  });
  return groupId;
}

export function groupSelection(): void {
  const groupId = groupNodesById(get().selection);
  if (groupId) select([groupId]);
}

/** Löst Gruppen auf und gibt die freigesetzten Knoten zurück. */
export function ungroupNodesById(ids: readonly string[]): string[] {
  const doc = get().doc;
  const groups = ids.filter((id) => doc.nodes[id]?.type === 'group');
  if (groups.length === 0) return [];
  let released: string[] = [];
  commit('Gruppierung aufheben', (d) => {
    for (const id of groups) released = released.concat(ungroupNode(d as ProjectDoc, id));
  });
  return released;
}

export function ungroupSelection(): void {
  const s = get();
  if (!s.selection.some((id) => s.doc.nodes[id]?.type === 'group')) return;
  select(ungroupNodesById(s.selection));
}

const proportionProbe = new FigureSkeleton();

function standsOnGround(pose: Pose, proportions: FigureProportions): boolean {
  proportionProbe.setProportions(proportions);
  proportionProbe.applyPose(pose);
  return Math.abs(proportionProbe.lowestPointY()) < 0.012;
}

/** Ändert den Körperbau einer Figur; Posen, die vorher auf dem Boden standen, stehen danach wieder auf dem Boden. */
export function setFigureProportions(nodeId: string, patch: Partial<FigureProportions>, coalesceKey?: string): void {
  const node = get().doc.nodes[nodeId];
  if (!node || node.type !== 'figure') return;
  const before = node.proportions;
  const after = { ...before, ...patch };
  commit(
    'Proportionen ändern',
    (d) => {
      const doc = d as ProjectDoc;
      const target = doc.nodes[nodeId] as FigureNode | undefined;
      if (!target) return;
      if (standsOnGround(target.pose, before)) target.pose = groundPoseFor(target.pose, after);
      for (const id in doc.tracks) {
        const track = doc.tracks[id];
        if (track.nodeId !== nodeId || track.channel !== 'pose') continue;
        for (const k of track.keys) {
          const pose = k.value as Pose;
          if (standsOnGround(pose, before)) k.value = groundPoseFor(pose, after);
        }
      }
      target.proportions = after;
    },
    coalesceKey,
  );
}

export function updateNode<T extends SceneNode = SceneNode>(id: string, label: string, recipe: (node: Draft<T>) => void, coalesceKey?: string): void {
  commit(
    label,
    (d) => {
      const node = d.nodes[id];
      if (node) recipe(node as Draft<T>);
    },
    coalesceKey,
  );
}

export function renameNode(id: string, name: string): void {
  const trimmed = name.trim();
  const node = get().doc.nodes[id];
  if (!node || !trimmed || trimmed === node.name) return;
  updateNode(id, 'Umbenennen', (n) => {
    n.name = trimmed;
  });
}

export function setNodeFlag(ids: readonly string[], flag: 'visible' | 'locked', value: boolean): void {
  commit(flag === 'visible' ? (value ? 'Einblenden' : 'Ausblenden') : value ? 'Sperren' : 'Entsperren', (d) => {
    for (const id of ids) if (d.nodes[id]) d.nodes[id][flag] = value;
  });
}

export function moveNode(id: string, newParentId: string | null, index?: number, parentJoint?: JointId | null): void {
  const doc = get().doc;
  const node = doc.nodes[id];
  if (!node) return;
  if (newParentId && (newParentId === id || isAncestor(doc, id, newParentId))) {
    toast('warning', 'Ein Element kann nicht in sich selbst verschoben werden.');
    return;
  }
  commit('Hierarchie ändern', (d) => {
    if (node.parentId === newParentId && (parentJoint ?? null) === (node.parentJoint ?? null)) {
      if (index !== undefined) moveSibling(d as ProjectDoc, id, index);
    } else {
      reparentNode(d as ProjectDoc, id, newParentId, index, true, parentJoint ?? null);
    }
  });
}

export function setActiveCamera(id: string | null): void {
  commit('Ausgabekamera wählen', (d) => {
    d.activeCameraId = id;
  });
}

// ---------------------------------------------------------------------------
// Kanalwerte (zentrale Schreibstelle für alles Animierbare)
// ---------------------------------------------------------------------------

export interface ChannelWrite {
  nodeId: string;
  channel: ChannelId;
  value: ChannelValue;
}

/**
 * Schreibt Werte animierbarer Kanäle. Regeln:
 *  - Kanal animiert + Auto-Key an: Keyframe am aktuellen Zeitpunkt setzen/ersetzen.
 *  - Kanal animiert + Auto-Key aus: vorhandenen Keyframe an dieser Stelle ändern, sonst als
 *    „ungespeicherte Änderung“ vormerken (sichtbarer Hinweis; verfällt beim Zeitwechsel).
 *  - Kanal nicht animiert + Auto-Key an: Spur anlegen, Keyframe setzen und Grundwert schreiben.
 *  - sonst: Grundwert schreiben.
 */
export interface ChannelWriteOptions {
  /**
   * Animierte Kanäle erhalten in jedem Fall einen Keyframe am aktuellen Zeitpunkt – auch ohne
   * Auto-Key. Für Änderungen, die nicht als „ungespeichert“ vorgemerkt werden sollen (KI-Anbindung).
   */
  keyAnimated?: boolean;
}

export function writeChannels(label: string, writes: readonly ChannelWrite[], coalesceKey?: string, options: ChannelWriteOptions = {}): void {
  const s = get();
  const { time, autoKey } = s;
  const fps = s.doc.timeline.fps;
  let pending: Record<string, ChannelValue> | null = null;
  commit(
    label,
    (d) => {
      const doc = d as ProjectDoc;
      for (const w of writes) {
        const node = doc.nodes[w.nodeId];
        if (!node) continue;
        const track = findTrack(doc, w.nodeId, w.channel);
        const animated = !!track && track.keys.length > 0;
        if (animated) {
          if (autoKey || options.keyAnimated || findKeyIndexAt(track.keys, time, fps) >= 0) {
            upsertKey(doc, w.nodeId, w.channel, time, w.value);
            // Der Keyframe ersetzt eine vorgemerkte Änderung desselben Kanals.
            const key = channelKey(w.nodeId, w.channel);
            if (key in (pending ?? s.pending)) {
              pending ??= { ...s.pending };
              delete pending[key];
            }
          } else {
            pending ??= { ...s.pending };
            pending[channelKey(w.nodeId, w.channel)] = w.value;
          }
        } else {
          setBaseValue(node, w.channel, w.value);
          if (autoKey) upsertKey(doc, w.nodeId, w.channel, time, w.value);
        }
      }
    },
    coalesceKey,
  );
  if (pending) set({ pending });
}

export function writeChannel(label: string, nodeId: string, channel: ChannelId, value: ChannelValue, coalesceKey?: string): void {
  writeChannels(label, [{ nodeId, channel, value }], coalesceKey);
}

/** Aktuell wirksamer Wert eines Kanals (inklusive Animation und ungespeicherter Änderungen). */
export function effectiveValue(nodeId: string, channel: ChannelId, state: AppState = get()): ChannelValue | undefined {
  return getEffectiveValue(state.doc, nodeId, channel, state.time, state.pending);
}

export function discardPending(): void {
  if (Object.keys(get().pending).length > 0) set({ pending: {} });
}

/** Speichert alle ungespeicherten Änderungen als Keyframes am aktuellen Zeitpunkt. */
export function keyPending(): void {
  const s = get();
  const entries = Object.entries(s.pending);
  if (entries.length === 0) return;
  set({ pending: {} });
  commit('Keyframe setzen', (d) => {
    for (const [key, value] of entries) {
      const i = key.lastIndexOf(':');
      upsertKey(d as ProjectDoc, key.slice(0, i), key.slice(i + 1) as ChannelId, s.time, value);
    }
  });
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

export function setTime(time: number): void {
  const s = get();
  const t = snapTimeToFrame(clampTime(time, s.doc.timeline), s.doc.timeline.fps);
  if (t === s.time) return;
  set({ time: t, pending: {} });
}

export function setFrame(frame: number): void {
  const s = get();
  const f = Math.max(0, Math.min(lastFrame(s.doc.timeline), Math.round(frame)));
  setTime(frameToTime(f, s.doc.timeline.fps));
}

export function stepFrame(delta: number): void {
  setFrame(currentFrame() + delta);
}

export function setPlaying(playing: boolean): void {
  const s = get();
  if (playing === s.playing) return;
  if (playing && currentFrame(s) >= lastFrame(s.doc.timeline)) set({ time: 0, pending: {} });
  set({ playing });
}

export function setAutoKey(autoKey: boolean): void {
  set({ autoKey });
}

/** Setzt Keyframes für die angegebenen Kanäle (Standard: alle Kanäle) der gewählten Knoten. */
export function addKeyframes(nodeIds?: readonly string[], channels?: readonly ChannelId[]): void {
  const s = get();
  const ids = (nodeIds ?? s.selection).filter((id) => s.doc.nodes[id]);
  if (ids.length === 0) {
    toast('info', 'Bitte zuerst ein Objekt auswählen, für das ein Keyframe gesetzt werden soll.');
    return;
  }
  const pendingLeft = { ...s.pending };
  let count = 0;
  commit('Keyframe setzen', (d) => {
    const doc = d as ProjectDoc;
    for (const id of ids) {
      const node = doc.nodes[id];
      const list = channels ?? defaultKeyChannels(node, s);
      for (const channel of list) {
        if (!channelsForNode(node).includes(channel)) continue;
        const value = getEffectiveValue(s.doc, id, channel, s.time, s.pending);
        if (value === undefined) continue;
        upsertKey(doc, id, channel, s.time, value);
        delete pendingLeft[channelKey(id, channel)];
        count++;
      }
    }
  });
  set({ pending: pendingLeft });
  if (count > 0) toast('success', `Keyframe bei Frame ${currentFrame()} gesetzt.`, 1800);
}

/** Kanäle, die „Keyframe setzen“ ohne weitere Angabe erfasst. */
export function defaultKeyChannels(node: SceneNode, state: AppState = get()): ChannelId[] {
  switch (node.type) {
    case 'figure':
      return ['position', 'rotation', 'pose'];
    case 'asset': {
      // Die Knochenpose wird nur erfasst, wenn sie verwendet wird: posiert, bereits animiert oder im Pose-Modus.
      const posed = Object.keys((getEffectiveValue(state.doc, node.id, 'bones', state.time, state.pending) as BonePose | undefined) ?? {}).length > 0;
      const animated = !!findTrack(state.doc, node.id, 'bones')?.keys.length;
      const posing = state.poseMode && state.selection.length === 1 && state.selection[0] === node.id;
      return posed || animated || posing ? ['position', 'rotation', 'scale', 'bones'] : ['position', 'rotation', 'scale'];
    }
    case 'camera':
      return node.useTarget ? ['position', 'target', 'fov'] : ['position', 'rotation', 'fov'];
    case 'light':
      return ['position', 'rotation', 'intensity'];
    default:
      return ['position', 'rotation', 'scale'];
  }
}

export function selectKeys(ids: readonly string[], mode: 'replace' | 'add' | 'toggle' = 'replace'): void {
  const s = get();
  let selectedKeys: string[];
  if (mode === 'replace') selectedKeys = [...ids];
  else if (mode === 'add') selectedKeys = [...new Set([...s.selectedKeys, ...ids])];
  else {
    selectedKeys = s.selectedKeys.slice();
    for (const id of ids) {
      const i = selectedKeys.indexOf(id);
      if (i >= 0) selectedKeys.splice(i, 1);
      else selectedKeys.push(id);
    }
  }
  set({ selectedKeys });
}

/**
 * Entfernt Keyframes. Verliert eine Spur dabei ihren letzten Keyframe, wird der gerade
 * sichtbare Wert zum festen Grundwert – das Objekt springt also nicht an eine alte Stelle zurück.
 */
function removeKeysKeepingValue(doc: ProjectDoc, keyIds: readonly string[], time: number): void {
  const ids = new Set(keyIds);
  for (const id of Object.keys(doc.tracks)) {
    const track = doc.tracks[id];
    if (track.keys.length === 0 || !track.keys.every((k) => ids.has(k.id))) continue;
    const node = doc.nodes[track.nodeId];
    const value = sampleTrack(track, time);
    if (node && value !== undefined) setBaseValue(node, track.channel, value);
  }
  removeKeys(doc, keyIds);
}

/** Löscht die genannten Keyframes (ein Verlaufsschritt). */
export function deleteKeys(keyIds: readonly string[]): void {
  if (keyIds.length === 0) return;
  const s = get();
  const removed = new Set(keyIds);
  if (s.selectedKeys.some((k) => removed.has(k))) set({ selectedKeys: s.selectedKeys.filter((k) => !removed.has(k)) });
  commit(keyIds.length === 1 ? 'Keyframe löschen' : `${keyIds.length} Keyframes löschen`, (d) => {
    removeKeysKeepingValue(d as ProjectDoc, keyIds, s.time);
  });
}

export function deleteSelectedKeys(): void {
  deleteKeys(get().selectedKeys);
}

/** Setzt oder entfernt den Keyframe eines Kanals am aktuellen Zeitpunkt. */
export function toggleKeyAtTime(nodeId: string, channel: ChannelId): void {
  const s = get();
  const track = findTrack(s.doc, nodeId, channel);
  const index = track ? findKeyIndexAt(track.keys, s.time, s.doc.timeline.fps) : -1;
  if (track && index >= 0 && !(channelKey(nodeId, channel) in s.pending)) {
    const keyId = track.keys[index].id;
    commit('Keyframe löschen', (d) => {
      removeKeysKeepingValue(d as ProjectDoc, [keyId], s.time);
    });
    set((st) => ({ selectedKeys: st.selectedKeys.filter((k) => k !== keyId) }));
  } else {
    addKeyframes([nodeId], [channel]);
  }
}

/** Entfernt die gesamte Animation eines Knotens; der aktuelle Zustand bleibt als fester Wert stehen. */
export function clearAnimation(nodeIds: readonly string[], channels?: readonly ChannelId[]): void {
  const s = get();
  const targets = new Set(nodeIds);
  const keyIds: string[] = [];
  for (const id in s.doc.tracks) {
    const track = s.doc.tracks[id];
    if (!targets.has(track.nodeId) || (channels && !channels.includes(track.channel))) continue;
    for (const k of track.keys) keyIds.push(k.id);
  }
  if (keyIds.length === 0) return;
  const removed = new Set(keyIds);
  set({ selectedKeys: s.selectedKeys.filter((k) => !removed.has(k)) });
  commit('Animation entfernen', (d) => {
    removeKeysKeepingValue(d as ProjectDoc, keyIds, s.time);
  });
}

export type ChannelTone = 'keyed' | 'animated' | 'pending' | null;

/** Zustand eines Kanals für die Anzeige: Keyframe hier, animiert, ungespeichert geändert oder fest. */
export function channelTone(state: AppState, nodeId: string, channel: ChannelId): ChannelTone {
  if (channelKey(nodeId, channel) in state.pending) return 'pending';
  const track = findTrack(state.doc, nodeId, channel);
  if (!track || track.keys.length === 0) return null;
  return findKeyIndexAt(track.keys, state.time, state.doc.timeline.fps) >= 0 ? 'keyed' : 'animated';
}

/** Verschiebt die gewählten Keyframes um eine Zeitspanne (innerhalb einer Transaktion oder als Einzelschritt). */
export function shiftSelectedKeys(delta: number): void {
  const s = get();
  if (s.selectedKeys.length === 0 || delta === 0) return;
  const max = frameToTime(lastFrame(s.doc.timeline), s.doc.timeline.fps);
  commit('Keyframes verschieben', (d) => {
    moveKeys(d as ProjectDoc, s.selectedKeys, delta, 0, max);
  });
}

/**
 * Verschiebt die gewählten Keyframes während des Ziehens: Ausgangspunkt ist immer der Stand
 * zu Beginn der Transaktion, damit überfahrene Keyframes erhalten bleiben.
 */
export function dragSelectedKeys(totalDelta: number): void {
  const s = get();
  if (!s.transaction || s.selectedKeys.length === 0) return;
  const max = frameToTime(lastFrame(s.doc.timeline), s.doc.timeline.fps);
  const next =
    totalDelta === 0
      ? s.transaction.before
      : produce(s.transaction.before, (d) => {
          moveKeys(d as ProjectDoc, s.selectedKeys, totalDelta, 0, max);
        });
  if (next !== s.doc) set({ doc: next });
}

export function setSelectedKeysInterpolation(interp: Interpolation): void {
  const s = get();
  if (s.selectedKeys.length === 0) return;
  commit('Übergang ändern', (d) => {
    setKeyInterpolation(d as ProjectDoc, s.selectedKeys, interp);
  });
}

/** Formt den Übergang nach den genannten Keyframes als Kurve (frei formbarer Verlauf). */
export function setKeysEase(keyIds: readonly string[], ease: Ease, coalesceKey?: string): void {
  if (keyIds.length === 0) return;
  commit(
    'Übergang formen',
    (d) => {
      setKeyEase(d as ProjectDoc, keyIds, ease);
    },
    coalesceKey,
  );
}

/** Ändert den Wert eines Keyframes (z. B. per Zahleneingabe im Kurveneditor). */
export function setKeyValue(keyId: string, value: ChannelValue, coalesceKey?: string): void {
  commit(
    'Keyframe-Wert ändern',
    (d) => {
      const loc = locateKey(d as ProjectDoc, keyId);
      if (loc) loc.key.value = cloneValue(value, CHANNEL_KIND[loc.track.channel]) as never;
    },
    coalesceKey,
  );
}

/**
 * Zieht einen Keyframe im Kurveneditor: verschiebt ihn (samt der übrigen gewählten Keyframes) in der
 * Zeit und setzt optional seinen Wert. Ausgangspunkt ist stets der Stand zu Beginn der Transaktion.
 */
export function dragCurveKey(keyId: string, totalDelta: number, value?: ChannelValue): void {
  const s = get();
  if (!s.transaction) return;
  const max = frameToTime(lastFrame(s.doc.timeline), s.doc.timeline.fps);
  const moving = s.selectedKeys.includes(keyId) ? s.selectedKeys : [keyId];
  const next = produce(s.transaction.before, (d) => {
    if (totalDelta !== 0) moveKeys(d as ProjectDoc, moving, totalDelta, 0, max);
    if (value !== undefined) {
      const loc = locateKey(d as ProjectDoc, keyId);
      if (loc) loc.key.value = cloneValue(value, CHANNEL_KIND[loc.track.channel]) as never;
    }
  });
  if (next !== s.doc) set({ doc: next });
}

export function copySelectedKeys(): void {
  const s = get();
  if (s.selectedKeys.length === 0) return;
  set({ keyClipboard: copyKeys(s.doc, s.selectedKeys) });
  toast('info', `${s.selectedKeys.length} Keyframe(s) kopiert. Mit Strg+V am aktuellen Zeitpunkt einfügen.`, 2600);
}

export function pasteKeysAtTime(): void {
  const s = get();
  if (s.keyClipboard.length === 0) return;
  let created: string[] = [];
  commit('Keyframes einfügen', (d) => {
    created = pasteKeys(d as ProjectDoc, s.keyClipboard, s.time);
  });
  if (created.length > 0) set({ selectedKeys: created });
}

export function setTimelineSettings(patch: Partial<ProjectDoc['timeline']>): void {
  commit(
    'Timeline ändern',
    (d) => {
      Object.assign(d.timeline, patch);
    },
    'timeline',
  );
  const s = get();
  const max = frameToTime(lastFrame(s.doc.timeline), s.doc.timeline.fps);
  set({ time: Math.min(snapTimeToFrame(s.time, s.doc.timeline.fps), max) });
}

// ---------------------------------------------------------------------------
// Projektweite Einstellungen
// ---------------------------------------------------------------------------

export function updateDoc(label: string, recipe: Recipe, coalesceKey?: string): void {
  commit(label, recipe, coalesceKey);
}

/** Wählt das Seitenverhältnis der Ausgabe; bei einer festen Vorgabe die Größe, die der bisherigen am nächsten kommt. */
export function setOutputAspect(aspect: AspectPreset): void {
  commit('Seitenverhältnis ändern', (d) => {
    d.output.aspect = aspect;
    if (aspect !== 'custom') {
      const [width, height] = nearestResolutionPreset(aspect, d.output.width, d.output.height);
      d.output.width = width;
      d.output.height = height;
    }
  });
}

/** Setzt die Ausgabegröße in Pixeln (begrenzt auf den zulässigen Bereich). */
export function setOutputSize(width: number, height: number, coalesceKey?: string): void {
  commit(
    'Auflösung ändern',
    (d) => {
      d.output.width = clampOutputSide(width);
      d.output.height = clampOutputSide(height);
    },
    coalesceKey,
  );
}

export function renameProject(name: string): void {
  const trimmed = name.trim();
  if (!trimmed || trimmed === get().doc.meta.name) return;
  commit('Projekt umbenennen', (d) => {
    d.meta.name = trimmed;
  });
}
