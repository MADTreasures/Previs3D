import { Eye, Video } from 'lucide-react';
import type { AssetNode, CameraNode, LightKind, LightNode, Vec3 } from '../../../core/types';
import { LIGHT_KIND_LABELS } from '../../../core/defaults';
import { focalLengthToFov, fovToFocalLength, lookAtQuat, rotateVec3 } from '../../../core/math';
import { HUMANOID_SLOT_LABELS, REQUIRED_HUMANOID_SLOTS } from '../../../core/assets/analyze';
import { getController, updateAssetSettings } from '../../../state/project';
import { openRigMapping, setActiveCamera, setViewMode, updateNode, useStore, writeChannel, writeChannels } from '../../../state/store';
import { Button, ColorField, NumberField, Row, Section, Segmented, Select, Slider, TextField, Toggle, Vec3Field } from '../../components/controls';
import { AssetPoseSection } from './AssetPose';
import { ChannelRow, useChannelTone } from './common';

// ---------------------------------------------------------------------------
// Importierte Modelle
// ---------------------------------------------------------------------------

const RIG_TEXT = {
  humanoid: {
    title: 'Humanoid-Skelett erkannt',
    text: 'Alle Pflichtgelenke sind zugeordnet. Animationsclips laufen, das Skelett lässt sich posieren, und das Modell kann im Pose-Export als 2D-Skelett ausgegeben werden.',
  },
  unmapped: {
    title: 'Skelett vorhanden, nicht zugeordnet',
    text: 'Das Modell besitzt Knochen, die nicht (vollständig) als menschliches Skelett erkannt wurden. Clips und Posieren funktionieren normal; für den Pose-Export fehlt die Zuordnung – sie lässt sich von Hand ergänzen.',
  },
  none: {
    title: 'Kein Skelett',
    text: 'Das Modell ist ein normales 3D-Objekt und lässt sich verschieben, drehen und skalieren.',
  },
} as const;

export function AssetSection({ node }: { node: AssetNode }) {
  const asset = useStore((s) => s.doc.assets[node.assetId]);
  if (!asset) {
    return (
      <Section title="Modell" id="asset">
        <div className="note error">Das zugehörige Asset fehlt im Projekt. Die Instanz wird als Platzhalter angezeigt.</div>
      </Section>
    );
  }
  const rig = RIG_TEXT[asset.rigClass];
  const missing = REQUIRED_HUMANOID_SLOTS.filter((slot) => !asset.humanoidMap[slot]);
  const clip = asset.clips.find((c) => c.name === node.playback.clip) ?? null;
  const setPlayback = (patch: Partial<AssetNode['playback']>, key: string) =>
    updateNode<AssetNode>(
      node.id,
      'Clip-Wiedergabe ändern',
      (n) => {
        Object.assign(n.playback, patch);
      },
      `playback:${node.id}:${key}`,
    );

  return (
    <>
      <Section title="Animationsclip" id="asset-clip">
        {asset.clips.length === 0 ? (
          <div className="note">Dieses Modell enthält keine Animationsclips.</div>
        ) : (
          <>
            <Row label="Clip">
              <Select<string>
                value={node.playback.clip ?? ''}
                testId="clip-select"
                options={[{ value: '', label: 'Kein Clip (Ruhepose)' }, ...asset.clips.map((c) => ({ value: c.name, label: `${c.name} · ${c.duration.toFixed(2)} s` }))]}
                onChange={(value) => setPlayback({ clip: value || null }, 'clip')}
              />
            </Row>
            <Row label="Startzeit" title="Zeitpunkt auf der Timeline, an dem der Clip beginnt">
              <NumberField value={node.playback.start} min={-600} max={600} step={0.05} precision={3} unit="s" disabled={!clip} testId="clip-start" onChange={(start) => setPlayback({ start }, 'start')} />
            </Row>
            <Row label="Tempo" title="1 = Originalgeschwindigkeit">
              <Slider value={node.playback.speed} min={0} max={4} step={0.05} precision={2} disabled={!clip} testId="clip-speed" onChange={(speed) => setPlayback({ speed }, 'speed')} />
            </Row>
            <Row label="Wiederholen">
              <Toggle checked={node.playback.loop} disabled={!clip} onChange={(loop) => setPlayback({ loop }, 'loop')} label={node.playback.loop ? 'Schleife' : 'einmal, dann letztes Bild halten'} testId="clip-loop" />
            </Row>
            <div className="note">
              Der Clip bewegt nur die inneren Knochen des Modells und wird an jedem Zeitpunkt exakt ausgewertet – beim Scrubben wie beim Export. Position, Drehung und Skalierung des Objekts
              kommen aus dem Editor bzw. aus Keyframes; beides überschreibt sich nicht.
            </div>
          </>
        )}
      </Section>

      {asset.boneNames.length > 0 && <AssetPoseSection node={node} asset={asset} />}

      <Section title={`Modell · ${asset.name}`} id="asset-info" defaultOpen={false}>
        <Row label="Name">
          <TextField value={asset.name} onChange={(name) => updateAssetSettings(asset.id, { name })} />
        </Row>
        <dl className="kv">
          <dt>Datei</dt>
          <dd title={asset.rootFile}>
            {asset.rootFile} ({asset.format.toUpperCase()}, {asset.files.length} Datei{asset.files.length === 1 ? '' : 'en'})
          </dd>
          <dt>Geometrie</dt>
          <dd>
            {asset.stats.meshes} Meshes · {asset.stats.triangles.toLocaleString('de-DE')} Dreiecke
          </dd>
          <dt>Material</dt>
          <dd>
            {asset.stats.materials} Materialien · {asset.stats.textures} Texturen
          </dd>
          <dt>Größe</dt>
          <dd>{asset.size.map((v) => v.toFixed(2)).join(' × ')} m</dd>
          <dt>Skelett</dt>
          <dd>{asset.stats.bones > 0 ? `${asset.stats.bones} Knochen` : '–'}</dd>
        </dl>
        <div className="note">
          <b>{rig.title}.</b> {rig.text}
        </div>
        {asset.rigClass === 'unmapped' && missing.length > 0 && (
          <div className="note warn">Nicht zugeordnet: {missing.map((slot) => HUMANOID_SLOT_LABELS[slot]).join(', ')}.</div>
        )}
        {asset.rigClass !== 'none' && (
          <div className="inline-actions">
            <Button variant="ghost" onClick={() => openRigMapping(asset.id)} testId="rigmap-open-info">
              Gelenkzuordnung bearbeiten …
            </Button>
          </div>
        )}
      </Section>

      <Section title="Importkorrektur (alle Instanzen)" id="asset-import" defaultOpen={false}>
        <Row label="Skalierung" title="Gleicht abweichende Einheiten aus, z. B. 0,01 für Modelle in Zentimetern">
          <NumberField value={asset.importScale} min={0.0001} max={10000} step={0.01} precision={4} onChange={(importScale) => updateAssetSettings(asset.id, { importScale })} />
          <Button variant="ghost" onClick={() => updateAssetSettings(asset.id, { importScale: asset.importScale * 0.01 })} title="Zentimeter → Meter">
            ÷100
          </Button>
          <Button variant="ghost" onClick={() => updateAssetSettings(asset.id, { importScale: asset.importScale * 100 })} title="Meter → Zentimeter">
            ×100
          </Button>
        </Row>
        <Row label="Drehung" title="Zusätzliche Drehung in Grad (X, Y, Z)">
          <Vec3Field value={asset.importRotation} step={5} precision={1} onChange={(importRotation) => updateAssetSettings(asset.id, { importRotation })} />
        </Row>
        <div className="inline-actions">
          <Button variant="ghost" onClick={() => updateAssetSettings(asset.id, { importRotation: [-90, 0, 0] })} title="Für Modelle, deren Hochachse Z ist">
            Z-oben → Y-oben
          </Button>
          <Button variant="ghost" onClick={() => updateAssetSettings(asset.id, { importRotation: [0, 180, 0] })} title="Modell blickt in die falsche Richtung">
            Um 180° wenden
          </Button>
          <Button variant="ghost" onClick={() => updateAssetSettings(asset.id, { importRotation: [0, 0, 0], importScale: 1 })}>
            Zurücksetzen
          </Button>
        </div>
        <div className="note">Die Korrektur wirkt auf eine Hülle um das Modell. Skelett, Hautgewichte und Animationen bleiben unverändert.</div>
      </Section>

      <Section title="Schatten" id="asset-shadow" defaultOpen={false}>
        <Row label="Schatten">
          <Toggle
            checked={node.castShadow}
            label="wirft"
            onChange={(v) =>
              updateNode<AssetNode>(node.id, 'Schatten ändern', (n) => {
                n.castShadow = v;
              })
            }
          />
          <Toggle
            checked={node.receiveShadow}
            label="empfängt"
            onChange={(v) =>
              updateNode<AssetNode>(node.id, 'Schatten ändern', (n) => {
                n.receiveShadow = v;
              })
            }
          />
        </Row>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Licht
// ---------------------------------------------------------------------------

const LIGHT_RANGE: Record<LightKind, { max: number; step: number; unit: string; hint: string }> = {
  directional: { max: 10, step: 0.05, unit: '', hint: 'Beleuchtungsstärke; 2–3 entspricht einem hellen Studiolicht' },
  spot: { max: 1500, step: 5, unit: 'cd', hint: 'Lichtstärke in Candela; nimmt mit dem Abstand quadratisch ab' },
  point: { max: 1000, step: 5, unit: 'cd', hint: 'Lichtstärke in Candela; nimmt mit dem Abstand quadratisch ab' },
};

export function LightSection({ node }: { node: LightNode }) {
  const tone = useChannelTone(node.id, 'intensity');
  const range = LIGHT_RANGE[node.kind];
  const set = (label: string, recipe: (n: LightNode) => void, key: string) => updateNode<LightNode>(node.id, label, recipe as never, `light:${node.id}:${key}`);
  return (
    <Section title="Licht" id="light">
      <Row label="Art">
        <Select<LightKind>
          value={node.kind}
          options={(Object.keys(LIGHT_KIND_LABELS) as LightKind[]).map((k) => ({ value: k, label: LIGHT_KIND_LABELS[k] }))}
          onChange={(kind) =>
            updateNode<LightNode>(node.id, 'Lichtart ändern', (n) => {
              // Die Einheiten unterscheiden sich: sinnvolle Stärke für die neue Art setzen.
              if (n.kind === 'directional' && kind !== 'directional') n.intensity = kind === 'spot' ? 160 : 60;
              if (n.kind !== 'directional' && kind === 'directional') n.intensity = 2.2;
              n.kind = kind;
            })
          }
        />
      </Row>
      <Row label="Farbe">
        <ColorField
          value={node.color}
          onChange={(color) =>
            set(
              'Lichtfarbe ändern',
              (n) => {
                n.color = color;
              },
              'color',
            )
          }
        />
      </Row>
      <ChannelRow nodeId={node.id} channel="intensity" label="Stärke" title={range.hint}>
        <Slider
          value={node.intensity}
          min={0}
          max={range.max}
          step={range.step}
          precision={2}
          unit={range.unit || undefined}
          onChange={(v) => writeChannel('Lichtstärke ändern', node.id, 'intensity', v, `intensity:${node.id}`)}
        />
      </ChannelRow>
      {tone === 'animated' && <div className="note">Die Stärke ist animiert.</div>}
      {node.kind === 'spot' && (
        <>
          <Row label="Kegelwinkel" title="Voller Öffnungswinkel des Lichtkegels">
            <Slider
              value={node.angle}
              min={2}
              max={170}
              step={1}
              precision={0}
              unit="°"
              onChange={(angle) =>
                set(
                  'Kegelwinkel ändern',
                  (n) => {
                    n.angle = angle;
                  },
                  'angle',
                )
              }
            />
          </Row>
          <Row label="Randweichheit">
            <Slider
              value={node.penumbra}
              min={0}
              max={1}
              onChange={(penumbra) =>
                set(
                  'Randweichheit ändern',
                  (n) => {
                    n.penumbra = penumbra;
                  },
                  'penumbra',
                )
              }
            />
          </Row>
        </>
      )}
      {node.kind !== 'directional' && (
        <Row label="Reichweite" title="0 = unbegrenzt">
          <NumberField
            value={node.distance}
            min={0}
            max={500}
            step={0.1}
            precision={2}
            unit="m"
            onChange={(distance) =>
              set(
                'Reichweite ändern',
                (n) => {
                  n.distance = distance;
                },
                'distance',
              )
            }
          />
        </Row>
      )}
      <Row label="Schatten">
        <Toggle
          checked={node.castShadow}
          label="wirft Schatten"
          onChange={(castShadow) =>
            updateNode<LightNode>(node.id, 'Schatten ändern', (n) => {
              n.castShadow = castShadow;
            })
          }
        />
      </Row>
      {node.castShadow && (
        <Row label="Schattenkante" title="Weichheit der Schattenkante (Unschärfe in Zentimetern)">
          <Slider
            value={node.shadowSoftness}
            min={0}
            max={20}
            step={0.5}
            precision={1}
            unit="cm"
            onChange={(shadowSoftness) =>
              set(
                'Schattenkante ändern',
                (n) => {
                  n.shadowSoftness = shadowSoftness;
                },
                'softness',
              )
            }
          />
        </Row>
      )}
      <div className="note">
        {node.kind === 'point'
          ? 'Ein Punktlicht strahlt in alle Richtungen; nur die Position zählt.'
          : 'Das Licht strahlt entlang des Pfeils am Symbol. Mit dem Dreh-Werkzeug (E) lässt es sich ausrichten.'}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Kamera
// ---------------------------------------------------------------------------

export function CameraSection({ node }: { node: CameraNode }) {
  const active = useStore((s) => s.doc.activeCameraId === node.id);
  const toneFov = useChannelTone(node.id, 'fov');
  const toneTarget = useChannelTone(node.id, 'target');
  const set = (label: string, recipe: (n: CameraNode) => void, key: string) => updateNode<CameraNode>(node.id, label, recipe as never, `cam:${node.id}:${key}`);
  const focal = fovToFocalLength(node.fov);

  const fromEditorView = () => {
    const view = getController()?.getEditorView();
    if (!view) return;
    if (node.useTarget) {
      writeChannels('Kamera auf Editoransicht setzen', [
        { nodeId: node.id, channel: 'position', value: [...view.position] },
        { nodeId: node.id, channel: 'target', value: [...view.target] },
      ]);
    } else {
      writeChannels('Kamera auf Editoransicht setzen', [
        { nodeId: node.id, channel: 'position', value: [...view.position] },
        { nodeId: node.id, channel: 'rotation', value: lookAtQuat(view.position, view.target) },
      ]);
    }
  };

  const toEditorView = () => {
    const controller = getController();
    if (!controller) return;
    const position = node.transform.position;
    const target: Vec3 = node.useTarget
      ? node.target
      : (() => {
          const f = rotateVec3(node.transform.rotation, [0, 0, -1]);
          return [position[0] + f[0] * 5, position[1] + f[1] * 5, position[2] + f[2] * 5];
        })();
    controller.applyEditorView({ id: 'tmp', name: 'Kamera', position: [...position], target: [...target], orthographic: false, zoom: node.fov });
    setViewMode('editor');
  };

  return (
    <Section title="Kamera" id="camera">
      <div className="inline-actions">
        {active ? (
          <span className="badge badge-ok">Ausgabekamera</span>
        ) : (
          <Button icon={<Video size={14} />} onClick={() => setActiveCamera(node.id)} title="Diese Kamera bestimmt Vorschau und Export" testId="camera-make-active">
            Als Ausgabekamera verwenden
          </Button>
        )}
        <Button
          icon={<Eye size={14} />}
          onClick={() => {
            if (!active) setActiveCamera(node.id);
            setViewMode('camera');
          }}
          title="Durch diese Kamera blicken (Kameraansicht)"
        >
          Durchblicken
        </Button>
      </div>

      <Row label="Projektion">
        <Segmented<CameraNode['projection']>
          value={node.projection}
          options={[
            { value: 'perspective', label: 'Perspektive' },
            { value: 'orthographic', label: 'Orthografisch' },
          ]}
          onChange={(projection) =>
            updateNode<CameraNode>(node.id, 'Projektion ändern', (n) => {
              n.projection = projection;
            })
          }
        />
      </Row>
      {node.projection === 'perspective' ? (
        <>
          <ChannelRow nodeId={node.id} channel="fov" label="Brennweite" title="Bezogen auf 24 mm Sensorhöhe (Kleinbild-Vollformat quer): f = 12 mm / tan(vertikales Sichtfeld / 2)">
            <Slider
              value={Math.round(focal * 10) / 10}
              min={8}
              max={300}
              step={1}
              precision={1}
              unit="mm"
              onChange={(mm) => writeChannel('Brennweite ändern', node.id, 'fov', focalLengthToFov(mm), `fov:${node.id}`)}
            />
          </ChannelRow>
          <Row label="Sichtfeld" title="Vertikales Sichtfeld in Grad – der im Projekt gespeicherte Wert">
            <NumberField value={node.fov} min={1} max={150} step={0.5} precision={2} unit="° vert." tone={toneFov} testId="camera-fov" onChange={(fov) => writeChannel('Sichtfeld ändern', node.id, 'fov', fov, `fov:${node.id}`)} />
          </Row>
        </>
      ) : (
        <Row label="Bildhöhe" title="Sichtbare Höhe des Bildausschnitts in Metern">
          <NumberField
            value={node.orthoHeight}
            min={0.05}
            max={500}
            step={0.05}
            precision={2}
            unit="m"
            onChange={(orthoHeight) =>
              set(
                'Bildhöhe ändern',
                (n) => {
                  n.orthoHeight = orthoHeight;
                },
                'ortho',
              )
            }
          />
        </Row>
      )}

      <Row label="Zielpunkt" title="Mit Zielpunkt blickt die Kamera immer auf diesen Punkt – praktisch für Kamerafahrten.">
        <Toggle
          checked={node.useTarget}
          label={node.useTarget ? 'Kamera blickt auf den Zielpunkt' : 'frei drehbar'}
          testId="camera-use-target"
          onChange={(useTarget) =>
            updateNode<CameraNode>(node.id, 'Zielpunkt umschalten', (n) => {
              if (useTarget) {
                const f = rotateVec3(n.transform.rotation as [number, number, number, number], [0, 0, -1]);
                const p = n.transform.position;
                n.target = [p[0] + f[0] * 5, p[1] + f[1] * 5, p[2] + f[2] * 5];
                n.roll = 0;
              } else {
                n.transform.rotation = lookAtQuat(n.transform.position as Vec3, n.target as Vec3, n.roll);
              }
              n.useTarget = useTarget;
            })
          }
        />
      </Row>
      {node.useTarget && (
        <>
          <ChannelRow nodeId={node.id} channel="target" label="Ziel" title="Zielpunkt in Weltkoordinaten (Meter)">
            <Vec3Field value={node.target} step={0.01} precision={3} tone={toneTarget} testId="camera-target" onChange={(v) => writeChannel('Zielpunkt ändern', node.id, 'target', v, `target:${node.id}`)} />
          </ChannelRow>
          <Row label="Rollen" title="Neigung um die Blickachse">
            <Slider
              value={node.roll}
              min={-180}
              max={180}
              step={0.5}
              precision={1}
              unit="°"
              onChange={(roll) =>
                set(
                  'Kamera rollen',
                  (n) => {
                    n.roll = roll;
                  },
                  'roll',
                )
              }
            />
          </Row>
        </>
      )}
      <Row label="Sichtweite" title="Nahe und ferne Grenze des dargestellten Bereichs">
        <NumberField
          label="nah"
          value={node.near}
          min={0.001}
          max={100}
          step={0.01}
          precision={3}
          unit="m"
          onChange={(near) =>
            set(
              'Sichtweite ändern',
              (n) => {
                n.near = Math.min(near, n.far - 0.01);
              },
              'near',
            )
          }
        />
        <NumberField
          label="fern"
          value={node.far}
          min={1}
          max={10000}
          step={1}
          precision={1}
          unit="m"
          onChange={(far) =>
            set(
              'Sichtweite ändern',
              (n) => {
                n.far = Math.max(far, n.near + 0.01);
              },
              'far',
            )
          }
        />
      </Row>
      <div className="sub-label">Abgleich mit der Editoransicht</div>
      <div className="inline-actions">
        <Button onClick={fromEditorView} title="Kamera an die Stelle und Blickrichtung der freien Editoransicht setzen" testId="camera-from-view">
          Kamera ← Editoransicht
        </Button>
        <Button onClick={toEditorView} title="Die freie Editoransicht auf den Standpunkt dieser Kamera setzen">
          Editoransicht ← Kamera
        </Button>
      </div>
      <div className="note">
        Die freie Editoransicht und die Ausgabekamera sind getrennt: Drehen und Zoomen im Editor verändert den Bildausschnitt nicht. Auflösung und Seitenverhältnis stehen unter „Ausgabe“ (nichts
        auswählen).
      </div>
    </Section>
  );
}
