import { describe, expect, it } from 'vitest';
import type { Keyframe, Pose, ProjectDoc, Quat, Vec3 } from '../src/core/types';
import { createEmptyProject, makeCamera, makeFigure, makePrimitive } from '../src/core/defaults';
import { insertNode } from '../src/core/document';
import { easeInOut, findSegment, sampleKeys } from '../src/core/animation/interpolate';
import {
  channelKey,
  copyKeys,
  evaluateTracks,
  findTrack,
  getEffectiveValue,
  moveKeys,
  pasteKeys,
  removeKeys,
  sampleTrack,
  upsertKey,
} from '../src/core/animation/tracks';
import {
  clipLocalTime,
  frameFileName,
  frameToTime,
  resolveExportFrames,
  timeToFrame,
  totalFrames,
} from '../src/core/timeline';
import { quatAngleDeg, quatFromEulerDeg } from '../src/core/math';
import { getPresetPose } from '../src/core/figure/presets';

const key = (time: number, value: Keyframe['value'], interp: Keyframe['interp'] = 'linear'): Keyframe => ({
  id: `k${time}`,
  time,
  value,
  interp,
});

describe('Frame- und Zeitkonventionen', () => {
  it('ergibt bei 5 s und 24 fps genau 120 Frames (0 … 119)', () => {
    const timeline = { duration: 5, fps: 24, loop: true };
    expect(totalFrames(timeline)).toBe(120);
    const range = resolveExportFrames(timeline, { mode: 'all', startFrame: 0, endFrame: 0 }, 0);
    expect(range.frames.length).toBe(120);
    expect(range.first).toBe(0);
    expect(range.last).toBe(119);
    expect(frameToTime(119, 24)).toBeCloseTo(4.958333, 6);
  });

  it('bildet Frames exakt und umkehrbar auf Zeiten ab', () => {
    for (const fps of [12, 24, 25, 30, 60]) {
      for (let f = 0; f < 600; f++) expect(timeToFrame(frameToTime(f, fps), fps)).toBe(f);
    }
  });

  it('begrenzt eigene Exportbereiche auf die Timeline', () => {
    const timeline = { duration: 2, fps: 30, loop: false };
    const r = resolveExportFrames(timeline, { mode: 'custom', startFrame: 10, endFrame: 500 }, 0);
    expect(r.first).toBe(10);
    expect(r.last).toBe(59);
    expect(r.frames.length).toBe(50);
    expect(resolveExportFrames(timeline, { mode: 'current', startFrame: 0, endFrame: 0 }, 17).frames).toEqual([17]);
  });

  it('erzeugt eindeutig sortierbare Dateinamen', () => {
    expect(frameFileName(0)).toBe('frame_000000');
    expect(frameFileName(119)).toBe('frame_000119');
    const names = [5, 100, 12, 1000, 0].map(frameFileName);
    expect([...names].sort()).toEqual([0, 5, 12, 100, 1000].map(frameFileName));
  });
});

describe('Interpolation', () => {
  it('hält vor dem ersten und nach dem letzten Keyframe den Randwert', () => {
    const keys = [key(1, 10), key(2, 20)];
    expect(sampleKeys(keys, 0, 'number')).toBe(10);
    expect(sampleKeys(keys, 5, 'number')).toBe(20);
    expect(sampleKeys([], 1, 'number')).toBeUndefined();
  });

  it('trifft jeden Keyframe exakt', () => {
    const keys = [key(0, [0, 0, 0] as Vec3, 'spline'), key(1, [1, 2, 3] as Vec3, 'spline'), key(2.5, [4, 0, -1] as Vec3, 'smooth'), key(4, [0, 0, 0] as Vec3)];
    for (const k of keys) expect(sampleKeys(keys, k.time, 'vec3')).toEqual(k.value);
  });

  it('interpoliert linear mit konstanter Geschwindigkeit', () => {
    const keys = [key(0, 0), key(4, 8)];
    expect(sampleKeys(keys, 1, 'number')).toBeCloseTo(2, 12);
    expect(sampleKeys(keys, 3, 'number')).toBeCloseTo(6, 12);
  });

  it('fährt bei "weich" sanft an und bremst sanft ab', () => {
    const keys = [key(0, 0, 'smooth'), key(1, 1)];
    const early = sampleKeys(keys, 0.1, 'number') as number;
    const mid = sampleKeys(keys, 0.5, 'number') as number;
    expect(early).toBeLessThan(0.05);
    expect(mid).toBeCloseTo(0.5, 12);
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
  });

  it('hält den Wert bei "halten" bis zum nächsten Keyframe', () => {
    const keys = [key(0, 1, 'step'), key(1, 5)];
    expect(sampleKeys(keys, 0.999, 'number')).toBe(1);
    expect(sampleKeys(keys, 1, 'number')).toBe(5);
  });

  it('läuft bei "fließend" ohne Halt durch Zwischen-Keyframes', () => {
    const keys = [key(0, 0, 'spline'), key(1, 1, 'spline'), key(2, 2, 'spline'), key(3, 3)];
    const eps = 1e-4;
    const before = ((sampleKeys(keys, 1, 'number') as number) - (sampleKeys(keys, 1 - eps, 'number') as number)) / eps;
    const after = ((sampleKeys(keys, 1 + eps, 'number') as number) - (sampleKeys(keys, 1, 'number') as number)) / eps;
    expect(before).toBeGreaterThan(0.5);
    expect(Math.abs(before - after)).toBeLessThan(0.01);
    // Am Anfang der Kurve startet die Bewegung aus der Ruhe.
    const start = (sampleKeys(keys, eps, 'number') as number) / eps;
    expect(start).toBeLessThan(0.01);
  });

  it('dreht auf dem kürzesten Weg, auch wenn ein Keyframe als −q gespeichert ist', () => {
    const a = quatFromEulerDeg(0, 170, 0);
    const b = quatFromEulerDeg(0, -170, 0);
    const negated: Quat = [-b[0], -b[1], -b[2], -b[3]];
    for (const interp of ['linear', 'smooth', 'spline'] as const) {
      for (const target of [b, negated]) {
        const keys = [key(0, a, interp), key(1, target)];
        let previous = a;
        for (let i = 1; i <= 20; i++) {
          const q = sampleKeys(keys, i / 20, 'quat') as Quat;
          expect(Math.hypot(...q)).toBeCloseTo(1, 9);
          // 20° Gesamtweg in 20 Schritten: kein Sprung, kein Umweg über 340°.
          expect(quatAngleDeg(previous, q)).toBeLessThan(3.1);
          previous = q;
        }
        expect(quatAngleDeg(sampleKeys(keys, 0.5, 'quat') as Quat, quatFromEulerDeg(0, 180, 0))).toBeLessThan(0.01);
      }
    }
  });

  it('überblendet Posen je Gelenk und liefert normierte Rotationen', () => {
    const a = getPresetPose('stand');
    const b = getPresetPose('run');
    for (const interp of ['linear', 'smooth', 'spline'] as const) {
      const keys = [key(0, a, interp), key(1, b, interp), key(2, a)];
      const pose = sampleKeys(keys, 0.37, 'pose') as Pose;
      for (const q of Object.values(pose.joints)) expect(Math.hypot(...q!)).toBeCloseTo(1, 9);
      expect(pose.rootOffset.every(Number.isFinite)).toBe(true);
    }
  });

  it('findet den richtigen Abschnitt', () => {
    const keys = [key(0, 0), key(1, 0), key(2, 0), key(5, 0)];
    expect(findSegment(keys, -1)).toBe(-1);
    expect(findSegment(keys, 0)).toBe(0);
    expect(findSegment(keys, 1.5)).toBe(1);
    expect(findSegment(keys, 2)).toBe(2);
    expect(findSegment(keys, 99)).toBe(3);
  });
});

function sceneWithCube(): { doc: ProjectDoc; cubeId: string } {
  const doc = createEmptyProject();
  const cube = makePrimitive('box');
  insertNode(doc, cube);
  return { doc, cubeId: cube.id };
}

describe('Framegenaue Auswertung', () => {
  it('liefert für denselben Zeitpunkt immer dasselbe Ergebnis, unabhängig von der Abfragereihenfolge', () => {
    const { doc, cubeId } = sceneWithCube();
    upsertKey(doc, cubeId, 'position', 0, [0, 0, 0], 'spline');
    upsertKey(doc, cubeId, 'position', 2, [4, 1, 0], 'spline');
    upsertKey(doc, cubeId, 'position', 5, [0, 2, 3], 'smooth');
    upsertKey(doc, cubeId, 'rotation', 0, quatFromEulerDeg(0, 0, 0), 'linear');
    upsertKey(doc, cubeId, 'rotation', 5, quatFromEulerDeg(0, 270, 30), 'linear');

    const forward: string[] = [];
    for (let f = 0; f < 120; f++) forward.push(JSON.stringify([...evaluateTracks(doc, frameToTime(f, 24)).entries()]));
    // Rückwärts und mit "Vorschau-Zwischenschritten" dazwischen – wie bei ruckelnder Wiedergabe.
    for (let f = 119; f >= 0; f--) {
      evaluateTracks(doc, frameToTime(f, 24) + 0.0137);
      expect(JSON.stringify([...evaluateTracks(doc, frameToTime(f, 24)).entries()])).toBe(forward[f]);
    }
  });

  it('wertet Keyframes exakt auf ihrem Frame aus', () => {
    const { doc, cubeId } = sceneWithCube();
    upsertKey(doc, cubeId, 'position', frameToTime(12, 24), [1, 2, 3]);
    upsertKey(doc, cubeId, 'position', frameToTime(36, 24), [7, 8, 9]);
    expect(evaluateTracks(doc, frameToTime(12, 24)).get(cubeId)!.position).toEqual([1, 2, 3]);
    expect(evaluateTracks(doc, frameToTime(36, 24)).get(cubeId)!.position).toEqual([7, 8, 9]);
  });

  it('gibt ungespeicherten Änderungen Vorrang vor der Animation', () => {
    const { doc, cubeId } = sceneWithCube();
    upsertKey(doc, cubeId, 'position', 0, [0, 0, 0]);
    upsertKey(doc, cubeId, 'position', 1, [2, 0, 0]);
    const pending = { [channelKey(cubeId, 'position')]: [9, 9, 9] as Vec3 };
    expect(getEffectiveValue(doc, cubeId, 'position', 0.5, pending)).toEqual([9, 9, 9]);
    expect((getEffectiveValue(doc, cubeId, 'position', 0.5) as Vec3)[0]).toBeCloseTo(1, 9);
    expect(getEffectiveValue(doc, cubeId, 'scale', 0.5)).toEqual([1, 1, 1]);
  });

  it('animiert Kamera-Sichtfeld und Figurenpose', () => {
    const doc = createEmptyProject();
    const cam = makeCamera();
    const fig = makeFigure();
    insertNode(doc, cam);
    insertNode(doc, fig);
    upsertKey(doc, cam.id, 'fov', 0, 30, 'linear');
    upsertKey(doc, cam.id, 'fov', 1, 60, 'linear');
    upsertKey(doc, fig.id, 'pose', 0, getPresetPose('stand'));
    upsertKey(doc, fig.id, 'pose', 1, getPresetPose('wave'));
    const state = evaluateTracks(doc, 0.5);
    expect(state.get(cam.id)!.fov).toBeCloseTo(45, 9);
    expect((state.get(fig.id)!.pose as Pose).joints.upperarm_r).toBeDefined();
  });
});

describe('Keyframes bearbeiten', () => {
  it('ersetzt einen Keyframe am selben Frame, statt einen zweiten anzulegen', () => {
    const { doc, cubeId } = sceneWithCube();
    const a = upsertKey(doc, cubeId, 'position', 0.5, [1, 0, 0]);
    const b = upsertKey(doc, cubeId, 'position', 0.5 + 1e-5, [2, 0, 0]);
    expect(a).toBe(b);
    expect(findTrack(doc, cubeId, 'position')!.keys.length).toBe(1);
    expect(findTrack(doc, cubeId, 'position')!.keys[0].value).toEqual([2, 0, 0]);
  });

  it('hält Keyframes nach Zeit sortiert und speichert Kopien der Werte', () => {
    const { doc, cubeId } = sceneWithCube();
    const value: Vec3 = [1, 1, 1];
    upsertKey(doc, cubeId, 'position', 2, value);
    upsertKey(doc, cubeId, 'position', 0, [0, 0, 0]);
    upsertKey(doc, cubeId, 'position', 1, [5, 5, 5]);
    value[0] = 99;
    const keys = findTrack(doc, cubeId, 'position')!.keys;
    expect(keys.map((k) => k.time)).toEqual([0, 1, 2]);
    expect(keys[2].value).toEqual([1, 1, 1]);
  });

  it('verschiebt, kopiert und löscht Keyframes', () => {
    const { doc, cubeId } = sceneWithCube();
    const k0 = upsertKey(doc, cubeId, 'position', 0, [0, 0, 0]);
    const k1 = upsertKey(doc, cubeId, 'position', 1, [1, 0, 0]);
    moveKeys(doc, [k1], 0.5);
    expect(sampleTrack(findTrack(doc, cubeId, 'position')!, 1.5)).toEqual([1, 0, 0]);

    const copied = copyKeys(doc, [k0, k1]);
    const pasted = pasteKeys(doc, copied, 3);
    expect(pasted.length).toBe(2);
    const track = findTrack(doc, cubeId, 'position')!;
    expect(track.keys.map((k) => k.time)).toEqual([0, 1.5, 3, 4.5]);

    expect(removeKeys(doc, track.keys.map((k) => k.id))).toBe(4);
    expect(findTrack(doc, cubeId, 'position')).toBeUndefined();
  });

  it('ersetzt beim Verschieben einen vorhandenen Keyframe am Zielzeitpunkt', () => {
    const { doc, cubeId } = sceneWithCube();
    upsertKey(doc, cubeId, 'position', 0, [0, 0, 0]);
    const moving = upsertKey(doc, cubeId, 'position', 1, [1, 0, 0]);
    upsertKey(doc, cubeId, 'position', 2, [2, 0, 0]);
    moveKeys(doc, [moving], 1);
    const keys = findTrack(doc, cubeId, 'position')!.keys;
    expect(keys.length).toBe(2);
    expect(keys[1].value).toEqual([1, 0, 0]);
  });
});

describe('Importierte Clips auf der Timeline', () => {
  const base = { clip: 'Walk', start: 1, speed: 1, loop: false };

  it('steht vor der Startzeit auf dem ersten Bild', () => {
    expect(clipLocalTime(base, 2, 0)).toBe(0);
    expect(clipLocalTime(base, 2, 1)).toBe(0);
  });

  it('läuft ab der Startzeit mit der eingestellten Geschwindigkeit', () => {
    expect(clipLocalTime(base, 2, 1.5)).toBeCloseTo(0.5, 12);
    expect(clipLocalTime({ ...base, speed: 2 }, 2, 1.5)).toBeCloseTo(1, 12);
    expect(clipLocalTime({ ...base, speed: 0.5 }, 2, 3)).toBeCloseTo(1, 12);
  });

  it('bleibt ohne Loop auf dem letzten Bild stehen', () => {
    expect(clipLocalTime(base, 2, 3)).toBe(2);
    expect(clipLocalTime(base, 2, 100)).toBe(2);
  });

  it('wiederholt sich mit Loop nach jeder Clip-Dauer', () => {
    const loop = { ...base, loop: true };
    expect(clipLocalTime(loop, 2, 3.5)).toBeCloseTo(0.5, 12);
    expect(clipLocalTime(loop, 2, 7.25)).toBeCloseTo(0.25, 12);
    expect(clipLocalTime(loop, 2, 3)).toBe(0);
  });

  it('liefert für jeden Export-Frame denselben Wert wie beim Scrubbing', () => {
    const loop = { clip: 'A', start: 0.25, speed: 1.5, loop: true };
    const direct = Array.from({ length: 120 }, (_, f) => clipLocalTime(loop, 0.8, frameToTime(f, 24)));
    const shuffled = [...direct.keys()].sort((a, b) => ((a * 7919) % 120) - ((b * 7919) % 120));
    for (const f of shuffled) expect(clipLocalTime(loop, 0.8, frameToTime(f, 24))).toBe(direct[f]);
    for (const t of direct) expect(t).toBeGreaterThanOrEqual(0);
    for (const t of direct) expect(t).toBeLessThan(0.8);
  });
});
