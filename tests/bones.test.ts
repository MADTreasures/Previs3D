import { describe, expect, it } from 'vitest';
import { AnimationClip, Bone, Box3, Group, Quaternion, QuaternionKeyframeTrack, Vector3 } from 'three';
import type { AssetNode, AssetRecord, BonePose, Keyframe, ProjectDoc, Quat } from '../src/core/types';
import { SCHEMA_VERSION } from '../src/core/types';
import { createEmptyProject, makeAssetInstance } from '../src/core/defaults';
import { insertNode } from '../src/core/document';
import { quatAngleDeg, quatFromEulerDeg, quatMultiply } from '../src/core/math';
import { REQUIRED_HUMANOID_SLOTS, classifyRig } from '../src/core/assets/analyze';
import { blendBonePose, boneLayout, bonePoseEquals, checkHumanoidMap, cleanBonePose, getBoneRotation, isBonePose, slotOfBone, withBoneRotation } from '../src/core/assets/bones';
import { sampleKeys } from '../src/core/animation/interpolate';
import { channelsForNode, evaluateDocument, getEffectiveValue, upsertKey } from '../src/core/animation/tracks';
import { parseProject, serializeProject } from '../src/core/project/serialize';
import { AssetObject, type AssetTemplate, type SyncContext } from '../src/engine/nodes';

const X90 = quatFromEulerDeg(90, 0, 0);
const Y40 = quatFromEulerDeg(0, 40, 0);
const Z30 = quatFromEulerDeg(0, 0, 30);

function key(time: number, value: BonePose, interp: Keyframe['interp'] = 'linear'): Keyframe {
  return { id: `k${time}`, time, value, interp };
}

function record(boneNames: string[], overrides: Partial<AssetRecord> = {}): AssetRecord {
  const rig = classifyRig(boneNames);
  return {
    id: 'asset_test',
    name: 'Testfigur',
    format: 'glb',
    rootFile: 'test.glb',
    files: [],
    importScale: 1,
    importRotation: [0, 0, 0],
    rigClass: rig.rigClass,
    humanoidMap: rig.humanoidMap,
    boneNames,
    clips: [],
    stats: { meshes: 0, triangles: 0, materials: 0, textures: 0, bones: boneNames.length },
    size: [1, 1, 1],
    thumbnail: null,
    importedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

const MIXAMO = [
  'mixamorigHips',
  'mixamorigSpine',
  'mixamorigSpine1',
  'mixamorigSpine2',
  'mixamorigNeck',
  'mixamorigHead',
  'mixamorigLeftShoulder',
  'mixamorigLeftArm',
  'mixamorigLeftForeArm',
  'mixamorigLeftHand',
  'mixamorigRightShoulder',
  'mixamorigRightArm',
  'mixamorigRightForeArm',
  'mixamorigRightHand',
  'mixamorigLeftUpLeg',
  'mixamorigLeftLeg',
  'mixamorigLeftFoot',
  'mixamorigRightUpLeg',
  'mixamorigRightLeg',
  'mixamorigRightFoot',
];

describe('Knochenposen importierter Modelle', () => {
  it('speichert nur Drehungen mit Wirkung und normiert sie', () => {
    const pose = cleanBonePose({ a: [0, 0, 0, 1], b: [0, 0, 0, -1], c: [2, 0, 0, 2] });
    expect(Object.keys(pose)).toEqual(['c']);
    expect(Math.hypot(...pose.c)).toBeCloseTo(1, 12);
  });

  it('setzt, ersetzt und entfernt die Zusatzdrehung eines Knochens, ohne die Ausgangspose zu verändern', () => {
    const start: BonePose = { arm: X90 };
    const turned = withBoneRotation(start, 'head', Y40);
    expect(Object.keys(turned).sort()).toEqual(['arm', 'head']);
    expect(start).toEqual({ arm: X90 });
    const replaced = withBoneRotation(turned, 'arm', Z30);
    expect(quatAngleDeg(replaced.arm, Z30)).toBeLessThan(1e-6);
    const removed = withBoneRotation(replaced, 'arm', [0, 0, 0, 1]);
    expect(removed.arm).toBeUndefined();
    expect(getBoneRotation(removed, 'arm')).toEqual([0, 0, 0, 1]);
  });

  it('vergleicht Posen unabhängig vom Vorzeichen der Quaternion und von Einträgen ohne Wirkung', () => {
    const negated: Quat = [-X90[0], -X90[1], -X90[2], -X90[3]];
    expect(bonePoseEquals({ arm: X90 }, { arm: negated, leg: [0, 0, 0, 1] })).toBe(true);
    expect(bonePoseEquals({ arm: X90 }, { arm: Y40 })).toBe(false);
    expect(bonePoseEquals({ arm: X90 }, {})).toBe(false);
  });

  it('überblendet auch Posen mit unterschiedlichen Knochen (fehlender Knochen = unverändert)', () => {
    const half = blendBonePose({ arm: X90 }, { head: Y40 }, 0.5);
    expect(quatAngleDeg(half.arm, quatFromEulerDeg(45, 0, 0))).toBeLessThan(1e-4);
    expect(quatAngleDeg(half.head, quatFromEulerDeg(0, 20, 0))).toBeLessThan(1e-4);
    expect(blendBonePose({ arm: X90 }, { head: Y40 }, 0)).toEqual({ arm: X90 });
    expect(Object.keys(blendBonePose({ arm: X90 }, { head: Y40 }, 1))).toEqual(['head']);
  });

  it('erkennt gültige und ungültige Posendaten', () => {
    expect(isBonePose({})).toBe(true);
    expect(isBonePose({ arm: X90 })).toBe(true);
    expect(isBonePose({ arm: [0, 0, 1] })).toBe(false);
    expect(isBonePose({ arm: [0, 0, 0, Number.NaN] })).toBe(false);
    expect(isBonePose([X90])).toBe(false);
    expect(isBonePose(null)).toBe(false);
  });

  it('bildet eine feste, sortierte Knochenreihenfolge über mehrere Posen', () => {
    expect(boneLayout([{ b: X90 }, null, { a: Y40, c: Z30 }, undefined])).toEqual(['a', 'b', 'c']);
  });
});

describe('Animation der Knochenpose', () => {
  it('bietet den Kanal nur für importierte Modelle an', () => {
    const doc = createEmptyProject();
    const asset = record(MIXAMO);
    doc.assets[asset.id] = asset;
    const node = makeAssetInstance(asset);
    expect(channelsForNode(node)).toContain('bones');
    expect(node.bonePose).toEqual({});
  });

  it('hält Randwerte und interpoliert linear, weich und stufenweise', () => {
    const keys = [key(0, {}, 'linear'), key(1, { arm: X90 }, 'step'), key(2, { arm: Y40 }, 'smooth'), key(3, {}, 'linear')];
    expect(sampleKeys(keys, -1, 'bones')).toEqual({});
    const quarter = sampleKeys(keys, 0.25, 'bones') as BonePose;
    expect(quatAngleDeg(quarter.arm, quatFromEulerDeg(22.5, 0, 0))).toBeLessThan(1e-4);
    // Halten: bis unmittelbar vor dem nächsten Keyframe unverändert.
    expect(quatAngleDeg((sampleKeys(keys, 1.99, 'bones') as BonePose).arm, X90)).toBeLessThan(1e-6);
    // Weich: zur Hälfte der Zeit auch die Hälfte des Wegs, am Anfang langsamer als linear.
    const mid = sampleKeys(keys, 2.5, 'bones') as BonePose;
    expect(quatAngleDeg(mid.arm, quatFromEulerDeg(0, 20, 0))).toBeLessThan(1e-4);
    const early = sampleKeys(keys, 2.1, 'bones') as BonePose;
    expect(quatAngleDeg(early.arm, Y40)).toBeLessThan(40 * 0.1);
    expect(sampleKeys(keys, 5, 'bones')).toEqual({});
  });

  it('führt die fließende Kurve exakt durch die Keyframes, auch bei wechselnden Knochen', () => {
    const keys = [key(0, { arm: X90 }, 'spline'), key(1, { arm: Y40, head: Z30 }, 'spline'), key(2, { head: X90 }, 'spline'), key(3, {}, 'spline')];
    for (const k of keys) {
      const value = sampleKeys(keys, k.time, 'bones') as BonePose;
      expect(bonePoseEquals(value, k.value as BonePose, 1e-9)).toBe(true);
    }
    const between = sampleKeys(keys, 1.5, 'bones') as BonePose;
    expect(Math.hypot(...between.arm)).toBeCloseTo(1, 9);
    expect(Math.hypot(...between.head)).toBeCloseTo(1, 9);
    // Ohne Sprung: kurz vor und kurz nach einem Keyframe nahezu derselbe Wert.
    const before = sampleKeys(keys, 0.999, 'bones') as BonePose;
    const after = sampleKeys(keys, 1.001, 'bones') as BonePose;
    expect(quatAngleDeg(before.arm, after.arm)).toBeLessThan(0.5);
    expect(quatAngleDeg(getBoneRotation(before, 'head'), getBoneRotation(after, 'head'))).toBeLessThan(0.5);
  });

  it('wertet die Spur im Dokument aus und lässt den Grundwert unangetastet', () => {
    const doc = createEmptyProject();
    const asset = record(MIXAMO);
    doc.assets[asset.id] = asset;
    const node = makeAssetInstance(asset);
    node.bonePose = { mixamorigHead: Z30 };
    insertNode(doc, node);
    upsertKey(doc, node.id, 'bones', 0, {}, 'linear');
    upsertKey(doc, node.id, 'bones', 2, { mixamorigHead: Y40 }, 'linear');
    const at1 = evaluateDocument(doc, 1).nodes[node.id] as AssetNode;
    expect(quatAngleDeg(at1.bonePose.mixamorigHead, quatFromEulerDeg(0, 20, 0))).toBeLessThan(1e-4);
    expect((doc.nodes[node.id] as AssetNode).bonePose).toEqual({ mixamorigHead: Z30 });
    expect(getEffectiveValue(doc, node.id, 'bones', 2)).toEqual({ mixamorigHead: Y40 });
    // Gespeicherte Keyframes sind Kopien: spätere Änderungen an der Vorlage wirken nicht nach.
    const source: BonePose = { mixamorigHead: [...X90] as Quat };
    upsertKey(doc, node.id, 'bones', 3, source, 'linear');
    source.mixamorigHead[0] = 0;
    expect(quatAngleDeg((getEffectiveValue(doc, node.id, 'bones', 3) as BonePose).mixamorigHead, X90)).toBeLessThan(1e-6);
  });
});

describe('Projektformat mit Knochenposen', () => {
  function projectWithPose(): { doc: ProjectDoc; nodeId: string } {
    const doc = createEmptyProject();
    const asset = record(MIXAMO);
    doc.assets[asset.id] = asset;
    const node = makeAssetInstance(asset);
    node.bonePose = { mixamorigLeftArm: X90, mixamorigHead: Y40 };
    insertNode(doc, node);
    upsertKey(doc, node.id, 'bones', 0, { mixamorigHead: Y40 }, 'smooth');
    upsertKey(doc, node.id, 'bones', 1, { mixamorigHead: Z30, mixamorigNeck: X90 }, 'spline');
    return { doc, nodeId: node.id };
  }

  it('speichert und lädt Pose und Animationsspur verlustfrei', () => {
    const { doc, nodeId } = projectWithPose();
    const text = serializeProject(doc);
    const loaded = parseProject(text);
    expect(loaded.warnings).toEqual([]);
    const node = loaded.doc.nodes[nodeId] as AssetNode;
    expect(node.bonePose).toEqual({ mixamorigHead: Y40, mixamorigLeftArm: X90 });
    const track = Object.values(loaded.doc.tracks).find((t) => t.channel === 'bones')!;
    expect(track.keys.map((k) => k.interp)).toEqual(['smooth', 'spline']);
    expect(track.keys[1].value).toEqual({ mixamorigHead: Z30, mixamorigNeck: X90 });
    // Ein zweiter Speicherzyklus verändert nichts mehr.
    expect(serializeProject(loaded.doc)).toBe(serializeProject(parseProject(serializeProject(loaded.doc)).doc));
  });

  it('verwirft ungültige Einträge und Drehungen ohne Wirkung beim Einlesen', () => {
    const { doc, nodeId } = projectWithPose();
    const raw = JSON.parse(serializeProject(doc));
    raw.nodes[nodeId].bonePose = { a: [0, 0, 0, 1], b: 'x', c: [1, 2, 3], d: [0, 0, 0.5, 0.5] };
    const node = parseProject(raw).doc.nodes[nodeId] as AssetNode;
    expect(Object.keys(node.bonePose)).toEqual(['d']);
    expect(Math.hypot(...node.bonePose.d)).toBeCloseTo(1, 12);
  });

  it('hebt Projekte der Formatversion 1 an und ergänzt die leere Knochenpose', () => {
    const { doc, nodeId } = projectWithPose();
    const raw = JSON.parse(serializeProject(doc));
    raw.schemaVersion = 1;
    delete raw.nodes[nodeId].bonePose;
    raw.tracks = {};
    const loaded = parseProject(raw);
    expect(loaded.doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(2);
    expect(loaded.warnings.some((w) => /Formatversion 1 auf 2/.test(w))).toBe(true);
    expect((loaded.doc.nodes[nodeId] as AssetNode).bonePose).toEqual({});
  });
});

describe('Gelenkzuordnung von Hand', () => {
  it('bestätigt eine vollständige Zuordnung als Humanoid', () => {
    const auto = classifyRig(MIXAMO);
    const check = checkHumanoidMap(MIXAMO, auto.humanoidMap);
    expect(check.rigClass).toBe('humanoid');
    expect(check.missing).toEqual([]);
    expect(check.duplicates).toEqual({});
  });

  it('nennt fehlende Pflichtgelenke und verwirft unbekannte Knochen und Gelenke', () => {
    const check = checkHumanoidMap(MIXAMO, { hips: 'mixamorigHips', head: 'GibtEsNicht', unsinn: 'mixamorigHead' });
    expect(check.rigClass).toBe('unmapped');
    expect(check.humanoidMap).toEqual({ hips: 'mixamorigHips' });
    expect(check.missing).toEqual(REQUIRED_HUMANOID_SLOTS.filter((s) => s !== 'hips'));
  });

  it('macht ein unerkanntes Skelett durch Zuordnung von Hand zum Humanoid', () => {
    const bones = ['root', 'b1', 'b2', 'kopf', 'al1', 'al2', 'al3', 'ar1', 'ar2', 'ar3', 'bl1', 'bl2', 'bl3', 'br1', 'br2', 'br3'];
    expect(classifyRig(bones).rigClass).toBe('unmapped');
    const map = {
      hips: 'root',
      spine: 'b1',
      chest: 'b2',
      head: 'kopf',
      upperarm_l: 'al1',
      forearm_l: 'al2',
      hand_l: 'al3',
      upperarm_r: 'ar1',
      forearm_r: 'ar2',
      hand_r: 'ar3',
      thigh_l: 'bl1',
      shin_l: 'bl2',
      foot_l: 'bl3',
      thigh_r: 'br1',
      shin_r: 'br2',
      foot_r: 'br3',
    };
    const check = checkHumanoidMap(bones, map);
    expect(check.rigClass).toBe('humanoid');
    expect(slotOfBone({ humanoidMap: check.humanoidMap }, 'al2')).toBe('forearm_l');
    expect(slotOfBone({ humanoidMap: check.humanoidMap }, 'unbekannt')).toBeNull();
    // Ein fehlendes Pflichtgelenk genügt, damit die Einordnung zurückfällt.
    const incomplete = checkHumanoidMap(bones, { ...map, foot_r: null });
    expect(incomplete.rigClass).toBe('unmapped');
    expect(incomplete.missing).toEqual(['foot_r']);
  });

  it('lehnt doppelt vergebene Knochen ab – außer Wirbelsäule und Brustkorb auf demselben Knochen', () => {
    const auto = classifyRig(MIXAMO).humanoidMap;
    const doubled = checkHumanoidMap(MIXAMO, { ...auto, hand_r: auto.hand_l });
    expect(doubled.rigClass).toBe('unmapped');
    expect(doubled.duplicates).toEqual({ mixamorigLeftHand: ['hand_l', 'hand_r'] });
    const oneTorsoBone = checkHumanoidMap(MIXAMO, { ...auto, chest: auto.spine });
    expect(oneTorsoBone.rigClass).toBe('humanoid');
    expect(oneTorsoBone.duplicates).toEqual({});
  });

  it('meldet Modelle ohne Knochen als „ohne Skelett“', () => {
    expect(checkHumanoidMap([], { hips: 'x' })).toEqual({ rigClass: 'none', humanoidMap: {}, missing: [], duplicates: {} });
  });
});

describe('Asset-Instanz: Pose über Ruhepose und Clip', () => {
  const REST_A = quatFromEulerDeg(0, 0, 20);
  const CLIP_END = quatFromEulerDeg(60, 0, 0);

  function build(): { template: AssetTemplate; asset: AssetRecord; ctx: (node: AssetNode, time: number) => SyncContext; doc: ProjectDoc } {
    const scene = new Group();
    const root = new Bone();
    root.name = 'root';
    const a = new Bone();
    a.name = 'a';
    a.position.set(0, 1, 0);
    a.quaternion.set(REST_A[0], REST_A[1], REST_A[2], REST_A[3]);
    const b = new Bone();
    b.name = 'b';
    b.position.set(0, 1, 0);
    root.add(a);
    a.add(b);
    scene.add(root);
    const clip = new AnimationClip('Heben', 2, [new QuaternionKeyframeTrack('a.quaternion', [0, 2], [0, 0, 0, 1, ...CLIP_END])]);
    const template: AssetTemplate = { assetId: 'asset_test', scene, clips: [clip], bounds: new Box3(new Vector3(-1, 0, -1), new Vector3(1, 2, 1)) };
    const asset = record(['root', 'a', 'b'], { clips: [{ name: 'Heben', duration: 2, tracks: 1 }] });
    const doc = createEmptyProject();
    doc.assets[asset.id] = asset;
    const ctx = (node: AssetNode, time: number): SyncContext => ({ doc: { ...doc, nodes: { [node.id]: node } }, time, assets: { getTemplate: () => template }, quality: 'standard', shadows: true });
    return { template, asset, ctx, doc };
  }

  function local(object: AssetObject, name: string): Quat {
    const q = object.getBone(name)!.quaternion;
    return [q.x, q.y, q.z, q.w];
  }

  function show(object: AssetObject, node: AssetNode, ctx: SyncContext): void {
    if (object.needsUpdate(node, ctx)) object.apply(node, ctx);
    object.tick(ctx);
  }

  it('dreht Knochen zusätzlich zur Ruhepose und summiert bei wiederholtem Abgleich nichts auf', () => {
    const { asset, ctx } = build();
    const node: AssetNode = { ...makeAssetInstance(asset), playback: { clip: null, start: 0, speed: 1, loop: false }, bonePose: { a: Y40, b: X90 } };
    const object = new AssetObject(node);
    for (let i = 0; i < 4; i++) show(object, node, ctx(node, 0));
    expect(quatAngleDeg(local(object, 'a'), quatMultiply(REST_A, Y40))).toBeLessThan(1e-4);
    expect(quatAngleDeg(local(object, 'b'), X90)).toBeLessThan(1e-4);
    expect(quatAngleDeg(local(object, 'root'), [0, 0, 0, 1])).toBeLessThan(1e-9);
    const base = object.getBoneBase('a')!;
    expect(quatAngleDeg([base.x, base.y, base.z, base.w], REST_A)).toBeLessThan(1e-6);
  });

  it('nimmt die Zusatzdrehung wieder zurück, sobald sie aus der Pose entfernt wird', () => {
    const { asset, ctx } = build();
    const posed: AssetNode = { ...makeAssetInstance(asset), playback: { clip: null, start: 0, speed: 1, loop: false }, bonePose: { a: Y40 } };
    const object = new AssetObject(posed);
    show(object, posed, ctx(posed, 0));
    const cleared: AssetNode = { ...posed, bonePose: {} };
    show(object, cleared, ctx(cleared, 0));
    expect(quatAngleDeg(local(object, 'a'), REST_A)).toBeLessThan(1e-6);
  });

  it('legt die Pose über den Animationsclip – an jedem Zeitpunkt, auch bei mehrfachem Abgleich derselben Zeit', () => {
    const { asset, ctx } = build();
    const node: AssetNode = { ...makeAssetInstance(asset), playback: { clip: 'Heben', start: 0, speed: 1, loop: false }, bonePose: { a: Y40 } };
    const object = new AssetObject(node);
    const clipAt = (t: number): Quat => {
      const q = new Quaternion().slerpQuaternions(new Quaternion(), new Quaternion(CLIP_END[0], CLIP_END[1], CLIP_END[2], CLIP_END[3]), t / 2);
      return [q.x, q.y, q.z, q.w];
    };
    for (const time of [0, 0.5, 0.5, 0.5, 1.25, 2, 1, 1, 0]) {
      show(object, node, ctx(node, time));
      expect(quatAngleDeg(local(object, 'a'), quatMultiply(clipAt(time), Y40))).toBeLessThan(1e-3);
      const base = object.getBoneBase('a')!;
      expect(quatAngleDeg([base.x, base.y, base.z, base.w], clipAt(time))).toBeLessThan(1e-3);
    }
    // Ohne Pose liefert derselbe Zeitpunkt wieder genau den Clip.
    const plain: AssetNode = { ...node, bonePose: {} };
    show(object, plain, ctx(plain, 1));
    expect(quatAngleDeg(local(object, 'a'), clipAt(1))).toBeLessThan(1e-3);
  });

  it('kehrt nach dem Abschalten des Clips zur Ruhepose zurück – nicht zu einer posierten Stellung', () => {
    const { asset, ctx } = build();
    const withClip: AssetNode = { ...makeAssetInstance(asset), playback: { clip: 'Heben', start: 0, speed: 1, loop: false }, bonePose: { a: Y40 } };
    const object = new AssetObject(withClip);
    show(object, withClip, ctx(withClip, 2));
    const noClip: AssetNode = { ...withClip, playback: { ...withClip.playback, clip: null } };
    show(object, noClip, ctx(noClip, 2));
    expect(quatAngleDeg(local(object, 'a'), quatMultiply(REST_A, Y40))).toBeLessThan(1e-4);
    const rest: AssetNode = { ...noClip, bonePose: {} };
    show(object, rest, ctx(rest, 2));
    expect(quatAngleDeg(local(object, 'a'), REST_A)).toBeLessThan(1e-6);
    // Und wieder zurück zum Clip: Die gemerkte Ruhepose ist unverändert.
    show(object, withClip, ctx(withClip, 0));
    expect(quatAngleDeg(local(object, 'a'), Y40)).toBeLessThan(1e-3);
  });

  it('liefert die Knochen mit ihrem Elternknochen und überspringt unbekannte Namen', () => {
    const { asset, ctx } = build();
    const node = makeAssetInstance(asset);
    const object = new AssetObject(node);
    show(object, node, ctx(node, 0));
    const names = ['root', 'a', 'gibt-es-nicht', 'b'];
    const bones = object.getSkeleton(names);
    expect(bones.map((x) => x.name)).toEqual(['root', 'a', 'b']);
    expect(bones[0].parent).toBeNull();
    expect(bones[1].parent).toBe(bones[0].object);
    expect(bones[2].parent).toBe(bones[1].object);
    expect(object.getSkeleton(names)).toBe(bones);
  });
});
