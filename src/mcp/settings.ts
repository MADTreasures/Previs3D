import { DEFAULT_EDITOR_PORT, DEFAULT_LINK_ADDRESS, PATH_EDITOR } from './protocol';

/**
 * Einstellungen der KI-Anbindung (MCP).
 *
 * Wie bei der ComfyUI-Anbindung gehören Adresse und Schlüssel zum Rechner und stehen deshalb im
 * Speicher des Browsers, nicht im Projekt.
 */

export interface McpSettings {
  /** Verbindung zum MCP-Server halten. Aus: Der Editor nimmt keine Aufträge an. */
  enabled: boolean;
  /** Adresse des Serverprozesses auf diesem Rechner, z. B. 127.0.0.1:8190. */
  address: string;
  /** Zugangsschlüssel – nur nötig, wenn der Server mit --editor-key gestartet wurde. */
  key: string;
  /** Nur lesen: Werkzeuge, die das Projekt ändern, werden abgelehnt. */
  readOnly: boolean;
}

export const DEFAULT_MCP_SETTINGS: Readonly<McpSettings> = {
  enabled: false,
  address: DEFAULT_LINK_ADDRESS,
  key: '',
  readOnly: false,
};

export interface LinkAddress {
  /** Vollständige WebSocket-Adresse des Editor-Zugangs. */
  url: string;
  /** Rechner und Port, wie sie angezeigt werden. */
  display: string;
  host: string;
  /** Die Adresse zeigt auf diesen Rechner (localhost, 127.x.x.x, ::1). */
  loopback: boolean;
}

function isLoopbackHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(name) || name === '::1';
}

/**
 * Liest die eingegebene Adresse. Erlaubt sind „127.0.0.1:8190“, „localhost“, nur die Portnummer
 * oder eine vollständige Adresse (ws://, wss://, http://, https://). Ohne Angabe gilt der Standard.
 */
export function parseLinkAddress(input: string): LinkAddress | { error: string } {
  let text = (input ?? '').trim();
  if (text === '') text = DEFAULT_LINK_ADDRESS;
  if (/^\d{1,5}$/.test(text)) text = `127.0.0.1:${text}`;
  const example = `Erwartet wird zum Beispiel ${DEFAULT_LINK_ADDRESS}.`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `ws://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: `„${input.trim()}“ ist keine gültige Adresse. ${example}` };
  }
  const secure = url.protocol === 'wss:' || url.protocol === 'https:';
  if (!secure && url.protocol !== 'ws:' && url.protocol !== 'http:') return { error: `Die Adresse muss mit ws:// oder http:// beginnen oder nur aus Rechner und Port bestehen. ${example}` };
  if (url.hostname === '') return { error: `„${input.trim()}“ nennt keinen Rechner. ${example}` };
  if (url.username !== '' || url.password !== '') return { error: 'Die Adresse darf keinen Benutzernamen und kein Kennwort enthalten. Ein Zugangsschlüssel gehört in das Feld darunter.' };
  const port = url.port !== '' ? url.port : secure ? '' : String(DEFAULT_EDITOR_PORT);
  const host = port === '' ? url.hostname : `${url.hostname}:${port}`;
  return {
    url: `${secure ? 'wss' : 'ws'}://${host}${PATH_EDITOR}`,
    display: host,
    host: url.hostname,
    loopback: isLoopbackHost(url.hostname),
  };
}

// ---------------------------------------------------------------------------
// Speicher des Browsers
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'previs-studio.mcp.v1';

let cached: McpSettings | null = null;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // Zugriff gesperrt: Die Angaben gelten dann bis zum Neuladen.
  }
}

/** Bereinigt gespeicherte oder eingegebene Angaben. */
export function sanitizeMcpSettings(raw: unknown): McpSettings {
  const data = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const text = (value: unknown, fallback: string, limit: number): string => (typeof value === 'string' ? value.slice(0, limit) : fallback);
  return {
    enabled: data.enabled === true,
    address: text(data.address, DEFAULT_LINK_ADDRESS, 300).trim() || DEFAULT_LINK_ADDRESS,
    key: text(data.key, '', 400).trim(),
    readOnly: data.readOnly === true,
  };
}

export function getMcpSettings(): McpSettings {
  if (cached) return cached;
  let raw: unknown = null;
  try {
    const stored = storage()?.getItem(STORAGE_KEY);
    raw = stored ? JSON.parse(stored) : null;
  } catch {
    raw = null;
  }
  cached = sanitizeMcpSettings(raw);
  return cached;
}

export function updateMcpSettings(patch: Partial<McpSettings>): McpSettings {
  cached = sanitizeMcpSettings({ ...getMcpSettings(), ...patch });
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(cached));
  } catch {
    // Speicher voll oder gesperrt: Die Angaben gelten bis zum Neuladen der Seite.
  }
  for (const listener of listeners) listener();
  return cached;
}

export function subscribeMcpSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Nur für Tests: vergisst den zwischengespeicherten Zustand. */
export function resetMcpSettingsCache(): void {
  cached = null;
}
