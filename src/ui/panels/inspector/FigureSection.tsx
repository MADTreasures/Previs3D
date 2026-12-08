import { useMemo, useState } from 'react';
import { ArrowDownToLine, ClipboardCopy, ClipboardPaste, Download, FlipHorizontal2, RotateCcw, Save, Trash2, Upload, PersonStanding } from 'lucide-react';
import type { FigureNode, FigureProportions, JointId, Pose, ProjectDoc, Vec3 } from '../../../core/types';
import { JOINT_IDS } from '../../../core/types';
import { DEFAULT_PROPORTIONS, JOINT_LABELS, PROPORTION_LIMITS } from '../../../core/figure/rig';
import { FigureSkeleton } from '../../../core/figure/skeleton';
import { clampJointRotation } from '../../../core/figure/limits';
import { clonePose, getJointRotation, isPose, mirrorPose, symmetrizePose, withFace, withJointRotation, withRootOffset } from '../../../core/figure/pose';
import { POSE_PRESETS, groundPoseFor, resolvePreset } from '../../../core/figure/presets';
import { ID_PREFIX, newId } from '../../../core/ids';
import { downloadBlob } from '../../../state/project';
import { commit, setPoseMode, setSub, toast, updateDoc, updateNode, useStore, writeChannel, writeChannels } from '../../../state/store';
import { Button, ColorField, IconButton, Row, Section, Select, Slider, TextField, Toggle, Vec3Field, cx } from '../../components/controls';
import { pickFiles } from '../../files';
import { ChannelRow, MaterialFields, useChannelTone, useStableEuler } from './common';
import { FaceSection, HandSection } from './HandFaceSections';

const PROPORTION_LABELS: { key: keyof FigureProportions; label: string; hint: string }[] = [
  { key: 'legLength', label: 'Beinlänge', hint: 'Länge der Beine relativ zur Standardfigur' },
  { key: 'torsoLength', label: 'Rumpflänge', hint: 'Länge des Oberkörpers' },
  { key: 'armLength', label: 'Armlänge', hint: 'Länge der Arme' },
  { key: 'shoulderWidth', label: 'Schulterbreite', hint: 'Breite der Schultern' },
  { key: 'hipWidth', label: 'Hüftbreite', hint: 'Breite des Beckens' },
  { key: 'headSize', label: 'Kopfgröße', hint: 'Größe des Kopfs' },
  { key: 'bulk', label: 'Kräftigkeit', hint: 'Dicke von Rumpf und Gliedmaßen' },
];

const _skeleton = new FigureSkeleton();

function isGrounded(pose: Pose, proportions: FigureProportions): boolean {
  _skeleton.setProportions(proportions);
  _skeleton.applyPose(pose);
  return Math.abs(_skeleton.lowestPointY()) < 0.012;
}

/** Ändert Proportionen; Posen, die vorher auf dem Boden standen, stehen danach wieder auf dem Boden. */
function changeProportions(node: FigureNode, patch: Partial<FigureProportions>, key: string): void {
  const before = node.proportions;
  const after = { ...before, ...patch };
  commit(
    'Proportionen ändern',
    (d) => {
      const doc = d as ProjectDoc;
      const target = doc.nodes[node.id] as FigureNode;
      if (!target) return;
      if (isGrounded(target.pose, before)) target.pose = groundPoseFor(target.pose, after);
      for (const id in doc.tracks) {
        const track = doc.tracks[id];
        if (track.nodeId !== node.id || track.channel !== 'pose') continue;
        for (const k of track.keys) {
          const pose = k.value as Pose;
          if (isGrounded(pose, before)) k.value = groundPoseFor(pose, after);
        }
      }
      target.proportions = after;
    },
    `prop:${node.id}:${key}`,
  );
}

let poseClipboard: Pose | null = null;

function applyPose(node: FigureNode, pose: Pose, label: string): void {
  writeChannel(label, node.id, 'pose', pose);
}

function JointEditor({ node }: { node: FigureNode }) {
  const sub = useStore((s) => s.sub);
  const poseMode = useStore((s) => s.poseMode);
  const jointLimits = useStore((s) => s.jointLimits);
  const pinFeet = useStore((s) => s.pinFeet);
  const joint: JointId | null = sub?.kind === 'joint' && sub.nodeId === node.id ? sub.joint : null;
  const rotation = joint ? getJointRotation(node.pose, joint) : ([0, 0, 0, 1] as [number, number, number, number]);
  const { euler, toQuat } = useStableEuler(`${node.id}:${joint ?? ''}`, rotation);
  const tone = useChannelTone(node.id, 'pose');

  const setJoint = (next: Vec3) => {
    if (!joint) return;
    let q = toQuat(next);
    if (jointLimits) q = clampJointRotation(joint, q);
    writeChannel('Gelenk drehen', node.id, 'pose', withJointRotation(node.pose, joint, q), `joint:${node.id}:${joint}`);
  };

  return (
    <>
      <div className="sub-label">Gelenke</div>
      <div className="joint-list">
        {JOINT_IDS.map((j) => (
          <button
            key={j}
            type="button"
            className={cx('joint-btn', joint === j && 'is-active')}
            data-testid={`joint-${j}`}
            onClick={() => {
              if (!poseMode) setPoseMode(true);
              setSub({ kind: 'joint', nodeId: node.id, joint: j });
            }}
          >
            {JOINT_LABELS[j]}
          </button>
        ))}
      </div>
      {joint ? (
        <>
          <Row label={JOINT_LABELS[joint]} title="Drehung des Gelenks relativ zur T-Pose (Euler XYZ in Grad)">
            <Vec3Field value={euler} step={1} precision={1} tone={tone} onChange={setJoint} testId="joint-rot" />
            <IconButton
              icon={<RotateCcw size={13} />}
              label="Dieses Gelenk zurücksetzen"
              tip="left"
              onClick={() => writeChannel('Gelenk zurücksetzen', node.id, 'pose', withJointRotation(node.pose, joint, [0, 0, 0, 1]))}
            />
          </Row>
        </>
      ) : (
        <div className="note">Gelenk hier oder im Viewport anklicken, um es zu drehen. Hände, Füße und Becken lassen sich im Pose-Modus direkt ziehen (IK). Finger und Gesicht stehen in den Abschnitten „Hände“ und „Gesicht“.</div>
      )}
      <Row label="Becken" title="Verschiebung des Beckens gegenüber der Ruhelage (bezogen auf die 1,75-m-Referenzfigur)">
        <Vec3Field
          value={node.pose.rootOffset}
          step={0.005}
          precision={3}
          tone={tone}
          onChange={(v) => writeChannel('Becken verschieben', node.id, 'pose', withRootOffset(node.pose, v), `root:${node.id}`)}
        />
      </Row>
      <Row label="Grenzen">
        <Toggle checked={jointLimits} onChange={(v) => useStore.setState({ jointLimits: v })} label="Gelenkgrenzen beachten" title="Verhindert anatomisch unmögliche Drehungen" />
      </Row>
      <Row label="Füße">
        <Toggle checked={pinFeet} onChange={(v) => useStore.setState({ pinFeet: v })} label="beim Ziehen des Beckens fixieren" title="Die Füße bleiben stehen, die Beine beugen sich mit (IK)" />
      </Row>
    </>
  );
}

function PoseLibrary({ node }: { node: FigureNode }) {
  const library = useStore((s) => s.doc.poseLibrary);
  const [name, setName] = useState('');

  const save = () => {
    const label = name.trim() || `Pose ${library.length + 1}`;
    updateDoc('Pose speichern', (d) => {
      d.poseLibrary.push({ id: newId(ID_PREFIX.pose), name: label, pose: clonePose(node.pose) });
    });
    setName('');
    toast('success', `Pose „${label}“ in der Projektbibliothek gespeichert.`, 2200);
  };

  const exportLibrary = () => {
    const data = { format: 'previs-studio-poses', version: 1, rig: 'mannequin', poses: library };
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'posen.previs-posen.json');
  };

  const importLibrary = async () => {
    const [file] = await pickFiles({ accept: '.json' });
    if (!file) return;
    try {
      const data = JSON.parse(await file.text()) as { format?: string; poses?: { name?: unknown; pose?: unknown }[] };
      if (data.format !== 'previs-studio-poses' || !Array.isArray(data.poses)) throw new Error('Die Datei ist keine Posen-Sammlung von Previs Studio.');
      const valid = data.poses.filter((p) => isPose(p.pose));
      if (valid.length === 0) throw new Error('Die Datei enthält keine gültigen Posen.');
      updateDoc('Posen laden', (d) => {
        for (const p of valid) d.poseLibrary.push({ id: newId(ID_PREFIX.pose), name: String(p.name ?? 'Pose'), pose: clonePose(p.pose as Pose) });
      });
      toast('success', `${valid.length} Pose(n) geladen.`);
    } catch (e) {
      toast('error', `Posen konnten nicht geladen werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <>
      <div className="sub-label">Eigene Posen</div>
      <Row className="is-wide">
        <TextField value={name} onChange={setName} placeholder="Name der Pose" testId="pose-name" />
        <Button icon={<Save size={14} />} onClick={save} testId="pose-save">
          Speichern
        </Button>
      </Row>
      {library.map((entry) => (
        <div key={entry.id} className="list-item" data-testid="pose-entry">
          <span title={entry.name}>{entry.name}</span>
          <Button variant="ghost" onClick={() => applyPose(node, groundPoseFor(entry.pose, node.proportions), `Pose „${entry.name}“ anwenden`)} title="Pose auf diese Figur anwenden">
            Anwenden
          </Button>
          <IconButton
            icon={<Trash2 size={13} />}
            label="Pose aus der Bibliothek löschen"
            danger
            tip="left"
            onClick={() =>
              updateDoc('Pose löschen', (d) => {
                d.poseLibrary = d.poseLibrary.filter((p) => p.id !== entry.id);
              })
            }
          />
        </div>
      ))}
      <div className="inline-actions">
        <Button variant="ghost" icon={<Download size={14} />} onClick={exportLibrary} disabled={library.length === 0} title="Alle eigenen Posen als Datei sichern, um sie in anderen Projekten zu verwenden">
          Als Datei
        </Button>
        <Button variant="ghost" icon={<Upload size={14} />} onClick={() => void importLibrary()} title="Posen-Datei laden">
          Aus Datei
        </Button>
      </div>
    </>
  );
}

export function FigureSection({ node }: { node: FigureNode }) {
  const poseMode = useStore((s) => s.poseMode);
  const nodes = useStore((s) => s.doc.nodes);
  const otherFigures = useMemo(() => Object.values(nodes).filter((n) => n.type === 'figure' && n.id !== node.id), [nodes, node.id]);
  const [transferTarget, setTransferTarget] = useState('');
  const groups = ['Grundposen', 'Bewegung', 'Gesten'] as const;
  const p = node.proportions;

  const transfer = (targetIds: string[]) => {
    const state = useStore.getState();
    const writes = targetIds
      .map((id) => state.doc.nodes[id])
      .filter((n): n is FigureNode => n?.type === 'figure')
      .map((target) => ({ nodeId: target.id, channel: 'pose' as const, value: groundPoseFor(node.pose, target.proportions) }));
    if (writes.length === 0) return;
    writeChannels('Pose übertragen', writes);
    toast('success', `Pose auf ${writes.length} Figur(en) übertragen.`, 2200);
  };

  return (
    <>
      <Section
        title="Pose"
        id="figure-pose"
        actions={
          <IconButton
            icon={<PersonStanding size={14} />}
            label={poseMode ? 'Pose-Modus beenden' : 'Pose-Modus: Gelenke im Viewport bearbeiten (P)'}
            active={poseMode}
            onClick={() => setPoseMode(!poseMode)}
            tip="left"
            testId="inspector-pose-mode"
          />
        }
      >
        {groups.map((group) => (
          <div key={group}>
            <div className="sub-label">{group}</div>
            <div className="pose-grid" style={{ marginTop: 4 }}>
              {POSE_PRESETS.filter((preset) => preset.group === group).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="pose-btn"
                  title={preset.hint ?? preset.label}
                  data-testid={`preset-${preset.id}`}
                  onClick={() => applyPose(node, withFace(resolvePreset(preset.id, node.proportions), node.pose.face ?? null), `Pose „${preset.label}“ anwenden`)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        ))}

        <div className="sub-label">Werkzeuge</div>
        <div className="inline-actions">
          <Button icon={<FlipHorizontal2 size={14} />} onClick={() => applyPose(node, mirrorPose(node.pose), 'Pose spiegeln')} title="Linke und rechte Körperseite tauschen" testId="pose-mirror">
            Spiegeln
          </Button>
          <Button onClick={() => applyPose(node, symmetrizePose(node.pose, 'l'), 'Links auf rechts übertragen')} title="Die linke Körperseite spiegelbildlich auf die rechte übertragen">
            L → R
          </Button>
          <Button onClick={() => applyPose(node, symmetrizePose(node.pose, 'r'), 'Rechts auf links übertragen')} title="Die rechte Körperseite spiegelbildlich auf die linke übertragen">
            R → L
          </Button>
          <Button icon={<ArrowDownToLine size={14} />} onClick={() => applyPose(node, groundPoseFor(node.pose, node.proportions), 'Pose auf den Boden stellen')} title="Becken so verschieben, dass der tiefste Körperpunkt den Boden der Figur berührt">
            Bodenkontakt
          </Button>
          <Button icon={<RotateCcw size={14} />} onClick={() => applyPose(node, resolvePreset('stand', node.proportions), 'Pose zurücksetzen')} title="Zurück zum entspannten Stand mit lockeren Händen und neutralem Gesicht" testId="pose-reset">
            Zurücksetzen
          </Button>
        </div>
        <div className="inline-actions">
          <Button
            icon={<ClipboardCopy size={14} />}
            onClick={() => {
              poseClipboard = clonePose(node.pose);
              toast('info', 'Pose kopiert. Andere Figur wählen und „Einfügen“ klicken.', 2400);
            }}
            testId="pose-copy"
          >
            Kopieren
          </Button>
          <Button
            icon={<ClipboardPaste size={14} />}
            onClick={() => {
              if (!poseClipboard) {
                toast('info', 'Es wurde noch keine Pose kopiert.');
                return;
              }
              applyPose(node, groundPoseFor(poseClipboard, node.proportions), 'Pose einfügen');
            }}
            testId="pose-paste"
          >
            Einfügen
          </Button>
        </div>
        {otherFigures.length > 0 && (
          <Row label="Übertragen auf" title="Diese Pose auf eine andere Figur übertragen">
            <Select<string>
              value={transferTarget}
              options={[{ value: '', label: 'Figur wählen …' }, { value: '*', label: `Alle ${otherFigures.length} anderen Figuren` }, ...otherFigures.map((f) => ({ value: f.id, label: f.name }))]}
              onChange={(value) => {
                setTransferTarget('');
                if (value === '*') transfer(otherFigures.map((f) => f.id));
                else if (value) transfer([value]);
              }}
            />
          </Row>
        )}

        <ChannelRow nodeId={node.id} channel="pose" label="Pose-Keyframe" title="Die gesamte Pose (alle Gelenke, Beckenlage, Hände und Gesicht) wird als ein Keyframe gespeichert.">
          <span className="note">gesamte Pose</span>
        </ChannelRow>

        <JointEditor node={node} />
        <PoseLibrary node={node} />
      </Section>

      <HandSection node={node} />
      <FaceSection node={node} />

      <Section title="Körper" id="figure-body" defaultOpen={false}>
        <Row label="Körpergröße">
          <Slider
            value={p.height}
            min={PROPORTION_LIMITS.height[0]}
            max={2.3}
            step={0.01}
            precision={2}
            unit="m"
            onChange={(height) => changeProportions(node, { height }, 'height')}
          />
        </Row>
        {PROPORTION_LABELS.map(({ key, label, hint }) => (
          <Row key={key} label={label} title={hint}>
            <Slider value={p[key]} min={PROPORTION_LIMITS[key][0]} max={PROPORTION_LIMITS[key][1]} step={0.01} precision={2} onChange={(v) => changeProportions(node, { [key]: v }, key)} />
          </Row>
        ))}
        <div className="inline-actions">
          <Button variant="ghost" icon={<RotateCcw size={14} />} onClick={() => changeProportions(node, { ...DEFAULT_PROPORTIONS, height: p.height }, 'reset')}>
            Proportionen zurücksetzen
          </Button>
        </div>
      </Section>

      <Section title="Material" id="figure-material" defaultOpen={false}>
        <MaterialFields
          material={node.material}
          onChange={(patch, key) =>
            updateNode<FigureNode>(
              node.id,
              'Material ändern',
              (n) => {
                Object.assign(n.material, patch);
              },
              `mat:${node.id}:${key}`,
            )
          }
        />
        <Row label="Gelenkfarbe">
          <ColorField
            value={node.jointColor}
            testId="joint-color"
            onChange={(jointColor) =>
              updateNode<FigureNode>(
                node.id,
                'Gelenkfarbe ändern',
                (n) => {
                  n.jointColor = jointColor;
                },
                `jointColor:${node.id}`,
              )
            }
          />
        </Row>
      </Section>
    </>
  );
}
