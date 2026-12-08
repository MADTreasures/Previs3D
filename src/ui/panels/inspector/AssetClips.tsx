import { ArrowDown, ArrowUp, Layers, Trash2 } from 'lucide-react';
import type { AssetNode, AssetRecord, ClipPlayback } from '../../../core/types';
import { MAX_CLIP_LAYERS, clipDurationLimit, clipFadeIn, clipFadeOut, clipWeight, makeClipLayer } from '../../../core/animation/clips';
import { updateNode, useStore } from '../../../state/store';
import { Button, IconButton, NumberField, Row, Section, Select, Slider, Toggle } from '../../components/controls';

/** Schreibt Änderungen an einer Clip-Ebene: Index 0 = Grundclip, sonst clipLayers[Index − 1]. */
function patchLayer(nodeId: string, index: number, patch: Partial<ClipPlayback>, key: string): void {
  updateNode<AssetNode>(
    nodeId,
    'Clip-Wiedergabe ändern',
    (n) => {
      const layer = index === 0 ? n.playback : n.clipLayers[index - 1];
      if (layer) Object.assign(layer, patch);
    },
    `playback:${nodeId}:${index}:${key}`,
  );
}

function ClipFields({ node, asset, index, layer }: { node: AssetNode; asset: AssetRecord; index: number; layer: ClipPlayback }) {
  // Der Grundclip behält seine bisherigen Kennungen, weitere Ebenen heißen layer-<n>-…
  const id = (name: string) => (index === 0 ? `clip-${name}` : `layer-${index - 1}-${name}`);
  const set = (patch: Partial<ClipPlayback>, key: string) => patchLayer(node.id, index, patch, key);
  const clip = asset.clips.find((c) => c.name === layer.clip) ?? null;
  const limit = clipDurationLimit(layer);
  const natural = clip && layer.speed > 0 ? clip.duration / layer.speed : 0;
  return (
    <>
      <Row label="Clip">
        <Select<string>
          value={layer.clip ?? ''}
          testId={id('select')}
          options={[{ value: '', label: index === 0 ? 'Kein Clip (Ruhepose)' : 'Kein Clip' }, ...asset.clips.map((c) => ({ value: c.name, label: `${c.name} · ${c.duration.toFixed(2)} s` }))]}
          onChange={(value) => set({ clip: value || null }, 'clip')}
        />
      </Row>
      <Row label="Startzeit" title="Zeitpunkt auf der Timeline, an dem der Clip beginnt">
        <NumberField value={layer.start} min={-600} max={600} step={0.05} precision={3} unit="s" disabled={!clip} testId={id('start')} onChange={(start) => set({ start }, 'start')} />
      </Row>
      <Row label="Tempo" title="1 = Originalgeschwindigkeit">
        <Slider value={layer.speed} min={0} max={4} step={0.05} precision={2} disabled={!clip} testId={id('speed')} onChange={(speed) => set({ speed }, 'speed')} />
      </Row>
      <Row label="Wiederholen">
        <Toggle checked={layer.loop} disabled={!clip} onChange={(loop) => set({ loop }, 'loop')} label={layer.loop ? 'Schleife' : 'einmal, dann letztes Bild halten'} testId={id('loop')} />
      </Row>
      <Row label="Gewicht" title="Anteil dieses Clips an der Mischung: 1 = bestimmt die Bewegung vollständig, 0 = wirkt nicht">
        <Slider value={clipWeight(layer)} min={0} max={1} step={0.01} precision={2} disabled={!clip} testId={id('weight')} onChange={(weight) => set({ weight }, 'weight')} />
      </Row>
      <Row label="Blenden" title="Einblenden ab der Startzeit und Ausblenden vor dem Ende, jeweils in Sekunden (0 = harter Wechsel)">
        <NumberField label="ein" value={clipFadeIn(layer)} min={0} max={600} step={0.05} precision={2} unit="s" disabled={!clip} testId={id('fadein')} onChange={(fadeIn) => set({ fadeIn }, 'fadeIn')} />
        <NumberField label="aus" value={clipFadeOut(layer)} min={0} max={600} step={0.05} precision={2} unit="s" disabled={!clip} testId={id('fadeout')} onChange={(fadeOut) => set({ fadeOut }, 'fadeOut')} />
      </Row>
      <Row label="Dauer" title="Wie lange der Clip auf der Timeline wirkt. Ohne Begrenzung: ganze Cliplänge, bei Schleife ohne Ende.">
        <Toggle
          checked={limit !== null}
          disabled={!clip}
          label="begrenzen"
          testId={id('limit')}
          onChange={(on) => set({ duration: on ? Math.max(0.1, Math.round((natural || 1) * 1000) / 1000) : null }, 'limit')}
        />
        {limit !== null && <NumberField value={limit} min={0} max={600} step={0.05} precision={3} unit="s" disabled={!clip} testId={id('duration')} onChange={(duration) => set({ duration }, 'duration')} />}
      </Row>
    </>
  );
}

/** Abschnitt „Animationsclips“: Grundclip und weitere Clips, die darüber ein- und ausgeblendet werden. */
export function AssetClipsSection({ node, asset }: { node: AssetNode; asset: AssetRecord }) {
  const time = useStore((s) => s.time);
  const layers = node.clipLayers;

  const addLayer = () => {
    const other = asset.clips.find((c) => c.name !== node.playback.clip) ?? asset.clips[0];
    updateNode<AssetNode>(node.id, 'Clip hinzufügen', (n) => {
      if (n.clipLayers.length >= MAX_CLIP_LAYERS) return;
      n.clipLayers.push(makeClipLayer({ clip: other?.name ?? null, start: Math.round(time * 1000) / 1000 }));
    });
  };
  const removeLayer = (i: number) =>
    updateNode<AssetNode>(node.id, 'Clip entfernen', (n) => {
      n.clipLayers.splice(i, 1);
    });
  const moveLayer = (i: number, by: number) =>
    updateNode<AssetNode>(node.id, 'Clip-Reihenfolge ändern', (n) => {
      const j = i + by;
      if (j < 0 || j >= n.clipLayers.length) return;
      const [layer] = n.clipLayers.splice(i, 1);
      n.clipLayers.splice(j, 0, layer);
    });

  return (
    <Section title={layers.length > 0 ? 'Animationsclips' : 'Animationsclip'} id="asset-clip">
      {asset.clips.length === 0 ? (
        <div className="note">Dieses Modell enthält keine Animationsclips.</div>
      ) : (
        <>
          <ClipFields node={node} asset={asset} index={0} layer={node.playback} />
          {layers.map((layer, i) => (
            <div key={layer.id} className="clip-layer" data-testid="clip-layer">
              <div className="clip-layer-head">
                <Layers size={13} />
                <span>Clip {i + 2} · liegt über {i === 0 ? 'dem Grundclip' : `Clip ${i + 1}`}</span>
                <span className="spacer" />
                <IconButton icon={<ArrowUp size={13} />} label="Im Stapel nach oben (wirkt später, überschreibt mehr)" disabled={i === layers.length - 1} onClick={() => moveLayer(i, 1)} tip="left" testId={`layer-${i}-up`} />
                <IconButton icon={<ArrowDown size={13} />} label="Im Stapel nach unten" disabled={i === 0} onClick={() => moveLayer(i, -1)} tip="left" testId={`layer-${i}-down`} />
                <IconButton icon={<Trash2 size={13} />} label="Diesen Clip entfernen" danger onClick={() => removeLayer(i)} tip="left" testId={`layer-${i}-remove`} />
              </div>
              <ClipFields node={node} asset={asset} index={i + 1} layer={layer} />
            </div>
          ))}
          <div className="inline-actions">
            <Button icon={<Layers size={14} />} disabled={layers.length >= MAX_CLIP_LAYERS} onClick={addLayer} title="Einen weiteren Clip über den bisherigen legen und ein- bzw. ausblenden" testId="clip-add-layer">
              Clip überblenden
            </Button>
          </div>
          <div className="note">
            {layers.length > 0
              ? 'Die Clips liegen übereinander: Ein Clip weiter oben überschreibt mit seinem Gewicht die Bewegung darunter – nur für die Knochen, die er selbst bewegt. Über „Blenden“ geht eine Bewegung weich in die nächste über; die Balken in der Timeline lassen sich ziehen.'
              : 'Der Clip bewegt nur die inneren Knochen des Modells und wird an jedem Zeitpunkt exakt ausgewertet – beim Scrubben wie beim Export. Position, Drehung und Skalierung des Objekts kommen aus dem Editor bzw. aus Keyframes; beides überschreibt sich nicht.'}
          </div>
        </>
      )}
    </Section>
  );
}
