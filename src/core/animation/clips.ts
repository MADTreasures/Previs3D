import type { AssetNode, ClipLayer, ClipPlayback } from '../types';
import { ID_PREFIX, newId } from '../ids';
import { clipLocalTime } from '../timeline';

/** Höchstzahl der Clips über dem Grundclip. */
export const MAX_CLIP_LAYERS = 6;

export const clipWeight = (p: ClipPlayback): number => Math.min(1, Math.max(0, p.weight ?? 1));
export const clipFadeIn = (p: ClipPlayback): number => Math.max(0, p.fadeIn ?? 0);
export const clipFadeOut = (p: ClipPlayback): number => Math.max(0, p.fadeOut ?? 0);
export const clipDurationLimit = (p: ClipPlayback): number | null => (p.duration === null || p.duration === undefined ? null : Math.max(0, p.duration));

/** Vollständige Wiedergabeangaben mit Standardwerten. */
export function makePlayback(patch: Partial<ClipPlayback> = {}): ClipPlayback {
  return { clip: null, start: 0, speed: 1, loop: true, weight: 1, fadeIn: 0, fadeOut: 0, duration: null, ...patch };
}

export function makeClipLayer(patch: Partial<ClipPlayback> = {}): ClipLayer {
  return { id: newId(ID_PREFIX.clipLayer), ...makePlayback({ loop: false, fadeIn: 0.3, ...patch }) };
}

/**
 * Abschnitt einer Clip-Ebene auf der Timeline: Start und Ende in Sekunden.
 * Das Ende ist unendlich bei einer Schleife ohne festgelegte Dauer oder bei Tempo 0.
 */
export function clipSpan(playback: ClipPlayback, clipDuration: number): { start: number; end: number } {
  const speed = Math.max(0, playback.speed);
  const natural = playback.loop || !(speed > 0) ? Infinity : clipDuration / speed;
  const limit = clipDurationLimit(playback);
  return { start: playback.start, end: playback.start + (limit ?? natural) };
}

/**
 * Wirksames Gewicht einer Clip-Ebene zum Zeitpunkt `time` (0 … 1).
 *
 *  - Vor der Startzeit trägt eine Ebene nichts bei. Ausnahme: Der Grundclip ohne Einblendzeit
 *    steht – wie bisher – schon vorher auf seinem ersten Bild.
 *  - Während der Einblendzeit steigt das Gewicht linear an, vor dem Ende fällt es über die
 *    Ausblendzeit linear ab.
 *  - Nach dem Ende hält ein einmal abgespielter Clip sein letztes Bild. Hat die Ebene eine
 *    festgelegte Dauer oder eine Ausblendzeit, trägt sie danach nichts mehr bei.
 */
export function clipEnvelope(playback: ClipPlayback, clipDuration: number, time: number, isBase: boolean): number {
  const weight = clipWeight(playback);
  if (weight <= 0 || !(clipDuration > 0)) return 0;
  const fadeIn = clipFadeIn(playback);
  const fadeOut = clipFadeOut(playback);
  const { start, end } = clipSpan(playback, clipDuration);
  let w = 1;
  if (time < start) {
    if (!(isBase && fadeIn <= 0)) return 0;
  } else if (fadeIn > 0) {
    w = Math.min(w, (time - start) / fadeIn);
  }
  if (Number.isFinite(end)) {
    if (time >= end) {
      if (fadeOut > 0 || clipDurationLimit(playback) !== null) return 0;
    } else if (fadeOut > 0) {
      w = Math.min(w, (end - time) / fadeOut);
    }
  }
  return Math.min(1, Math.max(0, w)) * weight;
}

export interface ActiveClip {
  /** Name des Clips im Asset. */
  clip: string;
  /** Lokale Abspielzeit im Clip in Sekunden. */
  time: number;
  /** Wirksames Gewicht 0 … 1, mit dem diese Ebene die darunterliegenden überschreibt. */
  weight: number;
}

/** Alle Clip-Ebenen einer Instanz von unten nach oben: Grundclip, dann die weiteren Ebenen. */
export function clipStack(node: Pick<AssetNode, 'playback' | 'clipLayers'>): ClipPlayback[] {
  return [node.playback, ...(node.clipLayers ?? [])];
}

/**
 * Wertet den Clip-Stapel einer Instanz zum Zeitpunkt `time` aus: liefert von unten nach oben die
 * Ebenen, die gerade beitragen, mit lokaler Abspielzeit und wirksamem Gewicht.
 * `durationOf` liefert die Länge eines Clips in Sekunden (undefined = Clip unbekannt).
 */
export function resolveClips(node: Pick<AssetNode, 'playback' | 'clipLayers'>, durationOf: (clip: string) => number | undefined, time: number): ActiveClip[] {
  const out: ActiveClip[] = [];
  const stack = clipStack(node);
  for (let i = 0; i < stack.length; i++) {
    const layer = stack[i];
    if (!layer.clip) continue;
    const duration = durationOf(layer.clip);
    if (duration === undefined || !(duration > 0)) continue;
    const weight = clipEnvelope(layer, duration, time, i === 0);
    if (weight <= 0) continue;
    out.push({ clip: layer.clip, time: clipLocalTime(layer, duration, time), weight });
  }
  return out;
}

/** Trägt mindestens eine Ebene der Instanz einen Clip? */
export function hasAnyClip(node: Pick<AssetNode, 'playback' | 'clipLayers'>): boolean {
  return clipStack(node).some((l) => !!l.clip);
}
