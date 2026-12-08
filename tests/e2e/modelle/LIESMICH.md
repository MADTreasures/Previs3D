# Testmodelle

Alle Dateien in diesem Ordner sind Umwandlungen der eigenen Beispielmodelle aus `beispiel-assets/`
(CC0 1.0, siehe `docs/LIZENZEN.md`). Sie dienen ausschließlich den Prüfungen im Browser. Die
genannten Werkzeuge gehören nicht zu den Abhängigkeiten des Projekts; die Dateien müssen nur neu
erzeugt werden, wenn sich die Beispielmodelle ändern.

## Komprimierte glTF-Dateien

Für die Importprüfung `npm run test:import` (`tests/e2e/import.cjs`).

| Datei | Quelle | Kompression | glTF-Erweiterung |
| --- | --- | --- | --- |
| `blockfigur-draco.glb`, `kiste-draco.glb` | `blockfigur.glb`, `kiste/kiste.gltf` | Draco (Geometrie) | `KHR_draco_mesh_compression` |
| `blockfigur-meshopt.glb`, `kiste-meshopt.glb` | wie oben | Meshopt (Geometrie, quantisiert) | `EXT_meshopt_compression`, `KHR_mesh_quantization` |
| `blockfigur-ktx2-uastc.glb`, `kiste-ktx2-uastc.glb` | wie oben | KTX2-Textur, UASTC | `KHR_texture_basisu` |
| `blockfigur-ktx2-etc1s.glb`, `kiste-ktx2-etc1s.glb` | wie oben | KTX2-Textur, ETC1S (BasisLZ) | `KHR_texture_basisu` |

Erzeugt mit glTF-Transform 4.5 (`draco()`, `meshopt()`) samt draco3dgltf 1.5 und
meshoptimizer 1.3 sowie mit ktx2-encoder 0.6 (`ktx2()` mit und ohne `isUASTC`, jeweils mit
Mipmaps).

Die ETC1S-Variante der Blockfigur zeigt ein Farbfeld der kleinen Textur (64 × 64) in einem anderen
Ton als das Original. Das ist ein Verlust der Kompression, kein Fehler beim Laden; die Prüfung
lässt dafür eine größere Farbabweichung zu.

## FBX-Dateien

Für den Abschnitt „Weitere Importformate“ von `npm run test:erweiterungen`
(`tests/e2e/erweiterungen.cjs`), zusammen mit `beispiel-assets/blockfigur.fbx` und
`beispiel-assets/kiste-obj/`.

| Datei | Quelle | Inhalt |
| --- | --- | --- |
| `kiste-textur.fbx`, `kiste-textur.fbm/kiste_farbe.png` | `kiste/kiste.gltf` | binäres FBX 7.4 mit Textur als eigener Datei; die FBX-Datei nennt sie mit dem Pfad des Rechners, auf dem sie entstand |
| `fahne.fbx` | `fahne.glb` | binäres FBX 7.4, nicht menschliches Skelett, Clip „Wehen“, Textur eingebettet |
| `blockfigur-fbx-gelenke.json` | `blockfigur.glb` | Gelenklagen aller 22 Knochen je Clip und Frame, wie Blender sie beim Schreiben von `blockfigur.fbx` ausgewertet hat – Bezug für die Prüfung der FBX-Animation |
| `kiste-text.fbx` | `kiste/kiste.gltf` | FBX 7.5 als Textdatei; schreibt Zahlenlisten mit Leerzeichen und nennt Zentimeter als Einheit, obwohl die Maße in Metern stehen |

Die ersten drei entstehen zusammen mit den FBX- und OBJ-Beispielen durch Blender 4.0:

```bash
blender -b --factory-startup --python scripts/make-fbx-obj-beispiele.py
```

`kiste-text.fbx` stammt aus Assimp 5.3:

```bash
assimp export beispiel-assets/kiste/kiste.gltf tests/e2e/modelle/kiste-text.fbx -ffbxa
```
