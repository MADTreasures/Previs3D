/**
 * Werkzeugkatalog des MCP-Servers von Previs Studio.
 *
 * Jeder Eintrag beschreibt ein Werkzeug so, wie es ein MCP-Client (ChatGPT, Claude) sieht:
 * Name, Titel, Beschreibung, Eingabeschema (JSON Schema 2020-12) und Hinweise zur Wirkung.
 * Ausgeführt werden die Werkzeuge im geöffneten Editor (src/mcp/commands.ts) mit denselben
 * Funktionen, die auch die Oberfläche verwendet; nur `server: true` markierte Teile erledigt
 * der Serverprozess selbst (Dateien lesen und schreiben).
 *
 * Reine Daten ohne Abhängigkeiten – die Datei wird vom Server und von den Tests gelesen.
 */

const vec3 = (description) => ({
  type: 'array',
  items: { type: 'number' },
  minItems: 3,
  maxItems: 3,
  description,
});

const idList = (description, max = 100) => ({
  type: 'array',
  items: { type: 'string', minLength: 1 },
  minItems: 1,
  maxItems: max,
  description,
});

const ID_HINT = 'Kennung (id) oder eindeutiger Name des Objekts';

export const JOINTS = [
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
];

export const PRIMITIVE_KINDS = ['box', 'sphere', 'cylinder', 'cone', 'capsule', 'torus', 'plane', 'wall', 'ramp'];
export const PROP_KINDS = ['table', 'chair', 'stool', 'bench', 'sofa', 'bed', 'podium', 'roundPodium', 'stairs', 'doorWall', 'windowWall', 'room', 'column', 'crate'];
export const LIGHT_KINDS = ['light_directional', 'light_spot', 'light_point'];
export const OBJECT_KINDS = ['figure', ...PRIMITIVE_KINDS, ...PROP_KINDS, ...LIGHT_KINDS, 'camera', 'group', 'asset'];
export const PASSES = ['rgb', 'depth', 'pose', 'mask', 'normal', 'objectId', 'contour', 'lineart', 'canny'];
export const CHANNELS = ['position', 'rotation', 'scale', 'pose', 'bones', 'fov', 'target', 'intensity'];
export const CATALOG_SECTIONS = ['objects', 'poses', 'hands', 'face', 'joints', 'assets', 'export', 'animation'];
export const PREVIEW_VIEWS = ['camera', 'overview', 'top', 'front', 'back', 'left', 'right'];

const colorSchema = (description) => ({ type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description: `${description} (Hexfarbe wie #c8a27a)` });

const materialSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Material von Grundformen, Requisiten und Figuren',
  properties: {
    color: colorSchema('Farbe'),
    roughness: { type: 'number', minimum: 0, maximum: 1, description: '0 = spiegelnd glatt, 1 = matt' },
    metalness: { type: 'number', minimum: 0, maximum: 1 },
    opacity: { type: 'number', minimum: 0.05, maximum: 1, description: '1 = undurchsichtig' },
    emissive: colorSchema('Leuchtfarbe'),
    emissive_intensity: { type: 'number', minimum: 0, maximum: 5, description: 'Selbstleuchten, 0 = aus' },
  },
};

const lightSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Eigenschaften eines Lichts',
  properties: {
    kind: { type: 'string', enum: LIGHT_KINDS, description: 'Lichtart ändern' },
    color: colorSchema('Lichtfarbe'),
    intensity: { type: 'number', minimum: 0, maximum: 5000, description: 'Stärke: Richtungslicht etwa 0–10 (2–3 = helles Studiolicht), Spot- und Punktlicht in Candela (etwa 50–1500)' },
    angle_deg: { type: 'number', minimum: 2, maximum: 170, description: 'Spotlicht: voller Öffnungswinkel des Kegels' },
    penumbra: { type: 'number', minimum: 0, maximum: 1, description: 'Spotlicht: weicher Rand' },
    distance: { type: 'number', minimum: 0, maximum: 500, description: 'Spot- und Punktlicht: Reichweite in Metern, 0 = unbegrenzt' },
    cast_shadow: { type: 'boolean' },
    shadow_softness: { type: 'number', minimum: 0, maximum: 20, description: 'Weichheit der Schattenkante' },
    look_at: vec3('Richtungs- und Spotlicht: Punkt, auf den das Licht zeigt'),
  },
};

const cameraProps = {
  target: vec3('Zielpunkt in Weltkoordinaten; die Kamera blickt dann stets auf diesen Punkt'),
  look_at_id: { type: 'string', description: `Statt target: ${ID_HINT}, auf dessen Mitte die Kamera blickt` },
  fov_deg: { type: 'number', minimum: 1, maximum: 150, description: 'Vertikales Sichtfeld in Grad' },
  focal_length_mm: { type: 'number', minimum: 4, maximum: 1200, description: 'Statt fov_deg: Brennweite bezogen auf Kleinbild (24 mm Sensorhöhe); 35 = leichtes Weitwinkel, 50 = normal, 85 = Porträt' },
  roll_deg: { type: 'number', minimum: -180, maximum: 180, description: 'Neigung um die Blickachse (nur mit Zielpunkt)' },
  projection: { type: 'string', enum: ['perspective', 'orthographic'] },
  ortho_height: { type: 'number', minimum: 0.05, maximum: 500, description: 'Orthografisch: sichtbare Bildhöhe in Metern' },
  near: { type: 'number', minimum: 0.001, maximum: 100 },
  far: { type: 'number', minimum: 1, maximum: 10000 },
  use_target: { type: 'boolean', description: 'false: Kamera frei drehbar (rotation_deg), true: Kamera folgt dem Zielpunkt' },
  make_active: { type: 'boolean', description: 'Diese Kamera zur Ausgabekamera machen (bestimmt Vorschau und Export)' },
};

const handSchema = {
  description: 'Haltung einer Hand: Name einer Vorlage (siehe list_catalog, Abschnitt hands) oder einzelne Werte',
  anyOf: [
    { type: 'string', minLength: 1 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        preset: { type: 'string', description: 'Vorlage als Ausgangspunkt' },
        close: { type: 'number', minimum: 0, maximum: 1, description: 'Alle Finger gemeinsam schließen: 0 = flache Hand, 1 = Faust' },
        base: { type: 'array', items: { type: 'number', minimum: 0, maximum: 1 }, minItems: 5, maxItems: 5, description: 'Beugung im Grundgelenk je Finger: Daumen, Zeigefinger, Mittelfinger, Ringfinger, kleiner Finger' },
        curl: { type: 'array', items: { type: 'number', minimum: 0, maximum: 1 }, minItems: 5, maxItems: 5, description: 'Krümmung der äußeren Gelenke je Finger, gleiche Reihenfolge' },
        spread: { type: 'number', minimum: 0, maximum: 1, description: 'Finger spreizen' },
      },
    },
  ],
};

const faceSchema = {
  description: 'Gesichtsausdruck: Name einer Vorlage (siehe list_catalog, Abschnitt face) oder einzelne Regler',
  anyOf: [
    { type: 'string', minLength: 1 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        preset: { type: 'string', description: 'Vorlage als Ausgangspunkt' },
        mouthOpen: { type: 'number', minimum: 0, maximum: 1 },
        smile: { type: 'number', minimum: -1, maximum: 1, description: 'negativ = Mundwinkel nach unten' },
        pucker: { type: 'number', minimum: 0, maximum: 1, description: 'Lippen spitzen' },
        browL: { type: 'number', minimum: -1, maximum: 1, description: 'linke Braue: negativ = gesenkt, positiv = gehoben' },
        browR: { type: 'number', minimum: -1, maximum: 1 },
        eyeL: { type: 'number', minimum: 0, maximum: 1, description: 'linkes Lid: 1 = geschlossen' },
        eyeR: { type: 'number', minimum: 0, maximum: 1 },
        gazeX: { type: 'number', minimum: -1, maximum: 1, description: 'Blick seitlich: positiv = zur linken Körperseite der Figur' },
        gazeY: { type: 'number', minimum: -1, maximum: 1, description: 'Blick: positiv = nach oben' },
      },
    },
  ],
};

/** Angaben, aus denen eine Pose entsteht – in set_pose direkt, in set_keyframes unter `pose`. */
const poseProps = {
  preset: { type: 'string', description: 'Posenvorlage als Ausgangspunkt, z. B. stand, sit, walk, wave (siehe list_catalog, Abschnitt poses). Ohne Vorlage bleibt die aktuelle Pose die Grundlage.' },
  joints: {
    type: 'object',
    description: 'Einzelne Gelenke drehen: Gelenkname → [x, y, z] in Grad relativ zur T-Pose. Nicht genannte Gelenke bleiben unverändert.',
    propertyNames: { enum: JOINTS },
    additionalProperties: vec3('Euler-Winkel X, Y, Z in Grad'),
  },
  root_offset: vec3('Verschiebung des Beckens gegenüber der Ruhelage in Metern (bezogen auf die 1,75-m-Figur); y negativ = in die Knie gehen'),
  hands: {
    type: 'object',
    description: 'Fingerhaltung je Hand: Schlüssel left, right oder both (Körperseite der Figur), Wert siehe unten.',
    propertyNames: { enum: ['left', 'right', 'both'] },
    additionalProperties: handSchema,
  },
  face: faceSchema,
  mirror: { type: 'boolean', description: 'Linke und rechte Körperseite tauschen (nach allen anderen Angaben)' },
  symmetrize: { type: 'string', enum: ['left_to_right', 'right_to_left'], description: 'Eine Körperseite spiegelbildlich auf die andere übertragen' },
  ground: { type: 'boolean', description: 'Becken so verschieben, dass der tiefste Körperpunkt den Boden der Figur berührt (Standard: true bei einer Vorlage, sonst false)' },
  respect_limits: { type: 'boolean', description: 'Gelenkgrenzen beachten (Standard: true) – verhindert anatomisch unmögliche Drehungen' },
};

const bonesSchema = {
  type: 'object',
  description: 'Importiertes Modell mit Skelett: Knochenname → zusätzliche Drehung [x, y, z] in Grad (wirkt nach Ruhepose bzw. Clip). [0, 0, 0] setzt den Knochen zurück.',
  additionalProperties: vec3('Euler-Winkel X, Y, Z in Grad'),
};

const clipSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Importiertes Modell: Wiedergabe des Grundclips auf der Timeline',
  properties: {
    name: { type: 'string', description: 'Name des Clips im Modell (siehe get_objects); "" (leerer Text) = kein Clip (Ruhepose)' },
    start_s: { type: 'number', minimum: -600, maximum: 600, description: 'Startzeit auf der Timeline in Sekunden' },
    speed: { type: 'number', minimum: 0.01, maximum: 20, description: '1 = Originaltempo' },
    loop: { type: 'boolean' },
    weight: { type: 'number', minimum: 0, maximum: 1 },
    fade_in_s: { type: 'number', minimum: 0, maximum: 600 },
    fade_out_s: { type: 'number', minimum: 0, maximum: 600 },
    duration_s: { type: 'number', minimum: 0, maximum: 600, description: 'Dauer auf der Timeline; 0 = ganze Cliplänge' },
  },
};

const figureSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Körperbau einer Standardfigur',
  properties: {
    height: { type: 'number', minimum: 0.5, maximum: 3, description: 'Körpergröße in Metern' },
    leg_length: { type: 'number', minimum: 0.7, maximum: 1.35, description: 'relativ zur Standardfigur, 1 = normal' },
    torso_length: { type: 'number', minimum: 0.75, maximum: 1.3 },
    arm_length: { type: 'number', minimum: 0.7, maximum: 1.35 },
    shoulder_width: { type: 'number', minimum: 0.7, maximum: 1.4 },
    hip_width: { type: 'number', minimum: 0.7, maximum: 1.4 },
    head_size: { type: 'number', minimum: 0.75, maximum: 1.5 },
    bulk: { type: 'number', minimum: 0.6, maximum: 1.8, description: 'Kräftigkeit: Dicke von Rumpf und Gliedmaßen' },
    joint_color: colorSchema('Farbe der Gelenkkugeln'),
  },
};

/** Eigenschaften, die add_objects und update_objects gemeinsam haben. */
const objectProps = {
  name: { type: 'string', minLength: 1, maxLength: 120 },
  position: vec3('Position des Objektursprungs in Metern [x, y, z], bezogen auf das Elternobjekt (ohne Elternobjekt: Weltkoordinaten). Der Ursprung liegt bei Grundformen in der Mitte, bei Figuren, Requisiten und Modellen an der Unterseite.'),
  floor_position: vec3('Statt position: Punkt, auf dem das Objekt mit seiner Unterseite stehen soll – z. B. [1, 0, 2] für den Boden oder [0, 0.75, 0] für eine 75 cm hohe Tischplatte. Die nötige Höhe des Ursprungs wird berechnet.'),
  rotation_deg: vec3('Drehung als Euler-Winkel [x, y, z] in Grad (Reihenfolge X, Y, Z). Eine Figur blickt bei [0, 0, 0] nach +Z, bei [0, 90, 0] nach +X.'),
  scale: {
    description: 'Skalierung: eine Zahl (gleichmäßig) oder [x, y, z]',
    anyOf: [{ type: 'number', exclusiveMinimum: 0, maximum: 1000 }, vec3('Skalierung je Achse')],
  },
  visible: { type: 'boolean' },
  locked: { type: 'boolean', description: 'Gesperrte Objekte lassen sich im Viewport nicht anklicken und werden nicht gelöscht' },
  parent_id: { type: 'string', description: `${ID_HINT} des neuen Elternobjekts (Gruppe, Figur …); "" (leerer Text) = oberste Ebene. Die Lage in der Szene bleibt erhalten.` },
  attach_joint: { type: 'string', enum: [...JOINTS, 'none'], description: 'Nur mit einer Figur als Elternobjekt: Gelenk, dem das Objekt folgt (z. B. hand_r für einen Gegenstand in der rechten Hand); none = Ursprung der Figur' },
  params: {
    type: 'object',
    description: 'Abmessungen von Grundformen und Requisiten, z. B. {"width": 2, "height": 0.75}. Die Schlüssel je Art stehen in list_catalog (Abschnitt objects).',
    additionalProperties: { type: 'number' },
  },
  color: colorSchema('Kurzform: Farbe des Materials bzw. des Lichts'),
  material: materialSchema,
  cast_shadow: { type: 'boolean' },
  receive_shadow: { type: 'boolean' },
  light: lightSchema,
  figure: figureSchema,
  clip: clipSchema,
};

const exportSettingsProps = {
  passes: {
    type: 'array',
    items: { type: 'string', enum: PASSES },
    uniqueItems: true,
    description: 'Durchläufe, die exportiert werden: rgb, depth, pose (OpenPose), mask, normal, objectId, contour, lineart, canny',
  },
  range: {
    type: 'object',
    additionalProperties: false,
    description: 'Welche Frames exportiert werden',
    properties: {
      mode: { type: 'string', enum: ['all', 'custom', 'current'], description: 'all = ganze Timeline, custom = start_frame bis end_frame, current = nur der aktuelle Frame (Einzelbild)' },
      start_frame: { type: 'integer', minimum: 0 },
      end_frame: { type: 'integer', minimum: 0 },
    },
  },
  cameras: {
    type: 'object',
    additionalProperties: false,
    description: 'Welche Kameras exportiert werden',
    properties: {
      mode: { type: 'string', enum: ['active', 'single', 'multi'], description: 'active = Ausgabekamera, single = die Kamera aus ids, multi = alle Kameras aus ids in einem Lauf (je Kamera ein Ordner)' },
      ids: { type: 'array', items: { type: 'string' }, maxItems: 32 },
    },
  },
  rgb: { type: 'object', additionalProperties: false, properties: { transparent_background: { type: 'boolean' } } },
  depth: {
    type: 'object',
    additionalProperties: false,
    properties: {
      near: { type: 'number', minimum: 0.01, maximum: 5000, description: 'Nahe Tiefengrenze in Metern' },
      far: { type: 'number', minimum: 0.02, maximum: 10000, description: 'Ferne Tiefengrenze in Metern (größer als near)' },
      fit: { type: 'boolean', description: 'true: Grenzen automatisch an den Bildinhalt der zu exportierenden Frames anpassen' },
      invert: { type: 'boolean', description: 'false: nah = hell (Standard)' },
      curve: { type: 'string', enum: ['linear', 'inverse'], description: 'inverse = Disparität wie MiDaS / Depth Anything' },
      bit_depth: { type: 'integer', enum: [8, 16] },
      include_ground: { type: 'boolean' },
    },
  },
  pose: {
    type: 'object',
    additionalProperties: false,
    properties: {
      line_scale: { type: 'number', minimum: 0.25, maximum: 3, description: 'Linienstärke des Pose-Bilds, 1 = normal' },
      occlusion: { type: 'string', enum: ['none', 'face', 'all'], description: 'Verdeckte Punkte weglassen: none = alle zeichnen, face = nur Gesichtspunkte prüfen, all = alle Punkte prüfen' },
      include_mapped_assets: { type: 'boolean', description: 'Importierte Figuren mit Humanoid-Zuordnung mit ausgeben' },
      write_json: { type: 'boolean', description: 'Zusätzlich Keypoints als JSON je Frame' },
      hands: { type: 'boolean', description: 'Hände mit je 21 Punkten' },
      face: { type: 'boolean', description: 'Gesicht mit 68 Punkten' },
      pupils: { type: 'boolean' },
    },
  },
  mask: {
    type: 'object',
    additionalProperties: false,
    properties: {
      antialias: { type: 'boolean' },
      layers: {
        type: 'array',
        maxItems: 32,
        description: 'Maskenebenen: je Ebene ein Ordner mit Schwarz-Weiß-Bildern (Objekte der Ebene samt Unterobjekten weiß). Die Liste ersetzt die bisherigen Ebenen; leere Liste = automatisch eine Ebene mit allen Figuren und importierten Modellen.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'ids'],
          properties: { name: { type: 'string', minLength: 1, maxLength: 80 }, ids: { type: 'array', items: { type: 'string' }, maxItems: 200 } },
        },
      },
    },
  },
  lines: {
    type: 'object',
    additionalProperties: false,
    description: 'Konturen und Lineart',
    properties: {
      width: { type: 'number', minimum: 0.5, maximum: 8, description: 'Linienstärke in Bildpunkten bei 512 px kurzer Bildseite' },
      invert: { type: 'boolean', description: 'true: dunkle Linien auf weißem Grund' },
      inner_contours: { type: 'boolean' },
      crease_angle: { type: 'number', minimum: 5, maximum: 120, description: 'Lineart: Flächenknicke ab diesem Winkel in Grad zeichnen' },
    },
  },
  canny: {
    type: 'object',
    additionalProperties: false,
    description: 'Canny-Kanten des Farbbilds; Schwellen wie bei cv2.Canny(bild, low, high)',
    properties: { low: { type: 'number', minimum: 0, maximum: 2000 }, high: { type: 'number', minimum: 0, maximum: 2000 } },
  },
  video: {
    type: 'object',
    additionalProperties: false,
    description: 'Vorschauvideo je Durchlauf aus genau den exportierten Bildern',
    properties: {
      enabled: { type: 'boolean' },
      format: { type: 'string', enum: ['auto', 'mp4', 'webm'] },
      passes: { type: 'array', items: { type: 'string', enum: PASSES }, uniqueItems: true },
      quality: { type: 'string', enum: ['low', 'medium', 'high'] },
      only: { type: 'boolean', description: 'Nur die Videos speichern, keine Bildfolgen' },
    },
  },
};

const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const WRITE_IDEMPOTENT = { ...WRITE, idempotentHint: true };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

/**
 * @typedef {object} ToolDefinition
 * @property {string} name
 * @property {string} title
 * @property {string} description
 * @property {Record<string, unknown>} inputSchema
 * @property {Record<string, boolean>} annotations
 * @property {boolean} [readOnly]  ändert nichts am Projekt
 * @property {number} [timeoutMs]  längste Laufzeit im Editor
 */

/** @type {ToolDefinition[]} */
export const TOOLS = [
  // ------------------------------------------------------------------------------------------
  // Lesen
  // ------------------------------------------------------------------------------------------
  {
    name: 'get_status',
    title: 'Status abfragen',
    description:
      'Zeigt, ob der Editor von Previs Studio verbunden ist, welches Projekt geöffnet ist, was ausgewählt ist, den aktuellen Frame, ob sich etwas rückgängig machen lässt und ob gerade ein Export läuft. Nennt außerdem die Ordner des Servers für Exporte und gespeicherte Projekte samt der dort liegenden Projektdateien. Guter erster Aufruf, wenn unklar ist, ob die Verbindung steht.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    annotations: READ,
    readOnly: true,
  },
  {
    name: 'get_scene',
    title: 'Szene lesen',
    description:
      'Überblick über das geöffnete Projekt: alle Objekte als flache Liste in der Reihenfolge des Szenenbaums (id, Name, Art, Elternobjekt, Weltposition im aktuellen Frame, sichtbar, gesperrt, animierte Kanäle), Kameras und Ausgabekamera, Timeline, Ausgabegröße und importierte Modelle. Mit include zusätzlich Umgebung (Hintergrund, Boden, Grundlicht) und Darstellung. Einheiten: Meter, Grad, Frames; Y zeigt nach oben, der Boden liegt bei y = 0. Einzelheiten zu Objekten liefert get_objects.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        include: { type: 'array', items: { type: 'string', enum: ['environment', 'render'] }, uniqueItems: true, description: 'Zusätzliche Abschnitte' },
      },
    },
    annotations: READ,
    readOnly: true,
  },
  {
    name: 'get_objects',
    title: 'Objekte im Detail lesen',
    description:
      'Alle Eigenschaften einzelner Objekte im aktuellen Frame: Position, Drehung (Grad), Skalierung, Ausdehnung in Weltkoordinaten (bounds: min und max – daraus ergibt sich z. B. die Höhe einer Tischplatte), Abmessungen, Material; bei Figuren Körperbau, Pose (Gelenke als Euler-Winkel), Weltpositionen der Gelenke, Hände und Gesicht; bei Kameras Sichtfeld und Zielpunkt; bei Lichtern Art und Stärke; bei importierten Modellen Clips und Knochen.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ids'],
      properties: {
        ids: idList(`${ID_HINT} – bis zu 50 Objekte`, 50),
        bones: { type: 'boolean', description: 'Bei importierten Modellen die vollständige Knochenliste ausgeben (Standard: nur Anzahl und zugeordnete Humanoid-Gelenke)' },
      },
    },
    annotations: READ,
    readOnly: true,
  },
  {
    name: 'list_catalog',
    title: 'Katalog anzeigen',
    description:
      'Listet auf, was der Editor anbietet: Objektarten mit ihren einstellbaren Abmessungen (objects), Posenvorlagen (poses), Handvorlagen (hands), Gesichtsvorlagen und -regler (face), Gelenke der Standardfigur mit ihren Bewegungsgrenzen (joints), importierte Modelle mit Clips (assets), Export-Durchläufe (export) sowie Kanäle und Übergangsarten der Animation (animation). Ohne Angabe kommen alle Abschnitte.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sections: { type: 'array', items: { type: 'string', enum: CATALOG_SECTIONS }, uniqueItems: true },
      },
    },
    annotations: READ,
    readOnly: true,
  },

  // ------------------------------------------------------------------------------------------
  // Objekte
  // ------------------------------------------------------------------------------------------
  {
    name: 'add_objects',
    title: 'Objekte hinzufügen',
    description:
      'Fügt der Szene ein oder mehrere Objekte hinzu – in einem Rückgängig-Schritt. kind bestimmt die Art: figure (posierbare Standardfigur), Grundformen (box, sphere, cylinder, cone, capsule, torus, plane, wall, ramp), Requisiten (table, chair, stool, bench, sofa, bed, podium, roundPodium, stairs, doorWall, windowWall, room, column, crate), Lichter (light_directional, light_spot, light_point), camera, group (leere Gruppe) und asset (Instanz eines importierten Modells, mit asset_id). Ohne Position sucht der Editor einen freien Platz am Boden. Figuren nehmen mit pose eine Vorlage ein; Kameras lassen sich mit target oder look_at_id ausrichten. Liefert die Kennungen der neuen Objekte.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['objects'],
      properties: {
        objects: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['kind'],
            properties: {
              kind: { type: 'string', enum: OBJECT_KINDS },
              asset_id: { type: 'string', description: 'Nur kind = asset: Kennung oder Name des importierten Modells (siehe get_scene)' },
              ...objectProps,
              pose: { type: 'string', description: 'Nur Figuren: Posenvorlage, z. B. stand, sit, walk (siehe list_catalog). Hände, Gesicht und einzelne Gelenke danach mit set_pose.' },
              ...cameraProps,
            },
          },
        },
        select: { type: 'boolean', description: 'Die neuen Objekte im Editor auswählen (Standard: false – die Auswahl des Benutzers bleibt)' },
      },
    },
    annotations: WRITE,
  },
  {
    name: 'update_objects',
    title: 'Objekte ändern',
    description:
      'Ändert Eigenschaften vorhandener Objekte – alle Angaben eines Aufrufs bilden einen Rückgängig-Schritt: Name, Position (oder floor_position), Drehung, Skalierung, Sichtbarkeit, Sperre, Elternobjekt, Abmessungen (params), Material, Licht (light), Körperbau einer Figur (figure) und Clip-Wiedergabe eines importierten Modells (clip). Nicht genannte Eigenschaften bleiben unverändert. Ist ein Kanal animiert (position, rotation, scale, intensity), setzt die Änderung einen Keyframe am aktuellen Frame. Posen ändert set_pose, Kameras set_camera.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['updates'],
      properties: {
        updates: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id'],
            properties: { id: { type: 'string', minLength: 1, description: ID_HINT }, ...objectProps },
          },
        },
      },
    },
    annotations: WRITE_IDEMPOTENT,
  },
  {
    name: 'delete_objects',
    title: 'Objekte löschen',
    description: 'Löscht Objekte samt ihren Unterobjekten und Keyframes aus der Szene (ein Rückgängig-Schritt). Gesperrte Objekte bleiben stehen und werden im Ergebnis genannt.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ids'],
      properties: { ids: idList(ID_HINT) },
    },
    annotations: DESTRUCTIVE,
  },
  {
    name: 'duplicate_objects',
    title: 'Objekte duplizieren',
    description: 'Kopiert Objekte samt Unterobjekten und Animation. Jede Kopie wird gegenüber der vorigen um offset verschoben; mit count entstehen mehrere Kopien in einer Reihe. Liefert die Kennungen der Kopien.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ids'],
      properties: {
        ids: idList(ID_HINT, 50),
        offset: vec3('Versatz je Kopie in Metern (Standard: [0.6, 0, 0.3])'),
        count: { type: 'integer', minimum: 1, maximum: 20, description: 'Anzahl der Kopien je Objekt (Standard: 1)' },
      },
    },
    annotations: WRITE,
  },
  {
    name: 'group_objects',
    title: 'Objekte gruppieren',
    description: 'Fasst Objekte in einer neuen Gruppe zusammen; ihre Lage in der Szene bleibt erhalten. Die Gruppe lässt sich danach als Ganzes bewegen, ausblenden oder als Maskenebene verwenden.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ids'],
      properties: { ids: idList(ID_HINT), name: { type: 'string', minLength: 1, maxLength: 120 } },
    },
    annotations: WRITE,
  },
  {
    name: 'ungroup_objects',
    title: 'Gruppierung aufheben',
    description: 'Löst Gruppen auf: Die enthaltenen Objekte rücken eine Ebene nach oben und behalten ihre Lage in der Szene.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ids'],
      properties: { ids: idList('Kennungen oder Namen der Gruppen') },
    },
    annotations: WRITE,
  },
  {
    name: 'select_objects',
    title: 'Auswahl und Ansicht setzen',
    description:
      'Wählt Objekte im Editor aus (leere Liste hebt die Auswahl auf) – so sieht der Benutzer, wovon die Rede ist. Zusätzlich lässt sich die Editoransicht auf die Auswahl richten (focus), zwischen freier Editoransicht und Blick durch die Ausgabekamera wechseln (view) und der Pose-Modus schalten. Ändert das Projekt nicht.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ids: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 100, description: ID_HINT },
        focus: { type: 'boolean', description: 'Editoransicht auf die Auswahl richten' },
        view: { type: 'string', enum: ['editor', 'camera'], description: 'editor = freie Ansicht, camera = Blick durch die Ausgabekamera' },
        pose_mode: { type: 'boolean', description: 'Pose-Modus für die gewählte Figur ein- oder ausschalten' },
      },
    },
    annotations: WRITE_IDEMPOTENT,
    readOnly: true,
  },

  // ------------------------------------------------------------------------------------------
  // Szene
  // ------------------------------------------------------------------------------------------
  {
    name: 'update_scene',
    title: 'Szene einstellen',
    description:
      'Ändert projektweite Einstellungen: Projektname, Ausgabegröße (Breite, Höhe, Seitenverhältnis der exportierten Bilder), Hintergrund, Boden, Grundlicht und Darstellung (Qualität, Ton-Modus, Tonwerte, Belichtung, Schatten). Nicht genannte Werte bleiben unverändert.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project_name: { type: 'string', minLength: 1, maxLength: 120 },
        output: {
          type: 'object',
          additionalProperties: false,
          description: 'Größe der exportierten Bilder in Pixeln',
          properties: {
            width: { type: 'integer', minimum: 16, maximum: 8192 },
            height: { type: 'integer', minimum: 16, maximum: 8192 },
            aspect: { type: 'string', enum: ['16:9', '9:16', '1:1', 'custom'], description: 'Ohne width und height wählt der Editor eine passende Vorgabe (z. B. 1280 × 720)' },
          },
        },
        background: {
          type: 'object',
          additionalProperties: false,
          properties: {
            mode: { type: 'string', enum: ['color', 'gradient'] },
            color: colorSchema('Hintergrundfarbe'),
            color_top: colorSchema('Verlauf oben'),
            color_bottom: colorSchema('Verlauf unten'),
          },
        },
        ground: {
          type: 'object',
          additionalProperties: false,
          properties: {
            mode: { type: 'string', enum: ['solid', 'shadow', 'none'], description: 'solid = sichtbarer Boden, shadow = unsichtbarer Schattenfänger, none = kein Boden' },
            color: colorSchema('Bodenfarbe'),
            roughness: { type: 'number', minimum: 0, maximum: 1 },
            size: { type: 'number', minimum: 2, maximum: 400, description: 'Kantenlänge in Metern' },
          },
        },
        lighting: {
          type: 'object',
          additionalProperties: false,
          description: 'Grundlicht der Szene (zusätzlich zu den Lichtobjekten)',
          properties: {
            studio_intensity: { type: 'number', minimum: 0, maximum: 4, description: 'Weiches Umgebungslicht und Reflexionen' },
            ambient_intensity: { type: 'number', minimum: 0, maximum: 4, description: 'Gleichmäßiges Licht von oben und unten' },
            ambient_sky: colorSchema('Lichtfarbe von oben'),
            ambient_ground: colorSchema('Lichtfarbe von unten'),
          },
        },
        render: {
          type: 'object',
          additionalProperties: false,
          properties: {
            quality: { type: 'string', enum: ['draft', 'standard', 'high'] },
            display_mode: { type: 'string', enum: ['original', 'clay'], description: 'clay = alle Objekte in neutralem Ton-Material' },
            clay_color: colorSchema('Tonfarbe'),
            tone_mapping: { type: 'string', enum: ['neutral', 'aces', 'agx', 'none'] },
            exposure: { type: 'number', minimum: 0.05, maximum: 8 },
            shadows: { type: 'boolean' },
            contact_shadows: { type: 'boolean' },
          },
        },
      },
    },
    annotations: WRITE_IDEMPOTENT,
  },

  // ------------------------------------------------------------------------------------------
  // Posen
  // ------------------------------------------------------------------------------------------
  {
    name: 'set_pose',
    title: 'Figur posieren',
    description:
      'Setzt die Pose einer Standardfigur im aktuellen Frame: Vorlage (preset), einzelne Gelenke (joints, Euler-Winkel in Grad relativ zur T-Pose), Beckenverschiebung, Fingerhaltung (hands), Gesichtsausdruck (face), Spiegeln und Bodenkontakt. Reihenfolge der Anwendung: preset, joints, root_offset, hands, face, symmetrize, mirror, ground. Bei importierten Modellen mit Skelett dreht bones einzelne Knochen. Ist die Pose animiert, entsteht ein Keyframe am aktuellen Frame; Keyframes an anderen Frames setzt set_keyframes. Zum Platzieren von Händen und Füßen an einem Punkt im Raum dient move_limb. Liefert die neue Pose.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1, description: `${ID_HINT} (Figur oder importiertes Modell mit Skelett)` },
        ...poseProps,
        bones: bonesSchema,
        reset_bones: { type: 'boolean', description: 'Importiertes Modell: alle manuellen Knochendrehungen entfernen (vor bones)' },
      },
    },
    annotations: WRITE_IDEMPOTENT,
  },
  {
    name: 'move_limb',
    title: 'Hand, Fuß oder Becken bewegen',
    description:
      'Bewegt eine Hand oder einen Fuß einer Standardfigur per inverser Kinematik an einen Punkt in Weltkoordinaten – Schulter und Ellbogen bzw. Hüfte und Knie folgen. limb = pelvis verschiebt das Becken (mit keep_feet bleiben die Füße stehen und die Beine beugen sich). Liegt der Punkt außerhalb der Reichweite, streckt sich die Gliedmaße so weit wie möglich; das Ergebnis nennt die erreichte Position und den verbleibenden Abstand. Die Weltpositionen der Gelenke stehen in get_objects.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'limb', 'position'],
      properties: {
        id: { type: 'string', minLength: 1, description: `${ID_HINT} der Figur` },
        limb: { type: 'string', enum: ['hand_l', 'hand_r', 'foot_l', 'foot_r', 'pelvis'], description: 'Links und rechts meinen die Körperseite der Figur' },
        position: vec3('Zielpunkt in Weltkoordinaten (Meter); mit relative: Verschiebung gegenüber der aktuellen Lage'),
        relative: { type: 'boolean', description: 'position als Verschiebung statt als Zielpunkt deuten' },
        keep_feet: { type: 'boolean', description: 'Nur limb = pelvis: Füße an ihrem Platz halten' },
      },
    },
    annotations: WRITE_IDEMPOTENT,
  },

  // ------------------------------------------------------------------------------------------
  // Kameras
  // ------------------------------------------------------------------------------------------
  {
    name: 'set_camera',
    title: 'Kamera einstellen',
    description:
      'Stellt eine Kamera ein: Standort, Zielpunkt (target) oder Objekt, auf das sie blickt (look_at_id), Sichtfeld bzw. Brennweite, Rollen, Projektion und Sichtweite. Ohne id gilt die Ausgabekamera. make_active macht die Kamera zur Ausgabekamera, look_through zeigt ihren Blick im Editor, from_editor_view übernimmt Standort und Blickrichtung der freien Editoransicht. Sind Standort, Ziel oder Sichtfeld animiert, entsteht ein Keyframe am aktuellen Frame. Neue Kameras legt add_objects an (kind = camera); Kamerafahrten entstehen mit set_keyframes.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', minLength: 1, description: `${ID_HINT} der Kamera; ohne Angabe die Ausgabekamera` },
        position: vec3('Standort der Kamera in Weltkoordinaten (Meter)'),
        rotation_deg: vec3('Nur ohne Zielpunkt: Drehung als Euler-Winkel in Grad. Die Kamera blickt entlang ihrer lokalen −Z-Achse.'),
        ...cameraProps,
        look_through: { type: 'boolean', description: 'Im Editor durch diese Kamera blicken (macht sie zur Ausgabekamera)' },
        from_editor_view: { type: 'boolean', description: 'Standort und Blickrichtung der freien Editoransicht übernehmen' },
      },
    },
    annotations: WRITE_IDEMPOTENT,
  },

  // ------------------------------------------------------------------------------------------
  // Animation
  // ------------------------------------------------------------------------------------------
  {
    name: 'get_animation',
    title: 'Animation lesen',
    description:
      'Liest die Timeline (Dauer, Bilder pro Sekunde, Anzahl der Frames, aktueller Frame, Schleife) und die Keyframes: je Objekt und Kanal die Frames mit Übergangsart, mit include_values auch die Werte. Bei importierten Modellen zusätzlich die Clip-Wiedergabe. Ohne ids kommen alle animierten Objekte.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ids: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 100, description: ID_HINT },
        include_values: { type: 'boolean', description: 'Werte der Keyframes mit ausgeben (Posen als Gelenkwinkel)' },
      },
    },
    annotations: READ,
    readOnly: true,
  },
  {
    name: 'set_timeline',
    title: 'Timeline einstellen',
    description:
      'Stellt die Timeline ein und steuert die Wiedergabe: Dauer in Sekunden, Bilder pro Sekunde, Schleife, aktueller Frame (frame), Wiedergabe starten oder anhalten (playing) und Auto-Key. Die Sequenz umfasst die Frames 0 bis Dauer × Bildrate − 1. Vorhandene Keyframes behalten ihren Zeitpunkt in Sekunden.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        duration_s: { type: 'number', minimum: 0.04, maximum: 600 },
        fps: { type: 'number', minimum: 1, maximum: 120 },
        loop: { type: 'boolean' },
        frame: { type: 'integer', minimum: 0, description: 'Zu diesem Frame springen' },
        playing: { type: 'boolean' },
        auto_key: { type: 'boolean', description: 'Auto-Key des Editors: Änderungen des Benutzers setzen automatisch Keyframes' },
      },
    },
    annotations: WRITE_IDEMPOTENT,
  },
  {
    name: 'set_keyframes',
    title: 'Keyframes setzen',
    description:
      'Setzt Keyframes – alle Einträge eines Aufrufs bilden einen Rückgängig-Schritt. Jeder Eintrag nennt Objekt und Frame und entweder Werte (position, rotation_deg, scale, fov_deg oder focal_length_mm, target, intensity, pose, bones) oder mit channels die Kanäle, deren aktueller Wert an diesem Frame festgehalten wird. Zwischen Keyframes überblendet der Editor; interpolation legt den Übergang zum nächsten Keyframe fest. Beispiel Kamerafahrt: zwei Einträge für dieselbe Kamera mit position bei Frame 0 und Frame 72. Beispiel Bewegung einer Figur: position bei Frame 0 und 48, dazu pose mit preset walk. pose-Angaben wirken auf die Pose, die an diesem Frame gilt. Frames jenseits des Endes verlängern die Timeline nicht – vorher set_timeline aufrufen.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['keyframes'],
      properties: {
        keyframes: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'frame'],
            properties: {
              id: { type: 'string', minLength: 1, description: ID_HINT },
              frame: { type: 'integer', minimum: 0 },
              position: vec3('Position des Ursprungs in Metern, bezogen auf das Elternobjekt'),
              rotation_deg: vec3('Euler-Winkel in Grad (bei Kameras mit Zielpunkt nicht verfügbar – dort target verwenden)'),
              scale: objectProps.scale,
              fov_deg: cameraProps.fov_deg,
              focal_length_mm: cameraProps.focal_length_mm,
              target: vec3('Kamera: Zielpunkt in Weltkoordinaten'),
              intensity: { type: 'number', minimum: 0, maximum: 5000, description: 'Licht: Stärke' },
              pose: { type: 'object', description: 'Figur: dieselben Angaben wie bei set_pose (preset, joints, root_offset, hands, face, symmetrize, mirror, ground, respect_limits)' },
              bones: bonesSchema,
              channels: { type: 'array', items: { type: 'string', enum: CHANNELS }, uniqueItems: true, description: 'Aktuellen Wert dieser Kanäle an diesem Frame festhalten' },
              interpolation: { type: 'string', enum: ['linear', 'smooth', 'spline', 'step', 'bezier'], description: 'Übergang zum nächsten Keyframe: smooth = weich an- und abbremsen (Standard), linear, spline = runde Bahn über mehrere Keyframes, step = Sprung, bezier = mit ease frei geformt' },
              ease: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: 'Nur interpolation = bezier: Kurve [x1, y1, x2, y2] wie bei CSS cubic-bezier' },
            },
          },
        },
        go_to_frame: { type: 'integer', minimum: 0, description: 'Danach zu diesem Frame springen (Standard: der aktuelle Frame bleibt)' },
      },
    },
    annotations: WRITE_IDEMPOTENT,
  },
  {
    name: 'delete_keyframes',
    title: 'Keyframes löschen',
    description:
      'Löscht Keyframes eines Objekts: ohne weitere Angabe die gesamte Animation, mit channels nur diese Kanäle, mit frames nur die Keyframes an diesen Frames. Verliert ein Kanal seinen letzten Keyframe, bleibt der gerade sichtbare Wert als fester Wert stehen.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1, description: ID_HINT },
        channels: { type: 'array', items: { type: 'string', enum: CHANNELS }, uniqueItems: true, minItems: 1 },
        frames: { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 1, maxItems: 500 },
      },
    },
    annotations: DESTRUCTIVE,
  },

  // ------------------------------------------------------------------------------------------
  // Export
  // ------------------------------------------------------------------------------------------
  {
    name: 'get_export_settings',
    title: 'Exporteinstellungen lesen',
    description:
      'Liest die Exporteinstellungen des Projekts (Durchläufe, Frame-Bereich, Kameras, Tiefe, Pose, Masken, Linien, Canny, Video) und den daraus folgenden Plan: Frames, Bildgröße, Ausgabeordner, Zahl der Dateien sowie Hindernisse und Hinweise.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    annotations: READ,
    readOnly: true,
  },
  {
    name: 'update_export_settings',
    title: 'Exporteinstellungen ändern',
    description:
      'Ändert die Exporteinstellungen des Projekts; nicht genannte Werte bleiben unverändert. passes ersetzt die Liste der eingeschalteten Durchläufe. Die Bildgröße gehört zur Szene (update_scene, output). Liefert Einstellungen und Plan wie get_export_settings.',
    inputSchema: { type: 'object', additionalProperties: false, properties: exportSettingsProps },
    annotations: WRITE_IDEMPOTENT,
  },
  {
    name: 'render_preview',
    title: 'Vorschaubild rendern',
    description:
      'Rendert Bilder der Szene und gibt sie direkt zurück – zum Prüfen von Bildaufbau, Posen und Referenzbildern. passes wählt die Durchläufe (Standard: rgb); frame den Frame (Standard: der aktuelle). view bestimmt den Blick: camera = Ausgabekamera bzw. camera_id (Standard), overview = schräg von oben auf die ganze Szene, top, front, back, left, right = orthografische Ansichten der ganzen Szene; custom_view setzt einen eigenen Standort. Die Ansichten außer camera dienen nur der Kontrolle und ändern das Projekt nicht. Die Bilder entstehen mit demselben Exporter wie der Export, verkleinert auf max_side.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        passes: { type: 'array', items: { type: 'string', enum: PASSES }, uniqueItems: true, minItems: 1, maxItems: 4, description: 'Standard: ["rgb"]' },
        frame: { type: 'integer', minimum: 0 },
        camera_id: { type: 'string', description: `${ID_HINT} einer Kamera (nur view = camera)` },
        view: { type: 'string', enum: PREVIEW_VIEWS },
        custom_view: {
          type: 'object',
          additionalProperties: false,
          required: ['position', 'target'],
          description: 'Eigener Blick, unabhängig von den Kameras der Szene',
          properties: { position: vec3('Standort'), target: vec3('Blickziel'), fov_deg: { type: 'number', minimum: 1, maximum: 150 } },
        },
        max_side: { type: 'integer', minimum: 128, maximum: 1536, description: 'Längere Bildseite in Pixeln (Standard: 768)' },
      },
    },
    annotations: READ,
    readOnly: true,
    timeoutMs: 120_000,
  },
  {
    name: 'run_export',
    title: 'Referenzbilder exportieren',
    description:
      'Startet den Export mit den Einstellungen des Projekts (für diesen Lauf lassen sich passes, range und cameras abweichend angeben). target = folder schreibt die Dateien in einen neuen Ordner im Exportverzeichnis des Servers und liefert dessen Pfad; target = comfyui überträgt sie über das Custom-Node-Paket „Previs Bridge“ direkt an ComfyUI (Adresse und Kanal wie im Editor eingestellt). Der Aufruf wartet bis zu wait_seconds auf das Ende; dauert der Export länger, kommt status = running zurück – dann mit get_export_status weiter abfragen. Es läuft immer nur ein Export.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        target: { type: 'string', enum: ['folder', 'comfyui'], description: 'Standard: folder' },
        passes: exportSettingsProps.passes,
        range: exportSettingsProps.range,
        cameras: exportSettingsProps.cameras,
        folder_name: { type: 'string', minLength: 1, maxLength: 80, description: 'Nur target = folder: Name des Zielordners (Standard: Projektname und Zeitstempel)' },
        run_workflow: { type: 'boolean', description: 'Nur target = comfyui: nach dem Senden den in ComfyUI geöffneten Workflow ausführen lassen (Standard: wie im Editor eingestellt)' },
        wait_seconds: { type: 'integer', minimum: 0, maximum: 100, description: 'So lange auf das Ende warten (Standard: 40)' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    readOnly: true,
    timeoutMs: 130_000,
  },
  {
    name: 'get_export_status',
    title: 'Stand des Exports abfragen',
    description:
      'Liefert den Stand des laufenden oder zuletzt beendeten Exports, der über run_export gestartet wurde: status (running, done, cancelled, error), Fortschritt in Frames, Zielordner, Dateien und Zusammenfassung. Mit wait_seconds wartet der Aufruf so lange auf das Ende.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { wait_seconds: { type: 'integer', minimum: 0, maximum: 100, description: 'Standard: 0' } },
    },
    annotations: READ,
    readOnly: true,
    timeoutMs: 130_000,
  },
  {
    name: 'cancel_export',
    title: 'Export abbrechen',
    description: 'Bricht den laufenden Export ab. Ein angefangener Ordner wird entfernt; eine angefangene Übertragung an ComfyUI wird verworfen.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    annotations: WRITE_IDEMPOTENT,
    readOnly: true,
  },

  // ------------------------------------------------------------------------------------------
  // Verlauf und Projekt
  // ------------------------------------------------------------------------------------------
  {
    name: 'undo',
    title: 'Rückgängig',
    description: 'Macht die letzten Änderungen am Projekt rückgängig – eigene wie die des Benutzers – und nennt, was zurückgenommen wurde. Jeder ändernde Werkzeugaufruf ist genau ein Schritt.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { steps: { type: 'integer', minimum: 1, maximum: 50, description: 'Standard: 1' } } },
    annotations: WRITE,
  },
  {
    name: 'redo',
    title: 'Wiederholen',
    description: 'Stellt rückgängig gemachte Änderungen wieder her.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { steps: { type: 'integer', minimum: 1, maximum: 50, description: 'Standard: 1' } } },
    annotations: WRITE,
  },
  {
    name: 'new_project',
    title: 'Neues Projekt',
    description:
      'Ersetzt das geöffnete Projekt: starter = leere Szene mit Studiolicht und Kamera (Standard), empty = ganz leer, sample = Beispielszene mit drei Figuren und Kamerafahrt. Der Verlauf beginnt neu. Enthält das aktuelle Projekt ungespeicherte Änderungen, ist discard_changes: true nötig – vorher beim Benutzer nachfragen oder mit save_project sichern.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        template: { type: 'string', enum: ['starter', 'empty', 'sample'] },
        name: { type: 'string', minLength: 1, maxLength: 120, description: 'Projektname' },
        discard_changes: { type: 'boolean', description: 'Ungespeicherte Änderungen verwerfen' },
      },
    },
    annotations: DESTRUCTIVE,
  },
  {
    name: 'save_project',
    title: 'Projekt speichern',
    description:
      'Speichert das geöffnete Projekt samt importierten Modellen als .previs-Datei im Projektordner des Servers und liefert den Pfad. Eine vorhandene Datei gleichen Namens wird nur mit overwrite: true ersetzt.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        file_name: { type: 'string', minLength: 1, maxLength: 100, description: 'Dateiname ohne Ordner (Standard: Projektname); die Endung .previs wird ergänzt' },
        overwrite: { type: 'boolean' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    readOnly: true,
    timeoutMs: 120_000,
  },
  {
    name: 'open_project',
    title: 'Projekt öffnen',
    description:
      'Öffnet eine .previs-Datei aus dem Projektordner des Servers (die vorhandenen Dateien nennt get_status). Das geöffnete Projekt wird ersetzt; bei ungespeicherten Änderungen ist discard_changes: true nötig.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['file_name'],
      properties: {
        file_name: { type: 'string', minLength: 1, maxLength: 100, description: 'Dateiname im Projektordner, mit oder ohne Endung .previs' },
        discard_changes: { type: 'boolean', description: 'Ungespeicherte Änderungen verwerfen' },
      },
    },
    annotations: DESTRUCTIVE,
    timeoutMs: 120_000,
  },
];

export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

/** Kurze Gebrauchsanleitung, die der Server jedem Client beim Verbinden mitgibt. */
export const SERVER_INSTRUCTIONS = [
  // Der erste Absatz steht für sich: Manche Clients werten nur den Anfang der Anleitung aus (ChatGPT: die ersten 512 Zeichen).
  'Previs Studio ist ein 3D-Editor für Previsualisierung: Szenen aus Figuren, Requisiten, Licht und Kameras aufbauen, animieren und als Referenzbilder (RGB, Depth, Pose, Masken, Konturen) für KI-Videogenerierung exportieren. Die Werkzeuge steuern den im Browser geöffneten Editor; Änderungen sind dort sofort sichtbar und lassen sich rückgängig machen. Zuerst get_scene aufrufen, nach Änderungen das Ergebnis mit render_preview ansehen. Einheiten: Meter, Grad, Frames; Y zeigt nach oben, der Boden ist y = 0.',
  'Figuren blicken ohne Drehung nach +Z, ihre linke Seite liegt bei +X. Drehungen sind Euler-Winkel X, Y, Z; beim Lesen kann dieselbe Drehung in gleichwertigen Winkeln erscheinen (etwa [180, 10, 180] statt [0, 170, 0]).',
  'Ablauf: zuerst get_scene (bei Verbindungsproblemen get_status), Einzelheiten mit get_objects, Möglichkeiten mit list_catalog. Vorschaubilder: view overview für die Übersicht, camera für das Bild der Ausgabekamera.',
  'Objekte werden über ihre id oder ihren eindeutigen Namen angesprochen. Meldet ein Werkzeug, dass kein Editor verbunden ist: Der Benutzer muss Previs Studio im Browser öffnen und dort unter „Projekt → KI-Anbindung (MCP)“ die Verbindung einschalten.',
].join('\n');
