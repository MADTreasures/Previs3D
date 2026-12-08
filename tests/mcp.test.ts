import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket as ServerSocket } from 'ws';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { FileError, FileStore, safeName, safeRelativePath } from '../mcp/lib/files.mjs';
import { Hub, sameKey } from '../mcp/lib/hub.mjs';
import * as serverProtocol from '../mcp/lib/protocol.mjs';
import { createServerFactory, dropNulls, findUnknownKey, toToolResult, userAgentName } from '../mcp/lib/server.mjs';
import * as catalog from '../mcp/lib/tools.mjs';
import { USAGE, UsageError, VERSION, parseArgs, run } from '../mcp/previs-mcp.mjs';

import type { AssetNode, AssetRecord, CameraNode, FigureNode, LightNode, PrimitiveNode, PropNode, Quat, SceneNode, Vec3 } from '../src/core/types';
import { APP_VERSION, JOINT_IDS } from '../src/core/types';
import { CHANNEL_LABELS } from '../src/core/animation/interpolate';
import { findTrack } from '../src/core/animation/tracks';
import { makeAssetInstance, makeFigure, makePrimitive } from '../src/core/defaults';
import { insertNode } from '../src/core/document';
import { PROPORTION_LIMITS } from '../src/core/figure/rig';
import { eulerDegFromQuat, focalLengthToFov, lookAtQuat, quatAngleDeg, quatFromEulerDeg, rotateVec3 } from '../src/core/math';
import { PRIMITIVES, PROPS } from '../src/core/shapes';
import { createStarterProject } from '../src/examples/sample';
import { PASS_ORDER } from '../src/export/plan';
import { ToolError } from '../src/mcp/args';
import { READ_ONLY_TOOLS, TOOL_NAMES, executeTool, toolTitle } from '../src/mcp/commands';
import { CATALOG_SECTIONS } from '../src/mcp/describe';
import { getLinkState, reconnectLink, resetLinkForTests, startLink } from '../src/mcp/link';
import { PREVIEW_VIEWS } from '../src/mcp/preview';
import * as editorProtocol from '../src/mcp/protocol';
import { DEFAULT_MCP_SETTINGS, getMcpSettings, parseLinkAddress, resetMcpSettingsCache, sanitizeMcpSettings, updateMcpSettings } from '../src/mcp/settings';
import type { FileJob, ToolContext } from '../src/mcp/types';
import { registerController } from '../src/state/project';
import { beginTransaction, endTransaction, isDirty, replaceDocument, useStore } from '../src/state/store';
import type { ViewportController } from '../src/ui/viewport/controller';

/**
 * KI-Anbindung (MCP): Werkzeugkatalog, Werkzeuge im Editor und Serverprozess.
 *
 * Die Werkzeuge laufen hier gegen den echten Zustand des Editors (state/store) – ohne 3D-Ansicht.
 * Im letzten Abschnitt verbindet sich dieser Zustand über die echte WebSocket-Strecke mit einem
 * echten Serverprozess, und ein MCP-Client des offiziellen SDK ruft die Werkzeuge auf. Rendern,
 * Vorschaubilder und Export prüft der Browser-Test (tests/e2e/erweiterungen.cjs).
 */

// ---------------------------------------------------------------------------
// Hilfen
// ---------------------------------------------------------------------------

// Ergebnisse der Werkzeuge sind frei geformte Daten für das Modell.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data = any;

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return { client: 'Test', signal: new AbortController().signal, attachments: [], readOnly: false, openFileJob: null, ...over };
}

async function call(name: string, args: unknown = {}, over: Partial<ToolContext> = {}): Promise<Data> {
  return (await executeTool(name, args, ctx(over))).data;
}

/** Führt ein Werkzeug aus, das scheitern muss, und liefert die Meldung. */
async function failure(name: string, args: unknown = {}, over: Partial<ToolContext> = {}): Promise<string> {
  let result: unknown;
  try {
    result = await executeTool(name, args, ctx(over));
  } catch (e) {
    expect(e).toBeInstanceOf(ToolError);
    return (e as Error).message;
  }
  throw new Error(`${name} hätte scheitern müssen, lieferte aber ${JSON.stringify(result).slice(0, 300)}`);
}

const state = () => useStore.getState();
const doc = () => state().doc;
const labels = (): string[] => state().past.map((entry) => entry.label);

function node<T extends SceneNode = SceneNode>(name: string): T {
  const found = Object.values(doc().nodes).filter((n) => n.name === name);
  if (found.length !== 1) throw new Error(`Objekt „${name}“: ${found.length} Treffer`);
  return found[0] as T;
}

function near(actual: readonly number[], expected: readonly number[], eps = 0.002): void {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, index) => {
    expect(Math.abs(value - expected[index]), `${JSON.stringify(actual)} ≈ ${JSON.stringify(expected)}`).toBeLessThanOrEqual(eps);
  });
}

const euler = (q: Quat): Vec3 => eulerDegFromQuat(q);

/** Zwei Angaben in Euler-Winkeln meinen dieselbe Drehung (auch in unterschiedlicher Schreibweise). */
function sameRotation(actual: readonly number[], expected: readonly number[], epsDeg = 0.15): void {
  expect(actual.length).toBe(3);
  const angle = quatAngleDeg(quatFromEulerDeg(actual[0], actual[1], actual[2]), quatFromEulerDeg(expected[0], expected[1], expected[2]));
  expect(angle, `${JSON.stringify(actual)} = ${JSON.stringify(expected)}`).toBeLessThanOrEqual(epsDeg);
}

const ASSET: AssetRecord = {
  id: 'asset_test',
  name: 'Roboter',
  format: 'glb',
  rootFile: 'roboter.glb',
  files: [],
  importScale: 1,
  importRotation: [0, 0, 0],
  rigClass: 'unmapped',
  humanoidMap: {},
  boneNames: ['Hips', 'Spine', 'Head', 'LeftArm', 'RightArm'],
  clips: [
    { name: 'Gehen', duration: 1.2, tracks: 5 },
    { name: 'Winken', duration: 2, tracks: 5 },
  ],
  stats: { meshes: 1, triangles: 12, materials: 1, textures: 0, bones: 5 },
  size: [0.6, 1.7, 0.4],
  thumbnail: null,
  importedAt: new Date(0).toISOString(),
};

/** Startprojekt (drei Lichter, „Kamera 1“), auf Wunsch mit Figur „Mensch“, Würfel „Kiste“ und Modell „Modell“. */
function fixture(options: { figure?: boolean; box?: boolean; asset?: boolean } = {}): void {
  const project = createStarterProject('Testprojekt');
  if (options.figure) insertNode(project, makeFigure('Mensch'), null);
  if (options.box) insertNode(project, makePrimitive('box', 'Kiste'), null);
  if (options.asset) {
    project.assets[ASSET.id] = structuredClone(ASSET);
    insertNode(project, makeAssetInstance(ASSET, 'Modell'), null);
  }
  replaceDocument(project, { saved: true });
  useStore.setState({ autoKey: false, jointLimits: true });
}

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error(`Zeitüberschreitung: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const schemaOf = (name: string): any => catalog.TOOLS.find((tool) => tool.name === name)?.inputSchema;

/** Ersatz für die 3D-Ansicht, soweit Speichern und Öffnen sie brauchen. */
const fakeController = {
  engine: {
    assets: { readFile: async () => null, adoptFiles: async () => undefined, retain: () => undefined },
    applyDocument: () => undefined,
    sync: { computeBounds: () => undefined },
  },
  getEditorView: () => null,
  applyEditorView: () => undefined,
  focusSelection: () => undefined,
} as unknown as ViewportController;

// ---------------------------------------------------------------------------
// Katalog
// ---------------------------------------------------------------------------

describe('Werkzeugkatalog des MCP-Servers', () => {
  it('nennt dieselben Werkzeuge wie der Editor, in derselben Reihenfolge', () => {
    expect(catalog.TOOL_NAMES).toEqual(TOOL_NAMES);
    expect(catalog.TOOL_NAMES.length).toBe(30);
    expect(new Set(catalog.TOOL_NAMES).size).toBe(catalog.TOOL_NAMES.length);
    for (const name of catalog.TOOL_NAMES) expect(name).toMatch(/^[a-z][a-z0-9_]{2,40}$/);
  });

  it('stimmt in Titel und Wirkung mit dem Editor überein', () => {
    for (const tool of catalog.TOOLS) {
      expect(tool.title, tool.name).toBe(toolTitle(tool.name));
      expect(tool.readOnly === true, `${tool.name}: ändert das Projekt nicht`).toBe(READ_ONLY_TOOLS.has(tool.name));
      // Wer sich dem Client als rein lesend ausgibt, darf das Projekt nicht ändern.
      if (tool.annotations.readOnlyHint) expect(tool.readOnly, tool.name).toBe(true);
    }
  });

  it('beschreibt jedes Werkzeug vollständig', () => {
    const visit = (schema: Data, where: string): void => {
      if (!schema || typeof schema !== 'object') return;
      if (schema.properties) {
        expect(schema.type, where).toBe('object');
        expect(schema.additionalProperties, `${where}: unbekannte Angaben ausgeschlossen`).toBe(false);
        for (const key of schema.required ?? []) expect(Object.keys(schema.properties), where).toContain(key);
        for (const key of Object.keys(schema.properties)) visit(schema.properties[key], `${where}.${key}`);
      }
      if (schema.items) visit(schema.items, `${where}[]`);
      if (schema.additionalProperties && typeof schema.additionalProperties === 'object') visit(schema.additionalProperties, `${where}.*`);
      for (const option of schema.anyOf ?? []) visit(option, where);
      if (typeof schema.minimum === 'number' && typeof schema.maximum === 'number') expect(schema.minimum, where).toBeLessThanOrEqual(schema.maximum);
    };
    for (const tool of catalog.TOOLS) {
      expect(tool.title.length, tool.name).toBeGreaterThan(3);
      expect(tool.description.length, tool.name).toBeGreaterThan(40);
      expect(tool.description.length, `${tool.name}: Beschreibung bleibt überschaubar`).toBeLessThan(1500);
      expect(typeof tool.annotations.readOnlyHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations.openWorldHint, tool.name).toBe('boolean');
      if (tool.timeoutMs !== undefined) expect(tool.timeoutMs, tool.name).toBeGreaterThanOrEqual(30_000);
      const schema: Data = tool.inputSchema;
      expect(schema.type, tool.name).toBe('object');
      expect(typeof schema.properties, tool.name).toBe('object');
      visit(schema, tool.name);
    }
    expect(catalog.SERVER_INSTRUCTIONS).toContain('get_scene');
    // Manche Clients werten nur den Anfang der Anleitung aus (ChatGPT: 512 Zeichen) – der erste Absatz steht für sich.
    const opening = catalog.SERVER_INSTRUCTIONS.split('\n')[0];
    expect(opening.length).toBeLessThanOrEqual(512);
    for (const part of ['Previs Studio ist ein 3D-Editor', 'get_scene', 'render_preview', 'Meter']) expect(opening).toContain(part);
    expect(catalog.SERVER_INSTRUCTIONS).toContain('„Projekt → KI-Anbindung (MCP)“');
    expect(serverProtocol.NO_EDITOR_MESSAGE).toContain('„Projekt → KI-Anbindung (MCP)“');
  });

  it('verwendet die Aufzählungen des Editors', () => {
    expect(catalog.JOINTS).toEqual([...JOINT_IDS]);
    expect(catalog.PRIMITIVE_KINDS).toEqual(Object.keys(PRIMITIVES));
    expect(catalog.PROP_KINDS).toEqual(Object.keys(PROPS));
    expect(catalog.PASSES).toEqual([...PASS_ORDER]);
    expect(catalog.CHANNELS).toEqual(Object.keys(CHANNEL_LABELS));
    expect(catalog.CATALOG_SECTIONS).toEqual(CATALOG_SECTIONS);
    expect(catalog.PREVIEW_VIEWS).toEqual([...PREVIEW_VIEWS]);
    expect(catalog.OBJECT_KINDS).toEqual(['figure', ...Object.keys(PRIMITIVES), ...Object.keys(PROPS), ...catalog.LIGHT_KINDS, 'camera', 'group', 'asset']);
  });

  it('nennt für den Körperbau die Grenzen des Editors', () => {
    const figure = schemaOf('add_objects').properties.objects.items.properties.figure.properties;
    const camel = (key: string): string => key.replace(/_([a-z])/g, (_all, letter: string) => letter.toUpperCase());
    const keys = Object.keys(figure).filter((key) => key !== 'joint_color');
    expect(keys.map(camel).sort()).toEqual(Object.keys(PROPORTION_LIMITS).sort());
    for (const key of keys) {
      const [min, max] = PROPORTION_LIMITS[camel(key) as keyof typeof PROPORTION_LIMITS];
      expect([figure[key].minimum, figure[key].maximum], key).toEqual([min, max]);
    }
  });

  it('kennt dieselben Angaben wie der Editor', async () => {
    interface Group {
      tool: string;
      where: string;
      keys: string[];
      build: (leaf: Record<string, unknown>) => unknown;
    }
    const props = (schema: Data): string[] => Object.keys(schema.properties);
    const groups: Group[] = catalog.TOOLS.map((tool) => ({ tool: tool.name, where: '', keys: props(tool.inputSchema), build: (leaf) => leaf }));
    const add = schemaOf('add_objects').properties.objects.items;
    const update = schemaOf('update_objects').properties.updates.items;
    const scene = schemaOf('update_scene').properties;
    const pose = schemaOf('set_pose').properties;
    const settings = schemaOf('update_export_settings').properties;
    groups.push(
      { tool: 'add_objects', where: 'objects[]', keys: props(add), build: (leaf) => ({ objects: [leaf] }) },
      { tool: 'update_objects', where: 'updates[]', keys: props(update), build: (leaf) => ({ updates: [leaf] }) },
      { tool: 'add_objects', where: 'material', keys: props(add.properties.material), build: (leaf) => ({ objects: [{ kind: 'box', material: leaf }] }) },
      { tool: 'add_objects', where: 'light', keys: props(add.properties.light), build: (leaf) => ({ objects: [{ kind: 'light_spot', light: leaf }] }) },
      { tool: 'add_objects', where: 'figure', keys: props(add.properties.figure), build: (leaf) => ({ objects: [{ kind: 'figure', figure: leaf }] }) },
      { tool: 'update_objects', where: 'clip', keys: props(update.properties.clip), build: (leaf) => ({ updates: [{ id: 'Modell', clip: leaf }] }) },
      { tool: 'set_pose', where: 'joints', keys: pose.joints.propertyNames.enum, build: (leaf) => ({ id: 'Mensch', joints: leaf }) },
      { tool: 'set_pose', where: 'hands', keys: pose.hands.propertyNames.enum, build: (leaf) => ({ id: 'Mensch', hands: leaf }) },
      { tool: 'set_pose', where: 'hands.left', keys: props(pose.hands.additionalProperties.anyOf[1]), build: (leaf) => ({ id: 'Mensch', hands: { left: leaf } }) },
      { tool: 'set_pose', where: 'face', keys: props(pose.face.anyOf[1]), build: (leaf) => ({ id: 'Mensch', face: leaf }) },
      { tool: 'set_keyframes', where: 'keyframes[]', keys: props(schemaOf('set_keyframes').properties.keyframes.items), build: (leaf) => ({ keyframes: [leaf] }) },
      { tool: 'update_export_settings', where: 'mask.layers[]', keys: props(settings.mask.properties.layers.items), build: (leaf) => ({ mask: { layers: [leaf] } }) },
      { tool: 'run_export', where: 'range', keys: props(schemaOf('run_export').properties.range), build: (leaf) => ({ range: leaf }) },
      { tool: 'run_export', where: 'cameras', keys: props(schemaOf('run_export').properties.cameras), build: (leaf) => ({ cameras: leaf }) },
      { tool: 'render_preview', where: 'custom_view', keys: props(schemaOf('render_preview').properties.custom_view), build: (leaf) => ({ custom_view: leaf }) },
    );
    for (const group of ['output', 'background', 'ground', 'lighting', 'render']) {
      groups.push({ tool: 'update_scene', where: group, keys: props(scene[group]), build: (leaf) => ({ [group]: leaf }) });
    }
    for (const group of Object.keys(settings).filter((key) => settings[key].type === 'object')) {
      groups.push({ tool: 'update_export_settings', where: group, keys: props(settings[group]), build: (leaf) => ({ [group]: leaf }) });
    }
    expect(groups.length).toBeGreaterThan(55);

    const openFileJob = async (): Promise<FileJob> => {
      throw new Error('Wird in dieser Prüfung nicht erreicht.');
    };
    for (const group of groups) {
      fixture({ figure: true, box: true, asset: true });
      const before = doc();
      // Auf eine unbekannte Angabe antwortet der Editor mit der Liste der bekannten.
      const message = await failure(group.tool, group.build({ gibt_es_nicht: 1 }), { openFileJob });
      const match = /^Unbekannte Angabe „(.*)“\. Möglich (?:in „.*“ )?sind: (.*)\.$/s.exec(message);
      expect(match, `${group.tool} ${group.where}: ${message}`).not.toBeNull();
      const known = match![2] === '' ? [] : match![2].split(', ');
      expect([...known].sort(), `${group.tool} ${group.where}`).toEqual([...group.keys].sort());
      expect(doc(), `${group.tool}: Projekt unverändert`).toBe(before);
    }
  });
});

// ---------------------------------------------------------------------------
// Strecke zwischen Editor und Server
// ---------------------------------------------------------------------------

describe('Strecke zwischen Editor und Server', () => {
  it('baut und liest Binärrahmen auf beiden Seiten gleich', () => {
    const header = { t: 'file', job: 'j1', seq: 3, path: 'kamera_1/depth/frame_000012.png', name: 'Größe ä € 🙂' };
    const payload = new Uint8Array([0, 1, 2, 250, 251, 255]);
    const fromEditor = editorProtocol.encodeFrame(header, payload);
    const fromServer = serverProtocol.encodeFrame(header, payload);
    expect(Buffer.from(fromEditor).equals(fromServer)).toBe(true);

    const atServer = serverProtocol.decodeFrame(Buffer.from(fromEditor));
    expect(atServer.header).toEqual(header);
    expect([...atServer.payload]).toEqual([...payload]);

    // Der Browser liefert einen ArrayBuffer; der Rahmen kann auch mitten in einem größeren Puffer liegen.
    const copy = new Uint8Array(fromServer.length + 7);
    copy.set(fromServer, 5);
    const exact = fromServer.buffer.slice(fromServer.byteOffset, fromServer.byteOffset + fromServer.length) as ArrayBuffer;
    for (const input of [exact, copy.subarray(5, 5 + fromServer.length)]) {
      const atEditor = editorProtocol.decodeFrame(input);
      expect(atEditor.header).toEqual(header);
      expect([...atEditor.payload]).toEqual([...payload]);
    }

    const empty = editorProtocol.decodeFrame(editorProtocol.encodeFrame({ t: 'attachment', id: 'c1', index: 0, name: 'x' }, new Uint8Array(0)));
    expect(empty.payload.length).toBe(0);
  });

  it('weist beschädigte Rahmen zurück', () => {
    const head = (length: number, text: string): Uint8Array => {
      const bytes = new TextEncoder().encode(text);
      const out = new Uint8Array(4 + bytes.length);
      new DataView(out.buffer).setUint32(0, length, true);
      out.set(bytes, 4);
      return out;
    };
    const broken: [Uint8Array, string | RegExp][] = [
      [new Uint8Array([1, 0]), 'zu kurz'],
      [head(100, '{"t":"file"}'), 'ungültigen Kopf'], // Kopf angeblich länger als der Rahmen
      [head(1, '{}'), 'ungültigen Kopf'],
      [head(2, '[]'), 'ungültigen Kopf'], // kein Objekt
      [head(4, 'null'), 'ungültigen Kopf'],
      [head(70000, 'x'.repeat(70000)), 'ungültigen Kopf'], // Kopf zu groß
      [head(5, '{"a":'), /./], // kein JSON
    ];
    for (const [frame, message] of broken) {
      expect(() => editorProtocol.decodeFrame(frame)).toThrow(message);
      expect(() => serverProtocol.decodeFrame(Buffer.from(frame))).toThrow(message);
    }
  });

  it('teilt die Festlegungen', () => {
    expect(editorProtocol.LINK_PROTOCOL).toBe(serverProtocol.LINK_PROTOCOL);
    expect(editorProtocol.EDITOR_APP_ID).toBe(serverProtocol.EDITOR_APP_ID);
    expect(editorProtocol.DEFAULT_EDITOR_PORT).toBe(serverProtocol.DEFAULT_EDITOR_PORT);
    expect(editorProtocol.PATH_EDITOR).toBe(serverProtocol.PATH_EDITOR);
    // Der Editor lehnt Dateien ab, bevor ein Rahmen (Kopf höchstens 64 KiB) die Grenze des Servers überschreitet.
    expect(editorProtocol.MAX_FILE_BYTES + 4 + 65536).toBeLessThanOrEqual(serverProtocol.MAX_FRAME_BYTES);
    expect(editorProtocol.oversizeMessage('rgb/frame_000001.png', 1024)).toBeNull();
    expect(editorProtocol.oversizeMessage('projekt.previs', editorProtocol.MAX_FILE_BYTES)).toBeNull();
    expect(editorProtocol.oversizeMessage('video/rgb.mp4', 600 * 1024 * 1024)).toBe('„video/rgb.mp4“ ist mit 600 MB zu groß für die Übertragung an den MCP-Server (höchstens 500 MB je Datei).');
    expect(parseArgs([]).editorPort).toBe(serverProtocol.DEFAULT_EDITOR_PORT);
    expect(parseArgs([]).port).toBe(serverProtocol.DEFAULT_HTTP_PORT);
    expect(DEFAULT_MCP_SETTINGS.address).toBe(`127.0.0.1:${serverProtocol.DEFAULT_EDITOR_PORT}`);
    expect(VERSION).toBe(APP_VERSION);
  });

  it('liest die Adresse des Servers aus den Einstellungen', () => {
    expect(parseLinkAddress('')).toEqual({ url: 'ws://127.0.0.1:8190/editor', display: '127.0.0.1:8190', host: '127.0.0.1', loopback: true });
    expect(parseLinkAddress(' 9000 ')).toMatchObject({ url: 'ws://127.0.0.1:9000/editor', loopback: true });
    expect(parseLinkAddress('localhost')).toMatchObject({ url: 'ws://localhost:8190/editor', display: 'localhost:8190', loopback: true });
    expect(parseLinkAddress('http://localhost:8200/irgendwas')).toMatchObject({ url: 'ws://localhost:8200/editor' });
    expect(parseLinkAddress('[::1]:8190')).toMatchObject({ loopback: true });
    expect(parseLinkAddress('192.168.1.20:8190')).toMatchObject({ url: 'ws://192.168.1.20:8190/editor', loopback: false });
    expect(parseLinkAddress('wss://previs.example.org')).toMatchObject({ url: 'wss://previs.example.org/editor', display: 'previs.example.org', loopback: false });
    for (const bad of ['ftp://localhost', 'benutzer:kennwort@localhost', 'http://', 'ws://']) {
      expect(parseLinkAddress(bad), bad).toHaveProperty('error');
    }
  });

  it('bereinigt gespeicherte Einstellungen', () => {
    expect(sanitizeMcpSettings(null)).toEqual(DEFAULT_MCP_SETTINGS);
    expect(sanitizeMcpSettings({ enabled: 'ja', address: 42, key: null, readOnly: 1 })).toEqual(DEFAULT_MCP_SETTINGS);
    expect(sanitizeMcpSettings({ enabled: true, address: '  localhost:9  ', key: ' abc ', readOnly: true })).toEqual({ enabled: true, address: 'localhost:9', key: 'abc', readOnly: true });
    expect(sanitizeMcpSettings({ address: '   ' }).address).toBe(DEFAULT_MCP_SETTINGS.address);
    expect(DEFAULT_MCP_SETTINGS.enabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Dateien des Serverprozesses
// ---------------------------------------------------------------------------

describe('Dateien des Serverprozesses', () => {
  let dir = '';
  let store: FileStore;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'previs-mcp-dateien-'));
    store = new FileStore({ dir });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('bildet sichere Namen', () => {
    expect(safeName('Szene 1')).toBe('Szene 1');
    expect(safeName('  Ä  ö\tü  ')).toBe('Ä ö_ü');
    expect(safeName('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
    for (const hostile of ['../../etc/passwd', '..\\..\\windows', '/absolut', 'C:\\x', '.versteckt', '...']) {
      const name = safeName(hostile);
      expect(name, hostile).not.toMatch(/[/\\:]/);
      expect(name.startsWith('.'), hostile).toBe(false);
    }
    for (const useless of ['', '   ', '...', '. .', 'CON', 'nul', 'com1', 'LPT9', null, undefined]) expect(safeName(useless), String(useless)).toBe('');
    expect(safeName('x'.repeat(300)).length).toBe(100);
  });

  it('prüft Pfade innerhalb eines Exports', () => {
    expect(safeRelativePath('rgb/frame_000001.png')).toEqual(['rgb', 'frame_000001.png']);
    expect(safeRelativePath('kamera_1/mask_figur-ä/frame_000001.png')).toEqual(['kamera_1', 'mask_figur-ä', 'frame_000001.png']);
    expect(safeRelativePath('LIESMICH.txt')).toEqual(['LIESMICH.txt']);
    const bad = ['', '/abs', '../x', 'a/../b', 'a//b', 'a/./b', '.versteckt', 'a/.b', 'a b', 'a\\b', 'c:/x', 'endet.', 'nul/x.png', 'a/con.png', 'a/b/c/d/e/f/g/h/i', 'x'.repeat(401)];
    for (const input of bad) expect(() => safeRelativePath(input), input).toThrow(FileError);
  });

  it('macht einen Export erst mit dem Abschluss sichtbar', async () => {
    const job = await store.open('export', 'Mein Export');
    await job.write('rgb/frame_000000.png', new Uint8Array([1, 2, 3]));
    await job.write('metadata.json', Buffer.from('{}'));
    expect(readdirSync(store.exports).filter((name) => !name.startsWith('.'))).toEqual([]);
    const result = await job.commit();
    expect(result).toEqual({ path: path.join(store.exports, 'Mein Export'), name: 'Mein Export', files: 2, bytes: 5 });
    expect([...readFileSync(path.join(result.path, 'rgb', 'frame_000000.png'))]).toEqual([1, 2, 3]);
    expect(readdirSync(store.exports)).toEqual(['Mein Export']);
    await expect(job.write('x.png', new Uint8Array(1))).rejects.toThrow(FileError);
    await expect(job.commit()).rejects.toThrow(FileError);

    // Ein zweiter Export gleichen Namens überschreibt nichts.
    const second = await store.open('export', 'Mein Export');
    await second.write('a.txt', Buffer.from('a'));
    expect((await second.commit()).name).toBe('Mein Export-2');
    expect(readdirSync(store.exports).sort()).toEqual(['Mein Export', 'Mein Export-2']);
    expect(store.folders()).toEqual({ exports: path.join(dir, 'exporte'), projects: path.join(dir, 'projekte') });
  });

  it('räumt abgebrochene und leere Aufträge weg', async () => {
    const job = await store.open('export', 'weg');
    await job.write('a.png', new Uint8Array(4));
    await job.abort();
    await job.abort();
    expect(readdirSync(store.exports)).toEqual([]);
    const empty = await store.open('export', 'leer');
    await expect(empty.commit()).rejects.toThrow('keine Datei');
    expect(readdirSync(store.exports)).toEqual([]);
    await expect(store.open('export', '...')).rejects.toThrow('Ordnername');
    await expect(store.open('sonstwas' as 'export', 'x')).rejects.toThrow(FileError);
  });

  it('schreibt nicht aus dem Exportordner hinaus', async () => {
    const job = await store.open('export', 'sicher');
    for (const bad of ['../x.png', '../../x.png', '/x.png', 'a/../../x.png', '.htaccess']) {
      await expect(job.write(bad, new Uint8Array(1)), bad).rejects.toThrow(FileError);
    }
    await job.abort();
    expect(existsSync(path.join(store.exports, 'x.png'))).toBe(false);
    expect(existsSync(path.join(dir, 'x.png'))).toBe(false);
    expect(readdirSync(dir)).toEqual(['exporte']);
  });

  it('begrenzt Größe und Anzahl der Dateien', async () => {
    const small = new FileStore({ dir, maxExportBytes: 10, maxFiles: 2 });
    const job = await small.open('export', 'klein');
    await job.write('a.bin', new Uint8Array(6));
    await expect(job.write('b.bin', new Uint8Array(6))).rejects.toThrow('Gesamtgröße');
    await job.write('b.bin', new Uint8Array(2));
    await expect(job.write('c.bin', new Uint8Array(1))).rejects.toThrow('Höchstzahl');
    await job.abort();
  });

  it('speichert Projekte und überschreibt nur auf Wunsch', async () => {
    const job = await store.open('project', 'Szene.previs');
    await job.write('projekt.previs', Buffer.from('eins'));
    await expect(job.write('zweite', Buffer.from('x'))).rejects.toThrow(FileError);
    const saved = await job.commit();
    expect(saved).toEqual({ path: path.join(store.projects, 'Szene.previs'), name: 'Szene.previs', files: 1, bytes: 4 });
    await expect(store.open('project', 'Szene')).rejects.toThrow('gibt es im Projektordner bereits');
    const again = await store.open('project', 'Szene', { overwrite: true });
    await again.write('projekt.previs', Buffer.from('zwei!'));
    await again.commit();
    expect(readFileSync(saved.path, 'utf8')).toBe('zwei!');
    expect(readdirSync(store.projects)).toEqual(['Szene.previs']);

    // Zwei Aufträge für dieselbe neue Datei: Der zweite scheitert beim Abschluss und räumt auf.
    const first = await store.open('project', 'Doppelt');
    const other = await store.open('project', 'Doppelt');
    await first.write('p', Buffer.from('a'));
    await other.write('p', Buffer.from('b'));
    await first.commit();
    await expect(other.commit()).rejects.toThrow('gibt es im Projektordner bereits');
    expect(readdirSync(store.projects).sort()).toEqual(['Doppelt.previs', 'Szene.previs']);
    expect(readFileSync(path.join(store.projects, 'Doppelt.previs'), 'utf8')).toBe('a');
  });

  it('listet und liest gespeicherte Projekte', async () => {
    expect(await store.listProjects()).toEqual([]);
    mkdirSync(store.projects, { recursive: true });
    writeFileSync(path.join(store.projects, 'Szene.previs'), 'Inhalt');
    writeFileSync(path.join(store.projects, 'notiz.txt'), 'x');
    writeFileSync(path.join(store.projects, '.Szene.unvollstaendig-1234'), 'x');
    mkdirSync(path.join(store.projects, 'Ordner.previs'));
    const list = await store.listProjects();
    expect(list.map((entry) => [entry.file_name, entry.bytes])).toEqual([['Szene.previs', 6]]);
    expect(Number.isNaN(Date.parse(list[0].modified))).toBe(false);

    for (const name of ['Szene', 'Szene.previs', ' Szene ']) {
      const file = await store.readProject(name);
      expect(file.name).toBe('Szene.previs');
      expect(file.data.toString('utf8')).toBe('Inhalt');
    }
    for (const bad of ['../Szene', 'unter/Szene', '..', '', 'C:\\Szene']) await expect(store.readProject(bad), bad).rejects.toThrow('nicht verwendbar');
    await expect(store.readProject('fehlt')).rejects.toThrow('Vorhanden: Szene.previs');
    await expect(store.readProject('Ordner')).rejects.toThrow('keine Datei');
  });
});

// ---------------------------------------------------------------------------
// Hilfen des Serverprozesses
// ---------------------------------------------------------------------------

describe('Hilfen des Serverprozesses', () => {
  it('behandelt null als „nicht angegeben“', () => {
    const args = {
      objects: [{ kind: 'box', name: null, position: null, material: { color: null, roughness: 0.3 }, params: { width: null, height: 2 }, scale: null }],
      select: null,
    };
    expect(dropNulls(args, schemaOf('add_objects'))).toEqual({ objects: [{ kind: 'box', material: { roughness: 0.3 }, params: { height: 2 } }] });
    expect(dropNulls({ id: 'x', hands: { left: { preset: null, close: 0.5 }, right: null }, face: null }, schemaOf('set_pose'))).toEqual({ id: 'x', hands: { left: { close: 0.5 } } });
    expect(dropNulls(null, schemaOf('get_status'))).toBeNull();
    // Ohne Schema bleibt alles, wie es ist.
    expect(dropNulls({ a: null, b: [null, { c: null }] }, undefined)).toEqual({ a: null, b: [null, { c: null }] });
    // Der Aufruf selbst wird nicht verändert.
    expect(args.objects[0].name).toBeNull();
  });

  it('nennt bei unbekannten Angaben die möglichen', () => {
    const add = schemaOf('add_objects');
    expect(findUnknownKey({ objects: [{ kind: 'box' }], select: true }, add)).toBeNull();
    expect(findUnknownKey({ objects: [{ kind: 'box' }], auswahl: true }, add)).toBe('Unbekannte Angabe „auswahl“. Möglich sind: objects, select.');
    expect(findUnknownKey({ objects: [{ kind: 'box' }, { kind: 'box', material: { farbe: '#fff' } }] }, add)).toBe(
      'Unbekannte Angabe „objects[1].material.farbe“. Möglich in „objects[1].material“ sind: color, roughness, metalness, opacity, emissive, emissive_intensity.',
    );
    // Abmessungen sind je Objektart verschieden – die prüft der Editor.
    expect(findUnknownKey({ objects: [{ kind: 'box', params: { irgendwas: 1 } }] }, add)).toBeNull();
    const pose = schemaOf('set_pose');
    expect(findUnknownKey({ id: 'x', joints: { head: [0, 0, 0] }, hands: { left: 'fist', right: { close: 1 } }, face: 'smile' }, pose)).toBeNull();
    expect(findUnknownKey({ id: 'x', joints: { nase: [0, 0, 0] } }, pose)).toMatch(/^Unbekannte Angabe „joints\.nase“\. Möglich in „joints“ sind: pelvis, spine, .*, foot_r\.$/);
    expect(findUnknownKey({ id: 'x', hands: { mitte: 'fist' } }, pose)).toBe('Unbekannte Angabe „hands.mitte“. Möglich in „hands“ sind: left, right, both.');
    expect(findUnknownKey({ id: 'x', hands: { left: { faust: 1 } } }, pose)).toBe('Unbekannte Angabe „hands.left.faust“. Möglich in „hands.left“ sind: preset, close, base, curl, spread.');
    expect(findUnknownKey({ id: 'x', face: { lachen: 1 } }, pose)).toContain('Unbekannte Angabe „face.lachen“. Möglich in „face“ sind: preset, ');
    // Falsche Arten von Werten meldet die allgemeine Schemaprüfung.
    expect(findUnknownKey({ objects: 'box' }, add)).toBeNull();
    expect(findUnknownKey('text', add)).toBeNull();
    expect(findUnknownKey({ a: 1 }, undefined)).toBeNull();
  });

  it('liest den Namen eines Clients aus der Kopfzeile User-Agent', () => {
    expect(userAgentName('openai-mcp/1.0.0')).toBe('openai-mcp');
    expect(userAgentName('Claude-User (+https://example.org)')).toBe('Claude-User');
    expect(userAgentName('  node  ')).toBe('node');
    expect(userAgentName('Böse<script>/1.0')).toBe('Bösescript');
    expect(userAgentName('x'.repeat(200)).length).toBe(80);
    expect(userAgentName('')).toBe('');
    expect(userAgentName(undefined)).toBe('');
    expect(userAgentName(null)).toBe('');
  });

  it('setzt Antworten des Editors in MCP-Ergebnisse um', () => {
    expect(toToolResult({ ok: true, data: { a: 1 } })).toEqual({ content: [{ type: 'text', text: '{"a":1}' }] });
    expect(toToolResult({ ok: true })).toEqual({ content: [{ type: 'text', text: '{"ok":true}' }] });
    expect(toToolResult({ ok: true, data: 'Text' })).toEqual({ content: [{ type: 'text', text: 'Text' }] });
    expect(toToolResult({ ok: false, error: 'Nein.' })).toEqual({ isError: true, content: [{ type: 'text', text: 'Nein.' }] });
    expect(toToolResult(undefined)).toEqual({ isError: true, content: [{ type: 'text', text: 'Unbekannter Fehler.' }] });

    const images = toToolResult({ ok: true, data: { frame: 3 }, images: [{ mime: 'image/png', base64: 'AAAA', label: 'RGB' }, { base64: 'BBBB' }, { base64: '' }, null] });
    expect(images.content).toEqual([
      { type: 'text', text: '{"frame":3}' },
      { type: 'text', text: 'RGB' },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'image', data: 'BBBB', mimeType: 'image/png' },
    ]);

    // Zusammen höchstens 7 MiB Bilddaten je Antwort.
    const big = 'A'.repeat(4 * 1024 * 1024);
    const limited = toToolResult({ ok: true, data: {}, images: [{ base64: big, label: 'eins' }, { base64: big, label: 'zwei' }, { base64: 'CCCC', label: 'drei' }] });
    expect(limited.content.map((block: Data) => (block.type === 'image' ? `Bild ${block.data.length}` : block.text))).toEqual([
      '{}',
      'eins',
      `Bild ${big.length}`,
      'drei',
      'Bild 4',
      '1 Bild ausgelassen, weil die Antwort sonst zu groß würde. Kleinere Kantenlänge (max_side) oder weniger Durchläufe wählen.',
    ]);
  });

  it('liest die Kommandozeile', () => {
    const defaults = parseArgs([]);
    expect(defaults).toMatchObject({ http: false, port: 8191, bind: '127.0.0.1', key: '', allowHosts: [], allowOrigins: [], editorPort: 8190, editorKey: '', maxExportGb: 20, action: 'run' });
    expect(defaults.dir).toBe(path.join(os.homedir(), 'PrevisStudio'));

    const options = parseArgs(
      ['--http', '--port=9000', '--bind', '0.0.0.0', '--key', 'abcdefghijklmnop', '--allow-host', 'https://Previs.Example.org:443', '--allow-origin', 'editor.example.org']
        .concat(['--allow-origin', 'zweite.example.org', '--editor-port', '9001', '--editor-key', 'geheim', '--dir', 'relativ', '--max-export-gb', '1.5']),
    );
    expect(options).toMatchObject({
      http: true,
      port: 9000,
      bind: '0.0.0.0',
      key: 'abcdefghijklmnop',
      allowHosts: ['previs.example.org'],
      allowOrigins: ['editor.example.org', 'zweite.example.org'],
      editorPort: 9001,
      editorKey: 'geheim',
      maxExportGb: 1.5,
    });
    expect(options.dir).toBe(path.resolve('relativ'));

    const key = 'k'.repeat(24);
    expect(parseArgs([], { PREVIS_MCP_KEY: key, PREVIS_MCP_EDITOR_KEY: 'e1' })).toMatchObject({ key, editorKey: 'e1' });
    expect(parseArgs(['--key', 'x'.repeat(16)], { PREVIS_MCP_KEY: key }).key).toBe('x'.repeat(16));
    expect(parseArgs(['--http', '--stdio']).http).toBe(false);
    expect(parseArgs(['--help']).action).toBe('help');
    expect(parseArgs(['-h']).action).toBe('help');
    expect(parseArgs(['--version']).action).toBe('version');
    expect(parseArgs(['--new-key']).action).toBe('new-key');

    const wrong: string[][] = [['--port', 'abc'], ['--port', '70000'], ['--port'], ['--editor-port', '-1'], ['--key', 'kurz'], ['--key', 'mit leerzeichen 1234567'], ['--bind', ' '], ['--max-export-gb', '0'], ['--allow-host', 'a b'], ['--unbekannt']];
    for (const argv of wrong) expect(() => parseArgs(argv), argv.join(' ')).toThrow(UsageError);
    expect(() => parseArgs([], { PREVIS_MCP_KEY: 'kurz' })).toThrow(UsageError);

    for (const option of ['--http', '--port', '--bind', '--key', '--new-key', '--allow-host', '--allow-origin', '--editor-port', '--editor-key', '--dir', '--max-export-gb', '--version', '--help']) {
      expect(USAGE, option).toContain(option);
    }
  });

  it('vergleicht Schlüssel genau', () => {
    expect(sameKey('abc-123', 'abc-123')).toBe(true);
    expect(sameKey('abc-123', 'abc-124')).toBe(false);
    expect(sameKey('abc-123', 'abc-12')).toBe(false);
    expect(sameKey('abc', undefined)).toBe(false);
    expect(sameKey('äöü', 'äöü')).toBe(true);
  });

  it('übersetzt die Schemata aller Werkzeuge', () => {
    const factory = createServerFactory({ backend: { callTool: async () => ({ ok: true }) }, version: '9.9.9' });
    expect(typeof factory().registerTool).toBe('function');
    expect(factory()).not.toBe(factory());
  });
});

// ---------------------------------------------------------------------------
// Werkzeuge im Editor
// ---------------------------------------------------------------------------

describe('Werkzeuge im Editor: Lesen', () => {
  beforeEach(() => fixture());

  it('meldet den Zustand', async () => {
    const status = await call('get_status');
    expect(status).toMatchObject({ app_version: APP_VERSION, viewport_ready: false, read_only: false, frame: 0, frames: 120, fps: 24, playing: false, view: 'editor', pose_mode: false, export_running: false });
    expect(status.project).toEqual({ name: 'Testprojekt', objects: 4, unsaved_changes: false });
    expect(status.selection).toEqual([]);
    expect(status.undo).toEqual({ steps: 0, next: null });
    expect(status.redo).toEqual({ steps: 0, next: null });
    expect((await call('get_status', {}, { readOnly: true })).read_only).toBe(true);
  });

  it('beschreibt die Szene', async () => {
    const scene = await call('get_scene');
    expect(scene.project).toEqual({ name: 'Testprojekt', unsaved_changes: false });
    expect(scene.objects.map((object: Data) => [object.name, object.kind])).toEqual([
      ['Führungslicht', 'light_directional'],
      ['Aufhelllicht', 'light_directional'],
      ['Kantenlicht', 'light_directional'],
      ['Kamera 1', 'camera'],
    ]);
    const camera = scene.objects[3];
    expect(camera.active).toBe(true);
    expect(scene.active_camera_id).toBe(camera.id);
    near(scene.objects[0].position, [3.6, 5.2, 4.2]);
    expect(scene.timeline).toEqual({ duration_s: 5, fps: 24, frames: 120, last_frame: 119, frame: 0, loop: true, playing: false, auto_key: false });
    expect(scene.output).toEqual({ width: 1280, height: 720, aspect: '16:9' });
    expect(scene.assets).toEqual([]);
    expect(scene.selection).toEqual([]);
    expect(scene.environment).toBeUndefined();
    expect(scene.render).toBeUndefined();

    const more = await call('get_scene', { include: ['environment', 'render'] });
    expect(Object.keys(more.environment)).toEqual(['background', 'ground', 'lighting']);
    expect(more.environment.background.mode).toBe(doc().environment.background.mode);
    expect(more.render.quality).toBe(doc().render.quality);
    expect(labels()).toEqual([]);
  });

  it('beschreibt einzelne Objekte', async () => {
    fixture({ figure: true, box: true, asset: true });
    const { frame, objects } = await call('get_objects', { ids: ['Mensch', 'Kiste', 'Kamera 1', 'Führungslicht', 'Modell'], bones: true });
    expect(frame).toBe(0);
    const [figure, box, camera, light, model] = objects;

    expect(figure).toMatchObject({ name: 'Mensch', kind: 'figure', parent_id: null, position: [0, 0, 0], scale: [1, 1, 1], visible: true, locked: false, bounds: null });
    expect(figure.figure).toMatchObject({ height: 1.75, leg_length: 1, bulk: 1 });
    expect(Object.keys(figure.pose.joints)).toEqual([...JOINT_IDS]);
    expect(Object.keys(figure.joint_positions)).toEqual([...JOINT_IDS]);
    expect(figure.joint_positions.head[1]).toBeGreaterThan(1.4);
    expect(figure.joint_positions.head[1]).toBeLessThan(1.75);
    expect(figure.joint_positions.foot_l[1]).toBeLessThan(0.2);
    // Linke Körperseite der Figur liegt bei +X.
    expect(figure.joint_positions.hand_l[0]).toBeGreaterThan(0.1);
    expect(figure.joint_positions.hand_r[0]).toBeLessThan(-0.1);
    expect(figure.pose.hands.left).toHaveProperty('curl');
    expect(figure.pose.face).toMatchObject({ preset: 'neutral', smile: 0 });

    expect(box).toMatchObject({ kind: 'box', position: [0, 0.5, 0], rotation_deg: [0, 0, 0], params: { width: 1, height: 1, depth: 1 }, cast_shadow: true, receive_shadow: true });
    expect(box.material).toMatchObject({ roughness: expect.any(Number), opacity: 1 });

    expect(camera).toMatchObject({ kind: 'camera', active: true, use_target: true, projection: 'perspective' });
    expect(camera.rotation_deg).toBeUndefined();
    expect(camera.bounds).toBeUndefined();
    near([camera.focal_length_mm], [12 / Math.tan((camera.fov_deg * Math.PI) / 360)], 0.06);
    const cameraNode = node<CameraNode>('Kamera 1');
    near(camera.view_direction, rotateVec3(lookAtQuat(cameraNode.transform.position, cameraNode.target, 0), [0, 0, -1]));

    expect(light.light).toMatchObject({ kind: 'light_directional', color: '#fff2e2', intensity: 2.6, cast_shadow: true });
    expect(light.light.distance).toBeUndefined();
    expect(light.light.direction[1]).toBeLessThan(0);

    expect(model).toMatchObject({ kind: 'asset', asset_id: 'asset_test', asset_name: 'Roboter', rig: 'unmapped', bone_count: 5, bones: ASSET.boneNames, posed_bones: {} });
    expect(model.clip).toMatchObject({ name: 'Gehen', speed: 1, loop: true, weight: 1 });
    expect(model.clips).toEqual([
      { name: 'Gehen', duration_s: 1.2 },
      { name: 'Winken', duration_s: 2 },
    ]);
    expect((await call('get_objects', { ids: ['Modell'] })).objects[0].bones).toBeUndefined();
  });

  it('findet Objekte über Kennung oder Namen und sagt, was fehlt', async () => {
    fixture({ box: true });
    const id = node('Kiste').id;
    expect((await call('get_objects', { ids: [id, 'kiste', ' Kiste '] })).objects.length).toBe(1);
    expect(await failure('get_objects', { ids: ['Tisch'] })).toMatch(/^„ids\[0\]“: Es gibt kein Objekt „Tisch“\. Vorhanden: „Führungslicht“ \(.+\), .*„Kiste“ \(.+\)\.$/);
    expect(await failure('get_objects', {})).toBe('„ids“ fehlt.');
    expect(await failure('get_objects', { ids: [] })).toContain('mindestens 1 Eintrag');

    await call('add_objects', { objects: [{ kind: 'box', name: 'Zweite' }] });
    await call('update_objects', { updates: [{ id: 'Zweite', name: 'Kiste' }] });
    const message = await failure('get_objects', { ids: ['Kiste'] });
    expect(message).toContain('Der Name „Kiste“ ist nicht eindeutig. Bitte die Kennung verwenden:');
    expect(message).toContain(id);

    replaceDocument(createStarterProject('Leer'), { saved: true });
    await call('delete_objects', { ids: Object.keys(doc().nodes) });
    expect(await failure('get_objects', { ids: ['x'] })).toContain('die Szene ist leer');
  });

  it('listet den Katalog', async () => {
    fixture({ asset: true });
    const all = await call('list_catalog');
    expect(Object.keys(all)).toEqual(CATALOG_SECTIONS);
    expect(all.objects.primitives.map((entry: Data) => entry.kind)).toEqual(Object.keys(PRIMITIVES));
    expect(all.objects.props.map((entry: Data) => entry.kind)).toEqual(Object.keys(PROPS));
    const box = all.objects.primitives[0];
    expect(box).toMatchObject({ kind: 'box', origin: 'Mitte' });
    expect(box.params.map((param: Data) => param.key)).toEqual(['width', 'height', 'depth', 'bevel']);
    expect(all.objects.figure.proportions.height).toEqual({ min: 0.5, max: 3 });
    expect(all.poses.map((entry: Data) => entry.id)).toEqual(expect.arrayContaining(['stand', 'sit', 'walk', 'wave']));
    expect(all.hands.presets.map((entry: Data) => entry.id)).toContain('fist');
    expect(all.face.presets.map((entry: Data) => entry.id)).toContain('smile');
    expect(all.face.controls.length).toBe(9);
    expect(all.joints.joints.map((entry: Data) => entry.id)).toEqual([...JOINT_IDS]);
    expect(all.assets).toEqual([{ id: 'asset_test', name: 'Roboter', format: 'glb', rig: 'unmapped', bones: 5, clips: [{ name: 'Gehen', duration_s: 1.2 }, { name: 'Winken', duration_s: 2 }], size_m: [0.6, 1.7, 0.4], instances: 1 }]);
    expect(all.export.passes.map((entry: Data) => entry.id)).toEqual([...PASS_ORDER]);
    expect(all.animation.channels.map((entry: Data) => entry.id)).toEqual(Object.keys(CHANNEL_LABELS));

    expect(Object.keys(await call('list_catalog', { sections: ['poses', 'hands'] }))).toEqual(['poses', 'hands']);
    expect(await failure('list_catalog', { sections: ['posen'] })).toContain('„sections[0]“ muss einer dieser Werte sein');
  });
});

describe('Werkzeuge im Editor: Objekte', () => {
  beforeEach(() => fixture());

  it('fügt Objekte in einem Schritt hinzu', async () => {
    const { created } = await call('add_objects', {
      objects: [
        { kind: 'figure', name: 'Anna', pose: 'sit', position: [1, 0, 2], rotation_deg: [0, 90, 0], figure: { height: 1.6, joint_color: '#ABC' } },
        { kind: 'table', name: 'Tisch', floor_position: [0, 0, -1], params: { width: 2 }, color: '#aabbcc' },
        { kind: 'box', name: 'Kiste', floor_position: [3, 0.75, 0], scale: 2, material: { roughness: 0.2, color: '#102030' }, cast_shadow: false },
        { kind: 'light_spot', name: 'Spot', position: [2, 3, 2], color: '#ffeedd', light: { look_at: [0, 0, 0], intensity: 300, angle_deg: 40 } },
        { kind: 'camera', name: 'Totale', position: [0, 1.5, 6], target: [0, 1, 0], focal_length_mm: 35, make_active: true },
        { kind: 'group', name: 'Kulisse', position: [5, 0, 0] },
      ],
    });
    expect(created.map((object: Data) => [object.name, object.kind])).toEqual([
      ['Anna', 'figure'],
      ['Tisch', 'table'],
      ['Kiste', 'box'],
      ['Spot', 'light_spot'],
      ['Totale', 'camera'],
      ['Kulisse', 'group'],
    ]);
    expect(labels()).toEqual(['KI: Objekte hinzufügen']);
    expect(state().selection).toEqual([]);
    expect(isDirty()).toBe(true);

    const anna = node<FigureNode>('Anna');
    expect(created[0].id).toBe(anna.id);
    expect(anna.transform.position).toEqual([1, 0, 2]);
    near(euler(anna.transform.rotation), [0, 90, 0]);
    expect(anna.proportions.height).toBe(1.6);
    expect(anna.jointColor).toBe('#aabbcc');
    // Sitzpose: Oberschenkel deutlich gebeugt.
    expect(Math.abs(euler(anna.pose.joints.thigh_l as Quat)[0])).toBeGreaterThan(45);

    const table = node<PropNode>('Tisch');
    expect(table.transform.position).toEqual([0, 0, -1]);
    expect(table.params.width).toBe(2);
    expect(table.material.color).toBe('#aabbcc');

    const box = node<PrimitiveNode>('Kiste');
    // Unterseite auf 0,75 m: Der Ursprung des doppelt so großen Würfels liegt 1 m darüber.
    expect(box.transform.position).toEqual([3, 1.75, 0]);
    expect(box.transform.scale).toEqual([2, 2, 2]);
    expect(box.material).toMatchObject({ roughness: 0.2, color: '#102030' });
    expect(box.castShadow).toBe(false);

    const spot = node<LightNode>('Spot');
    expect(spot).toMatchObject({ kind: 'spot', color: '#ffeedd', intensity: 300, angle: 40 });
    const length = Math.hypot(2, 3, 2);
    near(rotateVec3(spot.transform.rotation, [0, 0, -1]), [-2 / length, -3 / length, -2 / length]);

    const camera = node<CameraNode>('Totale');
    expect(doc().activeCameraId).toBe(camera.id);
    expect(camera).toMatchObject({ useTarget: true, target: [0, 1, 0] });
    expect(camera.transform.position).toEqual([0, 1.5, 6]);
    near([camera.fov], [focalLengthToFov(35)], 1e-6);
    expect(node('Kulisse').transform.position).toEqual([5, 0, 0]);

    await call('undo');
    expect(Object.keys(doc().nodes).length).toBe(4);
    expect(doc().activeCameraId).toBe(node('Kamera 1').id);
  });

  it('wählt neue Objekte nur auf Wunsch aus und vergibt eindeutige Namen', async () => {
    const first = await call('add_objects', { objects: [{ kind: 'chair' }, { kind: 'chair' }, { kind: 'figure' }], select: true });
    expect(first.created.map((object: Data) => object.name)).toEqual(['Stuhl', 'Stuhl 2', 'Figur']);
    expect(state().selection).toEqual(first.created.map((object: Data) => object.id));
    // Ohne Angabe sucht der Editor freie Plätze am Boden.
    const [a, b] = first.created.map((object: Data) => object.position);
    expect(Math.hypot(a[0] - b[0], a[2] - b[2])).toBeGreaterThan(0.5);
  });

  it('hängt Objekte an ein Elternobjekt oder ein Gelenk', async () => {
    fixture({ figure: true });
    await call('add_objects', {
      objects: [
        { kind: 'group', name: 'Gruppe A', position: [5, 0, 0] },
        { kind: 'box', name: 'In Gruppe', parent_id: 'Gruppe A', position: [1, 0.5, 0] },
        { kind: 'sphere', name: 'Ball', parent_id: 'Mensch', attach_joint: 'hand_r', params: { radius: 0.1 } },
      ],
    });
    const inGroup = node('In Gruppe');
    expect(inGroup.parentId).toBe(node('Gruppe A').id);
    expect(inGroup.transform.position).toEqual([1, 0.5, 0]);
    const ball = node('Ball');
    expect(ball).toMatchObject({ parentId: node('Mensch').id, parentJoint: 'hand_r' });
    expect(ball.transform.position).toEqual([0, 0, 0]);

    const { objects } = await call('get_objects', { ids: ['In Gruppe', 'Ball', 'Mensch'] });
    expect(objects[0]).toMatchObject({ parent_id: node('Gruppe A').id, position: [1, 0.5, 0], world_position: [6, 0.5, 0] });
    expect(objects[1].attach_joint).toBe('hand_r');
    near(objects[1].world_position, objects[2].joint_positions.hand_r, 0.01);
    expect(objects[2].children).toEqual([{ id: ball.id, name: 'Ball' }]);
    const scene = await call('get_scene');
    expect(scene.objects.find((object: Data) => object.name === 'Ball')).toMatchObject({ parent_id: node('Mensch').id, attach_joint: 'hand_r' });

    // Umhängen behält die Lage in der Szene.
    await call('update_objects', { updates: [{ id: 'In Gruppe', parent_id: '' }] });
    expect(node('In Gruppe').parentId).toBeNull();
    near(node('In Gruppe').transform.position, [6, 0.5, 0]);
    await call('update_objects', { updates: [{ id: 'In Gruppe', parent_id: 'Gruppe A' }] });
    near(node('In Gruppe').transform.position, [1, 0.5, 0]);
    await call('update_objects', { updates: [{ id: 'Ball', attach_joint: 'none' }] });
    expect(node('Ball').parentJoint ?? null).toBeNull();

    expect(await failure('update_objects', { updates: [{ id: 'Gruppe A', parent_id: 'Gruppe A' }] })).toContain('nicht sein eigenes Elternobjekt');
    expect(await failure('update_objects', { updates: [{ id: 'Gruppe A', parent_id: 'In Gruppe' }] })).toContain('liegt selbst unter „Gruppe A“');
    expect(await failure('update_objects', { updates: [{ id: 'In Gruppe', attach_joint: 'head' }] })).toContain('setzt eine Figur als Elternobjekt voraus');
    expect(await failure('add_objects', { objects: [{ kind: 'box', attach_joint: 'head' }] })).toContain('setzt eine Figur als Elternobjekt voraus');
  });

  it('weist unpassende Angaben zurück und lässt das Projekt dann unverändert', async () => {
    const before = doc();
    const cases: [unknown, string][] = [
      [{ objects: [{ kind: 'box', name: 'A' }, { kind: 'figure', pose: 'gibtsnicht' }] }, '„objects[1].pose“: Es gibt keine Posenvorlage „gibtsnicht“. Möglich sind: stand, '],
      [{ objects: 'box' }, '„objects“ muss eine Liste sein'],
      [{ objects: [] }, '„objects“ braucht mindestens 1 Eintrag.'],
      [{}, '„objects“ fehlt.'],
      [{ objects: [{}] }, '„objects[0].kind“ fehlt. Möglich sind: figure, box'],
      [{ objects: [{ kind: 'haus' }] }, '„objects[0].kind“ muss einer dieser Werte sein'],
      [{ objects: [{ kind: 'box', position: [1, 2] }] }, '„objects[0].position“ muss eine Liste aus drei Zahlen [x, y, z] sein'],
      [{ objects: [{ kind: 'box', position: [1, 'zwei', 3] }] }, '„objects[0].position[1]“ muss eine Zahl sein'],
      [{ objects: [{ kind: 'box', position: [0, 0, 0], floor_position: [0, 0, 0] }] }, 'schließen einander aus'],
      [{ objects: [{ kind: 'box', color: 'rot' }] }, '„objects[0].color“ muss eine Hexfarbe wie #c8a27a sein, nicht „rot“.'],
      [{ objects: [{ kind: 'box', scale: 0 }] }, '„objects[0].scale“ muss größer als 0 sein'],
      [{ objects: [{ kind: 'box', params: { width: 0 } }] }, '„objects[0].params.width“ muss mindestens'],
      [{ objects: [{ kind: 'box', params: { radius: 1 } }] }, 'Unbekannte Angabe „objects[0].params.radius“. Möglich in „objects[0].params“ sind: width, height, depth, bevel.'],
      [{ objects: [{ kind: 'figure', params: { height: 2 } }] }, 'figure hat keine Abmessungen'],
      [{ objects: [{ kind: 'figure', figure: { height: 5 } }] }, '„objects[0].figure.height“ darf höchstens 3 sein (angegeben: 5).'],
      [{ objects: [{ kind: 'box', figure: { height: 1.8 } }] }, 'gelten nur für Standardfiguren'],
      [{ objects: [{ kind: 'box', fov_deg: 30 }] }, '„objects[0].fov_deg“ gilt nur für Kameras (kind: camera), nicht für box.'],
      [{ objects: [{ kind: 'box', pose: 'sit' }] }, '„objects[0].pose“ gilt nur für Figuren'],
      [{ objects: [{ kind: 'box', asset_id: 'x' }] }, '„objects[0].asset_id“ gilt nur für importierte Modelle'],
      [{ objects: [{ kind: 'asset' }] }, '„objects[0].asset_id“ fehlt'],
      [{ objects: [{ kind: 'asset', asset_id: 'Roboter' }] }, 'Das Projekt enthält keine importierten Modelle'],
      [{ objects: [{ kind: 'box', parent_id: 'Nirgends' }] }, '„objects[0].parent_id“: Es gibt kein Objekt „Nirgends“'],
      [{ objects: [{ kind: 'light_point', light: { look_at: [0, 0, 0] } }] }, 'Ein Punktlicht strahlt in alle Richtungen'],
      [{ objects: [{ kind: 'light_spot', receive_shadow: true }] }, 'empfängt keine Schatten'],
      [{ objects: [{ kind: 'light_spot', scale: 2 }] }, 'lässt sich nicht skalieren'],
      [{ objects: [{ kind: 'camera', material: { color: '#ffffff' } }] }, 'hat kein einstellbares Material'],
      [{ objects: [{ kind: 'camera', target: [0, 0, 0], look_at_id: 'Kamera 1' }] }, 'schließen einander aus'],
      [{ objects: [{ kind: 'group', cast_shadow: true }] }, 'Schattenwurf lässt sich nur bei'],
      [{ objects: [{ kind: 'box', name: '' }] }, '„objects[0].name“ darf nicht leer sein.'],
      [{ objects: [{ kind: 'box', visible: 'ja' }] }, '„objects[0].visible“ muss true oder false sein'],
      [{ objects: [{ kind: 'box' }], auswahl: true }, 'Unbekannte Angabe „auswahl“. Möglich sind: objects, select.'],
    ];
    for (const [args, expected] of cases) {
      expect(await failure('add_objects', args), JSON.stringify(args)).toContain(expected);
      expect(doc(), JSON.stringify(args)).toBe(before);
      expect(state().transaction).toBeNull();
    }
    expect(labels()).toEqual([]);
    expect(isDirty()).toBe(false);
  });

  it('ändert Eigenschaften vorhandener Objekte', async () => {
    fixture({ figure: true, box: true, asset: true });
    const { updated } = await call('update_objects', {
      updates: [
        { id: 'Kiste', name: 'Truhe', position: [1, 0.25, -2], rotation_deg: [0, 45, 0], scale: [1, 0.5, 2], params: { width: 2, bevel: 0 }, material: { color: '#804020', metalness: 0.5, opacity: 0.5, emissive: '#ff0000', emissive_intensity: 2 }, receive_shadow: false },
        { id: 'Mensch', figure: { height: 1.9, bulk: 1.2 }, color: '#445566', visible: false },
        { id: 'Führungslicht', light: { kind: 'light_spot', color: '#00ff00', penumbra: 0.4, distance: 12, shadow_softness: 2, cast_shadow: false }, locked: true },
        { id: 'Modell', clip: { name: 'winken', start_s: 0.5, speed: 2, loop: false, weight: 0.5, fade_in_s: 0.1, fade_out_s: 0.2, duration_s: 1 }, cast_shadow: false },
        { id: 'Truhe', floor_position: [0, 0, 0] },
      ],
    });
    expect(updated.map((object: Data) => object.name)).toEqual(['Truhe', 'Mensch', 'Führungslicht', 'Modell']);
    expect(labels()).toEqual(['KI: Objekte ändern']);

    const box = node<PrimitiveNode>('Truhe');
    // Zuletzt auf den Boden gestellt: halbe Höhe (1 m) mal Skalierung 0,5.
    expect(box.transform.position).toEqual([0, 0.25, 0]);
    near(euler(box.transform.rotation), [0, 45, 0]);
    expect(box.transform.scale).toEqual([1, 0.5, 2]);
    expect(box.params).toMatchObject({ width: 2, height: 1, bevel: 0 });
    expect(box.material).toMatchObject({ color: '#804020', metalness: 0.5, opacity: 0.5, emissive: '#ff0000', emissiveIntensity: 2 });
    expect(box.receiveShadow).toBe(false);

    const figure = node<FigureNode>('Mensch');
    expect(figure.proportions).toMatchObject({ height: 1.9, bulk: 1.2 });
    expect(figure.material.color).toBe('#445566');
    expect(figure.visible).toBe(false);

    const light = node<LightNode>('Führungslicht');
    // Wechsel der Lichtart setzt wie im Inspektor eine passende Stärke.
    expect(light).toMatchObject({ kind: 'spot', intensity: 160, color: '#00ff00', penumbra: 0.4, distance: 12, shadowSoftness: 2, castShadow: false, locked: true });

    const model = node<AssetNode>('Modell');
    expect(model.playback).toMatchObject({ clip: 'Winken', start: 0.5, speed: 2, loop: false, weight: 0.5, fadeIn: 0.1, fadeOut: 0.2, duration: 1 });
    expect(model.castShadow).toBe(false);
    await call('update_objects', { updates: [{ id: 'Modell', clip: { name: '', duration_s: 0 } }] });
    expect(node<AssetNode>('Modell').playback).toMatchObject({ clip: null, duration: null });

    const scene = await call('get_scene');
    expect(scene.objects.find((object: Data) => object.name === 'Mensch').visible).toBe(false);
    expect(scene.objects.find((object: Data) => object.name === 'Führungslicht').locked).toBe(true);
  });

  it('meldet, was sich an einem Objekt nicht ändern lässt', async () => {
    fixture({ figure: true, box: true, asset: true });
    const before = doc();
    const cases: [unknown, string][] = [
      [{ updates: [{ id: 'Kiste' }] }, '„updates[0]“ nennt nur das Objekt, aber keine Eigenschaft'],
      [{ updates: [{ name: 'x' }] }, '„updates[0].id“ fehlt.'],
      [{ updates: [{ id: 'Kamera 1', scale: 2 }] }, '„Kamera 1“ ist eine Kamera und lässt sich nicht skalieren.'],
      [{ updates: [{ id: 'Kamera 1', rotation_deg: [0, 10, 0] }] }, 'blickt auf einen Zielpunkt'],
      [{ updates: [{ id: 'Kiste', light: { intensity: 2 } }] }, '„Kiste“ ist eine Grundform; die Angaben unter „updates[0].light“ gelten nur für Lichter.'],
      [{ updates: [{ id: 'Kiste', clip: { name: 'Gehen' } }] }, 'gelten nur für importierte Modelle'],
      [{ updates: [{ id: 'Mensch', params: { height: 2 } }] }, '„Mensch“ ist eine Figur und hat keine Abmessungen'],
      [{ updates: [{ id: 'Modell', clip: { name: 'Tanzen' } }] }, 'hat keinen Clip „Tanzen“. Vorhanden: Gehen, Winken.'],
      [{ updates: [{ id: 'Modell', material: { color: '#ffffff' } }] }, 'hat kein einstellbares Material'],
      [{ updates: [{ id: 'Kiste', material: { opacity: 0 } }] }, '„updates[0].material.opacity“ muss mindestens 0.05 sein'],
      [{ updates: [{ id: 'Kiste', position: [0, 0, 1e9] }] }, '„updates[0].position[2]“ darf höchstens 100000 sein'],
      [{ updates: [{ id: 'Kiste', name: 'Truhe' }, { id: 'Gibtsnicht', visible: false }] }, '„updates[1].id“: Es gibt kein Objekt „Gibtsnicht“'],
    ];
    for (const [args, expected] of cases) {
      expect(await failure('update_objects', args), JSON.stringify(args)).toContain(expected);
      expect(doc(), JSON.stringify(args)).toBe(before);
    }
  });

  it('löscht, dupliziert und gruppiert', async () => {
    fixture({ figure: true, box: true });
    await call('update_objects', { updates: [{ id: 'Mensch', locked: true }] });

    const copies = await call('duplicate_objects', { ids: ['Kiste'], offset: [1, 0, 0], count: 3 });
    expect(copies.created.map((object: Data) => object.name)).toEqual(['Kiste 2', 'Kiste 3', 'Kiste 4']);
    expect(copies.created.map((object: Data) => object.position)).toEqual([
      [1, 0.5, 0],
      [2, 0.5, 0],
      [3, 0.5, 0],
    ]);
    const standard = await call('duplicate_objects', { ids: ['Kiste 4'] });
    expect(standard.created[0].position).toEqual([3.6, 0.5, 0.3]);

    const grouped = await call('group_objects', { ids: ['Kiste', 'Kiste 2'], name: 'Stapel' });
    expect(grouped.group).toMatchObject({ name: 'Stapel', kind: 'group' });
    expect(grouped.members.map((member: Data) => member.name)).toEqual(['Kiste', 'Kiste 2']);
    expect(node('Kiste').parentId).toBe(grouped.group.id);
    expect((await call('get_objects', { ids: ['Stapel'] })).objects[0].descendants).toBe(2);
    // Die Lage in der Szene bleibt.
    near((await call('get_scene')).objects.find((object: Data) => object.name === 'Kiste 2').position, [1, 0.5, 0]);

    expect(await failure('ungroup_objects', { ids: ['Kiste'] })).toBe('„Kiste“ ist eine Grundform, keine Gruppe – auflösen lassen sich nur Gruppen.');
    const released = await call('ungroup_objects', { ids: ['Stapel'] });
    expect(released.released.map((object: Data) => object.name)).toEqual(['Kiste', 'Kiste 2']);
    expect(Object.values(doc().nodes).some((n) => n.type === 'group')).toBe(false);

    const deleted = await call('delete_objects', { ids: ['Kiste 3', 'Mensch', 'Kiste 3'] });
    expect(deleted.deleted.map((object: Data) => object.name)).toEqual(['Kiste 3']);
    expect(deleted.skipped_locked.map((object: Data) => object.name)).toEqual(['Mensch']);
    expect(deleted.note).toContain('locked: false');
    expect(Object.values(doc().nodes).map((n) => n.name)).not.toContain('Kiste 3');
    expect(await failure('delete_objects', { ids: ['Kiste 3'] })).toContain('Es gibt kein Objekt „Kiste 3“');

    expect(labels()).toEqual(['KI: Objekte ändern', 'KI: Objekte duplizieren', 'KI: Objekte duplizieren', 'KI: Objekte gruppieren', 'KI: Gruppierung aufheben', 'KI: Objekte löschen']);
  });

  it('setzt Auswahl, Ansicht und Pose-Modus, ohne das Projekt zu ändern', async () => {
    fixture({ figure: true, box: true });
    const selected = await call('select_objects', { ids: ['Mensch', 'Kiste'] });
    expect(selected).toEqual({ selection: [{ id: node('Mensch').id, name: 'Mensch' }, { id: node('Kiste').id, name: 'Kiste' }], view: 'editor', pose_mode: false });
    expect(state().selection).toEqual([node('Mensch').id, node('Kiste').id]);
    expect((await call('get_status')).selection.length).toBe(2);

    expect((await call('select_objects', { view: 'camera', pose_mode: true, focus: true })).view).toBe('camera');
    expect(state()).toMatchObject({ viewMode: 'camera', poseMode: true });
    // Posiert wird immer genau eine Figur: Der Pose-Modus beschränkt die Auswahl darauf – wie im Editor.
    expect(state().selection).toEqual([node('Mensch').id]);
    expect((await call('select_objects', { ids: [], view: 'editor', pose_mode: false })).selection).toEqual([]);
    expect(await failure('select_objects', { pose_mode: true })).toContain('Der Pose-Modus braucht eine ausgewählte Figur');
    expect(await failure('select_objects', { ids: ['Niemand'] })).toContain('„ids[0]“: Es gibt kein Objekt „Niemand“');

    replaceDocument({ ...createStarterProject('Ohne Kamera'), activeCameraId: null }, { saved: true });
    expect(await failure('select_objects', { view: 'camera' })).toContain('Es gibt keine Ausgabekamera');
    expect(labels()).toEqual([]);
    expect(isDirty()).toBe(false);
  });
});

describe('Werkzeuge im Editor: Szene, Posen und Kameras', () => {
  beforeEach(() => fixture({ figure: true, box: true, asset: true }));

  it('stellt die Szene ein', async () => {
    const result = await call('update_scene', {
      project_name: 'Neuer Name',
      background: { mode: 'gradient', color: '#101010', color_top: '#abc', color_bottom: '#000000' },
      ground: { mode: 'shadow', color: '#333333', roughness: 0.4, size: 50 },
      lighting: { studio_intensity: 0.5, ambient_intensity: 0.2, ambient_sky: '#ffffff', ambient_ground: '#202020' },
      render: { quality: 'high', display_mode: 'clay', clay_color: '#cccccc', tone_mapping: 'aces', exposure: 1.5, shadows: false, contact_shadows: false },
    });
    expect(labels()).toEqual(['KI: Szene einstellen']);
    expect(doc().meta.name).toBe('Neuer Name');
    expect(doc().environment.background).toMatchObject({ mode: 'gradient', color: '#101010', colorTop: '#aabbcc', colorBottom: '#000000' });
    expect(doc().environment.ground).toMatchObject({ mode: 'shadow', color: '#333333', roughness: 0.4, size: 50 });
    expect(doc().environment).toMatchObject({ envIntensity: 0.5, ambientIntensity: 0.2, ambientSky: '#ffffff', ambientGround: '#202020' });
    expect(doc().render).toMatchObject({ quality: 'high', displayMode: 'clay', clayColor: '#cccccc', toneMapping: 'aces', exposure: 1.5, shadows: false, contactShadows: false });
    expect(result.project.name).toBe('Neuer Name');
    expect(result.environment.ground).toEqual({ mode: 'shadow', color: '#333333', roughness: 0.4, size: 50 });
    expect(result.render.tone_mapping).toBe('aces');

    expect(await failure('update_scene', {})).toContain('Es ist keine Einstellung angegeben');
    expect(await failure('update_scene', { ground: { size: 1 } })).toContain('„ground.size“ muss mindestens 2 sein');
    expect(await failure('update_scene', { render: { quality: 'ultra' } })).toContain('„render.quality“ muss einer dieser Werte sein: draft, standard, high');
  });

  it('hält Ausgabegröße und Seitenverhältnis zusammen', async () => {
    const output = async (args: unknown): Promise<Data> => (await call('update_scene', { output: args })).output;
    expect(await output({ width: 1920 })).toEqual({ width: 1920, height: 1080, aspect: '16:9' });
    expect(await output({ height: 1920, aspect: '9:16' })).toEqual({ width: 1080, height: 1920, aspect: '9:16' });
    const square = await output({ aspect: '1:1' });
    expect(square.aspect).toBe('1:1');
    expect(square.width).toBe(square.height);
    // Eine ausdrücklich genannte Größe, die nicht passt, macht das Seitenverhältnis frei.
    expect(await output({ width: 1000, height: 500 })).toEqual({ width: 1000, height: 500, aspect: 'custom' });
    expect(await output({ width: 800 })).toEqual({ width: 800, height: 500, aspect: 'custom' });
    expect(await output({ width: 1280, height: 720 })).toEqual({ width: 1280, height: 720, aspect: 'custom' });
    expect(await output({ width: 1280, height: 720, aspect: '16:9' })).toEqual({ width: 1280, height: 720, aspect: '16:9' });
    expect(await failure('update_scene', { output: { width: 1000, height: 500, aspect: '16:9' } })).toContain('1000 × 500 passt nicht zum Seitenverhältnis 16:9');
    expect(await failure('update_scene', { output: { width: 8 } })).toContain('„output.width“ muss mindestens 16 sein');
    expect(await failure('update_scene', { output: { width: 640.5 } })).toContain('muss eine ganze Zahl sein');
    expect(doc().output).toEqual({ width: 1280, height: 720, aspect: '16:9' });
  });

  it('posiert eine Figur mit Vorlage, Gelenken, Händen und Gesicht', async () => {
    const tpose = await call('set_pose', { id: 'Mensch', preset: 'tpose', joints: { upperarm_l: [0, 0, -60], head: [10, 20, 0] }, respect_limits: false });
    expect(tpose).toMatchObject({ id: node('Mensch').id, name: 'Mensch', frame: 0 });
    near(tpose.pose.joints.upperarm_l, [0, 0, -60], 0.06);
    near(tpose.pose.joints.head, [10, 20, 0], 0.06);
    near(tpose.pose.joints.upperarm_r, [0, 0, 0], 0.06);
    expect(tpose.limited_joints).toBeUndefined();
    expect(tpose.keyframe_set_at_frame).toBeUndefined();
    near(euler(node<FigureNode>('Mensch').pose.joints.upperarm_l as Quat), [0, 0, -60], 0.01);

    const mirrored = await call('set_pose', { id: 'Mensch', mirror: true });
    near(mirrored.pose.joints.upperarm_r, [0, 0, 60], 0.06);
    near(mirrored.pose.joints.upperarm_l, [0, 0, 0], 0.06);
    near(mirrored.pose.joints.head, [10, -20, 0], 0.06);
    const symmetric = await call('set_pose', { id: 'Mensch', symmetrize: 'right_to_left' });
    near(symmetric.pose.joints.upperarm_l, [0, 0, -60], 0.06);
    near(symmetric.pose.joints.upperarm_r, [0, 0, 60], 0.06);

    const hands = await call('set_pose', { id: 'Mensch', hands: { both: 'fist', left: { spread: 1 }, right: { preset: 'point', curl: [0, 0, 0, 0, 0] } }, face: 'smile', root_offset: [0, -0.2, 0.1] });
    expect(hands.pose.hands.left).toEqual({ base: [0.66, 0.95, 0.97, 0.97, 0.95], curl: [0.72, 1, 1, 1, 1], spread: 1 });
    expect(hands.pose.hands.right).toEqual({ base: [0.8, 0.02, 0.96, 0.97, 0.95], curl: [0, 0, 0, 0, 0], spread: 0 });
    expect(hands.pose.face).toMatchObject({ preset: 'smile', smile: 0.75 });
    expect(hands.pose.root_offset).toEqual([0, -0.2, 0.1]);
    const closed = await call('set_pose', { id: 'Mensch', hands: { right: { close: 0.5 } }, face: { mouthOpen: 0.5, gazeX: -1 } });
    near(closed.pose.hands.right.curl, [0.36, 0.5, 0.5, 0.5, 0.5]);
    expect(closed.pose.hands.left.spread).toBe(1);
    expect(closed.pose.face).toMatchObject({ smile: 0.75, mouthOpen: 0.5, gazeX: -1 });
    expect(closed.pose.face.preset).toBeUndefined();

    // Eine Vorlage ersetzt Körper und Hände; der Gesichtsausdruck bleibt. Sie stellt die Figur auf den Boden.
    const sit = await call('set_pose', { id: 'Mensch', preset: 'sit' });
    expect(sit.pose.face.mouthOpen).toBe(0.5);
    expect(Math.abs(sit.pose.joints.thigh_l[0])).toBeGreaterThan(45);
    expect(sit.pose.root_offset[1]).toBeLessThan(-0.2);
    expect(labels().every((label) => label === 'KI: Figur posieren')).toBe(true);
    expect(labels().length).toBe(6);
  });

  it('beachtet die Gelenkgrenzen und sagt, wenn sie eingreifen', async () => {
    const limited = await call('set_pose', { id: 'Mensch', preset: 'tpose', joints: { head: [0, 170, 0], neck: [5, 0, 0] } });
    expect(Object.keys(limited.limited_joints)).toEqual(['head']);
    expect(limited.note).toContain('respect_limits: false');
    expect(limited.pose.joints.head).toEqual(limited.limited_joints.head);
    expect(Math.abs(limited.pose.joints.head[1])).toBeLessThan(120);
    near(limited.pose.joints.neck, [5, 0, 0], 0.06);
    const free = await call('set_pose', { id: 'Mensch', joints: { head: [0, 170, 0] }, respect_limits: false });
    // Dieselbe Drehung kann beim Lesen in gleichwertigen Winkeln erscheinen ([180, 10, 180]).
    sameRotation(free.pose.joints.head, [0, 170, 0]);
    sameRotation(euler(node<FigureNode>('Mensch').pose.joints.head as Quat), [0, 170, 0], 0.01);
    expect(free.limited_joints).toBeUndefined();
  });

  it('meldet unbrauchbare Posenangaben', async () => {
    const before = doc();
    const cases: [unknown, string][] = [
      [{ id: 'Mensch' }, 'Es ist keine Pose angegeben. Möglich sind: preset, joints'],
      [{ id: 'Mensch', preset: 'yoga' }, '„preset“: Es gibt keine Posenvorlage „yoga“. Möglich sind: stand, tpose'],
      [{ id: 'Mensch', joints: { nase: [0, 0, 0] } }, 'Unbekannte Angabe „joints.nase“. Möglich in „joints“ sind: pelvis, spine'],
      [{ id: 'Mensch', joints: { head: [0, 0] } }, '„joints.head“ muss eine Liste aus drei Zahlen'],
      [{ id: 'Mensch', joints: { head: [0, 400, 0] } }, '„joints.head[1]“ darf höchstens 360 sein'],
      [{ id: 'Mensch', hands: { left: 'krallen' } }, '„hands.left“: Es gibt keine Handvorlage „krallen“. Möglich sind: flat, relaxed'],
      [{ id: 'Mensch', hands: { left: { curl: [1, 1, 1] } } }, '„hands.left.curl“ muss genau 5 Zahlen enthalten'],
      [{ id: 'Mensch', hands: { mitte: 'fist' } }, 'Unbekannte Angabe „hands.mitte“'],
      [{ id: 'Mensch', hands: { left: 5 } }, '„hands.left“ muss der Name einer Handvorlage oder ein Objekt'],
      [{ id: 'Mensch', face: 'grimasse' }, '„face“: Es gibt keine Gesichtsvorlage „grimasse“'],
      [{ id: 'Mensch', face: { smile: 2 } }, '„face.smile“ darf höchstens 1 sein'],
      [{ id: 'Mensch', symmetrize: 'beide' }, '„symmetrize“ muss einer dieser Werte sein: left_to_right, right_to_left'],
      [{ id: 'Mensch', bones: { Head: [0, 0, 0] } }, 'bones und reset_bones gelten nur für importierte Modelle'],
      [{ id: 'Kiste', preset: 'sit' }, '„Kiste“ ist eine Grundform und lässt sich nicht posieren.'],
      [{ preset: 'sit' }, '„id“ fehlt.'],
      [{ id: 'Modell', preset: 'sit' }, '„Modell“ ist ein importiertes Modell; „preset“ gilt nur für Standardfiguren.'],
      [{ id: 'Modell' }, 'Es ist keine Knochendrehung angegeben (bones oder reset_bones).'],
      [{ id: 'Modell', bones: { Kopf: [0, 0, 0] } }, 'Das Modell hat keinen Knochen „Kopf“. Das Modell hat 5 Knochen'],
      [{ id: 'Modell', bones: { Arm: [0, 0, 10] } }, 'Das Modell hat keinen Knochen „Arm“. Ähnlich: LeftArm, RightArm.'],
    ];
    for (const [args, expected] of cases) {
      expect(await failure('set_pose', args), JSON.stringify(args)).toContain(expected);
      expect(doc(), JSON.stringify(args)).toBe(before);
    }
  });

  it('dreht die Knochen eines importierten Modells', async () => {
    const posed = await call('set_pose', { id: 'Modell', bones: { Head: [10, 0, 0], leftarm: [0, 0, 45] } });
    expect(posed).toMatchObject({ name: 'Modell', frame: 0, posed_bones: { Head: [10, 0, 0], LeftArm: [0, 0, 45] } });
    expect(Object.keys(node<AssetNode>('Modell').bonePose)).toEqual(['Head', 'LeftArm']);
    // [0, 0, 0] setzt einen Knochen zurück; die übrigen bleiben.
    expect((await call('set_pose', { id: 'Modell', bones: { Head: [0, 0, 0], Spine: [0, 20, 0] } })).posed_bones).toEqual({ LeftArm: [0, 0, 45], Spine: [0, 20, 0] });
    expect((await call('set_pose', { id: 'Modell', reset_bones: true, bones: { RightArm: [0, 0, -30] } })).posed_bones).toEqual({ RightArm: [0, 0, -30] });
    expect((await call('set_pose', { id: 'Modell', reset_bones: true })).posed_bones).toEqual({});
    expect(labels().length).toBe(4);

    const without = structuredClone(ASSET);
    without.id = 'asset_starr';
    without.name = 'Vase';
    without.boneNames = [];
    without.clips = [];
    const project = createStarterProject('Ohne Skelett');
    project.assets[without.id] = without;
    insertNode(project, makeAssetInstance(without, 'Vase'), null);
    replaceDocument(project, { saved: true });
    expect(await failure('set_pose', { id: 'Vase', bones: { Head: [1, 0, 0] } })).toBe('Das Modell „Vase“ hat kein Skelett und lässt sich nicht posieren.');
    expect(await failure('update_objects', { updates: [{ id: 'Vase', clip: { name: 'Gehen' } }] })).toContain('enthält keine Animationsclips');
  });

  it('bewegt Hände, Füße und Becken an einen Punkt', async () => {
    const jointsOf = async (): Promise<Record<string, Vec3>> => (await call('get_objects', { ids: ['Mensch'] })).objects[0].joint_positions;
    const start = await jointsOf();

    const moved = await call('move_limb', { id: 'Mensch', limb: 'hand_r', position: [0, 0.15, 0.25], relative: true });
    expect(moved).toMatchObject({ name: 'Mensch', limb: 'hand_r', frame: 0, reached: true });
    expect(moved.note).toBeUndefined();
    near(moved.position, [start.hand_r[0], start.hand_r[1] + 0.15, start.hand_r[2] + 0.25], 0.006);
    const after = await jointsOf();
    near(after.hand_r, moved.position, 0.002);
    near(after.hand_l, start.hand_l, 0.002);
    near(after.foot_l, start.foot_l, 0.002);

    const absolute = await call('move_limb', { id: 'Mensch', limb: 'foot_l', position: [0.25, 0.3, 0.3] });
    expect(absolute.reached).toBe(true);
    near(absolute.position, [0.25, 0.3, 0.3], 0.006);

    const far = await call('move_limb', { id: 'Mensch', limb: 'hand_l', position: [0, 10, 0] });
    expect(far.reached).toBe(false);
    expect(far.remaining_distance).toBeGreaterThan(7);
    expect(far.note).toContain('außerhalb der Reichweite');

    // Becken senken, Füße bleiben stehen: Die Beine beugen sich.
    await call('set_pose', { id: 'Mensch', preset: 'stand' });
    const standing = await jointsOf();
    const squat = await call('move_limb', { id: 'Mensch', limb: 'pelvis', position: [0, -0.25, 0], relative: true, keep_feet: true });
    expect(squat.reached).toBe(true);
    const low = await jointsOf();
    near(low.pelvis, [standing.pelvis[0], standing.pelvis[1] - 0.25, standing.pelvis[2]], 0.003);
    near(low.foot_l, standing.foot_l, 0.02);
    near(low.foot_r, standing.foot_r, 0.02);
    expect(low.head[1]).toBeLessThan(standing.head[1] - 0.2);

    expect(await failure('move_limb', { id: 'Mensch', limb: 'hand_l', position: [0, 1, 0], keep_feet: true })).toBe('„keep_feet“ wirkt nur zusammen mit limb = pelvis.');
    expect(await failure('move_limb', { id: 'Mensch', position: [0, 1, 0] })).toContain('„limb“ fehlt. Möglich sind: hand_l, hand_r, foot_l, foot_r, pelvis.');
    expect(await failure('move_limb', { id: 'Mensch', limb: 'head', position: [0, 1, 0] })).toContain('„limb“ muss einer dieser Werte sein');
    expect(await failure('move_limb', { id: 'Mensch', limb: 'hand_l' })).toBe('„position“ fehlt.');
    expect(await failure('move_limb', { id: 'Kiste', limb: 'hand_l', position: [0, 1, 0] })).toContain('move_limb bewegt Hände, Füße und Becken von Standardfiguren');
  });

  it('berücksichtigt Lage, Drehung und Größe der Figur beim Bewegen einer Hand', async () => {
    await call('update_objects', { updates: [{ id: 'Mensch', position: [3, 0, -2], rotation_deg: [0, 90, 0], figure: { height: 1.2 } }] });
    const before = (await call('get_objects', { ids: ['Mensch'] })).objects[0].joint_positions;
    // Um 90° gedreht zeigt die linke Körperseite nach −Z.
    expect(before.hand_l[2]).toBeLessThan(-2.05);
    const target: Vec3 = [before.hand_l[0] + 0.1, before.hand_l[1] + 0.1, before.hand_l[2]];
    const moved = await call('move_limb', { id: 'Mensch', limb: 'hand_l', position: target });
    expect(moved.reached).toBe(true);
    near((await call('get_objects', { ids: ['Mensch'] })).objects[0].joint_positions.hand_l, target, 0.006);
  });

  it('stellt Kameras ein', async () => {
    const result = await call('set_camera', { position: [0, 2, 8], target: [0, 1, 0], fov_deg: 30, roll_deg: 5, near: 0.5, far: 200 });
    const id = node('Kamera 1').id;
    expect(result).toEqual({ camera: { id, name: 'Kamera 1', active: true, position: [0, 2, 8], use_target: true, fov_deg: 30, projection: 'perspective', target: [0, 1, 0] }, view: 'editor' });
    expect(node<CameraNode>('Kamera 1')).toMatchObject({ fov: 30, roll: 5, near: 0.5, far: 200, target: [0, 1, 0], useTarget: true });
    expect(labels()).toEqual(['KI: Kamera einstellen']);

    await call('set_camera', { focal_length_mm: 50, projection: 'orthographic', ortho_height: 4 });
    near([node<CameraNode>('Kamera 1').fov], [focalLengthToFov(50)], 1e-6);
    expect(node<CameraNode>('Kamera 1')).toMatchObject({ projection: 'orthographic', orthoHeight: 4 });

    // Ohne 3D-Ansicht gilt die Körpermitte der Figur als ihr Mittelpunkt.
    await call('set_camera', { look_at_id: 'Mensch' });
    near(node<CameraNode>('Kamera 1').target, [0, 1.75 * 0.55, 0]);

    // Zielpunkt abschalten: Die Blickrichtung bleibt.
    const direction = (await call('get_objects', { ids: [id] })).objects[0].view_direction;
    await call('set_camera', { use_target: false });
    const free = (await call('get_objects', { ids: [id] })).objects[0];
    expect(free.use_target).toBe(false);
    near(free.view_direction, direction);
    expect(free.target).toBeUndefined();
    expect(free.rotation_deg.length).toBe(3);
    await call('set_camera', { rotation_deg: [0, 90, 0] });
    near(euler(node<CameraNode>('Kamera 1').transform.rotation), [0, 90, 0]);
    near((await call('get_objects', { ids: [id] })).objects[0].view_direction, [-1, 0, 0]);
    // Frei drehbare Kamera einmalig auf einen Punkt richten.
    await call('set_camera', { position: [0, 1, 5], use_target: false, target: [0, 1, 0] });
    expect(node<CameraNode>('Kamera 1').useTarget).toBe(false);
    near((await call('get_objects', { ids: [id] })).objects[0].view_direction, [0, 0, -1]);
    // Ein Zielpunkt schaltet ihn wieder ein.
    await call('set_camera', { target: [1, 1, 1] });
    expect(node<CameraNode>('Kamera 1')).toMatchObject({ useTarget: true, target: [1, 1, 1] });

    await call('add_objects', { objects: [{ kind: 'camera', name: 'Nah', position: [2, 1.6, 2], look_at_id: 'Kiste' }] });
    expect(doc().activeCameraId).toBe(id);
    near(node<CameraNode>('Nah').target, [0, 0.5, 0]);
    const through = await call('set_camera', { id: 'Nah', look_through: true });
    expect(through).toMatchObject({ camera: { name: 'Nah', active: true }, view: 'camera' });
    expect(doc().activeCameraId).toBe(node('Nah').id);
    expect(state().viewMode).toBe('camera');
    await call('set_camera', { id: 'Kamera 1', make_active: true });
    expect(doc().activeCameraId).toBe(id);
  });

  it('meldet unbrauchbare Kameraangaben', async () => {
    const before = doc();
    const cases: [unknown, string][] = [
      [{}, 'Es ist keine Einstellung angegeben, die sich ändern soll.'],
      [{ id: 'Kamera 1' }, 'Es ist keine Einstellung angegeben, die sich ändern soll.'],
      [{ id: 'Kiste', fov_deg: 30 }, '„Kiste“ ist eine Grundform, keine Kamera.'],
      [{ fov_deg: 30, focal_length_mm: 50 }, '„fov_deg“ und „focal_length_mm“ schließen einander aus'],
      [{ target: [0, 0, 0], look_at_id: 'Mensch' }, '„target“ und „look_at_id“ schließen einander aus'],
      [{ rotation_deg: [0, 0, 0], target: [0, 0, 0] }, 'lässt sich nicht mit einem Zielpunkt'],
      [{ rotation_deg: [0, 0, 0], use_target: true }, 'wirkt nur ohne Zielpunkt'],
      [{ use_target: false, roll_deg: 10 }, '„roll_deg“ wirkt nur bei einer Kamera mit Zielpunkt'],
      [{ look_at_id: 'Kamera 1' }, 'Eine Kamera kann nicht auf sich selbst blicken.'],
      [{ near: 50, far: 10 }, 'Die nahe Sichtgrenze (near) muss kleiner sein als die ferne (far).'],
      [{ fov_deg: 0 }, '„fov_deg“ muss mindestens 1 sein'],
      [{ from_editor_view: true }, 'Die 3D-Ansicht des Editors ist noch nicht bereit'],
      [{ zoom: 2 }, 'Unbekannte Angabe „zoom“.'],
    ];
    for (const [args, expected] of cases) {
      expect(await failure('set_camera', args), JSON.stringify(args)).toContain(expected);
      expect(doc(), JSON.stringify(args)).toBe(before);
    }
    replaceDocument({ ...createStarterProject('Ohne Kamera'), activeCameraId: null }, { saved: true });
    expect(await failure('set_camera', { fov_deg: 30 })).toContain('Es gibt keine Ausgabekamera. Mit add_objects (kind: camera) lässt sich eine anlegen');
  });
});

describe('Werkzeuge im Editor: Animation', () => {
  beforeEach(() => fixture({ figure: true, box: true, asset: true }));

  it('stellt die Timeline ein und steuert die Wiedergabe', async () => {
    const { timeline } = await call('set_timeline', { duration_s: 2, fps: 12, loop: false, frame: 10, auto_key: true });
    expect(timeline).toEqual({ duration_s: 2, fps: 12, frames: 24, last_frame: 23, frame: 10, loop: false, playing: false, auto_key: true });
    expect(doc().timeline).toEqual({ duration: 2, fps: 12, loop: false });
    expect(state().autoKey).toBe(true);
    expect(labels()).toEqual(['KI: Timeline einstellen']);

    expect((await call('set_timeline', { playing: true })).timeline.playing).toBe(true);
    // Ein Sprung hält die Wiedergabe an.
    expect((await call('set_timeline', { frame: 3 })).timeline).toMatchObject({ frame: 3, playing: false });
    // Nur Wiedergabe und Frame: kein Schritt im Verlauf.
    expect(labels()).toEqual(['KI: Timeline einstellen']);

    expect(await failure('set_timeline', {})).toContain('Es ist keine Einstellung angegeben');
    expect(await failure('set_timeline', { frame: 24 })).toBe('„frame“: Frame 24 liegt hinter dem Ende der Timeline (letzter Frame: 23). Mit duration_s lässt sie sich verlängern.');
    expect(await failure('set_timeline', { fps: 0 })).toContain('„fps“ muss mindestens 1 sein');
    expect(await failure('set_timeline', { duration_s: 601 })).toContain('„duration_s“ darf höchstens 600 sein');
    // Scheitert der Aufruf am Frame, bleibt auch die Dauer, wie sie war.
    expect(await failure('set_timeline', { duration_s: 10, frame: 500 })).toContain('liegt hinter dem Ende der Timeline (letzter Frame: 119)');
    expect(doc().timeline.duration).toBe(2);
    // Verlängern und in einem Aufruf an das neue Ende springen.
    expect((await call('set_timeline', { duration_s: 10, frame: 119 })).timeline).toMatchObject({ frames: 120, frame: 119 });
  });

  it('setzt Keyframes mit Werten, Übergang und Kurve', async () => {
    const result = await call('set_keyframes', {
      keyframes: [
        { id: 'Kiste', frame: 0, position: [0, 0.5, 0] },
        { id: 'Kiste', frame: 24, position: [2, 0.5, 0], rotation_deg: [0, 90, 0], interpolation: 'linear' },
        { id: 'Kiste', frame: 48, position: [2, 0.5, 3], scale: 2, interpolation: 'bezier', ease: [0.2, 0, 0.8, 1] },
        { id: 'Kamera 1', frame: 0, target: [0, 1, 0], focal_length_mm: 35 },
        { id: 'Kamera 1', frame: 48, fov_deg: 20 },
        { id: 'Führungslicht', frame: 12, intensity: 5 },
      ],
      go_to_frame: 24,
    });
    expect(result.frame).toBe(24);
    expect(result.keyframes_set.map((entry: Data) => [entry.name, entry.frame, entry.channels])).toEqual([
      ['Kiste', 0, ['position']],
      ['Kiste', 24, ['position', 'rotation']],
      ['Kiste', 48, ['position', 'scale']],
      ['Kamera 1', 0, ['fov', 'target']],
      ['Kamera 1', 48, ['fov']],
      ['Führungslicht', 12, ['intensity']],
    ]);
    expect(labels()).toEqual(['KI: Keyframes setzen']);

    const box = node('Kiste');
    const track = findTrack(doc(), box.id, 'position')!;
    expect(track.keys.map((key) => [key.time, key.value, key.interp])).toEqual([
      [0, [0, 0.5, 0], 'smooth'],
      [1, [2, 0.5, 0], 'linear'],
      [2, [2, 0.5, 3], 'bezier'],
    ]);
    expect(track.keys[2].ease).toEqual([0.2, 0, 0.8, 1]);
    near([(findTrack(doc(), node('Kamera 1').id, 'fov')!.keys[0].value as number)], [focalLengthToFov(35)], 1e-6);

    // Die Szene zeigt den ausgewerteten Stand am aktuellen Frame.
    const scene = await call('get_scene');
    const entry = scene.objects.find((object: Data) => object.name === 'Kiste');
    expect(entry.position).toEqual([2, 0.5, 0]);
    expect(entry.animated).toEqual(['position', 'rotation', 'scale']);
    await call('set_timeline', { frame: 12 });
    near((await call('get_scene')).objects.find((object: Data) => object.name === 'Kiste').position, [1, 0.5, 0], 0.2);

    const animation = await call('get_animation', { ids: ['Kiste'], include_values: true });
    expect(animation.timeline.frame).toBe(12);
    expect(animation.objects).toEqual([
      {
        id: box.id,
        name: 'Kiste',
        kind: 'box',
        keyframes: {
          position: [
            { frame: 0, interpolation: 'smooth', position: [0, 0.5, 0] },
            { frame: 24, interpolation: 'linear', position: [2, 0.5, 0] },
            { frame: 48, interpolation: 'bezier', ease: [0.2, 0, 0.8, 1], position: [2, 0.5, 3] },
          ],
          rotation: [{ frame: 24, interpolation: 'linear', rotation_deg: [0, 90, 0] }],
          scale: [{ frame: 48, interpolation: 'bezier', ease: [0.2, 0, 0.8, 1], scale: [2, 2, 2] }],
        },
      },
    ]);
    const all = await call('get_animation');
    // Ohne ids: alle animierten Objekte und Modelle mit Clip.
    expect(all.objects.map((object: Data) => object.name).sort()).toEqual(['Führungslicht', 'Kamera 1', 'Kiste', 'Modell']);
    expect(all.objects.find((object: Data) => object.name === 'Modell').clip.name).toBe('Gehen');
    expect(all.objects.find((object: Data) => object.name === 'Kiste').keyframes.position[0]).toEqual({ frame: 0, interpolation: 'smooth' });
  });

  it('hält mit channels den aktuellen Wert fest und baut Einträge aufeinander auf', async () => {
    await call('update_objects', { updates: [{ id: 'Kiste', position: [4, 0.5, 4], rotation_deg: [0, 30, 0] }] });
    await call('set_keyframes', { keyframes: [{ id: 'Kiste', frame: 10, channels: ['position', 'rotation', 'position'] }] });
    const box = node('Kiste');
    expect(findTrack(doc(), box.id, 'position')!.keys.map((key) => key.value)).toEqual([[4, 0.5, 4]]);
    near(euler(findTrack(doc(), box.id, 'rotation')!.keys[0].value as Quat), [0, 30, 0]);

    // Zwei Einträge am selben Frame: Der zweite ergänzt den ersten.
    await call('set_keyframes', {
      keyframes: [
        { id: 'Mensch', frame: 0, pose: { preset: 'tpose' } },
        { id: 'Mensch', frame: 5, pose: { joints: { head: [10, 0, 0] }, respect_limits: false } },
        { id: 'Mensch', frame: 5, pose: { joints: { neck: [0, 15, 0] }, respect_limits: false } },
        { id: 'Modell', frame: 5, bones: { Head: [0, 25, 0] } },
      ],
    });
    const animation = await call('get_animation', { ids: ['Mensch', 'Modell'], include_values: true });
    const poseKeys = animation.objects[0].keyframes.pose;
    expect(poseKeys.map((key: Data) => key.frame)).toEqual([0, 5]);
    near(poseKeys[1].pose.joints.head, [10, 0, 0], 0.06);
    near(poseKeys[1].pose.joints.neck, [0, 15, 0], 0.06);
    near(poseKeys[1].pose.joints.upperarm_l, [0, 0, 0], 0.06);
    expect(animation.objects[1].keyframes.bones).toEqual([{ frame: 5, interpolation: 'smooth', bones: { Head: [0, 25, 0] } }]);
  });

  it('setzt bei animierten Werten einen Keyframe am aktuellen Frame', async () => {
    await call('set_keyframes', {
      keyframes: [
        { id: 'Kiste', frame: 0, position: [0, 0.5, 0] },
        { id: 'Kiste', frame: 24, position: [2, 0.5, 0] },
        { id: 'Mensch', frame: 0, pose: { preset: 'stand' } },
        { id: 'Mensch', frame: 24, pose: { preset: 'sit' } },
      ],
      go_to_frame: 12,
    });
    await call('update_objects', { updates: [{ id: 'Kiste', position: [5, 0.5, 5] }] });
    const track = findTrack(doc(), node('Kiste').id, 'position')!;
    expect(track.keys.map((key) => [key.time, key.value])).toEqual([
      [0, [0, 0.5, 0]],
      [0.5, [5, 0.5, 5]],
      [1, [2, 0.5, 0]],
    ]);
    expect(state().pending).toEqual({});

    const posed = await call('set_pose', { id: 'Mensch', hands: { both: 'fist' } });
    expect(posed.keyframe_set_at_frame).toBe(12);
    expect(findTrack(doc(), node('Mensch').id, 'pose')!.keys.map((key) => key.time)).toEqual([0, 0.5, 1]);
    const moved = await call('move_limb', { id: 'Mensch', limb: 'hand_r', position: [0, 0.05, 0.05], relative: true });
    expect(moved.frame).toBe(12);
    expect(findTrack(doc(), node('Mensch').id, 'pose')!.keys.length).toBe(3);
    // Nicht animierte Werte ändern den Grundwert, ohne Keyframe.
    await call('update_objects', { updates: [{ id: 'Kiste', rotation_deg: [0, 10, 0] }] });
    expect(findTrack(doc(), node('Kiste').id, 'rotation')).toBeUndefined();
  });

  it('meldet unbrauchbare Keyframes', async () => {
    const before = doc();
    const cases: [unknown, string][] = [
      [{ keyframes: [{ id: 'Kiste', frame: 120, position: [0, 0, 0] }] }, '„keyframes[0].frame“: Frame 120 liegt hinter dem Ende der Timeline (letzter Frame: 119). Zuerst mit set_timeline die Dauer verlängern.'],
      [{ keyframes: [{ id: 'Kiste', frame: 0 }] }, '„keyframes[0]“ nennt weder einen Wert noch channels'],
      [{ keyframes: [{ id: 'Kiste', position: [0, 0, 0] }] }, '„keyframes[0].frame“ fehlt.'],
      [{ keyframes: [{ id: 'Kiste', frame: 1.5, position: [0, 0, 0] }] }, '„keyframes[0].frame“ muss eine ganze Zahl sein'],
      [{ keyframes: [{ id: 'Kiste', frame: 0, intensity: 3 }] }, '„keyframes[0].intensity“: „Kiste“ ist eine Grundform und hat den Kanal „intensity“ nicht. Möglich sind: position, rotation, scale.'],
      [{ keyframes: [{ id: 'Kamera 1', frame: 0, rotation_deg: [0, 10, 0] }] }, 'statt der Drehung wird target animiert'],
      [{ keyframes: [{ id: 'Kamera 1', frame: 0, scale: 2 }] }, 'Kameras lassen sich nicht skalieren'],
      [{ keyframes: [{ id: 'Kamera 1', frame: 0, channels: ['pose'] }] }, 'hat den Kanal „pose“ nicht'],
      [{ keyframes: [{ id: 'Kiste', frame: 0, pose: { preset: 'sit' } }] }, 'Posen haben nur Standardfiguren'],
      [{ keyframes: [{ id: 'Mensch', frame: 0, bones: { Head: [0, 0, 0] } }] }, 'Knochen haben nur importierte Modelle'],
      [{ keyframes: [{ id: 'Mensch', frame: 0, pose: { preset: 'yoga' } }] }, '„keyframes[0].pose.preset“: Es gibt keine Posenvorlage „yoga“'],
      [{ keyframes: [{ id: 'Kiste', frame: 0, position: [0, 0, 0], interpolation: 'linear', ease: [0, 0, 1, 1] }] }, '„keyframes[0].ease“ wirkt nur mit interpolation = bezier.'],
      [{ keyframes: [{ id: 'Kiste', frame: 0, position: [0, 0, 0], interpolation: 'bezier', ease: [2, 0, 1, 1] }] }, 'x1 und x2 müssen zwischen 0 und 1 liegen'],
      [{ keyframes: [{ id: 'Kiste', frame: 0, position: [0, 0, 0], ease: [0, 0, 1] }] }, '„keyframes[0].ease“ muss genau 4 Zahlen enthalten'],
      [{ keyframes: [{ id: 'Kiste', frame: 0, position: [0, 0, 0] }, { id: 'Weg', frame: 0, position: [0, 0, 0] }] }, '„keyframes[1].id“: Es gibt kein Objekt „Weg“'],
      [{ keyframes: [] }, '„keyframes“ braucht mindestens 1 Eintrag.'],
    ];
    for (const [args, expected] of cases) {
      expect(await failure('set_keyframes', args), JSON.stringify(args)).toContain(expected);
      expect(doc(), JSON.stringify(args)).toBe(before);
    }
    await call('set_camera', { use_target: false });
    expect(await failure('set_keyframes', { keyframes: [{ id: 'Kamera 1', frame: 0, target: [0, 0, 0] }] })).toContain('Die Kamera ist frei drehbar');
  });

  it('löscht Keyframes ganz, je Kanal oder je Frame', async () => {
    await call('set_keyframes', {
      keyframes: [
        { id: 'Kiste', frame: 0, position: [0, 0.5, 0], rotation_deg: [0, 0, 0] },
        { id: 'Kiste', frame: 24, position: [2, 0.5, 0], rotation_deg: [0, 90, 0] },
        { id: 'Kiste', frame: 48, position: [4, 0.5, 0], scale: 2 },
      ],
      go_to_frame: 48,
    });
    const byFrame = await call('delete_keyframes', { id: 'Kiste', frames: [24, 100] });
    expect(byFrame).toMatchObject({ name: 'Kiste', deleted: 2, remaining_keyframes: { position: 2, rotation: 1, scale: 1 } });
    const scoped = await call('delete_keyframes', { id: 'Kiste', frames: [0], channels: ['rotation'] });
    expect(scoped).toMatchObject({ deleted: 1, remaining_keyframes: { position: 2, scale: 1 } });
    const byChannel = await call('delete_keyframes', { id: 'Kiste', channels: ['position'] });
    expect(byChannel).toMatchObject({ deleted: 2, remaining_keyframes: { scale: 1 } });
    // Der gerade sichtbare Wert bleibt als fester Wert stehen.
    expect(node('Kiste').transform.position).toEqual([4, 0.5, 0]);
    expect((await call('delete_keyframes', { id: 'Kiste' })).remaining_keyframes).toEqual({});
    expect((await call('delete_keyframes', { id: 'Kiste' })).deleted).toBe(0);
    expect((await call('get_animation', { ids: ['Kiste'] })).objects[0].keyframes).toEqual({});
    expect(await failure('delete_keyframes', { id: 'Kiste', channels: [] })).toContain('„channels“ braucht mindestens 1 Eintrag.');
    expect(await failure('delete_keyframes', { id: 'Kiste', channels: ['farbe'] })).toContain('„channels[0]“ muss einer dieser Werte sein');
  });
});

describe('Werkzeuge im Editor: Export, Verlauf und Projekt', () => {
  beforeEach(() => fixture({ figure: true, box: true }));

  it('liest Exporteinstellungen und Plan', async () => {
    const { settings, plan } = await call('get_export_settings');
    expect(settings).toMatchObject({
      passes: ['rgb', 'depth', 'pose'],
      range: { mode: 'all', start_frame: 0, end_frame: 119 },
      cameras: { mode: 'active', ids: [] },
      rgb: { transparent_background: false },
      mask: { layers: [] },
      video: { enabled: false },
    });
    expect(plan).toMatchObject({ frames: 120, first_frame: 0, last_frame: 119, fps: 24, width: 1280, height: 720, images: 360, problems: [] });
    expect(plan.cameras).toEqual([{ id: node('Kamera 1').id, name: 'Kamera 1' }]);
    expect(plan.outputs.map((output: Data) => [output.pass, output.folder])).toEqual([
      ['rgb', 'rgb'],
      ['depth', 'depth'],
      ['pose', 'pose'],
    ]);
    expect(await failure('get_export_settings', { passes: ['rgb'] })).toContain('Unbekannte Angabe „passes“');
  });

  it('ändert Exporteinstellungen in einem Schritt', async () => {
    const { settings, plan } = await call('update_export_settings', {
      passes: ['canny', 'rgb', 'rgb'],
      range: { start_frame: 10, end_frame: 20 },
      rgb: { transparent_background: true },
      depth: { near: 1, far: 30, invert: true, curve: 'inverse', bit_depth: 16, include_ground: false },
      pose: { line_scale: 2, occlusion: 'all', include_mapped_assets: false, write_json: true, hands: true, face: true, pupils: true },
      mask: { antialias: false },
      lines: { width: 3, invert: true, inner_contours: false, crease_angle: 45 },
      canny: { low: 50, high: 150 },
      video: { enabled: true, format: 'webm', passes: ['canny', 'rgb'], quality: 'high', only: true },
    });
    expect(settings).toMatchObject({
      passes: ['rgb', 'canny'],
      range: { mode: 'custom', start_frame: 10, end_frame: 20 },
      rgb: { transparent_background: true },
      depth: { near: 1, far: 30, invert: true, curve: 'inverse', bit_depth: 16, include_ground: false },
      pose: { line_scale: 2, occlusion: 'all', include_mapped_assets: false, write_json: true, hands: true, face: true, pupils: true },
      lines: { width: 3, invert: true, inner_contours: false, crease_angle: 45 },
      canny: { low: 50, high: 150 },
      video: { enabled: true, format: 'webm', passes: ['rgb', 'canny'], quality: 'high', only: true },
    });
    expect(settings.mask.antialias).toBe(false);
    expect(plan).toMatchObject({ frames: 11, first_frame: 10, last_frame: 20 });
    expect(labels()).toEqual(['KI: Exporteinstellungen ändern']);
    // Das im Projekt gespeicherte Ziel des Dialogs bleibt unberührt.
    expect(doc().exportSettings.target).toBe('zip');

    // Dieselben Werte noch einmal: kein weiterer Schritt.
    await call('update_export_settings', { canny: { low: 50 }, passes: ['rgb', 'canny'] });
    expect(labels().length).toBe(1);
    expect((await call('update_export_settings', { range: { mode: 'current' } })).plan.frames).toBe(1);
    expect((await call('update_export_settings', { range: { mode: 'all' } })).plan.frames).toBe(120);
    // Nur eine Grenze: Die andere bleibt in der Timeline und hinter dem Anfang.
    expect((await call('update_export_settings', { range: { start_frame: 50 } })).settings.range).toEqual({ mode: 'custom', start_frame: 50, end_frame: 50 });
    expect((await call('update_export_settings', { range: { end_frame: 5 } })).settings.range).toEqual({ mode: 'custom', start_frame: 5, end_frame: 5 });
    // Ohne 3D-Ansicht lassen sich die Tiefengrenzen nicht messen – das Ergebnis sagt es.
    expect((await call('update_export_settings', { depth: { fit: true } })).note).toContain('Die Tiefengrenzen ließen sich nicht anpassen');
  });

  it('wählt Kameras und Maskenebenen', async () => {
    await call('add_objects', { objects: [{ kind: 'camera', name: 'Nah', position: [1, 1.5, 2], target: [0, 1, 0] }] });
    const main = node('Kamera 1').id;
    const close = node('Nah').id;

    const multi = await call('update_export_settings', { cameras: { ids: ['Kamera 1', 'Nah'] } });
    expect(multi.settings.cameras).toEqual({ mode: 'multi', ids: [main, close] });
    expect(multi.plan.cameras.map((camera: Data) => camera.name)).toEqual(['Kamera 1', 'Nah']);
    expect(multi.plan.cameras.every((camera: Data) => typeof camera.folder === 'string' && camera.folder !== '')).toBe(true);
    expect(multi.plan.images).toBe(720);
    expect((await call('update_export_settings', { cameras: { ids: ['Nah'] } })).settings.cameras).toEqual({ mode: 'single', ids: [close] });
    expect((await call('update_export_settings', { cameras: { mode: 'multi' } })).settings.cameras).toEqual({ mode: 'multi', ids: [main, close] });
    expect((await call('update_export_settings', { cameras: { mode: 'active' } })).settings.cameras).toEqual({ mode: 'active', ids: [] });
    expect((await call('update_export_settings', { cameras: { ids: [] } })).settings.cameras.mode).toBe('active');

    const masks = await call('update_export_settings', { passes: ['mask'], mask: { layers: [{ name: 'Figur', ids: ['Mensch'] }, { name: 'Dinge', ids: ['Kiste', 'Kiste'] }] } });
    expect(masks.settings.mask.layers).toEqual([
      { name: 'Figur', ids: [node('Mensch').id] },
      { name: 'Dinge', ids: [node('Kiste').id] },
    ]);
    expect(masks.plan.outputs.map((output: Data) => output.pass)).toEqual(['mask', 'mask']);
    const firstId = doc().exportSettings.mask.layers[0].id;
    // Eine Ebene, die es unter ihrem Namen schon gibt, behält ihre Kennung.
    await call('update_export_settings', { mask: { layers: [{ name: 'Neu', ids: ['Kiste'] }, { name: 'Figur', ids: ['Mensch', 'Kiste'] }] } });
    expect(doc().exportSettings.mask.layers.map((layer) => layer.name)).toEqual(['Neu', 'Figur']);
    expect(doc().exportSettings.mask.layers[1].id).toBe(firstId);
    expect(doc().exportSettings.mask.layers[0].id).not.toBe(firstId);
    expect((await call('update_export_settings', { mask: { layers: [] } })).settings.mask.layers).toEqual([]);
  });

  it('meldet unbrauchbare Exporteinstellungen', async () => {
    const before = doc();
    const cases: [unknown, string][] = [
      [{}, 'Es ist keine Einstellung angegeben. Möglich sind: passes, range, cameras'],
      [{ passes: [] }, '„passes“ ist leer – mindestens ein Durchlauf muss eingeschaltet sein'],
      [{ passes: ['farbe'] }, '„passes[0]“ muss einer dieser Werte sein: rgb, depth, pose'],
      [{ range: { start_frame: 30, end_frame: 10 } }, '„range.start_frame“ (30) darf nicht hinter „range.end_frame“ (10) liegen.'],
      [{ range: { end_frame: 500 } }, '„range.end_frame“: Frame 500 liegt hinter dem Ende der Timeline (letzter Frame: 119).'],
      [{ range: { mode: 'alles' } }, '„range.mode“ muss einer dieser Werte sein: all, custom, current'],
      [{ cameras: {} }, '„cameras“ nennt weder mode noch ids.'],
      [{ cameras: { ids: ['Kiste'] } }, '„cameras.ids“: „Kiste“ ist keine Kamera.'],
      [{ cameras: { mode: 'single' } }, '„cameras.ids“ fehlt: Bei mode = single muss die Kamera genannt werden.'],
      [{ cameras: { mode: 'multi' } }, '„cameras.ids“ fehlt: Bei mode = multi müssen die Kameras genannt werden.'],
      [{ cameras: { mode: 'active', ids: ['Kamera 1'] } }, 'passt nicht zu mode = active'],
      [{ depth: { near: 10, far: 5 } }, 'Die ferne Tiefengrenze (far = 5) muss größer sein als die nahe (near = 10).'],
      [{ depth: { near: 0.001 } }, '„depth.near“ muss mindestens 0.01 sein'],
      [{ depth: { bit_depth: 12 } }, '„depth.bit_depth“ muss 8 oder 16 sein, nicht 12.'],
      [{ pose: { line_scale: 5 } }, '„pose.line_scale“ darf höchstens 3 sein'],
      [{ lines: { width: 0.1 } }, '„lines.width“ muss mindestens 0.5 sein'],
      [{ lines: { crease_angle: 150 } }, '„lines.crease_angle“ darf höchstens 120 sein'],
      [{ canny: { low: 300, high: 100 } }, 'Die untere Schwelle (low = 300) darf nicht über der oberen (high = 100) liegen.'],
      [{ canny: { high: 3000 } }, '„canny.high“ darf höchstens 2000 sein'],
      [{ mask: { layers: [{ name: 'A', ids: ['Mensch'] }, { name: 'A', ids: ['Kiste'] }] } }, 'jede Maskenebene braucht einen eigenen Namen'],
      [{ mask: { layers: [{ name: 'A', ids: ['Gibtsnicht'] }] } }, '„mask.layers[0].ids[0]“: Es gibt kein Objekt „Gibtsnicht“'],
      [{ mask: { layers: [{ ids: ['Mensch'] }] } }, '„mask.layers[0].name“ fehlt.'],
      [{ mask: { layers: [{ name: 'A' }] } }, '„mask.layers[0].ids“ fehlt.'],
      [{ video: { format: 'gif' } }, '„video.format“ muss einer dieser Werte sein: auto, mp4, webm'],
      [{ target: 'folder' }, 'Unbekannte Angabe „target“'],
    ];
    for (const [args, expected] of cases) {
      expect(await failure('update_export_settings', args), JSON.stringify(args)).toContain(expected);
      expect(doc(), JSON.stringify(args)).toBe(before);
    }
    await call('add_objects', { objects: [{ kind: 'camera', name: 'Nah' }] });
    expect(await failure('update_export_settings', { cameras: { mode: 'single', ids: ['Kamera 1', 'Nah'] } })).toContain('muss bei mode = single genau eine Kamera nennen (angegeben: 2)');
  });

  it('braucht für Export, Vorschau und Speichern den Server und die 3D-Ansicht', async () => {
    expect(await failure('run_export', {})).toBe('Ohne Verbindung zum MCP-Server gibt es keinen Zielordner für den Export.');
    expect(await failure('run_export', { target: 'comfyui', folder_name: 'x' })).toBe('„folder_name“ gilt nur für target = folder.');
    expect(await failure('run_export', { run_workflow: true })).toBe('„run_workflow“ gilt nur für target = comfyui.');
    expect(await failure('run_export', { wait_seconds: 500 })).toContain('„wait_seconds“ darf höchstens 100 sein');
    expect(await failure('save_project', {})).toBe('Ohne Verbindung zum MCP-Server gibt es keinen Projektordner zum Speichern.');
    expect(await failure('render_preview', {})).toContain('Die 3D-Ansicht ist nicht bereit');
    expect(await failure('render_preview', { view: 'top', custom_view: { position: [0, 1, 5], target: [0, 1, 0] } })).toContain('„view“ und „custom_view“ schließen einander aus');
    expect(await failure('render_preview', { view: 'top', camera_id: 'Kamera 1' })).toBe('„camera_id“ gilt nur für view = camera.');
    expect(await failure('render_preview', { camera_id: 'Kiste' })).toContain('„Kiste“ ist eine Grundform, keine Kamera.');
    expect(await failure('render_preview', { custom_view: { position: [1, 1, 1], target: [1, 1, 1] } })).toContain('sonst hat der Blick keine Richtung');
    expect(await failure('render_preview', { passes: ['rgb', 'depth', 'pose', 'mask', 'normal'] })).toContain('höchstens 4');
    expect(await failure('render_preview', { frame: 500 })).toContain('liegt hinter dem Ende der Timeline');
    expect(await failure('render_preview', { max_side: 64 })).toContain('„max_side“ muss mindestens 128 sein');

    expect(await call('get_export_status')).toEqual({ status: 'idle', note: 'Über die KI-Anbindung wurde noch kein Export gestartet (run_export).' });
    expect(await call('get_export_status', { wait_seconds: 5 })).toMatchObject({ status: 'idle' });
    expect(await call('cancel_export')).toEqual({ cancelled: false, note: 'Es läuft kein Export.' });
    expect(labels()).toEqual([]);
  });

  it('macht Schritte rückgängig und stellt sie wieder her', async () => {
    await call('add_objects', { objects: [{ kind: 'sphere', name: 'Ball' }] });
    await call('update_objects', { updates: [{ id: 'Ball', position: [1, 1, 1], color: '#ff0000', name: 'Kugel' }] });
    await call('set_pose', { id: 'Mensch', preset: 'wave' });
    expect((await call('get_status')).undo).toEqual({ steps: 3, next: 'KI: Figur posieren' });

    const undone = await call('undo', { steps: 2 });
    expect(undone).toEqual({ undone: ['KI: Figur posieren', 'KI: Objekte ändern'], undo_steps_left: 1, redo_steps_left: 2 });
    expect(node<PrimitiveNode>('Ball').material.color).not.toBe('#ff0000');
    expect((await call('get_status')).redo).toEqual({ steps: 2, next: 'KI: Objekte ändern' });

    const redone = await call('redo', { steps: 5 });
    expect(redone).toEqual({ redone: ['KI: Objekte ändern', 'KI: Figur posieren'], undo_steps_left: 3, redo_steps_left: 0 });
    expect(node<PrimitiveNode>('Kugel').material.color).toBe('#ff0000');

    expect((await call('undo', { steps: 50 })).undone.length).toBe(3);
    expect(isDirty()).toBe(false);
    expect(await call('undo')).toEqual({ undone: [], undo_steps_left: 0, redo_steps_left: 3, note: 'Es gibt nichts, was sich rückgängig machen ließe.' });
    await call('redo', { steps: 3 });
    expect(await call('redo')).toMatchObject({ redone: [], note: 'Es gibt nichts, was sich wiederholen ließe.' });
    expect(await failure('undo', { steps: 0 })).toContain('„steps“ muss mindestens 1 sein');
    // Auch Schritte des Benutzers lassen sich zurücknehmen.
    useStore.setState({ past: [] });
    replaceDocument(createStarterProject('Verlauf'), { saved: true });
    beginTransaction('Verschieben');
    await call('select_objects', { ids: ['Kamera 1'] });
    endTransaction();
    expect((await call('undo')).undone).toEqual([]);
  });

  it('lässt im Modus „Nur lesen“ nur zu, was das Projekt nicht ändert', async () => {
    const before = doc();
    for (const name of TOOL_NAMES) {
      let message = '';
      try {
        await executeTool(name, {}, ctx({ readOnly: true }));
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message.includes('Der Editor steht auf „Nur lesen“'), name).toBe(!READ_ONLY_TOOLS.has(name));
      if (!READ_ONLY_TOOLS.has(name)) expect(message).toContain(`„${name}“ würde das Projekt ändern und wurde nicht ausgeführt.`);
    }
    expect(doc()).toBe(before);
    expect([...READ_ONLY_TOOLS].sort()).toEqual(
      ['cancel_export', 'get_animation', 'get_export_settings', 'get_export_status', 'get_objects', 'get_scene', 'get_status', 'list_catalog', 'render_preview', 'run_export', 'save_project', 'select_objects'].sort(),
    );
  });

  it('ersetzt das Projekt nur, wenn nichts Ungespeichertes verloren geht', async () => {
    const empty = await call('new_project', { template: 'empty', name: 'Leer' });
    expect(empty).toEqual({ template: 'empty', project: { name: 'Leer', objects: 0, active_camera_id: null } });
    expect(isDirty()).toBe(false);
    expect(labels()).toEqual([]);

    await call('add_objects', { objects: [{ kind: 'box' }] });
    const message = await failure('new_project', { template: 'sample' });
    expect(message).toContain('Das geöffnete Projekt „Leer“ enthält ungespeicherte Änderungen. Bitte den Benutzer fragen');
    expect(message).toContain('discard_changes: true');
    expect(Object.keys(doc().nodes).length).toBe(1);
    expect(await failure('open_project', { file_name: 'x' })).toContain('ungespeicherte Änderungen');

    const sample = await call('new_project', { template: 'sample', discard_changes: true });
    expect(sample.project.name).toBe('Beispielszene');
    expect(sample.project.objects).toBeGreaterThan(8);
    expect(typeof sample.project.active_camera_id).toBe('string');
    expect((await call('get_animation')).objects.length).toBeGreaterThan(1);
    expect((await call('new_project', {})).project).toMatchObject({ name: 'Unbenanntes Projekt', objects: 4 });
    expect(await failure('new_project', { template: 'leer' })).toContain('„template“ muss einer dieser Werte sein: starter, empty, sample');
    expect(await failure('open_project', {})).toBe('„file_name“ fehlt.');
    expect(await failure('open_project', { file_name: 'x' })).toContain('Der MCP-Server hat keine Projektdatei mitgeschickt.');
  });

  it('speichert und öffnet Projekte über einen Schreibauftrag', async () => {
    registerController(fakeController);
    try {
      const written: { kind: string; name: string; overwrite: boolean; path: string; data: Uint8Array }[] = [];
      const openFileJob = async (kind: 'export' | 'project', name: string, options?: { overwrite?: boolean }): Promise<FileJob> => {
        if (name === 'Belegt') throw new Error('„Belegt.previs“ gibt es im Projektordner bereits. Mit overwrite: true wird die Datei ersetzt.');
        let size = 0;
        return {
          write: async (filePath, data) => {
            size += data.length;
            written.push({ kind, name, overwrite: options?.overwrite === true, path: filePath, data });
          },
          commit: async () => ({ path: `/ordner/projekte/${name}`, name, files: 1, bytes: size }),
          abort: async () => undefined,
        };
      };
      await call('update_scene', { project_name: 'Mein Film' });
      expect(isDirty()).toBe(true);
      expect((await call('get_status')).viewport_ready).toBe(true);

      const saved = await call('save_project', {}, { openFileJob });
      expect(saved).toEqual({ saved: 'Mein Film.previs', path: '/ordner/projekte/Mein Film.previs', bytes: written[0].data.length });
      expect(written[0]).toMatchObject({ kind: 'project', name: 'Mein Film.previs', overwrite: false, path: 'projekt.previs' });
      expect(written[0].data.length).toBeGreaterThan(500);
      expect(isDirty()).toBe(false);
      expect(labels()).toEqual(['KI: Szene einstellen']);
      await call('save_project', { file_name: 'Variante B', overwrite: true }, { openFileJob, readOnly: true });
      expect(written[1]).toMatchObject({ name: 'Variante B', overwrite: true });
      // Die Meldung des Servers kommt unverändert an – ohne „Interner Fehler“.
      expect(await failure('save_project', { file_name: 'Belegt' }, { openFileJob })).toBe('„Belegt.previs“ gibt es im Projektordner bereits. Mit overwrite: true wird die Datei ersetzt.');

      await call('delete_objects', { ids: ['Mensch', 'Kiste'] });
      const attachments = [{ name: 'Mein Film.previs', data: written[0].data }];
      expect(await failure('open_project', { file_name: 'Mein Film.previs' }, { attachments })).toContain('ungespeicherte Änderungen');
      const opened = await call('open_project', { file_name: 'Mein Film.previs', discard_changes: true }, { attachments });
      expect(opened).toEqual({ opened: 'Mein Film.previs', project: { name: 'Mein Film', objects: 6, active_camera_id: node('Kamera 1').id } });
      expect(node('Mensch').type).toBe('figure');
      expect(isDirty()).toBe(false);
      expect(labels()).toEqual([]);

      const broken = [{ name: 'kaputt.previs', data: new TextEncoder().encode('kein Projekt') }];
      expect(await failure('open_project', { file_name: 'kaputt' }, { attachments: broken })).toContain('„kaputt.previs“ konnte nicht geöffnet werden: ');
      expect(doc().meta.name).toBe('Mein Film');
    } finally {
      registerController(null);
    }
  });

  it('nimmt Aufrufe in jeder Form entgegen und wartet auf eine laufende Bearbeitung des Benutzers', async () => {
    expect(await failure('gibt_es_nicht', {})).toContain('Der Editor kennt das Werkzeug „gibt_es_nicht“ nicht.');
    expect(await failure('get_scene', [])).toBe('Die Argumente müssen ein Objekt mit benannten Angaben sein.');
    expect(await failure('get_scene', 'alles')).toBe('Die Argumente müssen ein Objekt mit benannten Angaben sein.');
    expect((await call('get_scene', null)).objects.length).toBe(6);
    expect((await call('get_scene', undefined)).objects.length).toBe(6);
    // null bedeutet überall „nicht angegeben“.
    await call('add_objects', { objects: [{ kind: 'box', name: null, position: null, material: null, params: null, parent_id: null, light: null }], select: null });
    expect((await call('get_scene', { include: null })).objects.length).toBe(7);
    await call('undo');

    // Zieht der Benutzer gerade etwas, wartet ein ändernder Aufruf, bis er losgelassen hat.
    beginTransaction('Ziehen');
    setTimeout(() => endTransaction(), 200);
    const started = Date.now();
    expect((await call('get_status')).project.objects).toBe(6);
    expect(Date.now() - started).toBeLessThan(150);
    await call('add_objects', { objects: [{ kind: 'box', name: 'Danach' }] });
    expect(Date.now() - started).toBeGreaterThanOrEqual(180);
    expect(node('Danach').type).toBe('primitive');
    expect(labels()).toEqual(['KI: Objekte hinzufügen']);
  });
});

// ---------------------------------------------------------------------------
// Server, Editor und MCP-Client
// ---------------------------------------------------------------------------

type Running = Awaited<ReturnType<typeof run>>;

interface FakeEditor {
  socket: ServerSocket;
  welcome: Data;
  /** Empfangene Aufträge. */
  calls: Data[];
  /** Empfangene Binärrahmen (mitgeschickte Dateien). */
  frames: { header: Data; text: string }[];
  /** Alle übrigen Nachrichten des Servers. */
  messages: Data[];
  /** Schließcode, sobald die Verbindung beendet ist. */
  closed: Promise<number>;
  send: (message: unknown) => void;
}

/**
 * Meldet sich wie ein Editorfenster am Server an. Ohne eigene `answer` wird jeder Auftrag mit
 * seinen eigenen Angaben beantwortet.
 */
function fakeEditor(
  port: number,
  options: { origin?: string; key?: string; protocol?: number; path?: string; hello?: unknown; answer?: (message: Data, editor: FakeEditor) => void } = {},
): Promise<FakeEditor> {
  return new Promise((resolve, reject) => {
    const socket = new ServerSocket(`ws://127.0.0.1:${port}${options.path ?? '/editor'}`, { headers: options.origin ? { origin: options.origin } : {} });
    let closed: (code: number) => void = () => undefined;
    const editor: FakeEditor = {
      socket,
      welcome: null,
      calls: [],
      frames: [],
      messages: [],
      closed: new Promise((done) => {
        closed = done;
      }),
      send: (message) => socket.send(JSON.stringify(message)),
    };
    socket.on('unexpected-response', (_request, response) => reject(new Error(`HTTP ${response.statusCode}`)));
    socket.on('error', (error) => reject(error));
    socket.on('close', (code) => closed(code));
    socket.on('open', () => editor.send(options.hello ?? { t: 'hello', app: 'previs-studio', version: '9.9.9', protocol: options.protocol ?? 1, key: options.key ?? '', project: 'Attrappe' }));
    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        const { header, payload } = serverProtocol.decodeFrame(data as Buffer);
        editor.frames.push({ header, text: payload.toString('utf8') });
        return;
      }
      const message = JSON.parse(data.toString());
      if (message.t === 'welcome') {
        editor.welcome = message;
        resolve(editor);
      } else if (message.t === 'rejected') {
        reject(new Error(`abgelehnt (${message.reason}): ${message.message}`));
      } else if (message.t === 'call') {
        editor.calls.push(message);
        if (options.answer) options.answer(message, editor);
        else editor.send({ t: 'result', id: message.id, ok: true, data: { tool: message.tool, args: message.args, client: message.client, attachments: message.attachments } });
      } else {
        editor.messages.push(message);
      }
    });
  });
}

function textOf(result: unknown): string {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  return content.find((block) => block.type === 'text')?.text ?? '';
}

/** Ruft ein Werkzeug über den MCP-Client auf. */
async function invoke(client: Client, name: string, args: Record<string, unknown> = {}, options: Parameters<Client['callTool']>[1] = undefined): Promise<{ failed: boolean; text: string; data: Data; content: Data[] }> {
  let result: unknown;
  try {
    result = await client.callTool({ name, arguments: args }, options);
  } catch (e) {
    return { failed: true, text: e instanceof Error ? e.message : String(e), data: null, content: [] };
  }
  const text = textOf(result);
  const failed = (result as { isError?: boolean }).isError === true;
  let data: Data = null;
  if (!failed) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { failed, text, data, content: (result as { content?: Data[] }).content ?? [] };
}

/** Einfache Anfrage an eine HTTP-Adresse – mit frei wählbaren Kopfzeilen, auch `Host`. */
function request(port: number, pathName: string, options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const method = options.method ?? 'POST';
    const payload = method === 'POST' ? JSON.stringify(options.body ?? { jsonrpc: '2.0', id: 1, method: 'ping' }) : '';
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathName,
        method,
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-length': Buffer.byteLength(payload), ...options.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        const finish = (): void => {
          clearTimeout(timer);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
        };
        // Eine angenommene Anfrage kann als Ereignisstrom offen bleiben – dann genügt der Status.
        const timer = setTimeout(() => {
          finish();
          res.destroy();
        }, 1500);
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', finish);
        res.on('error', finish);
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

describe('Server, Editor und MCP-Client im Zusammenspiel', () => {
  let dir = '';
  let server: Running;
  let address = '';
  const logs: string[] = [];
  const clients: Client[] = [];
  const servers: Running[] = [];
  const editors: FakeEditor[] = [];

  const linkStatus = (): string => getLinkState().status;

  async function open(port: number, options: { modern?: boolean; name?: string; title?: string; path?: string; headers?: Record<string, string> } = {}): Promise<Client> {
    // Ältere Clients nennen sich nur bei der Anmeldung; über HTTP bleibt dem Server ihre Kopfzeile User-Agent.
    const client = new Client(
      { name: options.name ?? 'previs-test', title: options.title, version: '1.0.0' },
      options.modern === false ? undefined : { versionNegotiation: { mode: 'auto' } },
    );
    clients.push(client);
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${options.path ?? '/mcp'}`), options.headers ? { requestInit: { headers: options.headers } } : undefined);
    await client.connect(transport);
    return client;
  }

  async function start(args: string[], folder = dir): Promise<Running> {
    const started = await run(parseArgs([...args, '--dir', folder]), { log: (message: string) => logs.push(message) });
    servers.push(started);
    return started;
  }

  async function connectLink(target: string, key = ''): Promise<void> {
    updateMcpSettings({ enabled: true, address: target, key, readOnly: false });
    if (linkStatus() !== 'connected' && linkStatus() !== 'connecting') reconnectLink();
    await until(() => linkStatus() === 'connected' && getLinkState().address === target, `Editor mit ${target} verbunden`);
  }

  const hubStatus = async (port: number): Promise<Data> => (await fetch(`http://127.0.0.1:${port}/status`)).json();

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'previs-mcp-test-'));
    server = await run(parseArgs(['--http', '--port', '0', '--editor-port', '0', '--dir', dir]), { log: (message: string) => logs.push(message) });
    address = `127.0.0.1:${server.backend.editorPort}`;
    resetMcpSettingsCache();
    resetLinkForTests();
    startLink();
  });

  beforeEach(async () => {
    fixture();
    await connectLink(address);
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close().catch(() => undefined);
    for (const editor of editors.splice(0)) editor.socket.terminate();
    for (const other of servers.splice(0)) await other.close();
    registerController(null);
  });

  afterAll(async () => {
    updateMcpSettings({ enabled: false, address: DEFAULT_MCP_SETTINGS.address, key: '', readOnly: false });
    resetLinkForTests();
    resetMcpSettingsCache();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('meldet den Editor an und nennt ihm die Ordner', async () => {
    expect(getLinkState()).toMatchObject({
      status: 'connected',
      message: '',
      address,
      server: { version: VERSION, transport: 'http', relays: 0 },
      folders: { exports: path.join(dir, 'exporte'), projects: path.join(dir, 'projekte') },
    });
    expect(server.backend.status()).toMatchObject({ role: 'hub', editor_connected: true, failure: null });
    expect(await hubStatus(server.backend.editorPort)).toMatchObject({
      app: 'previs-studio-mcp',
      version: VERSION,
      protocol: 1,
      transport: 'http',
      editor: { connected: true, project: 'Testprojekt', app_version: APP_VERSION },
      relays: 0,
    });
    // Ein neuer Projektname wird nachgemeldet.
    await call('update_scene', { project_name: 'Umbenannt' });
    await until(async () => (await hubStatus(server.backend.editorPort)).editor.project === 'Umbenannt', 'Projektname beim Server');

    // Der Editor-Port antwortet nur auf Anfragen an diesen Rechner.
    expect((await request(server.backend.editorPort, '/status', { method: 'GET', headers: { host: 'boese.example' } })).status).toBe(403);
    expect((await request(server.backend.editorPort, '/anderes', { method: 'GET' })).status).toBe(404);
    expect(logs.some((line) => line.includes('Editor verbunden'))).toBe(true);
  });

  it('bedient Clients des bisherigen und des neuen Protokollstands', async () => {
    for (const modern of [false, true]) {
      const title = modern ? 'Neuer Client' : 'Alter Client';
      const client = await open(server.port!, { modern, title, headers: { 'User-Agent': 'AlterClient/1.2 (Test)' } });
      const version = client.getNegotiatedProtocolVersion();
      if (modern) expect(version).toBe('2026-07-28');
      else expect(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']).toContain(version);
      expect(client.getServerVersion()).toMatchObject({ name: 'previs-studio-mcp', title: 'Previs Studio', version: VERSION });
      expect(client.getInstructions() ?? '').toContain('Previs Studio ist ein 3D-Editor');

      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(catalog.TOOL_NAMES);
      for (const tool of listed.tools) {
        const entry = catalog.TOOLS.find((other) => other.name === tool.name)!;
        expect(tool.description, tool.name).toBe(entry.description);
        expect(tool.annotations, tool.name).toMatchObject({ title: entry.title, ...entry.annotations });
        expect(tool.inputSchema.type, tool.name).toBe('object');
        expect(Object.keys(tool.inputSchema.properties ?? {}), tool.name).toEqual(Object.keys((entry.inputSchema as Data).properties));
      }

      const status = await invoke(client, 'get_status');
      expect(status.failed).toBe(false);
      expect(status.data.server).toEqual({
        name: 'previs-studio-mcp',
        version: VERSION,
        transport: 'http',
        editor_port: server.backend.editorPort,
        export_folder: path.join(dir, 'exporte'),
        project_folder: path.join(dir, 'projekte'),
        project_files: [],
        other_server_processes: 0,
      });
      expect(status.data.editor).toMatchObject({ connected: true, app_version: APP_VERSION, read_only: false, project: { name: 'Testprojekt', objects: 4, unsaved_changes: false } });
      // Der Editor erfährt, welches Programm den Auftrag geschickt hat. Clients des neuen Stands nennen
      // sich in jeder Anfrage; bei älteren bleibt über HTTP nur die Kopfzeile User-Agent.
      expect(getLinkState().activity[0]).toMatchObject({ tool: 'get_status', title: 'Status abfragen', client: modern ? title : 'AlterClient', state: 'ok' });
    }
  });

  it('führt Aufträge mit den Funktionen des Editors aus', async () => {
    const client = await open(server.port!, { name: 'regie-ki' });
    const calls = getLinkState().calls;
    const added = await invoke(client, 'add_objects', {
      objects: [
        { kind: 'figure', name: 'Lena', pose: 'wave', position: [1, 0, 0] },
        { kind: 'chair', name: 'Stuhl', floor_position: [0, 0, 1], color: '#aa5500' },
      ],
    });
    expect(added.data.created.map((object: Data) => [object.name, object.kind, object.position])).toEqual([
      ['Lena', 'figure', [1, 0, 0]],
      ['Stuhl', 'chair', [0, 0, 1]],
    ]);
    // Die Änderung steht im Zustand des Editors – mit einem Schritt im Verlauf.
    expect(node<FigureNode>('Lena').transform.position).toEqual([1, 0, 0]);
    expect(node<PropNode>('Stuhl').material.color).toBe('#aa5500');
    expect(labels()).toEqual(['KI: Objekte hinzufügen']);

    const posed = await invoke(client, 'set_pose', { id: 'Lena', hands: { both: 'fist' }, face: 'smile' });
    expect(posed.data.pose.hands.left.preset).toBe('fist');
    const read = await invoke(client, 'get_objects', { ids: ['Lena'] });
    expect(read.data.objects[0].pose.face.preset).toBe('smile');
    const scene = await invoke(client, 'get_scene', { include: ['render'] });
    expect(scene.data.objects.map((object: Data) => object.name)).toEqual(['Führungslicht', 'Aufhelllicht', 'Kantenlicht', 'Kamera 1', 'Lena', 'Stuhl']);
    expect((await invoke(client, 'undo')).data).toEqual({ undone: ['KI: Figur posieren'], undo_steps_left: 1, redo_steps_left: 1 });
    expect(node<FigureNode>('Lena').pose.face ?? null).toBeNull();

    const activity = getLinkState().activity;
    expect(getLinkState().calls).toBe(calls + 5);
    expect(activity.slice(0, 5).map((entry) => [entry.tool, entry.state, entry.client])).toEqual([
      ['undo', 'ok', 'regie-ki'],
      ['get_scene', 'ok', 'regie-ki'],
      ['get_objects', 'ok', 'regie-ki'],
      ['set_pose', 'ok', 'regie-ki'],
      ['add_objects', 'ok', 'regie-ki'],
    ]);
    expect(activity[0].title).toBe('Rückgängig');
    expect(typeof activity[0].ms).toBe('number');
  });

  it('prüft Aufrufe gegen das Schema und reicht Fehler des Editors durch', async () => {
    const client = await open(server.port!);
    const calls = getLinkState().calls;
    // null gilt als „nicht angegeben“.
    expect((await invoke(client, 'get_scene', { include: null })).data.objects.length).toBe(4);
    const added = await invoke(client, 'add_objects', { objects: [{ kind: 'box', name: null, position: null, material: { color: null }, scale: null }], select: null });
    expect(added.failed).toBe(false);
    expect(getLinkState().calls).toBe(calls + 2);

    // Was nicht zum Schema passt, erreicht den Editor nicht.
    const wrong: [string, Record<string, unknown>, string][] = [
      ['get_objects', {}, 'ids'],
      ['set_pose', { id: 'Würfel', joints: { nase: [0, 0, 0] } }, 'Unbekannte Angabe „joints.nase“. Möglich in „joints“ sind: pelvis, spine, '],
      ['add_objects', { objects: [{ kind: 'haus' }] }, 'kind'],
      ['add_objects', { objects: [{ kind: 'box', farbe: '#fff' }] }, 'Unbekannte Angabe „objects[0].farbe“. Möglich in „objects[0]“ sind: kind, asset_id, name, '],
      ['get_scene', { alles: true }, 'Unbekannte Angabe „alles“. Möglich sind: include.'],
      ['update_scene', { output: { width: 4 } }, 'width'],
      ['set_timeline', { fps: 500 }, 'fps'],
      ['run_export', { target: 'cloud' }, 'target'],
    ];
    for (const [name, args, part] of wrong) {
      const result = await invoke(client, name, args);
      expect(result.failed, `${name} ${JSON.stringify(args)}`).toBe(true);
      expect(result.text, name).toContain(part);
    }
    expect((await invoke(client, 'gibt_es_nicht')).failed).toBe(true);
    expect(getLinkState().calls).toBe(calls + 2);

    // Meldungen des Editors kommen wörtlich an.
    const missing = await invoke(client, 'delete_objects', { ids: ['Nirgendwo'] });
    expect(missing.failed).toBe(true);
    expect(missing.text).toContain('„ids[0]“: Es gibt kein Objekt „Nirgendwo“. Vorhanden: „Führungslicht“');
    expect(getLinkState().activity[0]).toMatchObject({ tool: 'delete_objects', state: 'error' });
    expect(getLinkState().activity[0].error).toBe(missing.text);
    expect((await invoke(client, 'render_preview')).text).toContain('Die 3D-Ansicht ist nicht bereit');
    expect((await invoke(client, 'get_export_status', { wait_seconds: 1 })).data.status).toBe('idle');
  });

  it('lehnt im Modus „Nur lesen“ Änderungen ab', async () => {
    const client = await open(server.port!);
    updateMcpSettings({ readOnly: true });
    // Die Verbindung bleibt bestehen; die Einstellung gilt ab dem nächsten Auftrag.
    expect(linkStatus()).toBe('connected');
    const refused = await invoke(client, 'add_objects', { objects: [{ kind: 'box' }] });
    expect(refused.failed).toBe(true);
    expect(refused.text).toContain('Der Editor steht auf „Nur lesen“');
    expect(Object.keys(doc().nodes).length).toBe(4);
    expect((await invoke(client, 'get_scene')).failed).toBe(false);
    expect((await invoke(client, 'get_status')).data.editor.read_only).toBe(true);
    updateMcpSettings({ readOnly: false });
    expect((await invoke(client, 'add_objects', { objects: [{ kind: 'box' }] })).failed).toBe(false);
  });

  it('speichert Projekte im Ordner des Servers und öffnet sie von dort', async () => {
    registerController(fakeController);
    fixture({ figure: true });
    const client = await open(server.port!);
    await invoke(client, 'update_scene', { project_name: 'Mein Film' });

    const saved = await invoke(client, 'save_project');
    const file = path.join(dir, 'projekte', 'Mein Film.previs');
    expect(saved.data).toEqual({ saved: 'Mein Film.previs', path: file, bytes: statSync(file).size });
    expect(isDirty()).toBe(false);
    expect(readdirSync(path.join(dir, 'projekte'))).toEqual(['Mein Film.previs']);

    const again = await invoke(client, 'save_project');
    expect(again.failed).toBe(true);
    expect(again.text).toBe('„Mein Film.previs“ gibt es im Projektordner bereits. Mit overwrite: true wird die Datei ersetzt.');
    expect((await invoke(client, 'save_project', { overwrite: true })).failed).toBe(false);
    expect((await invoke(client, 'save_project', { file_name: 'Variante B' })).data.saved).toBe('Variante B.previs');
    expect((await invoke(client, 'save_project', { file_name: '../draußen' })).data.path).toBe(path.join(dir, 'projekte', '_draußen.previs'));
    expect(readdirSync(dir).sort()).toEqual(['projekte']);
    const listed = (await invoke(client, 'get_status')).data.server.project_files;
    expect(listed.map((entry: Data) => entry.file_name).sort()).toEqual(['Mein Film.previs', 'Variante B.previs', '_draußen.previs']);

    await invoke(client, 'delete_objects', { ids: ['Mensch'] });
    const refused = await invoke(client, 'open_project', { file_name: 'Variante B' });
    expect(refused.failed).toBe(true);
    expect(refused.text).toContain('ungespeicherte Änderungen');
    const opened = await invoke(client, 'open_project', { file_name: 'Variante B', discard_changes: true });
    expect(opened.data).toEqual({ opened: 'Variante B.previs', project: { name: 'Mein Film', objects: 5, active_camera_id: node('Kamera 1').id } });
    expect(node('Mensch').type).toBe('figure');
    await until(async () => (await hubStatus(server.backend.editorPort)).editor.project === 'Mein Film', 'Projektname nach dem Öffnen');

    for (const [name, part] of [['../Variante B', 'Der Dateiname ist nicht verwendbar'], ['fehlt', '„fehlt.previs“ liegt nicht im Projektordner'], ['unter/ordner', 'nicht verwendbar']] as const) {
      const result = await invoke(client, 'open_project', { file_name: name, discard_changes: true });
      expect(result.failed, name).toBe(true);
      expect(result.text, name).toContain(part);
    }
    writeFileSync(path.join(dir, 'projekte', 'kaputt.previs'), 'kein Projekt');
    const broken = await invoke(client, 'open_project', { file_name: 'kaputt', discard_changes: true });
    expect(broken.failed).toBe(true);
    expect(broken.text).toContain('„kaputt.previs“ konnte nicht geöffnet werden');
    expect(doc().meta.name).toBe('Mein Film');
    for (const name of readdirSync(path.join(dir, 'projekte'))) rmSync(path.join(dir, 'projekte', name));
  });

  it('schützt die MCP-Adresse ohne Schlüssel vor fremden Seiten', async () => {
    const port = server.port!;
    expect((await request(port, '/mcp')).status).not.toBe(403);
    expect((await request(port, '/mcp', { headers: { host: 'boese.example' } })).status).toBe(403);
    expect((await request(port, '/mcp', { headers: { origin: 'https://boese.example' } })).status).toBe(403);
    expect((await request(port, '/mcp', { headers: { origin: 'http://localhost:5173' } })).status).not.toBe(403);
    expect((await request(port, '/mcp/irgendein-schluessel')).status).toBe(404);
    expect((await request(port, '/')).status).toBe(404);
    expect((await request(port, '/mcp/../status')).status).toBe(404);
    expect(JSON.parse((await request(port, '/')).text).error.message).toBe('Unbekannte Adresse. Die MCP-Adresse dieses Servers endet auf /mcp.');
    const probe = await request(port, '/.well-known/oauth-protected-resource/mcp');
    expect(probe.status).toBe(404);
    expect(JSON.parse(probe.text).error_description).toBe('Dieser Server bietet keine Anmeldung über OAuth an und verlangt keine. Die MCP-Adresse endet auf /mcp.');

    // Freigegebene Namen – etwa für einen Tunnel – sind erlaubt.
    const open2 = await start(['--http', '--port', '0', '--editor-port', '0', '--allow-host', 'previs.example.org', '--allow-origin', 'chat.example.org']);
    expect((await request(open2.port!, '/mcp', { headers: { host: 'previs.example.org' } })).status).not.toBe(403);
    expect((await request(open2.port!, '/mcp', { headers: { origin: 'https://chat.example.org' } })).status).not.toBe(403);
    expect((await request(open2.port!, '/mcp', { headers: { host: 'anders.example.org' } })).status).toBe(403);
    expect(logs.some((line) => line.startsWith('Warnung: Ohne Zugangsschlüssel'))).toBe(true);

    // Ohne Schlüssel lauscht der Server nicht an anderen Adressen.
    await expect(run(parseArgs(['--http', '--port', '0', '--editor-port', '0', '--bind', '0.0.0.0', '--dir', dir]))).rejects.toThrow(UsageError);
  });

  it('verlangt mit Schlüssel den Schlüssel – im Kopf oder im Pfad', async () => {
    const key = 'geheimer-schluessel-1234';
    const locked = await start(['--http', '--port', '0', '--editor-port', '0', '--key', key]);
    const port = locked.port!;
    const none = await request(port, '/mcp');
    expect(none.status).toBe(401);
    expect(none.headers['www-authenticate']).toContain('Bearer');
    expect(JSON.parse(none.text).error.message).toBe('Zugangsschlüssel fehlt oder ist falsch.');
    expect((await request(port, '/mcp', { headers: { authorization: 'Bearer falscher-schluessel-1234' } })).status).toBe(401);
    expect((await request(port, '/mcp/falscher-schluessel-1234')).status).toBe(401);
    expect((await request(port, `/mcp/${key}x`)).status).toBe(401);
    // Nach der Antwort 401 suchen Clients nach einer OAuth-Anmeldung. Die gibt es nicht – die Antwort nennt den Weg über den Schlüssel.
    for (const probe of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration', '/register', '/authorize', '/token']) {
      const answer = await request(port, probe, { method: probe === '/register' || probe === '/token' ? 'POST' : 'GET', body: probe === '/register' ? { client_name: 'Test', redirect_uris: ['http://localhost/cb'] } : undefined });
      expect(answer.status, probe).toBe(404);
      expect(JSON.parse(answer.text), probe).toEqual({
        error: 'oauth_not_supported',
        error_description: 'Dieser Server bietet keine Anmeldung über OAuth an. Der Zugangsschlüssel wird als „Authorization: Bearer <Schlüssel>“ gesendet oder an die MCP-Adresse angehängt: …/mcp/<Schlüssel>.',
      });
    }
    // Mit Schlüssel dürfen Anfragen von überall kommen (Tunnel, Connector).
    expect((await request(port, `/mcp/${key}`, { headers: { host: 'previs.example.org', origin: 'https://chat.example.org' } })).status).not.toBe(401);
    expect((await request(port, '/mcp', { headers: { authorization: `Bearer ${key}`, host: 'previs.example.org' } })).status).not.toBe(403);

    await connectLink(`127.0.0.1:${locked.backend.editorPort}`);
    const byHeader = await open(port, { headers: { Authorization: `Bearer ${key}` } });
    expect((await invoke(byHeader, 'get_scene')).data.objects.length).toBe(4);
    const byPath = await open(port, { path: `/mcp/${key}`, modern: false });
    expect((await byPath.listTools()).tools.length).toBe(30);
    expect((await invoke(byPath, 'get_status')).data.editor.connected).toBe(true);
    await expect(open(port)).rejects.toThrow();
  });

  it('verlangt vom Editor den vereinbarten Schlüssel', async () => {
    const locked = await start(['--http', '--port', '0', '--editor-port', '0', '--editor-key', 'editor-geheim', '--allow-origin', 'previs.example.org']);
    const port = locked.backend.editorPort;
    const target = `127.0.0.1:${port}`;

    updateMcpSettings({ enabled: true, address: target, key: 'falsch' });
    await until(() => linkStatus() === 'rejected', 'Anmeldung abgelehnt');
    expect(getLinkState().message).toBe('Der Zugangsschlüssel stimmt nicht mit dem des MCP-Servers überein (Startoption --editor-key).');
    // Nach einer Ablehnung wird nicht von selbst weiter versucht.
    await pause(1300);
    expect(linkStatus()).toBe('rejected');
    expect(locked.backend.status().editor_connected).toBe(false);

    updateMcpSettings({ key: 'editor-geheim' });
    await until(() => linkStatus() === 'connected', 'Anmeldung mit Schlüssel');
    expect(locked.backend.status().editor_connected).toBe(true);
    const client = await open(locked.port!);
    expect((await invoke(client, 'get_scene')).data.project.name).toBe('Testprojekt');

    // Anmeldungen mit falschem Protokollstand oder von fremden Seiten werden abgewiesen.
    await expect(fakeEditor(port, { key: 'editor-geheim', protocol: 99 })).rejects.toThrow('Editor und MCP-Server passen nicht zusammen (Protokoll 99 statt 1)');
    await expect(fakeEditor(port, { hello: { t: 'hallo' } })).rejects.toThrow('Unerwartete Anmeldung');
    await expect(fakeEditor(port, { key: 'editor-geheim', origin: 'https://boese.example' })).rejects.toThrow('HTTP 403');
    await expect(fakeEditor(port, { key: 'editor-geheim', path: '/relay', origin: 'http://localhost:5173' })).rejects.toThrow('HTTP 403');
    await expect(fakeEditor(port, { key: 'editor-geheim', path: '/sonstwo' })).rejects.toThrow('HTTP 404');
    expect(linkStatus()).toBe('connected');
    // Freigegebene Herkunft (Editor wird nicht von diesem Rechner geladen) und lokale Seiten sind erlaubt.
    for (const origin of ['https://previs.example.org', 'http://localhost:5173', 'http://127.0.0.1:4173']) {
      const editor = await fakeEditor(port, { key: 'editor-geheim', origin });
      editors.push(editor);
      expect(editor.welcome.protocol).toBe(1);
    }
  }, 20_000);

  it('übergibt an ein zweites Editorfenster und reicht Bilder und Fortschritt durch', async () => {
    const client = await open(server.port!);
    const editor = await fakeEditor(server.backend.editorPort, {
      origin: 'http://localhost:5173',
      answer: (message, self) => {
        if (message.tool === 'render_preview') {
          self.send({ t: 'progress', id: message.id, done: 1, total: 2, message: 'rendere' });
          self.send({ t: 'result', id: message.id, ok: true, data: { frame: 3 }, images: [{ mime: 'image/png', base64: 'iVBORw0KGgo=', label: 'RGB · Frame 3 · Kamera' }] });
        } else {
          self.send({ t: 'result', id: message.id, ok: true, data: { tool: message.tool, args: message.args, client: message.client, attachments: message.attachments } });
        }
      },
    });
    editors.push(editor);
    expect(editor.welcome).toEqual({
      t: 'welcome',
      protocol: 1,
      server: { version: VERSION, transport: 'http', relays: 0 },
      folders: { exports: path.join(dir, 'exporte'), projects: path.join(dir, 'projekte') },
    });
    // Das bisherige Fenster erfährt die Ablösung und versucht es nicht von selbst wieder.
    await until(() => linkStatus() === 'replaced', 'Ablösung gemeldet');
    expect(getLinkState().message).toBe('Ein anderes Editorfenster hat die Verbindung übernommen.');
    await pause(1300);
    expect(linkStatus()).toBe('replaced');
    expect((await hubStatus(server.backend.editorPort)).editor).toMatchObject({ connected: true, project: 'Attrappe', app_version: '9.9.9' });

    const progress: Data[] = [];
    const preview = await invoke(client, 'render_preview', { passes: ['rgb'] }, { onprogress: (value: Data) => progress.push(value) });
    expect(preview.content).toEqual([
      { type: 'text', text: '{"frame":3}' },
      { type: 'text', text: 'RGB · Frame 3 · Kamera' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ]);
    expect(progress).toEqual([{ progress: 1, total: 2, message: 'rendere' }]);
    expect(editor.calls[0]).toMatchObject({ t: 'call', tool: 'render_preview', args: { passes: ['rgb'] }, client: 'previs-test', attachments: 0 });

    // Projektdateien liest der Server und schickt sie dem Auftrag voraus.
    mkdirSync(path.join(dir, 'projekte'), { recursive: true });
    writeFileSync(path.join(dir, 'projekte', 'Szene.previs'), 'PROJEKTDATEN');
    const opened = await invoke(client, 'open_project', { file_name: 'Szene', discard_changes: true });
    expect(opened.data).toMatchObject({ tool: 'open_project', args: { file_name: 'Szene.previs', discard_changes: true }, attachments: 1 });
    expect(editor.frames).toEqual([{ header: { t: 'attachment', id: editor.calls[1].id, index: 0, name: 'Szene.previs' }, text: 'PROJEKTDATEN' }]);
    const outside = await invoke(client, 'open_project', { file_name: '../Szene' });
    expect(outside.failed).toBe(true);
    expect(editor.calls.length).toBe(2);
    rmSync(path.join(dir, 'projekte', 'Szene.previs'));

    // Das erste Fenster holt sich die Verbindung zurück; jetzt erfährt es die Attrappe.
    reconnectLink();
    expect(await editor.closed).toBe(4001);
    expect(editor.messages.at(-1)).toEqual({ t: 'replaced', message: 'Ein anderes Editorfenster hat die Verbindung übernommen.' });
    await until(() => linkStatus() === 'connected', 'Verbindung zurückgeholt');
    expect((await invoke(client, 'get_scene')).data.project.name).toBe('Testprojekt');
  }, 20_000);

  it('wartet auf einen Editor, der gerade neu verbindet', async () => {
    const client = await open(server.port!);
    updateMcpSettings({ enabled: false });
    expect(linkStatus()).toBe('off');
    await until(async () => (await hubStatus(server.backend.editorPort)).editor.connected === false, 'Editor getrennt');
    const offline = (await invoke(client, 'get_status')).data;
    expect(offline.editor).toEqual({ connected: false, hint: serverProtocol.NO_EDITOR_MESSAGE });
    expect(offline.server.transport).toBe('http');

    const started = Date.now();
    setTimeout(() => updateMcpSettings({ enabled: true }), 250);
    const scene = await invoke(client, 'get_scene');
    expect(scene.failed).toBe(false);
    expect(scene.data.project.name).toBe('Testprojekt');
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
  });

  it('reicht Aufrufe eines zweiten Serverprozesses durch (stdio)', async () => {
    const client = new Client({ name: 'claude-desktop-test', version: '1.0.0' });
    clients.push(client);
    const script = path.resolve('mcp/previs-mcp.mjs');
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [script, '--editor-port', String(server.backend.editorPort), '--dir', dir], stderr: 'ignore' }));
    expect(client.getServerVersion()).toMatchObject({ name: 'previs-studio-mcp', version: VERSION });
    expect((await client.listTools()).tools.length).toBe(30);

    const status = await invoke(client, 'get_status');
    // Den Editor-Port hält der erste Prozess; der zweite reicht durch.
    expect(status.data.server).toMatchObject({ transport: 'http', other_server_processes: 1, editor_port: server.backend.editorPort });
    expect(status.data.editor.connected).toBe(true);
    const added = await invoke(client, 'add_objects', { objects: [{ kind: 'sofa', name: 'Sofa', floor_position: [0, 0, -2] }] });
    expect(added.failed).toBe(false);
    expect(node<PropNode>('Sofa').transform.position).toEqual([0, 0, -2]);
    expect(getLinkState().activity[0]).toMatchObject({ tool: 'add_objects', client: 'claude-desktop-test', state: 'ok' });
    const missing = await invoke(client, 'delete_objects', { ids: ['Sessel'] });
    expect(missing.failed).toBe(true);
    expect(missing.text).toContain('Es gibt kein Objekt „Sessel“');

    await client.close();
    await until(async () => (await hubStatus(server.backend.editorPort)).relays === 0, 'zweiter Prozess beendet');
  }, 30_000);

  it('übernimmt den Editor-Port, wenn der erste Serverprozess endet', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'previs-mcp-uebernahme-'));
    try {
      const first = await start(['--http', '--port', '0', '--editor-port', '0'], folder);
      const port = first.backend.editorPort;
      const second = await start(['--http', '--port', '0', '--editor-port', String(port)], folder);
      expect(first.backend.status().role).toBe('hub');
      expect(second.backend.status()).toMatchObject({ role: 'relay', editor_port: port, editor_connected: null });
      await connectLink(`127.0.0.1:${port}`);
      expect(getLinkState().server?.relays).toBe(1);

      const client = await open(second.port!);
      expect((await invoke(client, 'get_status')).data.server).toMatchObject({ other_server_processes: 1, export_folder: path.join(folder, 'exporte') });
      await invoke(client, 'add_objects', { objects: [{ kind: 'box', name: 'Vorher' }] });
      expect(node('Vorher').type).toBe('primitive');

      await first.close();
      await until(() => second.backend.status().role === 'hub', 'Übernahme des Editor-Ports');
      // Der Editor verbindet sich von selbst mit dem neuen Inhaber des Ports.
      await until(() => linkStatus() === 'connected' && second.backend.status().editor_connected === true, 'Editor neu verbunden');
      const after = await invoke(client, 'add_objects', { objects: [{ kind: 'box', name: 'Nachher' }] });
      expect(after.failed).toBe(false);
      expect(node('Nachher').type).toBe('primitive');
      expect((await invoke(client, 'get_status')).data.server.other_server_processes).toBe(0);
      expect(logs.some((line) => line.includes('Übernahme'))).toBe(true);
    } finally {
      for (const other of servers.splice(0)) await other.close();
      rmSync(folder, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('Vermittlungsstelle des Servers', () => {
  let dir = '';
  let hub: Hub;
  const editors: FakeEditor[] = [];

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'previs-mcp-hub-'));
    hub = new Hub({ port: 0, files: new FileStore({ dir }), version: '1.2.3', transport: 'test', reconnectGraceMs: 60, exportPollMs: 25 });
    await hub.listen();
  });

  afterEach(async () => {
    for (const editor of editors.splice(0)) editor.socket.terminate();
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('sagt deutlich, wenn kein Editor verbunden ist', async () => {
    expect(await hub.callTool('get_scene')).toEqual({ ok: false, error: serverProtocol.NO_EDITOR_MESSAGE });
    const status = await hub.callTool('get_status');
    expect(status.ok).toBe(true);
    expect((status.data as Data).editor).toEqual({ connected: false, hint: serverProtocol.NO_EDITOR_MESSAGE });
    expect(await hub.callTool('zaubern')).toEqual({ ok: false, error: 'Unbekanntes Werkzeug „zaubern“.' });
    // Gespeicherte Projekte nennt der Server auch ohne Editor.
    mkdirSync(path.join(dir, 'projekte'), { recursive: true });
    writeFileSync(path.join(dir, 'projekte', 'Alt.previs'), 'x');
    expect(((await hub.callTool('get_status')).data as Data).server.project_files.map((entry: Data) => entry.file_name)).toEqual(['Alt.previs']);
    expect(hub.status()).toMatchObject({ app: 'previs-studio-mcp', version: '1.2.3', transport: 'test', editor: { connected: false }, relays: 0 });
  });

  it('meldet einen Editor, der mitten im Auftrag verschwindet, und bricht ab, wenn der Client abbricht', async () => {
    const editor = await fakeEditor(hub.port, { answer: () => undefined });
    editors.push(editor);
    const pending = hub.callTool('get_scene');
    await until(() => editor.calls.length === 1, 'Auftrag beim Editor');
    editor.socket.terminate();
    expect(await pending).toEqual({ ok: false, error: 'Die Verbindung zum Editor wurde unterbrochen. Bitte gleich noch einmal versuchen.' });

    const second = await fakeEditor(hub.port, { answer: () => undefined });
    editors.push(second);
    const abort = new AbortController();
    const cancelled = hub.callTool('get_scene', {}, { signal: abort.signal });
    await until(() => second.calls.length === 1, 'Auftrag beim Editor');
    abort.abort();
    expect(await cancelled).toEqual({ ok: false, error: 'Der Aufruf wurde vom Client abgebrochen.' });
    await until(() => second.messages.some((message) => message.t === 'cancel' && message.id === second.calls[0].id), 'Abbruch beim Editor');
    // Eine verspätete Antwort stört nicht.
    second.send({ t: 'result', id: second.calls[0].id, ok: true, data: {} });
    second.send({ t: 'result', id: 'unbekannt', ok: true, data: {} });
    expect(hub.editorConnected).toBe(true);
  });

  it('wartet für run_export auf das Ende und meldet den Fortschritt', async () => {
    let polls = 0;
    const editor = await fakeEditor(hub.port, {
      answer: (message, self) => {
        if (message.tool === 'run_export') {
          self.send({ t: 'result', id: message.id, ok: true, data: { status: 'running', target: 'folder', progress: { frames_done: 0, frames_total: 4 }, plan: { frames: 4 } } });
        } else if (message.tool === 'get_export_status') {
          polls++;
          const data = polls < 3 ? { status: 'running', progress: { frames_done: polls + 1, frames_total: 4 } } : { status: 'done', result: { path: '/ordner/exporte/film', files: 14 } };
          self.send({ t: 'result', id: message.id, ok: true, data });
        }
      },
    });
    editors.push(editor);
    const progress: Data[] = [];
    const answer = await hub.callTool('run_export', { passes: ['rgb'], wait_seconds: 30 }, { onProgress: (value: Data) => progress.push(value), client: 'Test' });
    expect(answer).toEqual({ ok: true, data: { status: 'done', result: { path: '/ordner/exporte/film', files: 14 }, plan: { frames: 4 } }, images: undefined });
    expect(progress).toEqual([
      { done: 0, total: 4, message: 'Export läuft' },
      { done: 2, total: 4, message: 'Export läuft' },
      { done: 3, total: 4, message: 'Export läuft' },
    ]);
    // Das Warten übernimmt der Server: Der Editor sieht wait_seconds nicht.
    expect(editor.calls.map((message) => [message.tool, message.args])).toEqual([
      ['run_export', { passes: ['rgb'] }],
      ['get_export_status', {}],
      ['get_export_status', {}],
      ['get_export_status', {}],
    ]);

    // Ohne Wartezeit kommt sofort der Zwischenstand – der Export läuft weiter.
    polls = 0;
    const immediate = await hub.callTool('run_export', { wait_seconds: 0 });
    expect((immediate.data as Data).status).toBe('running');
    expect(editor.calls.length).toBe(5);
    // get_export_status wartet nur auf Wunsch.
    expect(((await hub.callTool('get_export_status')).data as Data).status).toBe('running');
    expect(((await hub.callTool('get_export_status', { wait_seconds: 20 })).data as Data).status).toBe('done');
    // Ein Abbruch des Wartens liefert den letzten Stand.
    polls = -1000;
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 120);
    const waiting = await hub.callTool('get_export_status', { wait_seconds: 30 }, { signal: abort.signal });
    expect(waiting.ok).toBe(true);
    expect((waiting.data as Data).status).toBe('running');
  });

  it('nimmt weitere Serverprozesse nur mit passendem Protokoll an', async () => {
    const editor = await fakeEditor(hub.port);
    editors.push(editor);
    const relay = (hello: unknown): Promise<{ messages: Data[]; socket: ServerSocket }> =>
      new Promise((resolve, reject) => {
        const socket = new ServerSocket(`ws://127.0.0.1:${hub.port}/relay`);
        const messages: Data[] = [];
        socket.on('error', reject);
        socket.on('open', () => socket.send(JSON.stringify(hello)));
        socket.on('message', (data) => {
          messages.push(JSON.parse(data.toString()));
          if (messages.length === 1) resolve({ messages, socket });
        });
      });
    const wrong = await relay({ t: 'hello', app: 'previs-studio-mcp', protocol: 99 });
    expect(wrong.messages[0].t).toBe('rejected');
    expect(wrong.messages[0].message).toContain('verwendet ein anderes Protokoll');

    const right = await relay({ t: 'hello', app: 'previs-studio-mcp', protocol: 1 });
    expect(right.messages[0]).toEqual({ t: 'welcome', protocol: 1, version: '1.2.3' });
    expect(hub.status().relays).toBe(1);
    right.socket.send(JSON.stringify({ t: 'call', id: 'r1', tool: 'get_scene', args: { include: ['render'] }, client: 'Zweiter' }));
    await until(() => right.messages.length === 2, 'Antwort an den zweiten Prozess');
    expect(right.messages[1]).toEqual({ t: 'result', id: 'r1', result: { ok: true, data: { tool: 'get_scene', args: { include: ['render'] }, client: 'Zweiter', attachments: 0 } } });
    right.socket.close();
    await until(() => hub.status().relays === 0, 'zweiter Prozess abgemeldet');
  });

  it('schreibt Dateien des Editors und räumt auf, wenn er verschwindet', async () => {
    const editor = await fakeEditor(hub.port);
    editors.push(editor);
    const reply = async (type: string, count = 1): Promise<Data> => {
      await until(() => editor.messages.filter((message) => message.t === type).length >= count, `Antwort ${type}`);
      return editor.messages.filter((message) => message.t === type)[count - 1];
    };
    const frame = (job: string, seq: number, filePath: string, text: string): void => {
      editor.socket.send(serverProtocol.encodeFrame({ t: 'file', job, seq, path: filePath }, Buffer.from(text)));
    };

    editor.send({ t: 'job-open', job: 'j1', kind: 'export', name: 'Film', overwrite: false });
    expect(await reply('job-opened')).toEqual({ t: 'job-opened', job: 'j1', ok: true });
    frame('j1', 1, 'rgb/frame_000000.png', 'eins');
    frame('j1', 2, '../hinaus.png', 'x');
    frame('j9', 1, 'a.png', 'x');
    expect(await reply('file-ack', 1)).toEqual({ t: 'file-ack', job: 'j1', seq: 1, ok: true });
    expect(await reply('file-ack', 2)).toMatchObject({ job: 'j1', seq: 2, ok: false, error: 'Ungültiger Dateipfad „../hinaus.png“.' });
    expect(await reply('file-ack', 3)).toMatchObject({ job: 'j9', ok: false, error: 'Unbekannter Schreibauftrag.' });
    editor.send({ t: 'job-close', job: 'j1', commit: true });
    expect(await reply('job-closed')).toEqual({ t: 'job-closed', job: 'j1', ok: true, path: path.join(dir, 'exporte', 'Film'), name: 'Film', files: 1, bytes: 4 });
    expect(readFileSync(path.join(dir, 'exporte', 'Film', 'rgb', 'frame_000000.png'), 'utf8')).toBe('eins');
    expect(existsSync(path.join(dir, 'exporte', 'hinaus.png'))).toBe(false);

    // Abbruch durch den Editor.
    editor.send({ t: 'job-open', job: 'j2', kind: 'export', name: 'Verworfen' });
    await reply('job-opened', 2);
    frame('j2', 1, 'a.png', 'x');
    await reply('file-ack', 4);
    editor.send({ t: 'job-close', job: 'j2', commit: false });
    expect(await reply('job-closed', 2)).toEqual({ t: 'job-closed', job: 'j2', ok: true, aborted: true });
    // Unbrauchbare Namen und doppelte Kennungen.
    editor.send({ t: 'job-open', job: 'j3', kind: 'export', name: '..' });
    expect(await reply('job-opened', 3)).toEqual({ t: 'job-opened', job: 'j3', ok: false, error: 'Der Ordnername ist nicht verwendbar.' });

    // Ein angefangener Export verschwindet mit dem Editor.
    editor.send({ t: 'job-open', job: 'j4', kind: 'export', name: 'Halb' });
    await reply('job-opened', 4);
    frame('j4', 1, 'a.png', 'x');
    await reply('file-ack', 5);
    expect(readdirSync(path.join(dir, 'exporte')).some((name) => name.startsWith('.Halb'))).toBe(true);
    editor.socket.terminate();
    await until(() => readdirSync(path.join(dir, 'exporte')).join() === 'Film', 'angefangener Ordner entfernt');
  });
});
