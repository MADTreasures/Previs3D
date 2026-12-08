import { WebSocket } from 'ws';

import { Hub } from './hub.mjs';
import { APP_ID, LINK_PROTOCOL, MAX_TEXT_BYTES, PATH_RELAY } from './protocol.mjs';

/**
 * Zugang eines Serverprozesses zum Editor.
 *
 * Der erste Prozess hält den Editor-Port selbst (Vermittlungsstelle, siehe hub.mjs). Jeder
 * weitere findet den Port belegt, meldet sich dort an und reicht seine Aufrufe durch. Endet der
 * Prozess mit dem Port, übernimmt einer der übrigen; der Editor verbindet sich von selbst neu.
 */

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Verbindung zu der Vermittlungsstelle eines anderen Serverprozesses. */
class RelayLink {
  /** @type {WebSocket | null} */
  #ws = null;
  #pending = new Map();
  #sequence = 0;
  /** Wird aufgerufen, wenn die Verbindung endet. */
  onClose = () => undefined;
  hubVersion = '';

  constructor(port) {
    this.port = port;
  }

  /**
   * Meldet sich an. Scheitert mit `kind`: 'refused' (niemand hört), 'foreign' (anderes Programm)
   * oder 'rejected' (unverträgliche Version).
   * @returns {Promise<void>}
   */
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}${PATH_RELAY}`, { maxPayload: MAX_TEXT_BYTES, handshakeTimeout: 4000 });
      let settled = false;
      const fail = (kind, message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.removeAllListeners();
        ws.on('error', () => undefined);
        ws.terminate();
        reject(Object.assign(new Error(message), { kind }));
      };
      const timer = setTimeout(() => fail('foreign', 'keine Antwort'), 5000);
      ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', app: APP_ID, protocol: LINK_PROTOCOL })));
      ws.on('unexpected-response', () => fail('foreign', 'unerwartete Antwort'));
      ws.on('error', (error) => fail(/** @type {{ code?: string }} */ (error).code === 'ECONNREFUSED' ? 'refused' : 'foreign', describe(error)));
      ws.on('close', () => fail('refused', 'Verbindung geschlossen'));
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        let message;
        try {
          message = JSON.parse(data.toString('utf8'));
        } catch {
          return fail('foreign', 'unlesbare Antwort');
        }
        if (message?.t === 'rejected') return fail('rejected', String(message.message ?? 'abgelehnt'));
        if (message?.t !== 'welcome') return fail('foreign', 'unerwartete Antwort');
        settled = true;
        clearTimeout(timer);
        this.hubVersion = String(message.version ?? '');
        this.#ws = ws;
        ws.removeAllListeners();
        ws.on('error', () => undefined);
        ws.on('message', (payload, binary) => {
          if (!binary) this.#onMessage(payload);
        });
        ws.on('close', () => this.#onClosed());
        resolve();
        return undefined;
      });
    });
  }

  #onMessage(data) {
    let message;
    try {
      message = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }
    const entry = this.#pending.get(message?.id);
    if (!entry) return;
    if (message.t === 'progress') entry.onProgress?.({ done: Number(message.done) || 0, total: Number(message.total) || 0, message: String(message.message ?? '') });
    else if (message.t === 'result') entry.finish(message.result && typeof message.result === 'object' ? message.result : { ok: false, error: 'Unlesbare Antwort des MCP-Servers.' });
  }

  #onClosed() {
    this.#ws = null;
    for (const entry of [...this.#pending.values()]) {
      entry.finish({ ok: false, error: 'Die Verbindung zwischen den Serverprozessen wurde unterbrochen. Bitte gleich noch einmal versuchen.' });
    }
    this.onClose();
  }

  callTool(name, args, options = {}) {
    const ws = this.#ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'Der MCP-Server ist gerade nicht bereit. Bitte gleich noch einmal versuchen.' });
    const id = `r${++this.#sequence}`;
    return new Promise((resolve) => {
      const finish = (result) => {
        if (!this.#pending.delete(id)) return;
        options.signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = () => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'cancel', id }));
        finish({ ok: false, error: 'Der Aufruf wurde vom Client abgebrochen.' });
      };
      this.#pending.set(id, { finish, onProgress: options.onProgress });
      if (options.signal?.aborted) return onAbort();
      options.signal?.addEventListener('abort', onAbort, { once: true });
      ws.send(JSON.stringify({ t: 'call', id, tool: name, args: args ?? {}, client: options.client ?? '' }));
      return undefined;
    });
  }

  close() {
    this.onClose = () => undefined;
    this.#ws?.close(1000);
    this.#ws = null;
  }
}

export class Backend {
  /** @type {Hub | null} */
  #hub = null;
  /** @type {RelayLink | null} */
  #relay = null;
  /** @type {Promise<void> | null} */
  #acquiring = null;
  #failure = '';
  #failedAt = 0;
  #closed = false;

  /**
   * @param {{
   *   editorPort: number,
   *   files: import('./files.mjs').FileStore,
   *   version: string,
   *   transport: string,
   *   editorKey?: string,
   *   allowOrigins?: string[],
   *   log?: (message: string) => void,
   * }} config
   */
  constructor(config) {
    this.config = config;
    this.log = config.log ?? (() => undefined);
  }

  /** 'hub' = hält den Editor-Port, 'relay' = reicht an einen anderen Prozess durch, 'none' = (noch) nichts. */
  get role() {
    return this.#hub ? 'hub' : this.#relay ? 'relay' : 'none';
  }

  /** Tatsächlicher Editor-Port (bei Angabe 0 der vom System vergebene). */
  get editorPort() {
    return this.#hub?.port ?? this.config.editorPort;
  }

  /** Stellt den Zugang her. Wirft nicht: Ein Hindernis wird gemerkt und bei jedem Aufruf gemeldet. */
  async start() {
    await this.#ensure();
  }

  #ensure() {
    if (this.#closed) return Promise.resolve();
    if (this.#hub || this.#relay) return Promise.resolve();
    this.#acquiring ??= this.#acquire()
      .then(() => {
        this.#failure = '';
      })
      .catch((error) => {
        this.#failure = describe(error);
        this.#failedAt = Date.now();
        this.log(this.#failure);
      })
      .finally(() => {
        this.#acquiring = null;
      });
    return this.#acquiring;
  }

  async #acquire() {
    const { editorPort } = this.config;
    let foreign = 0;
    for (let attempt = 0; attempt < 60 && !this.#closed; attempt++) {
      const hub = new Hub({
        port: editorPort,
        files: this.config.files,
        version: this.config.version,
        transport: this.config.transport,
        editorKey: this.config.editorKey,
        allowOrigins: this.config.allowOrigins,
        log: this.log,
      });
      try {
        await hub.listen();
        if (this.#closed) {
          await hub.close();
          return;
        }
        this.#hub = hub;
        this.log(`Warte auf den Editor an ws://127.0.0.1:${hub.port}/editor`);
        return;
      } catch (error) {
        if (/** @type {{ code?: string }} */ (error).code !== 'EADDRINUSE') {
          throw new Error(`Der Editor-Port ${editorPort} lässt sich nicht öffnen: ${describe(error)}`);
        }
      }
      const relay = new RelayLink(editorPort);
      try {
        await relay.connect();
        if (this.#closed) {
          relay.close();
          return;
        }
        relay.onClose = () => {
          if (this.#relay !== relay) return;
          this.#relay = null;
          if (!this.#closed) {
            this.log('Der Serverprozess mit dem Editor-Port wurde beendet – Übernahme.');
            void this.#ensure();
          }
        };
        this.#relay = relay;
        this.log(`Editor-Port ${editorPort} gehört einem anderen Serverprozess von Previs Studio (Version ${relay.hubVersion}) – Aufrufe werden dorthin durchgereicht.`);
        return;
      } catch (error) {
        const kind = /** @type {{ kind?: string }} */ (error).kind;
        if (kind === 'rejected') throw new Error(describe(error));
        if (kind === 'foreign' && ++foreign >= 3) {
          throw new Error(
            `Der Editor-Port ${editorPort} ist von einem anderen Programm belegt. Starte den MCP-Server mit --editor-port <freier Port> und trage dieselbe Adresse im Editor unter „Projekt → KI-Anbindung (MCP)“ ein.`,
          );
        }
      }
      await delay(120 + Math.random() * 260);
    }
    if (!this.#closed) throw new Error(`Der Editor-Port ${editorPort} ließ sich nicht übernehmen.`);
  }

  /**
   * @param {string} name
   * @param {Record<string, unknown>} [args]
   * @param {{ signal?: AbortSignal, onProgress?: (p: { done: number, total: number, message: string }) => void, client?: string }} [options]
   */
  async callTool(name, args = {}, options = {}) {
    if (this.#closed) return { ok: false, error: 'Der MCP-Server wird beendet.' };
    if (!this.#hub && !this.#relay) {
      // Ein früheres Hindernis kann inzwischen behoben sein; nicht bei jedem Aufruf neu anlaufen.
      if (this.#failure === '' || this.#acquiring || Date.now() - this.#failedAt > 2000) await this.#ensure();
    }
    if (this.#hub) return this.#hub.callTool(name, args, options);
    if (this.#relay) return this.#relay.callTool(name, args, options);
    return { ok: false, error: this.#failure || 'Der MCP-Server ist gerade nicht bereit. Bitte gleich noch einmal versuchen.' };
  }

  /** Zustand für Diagnose und Tests. */
  status() {
    return { role: this.role, editor_port: this.editorPort, editor_connected: this.#hub?.editorConnected ?? null, failure: this.#failure || null };
  }

  async close() {
    this.#closed = true;
    this.#relay?.close();
    this.#relay = null;
    const hub = this.#hub;
    this.#hub = null;
    await hub?.close();
    await this.#acquiring?.catch(() => undefined);
  }
}
