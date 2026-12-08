# Verwendung in ComfyUI

Previs Studio erzeugt **Referenzdateien** – Bilder und Bildfolgen, die ein Bild- oder Videomodell
in ComfyUI steuern. Die Verbindung zwischen beiden Programmen sind diese Dateien; eine direkte
Übergabe an einen laufenden ComfyUI-Server gibt es noch nicht (in der Anwendung als „ausstehend“
gekennzeichnet).

Drei Dinge sind zu unterscheiden:

| | Was es ist | Wer es liest |
| --- | --- | --- |
| **`.previs`-Datei** | Projekt von Previs Studio: Szene, Posen, Animation, importierte Modelle | nur Previs Studio |
| **Exportpaket** (ZIP oder Ordner) | Referenzbilder je Frame und `metadata.json` | ComfyUI über Knoten zum Laden von Bildern |
| **ComfyUI-Workflow** (`.json`) | Knotengraph mit Modellen und Einstellungen | nur ComfyUI |

Previs Studio erzeugt **keine** ComfyUI-Workflows. Den Workflow baut oder wählt man in ComfyUI
selbst, passend zum verwendeten Modell.

> **Wichtig:** Welche Referenzarten sich auswerten lassen und wie stark sie wirken, hängt vom
> Modell und vom Workflow ab. Referenzen steuern Komposition, Körperhaltung und Bewegung – sie
> garantieren kein identisches Ergebnis. Eine pauschale Zusage, dass die Dateien mit jedem
> Modell funktionieren, gibt es nicht.

## 1. Welche Datei wofür

| Ordner | Typische Verwendung | Präprozessor in ComfyUI |
| --- | --- | --- |
| `rgb/` | Ausgangsbild oder -video (Image-to-Image, Video-to-Video), Vorlage für Kanten- oder Lineart-Präprozessoren, Kontrollansicht | je nach Zweck |
| `depth/` | Tiefensteuerung (Depth-ControlNet, tiefengesteuerte Videomodelle): räumliche Staffelung und Kamerabewegung | **keiner** – das Bild ist bereits ein Tiefenbild |
| `pose/` | Posensteuerung (OpenPose-ControlNet, posengesteuerte Videomodelle): Körperhaltung und Bewegung der Figuren | **keiner** – das Bild ist bereits ein OpenPose-Bild |
| `pose_keypoints/` | dieselbe Pose als Zahlen, für Knoten, die OpenPose-JSON lesen, oder für eigene Auswertung | – |
| `mask_<ebene>/` | Bereiche festlegen: Inpainting, regionale Prompts, eine Figur getrennt vom Hintergrund behandeln, Compositing | keiner |
| `normal/` | Oberflächenrichtung (Normal-ControlNet) | keiner |
| `object_id/` | einzelne Objekte über ihre Farbe auswählen, z. B. um daraus weitere Masken zu bilden | Farbe → Maske |
| `contour/`, `lineart/` | Formsteuerung über Linien (Lineart-, Scribble- oder Kanten-ControlNet, liniengesteuerte Videomodelle): Umrisse und Kanten ohne Licht und Textur | **keiner** – das Bild ist bereits ein Linienbild |
| `canny/` | Kantensteuerung (Canny-ControlNet) | **keiner** – das Bild ist bereits ein Canny-Bild |
| `metadata.json` | Nachschlagen: Auflösung, Bildrate, Tiefenbereich, Kamerawerte je Frame, Farbe je Objekt | – |

Die genaue Kodierung jedes Durchlaufs steht in [EXPORTFORMATE.md](EXPORTFORMATE.md).

Weil Depth-, Pose-, Linien- und Canny-Bilder fertig vorliegen, schaltet man im Workflow den
jeweiligen Präprozessor (Tiefenschätzung, Pose-Erkennung, Lineart, Canny) **aus** bzw. lässt ihn
weg. Ein Präprozessor würde
das Referenzbild wie ein Foto behandeln und daraus erneut – und schlechter – schätzen.

## 2. Bilder und Bildfolgen laden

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
- **Vorschauvideo:** Ist im Exportdialog „Vorschauvideo“ eingeschaltet, liegt unter `video/` je
  gewähltem Durchlauf eine MP4- oder WebM-Datei mit denselben Bildern und derselben Bildrate. Ein
  Knoten zum Laden von Videos kann sie verwenden; weil das Video verlustbehaftet komprimiert ist,
  sind für Depth, Pose, Masken und Objekt-IDs die PNG-Bildfolgen die bessere Wahl.

## 3. Einstellungen, die zusammenpassen müssen

| Einstellung | In Previs Studio | In ComfyUI |
| --- | --- | --- |
| **Auflösung** | Szeneneinstellungen → Ausgabe | Breite und Höhe der Generierung |
| **Bildanzahl** | Dauer × Bilder pro Sekunde, oder der Bereich im Exportdialog | Länge des Videos in Frames |
| **Bildrate** | Bilder pro Sekunde in der Timeline | Bildrate beim Zusammenfügen des Videos |
| **Seitenverhältnis** | Bildformat | muss dem des Modells bzw. Workflows entsprechen |

Alle vier Werte stehen in `metadata.json` und in `LIESMICH.txt`.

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

## 4. Hinweise zu den einzelnen Durchläufen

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
  16 Bit lohnt sich nur, wenn der verwendete Lader und die folgenden Knoten 16 Bit erhalten.
- **Boden:** Mit Boden erkennt das Modell die Standfläche und den Horizont besser. Ohne Boden
  hebt sich die Figur klarer vom Hintergrund ab.

### Pose

- Format **OpenPose BODY_18** mit den üblichen Farben – direkt als Eingabe einer
  OpenPose-Steuerung verwendbar.
- **Hände und Gesicht sind nicht enthalten.** Modelle, die mit Hand- und Gesichtspunkten trainiert
  wurden, arbeiten auch ohne sie, steuern Finger und Mimik dann aber nicht.
- **Verdeckung:** In der Vorgabe werden nur Nase, Augen und Ohren ausgeblendet, wenn sie nicht zu
  sehen sind. So erkennt das Modell, ob eine Figur zur Kamera oder von ihr weg blickt. Stehen
  Figuren hintereinander, können sich Skelette überlagern; hilft das dem Ergebnis nicht, die
  Einstellung **Alle verdeckten Punkte weglassen** wählen.
- **Linienstärke:** Die Linienbreite folgt der Bildgröße. Bei kleinen Figuren im Bild kann eine
  geringere Linienstärke die Punkte besser trennen.
- Importierte Modelle erscheinen nur, wenn ihr Skelett als Humanoid erkannt wurde; ihre
  Gesichtspunkte sind geschätzt.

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

## 5. Empfohlener Ablauf

1. In Previs Studio Auflösung, Dauer und Bildrate so einstellen, wie das Modell sie verlangt.
2. Zuerst **ein Einzelbild** exportieren (Umfang „Aktueller Frame“) und den Workflow damit
   einrichten: Stimmen Bildausschnitt, Tiefenbereich und Pose?
3. Dann die **Sequenz** exportieren, das ZIP entpacken und je Durchlauf den Unterordner laden.
4. Präprozessoren für Depth, Pose, Lineart und Canny abschalten, Auflösung und Bildanzahl im Workflow auf die
   Werte aus `LIESMICH.txt` stellen.
5. Mit wenigen Frames testen, dann die ganze Länge rechnen.

## 6. Grenzen

- Das Ergebnis hängt vom Modell, vom Workflow, vom Prompt und vom Zufallswert ab. Gleiche
  Referenzen liefern mit verschiedenen Modellen sehr unterschiedliche Bilder.
- Referenzen legen Haltung, Lage und Bewegung fest – nicht Gesichter, Kleidung, Hände oder
  Materialien. Dafür sind Prompt und gegebenenfalls weitere Referenzen zuständig.
- Nicht jedes Modell wertet jede Referenzart aus, und nicht jedes erlaubt mehrere zugleich.
- Sehr kleine Figuren im Bild ergeben Posen, deren Punkte sich überdecken; die Steuerung ist dann
  ungenau. Größere Auflösung oder ein näherer Bildausschnitt helfen.
- Previs Studio prüft nicht, ob ein bestimmtes Modell mit den Dateien zurechtkommt, und wurde
  nicht gegen einzelne ComfyUI-Versionen, Erweiterungen oder Modelle getestet.
