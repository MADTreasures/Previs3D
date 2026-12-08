import { useMemo } from 'react';
import { ClipboardCopy, ClipboardPaste, PersonStanding, RotateCcw, Waypoints } from 'lucide-react';
import type { AssetNode, AssetRecord, BonePose, Vec3 } from '../../../core/types';
import { HUMANOID_SLOTS } from '../../../core/types';
import { HUMANOID_SLOT_LABELS } from '../../../core/assets/analyze';
import { cloneBonePose, getBoneRotation, withBoneRotation } from '../../../core/assets/bones';
import { hasAnyClip } from '../../../core/animation/clips';
import { openRigMapping, setPoseMode, setSub, toast, useStore, writeChannel } from '../../../state/store';
import { Button, IconButton, Row, Section, Select, Vec3Field } from '../../components/controls';
import { ChannelRow, useChannelTone, useStableEuler } from './common';

/** Zwischenablage für Knochenposen; gilt nur zwischen Instanzen desselben Assets. */
let boneClipboard: { assetId: string; pose: BonePose } | null = null;

/** Auswahlliste der Knochen: zugeordnete Humanoid-Gelenke zuerst, danach alle übrigen in Hierarchiereihenfolge. */
function boneOptions(asset: AssetRecord): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const used = new Set<string>();
  for (const slot of HUMANOID_SLOTS) {
    const bone = asset.humanoidMap[slot];
    if (!bone || used.has(bone) || !asset.boneNames.includes(bone)) continue;
    used.add(bone);
    out.push({ value: bone, label: `${HUMANOID_SLOT_LABELS[slot]} · ${bone}` });
  }
  for (const bone of asset.boneNames) if (!used.has(bone)) out.push({ value: bone, label: bone });
  return out;
}

/** Pose-Abschnitt für importierte Modelle mit Skelett: Knochen wählen, drehen, zurücksetzen, als Keyframe sichern. */
export function AssetPoseSection({ node, asset }: { node: AssetNode; asset: AssetRecord }) {
  const poseMode = useStore((s) => s.poseMode);
  const sub = useStore((s) => s.sub);
  const bone = sub?.kind === 'bone' && sub.nodeId === node.id && asset.boneNames.includes(sub.bone) ? sub.bone : null;
  const options = useMemo(() => boneOptions(asset), [asset]);
  const rotation = bone ? getBoneRotation(node.bonePose, bone) : ([0, 0, 0, 1] as [number, number, number, number]);
  const { euler, toQuat } = useStableEuler(`${node.id}:${bone ?? ''}`, rotation);
  const tone = useChannelTone(node.id, 'bones');
  const posed = Object.keys(node.bonePose).length;
  const hasClip = hasAnyClip(node);

  const pick = (name: string) => {
    if (!name) {
      setSub(null);
      return;
    }
    if (!poseMode) setPoseMode(true);
    setSub({ kind: 'bone', nodeId: node.id, bone: name });
  };

  const setBone = (next: Vec3) => {
    if (!bone) return;
    writeChannel('Knochen drehen', node.id, 'bones', withBoneRotation(node.bonePose, bone, toQuat(next)), `bone:${node.id}:${bone}`);
  };

  return (
    <Section
      title="Pose"
      id="asset-pose"
      actions={
        <IconButton
          icon={<PersonStanding size={14} />}
          label={poseMode ? 'Pose-Modus beenden' : 'Pose-Modus: Knochen im Viewport bearbeiten (P)'}
          active={poseMode}
          onClick={() => setPoseMode(!poseMode)}
          tip="left"
          testId="inspector-pose-mode"
        />
      }
    >
      <Row label="Knochen" title="Knochen hier wählen oder im Pose-Modus im Viewport anklicken">
        <Select<string> value={bone ?? ''} testId="bone-select" options={[{ value: '', label: `Knochen wählen … (${asset.boneNames.length})` }, ...options]} onChange={pick} />
      </Row>
      {bone ? (
        <Row label="Drehung" title="Zusätzliche Drehung dieses Knochens in Grad (Euler XYZ), bezogen auf seine eigenen Achsen">
          <Vec3Field value={euler} step={1} precision={1} tone={tone} onChange={setBone} testId="bone-rot" />
          <IconButton
            icon={<RotateCcw size={13} />}
            label="Diesen Knochen zurücksetzen"
            tip="left"
            testId="bone-reset"
            onClick={() => writeChannel('Knochen zurücksetzen', node.id, 'bones', withBoneRotation(node.bonePose, bone, [0, 0, 0, 1]))}
          />
        </Row>
      ) : (
        <div className="note">Im Pose-Modus (P oder Doppelklick auf das Modell) erscheinen alle Knochen als Punkte. Punkt anklicken und am Ring drehen – oder hier Winkel eingeben.</div>
      )}
      <ChannelRow nodeId={node.id} channel="bones" label="Pose-Keyframe" title="Alle manuellen Knochendrehungen werden gemeinsam als ein Keyframe gespeichert.">
        <span className="note" data-testid="bone-count">
          {posed === 0 ? 'keine Änderung' : `${posed} Knochen gedreht`}
        </span>
      </ChannelRow>
      <div className="inline-actions">
        <Button
          icon={<ClipboardCopy size={14} />}
          disabled={posed === 0}
          onClick={() => {
            boneClipboard = { assetId: asset.id, pose: cloneBonePose(node.bonePose) };
            toast('info', 'Pose kopiert. Andere Instanz desselben Modells wählen und „Einfügen“ klicken.', 2600);
          }}
          testId="bone-copy"
        >
          Kopieren
        </Button>
        <Button
          icon={<ClipboardPaste size={14} />}
          onClick={() => {
            if (!boneClipboard) {
              toast('info', 'Es wurde noch keine Pose kopiert.');
              return;
            }
            if (boneClipboard.assetId !== asset.id) {
              toast('warning', 'Die kopierte Pose stammt von einem anderen Modell. Knochenposen lassen sich nur zwischen Instanzen desselben Modells übertragen.');
              return;
            }
            writeChannel('Pose einfügen', node.id, 'bones', cloneBonePose(boneClipboard.pose));
          }}
          testId="bone-paste"
        >
          Einfügen
        </Button>
        <Button icon={<RotateCcw size={14} />} disabled={posed === 0} onClick={() => writeChannel('Pose zurücksetzen', node.id, 'bones', {})} title="Alle manuellen Knochendrehungen entfernen" testId="bone-reset-all">
          Zurücksetzen
        </Button>
      </div>
      <div className="inline-actions">
        <Button icon={<Waypoints size={14} />} onClick={() => openRigMapping(asset.id)} title="Knochen den Körpergelenken zuordnen (für den Pose-Export)" testId="rigmap-open">
          Gelenkzuordnung …
        </Button>
      </div>
      <div className="note">
        {hasClip
          ? 'Die Drehungen wirken zusätzlich zum laufenden Animationsclip: Der Clip bewegt das Skelett, die Pose korrigiert einzelne Knochen darüber (z. B. den Kopf drehen).'
          : 'Die Drehungen wirken auf die Ruhepose des Modells. Mit einem Animationsclip kombiniert, korrigieren sie dessen Bewegung.'}
      </div>
    </Section>
  );
}
