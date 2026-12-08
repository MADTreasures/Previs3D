import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';

import { APP_ID } from './protocol.mjs';
import { SERVER_INSTRUCTIONS, TOOLS } from './tools.mjs';

/**
 * MCP-Schicht: meldet die Werkzeuge des Katalogs an und reicht jeden Aufruf an den Editor weiter.
 *
 * Die Fabrik liefert je Verbindung (stdio) oder je Anfrage (HTTP) einen frischen Server. Dieselbe
 * Fabrik bedient Clients der bisherigen Protokollstände (Anmeldung mit `initialize`) und des
 * Stands 2026-07-28 (zustandslos); die Unterscheidung trifft das SDK.
 */

/** Zusammen höchstens so viele Zeichen Base64 je Antwort (einzelne Nachrichten sind bei Tunneln auf 10 MiB begrenzt). */
const IMAGE_BUDGET = 7 * 1024 * 1024;

function allowsNull(schema) {
  if (!schema || typeof schema !== 'object') return true;
  if (schema.type === 'null' || (Array.isArray(schema.type) && schema.type.includes('null'))) return true;
  if (schema.const === null || (Array.isArray(schema.enum) && schema.enum.includes(null))) return true;
  for (const key of ['anyOf', 'oneOf']) {
    if (Array.isArray(schema[key]) && schema[key].some((option) => allowsNull(option))) return true;
  }
  return false;
}

/** Die Variante eines Schemas, die zur Art des Werts passt (bei anyOf/oneOf). */
function branchFor(schema, kind) {
  if (!schema || typeof schema !== 'object') return undefined;
  const matches = (candidate) => candidate && typeof candidate === 'object' && (candidate.type === kind || (Array.isArray(candidate.type) && candidate.type.includes(kind)));
  if (matches(schema) || (kind === 'object' && schema.properties) || (kind === 'array' && schema.items)) return schema;
  for (const key of ['anyOf', 'oneOf']) {
    const found = Array.isArray(schema[key]) ? schema[key].find((option) => branchFor(option, kind)) : undefined;
    if (found) return branchFor(found, kind);
  }
  return undefined;
}

/**
 * Entfernt Angaben mit dem Wert `null`, wo das Schema `null` nicht vorsieht. Manche Clients füllen
 * jede nicht benutzte Angabe mit `null`; gemeint ist „nicht angegeben“.
 */
export function dropNulls(value, schema) {
  if (Array.isArray(value)) {
    const items = branchFor(schema, 'array')?.items;
    return value.map((entry) => dropNulls(entry, items && typeof items === 'object' ? items : undefined));
  }
  if (value && typeof value === 'object') {
    const branch = branchFor(schema, 'object');
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      const own = branch?.properties && Object.hasOwn(branch.properties, key) ? branch.properties[key] : undefined;
      const sub = own ?? (branch && typeof branch.additionalProperties === 'object' ? branch.additionalProperties : undefined);
      if (entry === null && branch && !allowsNull(sub)) continue;
      out[key] = dropNulls(entry, sub);
    }
    return out;
  }
  return value;
}

/**
 * Sucht die erste Angabe, die das Schema nicht kennt, und nennt die möglichen – in der Schreibweise,
 * in der auch der Editor unbekannte Angaben meldet. Die allgemeine Schemaprüfung sagt an dieser
 * Stelle nur, dass es eine überzählige Angabe gibt, aber nicht, welche.
 *
 * @returns {string | null}
 */
export function findUnknownKey(value, schema, path = '') {
  if (Array.isArray(value)) {
    const items = branchFor(schema, 'array')?.items;
    if (!items || typeof items !== 'object') return null;
    for (let index = 0; index < value.length; index++) {
      const found = findUnknownKey(value[index], items, `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const branch = branchFor(schema, 'object');
  if (!branch) return null;
  const properties = branch.properties && typeof branch.properties === 'object' ? branch.properties : {};
  const names = Array.isArray(branch.propertyNames?.enum) ? branch.propertyNames.enum : null;
  const unknown = (key, known) => {
    const here = path === '' ? key : `${path}.${key}`;
    return `Unbekannte Angabe „${here}“. Möglich ${path === '' ? '' : `in „${path}“ `}sind: ${known.join(', ')}.`;
  };
  for (const [key, entry] of Object.entries(value)) {
    const here = path === '' ? key : `${path}.${key}`;
    if (Object.hasOwn(properties, key)) {
      const found = findUnknownKey(entry, properties[key], here);
      if (found) return found;
    } else if (branch.additionalProperties === false) {
      return unknown(key, Object.keys(properties));
    } else if (names && !names.includes(key)) {
      return unknown(key, names);
    } else if (branch.additionalProperties && typeof branch.additionalProperties === 'object') {
      const found = findUnknownKey(entry, branch.additionalProperties, here);
      if (found) return found;
    }
  }
  return null;
}

/** Prüfer nach dem JSON-Schema des Werkzeugs, der `null` als „nicht angegeben“ behandelt. */
class TolerantValidator {
  #inner = new AjvJsonSchemaValidator();

  getValidator(schema) {
    const validate = this.#inner.getValidator(schema);
    return (input) => {
      const cleaned = dropNulls(input ?? {}, schema);
      const unknown = findUnknownKey(cleaned, schema);
      if (unknown) return { valid: false, data: undefined, errorMessage: unknown };
      const result = validate(cleaned);
      return result.valid ? { valid: true, data: cleaned, errorMessage: undefined } : result;
    };
  }
}

/** Die Schemata werden einmal übersetzt; die Fabrik läuft im HTTP-Betrieb bei jeder Anfrage. */
let compiled = null;
function compiledTools() {
  if (!compiled) {
    const validator = new TolerantValidator();
    compiled = TOOLS.map((tool) => ({ tool, schema: fromJsonSchema(/** @type {any} */ (tool.inputSchema), validator) }));
  }
  return compiled;
}

/** Name des Programms aus der Kopfzeile `User-Agent`: das erste Wort ohne Versionsangabe. */
export function userAgentName(header) {
  if (typeof header !== 'string') return '';
  const product = header.trim().split(/\s+/)[0] ?? '';
  const name = product.split('/')[0].replace(/[^\p{L}\p{N} ._-]/gu, '');
  return name.slice(0, 80);
}

/**
 * Name des Clients für das Protokoll im Editor. Clients des Stands 2026-07-28 nennen sich in jeder
 * Anfrage, ältere bei der Anmeldung. Über HTTP wird jede Anfrage eines älteren Clients für sich
 * bedient – dort bleibt nur die Kopfzeile `User-Agent`.
 */
function clientName(server, ctx, fallback) {
  let info;
  try {
    info = ctx?.mcpReq?.envelope?.['io.modelcontextprotocol/clientInfo'] ?? server.server.getClientVersion();
  } catch {
    info = undefined;
  }
  const name = typeof info?.title === 'string' && info.title !== '' ? info.title : typeof info?.name === 'string' ? info.name : '';
  return (name !== '' ? name : fallback).slice(0, 80);
}

/** Setzt die Antwort des Editors in ein MCP-Ergebnis um. */
export function toToolResult(answer) {
  if (!answer || answer.ok !== true) {
    const text = typeof answer?.error === 'string' && answer.error !== '' ? answer.error : 'Unbekannter Fehler.';
    return { isError: true, content: [{ type: 'text', text }] };
  }
  const content = [];
  const images = Array.isArray(answer.images) ? answer.images.filter((image) => image && typeof image.base64 === 'string' && image.base64 !== '') : [];
  let used = 0;
  let skipped = 0;
  const blocks = [];
  for (const image of images) {
    if (used + image.base64.length > IMAGE_BUDGET) {
      skipped++;
      continue;
    }
    used += image.base64.length;
    if (typeof image.label === 'string' && image.label !== '') blocks.push({ type: 'text', text: image.label });
    blocks.push({ type: 'image', data: image.base64, mimeType: typeof image.mime === 'string' ? image.mime : 'image/png' });
  }
  const data = answer.data === undefined ? { ok: true } : answer.data;
  content.push({ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) });
  content.push(...blocks);
  if (skipped > 0) {
    content.push({ type: 'text', text: `${skipped} Bild${skipped === 1 ? '' : 'er'} ausgelassen, weil die Antwort sonst zu groß würde. Kleinere Kantenlänge (max_side) oder weniger Durchläufe wählen.` });
  }
  return { content };
}

/**
 * @param {{
 *   backend: { callTool: (name: string, args: Record<string, unknown>, options: object) => Promise<any> },
 *   version: string,
 *   log?: (message: string) => void,
 * }} options
 * @returns {(context?: { requestInfo?: { headers?: { get?: (name: string) => string | null } } }) => McpServer}
 */
export function createServerFactory({ backend, version, log = () => undefined }) {
  return (context) => {
    let fallback = '';
    try {
      fallback = userAgentName(context?.requestInfo?.headers?.get?.('user-agent'));
    } catch {
      fallback = '';
    }
    const server = new McpServer({ name: APP_ID, title: 'Previs Studio', version }, { instructions: SERVER_INSTRUCTIONS });
    for (const { tool, schema } of compiledTools()) {
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: schema,
          annotations: { title: tool.title, ...tool.annotations },
        },
        async (args, ctx) => {
          const token = ctx?.mcpReq?._meta?.progressToken;
          const onProgress =
            token === undefined
              ? undefined
              : (progress) => {
                  const params = { progressToken: token, progress: progress.done, message: progress.message || undefined };
                  if (progress.total > 0) params.total = progress.total;
                  void ctx.mcpReq.notify({ method: 'notifications/progress', params }).catch(() => undefined);
                };
          try {
            const answer = await backend.callTool(tool.name, /** @type {Record<string, unknown>} */ (args ?? {}), {
              signal: ctx?.mcpReq?.signal,
              onProgress,
              client: clientName(server, ctx, fallback),
            });
            return toToolResult(answer);
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            log(`Werkzeug ${tool.name}: ${text}`);
            return { isError: true, content: [{ type: 'text', text: `Interner Fehler des MCP-Servers: ${text}` }] };
          }
        },
      );
    }
    return server;
  };
}
