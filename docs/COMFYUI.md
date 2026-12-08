# Verwendung in ComfyUI

Previs Studio erzeugt **Referenzen** – Bilder und Bildfolgen, die ein Bild- oder Videomodell in
ComfyUI steuern. Nach ComfyUI gelangen sie auf zwei Wegen:

- **direkt**, über das Custom-Node-Paket **Previs Bridge**: Der Editor sendet die Referenzen an
  ComfyUI, eine Node stellt sie dort als Bild- und Maskenausgänge bereit
  ([Abschnitt 2](#2-direkte-verbindung-previs-bridge));
- **über Dateien**: Export als ZIP oder Ordner, in ComfyUI mit Ladeknoten einlesen
  ([Abschnitt 3](#3-dateien-laden-ohne-bridge)).

Beide Wege liefern dieselben Bilder in derselben Kodierung. Der Editor bleibt in beiden Fällen
eine eigenständige Anwendung.

Drei Dinge sind zu unterscheiden:

| | Was es ist | Wer es liest |
| --- | --- | --- |
| **`.previs`-Datei** | Projekt von Previs Studio: Szene, Posen, Animation, importierte Modelle | nur Previs Studio |
| **Referenzstand** (direkt gesendet) oder **Exportpaket** (ZIP oder Ordner) | Referenzbilder je Frame und `metadata.json` | ComfyUI – über die Node „Previs Bridge“ oder über Knoten zum Laden von Bildern |
| **ComfyUI-Workflow** (`.json`) | Knotengraph mit Modellen und Einstellungen | nur ComfyUI |

Der Editor erzeugt **keine** ComfyUI-Workflows. Den Workflow baut oder wählt man in ComfyUI
selbst, passend zum verwendeten Modell; das Paket Previs Bridge bringt drei Beispielworkflows als
Ausgangspunkt mit.

> **Wichtig:** Welche Referenzarten sich auswerten lassen und wie stark sie wirken, hängt vom
> Modell und vom Workflow ab. Referenzen steuern Komposition, Körperhaltung und Bewegung – sie
> garantieren kein identisches Ergebnis. Eine pauschale Zusage, dass die Referenzen mit jedem
> Modell funktionieren, gibt es nicht.

## 1. Welche Referenz wofür

| Ordner / Ausgang der Node | Typische Verwendung | Präprozessor in ComfyUI |
| --- | --- | --- |
| `rgb/` · `rgb` | Ausgangsbild oder -video (Image-to-Image, Video-to-Video), Vorlage für Kanten- oder Lineart-Präprozessoren, Kontrollansicht | je nach Zweck |
| `depth/` · `depth` | Tiefensteuerung (Depth-ControlNet, tiefengesteuerte Videomodelle): räumliche Staffelung und Kamerabewegung | **keiner** – das Bild ist bereits ein Tiefenbild |
| `pose/` · `pose` | Posensteuerung (OpenPose-ControlNet, posengesteuerte Videomodelle): Körperhaltung und Bewegung der Figuren | **keiner** – das Bild ist bereits ein OpenPose-Bild |
| `pose_keypoints/` | dieselbe Pose als Zahlen, für Knoten, die OpenPose-JSON lesen, oder für eigene Auswertung | – |
| `mask_<ebene>/` · `mask` | Bereiche festlegen: Inpainting, regionale Prompts, eine Figur getrennt vom Hintergrund behandeln, Compositing | keiner |
| `normal/` · `normal` | Oberflächenrichtung (Normal-ControlNet) | keiner |
| `object_id/` · `object_id` | einzelne Objekte über ihre Farbe auswählen, z. B. um daraus weitere Masken zu bilden | Farbe → Maske |
| `contour/`, `lineart/` · `contour`, `lineart` | Formsteuerung über Linien (Lineart-, Scribble- oder Kanten-ControlNet, liniengesteuerte Videomodelle): Umrisse und Kanten ohne Licht und Textur | **keiner** – das Bild ist bereits ein Linienbild |
| `canny/` · `canny` | Kantensteuerung (Canny-ControlNet) | **keiner** – das Bild ist bereits ein Canny-Bild |
| `metadata.json` | Nachschlagen: Auflösung, Bildrate, Tiefenbereich, Kamerawerte je Frame, Farbe je Objekt | – |

Die genaue Kodierung jedes Durchlaufs steht in [EXPORTFORMATE.md](EXPORTFORMATE.md).

Weil Depth-, Pose-, Linien- und Canny-Bilder fertig vorliegen, schaltet man im Workflow den
jeweiligen Präprozessor (Tiefenschätzung, Pose-Erkennung, Lineart, Canny) **aus** bzw. lässt ihn
weg. Ein Präprozessor würde
das Referenzbild wie ein Foto behandeln und daraus erneut – und schlechter – schätzen.

## 2. Direkte Verbindung: Previs Bridge

Das Custom-Node-Paket liegt im Repository unter `comfyui/previs_bridge/`. Die vollständige
Anleitung – Einstellungen, Verbindungsarten, Fehlermeldungen, Protokoll – steht in
[`comfyui/previs_bridge/LIESMICH.md`](../comfyui/previs_bridge/LIESMICH.md). Hier das Wesentliche.

### Einrichten

1. Den Ordner `comfyui/previs_bridge` nach `ComfyUI/custom_nodes/` kopieren und ComfyUI neu
   starten. Zusätzliche Python-Pakete sind nicht nötig.
2. Im Startprotokoll von ComfyUI steht die Adresse für den Editor, in der Vorgabe
   `http://127.0.0.1:8189`.
3. In Previs Studio **Projekt → An ComfyUI senden …** wählen (oder im Exportdialog das Ziel
   **ComfyUI**). Läuft ComfyUI auf demselben Rechner, zeigt der Status ohne weitere Eingabe
   „Verbunden“. Sonst **Adresse**, **Kanal** und – falls im Paket festgelegt – **Schlüssel**
   eintragen; **Verbindung prüfen** fragt erneut ab.

Adresse, Kanal und Schlüssel gehören zum Rechner, nicht zur Szene: Sie stehen im Speicher des
Browsers und nicht in der Projektdatei. Im Projekt steht nur, dass das Ziel „ComfyUI“ gewählt ist.

### Senden und verwenden

1. Im Exportdialog Durchläufe und Umfang wählen und **An ComfyUI senden** klicken. Übertragen wird
   dasselbe wie bei einem Ordner-Export: die Bildfolgen aller gewählten Durchläufe, die
   Pose-Dateien, `metadata.json` und `LIESMICH.txt`. Ein Vorschauvideo entsteht dabei nicht.
2. In ComfyUI die Node **Previs Bridge** (Kategorie „Previs Studio“) in den Workflow setzen und
   ihre Ausgänge verbinden:

   | Ausgang | Typ | Verbinden mit |
   | --- | --- | --- |
   | `rgb`, `depth`, `pose`, `normal`, `object_id`, `contour`, `lineart`, `canny` | IMAGE | Eingang `image` von „Apply ControlNet“, Steuereingang eines Videomodells (zum Beispiel `control_video`), Vorschau, „Create Video“ |
   | `mask` | MASK | jeder Maskeneingang; die Ebene wählt das Feld `maske` |
   | `fps` | FLOAT | Bildrate von „Create Video“ |
   | `frame_count`, `width`, `height` | INT | Länge und Bildgröße des leeren Latents bzw. des Videomodells |
   | `info` | STRING | Anzeige: Projekt, Kanal, Stand, Kamera, Frames |

   Eine Bildfolge kommt als Stapel in der Reihenfolge der Frames an, ein Einzelbild als Stapel
   mit einem Bild. Geladen werden nur die Ausgänge, die verbunden sind.
3. Den Workflow ausführen. Mit der Option **Nach dem Senden den in ComfyUI geöffneten Workflow
   ausführen** geschieht das von selbst, sobald der Stand angekommen ist.

![Beispielworkflow „Vorschau“ in ComfyUI: Die Node „Previs Bridge“ liefert RGB, Depth und Pose der gesendeten Szene, darunter das Video mit der Bildrate des Editors](bilder/comfyui-vorschau.jpg)

Die Felder der Node heißen `kanal`, `stand`, `maske` und `kamera` – in jeder Sprache der
ComfyUI-Oberfläche. ComfyUI bietet kein Deutsch an; die Node zeigt deshalb überall ihre eigenen,
deutschen Hinweistexte und ihre deutsche Hilfeseite (Node auswählen, Reiter **Info**).

**Fehlt etwas** – kein Stand im Kanal, ein verbundener Durchlauf wurde nicht gesendet, die Kamera
ist unbekannt –, bricht die Ausführung an der Node ab. Der Grund erscheint in ComfyUI sofort
oben rechts als Meldung **Previs Bridge**, mit dem Hinweis, was im Editor zu senden oder in
welchem Feld etwas zu ändern ist.

**Szene geändert?** Erneut senden – jedes Senden legt einen neuen **Stand** an (`000001`,
`000002`, …). Der Stand im Feld `stand` der Node ist in der Vorgabe `aktuell`; eine Nummer hält
einen bestimmten Stand fest.

**Ein Stand je Ausführung.** Ein Stand wird erst veröffentlicht, wenn er vollständig angekommen
ist. Beim Einreihen eines Workflows wird jede Bridge-Node auf den Stand festgelegt, der in diesem
Augenblick aktuell ist; was der Editor während des Laufs sendet, gilt erst für den nächsten.
Alle Ausgänge einer Ausführung stammen deshalb aus derselben Fassung der Szene. Liegt kein neuer
Stand vor, rechnet ComfyUI die Node nicht erneut.

**Mehrere Szenen** trennt man über Kanäle: im Editor unter **Kanal**, in der Node im Feld `kanal`.

**Mehrere Kameras.** Sind im Exportdialog unter **Mehrere Kameras** mehrere angekreuzt, enthält
ein Stand die Bilder aller Kameras – je Frame aus demselben Szenenzustand, mit derselben
Bildgröße, Bildrate und Bildzahl. Eine Node gibt die Bilder **einer** Kamera aus; welche, bestimmt
ihr Feld `kamera`: der Name der Kamera, ihr Ordnername oder ihre laufende Nummer (`1`, `2`, …, in
der Reihenfolge des Szenenbaums). Leer bedeutet die erste Kamera. Für mehrere Kameras im selben
Workflow legt man je Kamera eine Node an; sie verwenden innerhalb einer Ausführung denselben
Stand. Ein unbekannter Name führt zu einer Fehlermeldung, die die vorhandenen Kameras nennt.

### Beispielworkflows

In `comfyui/previs_bridge/example_workflows/`, in ComfyUI in der Vorlagenauswahl unter dem Namen
des Pakets:

| Datei | Inhalt | Modelle |
| --- | --- | --- |
| `previs_bridge_vorschau.json` | zeigt RGB, Depth und Pose an und speichert die RGB-Folge mit der Bildrate des Editors als Video – zum Prüfen der Verbindung | keine |
| `previs_bridge_controlnet_sd15.json` | Bild aus Text, gelenkt von Depth und Pose (zwei ControlNets) | Stable Diffusion 1.5, ControlNet Depth und OpenPose |
| `previs_bridge_video_wan_vace.json` | Video aus Text, gelenkt von der Pose-Folge, mit Bildzahl, Größe und Bildrate des Editors | Wan 2.1 VACE 1.3B, Text-Encoder, VAE |

### Stand der Prüfung

Geprüft ist der ganze Weg vom Editor bis zu den Ausgängen der Node – in einer echten
ComfyUI-Installation und, für die Prüfungen ohne ComfyUI, mit einem Ersatz-Wirt.

**In ComfyUI** (`PREVIS_COMFYUI=/pfad/zu/ComfyUI npm run test:comfyui`). Gelaufen mit
ComfyUI 0.47.0 (Oberfläche 1.61.13, aus dem Quelltext installiert, Linux, Python 3.13,
PyTorch 2.15 auf der CPU); alle 35 Einzelprüfungen bestanden:

- **Start:** ComfyUI lädt das Paket ohne Fehlermeldung aus `custom_nodes`, meldet die Node mit
  vier Feldern und 14 Ausgängen an und liefert Erweiterung, Vorlagen und Hilfeseite aus; der
  Bridge-Server antwortet auf seinem eigenen Port und auf dem von ComfyUI.
- **Editor:** Der Status zeigt „Verbunden“ samt ComfyUI-Version; eine Sequenz mit allen neun
  Durchläufen wird gesendet, die abgelegten Dateien gleichen dem Export des Editors.
- **Ausführung:** Alle Ausgänge der Node stimmen Bildpunkt für Bildpunkt mit den gesendeten
  PNG-Dateien überein (Farbbilder in 8 Bit, Depth in 16 Bit, Maske), dazu Bildrate, Bildzahl und
  Bildgröße. Die Ausgänge passen an die Nodes von ComfyUI („Save Image“, „Convert Mask to Image“,
  „EmptyImage“, „Preview as Text“, „Create Video“ und „Save Video“). Ohne neuen Stand rechnet
  ComfyUI die Node nicht erneut. Sendet der Editor während eines laufenden Workflows, bleibt
  dieser bei seinem Stand; der nächste Lauf verwendet den neuen. Eine Nummer im Feld `stand` hält
  einen Stand fest; das Feld `kamera` wählt aus zwei Kameras. Fehlermeldungen: unbekannte Kamera,
  nicht gesendeter Durchlauf, leerer Kanal, unbrauchbare Angabe im Feld `stand`. Auch das Senden
  über die KI-Anbindung (`run_export` mit dem Ziel ComfyUI) kommt an.
- **Oberfläche von ComfyUI:** Erweiterung und Einstellungen sind angemeldet; der Knopf
  **Verbindung prüfen** meldet Stand und Adresse; ein neuer Stand wird angezeigt; mit der Option
  „Nach dem Senden … ausführen“ startet ComfyUI den geöffneten Beispielworkflow von selbst und
  schreibt Vorschaubilder und ein MP4 mit der Bildrate der Szene; scheitert die Node, steht der
  Grund sofort als Meldung da; Feldnamen, Beschreibung, Hilfeseite und Einstellungen erscheinen
  auf Deutsch. Die drei Beispielworkflows lassen sich laden, ihre Anordnung ist in der Oberfläche
  nachgemessen (keine überdeckten Nodes oder Gruppentitel, Notizen vollständig lesbar).
- **Über den Port von ComfyUI:** Ohne `--enable-cors-header` erklärt der Editor, warum die
  Verbindung scheitert; mit der Option und abgeschaltetem eigenem Port sendet er über die Adresse
  von ComfyUI. Ein im Paket festgelegter Zugangsschlüssel wird verlangt und geprüft (fehlend,
  falsch, richtig).

Die Prüfung startet ComfyUI mit einem eigenen, leeren Arbeitsordner (`--base-directory`) auf
freien Ports und kopiert das Paket dorthin; die Installation selbst bleibt unverändert. Modelle
und eine Grafikkarte braucht sie nicht.

**Ohne ComfyUI**, mit dem Ersatz-Wirt `comfyui/tests/mini_comfy.py`, der das Paket so lädt, wie
ComfyUI Custom Nodes lädt, und die verwendeten Schnittstellen nachstellt:

- Im Browser (`npm run test:erweiterungen`, Abschnitt „Direkte Übertragung an ComfyUI“): Senden
  aus dem Exportdialog, abgelegte Dateien, Ausgänge der Node als PyTorch-Tensoren im Vergleich
  mit den gesendeten PNG-Dateien, Bildrate und Bildzahl, fester Stand je Ausführung,
  Abbruch, Zugangsschlüssel, Fehlermeldungen. Der Abschnitt „Mehrere Kameras in einem
  Exportlauf“ sendet einen Stand mit drei Kameras und prüft die Auswahl über das Feld `kamera`
  (leer, Name, Ordner, Nummer, unbekannter Name) sowie zwei Nodes im selben Workflow.
- Das Paket für sich (`python -m unittest discover -s comfyui/tests`): Ablage, Protokoll,
  Zugangsregeln, Node, Beispielworkflows – mit und ohne PyTorch.
- Die Erweiterung der ComfyUI-Oberfläche (`node comfyui/tests/test_weboberflaeche.mjs`) gegen
  nachgestellte Module `app` und `api`.

**Nicht geprüft:**

- **Die beiden Beispielworkflows mit Modellen** (ControlNet mit Stable Diffusion 1.5, Video mit
  Wan 2.1 VACE) wurden nicht gerechnet – es standen weder Modelldateien noch eine Grafikkarte zur
  Verfügung. Belegt ist, dass ComfyUI 0.47.0 sie lädt, alle Nodes kennt und Verbindungen und
  Einstellungen annimmt; beanstandet werden allein die fehlenden Modelldateien. Wie gut ein
  bestimmtes ControlNet oder Videomodell den Referenzen folgt, ist damit nicht belegt.
- **Andere ComfyUI-Versionen**, die Desktop-App und die portable Fassung für Windows.
- **ComfyUI auf einem anderen Rechner:** Die echte Installation lief auf demselben Rechner wie der
  Editor. Die Regeln für Netzwerkadressen, Herkunft und Hostnamen sind nur in den Prüfungen ohne
  ComfyUI abgedeckt.

Aufbau und Schnittstellen folgen der veröffentlichten Entwicklerdokumentation von ComfyUI; die
Beispielworkflows sind mit den offiziellen Workflow-Vorlagen abgeglichen (Namen, Ein- und
Ausgänge, Reihenfolge der Einstellfelder der verwendeten Nodes), Größe und Lage ihrer Nodes
stammen aus Messungen in der Oberfläche von ComfyUI 0.47.0.

Fest eingeplant sind dokumentierte Schnittstellen: Nodes über `NODE_CLASS_MAPPINGS`,
`WEB_DIRECTORY`, eigene Routen über `PromptServer.instance.routes`, Meldungen über `send_sync`,
die verborgenen Eingänge `PROMPT` und `UNIQUE_ID`, `IS_CHANGED`, der Eingabeordner über
`folder_paths`, in der Oberfläche `registerExtension`, `api.addEventListener`, `api.fetchApi`
sowie Meldungen und Einstellungen. Die folgenden nutzt das Paket **nur, wenn sie vorhanden sind**;
fehlt eine, arbeitet es ohne sie weiter (in ComfyUI 0.47.0 sind alle vorhanden):

| Schnittstelle von ComfyUI | Wofür | Ohne sie |
| --- | --- | --- |
| `PromptServer.instance.add_on_prompt_handler` | Stand beim Einreihen festlegen | Der Stand wird bei der Ausführung festgelegt – weiterhin einer je Lauf; die Node lädt dann alle Durchläufe des Stands statt nur der verbundenen. |
| `prompt_queue.get_current_queue_volatile` bzw. `get_current_queue` | Stände behalten, die ein wartender Workflow noch braucht | Es bleiben nur die neuesten Stände je Kanal (`keep_revisions`). |
| `comfy.utils.ProgressBar` | Fortschrittsbalken der Node beim Laden | kein Balken |
| `comfy.model_management.throw_exception_if_processing_interrupted` | Laden bei „Abbrechen“ sofort beenden | Der Abbruch wirkt nach dem Laden. |
| `PromptServer.instance.port`, `.sockets`, `comfyui_version` | Statusanzeige im Editor (Version, geöffnete Fenster) | Die Angaben fehlen in der Anzeige. |
| `OUTPUT_TOOLTIPS`, `SEARCH_ALIASES`, `DESCRIPTION`, `web/docs/`, `example_workflows/` | Hinweistexte, Suche, Hilfe und Vorlagen in der Oberfläche | Ältere Versionen übergehen die Angaben. |
| Ereignis `execution_error` (Oberfläche) | Grund eines Fehlers der Node sofort als Meldung anzeigen | Der Grund steht nur dort, wo ComfyUI Fehler anzeigt. |
| `app.queuePrompt`, `app.rootGraph`, Untergraphen (Oberfläche) | Start des geöffneten Workflows auf Wunsch des Editors | Eine Meldung nennt den Grund; der Workflow wird von Hand gestartet. |
| `navigator.locks` (Browser) | Start genau einmal, auch wenn ComfyUI in mehreren Fenstern geöffnet ist | Die Fenster stimmen sich über den Speicher des Browsers ab; in seltenen Fällen starten zwei zugleich. |

## 3. Dateien laden (ohne Bridge)

- **Einzelbild:** der eingebaute Knoten zum Laden eines Bildes. In Previs Studio dafür den Umfang
  „Aktueller Frame“ wählen.
- **Bildfolge:** ein Knoten, der alle Bilder eines Ordners in sortierter Reihenfolge als Stapel
  lädt. Solche Knoten stammen meist aus Erweiterungen (verbreitet ist etwa „Load Images (Path)“
  aus der Video-Helper-Suite); Namen und Verfügbarkeit ändern sich mit den Versionen. Das ZIP
  vorher entpacken und **je Durchlauf den jeweiligen Unterordner** angeben.
- Die Dateinamen sind sechsstellig nummeriert und damit alphabetisch gleich zeitlich sortiert.
  Alle Ordner enthalten dieselben Frame-Nummern – lädt man sie mit denselben Einstellungen (Start,
  Anzahl, Schrittweite), gehören die Bilder gleicher Position zusammen.
- **Masken** lädt man als Maske bzw. wandelt das Graustufenbild in eine Maske um (Weiß = Bereich).
- **Mehrere Kameras:** Ein Export mit mehreren Kameras enthält je Kamera einen Ordner mit
  denselben Unterordnern (`<kamera>/rgb/`, `<kamera>/depth/`, …). Man gibt dem Ladeknoten also
  den Unterordner der gewünschten Kamera an. Die Frame-Nummern sind in allen Kameraordnern
  gleich; welche Kameras enthalten sind und wie ihre Ordner heißen, steht in der `metadata.json`
  auf der obersten Ebene.
- **Vorschauvideo:** Ist im Exportdialog „Vorschauvideo“ eingeschaltet, liegt unter `video/` je
  gewähltem Durchlauf eine MP4- oder WebM-Datei mit denselben Bildern und derselben Bildrate. Ein
  Knoten zum Laden von Videos kann sie verwenden; weil das Video verlustbehaftet komprimiert ist,
  sind für Depth, Pose, Masken und Objekt-IDs die PNG-Bildfolgen die bessere Wahl.
- Auch direkt gesendete Stände liegen als Dateien vor – unter
  `ComfyUI/input/previs_bridge/<kanal>/<stand>/`, mit demselben Aufbau wie ein Ordner-Export. Sie
  lassen sich also zusätzlich mit jedem anderen Ladeknoten verwenden.

## 4. Einstellungen, die zusammenpassen müssen

| Einstellung | In Previs Studio | In ComfyUI |
| --- | --- | --- |
| **Auflösung** | Szeneneinstellungen → Ausgabe | Breite und Höhe der Generierung |
| **Bildanzahl** | Dauer × Bilder pro Sekunde, oder der Bereich im Exportdialog | Länge des Videos in Frames |
| **Bildrate** | Bilder pro Sekunde in der Timeline | Bildrate beim Zusammenfügen des Videos |
| **Seitenverhältnis** | Bildformat | muss dem des Modells bzw. Workflows entsprechen |

Alle vier Werte stehen in `metadata.json` und in `LIESMICH.txt`. Die Node „Previs Bridge“ gibt
sie als `width`, `height`, `frame_count` und `fps` aus – verbindet man diese Ausgänge mit dem
Workflow, stimmen die Werte ohne Abtippen überein.

**Auflösung gleich in Previs Studio passend wählen.** Viele Modelle verlangen Seitenlängen, die
durch 8, 16 oder 32 teilbar sind, und arbeiten nur in bestimmten Größen gut. Am saubersten ist es,
die Ausgabeauflösung schon im Projekt so einzustellen und in ComfyUI nicht mehr zu skalieren. Muss
doch skaliert werden: alle Durchläufe gleich skalieren und für Depth, Masken und Objekt-IDs ein
Verfahren ohne Zwischenwerte („nearest“) verwenden – weiches Skalieren erzeugt an Kanten falsche
Tiefen und Farben.

**Bildanzahl an das Modell anpassen.** Manche Videomodelle erwarten bestimmte Längen (etwa ein
Vielfaches von 4 plus 1) oder haben eine Obergrenze. Die Länge legt man über Dauer und Bildrate
der Timeline oder über einen Bereich im Exportdialog fest. Zur Erinnerung: 5 Sekunden bei
24 Bildern/s sind 120 Frames (Nummern 0 bis 119).

**Bildrate.** Die Referenzen legen fest, was in jedem Frame geschieht. Spielt der Workflow das
Ergebnis mit einer anderen Bildrate ab, läuft die Bewegung entsprechend schneller oder langsamer.

## 5. Hinweise zu den einzelnen Durchläufen

### Depth

- **Nah = hell** ist die Vorgabe und bei Tiefensteuerungen üblich. Erwartet ein Modell das
  Gegenteil, im Exportdialog **Nah = dunkel** wählen.
- **Tiefenbereich:** Liegt die Szene nur in einem kleinen Teil des Bereichs, ist das Bild flau und
  die Steuerung schwach. **An Szene anpassen** setzt die Grenzen passend für alle Frames. Die
  Grenzen bleiben über die ganze Sequenz gleich – das Tiefenbild flackert also nicht, wenn sich
  Figuren oder Kamera bewegen.
- **Verlauf:** Viele Tiefensteuerungen wurden mit geschätzten Tiefenbildern trainiert (MiDaS,
  Depth Anything und ähnliche), deren Helligkeit dem Kehrwert der Entfernung folgt. Dem kommt der
  Verlauf **Invers (Disparität)** am nächsten. Der Verlauf **Linear** verteilt die Graustufen
  gleichmäßig in Metern. Beide funktionieren in der Praxis; wirkt die räumliche Staffelung im
  Ergebnis falsch, den anderen Verlauf probieren.
- **8 oder 16 Bit:** Die üblichen Bildlader verarbeiten 8 Bit; das genügt für die Steuerung.
  16 Bit lohnt sich nur, wenn der verwendete Lader und die folgenden Knoten 16 Bit erhalten. Die
  Node „Previs Bridge“ gibt 16-Bit-Tiefenbilder mit ihrer vollen Abstufung weiter.
- **Boden:** Mit Boden erkennt das Modell die Standfläche und den Horizont besser. Ohne Boden
  hebt sich die Figur klarer vom Hintergrund ab.

### Pose

- Format **OpenPose BODY_18** mit den üblichen Farben – direkt als Eingabe einer
  OpenPose-Steuerung verwendbar.
- **Hände und Gesicht** sind in der Vorgabe enthalten: je Hand 21 Punkte mit farbigen
  Verbindungen, im Gesicht 70 weiße Punkte (ohne Pupillen 68) – gezeichnet wie von den
  Vorverarbeitungen „OpenPose“ und „DWPose“. Damit lassen sich Fingerhaltung und Mimik steuern,
  soweit das verwendete Modell mit solchen Bildern trainiert wurde („openpose_full“, DWPose,
  viele Video-Steuerungen). Erwartet ein Modell nur den Körper, **Hände** und **Gesicht** im
  Exportdialog abschalten; das Bild entspricht dann dem reinen Körperskelett.
- **Kleine Figuren:** Hand- und Gesichtspunkte liegen bei kleinen Figuren enger beieinander als
  ihr Punktradius und verschmelzen zu einem Fleck. Für lesbare Hände und Gesichter die Figur
  größer ins Bild nehmen oder höher auflösen; hilft das nicht, Hände und Gesicht abschalten.
- **Gesichtsform:** Die Gesichtspunkte liegen auf dem Kopf der Gliederpuppe, der länglicher ist
  als ein menschliches Gesicht. Sie steuern Blickrichtung, Mundöffnung und Ausdruck; die
  Gesichtsform selbst bestimmt das Modell aus Prompt und Referenzbild.
- **Verdeckung:** In der Vorgabe werden Nase, Augen, Ohren und die Gesichtspunkte ausgeblendet,
  wenn sie nicht zu sehen sind; von hinten entfällt das Gesicht ganz. So erkennt das Modell, ob
  eine Figur zur Kamera oder von ihr weg blickt. Stehen Figuren hintereinander, können sich
  Skelette überlagern; hilft das dem Ergebnis nicht, die Einstellung **Alle verdeckten Punkte
  weglassen** wählen – sie lässt auch verdeckte Finger weg.
- **Linienstärke:** Die Linienbreite folgt der Bildgröße. Bei kleinen Figuren im Bild kann eine
  geringere Linienstärke die Punkte besser trennen.
- Importierte Modelle erscheinen nur, wenn ihr Skelett als Humanoid erkannt wurde; Nase, Augen
  und Ohren sind bei ihnen geschätzt. Handpunkte liefern sie, wenn ihre Fingerknochen zugeordnet
  sind, Gesichtspunkte nicht.

### Masken und Objekt-IDs

- Masken berücksichtigen Verdeckung: Weiß ist nur, was von der gewählten Figur tatsächlich zu
  sehen ist. Das passt zu dem, was im RGB-Bild an dieser Stelle steht.
- Für eine weiche Kante die Maske in ComfyUI weichzeichnen oder beim Export **Kanten glätten**
  einschalten.
- Aus dem Objekt-ID-Bild lässt sich nachträglich eine Maske für jedes beliebige Objekt bilden,
  indem man seine Farbe auswählt (Zuordnung in `metadata.json`). Das Bild hat bewusst keine
  Kantenglättung, damit jede Farbe eindeutig bleibt.

### Normalen

- Kameraraum, Rot = rechts, Grün = oben, Blau = zum Betrachter. Welche Achsenrichtungen ein
  Normalenmodell erwartet, ist nicht einheitlich; wirkt die Beleuchtung im Ergebnis seitenverkehrt
  oder auf dem Kopf, den roten bzw. grünen Kanal invertieren.

### Konturen, Lineart und Canny

- **Konturen und Lineart** sind die ruhigste Liniensteuerung: Sie stammen aus der Geometrie und
  flackern nicht mit Licht oder Schatten. *Konturen* zeigen nur Umrisse und Überdeckungen –
  passend, wenn das Modell die Flächen frei füllen soll. *Lineart* zeigt zusätzlich die Kanten der
  Formen und legt Möbel, Räume und Requisiten genauer fest.
- **Weiß auf Schwarz** ist die Vorgabe und das, was Lineart-, Scribble- und Kanten-ControlNets als
  Eingabe erwarten (ihre Präprozessoren liefern dasselbe). Ein Modell, das eine Zeichnung auf
  weißem Papier erwartet, braucht **Schwarz auf Weiß**.
- **Linienstärke:** Lineart-Modelle sind an dünne Linien gewöhnt (Vorgabe 1,5), Scribble-Modelle
  an kräftige (etwa 3 bis 5).
- **Canny** entspricht dem, was ein Canny-Präprozessor (OpenCV) mit denselben Schwellen aus der
  RGB-Folge machen würde – Bildpunkt für Bildpunkt. Canny folgt dem Farbbild: Schattenränder und
  Texturen werden zu Kanten. Soll nur die Form zählen, eignen sich Konturen oder Lineart besser,
  oder das RGB-Bild wird im Darstellungsmodus **Ton** und ohne Schatten gerendert.
- Die Figuren sind Gliederpuppen: Im Lineart erscheinen auch ihre Gelenkkugeln. Stört das, die
  Konturen verwenden oder den Knickwinkel erhöhen.

### RGB

- Im Darstellungsmodus **Ton** entsteht ein neutrales, mattes Bild ohne ablenkende Farben – gut
  als Kompositionsvorlage oder für Präprozessoren, die Previs Studio nicht selbst ersetzt (etwa
  weiche Kanten oder Segmentierung).

## 6. Empfohlener Ablauf

1. In Previs Studio Auflösung, Dauer und Bildrate so einstellen, wie das Modell sie verlangt.
2. Zuerst **ein Einzelbild** senden oder exportieren (Umfang „Aktueller Frame“) und den Workflow
   damit einrichten: Stimmen Bildausschnitt, Tiefenbereich und Pose?
3. Dann die **Sequenz** senden – oder exportieren, das ZIP entpacken und je Durchlauf den
   Unterordner laden.
4. Präprozessoren für Depth, Pose, Lineart und Canny abschalten. Auflösung und Bildanzahl im
   Workflow mit den Ausgängen der Node verbinden oder auf die Werte aus `LIESMICH.txt` stellen.
5. Mit wenigen Frames testen, dann die ganze Länge rechnen.

## 7. Grenzen

- Das Ergebnis hängt vom Modell, vom Workflow, vom Prompt und vom Zufallswert ab. Gleiche
  Referenzen liefern mit verschiedenen Modellen sehr unterschiedliche Bilder.
- Referenzen legen Haltung, Lage und Bewegung fest – nicht Gesichter, Kleidung, Hände oder
  Materialien. Dafür sind Prompt und gegebenenfalls weitere Referenzen zuständig.
- Nicht jedes Modell wertet jede Referenzart aus, und nicht jedes erlaubt mehrere zugleich.
- Sehr kleine Figuren im Bild ergeben Posen, deren Punkte sich überdecken; die Steuerung ist dann
  ungenau. Größere Auflösung oder ein näherer Bildausschnitt helfen.
- Previs Studio prüft nicht, ob ein bestimmtes Modell mit den Referenzen zurechtkommt, und wurde
  mit keinem ControlNet oder Videomodell getestet. Das Paket Previs Bridge lief in ComfyUI 0.47.0;
  andere Versionen und Erweiterungen anderer Anbieter sind nicht geprüft, siehe
  [Stand der Prüfung](#stand-der-prüfung).
- Die direkte Verbindung überträgt unkomprimierte PNG-Folgen über das Netzwerk bzw. die lokale
  Schnittstelle. Lange Sequenzen in hoher Auflösung brauchen entsprechend Zeit und Platz im
  Eingabeordner von ComfyUI; je Kanal bleiben die drei neuesten Stände liegen.
