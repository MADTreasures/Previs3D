# Previs Bridge

Stellt die Referenzbilder bereit, die der 3D-Editor **Previs Studio** zuletzt an ComfyUI gesendet hat – als Einzelbild oder als Bildfolge in der Reihenfolge der Frames. Es ist kein Export und kein erneutes Laden von Dateien nötig: Im Editor im Exportdialog das Ziel **ComfyUI** wählen und senden, hier den Workflow ausführen.

## Eingänge

- **kanal** – Kanal, an den der Editor sendet (Vorgabe `standard`). Mehrere Kanäle trennen mehrere Szenen oder Projekte.
- **stand** – `aktuell` verwendet den zuletzt gesendeten Stand. Eine Nummer wie `000012` hält einen bestimmten Stand fest.
- **maske** – Name der Maskenebene für den Ausgang `mask`. Leer: die erste Ebene des Stands.
- **kamera** – Kamera, wenn ein Stand mehrere enthält: ihr Name, ihr Ordner oder ihre laufende Nummer (`1`, `2`, …, in der Reihenfolge des Szenenbaums). Leer: die erste Kamera. Eine Node gibt die Bilder einer Kamera aus – für mehrere Kameras im selben Workflow je Kamera eine Node anlegen; sie verwenden denselben Stand.

## Ausgänge

| Ausgang | Typ | Inhalt |
| - | - | - |
| `rgb` | IMAGE | RGB-Bilder der Szene |
| `depth` | IMAGE | Tiefenbilder (16-Bit-Dateien behalten ihre volle Auflösung) |
| `pose` | IMAGE | Pose-Bilder im OpenPose-Farbschema |
| `mask` | MASK | Maske der gewählten Ebene, weiß = Objekt |
| `normal` | IMAGE | Normalenbilder |
| `object_id` | IMAGE | Objekt-IDs, eine Farbe je Objekt |
| `contour` | IMAGE | Konturen aus der 3D-Geometrie |
| `lineart` | IMAGE | Lineart aus der 3D-Geometrie |
| `canny` | IMAGE | Canny-Kanten des RGB-Bilds |
| `fps` | FLOAT | Bildrate der Sequenz |
| `frame_count` | INT | Zahl der Frames |
| `width`, `height` | INT | Bildgröße in Pixeln |
| `info` | STRING | Kurzbeschreibung des geladenen Stands |

Bildausgänge haben die Form `[Frames, Höhe, Breite, 3]`, die Maske `[Frames, Höhe, Breite]`. Geladen werden nur Ausgänge, die verbunden sind. Ist ein Ausgang verbunden, dessen Durchlauf der Stand nicht enthält, nennt die Fehlermeldung den Durchlauf, der im Editor einzuschalten ist.

## Verbinden

- **ControlNet:** `depth`, `pose`, `canny`, `lineart` oder `normal` an den Eingang `image` von »Apply ControlNet«.
- **Videomodelle:** eine Bildfolge an den Steuereingang des Modells (zum Beispiel `control_video` bei »WanVaceToVideo«), `frame_count` an dessen Länge, `width` und `height` an die Bildgröße.
- **Video speichern:** Bilder an »Create Video«, `fps` an dessen Eingang `fps`.
- **Masken:** `mask` an jeden MASK-Eingang; »Convert Mask to Image« macht daraus ein Bild.

## Ein Stand je Ausführung

Beim Einreihen eines Workflows wird jede Previs-Bridge-Node auf den Stand festgelegt, der in diesem Augenblick aktuell ist. Sendet der Editor währenddessen einen neuen Stand, bleibt die laufende Ausführung bei ihrem; der neue gilt ab dem nächsten Einreihen. Liegt kein neuer Stand vor, verwendet ComfyUI die bereits geladenen Bilder weiter.

Der Knopf **Verbindung prüfen** zeigt, welcher Stand im Kanal liegt und unter welcher Adresse der Editor den Bridge-Server erreicht.

## Wenn etwas fehlt

Liegt im Kanal noch kein Stand, enthält der Stand einen verbundenen Durchlauf nicht oder ist die Kamera unbekannt, bricht die Ausführung an dieser Node ab. Der Grund erscheint sofort als Meldung »Previs Bridge« – mit dem Hinweis, was im Editor zu senden oder in welchem Feld etwas zu ändern ist.
