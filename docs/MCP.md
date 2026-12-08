# KI-Anbindung: Previs Studio mit Claude und ChatGPT steuern (MCP)

Über den mitgelieferten **MCP-Server** können Claude und ChatGPT den geöffneten Editor lesen und
bedienen: Szenen aufbauen, Figuren posieren, Kameras setzen, animieren, Vorschaubilder ansehen und
Referenzen exportieren. Die KI verwendet dabei dieselben Funktionen wie die Oberfläche – jede
Änderung erscheint sofort im Editor und steht als eigener Schritt „KI: …“ im Verlauf (Strg+Z nimmt
sie zurück).

```
Claude / ChatGPT  ⇄  MCP-Server (Node, mcp/previs-mcp.mjs)  ⇄  Editor im Browser
     MCP über stdio oder HTTP            WebSocket auf diesem Rechner (127.0.0.1:8190)
```

Der Editor bleibt eine eigenständige Anwendung im Browser. Der MCP-Server ist ein kleiner
Vermittler auf demselben Rechner: Er nimmt die Aufträge der KI entgegen und reicht sie an das
Editorfenster weiter. Ohne geöffneten Editor gibt es nichts zu steuern.

**Welche MCP-Version?** Ein Protokoll namens „MCP 2“ gibt es nicht; gemeint ist die zweite
Generation des offiziellen TypeScript-SDK. Der Server verwendet `@modelcontextprotocol/server`
2.4 und `@modelcontextprotocol/node` 2.1. Dieses SDK spricht den Protokollstand **2026-07-28**
und bedient aus demselben Server auch Clients der früheren Stände (2024-11-05 bis 2025-11-25).
Damit funktioniert die Anbindung mit Claude und mit ChatGPT, gleich welchen der beiden Stände ein
Programm gerade verwendet.

## 1. Kurzfassung

1. Einmalig `npm install` im Projektordner (Node.js 22.12 oder neuer).
2. Editor starten und öffnen: `npm run dev` → <http://localhost:5173>.
3. Im Editor **Projekt → KI-Anbindung (MCP) …** öffnen (oder das Roboter-Symbol oben rechts) und
   **Verbindung zum MCP-Server halten** einschalten.
4. Den Server in Claude oder ChatGPT eintragen – [Abschnitt 2](#2-claude-einrichten) bzw.
   [Abschnitt 3](#3-chatgpt-einrichten).
5. Ausprobieren: „Lies die Szene in Previs Studio und beschreibe sie.“ – „Stelle eine Figur auf
   einen Stuhl in die Mitte, richte die Kamera darauf und zeig mir ein Vorschaubild.“

Sobald beide Seiten stehen, zeigt der Dialog im Editor **Verbunden** und führt Protokoll über die
Aufträge. Die Reihenfolge ist gleichgültig: Der Editor versucht es von selbst weiter, bis der
Server läuft.

## 2. Claude einrichten

### Claude Desktop (empfohlen: der Server bleibt auf dem eigenen Rechner)

Claude Desktop startet den Server selbst; er braucht keine Adresse im Netz. In Claude Desktop über das Menü **Claude → Settings …**
den Bereich **Developer** öffnen und **Edit Config** wählen. Das öffnet
`claude_desktop_config.json`:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- Linux: `~/.config/Claude/claude_desktop_config.json`

Dort den Server eintragen – mit dem **absoluten** Pfad zum Projektordner:

```json
{
  "mcpServers": {
    "previs-studio": {
      "command": "node",
      "args": ["/absoluter/pfad/zu/Previs3D/mcp/previs-mcp.mjs"]
    }
  }
}
```

Unter Windows die Schrägstriche verdoppeln, etwa
`"C:\\Projekte\\Previs3D\\mcp\\previs-mcp.mjs"`. Danach Claude Desktop vollständig beenden und neu
starten. Findet Claude `node` nicht, statt `"node"` den vollen Pfad des Programms eintragen
(`which node` bzw. `where node`).

### Claude Code

```bash
claude mcp add --transport stdio previs-studio -- node /absoluter/pfad/zu/Previs3D/mcp/previs-mcp.mjs
```

`claude mcp get previs-studio` zeigt, ob die Verbindung steht. Läuft der Server bereits als
HTTP-Adresse (`npm run mcp:http`), geht auch
`claude mcp add --transport http previs-studio http://127.0.0.1:8191/mcp` – bei einem Server mit
Zugangsschlüssel ergänzt um `--header "Authorization: Bearer <Schlüssel>"`.

### Claude im Web und in den Apps (eigener Connector)

Eigene Connectoren ruft Claude **aus der Cloud von Anthropic** auf, nicht vom eigenen Rechner. Der
Server braucht dafür eine öffentlich erreichbare **HTTPS-Adresse auf Port 443**, zum Beispiel über
einen HTTPS-Tunnel oder einen Reverse-Proxy, der auf `http://127.0.0.1:8191` weiterleitet.

```bash
node mcp/previs-mcp.mjs --new-key                    # einmalig: zufälligen Zugangsschlüssel erzeugen
node mcp/previs-mcp.mjs --http --key <Schlüssel>     # Server mit Schlüssel starten
```

In Claude: **Customize → Connectors → + Add → Add custom connector**, als Adresse
`https://<Ihre-Adresse>/mcp` eintragen, bei **Sign-in method** „API key“ wählen, den Schlüssel
einfügen und als „Authorization: Bearer“ senden lassen. In einer Unterhaltung wird der Connector
über **+ → Connectors** eingeschaltet. In Team- und Enterprise-Organisationen legt ein Owner den
Connector in den Organisationseinstellungen an.

## 3. ChatGPT einrichten

ChatGPT bindet eigene MCP-Server im Web unter **ChatGPT Plugins** ein: Plus-Schaltfläche →
**Add custom MCP server**, Namen und Beschreibung eintragen, Verbindung wählen, Hinweis bestätigen,
**Create as a plugin**. Danach das Plugin installieren und in einer Unterhaltung mit `@` auswählen.
Ob das Hinzufügen eigener Server erlaubt ist, hängt vom Konto bzw. von den Einstellungen des
Workspace ab. Für die Verbindung gibt es zwei Wege:

### Secure MCP Tunnel (der Server bleibt privat)

Der Tunnel von OpenAI braucht keine öffentliche Adresse: Das Programm `tunnel-client` läuft auf dem
eigenen Rechner, hält eine ausgehende Verbindung zu OpenAI und startet den MCP-Server selbst.
Tunnel und Schlüssel werden in den Tunnel-Einstellungen der OpenAI-Plattform angelegt; dort gibt
es auch `tunnel-client`.

```bash
export CONTROL_PLANE_API_KEY="sk-..."
tunnel-client init --sample sample_mcp_stdio_local --profile previs \
  --tunnel-id tunnel_… \
  --mcp-command "node /absoluter/pfad/zu/Previs3D/mcp/previs-mcp.mjs"
tunnel-client doctor --profile previs --explain
tunnel-client run --profile previs
```

Beim Anlegen des Servers in ChatGPT unter **Connection** „Tunnel“ wählen und den Tunnel angeben.
Statt `--mcp-command` geht auch `--mcp-server-url http://127.0.0.1:8191/mcp`, wenn der Server mit
`npm run mcp:http` läuft. `tunnel-client run` muss laufen, solange ChatGPT den Editor steuern soll.

### Öffentliche HTTPS-Adresse

Wie beim Claude-Connector: Server mit Schlüssel starten (`--http --key <Schlüssel>`) und über
einen HTTPS-Tunnel oder Reverse-Proxy erreichbar machen. ChatGPT kennt für eigene Server nur
„OAuth“ oder „No authentication“ – deshalb den Schlüssel an die Adresse anhängen und „No
authentication“ wählen:

```
https://<Ihre-Adresse>/mcp/<Schlüssel>
```

Die Adresse ist damit selbst das Geheimnis und gehört nicht in Bildschirmfotos oder Chats.

## 4. Der Dialog im Editor

**Projekt → KI-Anbindung (MCP) …** oder das Roboter-Symbol in der Kopfleiste (der Punkt daran
zeigt den Zustand; er pulsiert, während ein Auftrag läuft).

![Dialog „KI-Anbindung (MCP)“: Verbindungszustand, Ordner des Servers und Protokoll der Aufträge](bilder/ki-anbindung.jpg)

| Einstellung | Wirkung |
| --- | --- |
| **Verbindung zum MCP-Server halten** | Der Editor meldet sich beim Server an und führt Aufträge aus. Die Einstellung gilt für diesen Browser und überdauert das Neuladen. |
| **Nur lesen** | Lesen, Vorschaubilder, Exporte und Speichern bleiben möglich; alles, was das Projekt ändert, wird mit einer Meldung abgelehnt. |
| **Adresse** | Wo der Server auf den Editor wartet – Vorgabe `127.0.0.1:8190` (Startoption `--editor-port`). |
| **Schlüssel** | Nur nötig, wenn der Server mit `--editor-key` gestartet wurde. |

Darunter stehen der Zustand der Verbindung, die Ordner für Exporte und Projekte und die letzten
Aufträge mit Uhrzeit, Auftraggeber und Dauer; abgelehnte Aufträge zeigen ihre Fehlermeldung.

Es steuert immer **ein** Editorfenster. Öffnet man ein zweites, übernimmt es die Verbindung; das
erste zeigt das an und holt sie auf Knopfdruck zurück. Der Editor muss geöffnet bleiben. Liegt
sein Tab lange im Hintergrund, bremst der Browser ihn aus – Aufträge dauern dann länger.

## 5. Was die KI tun kann

30 Werkzeuge, alle mit deutschen Beschreibungen und Fehlermeldungen:

| Bereich | Werkzeuge |
| --- | --- |
| Lesen | `get_status`, `get_scene`, `get_objects`, `list_catalog`, `get_animation`, `get_export_settings` |
| Objekte | `add_objects` (Figuren, Grundformen, Requisiten, Lichter, Kameras, Gruppen, Instanzen importierter Modelle), `update_objects`, `delete_objects`, `duplicate_objects`, `group_objects`, `ungroup_objects`, `select_objects` |
| Szene | `update_scene` (Projektname, Bildgröße, Hintergrund, Boden, Licht, Darstellung) |
| Posen | `set_pose` (Vorlagen, einzelne Gelenke, Hände, Gesicht, Spiegeln; Knochen importierter Modelle), `move_limb` (Hand, Fuß oder Becken an einen Punkt bewegen) |
| Kameras | `set_camera` (Standort, Zielpunkt, Brennweite, Ausgabekamera, Blick durch die Kamera) |
| Animation | `set_timeline`, `set_keyframes`, `delete_keyframes` |
| Sehen | `render_preview` – Bilder aus der Ausgabekamera oder aus Kontrollansichten (Übersicht, von oben, von vorn, hinten, links, rechts oder ein frei gewählter Blick) in jedem Durchlauf |
| Export | `update_export_settings`, `run_export` (in einen Ordner oder an ComfyUI), `get_export_status`, `cancel_export` |
| Verlauf und Projekt | `undo`, `redo`, `new_project`, `save_project`, `open_project` |

Hinweise zur Arbeitsweise:

- `render_preview` liefert echte Bilder aus dem Editor. Damit sieht die KI, was sie gebaut hat,
  und kann nachbessern, ohne die Ansicht des Benutzers zu verändern. Das Bild unten ist ein
  solches Vorschaubild: Die Szene wurde mit `new_project`, `add_objects`, `set_pose` und
  `set_camera` aufgebaut (dieselben Aufträge wie im Protokoll des Dialogs oben).
- Objekte werden über ihre Kennung oder ihren eindeutigen Namen angesprochen. Sprechende Namen
  („Anna“, „Tisch links“) machen Aufträge einfacher.
- Arbeitet der Benutzer gerade selbst (zieht er etwa ein Objekt), wartet ein Auftrag kurz, bis er
  losgelassen hat. Benutzer und KI teilen sich einen Verlauf.
- `new_project` und `open_project` verwerfen ungespeicherte Änderungen nur, wenn das ausdrücklich
  verlangt wird; die KI soll vorher fragen.
- 3D-Modelle importieren kann nur der Benutzer im Editor. Bereits importierte Modelle kann die KI
  in die Szene stellen, posieren und animieren.

![Vorschaubild aus render_preview: eine über die Werkzeuge aufgebaute Szene aus der Ausgabekamera](bilder/ki-vorschau.png)

## 6. Ordner für Exporte und Projekte

Der Server schreibt ausschließlich in seinen Arbeitsordner – Vorgabe `~/PrevisStudio`, änderbar mit
`--dir <Ordner>`:

- `exporte/<Name>/` – je Export ein neuer Ordner mit demselben Inhalt wie der Export aus dem
  Editor ([EXPORTFORMATE.md](EXPORTFORMATE.md)). Vorhandene Ordner werden nie überschrieben; bei
  Namensgleichheit entsteht `<Name>-2`. Ein abgebrochener Export hinterlässt nichts.
- `projekte/<Name>.previs` – mit `save_project` gespeicherte Projekte. Eine vorhandene Datei wird
  nur mit `overwrite: true` ersetzt. `open_project` öffnet nur Dateien aus diesem Ordner.

Mit `target: "comfyui"` sendet `run_export` die Referenzen stattdessen an die Node „Previs Bridge“
– mit den Verbindungsdaten aus dem Exportdialog des Editors ([COMFYUI.md](COMFYUI.md)).

## 7. Sicherheit

- **Nur dieser Rechner.** Der Server lauscht an `127.0.0.1`. Die Anmeldung des Editors (Port 8190)
  nimmt nur Verbindungen von diesem Rechner und von lokal geladenen Seiten an; fremde Webseiten
  können sich nicht als Editor ausgeben oder den Server ansprechen.
- **HTTP-Adresse.** Ohne Schlüssel beantwortet sie nur Anfragen an `localhost`/`127.0.0.1`. Sobald
  die Adresse über einen Tunnel oder Proxy von außen erreichbar ist, **immer `--key` setzen**: Wer
  die Adresse ohne Schlüssel erreicht, könnte sonst den Editor steuern. Ohne Schlüssel weigert
  sich der Server, an einer anderen Adresse als diesem Rechner zu lauschen.
- **Was der Server kann.** Er führt keine Programme aus und liest keine fremden Dateien. Er
  schreibt in die beiden Ordner oben und liest Projektdateien aus `projekte/`. Pfade, die aus
  diesen Ordnern hinausführen, werden abgelehnt; ein einzelner Export ist auf 20 GB begrenzt
  (`--max-export-gb`).
- **Kontrolle behalten.** „Nur lesen“ sperrt Änderungen; das Protokoll im Dialog zeigt jeden
  Auftrag; jeder ändernde Auftrag lässt sich einzeln zurücknehmen. Claude und ChatGPT fragen je
  nach Einstellung vor dem Aufruf eines Werkzeugs nach.
- **Inhalte.** Die KI liest Namen und Inhalte des Projekts und bekommt Vorschaubilder. Was über
  einen Cloud-Dienst läuft, verlässt den Rechner.

## 8. Startoptionen des Servers

`npm run mcp` startet den Server über stdio (so starten ihn Claude Desktop, Claude Code und
`tunnel-client` selbst), `npm run mcp:http` als HTTP-Adresse `http://127.0.0.1:8191/mcp`. Weitere
Optionen hängt man nach `--` an, zum Beispiel `npm run mcp:http -- --key <Schlüssel>`.

| Option | Bedeutung |
| --- | --- |
| `--http` | MCP über HTTP (Streamable HTTP) anbieten statt über stdio |
| `--port <n>` | Port der MCP-Adresse (Vorgabe 8191) |
| `--bind <Adresse>` | Adresse, an der der HTTP-Server lauscht (Vorgabe 127.0.0.1; andere nur mit `--key`) |
| `--key <Schlüssel>` | Zugangsschlüssel der MCP-Adresse, mindestens 16 Zeichen. Clients senden `Authorization: Bearer <Schlüssel>` oder hängen ihn an: `…/mcp/<Schlüssel>`. Auch über `PREVIS_MCP_KEY`. |
| `--new-key` | zufälligen Schlüssel ausgeben und beenden |
| `--allow-host <Name>` | ohne Schlüssel einen weiteren Hostnamen für die MCP-Adresse zulassen |
| `--allow-origin <Name>` | weitere Herkunft zulassen – nötig, wenn der Editor nicht von diesem Rechner geladen wird |
| `--editor-port <n>` | Port, an dem sich der Editor anmeldet (Vorgabe 8190) |
| `--editor-key <Schlüssel>` | Schlüssel, den der Editor bei der Anmeldung nennen muss. Auch über `PREVIS_MCP_EDITOR_KEY`. |
| `--dir <Ordner>` | Arbeitsordner für Exporte und Projekte (Vorgabe `~/PrevisStudio`) |
| `--max-export-gb <n>` | Obergrenze für einen Export (Vorgabe 20) |

Mehrere Serverprozesse dürfen gleichzeitig laufen – etwa einer von Claude Desktop und einer für
ChatGPT. Der erste hält die Verbindung zum Editor, die weiteren reichen ihre Aufträge an ihn durch
und übernehmen, wenn er endet. `http://127.0.0.1:8190/status` zeigt im Browser, ob ein Server läuft
und ob ein Editor angemeldet ist.

## 9. Grenzen

- Geprüft ist die Anbindung mit dem MCP-Client des offiziellen SDK (beide Protokollstände, HTTP und
  stdio) gegen den echten Editor im Browser. Mit **Claude Code** (Version 2.1.339) wurde zusätzlich
  der Verbindungsaufbau geprüft – über stdio, über HTTP und mit Zugangsschlüssel: Das Programm
  spricht den Protokollstand 2026-07-28 und erhält alle 30 Werkzeuge. Aufträge aus einer echten
  Unterhaltung wurden damit nicht ausgeführt. Die Einrichtung in **Claude Desktop, Claude im Web
  und ChatGPT** folgt deren Dokumentation (Stand Dezember 2026) und konnte in der
  Entwicklungsumgebung nicht ausprobiert werden; Menünamen können sich ändern.
- Kein OAuth. Der Zugang von außen wird über den Zugangsschlüssel geschützt.
- Ein Editorfenster je Server; die KI arbeitet im geöffneten Projekt dieses Fensters.
- Eine Antwort trägt höchstens acht Vorschaubilder und zusammen etwa 5 MB Bilddaten. Für mehr
  Bilder kleinere Kantenlängen (`max_side`) oder mehrere Aufrufe verwenden.
- `run_export` wartet je Aufruf höchstens 100 Sekunden; längere Exporte laufen weiter und werden
  mit `get_export_status` abgefragt. Sehr lange Bildfolgen exportiert man bequemer im Editor.
- Eine einzelne Datei darf auf dem Weg vom Editor zum Server höchstens 500 MB groß sein. Das
  betrifft sehr große Projektdateien (`save_project`) und sehr lange Vorschauvideos; die Meldung
  nennt dann Datei und Grenze. Im Editor selbst lassen sich solche Projekte speichern und
  exportieren.
- Wird der Editor nicht von diesem Rechner geladen (etwa von einem Webserver im Netz), muss der
  Server die Herkunft mit `--allow-origin` kennen; je nach Browser ist zusätzlich eine Freigabe für
  den Zugriff auf das lokale Netz nötig.

## 10. Fehlersuche

| Meldung oder Beobachtung | Ursache und Abhilfe |
| --- | --- |
| „Kein Editor verbunden …“ | Der Editor ist nicht geöffnet oder die Verbindung ist ausgeschaltet: Editor öffnen, **Projekt → KI-Anbindung (MCP) …**, Verbindung einschalten. |
| Dialog: „Unter 127.0.0.1:8190 antwortet kein MCP-Server“ | Der Server läuft noch nicht. Claude Desktop, Claude Code und `tunnel-client` starten ihn selbst, sobald sie laufen; sonst `npm run mcp:http`. Der Editor verbindet sich von selbst. |
| Dialog: „Der MCP-Server hat die Anmeldung abgelehnt“ / Schlüssel stimmt nicht | Der Server läuft mit `--editor-key`; denselben Schlüssel im Dialog eintragen. |
| Dialog: „Ein anderes Editorfenster hat die Verbindung übernommen“ | Ein zweites Fenster oder ein zweiter Tab ist offen. **Verbindung in dieses Fenster holen** wählen oder das andere schließen. |
| „Der Port 8191 ist bereits belegt“ | Es läuft schon ein HTTP-Server; anderen Port wählen (`--port`). Der Editor-Port 8190 darf belegt sein – dann reicht der neue Prozess durch. |
| „Der Editor steht auf ‚Nur lesen‘ …“ | Im Dialog „Nur lesen“ ausschalten, wenn die KI ändern darf. |
| „Der Editor hat nicht innerhalb von … Sekunden geantwortet“ | Der Tab liegt im Hintergrund oder der Rechner ist ausgelastet: Editor in den Vordergrund holen, Vorschaubilder kleiner wählen. |
| Claude Desktop zeigt den Server nicht | Pfad in `claude_desktop_config.json` prüfen (absolut, gültiges JSON), `npm install` ausgeführt? Claude Desktop vollständig neu starten; die Protokolle liegen unter `~/Library/Logs/Claude` (macOS), `%APPDATA%\Claude\logs` (Windows) bzw. `~/.config/Claude/logs` (Linux). |
| HTTP-Antwort 401 | Schlüssel fehlt oder ist falsch (`Authorization: Bearer …` oder `…/mcp/<Schlüssel>`). |
| Das KI-Programm verlangt eine Anmeldung (OAuth) oder meldet „Dynamic Client Registration rejected“ | Der Server läuft mit `--key`, aber das Programm kennt den Schlüssel nicht und sucht deshalb nach einer OAuth-Anmeldung, die es nicht gibt. Den Schlüssel als „Authorization: Bearer“ eintragen oder an die Adresse anhängen (`…/mcp/<Schlüssel>`). |
| HTTP-Antwort 403 | Anfrage von außen an einen Server ohne Schlüssel: `--key` setzen (empfohlen) oder den Hostnamen mit `--allow-host` zulassen. |

Der Server schreibt seine Meldungen auf die Fehlerausgabe (`[previs-mcp] …`); im HTTP-Betrieb
stehen dort beim Start die MCP-Adresse und der Arbeitsordner.
