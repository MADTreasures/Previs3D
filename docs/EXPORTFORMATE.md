# Exportformate

Diese Datei beschreibt verbindlich, was Previs Studio beim Referenz-Export schreibt: Aufbau des
Pakets, Benennung der Dateien und die Kodierung jedes Durchlaufs. Dieselben Angaben stehen
maschinenlesbar in der Datei `metadata.json`, die jedem Export beiliegt.

Das Exportpaket ist weder ein Projekt von Previs Studio (das ist die `.previs`-Datei) noch ein
ComfyUI-Workflow. Es enthält ausschließlich Bilder und beschreibende Dateien.

![Die sechs Durchläufe eines Frames der Beispielszene](bilder/durchlaeufe.jpg)

*Ein Frame der Beispielszene (Frame 84) in allen Durchläufen. Der Tiefenbereich wurde mit „An
Szene anpassen“ bestimmt; die Maske stammt von der Ebene „Alle Figuren“.*

## 1. Gemeinsame Regeln aller Durchläufe

- **Ein Szenenzustand je Frame.** Für jeden Frame wird die Szene genau einmal für den exakten
  Zeitpunkt ausgewertet (Keyframes, Posen, Kamera, Clips importierter Modelle). Alle Durchläufe
  dieses Frames werden aus diesem einen Zustand gerendert.
- **Gleiche Kamera, gleiche Projektion, gleiche Auflösung.** Alle Bilder eines Frames sind
  deckungsgleich. Bei einem Export mit mehreren Kameras gilt das je Kamera; alle Kameras eines
  Frames zeigen denselben Szenenzustand (siehe „Mehrere Kameras“ in Abschnitt 2).
- **Zeitpunkt.** Frame *n* liegt bei `n / fps` Sekunden. Eine Timeline der Dauer *D* hat
  `round(D · fps)` Frames mit den Nummern 0 bis Anzahl − 1. Fünf Sekunden bei 24 Bildern/s ergeben
  also genau 120 Frames (0 bis 119); der Zeitpunkt 5,0 s selbst gehört nicht mehr dazu.
- **Keine Editor-Hilfen.** Raster, Achsen, Gizmos, Auswahlkonturen, Gelenkpunkte, Licht- und
  Kamerasymbole, Bildrahmen und Kompositionslinien erscheinen in keinem Durchlauf.
- **Datenbilder bleiben Daten.** Depth, Pose, Masken, Normalen, Objekt-IDs, Konturen und Lineart
  entstehen ohne Beleuchtung, Schatten, Tonwertkorrektur, Belichtung, Schärfentiefe und
  Farbraumumrechnung. Tonwerte und Belichtung wirken nur auf das RGB-Bild – und auf die
  Canny-Kanten, die aus dem RGB-Bild berechnet werden.
- **Verdeckung wie im Farbbild.** Was im RGB-Bild verdeckt ist, ist in allen Durchläufen verdeckt.
  Das gilt auch für den Boden: Ein sichtbarer Boden verdeckt in jedem Durchlauf, was unter ihm
  liegt – auch dort, wo er selbst keinen Wert erhält (Masken, Objekt-IDs, Depth ohne Boden). In
  den Datenbildern reicht der Boden bis zum Horizont, auch wenn er im RGB-Bild am Rand ausläuft.
  Ein Boden im Modus „Nur Schatten“ ist unsichtbar und verdeckt nichts; in Depth und Normalen
  erscheint er nur, wenn dort „Boden einbeziehen“ eingeschaltet ist.
- **Stabiler Stand.** Während des Exports ist das Projekt gegen Änderungen gesperrt.

## 2. Aufbau des Pakets

Eine Sequenz (oder mehrere Durchläufe eines Einzelbilds) wird als ZIP-Datei
`<projektname>_referenzen.zip` oder direkt in einen Ordner geschrieben – oder mit dem Ziel
**ComfyUI** direkt an das Custom-Node-Paket „Previs Bridge“ gesendet (siehe unten). Das ZIP hat
keinen zusätzlichen Hauptordner:

```
rgb/frame_000000.png
rgb/frame_000001.png
…
depth/frame_000000.png
pose/frame_000000.png
pose_keypoints/frame_000000.json
mask_<ebene>/frame_000000.png
normal/frame_000000.png
object_id/frame_000000.png
contour/frame_000000.png
lineart/frame_000000.png
canny/frame_000000.png
video/rgb.mp4
metadata.json
LIESMICH.txt
```

| Ordner | Durchlauf | Format |
| --- | --- | --- |
| `rgb/` | RGB / Beauty | PNG, 8 Bit, RGB oder RGBA |
| `depth/` | Tiefe | PNG, Graustufen, 8 oder 16 Bit |
| `pose/` | Pose als Bild | PNG, 8 Bit RGB |
| `pose_keypoints/` | Pose als Zahlen | JSON, eine Datei je Frame |
| `mask_<ebene>/` | Maske, ein Ordner je Ebene | PNG, Graustufen, 8 Bit |
| `normal/` | Normalen | PNG, 8 Bit RGB |
| `object_id/` | Objekt-IDs | PNG, 8 Bit RGB |
| `contour/` | Konturen | PNG, Graustufen, 8 Bit |
| `lineart/` | Lineart | PNG, Graustufen, 8 Bit |
| `canny/` | Canny-Kanten | PNG, Graustufen, 8 Bit |
| `video/` | Vorschauvideos (nur wenn eingeschaltet) | MP4 (H.264) oder WebM (VP9), siehe Abschnitt 11 |

- **Dateinamen:** `frame_` und die sechsstellige Frame-Nummer der Timeline, also sortierbar. Bei
  einem Teilbereich behalten die Dateien ihre Timeline-Nummern (Bereich 48–71 →
  `frame_000048.png` bis `frame_000071.png`).
- **Maskenordner:** `mask_` und der Name der Ebene in Kleinbuchstaben; Umlaute werden
  umschrieben, andere Sonderzeichen zu `_` (Ebene „Figur gehend“ → `mask_figur_gehend`).
- **Einzelbild:** Wird genau ein Bild exportiert, entsteht kein Paket, sondern direkt eine
  PNG-Datei `<projektname>_<ordner>_frame_<nummer>.png`.
- **Ordner als Ziel:** In Chrome und Edge können die Dateien statt in ein ZIP direkt in einen
  Ordner geschrieben werden, auf Wunsch in einen neuen Unterordner `<projektname>_<Datum-Uhrzeit>`.
- **ComfyUI als Ziel:** Dieselben Dateien gehen an das Custom-Node-Paket „Previs Bridge“ und
  liegen danach unter `ComfyUI/input/previs_bridge/<kanal>/<stand>/` – mit demselben Aufbau wie
  oben, auch bei einem einzelnen Bild, aber immer ohne `video/`. Hinzu kommt dort eine Datei
  `manifest.json` (Projekt, Bildrate, Bildgröße, Frames in ihrer Reihenfolge, Ordner der
  Durchläufe je Kamera), nach der die Node die Bilder lädt. `<stand>` ist eine fortlaufende
  sechsstellige Nummer; ein veröffentlichter Stand wird nicht mehr verändert. Einzelheiten in
  [COMFYUI.md](COMFYUI.md).

Speicherbedarf: Die Bilder werden einzeln gerendert, kodiert und sofort weggeschrieben. In Chrome
und Edge landet das ZIP fortlaufend auf dem Datenträger; in anderen Browsern entsteht es
stückweise im Browser und wird am Ende heruntergeladen. Die größte Seitenlänge ist 8192 Pixel.

### Mehrere Kameras in einem Exportlauf

Im Exportdialog lässt sich unter **Kamera und Bildgröße** auf **Mehrere Kameras** umschalten und
ankreuzen, welche Kameras der Szene exportiert werden. Sind mehr als eine angekreuzt, erhält jede
Kamera einen eigenen Ordner mit allen Durchläufen:

```
totale/rgb/frame_000000.png
totale/depth/frame_000000.png
totale/pose_keypoints/frame_000000.json
totale/video/rgb.mp4
totale/metadata.json
totale/LIESMICH.txt
nah/rgb/frame_000000.png
…
nah/metadata.json
nah/LIESMICH.txt
metadata.json
LIESMICH.txt
```

- **Ein Szenenzustand je Frame für alle Kameras.** Die Szene wird je Frame einmal ausgewertet;
  aus diesem Zustand entstehen nacheinander die Durchläufe jeder Kamera. Frame-Nummern, Bildrate,
  Bildgröße, Durchläufe, Tiefengrenzen, Maskenebenen und Objektfarben sind für alle Kameras gleich.
- **Jeder Kameraordner ist ein vollständiges Paket.** Er hat denselben Aufbau wie der Export einer
  einzelnen Kamera, eine eigene `metadata.json` im Format `previs-studio-export` und eine eigene
  `LIESMICH.txt`. Die Bilder und Pose-Dateien sind Byte für Byte dieselben, die ein Einzelexport
  dieser Kamera schreibt. Alle Pfade in der `metadata.json` einer Kamera gelten relativ zu ihrem
  Ordner; das Feld `cameraSet` nennt Ordner, laufende Nummer und Anzahl der Kameras.
- **Übersicht im obersten Ordner.** `metadata.json` hat dort das Format
  `previs-studio-export-index` (siehe Abschnitt 12) und nennt Kameras, Ordner und die gemeinsamen
  Angaben; `LIESMICH.txt` erklärt den Aufbau.
- **Reihenfolge:** wie im Szenenbaum – unabhängig davon, in welcher Reihenfolge angekreuzt wurde.
- **Ordnernamen:** der Name der Kamera in Kleinbuchstaben; Umlaute werden umschrieben, andere
  Sonderzeichen zu `_` (Kamera „Von oben“ → `von_oben`). Gleiche Namen erhalten eine laufende
  Nummer (`kamera`, `kamera_2`). Heißt eine Kamera wie der Ordner eines Durchlaufs (zum Beispiel
  „Depth“ oder „Video“), erhält ihr Ordner den Vorsatz `kamera_` (`kamera_depth`).
- **Vorschauvideos** entstehen je Kamera und liegen in deren Ordner unter `video/`.
- **Eine angekreuzte Kamera** ergibt dasselbe Paket wie der Modus „Eine Kamera“ – ohne
  Kameraordner und ohne Übersicht.
- **ComfyUI als Ziel:** Derselbe Aufbau liegt danach unter
  `ComfyUI/input/previs_bridge/<kanal>/<stand>/`; `manifest.json` führt je Kamera eine Ansicht.
  Welche Kamera die Node „Previs Bridge“ ausgibt, bestimmt ihr Feld `kamera`.

## 3. RGB / Beauty

- 8 Bit je Kanal, sRGB. Enthält Materialien, Licht, Schatten, Kontaktschatten, Hintergrund und
  Boden – so, wie die Kameraansicht die Szene zeigt, mit Kantenglättung (mindestens 4-fach).
- Tonwerte und Belichtung aus **Darstellung** werden angewendet.
- **Transparenter Hintergrund** (optional): RGBA mit nicht vormultipliziertem Alpha. Der
  Hintergrund ist dann durchsichtig. Ein sichtbarer Boden bleibt Teil des Bildes; für
  freigestellte Figuren den Boden auf „Nur Schatten“ oder „Kein Boden“ stellen.
- Im Darstellungsmodus **Ton** erscheinen alle Objekte in einheitlichem, mattem Material.

## 4. Depth (Tiefe)

Graustufenbild der Entfernung zur Kamera.

- **Maß:** planare Tiefe *z* in Metern – der Abstand entlang der Blickachse der Kamera, nicht die
  Strecke zum Kamerapunkt.
- **Bereich:** zwei feste Grenzen `near` und `far` (Vorgabe 0,5 m und 12 m). Sie gelten
  unverändert für die gesamte Sequenz; es gibt keine Normalisierung je Bild, die Skalierung ist
  also in allen Frames gleich. **An Szene anpassen** im Exportdialog setzt die Grenzen so, dass
  alle Objekte in allen zu exportierenden Frames dazwischen liegen.
- **Verlauf** „Linear“ (`linear`, Vorgabe): `t = 1 − (z − near) / (far − near)` – gleichmäßig in
  Metern.
  **Verlauf** „Invers (Disparität)“ (`inverse`): `t = (1/z − 1/far) / (1/near − 1/far)` –
  gleichmäßig im Kehrwert der Entfernung, also mehr Abstufung im Nahbereich.
  In beiden Fällen ist `t = 1` bei `near` und `t = 0` bei `far`.
- **Helligkeit:** Vorgabe **nah = hell**: `wert = round(t · max)`. Mit der Umkehrung **nah =
  dunkel**: `wert = round((1 − t) · max)`. `max` ist 255 bei 8 Bit und 65535 bei 16 Bit.
- **Werte außerhalb** des Bereichs werden begrenzt: näher als `near` erhält den Wert für `near`,
  weiter als `far` den Wert für `far`.
- **Hintergrund:** erhält den Wert für `far` – in der Vorgabe 0 (schwarz), mit Umkehrung `max`.
- **Bittiefe:** 8 Bit oder 16 Bit. 16-Bit-Dateien sind echte 16-Bit-Graustufen-PNGs; die Tiefe
  wird intern mit 24 Bit Genauigkeit gerendert, die 65 536 Stufen sind also tatsächlich
  unterscheidbar.
- **Boden einbeziehen** (Vorgabe: ein): Der Boden erscheint als Fläche bis zum Horizont. Ist die
  Option aus, erhält der Boden den Hintergrundwert; ein sichtbarer Boden verdeckt aber weiterhin,
  was unter ihm liegt.
- Keine Kantenglättung: Jeder Bildpunkt trägt die Tiefe genau einer Oberfläche, es gibt keine
  Mischwerte an Kanten.

Rückrechnung bei linearem Verlauf und nah = hell: `z = near + (1 − wert / max) · (far − near)`.

## 5. Pose

### Topologie

**OpenPose BODY_18** (COCO-18): 18 Punkte in fester Reihenfolge. „Rechts“ und „links“ bezeichnen
die Körperseite der Figur, nicht die Bildseite.

| Index | Name | Bedeutung | Farbe (RGB) |
| --- | --- | --- | --- |
| 0 | `nose` | Nase | 255, 0, 0 |
| 1 | `neck` | Hals (Mitte zwischen den Schultern) | 255, 85, 0 |
| 2 | `right_shoulder` | Schulter rechts | 255, 170, 0 |
| 3 | `right_elbow` | Ellbogen rechts | 255, 255, 0 |
| 4 | `right_wrist` | Handgelenk rechts | 170, 255, 0 |
| 5 | `left_shoulder` | Schulter links | 85, 255, 0 |
| 6 | `left_elbow` | Ellbogen links | 0, 255, 0 |
| 7 | `left_wrist` | Handgelenk links | 0, 255, 85 |
| 8 | `right_hip` | Hüfte rechts | 0, 255, 170 |
| 9 | `right_knee` | Knie rechts | 0, 255, 255 |
| 10 | `right_ankle` | Fußgelenk rechts | 0, 170, 255 |
| 11 | `left_hip` | Hüfte links | 0, 85, 255 |
| 12 | `left_knee` | Knie links | 0, 0, 255 |
| 13 | `left_ankle` | Fußgelenk links | 85, 0, 255 |
| 14 | `right_eye` | Auge rechts | 170, 0, 255 |
| 15 | `left_eye` | Auge links | 255, 0, 255 |
| 16 | `right_ear` | Ohr rechts | 255, 0, 170 |
| 17 | `left_ear` | Ohr links | 255, 0, 85 |

**Verbindungen** (Punkt → Punkt), in dieser Reihenfolge; Verbindung *i* trägt Farbe *i* der
Tabelle mit 60 % Helligkeit:

`1–2`, `1–5`, `2–3`, `3–4`, `5–6`, `6–7`, `1–8`, `8–9`, `9–10`, `1–11`, `11–12`, `12–13`, `1–0`,
`0–14`, `14–16`, `0–15`, `15–17`

### Herkunft der Punkte

- **Eingebaute Figur:** Schultern, Ellbogen, Handgelenke, Hüften, Knie und Fußgelenke sind die
  Gelenkzentren des Rigs. Der Hals ist die Mitte zwischen beiden Schultergelenken. Nase, Augen
  und Ohren sind feste Messpunkte am Kopf, die jede Kopfdrehung mitmachen.
- **Importierte Modelle** erscheinen, wenn ihr Skelett als Humanoid erkannt wurde (abschaltbar).
  Die Körperpunkte stammen aus ihren Knochen. Nase, Augen und Ohren besitzen solche Skelette in
  der Regel nicht; sie werden aus dem Kopfknochen und den Körpermaßen **geschätzt**
  (`faceEstimated: true` in `metadata.json`).
- **Hand- und Gesichtspunkte** (Finger, Gesichtskontur) werden nicht ausgegeben – die Figuren
  besitzen dafür keine Gelenke. Die entsprechenden Felder im JSON sind leer.

### Bild (`pose/`)

- Schwarzer Hintergrund, 8 Bit RGB, alle Personen in einem Bild.
- Verbindungen sind gefüllte Ellipsen zwischen zwei Punkten, Punkte gefüllte Kreise in voller
  Farbhelligkeit.
- Halbe Linienbreite und Punktradius: `4 px · (kurze Bildseite / 512) · Linienstärke`, mindestens
  1 px. Der tatsächliche Wert steht in `metadata.json`.
- Zeichenreihenfolge: zuerst alle Verbindungen aller Personen, danach alle Punkte – Personen in
  der Reihenfolge der Liste `people`, je Person nach Index. Später gezeichnete Punkte überdecken
  frühere, wenn sie enger als der Punktradius beieinanderliegen (bei kleinen Figuren z. B. die
  Gesichtspunkte).

### Koordinaten und Zustände

Koordinaten sind Pixel mit Ursprung in der oberen linken Bildecke, x nach rechts, y nach unten;
die Mitte des ersten Bildpunkts liegt bei (0,5 | 0,5). Jeder Punkt hat einen Zustand:

| Zustand | Bedeutung | Im Bild |
| --- | --- | --- |
| `visible` | im Bild | Punkt und Verbindungen gezeichnet |
| `outside` | Projektion außerhalb des Bildes | kein Punkt; Verbindungen laufen bis zum Bildrand |
| `occluded` | verdeckt (nur wenn die Verdeckungsregel den Punkt prüft) | weder Punkt noch anliegende Verbindungen |
| `behind` | hinter der Kamera | kein Punkt; Verbindungen werden an der Nahebene abgeschnitten |
| `missing` | Punkt existiert für diese Figur nicht | nichts |

**Verdeckungsregel** (einstellbar; in Klammern der Wert in `metadata.json`):

- **Verdeckte Gesichtspunkte weglassen** (`face`, Vorgabe): Nur Nase, Augen und Ohren werden auf
  Verdeckung geprüft. So zeigt das Bild die Blickrichtung – von hinten fehlt das Gesicht.
  Körperpunkte werden immer gezeichnet, auch wenn sie hinter einem Gegenstand liegen.
- **Alle Punkte zeichnen, auch verdeckte** (`none`): kein Verdeckungstest.
- **Alle verdeckten Punkte weglassen** (`all`): Alle Punkte werden geprüft.

Ein Punkt gilt als verdeckt, wenn die vorderste Oberfläche an seinem Bildpunkt um mehr als seine
Toleranz (sein Abstand zur Körperoberfläche) näher an der Kamera liegt.

### JSON (`pose_keypoints/`)

Eine Datei je Frame im OpenPose-Ausgabeformat, ergänzt um den Block `previs`:

```json
{
  "version": 1.3,
  "canvas_width": 1280,
  "canvas_height": 720,
  "people": [
    {
      "pose_keypoints_2d": [640.5, 212.25, 1, 641.0, 250.5, 1, 0, 0, 0],
      "face_keypoints_2d": [],
      "hand_left_keypoints_2d": [],
      "hand_right_keypoints_2d": []
    }
  ],
  "previs": {
    "topology": "BODY_18",
    "frame": 31,
    "time": 1.291667,
    "people": [
      {
        "id": "fig_…",
        "name": "Figur 1",
        "keypoints": [
          { "name": "nose", "x": 640.5, "y": 212.25, "depth": 6.4312, "state": "visible" }
        ]
      }
    ]
  }
}
```

- `pose_keypoints_2d` enthält je Person 18 Tripel `x, y, c` in Pixeln (im Beispiel gekürzt).
  `c = 1` für sichtbare Punkte; für alle anderen Zustände steht `0, 0, 0`.
- `previs.people[].keypoints` enthält **alle** 18 Punkte mit Koordinaten (auch außerhalb des
  Bildes), Tiefe entlang der Kameraachse in Metern und Zustand. `id` ist die stabile Kennung der
  Figur im Projekt; sie bleibt über alle Frames gleich.
- Die Reihenfolge der Personen ist in beiden Listen gleich und über die Sequenz konstant.

## 6. Masken

- Graustufen, 8 Bit. **Weiß (255)** sind die gewählten Objekte, soweit sie aus Sicht der Kamera
  sichtbar sind. **Schwarz (0)** ist alles andere – auch Objekte, die ein gewähltes Objekt
  verdecken.
- Jede **Maskenebene** ergibt einen eigenen Ordner. Eine Ebene enthält die gewählten Objekte samt
  allen untergeordneten Objekten (z. B. ein an die Hand gehefteter Gegenstand). Die Zuordnung
  Ebene → Objekte ist für alle Frames gleich und steht in `metadata.json`.
- Ohne eigene Ebenen entsteht automatisch die Ebene „Figuren“ (`mask_figuren`) mit allen Figuren
  und importierten Modellen.
- Vorgabe: ausschließlich die Werte 0 und 255. Mit **Kanten glätten** entstehen an den Rändern
  Zwischenwerte.

## 7. Normalen

- 8 Bit RGB, Normale im **Kameraraum** (x nach rechts, y nach oben, z zum Betrachter):
  `rgb = normale · 0,5 + 0,5`. Eine zur Kamera zeigende Fläche ist also (128, 128, 255).
- Hintergrund (128, 128, 255). Für den Boden gilt dieselbe Einstellung wie bei Depth.
- Kanten sind geglättet (4-fach); an Objektkanten entstehen Mischwerte.

## 8. Objekt-IDs

- 8 Bit RGB, keine Kantenglättung. Jedes Objekt (Figur, Form, Requisit, Modell) erscheint
  einfarbig in einer festen, eindeutigen Farbe; Hintergrund und Boden sind schwarz (0, 0, 0).
- Die Farben werden in der Reihenfolge des Szenenbaums vergeben und hängen nur vom Szenenaufbau
  ab. Sie bleiben über die gesamte Sequenz gleich. Die Zuordnung Farbe → Objekt steht in
  `metadata.json` unter `passes.objectId.objects`.

## 9. Konturen und Lineart

![Konturen, Lineart und Canny-Kanten eines Frames der Beispielszene](bilder/linienbilder.jpg)

*Derselbe Frame wie oben als Linienbilder. Konturen und Lineart stammen aus der Geometrie, die
Canny-Kanten aus dem Farbbild – dort erscheinen deshalb auch Schattenränder.*

Beide Durchläufe sind Linienbilder, die **aus der Geometrie** berechnet werden: aus den Objekten,
ihrer Entfernung und ihren Flächenrichtungen im selben Frame. Licht, Schatten, Farben, Texturen
und Hintergrund haben keinen Einfluss; die Linien bleiben deshalb über eine Sequenz ruhig und
ändern sich nur, wenn sich Objekte oder Kamera bewegen.

- Graustufen, 8 Bit. Vorgabe: **helle Linien (255) auf schwarzem Grund (0)**; mit der Darstellung
  „Schwarz auf Weiß“ genau umgekehrt. Die Linien haben geglättete Kanten (Zwischenwerte).
- **Konturen** (`contour/`) enthalten
  - den **Umriss jedes Objekts** gegenüber dem Hintergrund und gegenüber anderen Objekten,
  - mit **Innere Konturen zeichnen** (Vorgabe: ein) zusätzlich Überdeckungen innerhalb eines
    Objekts – etwa einen Arm vor dem Körper oder eine zurückgesetzte Fläche. Bei den
    Standardfiguren werden Arme, Beine und Rumpf stets gegeneinander abgegrenzt, auch wenn ein
    Arm am Körper anliegt.
- **Lineart** (`lineart/`) enthält alles aus den Konturen (immer mit inneren Konturen) und
  zusätzlich die **Kanten der Formen**: Linien dort, wo zwei benachbarte Flächen um mehr als den
  **Knickwinkel** (Vorgabe 30°) gegeneinander geneigt sind – Würfelkanten, Stufen, Tischkanten.
  Gewölbte Flächen bleiben frei.
- **Lage der Linie:** Sie liegt auf dem Rand des jeweils vorderen Objekts, nicht mittig auf der
  Grenze. Eine Maske oder ein Objekt-ID-Bild desselben Frames schließt mit der Außenkante der
  Linie ab.
- **Linienstärke:** Die Einstellung gilt für 512 Pixel kurze Bildseite und wächst mit der
  Auflösung: `stärke_in_pixeln = einstellung · kurze_bildseite / 512`, mindestens 1 Pixel. Der
  tatsächliche Wert steht im Dialog und in `metadata.json` (`lineWidthPx`). Stärke und Darstellung
  gelten für beide Durchläufe gemeinsam.
- **Boden:** Der Boden erhält weder Umriss noch Linien (auch kein Horizont). Ein sichtbarer Boden
  verdeckt aber wie im Farbbild, was unter ihm liegt.
- **Genauigkeit:** Bis zur Größe Full HD werden die Kanten in doppelter Auflösung ermittelt und
  die Linien beim Verkleinern geglättet; darüber in Ausgabeauflösung.
- Als Überdeckung zählt ein Sprung in der Entfernung, der nicht zum Verlauf der Fläche passt.
  Schräge und gewölbte Flächen sowie Knicke zwischen zusammenhängenden Flächen ergeben in den
  Konturen keine Linie. Liegen zwei Teile desselben Objekts fast gleich weit entfernt
  aneinander (etwa die Finger eines importierten Modells an seinem Bein), fehlt dort die Linie.

## 10. Canny-Kanten

- Graustufen, 8 Bit, ausschließlich die Werte **0** (keine Kante) und **255** (Kante); die Linien
  sind einen Pixel breit und nicht geglättet.
- Berechnet aus dem **RGB-Bild desselben Frames** in Ausgabeauflösung – stets mit deckendem
  Hintergrund, auch wenn das RGB-Bild transparent exportiert wird.
- Das Verfahren entspricht `cv2.Canny(bild, untere_schwelle, obere_schwelle)` aus OpenCV mit
  dessen Vorgaben (Sobel-Ableitungen 3 × 3, Betrag als Summe der Beträge, je Bildpunkt der
  Farbkanal mit dem größten Betrag). Das Ergebnis stimmt **Bildpunkt für Bildpunkt** mit OpenCV
  überein. Wer in ComfyUI denselben Canny-Präprozessor auf `rgb/` anwendet, erhält also dasselbe
  Bild – der Durchlauf erspart diesen Schritt und legt die Kanten passend nummeriert bei.
- **Schwellen:** Vorgabe 100 und 200. Kanten oberhalb der oberen Schwelle zählen sicher; Kanten
  zwischen den Schwellen nur, wenn sie an einer sicheren Kante hängen. Vertauschte Werte werden
  geordnet, Nachkommastellen abgeschnitten.
- Anders als Konturen und Lineart hängen Canny-Kanten von **Licht, Schatten, Farben und
  Texturen** ab: Schattenränder und Muster ergeben Kanten, ein Objekt in der Farbe des
  Hintergrunds verliert seinen Umriss. Über eine Sequenz können einzelne Kanten flackern.

## 11. Vorschauvideo

Für Sequenzen kann der Export zusätzlich Videodateien schreiben (Exportdialog, Gruppe
„Vorschauvideo“). Sie sind zum Ansehen, Prüfen der Bewegung und Weitergeben gedacht; maßgebliche
Referenz bleiben die verlustfreien Bildfolgen.

- **Eine Datei je Durchlauf:** `video/<ordner>.mp4` bzw. `video/<ordner>.webm`, also etwa
  `video/rgb.mp4`, `video/depth.mp4` oder `video/mask_figur.mp4`. Ein Video entsteht nur für
  Durchläufe, die eingeschaltet und unter „Video aus“ gewählt sind.
- **Gleiche Bilder, gleiche Zeit:** Jedes Videobild wird aus denselben Pixeln kodiert wie das PNG
  desselben Frames. Das erste exportierte Bild liegt bei 0 s, Bild *i* bei `i / fps`; die Bildrate
  ist die der Timeline, die Bildzahl die der Sequenz.
- **Formate:** MP4 mit H.264 oder WebM mit VP9 (ersatzweise VP8). „Automatisch“ wählt MP4 und
  weicht auf WebM aus, wenn der Browser für die Bildgröße kein H.264 kodieren kann. Kodiert wird
  mit den Video-Encodern des Browsers (WebCodecs); welche vorhanden sind, zeigt der Dialog vor dem
  Start. Ohne passenden Encoder lässt sich der Export mit Video nicht starten.
- **Farben:** 8 Bit, sRGB, Farbunterabtastung 4:2:0. 16-Bit-Tiefenbilder werden für das Video auf
  8 Bit reduziert. Die Kompression verändert Tonwerte geringfügig – für exakte Werte (Depth,
  Masken, Objekt-IDs) die PNG-Dateien verwenden.
- **Keine Transparenz:** Ein transparenter RGB-Hintergrund erscheint im Video schwarz.
- **Gerade Pixelzahlen:** Bei ungerader Breite oder Höhe wird das Video rechts bzw. unten um eine
  Pixelreihe beschnitten; die PNG-Dateien bleiben unbeschnitten.
- **Nur das Video speichern:** Die Bildfolgen und Pose-JSON-Dateien entfallen, `metadata.json`
  und `LIESMICH.txt` bleiben. Mit genau einem Video entsteht kein Paket, sondern direkt die Datei
  `<projektname>_<ordner>.mp4` bzw. `.webm`.
- **Einzelbild:** Für einen einzelnen Frame wird kein Video geschrieben.

`metadata.json` führt die Videos unter `videos.files` auf: Datei, Durchlauf, Quellordner,
Container, Codec, Bildgröße, Bildrate, Bildzahl, Dauer und Dateigröße.

## 12. `metadata.json`

Die Datei beschreibt den Export vollständig. Wichtigste Felder:

| Feld | Inhalt |
| --- | --- |
| `format`, `schemaVersion` | `previs-studio-export`, Schema-Version (derzeit 1) |
| `generator`, `createdAt`, `project` | Programmversion, Zeitpunkt, Projektname und -kennung |
| `resolution`, `fps` | Bildgröße in Pixeln, Bilder pro Sekunde |
| `frames` | Anzahl, erste und letzte Frame-Nummer, Benennungsregel, Dauer der Timeline |
| `timestamps` | Liste aller exportierten Frames mit Zeitpunkt in Sekunden |
| `camera` | Name, Projektion, Sichtfeld, Brennweite, Nah-/Fernebene und unter `frames` Position, Ausrichtung (Quaternion) und Sichtfeld **für jeden Frame** |
| `passes` | je Durchlauf Ordner, Dateimuster, Kanäle, Bittiefe und die Kodierung wie oben beschrieben |
| `passes.depth` | `near`, `far`, `curve`, `nearIs`/`farIs`, `valueAtNear`/`valueAtFar`, `backgroundValue`, `formula`, `ground` |
| `passes.pose` | Topologie, Punkte mit Farben, Verbindungen, Zeichenregeln, Verdeckungsregel, Zustände, Liste der Personen |
| `passes.mask.layers` | je Ebene Name, Ordner und die enthaltenen Objekte |
| `passes.objectId.objects` | Kennung, Name, Typ und Farbe jedes Objekts |
| `passes.contour`, `passes.lineart` | Darstellung (`lineValue`, `backgroundValue`), Linienstärke in Pixeln (`lineWidthPx`) samt Regel, Inhalt (`content`), `innerContours` bzw. `creaseAngle`, Herkunft |
| `passes.canny` | `lowThreshold`, `highThreshold`, Verfahren, Quelle |
| `objects` | alle Objekte der Szene mit Kennung, Name, Typ, übergeordnetem Objekt |
| `imageSequences` | `true`, wenn Bildfolgen geschrieben wurden; `false` bei „Nur das Video speichern“ |
| `videos` | `null` oder die Vorschauvideos: Zeitregel und unter `files` je Datei Pfad, Durchlauf, Quellordner, Container, Codec, Größe, Bildrate, Bildzahl, Dauer, Bytes |
| `files` | Anzahl und Gesamtgröße der Dateien |
| `cameraSet` | nur im Ordner einer Kamera bei einem Export mit mehreren Kameras: `folder`, `position` (ab 1), `count` und `index` (Pfad zur Übersicht) |

**Übersicht bei mehreren Kameras.** Im obersten Ordner eines Pakets mit mehreren Kameras liegt
eine `metadata.json` mit eigenem Format; die vollständige Beschreibung jeder Kamera steht in deren
Ordner.

| Feld | Inhalt |
| --- | --- |
| `format`, `schemaVersion` | `previs-studio-export-index`, Schema-Version (derzeit 1) |
| `generator`, `createdAt`, `project`, `resolution`, `fps` | wie oben |
| `frames`, `timeRange` | Anzahl, erste und letzte Frame-Nummer, Benennungsregel, Zeitbereich |
| `layout` | Aufbau der Pfade: `<kamera>/<durchlauf>/frame_%06d.png` usw. |
| `cameras` | je Kamera `position` (ab 1), `id`, `name`, `folder`, Projektion mit Sichtfeld und Brennweite, Pfade zu `metadata` und `readme`, die `videos` sowie Anzahl und Größe der Dateien des Ordners |
| `passes` | je Durchlauf Kennung, Ordner, Bezeichnung und Dateimuster |
| `imageSequences` | wie oben |
| `files` | Anzahl aller Dateien des Pakets und ihre Gesamtgröße ohne die Übersicht |

Koordinatensystem der Kamera-Angaben: rechtshändig, Meter, Y nach oben; die Kamera blickt entlang
ihrer lokalen −Z-Achse. Die Brennweite bezieht sich auf 24 mm Sensorhöhe:
`brennweite = 12 mm / tan(vertikales Sichtfeld / 2)`.

`LIESMICH.txt` fasst dieselben Angaben in wenigen Zeilen für Menschen zusammen.

## 13. Was nicht exportiert wird

Die folgenden Ausgaben sind geplant, aber noch nicht enthalten und in der Anwendung als
„ausstehend“ gekennzeichnet:

- Hand- und Gesichtspunkte im Pose-Durchlauf
