import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  GLSL3,
  HemisphereLight,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PlaneGeometry,
  PMREMGenerator,
  RawShaderMaterial,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  ShadowMaterial,
  Texture,
  UnsignedByteType,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  WebGLRenderer,
} from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { EnvironmentSettings, QualityLevel, RenderSettings } from '../core/types';

/**
 * Studio-Umgebung der Szene: bildbasiertes Umgebungslicht, Himmels-/Bodenlicht,
 * Bodenfläche und weicher Kontaktschatten. Alles hier gehört zum Bildinhalt
 * (wird also auch exportiert) – Raster und Achsen liegen getrennt in der Hilfsszene.
 */

function radialFadeTexture(): Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.2, size / 2, size / 2, size * 0.5);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.55, '#b0b0b0');
  g.addColorStop(1, '#000000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new CanvasTexture(canvas);
  texture.generateMipmaps = true;
  return texture;
}

const CONTACT_VERTEX = /* glsl */ `
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
varying float vHeight;
void main() {
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vHeight = -mvPosition.z;
}
`;

const CONTACT_FRAGMENT = /* glsl */ `
uniform float uRange;
varying float vHeight;
void main() {
  float k = 1.0 - clamp(vHeight / uRange, 0.0, 1.0);
  gl_FragColor = vec4(0.0, 0.0, 0.0, k * k);
}
`;

const BLUR_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BLUR_FRAGMENT = /* glsl */ `
precision highp float;
layout(location = 0) out highp vec4 outColor;
uniform sampler2D tDiffuse;
uniform vec2 uStep;
in vec2 vUv;
void main() {
  vec4 sum = texture(tDiffuse, vUv) * 0.2270270270;
  sum += (texture(tDiffuse, vUv + uStep * 1.3846153846) + texture(tDiffuse, vUv - uStep * 1.3846153846)) * 0.3162162162;
  sum += (texture(tDiffuse, vUv + uStep * 3.2307692308) + texture(tDiffuse, vUv - uStep * 3.2307692308)) * 0.0702702703;
  outColor = sum;
}
`;

const CONTACT_RESOLUTION: Record<QualityLevel, number> = { draft: 512, standard: 1024, high: 1024 };
/** Höhe über dem Boden, bis zu der Objekte den Kontaktschatten beeinflussen (Meter). */
const CONTACT_RANGE = 0.85;
const CONTACT_MAX_AREA = 30;

function unitGroundQuad(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5]), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  return g;
}

export class Environment {
  readonly hemisphere = new HemisphereLight();
  readonly ground: Mesh;
  readonly contact: Mesh;
  private readonly solidMaterial: MeshStandardMaterial;
  private readonly shadowMaterial: ShadowMaterial;
  private readonly contactMaterial: MeshBasicMaterial;
  private readonly contactDepth: ShaderMaterial;
  private readonly contactCamera = new OrthographicCamera(-1, 1, 1, -1, 0, CONTACT_RANGE);
  private contactTarget: WebGLRenderTarget | null = null;
  private contactBlur: WebGLRenderTarget | null = null;
  private readonly blurMaterial: RawShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private readonly envTexture: Texture;
  private readonly fade: Texture;
  private groundMode: EnvironmentSettings['ground']['mode'] = 'solid';
  private groundSize = 60;
  private contactEnabled = true;
  private dataMode = false;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly scene: Scene,
  ) {
    const pmrem = new PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    this.envTexture = pmrem.fromScene(room, 0.04).texture;
    pmrem.dispose();
    room.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        (mesh.material as MeshBasicMaterial).dispose();
      }
    });
    scene.environment = this.envTexture;
    scene.add(this.hemisphere);

    this.fade = radialFadeTexture();
    this.solidMaterial = new MeshStandardMaterial({
      metalness: 0,
      transparent: true,
      alphaMap: this.fade,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.shadowMaterial = new ShadowMaterial({ opacity: 0.38, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    const plane = new PlaneGeometry(1, 1);
    plane.rotateX(-Math.PI / 2);
    this.ground = new Mesh(plane, this.solidMaterial);
    this.ground.name = 'Boden';
    this.ground.receiveShadow = true;
    this.ground.renderOrder = -20;
    this.ground.userData.isGround = true;
    this.ground.userData.keepMaterial = true;
    scene.add(this.ground);

    this.contactMaterial = new MeshBasicMaterial({
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      side: DoubleSide,
      toneMapped: false,
      // Kein Tiefenversatz zur Kamera hin: Der Boden ist bereits nach hinten versetzt, und flach
      // aufliegende Objekte (z. B. eine Ebene wenige Millimeter über dem Boden) müssen den
      // Kontaktschatten verdecken – sonst würde er über ihnen gezeichnet und sie abdunkeln.
    });
    this.contact = new Mesh(unitGroundQuad(), this.contactMaterial);
    this.contact.name = 'Kontaktschatten';
    this.contact.renderOrder = -10;
    this.contact.userData.isContactShadow = true;
    this.contact.userData.keepMaterial = true;
    this.contact.position.y = 0.002;
    scene.add(this.contact);

    this.contactDepth = new ShaderMaterial({
      uniforms: { uRange: { value: CONTACT_RANGE } },
      vertexShader: CONTACT_VERTEX,
      fragmentShader: CONTACT_FRAGMENT,
      side: DoubleSide,
      fog: false,
      toneMapped: false,
    });
    // Kamera liegt auf Bodenhöhe und blickt nach oben.
    this.contactCamera.rotation.x = Math.PI / 2;
    this.blurMaterial = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: BLUR_VERTEX,
      fragmentShader: BLUR_FRAGMENT,
      uniforms: { tDiffuse: { value: null }, uStep: { value: new Vector2() } },
      depthTest: false,
      depthWrite: false,
    });
  }

  update(env: EnvironmentSettings, render: RenderSettings): void {
    this.scene.environmentIntensity = env.envIntensity;
    this.hemisphere.color.set(env.ambientSky);
    this.hemisphere.groundColor.set(env.ambientGround);
    this.hemisphere.intensity = env.ambientIntensity;

    this.groundMode = env.ground.mode;
    this.groundSize = env.ground.size;
    this.solidMaterial.color.set(env.ground.color);
    this.solidMaterial.roughness = env.ground.roughness;
    this.ground.material = env.ground.mode === 'shadow' ? this.shadowMaterial : this.solidMaterial;
    this.ground.receiveShadow = render.shadows;
    this.contactEnabled = render.contactShadows && env.ground.mode !== 'none';
    this.applyVisibility();

    const size = CONTACT_RESOLUTION[render.quality];
    if (!this.contactTarget || this.contactTarget.width !== size) {
      this.contactTarget?.dispose();
      this.contactBlur?.dispose();
      const options = {
        type: UnsignedByteType,
        format: RGBAFormat,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        generateMipmaps: false,
        stencilBuffer: false,
      };
      this.contactTarget = new WebGLRenderTarget(size, size, { ...options, depthBuffer: true });
      this.contactBlur = new WebGLRenderTarget(size, size, { ...options, depthBuffer: false });
      this.contactMaterial.map = this.contactTarget.texture;
      this.contactMaterial.needsUpdate = true;
    }
  }

  private applyVisibility(): void {
    if (this.dataMode) return;
    this.ground.visible = this.groundMode !== 'none';
    this.ground.scale.set(this.groundSize, 1, this.groundSize);
    this.contact.visible = this.contactEnabled;
  }

  /**
   * Art der Bodenfläche im Bild: `solid` = deckende Fläche (verdeckt, was darunter liegt),
   * `shadow` = unsichtbarer Schattenfänger (verdeckt nichts), `none` = kein Boden.
   */
  get groundSurface(): EnvironmentSettings['ground']['mode'] {
    return this.groundMode;
  }

  /**
   * Schaltet in den Zustand für Daten-Durchläufe (Depth, Masken, …): kein Kontaktschatten,
   * der Boden reicht – falls er gezeichnet wird – bis zum Horizont.
   */
  setDataMode(on: boolean, groundVisible = true): void {
    this.dataMode = on;
    if (on) {
      this.contact.visible = false;
      this.ground.visible = groundVisible && this.groundMode !== 'none';
      this.ground.scale.set(4000, 1, 4000);
    } else {
      this.applyVisibility();
    }
  }

  /** Berechnet den Kontaktschatten für den aktuellen Szenenzustand neu. */
  renderContactShadows(bounds: Box3): void {
    if (!this.contactEnabled || !this.contactTarget || !this.contactBlur) return;
    const { renderer, scene } = this;
    const empty = bounds.isEmpty() || bounds.min.y > CONTACT_RANGE;
    const center = bounds.getCenter(_center);
    const size = bounds.getSize(_size);
    const extent = empty ? 2 : Math.min(CONTACT_MAX_AREA, Math.max(size.x, size.z) + 1.6);
    const half = extent / 2;
    const cam = this.contactCamera;
    cam.left = -half;
    cam.right = half;
    cam.top = half;
    cam.bottom = -half;
    cam.position.set(empty ? 0 : center.x, 0, empty ? 0 : center.z);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    this.contact.position.set(cam.position.x, 0.002, cam.position.z);
    this.contact.scale.set(extent, 1, extent);

    const groundVisible = this.ground.visible;
    this.ground.visible = false;
    this.contact.visible = false;
    const previousOverride = scene.overrideMaterial;
    scene.overrideMaterial = this.contactDepth;
    renderer.setRenderTarget(this.contactTarget);
    renderer.setViewport(0, 0, this.contactTarget.width, this.contactTarget.height);
    renderer.setScissorTest(false);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    if (!empty) renderer.render(scene, cam);
    scene.overrideMaterial = previousOverride;
    this.ground.visible = groundVisible;
    this.contact.visible = true;

    // Zwei Weichzeichner-Durchgänge (grob, dann fein) ergeben einen weichen Verlauf ohne Stufen.
    const texel = 1 / this.contactTarget.width;
    const metersPerTexel = extent / this.contactTarget.width;
    const radius = Math.min(6, 0.035 / metersPerTexel);
    for (const scale of [radius, radius * 0.45]) {
      this.blurPass(this.contactTarget, this.contactBlur, texel * scale, 0);
      this.blurPass(this.contactBlur, this.contactTarget, 0, texel * scale);
    }
    renderer.setRenderTarget(null);
  }

  private blurPass(from: WebGLRenderTarget, to: WebGLRenderTarget, dx: number, dy: number): void {
    this.blurMaterial.uniforms.tDiffuse.value = from.texture;
    (this.blurMaterial.uniforms.uStep.value as Vector2).set(dx, dy);
    this.renderer.setRenderTarget(to);
    this.renderer.setViewport(0, 0, to.width, to.height);
    this.renderer.clear(true, false, false);
    this.quad.material = this.blurMaterial;
    this.quad.render(this.renderer);
  }

  dispose(): void {
    this.scene.remove(this.hemisphere, this.ground, this.contact);
    this.scene.environment = null;
    this.envTexture.dispose();
    this.fade.dispose();
    this.solidMaterial.dispose();
    this.shadowMaterial.dispose();
    this.contactMaterial.dispose();
    this.contactDepth.dispose();
    this.blurMaterial.dispose();
    this.contactTarget?.dispose();
    this.contactBlur?.dispose();
    this.ground.geometry.dispose();
    this.contact.geometry.dispose();
    this.quad.dispose();
  }
}

const _center = new Vector3();
const _size = new Vector3();

// ---------------------------------------------------------------------------
// Bodenraster und Achsen (nur Editorhilfe)
// ---------------------------------------------------------------------------

const GRID_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const GRID_FRAGMENT = /* glsl */ `
uniform vec3 uCamera;
uniform float uFade;
uniform float uAxes;
uniform vec3 uColor;
varying vec3 vWorld;

float gridLine(vec2 p, float cell, float width) {
  vec2 c = p / cell;
  vec2 g = abs(fract(c - 0.5) - 0.5) / (fwidth(c) * width);
  return 1.0 - min(min(g.x, g.y), 1.0);
}

void main() {
  float dist = distance(vWorld.xz, uCamera.xz);
  float fade = 1.0 - smoothstep(uFade * 0.3, uFade, dist);
  float fine = gridLine(vWorld.xz, 0.25, 1.0) * 0.1 * (1.0 - smoothstep(4.0, 14.0, uCamera.y + dist * 0.35));
  float minor = gridLine(vWorld.xz, 1.0, 1.0) * 0.26;
  float major = gridLine(vWorld.xz, 5.0, 1.4) * 0.5;
  float alpha = max(max(fine, minor), major);
  vec3 color = uColor;
  if (uAxes > 0.5) {
    float ax = 1.0 - min(abs(vWorld.z) / (fwidth(vWorld.z) * 1.6), 1.0);
    float az = 1.0 - min(abs(vWorld.x) / (fwidth(vWorld.x) * 1.6), 1.0);
    color = mix(color, vec3(0.93, 0.27, 0.3), ax);
    color = mix(color, vec3(0.25, 0.5, 0.96), az);
    alpha = max(alpha, max(ax, az) * 0.9);
  }
  alpha *= fade;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(color, alpha);
}
`;

export class GridHelper3 {
  readonly mesh: Mesh;
  private readonly material: ShaderMaterial;

  constructor() {
    this.material = new ShaderMaterial({
      uniforms: {
        uCamera: { value: new Vector3() },
        uFade: { value: 60 },
        uAxes: { value: 1 },
        uColor: { value: new Color(0.72, 0.76, 0.84) },
      },
      vertexShader: GRID_VERTEX,
      fragmentShader: GRID_FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      toneMapped: false,
    });
    const plane = new PlaneGeometry(1200, 1200);
    plane.rotateX(-Math.PI / 2);
    this.mesh = new Mesh(plane, this.material);
    this.mesh.name = 'Bodenraster';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -5;
  }

  update(cameraPosition: Vector3, viewDistance: number, axes: boolean): void {
    (this.material.uniforms.uCamera.value as Vector3).copy(cameraPosition);
    this.material.uniforms.uFade.value = Math.min(260, Math.max(24, viewDistance * 7));
    this.material.uniforms.uAxes.value = axes ? 1 : 0;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
