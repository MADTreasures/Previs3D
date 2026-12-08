import type { CameraNode, ExportSettings, ProjectDoc, Quat, Vec3 } from '../core/types';
import { APP_VERSION } from '../core/types';
import { orderedNodeIds } from '../core/document';
import { SENSOR_HEIGHT_MM, fovToFocalLength } from '../core/math';
import { frameFileName } from '../core/timeline';
import {
  OPENPOSE_COLORS,
  OPENPOSE_KEYPOINT_NAMES,
  OPENPOSE_LIMBS,
  OPENPOSE_LIMB_BRIGHTNESS,
  OPENPOSE_REF_SHORT_SIDE,
  OPENPOSE_REF_STICK,
  stickHalfWidth,
} from './openpose';
import { LINE_REF_SHORT_SIDE, lineSupersampling, lineWidthPx } from './edges';
import { METADATA_FILE, PASS_FOLDERS, type ExportPlan, type ObjectIdEntry } from './plan';

/** Schema-Version der Datei metadata.json. Erhöht sich bei inkompatiblen Änderungen. */
export const EXPORT_SCHEMA_VERSION = 1;
export const EXPORT_FORMAT = 'previs-studio-export';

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
  faceEstimated: boolean;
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
        stickHalfWidthPx: r(stickHalfWidth(plan.width, plan.height, settings.pose.lineScale), 3),
        rule: `Halbe Linienbreite und Punktradius = ${OPENPOSE_REF_STICK} px · (kurze Bildseite / ${OPENPOSE_REF_SHORT_SIDE}) · Linienstärke`,
        lineScale: settings.pose.lineScale,
        limbs: 'gefüllte Ellipse zwischen zwei Punkten mit 60 % der Farbhelligkeit',
        points: 'gefüllter Kreis in voller Farbhelligkeit, über den Verbindungen',
        order:
          'zuerst alle Verbindungen aller Personen, danach alle Punkte: Personen in der Reihenfolge der Liste people, je Person nach Index. Später gezeichnete Punkte überdecken frühere, wenn sie enger als der Punktradius beieinanderliegen.',
      },
      occlusion: {
        rule: settings.pose.occlusion,
        description: {
          none: 'Kein Verdeckungstest: Alle Punkte im Bild werden gezeichnet.',
          face: 'Nur Nase, Augen und Ohren werden auf Verdeckung geprüft (zeigt die Blickrichtung an). Körperpunkte werden immer gezeichnet.',
          all: 'Alle Punkte werden auf Verdeckung geprüft.',
        }[settings.pose.occlusion],
        test: 'Ein Punkt gilt als verdeckt, wenn die vorderste Oberfläche an seinem Bildpunkt um mehr als seine Toleranz (Abstand des Punkts zur Körperoberfläche) näher an der Kamera liegt.',
      },
      states: {
        visible: 'im Bild und gezeichnet',
        outside: 'Projektion außerhalb des Bildes: nicht gezeichnet, Verbindungen laufen bis zum Bildrand',
        occluded: 'verdeckt: weder Punkt noch anliegende Verbindungen werden gezeichnet',
        behind: 'hinter der Kamera: nicht gezeichnet',
        missing: 'Punkt existiert für diese Figur nicht',
      },
      handsAndFace: 'Hand- und Gesichtspunkte (Finger, Gesichtskontur) werden nicht ausgegeben – die Figuren besitzen dafür keine Gelenke.',
      people: input.posePeople,
      json: plan.poseJson
        ? {
            folder: PASS_FOLDERS.poseJson,
            files: pattern(PASS_FOLDERS.poseJson, 'json'),
            format: 'OpenPose-JSON (pose_keypoints_2d = [x, y, c] × 18 in Pixeln; c = 1 sichtbar, sonst 0) mit Zusatzblock "previs" (alle Punkte samt Zustand und Tiefe)',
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
    notes: [
      'Alle Durchläufe eines Frames stammen aus demselben Szenenzustand zum selben Zeitpunkt und verwenden dieselbe Kamera, Projektion und Auflösung.',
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

/** Kurze Erklärung, die dem Paket als Textdatei beiliegt. */
export function buildReadme(input: Pick<MetadataInput, 'doc' | 'plan' | 'settings' | 'videos'>): string {
  const { doc, plan, settings } = input;
  const videos = input.videos ?? [];
  const lines: string[] = [];
  const first = plan.frames[0] ?? 0;
  const last = plan.frames[plan.frames.length - 1] ?? 0;
  lines.push(`Previs Studio – Referenz-Export „${doc.meta.name}“`);
  lines.push('');
  lines.push(`Auflösung: ${plan.width} × ${plan.height} Pixel · ${plan.fps} Bilder/s · ${plan.frames.length} Frame(s), Nummern ${first} bis ${last}`);
  lines.push('Dateiname = Frame-Nummer der Timeline; Zeitpunkt in Sekunden = Frame / Bilder pro Sekunde.');
  lines.push('');
  lines.push(plan.writeImages ? 'Ordner:' : 'Inhalt:');
  for (const output of plan.writeImages ? plan.outputs : []) {
    let text = '';
    if (output.pass === 'rgb') text = 'Farbbild (sRGB) mit Materialien, Licht und Schatten';
    else if (output.pass === 'depth')
      text = `Tiefe, ${settings.depth.bitDepth} Bit Graustufen, ${settings.depth.invert ? 'nah = dunkel' : 'nah = hell'}, ${settings.depth.near} m bis ${settings.depth.far} m, ${
        settings.depth.curve === 'inverse' ? 'inverser Verlauf' : 'linearer Verlauf'
      }`;
    else if (output.pass === 'pose') text = 'Pose im Format OpenPose BODY_18 auf schwarzem Grund';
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
  lines.push(`  ${METADATA_FILE}`.padEnd(24) + 'alle technischen Angaben maschinenlesbar');
  if (videos.length > 0) {
    lines.push('');
    lines.push('Vorschauvideos sind verlustbehaftet komprimiert: zum Sichten und Weitergeben gedacht.' + (plan.writeImages ? ' Maßgeblich sind die Bildfolgen.' : ''));
  }
  lines.push('');
  lines.push('Verwendung in ComfyUI: Bildfolgen ordnerweise laden (z. B. mit einem Knoten zum Laden von Bildsequenzen),');
  lines.push('Auflösung, Bildanzahl und Bildrate im Workflow auf die Werte oben einstellen. Welche Referenzarten ein');
  lines.push('Videomodell auswertet, hängt vom Modell und Workflow ab. Referenzen steuern das Ergebnis, garantieren aber');
  lines.push('keine identische Wiedergabe. Dieses Paket ist kein ComfyUI-Workflow und kein Projekt von Previs Studio.');
  lines.push('');
  return lines.join('\r\n');
}
