import { type AnimationClip, type Interpolant, type KeyframeTrack, type Object3D, PropertyBinding } from 'three';
import type { ActiveClip } from '../core/animation/clips';

/**
 * Wertet einen Stapel von Animationsclips für einen exakten Zeitpunkt aus und mischt sie.
 *
 * Anders als der AnimationMixer von three.js wird nichts fortlaufend abgespielt und nichts über
 * mehrere Aufrufe hinweg aufsummiert: Das Ergebnis hängt allein von den übergebenen Ebenen ab
 * (Clip, lokale Zeit, Gewicht). Die Ebenen bilden einen Stapel von unten nach oben; jede Ebene
 * überschreibt mit ihrem Gewicht die bisherige Mischung – je Eigenschaft und nur für die
 * Eigenschaften, die ihr Clip bewegt. Wo keine Ebene wirkt, gilt die Ruhepose.
 */

/** Zur Laufzeit vorhandene, in den Typdefinitionen von three.js aber nicht beschriebene Methoden. */
type Binding = PropertyBinding & { getValue(target: number[], offset: number): void; setValue(source: ArrayLike<number>, offset: number): void };
type EvaluableTrack = KeyframeTrack & { createInterpolant(result?: unknown): Interpolant };

interface Property {
  binding: Binding;
  size: number;
  kind: 'quaternion' | 'discrete' | 'linear';
  /** Wert in der Ruhepose (beim Anlegen gelesen). */
  rest: number[];
  /** Mischung des laufenden Aufrufs. */
  value: number[];
}

interface BoundTrack {
  property: Property;
  interpolant: Interpolant;
}

function blendQuaternion(acc: number[], value: ArrayLike<number>, w: number): void {
  let bx = value[0];
  let by = value[1];
  let bz = value[2];
  let bw = value[3];
  let cos = acc[0] * bx + acc[1] * by + acc[2] * bz + acc[3] * bw;
  if (cos < 0) {
    cos = -cos;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let sa = 1 - w;
  let sb = w;
  if (cos < 0.999999) {
    const theta = Math.acos(cos);
    const sin = Math.sin(theta);
    sa = Math.sin((1 - w) * theta) / sin;
    sb = Math.sin(w * theta) / sin;
  }
  const x = acc[0] * sa + bx * sb;
  const y = acc[1] * sa + by * sb;
  const z = acc[2] * sa + bz * sb;
  const q = acc[3] * sa + bw * sb;
  const l = Math.hypot(x, y, z, q) || 1;
  acc[0] = x / l;
  acc[1] = y / l;
  acc[2] = z / l;
  acc[3] = q / l;
}

export class ClipMixer {
  private readonly properties = new Map<string, Property>();
  private readonly clips = new Map<string, BoundTrack[]>();
  /** Spuren, deren Ziel in der Instanz nicht gefunden wurde (nur zur Diagnose). */
  readonly unbound: string[] = [];
  private lastKey = '';

  constructor(root: Object3D, clips: readonly AnimationClip[]) {
    for (const clip of clips) {
      if (this.clips.has(clip.name)) continue;
      const tracks: BoundTrack[] = [];
      for (const track of clip.tracks) {
        const property = this.bind(root, track);
        if (!property) continue;
        tracks.push({ property, interpolant: (track as EvaluableTrack).createInterpolant() });
      }
      this.clips.set(clip.name, tracks);
    }
  }

  private bind(root: Object3D, track: KeyframeTrack): Property | null {
    const known = this.properties.get(track.name);
    if (known) return known.size === track.getValueSize() ? known : null;
    let parsed: { nodeName: string };
    try {
      parsed = PropertyBinding.parseTrackName(track.name);
    } catch {
      this.unbound.push(track.name);
      return null;
    }
    // Ohne passendes Zielobjekt (z. B. entfernte Lichter und Kameras) entfällt die Spur stillschweigend.
    if (!PropertyBinding.findNode(root, parsed.nodeName)) {
      this.unbound.push(track.name);
      return null;
    }
    const binding = new PropertyBinding(root, track.name) as Binding;
    const size = track.getValueSize();
    const rest = new Array<number>(size).fill(0);
    try {
      binding.getValue(rest, 0);
    } catch {
      this.unbound.push(track.name);
      return null;
    }
    if (rest.some((v) => typeof v !== 'number' || Number.isNaN(v))) {
      this.unbound.push(track.name);
      return null;
    }
    const type = track.ValueTypeName;
    const property: Property = { binding, size, kind: type === 'quaternion' ? 'quaternion' : type === 'bool' || type === 'string' ? 'discrete' : 'linear', rest, value: rest.slice() };
    this.properties.set(track.name, property);
    return property;
  }

  /** Clipnamen, die dieser Mischer kennt. */
  has(clip: string): boolean {
    return this.clips.has(clip);
  }

  /**
   * Setzt alle animierten Eigenschaften auf die Mischung der Ebenen (von unten nach oben).
   * Ohne Ebenen steht die Instanz in ihrer Ruhepose.
   */
  apply(layers: readonly ActiveClip[]): void {
    let key = '';
    for (const l of layers) key += `${l.clip}@${l.time}*${l.weight};`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    for (const p of this.properties.values()) for (let i = 0; i < p.size; i++) p.value[i] = p.rest[i];
    for (const layer of layers) {
      const tracks = this.clips.get(layer.clip);
      if (!tracks) continue;
      const w = Math.min(1, Math.max(0, layer.weight));
      if (w <= 0) continue;
      for (const { property, interpolant } of tracks) {
        const result = interpolant.evaluate(layer.time) as ArrayLike<number>;
        const acc = property.value;
        if (w >= 1 || property.kind === 'discrete') {
          if (w >= 0.5 || property.kind !== 'discrete') for (let i = 0; i < property.size; i++) acc[i] = result[i];
        } else if (property.kind === 'quaternion') {
          blendQuaternion(acc, result, w);
        } else {
          for (let i = 0; i < property.size; i++) acc[i] += (result[i] - acc[i]) * w;
        }
      }
    }
    for (const p of this.properties.values()) p.binding.setValue(p.value, 0);
  }

  /** Erzwingt beim nächsten Aufruf von `apply` ein erneutes Schreiben aller Werte. */
  invalidate(): void {
    this.lastKey = '';
  }
}
