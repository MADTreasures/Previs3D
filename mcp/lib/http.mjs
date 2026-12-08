import { createServer } from 'node:http';

import { hostHeaderValidation, originValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';

import { sameKey } from './hub.mjs';
import { isLoopbackHostname } from './protocol.mjs';

/**
 * MCP über HTTP (Streamable HTTP) – für ChatGPT, Claude-Connectoren und Tunnel.
 *
 * Schutz der Adresse:
 *  - Mit Zugangsschlüssel: Der Schlüssel steht im Kopf `Authorization: Bearer …` oder als letzter
 *    Teil des Pfads (/mcp/<Schlüssel>) – für Clients, die keinen eigenen Kopf mitschicken können.
 *  - Ohne Zugangsschlüssel: nur Anfragen an diesen Rechner selbst (Host-Angabe) und von Seiten
 *    dieses Rechners (Origin-Angabe). Das schützt vor Webseiten, die den lokalen Server über den
 *    Browser ansprechen wollen.
 */

const LOCAL_NAMES = ['localhost', '127.0.0.1', '[::1]'];

function reply(res, status, message, headers = {}) {
  const body = JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
}

function bearerOf(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : '';
}

/**
 * @param {{
 *   factory: () => import('@modelcontextprotocol/server').McpServer,
 *   port: number,
 *   bind?: string,
 *   key?: string,
 *   allowHosts?: string[],
 *   allowOrigins?: string[],
 *   log?: (message: string) => void,
 * }} options
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
export async function startHttp(options) {
  const { factory, key = '', bind = '127.0.0.1', allowHosts = [], allowOrigins = [], log = () => undefined } = options;
  if (key === '' && !isLoopbackHostname(bind)) {
    throw new Error(`Ohne Zugangsschlüssel (--key) lauscht der Server nur an diesem Rechner, nicht an ${bind}.`);
  }
  const handler = createMcpHandler(factory, { onerror: (error) => log(`MCP: ${error.message}`) });
  const node = toNodeHandler(handler, { onerror: (error) => log(`HTTP: ${error.message}`) });
  const hostGuard = hostHeaderValidation([...LOCAL_NAMES, ...allowHosts]);
  const originGuard = originValidation([...LOCAL_NAMES, ...allowOrigins]);

  const server = createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      reply(res, 400, 'Ungültige Adresse.');
      return;
    }
    const match = /^\/mcp(?:\/([^/]*))?\/?$/.exec(pathname);
    if (!match) {
      reply(res, 404, 'Unbekannte Adresse. Die MCP-Adresse dieses Servers endet auf /mcp.');
      return;
    }
    const pathKey = match[1] ? decodeURIComponent(match[1]) : '';
    if (key !== '') {
      const given = bearerOf(req) || pathKey;
      if (given === '' || !sameKey(key, given)) {
        reply(res, 401, 'Zugangsschlüssel fehlt oder ist falsch.', { 'www-authenticate': 'Bearer realm="previs-studio"' });
        return;
      }
    } else {
      if (pathKey !== '') {
        reply(res, 404, 'Unbekannte Adresse. Die MCP-Adresse dieses Servers endet auf /mcp.');
        return;
      }
      if (!hostGuard(req, res) || !originGuard(req, res)) return;
    }
    // Der Schlüssel im Pfad geht die MCP-Schicht nichts an.
    req.url = '/mcp';
    void node(req, res);
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      const code = /** @type {{ code?: string }} */ (error).code;
      reject(code === 'EADDRINUSE' ? new Error(`Der Port ${options.port} ist bereits belegt (Option --port).`) : error);
    };
    server.once('error', onError);
    server.listen(options.port, bind, () => {
      server.off('error', onError);
      server.on('error', (error) => log(`HTTP-Server: ${error.message}`));
      resolve(undefined);
    });
  });
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : options.port;

  return {
    port,
    close: async () => {
      await handler.close().catch(() => undefined);
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}
