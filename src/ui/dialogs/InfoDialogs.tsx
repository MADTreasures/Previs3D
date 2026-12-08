import { useEffect, useState, useSyncExternalStore } from 'react';
import { CircleCheck, CircleX, TriangleAlert } from 'lucide-react';
import { JOINT_IDS, type FigureNode } from '../../core/types';
import { JOINT_LABELS } from '../../core/figure/rig';
import { eulerDegFromQuat } from '../../core/math';
import { getJointRotation } from '../../core/figure/pose';
import { clearImportOutcomes, getController, getImportState, subscribeImport } from '../../state/project';
import { currentFrame, evaluatedDoc, setDialog, setPanels, useStore } from '../../state/store';
import { Button, Dialog } from '../components/controls';
import { chooseAndImportModels } from '../panels/TopBar';

// ---------------------------------------------------------------------------
// Hilfe
// ---------------------------------------------------------------------------

const SHORTCUTS: { title: string; items: [string, string][] }[] = [
  {
    title: 'Ansicht',
    items: [
      ['Linke Maustaste ziehen', 'Ansicht drehen'],
      ['Rechte Maustaste / Umschalt + ziehen', 'Ansicht verschieben'],
      ['Mausrad', 'Zoomen (auf den Mauszeiger)'],
      ['F', 'Auswahl fokussieren'],
      ['C', 'Editoransicht ↔ Kameraansicht'],
      ['0 · 1 · 3 · 7', 'Perspektive · vorn · rechts · oben'],
      ['5', 'Perspektivisch ↔ orthografisch'],
    ],
  },
  {
    title: 'Auswahl und Werkzeuge',
    items: [
      ['Klick', 'Objekt auswählen'],
      ['Umschalt / Strg + Klick', 'Auswahl erweitern'],
      ['Zweiter Klick aufs gewählte Objekt', 'Übergeordnete Gruppe wählen'],
      ['Q · W · E · R', 'Auswählen · Verschieben · Drehen · Skalieren'],
      ['L', 'Lokale ↔ globale Achsen'],
      ['G', 'Auswahl auf den Boden setzen'],
      ['H', 'Auswahl aus-/einblenden'],
      ['Esc', 'Pose-Modus beenden / Auswahl aufheben'],
    ],
  },
  {
    title: 'Bearbeiten',
    items: [
      ['Strg + Z · Strg + Umschalt + Z', 'Rückgängig · Wiederholen'],
      ['Strg + D', 'Duplizieren'],
      ['Strg + G · Strg + Umschalt + G', 'Gruppieren · Gruppierung aufheben'],
      ['Entf', 'Löschen (Objekte oder gewählte Keyframes)'],
      ['Strg + A', 'Alles auswählen'],
      ['F2 oder Doppelklick im Szenenbaum', 'Umbenennen'],
    ],
  },
  {
    title: 'Figuren',
    items: [
      ['P oder Doppelklick auf Figur/Modell mit Skelett', 'Pose-Modus'],
      ['Gelenk oder Knochen anklicken, am Ring ziehen', 'Gelenk drehen'],
      ['Hand, Fuß oder Becken ziehen', 'Direkt bewegen (IK)'],
    ],
  },
  {
    title: 'Animation',
    items: [
      ['Leertaste', 'Abspielen / Pause'],
      ['← · →', 'Ein Frame zurück / vor (Umschalt: 10)'],
      ['Pos1 · Ende', 'Zum ersten / letzten Frame'],
      ['K', 'Keyframe für die Auswahl setzen'],
      ['Strg + C · Strg + V', 'Gewählte Keyframes kopieren · am aktuellen Frame einfügen'],
    ],
  },
  {
    title: 'Projekt',
    items: [
      ['Strg + S', 'Projekt speichern (.previs)'],
      ['Strg + O', 'Projekt öffnen'],
      ['Strg + E', 'Exportdialog'],
      ['Dateien ins Fenster ziehen', 'GLB/glTF importieren oder Projekt öffnen'],
    ],
  },
];

export function HelpDialog() {
  return (
    <Dialog title="Hilfe und Tastenkürzel" onClose={() => setDialog(null)} width={900} testId="help-dialog">
      <div className="prose">
        <p>
          <b>So entsteht eine Szene:</b> Links Figuren, Formen, Requisiten oder eigene Modelle hinzufügen · im Viewport platzieren · Figuren posieren · Kamera und Licht einstellen · optional mit
          Keyframes animieren · über <b>Exportieren</b> Referenzbilder (RGB, Depth, Pose, Masken) für ComfyUI ausgeben.
        </p>
        <p>
          Die <b>Editoransicht</b> ist frei beweglich und verändert den Bildausschnitt nicht. Was exportiert wird, zeigt die <b>Kameraansicht</b> (C) bzw. das kleine Vorschaubild unten rechts. Die
          ausführliche Anleitung liegt im Projektordner unter <code>docs/BEDIENUNG.md</code>.
        </p>
      </div>
      <div className="help-cols">
        {SHORTCUTS.map((group) => (
          <div key={group.title} style={{ marginBottom: 14 }}>
            <h3>{group.title}</h3>
            {group.items.map(([keys, text]) => (
              <div key={keys} className="help-row">
                <span>{text}</span>
                <kbd>{keys}</kbd>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Funktionsübersicht
// ---------------------------------------------------------------------------

type Status = 'ok' | 'pending';

const FEATURES: { area: string; items: [Status, string, string?][] }[] = [
  {
    area: 'Szene',
    items: [
      ['ok', 'Beliebig viele Objekte, Figuren, Lichter und Kameras', 'ohne feste Plätze oder künstliche Obergrenzen'],
      ['ok', 'Verschieben, Drehen, Skalieren mit 3D-Gizmo und Zahleneingabe', 'lokale/globale Achsen, Einrasten, Auf-Boden-setzen'],
      ['ok', 'Mehrfachauswahl, Gruppen, Ausblenden, Sperren, Duplizieren, Umbenennen'],
      ['ok', 'Rückgängig / Wiederholen'],
      ['ok', 'Objekte an Figurengelenke heften', 'z. B. Gegenstand in der Hand'],
    ],
  },
  {
    area: 'Figuren und Posen',
    items: [
      ['ok', 'Eingebaute Gliederpuppe mit 19 Gelenken', 'Proportionen, Größe, Farbe einstellbar'],
      ['ok', 'Direkte Gelenkdrehung mit Gelenkgrenzen'],
      ['ok', 'IK für Hände und Füße, Becken ziehen mit fixierten Füßen'],
      ['ok', '20 Grundposen, Spiegeln, Kopieren/Übertragen, eigene Posen speichern und laden'],
      ['ok', 'Skelettansicht'],
      ['ok', 'Finger- und Gesichtssteuerung', 'je Hand fünf Finger mit Vorlagen und Reglern, Gesichtsausdruck mit Mund, Brauen, Lidern und Blick – Teil der Pose und der Keyframes'],
      ['ok', 'Importierte Skelette posieren', 'Knochen im Viewport oder per Winkel drehen, als Keyframe animieren, mit Clips kombinieren'],
      ['ok', 'Gelenkzuordnung von Hand', 'Knochen den Körpergelenken zuordnen; danach erscheint das Modell im Pose-Export'],
      ['pending', 'Retargeting: Posen der Standardfigur auf fremde Rigs übertragen'],
    ],
  },
  {
    area: 'Eigene Modelle',
    items: [
      ['ok', 'Import von GLB und glTF', 'mit Begleitdateien, Draco, Meshopt und KTX2; Materialien, Hierarchie, Skelett und Clips bleiben erhalten'],
      ['ok', 'Import von FBX und OBJ', 'FBX mit Skelett, Clips und Texturen (eingebettet oder als Dateien); OBJ mit Materialdatei (.mtl) und Texturen'],
      ['ok', 'Asset-Übersicht mit Vorschaubild, mehrere Instanzen, Skalierungs-/Drehkorrektur'],
      ['ok', 'Einordnung des Skeletts', 'Humanoid erkannt · Skelett nicht zugeordnet · ohne Skelett'],
      ['pending', 'Lichter und Kameras aus Modelldateien übernehmen', 'werden beim Import ausgelassen und im Importbericht genannt'],
      ['pending', 'Collada, USD, VRM und weitere Formate'],
    ],
  },
  {
    area: 'Kamera und Darstellung',
    items: [
      ['ok', 'Getrennte Editoransicht und Ausgabekamera', 'mit Bildrahmen, Vorschau und Kompositionshilfen'],
      ['ok', 'Brennweite/Sichtfeld, Zielpunkt, orthografische Kamera, mehrere Kameras, gespeicherte Ansichten'],
      ['ok', 'Seitenverhältnisse 16:9, 9:16, 1:1, frei; Auflösung unabhängig vom Fenster'],
      ['ok', 'PBR-Materialien, weiche Schatten, Kontaktschatten, Ton-Modus, Qualitätsstufen'],
      ['pending', 'Schärfentiefe und weitere Bildeffekte'],
    ],
  },
  {
    area: 'Animation',
    items: [
      ['ok', 'Timeline mit Keyframes für Position, Drehung, Skalierung, Pose, Kamera, Sichtfeld, Lichtstärke'],
      ['ok', 'Manueller Modus und Auto-Key, Keyframes verschieben/kopieren/löschen'],
      ['ok', 'Übergänge: linear, weich, fließend, halten, frei geformte Kurve', 'mit Verlaufsvorlagen wie Überschwingen und Ausholen'],
      ['ok', 'Kurveneditor', 'Wertverlauf je Komponente; Keyframes in Zeit und Wert ziehen, Übergänge mit Anfassern formen'],
      ['ok', 'Animationsclips importierter Modelle', 'Clip, Startzeit, Tempo, Schleife – exakt pro Frame ausgewertet'],
      ['ok', 'Mehrere Clips überblenden', 'bis zu sechs Clips über dem Grundclip mit Gewicht, Ein-/Ausblenden und Dauer; je Knochen gemischt'],
    ],
  },
  {
    area: 'Export',
    items: [
      ['ok', 'RGB (optional transparenter Hintergrund)'],
      ['ok', 'Depth mit dokumentierter Kodierung', '8 oder 16 Bit, fester Tiefenbereich über die ganze Sequenz'],
      ['ok', 'Pose: OpenPose BODY_18 als Bild und JSON', 'für Standardfiguren und erkannte Humanoid-Modelle'],
      ['ok', 'Masken je Ebene mit korrekter Verdeckung'],
      ['ok', 'Objekt-ID-Bild und Normalenbild'],
      ['ok', 'Konturen und Lineart', 'Linienbilder aus der Geometrie: Umrisse, innere Konturen, Kanten der Formen – unabhängig von Licht und Texturen'],
      ['ok', 'Canny-Kanten', 'aus dem Farbbild, Bildpunkt für Bildpunkt wie cv2.Canny mit denselben Schwellen'],
      ['ok', 'Einzelbild oder nummerierte Sequenz als ZIP bzw. direkt in einen Ordner, mit metadata.json'],
      ['ok', 'Vorschauvideo (MP4 oder WebM)', 'aus genau den exportierten Bildern, je Durchlauf eine Datei; auf Wunsch nur das Video'],
      ['ok', 'Mehrere Kameras in einem Exportlauf', 'je Kamera ein Ordner mit allen Durchläufen – je Frame aus demselben Szenenzustand; auch direkt an ComfyUI'],
      ['ok', 'Hand- und Gesichtspunkte (OpenPose)', 'je Hand 21 Punkte, im Gesicht 68 oder 70; im Pose-Bild und im JSON, einzeln abschaltbar'],
      ['ok', 'Direkte Übertragung an ComfyUI', 'Exportziel „ComfyUI“ mit dem Custom-Node-Paket „Previs Bridge“: Bildfolgen samt Bildrate ohne Umweg über Dateien, ein fester Stand je Workflow-Lauf'],
    ],
  },
  {
    area: 'KI-Anbindung',
    items: [
      ['ok', 'MCP-Server für Claude und ChatGPT', 'Szene, Objekte, Posen, Kameras, Animation und Exporte lesen und steuern – mit den Funktionen der Oberfläche; jeder Auftrag ist ein Schritt im Verlauf'],
      ['ok', 'Vorschaubilder für die KI', 'aus der Ausgabekamera oder aus Kontrollansichten, in jedem Durchlauf – ohne die Ansicht im Editor zu verändern'],
      ['ok', 'Dialog „KI-Anbindung (MCP)“', 'Zustand der Verbindung, Protokoll der Aufträge und Modus „Nur lesen“; Einrichtung in docs/MCP.md'],
    ],
  },
  {
    area: 'Projekt',
    items: [
      ['ok', 'Projektpaket (.previs) mit allen importierten Dateien und Texturen'],
      ['ok', 'Automatische lokale Sicherung im Browser'],
      ['ok', 'Versioniertes Format mit verständlichen Fehlermeldungen'],
    ],
  },
];

export function FunctionsDialog() {
  return (
    <Dialog title="Funktionsübersicht" onClose={() => setDialog(null)} width={860} testId="functions-dialog">
      <div className="prose">
        <p>
          <span className="badge badge-ok">verfügbar</span> ist getestet und nutzbar. <span className="badge badge-pending">ausstehend</span> ist geplant, aber in dieser Version noch nicht
          enthalten – solche Einträge sind auch in den Menüs deaktiviert.
        </p>
      </div>
      <table className="table">
        <tbody>
          {FEATURES.map((group) => (
            <FeatureGroup key={group.area} group={group} />
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}

function FeatureGroup({ group }: { group: (typeof FEATURES)[number] }) {
  return (
    <>
      <tr>
        <th colSpan={2}>{group.area}</th>
      </tr>
      {group.items.map(([status, text, detail]) => (
        <tr key={text} data-status={status}>
          <td style={{ width: 96 }}>
            <span className={status === 'ok' ? 'badge badge-ok' : 'badge badge-pending'}>{status === 'ok' ? 'verfügbar' : 'ausstehend'}</span>
          </td>
          <td>
            {text}
            {detail && <span className="note"> – {detail}</span>}
          </td>
        </tr>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// Importbericht
// ---------------------------------------------------------------------------

export function ImportDialog() {
  const state = useSyncExternalStore(subscribeImport, getImportState);
  const close = () => {
    if (state.active) return;
    setDialog(null);
  };
  const failed = state.outcomes.filter((o) => o.error).length;
  return (
    <Dialog
      title="Modelle importieren"
      onClose={state.active ? undefined : close}
      width={640}
      testId="import-dialog"
      footer={
        <>
          {!state.active && failed > 0 && (
            <Button
              onClick={() => {
                clearImportOutcomes();
                void chooseAndImportModels(false);
              }}
            >
              Erneut auswählen …
            </Button>
          )}
          <span className="spacer" />
          <Button variant="primary" onClick={close} disabled={state.active} testId="import-close">
            {state.active ? 'Import läuft …' : 'Schließen'}
          </Button>
        </>
      }
    >
      {state.active && (
        <div style={{ marginBottom: 14 }} data-testid="import-progress">
          <div style={{ marginBottom: 6 }}>
            {state.progress ? (
              <>
                <b>{state.progress.fileName}</b> ({state.progress.index + 1} von {state.progress.total}) – {state.progress.step}
              </>
            ) : (
              'Dateien werden vorbereitet …'
            )}
          </div>
          <div className="progress">
            <div style={{ width: `${state.progress ? ((state.progress.index + 0.5) / state.progress.total) * 100 : 5}%` }} />
          </div>
        </div>
      )}
      <div className="result-list">
        {state.outcomes.map((o, i) => (
          <div key={i} className={o.error ? 'result-item is-error' : 'result-item is-ok'} data-testid="import-outcome" data-ok={!o.error}>
            <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {o.error ? <CircleX size={15} color="var(--danger)" /> : o.warnings.length > 0 ? <TriangleAlert size={15} color="var(--warn)" /> : <CircleCheck size={15} color="var(--ok)" />}
              {o.fileName}
            </strong>
            {o.error ? (
              <div className="note error">{o.error}</div>
            ) : (
              <div className="note">
                Importiert als „{o.record?.name}“ · {o.record?.stats.triangles.toLocaleString('de-DE')} Dreiecke
                {o.record && o.record.clips.length > 0 ? ` · ${o.record.clips.length} Animationsclip(s)` : ''}
                {o.record?.rigClass === 'humanoid' ? ' · Humanoid-Skelett erkannt' : o.record?.rigClass === 'unmapped' ? ' · Skelett ohne Humanoid-Zuordnung' : ' · ohne Skelett'}
              </div>
            )}
            {o.warnings.map((w, k) => (
              <div key={k} className="note warn">
                {w}
              </div>
            ))}
          </div>
        ))}
      </div>
      {!state.active && state.outcomes.length === 0 && <div className="note">Noch kein Import in dieser Sitzung.</div>}
      <div className="note" style={{ marginTop: 14 }}>
        Unterstützt: <b>GLB</b> (alles in einer Datei), <b>glTF</b> (.gltf mit .bin und Texturen), <b>FBX</b> (Texturen eingebettet oder als eigene Dateien) und <b>OBJ</b> (mit .mtl und
        Texturen). Begleitdateien bitte gemeinsam mit der Modelldatei auswählen oder den ganzen Ordner ablegen.
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Diagnose (optional einblendbar)
// ---------------------------------------------------------------------------

export function Diagnostics() {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(timer);
  }, []);
  const state = useStore.getState();
  const controller = getController();
  const info = controller ? controller.engine.diagnostics() : {};
  const doc = evaluatedDoc(state);
  const figure = state.selection.length === 1 && doc.nodes[state.selection[0]]?.type === 'figure' ? (doc.nodes[state.selection[0]] as FigureNode) : null;
  const rows: [string, string | number][] = [
    ...Object.entries(info),
    ['Knoten / Spuren', `${Object.keys(doc.nodes).length} / ${Object.keys(doc.tracks).length}`],
    ['Assets', Object.keys(doc.assets).length],
    ['Verlaufsschritte', `${state.past.length} zurück · ${state.future.length} vor`],
    ['Frame / Zeit', `${currentFrame(state)} / ${state.time.toFixed(4)} s`],
    ['Auswahl', state.selection.join(', ') || '–'],
    ['Lokaler Speicher', state.storagePersistent ? 'IndexedDB' : 'nur Arbeitsspeicher'],
  ];
  return (
    <div className="diagnostics" data-testid="diagnostics">
      <h3>
        Diagnose
        <button type="button" className="dialog-close" style={{ width: 18, height: 18, fontSize: 15 }} onClick={() => setPanels({ diagnostics: false })} aria-label="Diagnose schließen">
          ×
        </button>
      </h3>
      <dl className="kv">
        {rows.map(([k, v]) => (
          <FragmentRow key={k} k={k} v={v} />
        ))}
      </dl>
      {figure && (
        <>
          <h3 style={{ marginTop: 10 }}>Gelenkwinkel · {figure.name}</h3>
          <dl className="kv">
            {JOINT_IDS.map((j) => {
              const e = eulerDegFromQuat(getJointRotation(figure.pose, j));
              return <FragmentRow key={j} k={JOINT_LABELS[j]} v={e.map((x) => x.toFixed(1)).join(' / ')} />;
            })}
          </dl>
        </>
      )}
    </div>
  );
}

function FragmentRow({ k, v }: { k: string; v: string | number }) {
  return (
    <>
      <dt>{k}</dt>
      <dd title={String(v)}>{v}</dd>
    </>
  );
}
