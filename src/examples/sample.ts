import type { ChannelId, ChannelValue, Interpolation, ProjectDoc, SceneNode } from '../core/types';
import { createEmptyProject, makeCamera, makeFigure, makeLight, makePrimitive, makeProp } from '../core/defaults';
import { insertNode } from '../core/document';
import { lookAtQuat, quatFromEulerDeg, focalLengthToFov } from '../core/math';
import { upsertKey } from '../core/animation/tracks';
import { mirrorPose } from '../core/figure/pose';
import { resolvePreset } from '../core/figure/presets';
import { ID_PREFIX, newId } from '../core/ids';

function add<T extends SceneNode>(doc: ProjectDoc, node: T, parentId: string | null = null): T {
  insertNode(doc, node, parentId);
  return node;
}

function key(doc: ProjectDoc, nodeId: string, channel: ChannelId, time: number, value: ChannelValue, interp: Interpolation): void {
  upsertKey(doc, nodeId, channel, time, value, interp);
}

/** Drei-Punkt-Beleuchtung, die neue Szenen sofort gut ausleuchtet. */
function addStudioLights(doc: ProjectDoc): void {
  const keyLight = makeLight('directional', 'Führungslicht');
  keyLight.transform.position = [3.6, 5.2, 4.2];
  keyLight.transform.rotation = lookAtQuat([3.6, 5.2, 4.2], [0, 0.8, 0]);
  keyLight.color = '#fff2e2';
  keyLight.intensity = 2.6;
  keyLight.shadowSoftness = 4;
  add(doc, keyLight);

  const fill = makeLight('directional', 'Aufhelllicht');
  fill.transform.position = [-4.2, 2.6, 3.2];
  fill.transform.rotation = lookAtQuat([-4.2, 2.6, 3.2], [0, 1, 0]);
  fill.color = '#dbe7ff';
  fill.intensity = 0.3;
  fill.castShadow = false;
  add(doc, fill);

  const rim = makeLight('directional', 'Kantenlicht');
  rim.transform.position = [-2.6, 3.8, -4.2];
  rim.transform.rotation = lookAtQuat([-2.6, 3.8, -4.2], [0, 1.1, 0]);
  rim.color = '#ffffff';
  rim.intensity = 0.7;
  rim.castShadow = false;
  add(doc, rim);
}

/** Leeres Projekt mit Licht und Ausgabekamera. */
export function createStarterProject(name = 'Unbenanntes Projekt'): ProjectDoc {
  const doc = createEmptyProject(name);
  addStudioLights(doc);
  const camera = add(doc, makeCamera('Kamera 1'));
  doc.activeCameraId = camera.id;
  return doc;
}

/**
 * Beispielszene: drei unabhängig posierte Figuren in einer kleinen Kulisse, eine davon
 * geht durchs Bild, die Kamera fährt dabei langsam heran (5 Sekunden bei 24 Bildern/s).
 */
export function createSampleProject(): ProjectDoc {
  const doc = createEmptyProject('Beispielszene');
  doc.timeline = { duration: 5, fps: 24, loop: true };
  addStudioLights(doc);

  // --- Kulisse ---------------------------------------------------------------
  const wall = makeProp('doorWall', 'Rückwand mit Tür');
  wall.params = { ...wall.params, width: 8, height: 2.8, doorOffset: -1.2 };
  wall.transform.position = [0, 0, -3.2];
  wall.material = { ...wall.material, color: '#b9bec8', roughness: 0.92 };
  add(doc, wall);

  const bench = makeProp('bench', 'Bank');
  bench.transform.position = [2.15, 0, -1.25];
  bench.transform.rotation = quatFromEulerDeg(0, -18, 0);
  bench.material = { ...bench.material, color: '#8a6f55', roughness: 0.7 };
  add(doc, bench);

  const crate = makeProp('crate', 'Kiste');
  crate.transform.position = [-2.9, 0, -1.9];
  crate.transform.rotation = quatFromEulerDeg(0, 24, 0);
  crate.material = { ...crate.material, color: '#a58a62', roughness: 0.82 };
  add(doc, crate);

  const ball = makePrimitive('sphere', 'Kugel');
  ball.params = { radius: 0.22 };
  ball.transform.position = [0.55, 0.22, -1.75];
  ball.material = { ...ball.material, color: '#c8553d', roughness: 0.45 };
  add(doc, ball);

  const podium = makeProp('roundPodium', 'Podest');
  podium.params = { radius: 0.75, height: 0.16 };
  podium.transform.position = [-1.55, 0, -1.35];
  podium.material = { ...podium.material, color: '#d9dce2', roughness: 0.6 };
  add(doc, podium);

  // --- Figuren ---------------------------------------------------------------
  const walker = makeFigure('Figur gehend', 'walk');
  walker.transform.position = [-2.3, 0, 0.7];
  walker.transform.rotation = quatFromEulerDeg(0, 90, 0);
  walker.material = { ...walker.material, color: '#d9dce1' };
  add(doc, walker);

  const greeter = makeFigure('Figur winkend', 'wave');
  greeter.transform.position = [-1.55, 0.16, -1.35];
  greeter.transform.rotation = quatFromEulerDeg(0, 18, 0);
  greeter.proportions = { ...greeter.proportions, height: 1.68 };
  greeter.pose = resolvePreset('wave', greeter.proportions);
  greeter.material = { ...greeter.material, color: '#c9d6e6' };
  greeter.jointColor = '#7f8fa8';
  add(doc, greeter);

  const sitter = makeFigure('Figur sitzend', 'sit');
  sitter.transform.position = [2.1, 0, -1.2];
  sitter.transform.rotation = quatFromEulerDeg(0, -18, 0);
  sitter.proportions = { ...sitter.proportions, height: 1.82, bulk: 1.08 };
  sitter.pose = resolvePreset('sit', sitter.proportions);
  sitter.material = { ...sitter.material, color: '#e3d9cc' };
  sitter.jointColor = '#a3917c';
  add(doc, sitter);

  // --- Bewegung --------------------------------------------------------------
  const end = doc.timeline.duration;
  const stepTime = 0.625;
  const walkA = resolvePreset('walk', walker.proportions);
  const walkB = mirrorPose(walkA);
  for (let i = 0; i * stepTime <= end + 1e-9; i++) {
    key(doc, walker.id, 'pose', i * stepTime, i % 2 === 0 ? walkA : walkB, 'spline');
  }
  key(doc, walker.id, 'position', 0, [-2.3, 0, 0.7], 'linear');
  key(doc, walker.id, 'position', end, [2.1, 0, 0.7], 'linear');

  const waveUp = resolvePreset('wave', greeter.proportions);
  const waveRest = resolvePreset('hipsHands', greeter.proportions);
  key(doc, greeter.id, 'pose', 0, waveRest, 'smooth');
  key(doc, greeter.id, 'pose', 1.25, waveUp, 'smooth');
  key(doc, greeter.id, 'pose', 3.5, waveUp, 'smooth');
  key(doc, greeter.id, 'pose', end, waveRest, 'smooth');

  // --- Kamera mit Fahrt ------------------------------------------------------
  const camera = makeCamera('Kamera 1');
  camera.fov = focalLengthToFov(35);
  camera.transform.position = [0.3, 1.55, 6.6];
  camera.target = [-0.2, 1.0, 0];
  camera.transform.rotation = lookAtQuat(camera.transform.position, camera.target);
  add(doc, camera);
  doc.activeCameraId = camera.id;
  key(doc, camera.id, 'position', 0, [0.3, 1.55, 6.6], 'smooth');
  key(doc, camera.id, 'position', end, [1.3, 1.4, 5.3], 'smooth');
  key(doc, camera.id, 'target', 0, [-0.2, 1.0, 0], 'smooth');
  key(doc, camera.id, 'target', end, [0.5, 1.0, 0], 'smooth');

  // --- Exportvorgaben --------------------------------------------------------
  doc.exportSettings.mask.layers = [
    { id: newId(ID_PREFIX.mask), name: 'Alle Figuren', nodeIds: [walker.id, greeter.id, sitter.id] },
    { id: newId(ID_PREFIX.mask), name: 'Figur gehend', nodeIds: [walker.id] },
  ];
  doc.exportSettings.passes.mask = true;
  doc.exportSettings.depth = { ...doc.exportSettings.depth, near: 2, far: 12 };
  return doc;
}
