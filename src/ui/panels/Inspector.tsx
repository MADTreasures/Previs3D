import { useState } from 'react';
import { ArrowDownToLine, Copy, Eye, EyeOff, Group, Link2, Lock, LockOpen, RotateCcw, Trash2, Unlink2 } from 'lucide-react';
import type { JointId, PrimitiveNode, PropNode, SceneNode, Vec3 } from '../../core/types';
import { JOINT_IDS } from '../../core/types';
import { NODE_TYPE_LABELS } from '../../core/defaults';
import { PRIMITIVES, PROPS } from '../../core/shapes';
import { JOINT_LABELS } from '../../core/figure/rig';
import { hasAnimation } from '../../core/animation/tracks';
import { getController } from '../../state/project';
import {
  clearAnimation,
  deleteSelection,
  duplicateSelection,
  groupSelection,
  moveNode,
  renameNode,
  setNodeFlag,
  updateNode,
  useEvaluatedDoc,
  useStore,
  writeChannel,
} from '../../state/store';
import { Button, IconButton, NumberField, Row, Section, Select, TextField, Toggle, Vec3Field } from '../components/controls';
import { ChannelRow, MaterialFields, useChannelTone, useStableEuler } from './inspector/common';
import { FigureSection } from './inspector/FigureSection';
import { AssetSection, CameraSection, LightSection } from './inspector/NodeSections';
import { SceneSettings } from './inspector/SceneSettings';

function TransformSection({ node }: { node: SceneNode }) {
  const [linked, setLinked] = useState(true);
  const id = node.id;
  const parent = useStore((s) => (node.parentId ? s.doc.nodes[node.parentId] : null));
  const tonePosition = useChannelTone(id, 'position');
  const toneRotation = useChannelTone(id, 'rotation');
  const toneScale = useChannelTone(id, 'scale');
  const { euler, toQuat } = useStableEuler(id, node.transform.rotation);
  const derivedRotation = node.type === 'camera' && node.useTarget;
  const animated = useStore((s) => hasAnimation(s.doc, id));

  return (
    <Section
      title="Transformation"
      id="transform"
      actions={
        <>
          <IconButton icon={<ArrowDownToLine size={14} />} label="Auf den Boden setzen" onClick={() => getController()?.dropToGround()} tip="left" />
          <IconButton
            icon={<RotateCcw size={14} />}
            label="Drehung und Skalierung zurücksetzen"
            tip="left"
            onClick={() => {
              writeChannel('Drehung zurücksetzen', id, 'rotation', [0, 0, 0, 1]);
              writeChannel('Skalierung zurücksetzen', id, 'scale', [1, 1, 1]);
            }}
          />
        </>
      }
    >
      <ChannelRow nodeId={id} channel="position" label="Position" title={parent ? `Relativ zu „${parent.name}“` : 'Position in der Szene (Meter)'}>
        <Vec3Field value={node.transform.position} step={0.01} precision={3} tone={tonePosition} testId="pos" onChange={(v) => writeChannel('Position ändern', id, 'position', v, `pos:${id}`)} />
      </ChannelRow>
      <ChannelRow nodeId={id} channel="rotation" label="Drehung" title="Euler-Winkel in Grad, Reihenfolge X → Y → Z">
        <Vec3Field
          value={euler}
          step={0.5}
          precision={2}
          tone={toneRotation}
          disabled={derivedRotation}
          testId="rot"
          onChange={(v) => writeChannel('Drehung ändern', id, 'rotation', toQuat(v), `rot:${id}`)}
        />
      </ChannelRow>
      {derivedRotation && <div className="note">Die Drehung ergibt sich aus dem Zielpunkt der Kamera (siehe Abschnitt „Kamera“).</div>}
      {node.type !== 'camera' && node.type !== 'light' && (
        <ChannelRow nodeId={id} channel="scale" label="Skalierung">
          <Vec3Field
            value={node.transform.scale}
            step={0.01}
            precision={3}
            min={0.001}
            linked={linked}
            tone={toneScale}
            testId="scale"
            onChange={(v) => writeChannel('Skalierung ändern', id, 'scale', v, `scale:${id}`)}
          />
          <IconButton
            icon={linked ? <Link2 size={13} /> : <Unlink2 size={13} />}
            label={linked ? 'Gleichmäßig skalieren (verknüpft)' : 'Achsen einzeln skalieren'}
            active={linked}
            onClick={() => setLinked(!linked)}
            tip="left"
          />
        </ChannelRow>
      )}
      {parent?.type === 'figure' && (
        <Row label="Angeheftet an" title="Das Objekt folgt diesem Gelenk der Figur, z. B. ein Gegenstand in der Hand.">
          <Select<string>
            value={node.parentJoint ?? ''}
            options={[{ value: '', label: 'Figur (Ursprung)' }, ...JOINT_IDS.map((j) => ({ value: j as string, label: JOINT_LABELS[j] }))]}
            onChange={(joint) => moveNode(id, parent.id, undefined, (joint || null) as JointId | null)}
          />
        </Row>
      )}
      {animated && (
        <div className="inline-actions">
          <Button variant="ghost" onClick={() => clearAnimation([id])} title="Alle Keyframes dieses Objekts löschen; der aktuelle Zustand bleibt stehen.">
            Animation entfernen
          </Button>
        </div>
      )}
    </Section>
  );
}

function ShapeSection({ node }: { node: PrimitiveNode | PropNode }) {
  const def = node.type === 'primitive' ? PRIMITIVES[node.shape] : PROPS[node.kind];
  return (
    <Section title={`Abmessungen · ${def.label}`} id="shape">
      {def.params.map((p) => (
        <Row key={p.key} label={p.label}>
          <NumberField
            value={node.params[p.key] ?? p.default}
            min={p.min}
            max={p.max}
            step={p.step}
            precision={p.integer ? 0 : 3}
            integer={p.integer}
            unit={p.unit || undefined}
            testId={`param-${p.key}`}
            onChange={(v) =>
              updateNode<PrimitiveNode | PropNode>(
                node.id,
                'Abmessungen ändern',
                (n) => {
                  n.params[p.key] = v;
                },
                `param:${node.id}:${p.key}`,
              )
            }
          />
        </Row>
      ))}
      <div className="note">{def.description}. Ändert sich die Höhe, setzt der Pfeil oben das Objekt wieder auf den Boden.</div>
    </Section>
  );
}

function MaterialSection({ node }: { node: PrimitiveNode | PropNode }) {
  return (
    <Section title="Material" id="material">
      <MaterialFields
        material={node.material}
        onChange={(patch, key) =>
          updateNode<PrimitiveNode | PropNode>(
            node.id,
            'Material ändern',
            (n) => {
              Object.assign(n.material, patch);
            },
            `mat:${node.id}:${key}`,
          )
        }
      />
      <Row label="Schatten">
        <Toggle
          checked={node.castShadow}
          label="wirft"
          onChange={(v) =>
            updateNode<PrimitiveNode | PropNode>(node.id, 'Schatten ändern', (n) => {
              n.castShadow = v;
            })
          }
        />
        <Toggle
          checked={node.receiveShadow}
          label="empfängt"
          onChange={(v) =>
            updateNode<PrimitiveNode | PropNode>(node.id, 'Schatten ändern', (n) => {
              n.receiveShadow = v;
            })
          }
        />
      </Row>
    </Section>
  );
}

function MultiSelection({ ids }: { ids: string[] }) {
  const doc = useStore((s) => s.doc);
  const nodes = ids.map((id) => doc.nodes[id]).filter(Boolean);
  const allVisible = nodes.every((n) => n.visible);
  const allLocked = nodes.every((n) => n.locked);
  const counts = new Map<string, number>();
  for (const n of nodes) counts.set(NODE_TYPE_LABELS[n.type], (counts.get(NODE_TYPE_LABELS[n.type]) ?? 0) + 1);
  return (
    <>
      <div className="inspector-head">
        <div className="inspector-title">
          <b>{nodes.length} Elemente ausgewählt</b>
        </div>
        <div className="inspector-type">{[...counts.entries()].map(([label, n]) => `${n}× ${label}`).join(' · ')}</div>
      </div>
      <Section title="Gemeinsam bearbeiten" id="multi">
        <div className="note">
          Das Gizmo im Viewport bewegt, dreht und skaliert alle gewählten Elemente gemeinsam um ihren Mittelpunkt. Zahlenwerte lassen sich je Element nach Einzelauswahl eingeben.
        </div>
        <div className="inline-actions">
          <Button icon={<Group size={14} />} onClick={groupSelection}>
            Gruppieren
          </Button>
          <Button icon={<Copy size={14} />} onClick={duplicateSelection}>
            Duplizieren
          </Button>
          <Button icon={allVisible ? <EyeOff size={14} /> : <Eye size={14} />} onClick={() => setNodeFlag(ids, 'visible', !allVisible)}>
            {allVisible ? 'Ausblenden' : 'Einblenden'}
          </Button>
          <Button icon={allLocked ? <LockOpen size={14} /> : <Lock size={14} />} onClick={() => setNodeFlag(ids, 'locked', !allLocked)}>
            {allLocked ? 'Entsperren' : 'Sperren'}
          </Button>
          <Button icon={<Trash2 size={14} />} variant="danger" onClick={deleteSelection}>
            Löschen
          </Button>
        </div>
      </Section>
    </>
  );
}

function NodeInspector({ id }: { id: string }) {
  const evaluated = useEvaluatedDoc();
  const node = evaluated.nodes[id];
  if (!node) return null;
  const typeLabel =
    node.type === 'primitive' ? PRIMITIVES[node.shape].label : node.type === 'prop' ? PROPS[node.kind].label : NODE_TYPE_LABELS[node.type];
  const position: Vec3 = node.transform.position;
  return (
    <>
      <div className="inspector-head" data-testid="inspector-head" data-node-id={id}>
        <div className="inspector-title">
          <TextField value={node.name} onChange={(v) => renameNode(id, v)} testId="node-name" />
          <IconButton
            icon={node.visible ? <Eye size={15} /> : <EyeOff size={15} />}
            label={node.visible ? 'Sichtbar – klicken zum Ausblenden' : 'Ausgeblendet – klicken zum Einblenden'}
            active={!node.visible}
            onClick={() => setNodeFlag([id], 'visible', !node.visible)}
            tip="left"
          />
          <IconButton
            icon={node.locked ? <Lock size={15} /> : <LockOpen size={15} />}
            label={node.locked ? 'Gesperrt – klicken zum Entsperren' : 'Sperren'}
            active={node.locked}
            onClick={() => setNodeFlag([id], 'locked', !node.locked)}
            tip="left"
          />
        </div>
        <div className="inspector-type">
          {typeLabel} · ID <span style={{ userSelect: 'text' }}>{id}</span>
          {node.parentId ? '' : ` · ${position[0].toFixed(2)} / ${position[1].toFixed(2)} / ${position[2].toFixed(2)} m`}
        </div>
      </div>
      <TransformSection node={node} />
      {node.type === 'figure' && <FigureSection node={node} />}
      {(node.type === 'primitive' || node.type === 'prop') && (
        <>
          <ShapeSection node={node} />
          <MaterialSection node={node} />
        </>
      )}
      {node.type === 'asset' && <AssetSection node={node} />}
      {node.type === 'light' && <LightSection node={node} />}
      {node.type === 'camera' && <CameraSection node={node} />}
    </>
  );
}

export function Inspector() {
  const selection = useStore((s) => s.selection);
  return (
    <div className="panel-scroll" data-testid="inspector">
      {selection.length === 0 ? <SceneSettings /> : selection.length === 1 ? <NodeInspector id={selection[0]} key={selection[0]} /> : <MultiSelection ids={selection} />}
    </div>
  );
}
