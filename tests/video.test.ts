import { describe, expect, it } from 'vitest';
import type { CameraNode, ExportSettings, ProjectDoc } from '../src/core/types';
import { defaultExportSettings } from '../src/core/defaults';
import { parseProject, serializeProject } from '../src/core/project/serialize';
import { createSampleProject } from '../src/examples/sample';
import { buildMetadata, buildReadme, type VideoFileInfo } from '../src/export/metadata';
import { VIDEO_FOLDER, buildObjectIdMap, planExport } from '../src/export/plan';
import { describeTarget, imageToVideoRgba, resolveVideoTarget, videoEncodingAvailable, videoUnavailableMessage } from '../src/export/video';

function sample(): { doc: ProjectDoc; settings: ExportSettings } {
  const doc = createSampleProject();
  const settings = structuredClone(doc.exportSettings);
  settings.passes = { rgb: true, depth: true, pose: true, mask: false, normal: false, objectId: false };
  return { doc, settings };
}

// ---------------------------------------------------------------------------
// Exportplan
// ---------------------------------------------------------------------------

describe('Vorschauvideo im Exportplan', () => {
  it('ist ausgeschaltet, solange es nicht verlangt wird', () => {
    const { doc, settings } = sample();
    expect(defaultExportSettings().video).toEqual({ enabled: false, format: 'auto', passes: ['rgb'], quality: 'medium', only: false });
    const plan = planExport(doc, settings, 0);
    expect(plan.videos).toEqual([]);
    expect(plan.writeImages).toBe(true);
    expect(plan.singleVideo).toBe(false);
    expect(plan.totalFiles).toBe(3 * 120 + 120 + 2);
  });

  it('plant je gewähltem und eingeschaltetem Durchlauf eine Videodatei im Ordner „video“', () => {
    const { doc, settings } = sample();
    settings.video = { enabled: true, format: 'auto', passes: ['rgb', 'depth', 'normal'], quality: 'medium', only: false };
    const plan = planExport(doc, settings, 0);
    // „normal“ ist gewählt, der Durchlauf aber ausgeschaltet: kein Video
    expect(plan.videos.map((v) => v.base)).toEqual([`${VIDEO_FOLDER}/rgb`, `${VIDEO_FOLDER}/depth`]);
    expect(plan.videos.map((v) => v.folder)).toEqual(['rgb', 'depth']);
    expect(plan.writeImages).toBe(true);
    expect(plan.outputs).toHaveLength(3);
    // Bildfolgen, Pose-JSON, zwei Videos, Metadaten und Liesmich
    expect(plan.totalFiles).toBe(3 * 120 + 120 + 2 + 2);
    expect(plan.problems).toEqual([]);
  });

  it('erzeugt aus einem einzelnen Frame kein Video und sagt das', () => {
    const { doc, settings } = sample();
    settings.video.enabled = true;
    settings.range.mode = 'current';
    const plan = planExport(doc, settings, 12);
    expect(plan.videos).toEqual([]);
    expect(plan.warnings.some((w) => w.includes('nur aus mehreren Frames'))).toBe(true);
    expect(plan.problems).toEqual([]);
  });

  it('schreibt beim reinen Video-Export keine Bildfolgen und rendert nur die nötigen Durchläufe', () => {
    const { doc, settings } = sample();
    settings.video = { enabled: true, format: 'mp4', passes: ['rgb', 'depth'], quality: 'high', only: true };
    let plan = planExport(doc, settings, 0);
    expect(plan.writeImages).toBe(false);
    expect(plan.outputs.map((o) => o.pass)).toEqual(['rgb', 'depth']);
    expect(plan.poseJson).toBe(false);
    expect(plan.totalImages).toBe(0);
    expect(plan.singleImage).toBe(false);
    expect(plan.singleVideo).toBe(false);
    expect(plan.totalFiles).toBe(2 + 2);

    // Genau ein Video und nichts weiter: eine einzelne Videodatei
    settings.video.passes = ['rgb'];
    plan = planExport(doc, settings, 0);
    expect(plan.singleVideo).toBe(true);
    expect(plan.totalFiles).toBe(1);
    expect(plan.outputs.map((o) => o.pass)).toEqual(['rgb']);
  });

  it('meldet einen reinen Video-Export ohne passenden Durchlauf als Problem', () => {
    const { doc, settings } = sample();
    settings.video = { enabled: true, format: 'auto', passes: ['normal'], quality: 'medium', only: true };
    let plan = planExport(doc, settings, 0);
    expect(plan.problems.some((p) => p.includes('kein eingeschalteter Durchlauf'))).toBe(true);
    // Mit Bildfolgen ist dasselbe nur ein Hinweis
    settings.video.only = false;
    plan = planExport(doc, settings, 0);
    expect(plan.problems).toEqual([]);
    expect(plan.warnings.some((w) => w.includes('kein eingeschalteter Durchlauf'))).toBe(true);
    expect(plan.writeImages).toBe(true);
  });

  it('legt für Masken je Ebene ein eigenes Video an', () => {
    const { doc, settings } = sample();
    const ids = Object.values(doc.nodes)
      .filter((n) => n.type === 'figure')
      .map((n) => n.id);
    settings.passes.mask = true;
    settings.mask.layers = [
      { id: 'm1', name: 'Vordergrund', nodeIds: [ids[0]] },
      { id: 'm2', name: 'Hintergrund', nodeIds: [ids[1] ?? ids[0]] },
    ];
    settings.video = { enabled: true, format: 'webm', passes: ['mask'], quality: 'low', only: true };
    const plan = planExport(doc, settings, 0);
    expect(plan.videos.map((v) => v.base)).toEqual(['video/mask_vordergrund', 'video/mask_hintergrund']);
    expect(plan.maskLayers).toHaveLength(2);
    expect(plan.outputs.every((o) => o.pass === 'mask')).toBe(true);
  });

  it('kürzt ungerade Bildgrößen für das Video auf gerade Pixelzahlen', () => {
    const { doc, settings } = sample();
    settings.video.enabled = true;
    doc.output = { aspect: 'custom', width: 641, height: 361 };
    let plan = planExport(doc, settings, 0);
    expect(plan.videoSize).toEqual({ width: 640, height: 360 });
    expect(plan.warnings.some((w) => w.includes('640 × 360'))).toBe(true);
    doc.output = { aspect: 'custom', width: 640, height: 360 };
    plan = planExport(doc, settings, 0);
    expect(plan.videoSize).toEqual({ width: 640, height: 360 });
    expect(plan.warnings.some((w) => w.includes('gerade Pixelzahlen'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Bilddaten
// ---------------------------------------------------------------------------

describe('Bilder für das Video', () => {
  it('wandelt Graustufen, RGB und RGBA in deckendes RGBA um', () => {
    const gray = imageToVideoRgba({ width: 2, height: 1, channels: 1, bitDepth: 8, data: new Uint8Array([0, 200]) }, 2, 1);
    expect([...gray]).toEqual([0, 0, 0, 255, 200, 200, 200, 255]);
    const rgb = imageToVideoRgba({ width: 2, height: 1, channels: 3, bitDepth: 8, data: new Uint8Array([1, 2, 3, 4, 5, 6]) }, 2, 1);
    expect([...rgb]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
    // Transparenz wird auf Schwarz gelegt
    const rgba = imageToVideoRgba({ width: 2, height: 1, channels: 4, bitDepth: 8, data: new Uint8Array([200, 100, 50, 255, 200, 100, 50, 51]) }, 2, 1);
    expect([...rgba]).toEqual([200, 100, 50, 255, 40, 20, 10, 255]);
  });

  it('nimmt von 16-Bit-Bildern das obere Byte', () => {
    const out = imageToVideoRgba({ width: 2, height: 1, channels: 1, bitDepth: 16, data: new Uint16Array([0xffff, 0x8001]) }, 2, 1);
    expect([...out]).toEqual([255, 255, 255, 255, 128, 128, 128, 255]);
  });

  it('schneidet auf die Videogröße zu (rechte Spalte, untere Zeile)', () => {
    // 3 × 3 Graustufen, Werte = Zeile * 10 + Spalte
    const data = new Uint8Array([0, 1, 2, 10, 11, 12, 20, 21, 22]);
    const out = imageToVideoRgba({ width: 3, height: 3, channels: 1, bitDepth: 8, data }, 2, 2);
    expect(out.length).toBe(2 * 2 * 4);
    expect([out[0], out[4], out[8], out[12]]).toEqual([0, 1, 10, 11]);
  });

  it('verwendet einen übergebenen Puffer passender Größe wieder', () => {
    const buffer = new Uint8Array(4);
    const out = imageToVideoRgba({ width: 1, height: 1, channels: 3, bitDepth: 8, data: new Uint8Array([9, 8, 7]) }, 1, 1, buffer);
    expect(out).toBe(buffer);
    expect([...buffer]).toEqual([9, 8, 7, 255]);
  });
});

// ---------------------------------------------------------------------------
// Fähigkeiten des Browsers
// ---------------------------------------------------------------------------

describe('Video-Fähigkeit', () => {
  it('meldet ohne WebCodecs verständlich, dass kein Video kodiert werden kann', async () => {
    // In der Testumgebung (Node) gibt es keinen VideoEncoder.
    expect(videoEncodingAvailable()).toBe(false);
    expect(await resolveVideoTarget('auto', 640, 360, 24, 'medium')).toBeNull();
    expect(videoUnavailableMessage('auto', 640, 360)).toContain('WebCodecs');
  });

  it('beschreibt Container und Codec lesbar', () => {
    expect(describeTarget('mp4', 'avc')).toEqual({ container: 'mp4', codec: 'avc', extension: 'mp4', mime: 'video/mp4', label: 'MP4 (H.264)' });
    expect(describeTarget('webm', 'vp9').label).toBe('WebM (VP9)');
    expect(describeTarget('webm', 'vp8').mime).toBe('video/webm');
  });
});

// ---------------------------------------------------------------------------
// Projektdatei
// ---------------------------------------------------------------------------

describe('Video-Einstellungen in der Projektdatei', () => {
  it('bleiben beim Speichern und Öffnen erhalten', () => {
    const doc = createSampleProject();
    doc.exportSettings.video = { enabled: true, format: 'webm', passes: ['depth', 'rgb'], quality: 'high', only: true };
    const loaded = parseProject(serializeProject(doc)).doc;
    // Die Durchläufe stehen in fester Reihenfolge
    expect(loaded.exportSettings.video).toEqual({ enabled: true, format: 'webm', passes: ['rgb', 'depth'], quality: 'high', only: true });
  });

  it('werden bei älteren oder beschädigten Dateien auf sichere Standardwerte gesetzt', () => {
    const raw = JSON.parse(serializeProject(createSampleProject()));
    delete raw.exportSettings.video;
    expect(parseProject(raw).doc.exportSettings.video).toEqual(defaultExportSettings().video);
    raw.exportSettings.video = { enabled: 'ja', format: 'avi', passes: ['rgb', 'unsinn', 7], quality: 'ultra', only: 1 };
    expect(parseProject(raw).doc.exportSettings.video).toEqual({ enabled: false, format: 'auto', passes: ['rgb'], quality: 'medium', only: false });
  });
});

// ---------------------------------------------------------------------------
// Metadaten
// ---------------------------------------------------------------------------

describe('Videos in metadata.json und Liesmich', () => {
  const videoFile = (file: string, folder: string): VideoFileInfo => ({
    file,
    pass: folder,
    folder,
    container: 'mp4',
    codec: 'avc',
    mimeType: 'video/mp4; codecs="avc1.640028"',
    width: 1280,
    height: 720,
    fps: 24,
    frames: 120,
    bytes: 1000,
  });

  function build(settings: ExportSettings, doc: ProjectDoc, videos: VideoFileInfo[]) {
    const plan = planExport(doc, settings, 0);
    const camera = doc.nodes[plan.cameraId!] as CameraNode;
    const meta = buildMetadata({
      doc,
      settings,
      plan,
      camera,
      cameraFrames: [],
      objectIds: buildObjectIdMap(doc),
      posePeople: [],
      videos,
      createdAt: '2026-01-02T03:04:05.000Z',
      files: { count: 1, bytes: 1 },
    }) as Record<string, any>;
    return { plan, meta, readme: buildReadme({ doc, plan, settings, videos }) };
  }

  it('führt jede Videodatei mit Codec, Größe, Bildrate und Bildanzahl', () => {
    const { doc, settings } = sample();
    settings.video = { enabled: true, format: 'auto', passes: ['rgb'], quality: 'medium', only: false };
    const { meta, readme } = build(settings, doc, [videoFile('video/rgb.mp4', 'rgb')]);
    expect(meta.imageSequences).toBe(true);
    expect(meta.videos.files).toEqual([
      { file: 'video/rgb.mp4', pass: 'rgb', sourceFolder: 'rgb', container: 'mp4', codec: 'avc', mimeType: 'video/mp4; codecs="avc1.640028"', width: 1280, height: 720, fps: 24, frames: 120, durationSeconds: 5, bytes: 1000 },
    ]);
    expect(meta.videos.timing).toContain('i / fps');
    expect(meta.passes.rgb.files).toBe('rgb/frame_%06d.png');
    expect(readme).toContain('video/rgb.mp4');
    expect(readme).toContain('H.264');
    expect(readme).toContain('Maßgeblich sind die Bildfolgen');
  });

  it('nennt ohne Videos keinen Videoblock', () => {
    const { doc, settings } = sample();
    const { meta, readme } = build(settings, doc, []);
    expect(meta.videos).toBeNull();
    expect(readme).not.toContain('Vorschauvideo');
  });

  it('verweist beim reinen Video-Export nicht auf Bildfolgen, die es nicht gibt', () => {
    const { doc, settings } = sample();
    settings.video = { enabled: true, format: 'auto', passes: ['rgb', 'depth'], quality: 'medium', only: true };
    const { meta, readme, plan } = build(settings, doc, [videoFile('video/rgb.mp4', 'rgb'), videoFile('video/depth.mp4', 'depth')]);
    expect(plan.writeImages).toBe(false);
    expect(meta.imageSequences).toBe(false);
    expect(meta.passes.rgb.files).toBeNull();
    expect(meta.passes.depth.files).toBeNull();
    // Die Beschreibung der Kodierung bleibt – sie gilt für die Bilder im Video
    expect(meta.passes.depth.near).toBe(settings.depth.near);
    expect(Object.keys(meta.passes)).toEqual(['rgb', 'depth']);
    expect(readme).not.toContain('  rgb/');
    expect(readme).toContain('video/depth.mp4');
  });
});
