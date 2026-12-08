import { DEFAULT_BRIDGE_ADDRESS, isLoopbackHost, parseBridgeAddress, type BridgeAddress } from './settings';
import type { BridgeManifest } from './manifest';

/**
 * Client für das Protokoll des Custom-Node-Pakets „Previs Bridge“ (comfyui/previs_bridge).
 *
 *    GET    /previs_bridge/v1/status                  Zustand, Kanäle, neuester Stand je Kanal
 *    POST   /previs_bridge/v1/sets                    Übertragung beginnen
 *    POST   /previs_bridge/v1/sets/<id>/files/<pfad>  eine Datei (Rohdaten)
 *    POST   /previs_bridge/v1/sets/<id>/commit        als neuen Stand veröffentlichen
 *    DELETE /previs_bridge/v1/sets/<id>               Übertragung verwerfen
 *
 * Alle Fehler werden zu einer `BridgeFailure` mit einer Meldung, die der Dialog unverändert
 * anzeigen kann. Meldungen des Bridge-Servers sind bereits für Menschen geschrieben und werden
 * übernommen; für alles, was den Server gar nicht erreicht, entsteht die Meldung hier.
 */

export const BRIDGE_NAME = 'previs-bridge';
export const BRIDGE_PROTOCOL = 1;
export const BRIDGE_PREFIX = '/previs_bridge/v1';

export class BridgeFailure extends Error {
  constructor(
    /** Kurzkennung: vom Server (z. B. „token“, „origin“, „unvollstaendig“) oder vom Client. */
    readonly code: string,
    message: string,
    /** HTTP-Status, falls der Server geantwortet hat. */
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'BridgeFailure';
  }
}

/** Kurzbeschreibung eines veröffentlichten Stands (wie `summarize` im Bridge-Server). */
export interface BridgeSetInfo {
  name: string;
  revision: string;
  receivedAt: string | null;
  project: string;
  frames: number;
  firstFrame: number;
  lastFrame: number;
  fps: number;
  width: number;
  height: number;
  cameras: string[];
  passes: string[];
  files: number | null;
  bytes: number | null;
  revisions: string[];
}

/** Angaben zur ComfyUI-Instanz, in der das Paket läuft. */
export interface BridgeHostInfo {
  running: boolean;
  version: string | null;
  /** Zahl der geöffneten ComfyUI-Fenster; null, wenn unbekannt. */
  clients: number | null;
  port: number | null;
}

export interface BridgeLimits {
  maxFileBytes: number;
  maxSetBytes: number;
}

export interface BridgeStatus {
  bridge: { name: string; version: string; protocol: number };
  comfyui: BridgeHostInfo;
  /** Adresse des eigenen Ports des Bridge-Servers oder null, wenn er nicht geöffnet ist. */
  listening: string | null;
  tokenRequired: boolean;
  limits: BridgeLimits;
  keepRevisions: number;
  channels: BridgeSetInfo[];
}

export interface BridgeBegin {
  id: string;
  channel: string;
  limits: BridgeLimits;
}

export interface BridgeCommit {
  channel: string;
  revision: string;
  set: BridgeSetInfo;
  runRequested: boolean;
  comfyui: BridgeHostInfo;
}

export interface BridgeClientOptions {
  address: string;
  token?: string;
  /** Austauschbar für Tests. */
  fetch?: typeof fetch;
  /** Protokoll der Seite, auf der der Editor läuft („http:“ oder „https:“). */
  pageProtocol?: string;
  /** Rechnername der Seite, auf der der Editor läuft. */
  pageHost?: string;
}

const STATUS_TIMEOUT_MS = 8000;
const TRANSFER_TIMEOUT_MS = 120000;
const UPLOAD_RETRIES = 2;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

function isAbort(error: unknown): boolean {
  return isObject(error) && (error as { name?: unknown }).name === 'AbortError';
}

/** Die Anfrage hat den Server nicht erreicht oder die Antwort kam nicht an (Grund unbekannt). */
class TransportError extends Error {}

function readHost(raw: unknown): BridgeHostInfo {
  const data = isObject(raw) ? raw : {};
  return {
    running: data.running === true,
    version: typeof data.version === 'string' && data.version ? data.version : null,
    clients: typeof data.clients === 'number' ? data.clients : null,
    port: typeof data.port === 'number' ? data.port : null,
  };
}

function readLimits(raw: unknown): BridgeLimits {
  const data = isObject(raw) ? raw : {};
  return { maxFileBytes: num(data.maxFileBytes, Infinity), maxSetBytes: num(data.maxSetBytes, Infinity) };
}

export function readSetInfo(raw: unknown): BridgeSetInfo | null {
  if (!isObject(raw) || typeof raw.name !== 'string' || typeof raw.revision !== 'string') return null;
  return {
    name: raw.name,
    revision: raw.revision,
    receivedAt: typeof raw.receivedAt === 'string' ? raw.receivedAt : null,
    project: str(raw.project),
    frames: num(raw.frames),
    firstFrame: num(raw.firstFrame),
    lastFrame: num(raw.lastFrame),
    fps: num(raw.fps),
    width: num(raw.width),
    height: num(raw.height),
    cameras: strings(raw.cameras),
    passes: strings(raw.passes),
    files: typeof raw.files === 'number' ? raw.files : null,
    bytes: typeof raw.bytes === 'number' ? raw.bytes : null,
    revisions: strings(raw.revisions),
  };
}

export class BridgeClient {
  readonly address: BridgeAddress;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  /** Der Browser sperrt die Verbindung: https-Seite, http-Adresse auf einem anderen Rechner. */
  private readonly mixedContent: boolean;
  /** Der Editor wurde nicht von diesem Rechner geladen (dann kann der Browser lokale Adressen sperren). */
  private readonly remotePage: boolean;

  constructor(options: BridgeClientOptions) {
    const parsed = parseBridgeAddress(options.address);
    if ('error' in parsed) throw new BridgeFailure('adresse', parsed.error);
    this.address = parsed;
    this.token = (options.token ?? '').trim();
    // Kopfzeilen dürfen nur druckbare ASCII-Zeichen tragen.
    if (!/^[\x21-\x7e]*$/.test(this.token)) {
      throw new BridgeFailure('token', 'Der Zugangsschlüssel enthält Leerzeichen oder Sonderzeichen, die sich nicht übertragen lassen. Bitte genau den Wert aus config.json des Pakets eintragen.');
    }
    const fetchImpl = options.fetch ?? (typeof fetch === 'function' ? fetch : undefined);
    if (!fetchImpl) throw new BridgeFailure('umgebung', 'Dieser Browser kann keine Verbindung zu ComfyUI aufbauen.');
    this.fetchImpl = options.fetch ? fetchImpl : fetchImpl.bind(globalThis);
    const page = typeof location === 'undefined' ? null : location;
    const pageProtocol = options.pageProtocol ?? page?.protocol ?? 'http:';
    const pageHost = options.pageHost ?? page?.hostname ?? 'localhost';
    this.mixedContent = pageProtocol === 'https:' && !parsed.secure && !parsed.loopback;
    this.remotePage = pageProtocol !== 'file:' && pageHost !== '' && !isLoopbackHost(pageHost);
  }

  get base(): string {
    return this.address.base;
  }

  // ------------------------------------------------------------------ Aufrufe

  /** Fragt den Zustand ab und prüft, ob unter der Adresse wirklich ein passender Bridge-Server antwortet. */
  async status(signal?: AbortSignal): Promise<BridgeStatus> {
    const data = await this.request('GET', '/status', undefined, signal, STATUS_TIMEOUT_MS);
    const bridge = isObject(data.bridge) ? data.bridge : {};
    if (bridge.name !== BRIDGE_NAME) throw this.notABridge(200);
    if (bridge.protocol !== BRIDGE_PROTOCOL) {
      throw new BridgeFailure(
        'protokoll',
        `Editor und Custom-Node-Paket passen nicht zusammen: Das Paket unter ${this.base} spricht Protokollversion ${String(bridge.protocol)}, der Editor Version ${BRIDGE_PROTOCOL}. Bitte beide auf denselben Stand bringen.`,
      );
    }
    return {
      bridge: { name: BRIDGE_NAME, version: str(bridge.version, '?'), protocol: BRIDGE_PROTOCOL },
      comfyui: readHost(data.comfyui),
      listening: typeof data.listening === 'string' ? data.listening : null,
      tokenRequired: data.tokenRequired === true,
      limits: readLimits(data.limits),
      keepRevisions: num(data.keepRevisions, 0),
      channels: (Array.isArray(data.channels) ? data.channels : []).map(readSetInfo).filter((entry): entry is BridgeSetInfo => entry !== null),
    };
  }

  /** Beginnt eine Übertragung in den Kanal; liefert ihre Kennung. */
  async begin(channel: string, signal?: AbortSignal): Promise<BridgeBegin> {
    const data = await this.request('POST', '/sets', JSON.stringify({ channel }), signal, STATUS_TIMEOUT_MS);
    if (typeof data.id !== 'string' || !/^[a-f0-9]{32}$/.test(data.id)) throw this.notABridge(200);
    return { id: data.id, channel: str(data.channel, channel), limits: readLimits(data.limits) };
  }

  /**
   * Überträgt eine Datei. Dieselbe Datei erneut zu senden ersetzt sie – deshalb wird ein
   * abgerissener Versuch bis zu zweimal wiederholt.
   */
  async upload(id: string, path: string, data: Uint8Array, signal?: AbortSignal): Promise<void> {
    const route = `/sets/${id}/files/${path.split('/').map(encodeURIComponent).join('/')}`;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.send('POST', route, data, signal, TRANSFER_TIMEOUT_MS);
        return;
      } catch (error) {
        // Abgerissene Verbindung oder unvollständig angekommene Datei: noch einmal versuchen.
        const transient = error instanceof TransportError || (error instanceof BridgeFailure && error.code === 'abgebrochen');
        if (!transient || signal?.aborted) throw error;
        if (attempt >= UPLOAD_RETRIES) throw error instanceof TransportError ? await this.explainNetworkError() : error;
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  }

  /** Veröffentlicht die Übertragung als neuen Stand ihres Kanals. */
  async commit(id: string, manifest: BridgeManifest, run: boolean, signal?: AbortSignal): Promise<BridgeCommit> {
    const data = await this.request('POST', `/sets/${id}/commit`, JSON.stringify({ manifest, run }), signal, TRANSFER_TIMEOUT_MS);
    const set = readSetInfo(data.set);
    if (!set || typeof data.revision !== 'string') throw this.notABridge(200);
    return { channel: str(data.channel, set.name), revision: data.revision, set, runRequested: data.runRequested === true, comfyui: readHost(data.comfyui) };
  }

  /** Verwirft eine angefangene Übertragung. */
  async discard(id: string): Promise<void> {
    await this.request('DELETE', `/sets/${id}`, undefined, undefined, STATUS_TIMEOUT_MS);
  }

  // ---------------------------------------------------------------- Transport

  private async request(method: string, route: string, body: string | Uint8Array | undefined, signal: AbortSignal | undefined, timeoutMs: number): Promise<Record<string, unknown>> {
    try {
      return await this.send(method, route, body, signal, timeoutMs);
    } catch (error) {
      throw error instanceof TransportError ? await this.explainNetworkError() : error;
    }
  }

  private async send(method: string, route: string, body: string | Uint8Array | undefined, signal: AbortSignal | undefined, timeoutMs: number): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw new DOMException('Abgebrochen', 'AbortError');
    const url = this.base + BRIDGE_PREFIX + route;
    // Ohne eigene Kopfzeilen bleibt jede Anfrage „einfach“: Der Browser stellt dann keine
    // Vorabanfrage (Preflight) je Datei. Nur mit Zugangsschlüssel kommt eine Kopfzeile hinzu.
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const forward = (): void => controller.abort();
    signal?.addEventListener('abort', forward, { once: true });

    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : typeof body === 'string' ? body : (body as Uint8Array<ArrayBuffer>),
        signal: controller.signal,
        cache: 'no-store',
        credentials: 'omit',
        mode: 'cors',
      });
      text = await response.text();
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Abgebrochen', 'AbortError');
      if (timedOut) {
        throw new BridgeFailure('zeit', `${this.base} antwortet nicht innerhalb von ${Math.round(timeoutMs / 1000)} Sekunden. Ist ComfyUI gerade stark ausgelastet oder die Verbindung unterbrochen?`);
      }
      if (isAbort(error)) throw error;
      throw new TransportError(error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    }

    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (isObject(data) && isObject(data.error) && typeof data.error.message === 'string') {
      throw new BridgeFailure(str(data.error.code, 'fehler'), data.error.message, response.status);
    }
    if (!response.ok || !isObject(data) || data.ok !== true) throw this.notABridge(response.status);
    return data;
  }

  private notABridge(status: number): BridgeFailure {
    return new BridgeFailure(
      'kein_bridge',
      `Unter ${this.base} antwortet ein Server, aber nicht das Paket „Previs Bridge“ (HTTP-Status ${status}). Ist das Paket in ComfyUI installiert und ComfyUI seitdem neu gestartet? ` +
        `Die Adresse des Bridge-Servers steht beim Start von ComfyUI im Protokoll (Standard: ${DEFAULT_BRIDGE_ADDRESS}).`,
      status,
    );
  }

  /**
   * Die Anfrage kam nicht durch. Der Browser verrät den Grund nicht; ein zweiter Versuch ohne
   * Zugriff auf die Antwort zeigt aber, ob unter der Adresse überhaupt ein Server antwortet.
   */
  private async explainNetworkError(): Promise<BridgeFailure> {
    if (this.mixedContent) {
      return new BridgeFailure(
        'mixed',
        `Der Editor wurde über https geladen, ${this.base} ist aber eine http-Adresse auf einem anderen Rechner – Browser sperren solche Verbindungen. ` +
          `Abhilfe: den Editor über http:// öffnen (zum Beispiel lokal mit „npm run dev“) oder ComfyUI auf demselben Rechner ansprechen (${DEFAULT_BRIDGE_ADDRESS}).`,
      );
    }
    let answered = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      await this.fetchImpl(`${this.base}${BRIDGE_PREFIX}/status`, { method: 'GET', mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: controller.signal });
      answered = true;
    } catch {
      answered = false;
    } finally {
      clearTimeout(timer);
    }
    if (answered) {
      return new BridgeFailure(
        'gesperrt',
        `Unter ${this.base} antwortet ein Server, der Browser darf die Antwort aber nicht lesen. Wahrscheinlich ist das die Adresse von ComfyUI selbst und nicht die des Bridge-Servers: ` +
          `Bitte die Adresse aus dem Startprotokoll von ComfyUI eintragen (Standard: ${DEFAULT_BRIDGE_ADDRESS}) – oder ComfyUI mit „--enable-cors-header“ starten.`,
      );
    }
    return new BridgeFailure(
      'nicht_erreichbar',
      `Unter ${this.base} antwortet kein Server. Läuft ComfyUI, und ist das Paket „Previs Bridge“ installiert? ` +
        `Die Adresse des Bridge-Servers steht beim Start von ComfyUI im Protokoll (Standard: ${DEFAULT_BRIDGE_ADDRESS}).` +
        (this.remotePage ? ' Wurde der Editor von einer Internetadresse geladen, muss der Browser außerdem den Zugriff auf Geräte im lokalen Netzwerk erlauben.' : ''),
    );
  }
}

/** Meldung für den Dialog, gleich welcher Fehler aufgetreten ist. */
export function describeBridgeError(error: unknown): string {
  if (error instanceof BridgeFailure) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
