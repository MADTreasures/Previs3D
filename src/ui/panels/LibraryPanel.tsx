import { useState, useSyncExternalStore } from 'react';
import {
  Armchair,
  BedDouble,
  Box,
  BrickWall,
  Camera,
  Circle,
  Columns3,
  Cone,
  Cuboid,
  Cylinder,
  DoorOpen,
  FileBox,
  FolderInput,
  Frame,
  Home,
  Lamp,
  Lightbulb,
  Package,
  PersonStanding,
  Pill,
  Plus,
  Shapes,
  Sofa,
  Square,
  Sun,
  Table,
  Torus,
  Trash2,
  TriangleRight,
  Upload,
  AlignVerticalJustifyEnd,
  Octagon,
  Disc,
} from 'lucide-react';
import type { AssetRecord, LightKind, PrimitiveShape, PropKind } from '../../core/types';
import { makeCamera, makeFigure, makeLight, makePrimitive, makeProp } from '../../core/defaults';
import { PRIMITIVES, PROPS } from '../../core/shapes';
import { lookAtQuat } from '../../core/math';
import { FORMAT_LABELS, HUMANOID_SLOT_LABELS, PENDING_FORMATS } from '../../core/assets/analyze';
import { addAssetInstance, deleteAsset, getController, getImportState, subscribeImport } from '../../state/project';
import { addNode, findFreeSpot, setDialog, useStore } from '../../state/store';
import { Button, IconButton, PendingBadge, cx } from '../components/controls';
import { chooseAndImportModels } from './TopBar';

type Tab = 'figures' | 'shapes' | 'props' | 'lights' | 'assets';

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: 'figures', label: 'Figuren', icon: <PersonStanding size={17} /> },
  { id: 'shapes', label: 'Formen', icon: <Shapes size={17} /> },
  { id: 'props', label: 'Requisiten', icon: <Armchair size={17} /> },
  { id: 'lights', label: 'Licht/Kamera', icon: <Lightbulb size={17} /> },
  { id: 'assets', label: 'Eigene', icon: <FileBox size={17} /> },
];

const SHAPE_ICONS: Record<PrimitiveShape, React.ReactNode> = {
  box: <Cuboid size={22} />,
  sphere: <Circle size={22} />,
  cylinder: <Cylinder size={22} />,
  cone: <Cone size={22} />,
  capsule: <Pill size={22} />,
  torus: <Torus size={22} />,
  plane: <Square size={22} />,
  wall: <BrickWall size={22} />,
  ramp: <TriangleRight size={22} />,
};

const PROP_ICONS: Record<PropKind, React.ReactNode> = {
  table: <Table size={22} />,
  chair: <Armchair size={22} />,
  stool: <Disc size={22} />,
  bench: <AlignVerticalJustifyEnd size={22} />,
  sofa: <Sofa size={22} />,
  bed: <BedDouble size={22} />,
  podium: <Box size={22} />,
  roundPodium: <Octagon size={22} />,
  stairs: <TriangleRight size={22} />,
  doorWall: <DoorOpen size={22} />,
  windowWall: <Frame size={22} />,
  room: <Home size={22} />,
  column: <Columns3 size={22} />,
  crate: <Package size={22} />,
};

const FIGURE_STARTS: { pose: string; label: string }[] = [
  { pose: 'stand', label: 'Figur stehend' },
  { pose: 'apose', label: 'Figur A-Pose' },
  { pose: 'tpose', label: 'Figur T-Pose' },
  { pose: 'sit', label: 'Figur sitzend' },
  { pose: 'kneel', label: 'Figur kniend' },
  { pose: 'lie', label: 'Figur liegend' },
  { pose: 'walk', label: 'Figur gehend' },
  { pose: 'armsUp', label: 'Arme gehoben' },
];

function viewCenter(): [number, number, number] | undefined {
  return getController()?.viewCenterOnGround();
}

function addFigure(pose: string, label: string): void {
  const node = makeFigure('Figur', pose);
  // Die Vorlage legt die passende Höhe über dem Boden bereits fest.
  const center = viewCenter() ?? [0, 0, 0];
  const s = useStore.getState();
  const spot = findFreeSpot(s.doc, center, 0.8);
  addNode(node, { label: `${label} hinzufügen`, position: [spot[0], node.transform.position[1], spot[2]] });
}

function addShape(shape: PrimitiveShape): void {
  const node = makePrimitive(shape);
  const center = viewCenter() ?? [0, 0, 0];
  const spot = findFreeSpot(useStore.getState().doc, center, 1.1);
  addNode(node, { position: [spot[0], PRIMITIVES[shape].restY(node.params), spot[2]] });
}

function addProp(kind: PropKind): void {
  const node = makeProp(kind);
  const center = viewCenter() ?? [0, 0, 0];
  const spot = findFreeSpot(useStore.getState().doc, center, 1.1);
  addNode(node, { position: [spot[0], PROPS[kind].restY(node.params), spot[2]] });
}

function addLight(kind: LightKind): void {
  const node = makeLight(kind);
  const center = viewCenter() ?? [0, 0, 0];
  const position: [number, number, number] = kind === 'point' ? [center[0] + 1.2, 2.4, center[2] + 1.2] : [center[0] + 3, 4.5, center[2] + 3];
  node.transform.position = position;
  node.transform.rotation = lookAtQuat(position, [center[0], 0.8, center[2]]);
  addNode(node, { keepTransform: true });
}

function addCamera(): void {
  const controller = getController();
  const node = makeCamera('Kamera');
  // Neue Kameras übernehmen den aktuellen Blick der Editoransicht – so stimmt der Ausschnitt sofort.
  const view = controller?.getEditorView();
  if (view && !view.orthographic) {
    node.transform.position = [...view.position];
    node.target = [...view.target];
    node.transform.rotation = lookAtQuat(view.position, view.target);
  }
  addNode(node, { keepTransform: true });
}

const RIG_LABEL: Record<AssetRecord['rigClass'], { text: string; className: string; hint: string }> = {
  humanoid: { text: 'Humanoid erkannt', className: 'badge-ok', hint: 'Skelett vollständig zugeordnet: Pose-Export (2D-Keypoints) möglich. Manuelles Posieren folgt in einer späteren Version.' },
  unmapped: { text: 'Skelett, nicht zugeordnet', className: 'badge-info', hint: 'Skelett vorhanden, aber nicht als Humanoid erkannt. Animationsclips sind nutzbar, Pose-Export nicht.' },
  none: { text: 'Ohne Skelett', className: 'badge-info', hint: 'Normales 3D-Objekt: verschieben, drehen, skalieren.' },
};

function AssetCard({ asset }: { asset: AssetRecord }) {
  const instances = useStore((s) => Object.values(s.doc.nodes).filter((n) => n.type === 'asset' && n.assetId === asset.id).length);
  const rig = RIG_LABEL[asset.rigClass];
  const missing = asset.rigClass === 'unmapped' ? Object.keys(HUMANOID_SLOT_LABELS).filter((slot) => !(slot in asset.humanoidMap)).length : 0;
  return (
    <div className="asset-card" data-testid="asset-card" data-asset-id={asset.id}>
      <button type="button" className="asset-thumb" onClick={() => addAssetInstance(asset.id)} title="In die Szene stellen (weitere Instanz)">
        {asset.thumbnail ? <img src={asset.thumbnail} alt="" draggable={false} /> : <FileBox size={22} />}
      </button>
      <div style={{ minWidth: 0 }}>
        <div className="asset-name" title={asset.name}>
          {asset.name}
        </div>
        <div className="asset-meta">
          <span className={cx('badge', rig.className)} title={rig.hint + (missing > 0 ? ` (${missing} Zuordnungen fehlen)` : '')}>
            {rig.text}
          </span>
        </div>
        <div className="asset-meta" style={{ marginTop: 3 }}>
          <span>{FORMAT_LABELS[asset.format]}</span>
          <span>{asset.stats.triangles.toLocaleString('de-DE')} Dreiecke</span>
          {asset.clips.length > 0 && <span>{asset.clips.length} Clip{asset.clips.length === 1 ? '' : 's'}</span>}
          <span>{instances}× in Szene</span>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <IconButton icon={<Plus size={15} />} label="Weitere Instanz in die Szene stellen" onClick={() => addAssetInstance(asset.id)} tip="left" testId="asset-add" />
        <IconButton icon={<Trash2 size={15} />} label="Asset aus dem Projekt entfernen" onClick={() => deleteAsset(asset.id)} tip="left" danger />
      </div>
    </div>
  );
}

function AssetsTab() {
  const assets = useStore((s) => s.doc.assets);
  const list = Object.values(assets).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const importState = useSyncExternalStore(subscribeImport, getImportState);
  return (
    <>
      <div className="dropzone" data-testid="asset-dropzone">
        <div className="inline-actions" style={{ justifyContent: 'center' }}>
          <Button
            icon={<Upload size={14} />}
            variant="primary"
            onClick={() => void chooseAndImportModels(false)}
            disabled={importState.active}
            testId="import-files"
            title="GLB, glTF, FBX oder OBJ auswählen. Begleitdateien (.bin, .mtl, Texturen) mit auswählen."
          >
            Dateien wählen
          </Button>
          <Button icon={<FolderInput size={14} />} onClick={() => void chooseAndImportModels(true)} disabled={importState.active} title="Ganzen Modellordner importieren (Modelldatei mit Begleitdateien)">
            Ordner
          </Button>
        </div>
        <div className="note">
          <b>GLB</b>, <b>glTF</b>, <b>FBX</b> oder <b>OBJ</b> – auch per Drag-and-drop ins Fenster. Begleitdateien (.bin, .mtl, Texturen) mit auswählen.
        </div>
        {importState.outcomes.length > 0 && (
          <button type="button" className="btn btn-ghost" onClick={() => setDialog('import')}>
            Letzten Importbericht anzeigen
          </button>
        )}
      </div>
      {list.length === 0 ? (
        <div className="tree-empty">Noch keine eigenen Modelle im Projekt.</div>
      ) : (
        <div className="asset-list">
          {list.map((asset) => (
            <AssetCard key={asset.id} asset={asset} />
          ))}
        </div>
      )}
      <div className="library-group">Weitere Formate</div>
      <div className="asset-list" style={{ paddingTop: 6 }}>
        <div className="note">
          {[...new Set(Object.values(PENDING_FORMATS))].join(', ')} <PendingBadge />
          <br />
          Bis dahin: Modell z. B. in Blender als GLB oder FBX exportieren.
        </div>
      </div>
    </>
  );
}

export function LibraryPanel() {
  const [tab, setTab] = useState<Tab>('figures');
  return (
    <div className="library" data-testid="library">
      <div className="panel-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={cx(tab === t.id && 'is-active')} onClick={() => setTab(t.id)} data-testid={`library-tab-${t.id}`}>
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>
      <div className="panel-scroll">
        {tab === 'figures' && (
          <>
            <div className="library-group">Standardfigur – voll posierbar</div>
            <div className="library-grid">
              {FIGURE_STARTS.map((f) => (
                <button key={f.pose} type="button" className="tile" onClick={() => addFigure(f.pose, f.label)} title={`${f.label} in die Szene stellen`} data-testid={`add-figure-${f.pose}`}>
                  <PersonStanding size={22} />
                  {f.label.replace('Figur ', '')}
                </button>
              ))}
            </div>
            <div className="library-group">Hinweis</div>
            <div className="asset-list" style={{ paddingTop: 6 }}>
              <div className="note">
                Jede Figur ist eine eigene Instanz mit eigener Pose, Größe und Farbe. Weitere Posen und Proportionen stehen nach dem Auswählen rechts unter „Figur“ bereit.
              </div>
            </div>
          </>
        )}
        {tab === 'shapes' && (
          <div className="library-grid">
            {(Object.keys(PRIMITIVES) as PrimitiveShape[]).map((shape) => (
              <button key={shape} type="button" className="tile" onClick={() => addShape(shape)} title={PRIMITIVES[shape].description} data-testid={`add-shape-${shape}`}>
                {SHAPE_ICONS[shape]}
                {PRIMITIVES[shape].label}
              </button>
            ))}
          </div>
        )}
        {tab === 'props' && (
          <div className="library-grid">
            {(Object.keys(PROPS) as PropKind[]).map((kind) => (
              <button key={kind} type="button" className="tile" onClick={() => addProp(kind)} title={PROPS[kind].description} data-testid={`add-prop-${kind}`}>
                {PROP_ICONS[kind]}
                {PROPS[kind].label}
              </button>
            ))}
          </div>
        )}
        {tab === 'lights' && (
          <>
            <div className="library-group">Licht</div>
            <div className="library-grid">
              <button type="button" className="tile" onClick={() => addLight('directional')} title="Paralleles Licht wie Sonne oder großes Studiolicht" data-testid="add-light-directional">
                <Sun size={22} />
                Richtungslicht
              </button>
              <button type="button" className="tile" onClick={() => addLight('spot')} title="Scheinwerfer mit Lichtkegel" data-testid="add-light-spot">
                <Lamp size={22} />
                Spotlicht
              </button>
              <button type="button" className="tile" onClick={() => addLight('point')} title="Lichtquelle, die in alle Richtungen strahlt" data-testid="add-light-point">
                <Lightbulb size={22} />
                Punktlicht
              </button>
            </div>
            <div className="library-group">Kamera</div>
            <div className="library-grid">
              <button type="button" className="tile" onClick={addCamera} title="Neue Kamera mit dem aktuellen Blick der Editoransicht" data-testid="add-camera">
                <Camera size={22} />
                Kamera aus Ansicht
              </button>
            </div>
          </>
        )}
        {tab === 'assets' && <AssetsTab />}
      </div>
    </div>
  );
}
