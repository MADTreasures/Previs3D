import { produce } from 'immer';
import type { AssetRecord, HumanoidSlot, ProjectDoc, Vec3 } from '../core/types';
import { createEmptyProject, makeAssetInstance } from '../core/defaults';
import { checkHumanoidMap, type MappingCheck } from '../core/assets/bones';
import { removeNodes } from '../core/document';
import { ProjectFormatError, parseProject, serializeProject } from '../core/project/serialize';
import { packageFileName, readPackage, writePackage } from '../core/project/package';
import { createSampleProject, createStarterProject } from '../examples/sample';
import { getStorage, type AppStorage } from '../storage/idb';
import type { ViewportController } from '../ui/viewport/controller';
import type { ImportOutcome, ImportProgress } from '../engine/assets/manager';
import {
  addNode,
  commit,
  findFreeSpot,
  isDirty,
  markSaved,
  replaceDocument,
  requestFocus,
  select,
  setBusy,
  toast,
  useStore,
} from './store';

/**
 * Projektweite Abläufe, die Speicher, Engine und Zustand zusammenbringen:
 * Neu/Öffnen/Speichern, automatische Sicherung und Asset-Import.
 */

const AUTOSAVE_KEY = 'autosave:project';
const AUTOSAVE_DELAY = 1500;

let controller: ViewportController | null = null;
let storage: AppStorage | null = null;

export function registerController(c: ViewportController | null): void {
  controller = c;
}

export function getController(): ViewportController | null {
  return controller;
}

export async function initStorage(): Promise<AppStorage> {
  storage ??= await getStorage();
  useStore.setState({ storagePersistent: storage.persistent });
  return storage;
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function describe(e: unknown): string {
  if (e instanceof ProjectFormatError) return e.details.length > 0 ? `${e.message} (${e.details.slice(0, 3).join('; ')})` : e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

function confirmDiscard(): boolean {
  if (!isDirty()) return true;
  return window.confirm('Das aktuelle Projekt enthält ungespeicherte Änderungen. Trotzdem fortfahren?');
}

// ---------------------------------------------------------------------------
// Start, Neu, Beispiel
// ---------------------------------------------------------------------------

/** Stellt den zuletzt automatisch gesicherten Stand wieder her oder lädt die Beispielszene. */
export async function restoreOrCreate(): Promise<void> {
  const store = await initStorage();
  let restored = false;
  try {
    const saved = await store.getValue<string>(AUTOSAVE_KEY);
    if (saved) {
      const { doc } = parseProject(saved);
      replaceDocument(doc);
      controller?.applyEditorView(doc.editor.view);
      restored = true;
      toast('info', 'Der zuletzt bearbeitete Stand wurde wiederhergestellt.', 3200);
    }
  } catch (e) {
    console.warn('Automatische Sicherung konnte nicht gelesen werden', e);
  }
  if (!restored) {
    // Die unveränderte Beispielszene gilt nicht als ungespeicherte Arbeit.
    replaceDocument(createSampleProject(), { saved: true });
    controller?.applyEditorView(null);
  }
  // Dateien nicht mehr verwendeter Assets früherer Sitzungen entfernen.
  try {
    const used = new Set(Object.keys(useStore.getState().doc.assets));
    for (const id of await store.listAssetIds()) if (!used.has(id)) await store.deleteAsset(id);
  } catch {
    // Aufräumen ist nicht kritisch
  }
}

export type ProjectTemplate = 'starter' | 'empty' | 'sample';

/**
 * Ersetzt das geöffnete Projekt durch eine Vorlage – ohne Rückfrage. Wer ungespeicherte
 * Änderungen schützen will (Oberfläche, KI-Anbindung), prüft vorher selbst mit `isDirty()`.
 */
export function startProject(template: ProjectTemplate, options: { name?: string } = {}): void {
  const doc = template === 'sample' ? createSampleProject() : template === 'empty' ? createEmptyProject() : createStarterProject();
  const name = options.name?.trim();
  if (name) doc.meta.name = name;
  replaceDocument(doc, { saved: true });
  controller?.applyEditorView(null);
}

export function newProject(): void {
  if (!confirmDiscard()) return;
  startProject('starter');
  toast('info', 'Neues Projekt angelegt.', 2200);
}

export function loadSample(): void {
  if (!confirmDiscard()) return;
  startProject('sample');
  toast('info', 'Beispielszene geladen.', 2200);
}

// ---------------------------------------------------------------------------
// Automatische Sicherung
// ---------------------------------------------------------------------------

export function initAutosave(): () => void {
  let timer: number | undefined;
  let last: ProjectDoc | null = null;
  const save = async () => {
    const state = useStore.getState();
    if (state.transaction || state.doc === last) return;
    last = state.doc;
    try {
      const store = await initStorage();
      await store.set(AUTOSAVE_KEY, serializeProject(withEditorView(state.doc)));
      useStore.setState({ autosavedAt: Date.now() });
    } catch (e) {
      console.warn('Automatische Sicherung fehlgeschlagen', e);
    }
  };
  const unsubscribe = useStore.subscribe((s, prev) => {
    if (s.doc === prev.doc) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(save, AUTOSAVE_DELAY);
  });
  const flush = () => void save();
  window.addEventListener('pagehide', flush);
  return () => {
    unsubscribe();
    window.clearTimeout(timer);
    window.removeEventListener('pagehide', flush);
  };
}

function withEditorView(doc: ProjectDoc): ProjectDoc {
  if (!controller) return doc;
  const view = controller.getEditorView();
  return produce(doc, (d) => {
    d.editor.view = view;
  });
}

// ---------------------------------------------------------------------------
// Speichern und Öffnen
// ---------------------------------------------------------------------------

/** Erzeugt das Projektpaket (.previs) inklusive aller Asset-Dateien. */
export async function buildProjectPackage(): Promise<{ blob: Blob; fileName: string; missing: string[] }> {
  if (!controller) throw new Error('Der Viewport ist noch nicht bereit.');
  const base = withEditorView(useStore.getState().doc);
  const doc = produce(base, (d) => {
    d.meta.modifiedAt = new Date().toISOString();
  });
  const assets = controller.engine.assets;
  const { blob, missing } = await writePackage(doc, (assetId, path) => assets.readFile(assetId, path));
  return { blob, fileName: packageFileName(doc.meta.name), missing };
}

export async function saveProject(): Promise<void> {
  setBusy('Projekt wird gespeichert …');
  try {
    const { blob, fileName, missing } = await buildProjectPackage();
    downloadBlob(blob, fileName);
    markSaved();
    if (missing.length > 0) {
      toast('warning', `Gespeichert, aber ${missing.length} Asset-Datei(en) fehlten im lokalen Speicher: ${missing.slice(0, 3).join(', ')}`);
    } else {
      toast('success', `Projekt als „${fileName}“ gespeichert (inklusive aller Assets).`);
    }
  } catch (e) {
    toast('error', `Speichern fehlgeschlagen: ${describe(e)}`);
  } finally {
    setBusy(null);
  }
}

/**
 * Lädt ein Projektpaket oder eine reine Projektdatei (JSON) und ersetzt damit das geöffnete
 * Projekt – ohne Rückfrage und ohne Meldung. Wirft mit einer verständlichen Meldung, wenn sich
 * die Datei nicht lesen lässt; liefert Hinweise (z. B. zu fehlenden Asset-Dateien).
 */
export async function loadProjectData(data: Uint8Array): Promise<string[]> {
  if (!controller) throw new Error('Der Viewport ist noch nicht bereit.');
  let result: ReturnType<typeof readPackage>;
  try {
    result = readPackage(data);
  } catch (e) {
    throw new Error(describe(e));
  }
  await controller.engine.assets.adoptFiles(result.doc.assets, result.files);
  controller.engine.assets.retain(new Set());
  replaceDocument(result.doc, { saved: true });
  controller.applyEditorView(result.doc.editor.view);
  const notes = [...result.warnings];
  if (result.missing.length > 0) {
    notes.push(`${result.missing.length} Asset-Datei(en) fehlen im Paket; betroffene Modelle werden als Platzhalter angezeigt.`);
  }
  return notes;
}

/** Öffnet ein Projektpaket oder eine reine Projektdatei (JSON) und meldet das Ergebnis in der Oberfläche. */
export async function openProjectData(data: Uint8Array, fileName = 'Projekt'): Promise<boolean> {
  if (!controller) return false;
  setBusy('Projekt wird geöffnet …');
  try {
    const notes = await loadProjectData(data);
    if (notes.length > 0) toast('warning', `„${fileName}“ geöffnet. Hinweise: ${notes.slice(0, 3).join(' · ')}`, 9000);
    else toast('success', `„${fileName}“ geöffnet.`, 2600);
    return true;
  } catch (e) {
    toast('error', `„${fileName}“ konnte nicht geöffnet werden: ${describe(e)}`, 12000);
    return false;
  } finally {
    setBusy(null);
  }
}

export async function openProjectFile(file: File): Promise<boolean> {
  if (!confirmDiscard()) return false;
  return openProjectData(new Uint8Array(await file.arrayBuffer()), file.name);
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export interface ImportState {
  active: boolean;
  progress: ImportProgress | null;
  outcomes: ImportOutcome[];
}

type ImportListener = (state: ImportState) => void;
let importState: ImportState = { active: false, progress: null, outcomes: [] };
const importListeners = new Set<ImportListener>();

function setImportState(patch: Partial<ImportState>): void {
  importState = { ...importState, ...patch };
  for (const listener of importListeners) listener(importState);
}

export function subscribeImport(listener: ImportListener): () => void {
  importListeners.add(listener);
  listener(importState);
  return () => importListeners.delete(listener);
}

export function getImportState(): ImportState {
  return importState;
}

export function clearImportOutcomes(): void {
  setImportState({ outcomes: [], progress: null });
}

/**
 * Importiert Modelle (GLB/glTF samt Begleitdateien), legt sie in der Asset-Übersicht ab
 * und stellt je Modell eine Instanz in die Szene.
 */
export async function importAssets(files: readonly File[], placeInScene = true): Promise<ImportOutcome[]> {
  if (!controller || files.length === 0) return [];
  // Projektdateien, die versehentlich hier landen, als Projekt öffnen.
  const project = files.find((f) => /\.(previs|json)$/i.test(f.name));
  if (project && files.length === 1) {
    await openProjectFile(project);
    return [];
  }
  setImportState({ active: true, progress: null, outcomes: [] });
  useStore.setState({ dialog: 'import' });
  let outcomes: ImportOutcome[] = [];
  try {
    outcomes = await controller.engine.assets.importFiles(files, (progress) => setImportState({ progress }));
  } catch (e) {
    outcomes = [{ fileName: files.map((f) => f.name).join(', '), error: describe(e), warnings: [] }];
  }
  const records = outcomes.map((o) => o.record).filter((r): r is AssetRecord => !!r);
  if (records.length > 0) {
    commit(records.length === 1 ? `„${records[0].name}“ importieren` : `${records.length} Modelle importieren`, (d) => {
      for (const record of records) d.assets[record.id] = record;
    });
    if (placeInScene) {
      const created: string[] = [];
      for (const record of records) {
        created.push(addNode(makeAssetInstance(record), { label: `„${record.name}“ platzieren`, position: freeSpotFor(record), select: false }));
      }
      select(created);
      requestFocus();
    }
  }
  setImportState({ active: false, progress: null, outcomes });
  const failed = outcomes.filter((o) => o.error);
  const noteworthy = outcomes.some((o) => o.warnings.length > 0);
  if (failed.length === 0 && !noteworthy) {
    // Ohne Besonderheiten schließt sich der Dialog von selbst.
    useStore.setState((s) => (s.dialog === 'import' ? { dialog: null } : {}));
    toast('success', records.length === 1 ? `„${records[0].name}“ importiert.` : `${records.length} Modelle importiert.`);
  }
  return outcomes;
}

/** Freier Platz nahe der Bildmitte; der Abstand richtet sich nach der Grundfläche des Modells. */
function freeSpotFor(record: AssetRecord): Vec3 {
  const center = controller?.viewCenterOnGround() ?? [0, 0, 0];
  const footprint = Math.max(record.size[0], record.size[2]);
  const spacing = Math.min(6, Math.max(0.7, (Number.isFinite(footprint) ? footprint : 1) + 0.3));
  return findFreeSpot(useStore.getState().doc, center, spacing);
}

export function addAssetInstance(assetId: string): void {
  const record = useStore.getState().doc.assets[assetId];
  if (!record) return;
  addNode(makeAssetInstance(record), { position: freeSpotFor(record) });
}

/** Ändert Importskalierung und -drehung eines Assets; wirkt auf alle Instanzen, das Rig bleibt unberührt. */
export function updateAssetSettings(assetId: string, patch: { importScale?: number; importRotation?: Vec3; name?: string }): void {
  const record = useStore.getState().doc.assets[assetId];
  if (!record) return;
  const scale = patch.importScale ?? record.importScale;
  const rotation = patch.importRotation ?? record.importRotation;
  const size = controller?.engine.assets.computeSize(assetId, scale, rotation) ?? record.size;
  commit(
    'Asset-Einstellungen ändern',
    (d) => {
      const r = d.assets[assetId];
      if (!r) return;
      r.importScale = scale;
      r.importRotation = [...rotation];
      r.size = size;
      if (patch.name?.trim()) r.name = patch.name.trim();
    },
    // Je Eigenschaft ein eigener Rückgängig-Schritt; nur fortlaufende Änderungen derselben Eigenschaft fassen sich zusammen.
    `asset:${assetId}:${Object.keys(patch).sort().join('+')}`,
  );
}

/**
 * Übernimmt eine von Hand bearbeitete Humanoid-Zuordnung. Die Einordnung des Skeletts
 * (Humanoid / nicht zugeordnet) ergibt sich daraus neu und wirkt sofort auf den Pose-Export.
 */
export function setHumanoidMap(assetId: string, map: Partial<Record<HumanoidSlot, string | null>>): MappingCheck | null {
  const record = useStore.getState().doc.assets[assetId];
  if (!record) return null;
  const check = checkHumanoidMap(record.boneNames, map);
  commit('Gelenkzuordnung ändern', (d) => {
    const r = d.assets[assetId];
    if (!r) return;
    r.humanoidMap = { ...check.humanoidMap };
    r.rigClass = check.rigClass;
  });
  return check;
}

/** Entfernt ein Asset samt aller Instanzen aus dem Projekt. */
export function deleteAsset(assetId: string): void {
  const doc = useStore.getState().doc;
  const record = doc.assets[assetId];
  if (!record) return;
  const instances = Object.values(doc.nodes).filter((n) => n.type === 'asset' && n.assetId === assetId);
  if (instances.length > 0 && !window.confirm(`„${record.name}“ wird ${instances.length}-mal in der Szene verwendet. Asset und alle Instanzen entfernen?`)) {
    return;
  }
  commit(`Asset „${record.name}“ entfernen`, (d) => {
    removeNodes(
      d as ProjectDoc,
      instances.map((n) => n.id),
    );
    delete d.assets[assetId];
  });
}
