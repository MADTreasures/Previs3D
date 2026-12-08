import type { AspectPreset } from './types';

/**
 * Ausgabegröße der exportierten Bilder: Vorgaben je Seitenverhältnis und die Regeln, nach denen
 * eine Größe gewählt und begrenzt wird. Gemeinsame Quelle für Oberfläche und KI-Anbindung.
 */

export type FixedAspect = Exclude<AspectPreset, 'custom'>;

export const RESOLUTION_PRESETS: Record<FixedAspect, [number, number][]> = {
  '16:9': [
    [832, 480],
    [1024, 576],
    [1280, 720],
    [1920, 1080],
    [3840, 2160],
  ],
  '9:16': [
    [480, 832],
    [576, 1024],
    [720, 1280],
    [1080, 1920],
  ],
  '1:1': [
    [512, 512],
    [768, 768],
    [1024, 1024],
    [1536, 1536],
  ],
};

export const ASPECT_RATIO: Record<FixedAspect, number> = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 };

export const MIN_OUTPUT_SIDE = 16;
export const MAX_OUTPUT_SIDE = 8192;

/** Gerade Pixelzahl, mindestens die kleinste zulässige Seite. */
export const evenSide = (v: number): number => Math.max(MIN_OUTPUT_SIDE, Math.round(v / 2) * 2);

export function clampOutputSide(v: number): number {
  return Math.min(MAX_OUTPUT_SIDE, Math.max(MIN_OUTPUT_SIDE, Math.round(v)));
}

/** Vorgabe eines Seitenverhältnisses, deren kurze Seite der bisherigen Größe am nächsten kommt. */
export function nearestResolutionPreset(aspect: FixedAspect, width: number, height: number): [number, number] {
  const short = Math.min(width, height);
  return RESOLUTION_PRESETS[aspect].reduce((a, b) => (Math.abs(Math.min(b[0], b[1]) - short) < Math.abs(Math.min(a[0], a[1]) - short) ? b : a));
}

/** Größe im Seitenverhältnis `aspect`, wenn nur eine Seite vorgegeben ist. */
export function sizeForAspect(aspect: FixedAspect, side: { width?: number; height?: number }): [number, number] {
  if (side.width !== undefined) return [evenSide(side.width), evenSide(side.width / ASPECT_RATIO[aspect])];
  if (side.height !== undefined) return [evenSide(side.height * ASPECT_RATIO[aspect]), evenSide(side.height)];
  return RESOLUTION_PRESETS[aspect][0];
}
