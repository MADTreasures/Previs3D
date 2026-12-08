import {
  APP_VERSION,
  PROJECT_FORMAT,
  SCHEMA_VERSION,
  type AssetNode,
  type AssetRecord,
  type CameraNode,
  type EnvironmentSettings,
  type ExportSettings,
  type FigureNode,
  type GroupNode,
  type LightKind,
  type LightNode,
  type MaterialSpec,
  type OutputSettings,
  type PrimitiveNode,
  type PrimitiveShape,
  type ProjectDoc,
  type PropKind,
  type PropNode,
  type RenderSettings,
  type TimelineSettings,
} from './types';
import { ID_PREFIX, newId } from './ids';
import { focalLengthToFov, identityTransform, lookAtQuat, quatFromEulerDeg } from './math';
import { PRIMITIVES, PROPS, defaultParams } from './shapes';
import { DEFAULT_PROPORTIONS } from './figure/rig';
import { resolvePreset, DEFAULT_POSE_ID } from './figure/presets';
import { makePlayback } from './animation/clips';

export const DEFAULT_MATERIAL: MaterialSpec = {
  color: '#c8ccd2',
  roughness: 0.72,
  metalness: 0,
  opacity: 1,
  emissive: '#000000',
  emissiveIntensity: 0,
};

export const FIGURE_MATERIAL: MaterialSpec = {
  color: '#d6d9de',
  roughness: 0.62,
  metalness: 0,
  opacity: 1,
  emissive: '#000000',
  emissiveIntensity: 0,
};

export const FIGURE_JOINT_COLOR = '#8f96a3';

export function defaultEnvironment(): EnvironmentSettings {
  return {
    background: { mode: 'gradient', color: '#2a2d34', colorTop: '#3a3f4a', colorBottom: '#1b1d22' },
    envIntensity: 0.26,
    ambientIntensity: 0.1,
    ambientSky: '#dfe8ff',
    ambientGround: '#3a3632',
    ground: { mode: 'solid', color: '#70757f', roughness: 0.9, size: 60 },
  };
}

export function defaultRender(): RenderSettings {
  return {
    quality: 'standard',
    displayMode: 'original',
    clayColor: '#c9c5bf',
    toneMapping: 'neutral',
    exposure: 1,
    shadows: true,
    contactShadows: true,
  };
}

export function defaultOutput(): OutputSettings {
  return { aspect: '16:9', width: 1280, height: 720 };
}

export function defaultTimeline(): TimelineSettings {
  return { duration: 5, fps: 24, loop: true };
}

export function defaultExportSettings(): ExportSettings {
  return {
    passes: { rgb: true, depth: true, pose: true, mask: false, normal: false, objectId: false, contour: false, lineart: false, canny: false },
    range: { mode: 'all', startFrame: 0, endFrame: 119 },
    rgb: { transparentBackground: false },
    depth: { near: 0.5, far: 12, invert: false, curve: 'linear', bitDepth: 8, includeGround: true },
    pose: { lineScale: 1, occlusion: 'face', includeMappedAssets: true, writeJson: true, hands: true, face: true, pupils: true },
    mask: { layers: [], antialias: false },
    lines: { width: 1.5, invert: false, innerContours: true, creaseAngle: 30 },
    canny: { low: 100, high: 200 },
    video: { enabled: false, format: 'auto', passes: ['rgb'], quality: 'medium', only: false },
    target: 'zip',
    cameraId: null,
    multiCamera: false,
    cameraIds: [],
  };
}

export function createEmptyProject(name = 'Unbenanntes Projekt'): ProjectDoc {
  const now = new Date().toISOString();
  return {
    format: PROJECT_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    meta: { id: newId(ID_PREFIX.project), name, createdAt: now, modifiedAt: now, appVersion: APP_VERSION },
    nodes: {},
    rootIds: [],
    assets: {},
    activeCameraId: null,
    timeline: defaultTimeline(),
    tracks: {},
    environment: defaultEnvironment(),
    render: defaultRender(),
    output: defaultOutput(),
    exportSettings: defaultExportSettings(),
    poseLibrary: [],
    editor: { view: null, savedViews: [] },
  };
}

// ---------------------------------------------------------------------------
// Knoten
// ---------------------------------------------------------------------------

const base = <T extends string>(type: T, prefix: string, name: string) => ({
  id: newId(prefix),
  name,
  type,
  parentId: null as string | null,
  children: [] as string[],
  transform: identityTransform(),
  visible: true,
  locked: false,
});

export function makeGroup(name = 'Gruppe'): GroupNode {
  return { ...base('group', ID_PREFIX.group, name) };
}

export function makePrimitive(shape: PrimitiveShape, name?: string): PrimitiveNode {
  const def = PRIMITIVES[shape];
  const params = defaultParams(def);
  const node: PrimitiveNode = {
    ...base('primitive', ID_PREFIX.primitive, name ?? def.label.split(' / ')[0]),
    shape,
    params,
    material: { ...DEFAULT_MATERIAL },
    castShadow: true,
    receiveShadow: true,
  };
  node.transform.position = [0, def.restY(params), 0];
  return node;
}

export function makeProp(kind: PropKind, name?: string): PropNode {
  const def = PROPS[kind];
  const params = defaultParams(def);
  const node: PropNode = {
    ...base('prop', ID_PREFIX.prop, name ?? def.label),
    kind,
    params,
    material: { ...DEFAULT_MATERIAL },
    castShadow: true,
    receiveShadow: true,
  };
  node.transform.position = [0, def.restY(params), 0];
  return node;
}

export function makeFigure(name = 'Figur', poseId: string = DEFAULT_POSE_ID): FigureNode {
  const proportions = { ...DEFAULT_PROPORTIONS };
  return {
    ...base('figure', ID_PREFIX.figure, name),
    rig: 'mannequin',
    proportions,
    pose: resolvePreset(poseId, proportions),
    material: { ...FIGURE_MATERIAL },
    jointColor: FIGURE_JOINT_COLOR,
  };
}

export function makeAssetInstance(asset: AssetRecord, name?: string): AssetNode {
  return {
    ...base('asset', ID_PREFIX.asset, name ?? asset.name),
    assetId: asset.id,
    playback: makePlayback({ clip: asset.clips[0]?.name ?? null }),
    clipLayers: [],
    bonePose: {},
    castShadow: true,
    receiveShadow: true,
  };
}

const LIGHT_DEFAULTS: Record<LightKind, { name: string; intensity: number }> = {
  directional: { name: 'Richtungslicht', intensity: 2.2 },
  spot: { name: 'Spotlicht', intensity: 160 },
  point: { name: 'Punktlicht', intensity: 60 },
};

export function makeLight(kind: LightKind, name?: string): LightNode {
  const d = LIGHT_DEFAULTS[kind];
  const node: LightNode = {
    ...base('light', ID_PREFIX.light, name ?? d.name),
    kind,
    color: '#ffffff',
    intensity: d.intensity,
    castShadow: kind !== 'point',
    shadowSoftness: 3,
    distance: 0,
    angle: 50,
    penumbra: 0.6,
  };
  node.transform.position = [3, 4.5, 3];
  node.transform.rotation = lookAtQuat([3, 4.5, 3], [0, 0.8, 0]);
  return node;
}

export function makeCamera(name = 'Kamera'): CameraNode {
  const position: [number, number, number] = [0, 1.45, 5.2];
  const target: [number, number, number] = [0, 1.0, 0];
  const node: CameraNode = {
    ...base('camera', ID_PREFIX.camera, name),
    projection: 'perspective',
    fov: focalLengthToFov(35),
    orthoHeight: 3,
    near: 0.05,
    far: 500,
    useTarget: true,
    target,
    roll: 0,
  };
  node.transform.position = position;
  node.transform.rotation = lookAtQuat(position, target);
  return node;
}

export const LIGHT_KIND_LABELS: Record<LightKind, string> = {
  directional: 'Richtungslicht',
  spot: 'Spotlicht',
  point: 'Punktlicht',
};

export const NODE_TYPE_LABELS = {
  group: 'Gruppe',
  primitive: 'Form',
  prop: 'Requisite',
  figure: 'Figur',
  asset: 'Asset',
  light: 'Licht',
  camera: 'Kamera',
} as const;

export { quatFromEulerDeg };
