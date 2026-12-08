import type { CameraNode, ExportSettings, ProjectDoc, Quat, Vec3 } from '../core/types';
import { APP_VERSION } from '../core/types';
import { orderedNodeIds } from '../core/document';
import { SENSOR_HEIGHT_MM, fovToFocalLength } from '../core/math';
import { frameFileName } from '../core/timeline';
import {
  OPENPOSE_COLORS,
  OPENPOSE_FACE_CONTOUR_COUNT,
  OPENPOSE_FACE_POINT_COLOR,
  OPENPOSE_FACE_POINT_COUNT,
  OPENPOSE_FACE_POINT_RATIO,
  OPENPOSE_HAND_EDGES,
  OPENPOSE_HAND_LINE_RATIO,
  OPENPOSE_HAND_POINT_COLOR,
  OPENPOSE_HAND_POINT_COUNT,
  OPENPOSE_HAND_POINT_NAMES,
  OPENPOSE_HAND_POINT_RATIO,
  OPENPOSE_KEYPOINT_NAMES,
  OPENPOSE_LIMBS,
  OPENPOSE_LIMB_BRIGHTNESS,
  OPENPOSE_REF_SHORT_SIDE,
  OPENPOSE_REF_STICK,
  handEdgeColor,
  stickHalfWidth,
} from './openpose';
import { LINE_REF_SHORT_SIDE, lineSupersampling, lineWidthPx } from './edges';
import { METADATA_FILE, PASS_FOLDERS, README_FILE, VIDEO_FOLDER, type ExportPlan, type ObjectIdEntry } from './plan';

/** Schema-Version der Datei metadata.json. Erhöht sich bei inkompatiblen Änderungen. */
export const EXPORT_SCHEMA_VERSION = 1;
export const EXPORT_FORMAT = 'previs-studio-export';
/** Kennung der Übersicht eines Pakets mit mehreren Kameras (metadata.json im obersten Ordner). */
export const EXPORT_INDEX_FORMAT = 'previs-studio-export-index';

/** Stellung einer Kamera in einem Export mit mehreren Kameras. */
export interface CameraSetInfo {
  /** Ordner der Kamera im Paket. */
  folder: string;
  /** Laufende Nummer ab 1 in der Reihenfolge des Szenenbaums. */
  position: number;
  /** Anzahl der Kameras des Exports. */
  count: number;
}

/** Zustand der Ausgabekamera in einem exportierten Frame (Weltkoordinaten). */
export interface CameraFrameState {
  frame: number;
  time: number;
  position: Vec3;
  /** Ausrichtung als Quaternion [x, y, z, w]; die Kamera blickt entlang ihrer lokalen −Z-Achse. */
  quaternion: Quat;
  /** Vertikaler Bildwinkel in Grad (nur perspektivisch). */
  fovVertical: number;
  /** Sichtbare Bildhöhe in Metern (nur orthografisch). */
  orthoHeight: number;
}

export interface PosePersonInfo {
  id: string;
  name: string;
  source: 'mannequin' | 'asset';
  /** Nase, Augen und Ohren sind geschätzt statt gemessen (importierte Modelle). */
  faceEstimated: boolean;
  /** Die Person liefert Hand- bzw. Gesichtspunkte. */
  hands: boolean;
  face: boolean;
}

/** Eine geschriebene Videodatei des Exports. */
export interface VideoFileInfo {
  /** Pfad im Paket, z. B. "video/rgb.mp4". */
  file: string;
  /** Durchlauf und Ordner der Bildfolge, aus der das Video entstanden ist. */
  pass: string;
  folder: string;
  container: 'mp4' | 'webm';
  /** Kurzname des Codecs: avc (H.264), vp9 oder vp8. */
  codec: string;
  mimeType: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  bytes: number;
}

export interface MetadataInput {
  doc: ProjectDoc;
  settings: ExportSettings;
  plan: ExportPlan;
  /** Geschriebene Vorschauvideos (leer, wenn keine verlangt waren). */
  videos?: VideoFileInfo[];
  camera: CameraNode;
  cameraFrames: CameraFrameState[];
  objectIds: ObjectIdEntry[];
  posePeople: PosePersonInfo[];
  createdAt: string;
  /** Anzahl und Größe der geschriebenen Dateien (ohne metadata.json selbst). */
  files: { count: number; bytes: number };
  /**
   * Nur bei einem Export mit mehreren Kameras: Die Datei beschreibt dann den Ordner einer Kamera;
   * alle Pfade gelten relativ zu diesem Ordner.
   */
  cameraSet?: CameraSetInfo;
}

/** Eine Kamera in der Übersicht eines Pakets mit mehreren Kameras. */
export interface IndexCamera {
  id: string;
  name: string;
  folder: string;
  /** Die Kamera im ersten exportierten Frame. */
  node: CameraNode;
  /** Videos dieser Kamera; Pfade relativ zu ihrem Ordner. */
  videos: VideoFileInfo[];
  /** Anzahl und Größe aller Dateien im Ordner der Kamera. */
  files: { count: number; bytes: number };
}

export interface IndexInput {
  doc: ProjectDoc;
  settings: ExportSettings;
  plan: ExportPlan;
  cameras: IndexCamera[];
  createdAt: string;
  /** Anzahl und Größe aller geschriebenen Dateien (ohne die Übersicht selbst). */
  files: { count: number; bytes: number };
}

const r = (v: number, digits = 6): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

export function depthFormula(settings: ExportSettings['depth']): string {
  const max = settings.bitDepth === 16 ? 65535 : 255;
  const t =
    settings.curve === 'inverse'
      ? 't = (1/z − 1/far) / (1/near − 1/far)   [1 bei near, 0 bei far]'
      : 't = 1 − (z − near) / (far − near)       [1 bei near, 0 bei far]';
  const v = settings.invert ? `wert = round((1 − t) · ${max})` : `wert = round(t · ${max})`;
  return `z = Abstand entlang der Kameraachse in Metern, auf [near, far] begrenzt; ${t}; ${v}`;
}

/** Baut den Inhalt von metadata.json. Reine Funktion ohne Zugriff auf Renderer oder Uhr. */
export function buildMetadata(input: MetadataInput): Record<string, unknown> {
  const { doc, settings, plan, camera } = input;
  const frames = plan.frames;
  const first = frames[0] ?? 0;
  const last = frames[frames.length - 1] ?? 0;
  const maxDepth = settings.depth.bitDepth === 16 ? 65535 : 255;
  // Beim reinen Video-Export gibt es keine Bildfolgen; die Beschreibung der Durchläufe gilt dann für die Videobilder.
  const pattern = (folder: string, ext = 'png'): string | null => (plan.writeImages ? `${folder}/frame_%06d.${ext}` : null);
  const videos = input.videos ?? [];
  const enabled = new Set(plan.outputs.map((o) => o.pass));
  const passes: Record<string, unknown> = {};

  if (enabled.has('rgb')) {
    passes.rgb = {
      folder: PASS_FOLDERS.rgb,
      files: pattern(PASS_FOLDERS.rgb),
      channels: settings.rgb.transparentBackground ? 'RGBA' : 'RGB',
      bitDepth: 8,
      colorSpace: 'sRGB',
      toneMapping: doc.render.toneMapping,
      exposure: doc.render.exposure,
      displayMode: doc.render.displayMode,
      transparentBackground: settings.rgb.transparentBackground,
      alpha: settings.rgb.transparentBackground ? 'nicht vormultipliziert (straight alpha)' : null,
      description: 'Farbbild mit Materialien, Licht und Schatten; ohne Raster, Gizmos, Auswahlkonturen und Symbole.',
    };
  }
  if (enabled.has('depth')) {
    passes.depth = {
      folder: PASS_FOLDERS.depth,
      files: pattern(PASS_FOLDERS.depth),
      channels: 'Graustufen',
      bitDepth: settings.depth.bitDepth,
      near: r(settings.depth.near),
      far: r(settings.depth.far),
      unit: 'Meter',
      measure: 'planare Tiefe: Abstand entlang der Kameraachse (nicht die Strecke zum Kamerapunkt)',
      curve: settings.depth.curve,
      nearIs: settings.depth.invert ? 'dunkel' : 'hell',
      farIs: settings.depth.invert ? 'hell' : 'dunkel',
      valueAtNear: settings.depth.invert ? 0 : maxDepth,
      valueAtFar: settings.depth.invert ? maxDepth : 0,
      backgroundValue: settings.depth.invert ? maxDepth : 0,
      background: 'Hintergrund und alles jenseits von far erhalten den Wert für far; alles näher als near den Wert für near.',
      formula: depthFormula(settings.depth),
      includeGround: settings.depth.includeGround,
      ground: groundNote(doc, settings.depth.includeGround),
      scaling: 'für alle Frames identisch (feste Grenzen near/far, keine Normalisierung je Bild)',
      description: 'Ohne Beleuchtung, Tonemapping, Kantenglättung oder Farbkorrektur.',
    };
  }
  if (enabled.has('pose')) {
    const stick = stickHalfWidth(plan.width, plan.height, settings.pose.lineScale);
    const facePoints = settings.pose.pupils ? OPENPOSE_FACE_POINT_COUNT : OPENPOSE_FACE_CONTOUR_COUNT;
    passes.pose = {
      folder: PASS_FOLDERS.pose,
      files: pattern(PASS_FOLDERS.pose),
      channels: 'RGB',
      bitDepth: 8,
      topology: 'OpenPose BODY_18 (COCO-18)',
      keypoints: OPENPOSE_KEYPOINT_NAMES.map((name, index) => ({ index, name, color: OPENPOSE_COLORS[index] })),
      limbs: OPENPOSE_LIMBS.map(([from, to], index) => ({
        index,
        from,
        to,
        color: OPENPOSE_COLORS[index].map((c) => Math.round(c * OPENPOSE_LIMB_BRIGHTNESS)),
      })),
      sides: '"right"/"left" bezeichnen die Körperseite der Figur, nicht die Bildseite.',
      coordinates: 'Pixel; Ursprung obere linke Bildecke, x nach rechts, y nach unten; Mitte des ersten Pixels bei (0.5, 0.5).',
      drawing: {
        background: [0, 0, 0],
        stickHalfWidthPx: r(stick, 3),
        rule: `Halbe Linienbreite und Punktradius = ${OPENPOSE_REF_STICK} px · (kurze Bildseite / ${OPENPOSE_REF_SHORT_SIDE}) · Linienstärke`,
        lineScale: settings.pose.lineScale,
        limbs: 'gefüllte Ellipse zwischen zwei Punkten mit 60 % der Farbhelligkeit',
        points: 'gefüllter Kreis in voller Farbhelligkeit, über den Verbindungen',
        order:
          'zuerst alle Verbindungen aller Personen, danach alle Körperpunkte: Personen in der Reihenfolge der Liste people, je Person nach Index. Darüber je Person linke Hand, rechte Hand (jeweils Verbindungen, dann Punkte) und Gesicht. Später gezeichnete Punkte überdecken frühere, wenn sie enger als der Punktradius beieinanderliegen – der blaue Handgelenkpunkt der Hand liegt deshalb über dem Körperpunkt des Handgelenks.',
      },
      hands: settings.pose.hands
        ? {
            topology: 'OpenPose HAND_21',
            pointsPerHand: OPENPOSE_HAND_POINT_COUNT,
            keypoints: OPENPOSE_HAND_POINT_NAMES.map((name, index) => ({ index, name })),
            edges: OPENPOSE_HAND_EDGES.map(([from, to], index) => ({ index, from, to, color: handEdgeColor(index) })),
            pointColor: OPENPOSE_HAND_POINT_COLOR,
            lineWidthPx: r(Math.max(1, stick * OPENPOSE_HAND_LINE_RATIO), 3),
            pointRadiusPx: r(stick * OPENPOSE_HAND_POINT_RATIO, 3),
            description:
              'Je Hand 21 Punkte: 0 Handgelenk, danach je Finger vier Punkte vom Handteller zur Fingerspitze (Daumen, Zeigefinger, Mittelfinger, Ringfinger, kleiner Finger). Verbindungen als Linien im Farbverlauf von Rot (Daumen) bis Magenta (kleiner Finger), Punkte blau.',
          }
        : null,
      face: settings.pose.face
        ? {
            topology: settings.pose.pupils ? 'OpenPose FACE_70' : 'FACE_68 (ohne Pupillen, wie DWPose)',
            points: facePoints,
            pupils: settings.pose.pupils,
            groups: {
              contour: [0, 16],
              browRight: [17, 21],
              browLeft: [22, 26],
              noseBridge: [27, 30],
              noseBase: [31, 35],
              eyeRight: [36, 41],
              eyeLeft: [42, 47],
              lipsOuter: [48, 59],
              lipsInner: [60, 67],
              ...(settings.pose.pupils ? { pupilRight: [68, 68], pupilLeft: [69, 69] } : {}),
            },
            pointColor: OPENPOSE_FACE_POINT_COLOR,
            pointRadiusPx: r(stick * OPENPOSE_FACE_POINT_RATIO, 3),
            description:
              'Weiße Punkte ohne Verbindungen. Die Punkte folgen dem Gesichtsausdruck der Figur (Mund, Brauen, Lider, Blick). groups nennt je Gruppe den ersten und letzten Index.',
          }
        : null,
      occlusion: {
        rule: settings.pose.occlusion,
        description: {
          none: 'Kein Verdeckungstest: Alle Punkte im Bild werden gezeichnet.',
          face: 'Nur Nase, Augen, Ohren und die Gesichtspunkte werden auf Verdeckung geprüft (zeigt die Blickrichtung an). Körper- und Handpunkte werden immer gezeichnet.',
          all: 'Alle Punkte werden auf Verdeckung geprüft, auch die der Hände.',
        }[settings.pose.occlusion],
        test: 'Ein Punkt gilt als verdeckt, wenn die vorderste Oberfläche an seinem Bildpunkt um mehr als seine Toleranz (Abstand des Punkts zur Körperoberfläche) näher an der Kamera liegt.',
        faceAway:
          'Mit Verdeckungstest entfallen alle Gesichtspunkte einer Figur, deren Gesicht von der Kamera abgewandt ist (Winkel zwischen Blickrichtung des Kopfes und Richtung zur Kamera über etwa 101°) – auch Randpunkte, die am Kopfumriss frei liegen.',
      },
      states: {
        visible: 'im Bild und gezeichnet',
        outside: 'Projektion außerhalb des Bildes: nicht gezeichnet, Verbindungen laufen bis zum Bildrand',
        occluded: 'verdeckt: weder Punkt noch anliegende Verbindungen werden gezeichnet',
        behind: 'hinter der Kamera: nicht gezeichnet',
        missing: 'Punkt existiert für diese Figur nicht',
      },
      handsAndFace:
        'Hand- und Gesichtspunkte liefert die Standardfigur aus ihren Fingergelenken und ihrem Gesichtsausdruck. Importierte Modelle liefern Handpunkte, soweit ihre Fingerknochen zugeordnet sind, und keine Gesichtspunkte. Welche Person was enthält, steht in people (hands, face).',
      people: input.posePeople,
      json: plan.poseJson
        ? {
            folder: PASS_FOLDERS.poseJson,
            files: pattern(PASS_FOLDERS.poseJson, 'json'),
            format: `OpenPose-JSON in Pixeln: pose_keypoints_2d = [x, y, c] × 18${settings.pose.hands ? ', hand_left_keypoints_2d und hand_right_keypoints_2d = [x, y, c] × 21' : ''}${
              settings.pose.face ? `, face_keypoints_2d = [x, y, c] × ${facePoints}` : ''
            }; c = 1 sichtbar, sonst 0. Listen von Teilen, die eine Person nicht hat, sind leer. Zusatzblock "previs": alle Punkte samt Zustand und Tiefe.`,
          }
        : null,
    };
  }
  if (enabled.has('mask')) {
    passes.mask = {
      channels: 'Graustufen',
      bitDepth: 8,
      white: 'gewählte Objekte, soweit sie aus Sicht der Ausgabekamera sichtbar sind',
      black: 'alles andere – auch Objekte, die ein gewähltes Objekt verdecken',
      antialias: settings.mask.antialias,
      values: settings.mask.antialias ? 'Kanten geglättet (Zwischenwerte möglich)' : 'ausschließlich 0 und 255',
      assignment: 'Die Zuordnung Ebene → Objekt-IDs gilt unverändert für alle Frames.',
      layers: plan.maskLayers.map((layer) => ({
        id: layer.id,
        name: layer.name,
        folder: layer.folder,
        files: pattern(layer.folder),
        automatic: layer.automatic,
        nodeIds: layer.nodeIds,
        resolvedNodeIds: layer.resolvedIds,
        nodes: layer.nodeIds.map((id) => ({ id, name: doc.nodes[id]?.name ?? '' })),
      })),
    };
  }
  if (enabled.has('normal')) {
    passes.normal = {
      folder: PASS_FOLDERS.normal,
      files: pattern(PASS_FOLDERS.normal),
      channels: 'RGB',
      bitDepth: 8,
      space: 'Kameraraum (x rechts, y oben, z zum Betrachter)',
      encoding: 'rgb = normale · 0.5 + 0.5',
      background: [128, 128, 255],
      includeGround: settings.depth.includeGround,
      ground: groundNote(doc, settings.depth.includeGround),
    };
  }
  if (enabled.has('objectId')) {
    passes.objectId = {
      folder: PASS_FOLDERS.objectId,
      files: pattern(PASS_FOLDERS.objectId),
      channels: 'RGB',
      bitDepth: 8,
      background: [0, 0, 0],
      description:
        'Jedes Objekt erscheint einfarbig in seiner festen Farbe; Hintergrund und Boden schwarz; keine Kantenglättung. Eine deckende Bodenfläche verdeckt wie im Farbbild, was unter ihr liegt.',
      objects: input.objectIds,
    };
  }

  // Konturen und Lineart teilen sich Darstellung und Herkunft; sie unterscheiden sich nur im Inhalt.
  const lineBase = (folder: string): Record<string, unknown> => ({
    folder,
    files: pattern(folder),
    channels: 'Graustufen',
    bitDepth: 8,
    lines: settings.lines.invert ? 'dunkel auf hellem Grund' : 'hell auf dunklem Grund',
    lineValue: settings.lines.invert ? 0 : 255,
    backgroundValue: settings.lines.invert ? 255 : 0,
    values: 'Linien mit geglätteten Kanten (Zwischenwerte möglich)',
    lineWidthPx: r(lineWidthPx(plan.width, plan.height, settings.lines.width), 3),
    lineWidthSetting: settings.lines.width,
    lineWidthRule: `Linienstärke in Pixeln = Einstellung · (kurze Bildseite / ${LINE_REF_SHORT_SIDE}), mindestens 1`,
    source:
      'Aus Objekt-IDs, Tiefe und Normalen desselben Frames berechnet – unabhängig von Licht, Schatten, Farben und Texturen. Die Linie liegt auf dem Rand des jeweils vorderen Objekts.',
    sampling:
      lineSupersampling(plan.width, plan.height) === 2
        ? 'Kanten in doppelter Auflösung ermittelt, Linien beim Verkleinern geglättet'
        : 'Kanten in Ausgabeauflösung ermittelt (oberhalb von Full HD ohne Überabtastung)',
    ground: 'Der Boden erhält keine Linien und keinen Umriss; eine deckende Bodenfläche verdeckt wie im Farbbild, was unter ihr liegt.',
  });
  const innerText =
    'Überdeckungen innerhalb eines Objekts (Sprung in der Entfernung, der nicht zum Verlauf der Fläche passt); bei Standardfiguren zusätzlich die Grenzen zwischen Armen, Beinen und Rumpf';
  if (enabled.has('contour')) {
    passes.contour = {
      ...lineBase(PASS_FOLDERS.contour),
      content: ['Umriss jedes Objekts gegenüber dem Hintergrund und gegenüber anderen Objekten', ...(settings.lines.innerContours ? [innerText] : [])],
      innerContours: settings.lines.innerContours,
      description: 'Konturbild: Umrisse der Objekte' + (settings.lines.innerContours ? ' und innere Konturen.' : ', ohne Linien im Inneren.'),
    };
  }
  if (enabled.has('lineart')) {
    passes.lineart = {
      ...lineBase(PASS_FOLDERS.lineart),
      content: [
        'Umriss jedes Objekts gegenüber dem Hintergrund und gegenüber anderen Objekten',
        innerText,
        `Flächenknicke: Nachbarflächen, deren Normalen um mehr als ${r(settings.lines.creaseAngle, 2)}° voneinander abweichen`,
      ],
      creaseAngle: r(settings.lines.creaseAngle, 2),
      description: 'Linienzeichnung der Szene: Umrisse, innere Konturen und Kanten der Formen.',
    };
  }
  if (enabled.has('canny')) {
    const low = Math.floor(Math.min(settings.canny.low, settings.canny.high));
    const high = Math.floor(Math.max(settings.canny.low, settings.canny.high));
    passes.canny = {
      folder: PASS_FOLDERS.canny,
      files: pattern(PASS_FOLDERS.canny),
      channels: 'Graustufen',
      bitDepth: 8,
      values: 'ausschließlich 0 (keine Kante) und 255 (Kante), Linien ein Pixel breit, keine Kantenglättung',
      lowThreshold: low,
      highThreshold: high,
      method:
        'Canny-Verfahren wie cv2.Canny(bild, low, high) von OpenCV: Sobel-Ableitungen 3 × 3, Betrag als Summe der Beträge (L1), je Bildpunkt der Farbkanal mit dem größten Betrag, Unterdrückung der Nicht-Maxima, Hysterese mit beiden Schwellen.',
      source: 'Farbbild (RGB, 8 Bit, sRGB) desselben Frames in Ausgabeauflösung, immer mit deckendem Hintergrund – auch wenn das RGB-Bild transparent exportiert wird.',
      note: 'Anders als Konturen und Lineart hängt das Ergebnis von Licht, Schatten, Farben und Texturen ab.',
    };
  }

  return {
    format: EXPORT_FORMAT,
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generator: { name: 'Previs Studio', version: APP_VERSION },
    createdAt: input.createdAt,
    project: { id: doc.meta.id, name: doc.meta.name },
    resolution: { width: plan.width, height: plan.height },
    fps: plan.fps,
    frames: {
      count: frames.length,
      first,
      last,
      numbering: 'Die Zahl im Dateinamen ist die Frame-Nummer der Timeline (sechsstellig, ab 0).',
      fileNameExample: `${frameFileName(first)}.png`,
      timeOfFrame: 'zeit_in_sekunden = frame / fps',
      timeline: { duration: doc.timeline.duration, totalFrames: Math.max(1, Math.round(doc.timeline.duration * doc.timeline.fps)) },
    },
    timeRange: { start: r(first / plan.fps), end: r(last / plan.fps), durationIncludingLastFrame: r(frames.length / plan.fps) },
    timestamps: frames.map((frame) => ({ frame, time: r(frame / plan.fps) })),
    camera: {
      id: camera.id,
      name: camera.name,
      projection: camera.projection,
      fovVertical: camera.projection === 'perspective' ? r(camera.fov, 4) : null,
      focalLengthMm: camera.projection === 'perspective' ? r(fovToFocalLength(camera.fov), 3) : null,
      sensorHeightMm: SENSOR_HEIGHT_MM,
      focalLengthRule: 'brennweite = (sensorhöhe / 2) / tan(fovVertical / 2)',
      near: camera.near,
      far: camera.far,
      coordinateSystem: 'rechtshändig, Meter, Y nach oben; Kamera blickt entlang −Z, +Y ist oben',
      note: 'Die Angaben oben gelten für den ersten exportierten Frame; "frames" enthält den Zustand je Frame.',
      frames: input.cameraFrames.map((f) => ({
        frame: f.frame,
        time: r(f.time),
        position: f.position.map((v) => r(v)),
        quaternion: f.quaternion.map((v) => r(v, 8)),
        fovVertical: camera.projection === 'perspective' ? r(f.fovVertical, 4) : null,
        orthoHeight: camera.projection === 'orthographic' ? r(f.orthoHeight) : null,
      })),
    },
    passes,
    imageSequences: plan.writeImages,
    videos:
      videos.length > 0
        ? {
            note: 'Vorschauvideos sind verlustbehaftet komprimiert und für Sichtung und Weitergabe gedacht. Maßgebliche Referenz sind die Bildfolgen (PNG).',
            timing: 'Bild i der Sequenz (in Exportreihenfolge) liegt im Video bei i / fps Sekunden; das Video beginnt immer bei 0.',
            transparency: 'Videos haben keinen Alphakanal; transparente Bereiche erscheinen schwarz.',
            files: videos.map((v) => ({
              file: v.file,
              pass: v.pass,
              sourceFolder: v.folder,
              container: v.container,
              codec: v.codec,
              mimeType: v.mimeType,
              width: v.width,
              height: v.height,
              fps: v.fps,
              frames: v.frames,
              durationSeconds: r(v.frames / v.fps),
              bytes: v.bytes,
            })),
          }
        : null,
    objects: orderedNodeIds(doc).map((id) => {
      const node = doc.nodes[id];
      return { id, name: node.name, type: node.type, parentId: node.parentId, visible: node.visible };
    }),
    files: { count: input.files.count + 1, bytesWithoutMetadata: input.files.bytes, metadata: METADATA_FILE },
    ...(input.cameraSet
      ? {
          cameraSet: {
            folder: input.cameraSet.folder,
            position: input.cameraSet.position,
            count: input.cameraSet.count,
            index: `../${METADATA_FILE}`,
            note: 'Dieser Ordner gehört zu einem Export mit mehreren Kameras. Alle Pfade dieser Datei gelten relativ zu diesem Ordner; die Übersicht aller Kameras steht eine Ebene höher.',
          },
        }
      : {}),
    notes: [
      'Alle Durchläufe eines Frames stammen aus demselben Szenenzustand zum selben Zeitpunkt und verwenden dieselbe Kamera, Projektion und Auflösung.',
      ...(input.cameraSet ? ['Alle Kameras dieses Exports zeigen je Frame denselben Szenenzustand; Frame-Nummern, Bildrate, Bildgröße und Durchläufe sind für alle gleich.'] : []),
      'Referenzbilder steuern ein Videomodell, garantieren aber kein identisches Ergebnis.',
    ],
  };
}

/** Kurzangaben zu einer Kamera (Projektion, Bildwinkel, Brennweite) für die Übersicht. */
function cameraSummary(camera: CameraNode): Record<string, unknown> {
  const perspective = camera.projection === 'perspective';
  return {
    projection: camera.projection,
    fovVertical: perspective ? r(camera.fov, 4) : null,
    focalLengthMm: perspective ? r(fovToFocalLength(camera.fov), 3) : null,
    orthoHeight: perspective ? null : r(camera.orthoHeight),
  };
}

/**
 * Baut die Übersicht eines Pakets mit mehreren Kameras (metadata.json im obersten Ordner).
 * Sie nennt die Kameras mit ihren Ordnern und die Angaben, die für alle gelten. Die vollständige
 * Beschreibung jeder Kamera steht in deren eigenem Ordner – im Format eines Exports mit einer Kamera.
 */
export function buildExportIndex(input: IndexInput): Record<string, unknown> {
  const { doc, plan } = input;
  const frames = plan.frames;
  const first = frames[0] ?? 0;
  const last = frames[frames.length - 1] ?? 0;
  const anyVideo = input.cameras.some((camera) => camera.videos.length > 0);
  return {
    format: EXPORT_INDEX_FORMAT,
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generator: { name: 'Previs Studio', version: APP_VERSION },
    createdAt: input.createdAt,
    project: { id: doc.meta.id, name: doc.meta.name },
    resolution: { width: plan.width, height: plan.height },
    fps: plan.fps,
    frames: {
      count: frames.length,
      first,
      last,
      numbering: 'Die Zahl im Dateinamen ist die Frame-Nummer der Timeline (sechsstellig, ab 0).',
      fileNameExample: `${frameFileName(first)}.png`,
      timeOfFrame: 'zeit_in_sekunden = frame / fps',
    },
    timeRange: { start: r(first / plan.fps), end: r(last / plan.fps), durationIncludingLastFrame: r(frames.length / plan.fps) },
    layout: {
      description: `Je Kamera ein Ordner. Jeder Kameraordner ist für sich ein vollständiges Paket im Format „${EXPORT_FORMAT}“ mit eigener ${METADATA_FILE}.`,
      images: plan.writeImages ? '<kamera>/<durchlauf>/frame_%06d.png' : null,
      poseJson: plan.poseJson ? `<kamera>/${PASS_FOLDERS.poseJson}/frame_%06d.json` : null,
      videos: anyVideo ? `<kamera>/${VIDEO_FOLDER}/<durchlauf>.<mp4 oder webm>` : null,
      metadata: `<kamera>/${METADATA_FILE}`,
      readme: `<kamera>/${README_FILE}`,
    },
    cameras: input.cameras.map((camera, index) => ({
      position: index + 1,
      id: camera.id,
      name: camera.name,
      folder: camera.folder,
      ...cameraSummary(camera.node),
      metadata: `${camera.folder}/${METADATA_FILE}`,
      readme: `${camera.folder}/${README_FILE}`,
      videos: camera.videos.map((video) => `${camera.folder}/${video.file}`),
      files: { count: camera.files.count, bytes: camera.files.bytes },
    })),
    passes: plan.outputs.map((output) => ({
      pass: output.pass,
      folder: output.folder,
      label: output.label,
      ...(output.layer ? { layer: output.layer.name } : {}),
      files: plan.writeImages ? `<kamera>/${output.folder}/frame_%06d.png` : null,
    })),
    imageSequences: plan.writeImages,
    files: { count: input.files.count + 1, bytesWithoutIndex: input.files.bytes, index: METADATA_FILE },
    notes: [
      'Alle Kameras zeigen je Frame denselben Szenenzustand zum selben Zeitpunkt; Frame-Nummern, Bildrate, Bildgröße und Durchläufe sind für alle gleich.',
      'Die Reihenfolge der Kameras entspricht dem Szenenbaum des Projekts.',
      'Tiefengrenzen, Maskenebenen und Objektfarben gelten für alle Kameras gemeinsam; Einzelheiten stehen in der metadata.json jeder Kamera.',
      'Referenzbilder steuern ein Videomodell, garantieren aber kein identisches Ergebnis.',
    ],
  };
}

/** Wie die Bodenfläche in Tiefe und Normalen behandelt wird (Text für die Metadaten). */
function groundNote(doc: ProjectDoc, includeGround: boolean): string {
  const mode = doc.environment.ground.mode;
  if (mode === 'none') return 'Die Szene hat keinen Boden.';
  if (includeGround) return 'Der Boden ist als Fläche enthalten und reicht bis zum Horizont.';
  return mode === 'solid'
    ? 'Der Boden erhält den Hintergrundwert, verdeckt aber wie im Farbbild alles, was unter ihm liegt.'
    : 'Der Boden ist nicht enthalten; als reiner Schattenfänger verdeckt er nichts.';
}

/** Zeilen, die Ordner und Dateien eines Pakets (bei mehreren Kameras: eines Kameraordners) erklären. */
function contentLines(plan: ExportPlan, settings: ExportSettings, videos: VideoFileInfo[]): string[] {
  const lines: string[] = [];
  for (const output of plan.writeImages ? plan.outputs : []) {
    let text = '';
    if (output.pass === 'rgb') text = 'Farbbild (sRGB) mit Materialien, Licht und Schatten';
    else if (output.pass === 'depth')
      text = `Tiefe, ${settings.depth.bitDepth} Bit Graustufen, ${settings.depth.invert ? 'nah = dunkel' : 'nah = hell'}, ${settings.depth.near} m bis ${settings.depth.far} m, ${
        settings.depth.curve === 'inverse' ? 'inverser Verlauf' : 'linearer Verlauf'
      }`;
    else if (output.pass === 'pose')
      text = `Pose im Format OpenPose BODY_18${settings.pose.hands ? (settings.pose.face ? ' mit Händen und Gesicht' : ' mit Händen') : settings.pose.face ? ' mit Gesicht' : ''} auf schwarzem Grund`;
    else if (output.pass === 'mask') text = `Maske (weiß = sichtbarer Teil der gewählten Objekte): ${output.layer?.name ?? ''}`;
    else if (output.pass === 'normal') text = 'Normalen im Kameraraum';
    else if (output.pass === 'objectId') text = 'Objekt-IDs als feste Farben (Zuordnung in metadata.json)';
    else if (output.pass === 'contour')
      text = `Konturen: Umrisse der Objekte${settings.lines.innerContours ? ' und innere Konturen' : ''}, ${settings.lines.invert ? 'dunkle Linien auf weißem Grund' : 'weiße Linien auf schwarzem Grund'}`;
    else if (output.pass === 'lineart')
      text = `Lineart: Umrisse, innere Konturen und Flächenknicke ab ${settings.lines.creaseAngle}°, ${settings.lines.invert ? 'dunkle Linien auf weißem Grund' : 'weiße Linien auf schwarzem Grund'}`;
    else if (output.pass === 'canny')
      text = `Canny-Kanten des Farbbilds wie cv2.Canny, Schwellen ${Math.floor(Math.min(settings.canny.low, settings.canny.high))} und ${Math.floor(Math.max(settings.canny.low, settings.canny.high))}`;
    lines.push(`  ${output.folder}/`.padEnd(24) + text);
  }
  if (plan.poseJson) lines.push(`  ${PASS_FOLDERS.poseJson}/`.padEnd(24) + 'Pose-Keypoints je Frame als JSON (OpenPose-Format mit Zusatzangaben)');
  for (const video of videos) {
    const codec = video.codec === 'avc' ? 'H.264' : video.codec.toUpperCase();
    lines.push(`  ${video.file}`.padEnd(24) + `Vorschauvideo (${codec}, ${video.width} × ${video.height}, ${video.frames} Bilder)${plan.writeImages ? ` aus den Bildern in ${video.folder}/` : ` des Durchlaufs „${video.pass}“`}`);
  }
  return lines;
}

/** Schlussabsatz beider Liesmich-Dateien: Verwendung in ComfyUI. */
function usageLines(): string[] {
  return [
    'Verwendung in ComfyUI: Bildfolgen ordnerweise laden (z. B. mit einem Knoten zum Laden von Bildsequenzen),',
    'Auflösung, Bildanzahl und Bildrate im Workflow auf die Werte oben einstellen. Welche Referenzarten ein',
    'Videomodell auswertet, hängt vom Modell und Workflow ab. Referenzen steuern das Ergebnis, garantieren aber',
    'keine identische Wiedergabe. Dieses Paket ist kein ComfyUI-Workflow und kein Projekt von Previs Studio.',
  ];
}

function headLines(doc: ProjectDoc, plan: ExportPlan, title: string): string[] {
  const first = plan.frames[0] ?? 0;
  const last = plan.frames[plan.frames.length - 1] ?? 0;
  return [
    title,
    '',
    `Auflösung: ${plan.width} × ${plan.height} Pixel · ${plan.fps} Bilder/s · ${plan.frames.length} Frame(s), Nummern ${first} bis ${last}`,
    'Dateiname = Frame-Nummer der Timeline; Zeitpunkt in Sekunden = Frame / Bilder pro Sekunde.',
  ];
}

/**
 * Kurze Erklärung, die dem Paket als Textdatei beiliegt. Bei einem Export mit mehreren Kameras
 * liegt sie im Ordner jeder Kamera und nennt diese Kamera.
 */
export function buildReadme(input: Pick<MetadataInput, 'doc' | 'plan' | 'settings' | 'videos'> & Partial<Pick<MetadataInput, 'camera' | 'cameraSet'>>): string {
  const { doc, plan, settings } = input;
  const videos = input.videos ?? [];
  const lines = headLines(doc, plan, `Previs Studio – Referenz-Export „${doc.meta.name}“`);
  if (input.cameraSet) {
    lines.push(
      `Kamera: „${input.camera?.name ?? input.cameraSet.folder}“ (Kamera ${input.cameraSet.position} von ${input.cameraSet.count} dieses Exports). Die Übersicht aller Kameras steht eine Ebene höher in ${README_FILE} und ${METADATA_FILE}.`,
    );
  }
  lines.push('');
  lines.push(plan.writeImages ? 'Ordner:' : 'Inhalt:');
  lines.push(...contentLines(plan, settings, videos));
  lines.push(`  ${METADATA_FILE}`.padEnd(24) + 'alle technischen Angaben maschinenlesbar');
  if (videos.length > 0) {
    lines.push('');
    lines.push('Vorschauvideos sind verlustbehaftet komprimiert: zum Sichten und Weitergeben gedacht.' + (plan.writeImages ? ' Maßgeblich sind die Bildfolgen.' : ''));
  }
  lines.push('');
  lines.push(...usageLines());
  lines.push('');
  return lines.join('\r\n');
}

/** Erklärung im obersten Ordner eines Pakets mit mehreren Kameras. */
export function buildIndexReadme(input: Pick<IndexInput, 'doc' | 'plan' | 'settings' | 'cameras'>): string {
  const { doc, plan, settings, cameras } = input;
  const videos = cameras[0]?.videos ?? [];
  const lines = headLines(doc, plan, `Previs Studio – Referenz-Export „${doc.meta.name}“ mit ${cameras.length} Kameras`);
  lines.push('Alle Kameras zeigen je Frame denselben Szenenzustand; Frame-Nummern, Bildrate, Bildgröße und Durchläufe sind für alle gleich.');
  lines.push('');
  lines.push('Je Kamera ein Ordner:');
  for (const camera of cameras) lines.push(`  ${camera.folder}/`.padEnd(24) + `Kamera „${camera.name}“`);
  lines.push(`  ${METADATA_FILE}`.padEnd(24) + 'Übersicht: Kameras, Ordner und gemeinsame Angaben maschinenlesbar');
  lines.push('');
  lines.push('In jedem Kameraordner:');
  lines.push(...contentLines(plan, settings, videos));
  lines.push(`  ${METADATA_FILE}`.padEnd(24) + 'alle technischen Angaben zu dieser Kamera maschinenlesbar');
  lines.push(`  ${README_FILE}`.padEnd(24) + 'Kurzbeschreibung');
  lines.push('');
  lines.push('Jeder Kameraordner ist für sich vollständig und entspricht dem Export einer einzelnen Kamera.');
  if (videos.length > 0) {
    lines.push('Vorschauvideos sind verlustbehaftet komprimiert: zum Sichten und Weitergeben gedacht.' + (plan.writeImages ? ' Maßgeblich sind die Bildfolgen.' : ''));
  }
  lines.push('');
  lines.push(...usageLines());
  lines.push('');
  return lines.join('\r\n');
}
