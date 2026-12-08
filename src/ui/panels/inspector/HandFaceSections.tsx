import { Fragment, useMemo, useState } from 'react';
import { ArrowLeftToLine, ArrowRightToLine, FlipHorizontal2, RotateCcw } from 'lucide-react';
import type { FacePose, FigureNode, HandPose } from '../../../core/types';
import { FINGER_IDS } from '../../../core/types';
import { FACE_CONTOURS, FACE_KEYS, FACE_LABELS, FACE_PRESETS, FACE_RANGE, faceLandmarks, facePreset, isNeutralFace, mirrorFace, neutralFace } from '../../../core/figure/face';
import { FINGER_LABELS, HAND_PRESETS, cloneHand, emptyHand, handPreset, handsEqual, isRestHand, withFinger, type HandSide } from '../../../core/figure/hands';
import { HEAD_BOTTOM, HEAD_TOP, headRingAt } from '../../../core/figure/head';
import { getHand, withFace, withHand } from '../../../core/figure/pose';
import { writeChannel } from '../../../state/store';
import { Button, Row, Section, Segmented, Slider } from '../../components/controls';

// ---------------------------------------------------------------------------
// Hände
// ---------------------------------------------------------------------------

type HandTarget = HandSide | 'both';

const HAND_TARGETS: { value: HandTarget; label: string; title: string }[] = [
  { value: 'l', label: 'Links', title: 'Nur die linke Hand der Figur ändern' },
  { value: 'r', label: 'Rechts', title: 'Nur die rechte Hand der Figur ändern' },
  { value: 'both', label: 'Beide', title: 'Beide Hände gemeinsam ändern' },
];

const REST_HAND: HandPose = emptyHand();
/** Werte von Daumen und Fingern bei ganz geschlossener Hand (Regler „Hand schließen“). */
const CLOSED_BASE = [0.66, 0.95, 0.97, 0.97, 0.95];
const CLOSED_CURL = [0.72, 1, 1, 1, 1];

/** Die zuletzt gewählte Hand bleibt beim Wechsel der Figur erhalten. */
let lastHandTarget: HandTarget = 'both';

function MiniSlider({ value, onChange, title, testId }: { value: number; onChange: (v: number) => void; title: string; testId: string }) {
  return (
    <label className="mini-slider" title={title}>
      <input type="range" min={0} max={1} step={0.01} value={Math.min(1, Math.max(0, value))} data-testid={testId} onChange={(e) => onChange(Number(e.target.value))} />
      <span>{Math.round(value * 100)}</span>
    </label>
  );
}

export function HandSection({ node }: { node: FigureNode }) {
  const [target, setTargetState] = useState<HandTarget>(lastHandTarget);
  const setTarget = (next: HandTarget) => {
    lastHandTarget = next;
    setTargetState(next);
  };
  const sides: HandSide[] = target === 'both' ? ['l', 'r'] : [target];
  const shown = getHand(node.pose, target === 'r' ? 'r' : 'l') ?? REST_HAND;
  const differ = target === 'both' && !handsEqual(getHand(node.pose, 'l'), getHand(node.pose, 'r'));
  const closed = (shown.curl[1] + shown.curl[2] + shown.curl[3] + shown.curl[4]) / 4;

  /** Ändert die gewählten Hände; jede Hand behält ihre übrigen Werte. */
  const write = (label: string, change: (hand: HandPose | undefined) => HandPose | null, key?: string) => {
    let pose = node.pose;
    for (const side of sides) pose = withHand(pose, side, change(getHand(node.pose, side)));
    writeChannel(label, node.id, 'pose', pose, key ? `hand:${node.id}:${target}:${key}` : undefined);
  };
  const copy = (from: HandSide, to: HandSide) => {
    const hand = getHand(node.pose, from);
    writeChannel(from === 'l' ? 'Linke Hand auf rechts übertragen' : 'Rechte Hand auf links übertragen', node.id, 'pose', withHand(node.pose, to, hand ? cloneHand(hand) : null));
  };

  return (
    <Section title="Hände" id="figure-hands" defaultOpen={false}>
      <Row label="Hand" title="Welche Hand die Vorlagen und Regler ändern. Links und rechts meinen die Körperseite der Figur.">
        <Segmented<HandTarget> value={target} options={HAND_TARGETS} onChange={setTarget} testId="hand-target" />
      </Row>
      <div className="pose-grid">
        {HAND_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="pose-btn"
            title={preset.hint ?? preset.label}
            data-testid={`hand-preset-${preset.id}`}
            onClick={() => write(`Hand „${preset.label}“ anwenden`, () => handPreset(preset.id))}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <Row label="Schließen" title="Hand schließen – alle Finger gemeinsam: 0 = flache Hand, 1 = Faust">
        <Slider
          value={closed}
          min={0}
          max={1}
          step={0.01}
          precision={2}
          testId="hand-close"
          onChange={(v) => write('Hand schließen', (hand) => ({ base: CLOSED_BASE.map((b) => b * v), curl: CLOSED_CURL.map((c) => c * v), spread: (hand ?? REST_HAND).spread }), 'close')}
        />
      </Row>
      <div className="finger-grid" data-testid="finger-grid">
        <span />
        <span className="finger-head" title="Beugung im Grundgelenk des Fingers. Beim Daumen: Schwenk vor die Handfläche (Opposition).">
          Grundgelenk
        </span>
        <span className="finger-head" title="Krümmung der beiden äußeren Fingergelenke">
          Krümmung
        </span>
        {FINGER_IDS.map((finger, i) => (
          <Fragment key={finger}>
            <span className="finger-name">{FINGER_LABELS[finger]}</span>
            <MiniSlider
              value={shown.base[i] ?? 0}
              title={finger === 'thumb' ? 'Daumen vor die Handfläche schwenken (0 = anliegend, 100 = dem kleinen Finger gegenüber)' : `${FINGER_LABELS[finger]}: Beugung im Grundgelenk (0 = gestreckt, 100 = 90°)`}
              testId={`finger-${finger}-base`}
              onChange={(v) => write('Finger beugen', (hand) => withFinger(hand, finger, { base: v }), `${finger}:base`)}
            />
            <MiniSlider
              value={shown.curl[i] ?? 0}
              title={`${FINGER_LABELS[finger]}: Krümmung der äußeren Gelenke (0 = gestreckt, 100 = ganz eingerollt)`}
              testId={`finger-${finger}-curl`}
              onChange={(v) => write('Finger krümmen', (hand) => withFinger(hand, finger, { curl: v }), `${finger}:curl`)}
            />
          </Fragment>
        ))}
      </div>
      <Row label="Spreizung" title="Finger auseinanderspreizen; der Daumen steht dabei weiter ab">
        <Slider value={shown.spread} min={0} max={1} step={0.01} precision={2} testId="hand-spread" onChange={(v) => write('Finger spreizen', (hand) => ({ ...cloneHand(hand ?? REST_HAND), spread: v }), 'spread')} />
      </Row>
      {differ && <div className="note">Die Hände unterscheiden sich – die Regler zeigen die linke Hand und ändern beide.</div>}
      <div className="inline-actions">
        <Button icon={<ArrowRightToLine size={14} />} onClick={() => copy('l', 'r')} title="Die Haltung der linken Hand auf die rechte übertragen" testId="hand-copy-lr">
          L → R
        </Button>
        <Button icon={<ArrowLeftToLine size={14} />} onClick={() => copy('r', 'l')} title="Die Haltung der rechten Hand auf die linke übertragen" testId="hand-copy-rl">
          R → L
        </Button>
        <Button
          icon={<RotateCcw size={14} />}
          onClick={() => write('Hand zurücksetzen', () => null)}
          disabled={sides.every((side) => isRestHand(getHand(node.pose, side)))}
          title="Zurück zur flachen Hand"
          testId="hand-reset"
        >
          Zurücksetzen
        </Button>
      </div>
      <div className="note">Die Fingerhaltung gehört zur Pose: Sie wird mit dem Pose-Keyframe gespeichert und zwischen Keyframes überblendet.</div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Gesicht
// ---------------------------------------------------------------------------

const NEUTRAL_FACE: FacePose = neutralFace();

const fmt = (v: number): string => (Math.round(v * 1e5) / 1e5).toString();

/** Umriss des Kopfs von vorn als geschlossener Pfad (x nach rechts, y nach unten). */
const HEAD_OUTLINE = (() => {
  const steps = 48;
  const right: string[] = [];
  const left: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const y = HEAD_BOTTOM + ((HEAD_TOP - HEAD_BOTTOM) * i) / steps;
    const a = headRingAt(y).a;
    right.push(`${fmt(a)} ${fmt(-y)}`);
    left.unshift(`${fmt(-a)} ${fmt(-y)}`);
  }
  return `M${[...right, ...left].join(' L')} Z`;
})();

/** Ansicht des Gesichts von vorn: die linke Körperseite der Figur liegt rechts im Bild. */
function FacePreview({ face }: { face: FacePose }) {
  const points = useMemo(() => faceLandmarks(face), [face]);
  const path = (indices: readonly number[], closed: boolean): string =>
    `M${indices.map((i) => `${fmt(points[i][0])} ${fmt(-points[i][1])}`).join(' L')}${closed ? ' Z' : ''}`;
  return (
    <svg className="face-preview" viewBox="-0.1 -0.196 0.2 0.292" role="img" aria-label="Vorschau des Gesichtsausdrucks von vorn" data-testid="face-preview">
      <path d={HEAD_OUTLINE} className="face-head" />
      {FACE_CONTOURS.map((contour) => (
        <path key={contour.name} d={path(contour.points, contour.closed)} className="face-line" />
      ))}
      <circle cx={points[68][0]} cy={-points[68][1]} r={0.0034} className="face-pupil" />
      <circle cx={points[69][0]} cy={-points[69][1]} r={0.0034} className="face-pupil" />
    </svg>
  );
}

export function FaceSection({ node }: { node: FigureNode }) {
  const face = node.pose.face ?? NEUTRAL_FACE;
  const write = (label: string, next: FacePose | null, key?: string) => writeChannel(label, node.id, 'pose', withFace(node.pose, next), key ? `face:${node.id}:${key}` : undefined);

  return (
    <Section title="Gesicht" id="figure-face" defaultOpen={false}>
      <FacePreview face={face} />
      <div className="pose-grid">
        {FACE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="pose-btn"
            title={preset.hint ?? preset.label}
            data-testid={`face-preset-${preset.id}`}
            onClick={() => write(`Gesicht „${preset.label}“ anwenden`, facePreset(preset.id))}
          >
            {preset.label}
          </button>
        ))}
      </div>
      {FACE_KEYS.map((key) => (
        <Row key={key} label={FACE_LABELS[key].label} title={FACE_LABELS[key].hint}>
          <Slider
            value={face[key]}
            min={FACE_RANGE[key][0]}
            max={FACE_RANGE[key][1]}
            step={0.01}
            precision={2}
            testId={`face-${key}`}
            onChange={(v) => write('Gesicht ändern', { ...face, [key]: v }, key)}
          />
        </Row>
      ))}
      <div className="inline-actions">
        <Button icon={<FlipHorizontal2 size={14} />} onClick={() => write('Gesicht spiegeln', mirrorFace(face))} title="Linke und rechte Gesichtshälfte tauschen" testId="face-mirror">
          Spiegeln
        </Button>
        <Button icon={<RotateCcw size={14} />} onClick={() => write('Gesicht zurücksetzen', null)} disabled={isNeutralFace(node.pose.face)} title="Zurück zum neutralen Gesicht" testId="face-reset">
          Zurücksetzen
        </Button>
      </div>
      <div className="note">
        Der Kopf der Figur bleibt glatt. Der Ausdruck steuert die 70 Gesichtspunkte im Pose-Bild; im Pose-Modus (P) und in der Skelettansicht liegen die Gesichtslinien im Viewport auf dem Kopf.
      </div>
    </Section>
  );
}
