import type { VideoFormat, VideoQuality } from '../core/types';
import type { PngImage } from './png';

/**
 * Vorschauvideo: kodiert die Bilder eines Durchlaufs im Browser zu einer Videodatei.
 *
 *  - Kodiert wird mit den Encodern des Browsers (WebCodecs), verpackt mit der Bibliothek
 *    Mediabunny. Sie wird erst geladen, wenn tatsächlich ein Video gebraucht wird.
 *  - Die Bilder sind dieselben Pixel, die auch als PNG geschrieben werden; Bild i der Sequenz
 *    erhält den Zeitpunkt i ÷ Bilder pro Sekunde. Die Echtzeit spielt keine Rolle.
 *  - MP4 enthält H.264, WebM enthält VP9 (ersatzweise VP8). Was der Browser kodieren kann,
 *    wird vorab abgefragt.
 */

export type VideoContainer = 'mp4' | 'webm';
export type VideoCodecId = 'avc' | 'vp9' | 'vp8';

export interface VideoTarget {
  container: VideoContainer;
  codec: VideoCodecId;
  /** Dateiendung ohne Punkt. */
  extension: VideoContainer;
  mime: string;
  /** Anzeigename, z. B. „MP4 (H.264)“. */
  label: string;
}

export const VIDEO_CODEC_LABELS: Record<VideoCodecId, string> = { avc: 'H.264', vp9: 'VP9', vp8: 'VP8' };
export const VIDEO_CONTAINER_LABELS: Record<VideoContainer, string> = { mp4: 'MP4', webm: 'WebM' };

export const VIDEO_QUALITY_LABELS: Record<VideoQuality, string> = {
  low: 'Klein (kleine Datei)',
  medium: 'Mittel',
  high: 'Hoch (große Datei)',
};

/** Reihenfolge, in der Container und Codec je Formatwahl versucht werden. */
const CANDIDATES: Record<VideoFormat, readonly (readonly [VideoContainer, VideoCodecId])[]> = {
  auto: [
    ['mp4', 'avc'],
    ['webm', 'vp9'],
    ['webm', 'vp8'],
  ],
  mp4: [['mp4', 'avc']],
  webm: [
    ['webm', 'vp9'],
    ['webm', 'vp8'],
  ],
};

export function describeTarget(container: VideoContainer, codec: VideoCodecId): VideoTarget {
  return {
    container,
    codec,
    extension: container,
    mime: container === 'mp4' ? 'video/mp4' : 'video/webm',
    label: `${VIDEO_CONTAINER_LABELS[container]} (${VIDEO_CODEC_LABELS[codec]})`,
  };
}

/** Kann dieser Browser überhaupt Videos kodieren (WebCodecs vorhanden)? */
export function videoEncodingAvailable(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

type Library = typeof import('./videoLibrary');
let library: Promise<Library> | null = null;
const loadLibrary = (): Promise<Library> => (library ??= import('./videoLibrary'));

/**
 * Ermittelt, in welchem Format der Browser ein Video dieser Größe kodieren kann.
 * Liefert null, wenn keines der zur Formatwahl gehörenden Verfahren verfügbar ist.
 */
export async function resolveVideoTarget(format: VideoFormat, width: number, height: number, fps: number, quality: VideoQuality): Promise<VideoTarget | null> {
  if (!videoEncodingAvailable() || !(width >= 2 && height >= 2)) return null;
  const { canEncodeVideo, Quality } = await loadLibrary();
  for (const [container, codec] of CANDIDATES[format]) {
    try {
      if (await canEncodeVideo(codec, { width, height, frameRate: fps, quality: new Quality(quality) })) return describeTarget(container, codec);
    } catch {
      // Ungültige Kombination für diesen Codec: nächsten versuchen.
    }
  }
  return null;
}

/** Verständliche Meldung, wenn kein Video erzeugt werden kann. */
export function videoUnavailableMessage(format: VideoFormat, width: number, height: number): string {
  if (!videoEncodingAvailable()) {
    return 'Dieser Browser kann keine Videos kodieren (WebCodecs fehlt). Aktuelle Versionen von Chrome, Edge, Firefox und Safari können es – oder das Vorschauvideo ausschalten und die Bildfolge verwenden.';
  }
  const size = `${width} × ${height} Pixel`;
  if (format === 'mp4') return `Dieser Browser kann H.264 (MP4) in ${size} nicht kodieren. Bitte als Format „Automatisch“ oder „WebM“ wählen oder die Ausgabegröße verringern.`;
  if (format === 'webm') return `Dieser Browser kann VP9/VP8 (WebM) in ${size} nicht kodieren. Bitte als Format „Automatisch“ oder „MP4“ wählen oder die Ausgabegröße verringern.`;
  return `Dieser Browser kann in ${size} kein Video kodieren. Bitte die Ausgabegröße verringern oder das Vorschauvideo ausschalten.`;
}

/**
 * Wandelt ein Exportbild (Graustufen, RGB oder RGBA; 8 oder 16 Bit; Zeilen von oben nach unten)
 * in RGBA mit 8 Bit um und kürzt es auf die Videogröße. Transparenz wird auf Schwarz gelegt –
 * Videos kennen hier keinen Alphakanal.
 */
export function imageToVideoRgba(image: PngImage, width: number, height: number, out?: Uint8Array): Uint8Array {
  const target = out && out.length === width * height * 4 ? out : new Uint8Array(width * height * 4);
  const { data, channels } = image;
  const wide = image.bitDepth === 16;
  // 16-Bit-Daten liegen als Uint16Array vor; für das Video genügt das obere Byte.
  const sample = (i: number): number => (wide ? (data[i] as number) >> 8 : (data[i] as number));
  let o = 0;
  for (let y = 0; y < height; y++) {
    let i = y * image.width * channels;
    for (let x = 0; x < width; x++, i += channels) {
      if (channels <= 2) {
        const v = channels === 2 ? Math.round((sample(i) * sample(i + 1)) / 255) : sample(i);
        target[o++] = v;
        target[o++] = v;
        target[o++] = v;
      } else if (channels === 4) {
        const a = sample(i + 3);
        if (a === 255) {
          target[o++] = sample(i);
          target[o++] = sample(i + 1);
          target[o++] = sample(i + 2);
        } else {
          target[o++] = Math.round((sample(i) * a) / 255);
          target[o++] = Math.round((sample(i + 1) * a) / 255);
          target[o++] = Math.round((sample(i + 2) * a) / 255);
        }
      } else {
        target[o++] = sample(i);
        target[o++] = sample(i + 1);
        target[o++] = sample(i + 2);
      }
      target[o++] = 255;
    }
  }
  return target;
}

export interface VideoWriterOptions {
  target: VideoTarget;
  width: number;
  height: number;
  fps: number;
  quality: VideoQuality;
}

export interface FinishedVideo {
  data: Uint8Array;
  frames: number;
  /** Vollständiger MIME-Typ samt Codec-Angabe, z. B. video/mp4; codecs="avc1.640028". */
  mimeType: string;
}

/** Schreibt eine Videodatei Bild für Bild. */
export class VideoWriter {
  private frames = 0;
  private closed = false;

  private constructor(
    private readonly lib: Library,
    private readonly output: InstanceType<Library['Output']>,
    private readonly source: InstanceType<Library['VideoSampleSource']>,
    private readonly buffer: InstanceType<Library['BufferTarget']>,
    private readonly options: VideoWriterOptions,
  ) {}

  static async create(options: VideoWriterOptions): Promise<VideoWriter> {
    const lib = await loadLibrary();
    const buffer = new lib.BufferTarget();
    const output = new lib.Output({
      format: options.target.container === 'mp4' ? new lib.Mp4OutputFormat({ fastStart: 'in-memory' }) : new lib.WebMOutputFormat(),
      target: buffer,
    });
    const source = new lib.VideoSampleSource({
      codec: options.target.codec,
      quality: new lib.Quality(options.quality),
      // Alle zwei Sekunden ein Schlüsselbild: gut zum Springen im Video, ohne die Datei aufzublähen.
      keyFrameInterval: 2,
    });
    output.addVideoTrack(source, { frameRate: options.fps });
    await output.start();
    return new VideoWriter(lib, output, source, buffer, options);
  }

  /** Hängt das nächste Bild an (RGBA, 8 Bit, Zeilen von oben nach unten, in Videogröße). */
  async add(rgba: Uint8Array): Promise<void> {
    const { width, height, fps } = this.options;
    const sample = new this.lib.VideoSample(rgba, {
      format: 'RGBA',
      codedWidth: width,
      codedHeight: height,
      timestamp: this.frames / fps,
      duration: 1 / fps,
      colorSpace: { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'rgb', fullRange: true },
    });
    try {
      await this.source.add(sample);
    } finally {
      sample.close();
    }
    this.frames++;
  }

  async finish(): Promise<FinishedVideo> {
    this.closed = true;
    await this.output.finalize();
    const data = this.buffer.buffer;
    if (!data) throw new Error('Das Video konnte nicht fertiggestellt werden.');
    let mimeType = this.options.target.mime;
    try {
      mimeType = await this.output.getMimeType();
    } catch {
      // Nur eine Zusatzangabe; der einfache MIME-Typ genügt.
    }
    return { data: new Uint8Array(data), frames: this.frames, mimeType };
  }

  /** Bricht ab und gibt Encoder und Speicher frei. */
  async cancel(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.output.cancel().catch(() => undefined);
  }
}
