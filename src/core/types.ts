/**
 * Zentrales, serialisierbares Datenmodell von Previs Studio.
 *
 * Konventionen:
 *  - Einheiten: Meter. Y zeigt nach oben. Figuren blicken in Ruhe nach +Z,
 *    die linke Körperseite liegt auf +X.
 *  - Rotationen werden als Quaternion [x, y, z, w] gespeichert. Die Oberfläche
 *    zeigt Euler-Winkel (Grad, Reihenfolge XYZ) nur als abgeleitete Darstellung.
 *  - Zeiten in Sekunden. Frame i liegt exakt bei i / fps.
 *  - Jedes Element besitzt eine stabile ID, die über Speichern/Laden und über
 *    eine gesamte Exportsequenz hinweg unverändert bleibt.
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface Transform {
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
}

export interface MaterialSpec {
  color: string;
  roughness: number;
  metalness: number;
  opacity: number;
  /** Selbstleuchten (Farbe) und Stärke; 0 = aus. */
  emissive: string;
  emissiveIntensity: number;
}

// ---------------------------------------------------------------------------
// Figuren
// ---------------------------------------------------------------------------

export const JOINT_IDS = [
  'pelvis',
  'spine',
  'chest',
  'neck',
  'head',
  'clavicle_l',
  'upperarm_l',
  'forearm_l',
  'hand_l',
  'clavicle_r',
  'upperarm_r',
  'forearm_r',
  'hand_r',
  'thigh_l',
  'shin_l',
  'foot_l',
  'thigh_r',
  'shin_r',
  'foot_r',
] as const;

export type JointId = (typeof JOINT_IDS)[number];

export const FINGER_IDS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
export type FingerId = (typeof FINGER_IDS)[number];

/**
 * Haltung einer Hand der Standardfigur. Alle Werte 0 = flache Hand mit geschlossenen Fingern.
 * Die Felder `base` und `curl` haben je einen Wert pro Finger in der Reihenfolge von `FINGER_IDS`.
 */
export interface HandPose {
  /**
   * Beugung im Grundgelenk, 0 … 1 (1 = 90°). Beim Daumen: Opposition – wie weit er vor die
   * Handfläche schwenkt.
   */
  base: number[];
  /** Krümmung der Mittel- und Endgelenke, 0 … 1 (1 = ganz eingerollt). */
  curl: number[];
  /** Spreizung der Finger, 0 = geschlossen … 1 = weit gespreizt. */
  spread: number;
}

/** Gesichtsausdruck der Standardfigur. Alle Werte 0 = neutral, Blick geradeaus. */
export interface FacePose {
  /** Mund öffnen (Unterkiefer), 0 … 1. */
  mouthOpen: number;
  /** Mundwinkel: −1 = nach unten, 1 = Lächeln. */
  smile: number;
  /** Lippen spitzen (schmaler, nach vorn), 0 … 1. */
  pucker: number;
  /** Augenbrauen: −1 = zusammengezogen und gesenkt, 1 = gehoben. */
  browL: number;
  browR: number;
  /** Augen schließen, 0 = offen … 1 = geschlossen. */
  eyeL: number;
  eyeR: number;
  /** Blickrichtung: gazeX > 0 zur linken Körperseite, gazeY > 0 nach oben; je −1 … 1. */
  gazeX: number;
  gazeY: number;
}

/** Vollständige Pose einer Standardfigur. */
export interface Pose {
  /** Lokale Gelenkrotation relativ zur Ruhepose (T-Pose). Fehlende Gelenke = Identität. */
  joints: Partial<Record<JointId, Quat>>;
  /** Verschiebung des Beckens gegenüber der Ruheposition, in Rig-Einheiten (Meter bei 1,75 m Referenzgröße). */
  rootOffset: Vec3;
  /** Haltung der Finger je Hand; fehlend = flache Hand. */
  hands?: { l?: HandPose; r?: HandPose };
  /** Gesichtsausdruck; fehlend = neutral. */
  face?: FacePose;
}

export interface FigureProportions {
  /** Körpergröße in Metern (Sohle bis Scheitel in Ruhepose). */
  height: number;
  legLength: number;
  torsoLength: number;
  armLength: number;
  shoulderWidth: number;
  hipWidth: number;
  headSize: number;
  /** Kräftigkeit: Dicke von Rumpf und Gliedmaßen. */
  bulk: number;
}

// ---------------------------------------------------------------------------
// Szenenknoten
// ---------------------------------------------------------------------------

export type NodeType = 'group' | 'primitive' | 'prop' | 'figure' | 'asset' | 'light' | 'camera';

export interface NodeBase {
  id: string;
  name: string;
  type: NodeType;
  parentId: string | null;
  children: string[];
  transform: Transform;
  visible: boolean;
  locked: boolean;
  /** Nur wenn der Elternknoten eine Figur ist: Gelenk, an das dieser Knoten angeheftet ist. */
  parentJoint?: JointId | null;
}

export interface GroupNode extends NodeBase {
  type: 'group';
}

export type PrimitiveShape =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'cone'
  | 'capsule'
  | 'torus'
  | 'plane'
  | 'wall'
  | 'ramp';

export interface PrimitiveNode extends NodeBase {
  type: 'primitive';
  shape: PrimitiveShape;
  /** Abmessungen in Metern; welche Schlüssel gelten, bestimmt `shape` (siehe core/shapes.ts). */
  params: Record<string, number>;
  material: MaterialSpec;
  castShadow: boolean;
  receiveShadow: boolean;
}

export type PropKind =
  | 'table'
  | 'chair'
  | 'stool'
  | 'bench'
  | 'sofa'
  | 'bed'
  | 'podium'
  | 'roundPodium'
  | 'stairs'
  | 'doorWall'
  | 'windowWall'
  | 'room'
  | 'column'
  | 'crate';

export interface PropNode extends NodeBase {
  type: 'prop';
  kind: PropKind;
  params: Record<string, number>;
  material: MaterialSpec;
  castShadow: boolean;
  receiveShadow: boolean;
}

export interface FigureNode extends NodeBase {
  type: 'figure';
  rig: 'mannequin';
  proportions: FigureProportions;
  pose: Pose;
  material: MaterialSpec;
  /** Farbe der Gelenkkugeln. */
  jointColor: string;
}

/** Zeitliche Steuerung eines importierten Animationsclips auf der Projekt-Timeline. */
export interface ClipPlayback {
  /** Name des Clips im Asset; null = kein Clip aktiv (Ruhepose). */
  clip: string | null;
  /** Startzeit auf der Timeline in Sekunden. */
  start: number;
  /** Wiedergabegeschwindigkeit (1 = Originaltempo). */
  speed: number;
  loop: boolean;
  /** Anteil an der Mischung, 0 … 1 (Standard 1). */
  weight?: number;
  /** Einblendzeit ab der Startzeit in Sekunden (Standard 0 = sofort). */
  fadeIn?: number;
  /** Ausblendzeit vor dem Ende in Sekunden (Standard 0 = hart). */
  fadeOut?: number;
  /** Dauer auf der Timeline in Sekunden; null = ganze Cliplänge (bei Schleife: unbegrenzt). */
  duration?: number | null;
}

/**
 * Weiterer Clip, der über dem Grundclip (`playback`) liegt. Die Ebenen bilden einen Stapel:
 * Jede Ebene überschreibt mit ihrem wirksamen Gewicht, was darunter liegt – je Knochen und nur
 * für die Knochen, die ihr Clip bewegt.
 */
export interface ClipLayer extends ClipPlayback {
  id: string;
}

/**
 * Manuelle Pose eines importierten Skeletts: Knochenname → zusätzliche lokale Drehung.
 * Die Drehung wirkt NACH Ruhepose bzw. Animationsclip (lokal = Grundlage · Zusatzdrehung).
 * Fehlende Knochen bleiben unverändert.
 */
export type BonePose = Record<string, Quat>;

export interface AssetNode extends NodeBase {
  type: 'asset';
  assetId: string;
  playback: ClipPlayback;
  /** Weitere Clips über dem Grundclip, von unten nach oben (leer = nur der Grundclip). */
  clipLayers: ClipLayer[];
  /** Manuelle Pose der Knochen dieser Instanz (leer = unverändert). */
  bonePose: BonePose;
  castShadow: boolean;
  receiveShadow: boolean;
}

export type LightKind = 'directional' | 'spot' | 'point';

export interface LightNode extends NodeBase {
  type: 'light';
  kind: LightKind;
  color: string;
  intensity: number;
  castShadow: boolean;
  /** Weichheit der Schattenkante: Unschärferadius in Zentimetern (Richtungslicht) bzw. vergleichbarer Filterradius (Spot-/Punktlicht). */
  shadowSoftness: number;
  /** Reichweite für Punkt- und Spotlicht in Metern; 0 = unbegrenzt. */
  distance: number;
  /** Öffnungswinkel des Spotlichts in Grad (voller Kegel). */
  angle: number;
  /** Weicher Rand des Spotkegels, 0..1. */
  penumbra: number;
}

export type CameraProjection = 'perspective' | 'orthographic';

export interface CameraNode extends NodeBase {
  type: 'camera';
  projection: CameraProjection;
  /** Vertikales Sichtfeld in Grad (perspektivisch). */
  fov: number;
  /** Sichtbare Bildhöhe in Metern (orthografisch). */
  orthoHeight: number;
  near: number;
  far: number;
  /** Bei true blickt die Kamera stets auf `target`; die Rotation wird daraus abgeleitet. */
  useTarget: boolean;
  /** Zielpunkt in Weltkoordinaten. */
  target: Vec3;
  /** Rollwinkel um die Blickachse in Grad (nur mit Zielpunkt). */
  roll: number;
}

export type SceneNode = GroupNode | PrimitiveNode | PropNode | FigureNode | AssetNode | LightNode | CameraNode;

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export interface AssetFileRef {
  /** Relativer Pfad innerhalb des Assets, wie er von der glTF-Datei referenziert wird. */
  path: string;
  size: number;
  mime: string;
}

/**
 * Einordnung des Skeletts eines importierten Modells:
 *  - 'none'      Modell ohne Skelett, als normales 3D-Objekt nutzbar.
 *  - 'unmapped'  Skelett vorhanden, Humanoid-Zuordnung fehlt oder ist unvollständig.
 *  - 'humanoid'  Skelett vorhanden und alle Pflichtgelenke zugeordnet.
 */
export type RigClass = 'none' | 'unmapped' | 'humanoid';

/** Fingerglied: Finger, Glied (1 = am Handteller, 3 = an der Spitze) und Körperseite, z. B. `index2_l`. */
export type FingerSlot = `${FingerId}${1 | 2 | 3}_${'l' | 'r'}`;

/** Alle Fingerglieder: je Seite, je Finger, vom Handteller zur Spitze. */
export const FINGER_SLOTS: readonly FingerSlot[] = (['l', 'r'] as const).flatMap((side) =>
  FINGER_IDS.flatMap((finger) => ([1, 2, 3] as const).map((segment): FingerSlot => `${finger}${segment}_${side}`)),
);

/** Körpergelenke, denen ein Knochen eines fremden Rigs zugeordnet werden kann. */
export const HUMANOID_BODY_SLOTS = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'shoulder_l',
  'upperarm_l',
  'forearm_l',
  'hand_l',
  'shoulder_r',
  'upperarm_r',
  'forearm_r',
  'hand_r',
  'thigh_l',
  'shin_l',
  'foot_l',
  'thigh_r',
  'shin_r',
  'foot_r',
  'eye_l',
  'eye_r',
] as const;
export type HumanoidBodySlot = (typeof HUMANOID_BODY_SLOTS)[number];
/** Humanoid-Gelenke eines fremden Rigs: Körpergelenke und – optional – die Fingerglieder. */
export type HumanoidSlot = HumanoidBodySlot | FingerSlot;
export const HUMANOID_SLOTS: readonly HumanoidSlot[] = [...HUMANOID_BODY_SLOTS, ...FINGER_SLOTS];

export interface AssetClipInfo {
  name: string;
  duration: number;
  tracks: number;
}

export interface AssetRecord {
  id: string;
  name: string;
  format: 'glb' | 'gltf' | 'fbx' | 'obj';
  /** Einstiegsdatei (z. B. "modell.glb" oder "szene.gltf"). */
  rootFile: string;
  files: AssetFileRef[];
  /** Importkorrekturen; sie wirken auf einen Hüllknoten und verändern das Rig nicht. */
  importScale: number;
  /** Zusätzliche Drehung in Grad (Euler XYZ), z. B. [-90, 0, 0] für Z-oben-Modelle. */
  importRotation: Vec3;
  rigClass: RigClass;
  /** Zuordnung Humanoid-Gelenk → Knochenname im Asset. */
  humanoidMap: Partial<Record<HumanoidSlot, string>>;
  boneNames: string[];
  clips: AssetClipInfo[];
  stats: { meshes: number; triangles: number; materials: number; textures: number; bones: number };
  /** Größe des Modells nach Importkorrektur (Meter). */
  size: Vec3;
  /** Kleines Vorschaubild als Data-URL. */
  thumbnail: string | null;
  importedAt: string;
}

// ---------------------------------------------------------------------------
// Animation
// ---------------------------------------------------------------------------

/**
 * Animierbare Kanäle.
 *  position/rotation/scale: Transformation eines beliebigen Knotens.
 *  pose:    vollständige Pose einer Standardfigur.
 *  bones:   manuelle Knochenpose eines importierten Modells.
 *  fov:     vertikales Sichtfeld einer Kamera (Grad).
 *  target:  Zielpunkt einer Kamera (Weltkoordinaten).
 *  intensity: Lichtstärke.
 */
export type ChannelId = 'position' | 'rotation' | 'scale' | 'pose' | 'bones' | 'fov' | 'target' | 'intensity';

export type ChannelValue = Vec3 | Quat | number | Pose | BonePose;

/**
 * Übergang von diesem Keyframe zum nächsten:
 *  linear  gleichmäßige Geschwindigkeit
 *  smooth  weiches Anfahren und Abbremsen in jedem Abschnitt
 *  spline  fließende Kurve durch mehrere Keyframes (ohne Halt an Zwischen-Keys)
 *  step    Wert halten bis zum nächsten Keyframe
 *  bezier  frei formbarer Verlauf (siehe Ease), im Kurveneditor mit zwei Anfassern einstellbar
 */
export type Interpolation = 'linear' | 'smooth' | 'spline' | 'step' | 'bezier';

/**
 * Verlauf eines Übergangs als kubische Bézierkurve wie bei CSS `cubic-bezier`: [x1, y1, x2, y2].
 * x ist der Zeitanteil (0 … 1) des Abschnitts, y der Wertanteil (0 = Ausgangswert, 1 = Zielwert;
 * Werte außerhalb erzeugen Ausholen bzw. Überschwingen).
 */
export type Ease = [number, number, number, number];

export interface Keyframe {
  id: string;
  time: number;
  value: ChannelValue;
  interp: Interpolation;
  /** Nur bei `interp === 'bezier'`: Form des Übergangs zum nächsten Keyframe. */
  ease?: Ease;
}

export interface Track {
  id: string;
  nodeId: string;
  channel: ChannelId;
  /** Aufsteigend nach Zeit sortiert, höchstens ein Keyframe pro Zeitpunkt. */
  keys: Keyframe[];
}

export interface TimelineSettings {
  /** Dauer in Sekunden. Die Sequenz umfasst die Frames 0 … round(duration·fps) − 1. */
  duration: number;
  fps: number;
  loop: boolean;
}

// ---------------------------------------------------------------------------
// Umgebung, Darstellung, Ausgabe
// ---------------------------------------------------------------------------

export interface EnvironmentSettings {
  background: {
    mode: 'color' | 'gradient';
    color: string;
    colorTop: string;
    colorBottom: string;
  };
  /** Stärke der bildbasierten Studiobeleuchtung (Reflexionen und weiches Umgebungslicht). */
  envIntensity: number;
  ambientIntensity: number;
  ambientSky: string;
  ambientGround: string;
  ground: {
    /** solid = sichtbarer Boden, shadow = unsichtbarer Schattenfänger, none = kein Boden. */
    mode: 'solid' | 'shadow' | 'none';
    color: string;
    roughness: number;
    /** Kantenlänge der Bodenfläche in Metern. */
    size: number;
  };
}

export type QualityLevel = 'draft' | 'standard' | 'high';
export type DisplayMode = 'original' | 'clay';
export type ToneMappingMode = 'neutral' | 'aces' | 'agx' | 'none';

export interface RenderSettings {
  quality: QualityLevel;
  displayMode: DisplayMode;
  clayColor: string;
  toneMapping: ToneMappingMode;
  exposure: number;
  shadows: boolean;
  /** Weicher Kontaktschatten direkt unter Objekten (unabhängig von Lichtquellen). */
  contactShadows: boolean;
}

export type AspectPreset = '16:9' | '9:16' | '1:1' | 'custom';

export interface OutputSettings {
  aspect: AspectPreset;
  width: number;
  height: number;
}

export interface MaskLayer {
  id: string;
  name: string;
  nodeIds: string[];
}

export type PoseOcclusionRule = 'none' | 'face' | 'all';
export type DepthCurve = 'linear' | 'inverse';

/** Durchläufe, die der Export als Bildfolge erzeugt. */
export type ExportPassId = 'rgb' | 'depth' | 'pose' | 'mask' | 'normal' | 'objectId' | 'contour' | 'lineart' | 'canny';

/** Dateiformat des Vorschauvideos; 'auto' = MP4 (H.264), wenn der Browser es kodieren kann, sonst WebM. */
export type VideoFormat = 'auto' | 'mp4' | 'webm';
export type VideoQuality = 'low' | 'medium' | 'high';

export type ExportTarget = 'zip' | 'folder' | 'comfyui';

export interface ExportSettings {
  passes: Record<ExportPassId, boolean>;
  range: {
    mode: 'all' | 'custom' | 'current';
    /** Erster und letzter Frame (beide einschließlich) bei mode = 'custom'. */
    startFrame: number;
    endFrame: number;
  };
  rgb: { transparentBackground: boolean };
  depth: {
    /** Tiefengrenzen in Metern, gemessen entlang der Kameraachse. */
    near: number;
    far: number;
    /** false: nah = hell (Standard). true: nah = dunkel. */
    invert: boolean;
    /**
     * Verlauf zwischen den Grenzen: 'linear' = gleichmäßig in Metern,
     * 'inverse' = gleichmäßig im Kehrwert der Entfernung (Disparität, ähnlich MiDaS / Depth Anything).
     */
    curve: DepthCurve;
    bitDepth: 8 | 16;
    includeGround: boolean;
  };
  pose: {
    /** Linienstärke relativ zur Referenz (4 px Halbbreite bei 512 px kurzer Bildseite). */
    lineScale: number;
    occlusion: PoseOcclusionRule;
    /** Importierte Figuren mit vollständiger Humanoid-Zuordnung mit ausgeben. */
    includeMappedAssets: boolean;
    writeJson: boolean;
    /** Hände mit je 21 Punkten ausgeben (Handgelenk und vier Punkte je Finger). */
    hands: boolean;
    /** Gesicht mit 68 Punkten ausgeben (Kontur, Brauen, Nase, Augen, Lippen). */
    face: boolean;
    /** Zusätzlich die beiden Pupillen (Punkte 69 und 70 von OpenPose); nur mit `face`. */
    pupils: boolean;
  };
  mask: {
    layers: MaskLayer[];
    antialias: boolean;
  };
  /**
   * Linienbilder „Konturen“ und „Lineart“: aus Objekt-IDs, Tiefe und Normalen desselben Frames
   * berechnet – unabhängig von Licht, Schatten, Farben und Texturen.
   */
  lines: {
    /** Linienstärke in Bildpunkten bei 512 px kurzer Bildseite; wächst mit der Auflösung, mindestens 1 px. */
    width: number;
    /** false: helle Linien auf schwarzem Grund (Standard). true: dunkle Linien auf weißem Grund. */
    invert: boolean;
    /** Konturen: auch innere Konturen zeichnen (Überdeckungen innerhalb eines Objekts, Arme und Beine einer Figur). */
    innerContours: boolean;
    /** Lineart: Flächenknicke ab diesem Winkel in Grad zeichnen. */
    creaseAngle: number;
  };
  /** Canny-Kanten des Farbbilds; Schwellen wie bei `cv2.Canny(bild, low, high)` von OpenCV. */
  canny: { low: number; high: number };
  /** Vorschauvideo: je gewähltem Durchlauf eine Videodatei aus genau den exportierten Bildern. */
  video: {
    enabled: boolean;
    format: VideoFormat;
    /** Durchläufe, aus denen ein Video entsteht (soweit sie eingeschaltet sind). */
    passes: ExportPassId[];
    quality: VideoQuality;
    /** Nur die Videos speichern – ohne Bildfolgen. */
    only: boolean;
  };
  /**
   * Ziel des Exports: ZIP-Datei, Ordner oder direkte Übertragung an ComfyUI (Custom-Node-Paket
   * „Previs Bridge“). Adresse und Kanal der Verbindung gehören zum Rechner, nicht zum Projekt,
   * und stehen deshalb nicht hier (siehe src/bridge/settings.ts).
   */
  target: ExportTarget;
  /** Kamera für den Export; null = aktive Ausgabekamera. Gilt, solange `multiCamera` aus ist. */
  cameraId: string | null;
  /**
   * Mehrere Kameras in einem Exportlauf: Jede Kamera aus `cameraIds` erhält alle Durchläufe –
   * je Frame aus demselben Szenenzustand. Bei mehr als einer Kamera bekommt jede einen eigenen
   * Ordner im Paket.
   */
  multiCamera: boolean;
  /** Bei `multiCamera`: die gewählten Kameras. Exportiert wird in der Reihenfolge des Szenenbaums. */
  cameraIds: string[];
}

export interface SavedPose {
  id: string;
  name: string;
  pose: Pose;
}

export interface SavedView {
  id: string;
  name: string;
  position: Vec3;
  target: Vec3;
  orthographic: boolean;
  /** Bildhöhe bei orthografischer Ansicht bzw. vertikales Sichtfeld. */
  zoom: number;
}

export interface EditorState {
  /** Zuletzt verwendete freie Editoransicht; wird beim Speichern mitgeschrieben. */
  view: SavedView | null;
  savedViews: SavedView[];
}

// ---------------------------------------------------------------------------
// Projekt
// ---------------------------------------------------------------------------

export const PROJECT_FORMAT = 'previs-studio-project' as const;
export const SCHEMA_VERSION = 2;

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: string;
  modifiedAt: string;
  appVersion: string;
}

export interface ProjectDoc {
  format: typeof PROJECT_FORMAT;
  schemaVersion: number;
  meta: ProjectMeta;
  nodes: Record<string, SceneNode>;
  rootIds: string[];
  assets: Record<string, AssetRecord>;
  activeCameraId: string | null;
  timeline: TimelineSettings;
  tracks: Record<string, Track>;
  environment: EnvironmentSettings;
  render: RenderSettings;
  output: OutputSettings;
  exportSettings: ExportSettings;
  poseLibrary: SavedPose[];
  editor: EditorState;
}

export const APP_VERSION = '0.2.0';
