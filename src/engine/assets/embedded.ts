import { Object3D, type Camera, type DirectionalLight, type Light } from 'three';

/** Anzahl der Lichter und Kameras, die eine Modelldatei mitgebracht hat. */
export interface EmbeddedCount {
  lights: number;
  cameras: number;
}

/**
 * Ersetzt Lichter und Kameras, die eine Modelldatei mitbringt (glTF: `KHR_lights_punctual`,
 * `cameras`), durch leere Knoten.
 *
 * Beleuchtung und Bildausschnitt bestimmt allein die Szene. Andernfalls brächte jede Instanz
 * eines Modells ihr eigenes Licht mit, das sich weder einstellen noch abschalten ließe und
 * das Farbbild jedes Exports veränderte.
 *
 * Name, Lage, Sichtbarkeit und Kinder der ersetzten Knoten bleiben erhalten, damit die
 * Hierarchie und Animationsspuren, die diese Knoten bewegen, weiter passen.
 */
export function replaceEmbeddedLightsAndCameras(scene: Object3D): EmbeddedCount {
  const found: Object3D[] = [];
  scene.traverse((o) => {
    if (o !== scene && ((o as Light).isLight || (o as Camera).isCamera)) found.push(o);
  });
  const count: EmbeddedCount = { lights: 0, cameras: 0 };
  for (const old of found) {
    const parent = old.parent;
    if (!parent) continue;
    if ((old as Light).isLight) count.lights++;
    else count.cameras++;

    const empty = new Object3D();
    empty.name = old.name;
    empty.position.copy(old.position);
    empty.quaternion.copy(old.quaternion);
    empty.scale.copy(old.scale);
    empty.visible = old.visible;
    empty.userData = old.userData;
    // Richt- und Spotlichter führen ihren Zielpunkt als eigenes Kind; er entfällt mit dem Licht.
    const target = (old as DirectionalLight).target as Object3D | undefined;
    for (const child of [...old.children]) {
      if (child !== target) empty.add(child);
    }
    // An derselben Stelle einhängen: die Reihenfolge der Geschwister bleibt, wie sie in der Datei steht.
    parent.children[parent.children.indexOf(old)] = empty;
    empty.parent = parent;
    old.parent = null;
    (old as Light).dispose?.();
  }
  return count;
}

/** Hinweis für den Importbericht; `null`, wenn die Datei weder Lichter noch Kameras enthielt. */
export function describeEmbedded(count: EmbeddedCount): string | null {
  const parts: string[] = [];
  if (count.lights > 0) parts.push(count.lights === 1 ? 'eine Lichtquelle' : `${count.lights} Lichtquellen`);
  if (count.cameras > 0) parts.push(count.cameras === 1 ? 'eine Kamera' : `${count.cameras} Kameras`);
  if (parts.length === 0) return null;
  const single = count.lights + count.cameras === 1;
  return (
    `Die Datei enthält ${parts.join(' und ')}. ${single ? 'Sie wird' : 'Sie werden'} nicht übernommen: ` +
    'Licht und Kameras werden in der Szene angelegt.'
  );
}
