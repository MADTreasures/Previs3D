# Previs Bridge – Custom-Node-Paket für ComfyUI

Verbindet den 3D-Editor **Previs Studio** direkt mit ComfyUI. Der Editor bleibt eine eigene
Anwendung; dieses Paket gibt ComfyUI eine Node, die die zuletzt gesendeten Referenzen als
Bild- und Maskenausgänge bereitstellt – ohne Export, Entpacken und erneutes Laden von Dateien.

- **RGB, Depth, Pose, Normalen, Objekt-IDs, Konturen, Lineart, Canny** als `IMAGE`,
  **Masken** als `MASK`
- Einzelbild oder Bildfolge in der Reihenfolge der Frames, dazu **Bildrate**, Bildzahl und Bildgröße
- je Workflow-Ausführung **ein fester Stand**: Was der Editor währenddessen sendet, gilt erst ab dem nächsten Lauf
- Verbindungsstatus und Fehlermeldungen im Klartext – im Editor und in ComfyUI

## Installation

1. Den Ordner `previs_bridge` (dieser Ordner) nach `ComfyUI/custom_nodes/` kopieren, sodass
   `ComfyUI/custom_nodes/previs_bridge/__init__.py` vorhanden ist.
2. ComfyUI neu starten. Weitere Python-Pakete sind nicht nötig – das Paket verwendet nur, was
   ComfyUI mitbringt (PyTorch, NumPy, Pillow, aiohttp).
3. Im Startprotokoll von ComfyUI erscheint:

   ```
   [Previs Bridge] Version 1.0.0 bereit. Adresse für den Editor: http://127.0.0.1:8189 · Ablage: …/ComfyUI/input/previs_bridge
   ```

Die Node steht danach unter **Previs Studio → Previs Bridge (Previs Studio)**; die Suche findet
sie auch unter „previs“, „bridge“, „depth“ oder „pose“. Die Beispielworkflows liegen in der
Vorlagenauswahl von ComfyUI unter dem Namen des Pakets.

## Verbinden

1. In Previs Studio **Projekt → An ComfyUI senden …** wählen (oder im Exportdialog das Ziel
   **ComfyUI**).
2. Unter **Adresse** die Adresse aus dem Startprotokoll eintragen. Vorgabe ist
   `http://127.0.0.1:8189` – läuft ComfyUI auf demselben Rechner, ist nichts zu ändern.
3. Der Status zeigt „Verbunden“ samt dem Stand, der im Kanal liegt. **Verbindung prüfen**
   fragt erneut ab.
4. Durchläufe und Umfang wählen und **An ComfyUI senden** klicken.
5. In ComfyUI einen Workflow mit der Node **Previs Bridge** ausführen – zum Einstieg einen der
   Beispielworkflows.

Für jede weitere Fassung der Szene genügt Schritt 4: Jedes Senden legt einen neuen Stand an,
der nächste Lauf des Workflows verwendet ihn. Mit der Option **Nach dem Senden den in ComfyUI
geöffneten Workflow ausführen** startet der Lauf von selbst (ComfyUI muss dazu in einem
Browserfenster geöffnet sein; abschaltbar in den Einstellungen von ComfyUI unter „Previs Bridge“).

## Die Node

| Eingang | Bedeutung |
| - | - |
| `kanal` | Kanal, an den der Editor sendet (Vorgabe `standard`). Mehrere Kanäle trennen mehrere Szenen oder Projekte. Groß-/Kleinschreibung, Leerzeichen und Umlaute werden auf beiden Seiten gleich behandelt („Szene Ä 1“ → `szene_ae_1`). |
| `stand` | `aktuell` verwendet den zuletzt gesendeten Stand. Eine Nummer wie `000012` hält einen bestimmten Stand fest. |
| `maske` | Name der Maskenebene für den Ausgang `mask`. Leer: die erste Ebene des Stands. |
| `kamera` | Kamera, wenn ein Stand mehrere enthält: ihr Name, ihr Ordner oder ihre laufende Nummer (`1`, `2`, …, in der Reihenfolge des Szenenbaums). Leer: die erste Kamera. |

| Ausgang | Typ | Inhalt |
| - | - | - |
| `rgb` | IMAGE | RGB-Bilder der Szene |
| `depth` | IMAGE | Tiefenbilder; 16-Bit-Dateien behalten ihre volle Auflösung |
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

Bildausgänge haben die Form `[Frames, Höhe, Breite, 3]`, die Maske `[Frames, Höhe, Breite]`,
Werte von 0 bis 1 – wie die Ladeknoten von ComfyUI. Geladen werden nur Ausgänge, die verbunden
sind. Ist ein Ausgang verbunden, dessen Durchlauf der Stand nicht enthält, nennt die
Fehlermeldung den Durchlauf, der im Editor einzuschalten ist.

**Sprache.** ComfyUI bietet keine deutsche Oberfläche an. Die Node zeigt deshalb in jeder
Sprache dieselben Namen und Texte: die Felder `kanal`, `stand`, `maske` und `kamera` – so, wie
diese Anleitung und die Fehlermeldungen sie nennen –, deutsche Hinweistexte an Feldern und
Ausgängen und eine deutsche Hilfeseite (Node auswählen, in der Seitenleiste den Reiter **Info**
öffnen). Übersetzungsdateien bringt das Paket bewusst nicht mit: ComfyUI würde mit ihnen die
deutschen Texte durch die der eingestellten Sprache ersetzen.

**Verbinden im Workflow**

- **ControlNet:** `depth`, `pose`, `canny`, `lineart` oder `normal` an den Eingang `image` von
  „Apply ControlNet“; `width`, `height` und `frame_count` an das leere Latent.
- **Videomodelle:** eine Bildfolge an den Steuereingang des Modells (zum Beispiel
  `control_video` bei „WanVaceToVideo“), `frame_count` an dessen Länge, `width` und `height` an
  die Bildgröße, `mask` an den Maskeneingang.
- **Video:** Bilder an „Create Video“, `fps` an dessen Eingang `fps`.
- **Masken:** `mask` an jeden MASK-Eingang; „Convert Mask to Image“ macht daraus ein Bild.

## Beispielworkflows

| Datei in `example_workflows/` | Inhalt | Modelle |
| - | - | - |
| `previs_bridge_vorschau.json` | Zeigt RGB, Depth und Pose an und speichert die RGB-Folge mit der Bildrate des Editors als Video. Zum Prüfen der Verbindung. | keine |
| `previs_bridge_controlnet_sd15.json` | Bild aus Text, gelenkt von Depth und Pose (zwei ControlNets), in der Bildgröße des Editors. | Stable Diffusion 1.5, ControlNet Depth und OpenPose |
| `previs_bridge_video_wan_vace.json` | Video aus Text, gelenkt von der Pose-Folge (Wan 2.1 VACE), mit Bildzahl, Größe und Bildrate des Editors. | Wan 2.1 VACE 1.3B, Text-Encoder, VAE |

Die Workflows verwenden außer der Bridge-Node nur Nodes, die ComfyUI mitbringt. Welche
Modelldateien fehlen, meldet ComfyUI beim Laden. Die Dateien entstehen aus
`comfyui/beispielworkflows.py` im Repository von Previs Studio.

## Stände und Kanäle

- **Ein Stand** ist ein vollständiger Satz: alle gewählten Durchläufe aller Frames samt
  Manifest. Der Editor überträgt in einen Zwischenordner; erst der Abschluss veröffentlicht den
  Satz in einem Zug unter der nächsten Nummer (`000001`, `000002`, …). ComfyUI sieht deshalb nie
  einen halb übertragenen Stand, und ein abgebrochener Versand hinterlässt nichts.
- **Ein Stand je Ausführung:** Beim Einreihen eines Workflows wird jede Bridge-Node auf den
  Stand festgelegt, der in diesem Augenblick aktuell ist. Was der Editor danach sendet, gilt ab
  dem nächsten Einreihen. Liegt kein neuer Stand vor, rechnet ComfyUI die Node nicht erneut.
- **Ablage:** `ComfyUI/input/previs_bridge/<kanal>/<stand>/` – mit demselben Aufbau wie ein
  Ordner-Export des Editors (`rgb/frame_000000.png`, `depth/…`, `metadata.json` …). Die Bilder
  lassen sich deshalb auch mit anderen Ladeknoten verwenden.
- **Mehrere Kameras:** Sendet der Editor mehrere Kameras in einem Lauf, enthält der Stand je
  Kamera einen Ordner mit allen Durchläufen (`<kamera>/rgb/…`, `<kamera>/depth/…`). Alle Kameras
  zeigen je Frame denselben Szenenzustand und haben dieselbe Bildgröße, Bildrate und Bildzahl.
  Eine Node gibt die Bilder einer Kamera aus (Feld `kamera`); für mehrere Kameras im selben
  Workflow je Kamera eine Node anlegen – sie verwenden denselben Stand.
- **Aufräumen:** Je Kanal bleiben die drei neuesten Stände liegen (`keep_revisions`), dazu
  jeder Stand, den ein eingereihter Workflow noch braucht.

## Verbindungsarten

| Lage | Einrichtung |
| - | - |
| Editor und ComfyUI auf demselben Rechner | Nichts einzurichten: Adresse `http://127.0.0.1:8189`. |
| Port 8189 ist belegt | In `config.json` unter `port` einen anderen eintragen; die neue Adresse steht im Startprotokoll. |
| Über den Port von ComfyUI statt eines eigenen | ComfyUI mit `--enable-cors-header` starten und im Editor die Adresse von ComfyUI eintragen (meist `http://127.0.0.1:8188`). Der eigene Port lässt sich dann mit `"enabled": false` abschalten. |
| ComfyUI auf einem anderen Rechner im Netzwerk | In `config.json` `"host": "0.0.0.0"` und einen `token` eintragen. Im Editor die Adresse `http://<Rechner>:8189` und den Schlüssel eintragen. Wird der Editor im Browser nicht unter `localhost` oder `127.0.0.1` aufgerufen, zusätzlich seine Adresse unter `allowed_origins` eintragen (zum Beispiel `http://192.168.0.20:5173`). |
| Editor über `https://` geladen | Browser erlauben von dort nur Verbindungen zu `http://127.0.0.1` und `http://localhost`, nicht zu anderen Rechnern ohne https. Die Herkunft des Editors muss unter `allowed_origins` stehen. Je nach Browser fragt dieser außerdem, ob die Seite auf das lokale Netzwerk zugreifen darf. |

Zugang erhalten ohne weitere Einrichtung nur Seiten, die von diesem Rechner geladen wurden
(`localhost`, `127.0.0.1`). Lauscht der Server auf einer Netzwerkadresse und ist kein Schlüssel
festgelegt, erzeugt das Paket beim Start einen und schreibt ihn ins Protokoll.

## Einstellungen

`config.beispiel.json` nach `config.json` kopieren und anpassen; danach ComfyUI neu starten.
Umgebungsvariablen haben Vorrang vor der Datei.

| Eintrag | Vorgabe | Umgebungsvariable | Bedeutung |
| - | - | - | - |
| `enabled` | `true` | `PREVIS_BRIDGE_ENABLED` | Eigenen Port öffnen. `false`: nur über den Port von ComfyUI. |
| `host` | `127.0.0.1` | `PREVIS_BRIDGE_HOST` | Adresse, auf der der Bridge-Server lauscht. `0.0.0.0` für das Netzwerk. |
| `port` | `8189` | `PREVIS_BRIDGE_PORT` | Port des Bridge-Servers. |
| `token` | leer | `PREVIS_BRIDGE_TOKEN` | Zugangsschlüssel. Im Editor unter „Schlüssel“ eintragen. |
| `allowed_origins` | `[]` | `PREVIS_BRIDGE_ORIGINS` | Weitere erlaubte Herkünfte des Editors, durch Komma getrennt; `*` erlaubt alle. |
| `allowed_hosts` | `[]` | `PREVIS_BRIDGE_HOSTS` | Rechnernamen, unter denen der Server angesprochen werden darf (IP-Adressen und `localhost` gelten immer). |
| `keep_revisions` | `3` | `PREVIS_BRIDGE_KEEP` | So viele Stände bleiben je Kanal liegen. |
| `max_file_mb` | `256` | – | Größte einzelne Datei. |
| `max_set_gb` | `16` | – | Größte Übertragung insgesamt. |

## Fehlermeldungen und Abhilfe

Meldungen zur Verbindung erscheinen im Editor im Exportdialog. Scheitert die Node in ComfyUI,
bricht die Ausführung ab; der Grund erscheint sofort oben rechts als Meldung **Previs Bridge**
(ComfyUI selbst nennt ihn je nach Version erst unter „View details“).

| Meldung | Ursache und Abhilfe |
| - | - |
| „Unter … antwortet kein Server.“ | ComfyUI läuft nicht, das Paket ist nicht geladen oder die Adresse stimmt nicht. Die richtige Adresse steht im Startprotokoll. |
| „… antwortet ein Server, der Browser darf die Antwort aber nicht lesen.“ | Eingetragen ist die Adresse von ComfyUI selbst (meist Port 8188) statt der des Bridge-Servers (Port 8189) – oder ComfyUI läuft ohne `--enable-cors-header`. |
| „… antwortet ein Server, aber nicht das Paket ‚Previs Bridge‘.“ | Unter der Adresse läuft etwas anderes, oder das Paket ist nicht installiert bzw. ComfyUI wurde seitdem nicht neu gestartet. |
| „Der Bridge-Server verlangt einen Zugangsschlüssel.“ / „Der Zugangsschlüssel stimmt nicht …“ | Im Editor unter „Schlüssel“ den Wert aus `config.json` (`token`) oder aus dem Startprotokoll eintragen. |
| „Der Editor läuft unter … Diese Herkunft ist … nicht freigegeben.“ | Die Adresse des Editors in `config.json` unter `allowed_origins` eintragen und ComfyUI neu starten. |
| „Der Bridge-Server wurde unter dem Namen … angesprochen, der nicht freigegeben ist.“ | Im Editor die IP-Adresse verwenden oder den Namen unter `allowed_hosts` eintragen. |
| „Editor und Custom-Node-Paket passen nicht zusammen …“ | Editor und Paket stammen aus verschiedenen Versionen; beide auf denselben Stand bringen. |
| „Die Übertragung ist unvollständig …“ | Die Verbindung riss während des Sendens ab. Erneut senden; ComfyUI verwendet bis dahin den bisherigen Stand. |
| Node: „Im Kanal … liegt noch kein Referenzstand.“ | Im Editor senden – oder im Feld `kanal` den Kanal eintragen, an den gesendet wurde. |
| Node: „Der Ausgang … ist verbunden, aber der Stand … enthält den Durchlauf … nicht.“ | Im Exportdialog des Editors diesen Durchlauf einschalten und erneut senden. |
| Startprotokoll: „Der Port 8189 … lässt sich nicht öffnen“ | Ein anderes Programm oder eine zweite ComfyUI-Instanz belegt den Port; in `config.json` einen anderen eintragen. |

## Protokoll

Der Editor spricht mit dem Bridge-Server über HTTP; dieselben Adressen gelten unter dem eigenen
Port und – mit oder ohne vorangestelltes `/api` – unter dem Port von ComfyUI.

| Aufruf | Zweck |
| - | - |
| `GET /previs_bridge/v1/status` | Version, Kanäle, neuester Stand je Kanal |
| `POST /previs_bridge/v1/sets` mit `{"channel": "…"}` | Übertragung beginnen; liefert ihre Kennung |
| `POST /previs_bridge/v1/sets/<id>/files/<pfad>` | eine Datei der Übertragung (Rohdaten) |
| `POST /previs_bridge/v1/sets/<id>/commit` mit `{"manifest": {…}, "run": false}` | als neuen Stand veröffentlichen |
| `DELETE /previs_bridge/v1/sets/<id>` | Übertragung verwerfen |

Mit Zugangsschlüssel trägt jede Anfrage die Kopfzeile `Authorization: Bearer <Schlüssel>`.
Fehler kommen als `{"ok": false, "error": {"code": "…", "message": "…"}}`. Das Manifest nennt
Projekt, Bildrate, Bildgröße, die Frames in ihrer Reihenfolge und je Kamera die Ordner der
Durchläufe; der Server prüft damit, dass kein Bild fehlt.

An die Oberfläche von ComfyUI gehen zwei Ereignisse: `previs_bridge.stand` (neuer Stand
veröffentlicht) und `previs_bridge.geladen` (eine Node hat einen Stand geladen).

## Prüfen

Im Repository von Previs Studio:

```
python -m unittest discover -s comfyui/tests          # Paket: Ablage, Protokoll, Node, Beispielworkflows
node comfyui/tests/test_weboberflaeche.mjs            # Erweiterung der ComfyUI-Oberfläche
npm run test:erweiterungen                            # Editor → Bridge-Server → Node, im Browser
PREVIS_COMFYUI=/pfad/zu/ComfyUI npm run test:comfyui  # dasselbe in einer echten ComfyUI-Installation
```

Die ersten drei brauchen kein ComfyUI: `comfyui/tests/mini_comfy.py` lädt das Paket so, wie
ComfyUI es lädt, und stellt die verwendeten Schnittstellen nach (Routen, Meldungen, Warteschlange,
verborgene Eingänge, Zwischenspeicher). Benötigt wird ein Python mit NumPy und Pillow, für die
Wege über den ComfyUI-Port zusätzlich aiohttp; mit PyTorch liefert die Node echte Tensoren.

`npm run test:comfyui` startet die angegebene ComfyUI-Installation mit einem eigenen, leeren
Arbeitsordner (`--base-directory`) auf freien Ports, kopiert das Paket in dessen `custom_nodes`
und prüft den ganzen Weg: Start und Anmeldung, Senden aus dem Editor, die Ausgänge der Node in
echten Ausführungen Bildpunkt für Bildpunkt, den festen Stand je Ausführung, mehrere Kameras,
Fehlermeldungen, die Erweiterung und die drei Beispielworkflows in der Oberfläche von ComfyUI
sowie die Verbindung über den Port von ComfyUI mit Zugangsschlüssel. Die Installation selbst
bleibt unverändert; Modelle und eine Grafikkarte sind nicht nötig (`--cpu`). Einzelheiten zu den
Umgebungsvariablen stehen im Kopf von `tests/e2e/comfyui.cjs`.

**Stand der Prüfung:** Das Paket lief in ComfyUI 0.47.0 (Oberfläche 1.61.13, Python 3.13,
PyTorch 2.15 auf der CPU) – alle Prüfungen von `npm run test:comfyui` bestanden. Nicht ausgeführt
sind die beiden Beispielworkflows mit Modellen (ControlNet, Wan 2.1 VACE): ComfyUI lädt sie und
nimmt alle Nodes, Verbindungen und Einstellungen an, gerechnet wurden sie mangels Modelldateien
und Grafikkarte nicht. Andere ComfyUI-Versionen sind nicht geprüft; welche Schnittstellen das
Paket voraussetzt und welche es nur nutzt, wenn sie vorhanden sind, steht in `docs/COMFYUI.md`.
