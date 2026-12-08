import { Matrix4 } from 'three';
import type { ChannelId, JointId, ProjectDoc, Quat, SceneNode, Track, Transform, Vec3 } from './types';
import { ID_PREFIX, newId } from './ids';
import { composeMatrix, decomposeMatrix, quatMultiply, toQuaternion } from './math';
import { makeGroup } from './defaults';
import { removeTracksOfNodes } from './animation/tracks';
import { FigureSkeleton } from './figure/skeleton';

/**
 * Operationen auf dem Szenenbaum. Alle Funktionen, die "doc" verändern, sind für
 * veränderbare Dokumente gedacht (Immer-Entwürfe oder frische Kopien).
 */

// ---------------------------------------------------------------------------
// Abfragen
// ---------------------------------------------------------------------------

export function getNode(doc: ProjectDoc, id: string): SceneNode | undefined {
  return doc.nodes[id];
}

export function siblingsOf(doc: ProjectDoc, parentId: string | null): string[] {
  return parentId ? (doc.nodes[parentId]?.children ?? []) : doc.rootIds;
}

/** Alle Nachfahren eines Knotens in Baumreihenfolge (ohne den Knoten selbst). */
export function getDescendants(doc: ProjectDoc, id: string, out: string[] = []): string[] {
  const node = doc.nodes[id];
  if (!node) return out;
  for (const child of node.children) {
    out.push(child);
    getDescendants(doc, child, out);
  }
  return out;
}

/** Alle Knoten-IDs in stabiler Baumreihenfolge. */
export function orderedNodeIds(doc: ProjectDoc): string[] {
  const out: string[] = [];
  for (const id of doc.rootIds) {
    if (!doc.nodes[id]) continue;
    out.push(id);
    getDescendants(doc, id, out);
  }
  return out;
}

export function isAncestor(doc: ProjectDoc, ancestorId: string, id: string): boolean {
  let current = doc.nodes[id]?.parentId ?? null;
  while (current) {
    if (current === ancestorId) return true;
    current = doc.nodes[current]?.parentId ?? null;
  }
  return false;
}

/** Entfernt Knoten aus der Liste, deren Vorfahre ebenfalls enthalten ist. */
export function topLevelIds(doc: ProjectDoc, ids: readonly string[]): string[] {
  const set = new Set(ids);
  return ids.filter((id) => {
    if (!doc.nodes[id]) return false;
    let current = doc.nodes[id].parentId;
    while (current) {
      if (set.has(current)) return false;
      current = doc.nodes[current]?.parentId ?? null;
    }
    return true;
  });
}

/** Knoten gilt als sichtbar, wenn er selbst und alle Vorfahren sichtbar sind. */
export function isEffectivelyVisible(doc: ProjectDoc, id: string): boolean {
  let current: string | null = id;
  while (current) {
    const node: SceneNode | undefined = doc.nodes[current];
    if (!node || !node.visible) return false;
    current = node.parentId;
  }
  return true;
}

/** Knoten gilt als gesperrt, wenn er selbst oder ein Vorfahre gesperrt ist. */
export function isEffectivelyLocked(doc: ProjectDoc, id: string): boolean {
  let current: string | null = id;
  while (current) {
    const node: SceneNode | undefined = doc.nodes[current];
    if (!node) return false;
    if (node.locked) return true;
    current = node.parentId;
  }
  return false;
}

export function uniqueName(doc: ProjectDoc, baseName: string): string {
  const names = new Set(Object.values(doc.nodes).map((n) => n.name));
  if (!names.has(baseName)) return baseName;
  const match = /^(.*?)(?:\s+(\d+))?$/.exec(baseName);
  const stem = match?.[1] ?? baseName;
  let i = match?.[2] ? parseInt(match[2], 10) + 1 : 2;
  while (names.has(`${stem} ${i}`)) i++;
  return `${stem} ${i}`;
}

// ---------------------------------------------------------------------------
// Weltmatrizen (Grundwerte, ohne Animation)
// ---------------------------------------------------------------------------

const skeletonCache = new FigureSkeleton();

/** Matrix eines Figurengelenks relativ zur Figur (inklusive Größenskalierung des Rigs). */
function jointMatrix(parent: SceneNode, joint: JointId): Matrix4 {
  if (parent.type !== 'figure') return new Matrix4();
  skeletonCache.setProportions(parent.proportions);
  skeletonCache.applyPose(parent.pose);
  skeletonCache.updateRigSpace();
  const m = new Matrix4().compose(
    skeletonCache.getRigPosition(joint),
    skeletonCache.getRigQuaternion(joint),
    skeletonCache.rigRoot.scale.clone().set(1, 1, 1),
  );
  const s = skeletonCache.metrics.scale;
  return new Matrix4().makeScale(s, s, s).multiply(m);
}

/** Weltmatrix des Raums, in dem die lokale Transformation eines Knotens liegt. */
export function getParentWorldMatrix(doc: ProjectDoc, id: string): Matrix4 {
  const node = doc.nodes[id];
  if (!node || !node.parentId) return new Matrix4();
  const parent = doc.nodes[node.parentId];
  if (!parent) return new Matrix4();
  const m = getWorldMatrix(doc, parent.id);
  if (node.parentJoint && parent.type === 'figure') m.multiply(jointMatrix(parent, node.parentJoint));
  return m;
}

export function getWorldMatrix(doc: ProjectDoc, id: string): Matrix4 {
  const node = doc.nodes[id];
  if (!node) return new Matrix4();
  return getParentWorldMatrix(doc, id).multiply(composeMatrix(node.transform));
}

export function getWorldPosition(doc: ProjectDoc, id: string): Vec3 {
  const e = getWorldMatrix(doc, id).elements;
  return [e[12], e[13], e[14]];
}

// ---------------------------------------------------------------------------
// Einfügen und Entfernen
// ---------------------------------------------------------------------------

export function insertNode(doc: ProjectDoc, node: SceneNode, parentId: string | null = null, index?: number): void {
  const parent = parentId ? doc.nodes[parentId] : null;
  node.parentId = parent ? parent.id : null;
  doc.nodes[node.id] = node;
  const list = parent ? parent.children : doc.rootIds;
  if (index === undefined || index < 0 || index > list.length) list.push(node.id);
  else list.splice(index, 0, node.id);
}

function detach(doc: ProjectDoc, id: string): void {
  const node = doc.nodes[id];
  if (!node) return;
  const list = node.parentId ? doc.nodes[node.parentId]?.children : doc.rootIds;
  if (list) {
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
  }
}

/** Entfernt Knoten samt Nachfahren, ihren Animationsspuren und allen Verweisen darauf. */
export function removeNodes(doc: ProjectDoc, ids: readonly string[]): string[] {
  const removed: string[] = [];
  for (const id of topLevelIds(doc, ids)) {
    const all = [id, ...getDescendants(doc, id)];
    detach(doc, id);
    for (const n of all) {
      delete doc.nodes[n];
      removed.push(n);
    }
  }
  if (removed.length === 0) return removed;
  const gone = new Set(removed);
  removeTracksOfNodes(doc, gone);
  if (doc.activeCameraId && gone.has(doc.activeCameraId)) {
    doc.activeCameraId = orderedNodeIds(doc).find((id) => doc.nodes[id].type === 'camera') ?? null;
  }
  if (doc.exportSettings.cameraId && gone.has(doc.exportSettings.cameraId)) doc.exportSettings.cameraId = null;
  if (doc.exportSettings.cameraIds.some((id) => gone.has(id))) doc.exportSettings.cameraIds = doc.exportSettings.cameraIds.filter((id) => !gone.has(id));
  for (const layer of doc.exportSettings.mask.layers) {
    layer.nodeIds = layer.nodeIds.filter((id) => !gone.has(id));
  }
  return removed;
}

// ---------------------------------------------------------------------------
// Duplizieren
// ---------------------------------------------------------------------------

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Dupliziert Knoten samt Nachfahren und Animationsspuren. Jede Kopie erhält neue
 * IDs und vollständig eigene Daten (Pose, Material, Parameter) – nichts wird geteilt.
 */
export function duplicateNodes(doc: ProjectDoc, ids: readonly string[]): string[] {
  const created: string[] = [];
  for (const id of topLevelIds(doc, ids)) {
    const source = doc.nodes[id];
    if (!source) continue;
    const idMap = new Map<string, string>();
    const subtree = [id, ...getDescendants(doc, id)];
    for (const old of subtree) idMap.set(old, newId(prefixFor(doc.nodes[old])));

    for (const old of subtree) {
      const copy = deepClone(doc.nodes[old]);
      copy.id = idMap.get(old)!;
      copy.children = copy.children.map((c) => idMap.get(c)!).filter(Boolean);
      copy.parentId = old === id ? source.parentId : idMap.get(copy.parentId!)!;
      doc.nodes[copy.id] = copy;
    }

    const rootCopy = doc.nodes[idMap.get(id)!];
    rootCopy.name = uniqueName(doc, source.name);
    const list = source.parentId ? doc.nodes[source.parentId].children : doc.rootIds;
    list.splice(list.indexOf(id) + 1, 0, rootCopy.id);

    for (const trackId of Object.keys(doc.tracks)) {
      const track = doc.tracks[trackId];
      const target = idMap.get(track.nodeId);
      if (!target) continue;
      const copy: Track = deepClone(track);
      copy.id = newId(ID_PREFIX.track);
      copy.nodeId = target;
      for (const key of copy.keys) key.id = newId(ID_PREFIX.key);
      doc.tracks[copy.id] = copy;
    }
    created.push(rootCopy.id);
  }
  return created;
}

function prefixFor(node: SceneNode): string {
  return ID_PREFIX[node.type];
}

// ---------------------------------------------------------------------------
// Umhängen, Gruppieren
// ---------------------------------------------------------------------------

function mapTransformKeys(doc: ProjectDoc, nodeId: string, relative: Matrix4): void {
  const rel = decomposeMatrix(relative);
  const relQuat = rel.rotation;
  const tmp = new Matrix4();
  for (const id in doc.tracks) {
    const track = doc.tracks[id];
    if (track.nodeId !== nodeId) continue;
    const channel: ChannelId = track.channel;
    for (const key of track.keys) {
      if (channel === 'position') {
        const p = key.value as Vec3;
        tmp.makeTranslation(p[0], p[1], p[2]).premultiply(relative);
        key.value = [tmp.elements[12], tmp.elements[13], tmp.elements[14]];
      } else if (channel === 'rotation') {
        key.value = quatMultiply(relQuat, key.value as Quat);
      } else if (channel === 'scale') {
        const s = key.value as Vec3;
        key.value = [s[0] * rel.scale[0], s[1] * rel.scale[1], s[2] * rel.scale[2]];
      }
    }
  }
}

/**
 * Hängt einen Knoten unter einen neuen Elternknoten. Mit keepWorld bleibt seine
 * Lage in der Welt erhalten; auch vorhandene Transformations-Keyframes werden
 * in den neuen Elternraum umgerechnet.
 */
export function reparentNode(
  doc: ProjectDoc,
  id: string,
  newParentId: string | null,
  index?: number,
  keepWorld = true,
  parentJoint: JointId | null = null,
): boolean {
  const node = doc.nodes[id];
  if (!node) return false;
  if (newParentId === id) return false;
  if (newParentId && (!doc.nodes[newParentId] || isAncestor(doc, id, newParentId))) return false;

  const oldParentWorld = keepWorld ? getParentWorldMatrix(doc, id) : null;
  detach(doc, id);
  node.parentId = newParentId;
  node.parentJoint = newParentId && doc.nodes[newParentId].type === 'figure' ? parentJoint : null;
  if (!node.parentJoint) delete node.parentJoint;
  const list = newParentId ? doc.nodes[newParentId].children : doc.rootIds;
  if (index === undefined || index < 0 || index > list.length) list.push(id);
  else list.splice(index, 0, id);

  if (oldParentWorld) {
    const newParentWorld = getParentWorldMatrix(doc, id);
    const relative = newParentWorld.clone().invert().multiply(oldParentWorld);
    node.transform = decomposeMatrix(relative.clone().multiply(composeMatrix(node.transform)));
    mapTransformKeys(doc, id, relative);
  }
  return true;
}

/** Fasst Knoten in einer neuen Gruppe zusammen. Gibt die ID der Gruppe zurück. */
export function groupNodes(doc: ProjectDoc, ids: readonly string[], name = 'Gruppe'): string | null {
  const top = topLevelIds(doc, ids);
  if (top.length === 0) return null;
  const order = orderedNodeIds(doc);
  top.sort((a, b) => order.indexOf(a) - order.indexOf(b));

  const first = doc.nodes[top[0]];
  // Gemeinsamer Elternknoten, sonst Szenenwurzel.
  const sameParent = top.every((id) => doc.nodes[id].parentId === first.parentId);
  const parentId = sameParent ? first.parentId : null;
  const insertAt = sameParent ? siblingsOf(doc, parentId).indexOf(top[0]) : undefined;

  const group = makeGroup(uniqueName(doc, name));
  // Gruppenursprung in die Mitte der enthaltenen Objekte legen.
  const center: Vec3 = [0, 0, 0];
  for (const id of top) {
    const p = getWorldPosition(doc, id);
    center[0] += p[0] / top.length;
    center[1] += p[1] / top.length;
    center[2] += p[2] / top.length;
  }
  insertNode(doc, group, parentId, insertAt);
  const parentWorld = getParentWorldMatrix(doc, group.id);
  const local = new Matrix4().makeTranslation(center[0], center[1], center[2]).premultiply(parentWorld.clone().invert());
  const inserted = doc.nodes[group.id];
  inserted.transform = decomposeMatrix(local);
  // Nur die Position übernehmen: Gruppe startet ohne Drehung und Skalierung.
  inserted.transform.rotation = [0, 0, 0, 1];
  inserted.transform.scale = [1, 1, 1];

  for (const id of top) reparentNode(doc, id, group.id, undefined, true);
  return group.id;
}

/** Löst eine Gruppe auf; ihre Kinder behalten ihre Lage in der Welt. Gibt die Kinder zurück. */
export function ungroupNode(doc: ProjectDoc, groupId: string): string[] {
  const group = doc.nodes[groupId];
  if (!group || group.type !== 'group') return [];
  const children = [...group.children];
  let index = siblingsOf(doc, group.parentId).indexOf(groupId);
  for (const child of children) {
    reparentNode(doc, child, group.parentId, index, true);
    index++;
  }
  removeNodes(doc, [groupId]);
  return children;
}

/** Verschiebt einen Knoten innerhalb seiner Geschwisterliste. */
export function moveSibling(doc: ProjectDoc, id: string, newIndex: number): void {
  const node = doc.nodes[id];
  if (!node) return;
  const list = siblingsOf(doc, node.parentId);
  const from = list.indexOf(id);
  if (from < 0) return;
  list.splice(from, 1);
  list.splice(Math.max(0, Math.min(list.length, newIndex)), 0, id);
}

export function worldToLocalTransform(doc: ProjectDoc, id: string, world: Matrix4): Transform {
  const parentWorld = getParentWorldMatrix(doc, id);
  return decomposeMatrix(parentWorld.invert().multiply(world));
}

/** Entfernt hängende Verweise und stellt die Baumstruktur wieder her. Gibt Hinweise zurück. */
export function repairDocument(doc: ProjectDoc): string[] {
  const notes: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string, parentId: string | null): boolean => {
    const node = doc.nodes[id];
    if (!node || seen.has(id)) return false;
    seen.add(id);
    node.parentId = parentId;
    node.children = (node.children ?? []).filter((c) => visit(c, id));
    return true;
  };
  doc.rootIds = doc.rootIds.filter((id) => visit(id, null));
  for (const id of Object.keys(doc.nodes)) {
    if (!seen.has(id)) {
      // Verwaiste Knoten an die Wurzel hängen, statt sie stillschweigend zu verlieren.
      doc.nodes[id].parentId = null;
      doc.nodes[id].children = (doc.nodes[id].children ?? []).filter((c) => visit(c, id));
      seen.add(id);
      doc.rootIds.push(id);
      notes.push(`Element „${doc.nodes[id].name}“ war nicht im Szenenbaum eingehängt und wurde an die Wurzel verschoben.`);
    }
  }
  for (const id of Object.keys(doc.tracks)) {
    if (!doc.nodes[doc.tracks[id].nodeId]) {
      delete doc.tracks[id];
      notes.push('Eine Animationsspur ohne zugehöriges Element wurde entfernt.');
    }
  }
  if (doc.activeCameraId && doc.nodes[doc.activeCameraId]?.type !== 'camera') {
    doc.activeCameraId = orderedNodeIds(doc).find((id) => doc.nodes[id].type === 'camera') ?? null;
  }
  for (const layer of doc.exportSettings.mask.layers) layer.nodeIds = layer.nodeIds.filter((id) => !!doc.nodes[id]);
  doc.exportSettings.cameraIds = (doc.exportSettings.cameraIds ?? []).filter((id) => doc.nodes[id]?.type === 'camera');
  return notes;
}

export { toQuaternion };
