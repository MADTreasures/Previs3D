import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import type { FigureNode, ProjectDoc } from '../src/core/types';
import { createEmptyProject, makeCamera, makeFigure, makeGroup, makePrimitive, makeProp } from '../src/core/defaults';
import {
  duplicateNodes,
  getDescendants,
  getWorldMatrix,
  groupNodes,
  insertNode,
  orderedNodeIds,
  removeNodes,
  reparentNode,
  topLevelIds,
  ungroupNode,
  uniqueName,
} from '../src/core/document';
import { findTrack, upsertKey } from '../src/core/animation/tracks';
import { getPresetPose } from '../src/core/figure/presets';
import { quatFromEulerDeg } from '../src/core/math';

function worldPos(doc: ProjectDoc, id: string): Vector3 {
  return new Vector3().setFromMatrixPosition(getWorldMatrix(doc, id));
}

function expectMatrixClose(a: Matrix4, b: Matrix4): void {
  for (let i = 0; i < 16; i++) expect(a.elements[i]).toBeCloseTo(b.elements[i], 6);
}

describe('Szenenbaum', () => {
  it('nimmt beliebig viele Elemente ohne feste Plätze auf', () => {
    const doc = createEmptyProject();
    for (let i = 0; i < 6; i++) insertNode(doc, makeFigure(`Figur ${i + 1}`));
    for (let i = 0; i < 20; i++) insertNode(doc, makePrimitive('box', `Objekt ${i + 1}`));
    for (let i = 0; i < 40; i++) insertNode(doc, makeFigure(`Statist ${i + 1}`));
    expect(Object.keys(doc.nodes).length).toBe(66);
    expect(new Set(Object.keys(doc.nodes)).size).toBe(66);
    expect(orderedNodeIds(doc).length).toBe(66);
  });

  it('vergibt eindeutige Namen', () => {
    const doc = createEmptyProject();
    insertNode(doc, makeFigure('Figur'));
    expect(uniqueName(doc, 'Figur')).toBe('Figur 2');
    insertNode(doc, makeFigure('Figur 2'));
    expect(uniqueName(doc, 'Figur')).toBe('Figur 3');
    expect(uniqueName(doc, 'Tisch')).toBe('Tisch');
  });

  it('dupliziert Figuren mit vollständig unabhängiger Pose', () => {
    const doc = createEmptyProject();
    const figure = makeFigure();
    insertNode(doc, figure);
    const [copyId] = duplicateNodes(doc, [figure.id]);
    const copy = doc.nodes[copyId] as FigureNode;
    expect(copy.id).not.toBe(figure.id);
    expect(copy.pose).not.toBe(doc.nodes[figure.id].type === 'figure' ? (doc.nodes[figure.id] as FigureNode).pose : null);

    copy.pose = getPresetPose('run');
    copy.pose.rootOffset[1] = 0.5;
    copy.material.color = '#ff0000';
    copy.proportions.height = 2;
    const original = doc.nodes[figure.id] as FigureNode;
    expect(original.pose).toEqual(figure.pose);
    expect(original.material.color).not.toBe('#ff0000');
    expect(original.proportions.height).toBe(1.75);
  });

  it('dupliziert Gruppen samt Inhalt und Animation mit neuen IDs', () => {
    const doc = createEmptyProject();
    const group = makeGroup();
    const a = makePrimitive('box');
    const b = makeProp('chair');
    insertNode(doc, group);
    insertNode(doc, a, group.id);
    insertNode(doc, b, group.id);
    upsertKey(doc, a.id, 'position', 0, [0, 0, 0]);
    upsertKey(doc, a.id, 'position', 1, [1, 0, 0]);

    const [copyId] = duplicateNodes(doc, [group.id, a.id]);
    const copy = doc.nodes[copyId];
    expect(copy.children.length).toBe(2);
    expect(copy.children).not.toContain(a.id);
    const copiedBox = copy.children.map((id) => doc.nodes[id]).find((n) => n.type === 'primitive')!;
    expect(copiedBox.parentId).toBe(copyId);
    const copiedTrack = findTrack({ ...doc, tracks: { ...doc.tracks } }, copiedBox.id, 'position')!;
    expect(copiedTrack.keys.length).toBe(2);
    expect(copiedTrack.keys[0].id).not.toBe(Object.values(doc.tracks).find((t) => t.nodeId === a.id)!.keys[0].id);
    expect(doc.rootIds).toEqual([group.id, copyId]);
  });

  it('entfernt Elemente mit Nachfahren, Spuren und Verweisen', () => {
    const doc = createEmptyProject();
    const group = makeGroup();
    const cam = makeCamera();
    const box = makePrimitive('box');
    insertNode(doc, group);
    insertNode(doc, cam, group.id);
    insertNode(doc, box);
    doc.activeCameraId = cam.id;
    doc.exportSettings.mask.layers.push({ id: 'm1', name: 'Maske', nodeIds: [cam.id, box.id] });
    upsertKey(doc, cam.id, 'fov', 0, 40);

    const removed = removeNodes(doc, [group.id]);
    expect(removed.sort()).toEqual([cam.id, group.id].sort());
    expect(doc.nodes[cam.id]).toBeUndefined();
    expect(Object.keys(doc.tracks).length).toBe(0);
    expect(doc.activeCameraId).toBeNull();
    expect(doc.exportSettings.mask.layers[0].nodeIds).toEqual([box.id]);
    expect(doc.rootIds).toEqual([box.id]);
  });

  it('filtert Elemente heraus, deren Vorfahre ebenfalls ausgewählt ist', () => {
    const doc = createEmptyProject();
    const group = makeGroup();
    const child = makePrimitive('sphere');
    const other = makePrimitive('cone');
    insertNode(doc, group);
    insertNode(doc, child, group.id);
    insertNode(doc, other);
    expect(topLevelIds(doc, [child.id, group.id, other.id])).toEqual([group.id, other.id]);
    expect(getDescendants(doc, group.id)).toEqual([child.id]);
  });
});

describe('Gruppieren und Auflösen', () => {
  function build() {
    const doc = createEmptyProject();
    const a = makePrimitive('box');
    const b = makePrimitive('sphere');
    a.transform.position = [2, 0.5, -1];
    a.transform.rotation = quatFromEulerDeg(0, 45, 0);
    b.transform.position = [-3, 1, 4];
    b.transform.scale = [2, 2, 2];
    insertNode(doc, a);
    insertNode(doc, b);
    return { doc, a, b };
  }

  it('erhält beim Gruppieren die Lage aller Elemente in der Welt', () => {
    const { doc, a, b } = build();
    const before = [getWorldMatrix(doc, a.id), getWorldMatrix(doc, b.id)];
    const groupId = groupNodes(doc, [a.id, b.id])!;
    expect(doc.nodes[groupId].children).toEqual([a.id, b.id]);
    expect(doc.rootIds).toEqual([groupId]);
    expectMatrixClose(getWorldMatrix(doc, a.id), before[0]);
    expectMatrixClose(getWorldMatrix(doc, b.id), before[1]);
    // Der Gruppenursprung liegt in der Mitte.
    expect(worldPos(doc, groupId).x).toBeCloseTo(-0.5, 6);
  });

  it('erhält die Lage auch beim Auflösen einer gedrehten und skalierten Gruppe', () => {
    const { doc, a, b } = build();
    const groupId = groupNodes(doc, [a.id, b.id])!;
    doc.nodes[groupId].transform.rotation = quatFromEulerDeg(0, 90, 0);
    doc.nodes[groupId].transform.scale = [2, 2, 2];
    doc.nodes[groupId].transform.position = [10, 0, 0];
    const before = [getWorldMatrix(doc, a.id), getWorldMatrix(doc, b.id)];
    const children = ungroupNode(doc, groupId);
    expect(children).toEqual([a.id, b.id]);
    expect(doc.nodes[groupId]).toBeUndefined();
    expect(doc.rootIds).toEqual([a.id, b.id]);
    expectMatrixClose(getWorldMatrix(doc, a.id), before[0]);
    expectMatrixClose(getWorldMatrix(doc, b.id), before[1]);
  });

  it('rechnet Positions-Keyframes beim Gruppieren in den neuen Elternraum um', () => {
    const { doc, a, b } = build();
    upsertKey(doc, a.id, 'position', 0, [2, 0.5, -1]);
    upsertKey(doc, a.id, 'position', 1, [6, 0.5, -1]);
    const groupId = groupNodes(doc, [a.id, b.id])!;
    const groupPos = worldPos(doc, groupId);
    const keys = Object.values(doc.tracks).find((t) => t.nodeId === a.id)!.keys;
    expect((keys[1].value as number[])[0] + groupPos.x).toBeCloseTo(6, 6);
  });

  it('verhindert, dass ein Element in sich selbst verschoben wird', () => {
    const { doc, a, b } = build();
    const groupId = groupNodes(doc, [a.id, b.id])!;
    expect(reparentNode(doc, groupId, a.id)).toBe(false);
    expect(reparentNode(doc, groupId, groupId)).toBe(false);
    expect(doc.nodes[groupId].parentId).toBeNull();
  });
});
