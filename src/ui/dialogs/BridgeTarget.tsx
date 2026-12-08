import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CircleCheck, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import { BridgeClient, BridgeFailure, describeBridgeError, type BridgeSetInfo, type BridgeStatus } from '../../bridge/client';
import { DEFAULT_BRIDGE_ADDRESS, DEFAULT_BRIDGE_CHANNEL, channelSlug, getBridgeSettings, subscribeBridgeSettings, updateBridgeSettings } from '../../bridge/settings';
import { Button, Row, TextField, Toggle } from '../components/controls';

/**
 * Exportziel „ComfyUI“ im Exportdialog: Adresse, Kanal und Zugangsschlüssel der Verbindung zum
 * Custom-Node-Paket „Previs Bridge“, dazu der Verbindungsstatus mit dem Stand, den ComfyUI
 * gerade vom gewählten Kanal hat.
 */

export type BridgeCheck =
  | { state: 'checking' }
  | { state: 'ok'; status: BridgeStatus; base: string }
  | { state: 'error'; code: string; message: string };

/** Fragt den Bridge-Server ab – nach jeder Änderung der Verbindung kurz verzögert, sonst auf Wunsch. */
function useBridgeCheck(address: string, token: string, refreshKey: string): { check: BridgeCheck; recheck: () => void } {
  const [check, setCheck] = useState<BridgeCheck>({ state: 'checking' });
  const latest = useRef(0);

  const run = useCallback(async () => {
    const ticket = ++latest.current;
    setCheck({ state: 'checking' });
    let result: BridgeCheck;
    try {
      const client = new BridgeClient({ address, token });
      result = { state: 'ok', status: await client.status(), base: client.base };
    } catch (error) {
      result = { state: 'error', code: error instanceof BridgeFailure ? error.code : 'fehler', message: describeBridgeError(error) };
    }
    if (ticket === latest.current) setCheck(result);
  }, [address, token]);

  useEffect(() => {
    // Sofort als „wird geprüft“ zeigen: Ein Ergebnis für die vorige Adresse gilt nicht mehr.
    latest.current++;
    setCheck({ state: 'checking' });
    const timer = window.setTimeout(() => void run(), 250);
    return () => {
      window.clearTimeout(timer);
      latest.current++; // Ein noch laufender Versuch darf das Ergebnis nicht mehr setzen.
    };
  }, [run, refreshKey]);

  return { check, recheck: () => void run() };
}

const de = (value: number, digits = 0): string => value.toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: digits });

/** Kurzbeschreibung eines Stands, z. B. „Stand 000004 · 120 Frames (0–119) · 1280 × 720 · 24 Bilder/s“. */
export function describeBridgeSet(set: BridgeSetInfo): string {
  const frames = set.frames === 1 ? `1 Frame (${set.firstFrame})` : `${de(set.frames)} Frames (${set.firstFrame}–${set.lastFrame})`;
  const parts = [`Stand ${set.revision}`, frames, `${set.width} × ${set.height}`, `${de(set.fps, 3)} Bilder/s`];
  if (set.cameras.length > 1) parts.push(`${set.cameras.length} Kameras`);
  return parts.join(' · ');
}

export function BridgeTarget({ startLabel, refreshKey }: { startLabel: string; refreshKey: string }) {
  const bridge = useSyncExternalStore(subscribeBridgeSettings, getBridgeSettings);
  const slug = channelSlug(bridge.channel);
  const { check, recheck } = useBridgeCheck(bridge.address, bridge.token, refreshKey);

  const status = check.state === 'ok' ? check.status : null;
  const current = status?.channels.find((entry) => entry.name === slug) ?? null;
  const others = status ? status.channels.filter((entry) => entry.name !== slug).map((entry) => `„${entry.name}“`) : [];
  const host = status?.comfyui;

  return (
    <div className="bridge-target" data-testid="bridge-target">
      <Row label="Adresse" title="Adresse des Bridge-Servers. Sie steht beim Start von ComfyUI im Protokoll.">
        <TextField value={bridge.address} placeholder={DEFAULT_BRIDGE_ADDRESS} testId="bridge-address" onChange={(address) => updateBridgeSettings({ address })} />
      </Row>
      <Row label="Kanal" title="Kanäle trennen mehrere Szenen oder Projekte. In der Node „Previs Bridge“ denselben Namen eintragen.">
        <TextField value={bridge.channel} placeholder={DEFAULT_BRIDGE_CHANNEL} testId="bridge-channel" onChange={(channel) => updateBridgeSettings({ channel })} />
      </Row>
      <Row label="Schlüssel" title="Zugangsschlüssel – nur nötig, wenn im Paket einer festgelegt ist („token“ in config.json), etwa beim Zugriff über das Netzwerk.">
        <TextField value={bridge.token} placeholder="Zugangsschlüssel – nur falls im Paket festgelegt" secret testId="bridge-token" onChange={(token) => updateBridgeSettings({ token })} />
      </Row>
      <Toggle
        checked={bridge.run}
        label="Nach dem Senden den in ComfyUI geöffneten Workflow ausführen"
        title="ComfyUI muss dazu in einem Browserfenster geöffnet sein, und der Workflow muss eine Node „Previs Bridge“ mit diesem Kanal enthalten. In den Einstellungen von ComfyUI lässt sich das abschalten."
        testId="bridge-run"
        onChange={(run) => updateBridgeSettings({ run })}
      />

      <div className={`callout bridge-status ${check.state === 'ok' ? 'ok' : check.state === 'error' ? 'error' : ''}`} data-testid="bridge-status" data-state={check.state} data-code={check.state === 'error' ? check.code : undefined}>
        {check.state === 'ok' ? <CircleCheck size={14} /> : check.state === 'error' ? <TriangleAlert size={14} /> : <LoaderCircle size={14} className="spin" />}
        <div>
          {check.state === 'checking' && 'Die Verbindung wird geprüft …'}
          {check.state === 'error' && check.message}
          {status && (
            <>
              <strong>Verbunden</strong> mit Previs Bridge {status.bridge.version}
              {host?.running ? ` in ComfyUI${host.version ? ` ${host.version}` : ''}` : ' (ohne ComfyUI gestartet)'}.
              <div data-testid="bridge-channel-state" data-revision={current?.revision ?? ''}>
                {current
                  ? `Kanal „${slug}“: ${describeBridgeSet(current)}${current.project ? ` · Projekt „${current.project}“` : ''}.`
                  : `Im Kanal „${slug}“ liegt noch kein Stand – die erste Übertragung legt ihn an.${others.length > 0 ? ` Vorhandene Kanäle: ${others.join(', ')}.` : ''}`}
              </div>
              {status.tokenRequired && bridge.token === '' && <div className="note warn">Der Bridge-Server verlangt zum Senden einen Zugangsschlüssel.</div>}
              {bridge.run && host?.running && host.clients === 0 && (
                <div className="note warn">Derzeit ist kein ComfyUI-Fenster geöffnet – ohne geöffnetes Fenster kann der Workflow nicht automatisch starten.</div>
              )}
            </>
          )}
          <div className="inline-row">
            <Button icon={<RefreshCw size={13} />} disabled={check.state === 'checking'} onClick={recheck} testId="bridge-check">
              Verbindung prüfen
            </Button>
          </div>
        </div>
      </div>

      <div className="note">
        „{startLabel}“ rendert die gewählten Durchläufe und überträgt sie als neuen Stand des Kanals{slug !== bridge.channel.trim() ? <> (Schreibweise in ComfyUI: <code>{slug}</code>)</> : null}. In ComfyUI
        liefert ihn die Node <b>Previs Bridge</b> beim nächsten Lauf des Workflows; ein Lauf, der schon eingereiht ist, behält seinen Stand. Einrichtung: <code>comfyui/previs_bridge/LIESMICH.md</code>
      </div>
    </div>
  );
}
