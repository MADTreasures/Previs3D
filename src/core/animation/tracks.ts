import type {
  AssetNode,
  CameraNode,
  ChannelId,
  ChannelValue,
  FigureNode,
  Interpolation,
  Keyframe,
  LightNode,
  ProjectDoc,
  SceneNode,
  Track,
} from '../types';
import { ID_PREFIX, newId } from '../ids';
import type { Ease } from '../types';
import { CHANNEL_KIND, DEFAULT_EASE, clampEase, cloneValue, easeOfKey, sampleKeys } from './interpolate';

export type ChannelValues = Partial<Record<ChannelId, ChannelValue>>;

/** Ergebnis der Auswertung zu einem Zeitpunkt: Knoten-ID → Werte der animierten Kanäle. */
export type EvalState = Map<string, ChannelValues>;

export function channelKey(nodeId: string, channel: ChannelId): string {
  return `${nodeId}:${channel}`;
}

export function parseChannelKey(key: string): { nodeId: string; channel: ChannelId } {
  const i = key.lastIndexOf(':');
  return { nodeId: key.slice(0, i), channel: key.slice(i + 1) as ChannelId };
}

/** Kanäle, die für einen Knotentyp animierbar sind. */
export function channelsForNode(node: SceneNode): ChannelId[] {
  switch (node.type) {
    case 'figure':
      return ['position', 'rotation', 'scale', 'pose'];
    case 'camera':
      return node.useTarget ? ['position', 'target', 'fov'] : ['position', 'rotation', 'fov'];
    case 'light':
      return ['position', 'rotation', 'intensity'];
    case 'asset':
      return ['position', 'rotation', 'scale', 'bones'];
    default:
      return ['position', 'rotation', 'scale'];
  }
}

export function getBaseValue(node: SceneNode, channel: ChannelId): ChannelValue | undefined {
  switch (channel) {
    case 'position':
      return node.transform.position;
    case 'rotation':
      return node.transform.rotation;
    case 'scale':
      return node.transform.scale;
    case 'pose':
      return node.type === 'figure' ? node.pose : undefined;
    case 'bones':
      return node.type === 'asset' ? node.bonePose : undefined;
    case 'fov':
      return node.type === 'camera' ? node.fov : undefined;
    case 'target':
      return node.type === 'camera' ? node.target : undefined;
    case 'intensity':
      return node.type === 'light' ? node.intensity : undefined;
  }
}

/** Schreibt einen Grundwert in einen (veränderbaren) Knoten. */
export function setBaseValue(node: SceneNode, channel: ChannelId, value: ChannelValue): void {
  const v = cloneValue(value, CHANNEL_KIND[channel]);
  switch (channel) {
    case 'position':
      node.transform.position = v as typeof node.transform.position;
      break;
    case 'rotation':
      node.transform.rotation = v as typeof node.transform.rotation;
      break;
    case 'scale':
      node.transform.scale = v as typeof node.transform.scale;
      break;
    case 'pose':
      if (node.type === 'figure') (node as FigureNode).pose = v as FigureNode['pose'];
      break;
    case 'bones':
      if (node.type === 'asset') (node as AssetNode).bonePose = v as AssetNode['bonePose'];
      break;
    case 'fov':
      if (node.type === 'camera') (node as CameraNode).fov = v as number;
      break;
    case 'target':
      if (node.type === 'camera') (node as CameraNode).target = v as CameraNode['target'];
      break;
    case 'intensity':
      if (node.type === 'light') (node as LightNode).intensity = v as number;
      break;
  }
}

// ---------------------------------------------------------------------------
// Spurindex
// ---------------------------------------------------------------------------

const indexCache = new WeakMap<object, Map<string, Track>>();

/**
 * Sucht die Spur eines Kanals. Für eingefrorene (unveränderliche) Dokumente wird ein
 * Index zwischengespeichert; veränderbare Dokumente werden jedes Mal direkt durchsucht,
 * damit nie ein veralteter Index verwendet wird.
 */
export function findTrack(doc: ProjectDoc, nodeId: string, channel: ChannelId): Track | undefined {
  const tracks = doc.tracks;
  if (!Object.isFrozen(tracks)) {
    for (const id in tracks) {
      const t = tracks[id];
      if (t.nodeId === nodeId && t.channel === channel) return t;
    }
    return undefined;
  }
  let index = indexCache.get(tracks);
  if (!index) {
    index = new Map();
    for (const id in tracks) {
      const t = tracks[id];
      index.set(channelKey(t.nodeId, t.channel), t);
    }
    indexCache.set(tracks, index);
  }
  return index.get(channelKey(nodeId, channel));
}

export function tracksOfNode(doc: ProjectDoc, nodeId: string): Track[] {
  const out: Track[] = [];
  for (const id in doc.tracks) if (doc.tracks[id].nodeId === nodeId) out.push(doc.tracks[id]);
  return out;
}

export function isChannelAnimated(doc: ProjectDoc, nodeId: string, channel: ChannelId): boolean {
  const t = findTrack(doc, nodeId, channel);
  return !!t && t.keys.length > 0;
}

export function hasAnimation(doc: ProjectDoc, nodeId: string): boolean {
  for (const id in doc.tracks) {
    const t = doc.tracks[id];
    if (t.nodeId === nodeId && t.keys.length > 0) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Auswertung
// ---------------------------------------------------------------------------

export function sampleTrack(track: Track, time: number): ChannelValue | undefined {
  return sampleKeys(track.keys, time, CHANNEL_KIND[track.channel]);
}

/**
 * Wertet alle Spuren zum Zeitpunkt `time` aus. `pending` enthält noch nicht als
 * Keyframe gespeicherte Änderungen (Schlüssel: channelKey) und hat Vorrang.
 */
export function evaluateTracks(
  doc: ProjectDoc,
  time: number,
  pending?: Readonly<Record<string, ChannelValue>> | null,
): EvalState {
  const state: EvalState = new Map();
  for (const id in doc.tracks) {
    const track = doc.tracks[id];
    if (track.keys.length === 0 || !doc.nodes[track.nodeId]) continue;
    const value = sampleTrack(track, time);
    if (value === undefined) continue;
    let entry = state.get(track.nodeId);
    if (!entry) state.set(track.nodeId, (entry = {}));
    entry[track.channel] = value;
  }
  if (pending) {
    for (const key in pending) {
      const { nodeId, channel } = parseChannelKey(key);
      if (!doc.nodes[nodeId]) continue;
      let entry = state.get(nodeId);
      if (!entry) state.set(nodeId, (entry = {}));
      entry[channel] = pending[key];
    }
  }
  return state;
}

/** Wirksamer Wert eines Kanals: ungespeicherte Änderung, sonst Animation, sonst Grundwert. */
export function getEffectiveValue(
  doc: ProjectDoc,
  nodeId: string,
  channel: ChannelId,
  time: number,
  pending?: Readonly<Record<string, ChannelValue>> | null,
): ChannelValue | undefined {
  const node = doc.nodes[nodeId];
  if (!node) return undefined;
  const p = pending?.[channelKey(nodeId, channel)];
  if (p !== undefined) return p;
  const track = findTrack(doc, nodeId, channel);
  if (track && track.keys.length > 0) {
    const v = sampleTrack(track, time);
    if (v !== undefined) return v;
  }
  return getBaseValue(node, channel);
}

// ---------------------------------------------------------------------------
// Bearbeitung (arbeitet auf veränderbaren Dokumenten, z. B. Immer-Entwürfen)
// ---------------------------------------------------------------------------

function timeEps(fps: number): number {
  return 0.1 / Math.max(1, fps);
}

export function findKeyIndexAt(keys: readonly Keyframe[], time: number, fps: number): number {
  const eps = timeEps(fps);
  for (let i = 0; i < keys.length; i++) if (Math.abs(keys[i].time - time) < eps) return i;
  return -1;
}

export function ensureTrack(doc: ProjectDoc, nodeId: string, channel: ChannelId): Track {
  for (const id in doc.tracks) {
    const t = doc.tracks[id];
    if (t.nodeId === nodeId && t.channel === channel) return t;
  }
  const track: Track = { id: newId(ID_PREFIX.track), nodeId, channel, keys: [] };
  doc.tracks[track.id] = track;
  return doc.tracks[track.id];
}

function sortKeys(track: Track): void {
  track.keys.sort((a, b) => a.time - b.time);
}

export const DEFAULT_INTERPOLATION: Interpolation = 'smooth';

/** Setzt oder ersetzt den Keyframe eines Kanals zum Zeitpunkt `time`. Gibt die Key-ID zurück. */
export function upsertKey(
  doc: ProjectDoc,
  nodeId: string,
  channel: ChannelId,
  time: number,
  value: ChannelValue,
  interp?: Interpolation,
): string {
  const track = ensureTrack(doc, nodeId, channel);
  const fps = doc.timeline.fps;
  const i = findKeyIndexAt(track.keys, time, fps);
  const stored = cloneValue(value, CHANNEL_KIND[channel]);
  if (i >= 0) {
    track.keys[i].value = stored;
    if (interp) track.keys[i].interp = interp;
    return track.keys[i].id;
  }
  // Neuer Key übernimmt den Übergangstyp seines Vorgängers, damit eine Kurve einheitlich bleibt.
  let inherited: Interpolation = DEFAULT_INTERPOLATION;
  let inheritedEase: Ease | undefined;
  let best = -Infinity;
  for (const k of track.keys) {
    if (k.time <= time && k.time > best) {
      best = k.time;
      inherited = k.interp;
      inheritedEase = k.ease;
    }
  }
  const key: Keyframe = { id: newId(ID_PREFIX.key), time, value: stored, interp: interp ?? inherited };
  if (key.interp === 'bezier') key.ease = [...(!interp && inheritedEase ? inheritedEase : DEFAULT_EASE)];
  track.keys.push(key);
  sortKeys(track);
  return key.id;
}

export interface KeyLocation {
  track: Track;
  index: number;
  key: Keyframe;
}

export function locateKey(doc: ProjectDoc, keyId: string): KeyLocation | null {
  for (const id in doc.tracks) {
    const track = doc.tracks[id];
    const index = track.keys.findIndex((k) => k.id === keyId);
    if (index >= 0) return { track, index, key: track.keys[index] };
  }
  return null;
}

export function removeKeys(doc: ProjectDoc, keyIds: Iterable<string>): number {
  const ids = new Set(keyIds);
  let removed = 0;
  for (const id of Object.keys(doc.tracks)) {
    const track = doc.tracks[id];
    const before = track.keys.length;
    track.keys = track.keys.filter((k) => !ids.has(k.id));
    removed += before - track.keys.length;
    if (track.keys.length === 0) delete doc.tracks[id];
  }
  return removed;
}

/**
 * Verschiebt Keyframes um `delta` Sekunden. Trifft ein verschobener Key auf einen
 * nicht verschobenen Key desselben Kanals, ersetzt er diesen.
 */
export function moveKeys(doc: ProjectDoc, keyIds: Iterable<string>, delta: number, minTime = 0, maxTime = Infinity): void {
  const ids = new Set(keyIds);
  if (ids.size === 0 || delta === 0) return;
  const fps = doc.timeline.fps;
  const eps = timeEps(fps);
  for (const id in doc.tracks) {
    const track = doc.tracks[id];
    const moving = track.keys.filter((k) => ids.has(k.id));
    if (moving.length === 0) continue;
    for (const k of moving) k.time = Math.min(maxTime, Math.max(minTime, k.time + delta));
    track.keys = track.keys.filter(
      (k) => ids.has(k.id) || !moving.some((m) => Math.abs(m.time - k.time) < eps),
    );
    // Falls zwei verschobene Keys am Rand zusammenfallen, bleibt der spätere erhalten.
    sortKeys(track);
    const unique: Keyframe[] = [];
    for (const k of track.keys) {
      const prev = unique[unique.length - 1];
      if (prev && Math.abs(prev.time - k.time) < eps) unique[unique.length - 1] = k;
      else unique.push(k);
    }
    track.keys = unique;
  }
}

export function setKeyInterpolation(doc: ProjectDoc, keyIds: Iterable<string>, interp: Interpolation): void {
  const ids = new Set(keyIds);
  for (const id in doc.tracks) {
    for (const k of doc.tracks[id].keys) {
      if (!ids.has(k.id)) continue;
      if (interp === 'bezier') {
        // Beim Wechsel auf „Kurve“ bleibt der bisherige Verlauf erhalten, soweit er sich so darstellen lässt.
        if (k.interp !== 'bezier' || !k.ease) k.ease = [...(easeOfKey(k) ?? DEFAULT_EASE)];
      } else {
        delete k.ease;
      }
      k.interp = interp;
    }
  }
}

/** Formt den Übergang nach den genannten Keyframes als Bézierkurve (stellt sie auf „Kurve“ um). */
export function setKeyEase(doc: ProjectDoc, keyIds: Iterable<string>, ease: Ease): void {
  const ids = new Set(keyIds);
  const clamped = clampEase(ease);
  for (const id in doc.tracks) {
    for (const k of doc.tracks[id].keys) {
      if (!ids.has(k.id)) continue;
      k.interp = 'bezier';
      k.ease = [...clamped];
    }
  }
}

export interface CopiedKey {
  nodeId: string;
  channel: ChannelId;
  /** Zeit relativ zum frühesten kopierten Key. */
  offset: number;
  value: ChannelValue;
  interp: Interpolation;
  ease?: Ease;
}

export function copyKeys(doc: ProjectDoc, keyIds: Iterable<string>): CopiedKey[] {
  const ids = new Set(keyIds);
  const found: { track: Track; key: Keyframe }[] = [];
  for (const id in doc.tracks) for (const key of doc.tracks[id].keys) if (ids.has(key.id)) found.push({ track: doc.tracks[id], key });
  if (found.length === 0) return [];
  const start = Math.min(...found.map((f) => f.key.time));
  return found.map(({ track, key }) => ({
    nodeId: track.nodeId,
    channel: track.channel,
    offset: key.time - start,
    value: cloneValue(key.value, CHANNEL_KIND[track.channel]),
    interp: key.interp,
    ...(key.interp === 'bezier' && key.ease ? { ease: [...key.ease] as Ease } : {}),
  }));
}

/** Fügt kopierte Keys ab `time` ein. Gibt die IDs der neuen Keys zurück. */
export function pasteKeys(doc: ProjectDoc, copied: readonly CopiedKey[], time: number, targetNodeId?: string): string[] {
  const out: string[] = [];
  for (const c of copied) {
    const nodeId = targetNodeId ?? c.nodeId;
    const node = doc.nodes[nodeId];
    if (!node || !channelsForNode(node).includes(c.channel)) continue;
    const id = upsertKey(doc, nodeId, c.channel, time + c.offset, c.value, c.interp);
    if (c.interp === 'bezier' && c.ease) setKeyEase(doc, [id], c.ease);
    out.push(id);
  }
  return out;
}

export function removeTracksOfNodes(doc: ProjectDoc, nodeIds: Iterable<string>): void {
  const ids = new Set(nodeIds);
  for (const id of Object.keys(doc.tracks)) if (ids.has(doc.tracks[id].nodeId)) delete doc.tracks[id];
}

/** Alle Keyframe-Zeiten eines Knotens (für die Zusammenfassungszeile der Timeline). */
export function keyTimesOfNode(doc: ProjectDoc, nodeId: string): number[] {
  const times = new Set<number>();
  for (const id in doc.tracks) {
    const t = doc.tracks[id];
    if (t.nodeId === nodeId) for (const k of t.keys) times.add(k.time);
  }
  return [...times].sort((a, b) => a - b);
}

/** Späteste Keyframe-Zeit im gesamten Projekt. */
export function animationEndTime(doc: ProjectDoc): number {
  let end = 0;
  for (const id in doc.tracks) {
    const keys = doc.tracks[id].keys;
    if (keys.length) end = Math.max(end, keys[keys.length - 1].time);
  }
  return end;
}

/**
 * Schreibt ausgewertete Kanalwerte in eine Kopie des Dokuments. Nicht animierte Knoten
 * bleiben dieselben Objekte (struktureller Abgleich per Referenz bleibt möglich); das
 * Ausgangsdokument wird nie verändert.
 */
export function applyEvalState(doc: ProjectDoc, state: EvalState): ProjectDoc {
  if (state.size === 0) return doc;
  const nodes: Record<string, SceneNode> = { ...doc.nodes };
  for (const [id, values] of state) {
    const node = nodes[id];
    if (!node) continue;
    const copy = { ...node, transform: { ...node.transform } } as SceneNode;
    for (const channel of Object.keys(values) as ChannelId[]) {
      const value = values[channel];
      if (value !== undefined) setBaseValue(copy, channel, value);
    }
    nodes[id] = copy;
  }
  return { ...doc, nodes };
}

/** Dokument im Zustand des Zeitpunkts `time` (inklusive noch nicht gespeicherter Änderungen). */
export function evaluateDocument(
  doc: ProjectDoc,
  time: number,
  pending?: Readonly<Record<string, ChannelValue>> | null,
): ProjectDoc {
  return applyEvalState(doc, evaluateTracks(doc, time, pending));
}
