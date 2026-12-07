# Komprimierte Testmodelle

Diese Dateien sind komprimierte Varianten der eigenen Beispielmodelle aus `beispiel-assets/`
(CC0 1.0, siehe `docs/LIZENZEN.md`). Sie dienen ausschließlich der Importprüfung
`npm run test:import` (`tests/e2e/import.cjs`).

| Datei | Quelle | Kompression | glTF-Erweiterung |
| --- | --- | --- | --- |
| `blockfigur-draco.glb`, `kiste-draco.glb` | `blockfigur.glb`, `kiste/kiste.gltf` | Draco (Geometrie) | `KHR_draco_mesh_compression` |
| `blockfigur-meshopt.glb`, `kiste-meshopt.glb` | wie oben | Meshopt (Geometrie, quantisiert) | `EXT_meshopt_compression`, `KHR_mesh_quantization` |
| `blockfigur-ktx2-uastc.glb`, `kiste-ktx2-uastc.glb` | wie oben | KTX2-Textur, UASTC | `KHR_texture_basisu` |
| `blockfigur-ktx2-etc1s.glb`, `kiste-ktx2-etc1s.glb` | wie oben | KTX2-Textur, ETC1S (BasisLZ) | `KHR_texture_basisu` |

Erzeugt mit glTF-Transform 4.5 (`draco()`, `meshopt()`) samt draco3dgltf 1.5 und
meshoptimizer 1.3 sowie mit ktx2-encoder 0.6 (`ktx2()` mit und ohne `isUASTC`, jeweils mit
Mipmaps). Diese Werkzeuge gehören nicht zu den Abhängigkeiten des Projekts; die Dateien müssen nur
neu erzeugt werden, wenn sich die Beispielmodelle ändern.

Die ETC1S-Variante der Blockfigur zeigt ein Farbfeld der kleinen Textur (64 × 64) in einem anderen
Ton als das Original. Das ist ein Verlust der Kompression, kein Fehler beim Laden; die Prüfung
lässt dafür eine größere Farbabweichung zu.
