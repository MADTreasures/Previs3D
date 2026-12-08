import { Box3, Matrix4, Vector3 } from 'three';
import type { AssetRecord, ProjectDoc, SceneNode, Vec3 } from '../core/types';
import { getDescendants, getParentWorldMatrix, getWorldMatrix, orderedNodeIds } from '../core/document';
import { PRIMITIVES, PROPS } from '../core/shapes';
import { getExportState, isEngineBusy } from '../state/exportFlow';
import { getController } from '../state/project';
import { evaluatedDoc, useStore } from '../state/store';
import { ToolError } from './args';

/**
 * Gemeinsame Hilfen der KI-Anbindung: Objekte über Kennung oder Namen finden, Lagen zwischen
 * Welt- und Elternkoordinaten umrechnen, Ausdehnung aus der dargestellten Geometrie lesen.
 */

/** Art eines Objekts in der Schreibweise des Werkzeugkatalogs (kind). */
export function kindOf(node: SceneNode): string {
  switch (node.type) {
    case 'primitive':
      return node.shape;
    case 'prop':
      return node.kind;
    case 'light':
      return `light_${node.kind}`;
    default:
      return node.type;
  }
}

const KIND_WORDS: Record<SceneNode['type'], string> = {
  group: 'eine Gruppe',
  primitive: 'eine Grundform',
  prop: 'eine Requisite',
  figure: 'eine Figur',
  asset: 'ein importiertes Modell',
  light: 'ein Licht',
  camera: 'eine Kamera',
};

/** „‚Tisch‘ ist eine Requisite“ – für Meldungen. */
export function describeKind(node: SceneNode): string {
  return `„${node.name}“ ist ${KIND_WORDS[node.type]}`;
}

function listNodes(doc: ProjectDoc, ids: readonly string[], limit = 12): string {
  const shown = ids.slice(0, limit).map((id) => `„${doc.nodes[id].name}“ (${id})`);
  return ids.length > limit ? `${shown.join(', ')} und ${ids.length - limit} weitere` : shown.join(', ');
}

/**
 * Findet ein Objekt über seine Kennung oder seinen Namen. Namen müssen eindeutig sein; sonst
 * nennt die Meldung die Kandidaten samt Kennung.
 */
export function resolveNode(doc: ProjectDoc, ref: string, where = 'id'): SceneNode {
  const text = ref.trim();
  const direct = doc.nodes[text];
  if (direct) return direct;
  const ids = orderedNodeIds(doc);
  let matches = ids.filter((id) => doc.nodes[id].name === text);
  if (matches.length === 0) {
    const lower = text.toLowerCase();
    matches = ids.filter((id) => doc.nodes[id].name.toLowerCase() === lower);
  }
  if (matches.length === 1) return doc.nodes[matches[0]];
  if (matches.length > 1) {
    throw new ToolError(`„${where}“: Der Name „${text}“ ist nicht eindeutig. Bitte die Kennung verwenden: ${listNodes(doc, matches)}.`);
  }
  if (ids.length === 0) throw new ToolError(`„${where}“: Es gibt kein Objekt „${text}“ – die Szene ist leer.`);
  throw new ToolError(`„${where}“: Es gibt kein Objekt „${text}“. Vorhanden: ${listNodes(doc, ids)}.`);
}

/** Mehrere Objekte; doppelte Nennungen fallen zusammen, die Reihenfolge bleibt. */
export function resolveNodes(doc: ProjectDoc, refs: readonly string[], where = 'ids'): SceneNode[] {
  const out: SceneNode[] = [];
  refs.forEach((ref, index) => {
    const node = resolveNode(doc, ref, `${where}[${index}]`);
    if (!out.includes(node)) out.push(node);
  });
  return out;
}

/** Importiertes Modell über Kennung oder Namen. */
export function resolveAsset(doc: ProjectDoc, ref: string, where = 'asset_id'): AssetRecord {
  const text = ref.trim();
  if (doc.assets[text]) return doc.assets[text];
  const records = Object.values(doc.assets);
  let matches = records.filter((r) => r.name === text);
  if (matches.length === 0) matches = records.filter((r) => r.name.toLowerCase() === text.toLowerCase());
  if (matches.length === 1) return matches[0];
  const list = records.slice(0, 12).map((r) => `„${r.name}“ (${r.id})`);
  if (matches.length > 1) throw new ToolError(`„${where}“: Der Modellname „${text}“ ist nicht eindeutig. Bitte die Kennung verwenden: ${matches.map((r) => `„${r.name}“ (${r.id})`).join(', ')}.`);
  if (records.length === 0) throw new ToolError(`„${where}“: Das Projekt enthält keine importierten Modelle. Modelle importiert der Benutzer im Editor (Bibliothek → Importieren).`);
  throw new ToolError(`„${where}“: Es gibt kein importiertes Modell „${text}“. Vorhanden: ${list.join(', ')}.`);
}

export const brief = (node: SceneNode): { id: string; name: string } => ({ id: node.id, name: node.name });

// ---------------------------------------------------------------------------
// Lage
// ---------------------------------------------------------------------------

const _v = new Vector3();

/** Weltposition des Ursprungs eines Objekts im gegebenen (ausgewerteten) Dokument. */
export function worldPositionOf(doc: ProjectDoc, id: string): Vec3 {
  _v.setFromMatrixPosition(getWorldMatrix(doc, id));
  return [_v.x, _v.y, _v.z];
}

/** Rechnet einen Punkt in Weltkoordinaten in das Koordinatensystem des Elternobjekts von `id` um. */
export function worldToParent(doc: ProjectDoc, id: string, world: Vec3): Vec3 {
  const node = doc.nodes[id];
  if (!node?.parentId) return [...world];
  const inverse = new Matrix4().copy(getParentWorldMatrix(doc, id)).invert();
  _v.set(world[0], world[1], world[2]).applyMatrix4(inverse);
  return [_v.x, _v.y, _v.z];
}

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

/**
 * Bringt die dargestellte Szene auf den Stand des Editors (aktueller Frame samt offenen
 * Änderungen) – auch dann, wenn der Tab im Hintergrund liegt und nicht gezeichnet wird.
 * Liefert false, wenn es keine 3D-Ansicht gibt (Tests) oder die Engine gerade an einen Export,
 * eine Vorschau oder eine Messung vergeben ist: Dann darf ihr Zustand nicht verändert werden.
 */
export function syncEngine(): boolean {
  const controller = getController();
  if (!controller || isEngineBusy()) return false;
  const state = useStore.getState();
  controller.engine.applyDocument(evaluatedDoc(state), state.time);
  return true;
}

/** Warum sich gerade nichts an der dargestellten Geometrie messen lässt – für Meldungen. */
export function engineUnavailableReason(): string {
  if (!getController()) return 'Die 3D-Ansicht des Editors ist noch nicht bereit.';
  if (getExportState().status === 'running') return 'Die 3D-Ansicht ist gerade mit einem Export beschäftigt (get_export_status zeigt den Stand).';
  return 'Die 3D-Ansicht ist gerade mit einer Vorschau oder Messung beschäftigt.';
}

/**
 * Ausdehnung von Objekten samt Unterobjekten in Weltkoordinaten, gemessen an der dargestellten
 * Geometrie im aktuellen Frame. Je Objekt null, wenn es keine sichtbare Geometrie hat oder die
 * 3D-Ansicht nicht zur Verfügung steht.
 */
export function measureBounds(ids: readonly string[]): (Bounds | null)[] {
  const controller = getController();
  if (!controller || !syncEngine()) return ids.map(() => null);
  const doc = useStore.getState().doc;
  const box = new Box3();
  return ids.map((id) => {
    if (!doc.nodes[id]) return null;
    box.makeEmpty();
    controller.engine.sync.computeBounds(box, [id]);
    return box.isEmpty() ? null : { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] };
  });
}

export function worldBounds(id: string): Bounds | null {
  return measureBounds([id])[0];
}

/**
 * Höhe, um die der Ursprung über der Unterseite liegt – für „auf diesen Punkt stellen“.
 * Gemessen an der dargestellten Geometrie; ohne 3D-Ansicht aus den Abmessungen geschätzt.
 */
export function undersideOffset(id: string): number {
  const state = useStore.getState();
  const doc = evaluatedDoc(state);
  const node = doc.nodes[id];
  if (!node) return 0;
  const bounds = worldBounds(id);
  if (bounds) return worldPositionOf(doc, id)[1] - bounds.min[1];
  if (node.type === 'primitive') return PRIMITIVES[node.shape].restY(node.params) * Math.abs(node.transform.scale[1]);
  if (node.type === 'prop') return PROPS[node.kind].restY(node.params) * Math.abs(node.transform.scale[1]);
  return 0;
}

/** Mittelpunkt eines Objekts: Mitte der Ausdehnung, ersatzweise der Ursprung (Figuren: Körpermitte). */
export function centerOf(doc: ProjectDoc, id: string): Vec3 {
  const bounds = worldBounds(id);
  if (bounds) return [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, (bounds.min[2] + bounds.max[2]) / 2];
  const origin = worldPositionOf(doc, id);
  const node = doc.nodes[id];
  if (node?.type === 'figure') return [origin[0], origin[1] + node.proportions.height * 0.55 * Math.abs(node.transform.scale[1]), origin[2]];
  return origin;
}

/** Kennungen eines Objekts samt aller Unterobjekte. */
export function withDescendants(doc: ProjectDoc, id: string): string[] {
  return [id, ...getDescendants(doc, id)];
}
