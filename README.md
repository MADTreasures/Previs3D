# Previs Studio

Previs Studio ist ein 3D-Previsualisierungswerkzeug für den Browser. Man baut damit Szenen aus
posierbaren Figuren, einfachen Formen, Requisiten und eigenen 3D-Modellen, legt Licht und
Ausgabekamera fest, animiert bei Bedarf mit Keyframes und exportiert daraus Referenzbilder und
synchrone Bildfolgen – **RGB, Depth, Pose, Masken, Normalen, Objekt-IDs, Konturen, Lineart und
Canny-Kanten** – für die spätere KI-Videogenerierung in **ComfyUI**. Die Referenzen lassen sich
als Dateien exportieren oder mit dem mitgelieferten Custom-Node-Paket **Previs Bridge** direkt an
ComfyUI senden.

Die Anwendung läuft vollständig lokal: kein Konto, kein Server, kein kostenpflichtiger Dienst.
Auf Wunsch lässt sie sich über den mitgelieferten **MCP-Server** von **Claude** und **ChatGPT**
lesen und steuern. Oberfläche und Anleitung sind auf Deutsch.

![Editor mit Beispielszene](docs/bilder/editor.jpg)

## Schnellstart

Voraussetzungen: **Node.js 22.12 oder neuer** (mit npm) und ein aktueller Browser mit WebGL 2.
Empfohlen sind Chrome oder Edge: Mit Chromium wurde getestet, und nur diese Browser können Exporte
direkt auf den Datenträger schreiben. Firefox und Safari erhalten Exporte als Download; sie
wurden bisher nicht getestet.

```bash
npm install        # Abhängigkeiten einmalig installieren
npm run dev        # Entwicklungsserver starten → http://localhost:5173
```

Beim ersten Start öffnet sich eine fertig ausgeleuchtete **Beispielszene** (drei Figuren, kleine
Kulisse, 5 Sekunden Animation mit Kamerafahrt). Über **Exportieren** oben rechts lassen sich daraus
sofort Referenzbilder erzeugen:

![RGB, Depth, Pose, Maske, Normalen und Objekt-IDs eines Frames](docs/bilder/durchlaeufe.jpg)

![Konturen, Lineart und Canny-Kanten desselben Frames](docs/bilder/linienbilder.jpg)

Für eine gebaute Fassung ohne Entwicklungsserver:

```bash
npm run build      # Typprüfung und Build nach dist/
npm run preview    # gebaute Fassung lokal ausliefern → http://localhost:4173
```

Der Ordner `dist/` lässt sich von jedem einfachen Webserver ausliefern (relative Pfade, auch aus
einem Unterordner). Direktes Öffnen der `index.html` per Doppelklick funktioniert nicht, weil
Browser dabei keine Module laden.

## Direkte Verbindung zu ComfyUI

Der Editor bleibt eine eigene Anwendung; das Custom-Node-Paket **Previs Bridge** in
[`comfyui/previs_bridge/`](comfyui/previs_bridge/) verbindet ihn mit ComfyUI:

1. Den Ordner `comfyui/previs_bridge` nach `ComfyUI/custom_nodes/` kopieren und ComfyUI neu
   starten. Im Startprotokoll steht die Adresse für den Editor (Vorgabe `http://127.0.0.1:8189`).
2. In Previs Studio **Projekt → An ComfyUI senden …** wählen, Durchläufe und Umfang festlegen und
   senden. Der Dialog zeigt den Verbindungsstatus und im Fehlerfall, was zu tun ist.
3. In ComfyUI liefert die Node **Previs Bridge** die Referenzen als Ausgänge: RGB, Depth, Pose,
   Normalen, Objekt-IDs, Konturen, Lineart und Canny als `IMAGE`, Masken als `MASK`, dazu
   Bildrate, Bildzahl und Bildgröße. Jede Workflow-Ausführung verwendet genau einen Stand.

Installation, Verbindungsarten (anderer Rechner, Zugangsschlüssel), Fehlermeldungen und drei
Beispielworkflows beschreibt [`comfyui/previs_bridge/LIESMICH.md`](comfyui/previs_bridge/LIESMICH.md).
Geprüft ist das Paket in einer echten ComfyUI-Installation (ComfyUI 0.47.0, ohne Modelle) und mit
einem nachgestellten ComfyUI – siehe [docs/COMFYUI.md](docs/COMFYUI.md#stand-der-prüfung).

![Beispielworkflow „Vorschau“ in ComfyUI mit den Referenzen einer gesendeten Szene](docs/bilder/comfyui-vorschau.jpg)

## Steuerung durch Claude und ChatGPT (MCP)

Der MCP-Server in [`mcp/`](mcp/) verbindet Claude und ChatGPT mit dem geöffneten Editor. Die KI
arbeitet mit denselben Funktionen wie die Oberfläche: Szenen, Objekte, Posen, Kameras, Animation
und Exporte lesen und ändern, dazu Vorschaubilder aus dem Editor ansehen. Jede Änderung erscheint
sofort im Editor und steht als eigener Schritt im Verlauf.

1. Editor öffnen (`npm run dev`) und **Projekt → KI-Anbindung (MCP) …** einschalten.
2. Den Server im KI-Programm eintragen. Claude Desktop startet ihn selbst – Eintrag in
   `claude_desktop_config.json`:

   ```json
   { "mcpServers": { "previs-studio": { "command": "node", "args": ["/absoluter/pfad/zu/Previs3D/mcp/previs-mcp.mjs"] } } }
   ```

   Claude Code: `claude mcp add --transport stdio previs-studio -- node /absoluter/pfad/zu/Previs3D/mcp/previs-mcp.mjs`.
   Für ChatGPT und für Claude-Connectoren läuft er als Adresse (`npm run mcp:http` →
   `http://127.0.0.1:8191/mcp`) hinter dem Secure MCP Tunnel von OpenAI oder einer eigenen
   HTTPS-Adresse mit Zugangsschlüssel.
3. Im Chat arbeiten: „Stelle eine Figur auf einen Stuhl, richte die Kamera darauf und zeig mir ein
   Vorschaubild.“

Verwendet wird das offizielle TypeScript-SDK der zweiten Generation (`@modelcontextprotocol/server`
2.4, Protokollstand 2026-07-28, dazu die früheren Stände für ältere Clients). Einrichtung in beiden
Programmen, Werkzeuge, Sicherheit und Fehlersuche beschreibt [docs/MCP.md](docs/MCP.md). Geprüft
ist die Anbindung mit dem MCP-Client des offiziellen SDK gegen den echten Editor, dazu der
Verbindungsaufbau mit Claude Code. Eine echte Unterhaltung mit Claude oder ChatGPT gehörte nicht
zur Prüfung – siehe [docs/MCP.md](docs/MCP.md#9-grenzen).

## Dokumentation

| Datei | Inhalt |
| --- | --- |
| [docs/BEDIENUNG.md](docs/BEDIENUNG.md) | Kurzanleitung: vom leeren Projekt bis zum Export, alle Tastenkürzel |
| [docs/EXPORTFORMATE.md](docs/EXPORTFORMATE.md) | Aufbau des Exportpakets, Kodierung von Depth, Pose, Masken usw., `metadata.json` |
| [docs/COMFYUI.md](docs/COMFYUI.md) | Verwendung in ComfyUI: direkte Verbindung und Dateien, passende Einstellungen, Grenzen |
| [comfyui/previs_bridge/LIESMICH.md](comfyui/previs_bridge/LIESMICH.md) | Custom-Node-Paket „Previs Bridge“: Installation, Verbindung, Node, Beispielworkflows, Fehlermeldungen |
| [docs/MCP.md](docs/MCP.md) | KI-Anbindung: MCP-Server in Claude und ChatGPT einrichten, Werkzeuge, Ordner, Sicherheit, Fehlersuche |
| [docs/FUNKTIONSSTAND.md](docs/FUNKTIONSSTAND.md) | Was umgesetzt ist, was aussteht, bekannte Grenzen, durchgeführte Prüfungen |
| [docs/LIZENZEN.md](docs/LIZENZEN.md) | Herkunft und Lizenzen der Beispielmodelle und Bibliotheken |

In der Anwendung selbst zeigen **Hilfe** (F1) die Tastenkürzel und die **Funktionsübersicht**
(Listen-Symbol oben rechts), was verfügbar und was ausstehend ist.

## Befehle

| Befehl | Zweck |
| --- | --- |
| `npm run dev` | Entwicklungsserver mit automatischem Neuladen |
| `npm run build` | Typprüfung und Produktions-Build nach `dist/` |
| `npm run preview` | gebaute Fassung lokal ausliefern |
| `npm run typecheck` | nur die Typprüfung (`tsc --noEmit`) |
| `npm run mcp` | MCP-Server über stdio starten (so starten ihn Claude Desktop und Claude Code selbst) |
| `npm run mcp:http` | MCP-Server als HTTP-Adresse starten → `http://127.0.0.1:8191/mcp`; Optionen nach `--`, siehe [docs/MCP.md](docs/MCP.md#8-startoptionen-des-servers) |
| `npm test` | Modultests (Vitest): Projektformat, Animation, Posen, Hände und Gesicht, Export, Linienbilder und Canny, PNG, Asset-Analyse, ComfyUI-Anbindung, MCP-Server und seine Werkzeuge |
| `npm run test:abnahme` | Abnahmeprüfung der zehn Kriterien in einem echten Browser (siehe unten) |
| `npm run test:import` | Importprüfung im Browser: komprimierte glTF-Dateien, Lichter und Kameras in Modelldateien |
| `npm run test:rundgang` | Rundgang im Browser durch die übrigen Editor-Funktionen (Gruppen, Posen, Kameras, Keyframes, eigene Modelle …) |
| `npm run test:erweiterungen` | Prüfung der Erweiterungen ab Version 0.2 im Browser (importierte Skelette posieren, Gelenkzuordnung, Kurveneditor, Clips überblenden, Vorschauvideo, FBX- und OBJ-Import, Konturen, Lineart und Canny, direkte Übertragung an ComfyUI, mehrere Kameras, Finger und Gesicht, KI-Anbindung über MCP) |
| `npm run test:bridge` | Custom-Node-Paket „Previs Bridge“ ohne ComfyUI prüfen: Python-Tests des Pakets und Test der Erweiterung der ComfyUI-Oberfläche (braucht Python mit NumPy und Pillow) |
| `npm run test:comfyui` | Custom-Node-Paket in einer echten ComfyUI-Installation prüfen: Editor im Browser, laufendes ComfyUI und dessen Oberfläche (braucht `PREVIS_COMFYUI=/pfad/zu/ComfyUI`, siehe unten) |
| `npm run assets:beispiele` | Beispielmodelle in `beispiel-assets/` neu erzeugen (GLB und glTF; die FBX- und OBJ-Fassungen entstehen daraus mit Blender, siehe `scripts/make-fbx-obj-beispiele.py`) |

### Prüfungen im Browser

`npm run test:abnahme` startet einen eigenen Entwicklungsserver, bedient die Anwendung in einem
Chromium ohne Fenster über Maus, Tastatur, Dateidialoge und Downloads und wertet die erzeugten
Dateien aus. Bericht und Belegdateien landen in `test-results/abnahme/` (`bericht.md`, das
exportierte ZIP, das gespeicherte Projekt, Bildschirmfotos). Der Lauf dauert einige Minuten.

`npm run test:import` importiert auf dieselbe Weise die Beispielmodelle, ihre komprimierten
Varianten (Draco, Meshopt, KTX2) und eine Datei mit eingebetteten Lichtern und einer Kamera und
vergleicht jedes Ergebnis mit dem Original.

`npm run test:rundgang` geht die Funktionen durch, die über die zehn Abnahmekriterien
hinausgehen: Umbenennen, Gruppen, Szenenbaum, Einrasten, Sperren, alle Grundposen, Posen spiegeln
und übertragen, Gelenkgrenzen, Becken- und Fuß-IK, mehrere und orthografische Kameras, gemerkte
Ansichten, Seitenverhältnisse, Ausgabevorschau, Ton-Modus, Schatten, Keyframes für Objekte, Posen,
Kamera und Licht, Übergänge, Heften an Gelenke, Modelle per Drag-and-drop mit Fehlermeldungen,
Asset-Übersicht, Importkorrektur, die Exportziele „ZIP-Datei“ und „Ordner“ sowie die lokale
Sicherung nach dem Neuladen der Seite.

`npm run test:erweiterungen` prüft die Erweiterungen ab Version 0.2: Knochen importierter Modelle
im Viewport anklicken und drehen (lokale und globale Achsen), Pose über einem laufenden Clip,
Keyframes der Knochenpose, Gelenkzuordnung von Hand samt Wirkung auf den Pose-Export; im
Kurveneditor Keyframes in Zeit und Wert ziehen und Übergänge formen (Editor und Export werten
gleich aus); mehrere Clips mit Gewicht und Blenden mischen, bytegleiche Bilder nach Sprüngen auf
der Timeline; Vorschauvideo als MP4 und WebM (Aufbau, Bildzahl und Zeitstempel der Dateien, echter
Download über den Dialog). Ist `ffmpeg` installiert, werden die Videos zusätzlich unabhängig
dekodiert und Bild für Bild mit den PNG-Dateien verglichen. Der Abschnitt zu FBX und OBJ
importiert die Beispielmodelle in beiden Formaten und vergleicht sie mit den glTF-Fassungen
(Skelett, Clips, Gelenklagen je Frame gegen die Auswertung in Blender, Silhouette, Farben,
Pose-Export), dazu Dateien mit fehlenden, fremd benannten oder beschädigten Texturen, eine
FBX-Textdatei, von Hand geschriebene OBJ-Dateien und Fehlerfälle. Der Abschnitt zu Konturen,
Lineart und Canny wertet die Linienbilder gegen Objekt-IDs und Masken derselben Frames aus (Linien
nur an Objekträndern, lückenlos, unabhängig von Licht und Farbe, Linienstärke, Umkehren) und
vergleicht die Canny-Bilder Bildpunkt für Bildpunkt mit `cv2.Canny`, sofern ein Python mit OpenCV
vorhanden ist. Der Abschnitt zur direkten Übertragung an ComfyUI startet das Custom-Node-Paket in
einem nachgestellten ComfyUI (`comfyui/tests/mini_comfy.py`), sendet aus dem Exportdialog und
vergleicht die Ausgänge der Node mit den gesendeten Bildern; dazu Verbindungsstatus,
Fehlermeldungen, Zugangsschlüssel, Abbruch und der feste Stand je Workflow-Ausführung. Er braucht
ein Python mit NumPy, Pillow und aiohttp (mit PyTorch liefert die Node echte Tensoren); ohne ein
solches prüft er nur Dialog und Fehlermeldungen und vermerkt, dass die Übertragung entfällt. Der
Abschnitt zu mehreren Kameras exportiert drei Kameras in einem Lauf (eine davon mit Kamerafahrt)
und vergleicht jeden Kameraordner Datei für Datei mit dem Export dieser einen Kamera, prüft die
Lage eines bewegten Objekts je Frame und Kamera, die Übersicht des Pakets, Ordnernamen, das
Anpassen des Tiefenbereichs über alle Kameras, die Auswahl im Dialog samt Vorschau und die
Übertragung an ComfyUI mit Auswahl der Kamera in der Node. Der Abschnitt zu Fingern und Gesicht
bedient die Abschnitte „Hände“ und „Gesicht“ (Vorlagen, Regler, Übertragen, Spiegeln,
Rückgängig), vergleicht die Hand- und Gesichtspunkte des Pose-Exports mit den Fingergelenken und
der Maske der Figur, prüft Farben und Zeichenreihenfolge in Nahaufnahmen, die Schalter für
Hände, Gesicht und Pupillen, die Verdeckungsregeln, das Überblenden zwischen Pose-Keyframes, die
Anzeige im Viewport sowie ein importiertes Modell mit Fingerknochen samt Zuordnungsdialog. Der
Abschnitt zur KI-Anbindung startet den MCP-Server des Projekts, verbindet den Editor über den
Dialog und steuert ihn mit dem MCP-Client des offiziellen SDK – im aktuellen und im früheren
Protokollstand, über HTTP und über einen als stdio-Prozess gestarteten Server: Szene aufbauen,
posieren, Kamera setzen und aus der Editoransicht übernehmen, animieren, Vorschaubilder (Bildpunkt
für Bildpunkt gegen den Export), Export in einen Ordner mit Fortschritt und Abbruch, mit mehreren
Kameras und Vorschauvideo und an ComfyUI (gegen das nachgestellte ComfyUI, wie oben), Speichern
und Öffnen, gemeinsamer Verlauf von Benutzer und KI, „Nur lesen“, das Protokoll im Dialog, ein
zweites Editorfenster sowie der Neustart des Servers und das Neuladen der Seite. Mit
`PREVIS_NUR=<Teil des Abschnittstitels>` läuft nur ein Abschnitt.

`npm run test:comfyui` prüft die direkte Verbindung in einer **echten ComfyUI-Installation**. Der
Ordner der Installation (der mit `main.py`) wird mit `PREVIS_COMFYUI` angegeben; das Python dazu
findet die Prüfung in `venv` oder `.venv` dieses Ordners oder über `PREVIS_COMFYUI_PYTHON`. Sie
startet ComfyUI mit einem eigenen, leeren Arbeitsordner (`--base-directory`) auf freien Ports,
kopiert das Paket in dessen `custom_nodes` und räumt am Ende wieder auf – die Installation selbst
bleibt unverändert, Modelle und eine Grafikkarte sind nicht nötig (Vorgabe `--cpu`). Geprüft
werden Start und Anmeldung des Pakets, das Senden aus dem Editor, alle Ausgänge der Node in echten
Ausführungen Bildpunkt für Bildpunkt gegen die gesendeten Bilder, der feste Stand je Ausführung,
mehrere Kameras, die Fehlermeldungen, in der Oberfläche von ComfyUI die Erweiterung, der Start des
geöffneten Workflows auf Wunsch des Editors und die drei Beispielworkflows (Laden, Anordnung;
die beiden mit Modellen werden nicht gerechnet) sowie die Verbindung über den Port von ComfyUI
mit Zugangsschlüssel. Der Lauf dauert auf der CPU etwa drei Minuten.

```bash
PREVIS_COMFYUI=/pfad/zu/ComfyUI npm run test:comfyui
```

Für alle fünf wird [Playwright](https://playwright.dev) mit einem Chromium gebraucht. Es gehört
bewusst nicht zu den Abhängigkeiten des Projekts, weil es nur für diese Prüfungen nötig ist:

```bash
npm install --no-save playwright
npx playwright install chromium
npm run test:abnahme
npm run test:import
npm run test:rundgang
npm run test:erweiterungen
```

| Umgebungsvariable | Wirkung |
| --- | --- |
| `PREVIS_URL=http://…` | bereits laufende Anwendung prüfen, statt einen Server zu starten |
| `PREVIS_SICHTBAR=1` | Browserfenster anzeigen |
| `PREVIS_GPU=1` | echte Grafikkarte statt Software-Rendering verwenden |
| `PREVIS_BIS=k3` | nur Abnahmeprüfung: nach dem genannten Schritt aufhören (z. B. `k1`, `k5`, `k7`) |
| `PREVIS_NUR=Draco` | Importprüfung, Rundgang, Erweiterungen und `test:comfyui`: auf Fälle bzw. Abschnitte beschränken, deren Name den Text enthält |
| `PREVIS_PYTHON=/pfad/zu/python` | Erweiterungen: Python mit OpenCV (`cv2`) und NumPy für den Gegenversuch zu den Canny-Kanten; ohne Angabe wird `python3` versucht |
| `PREVIS_BRIDGE_PYTHON=/pfad/zu/python` | Erweiterungen und `test:bridge`: Python für das Custom-Node-Paket (NumPy, Pillow, aiohttp, wahlweise PyTorch); ohne Angabe wird `python3` versucht |
| `PREVIS_BILDER=/pfad/zu/ordner` | Erweiterungen: einzelne Pose-Bilder der Hand- und Gesichtsprüfung und die Vorschaubilder der KI-Anbindung zur Ansicht in diesem (vorhandenen) Ordner ablegen; `test:comfyui`: Bildschirmfotos der ComfyUI-Oberfläche im Unterordner `comfyui` |
| `PREVIS_COMFYUI=/pfad/zu/ComfyUI` | `test:comfyui`: Ordner der ComfyUI-Installation (enthält `main.py`); ohne die Angabe endet die Prüfung mit einem Hinweis |
| `PREVIS_COMFYUI_PYTHON=/pfad/zu/python` | `test:comfyui`: Python mit den Paketen von ComfyUI; ohne Angabe `venv` bzw. `.venv` im Ordner der Installation, sonst `python3` |
| `PREVIS_COMFYUI_ARGS="--cpu"` | `test:comfyui`: Startoptionen für ComfyUI (Vorgabe `--cpu`) |

## Aufbau des Quellcodes

```
src/
  core/        Datenmodell und reine Logik ohne Browser- oder 3D-Abhängigkeit
               (Szenendokument, Posen und IK, Keyframes, Zeitachse, Projektformat)
  engine/      3D-Darstellung mit Three.js: Figuren, Formen, Requisiten, Modelle,
               Beleuchtung, Render-Pipeline, Daten-Durchläufe für den Export
  export/      Exportplanung, Durchläufe, Pose-Ermittlung, Linienbilder und Canny, PNG-Kodierung,
               Metadaten, Ausgabeziele
  bridge/      Verbindung zum Custom-Node-Paket in ComfyUI: Einstellungen, Client, Manifest,
               Übertragungsziel
  mcp/         KI-Anbindung im Editor: Verbindung zum MCP-Server, Werkzeuge auf Grundlage der
               Funktionen der Oberfläche, Vorschaubilder
  storage/     lokaler Browser-Speicher (IndexedDB) für Modelldateien und Sicherung
  state/       Anwendungszustand (Zustand-Store), Projekt- und Exportabläufe
  ui/          Oberfläche in React: Leisten, Viewport, Timeline, Dialoge
  examples/    Beispielszene und Startprojekt
tests/         Modultests (*.test.ts) und die Prüfungen im Browser (e2e/)
scripts/       Erzeugung der Beispielmodelle, Start der Paketprüfung
mcp/           MCP-Server für Claude und ChatGPT (Node): Werkzeugkatalog, stdio und HTTP,
               Vermittlung zum Editor, Ordner für Exporte und Projekte
comfyui/       Custom-Node-Paket „Previs Bridge“ für ComfyUI (previs_bridge/), seine Tests und
               das Skript, das die Beispielworkflows erzeugt
beispiel-assets/  eigene Beispielmodelle zum Ausprobieren des Imports (GLB, glTF, FBX, OBJ)
docs/          Anleitung und Formatbeschreibungen
```

Grundsätze: Das Projekt ist ein reines, serialisierbares Dokument (`core`); die 3D-Szene wird
daraus abgeleitet (`engine`). Der Export wertet das Dokument für jeden Frame am exakten Zeitpunkt
aus und rendert alle Durchläufe aus genau diesem einen Zustand. Einheiten sind Meter, Y zeigt nach
oben, Figuren blicken in Richtung +Z.

## Technik

TypeScript · React · Three.js · Vite · Zustand/Immer (Zustand und Verlauf) · fflate (ZIP) ·
Mediabunny (Vorschauvideo als MP4/WebM über die Video-Encoder des Browsers).
Die Anwendung im Browser hat keine weiteren Laufzeit-Abhängigkeiten. Der MCP-Server ist ein
eigenes Node-Programm und verwendet das offizielle MCP-SDK (`@modelcontextprotocol/server`,
`@modelcontextprotocol/node`) und `ws`. Netzwerkzugriffe des Editors gibt es zur Laufzeit nur zur
eingetragenen ComfyUI-Adresse, solange im Exportdialog das Ziel „ComfyUI“ gewählt ist, und zum
MCP-Server auf dem eigenen Rechner, solange die KI-Anbindung eingeschaltet ist. Das
Custom-Node-Paket ist reines Python und verwendet nur, was ComfyUI mitbringt. Die Lader für glTF,
FBX und OBJ sowie die Decoder für komprimierte glTF-Dateien (Draco, Basis/KTX2) stammen
unverändert aus dem installierten three-Paket.

## Stand

Umgesetzt sind der statische Editor (Etappe 1) sowie Animation und Sequenzexport (Etappe 2).
Seit Version 0.2 lassen sich importierte Skelette posieren und Gelenke von Hand zuordnen; die
Timeline hat einen Kurveneditor mit frei formbaren Übergängen, mehrere Animationsclips eines
Modells lassen sich überblenden, der Export schreibt auf Wunsch ein Vorschauvideo (MP4 oder
WebM), neben GLB und glTF werden FBX und OBJ importiert, der Export liefert zusätzlich
Konturen, Lineart und Canny-Kanten, das Custom-Node-Paket „Previs Bridge“ überträgt die
Referenzen direkt an ComfyUI, ein Exportlauf kann mehrere Kameras ausgeben – je Kamera ein
Ordner mit allen Durchläufen –, und die Gliederpuppe hat bewegliche Finger und einen
einstellbaren Gesichtsausdruck, die der Pose-Export als Hand- und Gesichtspunkte ausgibt.
Über den MCP-Server können Claude und ChatGPT den Editor lesen und steuern.
Was noch aussteht und welche Grenzen bekannt sind, steht in
[docs/FUNKTIONSSTAND.md](docs/FUNKTIONSSTAND.md).
