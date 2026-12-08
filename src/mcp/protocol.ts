/**
 * Strecke zwischen Editor und MCP-Server (mcp/previs-mcp.mjs).
 *
 * Der Editor baut eine WebSocket-Verbindung zum Serverprozess auf diesem Rechner auf und meldet
 * sich mit `hello` an. Danach schickt der Server Aufträge (`call`), der Editor antwortet mit
 * `result`. Dateien – Exportbilder, Projektpakete – laufen als Binärrahmen: vorn ein kleiner Kopf
 * als JSON, dahinter die Nutzdaten. Dieselben Festlegungen stehen in mcp/lib/protocol.mjs; beide
 * Seiten werden in tests/mcp.test.ts gegeneinander geprüft.
 */

/** Version des Protokolls zwischen Editor und Server. */
export const LINK_PROTOCOL = 1;

export const EDITOR_APP_ID = 'previs-studio';

/** Port, an dem der Serverprozess auf den Editor wartet. */
export const DEFAULT_EDITOR_PORT = 8190;
export const DEFAULT_LINK_ADDRESS = `127.0.0.1:${DEFAULT_EDITOR_PORT}`;

export const PATH_EDITOR = '/editor';

/** Schließcodes des Servers. */
export const CLOSE_REPLACED = 4001;
export const CLOSE_REJECTED = 4003;

/** Größte Datei, die der Editor an den Server überträgt. Der Server nimmt Rahmen bis 512 MB an (MAX_FRAME_BYTES). */
export const MAX_FILE_BYTES = 500 * 1024 * 1024;

/** Meldung für eine Datei, die für die Übertragung an den Server zu groß ist – sonst null. */
export function oversizeMessage(path: string, bytes: number): string | null {
  if (bytes <= MAX_FILE_BYTES) return null;
  const megabytes = (n: number): string => Math.round(n / (1024 * 1024)).toLocaleString('de-DE');
  return `„${path}“ ist mit ${megabytes(bytes)} MB zu groß für die Übertragung an den MCP-Server (höchstens ${megabytes(MAX_FILE_BYTES)} MB je Datei).`;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Baut einen Binärrahmen: 4 Byte Länge des Kopfs (Little Endian), Kopf als JSON (UTF-8), Nutzdaten. */
export function encodeFrame(header: Record<string, unknown>, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const head = encoder.encode(JSON.stringify(header));
  const out = new Uint8Array(4 + head.length + payload.length);
  new DataView(out.buffer).setUint32(0, head.length, true);
  out.set(head, 4);
  out.set(payload, 4 + head.length);
  return out;
}

/** Zerlegt einen Binärrahmen. Wirft bei beschädigten Rahmen. Die Nutzdaten zeigen in `data`. */
export function decodeFrame(data: ArrayBuffer | Uint8Array): { header: Record<string, unknown>; payload: Uint8Array } {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 4) throw new Error('Binärrahmen ist zu kurz.');
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  if (length < 2 || length > 65536 || 4 + length > bytes.length) throw new Error('Binärrahmen hat einen ungültigen Kopf.');
  const header: unknown = JSON.parse(decoder.decode(bytes.subarray(4, 4 + length)));
  if (!header || typeof header !== 'object' || Array.isArray(header)) throw new Error('Binärrahmen hat einen ungültigen Kopf.');
  return { header: header as Record<string, unknown>, payload: bytes.subarray(4 + length) };
}
