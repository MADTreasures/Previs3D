import {
  Color,
  DoubleSide,
  FrontSide,
  LinearSRGBColorSpace,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshNormalMaterial,
  MeshStandardMaterial,
  Object3D,
  ShaderMaterial,
  type Side,
} from 'three';
import type { MaterialSpec } from '../core/types';

// ---------------------------------------------------------------------------
// Standardmaterial aus der Projektbeschreibung
// ---------------------------------------------------------------------------

export function applyMaterialSpec(material: MeshStandardMaterial, spec: MaterialSpec): void {
  material.color.set(spec.color);
  material.roughness = spec.roughness;
  material.metalness = spec.metalness;
  material.emissive.set(spec.emissive);
  material.emissiveIntensity = spec.emissiveIntensity;
  const transparent = spec.opacity < 0.999;
  if (material.transparent !== transparent) {
    material.transparent = transparent;
    material.needsUpdate = true;
  }
  material.opacity = spec.opacity;
  material.depthWrite = spec.opacity > 0.5;
}

export function createMaterial(spec: MaterialSpec, side: Side = FrontSide): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ side });
  applyMaterialSpec(material, spec);
  return material;
}

// ---------------------------------------------------------------------------
// Durchlauf über alle darstellbaren Objekte mit Zuordnung zum Szenenknoten
// ---------------------------------------------------------------------------

export type RenderableVisitor = (mesh: Mesh, nodeId: string | null) => void;

/**
 * Besucht alle sichtbaren Meshes unterhalb von `root`. `nodeId` ist die ID des nächsten
 * Szenenknotens oberhalb des Meshs. Unsichtbare Teilbäume werden übersprungen.
 */
export function visitMeshes(root: Object3D, visitor: RenderableVisitor, nodeId: string | null = null): void {
  if (!root.visible) return;
  const id = (root.userData.nodeId as string | undefined) ?? nodeId;
  if ((root as Mesh).isMesh) visitor(root as Mesh, id);
  const children = root.children;
  for (let i = 0; i < children.length; i++) visitMeshes(children[i], visitor, id);
}

type MaterialSlot = Material | Material[];
export type MaterialPicker = (mesh: Mesh, nodeId: string | null, original: Material) => Material | null;

interface SwapRecord {
  mesh: Mesh;
  material: MaterialSlot;
  visible: boolean;
}

/**
 * Tauscht für die Dauer von `render` die Materialien aller Meshes aus.
 * Liefert `pick` null, wird das Mesh für diesen Durchlauf ausgeblendet. Linien, Punkte
 * und Sprites werden in Daten-Durchläufen nie gezeichnet (`hideNonMeshes`).
 */
export function withMaterialOverride(root: Object3D, pick: MaterialPicker, render: () => void, hideNonMeshes = true): void {
  const records: SwapRecord[] = [];
  const hidden: Object3D[] = [];
  visitMeshes(root, (mesh, nodeId) => {
    const original = mesh.material as MaterialSlot;
    let replacement: MaterialSlot | null;
    if (Array.isArray(original)) {
      const list: Material[] = [];
      let any = false;
      for (const m of original) {
        const r = pick(mesh, nodeId, m);
        if (r) any = true;
        list.push(r ?? INVISIBLE);
      }
      replacement = any ? list : null;
    } else {
      replacement = pick(mesh, nodeId, original);
    }
    records.push({ mesh, material: original, visible: mesh.visible });
    if (replacement) mesh.material = replacement;
    else mesh.visible = false;
  });
  if (hideNonMeshes) {
    root.traverseVisible((object) => {
      const o = object as Object3D & { isLine?: boolean; isPoints?: boolean; isSprite?: boolean };
      if (o.isLine || o.isPoints || o.isSprite) hidden.push(object);
    });
    for (const o of hidden) o.visible = false;
  }
  try {
    render();
  } finally {
    for (const r of records) {
      r.mesh.material = r.material;
      r.mesh.visible = r.visible;
    }
    for (const o of hidden) o.visible = true;
  }
}

const INVISIBLE = new MeshBasicMaterial({ visible: false });

// ---------------------------------------------------------------------------
// Materialien der Daten-Durchläufe
// ---------------------------------------------------------------------------

function sideOf(material: Material): Side {
  return material.side === DoubleSide ? DoubleSide : material.side;
}

/**
 * Kleiner Zwischenspeicher: je Seite (vorn / hinten / beidseitig) eine Materialvariante. Ein
 * Tiefenversatz des Originals (z. B. beim Boden) wird übernommen, damit Flächen, die genau auf dem
 * Boden liegen, auch in den Daten-Durchläufen sauber darüber erscheinen.
 */
export class SideVariants<T extends Material> {
  private readonly variants = new Map<string, T>();
  constructor(private readonly create: (side: Side) => T) {}
  get(original: Material): T {
    const side = sideOf(original);
    const offset = original.polygonOffset;
    const key = offset ? `${side}/${original.polygonOffsetFactor}/${original.polygonOffsetUnits}` : String(side);
    let m = this.variants.get(key);
    if (!m) {
      m = this.create(side);
      if (offset) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = original.polygonOffsetFactor;
        m.polygonOffsetUnits = original.polygonOffsetUnits;
      }
      this.variants.set(key, m);
    }
    return m;
  }
  forEach(fn: (m: T) => void): void {
    this.variants.forEach(fn);
  }
  dispose(): void {
    this.variants.forEach((m) => m.dispose());
    this.variants.clear();
  }
}

/** Einfarbiges, unbeleuchtetes Material mit exaktem Bytewert (ohne Farbraumumrechnung). */
function flatMaterial(r: number, g: number, b: number, side: Side): MeshBasicMaterial {
  const material = new MeshBasicMaterial({ side, fog: false, toneMapped: false });
  material.color = new Color().setRGB(r / 255, g / 255, b / 255, LinearSRGBColorSpace);
  return material;
}

export class FlatMaterials {
  private readonly byColor = new Map<number, SideVariants<MeshBasicMaterial>>();
  get(r: number, g: number, b: number, original: Material): MeshBasicMaterial {
    const key = (r << 16) | (g << 8) | b;
    let variants = this.byColor.get(key);
    if (!variants) this.byColor.set(key, (variants = new SideVariants((side) => flatMaterial(r, g, b, side))));
    return variants.get(original);
  }
  dispose(): void {
    this.byColor.forEach((v) => v.dispose());
    this.byColor.clear();
  }
}

const DEPTH_VERTEX = /* glsl */ `
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
varying float vViewZ;
void main() {
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vViewZ = -mvPosition.z;
}
`;

/**
 * Lineare Tiefe entlang der Kameraachse (planare Tiefe, nicht der Abstand zum Kamerapunkt),
 * normiert zwischen `uNear` und `uFar` und verlustfrei auf 24 Bit (RGB) verteilt.
 * 0 = uNear, 1 = uFar. Die Zuordnung hell/dunkel geschieht erst beim Schreiben der Datei.
 */
const DEPTH_FRAGMENT = /* glsl */ `
uniform float uNear;
uniform float uFar;
varying float vViewZ;
void main() {
  float d = clamp((vViewZ - uNear) / (uFar - uNear), 0.0, 1.0);
  float v = d * 16777215.0;
  float hi = floor(v / 65536.0);
  float mid = floor((v - hi * 65536.0) / 256.0);
  float lo = floor(v - hi * 65536.0 - mid * 256.0);
  gl_FragColor = vec4(hi / 255.0, mid / 255.0, lo / 255.0, 1.0);
}
`;

export class DepthMaterials {
  private readonly variants = new SideVariants<ShaderMaterial>(
    (side) =>
      new ShaderMaterial({
        uniforms: { uNear: { value: 0.1 }, uFar: { value: 10 } },
        vertexShader: DEPTH_VERTEX,
        fragmentShader: DEPTH_FRAGMENT,
        side,
        fog: false,
        toneMapped: false,
      }),
  );
  private near = 0.1;
  private far = 10;
  setRange(near: number, far: number): void {
    this.near = near;
    this.far = far;
    this.variants.forEach((m) => {
      m.uniforms.uNear.value = near;
      m.uniforms.uFar.value = far;
    });
  }
  get(original: Material): ShaderMaterial {
    const m = this.variants.get(original);
    m.uniforms.uNear.value = this.near;
    m.uniforms.uFar.value = this.far;
    return m;
  }
  dispose(): void {
    this.variants.dispose();
  }
}

export class NormalMaterials {
  private readonly variants = new SideVariants<MeshNormalMaterial>((side) => new MeshNormalMaterial({ side }));
  get(original: Material): MeshNormalMaterial {
    return this.variants.get(original);
  }
  dispose(): void {
    this.variants.dispose();
  }
}

/** Dekodiert die 24-Bit-Tiefe eines Pixels (0 … 16777215). */
export function decodeDepth24(r: number, g: number, b: number): number {
  return r * 65536 + g * 256 + b;
}

/** Objekte, die bei Daten-Durchläufen als unsichtbar gelten (z. B. fast durchsichtige Hüllen). */
export function isSolidForData(material: Material): boolean {
  return material.visible && (!material.transparent || material.opacity >= 0.05);
}
