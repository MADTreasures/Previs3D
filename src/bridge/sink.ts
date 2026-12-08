import type { ExportSink, SinkResult } from '../export/sinks';
import { BridgeFailure, type BridgeClient, type BridgeLimits } from './client';
import type { BridgeManifest } from './manifest';

/**
 * Exportziel „ComfyUI“: überträgt jede Datei, sobald sie entstanden ist, an den Bridge-Server
 * und veröffentlicht den Satz am Ende in einem Zug als neuen Stand seines Kanals.
 *
 *  - Es laufen nur wenige Übertragungen gleichzeitig; ist keine frei, wartet der Exporter –
 *    der Arbeitsspeicher bleibt so unabhängig von der Länge der Sequenz klein.
 *  - Solange der Abschluss nicht gelungen ist, sieht ComfyUI den bisherigen Stand. Ein
 *    abgebrochener oder gescheiterter Lauf hinterlässt dort nichts.
 */

export interface BridgeSinkOptions {
  /** Kanal in der gemeinsamen Schreibweise (siehe `channelSlug`). */
  channel: string;
  /** Liefert das Manifest; wird erst beim Abschluss abgefragt. */
  manifest: () => BridgeManifest;
  /** Nach dem Veröffentlichen den in ComfyUI geöffneten Workflow starten lassen. */
  run: boolean;
  /** Gleichzeitige Übertragungen (Standard 4). */
  parallel?: number;
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024)).toLocaleString('de-DE')} MB`;
}

export class BridgeSink implements ExportSink {
  files = 0;
  bytes = 0;
  private readonly running = new Set<Promise<void>>();
  private readonly aborter = new AbortController();
  private failure: unknown = null;
  private published = false;

  private constructor(
    private readonly client: BridgeClient,
    private readonly id: string,
    readonly channel: string,
    private readonly limits: BridgeLimits,
    private readonly options: BridgeSinkOptions,
  ) {}

  /**
   * Prüft die Verbindung und beginnt die Übertragung. Scheitert mit einer verständlichen
   * Meldung, bevor das erste Bild gerendert wird, wenn der Bridge-Server nicht erreichbar ist.
   */
  static async create(client: BridgeClient, options: BridgeSinkOptions, signal?: AbortSignal): Promise<BridgeSink> {
    await client.status(signal);
    const begun = await client.begin(options.channel, signal);
    return new BridgeSink(client, begun.id, begun.channel, begun.limits, options);
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    if (this.failure) throw this.failure;
    if (data.length > this.limits.maxFileBytes) {
      throw new BridgeFailure('zu_gross', `Die Datei „${path}“ ist mit ${megabytes(data.length)} größer, als der Bridge-Server annimmt (${megabytes(this.limits.maxFileBytes)}). Die Grenze steht in config.json des Pakets („max_file_mb“).`);
    }
    if (this.bytes + data.length > this.limits.maxSetBytes) {
      throw new BridgeFailure('zu_gross', `Die Übertragung überschreitet die Gesamtgröße, die der Bridge-Server annimmt (${megabytes(this.limits.maxSetBytes)}). Die Grenze steht in config.json des Pakets („max_set_gb“).`);
    }
    const parallel = Math.max(1, this.options.parallel ?? 4);
    while (this.running.size >= parallel) {
      await Promise.race(this.running);
      if (this.failure) throw this.failure;
    }
    const task: Promise<void> = this.client
      .upload(this.id, path, data, this.aborter.signal)
      .catch((error: unknown) => {
        this.failure ??= error;
      })
      .finally(() => {
        this.running.delete(task);
      });
    this.running.add(task);
    this.files++;
    this.bytes += data.length;
  }

  async close(): Promise<SinkResult> {
    await Promise.all(this.running);
    if (this.failure) throw this.failure;
    const result = await this.client.commit(this.id, this.options.manifest(), this.options.run);
    this.published = true;
    return {
      kind: 'comfyui',
      name: `Kanal „${result.channel}“ · Stand ${result.revision}`,
      files: this.files,
      bytes: this.bytes,
      bridge: {
        address: this.client.base,
        channel: result.channel,
        revision: result.revision,
        runRequested: result.runRequested,
        comfyRunning: result.comfyui.running,
        clients: result.comfyui.clients,
      },
    };
  }

  async abort(): Promise<void> {
    if (this.published) return;
    this.aborter.abort();
    await Promise.allSettled(this.running);
    // Gelingt das Verwerfen nicht (Server nicht mehr erreichbar), räumt der Bridge-Server
    // liegen gebliebene Übertragungen später selbst auf.
    await this.client.discard(this.id).catch(() => undefined);
  }
}
