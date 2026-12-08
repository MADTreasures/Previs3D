import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BridgeClient, BridgeFailure, type BridgeCommit } from '../src/bridge/client';
import { BRIDGE_MANIFEST_FORMAT, buildBridgeManifest, type BridgeManifest } from '../src/bridge/manifest';
import {
  DEFAULT_BRIDGE_SETTINGS,
  channelSlug,
  getBridgeSettings,
  parseBridgeAddress,
  resetBridgeSettingsCache,
  sanitizeBridgeSettings,
  subscribeBridgeSettings,
  updateBridgeSettings,
  type BridgeAddress,
} from '../src/bridge/settings';
import { BridgeSink } from '../src/bridge/sink';
import { makeCamera } from '../src/core/defaults';
import { insertNode } from '../src/core/document';
import { parseProject, serializeProject } from '../src/core/project/serialize';
import { createSampleProject } from '../src/examples/sample';
import { planExport, selectPasses } from '../src/export/plan';

/**
 * Editor-Seite der ComfyUI-Anbindung: Einstellungen, Client, Manifest und Übertragungsziel.
 * Das Gegenstück – Bridge-Server und Node – prüft comfyui/tests/test_previs_bridge.py; den Weg
 * vom Editor bis zu den Ausgängen der Node prüft tests/e2e/erweiterungen.cjs im Browser.
 */

// ---------------------------------------------------------------------------
// Einstellungen
// ---------------------------------------------------------------------------

describe('Kanalnamen', () => {
  const cases = JSON.parse(readFileSync(resolve(__dirname, '../comfyui/tests/kanalnamen.json'), 'utf8')).faelle as [string, string][];

  it('haben dieselbe Schreibweise wie im Bridge-Server und in der ComfyUI-Oberfläche (gemeinsame Liste)', () => {
    expect(cases.length).toBeGreaterThan(10);
    for (const [name, expected] of cases) expect(channelSlug(name), JSON.stringify(name)).toBe(expected);
  });

  it('ergeben immer einen Namen, den der Bridge-Server als Ordner annimmt', () => {
    for (const name of [null, undefined, 42, '🙂', ' - _ - ', 'x'.repeat(200), 'Ä'.repeat(40)]) {
      expect(channelSlug(name)).toMatch(/^[a-z0-9][a-z0-9_-]{0,39}$/);
    }
    expect(channelSlug(null)).toBe('standard');
    expect(channelSlug(42)).toBe('42');
  });
});

describe('Adresse des Bridge-Servers', () => {
  const ok = (input: string): BridgeAddress => {
    const parsed = parseBridgeAddress(input);
    if ('error' in parsed) throw new Error(parsed.error);
    return parsed;
  };

  it('ergänzt das Protokoll, entfernt Schrägstriche und den Pfad des Protokolls', () => {
    expect(ok('').base).toBe('http://127.0.0.1:8189');
    expect(ok('  127.0.0.1:8189 ').base).toBe('http://127.0.0.1:8189');
    expect(ok('http://127.0.0.1:8189/').base).toBe('http://127.0.0.1:8189');
    expect(ok('localhost:9000//').base).toBe('http://localhost:9000');
    expect(ok('http://127.0.0.1:8188/api/previs_bridge/v1/status').base).toBe('http://127.0.0.1:8188/api');
    expect(ok('https://comfy.example.org/previs_bridge/v1').base).toBe('https://comfy.example.org');
    expect(ok('http://[::1]:8189').base).toBe('http://[::1]:8189');
    expect(ok('HTTP://Rechner.local:8189/?x=1#y').base).toBe('http://rechner.local:8189');
  });

  it('erkennt, ob die Adresse auf diesen Rechner zeigt', () => {
    for (const address of ['127.0.0.1:8189', 'http://localhost:8189', 'http://[::1]:8189', '127.8.9.10']) expect(ok(address).loopback, address).toBe(true);
    for (const address of ['192.168.0.20:8189', 'http://rechner.local:8189', 'https://comfy.example.org', '127.example.org']) expect(ok(address).loopback, address).toBe(false);
    expect(ok('https://comfy.example.org').secure).toBe(true);
    expect(ok('192.168.0.20:8189').secure).toBe(false);
  });

  it('meldet unbrauchbare Eingaben verständlich', () => {
    for (const address of ['ftp://127.0.0.1', 'file:///tmp/x', 'http://', 'http://a b', 'http://nutzer:geheim@127.0.0.1:8189']) {
      const parsed = parseBridgeAddress(address);
      expect('error' in parsed, address).toBe(true);
      if ('error' in parsed) expect(parsed.error.length).toBeGreaterThan(20);
    }
  });
});

describe('Verbindungseinstellungen', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetBridgeSettingsCache();
  });

  function fakeStorage(initial: Record<string, string> = {}): { data: Map<string, string>; storage: Pick<Storage, 'getItem' | 'setItem'> } {
    const data = new Map(Object.entries(initial));
    return { data, storage: { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) } };
  }

  it('haben sinnvolle Vorgaben und bereinigen gespeicherte Werte', () => {
    expect(sanitizeBridgeSettings(null)).toEqual(DEFAULT_BRIDGE_SETTINGS);
    expect(sanitizeBridgeSettings({ address: '  ', channel: 7, token: ' abc ', run: 'ja' })).toEqual({ address: 'http://127.0.0.1:8189', channel: 'standard', token: 'abc', run: false });
    expect(sanitizeBridgeSettings({ address: 'rechner:9000', channel: ' Szene 2 ', run: true })).toEqual({ address: 'rechner:9000', channel: 'Szene 2', token: '', run: true });
  });

  it('stehen im Speicher des Browsers und melden Änderungen', () => {
    const { data, storage } = fakeStorage();
    vi.stubGlobal('localStorage', storage);
    resetBridgeSettingsCache();
    expect(getBridgeSettings()).toEqual(DEFAULT_BRIDGE_SETTINGS);
    let calls = 0;
    const stop = subscribeBridgeSettings(() => calls++);
    updateBridgeSettings({ address: '192.168.0.20:8189', token: 'geheim' });
    expect(calls).toBe(1);
    expect(getBridgeSettings()).toMatchObject({ address: '192.168.0.20:8189', token: 'geheim', channel: 'standard' });
    expect(JSON.parse(data.get('previs-studio.bridge.v1') ?? '{}')).toMatchObject({ address: '192.168.0.20:8189', token: 'geheim' });
    stop();
    updateBridgeSettings({ run: true });
    expect(calls).toBe(1);

    // Ein neuer Start der Anwendung liest dieselben Angaben wieder.
    resetBridgeSettingsCache();
    expect(getBridgeSettings()).toMatchObject({ address: '192.168.0.20:8189', token: 'geheim', run: true });
  });

  it('überstehen einen gesperrten oder beschädigten Speicher', () => {
    vi.stubGlobal('localStorage', { getItem: () => '{kein json', setItem: () => { throw new Error('voll'); } });
    resetBridgeSettingsCache();
    expect(getBridgeSettings()).toEqual(DEFAULT_BRIDGE_SETTINGS);
    expect(updateBridgeSettings({ channel: 'a' }).channel).toBe('a');
    expect(getBridgeSettings().channel).toBe('a');
  });
});

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  mode: string | undefined;
}

type Reply = Response | Error | ((call: Call) => Response | Error);

/** Nachbildung von fetch: beantwortet die Aufrufe der Reihe nach und merkt sie sich. */
function fakeFetch(replies: Reply[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const call: Call = { url: String(input), method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: init.body, mode: init.mode };
    calls.push(call);
    if (init.signal?.aborted) throw new DOMException('abgebrochen', 'AbortError');
    const next = replies.shift();
    if (next === undefined) throw new Error(`Unerwarteter Aufruf ${call.method} ${call.url}`);
    const reply = typeof next === 'function' ? next(call) : next;
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { fetch: impl as typeof fetch, calls };
}

const json = (data: unknown, status = 200): Response => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const identity = { name: 'previs-bridge', version: '1.0.0', protocol: 1 };
const setInfo = { name: 'standard', revision: '000004', receivedAt: '2026-01-01T10:00:00Z', project: 'Probe', frames: 12, firstFrame: 0, lastFrame: 11, fps: 24, width: 1280, height: 720, cameras: ['Kamera 1'], passes: ['rgb', 'mask:Figuren'], files: 26, bytes: 1000, revisions: ['000003', '000004'] };
const statusBody = { ok: true, bridge: identity, comfyui: { running: true, version: '0.9.9', clients: 1, port: 8188 }, listening: 'http://127.0.0.1:8189', tokenRequired: false, limits: { maxFileBytes: 1000, maxSetBytes: 5000 }, keepRevisions: 3, uploads: 0, channels: [setInfo] };
const failed = (): Error => new TypeError('Failed to fetch');
const errorBody = (code: string, message: string, status: number): Response => json({ ok: false, error: { code, message }, bridge: identity }, status);

const expectFailure = async (run: Promise<unknown>): Promise<BridgeFailure> => {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(BridgeFailure);
    return error as BridgeFailure;
  }
  throw new Error('Es wurde kein Fehler gemeldet.');
};

describe('Bridge-Client', () => {
  it('liest den Zustand des Bridge-Servers', async () => {
    const { fetch, calls } = fakeFetch([json(statusBody)]);
    const client = new BridgeClient({ address: '127.0.0.1:8189', fetch });
    const status = await client.status();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://127.0.0.1:8189/previs_bridge/v1/status');
    expect(status.bridge.version).toBe('1.0.0');
    expect(status.comfyui).toEqual({ running: true, version: '0.9.9', clients: 1, port: 8188 });
    expect(status.channels[0]).toMatchObject({ name: 'standard', revision: '000004', frames: 12, fps: 24, width: 1280, height: 720 });
    expect(status.limits.maxFileBytes).toBe(1000);
  });

  it('stellt einfache Anfragen ohne eigene Kopfzeilen – der Browser braucht dann keine Vorabanfrage je Datei', async () => {
    const id = 'a'.repeat(32);
    const { fetch, calls } = fakeFetch([json({ ok: true, id, channel: 'standard', limits: statusBody.limits }), json({ ok: true, bytes: 3 })]);
    const client = new BridgeClient({ address: 'http://127.0.0.1:8189', fetch });
    const begun = await client.begin('standard');
    await client.upload(begun.id, 'mask_figuren/frame_000000.png', new Uint8Array([1, 2, 3]));
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ['POST', 'http://127.0.0.1:8189/previs_bridge/v1/sets'],
      ['POST', `http://127.0.0.1:8189/previs_bridge/v1/sets/${id}/files/mask_figuren/frame_000000.png`],
    ]);
    for (const call of calls) expect(call.headers).toEqual({});
    expect(calls[0].body).toBe('{"channel":"standard"}');
    expect(calls[1].body).toBeInstanceOf(Uint8Array);
  });

  it('sendet den Zugangsschlüssel als Bearer-Kopfzeile und weist unbrauchbare Schlüssel zurück', async () => {
    const { fetch, calls } = fakeFetch([json(statusBody)]);
    await new BridgeClient({ address: '127.0.0.1:8189', token: ' geheim-123 ', fetch }).status();
    expect(calls[0].headers).toEqual({ Authorization: 'Bearer geheim-123' });
    expect(() => new BridgeClient({ address: '127.0.0.1:8189', token: 'zwei worte', fetch })).toThrowError(/Zugangsschlüssel/);
    expect(() => new BridgeClient({ address: '127.0.0.1:8189', token: 'schlüssel', fetch })).toThrowError(BridgeFailure);
  });

  it('meldet eine unbrauchbare Adresse, bevor etwas gesendet wird', () => {
    const { fetch, calls } = fakeFetch([]);
    expect(() => new BridgeClient({ address: 'ftp://x', fetch })).toThrowError(/http:\/\//);
    expect(calls).toHaveLength(0);
  });

  it('übernimmt Fehlermeldungen des Bridge-Servers samt Kennung', async () => {
    const { fetch } = fakeFetch([errorBody('token', 'Der Zugangsschlüssel stimmt nicht mit dem des Bridge-Servers überein.', 401), errorBody('origin', 'Der Editor läuft unter https://previs.example.org. Diese Herkunft ist für den Bridge-Server nicht freigegeben.', 403)]);
    const client = new BridgeClient({ address: '127.0.0.1:8189', fetch });
    let failure = await expectFailure(client.status());
    expect([failure.code, failure.status]).toEqual(['token', 401]);
    expect(failure.message).toContain('stimmt nicht');
    failure = await expectFailure(client.begin('standard'));
    expect([failure.code, failure.status]).toEqual(['origin', 403]);
    expect(failure.message).toContain('nicht freigegeben');
  });

  it('unterscheidet „kein Server“ von „Server antwortet, Browser sperrt die Antwort“', async () => {
    // Zweiter Aufruf ist jeweils der Versuch ohne Zugriff auf die Antwort (mode: no-cors).
    let run = fakeFetch([failed(), failed()]);
    let failure = await expectFailure(new BridgeClient({ address: '127.0.0.1:8189', fetch: run.fetch, pageProtocol: 'http:', pageHost: '127.0.0.1' }).status());
    expect(failure.code).toBe('nicht_erreichbar');
    expect(failure.message).toContain('antwortet kein Server');
    expect(failure.message).not.toContain('lokalen Netzwerk');
    expect(run.calls.map((c) => c.mode)).toEqual(['cors', 'no-cors']);

    run = fakeFetch([failed(), new Response(null, { status: 200 })]);
    failure = await expectFailure(new BridgeClient({ address: '127.0.0.1:8188', fetch: run.fetch, pageProtocol: 'http:', pageHost: 'localhost' }).status());
    expect(failure.code).toBe('gesperrt');
    expect(failure.message).toContain('--enable-cors-header');
    expect(failure.message).toContain('http://127.0.0.1:8189');
  });

  it('weist auf die Sperren des Browsers hin: https-Seite mit http-Adresse, Seite aus dem Internet', async () => {
    let run = fakeFetch([failed()]);
    let failure = await expectFailure(new BridgeClient({ address: 'http://192.168.0.20:8189', fetch: run.fetch, pageProtocol: 'https:', pageHost: 'previs.example.org' }).status());
    expect(failure.code).toBe('mixed');
    expect(failure.message).toContain('https');
    expect(run.calls).toHaveLength(1); // keine zweite Anfrage: Der Grund steht fest.

    // https-Seite und Adresse auf diesem Rechner: erlaubt – der Hinweis gilt dem lokalen Netzwerk.
    run = fakeFetch([failed(), failed()]);
    failure = await expectFailure(new BridgeClient({ address: 'http://127.0.0.1:8189', fetch: run.fetch, pageProtocol: 'https:', pageHost: 'previs.example.org' }).status());
    expect(failure.code).toBe('nicht_erreichbar');
    expect(failure.message).toContain('lokalen Netzwerk');
  });

  it('erkennt fremde Server und unpassende Versionen', async () => {
    let failure = await expectFailure(new BridgeClient({ address: '127.0.0.1:8188', fetch: fakeFetch([new Response('404: Not Found', { status: 404 })]).fetch }).status());
    expect([failure.code, failure.status]).toEqual(['kein_bridge', 404]);
    expect(failure.message).toContain('nicht das Paket „Previs Bridge“');

    failure = await expectFailure(new BridgeClient({ address: '127.0.0.1:8188', fetch: fakeFetch([json({ ok: true, name: 'etwas anderes' })]).fetch }).status());
    expect(failure.code).toBe('kein_bridge');

    failure = await expectFailure(new BridgeClient({ address: '127.0.0.1:8189', fetch: fakeFetch([json({ ...statusBody, bridge: { ...identity, protocol: 2 } })]).fetch }).status());
    expect(failure.code).toBe('protokoll');
    expect(failure.message).toContain('Protokollversion 2');
  });

  it('wiederholt eine abgerissene Datei, ohne dazwischen Probeanfragen zu stellen', async () => {
    const id = 'b'.repeat(32);
    let run = fakeFetch([failed(), errorBody('abgebrochen', 'Die Datei „rgb/frame_000000.png“ kam unvollständig an.', 400), json({ ok: true, bytes: 2 })]);
    await new BridgeClient({ address: '127.0.0.1:8189', fetch: run.fetch }).upload(id, 'rgb/frame_000000.png', new Uint8Array([1, 2]));
    expect(run.calls).toHaveLength(3);
    expect(new Set(run.calls.map((c) => c.url)).size).toBe(1);
    expect(run.calls.every((c) => c.method === 'POST' && c.mode === 'cors')).toBe(true);

    // Dauerhaft unerreichbar: nach drei Versuchen die erklärende Meldung.
    run = fakeFetch([failed(), failed(), failed(), failed()]);
    const failure = await expectFailure(new BridgeClient({ address: '127.0.0.1:8189', fetch: run.fetch, pageProtocol: 'http:', pageHost: 'localhost' }).upload(id, 'rgb/frame_000000.png', new Uint8Array([1])));
    expect(failure.code).toBe('nicht_erreichbar');
    expect(run.calls.map((c) => c.mode)).toEqual(['cors', 'cors', 'cors', 'no-cors']);

    // Eine Ablehnung des Servers wird nicht wiederholt.
    run = fakeFetch([errorBody('kein_png', 'Die Datei „rgb/frame_000000.png“ ist keine PNG-Datei.', 400)]);
    expect((await expectFailure(new BridgeClient({ address: '127.0.0.1:8189', fetch: run.fetch }).upload(id, 'rgb/frame_000000.png', new Uint8Array([1])))).code).toBe('kein_png');
    expect(run.calls).toHaveLength(1);
  });

  it('veröffentlicht mit Manifest und Startwunsch und verwirft mit DELETE', async () => {
    const id = 'c'.repeat(32);
    const manifest = { format: BRIDGE_MANIFEST_FORMAT, version: 1, project: 'Probe', editor: 'Previs Studio', fps: 24, width: 64, height: 36, frames: [0], views: [] } as BridgeManifest;
    const { fetch, calls } = fakeFetch([json({ ok: true, channel: 'standard', revision: '000005', set: { ...setInfo, revision: '000005' }, runRequested: true, comfyui: { running: true, clients: 0 } }), json({ ok: true })]);
    const client = new BridgeClient({ address: '127.0.0.1:8189', fetch });
    const result = await client.commit(id, manifest, true);
    expect(result).toMatchObject({ channel: 'standard', revision: '000005', runRequested: true, comfyui: { running: true, clients: 0 } });
    expect(JSON.parse(String(calls[0].body))).toEqual({ manifest, run: true });
    expect(calls[0].url).toBe(`http://127.0.0.1:8189/previs_bridge/v1/sets/${id}/commit`);
    await client.discard(id);
    expect([calls[1].method, calls[1].url]).toEqual(['DELETE', `http://127.0.0.1:8189/previs_bridge/v1/sets/${id}`]);
  });

  it('bricht auf Wunsch ab, ohne eine Fehlermeldung zu erfinden', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetch, calls } = fakeFetch([json(statusBody)]);
    await expect(new BridgeClient({ address: '127.0.0.1:8189', fetch }).status(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Exportplan und Manifest
// ---------------------------------------------------------------------------

describe('Exportziel ComfyUI', () => {
  function setup() {
    const doc = createSampleProject();
    const settings = structuredClone(doc.exportSettings);
    settings.passes = selectPasses('rgb', 'depth', 'pose', 'mask', 'contour');
    settings.target = 'comfyui';
    return { doc, settings };
  }

  it('überträgt immer die Bildfolgen samt Metadaten – kein Video, keine Einzeldatei', () => {
    const { doc, settings } = setup();
    settings.video = { ...settings.video, enabled: true, only: true, passes: ['rgb'] };
    const plan = planExport(doc, settings, 0);
    expect(plan.problems).toEqual([]);
    expect(plan.videos).toEqual([]);
    expect(plan.writeImages).toBe(true);
    expect(plan.singleVideo).toBe(false);
    expect(plan.warnings.some((w) => w.includes('Vorschauvideo'))).toBe(true);
    expect(plan.outputs.map((o) => o.folder)).toEqual(['rgb', 'depth', 'pose', 'mask_alle_figuren', 'mask_figur_gehend', 'contour']);
    expect(plan.totalFiles).toBe(6 * 120 + 120 + 2);

    // Dasselbe als ZIP: nur das Video.
    const zip = planExport(doc, { ...settings, target: 'zip' }, 0);
    expect(zip.singleVideo).toBe(true);
  });

  it('sendet auch ein einzelnes Bild als vollständigen Stand statt als PNG-Download', () => {
    const { doc, settings } = setup();
    settings.passes = selectPasses('rgb');
    settings.range.mode = 'current';
    const plan = planExport(doc, settings, 7);
    expect(plan.singleImage).toBe(false);
    expect(plan.frames).toEqual([7]);
    expect(plan.totalFiles).toBe(3);
    expect(planExport(doc, { ...settings, target: 'zip' }, 7).singleImage).toBe(true);
  });

  it('beschreibt den Stand im Manifest: Frames in Reihenfolge, Bildrate, Größe, Kamera, Durchläufe', () => {
    const { doc, settings } = setup();
    settings.depth.bitDepth = 16;
    settings.rgb.transparentBackground = true;
    settings.range = { mode: 'custom', startFrame: 10, endFrame: 14 };
    const plan = planExport(doc, settings, 0);
    const manifest = buildBridgeManifest(doc, plan, settings);
    expect(manifest.format).toBe('previs-bridge-set');
    expect(manifest.version).toBe(1);
    expect(manifest.project).toBe(doc.meta.name);
    expect(manifest.editor).toMatch(/^Previs Studio \d+\.\d+\.\d+$/);
    expect([manifest.fps, manifest.width, manifest.height]).toEqual([doc.timeline.fps, doc.output.width, doc.output.height]);
    expect(manifest.frames).toEqual([10, 11, 12, 13, 14]);
    expect(manifest.views).toHaveLength(1);
    expect(manifest.views[0].folder).toBe('');
    expect(manifest.views[0].camera).toEqual({ id: plan.cameraId, name: doc.nodes[plan.cameraId!].name });
    expect(manifest.views[0].passes).toEqual([
      { id: 'rgb', folder: 'rgb', alpha: true },
      { id: 'depth', folder: 'depth', bitDepth: 16 },
      { id: 'pose', folder: 'pose' },
      { id: 'mask', folder: 'mask_alle_figuren', layer: 'Alle Figuren' },
      { id: 'mask', folder: 'mask_figur_gehend', layer: 'Figur gehend' },
      { id: 'contour', folder: 'contour' },
    ]);
    // Das Manifest ist eine eigenständige Kopie: Der Plan lässt sich danach nicht mehr verfälschen.
    manifest.frames.push(99);
    expect(plan.frames).toHaveLength(5);
  });

  it('führt bei mehreren Kameras je Kamera eine Ansicht mit eigenem Ordner', () => {
    const doc = createSampleProject();
    const first = doc.nodes[doc.activeCameraId!];
    const second = makeCamera('Nah dran');
    const third = makeCamera('Nah dran');
    insertNode(doc, second);
    insertNode(doc, third);
    const settings = structuredClone(doc.exportSettings);
    settings.target = 'comfyui';
    settings.passes = selectPasses('rgb', 'depth');
    settings.range = { mode: 'custom', startFrame: 3, endFrame: 5 };
    settings.multiCamera = true;
    settings.cameraIds = [third.id, first.id, second.id];
    const plan = planExport(doc, settings, 0);
    expect(plan.problems).toEqual([]);
    const manifest = buildBridgeManifest(doc, plan, settings);
    expect(manifest.frames).toEqual([3, 4, 5]);
    expect(manifest.views.map((view) => view.camera)).toEqual(plan.cameras.map((camera) => ({ id: camera.id, name: camera.name })));
    expect(manifest.views.map((view) => view.folder)).toEqual(plan.cameras.map((camera) => camera.folder));
    // Gleichnamige Kameras erhalten unterscheidbare Ordner; kein Ordner ist leer.
    expect(new Set(manifest.views.map((view) => view.folder)).size).toBe(3);
    expect(manifest.views.every((view) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(view.folder))).toBe(true);
    expect(manifest.views.filter((view) => view.camera.name === 'Nah dran').map((view) => view.folder)).toEqual(['nah_dran', 'nah_dran_2']);
    for (const view of manifest.views) {
      expect(view.passes).toEqual([
        { id: 'rgb', folder: 'rgb', alpha: false },
        { id: 'depth', folder: 'depth', bitDepth: settings.depth.bitDepth },
      ]);
    }
    // Die Übertragung enthält je Kamera Bilder, Metadaten und Liesmich – dazu die Übersicht.
    expect(plan.totalFiles).toBe(3 * (2 * 3 + 2) + 2);
    // Mit nur einer angekreuzten Kamera bleibt es beim bisherigen Aufbau ohne Kameraordner.
    settings.cameraIds = [second.id];
    const single = buildBridgeManifest(doc, planExport(doc, settings, 0), settings);
    expect(single.views).toEqual([{ camera: { id: second.id, name: 'Nah dran' }, folder: '', passes: manifest.views[0].passes }]);
  });

  it('bleibt beim Speichern und Öffnen des Projekts erhalten; unbekannte Ziele fallen auf ZIP zurück', () => {
    const { doc, settings } = setup();
    doc.exportSettings = settings;
    expect(parseProject(serializeProject(doc)).doc.exportSettings.target).toBe('comfyui');
    const raw = JSON.parse(serializeProject(doc));
    raw.exportSettings.target = 'cloud';
    expect(parseProject(raw).doc.exportSettings.target).toBe('zip');
    // Adresse, Kanal und Schlüssel der Verbindung gehören nicht ins Projekt.
    expect(Object.keys(raw.exportSettings).filter((key) => /bridge|address|token|comfy/i.test(key))).toEqual([]);
    expect(serializeProject(doc)).not.toMatch(/127\.0\.0\.1|"token"|"address"|bridge/i);
  });
});

// ---------------------------------------------------------------------------
// Übertragungsziel
// ---------------------------------------------------------------------------

describe('Übertragung an den Bridge-Server', () => {
  const manifest = { format: BRIDGE_MANIFEST_FORMAT, version: 1, project: 'Probe', editor: 'Previs Studio', fps: 24, width: 64, height: 36, frames: [0, 1], views: [] } as BridgeManifest;

  /** Nachbildung des Clients: zeichnet auf, was der Sink tut, und lässt Übertragungen auf Abruf enden. */
  function fakeClient(options: { failAt?: number; maxFileBytes?: number; maxSetBytes?: number } = {}) {
    const log: string[] = [];
    const waiting: (() => void)[] = [];
    let active = 0;
    let peak = 0;
    let uploads = 0;
    const client = {
      base: 'http://127.0.0.1:8189',
      status: async () => void log.push('status'),
      begin: async (channel: string) => {
        log.push(`begin ${channel}`);
        return { id: 'd'.repeat(32), channel, limits: { maxFileBytes: options.maxFileBytes ?? 1e9, maxSetBytes: options.maxSetBytes ?? 1e9 } };
      },
      upload: async (_id: string, path: string, _data: Uint8Array, signal?: AbortSignal) => {
        const index = uploads++;
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve, reject) => {
          waiting.push(resolve);
          signal?.addEventListener('abort', () => reject(new DOMException('abgebrochen', 'AbortError')));
        });
        active--;
        if (options.failAt === index) throw new BridgeFailure('ablage', `Die Datei „${path}“ ließ sich nicht speichern.`, 507);
        log.push(`upload ${path}`);
      },
      commit: async (_id: string, sent: BridgeManifest, run: boolean): Promise<BridgeCommit> => {
        log.push(`commit ${sent.frames.length} run=${run}`);
        return { channel: 'standard', revision: '000007', set: { ...setInfo, revision: '000007' }, runRequested: run, comfyui: { running: true, version: null, clients: 2, port: 8188 } };
      },
      discard: async () => void log.push('discard'),
    };
    const release = async (count = 1): Promise<void> => {
      for (let i = 0; i < count; i++) waiting.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { client: client as unknown as BridgeClient, log, release, peak: () => peak, waitingCount: () => waiting.length };
  }

  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it('prüft erst die Verbindung, überträgt dann jede Datei und veröffentlicht am Ende', async () => {
    const fake = fakeClient();
    const sink = await BridgeSink.create(fake.client, { channel: 'standard', manifest: () => manifest, run: true, parallel: 2 });
    expect(fake.log).toEqual(['status', 'begin standard']);
    await sink.write('rgb/frame_000000.png', new Uint8Array(10));
    await sink.write('rgb/frame_000001.png', new Uint8Array(20));
    expect([sink.files, sink.bytes]).toEqual([2, 30]);
    const closing = sink.close();
    await fake.release(2);
    const result = await closing;
    expect(fake.log).toEqual(['status', 'begin standard', 'upload rgb/frame_000000.png', 'upload rgb/frame_000001.png', 'commit 2 run=true']);
    expect(result).toEqual({
      kind: 'comfyui',
      name: 'Kanal „standard“ · Stand 000007',
      files: 2,
      bytes: 30,
      bridge: { address: 'http://127.0.0.1:8189', channel: 'standard', revision: '000007', runRequested: true, comfyRunning: true, clients: 2 },
    });
    // Nach dem Veröffentlichen gibt es nichts mehr zu verwerfen.
    await sink.abort();
    expect(fake.log).not.toContain('discard');
  });

  it('lässt nur wenige Übertragungen gleichzeitig laufen und bremst den Exporter', async () => {
    const fake = fakeClient();
    const sink = await BridgeSink.create(fake.client, { channel: 'standard', manifest: () => manifest, run: false, parallel: 2 });
    await sink.write('a/frame_000000.png', new Uint8Array(1));
    await sink.write('a/frame_000001.png', new Uint8Array(1));
    let third = false;
    const pending = sink.write('a/frame_000002.png', new Uint8Array(1)).then(() => {
      third = true;
    });
    await settle();
    expect(third).toBe(false); // wartet auf einen freien Platz
    expect(fake.peak()).toBe(2);
    await fake.release(1);
    await pending;
    expect(third).toBe(true);
    const closing = sink.close();
    await fake.release(2);
    await closing;
    expect(fake.peak()).toBe(2);
  });

  it('meldet eine gescheiterte Datei beim nächsten Schreiben oder beim Abschluss und veröffentlicht dann nichts', async () => {
    const fake = fakeClient({ failAt: 0 });
    const sink = await BridgeSink.create(fake.client, { channel: 'standard', manifest: () => manifest, run: false, parallel: 2 });
    await sink.write('rgb/frame_000000.png', new Uint8Array(1));
    await fake.release(1);
    await expect(sink.write('rgb/frame_000001.png', new Uint8Array(1))).rejects.toMatchObject({ code: 'ablage' });
    await expect(sink.close()).rejects.toMatchObject({ code: 'ablage' });
    expect(fake.log.some((entry) => entry.startsWith('commit'))).toBe(false);
    await sink.abort();
    expect(fake.log.at(-1)).toBe('discard');
  });

  it('bricht laufende Übertragungen ab und verwirft die Übertragung auf dem Server', async () => {
    const fake = fakeClient();
    const sink = await BridgeSink.create(fake.client, { channel: 'standard', manifest: () => manifest, run: false });
    await sink.write('rgb/frame_000000.png', new Uint8Array(1));
    await sink.write('rgb/frame_000001.png', new Uint8Array(1));
    await sink.abort();
    expect(fake.log).toEqual(['status', 'begin standard', 'discard']);
  });

  it('weist zu große Dateien und Übertragungen mit Verweis auf die Einstellung des Pakets zurück', async () => {
    let fake = fakeClient({ maxFileBytes: 2 * 1024 * 1024 });
    let sink = await BridgeSink.create(fake.client, { channel: 'standard', manifest: () => manifest, run: false });
    await expect(sink.write('rgb/frame_000000.png', new Uint8Array(3 * 1024 * 1024))).rejects.toThrowError(/max_file_mb/);
    expect(fake.waitingCount()).toBe(0);

    fake = fakeClient({ maxSetBytes: 4 * 1024 * 1024 });
    sink = await BridgeSink.create(fake.client, { channel: 'standard', manifest: () => manifest, run: false });
    await sink.write('rgb/frame_000000.png', new Uint8Array(3 * 1024 * 1024));
    await expect(sink.write('rgb/frame_000001.png', new Uint8Array(3 * 1024 * 1024))).rejects.toThrowError(/max_set_gb/);
  });

  it('gibt einen Fehler beim Verbindungsaufbau unverändert weiter – vor dem ersten Bild', async () => {
    const fake = fakeClient();
    (fake.client as unknown as { status: () => Promise<void> }).status = async () => {
      throw new BridgeFailure('nicht_erreichbar', 'Unter http://127.0.0.1:8189 antwortet kein Server.');
    };
    await expect(BridgeSink.create(fake.client, { channel: 'standard', manifest: () => manifest, run: false })).rejects.toMatchObject({ code: 'nicht_erreichbar' });
    expect(fake.log).toEqual([]);
  });
});
