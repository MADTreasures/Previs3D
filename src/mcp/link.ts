import { APP_VERSION } from '../core/types';
import { useStore } from '../state/store';
import { ToolError } from './args';
import { executeTool, toolTitle } from './commands';
import { CLOSE_REJECTED, CLOSE_REPLACED, EDITOR_APP_ID, LINK_PROTOCOL, decodeFrame, encodeFrame, oversizeMessage } from './protocol';
import { getMcpSettings, parseLinkAddress, subscribeMcpSettings } from './settings';
import type { FileJob, ToolContext } from './types';

/**
 * Verbindung des Editors zum MCP-Server (mcp/previs-mcp.mjs).
 *
 * Der Editor baut die WebSocket-Verbindung selbst auf – der Serverprozess läuft auf demselben
 * Rechner. Über sie kommen die Aufträge von ChatGPT oder Claude herein; ausgeführt werden sie
 * nacheinander von `executeTool` mit den Funktionen der Oberfläche. Exportdateien und
 * Projektpakete gehen als Binärrahmen an den Server, der sie in seine Ordner schreibt.
 */

export type LinkStatus =
  /** Die Anbindung ist ausgeschaltet. */
  | 'off'
  /** Erster Verbindungsversuch läuft. */
  | 'connecting'
  /** Angemeldet; Aufträge werden angenommen. */
  | 'connected'
  /** Der Server ist nicht erreichbar; es wird weiter versucht. */
  | 'waiting'
  /** Der Server hat die Anmeldung abgelehnt (Schlüssel oder Protokollstand). */
  | 'rejected'
  /** Ein anderes Editorfenster hat die Verbindung übernommen. */
  | 'replaced'
  /** Die eingestellte Adresse ist nicht lesbar. */
  | 'invalid';

export interface LinkActivity {
  id: number;
  /** Zeitpunkt des Eingangs (Millisekunden seit 1970). */
  at: number;
  tool: string;
  title: string;
  /** Programm, das den Auftrag geschickt hat (ChatGPT, Claude …), soweit bekannt. */
  client: string;
  state: 'running' | 'ok' | 'error';
  error?: string;
  /** Dauer in Millisekunden, sobald der Auftrag beendet ist. */
  ms?: number;
}

export interface LinkState {
  status: LinkStatus;
  /** Erläuterung zum Zustand, etwa der Grund einer Ablehnung. */
  message: string;
  /** Rechner und Port, mit denen verbunden wird. */
  address: string;
  server: { version: string; transport: string; relays: number } | null;
  /** Ordner des Servers für Exporte und Projekte. */
  folders: { exports: string; projects: string } | null;
  /** Letzte Aufträge, neueste zuerst. */
  activity: LinkActivity[];
  /** Zahl der Aufträge seit dem Laden der Seite. */
  calls: number;
}

const MAX_ACTIVITY = 40;
const LOST = 'Die Verbindung zum MCP-Server wurde unterbrochen.';
const SOCKET_OPEN = 1;

let state: LinkState = { status: 'off', message: '', address: '', server: null, folders: null, activity: [], calls: 0 };
const listeners = new Set<() => void>();

function setState(patch: Partial<LinkState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLinkState(): LinkState {
  return state;
}

// ---------------------------------------------------------------------------
// Verbindung
// ---------------------------------------------------------------------------

type Message = Record<string, unknown>;

interface Waiter {
  resolve: (message: Message) => void;
  reject: (error: Error) => void;
}

interface Connection {
  socket: WebSocket;
  display: string;
  closed: boolean;
  /** Der Server hat die Anmeldung bestätigt. */
  ready: boolean;
  /** Endgültiges Ergebnis, das der Server vor dem Schließen genannt hat (abgelehnt, abgelöst). */
  final: { status: LinkStatus; message: string } | null;
  note: string;
  /** Mitgeschickte Dateien je Auftrag – sie treffen vor dem Auftrag ein. */
  attachments: Map<string, { name: string; data: Uint8Array }[]>;
  /** Eingegangene, noch nicht beantwortete Aufträge. */
  running: Map<string, AbortController>;
  /** Wartende Rückfragen an den Server (Dateiaufträge). */
  waiters: Map<string, Waiter>;
  /** Aufträge laufen strikt nacheinander. */
  queue: Promise<void>;
  jobs: number;
}

let current: Connection | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;
/** Einstellungen, mit denen zuletzt verbunden wurde – um Änderungen zu erkennen. */
let applied = '';
let started = false;
let activityId = 0;

function clearRetry(): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
}

function send(connection: Connection, message: Message): void {
  if (connection.closed || connection.socket.readyState !== SOCKET_OPEN) return;
  try {
    connection.socket.send(JSON.stringify(message));
  } catch (e) {
    console.error('KI-Anbindung: Senden fehlgeschlagen', e);
  }
}

/** Trennt die bestehende Verbindung, ohne dass daraus ein neuer Versuch entsteht. */
function drop(): void {
  const connection = current;
  current = null;
  if (!connection) return;
  finish(connection);
  try {
    connection.socket.close(1000);
  } catch {
    // bereits geschlossen
  }
}

/** Räumt nach dem Ende einer Verbindung auf: Wartende Rückfragen scheitern, laufende Aufträge erfahren den Abbruch. */
function finish(connection: Connection): void {
  if (connection.closed) return;
  connection.closed = true;
  for (const waiter of [...connection.waiters.values()]) waiter.reject(new Error(LOST));
  connection.waiters.clear();
  for (const abort of connection.running.values()) abort.abort();
  connection.attachments.clear();
}

function connect(): void {
  clearRetry();
  const settings = getMcpSettings();
  applied = settingsKey();
  drop();
  if (!settings.enabled) {
    attempt = 0;
    setState({ status: 'off', message: '', server: null, folders: null });
    return;
  }
  const address = parseLinkAddress(settings.address);
  if ('error' in address) {
    setState({ status: 'invalid', message: address.error, address: settings.address, server: null, folders: null });
    return;
  }
  if (typeof WebSocket === 'undefined') {
    setState({ status: 'invalid', message: 'Diese Umgebung kann keine WebSocket-Verbindung aufbauen.', address: address.display, server: null, folders: null });
    return;
  }
  let socket: WebSocket;
  try {
    socket = new WebSocket(address.url);
  } catch (e) {
    setState({ status: 'invalid', message: `Die Verbindung zu ${address.display} lässt sich nicht aufbauen: ${e instanceof Error ? e.message : String(e)}`, address: address.display, server: null, folders: null });
    return;
  }
  socket.binaryType = 'arraybuffer';
  const connection: Connection = {
    socket,
    display: address.display,
    closed: false,
    ready: false,
    final: null,
    note: '',
    attachments: new Map(),
    running: new Map(),
    waiters: new Map(),
    queue: Promise.resolve(),
    jobs: 0,
  };
  current = connection;
  if (attempt === 0) setState({ status: 'connecting', message: '', address: address.display, server: null, folders: null });
  else setState({ address: address.display });

  socket.onopen = () => {
    send(connection, { t: 'hello', app: EDITOR_APP_ID, version: APP_VERSION, protocol: LINK_PROTOCOL, key: settings.key, project: useStore.getState().doc.meta.name });
  };
  socket.onmessage = (event: MessageEvent) => {
    try {
      if (typeof event.data === 'string') onText(connection, event.data);
      else if (event.data instanceof ArrayBuffer) onBinary(connection, event.data);
    } catch (e) {
      console.error('KI-Anbindung: unlesbare Nachricht vom MCP-Server', e);
    }
  };
  socket.onerror = () => undefined; // Das close-Ereignis folgt und räumt auf.
  socket.onclose = (event: CloseEvent) => onClose(connection, event.code);
}

function onClose(connection: Connection, code: number): void {
  finish(connection);
  if (current !== connection) return;
  current = null;
  if (connection.final || code === CLOSE_REPLACED || code === CLOSE_REJECTED) {
    const final = connection.final ?? {
      status: code === CLOSE_REPLACED ? ('replaced' as const) : ('rejected' as const),
      message: code === CLOSE_REPLACED ? 'Ein anderes Editorfenster hat die Verbindung übernommen.' : 'Der MCP-Server hat die Anmeldung abgelehnt.',
    };
    attempt = 0;
    setState({ status: final.status, message: final.message, server: null, folders: null });
    return;
  }
  const message = connection.ready
    ? connection.note || `${LOST} Es wird neu verbunden.`
    : `Unter ${connection.display} antwortet kein MCP-Server. Er wird mit „npm run mcp:http“ gestartet; Claude Desktop, Claude Code und der Tunnel für ChatGPT starten ihn selbst, sobald er dort eingetragen ist.`;
  setState({ status: 'waiting', message, server: null, folders: null });
  // 1, 2, 4, 8, höchstens 10 Sekunden – der Server startet oft erst nach dem Editor.
  const delay = Math.min(10_000, 1000 * 2 ** Math.min(attempt, 4));
  attempt++;
  retryTimer = setTimeout(connect, delay);
}

function onText(connection: Connection, text: string): void {
  const message: unknown = JSON.parse(text);
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  const m = message as Message;
  switch (m.t) {
    case 'welcome': {
      connection.ready = true;
      attempt = 0;
      const server = (m.server ?? {}) as Message;
      const folders = (m.folders ?? {}) as Message;
      setState({
        status: 'connected',
        message: '',
        server: { version: String(server.version ?? ''), transport: String(server.transport ?? ''), relays: Number(server.relays) || 0 },
        folders: { exports: String(folders.exports ?? ''), projects: String(folders.projects ?? '') },
      });
      return;
    }
    case 'rejected':
      connection.final = { status: 'rejected', message: String(m.message ?? 'Der MCP-Server hat die Anmeldung abgelehnt.') };
      return;
    case 'replaced':
      connection.final = { status: 'replaced', message: String(m.message ?? 'Ein anderes Editorfenster hat die Verbindung übernommen.') };
      return;
    case 'closing':
      connection.note = `${String(m.message ?? 'Der MCP-Server wurde beendet.')} Es wird neu verbunden, sobald er wieder läuft.`;
      return;
    case 'call':
      enqueue(connection, m);
      return;
    case 'cancel':
      connection.running.get(String(m.id ?? ''))?.abort();
      return;
    case 'job-opened':
      settle(connection, `open:${String(m.job)}`, m);
      return;
    case 'file-ack':
      settle(connection, `file:${String(m.job)}:${String(m.seq)}`, m);
      return;
    case 'job-closed':
      settle(connection, `close:${String(m.job)}`, m);
      return;
    default:
      return;
  }
}

function onBinary(connection: Connection, data: ArrayBuffer): void {
  const { header, payload } = decodeFrame(data);
  if (header.t !== 'attachment') return;
  const id = String(header.id ?? '');
  const list = connection.attachments.get(id) ?? [];
  list[Number(header.index) || 0] = { name: String(header.name ?? ''), data: payload };
  connection.attachments.set(id, list);
}

// ---------------------------------------------------------------------------
// Aufträge
// ---------------------------------------------------------------------------

function logStart(tool: string, client: string): LinkActivity {
  const entry: LinkActivity = { id: ++activityId, at: Date.now(), tool, title: toolTitle(tool), client, state: 'running' };
  setState({ activity: [entry, ...state.activity].slice(0, MAX_ACTIVITY), calls: state.calls + 1 });
  return entry;
}

function logEnd(entry: LinkActivity, error: string | null): void {
  const done: LinkActivity = { ...entry, state: error === null ? 'ok' : 'error', ms: Date.now() - entry.at, ...(error === null ? {} : { error }) };
  setState({ activity: state.activity.map((other) => (other.id === entry.id ? done : other)) });
}

function enqueue(connection: Connection, message: Message): void {
  const id = String(message.id ?? '');
  if (id === '') return;
  const tool = String(message.tool ?? '');
  const client = String(message.client ?? '').slice(0, 80);
  const abort = new AbortController();
  connection.running.set(id, abort);
  const attachments = (connection.attachments.get(id) ?? []).filter(Boolean);
  connection.attachments.delete(id);
  connection.queue = connection.queue.then(() => runCall(connection, id, tool, message.args, client, attachments, abort));
}

async function runCall(connection: Connection, id: string, tool: string, args: unknown, client: string, attachments: { name: string; data: Uint8Array }[], abort: AbortController): Promise<void> {
  // Ist die Verbindung inzwischen weg, hat der Server dem Client bereits einen Fehler gemeldet –
  // der Auftrag wird dann nicht mehr ausgeführt, sonst liefe er nach einer Wiederholung doppelt.
  if (connection.closed) return;
  if (abort.signal.aborted) {
    connection.running.delete(id);
    send(connection, { t: 'result', id, ok: false, error: 'Der Aufruf wurde abgebrochen, bevor er an der Reihe war.' });
    return;
  }
  const entry = logStart(tool, client);
  const context: ToolContext = {
    client,
    signal: abort.signal,
    attachments,
    readOnly: getMcpSettings().readOnly,
    openFileJob: (kind, name, options) => openFileJob(connection, kind, name, options),
  };
  let reply: Message;
  let error: string | null = null;
  try {
    const answer = await executeTool(tool, args, context);
    reply = { t: 'result', id, ok: true, data: answer.data, images: answer.images };
  } catch (e) {
    error = e instanceof ToolError ? e.message : `Interner Fehler im Editor: ${e instanceof Error ? e.message : String(e)}`;
    if (!(e instanceof ToolError)) console.error('KI-Anbindung: Fehler in einem Werkzeug', e);
    reply = { t: 'result', id, ok: false, error };
  }
  connection.running.delete(id);
  send(connection, reply);
  logEnd(entry, error);
}

// ---------------------------------------------------------------------------
// Dateien an den Server
// ---------------------------------------------------------------------------

function settle(connection: Connection, key: string, message: Message): void {
  const waiter = connection.waiters.get(key);
  if (!waiter) return;
  connection.waiters.delete(key);
  waiter.resolve(message);
}

/** Schickt eine Rückfrage an den Server und wartet auf dessen Antwort unter `key`. */
function request(connection: Connection, key: string, timeoutMs: number, transmit: () => void): Promise<Message> {
  return new Promise((resolve, reject) => {
    if (connection.closed || connection.socket.readyState !== SOCKET_OPEN) {
      reject(new Error(LOST));
      return;
    }
    const timer = setTimeout(() => {
      connection.waiters.delete(key);
      reject(new Error('Der MCP-Server hat nicht rechtzeitig geantwortet.'));
    }, timeoutMs);
    connection.waiters.set(key, {
      resolve: (message) => {
        clearTimeout(timer);
        resolve(message);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    try {
      transmit();
    } catch (e) {
      clearTimeout(timer);
      connection.waiters.delete(key);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

const failure = (answer: Message, fallback: string): Error => new Error(typeof answer.error === 'string' && answer.error !== '' ? answer.error : fallback);

/** Öffnet beim Server einen Schreibauftrag: einen Exportordner oder eine Projektdatei. */
async function openFileJob(connection: Connection, kind: 'export' | 'project', name: string, options?: { overwrite?: boolean }): Promise<FileJob> {
  const job = `j${++connection.jobs}`;
  const opened = await request(connection, `open:${job}`, 30_000, () => connection.socket.send(JSON.stringify({ t: 'job-open', job, kind, name, overwrite: options?.overwrite === true })));
  if (opened.ok !== true) throw failure(opened, 'Der MCP-Server konnte das Ziel nicht anlegen.');
  let sequence = 0;
  let done = false;
  return {
    async write(path, data) {
      // Größere Rahmen weist der Server ab und trennt die Verbindung – besser vorher verständlich ablehnen.
      const tooLarge = oversizeMessage(path, data.length);
      if (tooLarge) throw new Error(tooLarge);
      const seq = ++sequence;
      // Jede Datei wird bestätigt – so entsteht Rückstau, wenn der Datenträger langsamer ist als das Rendern.
      const ack = await request(connection, `file:${job}:${seq}`, 120_000, () => connection.socket.send(encodeFrame({ t: 'file', job, seq, path }, data)));
      if (ack.ok !== true) throw failure(ack, `Der MCP-Server konnte „${path}“ nicht schreiben.`);
    },
    async commit() {
      done = true;
      const closed = await request(connection, `close:${job}`, 120_000, () => connection.socket.send(JSON.stringify({ t: 'job-close', job, commit: true })));
      if (closed.ok !== true) throw failure(closed, 'Der MCP-Server konnte das Schreiben nicht abschließen.');
      return { path: String(closed.path ?? ''), name: String(closed.name ?? ''), files: Number(closed.files) || 0, bytes: Number(closed.bytes) || 0 };
    },
    async abort() {
      if (done) return;
      done = true;
      // Ist die Verbindung weg, räumt der Server von sich aus auf.
      await request(connection, `close:${job}`, 30_000, () => connection.socket.send(JSON.stringify({ t: 'job-close', job, commit: false }))).catch(() => undefined);
    },
  };
}

// ---------------------------------------------------------------------------
// Steuerung
// ---------------------------------------------------------------------------

function settingsKey(): string {
  const settings = getMcpSettings();
  return JSON.stringify([settings.enabled, settings.address, settings.key]);
}

/** Verbindet neu – etwa nach einer Ablehnung oder um die Verbindung aus einem anderen Fenster zurückzuholen. */
export function reconnectLink(): void {
  attempt = 0;
  connect();
}

/**
 * Startet die KI-Anbindung: hält die Verbindung zum MCP-Server entsprechend den Einstellungen
 * und meldet Änderungen des Projektnamens. Einmal je Seite aufzurufen.
 */
export function startLink(): void {
  if (started) return;
  started = true;
  subscribeMcpSettings(() => {
    // „Nur lesen“ wirkt beim nächsten Auftrag; neu verbunden wird nur bei geänderter Verbindung.
    if (settingsKey() !== applied) reconnectLink();
  });
  useStore.subscribe((next, previous) => {
    if (next.doc.meta.name !== previous.doc.meta.name && current?.ready) send(current, { t: 'project', name: next.doc.meta.name });
  });
  if (typeof document !== 'undefined') {
    // Im Hintergrund bremst der Browser Zeitgeber: beim Zurückkehren gleich neu versuchen.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.status === 'waiting') reconnectLink();
    });
  }
  connect();
}

/** Nur für Tests: trennt die Verbindung und vergisst den Zustand. */
export function resetLinkForTests(): void {
  clearRetry();
  drop();
  attempt = 0;
  applied = '';
  state = { status: 'off', message: '', address: '', server: null, folders: null, activity: [], calls: 0 };
}
