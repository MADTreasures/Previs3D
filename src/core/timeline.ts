import type { ClipPlayback, ExportSettings, TimelineSettings } from './types';
import { clamp } from './math';

/**
 * Zeit- und Frame-Konventionen
 *
 *  - Frames sind ab 0 nummeriert. Frame i liegt exakt bei t = i / fps.
 *  - Eine Timeline der Dauer D umfasst round(D · fps) Frames, also die Frames
 *    0 … N − 1. Die Endzeit D selbst gehört nicht mehr dazu (halboffenes Intervall).
 *    Beispiel: 5 s bei 24 fps → 120 Frames (0 … 119), letzter Frame bei 4,9583 s.
 */

export const MIN_FPS = 1;
export const MAX_FPS = 120;
export const MIN_DURATION = 0.04;
export const MAX_DURATION = 600;

export function totalFrames(timeline: TimelineSettings): number {
  return Math.max(1, Math.round(timeline.duration * timeline.fps));
}

export function lastFrame(timeline: TimelineSettings): number {
  return totalFrames(timeline) - 1;
}

export function frameToTime(frame: number, fps: number): number {
  return frame / fps;
}

/** Nächstgelegener Frame zu einem Zeitpunkt. */
export function timeToFrame(time: number, fps: number): number {
  return Math.round(time * fps + 1e-9);
}

export function snapTimeToFrame(time: number, fps: number): number {
  return timeToFrame(time, fps) / fps;
}

export function clampFrame(frame: number, timeline: TimelineSettings): number {
  return clamp(Math.round(frame), 0, lastFrame(timeline));
}

export function clampTime(time: number, timeline: TimelineSettings): number {
  return clamp(time, 0, lastFrame(timeline) / timeline.fps);
}

/** Zwei Zeitpunkte gelten als gleich, wenn sie weniger als einen Zehntel-Frame auseinanderliegen. */
export function sameTime(a: number, b: number, fps: number): boolean {
  return Math.abs(a - b) < 0.1 / fps;
}

/**
 * Lokale Abspielzeit eines importierten Clips zum Timeline-Zeitpunkt `time`.
 *
 *  - Vor der Startzeit steht der Clip auf seinem ersten Bild.
 *  - Ohne Loop bleibt er nach seinem Ende auf dem letzten Bild stehen.
 *  - Mit Loop beginnt er nach jeder vollen Clip-Dauer von vorn.
 */
export function clipLocalTime(playback: ClipPlayback, clipDuration: number, time: number): number {
  if (!(clipDuration > 0)) return 0;
  const speed = Math.max(0, playback.speed);
  const local = (time - playback.start) * speed;
  if (local <= 0) return 0;
  if (playback.loop) {
    const wrapped = local % clipDuration;
    // Rundungsfehler an der Nahtstelle abfangen.
    return wrapped >= clipDuration - 1e-9 ? 0 : wrapped;
  }
  return Math.min(local, clipDuration);
}

export interface ExportFrameRange {
  /** Timeline-Frames in Exportreihenfolge. */
  frames: number[];
  first: number;
  last: number;
}

export function resolveExportFrames(
  timeline: TimelineSettings,
  range: ExportSettings['range'],
  currentFrame: number,
): ExportFrameRange {
  const max = lastFrame(timeline);
  let first = 0;
  let last = max;
  if (range.mode === 'current') {
    first = last = clamp(Math.round(currentFrame), 0, max);
  } else if (range.mode === 'custom') {
    first = clamp(Math.round(range.startFrame), 0, max);
    last = clamp(Math.round(range.endFrame), first, max);
  }
  const frames: number[] = [];
  for (let f = first; f <= last; f++) frames.push(f);
  return { frames, first, last };
}

/** Sortierbarer Dateiname eines Frames, z. B. "frame_000042". */
export function frameFileName(frame: number): string {
  return `frame_${String(Math.max(0, Math.round(frame))).padStart(6, '0')}`;
}

export function formatTimecode(time: number, fps: number): string {
  const frame = timeToFrame(time, fps);
  const seconds = Math.floor(frame / fps);
  const rest = frame - seconds * fps;
  const mm = Math.floor(seconds / 60);
  const ss = seconds % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(Math.round(rest)).padStart(2, '0')}`;
}
