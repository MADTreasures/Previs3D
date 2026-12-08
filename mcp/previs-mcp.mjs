#!/usr/bin/env node
/**
 * MCP-Server von Previs Studio.
 *
 * Verbindet ChatGPT, Claude und andere MCP-Clients mit dem im Browser geöffneten Editor.
 * Ohne Optionen spricht der Server MCP über stdio (Claude Desktop, Claude Code); mit --http
 * bietet er eine MCP-Adresse über HTTP an (ChatGPT, Claude-Connectoren, Tunnel).
 *
 * Im stdio-Betrieb gehört die Standardausgabe dem Protokoll – Meldungen gehen auf die
 * Fehlerausgabe.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_EDITOR_PORT = 8190;
const DEFAULT_HTTP_PORT = 8191;

export const USAGE = `Previs Studio – MCP-Server

Aufruf:
  node mcp/previs-mcp.mjs [Optionen]

Ohne --http spricht der Server MCP über stdio. So starten ihn Claude Desktop und Claude Code
selbst; von Hand braucht man diesen Aufruf dann nicht.

Optionen:
  --http                    MCP-Adresse über HTTP anbieten (für ChatGPT, Claude-Connectoren, Tunnel)
  --port <n>                Port der MCP-Adresse im HTTP-Betrieb (Standard ${DEFAULT_HTTP_PORT})
  --bind <adresse>          Adresse, an der der HTTP-Server lauscht (Standard 127.0.0.1)
  --key <schlüssel>         Zugangsschlüssel der MCP-Adresse (mindestens 16 Zeichen aus A–Z, a–z, 0–9, . _ ~ -).
                            Clients senden ihn als „Authorization: Bearer <Schlüssel>“ oder hängen
                            ihn an die Adresse an: …/mcp/<Schlüssel>. Auch über die Umgebungsvariable
                            PREVIS_MCP_KEY.
  --new-key                 Einen zufälligen Zugangsschlüssel ausgeben und beenden
  --allow-host <name>       Weiteren Hostnamen für die MCP-Adresse zulassen, wenn kein Schlüssel
                            gesetzt ist (mehrfach möglich)
  --allow-origin <name>     Weitere Herkunft zulassen, z. B. wenn der Editor nicht von diesem Rechner
                            geladen wird (Hostname, mehrfach möglich)
  --editor-port <n>         Port, an dem sich der Editor anmeldet (Standard ${DEFAULT_EDITOR_PORT})
  --editor-key <schlüssel>  Schlüssel, den der Editor bei der Anmeldung nennen muss. Auch über die
                            Umgebungsvariable PREVIS_MCP_EDITOR_KEY.
  --dir <ordner>            Ordner für Exporte und gespeicherte Projekte (Standard ~/PrevisStudio)
  --max-export-gb <n>       Obergrenze für einen Export in Gigabyte (Standard 20)
  --version                 Version ausgeben
  --help                    Diese Hilfe

Im Editor: „Projekt → KI-Anbindung (MCP)“ öffnen und die Verbindung einschalten.
Anleitung: docs/MCP.md
`;

export class UsageError extends Error {}

function readVersion() {
  try {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    const version = JSON.parse(readFileSync(file, 'utf8')).version;
    return typeof version === 'string' && version !== '' ? version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const VERSION = readVersion();

function portOf(text, option) {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new UsageError(`${option} erwartet eine Portnummer zwischen 1 und 65535.`);
  return value;
}

function keyOf(text, option) {
  const value = String(text ?? '');
  if (!/^[A-Za-z0-9._~-]{16,200}$/.test(value)) {
    throw new UsageError(`${option} erwartet mindestens 16 Zeichen aus A–Z, a–z, 0–9 und . _ ~ - (ein neuer Schlüssel: node mcp/previs-mcp.mjs --new-key).`);
  }
  return value;
}

function nameOf(text, option) {
  const value = String(text ?? '')
    .trim()
    .toLowerCase();
  if (value === '' || /[\s/]/.test(value.replace(/^[a-z]+:\/\//, ''))) throw new UsageError(`${option} erwartet einen Hostnamen, z. B. previs.example.org.`);
  return value.replace(/^[a-z]+:\/\//, '').replace(/:\d+$/, '');
}

/**
 * Liest die Kommandozeile.
 * @param {string[]} argv  Argumente ohne Programm und Skript
 * @param {Record<string, string | undefined>} [env]
 */
export function parseArgs(argv, env = {}) {
  const options = {
    http: false,
    port: DEFAULT_HTTP_PORT,
    bind: '127.0.0.1',
    key: '',
    allowHosts: /** @type {string[]} */ ([]),
    allowOrigins: /** @type {string[]} */ ([]),
    editorPort: DEFAULT_EDITOR_PORT,
    editorKey: '',
    dir: path.join(os.homedir(), 'PrevisStudio'),
    maxExportGb: 20,
    action: /** @type {'run' | 'help' | 'version' | 'new-key'} */ ('run'),
  };
  if (env.PREVIS_MCP_KEY) options.key = keyOf(env.PREVIS_MCP_KEY, 'PREVIS_MCP_KEY');
  if (env.PREVIS_MCP_EDITOR_KEY) options.editorKey = String(env.PREVIS_MCP_EDITOR_KEY);
  const rest = [...argv];
  while (rest.length > 0) {
    let arg = String(rest.shift());
    let inline;
    const split = /^(--[a-z-]+)=(.*)$/s.exec(arg);
    if (split) {
      arg = split[1];
      inline = split[2];
    }
    const value = () => {
      const next = inline ?? rest.shift();
      if (next === undefined) throw new UsageError(`${arg} erwartet eine Angabe.`);
      return String(next);
    };
    switch (arg) {
      case '--http':
        options.http = true;
        break;
      case '--stdio':
        options.http = false;
        break;
      case '--port':
        options.port = portOf(value(), arg);
        break;
      case '--bind':
        options.bind = value().trim();
        if (options.bind === '') throw new UsageError('--bind erwartet eine Adresse, z. B. 127.0.0.1.');
        break;
      case '--key':
        options.key = keyOf(value(), arg);
        break;
      case '--allow-host':
        options.allowHosts.push(nameOf(value(), arg));
        break;
      case '--allow-origin':
        options.allowOrigins.push(nameOf(value(), arg));
        break;
      case '--editor-port':
        options.editorPort = portOf(value(), arg);
        break;
      case '--editor-key':
        options.editorKey = value();
        if (options.editorKey.length > 200) throw new UsageError('--editor-key ist zu lang.');
        break;
      case '--dir':
        options.dir = path.resolve(value());
        break;
      case '--max-export-gb': {
        const gb = Number(value());
        if (!Number.isFinite(gb) || gb <= 0 || gb > 10_000) throw new UsageError('--max-export-gb erwartet eine Zahl größer als 0.');
        options.maxExportGb = gb;
        break;
      }
      case '--new-key':
        options.action = 'new-key';
        break;
      case '--version':
      case '-v':
        options.action = 'version';
        break;
      case '--help':
      case '-h':
        options.action = 'help';
        break;
      default:
        throw new UsageError(`Unbekannte Option ${arg}. Hilfe: node mcp/previs-mcp.mjs --help`);
    }
  }
  return options;
}

/**
 * Startet den Server.
 * @param {ReturnType<typeof parseArgs>} options
 * @param {{ log?: (message: string) => void }} [io]
 */
export async function run(options, io = {}) {
  const log = io.log ?? ((message) => process.stderr.write(`[previs-mcp] ${message}\n`));
  const [{ Backend }, { FileStore }, { createServerFactory }, { isLoopbackHostname }] = await Promise.all([
    import('./lib/backend.mjs'),
    import('./lib/files.mjs'),
    import('./lib/server.mjs'),
    import('./lib/protocol.mjs'),
  ]);
  if (options.http && options.key === '' && !isLoopbackHostname(options.bind)) {
    throw new UsageError(`--bind ${options.bind} braucht einen Zugangsschlüssel (--key): Ohne ihn ist die MCP-Adresse nur von diesem Rechner aus erreichbar.`);
  }
  const files = new FileStore({ dir: options.dir, maxExportBytes: Math.round(options.maxExportGb * 1024 ** 3) });
  const backend = new Backend({
    editorPort: options.editorPort,
    files,
    version: VERSION,
    transport: options.http ? 'http' : 'stdio',
    editorKey: options.editorKey,
    allowOrigins: options.allowOrigins,
    log,
  });
  const factory = createServerFactory({ backend, version: VERSION, log });

  log(`Previs Studio MCP-Server ${VERSION} (${options.http ? 'HTTP' : 'stdio'})`);
  log(`Ordner für Exporte und Projekte: ${files.base}`);
  await backend.start();

  /** @type {{ port?: number, close: () => Promise<void> }} */
  let front;
  try {
    if (options.http) {
      const { startHttp } = await import('./lib/http.mjs');
      const http = await startHttp({
        factory,
        port: options.port,
        bind: options.bind,
        key: options.key,
        allowHosts: options.allowHosts,
        allowOrigins: options.allowOrigins,
        log,
      });
      front = http;
      const shown = options.bind.includes(':') ? `[${options.bind}]` : options.bind;
      log(`MCP-Adresse: http://${shown}:${http.port}/mcp${options.key ? ' – mit Zugangsschlüssel (Authorization: Bearer … oder …/mcp/<Schlüssel>)' : ''}`);
      if (options.key === '' && options.allowHosts.length > 0) {
        log('Warnung: Ohne Zugangsschlüssel (--key) kann jeder, der die freigegebene Adresse kennt, den Editor steuern und Dateien in den Exportordner schreiben.');
      }
    } else {
      const { serveStdio } = await import('@modelcontextprotocol/server/stdio');
      const handle = serveStdio(factory, { legacy: 'serve', onerror: (error) => log(`MCP: ${error.message}`) });
      front = { close: () => handle.close() };
    }
  } catch (error) {
    await backend.close();
    throw error;
  }

  let closing = null;
  return {
    backend,
    port: front.port,
    close: () => {
      closing ??= (async () => {
        await front.close().catch(() => undefined);
        await backend.close();
      })();
      return closing;
    },
  };
}

async function main() {
  const major = Number(process.versions.node.split('.')[0]);
  if (!(major >= 20)) {
    process.stderr.write(`Der MCP-Server von Previs Studio braucht Node.js 20 oder neuer (gefunden: ${process.versions.node}).\n`);
    process.exit(1);
  }
  let options;
  try {
    options = parseArgs(process.argv.slice(2), process.env);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  if (options.action === 'help') {
    process.stdout.write(USAGE);
    return;
  }
  if (options.action === 'version') {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (options.action === 'new-key') {
    process.stdout.write(`${randomBytes(24).toString('base64url')}\n`);
    return;
  }

  let running;
  try {
    running = await run(options);
  } catch (error) {
    const code = /** @type {{ code?: string }} */ (error)?.code;
    if (code === 'ERR_MODULE_NOT_FOUND') {
      process.stderr.write('Die Abhängigkeiten des MCP-Servers fehlen. Bitte einmal im Ordner von Previs Studio „npm install“ ausführen.\n');
    } else {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    }
    process.exit(error instanceof UsageError ? 2 : 1);
  }

  let stopping = false;
  const stop = (exitCode) => {
    if (stopping) return;
    stopping = true;
    // Nicht hängen bleiben, falls eine Verbindung das Schließen aufhält.
    setTimeout(() => process.exit(exitCode), 3000).unref();
    void running.close().finally(() => process.exit(exitCode));
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  if (!options.http) {
    // Der Client beendet den Server, indem er dessen Eingabe schließt.
    process.stdin.on('end', () => stop(0));
    process.stdin.on('close', () => stop(0));
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(path.resolve(process.argv[1]))).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  void main();
}
