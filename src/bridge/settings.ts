/**
 * Verbindung zum Custom-Node-Paket „Previs Bridge“ in ComfyUI.
 *
 * Adresse, Kanal und Zugangsschlüssel gehören zum Rechner und stehen deshalb im Speicher des
 * Browsers, nicht im Projekt: Ein weitergegebenes Projekt enthält weder eine Adresse noch einen
 * Schlüssel.
 */

export interface BridgeSettings {
  /** Adresse des Bridge-Servers, zum Beispiel http://127.0.0.1:8189. */
  address: string;
  /** Kanalname wie eingegeben; übertragen wird `channelSlug(channel)`. */
  channel: string;
  /** Zugangsschlüssel – nur nötig, wenn im Paket einer festgelegt ist. */
  token: string;
  /** Nach dem Senden den in ComfyUI geöffneten Workflow ausführen lassen. */
  run: boolean;
}

export const DEFAULT_BRIDGE_ADDRESS = 'http://127.0.0.1:8189';
export const DEFAULT_BRIDGE_CHANNEL = 'standard';

export const DEFAULT_BRIDGE_SETTINGS: Readonly<BridgeSettings> = {
  address: DEFAULT_BRIDGE_ADDRESS,
  channel: DEFAULT_BRIDGE_CHANNEL,
  token: '',
  run: false,
};

/**
 * Bringt einen Kanalnamen in die Form, die Editor, Bridge-Server und Node gemeinsam verwenden:
 * Kleinbuchstaben, Umlaute ausgeschrieben, alles außer a–z, 0–9, „_“ und „-“ wird zu „_“,
 * höchstens 40 Zeichen. Dieselbe Regel steht in comfyui/previs_bridge/bridge/store.py
 * (`channel_slug`); beide Seiten werden gegen comfyui/tests/kanalnamen.json geprüft.
 */
export function channelSlug(name: unknown): string {
  const edge = /^[_-]+|[_-]+$/g;
  const text = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(edge, '')
    .slice(0, 40)
    .replace(edge, '');
  return text || DEFAULT_BRIDGE_CHANNEL;
}

export interface BridgeAddress {
  /** Adresse ohne abschließenden Schrägstrich; daran wird der Pfad des Protokolls angehängt. */
  base: string;
  /** Rechnername ohne Port. */
  host: string;
  /** Die Adresse zeigt auf diesen Rechner (localhost, 127.x.x.x, ::1). */
  loopback: boolean;
  secure: boolean;
}

/** Zeigt der Rechnername auf diesen Rechner (localhost, 127.x.x.x, ::1)? */
export function isLoopbackHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(name) || name === '::1';
}

/**
 * Liest die eingegebene Adresse. Ohne Angabe gilt die Standardadresse; „127.0.0.1:8189“ wird
 * zu „http://127.0.0.1:8189“; ein angehängter Pfad des Protokolls wird entfernt. Liefert eine
 * Meldung, wenn sich die Eingabe nicht als Adresse lesen lässt.
 */
export function parseBridgeAddress(input: string): BridgeAddress | { error: string } {
  let text = (input ?? '').trim();
  if (text === '') text = DEFAULT_BRIDGE_ADDRESS;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: `„${input.trim()}“ ist keine gültige Adresse. Erwartet wird zum Beispiel ${DEFAULT_BRIDGE_ADDRESS}.` };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'Die Adresse muss mit http:// oder https:// beginnen.' };
  if (url.hostname === '') return { error: `„${input.trim()}“ nennt keinen Rechner. Erwartet wird zum Beispiel ${DEFAULT_BRIDGE_ADDRESS}.` };
  if (url.username !== '' || url.password !== '') return { error: 'Die Adresse darf keinen Benutzernamen und kein Kennwort enthalten. Ein Zugangsschlüssel gehört in das Feld darunter.' };
  let path = url.pathname.replace(/\/+$/, '');
  const cut = path.indexOf('/previs_bridge');
  if (cut >= 0) path = path.slice(0, cut);
  return { base: `${url.protocol}//${url.host}${path}`, host: url.hostname, loopback: isLoopbackHost(url.hostname), secure: url.protocol === 'https:' };
}

// ---------------------------------------------------------------------------
// Speicher des Browsers
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'previs-studio.bridge.v1';

let cached: BridgeSettings | null = null;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // Zugriff gesperrt (z. B. strenge Datenschutzeinstellungen): Die Angaben gelten dann bis zum Neuladen.
  }
}

/** Bereinigt gespeicherte oder eingegebene Angaben. */
export function sanitizeBridgeSettings(raw: unknown): BridgeSettings {
  const data = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const text = (value: unknown, fallback: string, limit: number): string => (typeof value === 'string' ? value.slice(0, limit) : fallback);
  return {
    address: text(data.address, DEFAULT_BRIDGE_ADDRESS, 300).trim() || DEFAULT_BRIDGE_ADDRESS,
    channel: text(data.channel, DEFAULT_BRIDGE_CHANNEL, 80).trim() || DEFAULT_BRIDGE_CHANNEL,
    token: text(data.token, '', 400).trim(),
    run: data.run === true,
  };
}

export function getBridgeSettings(): BridgeSettings {
  if (cached) return cached;
  let raw: unknown = null;
  try {
    const stored = storage()?.getItem(STORAGE_KEY);
    raw = stored ? JSON.parse(stored) : null;
  } catch {
    raw = null;
  }
  cached = sanitizeBridgeSettings(raw);
  return cached;
}

export function updateBridgeSettings(patch: Partial<BridgeSettings>): BridgeSettings {
  cached = sanitizeBridgeSettings({ ...getBridgeSettings(), ...patch });
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(cached));
  } catch {
    // Speicher voll oder gesperrt: Die Angaben gelten bis zum Neuladen der Seite.
  }
  for (const listener of listeners) listener();
  return cached;
}

export function subscribeBridgeSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Nur für Tests: vergisst den zwischengespeicherten Zustand. */
export function resetBridgeSettingsCache(): void {
  cached = null;
}
