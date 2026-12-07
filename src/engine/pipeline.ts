import {
  Camera,
  Color,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  NearestFilter,
  NoToneMapping,
  RawShaderMaterial,
  RGBAFormat,
  Scene,
  Texture,
  UnsignedByteType,
  Vector2,
  WebGLRenderTarget,
  WebGLRenderer,
} from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import type { ToneMappingMode } from '../core/types';

/**
 * Einheitlicher Bildaufbau für Viewport, Vorschau und RGB-Export:
 *
 *   Szene (+ Editorhilfen nur im Viewport) → HDR-Zwischenbild (linear, mit Kantenglättung)
 *   → Ausgabeschritt (Belichtung, Tone Mapping, Hintergrund, sRGB) → Bildschirm oder 8-Bit-Bild
 *
 * Weil Viewport und Export denselben Weg nehmen, entspricht das exportierte Bild der Vorschau.
 * Der Hintergrund wird erst im Ausgabeschritt eingesetzt und bleibt deshalb farbtreu; ohne
 * Hintergrund entsteht ein Bild mit echtem Alphakanal (nicht vormultipliziert).
 */

const FULLSCREEN_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const OUTPUT_FRAGMENT = /* glsl */ `
precision highp float;
layout(location = 0) out highp vec4 outColor;
uniform sampler2D tDiffuse;
uniform sampler2D tOutline;
uniform vec3 uBgTop;
uniform vec3 uBgBottom;
uniform float uBgAlpha;
uniform float uOutline;
uniform vec3 uOutlineColor;
uniform vec2 uOutlineTexel;
uniform float uDither;
in vec2 vUv;

#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>

vec3 applyToneMapping(vec3 color) {
  #if defined(ACES_FILMIC_TONE_MAPPING)
    return ACESFilmicToneMapping(color);
  #elif defined(AGX_TONE_MAPPING)
    return AgXToneMapping(color);
  #elif defined(NEUTRAL_TONE_MAPPING)
    return NeutralToneMapping(color);
  #else
    return clamp(color * toneMappingExposure, 0.0, 1.0);
  #endif
}

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 src = texture(tDiffuse, vUv);
  float alpha = clamp(src.a, 0.0, 1.0);
  vec3 scene = alpha > 1e-4 ? src.rgb / alpha : vec3(0.0);
  vec3 toned = applyToneMapping(scene);
  vec3 bg = mix(uBgBottom, uBgTop, smoothstep(0.0, 1.0, vUv.y));
  vec3 color = mix(toned, toned * alpha + bg * (1.0 - alpha), uBgAlpha);
  float outAlpha = mix(alpha, 1.0, uBgAlpha);

  if (uOutline > 0.5) {
    float inside = texture(tOutline, vUv).r;
    float around = 0.0;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.7853981634;
      around = max(around, texture(tOutline, vUv + vec2(cos(a), sin(a)) * uOutlineTexel).r);
    }
    float edge = clamp(around - inside, 0.0, 1.0);
    color = mix(color, uOutlineColor, edge);
    color = mix(color, uOutlineColor, inside * 0.045);
    outAlpha = max(outAlpha, edge);
  }

  vec4 encoded = sRGBTransferOETF(vec4(color, 1.0));
  encoded.rgb += (hash(gl_FragCoord.xy) - 0.5) * uDither / 255.0;
  outColor = vec4(encoded.rgb, outAlpha);
}
`;

const TONE_DEFINES: Record<ToneMappingMode, string | null> = {
  neutral: 'NEUTRAL_TONE_MAPPING',
  aces: 'ACES_FILMIC_TONE_MAPPING',
  agx: 'AGX_TONE_MAPPING',
  none: null,
};

export interface BackgroundSpec {
  /** Farben als CSS-Hexwerte (sRGB). */
  top: string;
  bottom: string;
}

export interface OutlineSpec {
  mask: Texture;
  color: string;
  /** Linienstärke in Pixeln des Zielbilds. */
  width: number;
}

export interface BeautyParams {
  /** Zeichnet den Szeneninhalt in das bereits gebundene HDR-Zwischenbild. */
  draw: (camera: Camera) => void;
  camera: Camera;
  width: number;
  height: number;
  samples: number;
  /** Ziel: null = Bildschirm (Bereich `screenRect` in Gerätepixeln, Ursprung unten links). */
  output: WebGLRenderTarget | null;
  screenRect?: { x: number; y: number; width: number; height: number };
  /** null = transparenter Hintergrund (Alphakanal). */
  background: BackgroundSpec | null;
  toneMapping: ToneMappingMode;
  exposure: number;
  outline?: OutlineSpec | null;
  dither?: boolean;
  /** Schlüssel für den Zwischenspeicher der Zwischenbilder (z. B. 'view', 'pip', 'export'). */
  slot: string;
}

export class RenderPipeline {
  private readonly targets = new Map<string, WebGLRenderTarget>();
  private readonly materials = new Map<ToneMappingMode, RawShaderMaterial>();
  private readonly quad = new FullScreenQuad();
  private readonly halfFloat: boolean;
  private readonly top = new Color();
  private readonly bottom = new Color();

  constructor(readonly renderer: WebGLRenderer) {
    const ext = renderer.extensions;
    this.halfFloat = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
    renderer.toneMapping = NoToneMapping;
    renderer.autoClear = false;
  }

  /** Größtmögliche Anzahl an Abtastpunkten für die Kantenglättung auf diesem Gerät. */
  clampSamples(samples: number): number {
    return Math.max(0, Math.min(samples, this.renderer.capabilities.maxSamples));
  }

  private target(slot: string, width: number, height: number, samples: number): WebGLRenderTarget {
    let rt = this.targets.get(slot);
    const s = this.clampSamples(samples);
    if (rt && rt.samples !== s) {
      rt.dispose();
      rt = undefined;
    }
    if (!rt) {
      rt = new WebGLRenderTarget(width, height, {
        type: this.halfFloat ? HalfFloatType : UnsignedByteType,
        format: RGBAFormat,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        depthBuffer: true,
        stencilBuffer: false,
        samples: s,
        generateMipmaps: false,
      });
      this.targets.set(slot, rt);
    } else if (rt.width !== width || rt.height !== height) {
      rt.setSize(width, height);
    }
    return rt;
  }

  private material(mode: ToneMappingMode): RawShaderMaterial {
    let m = this.materials.get(mode);
    if (!m) {
      const define = TONE_DEFINES[mode];
      m = new RawShaderMaterial({
        glslVersion: GLSL3,
        vertexShader: FULLSCREEN_VERTEX,
        fragmentShader: OUTPUT_FRAGMENT,
        defines: define ? { [define]: '' } : {},
        uniforms: {
          tDiffuse: { value: null },
          tOutline: { value: null },
          toneMappingExposure: { value: 1 },
          uBgTop: { value: new Color() },
          uBgBottom: { value: new Color() },
          uBgAlpha: { value: 1 },
          uOutline: { value: 0 },
          uOutlineColor: { value: new Color() },
          uOutlineTexel: { value: new Vector2() },
          uDither: { value: 0 },
        },
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      this.materials.set(mode, m);
    }
    return m;
  }

  /** Bindet das HDR-Zwischenbild eines Slots und leert es (transparent). */
  render(params: BeautyParams): void {
    const { renderer } = this;
    const hdr = this.target(params.slot, params.width, params.height, params.samples);
    renderer.setRenderTarget(hdr);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, params.width, params.height);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    params.draw(params.camera);

    const material = this.material(params.toneMapping);
    const u = material.uniforms;
    u.tDiffuse.value = hdr.texture;
    u.toneMappingExposure.value = params.exposure;
    if (params.background) {
      // Der Hintergrund wird im linearen Raum eingemischt und danach wie das Bild nach sRGB gewandelt.
      (u.uBgTop.value as Color).copy(this.top.set(params.background.top));
      (u.uBgBottom.value as Color).copy(this.bottom.set(params.background.bottom));
      u.uBgAlpha.value = 1;
    } else {
      u.uBgAlpha.value = 0;
    }
    if (params.outline) {
      u.uOutline.value = 1;
      u.tOutline.value = params.outline.mask;
      (u.uOutlineColor.value as Color).set(params.outline.color);
      (u.uOutlineTexel.value as Vector2).set(params.outline.width / params.width, params.outline.width / params.height);
    } else {
      u.uOutline.value = 0;
      u.tOutline.value = null;
    }
    u.uDither.value = params.dither ? 1 : 0;

    renderer.setRenderTarget(params.output);
    if (params.output) {
      renderer.setViewport(0, 0, params.output.width, params.output.height);
      renderer.setScissorTest(false);
    } else {
      const r = params.screenRect ?? { x: 0, y: 0, width: params.width, height: params.height };
      const pr = renderer.getPixelRatio();
      // setViewport erwartet CSS-Pixel und multipliziert selbst mit dem Pixelverhältnis.
      renderer.setViewport(r.x / pr, r.y / pr, r.width / pr, r.height / pr);
      renderer.setScissor(r.x / pr, r.y / pr, r.width / pr, r.height / pr);
      renderer.setScissorTest(true);
    }
    this.quad.material = material;
    this.quad.render(renderer);
    renderer.setScissorTest(false);
  }

  releaseSlot(slot: string): void {
    const rt = this.targets.get(slot);
    if (rt) {
      rt.dispose();
      this.targets.delete(slot);
    }
  }

  dispose(): void {
    this.targets.forEach((rt) => rt.dispose());
    this.targets.clear();
    this.materials.forEach((m) => m.dispose());
    this.materials.clear();
    this.quad.dispose();
  }
}

/** 8-Bit-Zielbild für Exporte und Daten-Durchläufe. */
export function createByteTarget(width: number, height: number, samples = 0, depth = true): WebGLRenderTarget {
  return new WebGLRenderTarget(width, height, {
    type: UnsignedByteType,
    format: RGBAFormat,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    depthBuffer: depth,
    stencilBuffer: false,
    samples,
    generateMipmaps: false,
  });
}

/** Liest ein 8-Bit-Zielbild aus. Zeilenfolge: unten nach oben (OpenGL). */
export function readPixels(renderer: WebGLRenderer, target: WebGLRenderTarget, out?: Uint8Array): Uint8Array {
  const data = out && out.length === target.width * target.height * 4 ? out : new Uint8Array(target.width * target.height * 4);
  renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, data);
  return data;
}

export type { Scene };
