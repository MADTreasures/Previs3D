import { useSyncExternalStore } from 'react';
import { CircleCheck, CircleSlash, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import { getLinkState, reconnectLink, subscribeLink, type LinkActivity, type LinkState } from '../../mcp/link';
import { DEFAULT_LINK_ADDRESS } from '../../mcp/protocol';
import { getMcpSettings, parseLinkAddress, subscribeMcpSettings, updateMcpSettings } from '../../mcp/settings';
import { setDialog } from '../../state/store';
import { Button, Dialog, Row, TextField, Toggle } from '../components/controls';

/**
 * Dialog „KI-Anbindung (MCP)“: schaltet die Verbindung zum MCP-Server ein, zeigt ihren Zustand
 * und die zuletzt ausgeführten Aufträge von ChatGPT oder Claude.
 */

const time = (at: number): string => new Date(at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const duration = (ms: number | undefined): string => {
  if (ms === undefined) return '';
  return ms < 950 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} s`;
};

function Status({ link }: { link: LinkState }) {
  const kind = link.status === 'connected' ? 'ok' : link.status === 'rejected' || link.status === 'invalid' ? 'error' : link.status === 'waiting' || link.status === 'replaced' ? 'warn' : '';
  const icon =
    link.status === 'connected' ? (
      <CircleCheck size={14} />
    ) : link.status === 'off' ? (
      <CircleSlash size={14} />
    ) : link.status === 'connecting' ? (
      <LoaderCircle size={14} className="spin" />
    ) : (
      <TriangleAlert size={14} />
    );
  return (
    <div className={`callout mcp-status ${kind}`} data-testid="mcp-status" data-status={link.status}>
      {icon}
      <div>
        {link.status === 'off' && 'Ausgeschaltet – der Editor nimmt keine Aufträge an.'}
        {link.status === 'connecting' && `Verbindung zu ${link.address} wird aufgebaut …`}
        {link.status === 'connected' && (
          <>
            <strong>Verbunden</strong> mit dem MCP-Server{link.server?.version ? ` ${link.server.version}` : ''} unter {link.address}
            {link.server?.transport ? ` (${link.server.transport === 'http' ? 'HTTP' : link.server.transport})` : ''}.
            {link.server && link.server.relays > 0 && <> {link.server.relays === 1 ? 'Ein weiterer Serverprozess reicht' : `${link.server.relays} weitere Serverprozesse reichen`} Aufträge hierher durch.</>}
            {link.folders && (
              <dl className="kv mcp-folders">
                <dt>Exporte</dt>
                <dd title={link.folders.exports} data-testid="mcp-folder-exports">
                  {link.folders.exports}
                </dd>
                <dt>Projekte</dt>
                <dd title={link.folders.projects} data-testid="mcp-folder-projects">
                  {link.folders.projects}
                </dd>
              </dl>
            )}
          </>
        )}
        {(link.status === 'waiting' || link.status === 'rejected' || link.status === 'replaced' || link.status === 'invalid') && link.message}
        {link.status === 'waiting' && <div className="note">Der nächste Versuch folgt von selbst.</div>}
        {link.status !== 'off' && link.status !== 'connected' && link.status !== 'connecting' && link.status !== 'invalid' && (
          <div className="inline-row">
            <Button icon={<RefreshCw size={13} />} onClick={reconnectLink} testId="mcp-reconnect">
              {link.status === 'replaced' ? 'Verbindung in dieses Fenster holen' : 'Jetzt verbinden'}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function Activity({ entry }: { entry: LinkActivity }) {
  return (
    <li className={`mcp-activity is-${entry.state}`} data-testid="mcp-activity" data-tool={entry.tool} data-state={entry.state}>
      <span className="mcp-activity-time">{time(entry.at)}</span>
      <span className="mcp-activity-title" title={entry.tool}>
        {entry.title}
        {entry.client && <span className="mcp-activity-client"> · {entry.client}</span>}
      </span>
      <span className="mcp-activity-state">{entry.state === 'running' ? 'läuft …' : entry.state === 'ok' ? duration(entry.ms) : 'abgelehnt'}</span>
      {entry.error && <span className="mcp-activity-error">{entry.error}</span>}
    </li>
  );
}

export function McpDialog() {
  const settings = useSyncExternalStore(subscribeMcpSettings, getMcpSettings);
  const link = useSyncExternalStore(subscribeLink, getLinkState);
  const address = parseLinkAddress(settings.address);
  const remote = !('error' in address) && !address.loopback;
  const close = () => setDialog(null);
  return (
    <Dialog
      title="KI-Anbindung (MCP)"
      onClose={close}
      width={680}
      testId="mcp-dialog"
      footer={
        <>
          <span className="note">
            Einrichtung in Claude und ChatGPT: <code>docs/MCP.md</code>
          </span>
          <span className="spacer" />
          <Button variant="primary" onClick={close} testId="mcp-close">
            Schließen
          </Button>
        </>
      }
    >
      <div className="mcp-dialog">
        <p className="note">
          Über den MCP-Server können <b>ChatGPT</b> und <b>Claude</b> diesen Editor lesen und steuern: Szene und Objekte, Posen, Kameras, Animation und Exporte. Jede Änderung erscheint sofort hier und
          steht als eigener Schritt „KI: …“ im Verlauf – mit Strg+Z lässt sie sich zurücknehmen.
        </p>

        <Toggle
          checked={settings.enabled}
          label="Verbindung zum MCP-Server halten"
          title="Solange die Verbindung besteht, führt der Editor die Aufträge aus, die über den MCP-Server hereinkommen. Die Einstellung gilt für diesen Browser."
          testId="mcp-enabled"
          onChange={(enabled) => updateMcpSettings({ enabled })}
        />
        <Toggle
          checked={settings.readOnly}
          label="Nur lesen: ansehen, Vorschaubilder und Exporte erlauben – Änderungen am Projekt ablehnen"
          title="Werkzeuge, die das Projekt ändern (Objekte, Posen, Kameras, Animation, Einstellungen, neues Projekt), werden abgelehnt. Lesen, Vorschaubilder, Exporte und Speichern bleiben möglich."
          testId="mcp-readonly"
          onChange={(readOnly) => updateMcpSettings({ readOnly })}
        />

        <Row label="Adresse" title="Adresse, unter der der MCP-Server auf diesem Rechner auf den Editor wartet (Startoption --editor-port).">
          <TextField value={settings.address} placeholder={DEFAULT_LINK_ADDRESS} testId="mcp-address" onChange={(value) => updateMcpSettings({ address: value })} />
        </Row>
        <Row label="Schlüssel" title="Nur nötig, wenn der MCP-Server mit --editor-key gestartet wurde.">
          <TextField value={settings.key} placeholder="Zugangsschlüssel – nur falls beim Server festgelegt" secret testId="mcp-key" onChange={(key) => updateMcpSettings({ key })} />
        </Row>
        {remote && (
          <div className="note warn" data-testid="mcp-remote-warning">
            Die Adresse zeigt nicht auf diesen Rechner. Der MCP-Server nimmt den Editor nur auf seinem eigenen Rechner an; über das Netz wäre die Verbindung zudem unverschlüsselt.
          </div>
        )}

        <Status link={link} />

        <div className="note">
          Claude Desktop, Claude Code und der Tunnel für ChatGPT starten den Server selbst, sobald er dort eingetragen ist (<code>node mcp/previs-mcp.mjs</code>). Als HTTP-Adresse für ChatGPT oder
          Claude-Connectoren läuft er mit <code>npm run mcp:http</code>. Der Editor muss dabei geöffnet bleiben; liegt sein Tab lange im Hintergrund, kann der Browser ihn ausbremsen.
        </div>

        <div className="mcp-log">
          <div className="mcp-log-head">
            Letzte Aufträge
            {link.calls > 0 && <span className="note"> · {link.calls.toLocaleString('de-DE')} seit dem Laden der Seite</span>}
          </div>
          {link.activity.length === 0 ? (
            <div className="note" data-testid="mcp-activity-empty">
              Noch keine Aufträge.
            </div>
          ) : (
            <ul className="mcp-activities">
              {link.activity.map((entry) => (
                <Activity key={entry.id} entry={entry} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </Dialog>
  );
}
