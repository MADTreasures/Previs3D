import { APP_VERSION, type ExportSettings, type ProjectDoc } from '../core/types';
import type { ExportPlan, PassId } from '../export/plan';

/**
 * Manifest eines Referenzstands für das Custom-Node-Paket „Previs Bridge“. Es beschreibt,
 * was die Übertragung enthält: Frames in ihrer Reihenfolge, Bildrate, Bildgröße und je Kamera
 * die Ordner der Durchläufe. Der Bridge-Server prüft damit die Vollständigkeit, die Node
 * findet darüber ihre Bilder. Gegenstück: `normalize_manifest` in
 * comfyui/previs_bridge/bridge/store.py.
 */

export const BRIDGE_MANIFEST_FORMAT = 'previs-bridge-set';
export const BRIDGE_MANIFEST_VERSION = 1;

export interface BridgeManifestPass {
  /** Kennung des Durchlaufs wie im Editor (rgb, depth, pose, mask, normal, objectId, contour, lineart, canny). */
  id: PassId;
  /** Ordner der Bilder innerhalb der Kamera, z. B. „depth“ oder „mask_figuren“. */
  folder: string;
  /** Nur bei Masken: Name der Ebene. */
  layer?: string;
  /** Nur bei Depth: 8 oder 16 Bit. */
  bitDepth?: 8 | 16;
  /** Nur bei RGB: Die Bilder tragen einen Alphakanal (transparenter Hintergrund). */
  alpha?: boolean;
}

export interface BridgeManifestView {
  camera: { id: string; name: string };
  /** Ordner der Kamera; leer, wenn die Durchläufe direkt im Stand liegen (eine Kamera). */
  folder: string;
  passes: BridgeManifestPass[];
}

export interface BridgeManifest {
  format: typeof BRIDGE_MANIFEST_FORMAT;
  version: typeof BRIDGE_MANIFEST_VERSION;
  project: string;
  editor: string;
  fps: number;
  width: number;
  height: number;
  /** Timeline-Frames in der Reihenfolge der Bildfolge (aufsteigend). */
  frames: number[];
  views: BridgeManifestView[];
}

/** Durchläufe eines Exportplans in der Schreibweise des Manifests. */
export function manifestPasses(plan: Pick<ExportPlan, 'outputs'>, settings: Pick<ExportSettings, 'depth' | 'rgb'>): BridgeManifestPass[] {
  return plan.outputs.map((output) => {
    const entry: BridgeManifestPass = { id: output.pass, folder: output.folder };
    if (output.pass === 'mask') entry.layer = output.layer?.name ?? output.folder;
    if (output.pass === 'depth') entry.bitDepth = settings.depth.bitDepth === 16 ? 16 : 8;
    if (output.pass === 'rgb') entry.alpha = settings.rgb.transparentBackground;
    return entry;
  });
}

export function buildBridgeManifest(doc: ProjectDoc, plan: ExportPlan, settings: ExportSettings): BridgeManifest {
  return {
    format: BRIDGE_MANIFEST_FORMAT,
    version: BRIDGE_MANIFEST_VERSION,
    project: doc.meta.name,
    editor: `Previs Studio ${APP_VERSION}`,
    fps: plan.fps,
    width: plan.width,
    height: plan.height,
    frames: [...plan.frames],
    // Je Kamera des Exports eine Ansicht. Bei mehreren liegt jede in ihrem eigenen Ordner; die
    // Node wählt sie über ihr Feld „kamera“ (Name, Ordner oder laufende Nummer).
    views: plan.cameras.map((camera) => ({
      camera: { id: camera.id, name: camera.name },
      folder: camera.folder,
      passes: manifestPasses(plan, settings),
    })),
  };
}
