import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

import { FileError } from './files.mjs';
import {
  APP_ID,
  EDITOR_APP_ID,
  LINK_PROTOCOL,
  MAX_FRAME_BYTES,
  NO_EDITOR_MESSAGE,
  PATH_EDITOR,
  PATH_RELAY,
  PATH_STATUS,
  decodeFrame,
  encodeFrame,
  isLoopbackHostname,
} from './protocol.mjs';
import { TOOLS } from './tools.mjs';

/**
 * Vermittlungsstelle zwischen MCP-Clients und dem Editor.
 *
 * Genau ein Serverprozess je Rechner hält den Editor-Port. An ihm melden sich an:
 *  - der Editor (Browser-Tab) unter /editor – er führt die Werkzeuge aus;
 *  - weitere Serverprozesse unter /relay – etwa wenn Claude Desktop und ein HTTP-Server für
 *    ChatGPT gleichzeitig laufen. Sie reichen ihre Aufrufe hierher durch.
 *
 * Der Port ist nur auf diesem Rechner erreichbar. Browser-Seiten fremder Herkunft werden an der
 * Origin-Angabe erkannt und abgewiesen.
 */

const TOOL_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));
const DEFAULT_TIMEOUT_MS = 30_000;
const HELLO_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 20_000;
/** So lange wartet ein Aufruf auf einen Editor, der sich gerade neu verbindet. */
const RECONNECT_GRACE_MS = 8_000;
/** Abstand, in dem beim Warten auf einen Export der Stand abgefragt wird. */
const EXPORT_POLL_MS = 700;
/** Längste Wartezeit von run_export und get_export_status – unter den Zeitgrenzen der Clients. */
const MAX_EXPORT_WAIT_S = 100;

/** Wartet; endet vorzeitig, wenn der Aufruf abgebrochen wird. */
function pause(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(undefined);
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve(undefined);
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    return undefined;
  });
}

/** Vergleicht zwei Schlüssel ohne Rückschluss über die Laufzeit. */
export function sameKey(expected, given) {
  const a = Buffer.from(String(expected ?? ''), 'utf8');
  const b = Buffer.from(String(given ?? ''), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function hostnameOfOrigin(origin) {
  try {
    return new URL(origin).hostname;
  } catch {
    return null;
  }
}

function hostnameOfHost(host) {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return null;
  }
}

function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

export class Hub {
  /** @type {import('node:http').Server | null} */
  #http = null;
  /** @type {WebSocketServer | null} */
  #wss = null;
  /** Der angemeldete Editor. */
  #editor = null;
  #relays = new Set();
  /** Laufende Aufrufe an den Editor: id → Eintrag. */
  #pending = new Map();
  #sequence = 0;
  #heartbeat = null;
  #editorWaiters = new Set();
  #startedAt = Date.now();
  #editorLeftAt = 0;
  #closed = false;

  /**
   * @param {{
   *   port: number,
   *   files: import('./files.mjs').FileStore,
   *   version: string,
   *   transport: string,
   *   editorKey?: string,
   *   allowOrigins?: string[],
   *   log?: (message: string) => void,
   *   reconnectGraceMs?: number,
   *   exportPollMs?: number,
   * }} options  Die beiden Zeitangaben sind für Tests gedacht.
   */
  constructor(options) {
    this.port = options.port;
    this.files = options.files;
    this.version = options.version;
    this.transport = options.transport;
    this.editorKey = options.editorKey ?? '';
    this.allowOrigins = new Set((options.allowOrigins ?? []).map((name) => name.toLowerCase()));
    this.log = options.log ?? (() => undefined);
    this.graceMs = options.reconnectGraceMs ?? RECONNECT_GRACE_MS;
    this.pollMs = options.exportPollMs ?? EXPORT_POLL_MS;
  }

  get editorConnected() {
    return this.#editor !== null;
  }

  /**
   * Öffnet den Editor-Port. Scheitert mit `code === 'EADDRINUSE'`, wenn ihn schon jemand hält.
   * @returns {Promise<void>}
   */
  listen() {
    return new Promise((resolve, reject) => {
      const http = createServer((req, res) => this.#onRequest(req, res));
      const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
      http.on('upgrade', (req, socket, head) => this.#onUpgrade(wss, req, socket, head));
      const onError = (error) => {
        http.removeAllListeners();
        wss.close();
        reject(error);
      };
      http.once('error', onError);
      http.listen(this.port, '127.0.0.1', () => {
        http.off('error', onError);
        http.on('error', (error) => this.log(`Fehler am Editor-Port: ${describe(error)}`));
        const address = http.address();
        if (address && typeof address === 'object') this.port = address.port;
        this.#http = http;
        this.#wss = wss;
        this.#startedAt = Date.now();
        this.#heartbeat = setInterval(() => this.#beat(), HEARTBEAT_MS);
        this.#heartbeat.unref?.();
        resolve();
      });
    });
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    for (const waiter of this.#editorWaiters) waiter(null);
    this.#editorWaiters.clear();
    if (this.#editor) await this.#dropEditor(this.#editor, 'Der MCP-Server wurde beendet.', 1001);
    for (const relay of this.#relays) relay.ws.close(1001);
    this.#relays.clear();
    this.#wss?.close();
    const http = this.#http;
    this.#http = null;
    if (http) {
      http.closeAllConnections?.();
      await new Promise((resolve) => http.close(() => resolve(undefined)));
    }
  }

  /** Kurzer Zustand für /status und get_status. */
  status() {
    return {
      app: APP_ID,
      version: this.version,
      protocol: LINK_PROTOCOL,
      transport: this.transport,
      editor: this.#editor ? { connected: true, project: this.#editor.project, app_version: this.#editor.version } : { connected: false },
      relays: this.#relays.size,
      uptime_s: Math.round((Date.now() - this.#startedAt) / 1000),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Werkzeugaufrufe
  // -------------------------------------------------------------------------------------------

  /**
   * Führt ein Werkzeug aus. Liefert immer ein Ergebnis – Fehler als `{ ok: false, error }`.
   * @param {string} name
   * @param {Record<string, unknown>} [args]
   * @param {{ signal?: AbortSignal, onProgress?: (p: { done: number, total: number, message: string }) => void, client?: string }} [options]
   * @returns {Promise<{ ok: boolean, data?: unknown, images?: { mime: string, base64: string, label?: string }[], error?: string }>}
   */
  async callTool(name, args = {}, options = {}) {
    const tool = TOOL_BY_NAME.get(name);
    if (!tool) return { ok: false, error: `Unbekanntes Werkzeug „${name}“.` };
    try {
      if (name === 'get_status') return await this.#getStatus(tool, options);
      const editor = await this.#waitForEditor(options.signal);
      if (!editor) return { ok: false, error: NO_EDITOR_MESSAGE };
      let attachments = [];
      let callArgs = args ?? {};
      if (name === 'open_project') {
        const file = await this.files.readProject(callArgs.file_name);
        attachments = [{ name: file.name, data: file.data }];
        callArgs = { ...callArgs, file_name: file.name };
      }
      if (name === 'run_export' || name === 'get_export_status') return await this.#callAndWait(editor, tool, callArgs, options);
      return await this.#callEditor(editor, tool, callArgs, options, attachments);
    } catch (error) {
      if (error instanceof FileError) return { ok: false, error: error.message };
      this.log(`Werkzeug ${name}: ${describe(error)}`);
      return { ok: false, error: `Interner Fehler des MCP-Servers: ${describe(error)}` };
    }
  }

  async #getStatus(tool, options) {
    const folders = this.files.folders();
    const server = {
      name: APP_ID,
      version: this.version,
      transport: this.transport,
      editor_port: this.port,
      export_folder: folders.exports,
      project_folder: folders.projects,
      project_files: await this.files.listProjects(50),
      other_server_processes: this.#relays.size,
    };
    const editor = this.#editor;
    if (!editor) return { ok: true, data: { server, editor: { connected: false, hint: NO_EDITOR_MESSAGE } } };
    const answer = await this.#callEditor(editor, { ...tool, timeoutMs: 8_000 }, {}, options, []);
    if (!answer.ok) return { ok: true, data: { server, editor: { connected: true, error: answer.error } } };
    return { ok: true, data: { server, editor: { connected: true, ...(answer.data && typeof answer.data === 'object' ? answer.data : {}) } } };
  }

  /**
   * run_export und get_export_status: Der Editor antwortet immer sofort mit dem Stand; das Warten
   * auf das Ende (wait_seconds) übernimmt der Server, indem er den Stand wiederholt abfragt. Ein
   * Abbruch des Wartens bricht den Export nicht ab – das tut nur cancel_export.
   */
  async #callAndWait(editor, tool, args, options) {
    const { wait_seconds: wanted, ...rest } = args;
    const seconds = Number.isFinite(Number(wanted)) && wanted !== null && wanted !== undefined ? Number(wanted) : tool.name === 'run_export' ? 40 : 0;
    const deadline = Date.now() + Math.min(MAX_EXPORT_WAIT_S, Math.max(0, seconds)) * 1000;
    const first = await this.#callEditor(editor, tool, rest, { ...options, onProgress: undefined }, []);
    const plan = first.ok && first.data && typeof first.data === 'object' ? first.data.plan : undefined;
    const statusTool = { ...TOOL_BY_NAME.get('get_export_status'), timeoutMs: 15_000 };
    let answer = first;
    while (answer.ok && answer.data?.status === 'running' && Date.now() < deadline && !options.signal?.aborted) {
      const progress = answer.data.progress;
      if (progress && options.onProgress) {
        options.onProgress({ done: Number(progress.frames_done) || 0, total: Number(progress.frames_total) || 0, message: 'Export läuft' });
      }
      await pause(Math.min(this.pollMs, Math.max(20, deadline - Date.now())), options.signal);
      if (options.signal?.aborted) break;
      const current = this.#editor;
      if (!current) return { ok: false, error: 'Die Verbindung zum Editor wurde während des Exports unterbrochen. get_export_status zeigt den Stand, sobald der Editor wieder verbunden ist.' };
      const next = await this.#callEditor(current, statusTool, {}, { signal: options.signal, client: options.client }, []);
      // Scheitert nur die Nachfrage, gilt der letzte bekannte Stand – der Export selbst läuft weiter.
      if (!next.ok) break;
      answer = next;
    }
    if (plan !== undefined && answer !== first && answer.data && typeof answer.data === 'object') answer = { ...answer, data: { ...answer.data, plan } };
    return answer;
  }

  /** Der Editor – oder null. Wartet kurz, wenn er sich gerade neu verbindet oder der Server eben gestartet ist. */
  #waitForEditor(signal) {
    if (this.#editor) return Promise.resolve(this.#editor);
    const now = Date.now();
    const justStarted = now - this.#startedAt < this.graceMs;
    const justLeft = this.#editorLeftAt > 0 && now - this.#editorLeftAt < this.graceMs;
    if (this.#closed || (!justStarted && !justLeft)) return Promise.resolve(null);
    const until = (justLeft ? this.#editorLeftAt : this.#startedAt) + this.graceMs;
    return new Promise((resolve) => {
      const finish = (editor) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.#editorWaiters.delete(finish);
        resolve(editor);
      };
      const onAbort = () => finish(null);
      const timer = setTimeout(() => finish(null), Math.max(50, until - now));
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#editorWaiters.add(finish);
    });
  }

  #callEditor(editor, tool, args, options, attachments) {
    const id = `c${++this.#sequence}`;
    const timeoutMs = tool.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        this.#pending.delete(id);
        resolve(result);
      };
      const cancel = () => {
        if (editor.ws.readyState === editor.ws.OPEN) editor.send({ t: 'cancel', id });
      };
      const timer = setTimeout(() => {
        cancel();
        finish({ ok: false, error: `Der Editor hat nicht innerhalb von ${Math.round(timeoutMs / 1000)} Sekunden geantwortet. Liegt das Editorfenster im Hintergrund, kann der Browser es ausbremsen – bitte den Tab von Previs Studio einmal in den Vordergrund holen.` });
      }, timeoutMs);
      const onAbort = () => {
        cancel();
        finish({ ok: false, error: 'Der Aufruf wurde vom Client abgebrochen.' });
      };
      if (options.signal?.aborted) {
        finish({ ok: false, error: 'Der Aufruf wurde vom Client abgebrochen.' });
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });
      this.#pending.set(id, { editor, finish, onProgress: options.onProgress });
      try {
        attachments.forEach((attachment, index) => editor.ws.send(encodeFrame({ t: 'attachment', id, index, name: attachment.name }, attachment.data)));
        editor.send({ t: 'call', id, tool: tool.name, args, client: options.client ?? '', attachments: attachments.length });
      } catch (error) {
        finish({ ok: false, error: `Der Auftrag konnte nicht an den Editor gesendet werden: ${describe(error)}` });
      }
    });
  }

  // -------------------------------------------------------------------------------------------
  // HTTP und Anmeldung
  // -------------------------------------------------------------------------------------------

  #onRequest(req, res) {
    const host = hostnameOfHost(req.headers.host ?? '');
    const url = new URL(req.url ?? '/', 'http://localhost');
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (!host || !isLoopbackHostname(host)) return send(403, { error: 'Nur auf diesem Rechner erreichbar.' });
    if (req.method === 'GET' && url.pathname === PATH_STATUS) return send(200, this.status());
    return send(404, { error: 'Unbekannte Adresse. Der Editor verbindet sich per WebSocket unter /editor.' });
  }

  #onUpgrade(wss, req, socket, head) {
    const refuse = (status, text) => {
      socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    const url = new URL(req.url ?? '/', 'http://localhost');
    const host = hostnameOfHost(req.headers.host ?? '');
    if (!host || !isLoopbackHostname(host)) return refuse(403, 'Forbidden');
    const origin = req.headers.origin;
    if (url.pathname === PATH_EDITOR) {
      if (origin !== undefined) {
        const name = hostnameOfOrigin(origin);
        const allowed = name !== null && (isLoopbackHostname(name) || this.allowOrigins.has(name.toLowerCase()) || this.allowOrigins.has(String(origin).toLowerCase()));
        if (!allowed) {
          this.log(`Editor-Verbindung von ${origin} abgewiesen (Herkunft nicht erlaubt; siehe Startoption --allow-origin).`);
          return refuse(403, 'Forbidden');
        }
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.#onEditorSocket(ws, origin ?? ''));
      return undefined;
    }
    if (url.pathname === PATH_RELAY) {
      // Browser senden bei WebSockets immer eine Origin-Angabe; Serverprozesse nicht.
      if (origin !== undefined) return refuse(403, 'Forbidden');
      wss.handleUpgrade(req, socket, head, (ws) => this.#onRelaySocket(ws));
      return undefined;
    }
    return refuse(404, 'Not Found');
  }

  #beat() {
    const sockets = [...this.#relays].map((relay) => relay);
    if (this.#editor) sockets.push(this.#editor);
    for (const peer of sockets) {
      if (!peer.alive) {
        peer.ws.terminate();
        continue;
      }
      peer.alive = false;
      try {
        peer.ws.ping();
      } catch {
        // Verbindung ist bereits weg; das close-Ereignis räumt auf.
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Editor
  // -------------------------------------------------------------------------------------------

  #onEditorSocket(ws, origin) {
    const peer = {
      ws,
      origin,
      ready: false,
      alive: true,
      project: '',
      version: '',
      /** Schreibaufträge dieses Editors: Kennung → WriteJob. */
      jobs: new Map(),
      /** Reihenfolge der Dateioperationen. */
      queue: Promise.resolve(),
      send: (message) => ws.send(JSON.stringify(message)),
    };
    const helloTimer = setTimeout(() => {
      if (!peer.ready) ws.close(4000, 'hello fehlt');
    }, HELLO_TIMEOUT_MS);
    ws.on('pong', () => {
      peer.alive = true;
    });
    ws.on('error', (error) => this.log(`Editor-Verbindung: ${describe(error)}`));
    ws.on('close', () => {
      clearTimeout(helloTimer);
      void this.#forgetEditor(peer, 'Die Verbindung zum Editor wurde unterbrochen. Bitte gleich noch einmal versuchen.');
    });
    ws.on('message', (data, isBinary) => {
      try {
        if (isBinary) {
          if (!peer.ready) return;
          const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
          const { header, payload } = decodeFrame(buffer);
          this.#onEditorFrame(peer, header, payload);
          return;
        }
        const message = JSON.parse(data.toString('utf8'));
        if (!message || typeof message !== 'object') return;
        if (!peer.ready) {
          clearTimeout(helloTimer);
          this.#onEditorHello(peer, message);
          return;
        }
        this.#onEditorMessage(peer, message);
      } catch (error) {
        this.log(`Unlesbare Nachricht vom Editor: ${describe(error)}`);
      }
    });
  }

  #onEditorHello(peer, message) {
    const refuse = (reason, text) => {
      peer.send({ t: 'rejected', reason, message: text });
      peer.ws.close(4003, reason);
    };
    if (message.t !== 'hello' || message.app !== EDITOR_APP_ID) return refuse('protocol', 'Unerwartete Anmeldung.');
    if (message.protocol !== LINK_PROTOCOL) {
      return refuse('protocol', `Editor und MCP-Server passen nicht zusammen (Protokoll ${String(message.protocol)} statt ${LINK_PROTOCOL}). Bitte beide auf denselben Stand bringen.`);
    }
    if (this.editorKey !== '' && !sameKey(this.editorKey, message.key)) {
      return refuse('key', 'Der Zugangsschlüssel stimmt nicht mit dem des MCP-Servers überein (Startoption --editor-key).');
    }
    const previous = this.#editor;
    if (previous && previous !== peer) {
      void this.#dropEditor(previous, 'Ein anderes Editorfenster hat die Verbindung übernommen.', 4001, 'replaced');
    }
    peer.ready = true;
    peer.project = typeof message.project === 'string' ? message.project.slice(0, 200) : '';
    peer.version = typeof message.version === 'string' ? message.version.slice(0, 40) : '';
    this.#editor = peer;
    this.#editorLeftAt = 0;
    peer.send({
      t: 'welcome',
      protocol: LINK_PROTOCOL,
      server: { version: this.version, transport: this.transport, relays: this.#relays.size },
      folders: this.files.folders(),
    });
    this.log(`Editor verbunden${peer.project ? ` (Projekt „${peer.project}“)` : ''}.`);
    for (const waiter of [...this.#editorWaiters]) waiter(peer);
    return undefined;
  }

  /** Trennt einen Editor von sich aus (Ablösung, Serverende). */
  async #dropEditor(peer, text, code, kind = 'closing') {
    try {
      if (peer.ws.readyState === peer.ws.OPEN) {
        peer.send({ t: kind === 'replaced' ? 'replaced' : 'closing', message: text });
        peer.ws.close(code, kind);
      }
    } catch {
      // schon geschlossen
    }
    await this.#forgetEditor(peer, text);
  }

  /** Räumt nach dem Ende einer Editor-Verbindung auf. */
  async #forgetEditor(peer, text) {
    if (this.#editor === peer) {
      this.#editor = null;
      this.#editorLeftAt = Date.now();
      if (!this.#closed) this.log('Editor getrennt.');
    }
    for (const entry of [...this.#pending.values()]) {
      if (entry.editor === peer) entry.finish({ ok: false, error: text });
    }
    const jobs = [...peer.jobs.values()];
    peer.jobs.clear();
    await peer.queue.catch(() => undefined);
    for (const job of jobs) await job.abort().catch(() => undefined);
  }

  #onEditorMessage(peer, message) {
    switch (message.t) {
      case 'result': {
        const entry = this.#pending.get(message.id);
        if (!entry || entry.editor !== peer) return;
        if (message.ok === true) entry.finish({ ok: true, data: message.data, images: Array.isArray(message.images) ? message.images : undefined });
        else entry.finish({ ok: false, error: typeof message.error === 'string' && message.error !== '' ? message.error : 'Der Editor hat einen Fehler gemeldet.' });
        return;
      }
      case 'progress': {
        const entry = this.#pending.get(message.id);
        if (entry?.editor === peer) entry.onProgress?.({ done: Number(message.done) || 0, total: Number(message.total) || 0, message: String(message.message ?? '') });
        return;
      }
      case 'project':
        peer.project = typeof message.name === 'string' ? message.name.slice(0, 200) : peer.project;
        return;
      case 'job-open':
        this.#enqueue(peer, async () => {
          const job = String(message.job ?? '');
          try {
            if (job === '' || peer.jobs.has(job)) throw new FileError('Ungültige Auftragskennung.');
            if (peer.jobs.size >= 4) throw new FileError('Es laufen bereits zu viele Schreibaufträge.');
            const writer = await this.files.open(message.kind, message.name, { overwrite: message.overwrite === true });
            peer.jobs.set(job, writer);
            peer.send({ t: 'job-opened', job, ok: true });
          } catch (error) {
            peer.send({ t: 'job-opened', job, ok: false, error: this.#fileMessage(error) });
          }
        });
        return;
      case 'job-close':
        this.#enqueue(peer, async () => {
          const job = String(message.job ?? '');
          const writer = peer.jobs.get(job);
          peer.jobs.delete(job);
          try {
            if (!writer) throw new FileError('Unbekannter Schreibauftrag.');
            if (message.commit !== true) {
              await writer.abort();
              peer.send({ t: 'job-closed', job, ok: true, aborted: true });
              return;
            }
            const result = await writer.commit();
            this.log(`${writer.kind === 'project' ? 'Projekt gespeichert' : 'Export geschrieben'}: ${result.path} (${result.files} Datei${result.files === 1 ? '' : 'en'})`);
            peer.send({ t: 'job-closed', job, ok: true, ...result });
          } catch (error) {
            await writer?.abort().catch(() => undefined);
            peer.send({ t: 'job-closed', job, ok: false, error: this.#fileMessage(error) });
          }
        });
        return;
      default:
        return;
    }
  }

  #onEditorFrame(peer, header, payload) {
    if (header.t !== 'file') return;
    const job = String(header.job ?? '');
    const seq = Number(header.seq) || 0;
    // Die Nutzdaten zeigen in den Empfangspuffer; für das spätere Schreiben eine eigene Kopie halten.
    const data = Buffer.from(payload);
    this.#enqueue(peer, async () => {
      const writer = peer.jobs.get(job);
      try {
        if (!writer) throw new FileError('Unbekannter Schreibauftrag.');
        await writer.write(String(header.path ?? ''), data);
        peer.send({ t: 'file-ack', job, seq, ok: true });
      } catch (error) {
        peer.send({ t: 'file-ack', job, seq, ok: false, error: this.#fileMessage(error) });
      }
    });
  }

  #enqueue(peer, task) {
    peer.queue = peer.queue.then(async () => {
      if (peer.ws.readyState !== peer.ws.OPEN) return;
      try {
        await task();
      } catch (error) {
        this.log(`Dateiauftrag: ${describe(error)}`);
      }
    });
  }

  #fileMessage(error) {
    if (error instanceof FileError) return error.message;
    const code = /** @type {{ code?: string }} */ (error)?.code;
    if (code === 'ENOSPC') return 'Der Datenträger des MCP-Servers ist voll.';
    if (code === 'EACCES' || code === 'EPERM') return `Der MCP-Server darf in seinen Ordner nicht schreiben (${this.files.base}).`;
    return `Schreibfehler auf dem Rechner des MCP-Servers: ${describe(error)}`;
  }

  // -------------------------------------------------------------------------------------------
  // Weitere Serverprozesse
  // -------------------------------------------------------------------------------------------

  #onRelaySocket(ws) {
    const relay = { ws, alive: true, ready: false, calls: new Map() };
    const send = (message) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
    };
    const helloTimer = setTimeout(() => {
      if (!relay.ready) ws.close(4000, 'hello fehlt');
    }, HELLO_TIMEOUT_MS);
    ws.on('pong', () => {
      relay.alive = true;
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      clearTimeout(helloTimer);
      this.#relays.delete(relay);
      for (const controller of relay.calls.values()) controller.abort();
      relay.calls.clear();
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let message;
      try {
        message = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;
      if (!relay.ready) {
        clearTimeout(helloTimer);
        if (message.t !== 'hello' || message.app !== APP_ID || message.protocol !== LINK_PROTOCOL) {
          send({ t: 'rejected', message: `Der bereits laufende MCP-Server von Previs Studio (Version ${this.version}) verwendet ein anderes Protokoll. Bitte alle Serverprozesse beenden und neu starten.` });
          ws.close(4003, 'protocol');
          return;
        }
        relay.ready = true;
        this.#relays.add(relay);
        send({ t: 'welcome', protocol: LINK_PROTOCOL, version: this.version });
        return;
      }
      if (message.t === 'call' && typeof message.id === 'string' && typeof message.tool === 'string') {
        const controller = new AbortController();
        relay.calls.set(message.id, controller);
        void this.callTool(message.tool, message.args && typeof message.args === 'object' ? message.args : {}, {
          signal: controller.signal,
          client: typeof message.client === 'string' ? message.client : '',
          onProgress: (progress) => send({ t: 'progress', id: message.id, ...progress }),
        }).then((result) => {
          relay.calls.delete(message.id);
          send({ t: 'result', id: message.id, result });
        });
      } else if (message.t === 'cancel') {
        relay.calls.get(message.id)?.abort();
      }
    });
  }
}
