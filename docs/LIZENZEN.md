# Herkunft und Lizenzen

Diese Übersicht nennt alles, was nicht Quellcode dieses Projekts ist oder mit ihm ausgeliefert
wird. Maßgeblich sind die Lizenztexte in den jeweiligen Paketen unter `node_modules/`.

## 1. Mitgelieferte Inhalte

Das Projekt enthält **keine fremden 3D-Modelle, Texturen, Bilder, Schriften oder Animationen**.

| Inhalt | Herkunft | Lizenz |
| --- | --- | --- |
| Eingebaute Figur (Gliederpuppe) | wird zur Laufzeit aus Programmcode erzeugt (`src/engine/figure/`, `src/core/figure/`) | Teil dieses Projekts |
| Formen und Requisiten | werden zur Laufzeit aus Programmcode erzeugt (`src/engine/geometry/`) | Teil dieses Projekts |
| Grundposen | eigene Daten (`src/core/figure/presets.ts`) | Teil dieses Projekts |
| Beispielszene | eigene Daten (`src/examples/sample.ts`) | Teil dieses Projekts |
| Studiolicht (Umgebungsbeleuchtung) | wird zur Laufzeit aus der Szene `RoomEnvironment` von three.js berechnet; keine Bilddatei | MIT (three.js) |
| `beispiel-assets/blockfigur.glb` | eigenes Erzeugnis, vollständig von `scripts/make-test-assets.mjs` berechnet | CC0 1.0 |
| `beispiel-assets/fahne.glb` | wie oben | CC0 1.0 |
| `beispiel-assets/kiste/` (`.gltf`, `.bin`, `.png`) | wie oben | CC0 1.0 |
| `beispiel-assets/blockfigur.fbx`, `beispiel-assets/kiste-obj/` (`.obj`, `.mtl`, `.png`) | dieselben Modelle, mit Blender 4.0 nach FBX bzw. OBJ umgewandelt (`scripts/make-fbx-obj-beispiele.py`) | CC0 1.0 |
| `public/favicon.svg` | eigene Zeichnung | Teil dieses Projekts |
| Symbole der Oberfläche | Lucide (`lucide-react`) | ISC |

Die Beispielmodelle dienen nur zum Ausprobieren des Imports. Die glTF-Fassungen tragen den
Lizenzhinweis auch in ihren Metadaten und lassen sich mit `npm run assets:beispiele` jederzeit neu
erzeugen; die FBX- und OBJ-Fassungen entstehen daraus mit Blender (Aufruf im Kopf des Skripts).
Die Knochen der Blockfigur sind nach dem verbreiteten Mixamo-Schema **benannt**, damit die
Skelett-Erkennung geprüft werden kann; Daten von Mixamo sind nicht enthalten.

Die Testmodelle unter `tests/e2e/modelle/` sind ebenfalls Umwandlungen dieser eigenen Modelle
(CC0 1.0); Werkzeuge und Aufrufe nennt die dortige `LIESMICH.md`. Blender (GPL) und Assimp
(BSD-3-Clause) dienten nur als Werkzeuge zum Umwandeln und gehören nicht zum Projekt.

Für den Quellcode dieses Projekts selbst ist im Repository keine Lizenz festgelegt.

## 2. Laufzeit-Bibliotheken

Diese Pakete sind Teil der gebauten Anwendung.

| Paket | Version | Zweck | Lizenz |
| --- | --- | --- | --- |
| three | 0.187 | 3D-Darstellung, Lader für glTF, FBX, OBJ/MTL und TGA, Gizmo, Kamerasteuerung | MIT |
| react, react-dom | 19.3 | Oberfläche | MIT |
| zustand | 5.1 | Anwendungszustand | MIT |
| immer | 11.2 | unveränderliche Zustandsänderungen, Verlauf | MIT |
| fflate | 0.8 | ZIP lesen und schreiben (Projektpaket, Export) | MIT |
| lucide-react | 1.88 | Symbole | ISC |
| mediabunny | 1.66 | Vorschauvideo: Bilder mit den Encodern des Browsers kodieren und als MP4 oder WebM verpacken | MPL-2.0 |

Mediabunny steht unter der Mozilla Public License 2.0 und wird unverändert verwendet; der
Quelltext liegt im Paket unter `node_modules/mediabunny/` und unter
<https://github.com/Vanilagy/mediabunny>. Die Bibliothek wird erst geladen, wenn ein Export mit
Video startet oder der Dialog die Encoder des Browsers abfragt. Die Video-Encoder selbst (H.264,
VP9, VP8) gehören zum Browser bzw. Betriebssystem und sind nicht Teil dieses Projekts.

Mit three.js werden folgende Hilfsbibliotheken aus dessen Paket verwendet. Sie werden unverändert
aus `node_modules/three/examples/jsm/libs/` übernommen und nicht aus dem Netz geladen:

| Bibliothek | Zweck | Lizenz |
| --- | --- | --- |
| Draco-Decoder (Google) | Draco-komprimierte Geometrie in glTF-Dateien | Apache-2.0 |
| Basis-Universal-Transcoder (Binomial) | KTX2/Basis-Texturen | Apache-2.0 |
| meshoptimizer-Decoder (Arseny Kapoulkine) | Meshopt-komprimierte glTF-Dateien | MIT |
| ktx-parse, zstddec (Don McCurdy) | Lesen von KTX2-Dateien | MIT; zstddec enthält Zstandard (BSD-3-Clause) |
| fflate (Kopie im three-Paket) | Entpacken komprimierter Datenblöcke in binären FBX-Dateien | MIT |

Der **MCP-Server** (`mcp/`, siehe [MCP.md](MCP.md)) ist ein eigenes Node-Programm und nicht Teil
der gebauten Anwendung im Browser. Er verwendet:

| Paket | Version | Zweck | Lizenz |
| --- | --- | --- | --- |
| @modelcontextprotocol/server | 2.4 | offizielles MCP-SDK für Server: Protokoll, Werkzeuge, stdio; enthält den JSON-Schema-Prüfer Ajv (MIT) | Apache-2.0 |
| @modelcontextprotocol/node | 2.1 | MCP über HTTP unter Node | Apache-2.0 |
| ws | 8.23 | WebSocket-Verbindung zwischen Server und Editor | MIT |

Mit dem SDK werden dessen eigene Abhängigkeiten installiert, unter anderem
`@modelcontextprotocol/core` (Apache-2.0), zod, hono und `@hono/node-server` (jeweils MIT).

## 3. Werkzeuge für Entwicklung und Tests

Nicht Teil der gebauten Anwendung.

| Paket | Zweck | Lizenz |
| --- | --- | --- |
| vite, @vitejs/plugin-react | Entwicklungsserver und Build | MIT |
| typescript | Typprüfung | Apache-2.0 |
| vitest | Modultests | MIT |
| pngjs | Gegenprüfung des eigenen PNG-Encoders in den Tests | MIT |
| fake-indexeddb | Browser-Speicher in den Tests nachbilden | Apache-2.0 |
| @modelcontextprotocol/client | offizielles MCP-SDK für Clients: Gegenstelle des MCP-Servers in den Tests | Apache-2.0 |
| @types/* | Typdefinitionen | MIT |

Die Abnahmeprüfung (`npm run test:abnahme`) verwendet zusätzlich Playwright (Apache-2.0), das
nicht zu den Abhängigkeiten des Projekts gehört und bei Bedarf gesondert installiert wird.

## 4. Formate und Bezeichnungen

- **glTF** ist ein offener Standard der Khronos Group.
- **FBX** ist ein Dateiformat von Autodesk. Gelesen wird es mit dem FBX-Lader von three.js; das
  FBX SDK von Autodesk wird nicht verwendet und nicht mitgeliefert.
- **OBJ** und **MTL** gehen auf Wavefront Technologies zurück; die Formate sind offen dokumentiert.
- **OpenPose BODY_18 / COCO-18** bezeichnet die Anordnung und Farbgebung der 18 Körperpunkte, wie
  sie von OpenPose eingeführt wurde. Previs Studio schreibt Bilder und JSON in diesem Format; Code
  oder Modelle von OpenPose sind nicht enthalten.
- Das **Model Context Protocol (MCP)** ist ein offenes Protokoll; verwendet wird das offizielle
  TypeScript-SDK (siehe oben).
- **ComfyUI**, **Claude**, **ChatGPT**, **Mixamo**, **MiDaS**, **Depth Anything** und andere
  genannte Namen gehören ihren jeweiligen Inhabern. Previs Studio ist mit keinem dieser Projekte
  und keinem dieser Unternehmen verbunden.

## 5. Eigene Modelle der Nutzer

Importierte Modelldateien (GLB, glTF, FBX und OBJ samt Begleitdateien) werden unverändert im
Projektpaket (`.previs`) gespeichert. Für deren Lizenzen ist verantwortlich, wer sie importiert und
weitergibt.
