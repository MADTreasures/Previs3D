/**
 * Gemeinsame Festlegungen für die Strecke zwischen Serverprozess und Editor.
 *
 * Der Editor (Browser-Tab) baut eine WebSocket-Verbindung zum Serverprozess auf und meldet sich
 * mit `hello` an. Danach schickt der Server Aufträge (`call`), der Editor antwortet mit `result`.
 * Dateien – Exportbilder, Projektpakete – laufen als Binärrahmen: vorn ein kleiner Kopf als
 * JSON, dahinter die Nutzdaten. Dieselbe Rahmung verwendet src/mcp/protocol.ts im Editor.
 */

/** Version des Protokolls zwischen Editor und Server. Bei unverträglichen Änderungen erhöhen. */
export const LINK_PROTOCOL = 1;

/** Port, an dem der Serverprozess auf den Editor wartet (nur auf diesem Rechner erreichbar). */
export const DEFAULT_EDITOR_PORT = 8190;
/** Port der MCP-Adresse im HTTP-Betrieb. */
export const DEFAULT_HTTP_PORT = 8191;

export const APP_ID = 'previs-studio-mcp';
export const EDITOR_APP_ID = 'previs-studio';

/** Pfade am Editor-Port. */
export const PATH_EDITOR = '/editor';
export const PATH_RELAY = '/relay';
export const PATH_STATUS = '/status';

/** Größter Binärrahmen (eine Datei) und größte Textnachricht. */
export const MAX_FRAME_BYTES = 512 * 1024 * 1024;
export const MAX_TEXT_BYTES = 64 * 1024 * 1024;

/**
 * Baut einen Binärrahmen: 4 Byte Länge des Kopfs (Little Endian), Kopf als JSON (UTF-8), Nutzdaten.
 * @param {Record<string, unknown>} header
 * @param {Uint8Array} payload
 * @returns {Buffer}
 */
export function encodeFrame(header, payload) {
  const head = Buffer.from(JSON.stringify(header), 'utf8');
  const out = Buffer.allocUnsafe(4 + head.length + payload.length);
  out.writeUInt32LE(head.length, 0);
  head.copy(out, 4);
  out.set(payload, 4 + head.length);
  return out;
}

/**
 * Zerlegt einen Binärrahmen. Wirft bei beschädigten Rahmen.
 * @param {Buffer} data
 * @returns {{ header: Record<string, unknown>, payload: Buffer }}
 */
export function decodeFrame(data) {
  if (data.length < 4) throw new Error('Binärrahmen ist zu kurz.');
  const length = data.readUInt32LE(0);
  if (length < 2 || length > 65536 || 4 + length > data.length) throw new Error('Binärrahmen hat einen ungültigen Kopf.');
  const header = JSON.parse(data.subarray(4, 4 + length).toString('utf8'));
  if (!header || typeof header !== 'object' || Array.isArray(header)) throw new Error('Binärrahmen hat einen ungültigen Kopf.');
  return { header, payload: data.subarray(4 + length) };
}

/** Meldung für Werkzeuge, die den Editor brauchen, solange keiner verbunden ist. */
export const NO_EDITOR_MESSAGE =
  'Kein Editor verbunden. Previs Studio muss im Browser geöffnet sein, und dort muss unter „Projekt → KI-Anbindung (MCP)“ die Verbindung eingeschaltet sein. ' +
  'Bitte den Benutzer, das zu prüfen, und versuche es danach noch einmal.';

/** Zeigt der Rechnername auf diesen Rechner? */
export function isLoopbackHostname(name) {
  const host = String(name ?? '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host) || host === '::1';
}
