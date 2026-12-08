import { produce } from 'immer';
import type { CameraNode, ExportSettings, ProjectDoc, Vec3 } from '../core/types';
import { evaluateDocument } from '../core/animation/tracks';
import { makeCamera } from '../core/defaults';
import { insertNode } from '../core/document';
import { lookAtQuat } from '../core/math';
import { frameToTime, lastFrame } from '../core/timeline';
import { ExportCancelled } from '../export/exporter';
import { PASS_ORDER, outputPath, selectPasses } from '../export/plan';
import { measureSceneBounds, renderImages } from '../state/exportFlow';
import { currentFrame, useStore } from '../state/store';
import { Reader, ToolError, round, roundVec3, type Json } from './args';
import { brief, describeKind, resolveNode, type Bounds } from './scene';
import { answer, toolError, type ToolAnswer, type ToolContext, type ToolImage } from './types';

/**
 * Kontrollbilder für die KI-Anbindung: derselbe Exporter wie beim Export, verkleinert und direkt
 * in die Antwort. Neben den Kameras der Szene gibt es Ansichten auf die ganze Szene (Übersicht,
 * von oben, von vorn …). Sie entstehen mit einer Hilfskamera in einer Kopie des Dokuments – das
 * Projekt bleibt unverändert.
 */

export const PREVIEW_VIEWS = ['camera', 'overview', 'top', 'front', 'back', 'left', 'right'] as const;
type PreviewView = (typeof PREVIEW_VIEWS)[number];

const POSITION_RANGE = { min: -100000, max: 100000 };
/** Ausdehnung, die für eine leere Szene angenommen wird. */
const EMPTY_SCENE: Bounds = { min: [-1, 0, -1], max: [1, 1.8, 1] };
/** Rand um die Szene in den Ansichten auf die ganze Szene. */
const MARGIN = 1.12;
const OVERVIEW_FOV = 35;
/** Höchstens so viele Bilder je Antwort (Maskenebenen können viele sein). */
const MAX_IMAGES = 8;
/** Obergrenze für die Bilddaten einer Antwort (Base64-Zeichen) – Nachrichten an die Clients sind begrenzt. */
const MAX_IMAGE_CHARS = 6_500_000;

const VIEW_LABELS: Record<PreviewView | 'custom', string> = {
  camera: 'Kamera',
  overview: 'Übersicht',
  top: 'von oben',
  front: 'von vorn',
  back: 'von hinten',
  left: 'von links',
  right: 'von rechts',
  custom: 'eigener Blick',
};

interface Framing {
  /** Abstand der Kamera vom Mittelpunkt der Szene. */
  distance: number;
  /** Halbe Ausdehnung der Szene entlang der Blickachse (großzügig: Radius der Hüllkugel). */
  radius: number;
}

/** Richtet die Hilfskamera auf die ganze Szene ein. */
function frameScene(camera: CameraNode, view: Exclude<PreviewView, 'camera'>, bounds: Bounds, aspect: number): Framing {
  const center: Vec3 = [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, (bounds.min[2] + bounds.max[2]) / 2];
  const size: Vec3 = [Math.max(0.01, bounds.max[0] - bounds.min[0]), Math.max(0.01, bounds.max[1] - bounds.min[1]), Math.max(0.01, bounds.max[2] - bounds.min[2])];
  const radius = Math.hypot(size[0], size[1], size[2]) / 2;
  let direction: Vec3;
  let distance: number;
  if (view === 'overview') {
    const length = Math.hypot(1, 0.75, 1.3);
    direction = [1 / length, 0.75 / length, 1.3 / length];
    const vertical = (OVERVIEW_FOV * Math.PI) / 180;
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
    distance = (radius / Math.sin(Math.min(vertical, horizontal) / 2)) * 1.05;
    camera.projection = 'perspective';
    camera.fov = OVERVIEW_FOV;
  } else {
    // Orthografisch: Bildbreite und -höhe ergeben sich aus den beiden Achsen quer zum Blick.
    let across: number;
    let up: number;
    if (view === 'top') {
      direction = [0, 1, 0];
      across = size[0];
      up = size[2];
    } else if (view === 'front' || view === 'back') {
      direction = [0, 0, view === 'front' ? 1 : -1];
      across = size[0];
      up = size[1];
    } else {
      direction = [view === 'left' ? 1 : -1, 0, 0];
      across = size[2];
      up = size[1];
    }
    distance = radius + 5;
    camera.projection = 'orthographic';
    camera.orthoHeight = Math.max(up, across / aspect) * MARGIN;
  }
  const position: Vec3 = [center[0] + direction[0] * distance, center[1] + direction[1] * distance, center[2] + direction[2] * distance];
  camera.transform.position = position;
  camera.useTarget = true;
  camera.target = center;
  camera.roll = 0;
  camera.transform.rotation = lookAtQuat(position, center);
  camera.near = Math.max(0.02, Math.min(0.5, (distance - radius) * 0.5));
  camera.far = distance + radius + 50;
  return { distance, radius };
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

export async function renderPreviewTool(r: Reader, ctx: ToolContext): Promise<ToolAnswer> {
  r.only(['passes', 'frame', 'camera_id', 'view', 'custom_view', 'max_side']);
  const state = useStore.getState();
  const doc = state.doc;
  const passes = r.enums('passes', PASS_ORDER, { min: 1, max: 4 }) ?? ['rgb'];
  const now = currentFrame(state);
  const frame = r.number('frame', { min: 0, integer: true }) ?? now;
  const last = lastFrame(doc.timeline);
  if (frame > last) throw new ToolError(`„frame“: Frame ${frame} liegt hinter dem Ende der Timeline (letzter Frame: ${last}).`);
  const custom = r.object('custom_view');
  const viewArg = r.enum('view', PREVIEW_VIEWS);
  if (custom && viewArg !== undefined) throw new ToolError('„view“ und „custom_view“ schließen einander aus – bitte nur eines angeben.');
  const view: PreviewView | 'custom' = custom ? 'custom' : (viewArg ?? 'camera');
  const cameraRef = r.string('camera_id');
  if (cameraRef !== undefined && view !== 'camera') throw new ToolError('„camera_id“ gilt nur für view = camera.');
  const maxSide = r.number('max_side', { min: 128, max: 1536, integer: true }) ?? 768;

  // Offene (nicht als Keyframe gesicherte) Änderungen gehören zum aktuellen Frame.
  const pending = frame === now ? state.pending : null;
  const time = frameToTime(frame, doc.timeline.fps);
  const aspect = doc.output.width / Math.max(1, doc.output.height);
  const info: Json = { frame, view };
  const notes: string[] = [];

  let renderDoc: ProjectDoc = doc;
  let cameraId: string;
  let depthRange: { near: number; far: number } | null = null;
  if (view === 'camera') {
    let node = cameraRef !== undefined ? resolveNode(doc, cameraRef, 'camera_id') : doc.activeCameraId ? doc.nodes[doc.activeCameraId] : undefined;
    if (!node) {
      throw new ToolError('Es gibt keine Ausgabekamera. Eine Kamera legt add_objects (kind: camera) an; ohne Kamera zeigt view = overview die ganze Szene.');
    }
    if (node.type !== 'camera') throw new ToolError(`„camera_id“: ${describeKind(node)}, keine Kamera.`);
    node = doc.nodes[node.id];
    cameraId = node.id;
    info.camera = brief(node);
  } else {
    const camera = makeCamera('KI-Ansicht');
    if (view === 'custom') {
      if (!custom) throw new ToolError('„custom_view“ fehlt.');
      custom.only(['position', 'target', 'fov_deg']);
      const position = custom.requireVec3('position', POSITION_RANGE);
      const target = custom.requireVec3('target', POSITION_RANGE);
      const distance = Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]);
      if (distance < 1e-4) throw new ToolError(`„${custom.label('target')}“ darf nicht mit „${custom.label('position')}“ zusammenfallen – sonst hat der Blick keine Richtung.`);
      camera.fov = custom.number('fov_deg', { min: 1, max: 150 }) ?? 40;
      camera.transform.position = position;
      camera.target = target;
      camera.transform.rotation = lookAtQuat(position, target);
      camera.far = Math.max(camera.far, distance * 4 + 100);
      info.position = roundVec3(position);
      info.target = roundVec3(target);
      info.fov_deg = round(camera.fov, 2);
    } else {
      let bounds: Bounds | null;
      try {
        bounds = await measureSceneBounds(evaluateDocument(doc, time, pending), time);
      } catch (e) {
        throw toolError(e);
      }
      if (!bounds) notes.push('Die Szene enthält nichts Sichtbares; die Ansicht zeigt den leeren Bereich um den Ursprung.');
      const framing = frameScene(camera, view, bounds ?? EMPTY_SCENE, aspect);
      depthRange = { near: Math.max(0.01, framing.distance - framing.radius), far: framing.distance + framing.radius };
      info.position = roundVec3(camera.transform.position);
      info.target = roundVec3(camera.target);
      if (camera.projection === 'orthographic') info.ortho_height = round(camera.orthoHeight);
      else info.fov_deg = camera.fov;
    }
    renderDoc = produce(doc, (draft) => {
      insertNode(draft as ProjectDoc, camera, null);
    });
    cameraId = camera.id;
  }

  const base = doc.exportSettings;
  const settings: ExportSettings = {
    ...base,
    passes: selectPasses(...passes),
    range: { ...base.range, mode: 'current' },
    multiCamera: false,
    cameraId,
    cameraIds: [],
    video: { ...base.video, enabled: false },
    pose: { ...base.pose, writeJson: false },
    target: 'folder',
  };
  if (depthRange && passes.includes('depth')) {
    // Die Tiefengrenzen des Projekts gelten für die Ausgabekamera; für den Kontrollblick werden sie an die Szene angepasst.
    settings.depth = { ...base.depth, near: depthRange.near, far: depthRange.far };
    notes.push(`Depth: Für diese Kontrollansicht reichen die Tiefengrenzen von ${round(depthRange.near, 2)} bis ${round(depthRange.far, 2)} m – unabhängig von den Exporteinstellungen.`);
  }

  let rendered: Awaited<ReturnType<typeof renderImages>>;
  try {
    rendered = await renderImages({ doc: renderDoc, settings, frame, maxSide, pending, signal: ctx.signal });
  } catch (e) {
    if (e instanceof ExportCancelled) throw new ToolError('Das Rendern der Vorschau wurde abgebrochen.');
    throw toolError(e);
  }

  const images: ToolImage[] = [];
  const shown: Json[] = [];
  let chars = 0;
  let skipped = 0;
  for (const output of rendered.plan.outputs) {
    const data = rendered.files.get(outputPath(output.folder, frame));
    if (!data) continue;
    if (images.length >= MAX_IMAGES) {
      skipped++;
      continue;
    }
    const base64 = toBase64(data);
    if (images.length > 0 && chars + base64.length > MAX_IMAGE_CHARS) {
      skipped++;
      continue;
    }
    chars += base64.length;
    images.push({ mime: 'image/png', base64, label: `${output.label} · Frame ${frame} · ${VIEW_LABELS[view]}` });
    shown.push({ pass: output.pass, label: output.label });
  }
  if (images.length === 0) throw new ToolError('Das Rendern hat kein Bild geliefert.');
  if (skipped > 0) notes.push(`${skipped} weitere Bilder passen nicht in diese Antwort. Mit weniger Durchläufen (passes) oder kleinerem max_side erneut aufrufen.`);
  notes.push(...rendered.plan.warnings);

  info.width = rendered.size.width;
  info.height = rendered.size.height;
  info.images = shown;
  if (notes.length > 0) info.notes = notes;
  return answer(info, images);
}
