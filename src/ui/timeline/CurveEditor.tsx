import { useMemo, useRef, useState } from 'react';
import type { ChannelId, Ease, ProjectDoc, Track } from '../../core/types';
import { orderedNodeIds } from '../../core/document';
import { locateKey } from '../../core/animation/tracks';
import { EASE_Y_MAX, EASE_Y_MIN, easeOfKey } from '../../core/animation/interpolate';
import { channelComponents, niceStep, sampleCurves, withComponent, type CurveComponent, type CurveSamples } from '../../core/animation/curves';
import { frameToTime, lastFrame, timeToFrame } from '../../core/timeline';
import { beginTransaction, dragCurveKey, endTransaction, select, selectKeys, setFrame, setKeysEase, setPlaying, useStore } from '../../state/store';

export interface CurveScale {
  pxPerFrame: number;
  fps: number;
  frames: number;
  width: number;
}

export const CURVE_PAD = 14;
const TOP = 12;
const BOTTOM = 14;

export interface CurveTrack {
  track: Track;
  nodeId: string;
  nodeName: string;
  channel: ChannelId;
  components: CurveComponent[];
}

export const curveId = (trackId: string, component: number): string => `${trackId}:${component}`;

/** Spuren, deren Kurven gezeigt werden: die der gewählten Objekte – ohne Auswahl alle animierten. */
export function buildCurveTracks(doc: ProjectDoc, selection: readonly string[]): CurveTrack[] {
  const chosen = new Set(selection);
  const out: CurveTrack[] = [];
  const order = ['position', 'rotation', 'scale', 'pose', 'bones', 'target', 'fov', 'intensity'];
  for (const nodeId of orderedNodeIds(doc)) {
    if (chosen.size > 0 && !chosen.has(nodeId)) continue;
    const node = doc.nodes[nodeId];
    const tracks: Track[] = [];
    for (const id in doc.tracks) if (doc.tracks[id].nodeId === nodeId && doc.tracks[id].keys.length > 0) tracks.push(doc.tracks[id]);
    tracks.sort((a, b) => order.indexOf(a.channel) - order.indexOf(b.channel));
    for (const track of tracks) out.push({ track, nodeId, nodeName: node.name, channel: track.channel, components: channelComponents(track.channel) });
  }
  return out;
}

interface Drawn {
  id: string;
  entry: CurveTrack;
  component: CurveComponent;
  samples: CurveSamples;
  values: number[];
}

/**
 * Laufendes Ziehen. Ausgangspunkt und Maßstab werden beim Drücken festgehalten und in
 * Fensterkoordinaten gerechnet: So bleibt die Bewegung auch dann maßstabsgetreu, wenn sich die
 * Zeichenfläche währenddessen verschiebt oder ihre Höhe ändert.
 */
interface DragBase {
  keyId: string;
  /** Zeigerposition beim Drücken (Fensterkoordinaten). */
  startX: number;
  startY: number;
  /** Maßstab beim Drücken: Pixel je Werteinheit und je Frame. */
  pxPerUnit: number;
  pxPerFrame: number;
  moved: boolean;
}

type Drag =
  | (DragBase & {
      kind: 'key';
      curve: Drawn;
      startValue: number;
      minDelta: number;
      maxDelta: number;
      frame: number;
    })
  | (DragBase & {
      kind: 'handle';
      which: 1 | 2;
      t1: number;
      t2: number;
      v1: number;
      v2: number;
      /** Verlauf beim Drücken; der gezogene Anfasser bewegt sich relativ dazu. */
      ease: Ease;
    });

interface Range {
  min: number;
  max: number;
}

function fitRange(curves: readonly Drawn[]): Range {
  let min = Infinity;
  let max = -Infinity;
  for (const c of curves) {
    for (const v of c.values) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: -1, max: 1 };
  const span = max - min;
  const pad = span > 1e-9 ? span * 0.12 : Math.max(0.5, Math.abs(max) * 0.25);
  return { min: min - pad, max: max + pad };
}

const formatValue = (v: number, step: number): string => {
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  return v.toFixed(digits).replace('.', ',').replace(/^-0(,0+)?$/, '0');
};

/**
 * Kurvenansicht der Timeline: Wertverläufe der Keyframe-Spuren. Keyframes lassen sich in Zeit und
 * Wert ziehen; am gewählten Keyframe formen zwei Anfasser den Übergang zum nächsten.
 */
export function CurveEditor({ tracks, hidden, scale, height }: { tracks: CurveTrack[]; hidden: ReadonlySet<string>; scale: CurveScale; height: number }) {
  const duration = useStore((s) => s.doc.timeline.duration);
  const selectedKeyList = useStore((s) => s.selectedKeys);
  const selectedKeys = useMemo(() => new Set(selectedKeyList), [selectedKeyList]);
  const drag = useRef<Drag | null>(null);
  const frozen = useRef<Range | null>(null);
  const [, setTick] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);

  const end = frameToTime(scale.frames - 1, scale.fps);
  const curves: Drawn[] = useMemo(() => {
    const sub = scale.pxPerFrame > 24 ? 4 : scale.pxPerFrame > 8 ? 2 : 1;
    const step = Math.max(1 / (scale.fps * sub), Math.max(duration, end) / 4000);
    const out: Drawn[] = [];
    for (const entry of tracks) {
      const visible = entry.components.filter((c) => !hidden.has(curveId(entry.track.id, c.index)));
      if (visible.length === 0) continue;
      const samples = sampleCurves(entry.track, end, step);
      for (const component of visible) out.push({ id: curveId(entry.track.id, component.index), entry, component, samples, values: samples.values[component.index] });
    }
    return out;
  }, [tracks, hidden, scale.pxPerFrame, scale.fps, duration, end]);

  const fit = useMemo(() => fitRange(curves), [curves]);
  const range = frozen.current ?? fit;
  const inner = Math.max(40, height - TOP - BOTTOM);
  const pxPerUnit = inner / (range.max - range.min);
  const xOf = (time: number) => CURVE_PAD + time * scale.fps * scale.pxPerFrame;
  const yOf = (value: number) => TOP + (range.max - value) * pxPerUnit;
  const timeAt = (x: number) => (x - CURVE_PAD) / (scale.fps * scale.pxPerFrame);

  const gridStep = niceStep(range.max - range.min, Math.max(2, Math.floor(inner / 34)));
  const gridLines: number[] = [];
  for (let v = Math.ceil(range.min / gridStep) * gridStep; v <= range.max + 1e-9; v += gridStep) gridLines.push(Math.abs(v) < gridStep * 1e-6 ? 0 : v);

  const local = (e: { clientX: number; clientY: number }) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  // --- Anfasser des gewählten Keyframes ------------------------------------------------------
  const handles = useMemo(() => {
    if (selectedKeyList.length !== 1) return [];
    const keyId = selectedKeyList[0];
    const out: { curve: Drawn; keyId: string; t1: number; t2: number; v1: number; v2: number; ease: Ease }[] = [];
    for (const curve of curves) {
      const keys = curve.entry.track.keys;
      const i = keys.findIndex((k) => k.id === keyId);
      if (i < 0 || i + 1 >= keys.length) continue;
      const ease = easeOfKey(keys[i]);
      if (!ease) continue;
      const v1 = curve.values[curve.samples.keyIndex[i]];
      const v2 = curve.values[curve.samples.keyIndex[i + 1]];
      if (Math.abs(v2 - v1) < 1e-6) continue;
      out.push({ curve, keyId, t1: keys[i].time, t2: keys[i + 1].time, v1, v2, ease });
    }
    return out;
  }, [curves, selectedKeyList]);

  // --- Zeigerereignisse -------------------------------------------------------------------------
  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const target = e.target as SVGElement;
    const role = target.dataset.role;
    const state = useStore.getState();
    if (role === 'key') {
      const keyId = target.dataset.keyId!;
      const curve = curves.find((c) => c.id === target.dataset.curve);
      const loc = locateKey(state.doc, keyId);
      if (!curve || !loc) return;
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      const already = state.selectedKeys.includes(keyId);
      if (additive) selectKeys([keyId], already ? 'toggle' : 'add');
      else if (!already) selectKeys([keyId], 'replace');
      if (!state.selection.includes(loc.track.nodeId)) select([loc.track.nodeId]);
      if (additive) return;
      const current = useStore.getState();
      const times = current.selectedKeys.map((id) => locateKey(current.doc, id)?.key.time).filter((t): t is number => t !== undefined);
      const max = frameToTime(lastFrame(current.doc.timeline), current.doc.timeline.fps);
      drag.current = {
        kind: 'key',
        keyId,
        curve,
        startX: e.clientX,
        startY: e.clientY,
        pxPerUnit,
        pxPerFrame: scale.pxPerFrame,
        startValue: curve.values[curve.samples.keyIndex[loc.index]],
        minDelta: -Math.min(...times),
        maxDelta: max - Math.max(...times),
        moved: false,
        frame: timeToFrame(loc.key.time, current.doc.timeline.fps),
      };
      frozen.current = range;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.stopPropagation();
      return;
    }
    if (role === 'handle') {
      const h = handles.find((x) => x.curve.id === target.dataset.curve);
      if (!h) return;
      drag.current = {
        kind: 'handle',
        keyId: h.keyId,
        which: target.dataset.handle === '2' ? 2 : 1,
        startX: e.clientX,
        startY: e.clientY,
        pxPerUnit,
        pxPerFrame: scale.pxPerFrame,
        t1: h.t1,
        t2: h.t2,
        v1: h.v1,
        v2: h.v2,
        ease: h.ease,
        moved: false,
      };
      frozen.current = range;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.stopPropagation();
      return;
    }
    // Leere Fläche: Auswahl aufheben und den Zeitpunkt setzen
    selectKeys([]);
    setPlaying(false);
    setFrame(Math.round(timeAt(local(e).x) * scale.fps));
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) setFrame(Math.round(timeAt(local(e).x) * scale.fps));
      return;
    }
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    const fps = scale.fps;
    if (d.kind === 'key') {
      if (!d.moved) {
        d.moved = true;
        beginTransaction('Keyframe bearbeiten');
      }
      // Umschalt hält die Bewegung auf der Achse, in die stärker gezogen wird.
      const lockTime = e.shiftKey && Math.abs(dy) > Math.abs(dx);
      const lockValue = e.shiftKey && !lockTime;
      const delta = lockTime ? 0 : Math.min(d.maxDelta, Math.max(d.minDelta, Math.round(dx / d.pxPerFrame) / fps));
      let value;
      if (d.curve.component.editable && !lockValue) {
        const before = useStore.getState().transaction?.before;
        const loc = before ? locateKey(before, d.keyId) : null;
        if (loc) value = withComponent(d.curve.entry.channel, loc.key.value, d.curve.component.index, d.startValue - dy / d.pxPerUnit) ?? undefined;
      }
      dragCurveKey(d.keyId, delta, value);
      return;
    }
    if (!d.moved) {
      d.moved = true;
      beginTransaction('Übergang formen');
    }
    // Der Anfasser folgt dem Zeiger relativ zu seiner Lage beim Drücken (kein Sprung beim Greifen).
    const first = d.which === 1;
    const spanPx = (d.t2 - d.t1) * fps * d.pxPerFrame;
    const ex = Math.min(1, Math.max(0, (first ? d.ease[0] : d.ease[2]) + dx / spanPx));
    const ey = Math.min(EASE_Y_MAX, Math.max(EASE_Y_MIN, (first ? d.ease[1] : d.ease[3]) - dy / d.pxPerUnit / (d.v2 - d.v1)));
    setKeysEase([d.keyId], first ? [ex, ey, d.ease[2], d.ease[3]] : [d.ease[0], d.ease[1], ex, ey]);
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (!d) return;
    if (d.moved) endTransaction();
    else if (d.kind === 'key' && e.type === 'pointerup') setFrame(d.frame);
    frozen.current = null;
    setTick((n) => n + 1);
  };

  const seconds: number[] = [];
  for (let s = 0; s <= end + 1e-9; s += 1) seconds.push(s);

  return (
    <div className="curve-editor" style={{ height }} data-testid="curve-editor">
      <div className="curve-axis" aria-hidden>
        {gridLines.map((v) => (
          <span key={v} style={{ top: yOf(v) }}>
            {formatValue(v, gridStep)}
          </span>
        ))}
      </div>
      <svg ref={svgRef} width={scale.width} height={height} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} data-testid="curve-svg" data-min={range.min} data-max={range.max}>
        {seconds.map((s) => (
          <line key={`s${s}`} className="curve-grid-time" x1={xOf(s)} x2={xOf(s)} y1={0} y2={height} />
        ))}
        {gridLines.map((v) => (
          <line key={`v${v}`} className={v === 0 ? 'curve-grid is-zero' : 'curve-grid'} x1={0} x2={scale.width} y1={yOf(v)} y2={yOf(v)} />
        ))}
        {curves.map((c) => {
          let d = '';
          for (let i = 0; i < c.samples.times.length; i++) d += `${i === 0 ? 'M' : 'L'}${xOf(c.samples.times[i]).toFixed(2)} ${yOf(c.values[i]).toFixed(2)}`;
          return <path key={c.id} className="curve-path" d={d} stroke={c.component.color} data-testid="curve-path" data-curve={c.id} />;
        })}
        {handles.map((h) => {
          const x1 = xOf(h.t1);
          const y1 = yOf(h.v1);
          const x2 = xOf(h.t2);
          const y2 = yOf(h.v2);
          const ax = xOf(h.t1 + h.ease[0] * (h.t2 - h.t1));
          const ay = yOf(h.v1 + h.ease[1] * (h.v2 - h.v1));
          const bx = xOf(h.t1 + h.ease[2] * (h.t2 - h.t1));
          const by = yOf(h.v1 + h.ease[3] * (h.v2 - h.v1));
          return (
            <g key={`h${h.curve.id}`}>
              <line className="curve-handle-line" x1={x1} y1={y1} x2={ax} y2={ay} />
              <line className="curve-handle-line" x1={x2} y1={y2} x2={bx} y2={by} />
              <circle className="curve-handle" cx={ax} cy={ay} r={5} data-role="handle" data-handle="1" data-curve={h.curve.id} data-testid="curve-handle" />
              <circle className="curve-handle" cx={bx} cy={by} r={5} data-role="handle" data-handle="2" data-curve={h.curve.id} data-testid="curve-handle" />
            </g>
          );
        })}
        {curves.map((c) =>
          c.entry.track.keys.map((k, i) => {
            const x = xOf(k.time);
            const y = yOf(c.values[c.samples.keyIndex[i]]);
            return (
              <rect
                key={`${c.id}:${k.id}`}
                className={selectedKeys.has(k.id) ? 'curve-key is-selected' : 'curve-key'}
                x={x - 4.5}
                y={y - 4.5}
                width={9}
                height={9}
                transform={`rotate(45 ${x} ${y})`}
                fill={c.component.color}
                data-role="key"
                data-key-id={k.id}
                data-curve={c.id}
                data-frame={timeToFrame(k.time, scale.fps)}
                data-value={c.values[c.samples.keyIndex[i]]}
                data-testid="curve-key"
              >
                <title>{`${c.entry.nodeName} · ${c.component.label} · Frame ${timeToFrame(k.time, scale.fps)}`}</title>
              </rect>
            );
          }),
        )}
      </svg>
    </div>
  );
}
