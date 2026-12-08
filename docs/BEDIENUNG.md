# Previs Studio – Kurzanleitung

Diese Anleitung führt einmal durch den gesamten Ablauf: Szene bauen, Figuren posieren, Kamera
einrichten, optional animieren, Referenzbilder exportieren. Wie die exportierten Dateien aufgebaut
sind, steht in [EXPORTFORMATE.md](EXPORTFORMATE.md); wie man sie in ComfyUI verwendet, in
[COMFYUI.md](COMFYUI.md); wie Claude oder ChatGPT den Editor steuern, in [MCP.md](MCP.md).

Einheiten: Alle Längen sind in **Metern**, Winkel in **Grad**. Die Hochachse ist Y, eine
Standardfigur ist 1,75 m groß und blickt nach vorn (+Z).

## 1. Die Oberfläche

![Aufbau der Oberfläche](bilder/editor.jpg)

| Bereich | Inhalt |
| --- | --- |
| **Oben** | Projektmenü und Projektname, Rückgängig/Wiederholen, Werkzeuge, Einrasten, Pose-Modus, Leisten ein-/ausblenden, KI-Anbindung, Funktionsübersicht, Diagnose, Hilfe, **Exportieren** |
| **Links** | Bibliothek (Figuren · Formen · Requisiten · Licht/Kamera · Eigene) und darunter der Szenenbaum |
| **Mitte** | Viewport: freie Editoransicht oder Blick durch die Ausgabekamera |
| **Rechts** | Eigenschaften der Auswahl; ohne Auswahl die Szeneneinstellungen (Ausgabe, Kameras, Umgebung, Darstellung) |
| **Unten** | Timeline (einklappbar) |

Die Leisten lassen sich an ihren Rändern in der Breite bzw. Höhe ziehen und über die drei
Leisten-Symbole oben rechts ein- und ausblenden. Jede Schaltfläche zeigt beim Überfahren einen
Hinweis mit Tastenkürzel. Der farbige Punkt neben dem Projektnamen zeigt, ob ungespeicherte
Änderungen vorliegen.

## 2. Projekt beginnen

- **Projekt → Neues Projekt** legt eine leere Szene mit Drei-Punkt-Beleuchtung und einer
  Ausgabekamera an.
- **Projekt → Beispielszene laden** öffnet eine fertige Szene mit drei Figuren, Kulisse und einer
  5-Sekunden-Animation – gut zum Ausprobieren des Exports.
- Beim Start stellt die Anwendung den zuletzt bearbeiteten Stand automatisch wieder her.

## 3. Szene aufbauen

**Hinzufügen:** In der Bibliothek links eine Kachel anklicken. Neue Objekte erscheinen an einem
freien Platz und sind sofort ausgewählt.

- **Figuren:** die posierbare Gliederpuppe, wahlweise gleich in einer Grundpose.
- **Formen:** Würfel/Quader, Kugel, Zylinder, Kegel, Kapsel, Torus, Ebene, Wand, Rampe.
- **Requisiten:** Tisch, Stuhl, Hocker, Bank, Sofa, Bett, Podest, rundes Podest, Treppe, Wand mit
  Tür, Wand mit Fenster, Raumkulisse, Säule, Kiste.
- **Licht/Kamera:** Richtungslicht, Scheinwerfer, Punktlicht, weitere Kameras.
- **Eigene:** importierte 3D-Modelle (siehe Abschnitt 5).

Es gibt keine festen Plätze und keine Obergrenze für die Anzahl der Objekte.

**Auswählen:** Klick im Viewport oder im Szenenbaum. Mit Umschalt oder Strg werden weitere Objekte
hinzugenommen. Ein zweiter Klick auf ein bereits gewähltes Objekt wählt die übergeordnete Gruppe.
Esc hebt die Auswahl auf.

**Bewegen:** Werkzeug wählen – **W** Verschieben, **E** Drehen, **R** Skalieren (**Q** nur
Auswählen) – und am Gizmo ziehen: Pfeile und Ringe für einzelne Achsen, die kleinen Flächen für
zwei Achsen zugleich. **L** schaltet zwischen globalen Achsen und den Achsen des Objekts um.
Genaue Werte lassen sich rechts unter **Transformation** eintippen. Zahlenfelder reagieren auch auf
die Pfeiltasten und auf seitliches Ziehen; Esc verwirft eine begonnene Eingabe.

**Hilfen:**

- Magnet-Symbol: Einrasten an Raster und Winkelschritten (Schrittweiten über den kleinen Pfeil
  daneben).
- **G** setzt die Auswahl auf den Boden, **F** richtet die Ansicht auf die Auswahl.
- **Strg + D** dupliziert, **Entf** löscht, **F2** benennt um.
- **Strg + G** fasst die Auswahl zu einer Gruppe zusammen, **Strg + Umschalt + G** löst sie auf.
- Im Szenenbaum blendet das Auge ein Objekt aus, das Schloss sperrt es gegen versehentliches
  Bewegen und Löschen. Objekte lassen sich dort per Ziehen umsortieren und in Gruppen legen.
- **Strg + Z** / **Strg + Umschalt + Z** machen jeden Schritt rückgängig bzw. wiederholen ihn.

**Abmessungen und Material:** Formen und Requisiten haben rechts einen Abschnitt
**Abmessungen** (z. B. Breite, Höhe, Tiefe, Stufenzahl einer Treppe, Türöffnung einer Wand) und
**Material** (Farbe, Rauheit, Metall, Deckkraft, Leuchten).

**Gegenstand in die Hand geben:** Das Objekt im Szenenbaum auf die Figur ziehen, sodass es ihr
untergeordnet ist. Rechts erscheint dann **Angeheftet an** – dort das Gelenk wählen (z. B.
Handgelenk rechts). Das Objekt folgt diesem Gelenk bei jeder Pose und Animation.

## 4. Figuren posieren

Figur auswählen und **P** drücken (oder die Figur doppelklicken): Der **Pose-Modus** zeigt die
Gelenke als Punkte.

- **Gelenk drehen:** Gelenk anklicken und an einem der drei Ringe ziehen. Rechts stehen die
  Winkel des Gelenks als Zahlen.
- **Hand, Fuß oder Becken ziehen:** Die Gliedmaße folgt dem Mauszeiger (inverse Kinematik). Beim
  Ziehen des Beckens bleiben die Füße auf Wunsch stehen (**Füße: beim Ziehen des Beckens
  fixieren**).
- **Gelenkgrenzen** verhindern unnatürliche Stellungen; sie lassen sich rechts abschalten.
- **Grundposen:** 20 Vorlagen – Stehen, T-Pose, A-Pose, Sitzen, Sitzen am Boden, Knien,
  Halbkniestand, Hocken, Liegen (Rücken/Bauch), Gehen, Laufen, Sprung, Kampfhaltung, Winken, Arme
  hoch, Arme nach vorn, Hände in die Hüften, Zeigen, Nachdenken. Jede Grundpose bringt die
  passende Handhaltung mit (lockere Hände, bei der Kampfhaltung Fäuste, beim Zeigen den
  gestreckten Zeigefinger); den Gesichtsausdruck lässt sie stehen.
- **Werkzeuge:** Spiegeln, eine Körperseite auf die andere übertragen, Zurücksetzen, Pose auf eine
  andere Figur übertragen. Hände und Gesicht gehören zur Pose und wandern mit.
- **Eigene Posen:** Die aktuelle Pose unter einem Namen speichern und später auf jede Figur
  anwenden. Eigene Posen werden im Projekt gespeichert.
- **Körper:** Körpergröße und Proportionen (Beinlänge, Rumpflänge, Armlänge, Schulterbreite,
  Hüftbreite, Kopfgröße, Kräftigkeit).
- **Material:** Körperfarbe und Gelenkfarbe.

Jede Figur hat ihre eigene Pose; beliebig viele Figuren lassen sich unabhängig posieren und
animieren. Die **Skelettansicht** (Knochen-Symbol im Viewport) zeigt Gelenke und Knochen aller
Figuren – auch die Fingerknochen und die Linien des Gesichts.

### Hände

Der Abschnitt **Hände** (rechts, unter **Pose**) stellt die Finger der gewählten Figur.

- **Hand:** *Links*, *Rechts* oder *Beide* – darauf wirken Vorlagen und Regler. Links und rechts
  meinen die Körperseite der Figur.
- **Vorlagen:** Flach, Entspannt, Gespreizt, Faust, Zeigen, Greifen, Fassen, Daumen hoch, Victory,
  Kralle.
- **Schließen** bewegt alle Finger gemeinsam von der flachen Hand zur Faust.
- **Je Finger zwei Regler:** *Grundgelenk* beugt den Finger am Handteller, *Krümmung* rollt die
  beiden äußeren Gelenke ein. Beim Daumen schwenkt der erste Regler ihn vor die Handfläche.
- **Spreizung** fächert die Finger auf.
- **L → R** und **R → L** übertragen die Haltung einer Hand auf die andere; **Zurücksetzen** führt
  zur flachen Hand zurück.

Eine neue Figur steht mit lockeren Händen da.

### Gesicht

Der Abschnitt **Gesicht** stellt den Ausdruck. Eine kleine Vorschau zeigt das Gesicht von vorn.

- **Vorlagen:** Neutral, Lächeln, Lachen, Überrascht, Ärgerlich, Traurig, Sprechen, Staunen, Augen
  zu, Zwinkern.
- **Regler:** Mund öffnen, Mundwinkel (nach links: nach unten, nach rechts: Lächeln), Lippen
  spitzen, Braue links und rechts, Lid links und rechts, Blick seitlich und Blick auf/ab.
- **Spiegeln** tauscht die Gesichtshälften, **Zurücksetzen** führt zum neutralen Ausdruck.

Der Kopf der Gliederpuppe bleibt dabei glatt: Der Ausdruck zeigt sich in der Skelettansicht und im
Pose-Modus als Linien auf dem Gesicht und vor allem im **Pose-Export** als Gesichtspunkte
(Abschnitt 9). Im Farbbild, in Depth und in den Masken ändert er nichts.

Hände und Gesicht sind Teil der Pose: Ein **Pose-Keyframe** hält sie fest, zwischen zwei Keyframes
blenden sie über – eine Hand schließt sich, ein Mund öffnet sich über die Zeit.

## 5. Eigene 3D-Modelle

Unterstützt werden **GLB** (alles in einer Datei), **glTF** (`.gltf` mit `.bin` und Texturen),
**FBX** (Texturen eingebettet oder als eigene Dateien) und **OBJ** (mit Materialdatei `.mtl` und
Texturen).

- **Importieren:** Dateien ins Fenster ziehen oder **Projekt → 3D-Modell importieren** bzw. im
  Reiter **Eigene** die Schaltfläche zum Auswählen. Gehören Begleitdateien zum Modell (`.bin`,
  `.mtl`, Texturen), alle zusammen auswählen oder gleich den ganzen Ordner ablegen
  (**Projekt → Modellordner importieren**).
- Ein Fortschrittsdialog zeigt jeden Schritt; Fehler (z. B. fehlende Begleitdatei) werden mit
  Dateinamen benannt. Nach dem Import steht das Modell in der Szene und die Ansicht richtet sich
  darauf aus.
- Materialien, Texturen, Hierarchie, Skelett und Animationsclips bleiben erhalten. Komprimierte
  glTF-Dateien (Draco, Meshopt, KTX2) werden gelesen.
- **FBX:** binäre Dateien und Textdateien ab FBX 7 (in Blender, Maya, 3ds Max, Mixamo usw. der
  übliche Export; ältere Dateien bitte als „FBX 2014“ oder neuer neu exportieren). Übernommen
  werden Geometrie, Hierarchie, Skelett mit Gewichten und alle Clips der Datei. Die Einheit der
  Datei (meist Zentimeter) wird automatisch in Meter umgerechnet; der Importbericht nennt den
  Maßstab. Texturen dürfen eingebettet sein oder als eigene Dateien beiliegen – auch wenn die
  FBX-Datei sie mit dem Pfad eines anderen Rechners nennt, genügt der gleiche Dateiname.
- **OBJ:** die `.obj`-Datei zusammen mit ihrer `.mtl`-Datei und den Texturen auswählen. OBJ kennt
  weder Skelett noch Animation und keine Einheit; wirkt das Modell hundertfach zu groß, wird es
  als Zentimeter-Modell übernommen (siehe **Importkorrektur**). Linien und Punkte einer
  OBJ-Datei werden ausgelassen.
- FBX und OBJ beschreiben Oberflächen mit Farbe und Glanz statt mit den heute üblichen
  PBR-Werten. Beim Import werden daraus Materialien der Anwendung: Farbe, Farb-, Normalen- und
  Leuchttexturen sowie Transparenz bleiben, aus dem Glanzwert wird die Rauheit. Eine Farbtextur
  ersetzt die Grundfarbe.
- **Fehlt eine Textur oder die `.mtl`-Datei,** wird das Modell trotzdem importiert – ohne die
  Textur bzw. mit einem neutralen Material. Der Importbericht nennt die fehlende Datei; wer das
  Modell danach zusammen mit ihr erneut importiert, erhält es vollständig.
- **Lichter und Kameras** aus einer Modelldatei werden nicht übernommen; der Importbericht nennt
  sie. Licht und Kameras legt man in der Szene an – so bleibt die Beleuchtung einstellbar und in
  allen Bildern gleich.
- **Asset-Übersicht:** Der Reiter **Eigene** zeigt alle importierten Modelle mit Namen und
  Vorschaubild. Ein Klick stellt eine weitere Instanz in die Szene; jede Instanz lässt sich
  unabhängig bewegen, drehen, skalieren und animieren.
- **Importkorrektur:** Stimmt Größe oder Ausrichtung nicht (Zentimeter statt Meter, Z als
  Hochachse), lässt sich das rechts unter **Importkorrektur** für alle Instanzen beheben.
  Skelett, Gewichte und Animationen bleiben dabei unverändert.
- **Skelett:** Die Anwendung ordnet jedes Modell ein:
  1. **Humanoid erkannt** – die Knochen entsprechen einem gängigen Schema (z. B. Mixamo,
     Unity-Humanoid/VRM, Rigify, Bip01). Das Modell erscheint im Pose-Export.
  2. **Skelett nicht zugeordnet** – Skelett vorhanden, aber kein bekanntes Schema. Clips laufen
     und das Skelett lässt sich posieren; im Pose-Export fehlt das Modell, bis die Gelenke von
     Hand zugeordnet sind (siehe unten).
  3. **Ohne Skelett** – starres Modell.
- **Animationsclips:** Unter **Animationsclip** Clip, Startzeit, Tempo und Wiederholung wählen.
  Der Clip bewegt die Knochen des Modells; Position, Drehung und Skalierung des Objekts kommen aus
  dem Editor bzw. aus Keyframes. Beides überschreibt sich nicht.
- **Clips überblenden:** **Clip überblenden** legt einen weiteren Clip über den Grundclip; er
  beginnt am aktuellen Zeitpunkt. Jeder Clip hat ein **Gewicht** (1 = bestimmt die Bewegung
  vollständig), Zeiten für das **Ein- und Ausblenden** und auf Wunsch eine begrenzte **Dauer**.
  Ein Clip überschreibt nur die Knochen, die er selbst bewegt: Ein Winken über einer Kniebeuge
  bewegt Arm und Kopf, Becken und Beine folgen weiter der Kniebeuge. Die Pfeile ändern die
  Reihenfolge – der oberste Clip wirkt zuletzt. In der Timeline erscheint je Clip ein Balken, die
  Blenden als Verlauf an seinen Enden; Ziehen am Balken verschiebt die Startzeit. Bis zu sechs
  Clips über dem Grundclip. Ohne Ausblendzeit und Dauer hält ein einmal abgespielter Clip sein
  letztes Bild.
- **Skelett posieren:** Modell wählen und **P** drücken (oder doppelklicken): Alle Knochen
  erscheinen als Punkte. Einen Punkt anklicken und am Ring drehen – oder rechts unter **Pose** den
  Knochen aus der Liste wählen und Winkel eingeben. **L** wechselt zwischen den eigenen Achsen des
  Knochens und den Weltachsen. Die Drehungen wirken *zusätzlich* zur Ruhepose bzw. zum laufenden
  Clip: Der Clip bewegt das Skelett, die Pose korrigiert einzelne Knochen darüber (z. B. den Kopf
  drehen, einen Arm anheben). **Zurücksetzen** entfernt die Drehung eines Knochens oder alle;
  **Kopieren/Einfügen** überträgt die Pose auf eine andere Instanz desselben Modells. Mit dem
  Keyframe-Symbol in der Zeile **Pose-Keyframe** wird die Knochenpose animiert (Spur
  „Knochenpose“ in der Timeline).
- **Gelenkzuordnung:** **Gelenkzuordnung …** (unter **Pose** oder **Modell**) öffnet eine Liste
  der Körpergelenke. Jedem Gelenk wird ein Knochen zugeordnet; Pflichtgelenke sind mit ●
  markiert, der gewählte Knochen wird im Viewport hervorgehoben. **Automatisch erkennen** schlägt
  die Zuordnung anhand der Knochennamen vor. Sind alle Pflichtgelenke zugeordnet, gilt das Modell
  als Humanoid und erscheint im Pose-Export; die Zuordnung gilt für alle Instanzen und wird im
  Projekt gespeichert. Darunter stehen, zugeklappt, die **Finger der linken und rechten Hand**:
  je Finger drei Glieder vom Handteller zur Spitze. Sie sind freiwillig und werden bei üblicher
  Benennung (Mixamo, Unity/VRM, Rigify, Unreal) von selbst erkannt. Sind Fingerknochen
  zugeordnet, liefert das Modell im Pose-Export auch Handpunkte; die Finger selbst bewegt man
  wie jeden anderen Knochen.

Zum Ausprobieren liegen eigene Modelle im Ordner `beispiel-assets/`: `blockfigur.glb` (Figur mit
Skelett, Textur und zwei Clips) und dieselbe Figur als `blockfigur.fbx`, `fahne.glb` (nicht
menschliches Skelett), `kiste/kiste.gltf` (mit Begleitdateien) und dieselbe Kiste als
`kiste-obj/kiste.obj` (mit `.mtl` und Textur).

Noch nicht verfügbar: Collada, USD, VRM und weitere Formate, das Übertragen von Posen der
Standardfigur auf fremde Skelette (Retargeting) sowie das Übernehmen von Lichtern und Kameras aus
Modelldateien.

## 6. Licht, Umgebung, Darstellung

Ohne Auswahl zeigt die rechte Leiste die Szeneneinstellungen.

- **Umgebung:** Hintergrund (Farbe oder Verlauf), Studiolicht und Grundhelligkeit, Boden
  (sichtbarer Boden, nur Schatten, kein Boden) mit Farbe, Rauheit und Größe.
- **Darstellung:** Modus **Originalmaterial** oder **Ton (neutral)** – im Ton-Modus erscheinen alle
  Objekte einheitlich matt, was sich für reine Kompositionsreferenzen eignet. Dazu Qualitätsstufe
  (Entwurf, Standard, Hoch), Tonwerte, Belichtung, Lichtschatten und Kontaktschatten.
- **Lichter** sind normale Objekte: auswählen, bewegen, drehen; rechts Farbe, Stärke, Schatten und
  Weichheit einstellen. Scheinwerfer haben zusätzlich Kegelwinkel und Randweichheit.

Im Viewport lassen sich Bodenraster, Achsen, Skelettansicht, Licht-/Kamerasymbole und die kleine
Ausgabevorschau einzeln ein- und ausblenden. Nichts davon erscheint im Export.

## 7. Kamera und Bildausschnitt

Es gibt zwei getrennte Ansichten, umschaltbar mit **C**:

- Die **Editoransicht** ist die freie Arbeitsansicht. Drehen mit der linken Maustaste,
  Verschieben mit der rechten (oder Umschalt + ziehen), Zoomen mit dem Mausrad. Sie verändert den
  Bildausschnitt des Exports **nicht**. Die Tasten 1, 3 und 7 zeigen die Szene von vorn, rechts und
  oben, 0 kehrt zur Perspektive zurück, 5 wechselt zwischen perspektivisch und orthografisch.
- Die **Kameraansicht** zeigt genau das Bild der Ausgabekamera mit Bildrahmen. Solange dort
  **Kamera gesperrt** steht, verändert die Maus nichts. Ein Klick darauf schaltet auf **Maus führt
  Kamera** – dann bewegt die gewohnte Mausbedienung die Ausgabekamera selbst.

In der Editoransicht zeigt ein kleines Vorschaubild unten rechts laufend, was die Ausgabekamera
sieht.

Kamera einstellen (Kamera auswählen, rechte Leiste):

- **Brennweite** bzw. **Sichtfeld**, perspektivisch oder orthografisch.
- **Zielpunkt:** Mit Zielpunkt blickt die Kamera immer auf diesen Punkt – praktisch für
  Kamerafahrten. Ohne Zielpunkt gilt ihre Drehung.
- **Kamera ← Editoransicht** setzt die Kamera an den aktuellen Standpunkt der freien Ansicht.
- Mehrere Kameras sind möglich; **Als Ausgabekamera verwenden** bestimmt, welche Kamera Vorschau
  und Export nutzen. Der Export kann auch mehrere Kameras in einem Lauf ausgeben
  ([Abschnitt 9](#9-exportieren)).

Bildformat und Auflösung stehen unter **Ausgabe**: 16:9, 9:16, 1:1 oder frei, mit Vorgaben und
freier Eingabe. Die Auflösung ist unabhängig von der Fenstergröße. Die Vorgaben 832 × 480 und
480 × 832 sind gängige Größen für Videomodelle; sie treffen 16:9 bzw. 9:16 nur annähernd und sind
in der Liste mit „≈“ gekennzeichnet. Als Kompositionshilfe lassen
sich Drittelregel, goldener Schnitt oder Mitte mit Sicherheitsrand einblenden. Unter **Kameras und
Ansichten** kann man außerdem Standpunkte der Editoransicht speichern und wieder aufrufen.

## 8. Animieren

Die Timeline unten zeigt für jedes animierte Objekt eine Zeile mit seinen Keyframes.

- **Dauer** und **Bilder pro Sekunde** stehen rechts in der Timeline. Daneben steht die
  Frame-Anzahl: 5 Sekunden bei 24 Bildern/s ergeben 120 Frames mit den Nummern 0 bis 119.
- **Abspielen/Pause:** Leertaste. **← / →** springen einen Frame (mit Umschalt zehn), **Pos1** und
  **Ende** an Anfang und Schluss. Auf der Zeitleiste ziehen, um zu scrubben.
- **Keyframe setzen:** Zum gewünschten Frame gehen, Objekt bewegen oder Figur posieren, dann **K**
  drücken. Die Rauten neben den Werten in der rechten Leiste setzen gezielt einen Keyframe für
  genau diesen Wert.
- **Manuell / Auto-Key:** Die Schaltfläche links in der Timeline wechselt den Modus. Mit
  **Auto-Key AN** setzt jede Änderung am aktuellen Frame automatisch einen Keyframe. Im Modus
  **Manuell** bleibt eine Änderung an einem bereits animierten Wert zunächst offen: Ein Hinweis im
  Viewport bietet an, sie als Keyframe zu speichern (**K**) oder zu verwerfen. Beim Wechsel des
  Zeitpunkts verfällt sie.
- **Keyframes bearbeiten:** anklicken (Umschalt für mehrere), ziehen zum Verschieben,
  **Strg + C / Strg + V** kopiert sie an den aktuellen Frame, **Entf** löscht sie.
- **Übergang:** Für gewählte Keyframes lässt sich die Art des Übergangs zum nächsten Keyframe
  wählen – linear (gleichmäßig), weich (anfahren/abbremsen), fließend (ohne Halt), halten
  (Sprung) oder Kurve (frei formbar). Drehungen werden immer auf dem kürzesten Weg ohne Sprünge
  überblendet.
- **Verlauf:** Das Feld daneben gibt dem Übergang eine fertige Form: gleichmäßig, weich, sanft
  anfahren, sanft abbremsen, stark weich, Überschwingen (über das Ziel hinaus und zurück) oder
  Ausholen (erst ein Stück in die Gegenrichtung). Der Übergang wird dabei zur „Kurve“.
- **Kurveneditor:** Die beiden Schaltflächen links neben „Kopieren“ wechseln zwischen **Spuren**
  und **Kurven**. Die Kurvenansicht zeigt für die gewählten Objekte (ohne Auswahl für alle
  animierten) den Verlauf jedes Werts über die Zeit: Position, Skalierung, Zielpunkt in Metern
  bzw. als Faktor, Drehungen als Winkel um X, Y und Z in Grad, Sichtfeld und Lichtstärke.
  - Einen Keyframe-Punkt **ziehen**: waagerecht ändert den Zeitpunkt (ganze Frames), senkrecht den
    Wert. **Umschalt** hält die Bewegung auf einer Achse.
  - Ein **angeklickter** Keyframe zeigt zwei Anfasser. Sie formen den Übergang bis zum nächsten
    Keyframe – steiler Beginn, spätes Abbremsen, Überschwingen. Das gilt für alle Werte des
    Keyframes gemeinsam.
  - Links lassen sich einzelne Kurven ein- und ausblenden; ein Klick auf den Kanalnamen zeigt nur
    dessen Kurven.
  - Posen (und Knochenposen importierter Modelle) erscheinen als **Verlauf** von Keyframe zu
    Keyframe: Der Zeitpunkt und die Form des Übergangs lassen sich ändern, der Wert selbst nicht.
  - Klick in die freie Fläche setzt den Zeitpunkt. Jedes Ziehen ist ein Schritt für „Rückgängig“.

Animierbar sind Position, Drehung und Skalierung jedes Objekts, die Pose von Figuren, bei Kameras
zusätzlich Zielpunkt und Sichtfeld, bei Lichtern die Stärke. Clips importierter Modelle laufen
nach ihrer eigenen Zeitsteuerung mit und lassen sich überblenden (Abschnitt 5).

## 9. Exportieren

**Exportieren** (oben rechts oder **Strg + E**) öffnet den Exportdialog.

1. **Umfang:** aktueller Frame, gesamte Timeline oder ein Bereich.
2. **Kamera und Bildgröße:** Ausgabekamera und Auflösung.
   - **Eine Kamera:** die Ausgabekamera oder eine andere Kamera der Szene.
   - **Mehrere Kameras:** In der Liste die gewünschten Kameras ankreuzen (**Alle ankreuzen**,
     **Keine**). Ein Exportlauf schreibt dann für jede Kamera alle gewählten Durchläufe in einen
     eigenen Ordner; der Ordnername steht neben der Kamera. Je Frame sehen alle Kameras
     denselben Szenenzustand, Bildgröße, Bildrate und Frame-Nummern sind gleich – die Bilder
     gehören also Kamera für Kamera zusammen. Die Reihenfolge ist die des Szenenbaums. Jeder
     Kameraordner entspricht dem Export dieser einen Kamera; im Paket liegt zusätzlich eine
     Übersicht (`metadata.json` und `LIESMICH.txt`). Mit nur einer angekreuzten Kamera entsteht
     das gewohnte Paket ohne Kameraordner.
3. **Durchläufe** ein- und ausschalten und einstellen:
   - **RGB / Beauty** – optional mit transparentem Hintergrund.
   - **Depth** – Tiefenbereich nah/fern (**An Szene anpassen** setzt ihn passend zu allen Frames),
     Verlauf, Helligkeit (nah = hell oder dunkel), 8 oder 16 Bit, Boden einbeziehen.
   - **Pose** – OpenPose BODY_18 als Bild, auf Wunsch zusätzlich als JSON. Eingeschaltet sind
     auch **Hände** (21 Punkte je Hand mit farbigen Verbindungen) und **Gesicht** (68 Punkte,
     mit **Pupillen** 70) – so, wie OpenPose- und DWPose-Vorverarbeitungen sie zeichnen. Jeder
     der drei Schalter lässt sich abschalten, etwa wenn ein ControlNet nur den Körper erwartet.
     Hand- und Gesichtspunkte liefert die Standardfigur; importierte Figuren liefern Handpunkte,
     wenn ihre Fingerknochen zugeordnet sind, und keine Gesichtspunkte. **Verdeckung** legt fest,
     welche Punkte entfallen, wenn etwas davor steht: keine, nur die des Gesichts oder alle. Von
     hinten wird kein Gesicht gezeichnet.
   - **Masken** – je Ebene ein Schwarz-Weiß-Bild; Ebenen aus der Auswahl oder aus allen Figuren
     anlegen.
   - **Normalen** und **Objekt-IDs**.
   - **Konturen** – Umrisslinien der Objekte, auf Wunsch mit inneren Konturen (Arm vor dem
     Körper, Arme und Beine einer Figur). **Lineart** zeigt zusätzlich die Kanten der Formen ab
     dem eingestellten **Knickwinkel**. Beide entstehen aus der Geometrie und hängen nicht von
     Licht, Schatten oder Texturen ab. **Linienstärke** und **Darstellung** (Weiß auf Schwarz
     oder Schwarz auf Weiß) gelten für beide gemeinsam.
   - **Canny-Kanten** – Kanten des Farbbilds mit unterer und oberer **Schwelle**, Bildpunkt für
     Bildpunkt wie `cv2.Canny` aus OpenCV. Sie folgen dem RGB-Bild, also auch Schatten und
     Texturen. Die Vorschau im Dialog rechnet auf dem verkleinerten Bild und zeigt deshalb
     weniger Einzelheiten als der Export.
4. **Vorschauvideo** (nur für Sequenzen): **Aus den Bildern zusätzlich ein Video erzeugen**
   schreibt je gewähltem Durchlauf eine Videodatei in den Ordner `video/` – aus genau den
   exportierten Bildern, Bild für Bild, mit der Bildrate der Timeline.
   - **Format:** *Automatisch* nimmt MP4 (H.264) und weicht auf WebM (VP9) aus, wenn der Browser
     kein H.264 kodieren kann. Unter dem Schalter steht, womit der Browser tatsächlich kodiert.
   - **Qualität:** klein, mittel oder hoch – bestimmt die Dateigröße.
   - **Video aus:** die Durchläufe, aus denen ein Video entstehen soll (vorgewählt: RGB).
   - **Nur das Video speichern** lässt die Bildfolgen weg. Mit genau einem Durchlauf entsteht
     dann eine einzelne Videodatei statt eines Pakets – praktisch zum schnellen Ansehen und
     Weitergeben.

   Das Video ist verlustbehaftet komprimiert. Als Referenz für ComfyUI bleiben die Bildfolgen
   die erste Wahl; das Video dient zur Kontrolle der Bewegung und zum Zeigen.
5. **Ziel:** ZIP-Datei, (in Chrome und Edge) direkt ein Ordner – oder **ComfyUI** (siehe unten).
   Ein einzelnes Bild wird bei ZIP und Ordner unmittelbar als PNG gespeichert.

Rechts zeigt der Dialog eine Vorschau jedes Durchlaufs für einen frei wählbaren Frame und listet
auf, welche Dateien entstehen. Bei mehreren Kameras wählt man über der Vorschau, welche Kamera
sie zeigt; **An Szene anpassen** (Depth) berücksichtigt dann alle angekreuzten Kameras. Während des Exports läuft eine Fortschrittsanzeige; **Abbrechen**
beendet ihn sauber. Das Projekt ist währenddessen gegen Änderungen gesperrt, damit alle Bilder aus
demselben Stand stammen.

Raster, Achsen, Gizmos, Auswahlkonturen, Gelenkpunkte und Symbole erscheinen nie im Export.

### Direkt an ComfyUI senden

Mit dem Custom-Node-Paket **Previs Bridge** gelangen die Referenzen ohne Umweg über Dateien nach
ComfyUI. Einmalig den Ordner `comfyui/previs_bridge` nach `ComfyUI/custom_nodes/` kopieren und
ComfyUI neu starten (Anleitung: `comfyui/previs_bridge/LIESMICH.md`).

1. **Projekt → An ComfyUI senden …** öffnet den Exportdialog mit dem Ziel **ComfyUI**.
2. **Adresse:** die Adresse aus dem Startprotokoll von ComfyUI. Die Vorgabe
   `http://127.0.0.1:8189` stimmt, wenn ComfyUI auf demselben Rechner läuft. **Kanal** trennt
   mehrere Szenen (Vorgabe `standard`), **Schlüssel** ist nur nötig, wenn im Paket einer
   festgelegt wurde.
3. Darunter steht der **Verbindungsstatus**: „Verbunden“ mit der Version des Pakets und dem
   Stand, der im Kanal liegt – oder eine Meldung, was fehlt. **Verbindung prüfen** fragt erneut ab.
4. Umfang und Durchläufe wie gewohnt wählen und **An ComfyUI senden** klicken. Am Ende nennt der
   Dialog Kanal und Nummer des neuen **Stands**.
5. In ComfyUI liefert die Node **Previs Bridge** die Bilder als Ausgänge `rgb`, `depth`, `pose`,
   `mask` und so weiter, dazu Bildrate, Bildzahl und Bildgröße. Enthält der Stand mehrere
   Kameras, wählt das Feld `kamera` der Node, welche sie ausgibt (Name, Ordner oder laufende
   Nummer; leer = die erste) – für mehrere Kameras im selben Workflow je Kamera eine Node.

Nach jeder Änderung der Szene genügt erneutes Senden: Der nächste Lauf des Workflows verwendet den
neuen Stand, ein laufender behält den, mit dem er begonnen hat. Die Option **Nach dem Senden den
in ComfyUI geöffneten Workflow ausführen** startet den Lauf gleich mit. **Abbrechen** verwirft eine
angefangene Übertragung; ComfyUI behält dann den bisherigen Stand.

Adresse, Kanal und Schlüssel merkt sich der Browser; in der Projektdatei stehen sie nicht. Ein
Vorschauvideo wird bei diesem Ziel nicht erzeugt. Mehr dazu in [COMFYUI.md](COMFYUI.md).

## 10. Speichern und Öffnen

- **Strg + S** speichert das Projekt als **`.previs`-Datei**. Sie enthält die gesamte Szene
  **einschließlich aller importierten Modelle und Texturen** und lässt sich auf einem anderen
  Rechner unverändert öffnen.
- **Strg + O** oder Ablegen der Datei im Fenster öffnet ein Projekt.
- Zusätzlich sichert die Anwendung den Arbeitsstand laufend **lokal im Browser**. Diese Sicherung
  ersetzt das Speichern nicht: Sie hängt am Browserprofil und geht verloren, wenn Websitedaten
  gelöscht werden.
- Beschädigte, unvollständige oder fremde Dateien werden mit einer verständlichen Meldung
  abgelehnt; das geöffnete Projekt bleibt dabei unverändert.

Eine `.previs`-Datei ist ein Projekt von Previs Studio – kein ComfyUI-Workflow.

## 11. Mit Claude oder ChatGPT arbeiten (KI-Anbindung)

Über den mitgelieferten MCP-Server können **Claude** und **ChatGPT** den geöffneten Editor lesen
und bedienen: Szenen aufbauen, Figuren posieren, Kameras setzen, animieren, Vorschaubilder ansehen
und Referenzen exportieren. Sie verwenden dabei dieselben Funktionen wie die Oberfläche.

- **Projekt → KI-Anbindung (MCP) …** oder das Roboter-Symbol oben rechts öffnet den Dialog.
  **Verbindung zum MCP-Server halten** schaltet die Anbindung ein. Der Punkt am Symbol zeigt den
  Zustand und pulsiert, solange ein Auftrag läuft.
- Jede Änderung der KI erscheint sofort in Viewport, Szenenbaum und Timeline und steht als eigener
  Schritt **„KI: …“** im Verlauf; **Strg + Z** nimmt sie zurück. Benutzer und KI teilen sich
  einen Verlauf.
- **Nur lesen** lässt die KI die Szene ansehen, Vorschaubilder rendern, exportieren und speichern,
  aber nichts am Projekt ändern.
- Der Dialog zeigt die letzten Aufträge mit Uhrzeit, Auftraggeber und Dauer; abgelehnte Aufträge
  stehen dort mit ihrer Meldung.
- Exporte und Projekte, die die KI anlegt, landen im Arbeitsordner des Servers (Vorgabe
  `~/PrevisStudio/exporte` und `~/PrevisStudio/projekte`) oder gehen direkt an ComfyUI.

Die Einstellungen der Anbindung merkt sich der Browser; in der Projektdatei stehen sie nicht. Wie
der Server in Claude und ChatGPT eingetragen wird, was die KI im Einzelnen tun kann und was für
die Sicherheit gilt, beschreibt [MCP.md](MCP.md).

## 12. Tastenkürzel

| Bereich | Taste | Wirkung |
| --- | --- | --- |
| Ansicht | Linke Maustaste ziehen | Ansicht drehen |
| | Rechte Maustaste / Umschalt + ziehen | Ansicht verschieben |
| | Mausrad | Zoomen (auf den Mauszeiger) |
| | F | Auswahl fokussieren |
| | C | Editoransicht ↔ Kameraansicht |
| | 0 · 1 · 3 · 7 | Perspektive · vorn · rechts · oben |
| | 5 | Perspektivisch ↔ orthografisch |
| Auswahl | Klick | Objekt auswählen |
| | Umschalt / Strg + Klick | Auswahl erweitern |
| | Q · W · E · R | Auswählen · Verschieben · Drehen · Skalieren |
| | L | Lokale ↔ globale Achsen |
| | G | Auswahl auf den Boden setzen |
| | H | Auswahl aus-/einblenden |
| | Esc | Pose-Modus beenden / Auswahl aufheben |
| Bearbeiten | Strg + Z · Strg + Umschalt + Z | Rückgängig · Wiederholen |
| | Strg + D | Duplizieren |
| | Strg + G · Strg + Umschalt + G | Gruppieren · Gruppierung aufheben |
| | Entf | Löschen (Objekte oder gewählte Keyframes) |
| | Strg + A | Alles auswählen |
| | F2 oder Doppelklick im Szenenbaum | Umbenennen |
| Figuren | P oder Doppelklick auf eine Figur | Pose-Modus |
| Animation | Leertaste | Abspielen / Pause |
| | ← · → | Ein Frame zurück / vor (Umschalt: 10) |
| | Pos1 · Ende | Zum ersten / letzten Frame |
| | K | Keyframe für die Auswahl setzen |
| | Strg + C · Strg + V | Gewählte Keyframes kopieren · einfügen |
| Projekt | Strg + S · Strg + O | Speichern · Öffnen |
| | Strg + E | Exportdialog |
| | F1 | Hilfe |

## 13. Wenn etwas nicht klappt

- **Ein Modell erscheint riesig, winzig oder liegt auf der Seite:** Importkorrektur (Abschnitt 5).
- **Ein `.gltf` meldet fehlende Dateien:** `.bin` und Texturen gemeinsam mit der `.gltf`
  auswählen oder den ganzen Ordner ablegen.
- **Das Depth-Bild ist fast einfarbig:** Der Tiefenbereich passt nicht zur Szene – im Exportdialog
  **An Szene anpassen** wählen.
- **Eine Figur fehlt im Pose-Bild:** Eingebaute Figuren erscheinen immer; importierte Modelle nur,
  wenn ihr Skelett als Humanoid erkannt wurde.
- **Der Export in einen Ordner ist ausgegraut:** Nur Chrome und Edge können direkt in Ordner
  schreiben; sonst die ZIP-Datei verwenden.
- **„An ComfyUI senden“ meldet, dass kein Server antwortet:** ComfyUI läuft nicht, das Paket
  Previs Bridge ist nicht installiert oder die Adresse stimmt nicht – sie steht im Startprotokoll
  von ComfyUI (Vorgabe `http://127.0.0.1:8189`, nicht die Adresse der ComfyUI-Oberfläche).
- **Claude oder ChatGPT melden, dass kein Editor verbunden ist:** Previs Studio muss im Browser
  geöffnet und unter **Projekt → KI-Anbindung (MCP) …** die Verbindung eingeschaltet sein. Der
  Dialog nennt den Zustand und im Fehlerfall die Ursache; mehr dazu in
  [MCP.md](MCP.md#10-fehlersuche).
- **Die Anzeige ruckelt:** Unter **Darstellung** die Qualität auf **Entwurf** stellen. Der Export
  rendert unabhängig davon mit Kantenglättung.
- **Diagnose** (Käfer-Symbol oben rechts) blendet technische Angaben ein: Renderer, Anzahl der
  Objekte, Speicherart, Gelenkwinkel der gewählten Figur.
