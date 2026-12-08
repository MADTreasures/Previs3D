# Previs Studio – Funktionsstand

Stand: 8. Dezember 2026 · Projektformat Version 2 (Projekte der Version 1 werden weiter geöffnet)

Umgesetzt sind **Etappe 1** (statischer Editor), **Etappe 2** (Animation und Sequenzexport) und
aus **Etappe 3** (Erweiterungen) bisher: importierte Skelette posieren und Gelenke zuordnen,
Kurveneditor und Überblenden von Clips, Vorschauvideo, FBX- und OBJ-Import, Konturen, Lineart und
Canny im Export, die direkte Übertragung an ComfyUI über das Custom-Node-Paket „Previs
Bridge“, mehrere Kameras in einem Exportlauf sowie Finger- und Gesichtssteuerung mit Hand- und
Gesichtspunkten im Pose-Export. Hinzugekommen ist die **KI-Anbindung**: ein MCP-Server, über den
Claude und ChatGPT den Editor lesen und steuern. Was noch aussteht, steht in Abschnitt 2. Denselben Stand zeigt die
Anwendung unter **Funktionsübersicht** (Listen-Symbol oben rechts); ausstehende Einträge tragen
dort und in den Menüs die Marke „ausstehend“ und lassen sich nicht auslösen.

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
- **Hände:** Jede Hand hat fünf Finger mit je drei Gliedern. Zehn Handhaltungen (flach, entspannt,
  gespreizt, Faust, Zeigen, Greifen, Fassen, Daumen hoch, Victory, Kralle) für beide Hände oder
  eine; je Finger Regler für Grundgelenk und Krümmung, dazu Spreizung, „Hand schließen“, Kopieren
  von einer Hand zur anderen und Zurücksetzen. Die Grundposen bringen passende Hände mit (etwa
  Fäuste in der Kampfhaltung).
- **Gesicht:** Neun Werte – Mund öffnen, Mundwinkel, Lippen spitzen, Brauen und Lider je Seite,
  Blickrichtung – mit zehn Ausdrücken (unter anderem Lächeln, Lachen, Überrascht, Ärgerlich,
  Traurig, Zwinkern), einer Vorschau im Eigenschaftenfeld, Spiegeln und Zurücksetzen.
- Hände und Gesicht gehören zur Pose: Sie werden mit ihr gespiegelt, kopiert, übertragen,
  gespeichert und als Pose-Keyframe animiert; zwischen zwei Keyframes blenden Finger und
  Gesichtswerte stetig über.
- Skelett- und Gelenkansicht ein- und ausblendbar; sie zeigt auch die Fingerglieder und die
  Gesichtslinien.

### Formen und Requisiten

- 9 Formen mit editierbaren Abmessungen: Würfel/Quader, Kugel, Zylinder, Kegel, Kapsel, Torus,
  Ebene, Wand, Rampe.
- 14 Requisiten: Tisch, Stuhl, Hocker, Bank, Sofa, Bett, Podest, rundes Podest, Treppe, Wand mit
  Tür, Wand mit Fenster, Raumkulisse, Säule, Kiste.
- Alles wird beim Start aus Programmcode erzeugt; es werden keine fremden Modelle mitgeliefert.

### Eigene 3D-Modelle

- Import von **GLB**, **glTF 2.0**, **FBX** und **OBJ** über Dateiauswahl, Ordnerauswahl und
  Drag-and-drop, mit Begleitdateien (`.bin`, `.mtl`, Texturen); glTF auch mit den Kompressionen
  Draco, Meshopt und KTX2/Basis.
- Materialien, Texturen, Hierarchie, Skelett und Animationsclips bleiben erhalten.
- **FBX** (binär und als Text, ab FBX 7): Geometrie, Hierarchie, Skelett mit Gewichten und alle
  Clips der Datei; Texturen eingebettet oder als eigene Dateien, auch wenn die Datei sie mit dem
  Pfad eines anderen Rechners nennt. Die Einheit der Datei wird in Meter umgerechnet; nennt eine
  Datei Zentimeter, obwohl sie erkennbar in Metern modelliert ist, bleibt sie in Metern.
- **OBJ** mit Materialdatei (`.mtl`) und Texturen; Vierecke und Vielecke, Dateien ohne Normalen
  oder Texturkoordinaten, Namen mit Leerzeichen.
- Die Glanz-Materialien beider Formate werden in PBR-Materialien umgerechnet (Farbe, Farb-,
  Normalen- und Leuchttextur, Transparenz, Rauheit aus dem Glanzwert). Texturen in PNG, JPEG,
  WebP, BMP, GIF und TGA.
- Fehlt eine Textur oder die `.mtl`-Datei oder lässt sich ein Bild nicht lesen, wird das Modell
  trotzdem importiert; der Importbericht nennt die Datei.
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
- **Fingerknochen importierter Modelle** (je Hand bis zu 15) werden an ihren Namen erkannt
  (Mixamo, Unity-Humanoid/VRM, Rigify, Unreal) und lassen sich im selben Dialog von Hand zuordnen.
  Sie sind freiwillig: Das Modell gilt auch ohne sie als Humanoid. Bewegt werden sie wie jeder
  andere Knochen; zugeordnete Finger liefern die Handpunkte im Pose-Export.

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
  **Pose** (OpenPose mit Körper, Händen und Gesicht als Bild und als JSON), **Masken** je Ebene,
  **Normalen**, **Objekt-IDs**, **Konturen**, **Lineart**, **Canny-Kanten**.
- **Pose mit Händen und Gesicht:** Zu den 18 Körperpunkten (BODY_18) kommen je Hand 21 Punkte
  (HAND_21) und 70 Gesichtspunkte (FACE_70, ohne Pupillen FACE_68) – im Bild in der Darstellung
  von OpenPose und DWPose (Finger in Regenbogenfarben mit blauen Punkten, Gesicht als weiße
  Punkte), in der JSON-Datei in den Feldern `hand_left_keypoints_2d`, `hand_right_keypoints_2d`
  und `face_keypoints_2d`. Alle Punkte werden aus der Lage der Gelenke und der Gesichtswerte
  berechnet, nicht aus dem Bild geschätzt. Hände, Gesicht und Pupillen lassen sich einzeln
  abschalten; ohne sie entspricht der Durchlauf dem bisherigen Körper-Export. Die Verdeckung
  lässt sich wahlweise gar nicht, für Kopf und Gesicht oder für alle Punkte prüfen; ein von der
  Kamera abgewandtes Gesicht wird nicht gezeichnet.
- **Konturen und Lineart** sind Linienbilder aus der Geometrie, unabhängig von Licht, Schatten,
  Farben und Texturen: Konturen zeigen Umrisse und – abschaltbar – innere Konturen (wo ein Teil
  einen anderen desselben Objekts verdeckt); Lineart zeigt zusätzlich die Kanten der Formen ab
  einem einstellbaren Knickwinkel. Linienstärke (bezogen auf die Bildgröße) und Darstellung
  (Weiß auf Schwarz oder Schwarz auf Weiß) sind einstellbar.
- **Canny-Kanten** entstehen aus dem Farbbild desselben Frames und stimmen Bildpunkt für Bildpunkt
  mit `cv2.Canny` bei denselben Schwellen überein – auch wenn der RGB-Durchlauf abgeschaltet oder
  transparent ist.
- Einzelbild oder nummerierte Sequenz; als ZIP, direkt als ZIP-Datei auf den Datenträger oder in
  einen Ordner; je Durchlauf ein eigener Unterordner, dazu `metadata.json` und `LIESMICH.txt`.
- Alle Durchläufe eines Frames stammen aus demselben Szenenzustand mit derselben Kamera und
  Auflösung; Daten-Durchläufe enthalten weder Raster, Gizmos, Auswahlrahmen noch Tone-Mapping.
- **Mehrere Kameras in einem Exportlauf:** Im Exportdialog lassen sich unter „Mehrere Kameras“
  beliebig viele Kameras der Szene ankreuzen. Jede erhält alle Durchläufe (samt Pose-JSON und
  Vorschauvideo) in einem eigenen Ordner mit eigener `metadata.json` – je Frame aus demselben
  Szenenzustand, mit derselben Bildgröße und Bildrate, in der Reihenfolge des Szenenbaums. Jeder
  Kameraordner entspricht Byte für Byte dem Einzelexport dieser Kamera; eine Übersicht im obersten
  Ordner nennt Kameras und Ordner. Die Vorschau im Dialog zeigt wahlweise jede der angekreuzten
  Kameras; „An Szene anpassen“ bestimmt den Tiefenbereich über alle hinweg.
- **Vorschauvideo:** Für Sequenzen entsteht auf Wunsch je Durchlauf eine Videodatei (MP4 mit
  H.264 oder WebM mit VP9) aus genau den exportierten Bildern, mit der Bildrate der Timeline;
  wahlweise zusätzlich zu den Bildfolgen oder allein als einzelne Datei.
- Fortschrittsanzeige, Abbrechen, Vorschau im Exportdialog, Warnungen vor dem Start.
- Kodierung und Dateiaufbau: [EXPORTFORMATE.md](EXPORTFORMATE.md); Verwendung in ComfyUI:
  [COMFYUI.md](COMFYUI.md).

### Direkte Übertragung an ComfyUI

- Exportziel **ComfyUI** im Exportdialog und Menüeintrag **Projekt → An ComfyUI senden …**: Der
  Editor rendert die gewählten Durchläufe und überträgt sie an das Custom-Node-Paket **Previs
  Bridge** (`comfyui/previs_bridge/`), ohne Export und erneutes Laden von Dateien.
- Einstellbare Verbindung: Adresse, Kanal, Zugangsschlüssel; gespeichert im Browser, nicht im
  Projekt. Verbindungsstatus mit Version, Kanal und dort liegendem Stand; Fehlermeldungen im
  Klartext (kein Server, falsche Adresse, vom Browser gesperrt, Schlüssel fehlt oder ist falsch,
  Herkunft nicht freigegeben, Versionen passen nicht zusammen).
- Die Node **Previs Bridge** stellt RGB, Depth, Pose, Normalen, Objekt-IDs, Konturen, Lineart und
  Canny als `IMAGE` bereit, die gewählte Maskenebene als `MASK`, dazu Bildrate (`fps`), Bildzahl,
  Breite und Höhe. Bildfolgen kommen in der Reihenfolge der Frames an; 16-Bit-Tiefenbilder
  behalten ihre Abstufung. Geladen wird nur, was verbunden ist.
- Ein vollständiger, unveränderlicher **Stand** je Übertragung; ComfyUI sieht nie einen halb
  übertragenen. Jeder eingereihte Workflow ist auf einen Stand festgelegt – was der Editor
  währenddessen sendet, gilt für den nächsten Lauf. Ohne neuen Stand rechnet ComfyUI die Node
  nicht erneut.
- Auf Wunsch startet das Senden den in ComfyUI geöffneten Workflow. Abbrechen verwirft die
  angefangene Übertragung.
- Mehrere Kameras in einer Übertragung: Ein Stand enthält dann je Kamera eine Ansicht. Welche die
  Node ausgibt, bestimmt ihr Feld `kamera` (Name, Ordner oder laufende Nummer; leer = die erste).
- Bridge-Server mit eigenem Port (Vorgabe `127.0.0.1:8189`) und denselben Adressen auf dem Port
  von ComfyUI; Zugriff nur für Seiten dieses Rechners, darüber hinaus mit freigegebener Herkunft
  und Zugangsschlüssel.
- Drei Beispielworkflows (Vorschau, ControlNet mit Depth und Pose, Video mit Wan 2.1 VACE),
  Hilfeseite und Hinweistexte der Node, Anleitung in `comfyui/previs_bridge/LIESMICH.md`.
- Scheitert die Node (kein Stand im Kanal, Durchlauf nicht gesendet, unbekannte Kamera), steht
  der Grund in ComfyUI sofort als Meldung „Previs Bridge“ da. Feldnamen, Hinweistexte, Hilfeseite
  und Einstellungen der Node sind in jeder Sprache der ComfyUI-Oberfläche deutsch.

### KI-Anbindung: MCP-Server für Claude und ChatGPT

- **MCP-Server** (`mcp/previs-mcp.mjs`, ein Node-Programm) auf Grundlage des offiziellen
  TypeScript-SDK der zweiten Generation (`@modelcontextprotocol/server` 2.4,
  `@modelcontextprotocol/node` 2.1). Er spricht den Protokollstand 2026-07-28 und aus demselben
  Server die früheren Stände (2024-11-05 bis 2025-11-25) – über **stdio** (Claude Desktop, Claude
  Code, das Tunnel-Programm von OpenAI) und über **Streamable HTTP** (`…/mcp`, für ChatGPT und
  Claude-Connectoren).
- **30 Werkzeuge** mit deutschen Beschreibungen, Eingabeschemata und Fehlermeldungen: Szene,
  Objekte, Katalog, Animation und Exporteinstellungen lesen; Objekte hinzufügen (Figuren, Formen,
  Requisiten, Lichter, Kameras, Gruppen, Instanzen importierter Modelle), ändern, löschen,
  duplizieren, gruppieren und auswählen; Szene einstellen; Figuren posieren (Vorlagen, Gelenke,
  Hände, Gesicht, Spiegeln, Knochen importierter Modelle) und Hand, Fuß oder Becken an einen Punkt
  bewegen; Kameras einstellen (Standort, Zielpunkt, Brennweite, Ausgabekamera); Timeline und
  Keyframes für Objekte, Posen, Knochenposen, Kameras und Licht samt Übergängen; Exporte
  einstellen, starten, abfragen und abbrechen; Rückgängig und Wiederholen; Projekt neu anlegen,
  speichern und öffnen.
- **Dieselben Funktionen wie die Oberfläche:** Die Werkzeuge rufen die Aktionen des Editors auf.
  Änderungen erscheinen sofort in Viewport, Szenenbaum, Eigenschaften und Timeline; jeder ändernde
  Auftrag ist genau ein Schritt „KI: …“ im gemeinsamen Verlauf von Benutzer und KI. Ein
  abgelehnter Auftrag lässt das Projekt unverändert und nennt, was an der Eingabe nicht stimmt.
- **Vorschaubilder für die KI** (`render_preview`): bis zu acht Bilder je Aufruf aus der
  Ausgabekamera oder aus Kontrollansichten (Übersicht, von oben, vorn, hinten, links, rechts oder
  ein frei gewählter Blick), in jedem Durchlauf und zu jedem Frame. Sie entstehen in der
  Export-Pipeline, ohne Ansicht, Zeit oder Auswahl im Editor zu verändern.
- **Exporte** laufen über die Exportfunktion des Editors: in einen neuen Ordner unter
  `~/PrevisStudio/exporte` (vorhandene Ordner werden nie überschrieben, ein abgebrochener Export
  hinterlässt nichts) oder direkt an die Node „Previs Bridge“ in ComfyUI. Projekte speichert und
  öffnet die KI unter `~/PrevisStudio/projekte`.
- **Dialog „KI-Anbindung (MCP)“** und Anzeige in der Kopfleiste: Verbindung ein und aus, Adresse
  und Schlüssel, Zustand mit Meldungen im Klartext (kein Server, Anmeldung abgelehnt, von einem
  anderen Fenster übernommen), Ordner des Servers, Protokoll der letzten Aufträge mit
  Auftraggeber und Dauer, Modus **Nur lesen**. Der Editor verbindet sich von selbst neu – nach
  einem Neustart des Servers ebenso wie nach dem Neuladen der Seite.
- **Absicherung:** Der Server lauscht nur an `127.0.0.1`. Die Anmeldung des Editors und die
  MCP-Adresse prüfen Hostnamen und Herkunft der Anfragen; von außen (Tunnel, Proxy) ist der Zugang
  nur mit Zugangsschlüssel möglich (`Authorization: Bearer` oder als Teil der Adresse). Dateien
  liest und schreibt der Server nur in seinem Arbeitsordner.
- Mehrere Serverprozesse gleichzeitig (etwa einer von Claude Desktop und einer für ChatGPT): Der
  erste hält die Verbindung zum Editor, die weiteren reichen ihre Aufträge durch und übernehmen,
  wenn er endet.
- Einrichtung in beiden Programmen, Werkzeuge, Sicherheit und Fehlersuche: [MCP.md](MCP.md).

### Projekt

- Projektpaket `.previs` (ZIP) mit Szene und allen importierten Modelldateien samt Texturen.
- Automatische lokale Sicherung im Browser; große Dateien liegen in IndexedDB.
- Versioniertes Format; beschädigte, unvollständige und fremde Dateien werden mit verständlichen
  Meldungen abgelehnt.

## 2. Ausstehend

| Funktion | Stand heute |
| --- | --- |
| Collada, USD, VRM und weitere Formate | Gelesen werden GLB, glTF, FBX und OBJ. Andere Formate nennt der Importbericht beim Namen; Abhilfe: als GLB oder FBX exportieren. |
| Retargeting, IK für importierte Skelette | Posen der Standardfigur lassen sich nicht auf fremde Skelette übertragen. Importierte Skelette werden Knochen für Knochen gedreht (ohne Ziehen an Händen und Füßen). |
| Lichter und Kameras aus Modelldateien übernehmen | Werden beim Import ausgelassen und im Importbericht genannt. |
| Schärfentiefe und weitere Bildeffekte | Nicht enthalten. |

## 3. Bekannte Grenzen

**Eigene Modelle**

- Die Erkennung von Humanoid-Skeletten beruht auf Knochennamen (Mixamo, Unity-Humanoid/VRM,
  Rigify, Bip01 und ähnliche). Anders benannte Skelette gelten als „nicht zugeordnet“ und fehlen
  im Pose-Export.
- Bei erkannten Humanoid-Modellen sind die Kopfpunkte des Körpers (Nase, Augen, Ohren) aus der
  Lage des Kopfknochens geschätzt, sofern keine Augenknochen vorhanden sind.
- Importierte Modelle liefern **keine Gesichtspunkte** (`face_keypoints_2d` bleibt leer) und
  haben keine Gesichtssteuerung; Blendshapes (Morph Targets) werden nicht ausgewertet.
  **Handpunkte** liefern sie nur über zugeordnete Fingerknochen: Fehlt ein Fingerglied, fehlen im
  Export dieses Gelenk und die folgenden desselben Fingers; die Fingerspitze stammt vom Endknochen
  oder wird aus dem letzten Glied verlängert. Handhaltungen und Fingerregler gibt es nur für die
  Gliederpuppe – die Finger eines importierten Modells werden Knochen für Knochen gedreht.
- Clips gehören zu ihrem Modell: Animationen lassen sich nicht von einem Modell auf ein anderes
  übertragen. Je Instanz lassen sich über dem Grundclip bis zu sechs weitere Clips mischen.
- Sehr große Modelle und Texturen sind durch den Speicher des Browsers begrenzt; es gibt keine
  automatische Vereinfachung.
- **FBX** wird mit dem FBX-Lader von three.js gelesen, nicht mit dem FBX SDK von Autodesk. Geprüft
  wurde mit Dateien aus Blender 4.0 (binär, FBX 7.4) und Assimp 5.3 (Text, FBX 7.5); Dateien aus
  Maya, 3ds Max, Mixamo und anderen Programmen wurden hier nicht geprüft und können im Einzelfall
  abweichen. Dateien vor FBX 7 werden mit einem Hinweis abgelehnt.
- FBX und OBJ enthalten keine PBR-Werte. Rauheit entsteht aus dem Glanzwert, dessen Skala die
  Programme verschieden schreiben; Metallanteil gibt es nur, wenn eine `.mtl`-Datei ihn als
  Erweiterung (`Pm`) nennt. Materialien für bestimmte Renderer (z. B. Arnold) kommen nur mit
  Farbe, Glanz, Leuchten, Transparenz und den zugehörigen Texturen an. Eine Farbtextur ersetzt
  die Grundfarbe des Materials.
- **OBJ** kennt weder Skelett noch Animation noch eine Einheit. Linien, Punkte und
  Freiformflächen werden nicht übernommen.
- Texturen in Formaten, die der Browser nicht darstellt (etwa TIFF, PSD, DDS, EXR), fehlen am
  Modell; der Importbericht nennt sie.

**Hände und Gesicht**

- Der Kopf der Gliederpuppe ist ein starrer Körper ohne modelliertes Gesicht. Der Gesichtsausdruck
  wirkt auf die Gesichtspunkte des Pose-Exports, auf die Vorschau im Eigenschaftenfeld und auf die
  Gesichtslinien der Skelettansicht – in RGB, Depth, Normalen, Masken und Linienbildern sieht der
  Kopf bei jedem Ausdruck gleich aus. Die Finger sind dagegen Teil des Körpers und erscheinen in
  allen Durchläufen.
- Das Gesicht ist ein Schema in den Proportionen der Gliederpuppe, kein Abbild eines bestimmten
  Menschen: Es gibt Ausdruck, Blickrichtung und Kopfhaltung vor, nicht die Gesichtsform.
- Finger werden über zwei Werte je Finger und die Spreizung gesteuert; die beiden vorderen Glieder
  krümmen sich gemeinsam. Einzelne Fingerglieder lassen sich nicht getrennt drehen und nicht mit
  der Maus im Viewport ziehen. Eine Kollisionsprüfung gibt es nicht: Finger können einander und
  einen gehaltenen Gegenstand durchdringen.
- Bei kleinen Figuren im Bild liegen Hand- und Gesichtspunkte enger beieinander als ihre Punkte
  groß sind und verschmelzen zu Flecken (wie bei jedem Pose-Bild in dieser Darstellung). Die
  JSON-Datei enthält trotzdem alle Punkte genau; für solche Einstellungen lassen sich Hände und
  Gesicht abschalten.
- Die Verdeckung von Hand- und Gesichtspunkten wird je Punkt gegen das Tiefenbild geprüft. Ein
  Punkt, der knapp hinter einer Kante liegt, kann von Frame zu Frame zwischen sichtbar und
  verdeckt wechseln.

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
- **Konturen und Lineart** entstehen aus Objekt-, Tiefen- und Normalenbild. Was nur aufgemalt ist
  (Texturen, Muster, Schrift), ergibt keine Linie. Die Gliederpuppe ist in Rumpf, Arme und Beine
  unterteilt; ein importiertes Modell zählt als ein Stück: Wo sich seine Teile ohne Tiefensprung
  berühren (etwa ein anliegender Arm), entsteht im Konturenbild keine Linie, im Lineart nur, wenn
  die Flächen dort einen Knick bilden. Im Lineart erscheinen auch die Gelenkkugeln der
  Gliederpuppe und die Facetten kantig schattierter, grob unterteilter Modelle.
- Linienbilder werden bis 1920 × 1080 Bildpunkte in doppelter Auflösung gerechnet und geglättet,
  darüber in einfacher – die Linien sind dort etwas stufiger. Die Vorschau im Exportdialog zeigt
  ein verkleinertes Bild; Linienstärke und Canny-Kanten fallen im Export feiner aus.
- **Canny** hängt am Farbbild: Schattenränder, Texturen und Bildrauschen an schwachen Kanten
  können von Frame zu Frame flackern. Das liegt am Verfahren, nicht am Export.
- Höchstens 8192 Bildpunkte je Seite.
- **Mehrere Kameras:** Bildgröße, Bildformat, Bildrate, Frames, Durchläufe, Tiefengrenzen und
  Maskenebenen gelten für alle Kameras eines Exportlaufs gemeinsam; unterschiedliche Bildgrößen je
  Kamera brauchen getrennte Exporte. Rechenzeit und Speicherplatz wachsen mit der Zahl der
  Kameras. Für Vorschauvideos arbeitet je Kamera und Durchlauf ein Video-Encoder gleichzeitig;
  geprüft wurde das mit drei Kameras – wie viele ein Browser zugleich zulässt, hängt von Browser
  und Rechner ab.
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

**ComfyUI-Anbindung**

- Das Custom-Node-Paket lief in ComfyUI 0.47.0 (siehe Abschnitt 4); andere Versionen sind nicht
  geprüft. Die beiden Beispielworkflows mit Modellen wurden dort geladen, aber nicht gerechnet.
  Welche Schnittstellen von ComfyUI das Paket voraussetzt und welche es nur nutzt, wenn sie
  vorhanden sind, steht in [COMFYUI.md](COMFYUI.md#stand-der-prüfung).
- ComfyUI bietet keine deutsche Oberfläche an. Die Node zeigt ihre deutschen Texte deshalb in
  jeder Sprache; eine englische Fassung der Node-Texte gibt es nicht.
- Eine Node gibt die Bilder einer Kamera aus. Enthält ein Stand mehrere Kameras, braucht ein
  Workflow je Kamera eine Node mit dem passenden Feld `kamera`.
- Übertragen werden PNG-Folgen, keine Videos. Je Kanal bleiben die drei neuesten Stände im
  Eingabeordner von ComfyUI liegen (einstellbar); lange Sequenzen in hoher Auflösung brauchen
  dort entsprechend Platz.
- Browser beschränken Verbindungen einer Seite zu anderen Rechnern: Ist der Editor über
  `https://` geladen, erreicht er nur einen Bridge-Server auf demselben Rechner
  (`http://127.0.0.1`), und je nach Browser erst nach einer Rückfrage zum Zugriff auf das lokale
  Netzwerk. Für ComfyUI auf einem anderen Rechner muss der Editor über `http://` laufen (etwa
  `npm run dev` oder `npm run preview`); wird er dabei nicht unter `localhost` aufgerufen, muss
  seine Adresse im Paket freigegeben sein.
- Den Workflow auf Wunsch des Editors starten kann nur ein geöffnetes ComfyUI-Fenster; gestartet
  wird der dort gerade geöffnete Workflow.

**KI-Anbindung (MCP)**

- Geprüft ist die Anbindung mit dem MCP-Client des offiziellen SDK, nicht mit Claude und ChatGPT
  selbst (siehe Abschnitt 4). Die Einrichtung in beiden Programmen folgt deren Dokumentation vom
  Dezember 2026; Menünamen und Voraussetzungen (Tarif, Freigabe im Workspace) können sich ändern.
- Kein OAuth: Von außen schützt ein Zugangsschlüssel den Server. ChatGPT kennt für eigene Server
  nur „OAuth“ oder „No authentication“ – dort steht der Schlüssel in der Adresse.
- Claude im Web und ChatGPT rufen den Server aus der Cloud auf. Dafür braucht es einen Tunnel
  (etwa den Secure MCP Tunnel von OpenAI) oder eine öffentliche HTTPS-Adresse; beides gehört nicht
  zu diesem Projekt. Ganz auf dem eigenen Rechner arbeitet die Verbindung zwischen dem Editor und
  Claude Desktop oder Claude Code – die Unterhaltung selbst läuft auch dort über den Dienst.
- Der Editor muss im Browser geöffnet sein; der Server allein rendert nichts. Gesteuert wird
  immer ein Editorfenster. Liegt sein Tab im Hintergrund, bremst der Browser ihn: Aufträge dauern
  dann länger oder laufen in die Zeitgrenze (30 Sekunden je Auftrag, zwei Minuten für
  Vorschaubilder, Speichern und Öffnen).
- 3D-Modelle importieren kann die KI nicht; sie arbeitet mit den bereits importierten. Dateien
  außerhalb des Arbeitsordners liest und schreibt sie nicht.
- Ein Aufruf liefert höchstens acht Vorschaubilder mit zusammen etwa 5 MB Bilddaten, je Bild bis
  1536 Bildpunkte Kantenlänge. `run_export` wartet höchstens 100 Sekunden auf das Ende; längere
  Exporte laufen weiter und werden mit `get_export_status` abgefragt.
- Der Editor überträgt jede Datei als Ganzes an den Server, höchstens 500 MB je Datei. Betroffen
  sind sehr große Projektdateien (`save_project`) und sehr lange Vorschauvideos; der Auftrag endet
  dann mit einer Meldung, die Datei und Grenze nennt. Im Editor selbst lassen sie sich speichern
  und exportieren.
- Drehungen werden als Euler-Winkel geschrieben und gelesen. Beim Lesen kann dieselbe Drehung in
  anderen, gleichwertigen Winkeln erscheinen.
- Die Einstellungen der Anbindung (ein/aus, Adresse, Schlüssel, „Nur lesen“) gelten je Browser,
  nicht je Projekt.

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
| Modultests | `npm test` | 410 Tests in 14 Dateien bestanden |
| Produktions-Build | `npm run build` | erfolgreich |
| Abnahmeprüfung im Browser | `npm run test:abnahme` | 121 Einzelprüfungen, 0 Fehler |
| Importprüfung im Browser | `npm run test:import` | 78 Einzelprüfungen, 0 Fehler (11 Fälle) |
| Rundgang durch die Editor-Funktionen im Browser | `npm run test:rundgang` | 148 Einzelprüfungen, 0 Fehler (8 Abschnitte) |
| Prüfung der Erweiterungen im Browser | `npm run test:erweiterungen` | 379 Einzelprüfungen, 0 Fehler (10 Abschnitte) |
| Custom-Node-Paket „Previs Bridge“ ohne ComfyUI | `npm run test:bridge` | 47 Python-Tests des Pakets bestanden (mit PyTorch 2.15 und ohne PyTorch), 12 Tests der Oberflächenerweiterung bestanden |
| Custom-Node-Paket in einer echten ComfyUI-Installation | `PREVIS_COMFYUI=… npm run test:comfyui` | 35 Einzelprüfungen, 0 Fehler (5 Abschnitte; ComfyUI 0.47.0, Oberfläche 1.61.13) |

Die Browser-Prüfungen (Abnahme, Import, Rundgang, Erweiterungen und die Prüfung in ComfyUI)
bedienen die echte Anwendung in einem Chromium ohne Fenster über Maus, Tastatur, Dateidialoge und
Downloads und werten die erzeugten Dateien aus. Die genannten Zahlen stammen aus Läufen gegen die
gebaute Fassung (`npm run build`, mit `PREVIS_URL=…` angesteuert); einzelne Abschnitte liefen
während der Entwicklung zusätzlich gegen den Entwicklungsserver. Gerendert wurde dabei mit
Software-Rendering (SwiftShader), nicht mit einer Grafikkarte.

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
| 8 | RGB, Depth und Masken zeigen dieselbe Szene zum selben Zeitpunkt mit deckungsgleichem Bildausschnitt | Masken und Depth pixelweise gegen die Objekt-IDs, Pose-Punkte gegen berechnete Bildorte – in allen 120 Frames; in jedem zehnten Frame die Farbe jedes eindeutig bedeckten Körper-, Hand- und Gesichtspunkts im Pose-Bild gegen die Pose-JSON | erfüllt (16/16) |
| 9 | Eine vorhandene GLB-Animation wird beim Scrubben und beim Export zum richtigen Zeitpunkt ausgewertet | Knochenlage beim Scrubben, bei der Wiedergabe und in allen 120 exportierten Frames gegen die berechnete Clip-Zeit | erfüllt (8/8) |
| 10 | Nicht verfügbare Funktionen sind klar als ausstehend gekennzeichnet | Funktionsübersicht, Menüs, Bibliothek und Exportdialog auf die Marke „ausstehend“ geprüft; nichts davon ist auslösbar. Was inzwischen umgesetzt ist (direkte Übertragung an ComfyUI, Export mit mehreren Kameras, Hand- und Gesichtspunkte im Pose-Export), trägt die Marke nicht mehr und ist benutzbar | erfüllt (11/11) |

In den Zahlen der Kriterien 4 und 7 stecken drei Zusatzprüfungen: das Wiederherstellen des
Arbeitsstands samt Modellen nach dem Neuladen der Seite und das Abbrechen eines laufenden Exports
(keine Datei, Projekt unverändert, neuer Export sofort möglich). Die übrigen vier der 121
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
| Eigene Modelle: Ablegen, Übersicht, Importkorrektur | Fehlermeldungen bei fehlenden Begleitdateien, beschädigter GLB- und FBX-Datei und einem noch nicht unterstützten Format (Collada); Drag-and-drop von glTF mit Begleitdateien und von mehreren Modellen; Einordnung der Skelette; Asset-Übersicht mit Namen und Vorschaubildern; weitere Instanzen; Importskalierung und -drehung ohne Eingriff ins Rig; Asset entfernen mit Rückfrage und Rückgängig | 22/22 |
| Exportziele: ZIP-Datei und Ordner auf dem Datenträger | Export über die Dateizugriffe von Chrome/Edge mit dem privaten Dateisystem des Browsers als Ziel: fortlaufend geschriebene ZIP-Datei, Ordner mit und ohne Unterordner, jeweils bytegleich mit dem Export in den Arbeitsspeicher; Abbruch verwirft das angefangene Archiv; eine geschlossene Dateiauswahl startet keinen Export | 9/9 |
| Lokale Sicherung | Arbeitsstand mit importiertem Modell nach dem Neuladen der Seite: Projekt unverändert, Modell und Textur aus dem Speicher des Browsers geladen | 3/3 |

Die 148. Einzelprüfung des Rundgangs verlangt eine Browser-Konsole ohne Fehlermeldungen über den
ganzen Lauf.

**Prüfung der Erweiterungen** – die nach der zweiten Ausbaustufe ergänzten Funktionen
(bestandene Einzelprüfungen je Abschnitt):

| Abschnitt | Geprüft | Bestanden |
| --- | --- | --- |
| Importierte Skelette posieren, Gelenke von Hand zuordnen | Pose-Modus für importierte Modelle (Taste P, Werkzeugleiste); Knochen per Klick und über die Liste wählen; Drehen über Zahlenfelder und Ring, lokal und global; Rückgängig und Wiederholen; einzelne Knochen und ganze Pose zurücksetzen; Knochendrehung zusätzlich zu einem laufenden Clip; Keyframes der Knochenpose mit Interpolation; Speichern und Öffnen; Gelenkzuordnung: lösen, automatisch erkennen, von Hand zuordnen bei unbekannten Knochennamen, fehlende Pflichtgelenke und doppelt vergebene Knochen; Wirkung auf den Pose-Export; Pose auf eine zweite Instanz übertragen; Skelett ohne Menschengestalt posieren | 48/48 |
| Kurveneditor | Kurven je Komponente mit ihren Keyframes; Keyframes in Zeit und Wert ziehen; Übergänge über Anfasser frei formen; Vorlage „Überschwingen“; zurück auf linear; Kanäle und Komponenten ein- und ausblenden; Drehungen in Grad; Pose-Spuren als Verlaufskurve; jede Bearbeitung ein Schritt im Verlauf; Export wertet geformte Übergänge wie der Editor aus | 20/20 |
| Animationsclips überblenden | zweiten Clip über den Grundclip legen; Ein- und Ausblendzeit, Gewicht und Dauer gegen berechnete Mischungen; nicht bewegte Knochen folgen dem Grundclip; Clip-Balken in der Timeline verschieben; bytegleiche Bilder nach Sprüngen auf der Timeline; Speichern und Öffnen; Clip entfernen | 18/18 |
| Vorschauvideo exportieren | Einstellungen und Hinweise im Exportdialog; MP4 (H.264) und WebM (VP9), je Durchlauf eine Datei, zusätzlich zu den Bildern oder allein; kein Video beim Einzelbild; Angaben in `metadata.json` und `LIESMICH.txt`; Aufbau der Dateien (Bildzahl, Auflösung, Zeitstempel, Schlüsselbild); jedes mit ffmpeg dekodierte Videobild gegen das PNG desselben Frames; Bildfolgen mit und ohne Video bytegleich; Qualitätsstufen; ungerade Auflösung; Speichern und Öffnen | 32/32 |
| Weitere Importformate: FBX und OBJ | FBX (binär aus Blender 4.0, als Text aus Assimp 5.3) mit Skelett, zwei Clips und Textur – eingebettet, beigelegt oder im Unterordner; Knochenlage beider Clips gegen eine in Blender ausgewertete Referenz und gegen dieselbe Figur als GLB; Einheiten; Posieren; OBJ mit und ohne Materialdatei, mit PNG- und TGA-Textur; fehlende und beschädigte Begleitdateien; beschädigte, veraltete und leere Dateien; Ablegen von GLB, FBX und OBJ in einem Zug; Speichern und Öffnen | 49/49 |
| Konturen, Lineart und Canny exportieren | Ordner und Bildformat; Linien nur an Objekträndern und lückenlos um jedes Objekt; keine Linie am Boden und am Horizont; innere Konturen der Figur ein und aus; Lineart enthält die Konturen und zusätzlich die Würfelkanten, die Kugel bleibt innen frei; Knickwinkel; Umkehren Bildpunkt für Bildpunkt; Linienstärke und ihr Mitwachsen mit der Auflösung; Canny Bildpunkt für Bildpunkt gegen `cv2.Canny` am exportierten RGB-Bild (zwei Schwellenpaare), ohne RGB-Durchlauf und mit transparentem RGB; Linien unabhängig von Licht, Farbe, Schatten und Hintergrund; Sequenz; `metadata.json` und `LIESMICH.txt`; Karten, Vorschaubilder und Einstellungen im Dialog, Einzelbild-Download; Speichern und Öffnen | 33/33 |
| Direkte Übertragung an ComfyUI (Bridge-Node) | Menüeintrag und Ziel „ComfyUI“ im Exportdialog; Meldungen ohne Server und bei unbrauchbarer Adresse; Verbindungsstatus; Schreibweise der Kanäle; Übertragung einer Sequenz (fünf Bildordner mit je sechs Bildern, Pose-JSON, Metadaten): abgelegte Dateien und Manifest, bytegleich mit dem Export in den Arbeitsspeicher; Ausgänge der Node als PyTorch-Tensoren gegen die gesendeten PNG-Dateien (RGB, Pose, Konturen, 16-Bit-Tiefe, Maske), Reihenfolge der Frames, Bildrate, Bildzahl und Größe; Fehlermeldungen der Node (Kanal ohne Stand, fehlender Durchlauf); Meldung an die ComfyUI-Oberfläche; ein eingereihter Workflow behält seinen Stand, während der Editor einen neuen sendet; kein erneutes Laden ohne neuen Stand; Einzelbild; Start des Workflows auf Wunsch; Abbruch während der Übertragung; Projektdatei ohne Verbindungsdaten; Zugangsschlüssel (fehlend, falsch, richtig); Port von ComfyUI mit und ohne freigegebene Herkunft; Verhalten, wenn der Server während der Arbeit verschwindet | 54/54 |
| Mehrere Kameras in einem Exportlauf | Umschalter „Eine Kamera | Mehrere Kameras“, Ankreuzliste mit Ordnernamen, „Alle ankreuzen“ und „Keine“, Hinweise und Dateiliste im Dialog; Vorschau je Kamera, Bildpunkt für Bildpunkt gleich dem Export dieser Kamera; Export von drei Kameras (eine mit Kamerafahrt) über den Dialog als ZIP mit Vorschauvideo je Kamera; Übersicht `metadata.json` und `LIESMICH.txt` des Pakets, Angaben je Kamera; jeder Kameraordner Datei für Datei bytegleich mit dem Export dieser einen Kamera (Bilder und Pose-JSON, 180 Dateien); Lage eines bewegten Objekts je Frame und Kamera gegen die berechnete Projektion; Pose-Punkte je Kamera; Tiefenbereich über alle angekreuzten Kameras anpassen; Ordnernamen bei gleichen und bei reservierten Namen; Übertragung an ComfyUI mit drei Ansichten, Auswahl in der Node über Name, Ordner und Nummer, Fehlermeldung bei unbekannter Kamera, zwei Nodes im selben Workflow; Speichern und Öffnen; Kamera löschen und Rückgängig; eine angekreuzte Kamera ergibt das gewohnte Paket | 47/47 |
| Finger- und Gesichtssteuerung, Hand- und Gesichtspunkte im Pose-Export | Abschnitte „Hände“ und „Gesicht“ im Eigenschaftenfeld: Vorlagen, Regler je Finger, Schließen, Spreizen, Kopieren zwischen den Händen, Spiegeln, Zurücksetzen, Rückgängig und Wiederholen – jeweils an den Fingerspitzen der Figur gemessen; Grundposen bringen Hände mit und lassen das Gesicht stehen; Pose spiegeln, kopieren, einfügen, zurücksetzen; Pose-JSON mit 21 Punkten je Hand und 70 Gesichtspunkten, Felder im OpenPose-Format gegen den `previs`-Block; Handpunkte gegen die berechnete Projektion der Fingergelenke (unter 0,75 Bildpunkten), alle Hand- und Gesichtspunkte auf der Maske der Figur; Schalter Hände, Gesicht und Pupillen (Körperpunkte bleiben gleich, das Bild ändert sich nur an Händen und Gesicht); Farben der Punkte und der 20 Fingerlinien in Nahaufnahmen; Wirkung jedes Gesichtswerts auf die Punkte; Verdeckung (keine, Gesicht, alle) mit einem Quader vor der Hand und von hinten; Skelettansicht im Viewport; Überblenden zwischen Pose-Keyframes und eine Bildfolge von 25 Frames; Speichern und Öffnen; importiertes Modell mit 30 Fingerknochen (Benennung wie Mixamo): Erkennung, Zuordnungsdialog, Handpunkte im Export, fehlendes Fingerglied, gedrehter Fingerknochen | 53/53 |
| KI-Anbindung (MCP): ChatGPT und Claude steuern den Editor | Dialog und Anzeige in der Kopfleiste: ausgeschaltet, wartend ohne Server, unbrauchbare und fremde Adresse, verbunden mit Version, Übertragungsart und Ordnern; echter Serverprozess und MCP-Client des offiziellen SDK im Protokollstand 2026-07-28 über HTTP: 30 Werkzeuge; neues Projekt, Szene einstellen und Objekte hinzufügen – sichtbar in Szenenbaum und Verlauf, Beschriftung des Rückgängig-Schritts; Figuren auf den Boden stellen, Gelenklagen gegen die Messung im Editor; Kamera auf ein Objekt richten und Blick durch die Kamera; Pose-Vorlage, Hände, Gesicht und eine Hand per IK; dazwischen eine Änderung des Benutzers im Eigenschaftenfeld, gemeinsames Rückgängig und Wiederholen; Auswahl fokussieren und die Editoransicht in die Ausgabekamera übernehmen (gemessen an der 3D-Ansicht); Vorschaubilder der Ausgabekamera in vier Durchläufen Bildpunkt für Bildpunkt gegen den Export, Anzeige des laufenden Auftrags, Zustand des Editors danach unverändert; Kontrollansichten (Übersicht, von oben, freier Blick) und Ablehnung unbekannter Angaben; Timeline und Keyframes; Export einer Bildfolge in einen Ordner (32 Dateien, Fortschrittsmeldungen, Bild eines Frames gleich dem Vorschaubild), zweiter Export in einen neuen Ordner ohne Änderung der Projekteinstellungen, Abbruch ohne Rest; Export an ComfyUI über dasselbe Werkzeug: Ausgänge der Node „Previs Bridge“ gegen die Dateien des Ordner-Exports, Bildrate und Bildzahl, Meldung ohne Bridge-Server, Wunsch nach dem Start des Workflows; Export mit zwei Kameras und Vorschauvideo in einem Lauf (je Kamera Bildfolgen und eine WebM-Datei, Bilder der Ausgabekamera gegen den Einzelexport, dekodierte Videobilder gegen die PNG-Bilder); Projekt speichern und öffnen; „Nur lesen“ und das Protokoll im Dialog; Client im früheren Protokollstand (2025-11-25) und ein zweiter, als stdio-Prozess gestarteter Server samt Vorschaubild über die Weiterleitung; ein zweites Editorfenster übernimmt die Verbindung, „Verbindung in dieses Fenster holen“; Server beenden und am selben Port neu starten, Seite neu laden – der Editor verbindet sich jeweils von selbst | 24/24 |

Die 379. Einzelprüfung verlangt auch hier eine Browser-Konsole ohne Fehlermeldungen. Der Vergleich
mit `cv2.Canny` braucht ein Python mit OpenCV (hier OpenCV 5.1.0, über `PREVIS_PYTHON` angegeben);
ohne ein solches entfallen diese beiden Vergleiche, und der Lauf vermerkt das. Die Modultests
vergleichen das Verfahren unabhängig davon mit gespeicherten OpenCV-Ergebnissen.

Der Abschnitt zur direkten Übertragung lief gegen `comfyui/tests/mini_comfy.py` mit Python 3.13,
PyTorch 2.15, NumPy 2.5, Pillow 13 und aiohttp 3.14 (über `PREVIS_BRIDGE_PYTHON` angegeben) – ein
nachgestelltes ComfyUI, das das Paket wie ein Custom Node lädt, Workflows mit der Bridge-Node
einreiht und ausführt und die Regeln von ComfyUI für Herkunft und `--enable-cors-header`
nachbildet. Denselben Weg in einer echten ComfyUI-Installation prüft `npm run test:comfyui`:

**Echte ComfyUI-Installation** (`PREVIS_COMFYUI=/pfad/zu/ComfyUI npm run test:comfyui`): ComfyUI
0.47.0 aus dem Quelltext (Oberfläche 1.61.13, Linux, Python 3.13, PyTorch 2.15 auf der CPU,
Start mit `--cpu`). Die Prüfung startet ComfyUI mit einem eigenen, leeren Arbeitsordner auf freien
Ports, kopiert das Paket in dessen `custom_nodes` und bedient Editor und ComfyUI-Oberfläche in
einem Chromium ohne Fenster. Die 35 Einzelprüfungen in fünf Abschnitten:

| Abschnitt | Geprüft | Ergebnis |
| --- | --- | --- |
| Start | ComfyUI lädt das Paket ohne Fehlermeldung; Node mit vier Feldern und 14 Ausgängen in der dokumentierten Reihenfolge; Erweiterung, drei Vorlagen und deutsche Hilfeseite werden ausgeliefert; Bridge-Server auf eigenem Port und auf dem von ComfyUI, mit Version der Instanz | 4/4 |
| Editor: verbinden und senden | Status „Verbunden“ mit Paket- und ComfyUI-Version; Sequenz mit neun Durchläufen und zwei Maskenebenen gesendet; abgelegte Dateien gleich dem Export des Editors; Stand im Kanal | 4/4 |
| Ausführung in ComfyUI | alle Bild- und Maskenausgänge Bildpunkt für Bildpunkt gegen die gesendeten PNG-Dateien (8 Bit, Depth 16 Bit); Bildrate, Bildzahl, Größe, Beschreibung; Feld `maske`; Weitergabe an „Save Image“, „Convert Mask to Image“, „EmptyImage“, „Preview as Text“; kein erneutes Laden ohne neuen Stand; ein Stand je Ausführung, während der Editor in einen laufenden Workflow hinein sendet; fester Stand über die Nummer; zwei Kameras über das Feld `kamera`; vier Fehlermeldungen; Senden über das Werkzeug `run_export` der KI-Anbindung | 10/10 |
| Oberfläche von ComfyUI | Erweiterung und Einstellungen; Beispielworkflow „Vorschau“ mit Feldern und Knopf; geöffnetes Fenster wird gezählt; Knopf „Verbindung prüfen“; Meldung über neuen Stand ohne Start; Start des geöffneten Workflows auf Wunsch des Editors mit 18 Vorschaubildern, vollständig lesbarer Beschreibung des Stands und einem MP4 (6 Bilder, 640 × 360, 24 Bilder/s); Fehlergrund sofort als Meldung; Workflows für ControlNet und Wan 2.1 VACE laden, alle Nodes bekannt, beanstandet nur fehlende Modelldateien; Anordnung aller drei Workflows in der Oberfläche nachgemessen; Feldnamen, Beschreibung, Hilfeseite und Einstellungen auf Deutsch; keine Meldung der Erweiterung in der Konsole | 12/12 |
| Über den Port von ComfyUI | Erklärung im Editor ohne `--enable-cors-header`; mit der Option und abgeschaltetem eigenem Port verbunden, frühere Stände bleiben; Zugangsschlüssel fehlend, falsch und richtig; Senden und Laden des Stands | 3/3 |

Dazu je eine Prüfung der Browser-Konsole des Editors und des Protokolls von ComfyUI auf
Fehlermeldungen. Die Installation selbst bleibt bei dem Lauf unverändert.

**KI-Anbindung:** Der Abschnitt im Browser startet den MCP-Server des Projekts als echten Prozess
und steuert den Editor mit dem Client des offiziellen SDK (`@modelcontextprotocol/client` 2.4).
Der Export an ComfyUI läuft dabei gegen dasselbe nachgestellte ComfyUI wie der Abschnitt zur
direkten Übertragung; ohne passendes Python entfällt diese eine Prüfung, und der Lauf vermerkt das.
Gegen eine echte ComfyUI-Installation prüft `npm run test:comfyui` dasselbe Werkzeug (siehe oben).
Die Videos des Exports mit zwei Kameras werden wie im Abschnitt zum Vorschauvideo mit ffmpeg
dekodiert und mit den PNG-Bildern verglichen; ohne ffmpeg bleibt es bei Aufbau, Bildzahl und
Zeitstempeln der Dateien.
Die 83 Modultests dazu prüfen den Werkzeugkatalog (Schemata, Aufzählungen und Grenzwerte gegen
die Werte des Editors), jedes Werkzeug am echten Anwendungszustand, die Ablage der Dateien
(Pfade, Größengrenze, kein Überschreiben), die Vermittlung zwischen Server und Editor (verlorene
Verbindung, Abbruch durch den Client, Warten auf Exporte, Weiterleitung zwischen Serverprozessen)
und das Zusammenspiel aus Serverprozess, Editor-Verbindung und SDK-Clients beider Protokollstände
über HTTP und stdio samt Zugangsschlüsseln und Prüfung von Hostnamen und Herkunft.

**Verbindungsprobe mit Claude Code** (einmalig, nicht Teil der wiederholbaren Prüfungen): Das
Programm Claude Code 2.1.339 wurde mit `claude mcp add` auf den Server eingestellt – als
stdio-Befehl, als HTTP-Adresse, mit Zugangsschlüssel im Kopf `Authorization: Bearer` und mit
Schlüssel in der Adresse. In allen vier Fällen meldet es „Connected“. Der Mitschnitt zeigt, dass
es den Protokollstand 2026-07-28 spricht (`server/discover`, `tools/list`) und alle 30 Werkzeuge
erhält. Ohne oder mit falschem Schlüssel kommt keine Verbindung zustande; die Meldung nennt den
Grund. Aufträge aus einer Unterhaltung wurden dabei nicht ausgeführt (siehe „Nicht durchgeführt“).

**Pose-Bild gegen die Zeichenroutine der ControlNet-Präprozessoren** (einmaliger Vergleich, nicht
Teil der wiederholbaren Prüfungen): Vier Pose-Bilder der Gliederpuppe mit Händen und Gesicht
(768 × 512, Ganzkörper, erhobene Arme, Schrägansicht, Kopf nah) wurden mit dem verglichen, was die
Zeichenfunktionen des Python-Pakets `controlnet_aux` 0.0.10 (DWPose-Zweig: `draw_bodypose`,
`draw_handpose`, `draw_facepose`) aus den Punkten der exportierten JSON-Datei zeichnen. Jede
gezeichnete Fläche hat im jeweils anderen Bild innerhalb von zwei Bildpunkten ihr Gegenstück, die
Farben stimmen in allen einfarbigen Flächen überein (größte Abweichung 20 von 255), die
gezeichnete Fläche ist 2 bis 3 % kleiner (weiche statt harter Kanten); Zeichenreihenfolge,
Punktgrößen, Linienbreiten und Fingerfarben sind damit dieselben. Abweichung mit Absicht: Der
Editor zieht Verbindungen zu Punkten außerhalb des Bildes bis zum Bildrand, die Referenz lässt sie
teils weg. Sind mehrere Figuren im Bild und überdecken sich, kann die Reihenfolge der Ebenen von
der Referenz abweichen (dort erst alle Körper, dann alle Hände, dann alle Gesichter).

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
- **Fremde Modelle:** Getestet wurde mit den eigenen Beispielmodellen, deren komprimierten
  Varianten und deren Umwandlungen nach FBX und OBJ (geschrieben von Blender 4.0 und
  Assimp 5.3). Dateien aus Mixamo, Maya, 3ds Max, VRM-Werkzeugen oder Modellbörsen wurden nicht
  importiert; ihre Skelettbenennungen sind nur als Namenslisten in den Modultests abgedeckt. Das
  gilt auch für Fingerknochen: Im Browser geprüft wurde ein eigens erzeugtes Modell mit
  Fingerknochen in der Benennung von Mixamo.
- **Hand- und Gesichtspunkte in einem Modell:** Die Pose-Bilder wurden mit der Zeichenroutine der
  Präprozessoren verglichen (siehe oben), aber von keinem ControlNet oder Videomodell verarbeitet.
  Wie gut ein bestimmtes Modell den Händen und dem schematischen Gesicht folgt, ist nicht belegt.
- **Videodateien in anderen Programmen:** Die exportierten Vorschauvideos wurden mit dem Browser
  und mit ffmpeg gelesen und ausgewertet, aber nicht in Schnittprogrammen oder Videoplayern
  anderer Systeme geöffnet.
- **ComfyUI mit Modellen:** Das Custom-Node-Paket lief in einer echten ComfyUI-Installation
  (0.47.0, auf der CPU), aber ohne Modelle. Die Beispielworkflows für ControlNet und für
  Wan 2.1 VACE wurden geladen und von ComfyUI angenommen, nicht gerechnet – es standen weder
  Modelldateien noch eine Grafikkarte zur Verfügung. Wie gut ein bestimmtes ControlNet oder
  Videomodell den Referenzen folgt, ist damit nicht belegt.
- **Andere ComfyUI-Umgebungen:** Nicht geprüft sind andere Versionen als 0.47.0, die Desktop-App
  und die portable Fassung für Windows, ComfyUI auf einem anderen Rechner im Netzwerk (die Regeln
  für Herkunft, Hostnamen und Schlüssel sind nur ohne ComfyUI geprüft) sowie das Laden
  exportierter ZIP- und Ordner-Pakete mit Ladeknoten anderer Erweiterungen.
- **Claude und ChatGPT im Gespräch:** Der MCP-Server wurde mit dem Client des offiziellen SDK
  bedient und der Verbindungsaufbau mit Claude Code geprüft. Eine echte Unterhaltung, in der
  Claude oder ChatGPT die Werkzeuge aufruft, gab es nicht; Claude Desktop, Claude im Web, die
  Apps und ChatGPT standen in der Prüfumgebung nicht zur Verfügung. Die Schritte zur Einrichtung
  stammen aus der Dokumentation der Hersteller (Stand Dezember 2026). Ebenfalls nicht
  ausprobiert: der Secure MCP Tunnel von OpenAI, öffentliche HTTPS-Adressen über Tunnel oder
  Reverse-Proxy und wie gut ein bestimmtes Modell mit den Werkzeugen zurechtkommt.
- **Große Lasten:** Sehr lange Sequenzen, Auflösungen ab 4K und Szenen mit Hunderten Objekten
  wurden nicht gemessen (größter geprüfter Export: 120 Frames, 7 Bildordner, 640 × 360).
- **Bedienbarkeit:** Es gab keine Tests mit Anwenderinnen und Anwendern.
