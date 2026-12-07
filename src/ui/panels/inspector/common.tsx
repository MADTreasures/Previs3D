import { useRef } from 'react';
import type { ChannelId, MaterialSpec, Quat, Vec3 } from '../../../core/types';
import { eulerDegFromQuat, quatAngleDeg, quatFromEulerDeg } from '../../../core/math';
import { channelTone, toggleKeyAtTime, useStore, type ChannelTone } from '../../../state/store';
import { ColorField, Row, Slider, cx } from '../../components/controls';

/** Kleine Raute neben einem animierbaren Wert: zeigt den Keyframe-Zustand und setzt/entfernt Keyframes. */
export function KeyButton({ nodeId, channel, label }: { nodeId: string; channel: ChannelId; label: string }) {
  const tone = useStore((s) => channelTone(s, nodeId, channel));
  const title =
    tone === 'keyed'
      ? `${label}: Keyframe an diesem Zeitpunkt – klicken zum Entfernen`
      : tone === 'pending'
        ? `${label}: geändert, aber noch nicht als Keyframe gespeichert – klicken zum Speichern`
        : tone === 'animated'
          ? `${label}: animiert – klicken, um hier einen Keyframe zu setzen`
          : `${label}: Keyframe am aktuellen Zeitpunkt setzen`;
  return (
    <button
      type="button"
      className={cx('key-btn', tone && `tone-${tone}`)}
      title={title}
      aria-label={title}
      data-testid={`key-${channel}`}
      data-tone={tone ?? 'none'}
      onClick={() => toggleKeyAtTime(nodeId, channel)}
    >
      <span />
    </button>
  );
}

export function useChannelTone(nodeId: string, channel: ChannelId): ChannelTone {
  return useStore((s) => channelTone(s, nodeId, channel));
}

/** Zeile für einen animierbaren Wert: Etikett, Eingabe und Keyframe-Raute. */
export function ChannelRow({ nodeId, channel, label, children, title }: { nodeId: string; channel: ChannelId; label: string; children: React.ReactNode; title?: string }) {
  return (
    <Row label={label} title={title} className="has-key">
      {children}
      <KeyButton nodeId={nodeId} channel={channel} label={label} />
    </Row>
  );
}

/**
 * Euler-Winkel bleiben während der Eingabe stabil: Solange die gespeicherte Drehung zur
 * zuletzt eingegebenen Winkelkombination passt, wird diese angezeigt (keine Sprünge durch
 * die Mehrdeutigkeit der Euler-Darstellung).
 */
export function useStableEuler(key: string, rotation: Quat): { euler: Vec3; toQuat: (euler: Vec3) => Quat } {
  const cache = useRef<{ key: string; euler: Vec3 } | null>(null);
  let euler: Vec3;
  if (cache.current && cache.current.key === key && quatAngleDeg(quatFromEulerDeg(...cache.current.euler), rotation) < 0.02) {
    euler = cache.current.euler;
  } else {
    euler = eulerDegFromQuat(rotation).map((v) => Math.round(v * 1000) / 1000) as Vec3;
    cache.current = { key, euler };
  }
  return {
    euler,
    toQuat: (next) => {
      cache.current = { key, euler: next };
      return quatFromEulerDeg(next[0], next[1], next[2]);
    },
  };
}

/** Gemeinsame Materialeinstellungen für Formen, Requisiten und Figuren. */
export function MaterialFields({ material, onChange }: { material: MaterialSpec; onChange: (patch: Partial<MaterialSpec>, key: string) => void }) {
  return (
    <>
      <Row label="Farbe">
        <ColorField value={material.color} testId="material-color" onChange={(color) => onChange({ color }, 'color')} />
      </Row>
      <Row label="Rauheit" title="0 = spiegelnd glatt, 1 = matt">
        <Slider value={material.roughness} min={0} max={1} onChange={(roughness) => onChange({ roughness }, 'roughness')} />
      </Row>
      <Row label="Metall" title="0 = Kunststoff/Stein/Holz, 1 = Metall">
        <Slider value={material.metalness} min={0} max={1} onChange={(metalness) => onChange({ metalness }, 'metalness')} />
      </Row>
      <Row label="Deckkraft" title="1 = undurchsichtig">
        <Slider value={material.opacity} min={0.05} max={1} onChange={(opacity) => onChange({ opacity }, 'opacity')} />
      </Row>
      <Row label="Leuchten" title="Selbstleuchten des Materials">
        <Slider value={material.emissiveIntensity} min={0} max={5} step={0.05} onChange={(emissiveIntensity) => onChange({ emissiveIntensity }, 'emissiveIntensity')} />
      </Row>
      {material.emissiveIntensity > 0 && (
        <Row label="Leuchtfarbe">
          <ColorField value={material.emissive} onChange={(emissive) => onChange({ emissive }, 'emissive')} />
        </Row>
      )}
    </>
  );
}
