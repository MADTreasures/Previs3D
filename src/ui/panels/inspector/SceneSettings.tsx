import { useMemo, useState } from 'react';
import { Bookmark, Trash2 } from 'lucide-react';
import type { AspectPreset, DisplayMode, EnvironmentSettings, QualityLevel, ToneMappingMode } from '../../../core/types';
import { ID_PREFIX, newId } from '../../../core/ids';
import { getController } from '../../../state/project';
import { setActiveCamera, setViewMode, updateDoc, useStore } from '../../../state/store';
import { Button, ColorField, IconButton, NumberField, Row, Section, Segmented, Select, Slider, TextField, Toggle } from '../../components/controls';

export const RESOLUTION_PRESETS: Record<Exclude<AspectPreset, 'custom'>, [number, number][]> = {
  '16:9': [
    [832, 480],
    [1024, 576],
    [1280, 720],
    [1920, 1080],
    [3840, 2160],
  ],
  '9:16': [
    [480, 832],
    [576, 1024],
    [720, 1280],
    [1080, 1920],
  ],
  '1:1': [
    [512, 512],
    [768, 768],
    [1024, 1024],
    [1536, 1536],
  ],
};

const ASPECT_RATIO: Record<Exclude<AspectPreset, 'custom'>, number> = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 };

const even = (v: number) => Math.max(16, Math.round(v / 2) * 2);

/**
 * Beschriftung einer Vorgabe. Einige gängige Größen für Videomodelle (832 × 480, 480 × 832)
 * treffen das Seitenverhältnis nur annähernd; das steht dann dabei.
 */
function presetLabel(width: number, height: number, aspect: Exclude<AspectPreset, 'custom'>): string {
  const exact = Math.abs(width / height - ASPECT_RATIO[aspect]) < 0.005;
  return exact ? `${width} × ${height}` : `${width} × ${height} (≈ ${aspect})`;
}

export function OutputSection() {
  const output = useStore((s) => s.doc.output);
  const presets = output.aspect === 'custom' ? [] : RESOLUTION_PRESETS[output.aspect];
  const presetValue = presets.some(([w, h]) => w === output.width && h === output.height) ? `${output.width}x${output.height}` : '';
  const divisible = output.width % 8 === 0 && output.height % 8 === 0;

  const setSize = (width: number, height: number, key: string) =>
    updateDoc(
      'Auflösung ändern',
      (d) => {
        d.output.width = Math.min(8192, Math.max(16, Math.round(width)));
        d.output.height = Math.min(8192, Math.max(16, Math.round(height)));
      },
      `output:${key}`,
    );

  return (
    <Section title="Ausgabe" id="output">
      <Row label="Bildformat" title="Seitenverhältnis der exportierten Bilder">
        <Segmented<AspectPreset>
          value={output.aspect}
          options={[
            { value: '16:9', label: '16:9' },
            { value: '9:16', label: '9:16' },
            { value: '1:1', label: '1:1' },
            { value: 'custom', label: 'Frei' },
          ]}
          onChange={(aspect) =>
            updateDoc('Seitenverhältnis ändern', (d) => {
              d.output.aspect = aspect;
              if (aspect !== 'custom') {
                // Die bisherige Bildhöhe (bzw. -breite) möglichst beibehalten.
                const list = RESOLUTION_PRESETS[aspect];
                const short = Math.min(d.output.width, d.output.height);
                const best = list.reduce((a, b) => (Math.abs(Math.min(b[0], b[1]) - short) < Math.abs(Math.min(a[0], a[1]) - short) ? b : a));
                d.output.width = best[0];
                d.output.height = best[1];
              }
            })
          }
        />
      </Row>
      {presets.length > 0 && (
        <Row label="Vorgabe">
          <Select<string>
            value={presetValue}
            testId="resolution-preset"
            options={[...(presetValue ? [] : [{ value: '', label: 'Eigene Größe' }]), ...presets.map(([w, h]) => ({ value: `${w}x${h}`, label: presetLabel(w, h, output.aspect as Exclude<AspectPreset, 'custom'>) }))]}
            onChange={(value) => {
              const [w, h] = value.split('x').map(Number);
              if (w && h) setSize(w, h, 'preset');
            }}
          />
        </Row>
      )}
      <Row label="Auflösung" title="Größe der exportierten Bilder in Pixeln – unabhängig von der Größe des Editorfensters">
        <NumberField
          label="B"
          value={output.width}
          min={16}
          max={8192}
          step={2}
          precision={0}
          integer
          unit="px"
          testId="output-width"
          onChange={(w) => (output.aspect === 'custom' ? setSize(w, output.height, 'w') : setSize(even(w), even(w / ASPECT_RATIO[output.aspect]), 'w'))}
        />
        <NumberField
          label="H"
          value={output.height}
          min={16}
          max={8192}
          step={2}
          precision={0}
          integer
          unit="px"
          testId="output-height"
          onChange={(h) => (output.aspect === 'custom' ? setSize(output.width, h, 'h') : setSize(even(h * ASPECT_RATIO[output.aspect]), even(h), 'h'))}
        />
      </Row>
      {!divisible && <div className="note warn">Hinweis: Viele Videomodelle erwarten Kantenlängen, die durch 8 oder 16 teilbar sind.</div>}
      <div className="note">Der helle Rahmen in der Kameraansicht zeigt exakt diesen Ausschnitt. Die Ansicht im Editor darf beliebig groß oder klein sein.</div>
    </Section>
  );
}

function CameraViewsSection() {
  const nodes = useStore((s) => s.doc.nodes);
  const cameras = useMemo(() => Object.values(nodes).filter((n) => n.type === 'camera'), [nodes]);
  const activeCameraId = useStore((s) => s.doc.activeCameraId);
  const savedViews = useStore((s) => s.doc.editor.savedViews);
  const [name, setName] = useState('');

  const saveView = () => {
    const view = getController()?.getEditorView();
    if (!view) return;
    updateDoc('Ansicht speichern', (d) => {
      d.editor.savedViews.push({ ...view, id: newId(ID_PREFIX.view), name: name.trim() || `Ansicht ${d.editor.savedViews.length + 1}` });
    });
    setName('');
  };

  return (
    <Section title="Kameras und Ansichten" id="views">
      <Row label="Ausgabekamera" title="Diese Kamera bestimmt Vorschau und Export">
        {cameras.length === 0 ? (
          <span className="note">Noch keine Kamera – links unter „Licht/Kamera“ hinzufügen.</span>
        ) : (
          <Select<string> value={activeCameraId ?? ''} testId="active-camera" options={cameras.map((c) => ({ value: c.id, label: c.name }))} onChange={(id) => setActiveCamera(id)} />
        )}
      </Row>
      <div className="sub-label">Gespeicherte Editoransichten</div>
      <Row className="is-wide">
        <TextField value={name} onChange={setName} placeholder="Name der Ansicht" />
        <Button icon={<Bookmark size={14} />} onClick={saveView} testId="save-view">
          Merken
        </Button>
      </Row>
      {savedViews.length === 0 && <div className="note">Merkt Standpunkt und Blickrichtung der freien Editoransicht, um später dorthin zurückzuspringen.</div>}
      {savedViews.map((view) => (
        <div key={view.id} className="list-item" data-testid="saved-view">
          <span title={view.name}>{view.name}</span>
          <Button
            variant="ghost"
            onClick={() => {
              setViewMode('editor');
              getController()?.applyEditorView(view);
            }}
          >
            Anzeigen
          </Button>
          <IconButton
            icon={<Trash2 size={13} />}
            label="Ansicht löschen"
            danger
            tip="left"
            onClick={() =>
              updateDoc('Ansicht löschen', (d) => {
                d.editor.savedViews = d.editor.savedViews.filter((v) => v.id !== view.id);
              })
            }
          />
        </div>
      ))}
    </Section>
  );
}

function EnvironmentSection() {
  const env = useStore((s) => s.doc.environment);
  const set = (label: string, recipe: (e: EnvironmentSettings) => void, key: string) => updateDoc(label, (d) => recipe(d.environment as EnvironmentSettings), `env:${key}`);
  return (
    <Section title="Umgebung" id="environment">
      <Row label="Hintergrund">
        <Segmented<'color' | 'gradient'>
          value={env.background.mode}
          options={[
            { value: 'gradient', label: 'Verlauf' },
            { value: 'color', label: 'Farbe' },
          ]}
          onChange={(mode) =>
            set(
              'Hintergrund ändern',
              (e) => {
                e.background.mode = mode;
              },
              'bgmode',
            )
          }
        />
      </Row>
      {env.background.mode === 'color' ? (
        <Row label="Farbe">
          <ColorField
            value={env.background.color}
            onChange={(color) =>
              set(
                'Hintergrund ändern',
                (e) => {
                  e.background.color = color;
                },
                'bg',
              )
            }
          />
        </Row>
      ) : (
        <>
          <Row label="Oben">
            <ColorField
              value={env.background.colorTop}
              onChange={(color) =>
                set(
                  'Hintergrund ändern',
                  (e) => {
                    e.background.colorTop = color;
                  },
                  'bgtop',
                )
              }
            />
          </Row>
          <Row label="Unten">
            <ColorField
              value={env.background.colorBottom}
              onChange={(color) =>
                set(
                  'Hintergrund ändern',
                  (e) => {
                    e.background.colorBottom = color;
                  },
                  'bgbottom',
                )
              }
            />
          </Row>
        </>
      )}
      <Row label="Studiolicht" title="Weiches Umgebungslicht und Reflexionen aus einer neutralen Studio-Umgebung">
        <Slider
          value={env.envIntensity}
          min={0}
          max={2}
          onChange={(v) =>
            set(
              'Studiolicht ändern',
              (e) => {
                e.envIntensity = v;
              },
              'env',
            )
          }
        />
      </Row>
      <Row label="Grundhelligkeit" title="Gleichmäßiges Licht von oben (Himmel) und unten (Boden)">
        <Slider
          value={env.ambientIntensity}
          min={0}
          max={2}
          onChange={(v) =>
            set(
              'Grundhelligkeit ändern',
              (e) => {
                e.ambientIntensity = v;
              },
              'ambient',
            )
          }
        />
      </Row>
      <Row label="Boden">
        <Select<EnvironmentSettings['ground']['mode']>
          value={env.ground.mode}
          options={[
            { value: 'solid', label: 'Sichtbarer Boden' },
            { value: 'shadow', label: 'Nur Schatten (unsichtbar)' },
            { value: 'none', label: 'Kein Boden' },
          ]}
          onChange={(mode) =>
            set(
              'Boden ändern',
              (e) => {
                e.ground.mode = mode;
              },
              'ground',
            )
          }
        />
      </Row>
      {env.ground.mode === 'solid' && (
        <>
          <Row label="Bodenfarbe">
            <ColorField
              value={env.ground.color}
              onChange={(color) =>
                set(
                  'Boden ändern',
                  (e) => {
                    e.ground.color = color;
                  },
                  'groundcolor',
                )
              }
            />
          </Row>
          <Row label="Bodenrauheit">
            <Slider
              value={env.ground.roughness}
              min={0}
              max={1}
              onChange={(v) =>
                set(
                  'Boden ändern',
                  (e) => {
                    e.ground.roughness = v;
                  },
                  'groundrough',
                )
              }
            />
          </Row>
        </>
      )}
      {env.ground.mode !== 'none' && (
        <Row label="Bodengröße" title="Kantenlänge der Bodenfläche; zum Rand hin läuft sie weich aus">
          <NumberField
            value={env.ground.size}
            min={2}
            max={2000}
            step={1}
            precision={0}
            unit="m"
            onChange={(v) =>
              set(
                'Boden ändern',
                (e) => {
                  e.ground.size = v;
                },
                'groundsize',
              )
            }
          />
        </Row>
      )}
    </Section>
  );
}

function RenderSection() {
  const render = useStore((s) => s.doc.render);
  return (
    <Section title="Darstellung" id="render">
      <Row label="Modus" title="Der Ton-Modus zeigt alle Objekte in einem neutralen Material – gut zum Beurteilen von Form und Licht.">
        <Segmented<DisplayMode>
          value={render.displayMode}
          options={[
            { value: 'original', label: 'Originalmaterial' },
            { value: 'clay', label: 'Ton (neutral)' },
          ]}
          onChange={(displayMode) =>
            updateDoc('Darstellung ändern', (d) => {
              d.render.displayMode = displayMode;
            })
          }
        />
      </Row>
      {render.displayMode === 'clay' && (
        <Row label="Tonfarbe">
          <ColorField
            value={render.clayColor}
            onChange={(clayColor) =>
              updateDoc(
                'Tonfarbe ändern',
                (d) => {
                  d.render.clayColor = clayColor;
                },
                'render:clay',
              )
            }
          />
        </Row>
      )}
      <Row label="Qualität" title="Kantenglättung, Schattenauflösung und Bildschärfe der Ansicht">
        <Segmented<QualityLevel>
          value={render.quality}
          options={[
            { value: 'draft', label: 'Entwurf', title: 'Schnell: ohne Kantenglättung, kleine Schattenkarten' },
            { value: 'standard', label: 'Standard', title: '4-fache Kantenglättung' },
            { value: 'high', label: 'Hoch', title: '8-fache Kantenglättung, große Schattenkarten' },
          ]}
          onChange={(quality) =>
            updateDoc('Qualität ändern', (d) => {
              d.render.quality = quality;
            })
          }
        />
      </Row>
      <Row label="Tonwerte" title="Umrechnung der Helligkeiten für die Anzeige (nur RGB; Datenbilder bleiben unbearbeitet)">
        <Select<ToneMappingMode>
          value={render.toneMapping}
          options={[
            { value: 'neutral', label: 'Neutral (farbtreu)' },
            { value: 'agx', label: 'AgX (weiche Lichter)' },
            { value: 'aces', label: 'ACES (filmisch)' },
            { value: 'none', label: 'Ohne (linear abgeschnitten)' },
          ]}
          onChange={(toneMapping) =>
            updateDoc('Tonwerte ändern', (d) => {
              d.render.toneMapping = toneMapping;
            })
          }
        />
      </Row>
      <Row label="Belichtung">
        <Slider
          value={render.exposure}
          min={0.1}
          max={4}
          step={0.05}
          onChange={(exposure) =>
            updateDoc(
              'Belichtung ändern',
              (d) => {
                d.render.exposure = exposure;
              },
              'render:exposure',
            )
          }
        />
      </Row>
      <Row label="Schatten">
        <Toggle
          checked={render.shadows}
          label="Lichtschatten"
          onChange={(shadows) =>
            updateDoc('Schatten ändern', (d) => {
              d.render.shadows = shadows;
            })
          }
        />
        <Toggle
          checked={render.contactShadows}
          label="Kontaktschatten"
          title="Weicher Schatten direkt unter Objekten – zeigt den Bodenkontakt"
          onChange={(contactShadows) =>
            updateDoc('Schatten ändern', (d) => {
              d.render.contactShadows = contactShadows;
            })
          }
        />
      </Row>
    </Section>
  );
}

export function SceneSettings() {
  const nodeCount = useStore((s) => Object.keys(s.doc.nodes).length);
  return (
    <>
      <div className="inspector-head">
        <div className="inspector-title">
          <b>Szene und Ausgabe</b>
        </div>
        <div className="inspector-type">Nichts ausgewählt · {nodeCount} Elemente in der Szene. Ein Objekt anklicken, um seine Eigenschaften zu bearbeiten.</div>
      </div>
      <OutputSection />
      <CameraViewsSection />
      <EnvironmentSection />
      <RenderSection />
    </>
  );
}
