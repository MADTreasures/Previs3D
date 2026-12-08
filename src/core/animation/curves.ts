import type { ChannelId, ChannelValue, Quat, Track, Vec3 } from '../types';
import { eulerDegFromQuat, quatFromEulerDeg } from '../math';
import { CHANNEL_KIND, easedProgress, sampleKeys } from './interpolate';

/**
 * Kurvendarstellung der Keyframe-Spuren: Jede Spur zerfällt in Zahlenkurven (Komponenten), die der
 * Kurveneditor zeichnet. Die Kurven entstehen durch Abtasten derselben Auswertung, die auch
 * Vorschau und Export verwenden – was hier zu sehen ist, wird exakt so abgespielt.
 */

export interface CurveComponent {
  index: number;
  label: string;
  color: string;
  unit: string;
  /** Lässt sich der Wert eines Keyframes in dieser Kurve direkt ändern? */
  editable: boolean;
}

const AXIS_COLORS = ['#e2646b', '#7fd38b', '#6aa7f5'];
const SINGLE_COLOR = '#f0c35e';

/** Komponenten eines Kanals in der Reihenfolge ihrer Indizes. */
export function channelComponents(channel: ChannelId): CurveComponent[] {
  const axes = (unit: string): CurveComponent[] => ['X', 'Y', 'Z'].map((label, index) => ({ index, label, color: AXIS_COLORS[index], unit, editable: true }));
  switch (channel) {
    case 'position':
    case 'target':
      return axes('m');
    case 'rotation':
      return axes('°');
    case 'scale':
      return axes('×');
    case 'fov':
      return [{ index: 0, label: 'Winkel', color: SINGLE_COLOR, unit: '°', editable: true }];
    case 'intensity':
      return [{ index: 0, label: 'Stärke', color: SINGLE_COLOR, unit: '', editable: true }];
    case 'pose':
    case 'bones':
      // Posen sind keine einzelnen Zahlen: gezeigt wird der Verlauf von Keyframe zu Keyframe.
      return [{ index: 0, label: 'Verlauf', color: SINGLE_COLOR, unit: '', editable: false }];
  }
}

/** Zahlenwert einer Komponente; Drehungen als Euler-Winkel (XYZ) in Grad. */
export function componentOf(channel: ChannelId, value: ChannelValue, index: number): number {
  switch (CHANNEL_KIND[channel]) {
    case 'number':
      return value as number;
    case 'vec3':
      return (value as Vec3)[index];
    case 'quat':
      return eulerDegFromQuat(value as Quat)[index];
    default:
      return 0;
  }
}

/** Kopie des Werts mit geänderter Komponente; null, wenn der Kanal das nicht zulässt. */
export function withComponent(channel: ChannelId, value: ChannelValue, index: number, next: number): ChannelValue | null {
  if (!Number.isFinite(next)) return null;
  switch (CHANNEL_KIND[channel]) {
    case 'number':
      return next;
    case 'vec3': {
      const v = [...(value as Vec3)] as Vec3;
      v[index] = next;
      return v;
    }
    case 'quat': {
      const e = eulerDegFromQuat(value as Quat);
      e[index] = next;
      return quatFromEulerDeg(e[0], e[1], e[2]);
    }
    default:
      return null;
  }
}

/** Bringt einen Winkel durch Vielfache von 360° möglichst nahe an den Bezugswinkel. */
function nearAngle(angle: number, reference: number): number {
  return angle - Math.round((angle - reference) / 360) * 360;
}

/**
 * Verlauf einer Pose- oder Knochenspur: Index des letzten Keyframes plus Wertanteil des laufenden
 * Übergangs. Am n-ten Keyframe ist der Wert n; dazwischen zeigt die Kurve die Form des Übergangs.
 */
export function progressAt(track: Track, time: number): number {
  const keys = track.keys;
  if (keys.length === 0) return 0;
  if (time <= keys[0].time) return 0;
  const last = keys.length - 1;
  if (time >= keys[last].time) return last;
  let i = 0;
  while (i < last && keys[i + 1].time <= time) i++;
  const span = keys[i + 1].time - keys[i].time;
  if (span <= 1e-12) return i + 1;
  const u = (time - keys[i].time) / span;
  // „Fließend“ hat keinen eigenen Wertanteil je Abschnitt; gezeigt wird der gleichmäßige Fortschritt.
  return i + easedProgress(keys[i], u);
}

export interface CurveSamples {
  times: number[];
  /** values[c][i] = Wert der Komponente c zum Zeitpunkt times[i]. */
  values: number[][];
  /** Index in `times` je Keyframe der Spur. */
  keyIndex: number[];
}

/**
 * Tastet eine Spur im Zeitraum [0, duration] ab. Die Zeiten der Keyframes sind immer enthalten.
 * Euler-Winkel von Drehungen werden fortlaufend geführt (ohne Sprünge um 360°).
 */
export function sampleCurves(track: Track, duration: number, step: number): CurveSamples {
  const kind = CHANNEL_KIND[track.channel];
  const components = channelComponents(track.channel).length;
  const set = new Set<number>();
  const count = Math.max(1, Math.ceil(duration / Math.max(1e-6, step)));
  for (let i = 0; i <= count; i++) set.add(Math.min(duration, i * step));
  for (const k of track.keys) if (k.time >= 0 && k.time <= duration) set.add(k.time);
  const times = [...set].sort((a, b) => a - b);
  const values: number[][] = Array.from({ length: components }, () => new Array<number>(times.length));
  const progress = kind === 'pose' || kind === 'bones';
  for (let i = 0; i < times.length; i++) {
    if (progress) {
      values[0][i] = progressAt(track, times[i]);
      continue;
    }
    const v = sampleKeys(track.keys, times[i], kind);
    for (let c = 0; c < components; c++) {
      let x = v === undefined ? 0 : componentOf(track.channel, v, c);
      if (kind === 'quat' && i > 0) x = nearAngle(x, values[c][i - 1]);
      values[c][i] = x;
    }
  }
  const keyIndex = track.keys.map((k) => {
    // Zeiten stammen unverändert aus den Keyframes; die Suche trifft daher exakt.
    let lo = 0;
    let hi = times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < k.time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  });
  return { times, values, keyIndex };
}

/** „Runde“ Schrittweite für Achsenbeschriftungen: 1, 2 oder 5 mal eine Zehnerpotenz. */
export function niceStep(range: number, targetLines: number): number {
  const raw = Math.max(1e-9, range) / Math.max(1, targetLines);
  const power = 10 ** Math.floor(Math.log10(raw));
  const f = raw / power;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
}
