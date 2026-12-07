import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Diamond,
  PanelBottomClose,
  PanelBottomOpen,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ChannelId, Interpolation, ProjectDoc, Track } from '../../core/types';
import { orderedNodeIds } from '../../core/document';
import { locateKey } from '../../core/animation/tracks';
import { MAX_DURATION, MAX_FPS, MIN_DURATION, MIN_FPS, formatTimecode, frameToTime, lastFrame, timeToFrame, totalFrames } from '../../core/timeline';
import {
  addKeyframes,
  beginTransaction,
  copySelectedKeys,
  currentFrame,
  deleteSelectedKeys,
  dragSelectedKeys,
  endTransaction,
  pasteKeysAtTime,
  select,
  selectKeys,
  setAutoKey,
  setFrame,
  setPanels,
  setPlaying,
  setSelectedKeysInterpolation,
  setTimelineSettings,
  stepFrame,
  useStore,
} from '../../state/store';
import { IconButton, NumberField, Select, cx } from '../components/controls';

export const CHANNEL_LABELS: Record<ChannelId, string> = {
  position: 'Position',
  rotation: 'Drehung',
  scale: 'Skalierung',
  pose: 'Pose',
  fov: 'Sichtfeld',
  target: 'Zielpunkt',
  intensity: 'Lichtstärke',
};

const CHANNEL_ORDER: ChannelId[] = ['position', 'rotation', 'scale', 'pose', 'target', 'fov', 'intensity'];

const INTERP_LABELS: Record<Interpolation, string> = {
  linear: 'Linear (gleichmäßig)',
  smooth: 'Weich (anfahren/abbremsen)',
  spline: 'Fließend (ohne Halt)',
  step: 'Halten (Sprung)',
};

const PAD = 14;
const ROW_HEIGHT = 22;
const FPS_CHOICES = [12, 15, 16, 24, 25, 30, 48, 50, 60];

interface RowModel {
  key: string;
  kind: 'node' | 'channel';
  nodeId: string;
  label: string;
  track?: Track;
  /** Für Knotenzeilen: Zeiten aller Keyframes des Knotens (zusammengefasst). */
  summary?: { time: number; keyIds: string[] }[];
  clip?: { start: number; length: number; loop: boolean } | null;
}

function buildRows(doc: ProjectDoc, selection: readonly string[], collapsed: ReadonlySet<string>): RowModel[] {
  const byNode = new Map<string, Track[]>();
  for (const id in doc.tracks) {
    const track = doc.tracks[id];
    if (track.keys.length === 0 || !doc.nodes[track.nodeId]) continue;
    const list = byNode.get(track.nodeId);
    if (list) list.push(track);
    else byNode.set(track.nodeId, [track]);
  }
  const rows: RowModel[] = [];
  const eps = 0.1 / Math.max(1, doc.timeline.fps);
  for (const nodeId of orderedNodeIds(doc)) {
    const node = doc.nodes[nodeId];
    const tracks = byNode.get(nodeId) ?? [];
    const clipActive = node.type === 'asset' && !!node.playback.clip;
    if (tracks.length === 0 && !selection.includes(nodeId) && !clipActive) continue;
    tracks.sort((a, b) => CHANNEL_ORDER.indexOf(a.channel) - CHANNEL_ORDER.indexOf(b.channel));
    const summary: { time: number; keyIds: string[] }[] = [];
    for (const track of tracks) {
      for (const k of track.keys) {
        const hit = summary.find((s) => Math.abs(s.time - k.time) < eps);
        if (hit) hit.keyIds.push(k.id);
        else summary.push({ time: k.time, keyIds: [k.id] });
      }
    }
    let clip: RowModel['clip'] = null;
    if (node.type === 'asset' && node.playback.clip) {
      const info = doc.assets[node.assetId]?.clips.find((c) => c.name === node.playback.clip);
      if (info && node.playback.speed > 0) clip = { start: node.playback.start, length: info.duration / node.playback.speed, loop: node.playback.loop };
    }
    rows.push({ key: nodeId, kind: 'node', nodeId, label: node.name, summary, clip });
    if (!collapsed.has(nodeId)) {
      for (const track of tracks) rows.push({ key: track.id, kind: 'channel', nodeId, label: CHANNEL_LABELS[track.channel], track });
    }
  }
  return rows;
}

interface Scale {
  pxPerFrame: number;
  fps: number;
  frames: number;
  width: number;
}

const xOfTime = (time: number, scale: Scale) => PAD + time * scale.fps * scale.pxPerFrame;

function frameAtX(x: number, scale: Scale): number {
  return Math.max(0, Math.min(scale.frames - 1, Math.round((x - PAD) / scale.pxPerFrame)));
}

// ---------------------------------------------------------------------------
// Lineal
// ---------------------------------------------------------------------------

const Ruler = memo(function Ruler({ scale }: { scale: Scale }) {
  const { pxPerFrame, fps, frames } = scale;
  // Beschriftungsabstand so wählen, dass die Zahlen nicht aneinanderstoßen.
  const candidates = [1, 2, 5, 10, fps, fps * 2, fps * 5, fps * 10, fps * 30, fps * 60];
  const labelStep = candidates.find((c) => c * pxPerFrame >= 56) ?? candidates[candidates.length - 1];
  const tickStep = pxPerFrame >= 7 ? 1 : pxPerFrame * 5 >= 7 ? 5 : labelStep;
  const ticks: React.ReactNode[] = [];
  for (let f = 0; f < frames; f += tickStep) {
    const major = f % fps === 0;
    ticks.push(<div key={`t${f}`} className={cx('ruler-tick', major && 'major')} style={{ left: PAD + f * pxPerFrame }} />);
  }
  for (let f = 0; f < frames; f += labelStep) {
    ticks.push(
      <div key={`l${f}`} className="ruler-label" style={{ left: PAD + f * pxPerFrame }}>
        {f}
        {f % fps === 0 && f > 0 ? ` · ${f / fps}s` : ''}
      </div>,
    );
  }
  return <>{ticks}</>;
});

// ---------------------------------------------------------------------------
// Spuren
// ---------------------------------------------------------------------------

interface DragState {
  startX: number;
  moved: boolean;
  minDelta: number;
  maxDelta: number;
  lastFrames: number;
}

const TrackRows = memo(function TrackRows({
  rows,
  scale,
  selectedKeys,
  onKeyPointerDown,
}: {
  rows: RowModel[];
  scale: Scale;
  selectedKeys: ReadonlySet<string>;
  onKeyPointerDown: (e: React.PointerEvent, keyIds: string[]) => void;
}) {
  return (
    <>
      {rows.map((row) => (
        <div key={row.key} className={cx('track-row', row.kind === 'node' && 'is-node')} data-row={row.key}>
          {row.clip && (
            <div
              className="clip-bar"
              title={row.clip.loop ? 'Animationsclip (Schleife)' : 'Animationsclip'}
              style={{
                left: Math.max(PAD, xOfTime(row.clip.start, scale)),
                width: Math.max(
                  2,
                  (row.clip.loop ? scale.width - PAD - Math.max(PAD, xOfTime(row.clip.start, scale)) : row.clip.length * scale.fps * scale.pxPerFrame) -
                    Math.max(0, PAD - xOfTime(row.clip.start, scale)),
                ),
              }}
            />
          )}
          {row.kind === 'node'
            ? row.summary!.map((s) => (
                <button
                  key={s.time}
                  type="button"
                  className={cx('keyframe', 'is-summary', s.keyIds.every((id) => selectedKeys.has(id)) && 'is-selected')}
                  style={{ left: xOfTime(s.time, scale) }}
                  title={`Frame ${timeToFrame(s.time, scale.fps)} · alle Kanäle`}
                  data-testid="key-summary"
                  onPointerDown={(e) => onKeyPointerDown(e, s.keyIds)}
                />
              ))
            : row.track!.keys.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  className={cx('keyframe', `interp-${k.interp}`, selectedKeys.has(k.id) && 'is-selected')}
                  style={{ left: xOfTime(k.time, scale) }}
                  title={`${row.label} · Frame ${timeToFrame(k.time, scale.fps)} · ${INTERP_LABELS[k.interp]}`}
                  data-testid="keyframe"
                  data-key-id={k.id}
                  data-frame={timeToFrame(k.time, scale.fps)}
                  onPointerDown={(e) => onKeyPointerDown(e, [k.id])}
                />
              ))}
        </div>
      ))}
    </>
  );
});

function Playhead({ scale }: { scale: Scale }) {
  const time = useStore((s) => s.time);
  return <div className="playhead" style={{ left: xOfTime(time, scale) }} data-testid="playhead" />;
}

function Timecode() {
  const frame = useStore((s) => currentFrame(s));
  const time = useStore((s) => s.time);
  const fps = useStore((s) => s.doc.timeline.fps);
  const last = useStore((s) => lastFrame(s.doc.timeline));
  return (
    <>
      <NumberField label="Frame" value={frame} min={0} max={last} step={1} precision={0} integer className="narrow" testId="frame-field" onChange={(f) => setFrame(f)} title="Aktueller Frame (0 = erster Frame)" />
      <span className="timecode" title="Minuten : Sekunden : Frame" data-testid="timecode">
        {formatTimecode(time, fps)} / {last}
      </span>
    </>
  );
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

export function Timeline() {
  const open = useStore((s) => s.panels.timeline);
  const height = useStore((s) => s.panels.timelineHeight);
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const selectedKeyList = useStore((s) => s.selectedKeys);
  const playing = useStore((s) => s.playing);
  const autoKey = useStore((s) => s.autoKey);
  const hasClipboard = useStore((s) => s.keyClipboard.length > 0);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [zoom, setZoom] = useState(1);
  const [viewWidth, setViewWidth] = useState(800);
  const scrollRef = useRef<HTMLDivElement>(null);
  const namesRef = useRef<HTMLDivElement>(null);
  const drag = useRef<DragState | null>(null);
  const resize = useRef<{ y: number; height: number } | null>(null);

  const timeline = doc.timeline;
  const frames = totalFrames(timeline);
  const rows = useMemo(() => buildRows(doc, selection, collapsed), [doc, selection, collapsed]);
  const selectedKeys = useMemo(() => new Set(selectedKeyList), [selectedKeyList]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  const scale: Scale = useMemo(() => {
    const width = Math.max(200, viewWidth * zoom);
    return { pxPerFrame: (width - 2 * PAD) / Math.max(1, frames - 1), fps: timeline.fps, frames, width };
  }, [viewWidth, zoom, frames, timeline.fps]);

  // Beim Abspielen bleibt der Abspielkopf im sichtbaren Bereich.
  useEffect(() => {
    if (zoom <= 1) return;
    return useStore.subscribe((s, prev) => {
      if (s.time === prev.time) return;
      const el = scrollRef.current;
      if (!el) return;
      const x = xOfTime(s.time, scale);
      if (x < el.scrollLeft + 20 || x > el.scrollLeft + el.clientWidth - 20) el.scrollLeft = Math.max(0, x - el.clientWidth * 0.3);
    });
  }, [scale, zoom]);

  const scrub = (e: React.PointerEvent) => {
    const el = scrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setFrame(frameAtX(e.clientX - rect.left + el.scrollLeft, scale));
  };

  const onScrubDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setPlaying(false);
    scrub(e);
  };
  const onScrubMove = (e: React.PointerEvent) => {
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) scrub(e);
  };

  const onKeyPointerDown = (e: React.PointerEvent, keyIds: string[]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const state = useStore.getState();
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const alreadySelected = keyIds.every((id) => state.selectedKeys.includes(id));
    if (additive) selectKeys(keyIds, alreadySelected ? 'toggle' : 'add');
    else if (!alreadySelected) selectKeys(keyIds, 'replace');
    // Auswahl der Objekte nachführen, damit das Eigenschaften-Panel passt.
    const loc = locateKey(state.doc, keyIds[0]);
    if (loc && !state.selection.includes(loc.track.nodeId)) select([loc.track.nodeId]);
    if (additive) return;

    const current = useStore.getState();
    const times = current.selectedKeys.map((id) => locateKey(current.doc, id)?.key.time).filter((t): t is number => t !== undefined);
    if (times.length === 0) return;
    const max = frameToTime(lastFrame(current.doc.timeline), current.doc.timeline.fps);
    drag.current = { startX: e.clientX, moved: false, minDelta: -Math.min(...times), maxDelta: max - Math.max(...times), lastFrames: 0 };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const target = e.currentTarget as HTMLElement;
    const onMove = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const dx = ev.clientX - d.startX;
      if (!d.moved && Math.abs(dx) < 4) return;
      if (!d.moved) {
        d.moved = true;
        beginTransaction('Keyframes verschieben');
      }
      const fps = useStore.getState().doc.timeline.fps;
      const frameDelta = Math.round(dx / scale.pxPerFrame);
      if (frameDelta === d.lastFrames) return;
      d.lastFrames = frameDelta;
      dragSelectedKeys(Math.min(d.maxDelta, Math.max(d.minDelta, frameDelta / fps)));
    };
    const onUp = (ev: PointerEvent) => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      const d = drag.current;
      drag.current = null;
      if (d?.moved) endTransaction();
      else if (ev.type === 'pointerup' && loc) setFrame(timeToFrame(loc.key.time, useStore.getState().doc.timeline.fps));
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const selectedInterp = useMemo(() => {
    let value: Interpolation | '' | null = null;
    for (const id of selectedKeyList) {
      const loc = locateKey(doc, id);
      if (!loc) continue;
      if (value === null) value = loc.key.interp;
      else if (value !== loc.key.interp) value = '';
    }
    return value;
  }, [doc, selectedKeyList]);

  const transport = (
    <>
      <IconButton icon={<SkipBack size={15} />} label="Zum Anfang" shortcut="Pos1" onClick={() => setFrame(0)} tip="top" testId="tl-start" />
      <IconButton icon={<StepBack size={15} />} label="Ein Frame zurück" shortcut="←" onClick={() => stepFrame(-1)} tip="top" testId="tl-prev" />
      <IconButton
        icon={playing ? <Pause size={16} /> : <Play size={16} />}
        label={playing ? 'Pause' : 'Abspielen'}
        shortcut="Leertaste"
        active={playing}
        onClick={() => setPlaying(!playing)}
        tip="top"
        testId="tl-play"
      />
      <IconButton icon={<StepForward size={15} />} label="Ein Frame vor" shortcut="→" onClick={() => stepFrame(1)} tip="top" testId="tl-next" />
      <IconButton icon={<SkipForward size={15} />} label="Zum Ende" shortcut="Ende" onClick={() => setFrame(lastFrame(timeline))} tip="top" testId="tl-end" />
      <Timecode />
    </>
  );

  if (!open) {
    return (
      <div className="timeline-collapsed" data-testid="timeline-collapsed">
        {transport}
        <span className="spacer" />
        <span className="note">
          {frames} Frames · {timeline.fps} Bilder/s
        </span>
        <IconButton icon={<PanelBottomOpen size={15} />} label="Timeline einblenden" onClick={() => setPanels({ timeline: true })} tip="top" testId="timeline-open" />
      </div>
    );
  }

  return (
    <div className="timeline" style={{ height }} data-testid="timeline">
      <div
        className="resizer-row"
        onPointerDown={(e) => {
          resize.current = { y: e.clientY, height };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!resize.current) return;
          setPanels({ timelineHeight: Math.max(130, Math.min(window.innerHeight * 0.6, resize.current.height + resize.current.y - e.clientY)) });
        }}
        onPointerUp={() => {
          resize.current = null;
        }}
      />
      <div className="timeline-bar">
        {transport}
        <span className="sep" />
        <button
          type="button"
          className={cx('autokey', autoKey && 'is-on')}
          onClick={() => setAutoKey(!autoKey)}
          title={
            autoKey
              ? 'Auto-Key ist AN: Jede Änderung an Objekt, Pose oder Kamera erzeugt automatisch einen Keyframe am aktuellen Frame.'
              : 'Manueller Modus: Keyframes entstehen nur über „Keyframe setzen“ (K). Klicken, um Auto-Key einzuschalten.'
          }
          data-testid="autokey"
          data-on={autoKey}
        >
          <span className="dot" />
          {autoKey ? 'Auto-Key AN' : 'Manuell'}
        </button>
        <IconButton icon={<Diamond size={15} />} label="Keyframe für die Auswahl setzen" shortcut="K" onClick={() => addKeyframes()} tip="top" testId="tl-add-key">
          Keyframe
        </IconButton>
        <span className="sep" />
        <IconButton icon={<ClipboardCopy size={15} />} label="Gewählte Keyframes kopieren" shortcut="Strg+C" disabled={selectedKeyList.length === 0} onClick={copySelectedKeys} tip="top" testId="tl-copy" />
        <IconButton icon={<ClipboardPaste size={15} />} label="Keyframes am aktuellen Frame einfügen" shortcut="Strg+V" disabled={!hasClipboard} onClick={pasteKeysAtTime} tip="top" testId="tl-paste" />
        <IconButton icon={<Trash2 size={15} />} label="Gewählte Keyframes löschen" shortcut="Entf" disabled={selectedKeyList.length === 0} onClick={deleteSelectedKeys} danger tip="top" testId="tl-delete" />
        {selectedKeyList.length > 0 && (
          <div style={{ width: 190, display: 'flex' }}>
            <Select<string>
              value={selectedInterp ?? ''}
              title="Übergang vom gewählten Keyframe zum nächsten"
              testId="tl-interp"
              options={[
                ...(selectedInterp === '' ? [{ value: '', label: 'Übergang: gemischt' }] : []),
                ...(Object.keys(INTERP_LABELS) as Interpolation[]).map((i) => ({ value: i as string, label: INTERP_LABELS[i] })),
              ]}
              onChange={(v) => v && setSelectedKeysInterpolation(v as Interpolation)}
            />
          </div>
        )}
        <span className="spacer" />
        <NumberField
          label="Dauer"
          value={timeline.duration}
          min={MIN_DURATION}
          max={MAX_DURATION}
          step={0.1}
          precision={3}
          unit="s"
          testId="tl-duration"
          title="Länge der Animation in Sekunden"
          onChange={(duration) => setTimelineSettings({ duration })}
        />
        <div style={{ width: 96, display: 'flex' }}>
          <Select<string>
            value={FPS_CHOICES.includes(timeline.fps) ? String(timeline.fps) : 'custom'}
            title="Bilder pro Sekunde"
            testId="tl-fps"
            options={[...FPS_CHOICES.map((f) => ({ value: String(f), label: `${f} B/s` })), ...(FPS_CHOICES.includes(timeline.fps) ? [] : [{ value: 'custom', label: `${timeline.fps} B/s` }])]}
            onChange={(v) => {
              const fps = Number(v);
              if (fps >= MIN_FPS && fps <= MAX_FPS) setTimelineSettings({ fps });
            }}
          />
        </div>
        <span className="note" data-testid="tl-frames" title="Die Sequenz umfasst die Frames 0 bis Anzahl − 1">
          = {frames} Frames
        </span>
        <IconButton icon={<Repeat size={15} />} label="Wiedergabe wiederholen" active={timeline.loop} onClick={() => setTimelineSettings({ loop: !timeline.loop })} tip="top" />
        <IconButton icon={<ZoomOut size={15} />} label="Zeitachse verkleinern" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z / 1.5))} tip="top" />
        <IconButton icon={<ZoomIn size={15} />} label="Zeitachse vergrößern" disabled={zoom >= 24} onClick={() => setZoom((z) => Math.min(24, z * 1.5))} tip="top" />
        <IconButton icon={<PanelBottomClose size={15} />} label="Timeline einklappen" onClick={() => setPanels({ timeline: false })} tip="left" testId="timeline-close" />
      </div>

      <div className="timeline-body">
        <div className="track-names">
          <div className="track-names-head">
            Spuren
            <span className="spacer" />
            <span className="legend" title="Form der Keyframes = Art des Übergangs">
              <span>
                <i style={{ background: 'var(--key)', transform: 'rotate(45deg)', borderRadius: 1.5 }} />
                weich
              </span>
              <span>
                <i style={{ background: '#f0a35e', transform: 'rotate(45deg)' }} />
                linear
              </span>
              <span>
                <i style={{ background: '#7fd38b', borderRadius: '50%' }} />
                fließend
              </span>
              <span>
                <i style={{ background: '#e2646b' }} />
                halten
              </span>
            </span>
          </div>
          <div className="track-names-list" ref={namesRef}>
            {rows.map((row) =>
              row.kind === 'node' ? (
                <div
                  key={row.key}
                  className={cx('track-name', 'is-node', selection.includes(row.nodeId) && 'is-selected')}
                  onClick={(e) => select([row.nodeId], e.ctrlKey || e.metaKey || e.shiftKey ? 'toggle' : 'replace')}
                  data-testid="track-node"
                >
                  <button
                    type="button"
                    className="tree-caret"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCollapsed((c) => {
                        const next = new Set(c);
                        if (!next.delete(row.nodeId)) next.add(row.nodeId);
                        return next;
                      });
                    }}
                  >
                    {collapsed.has(row.nodeId) ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  </button>
                  <span title={row.label}>{row.label}</span>
                </div>
              ) : (
                <div key={row.key} className="track-name is-channel">
                  <span>{row.label}</span>
                </div>
              ),
            )}
          </div>
        </div>

        <div className="track-area">
          <div
            className="track-scroll"
            ref={scrollRef}
            onScroll={(e) => {
              if (namesRef.current) namesRef.current.scrollTop = (e.target as HTMLElement).scrollTop;
            }}
          >
            <div className="track-content" style={{ width: scale.width, minHeight: '100%' }}>
              <div className="ruler" onPointerDown={onScrubDown} onPointerMove={onScrubMove} data-testid="ruler">
                <Ruler scale={scale} />
              </div>
              <div
                className="track-rows"
                style={{ minHeight: rows.length * ROW_HEIGHT }}
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('track-row')) {
                    selectKeys([]);
                    onScrubDown(e);
                  }
                }}
                onPointerMove={onScrubMove}
              >
                <TrackRows rows={rows} scale={scale} selectedKeys={selectedKeys} onKeyPointerDown={onKeyPointerDown} />
              </div>
              <Playhead scale={scale} />
            </div>
          </div>
          {rows.length === 0 && (
            <div className="timeline-empty">
              <div>
                Noch keine Animation. Objekt, Figur oder Kamera auswählen, Zeitpunkt wählen und <b>Keyframe</b> (K) drücken – oder <b>Auto-Key</b> einschalten und einfach bewegen.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
