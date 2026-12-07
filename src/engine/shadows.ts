import { ShaderChunk } from 'three';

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
