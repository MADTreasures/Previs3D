import { DoubleSide, MeshDepthMaterial, ShaderChunk, type Material, type Mesh } from 'three';

/**
 * Weiche Schatten mit wenig Rauschen.
 *
 * three.js filtert Schattenkanten mit fünf Abtastungen auf einer rotierten Vogel-Scheibe.
 * Bei größerem Filterradius zerfällt die Kante sichtbar in Flecken. Hier wird die Zahl
 * der Abtastungen erhöht; Aufbau und Bedeutung des Shaders bleiben unverändert.
 *
 * Passt der erwartete Shader-Text nicht (andere three-Version), bleibt das Original aktiv –
 * die Schatten funktionieren dann weiterhin, nur mit der Standardqualität.
 */

const SAMPLES_2D = 16;
const SAMPLES_CUBE = 12;

let installed: boolean | null = null;

export function installSoftShadows(): boolean {
  if (installed !== null) return installed;
  let source = ShaderChunk.shadowmap_pars_fragment;
  let ok = false;
  let changed = false;

  // Richtungs- und Spotlicht: fünf feste Abtastungen → Schleife über SAMPLES_2D.
  const taps2d =
    /shadow = \(\s*(?:texture\( shadowMap, vec3\( shadowCoord\.xy \+ vogelDiskSample\( \d, 5, phi \) \* radius, shadowCoord\.z \) \)\s*\+?\s*){5}\) \* 0\.2;/;
  if (taps2d.test(source)) {
    source = source.replace(
      taps2d,
      [
        'shadow = 0.0;',
        `for ( int i = 0; i < ${SAMPLES_2D}; i ++ ) {`,
        `	shadow += texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( i, ${SAMPLES_2D}, phi ) * radius, shadowCoord.z ) );`,
        '}',
        `shadow *= ${(1 / SAMPLES_2D).toFixed(6)};`,
      ].join('\n'),
    );
    ok = true;
    changed = true;
  }

  // Punktlicht: Schleife von 5 auf SAMPLES_CUBE Abtastungen erweitern.
  const loopCube = /for \( int i = 0; i < 5; i \+\+ \) \{\s*vec2 offset = vogelDiskSample\( i, 5, phi \);/;
  const scaleCube = /shadow \*= 0\.2;/;
  if (loopCube.test(source) && scaleCube.test(source)) {
    changed = true;
    source = source
      .replace(loopCube, `for ( int i = 0; i < ${SAMPLES_CUBE}; i ++ ) {\n\t\t\t\tvec2 offset = vogelDiskSample( i, ${SAMPLES_CUBE}, phi );`)
      .replace(scaleCube, `shadow *= ${(1 / SAMPLES_CUBE).toFixed(6)};`);
  }

  if (changed) ShaderChunk.shadowmap_pars_fragment = source;
  installed = ok;
  return ok;
}

// ---------------------------------------------------------------------------
// Dünne, beidseitig sichtbare Flächen
// ---------------------------------------------------------------------------

/**
 * Größter Filterradius der weichen Schatten in Texeln (siehe LightObject.fitShadow) plus Reserve.
 * So weit wird die Tiefe dünner Flächen in der Schattenkarte je Texel Neigung nach hinten versetzt.
 */
const THIN_SURFACE_OFFSET = 16;

const thinDepthMaterials = new WeakMap<Material, MeshDepthMaterial>();

/**
 * Eine einzelne, beidseitig sichtbare Fläche (Ebene, Stoff, Blattwerk importierter Modelle) steht
 * selbst in der Schattenkarte – genau an der Stelle, an der sie auch Schatten empfängt. Mit weichen
 * Schatten (viele Abtastungen im Umkreis) verschattet sie sich deshalb fleckig selbst. Geschlossene
 * Körper kennen das Problem nicht, weil bei ihnen die lichtabgewandten Flächen in die Karte kommen.
 *
 * Abhilfe: Solche Meshes schreiben ihre Tiefe mit einem neigungsabhängigen Versatz in die
 * Schattenkarte. Ihr Schatten auf anderen Objekten bleibt erhalten und beginnt lediglich wenige
 * Zentimeter hinter der Fläche.
 */
export function useThinSurfaceShadows(mesh: Mesh): void {
  const material = Array.isArray(mesh.material) ? mesh.material.find((m) => m.side === DoubleSide) : mesh.material;
  if (!material || material.side !== DoubleSide) return;
  let depth = thinDepthMaterials.get(material);
  if (!depth) {
    const created = new MeshDepthMaterial();
    created.polygonOffset = true;
    created.polygonOffsetFactor = THIN_SURFACE_OFFSET;
    created.polygonOffsetUnits = 4;
    material.addEventListener('dispose', () => created.dispose());
    thinDepthMaterials.set(material, created);
    depth = created;
  }
  mesh.customDepthMaterial = depth;
}
