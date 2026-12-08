import { describe, expect, it } from 'vitest';
import { AnimationClip, Bone, Box3, Group, NumberKeyframeTrack, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three';
import type { AssetNode, AssetRecord, Ease, Keyframe, Pose, Quat, Track, Vec3 } from '../src/core/types';
import { createEmptyProject, makeAssetInstance, makePrimitive } from '../src/core/defaults';
import { insertNode } from '../src/core/document';
import { eulerDegFromQuat, quatAngleDeg, quatFromEulerDeg, quatSlerp } from '../src/core/math';
import { classifyRig } from '../src/core/assets/analyze';
import {
  EASE_PRESETS,
  EASE_Y_MAX,
  LINEAR_EASE,
  SMOOTH_EASE,
  bezierEase,
  clampEase,
  easeInOut,
  easeOfKey,
  easedProgress,
  sampleKeys,
} from '../src/core/animation/interpolate';
import { copyKeys, locateKey, pasteKeys, setKeyEase, setKeyInterpolation, upsertKey } from '../src/core/animation/tracks';
import { channelComponents, componentOf, niceStep, progressAt, sampleCurves, withComponent } from '../src/core/animation/curves';
import { clipEnvelope, clipSpan, makeClipLayer, makePlayback, resolveClips } from '../src/core/animation/clips';
import { parseProject, serializeProject } from '../src/core/project/serialize';
import { ClipMixer } from '../src/engine/clipMixer';
import { AssetObject, type AssetTemplate, type SyncContext } from '../src/engine/nodes';

const key = (time: number, value: Keyframe['value'], interp: Keyframe['interp'] = 'linear', ease?: Ease): Keyframe => ({ id: `k${time}`, time, value, interp, ...(ease ? { ease } : {}) });

describe('Frei formbarer Verlauf (Bézier)', () => {
  it('trifft Anfang und Ende exakt und bildet „Linear“ und „Weich“ genau nach', () => {
    for (const preset of EASE_PRESETS) {
      expect(bezierEase(preset.ease, 0)).toBe(0);
      expect(bezierEase(preset.ease, 1)).toBe(1);
    }
    for (let u = 0; u <= 1.0001; u += 0.05) {
      expect(bezierEase(LINEAR_EASE, u)).toBeCloseTo(u, 9);
      expect(bezierEase(SMOOTH_EASE, u)).toBeCloseTo(easeInOut(Math.min(1, u)), 9);
    }
  });

  it('löst auch steile Kurven sauber nach der Zeit auf', () => {
    const steep: Ease = [1, 0, 0, 1];
    let last = -1;
    for (let u = 0; u <= 1; u += 0.01) {
      const y = bezierEase(steep, u);
      expect(Number.isFinite(y)).toBe(true);
      expect(y).toBeGreaterThanOrEqual(last - 1e-9);
      last = y;
    }
    expect(bezierEase(steep, 0.5)).toBeCloseTo(0.5, 6);
    // Kontrolle gegen die Kurvengleichung: x(t) = u  ⇒  y(t)
    const e: Ease = [0.2, 0.9, 0.7, 0.1];
    for (const t of [0.1, 0.35, 0.5, 0.8]) {
      const x = 3 * (1 - t) ** 2 * t * e[0] + 3 * (1 - t) * t * t * e[2] + t ** 3;
      const y = 3 * (1 - t) ** 2 * t * e[1] + 3 * (1 - t) * t * t * e[3] + t ** 3;
      expect(bezierEase(e, x)).toBeCloseTo(y, 7);
    }
  });

  it('schwingt über bzw. holt aus, wenn die Anfasser außerhalb von 0 … 1 liegen', () => {
    const over = EASE_PRESETS.find((p) => p.id === 'overshoot')!.ease;
    const ant = EASE_PRESETS.find((p) => p.id === 'anticipate')!.ease;
    let max = 0;
    let min = 1;
    for (let u = 0; u <= 1; u += 0.01) {
      max = Math.max(max, bezierEase(over, u));
      min = Math.min(min, bezierEase(ant, u));
    }
    expect(max).toBeGreaterThan(1.02);
    expect(min).toBeLessThan(-0.02);
  });

  it('begrenzt Anfasser auf den zulässigen Bereich', () => {
    expect(clampEase([-1, 9, 4, -9])).toEqual([0, EASE_Y_MAX, 1, -1]);
    expect(clampEase([NaN, 0.5, 0.5, 0.5])[0]).toBe(0);
  });

  it('wertet Zahlen, Vektoren, Drehungen und Posen mit dem geformten Verlauf aus', () => {
    const ease: Ease = [0.5, 0, 1, 1];
    const p = bezierEase(ease, 0.5);
    expect(p).toBeLessThan(0.4);
    expect(sampleKeys([key(0, 10, 'bezier', ease), key(2, 30)], 1, 'number')).toBeCloseTo(10 + 20 * p, 9);
    const v = sampleKeys([key(0, [0, 0, 0], 'bezier', ease), key(2, [4, -2, 8])], 1, 'vec3') as Vec3;
    expect(v[0]).toBeCloseTo(4 * p, 9);
    expect(v[2]).toBeCloseTo(8 * p, 9);
    const q = sampleKeys([key(0, [0, 0, 0, 1], 'bezier', ease), key(2, quatFromEulerDeg(0, 90, 0))], 1, 'quat') as Quat;
    expect(eulerDegFromQuat(q)[1]).toBeCloseTo(90 * p, 6);
    const a: Pose = { joints: {}, rootOffset: [0, 0, 0] };
    const b: Pose = { joints: { head: quatFromEulerDeg(40, 0, 0) }, rootOffset: [0, 1, 0] };
    const pose = sampleKeys([key(0, a, 'bezier', ease), key(2, b)], 1, 'pose') as Pose;
    expect(pose.rootOffset[1]).toBeCloseTo(p, 9);
    expect(eulerDegFromQuat(pose.joints.head!)[0]).toBeCloseTo(40 * p, 6);
  });

  it('führt Drehungen beim Überschwingen auf demselben Bogen über das Ziel hinaus', () => {
    const target = quatFromEulerDeg(0, 60, 0);
    expect(eulerDegFromQuat(quatSlerp([0, 0, 0, 1], target, 1.25))[1]).toBeCloseTo(75, 6);
    expect(eulerDegFromQuat(quatSlerp([0, 0, 0, 1], target, -0.5))[1]).toBeCloseTo(-30, 6);
    // innerhalb von 0 … 1 unverändert
    expect(eulerDegFromQuat(quatSlerp([0, 0, 0, 1], target, 0.5))[1]).toBeCloseTo(30, 6);
    const over: Ease = [0.3, 0, 0.5, 1.5];
    let max = 0;
    for (let t = 0; t <= 2; t += 0.02) {
      const q = sampleKeys([key(0, [0, 0, 0, 1], 'bezier', over), key(2, target)], t, 'quat') as Quat;
      max = Math.max(max, eulerDegFromQuat(q)[1]);
    }
    expect(max).toBeGreaterThan(61);
  });
});

describe('Übergänge an Keyframes', () => {
  function docWithKeys() {
    const doc = createEmptyProject();
    const box = makePrimitive('box');
    insertNode(doc, box);
    const k0 = upsertKey(doc, box.id, 'position', 0, [0, 0, 0], 'smooth');
    const k1 = upsertKey(doc, box.id, 'position', 1, [1, 0, 0], 'linear');
    upsertKey(doc, box.id, 'position', 2, [1, 2, 0]);
    return { doc, box, k0, k1 };
  }

  it('behält beim Wechsel auf „Kurve“ den bisherigen Verlauf und verwirft ihn beim Zurückwechseln', () => {
    const { doc, box, k0, k1 } = docWithKeys();
    const track = Object.values(doc.tracks)[0];
    const before = [0.3, 0.6, 1.4, 1.7].map((t) => sampleKeys(track.keys, t, 'vec3') as Vec3);
    setKeyInterpolation(doc, [k0, k1], 'bezier');
    expect(locateKey(doc, k0)!.key.ease).toEqual(SMOOTH_EASE);
    expect(locateKey(doc, k1)!.key.ease).toEqual(LINEAR_EASE);
    const after = [0.3, 0.6, 1.4, 1.7].map((t) => sampleKeys(track.keys, t, 'vec3') as Vec3);
    for (let i = 0; i < before.length; i++) for (let c = 0; c < 3; c++) expect(after[i][c]).toBeCloseTo(before[i][c], 9);
    setKeyInterpolation(doc, [k0], 'step');
    expect(locateKey(doc, k0)!.key.ease).toBeUndefined();
    expect(box.id).toBe(track.nodeId);
  });

  it('formt den Übergang, vererbt ihn an neue Keyframes und nimmt ihn beim Kopieren mit', () => {
    const { doc, box, k1 } = docWithKeys();
    setKeyEase(doc, [k1], [0.9, 0, 5, 1]);
    const shaped = locateKey(doc, k1)!.key;
    expect(shaped.interp).toBe('bezier');
    expect(shaped.ease).toEqual([0.9, 0, 1, 1]);
    const added = upsertKey(doc, box.id, 'position', 1.5, [1, 1, 0]);
    expect(locateKey(doc, added)!.key.ease).toEqual([0.9, 0, 1, 1]);
    const copied = copyKeys(doc, [k1]);
    const pasted = pasteKeys(doc, copied, 3);
    expect(locateKey(doc, pasted[0])!.key).toMatchObject({ interp: 'bezier', ease: [0.9, 0, 1, 1] });
    expect(easeOfKey({ interp: 'spline' })).toBeNull();
    expect(easedProgress({ interp: 'step' }, 0.7)).toBe(0);
  });

  it('speichert und lädt geformte Übergänge; ungültige Angaben werden ersetzt', () => {
    const { doc, k1 } = docWithKeys();
    setKeyEase(doc, [k1], [0.25, -0.4, 0.6, 1.3]);
    const text = serializeProject(doc);
    const loaded = parseProject(text).doc;
    expect(locateKey(loaded, k1)!.key).toMatchObject({ interp: 'bezier', ease: [0.25, -0.4, 0.6, 1.3] });
    const raw = JSON.parse(text);
    const rawTrack = Object.values(raw.tracks)[0] as { keys: Record<string, unknown>[] };
    rawTrack.keys[1].ease = [9, 'x'];
    rawTrack.keys[0].ease = [0.1, 0.1, 0.2, 0.2];
    const repaired = parseProject(JSON.stringify(raw)).doc;
    const keys = Object.values(repaired.tracks)[0].keys;
    expect(keys[1].ease).toEqual(SMOOTH_EASE);
    expect(keys[0].ease).toBeUndefined();
  });
});

describe('Kurvendarstellung', () => {
  it('zerlegt Kanäle in Komponenten und setzt einzelne Komponenten', () => {
    expect(channelComponents('position').map((c) => c.label)).toEqual(['X', 'Y', 'Z']);
    expect(channelComponents('fov')).toHaveLength(1);
    expect(channelComponents('pose')[0].editable).toBe(false);
    expect(componentOf('position', [1, 2, 3], 1)).toBe(2);
    expect(withComponent('position', [1, 2, 3], 2, 9)).toEqual([1, 2, 9]);
    expect(withComponent('fov', 40, 0, 55)).toBe(55);
    const q = quatFromEulerDeg(10, 20, 30);
    expect(componentOf('rotation', q, 1)).toBeCloseTo(20, 6);
    const changed = withComponent('rotation', q, 1, -35) as Quat;
    const e = eulerDegFromQuat(changed);
    expect(e[0]).toBeCloseTo(10, 6);
    expect(e[1]).toBeCloseTo(-35, 6);
    expect(e[2]).toBeCloseTo(30, 6);
    expect(withComponent('pose', { joints: {}, rootOffset: [0, 0, 0] }, 0, 1)).toBeNull();
    expect(withComponent('fov', 40, 0, NaN)).toBeNull();
  });

  it('tastet Spuren ab, enthält die Keyframe-Zeiten und führt Winkel ohne 360°-Sprünge', () => {
    const track: Track = {
      id: 't',
      nodeId: 'n',
      channel: 'rotation',
      keys: [key(0, quatFromEulerDeg(0, 0, 0)), key(0.37, quatFromEulerDeg(0, 150, 0)), key(1, quatFromEulerDeg(0, 250, 0))],
    };
    const s = sampleCurves(track, 1, 1 / 24);
    expect(s.times[0]).toBe(0);
    expect(s.times[s.times.length - 1]).toBe(1);
    expect(s.keyIndex.map((i) => s.times[i])).toEqual([0, 0.37, 1]);
    const y = s.values[1];
    for (let i = 1; i < y.length; i++) expect(Math.abs(y[i] - y[i - 1])).toBeLessThan(40);
    const pos: Track = { id: 'p', nodeId: 'n', channel: 'position', keys: [key(0, [0, 0, 0]), key(1, [2, 0, -4])] };
    const p = sampleCurves(pos, 1, 0.25);
    expect(p.values[0]).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(p.values[2][2]).toBe(-2);
  });

  it('zeigt Posen als Verlauf von Keyframe zu Keyframe', () => {
    const pose: Pose = { joints: {}, rootOffset: [0, 0, 0] };
    const track: Track = { id: 't', nodeId: 'n', channel: 'pose', keys: [key(1, pose, 'linear'), key(2, pose, 'smooth'), key(4, pose, 'step'), key(5, pose)] };
    expect(progressAt(track, 0)).toBe(0);
    expect(progressAt(track, 1.25)).toBeCloseTo(0.25, 9);
    expect(progressAt(track, 3)).toBeCloseTo(1.5, 9);
    expect(progressAt(track, 2.5)).toBeCloseTo(1 + easeInOut(0.25), 9);
    expect(progressAt(track, 4.5)).toBe(2);
    expect(progressAt(track, 9)).toBe(3);
    expect(niceStep(10, 5)).toBe(2);
    expect(niceStep(0.9, 4)).toBeCloseTo(0.5, 9);
  });
});

describe('Clip-Ebenen: Gewicht über die Zeit', () => {
  it('hält den Grundclip ohne Blenden wie bisher vor dem Start und nach dem Ende', () => {
    const base = makePlayback({ clip: 'A', start: 1, loop: false });
    expect(clipEnvelope(base, 2, 0, true)).toBe(1);
    expect(clipEnvelope(base, 2, 2, true)).toBe(1);
    expect(clipEnvelope(base, 2, 9, true)).toBe(1);
    expect(clipSpan(base, 2)).toEqual({ start: 1, end: 3 });
    expect(clipSpan(makePlayback({ clip: 'A', loop: true }), 2).end).toBe(Infinity);
    expect(clipSpan(makePlayback({ clip: 'A', loop: true, duration: 5, start: 1 }), 2).end).toBe(6);
    expect(clipSpan(makePlayback({ clip: 'A', loop: false, speed: 2 }), 2).end).toBe(1);
  });

  it('blendet weitere Ebenen ein und aus und lässt sie vor dem Start aus', () => {
    const layer = makeClipLayer({ clip: 'B', start: 2, fadeIn: 0.5, fadeOut: 1, loop: false, weight: 0.8 });
    expect(clipEnvelope(layer, 4, 1.9, false)).toBe(0);
    expect(clipEnvelope(layer, 4, 2, false)).toBe(0);
    expect(clipEnvelope(layer, 4, 2.25, false)).toBeCloseTo(0.4, 9);
    expect(clipEnvelope(layer, 4, 3, false)).toBeCloseTo(0.8, 9);
    expect(clipEnvelope(layer, 4, 5.5, false)).toBeCloseTo(0.4, 9);
    expect(clipEnvelope(layer, 4, 6, false)).toBe(0);
    expect(clipEnvelope(layer, 4, 7, false)).toBe(0);
    // ohne Ausblenden und ohne Dauer hält ein einmal abgespielter Clip sein letztes Bild
    const hold = makeClipLayer({ clip: 'B', start: 2, fadeIn: 0, loop: false });
    expect(clipEnvelope(hold, 4, 99, false)).toBe(1);
    // mit festgelegter Dauer endet die Ebene hart
    const cut = makeClipLayer({ clip: 'B', start: 2, fadeIn: 0, loop: true, duration: 3 });
    expect(clipEnvelope(cut, 4, 4.99, false)).toBe(1);
    expect(clipEnvelope(cut, 4, 5, false)).toBe(0);
    // Grundclip mit Einblendzeit beginnt bei null
    expect(clipEnvelope(makePlayback({ clip: 'A', start: 1, fadeIn: 1 }), 2, 0.5, true)).toBe(0);
    expect(clipEnvelope(makePlayback({ clip: 'A', weight: 0 }), 2, 1, true)).toBe(0);
  });

  it('liefert die wirksamen Ebenen von unten nach oben mit lokaler Zeit', () => {
    const node = { playback: makePlayback({ clip: 'A', loop: true }), clipLayers: [makeClipLayer({ clip: 'B', start: 1, fadeIn: 1, speed: 2 }), makeClipLayer({ clip: 'fehlt', start: 0 }), makeClipLayer({ clip: null })] };
    const durations = (clip: string) => ({ A: 2, B: 4 })[clip];
    expect(resolveClips(node, durations, 0.5)).toEqual([{ clip: 'A', time: 0.5, weight: 1 }]);
    const mid = resolveClips(node, durations, 1.5);
    expect(mid).toHaveLength(2);
    expect(mid[0]).toEqual({ clip: 'A', time: 1.5, weight: 1 });
    expect(mid[1].clip).toBe('B');
    expect(mid[1].time).toBeCloseTo(1, 9);
    expect(mid[1].weight).toBeCloseTo(0.5, 9);
    // Schleife des Grundclips: 2,5 s → 0,5 s
    expect(resolveClips(node, durations, 2.5)[0].time).toBeCloseTo(0.5, 9);
  });
});

describe('Clip-Mischer', () => {
  const A_END = quatFromEulerDeg(0, 0, 80);
  const B_END = quatFromEulerDeg(0, 0, -40);

  function rig() {
    const scene = new Group();
    const root = new Bone();
    root.name = 'root';
    root.position.set(0, 1, 0);
    const arm = new Bone();
    arm.name = 'arm';
    const leg = new Bone();
    leg.name = 'leg';
    leg.quaternion.set(...quatFromEulerDeg(10, 0, 0));
    root.add(arm, leg);
    scene.add(root);
    const a = new AnimationClip('A', 2, [
      new QuaternionKeyframeTrack('arm.quaternion', [0, 2], [0, 0, 0, 1, ...A_END]),
      new QuaternionKeyframeTrack('leg.quaternion', [0, 2], [0, 0, 0, 1, ...quatFromEulerDeg(50, 0, 0)]),
      new VectorKeyframeTrack('root.position', [0, 2], [0, 1, 0, 0, 3, 0]),
    ]);
    const b = new AnimationClip('B', 1, [new QuaternionKeyframeTrack('arm.quaternion', [0, 1], [0, 0, 0, 1, ...B_END]), new NumberKeyframeTrack('gibtEsNicht.scale[x]', [0, 1], [1, 2])]);
    return { scene, root, arm, leg, clips: [a, b] };
  }
  const zDeg = (bone: Bone) => eulerDegFromQuat([bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w])[2];
  const xDeg = (bone: Bone) => eulerDegFromQuat([bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w])[0];

  it('wertet einen Clip exakt aus und kehrt ohne Ebenen zur Ruhepose zurück', () => {
    const { scene, root, arm, leg, clips } = rig();
    const mixer = new ClipMixer(scene, clips);
    expect(mixer.unbound).toEqual(['gibtEsNicht.scale[x]']);
    mixer.apply([{ clip: 'A', time: 1, weight: 1 }]);
    expect(zDeg(arm)).toBeCloseTo(40, 5);
    expect(xDeg(leg)).toBeCloseTo(25, 5);
    expect(root.position.y).toBeCloseTo(2, 9);
    mixer.apply([]);
    expect(zDeg(arm)).toBeCloseTo(0, 9);
    expect(xDeg(leg)).toBeCloseTo(10, 5);
    expect(root.position.y).toBe(1);
  });

  it('überschreibt von unten nach oben – je Eigenschaft und nur, was der obere Clip bewegt', () => {
    const { scene, root, arm, leg, clips } = rig();
    const mixer = new ClipMixer(scene, clips);
    mixer.apply([
      { clip: 'A', time: 2, weight: 1 },
      { clip: 'B', time: 1, weight: 1 },
    ]);
    expect(zDeg(arm)).toBeCloseTo(-40, 5);
    // Bein und Position bewegt nur Clip A; sie bleiben trotz des voll gewichteten Clips B erhalten.
    expect(xDeg(leg)).toBeCloseTo(50, 5);
    expect(root.position.y).toBeCloseTo(3, 9);
    mixer.apply([
      { clip: 'A', time: 2, weight: 1 },
      { clip: 'B', time: 1, weight: 0.25 },
    ]);
    // 80° → −40° zu einem Viertel: 80 − 0,25 · 120 = 50°
    expect(zDeg(arm)).toBeCloseTo(50, 4);
    expect(xDeg(leg)).toBeCloseTo(50, 5);
  });

  it('mischt einen teilgewichteten Grundclip mit der Ruhepose und bleibt wiederholbar', () => {
    const { scene, root, arm, leg, clips } = rig();
    const mixer = new ClipMixer(scene, clips);
    mixer.apply([{ clip: 'A', time: 2, weight: 0.5 }]);
    expect(zDeg(arm)).toBeCloseTo(40, 4);
    expect(xDeg(leg)).toBeCloseTo(30, 4);
    expect(root.position.y).toBeCloseTo(2, 9);
    const first = [zDeg(arm), xDeg(leg), root.position.y];
    mixer.apply([{ clip: 'B', time: 0.3, weight: 1 }]);
    mixer.apply([{ clip: 'A', time: 2, weight: 0.5 }]);
    expect([zDeg(arm), xDeg(leg), root.position.y]).toEqual(first);
  });
});

describe('Asset-Instanz: Clips überblenden', () => {
  function build() {
    const scene = new Group();
    const root = new Bone();
    root.name = 'root';
    const a = new Bone();
    a.name = 'a';
    root.add(a);
    scene.add(root);
    const heben = new AnimationClip('Heben', 2, [new QuaternionKeyframeTrack('a.quaternion', [0, 2], [0, 0, 0, 1, ...quatFromEulerDeg(60, 0, 0)])]);
    const drehen = new AnimationClip('Drehen', 1, [new QuaternionKeyframeTrack('a.quaternion', [0, 1], [...quatFromEulerDeg(0, 90, 0), ...quatFromEulerDeg(0, 90, 0)])]);
    const template: AssetTemplate = { assetId: 'asset_test', scene, clips: [heben, drehen], bounds: new Box3(new Vector3(-1, 0, -1), new Vector3(1, 2, 1)) };
    const rigInfo = classifyRig(['root', 'a']);
    const asset: AssetRecord = {
      id: 'asset_test',
      name: 'Test',
      format: 'glb',
      rootFile: 'test.glb',
      files: [],
      size: [1, 1, 1],
      importScale: 1,
      importRotation: [0, 0, 0],
      rigClass: rigInfo.rigClass,
      humanoidMap: rigInfo.humanoidMap,
      boneNames: ['root', 'a'],
      clips: [
        { name: 'Heben', duration: 2, tracks: 1 },
        { name: 'Drehen', duration: 1, tracks: 1 },
      ],
      stats: { meshes: 0, triangles: 0, materials: 0, textures: 0, bones: 2 },
      thumbnail: null,
    } as unknown as AssetRecord;
    const doc = createEmptyProject();
    doc.assets[asset.id] = asset;
    const ctx = (node: AssetNode, time: number): SyncContext => ({ doc: { ...doc, nodes: { [node.id]: node } }, time, assets: { getTemplate: () => template }, quality: 'standard', shadows: true });
    return { asset, ctx };
  }
  const local = (object: AssetObject): Quat => {
    const q = object.getBone('a')!.quaternion;
    return [q.x, q.y, q.z, q.w];
  };
  const show = (object: AssetObject, node: AssetNode, ctx: SyncContext) => {
    if (object.needsUpdate(node, ctx)) object.apply(node, ctx);
    object.tick(ctx);
  };

  it('geht während der Einblendzeit weich vom Grundclip in den zweiten Clip über', () => {
    const { asset, ctx } = build();
    const node: AssetNode = {
      ...makeAssetInstance(asset),
      playback: makePlayback({ clip: 'Heben', loop: false }),
      clipLayers: [makeClipLayer({ clip: 'Drehen', start: 2, fadeIn: 1, loop: false })],
    };
    const object = new AssetObject(node);
    const from = quatFromEulerDeg(60, 0, 0);
    const to = quatFromEulerDeg(0, 90, 0);
    const total = quatAngleDeg(from, to);
    show(object, node, ctx(node, 1));
    expect(quatAngleDeg(local(object), quatFromEulerDeg(30, 0, 0))).toBeLessThan(1e-4);
    show(object, node, ctx(node, 2));
    expect(quatAngleDeg(local(object), from)).toBeLessThan(1e-4);
    show(object, node, ctx(node, 2.5));
    expect(quatAngleDeg(local(object), from)).toBeCloseTo(total / 2, 3);
    expect(quatAngleDeg(local(object), to)).toBeCloseTo(total / 2, 3);
    show(object, node, ctx(node, 3));
    expect(quatAngleDeg(local(object), to)).toBeLessThan(1e-4);
    // zurück in der Zeit: dasselbe Ergebnis wie beim ersten Mal
    show(object, node, ctx(node, 1));
    expect(quatAngleDeg(local(object), quatFromEulerDeg(30, 0, 0))).toBeLessThan(1e-4);
  });

  it('kombiniert Überblendung und manuelle Knochenpose', () => {
    const { asset, ctx } = build();
    const delta = quatFromEulerDeg(0, 0, 25);
    const node: AssetNode = {
      ...makeAssetInstance(asset),
      playback: makePlayback({ clip: 'Heben', loop: false }),
      clipLayers: [makeClipLayer({ clip: 'Drehen', start: 0, fadeIn: 0, loop: false, weight: 1 })],
      bonePose: { a: delta },
    };
    const object = new AssetObject(node);
    for (const t of [0.5, 1.5, 0.5]) {
      show(object, node, ctx(node, t));
      const base = object.getBoneBase('a')!;
      expect(quatAngleDeg([base.x, base.y, base.z, base.w], quatFromEulerDeg(0, 90, 0))).toBeLessThan(1e-4);
      const expected = new Bone().quaternion.set(...quatFromEulerDeg(0, 90, 0)).multiply(new Bone().quaternion.set(...delta));
      expect(quatAngleDeg(local(object), [expected.x, expected.y, expected.z, expected.w])).toBeLessThan(1e-4);
    }
  });
});
