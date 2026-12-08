# Previs Studio – Funktionsstand

Stand: 7. Dezember 2026 · Projektformat Version 1

Umgesetzt sind **Etappe 1** (statischer Editor) und **Etappe 2** (Animation und Sequenzexport).
**Etappe 3** (Erweiterungen) steht aus. Dieselbe Einteilung zeigt die Anwendung unter
**Funktionsübersicht** (Listen-Symbol oben rechts); ausstehende Einträge tragen dort und in den
Menüs die Marke „ausstehend“ und lassen sich nicht auslösen.

Inhalt: [Umgesetzt](#1-umgesetzt) · [Ausstehend](#2-ausstehend) ·
[Bekannte Grenzen](#3-bekannte-grenzen) · [Prüfungen](#4-prüfungen)

## 1. Umgesetzt

### Szene und Editor

- Dynamisches Szenenmodell: beliebig viele Figuren, Objekte, Lichter und Kameras, keine festen
  Plätze, keine künstlichen Obergrenzen; jedes Objekt hat eine stabile ID.
- Auswahl im Viewport und im Szenenbaum, Mehrfachauswahl, Gruppieren und Auflösen.
- Verschieben, Drehen, Skalieren mit 3D-Gizmo und Zahleneingabe; lokale und globale Achsen;
  Raster- und Winkel-Einrasten; „Auf Boden setzen“; Fokus auf die Auswahl.
- Duplizieren, Umbenennen, Löschen, Ausblenden, Sperren.
- Rückgängig und Wiederholen (bis zu 200 Schritte).
- Objekte an Figurengelenke heften, etwa einen Gegenstand in die Hand.

### Figuren und Posen

- Eingebaute Gliederpuppe mit 19 Gelenken; Farbe und Material, Körpergröße und Proportionen
  einstellbar. Beliebig viele Figuren, jede unabhängig posier- und animierbar.
- Direkte Gelenkdrehung mit Gelenkgrenzen; IK für Hände und Füße; Becken ziehen mit fixierten
  Füßen.
- 20 Grundposen (unter anderem Stehen, Sitzen, Knien, Liegen, ausgestreckte Arme), Zurücksetzen,
  Spiegeln, Kopieren und Übertragen, eigene Posen speichern und laden.
- Skelett- und Gelenkansicht ein- und ausblendbar.

### Formen und Requisiten

- 9 Formen mit editierbaren Abmessungen: Würfel/Quader, Kugel, Zylinder, Kegel, Kapsel, Torus,
  Ebene, Wand, Rampe.
- 14 Requisiten: Tisch, Stuhl, Hocker, Bank, Sofa, Bett, Podest, rundes Podest, Treppe, Wand mit
  Tür, Wand mit Fenster, Raumkulisse, Säule, Kiste.
- Alles wird beim Start aus Programmcode erzeugt; es werden keine fremden Modelle mitgeliefert.

### Eigene 3D-Modelle

- Import von **GLB** und **glTF 2.0** über Dateiauswahl, Ordnerauswahl und Drag-and-drop, mit
  Begleitdateien (`.bin`, Texturen) und den Kompressionen Draco, Meshopt und KTX2/Basis.
- Materialien, Texturen, Hierarchie, Skelett und Animationsclips bleiben erhalten.
- Fortschrittsanzeige, Importbericht mit verständlichen Fehlermeldungen (zum Beispiel fehlende
  Begleitdatei mit Dateinamen), Kamerafokus auf das neue Modell.
- Asset-Übersicht mit Namen und Vorschaubild; mehrere unabhängige Instanzen je Modell.
- Importkorrektur für Maßstab und Ausrichtung, die Skelett und Animation nicht verändert.
- Einordnung des Skeletts: **Humanoid erkannt** · **Skelett nicht zugeordnet** · **Ohne Skelett**.
- **Importierte Skelette posieren:** Im Pose-Modus erscheinen alle Knochen als Punkte; ein Knochen
  wird angeklickt und am Ring oder per Winkeleingabe gedreht (lokale oder globale Achsen). Die
  Drehung wirkt zusätzlich zur Ruhepose bzw. zum laufenden Clip, lässt sich je Knochen oder
  insgesamt zurücksetzen, zwischen Instanzen desselben Modells kopieren und als Keyframe
  („Knochenpose“) animieren.
- **Gelenkzuordnung von Hand:** Ein Dialog ordnet die Knochen den Körpergelenken zu, prüft
  Pflichtgelenke und Doppelbelegungen und schlägt auf Wunsch eine Zuordnung anhand der
  Knochennamen vor. Mit vollständiger Zuordnung gilt das Modell als Humanoid und erscheint im
  Pose-Export.

### Licht und Darstellung

- PBR-Materialien, Studio-Umgebungslicht, Richtungs-, Spot- und Punktlichter mit weichen Schatten,
  zusätzlicher Kontaktschatten unter Objekten.
- Hintergrund als Farbe oder Verlauf; Boden sichtbar, als unsichtbarer Schattenfänger oder aus;
  Raster und Achsen schaltbar.
- Qualitätsstufen Entwurf, Standard, Hoch; Darstellung „Originalmaterial“ oder „Ton (neutral)“;
  Tone-Mapping und Belichtung.

### Kamera und Bildausschnitt

- Editoransicht und Ausgabekamera sind getrennt; die Ausgabekamera behält ihren Ausschnitt, wenn
  die Editoransicht bewegt wird.
- Perspektivische und orthografische Kamera; Position, Drehung, Sichtfeld beziehungsweise
  Brennweite; Zielpunkt; mehrere Kameras je Szene.
- Standardansichten von vorn, von der Seite und von oben; gespeicherte Ansichten.
- Sichtbarer Bildrahmen, Kompositionshilfen (Drittelregel, Goldener Schnitt, Mitte mit
  Sicherheitsrand), Seitenverhältnisse 16:9, 9:16, 1:1 und frei; Ausgabeauflösung unabhängig vom
  Fenster, mit Voreinstellungen.

### Animation

- Dauer und Bildrate; Abspielen, Pause, Zum Anfang; Einzelbildschritte; Scrubben.
- Sichtbare Keyframes; setzen, verschieben, kopieren, löschen; manueller Modus und Auto-Key.
- Animierbar: Position, Drehung und Skalierung von Objekten, Posen und einzelne Gelenke,
  Kameraposition und -ausrichtung, Sichtfeld, Lichtstärke.
- Übergänge linear, weich, fließend, halten und frei geformte Kurve; Drehungen werden ohne
  Sprünge überblendet.
- Kurveneditor als zweite Ansicht der Timeline: Wertverlauf je Komponente (Drehungen als Winkel
  in Grad), Keyframes in Zeit und Wert ziehen, Übergänge mit zwei Anfassern formen (auch mit
  Überschwingen), fertige Verlaufsvorlagen, Kurven einzeln ein- und ausblenden. Posen erscheinen
  als Verlauf von Keyframe zu Keyframe.
- Animationsclips importierter Modelle: Clip, Startzeit, Tempo, Schleife. Der Clip bewegt die
  Knochen, Keyframes bewegen das Objekt als Ganzes.
- Mehrere Clips je Instanz überblenden: bis zu sechs Clips über dem Grundclip, je mit Gewicht,
  Ein- und Ausblendzeit und begrenzbarer Dauer; ein Clip überschreibt nur die Knochen, die er
  bewegt. Clip-Balken in der Timeline, per Ziehen verschiebbar. Die Mischung wird für jeden Frame
  neu aus den Clips berechnet (kein Aufsummieren, unabhängig von der Abspielreihenfolge).
- Vorschau und Export werten dieselbe Funktion am exakten Zeitpunkt jedes Frames aus.

### Referenz-Export

- Durchläufe: **RGB** (auf Wunsch mit transparentem Hintergrund), **Depth** (8 oder 16 Bit),
  **Pose** (OpenPose BODY_18 als Bild und als JSON), **Masken** je Ebene, **Normalen**,
  **Objekt-IDs**.
- Einzelbild oder nummerierte Sequenz; als ZIP, direkt als ZIP-Datei auf den Datenträger oder in
  einen Ordner; je Durchlauf ein eigener Unterordner, dazu `metadata.json` und `LIESMICH.txt`.
- Alle Durchläufe eines Frames stammen aus demselben Szenenzustand mit derselben Kamera und
  Auflösung; Daten-Durchläufe enthalten weder Raster, Gizmos, Auswahlrahmen noch Tone-Mapping.
- **Vorschauvideo:** Für Sequenzen entsteht auf Wunsch je Durchlauf eine Videodatei (MP4 mit
  H.264 oder WebM mit VP9) aus genau den exportierten Bildern, mit der Bildrate der Timeline;
  wahlweise zusätzlich zu den Bildfolgen oder allein als einzelne Datei.
- Fortschrittsanzeige, Abbrechen, Vorschau im Exportdialog, Warnungen vor dem Start.
- Kodierung und Dateiaufbau: [EXPORTFORMATE.md](EXPORTFORMATE.md); Verwendung in ComfyUI:
  [COMFYUI.md](COMFYUI.md).

### Projekt

- Projektpaket `.previs` (ZIP) mit Szene und allen importierten Modelldateien samt Texturen.
- Automatische lokale Sicherung im Browser; große Dateien liegen in IndexedDB.
- Versioniertes Format; beschädigte, unvollständige und fremde Dateien werden mit verständlichen
  Meldungen abgelehnt.

## 2. Ausstehend

| Funktion | Stand heute |
| --- | --- |
| FBX, OBJ, USD, VRM und weitere Formate | Nur GLB und glTF. Andere Formate nennt der Importbericht beim Namen; Abhilfe: als GLB exportieren. |
| Retargeting, IK für importierte Skelette | Posen der Standardfigur lassen sich nicht auf fremde Skelette übertragen. Importierte Skelette werden Knochen für Knochen gedreht (ohne Ziehen an Händen und Füßen). |
| Lichter und Kameras aus Modelldateien übernehmen | Werden beim Import ausgelassen und im Importbericht genannt. |
| Finger- und Gesichtssteuerung | Hände und Gesicht der Gliederpuppe sind starr; es gibt keine Finger- und Gesichtsgelenke. |
| Hand- und Gesichtspunkte im Pose-Export | Nur die 18 Körperpunkte; `hand_*` und `face_keypoints_2d` bleiben leer. |
| Konturen/Lineart, Canny | Nicht enthalten; lässt sich in ComfyUI aus dem RGB- oder Normalenbild ableiten. |
| Mehrere Kameras in einem Exportlauf | Ein Lauf verwendet eine Kamera; für weitere Kameras erneut exportieren. |
| Direkte Verbindung zu ComfyUI | Übergabe über Dateien, siehe [COMFYUI.md](COMFYUI.md). |
| Schärfentiefe und weitere Bildeffekte | Nicht enthalten. |

## 3. Bekannte Grenzen

**Eigene Modelle**

- Die Erkennung von Humanoid-Skeletten beruht auf Knochennamen (Mixamo, Unity-Humanoid/VRM,
  Rigify, Bip01 und ähnliche). Anders benannte Skelette gelten als „nicht zugeordnet“ und fehlen
  im Pose-Export.
- Bei erkannten Humanoid-Modellen sind die Gesichtspunkte (Nase, Augen, Ohren) aus der Lage des
  Kopfknochens geschätzt, sofern keine Augenknochen vorhanden sind.
- Clips gehören zu ihrem Modell: Animationen lassen sich nicht von einem Modell auf ein anderes
  übertragen. Je Instanz lassen sich über dem Grundclip bis zu sechs weitere Clips mischen.
- Sehr große Modelle und Texturen sind durch den Speicher des Browsers begrenzt; es gibt keine
  automatische Vereinfachung.

**Animation**

- Posen werden gelenkweise überblendet. Zwischen zwei Keyframes können Füße deshalb leicht
  gleiten oder in den Boden eintauchen; ein zusätzlicher Keyframe behebt das.
- Die Wiedergabe im Editor richtet sich nach der Uhr. Reicht die Rechenleistung nicht für die
  eingestellte Bildrate, überspringt die Vorschau Frames; der Export rechnet trotzdem jeden Frame.
- Der Rückgängig-Verlauf (200 Schritte) wird nicht im Projekt gespeichert.

**Export**

- Texturen mit Ausschnitt-Transparenz (Alpha-Cutout, etwa Blätter oder Haare) zählen in Depth,
  Masken, Normalen und Objekt-IDs als geschlossene Flächen. Materialien mit weniger als 5 %
  Deckkraft werden in diesen Durchläufen ausgelassen, alle anderen gelten als deckend.
- In den Daten-Durchläufen reicht der Boden bis zum Horizont, unabhängig von der eingestellten
  Bodengröße. Was der Boden im Farbbild verdeckt, verdeckt er in allen Durchläufen.
- Depth und Objekt-IDs haben bewusst keine Kantenglättung, RGB und Normalen schon. Ein Objekt,
  das weniger als einen halben Bildpunkt ins Bild ragt, kann deshalb im RGB-Bild schwach sichtbar
  sein und in Depth und Objekt-IDs fehlen.
- Höchstens 8192 Bildpunkte je Seite.
- Das Vorschauvideo wird mit den Video-Encodern des Browsers kodiert (WebCodecs). Welche Formate
  und Bildgrößen möglich sind, hängt von Browser und Rechner ab; der Dialog zeigt es vor dem Start
  an. H.264 steht nicht überall und oft nicht für sehr große Bilder zur Verfügung – „Automatisch“
  weicht dann auf WebM aus. Das Video ist verlustbehaftet, hat keine Transparenz und 8 Bit je
  Kanal; exakte Werte liefern nur die PNG-Dateien.
- Direktes Schreiben in einen Ordner oder in eine ZIP-Datei auf dem Datenträger bieten nur
  Chrome und Edge. Andere Browser erhalten das ZIP als Download; es wird dafür bis zum Schluss
  im Browser zwischengespeichert, was sehr lange oder sehr große Sequenzen begrenzen kann.
- Die Ergebnisse in ComfyUI hängen von Modell und Workflow ab; eine Garantie für bestimmte
  Ergebnisse gibt es nicht.

**Darstellung**

- Punktlichter rechnen ihre Schatten in jeder Qualitätsstufe mit höchstens 1024 Bildpunkten je
  Würfelseite; ihre Schatten sind deshalb gröber als die von Richtungs- und Spotlichtern.

**Projekt und Speicherung**

- Die automatische Sicherung liegt im Profil des Browsers und geht mit dessen Websitedaten
  verloren (auch im privaten Modus). Dauerhaft und übertragbar ist nur das gespeicherte
  `.previs`-Paket.

**Umgebung**

- Die Oberfläche ist für Maus und Tastatur am Desktop gebaut; Touch-Bedienung ist nicht
  vorgesehen.
- Sprache der Oberfläche: Deutsch.

## 4. Prüfungen

### Tatsächlich durchgeführt

Alle Angaben stammen aus Läufen auf dem ausgelieferten Stand (Linux, Node 22).

| Prüfung | Befehl | Ergebnis |
| --- | --- | --- |
| Typprüfung | `npm run typecheck` | ohne Meldungen |
| Modultests | `npm test` | 146 Tests in 7 Dateien bestanden |
| Produktions-Build | `npm run build` | erfolgreich |
| Abnahmeprüfung im Browser | `npm run test:abnahme` | 118 Einzelprüfungen, 0 Fehler |
| Importprüfung im Browser | `npm run test:import` | 78 Einzelprüfungen, 0 Fehler (11 Fälle) |
| Rundgang durch die Editor-Funktionen im Browser | `npm run test:rundgang` | 147 Einzelprüfungen, 0 Fehler (8 Abschnitte) |
| Dieselben drei Browser-Prüfungen gegen die gebaute Fassung | `npm run preview`, dann jeweils mit `PREVIS_URL=…` | 118, 78 und 147 Einzelprüfungen, 0 Fehler |

Die drei Browser-Prüfungen bedienen die echte Anwendung in einem Chromium ohne Fenster über
Maus, Tastatur, Dateidialoge und Downloads und werten die erzeugten Dateien aus. Sie liefen
einmal gegen den Entwicklungsserver und einmal gegen die gebaute Fassung. Gerendert wurde dabei
mit Software-Rendering (SwiftShader), nicht mit einer Grafikkarte.

**Abnahmekriterien** (Anzahl bestandener Einzelprüfungen je Kriterium):

| Nr. | Kriterium | Geprüft durch | Ergebnis |
| --- | --- | --- | --- |
| 1 | Sechs Figuren, zwanzig einfache Objekte und ein eigenes GLB in einer Szene | Szene über Bibliothek, Menü und Importdialog aufgebaut; gezählt im Projekt, im Szenenbaum und im exportierten Objekt-ID-Bild | erfüllt (12/12) |
| 2 | Jede Figur besitzt eine unabhängige Pose | Pose-Vorlage, Gelenkdrehung und Ziehen einer Hand (IK) an drei Figuren; die übrigen bleiben unverändert, auch im Pose-Export | erfüllt (9/9) |
| 3 | Eigene Assets sind auswählbar, verschiebbar, drehbar, skalierbar und mehrfach instanziierbar | Auswahl per Klick, Gizmo und Zahleneingabe, zweite Instanz aus der Asset-Übersicht, Rückgängig/Wiederholen | erfüllt (12/12) |
| 4 | Ein gespeichertes Projekt lässt sich nach dem Schließen wieder öffnen – mit Modellen und Texturen | `.previs` gespeichert und in einem frischen Browserprofil geöffnet: Projekt, Modelle, Texturen und exportierte Bilder stimmen überein; beschädigte Dateien werden abgelehnt | erfüllt (15/15) |
| 5 | Die Ausgabekamera behält ihren Bildausschnitt, wenn die Editoransicht bewegt wird | Editoransicht mit der Maus gedreht, gezoomt, verschoben; Kamerawerte unverändert und exportiertes Bild bytegleich | erfüllt (7/7) |
| 6 | Exporte enthalten keine Editor-Hilfselemente | Export mit Raster, Achsen, Skeletten, Auswahl, Gizmo und Pose-Griffen bytegleich mit dem Export ohne Hilfen | erfüllt (8/8) |
| 7 | Fünf Sekunden bei 24 FPS ergeben genau 120 Frames pro Durchlauf | Sequenzexport über den Dialog; ZIP ausgewertet: 120 Bilder je Ordner, lückenlose Nummerierung, Auflösung, Metadaten | erfüllt (19/19) |
| 8 | RGB, Depth und Masken zeigen dieselbe Szene zum selben Zeitpunkt mit deckungsgleichem Bildausschnitt | Masken und Depth pixelweise gegen die Objekt-IDs, Pose-Punkte gegen berechnete Bildorte – in allen 120 Frames | erfüllt (15/15) |
| 9 | Eine vorhandene GLB-Animation wird beim Scrubben und beim Export zum richtigen Zeitpunkt ausgewertet | Knochenlage beim Scrubben, bei der Wiedergabe und in allen 120 exportierten Frames gegen die berechnete Clip-Zeit | erfüllt (8/8) |
| 10 | Nicht verfügbare Funktionen sind klar als ausstehend gekennzeichnet | Funktionsübersicht, Menüs, Bibliothek und Exportdialog auf die Marke „ausstehend“ geprüft; nichts davon ist auslösbar | erfüllt (9/9) |

In den Zahlen der Kriterien 4 und 7 stecken drei Zusatzprüfungen: das Wiederherstellen des
Arbeitsstands samt Modellen nach dem Neuladen der Seite und das Abbrechen eines laufenden Exports
(keine Datei, Projekt unverändert, neuer Export sofort möglich). Die übrigen vier der 118
Einzelprüfungen gehören zu keinem Kriterium: drei sichern das Einrichten der Animation ab, auf der
die Kriterien 6 bis 9 aufbauen, eine verlangt eine Browser-Konsole ohne Fehlermeldungen.

**Rundgang durch die Editor-Funktionen** – Funktionen, die über die zehn Kriterien hinausgehen
(bestandene Einzelprüfungen je Abschnitt):

| Abschnitt | Geprüft | Bestanden |
| --- | --- | --- |
| Szene und Editor | Umbenennen (F2, Doppelklick, Eigenschaften), Zahleneingabe, Mehrfachauswahl, Gruppieren und Auflösen, Umordnen im Szenenbaum per Ziehen, Einrasten (0,25 m und 15°), lokale und globale Achsen, auf den Boden setzen, Duplizieren, Ausblenden, Sperren, Löschen, Rückgängig | 45/45 |
| Figuren und Posen | alle 20 Grundposen, Spiegeln, Kopieren und Einfügen, Zurücksetzen, Übertragen auf eine andere Figur, eigene Pose speichern und anwenden, Gelenkgrenzen, Becken ziehen mit und ohne fixierte Füße, Fuß-IK, Körpergröße, Figurenfarbe im exportierten Bild | 19/19 |
| Kameras, Ansichten und Darstellung | perspektivische und orthografische Kamera, Sichtfeld und Brennweite, zweite Kamera als Ausgabekamera und im Exportdialog, Ansichten von vorn und von oben, gemerkte Ansicht, Kamera aus der Editoransicht, Bildrahmen und Kompositionshilfe, Seitenverhältnisse 16:9, 9:16, 1:1 und frei, Ton-Modus, Lichtschatten und Kontaktschatten, Ausgabevorschau in der Editoransicht, Qualitätsstufen, Hintergrundfarbe | 24/24 |
| Animation: Keyframes bearbeiten | Keyframes setzen (manuell und Auto-Key), offene Änderung, Übergänge linear, weich, fließend und halten, Keyframes in der Timeline wählen, verschieben, kopieren, einfügen, löschen; Drehung, Skalierung, Lichtstärke, Pose, Sichtfeld und Zielpunkt der Kamera animieren; Animation entfernen | 20/20 |
| Objekte an Figurengelenke heften | Objekt im Szenenbaum einer Figur unterordnen, an die Hand heften, Mitbewegen bei Posenwechsel, getrennte Objekte im Export, wieder lösen | 5/5 |
| Eigene Modelle: Ablegen, Übersicht, Importkorrektur | Fehlermeldungen bei fehlenden Begleitdateien, beschädigter GLB-Datei und FBX; Drag-and-drop von glTF mit Begleitdateien und von mehreren Modellen; Einordnung der Skelette; Asset-Übersicht mit Namen und Vorschaubildern; weitere Instanzen; Importskalierung und -drehung ohne Eingriff ins Rig; Asset entfernen mit Rückfrage und Rückgängig | 21/21 |
| Exportziele: ZIP-Datei und Ordner auf dem Datenträger | Export über die Dateizugriffe von Chrome/Edge mit dem privaten Dateisystem des Browsers als Ziel: fortlaufend geschriebene ZIP-Datei, Ordner mit und ohne Unterordner, jeweils bytegleich mit dem Export in den Arbeitsspeicher; Abbruch verwirft das angefangene Archiv; eine geschlossene Dateiauswahl startet keinen Export | 9/9 |
| Lokale Sicherung | Arbeitsstand mit importiertem Modell nach dem Neuladen der Seite: Projekt unverändert, Modell und Textur aus dem Speicher des Browsers geladen | 3/3 |

Die 147. Einzelprüfung des Rundgangs verlangt eine Browser-Konsole ohne Fehlermeldungen über den
ganzen Lauf.

**Importprüfung:** Jede komprimierte Fassung der beiden Beispielmodelle (Draco, Meshopt, KTX2 in
zwei Verfahren) wird mit ihrem Original verglichen: Dreieckszahl, Skelett, Clips, geladene Textur,
Silhouette und Farbbild im Export, bei der animierten Figur zusätzlich die Knochenlage zu einem
festen Zeitpunkt des Clips. Ein weiterer Fall prüft, dass Lichter und Kameras aus einer
Modelldatei nicht in die Szene gelangen und im Importbericht genannt werden.

### Nicht durchgeführt

- **Echte Grafikkarte:** Alle Browser-Läufe nutzten Software-Rendering. Bildqualität und
  Geschwindigkeit auf echter Hardware wurden nicht gemessen.
- **Andere Browser und Systeme:** Firefox, Safari, Windows und macOS wurden nicht getestet.
- **Dateidialoge des Browsers:** Die Ziele „Ordner“ und „ZIP-Datei“ sind im Browser geprüft, aber
  mit dem privaten Dateisystem des Browsers als Ziel. Die Auswahldialoge von Chrome/Edge selbst
  und das Schreiben in einen gewöhnlichen Ordner des Betriebssystems (Rechte, Netzlaufwerke,
  volle Datenträger) wurden nicht bedient.
- **Fremde Modelle:** Getestet wurde mit den eigenen Beispielmodellen und deren komprimierten
  Varianten. Dateien aus Mixamo, Blender, VRM-Werkzeugen oder Modellbörsen wurden nicht
  importiert; ihre Skelettbenennungen sind nur als Namenslisten in den Modultests abgedeckt.
- **ComfyUI:** Die exportierten Dateien wurden nicht in einem ComfyUI-Workflow verwendet. Geprüft
  ist, dass sie der dokumentierten Kodierung entsprechen.
- **Große Lasten:** Sehr lange Sequenzen, Auflösungen ab 4K und Szenen mit Hunderten Objekten
  wurden nicht gemessen (größter geprüfter Export: 120 Frames, 7 Bildordner, 640 × 360).
- **Bedienbarkeit:** Es gab keine Tests mit Anwenderinnen und Anwendern.
