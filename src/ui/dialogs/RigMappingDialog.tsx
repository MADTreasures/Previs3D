import { useMemo, useState } from 'react';
import { CircleCheck, TriangleAlert, Wand2 } from 'lucide-react';
import type { HumanoidSlot } from '../../core/types';
import { FINGER_SLOTS, HUMANOID_SLOTS } from '../../core/types';
import { HUMANOID_SLOT_LABELS, REQUIRED_HUMANOID_SLOTS, classifyRig } from '../../core/assets/analyze';
import { checkHumanoidMap } from '../../core/assets/bones';
import { setHumanoidMap } from '../../state/project';
import { isPosable, select, setDialog, setPoseMode, setSub, toast, useStore } from '../../state/store';
import { Button, Dialog, Select } from '../components/controls';

type Draft = Partial<Record<HumanoidSlot, string>>;

const GROUPS: { title: string; slots: HumanoidSlot[] }[] = [
  { title: 'Rumpf und Kopf', slots: ['hips', 'spine', 'chest', 'neck', 'head', 'eye_l', 'eye_r'] },
  { title: 'Linker Arm', slots: ['shoulder_l', 'upperarm_l', 'forearm_l', 'hand_l'] },
  { title: 'Rechter Arm', slots: ['shoulder_r', 'upperarm_r', 'forearm_r', 'hand_r'] },
  { title: 'Linkes Bein', slots: ['thigh_l', 'shin_l', 'foot_l'] },
  { title: 'Rechtes Bein', slots: ['thigh_r', 'shin_r', 'foot_r'] },
];

/** Fingerglieder je Hand – optional und deshalb eingeklappt. */
const FINGER_GROUPS: { title: string; side: 'l' | 'r'; slots: HumanoidSlot[] }[] = [
  { title: 'Finger der linken Hand', side: 'l', slots: FINGER_SLOTS.filter((slot) => slot.endsWith('_l')) },
  { title: 'Finger der rechten Hand', side: 'r', slots: FINGER_SLOTS.filter((slot) => slot.endsWith('_r')) },
];

/**
 * Gelenkzuordnung von Hand: ordnet die Knochen eines importierten Skeletts den Körpergelenken zu.
 * Erst mit vollständiger Zuordnung der Pflichtgelenke gilt das Modell als Humanoid und erscheint im Pose-Export.
 */
export function RigMappingDialog() {
  const assetId = useStore((s) => s.dialogAssetId);
  const asset = useStore((s) => (assetId ? s.doc.assets[assetId] : undefined));
  const [draft, setDraft] = useState<Draft>(() => ({ ...(asset?.humanoidMap ?? {}) }));
  const check = useMemo(() => checkHumanoidMap(asset?.boneNames ?? [], draft), [asset, draft]);
  const close = () => setDialog(null);

  if (!asset) {
    return (
      <Dialog title="Gelenkzuordnung" onClose={close} width={520} testId="rigmap-dialog">
        <div className="note error">Das Modell ist nicht mehr im Projekt vorhanden.</div>
      </Dialog>
    );
  }

  const options = [{ value: '', label: '– nicht zugeordnet –' }, ...asset.boneNames.map((b) => ({ value: b, label: b }))];
  const duplicateSlots = new Set(Object.values(check.duplicates).flat());
  const changed = HUMANOID_SLOTS.some((slot) => (draft[slot] ?? '') !== (asset.humanoidMap[slot] ?? ''));

  /** Zeigt den Knochen im Viewport: wählt eine Instanz des Modells und markiert den Knochen im Pose-Modus. */
  const highlight = (bone: string | undefined) => {
    if (!bone) return;
    const s = useStore.getState();
    const selected = s.selection.map((id) => s.doc.nodes[id]).find((n) => n?.type === 'asset' && n.assetId === asset.id);
    const instance = selected ?? Object.values(s.doc.nodes).find((n) => n.type === 'asset' && n.assetId === asset.id);
    if (!instance || !isPosable(s.doc, instance)) return;
    if (s.selection.length !== 1 || s.selection[0] !== instance.id) select([instance.id]);
    if (!useStore.getState().poseMode) setPoseMode(true);
    setSub({ kind: 'bone', nodeId: instance.id, bone });
  };

  const setSlot = (slot: HumanoidSlot, bone: string) => {
    setDraft((d) => {
      const next = { ...d };
      if (bone) next[slot] = bone;
      else delete next[slot];
      return next;
    });
    highlight(bone || undefined);
  };

  const apply = () => {
    const result = setHumanoidMap(asset.id, draft);
    if (!result) return;
    if (result.rigClass === 'humanoid') toast('success', `„${asset.name}“ ist jetzt als Humanoid zugeordnet und wird im Pose-Export ausgegeben.`);
    else toast('info', `Zuordnung gespeichert. Für den Pose-Export fehlen noch ${result.missing.length} Pflichtgelenk(e).`);
    close();
  };

  const row = (slot: HumanoidSlot) => {
    const required = REQUIRED_HUMANOID_SLOTS.includes(slot);
    const bone = draft[slot] ?? '';
    const invalid = (required && !bone) || duplicateSlots.has(slot);
    return (
      <div key={slot} className={invalid ? 'rigmap-row is-invalid' : 'rigmap-row'} data-slot={slot}>
        <span className="rigmap-label" title={required ? 'Pflichtgelenk' : 'optional'}>
          <i>{required ? '●' : '○'}</i> {HUMANOID_SLOT_LABELS[slot]}
        </span>
        <Select<string> value={bone} options={options} testId={`rigmap-${slot}`} onChange={(value) => setSlot(slot, value)} />
      </div>
    );
  };

  return (
    <Dialog
      title={`Gelenkzuordnung · ${asset.name}`}
      onClose={close}
      width={760}
      testId="rigmap-dialog"
      footer={
        <>
          <Button
            icon={<Wand2 size={14} />}
            onClick={() => setDraft({ ...classifyRig(asset.boneNames).humanoidMap })}
            title="Zuordnung anhand der Knochennamen neu vorschlagen (Mixamo, Unity/VRM, Rigify, Bip01 und ähnliche Benennungen)"
            testId="rigmap-auto"
          >
            Automatisch erkennen
          </Button>
          <Button variant="ghost" onClick={() => setDraft({})} testId="rigmap-clear">
            Alle lösen
          </Button>
          <span className="spacer" />
          <Button variant="ghost" onClick={close}>
            Abbrechen
          </Button>
          <Button variant="primary" onClick={apply} disabled={!changed} testId="rigmap-apply">
            Übernehmen
          </Button>
        </>
      }
    >
      <div className="prose">
        <p>
          Jedem Körpergelenk wird ein Knochen des Modells zugeordnet. <b>Pflichtgelenke</b> sind mit ● markiert: Sind alle zugeordnet, gilt das Modell als Humanoid und erscheint im
          Pose-Export (OpenPose) als 2D-Skelett. Beim Ändern einer Zeile wird der Knochen im Viewport markiert, sofern eine Instanz des Modells in der Szene steht.
        </p>
      </div>
      <div className={check.rigClass === 'humanoid' ? 'note' : 'note warn'} data-testid="rigmap-status" data-rig={check.rigClass} style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '4px 0 10px' }}>
        {check.rigClass === 'humanoid' ? <CircleCheck size={15} color="var(--ok)" /> : <TriangleAlert size={15} color="var(--warn)" />}
        <span>
          {check.rigClass === 'humanoid'
            ? `Vollständig: alle ${REQUIRED_HUMANOID_SLOTS.length} Pflichtgelenke sind zugeordnet.`
            : [
                check.missing.length > 0 ? `Es fehlen ${check.missing.length} von ${REQUIRED_HUMANOID_SLOTS.length} Pflichtgelenken: ${check.missing.map((m) => HUMANOID_SLOT_LABELS[m]).join(', ')}.` : '',
                Object.keys(check.duplicates).length > 0
                  ? `Mehrfach vergeben: ${Object.entries(check.duplicates)
                      .map(([bone, slots]) => `${bone} (${slots.map((x) => HUMANOID_SLOT_LABELS[x]).join(', ')})`)
                      .join('; ')}.`
                  : '',
              ]
                .filter(Boolean)
                .join(' ')}
        </span>
      </div>
      <div className="rigmap-grid">
        {GROUPS.map((group) => (
          <div key={group.title} className="rigmap-group">
            <h3>{group.title}</h3>
            {group.slots.map(row)}
          </div>
        ))}
        {FINGER_GROUPS.map((group) => {
          const mapped = group.slots.filter((slot) => draft[slot]).length;
          return (
            <details key={group.title} className="rigmap-group rigmap-fingers" data-testid={`rigmap-fingers-${group.side}`} open={group.slots.some((slot) => duplicateSlots.has(slot)) || undefined}>
              <summary title="Fingerglieder sind optional. Sind je Finger drei Glieder zugeordnet, erscheinen die Handpunkte im Pose-Export.">
                {group.title} <span data-testid={`rigmap-fingers-${group.side}-count`}>· {mapped} von {group.slots.length} zugeordnet</span>
              </summary>
              {group.slots.map(row)}
            </details>
          );
        })}
      </div>
      <div className="note" style={{ marginTop: 10 }}>
        {asset.boneNames.length} Knochen im Modell. Die Zuordnung gilt für alle Instanzen dieses Modells und wird im Projekt gespeichert. Wirbelsäule und Brustkorb dürfen denselben Knochen
        verwenden (Skelette mit nur einem Rumpfknochen); Augen sind optional – ohne sie wird das Gesicht aus der Kopfhaltung geschätzt. Finger sind ebenfalls optional: Zugeordnete
        Fingerglieder liefern die Handpunkte im Pose-Export (Glied 1 liegt am Handteller, Glied 3 an der Fingerspitze).
      </div>
    </Dialog>
  );
}
