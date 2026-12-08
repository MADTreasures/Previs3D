import { Zip, ZipPassThrough } from 'fflate';

/**
 * Ausgabeziele des Exports. Alle Ziele nehmen Datei für Datei entgegen, damit nie die
 * gesamte Sequenz im Arbeitsspeicher liegen muss.
 *
 *  - ZipFileSink:   schreibt ein ZIP fortlaufend in eine vom Benutzer gewählte Datei
 *                   (File System Access API, Chromium-Browser).
 *  - ZipBlobSink:   baut das ZIP stückweise aus Blobs auf und lädt es am Ende herunter
 *                   (alle Browser; der Browser darf große Blobs auf den Datenträger auslagern).
 *  - FolderSink:    schreibt einzelne Dateien in einen gewählten Ordner (Chromium-Browser).
 *  - MemorySink:    hält die Dateien im Speicher (Vorschau, Einzelbild, Tests).
 *  - BridgeSink:    überträgt die Dateien direkt an ComfyUI (src/bridge/sink.ts).
 */

export interface SinkResult {
  kind: 'zip-file' | 'zip-download' | 'folder' | 'memory' | 'png-download' | 'video-download' | 'comfyui';
  /** Anzeigename des Ziels (Dateiname, Ordnername oder Kanal und Stand). */
  name: string;
  files: number;
  bytes: number;
  /** Vollständiger Pfad des Ziels, wenn er bekannt ist (Ordner des MCP-Servers). */
  path?: string;
  /** Nur bei Downloads: das fertige Objekt zum Speichern. */
  blob?: Blob;
  /** Nur bei der Übertragung an ComfyUI: wohin der Stand ging. */
  bridge?: BridgeDelivery;
}

/** Ergebnis einer Übertragung an das Custom-Node-Paket „Previs Bridge“. */
export interface BridgeDelivery {
  /** Adresse des Bridge-Servers. */
  address: string;
  channel: string;
  /** Nummer des veröffentlichten Stands, z. B. „000004“. */
  revision: string;
  /** Der Editor hat verlangt, den in ComfyUI geöffneten Workflow zu starten. */
  runRequested: boolean;
  /** Das Paket läuft in einer ComfyUI-Instanz. */
  comfyRunning: boolean;
  /** Zahl der geöffneten ComfyUI-Fenster; null, wenn unbekannt. */
  clients: number | null;
}

export interface ExportSink {
  /** Schreibt eine Datei; `path` mit Schrägstrichen, z. B. "rgb/frame_000000.png". */
  write(path: string, data: Uint8Array): Promise<void>;
  /** Schließt das Ziel ordnungsgemäß ab. */
  close(): Promise<SinkResult>;
  /** Bricht ab und räumt auf, soweit möglich. */
  abort(): Promise<void>;
  readonly files: number;
  readonly bytes: number;
}

// ---------------------------------------------------------------------------
// Typen der File System Access API (nicht in allen TypeScript-Umgebungen vorhanden)
// ---------------------------------------------------------------------------

interface WritableLike {
  write(data: BufferSource | Blob): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}
export interface FileHandleLike {
  name: string;
  createWritable(options?: { keepExistingData?: boolean }): Promise<WritableLike>;
  /** Löscht die Datei (nicht in allen Browsern vorhanden). */
  remove?(): Promise<void>;
}
export interface DirectoryHandleLike {
  name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry?(name: string, options?: { recursive?: boolean }): Promise<void>;
}
interface PickerWindow {
  showSaveFilePicker?: (options?: unknown) => Promise<FileHandleLike>;
  showDirectoryPicker?: (options?: unknown) => Promise<DirectoryHandleLike>;
}

const pickerWindow = (): PickerWindow => (typeof window === 'undefined' ? {} : (window as unknown as PickerWindow));

export function canPickSaveFile(): boolean {
  return typeof pickerWindow().showSaveFilePicker === 'function';
}

export function canPickDirectory(): boolean {
  return typeof pickerWindow().showDirectoryPicker === 'function';
}

/** Der Benutzer hat einen Auswahldialog des Browsers geschlossen, ohne etwas zu wählen. */
export function isPickerAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export async function pickSaveFile(suggestedName: string, description: string, extension: string, mime: string): Promise<FileHandleLike> {
  const picker = pickerWindow().showSaveFilePicker;
  if (!picker) throw new Error('Dieser Browser kann nicht direkt in eine Datei schreiben.');
  return picker({ suggestedName, types: [{ description, accept: { [mime]: [extension] } }] });
}

export async function pickDirectory(): Promise<DirectoryHandleLike> {
  const picker = pickerWindow().showDirectoryPicker;
  if (!picker) throw new Error('Dieser Browser kann nicht direkt in einen Ordner schreiben.');
  return picker({ mode: 'readwrite', id: 'previs-export' });
}

// ---------------------------------------------------------------------------
// ZIP (fortlaufend geschrieben, Einträge unkomprimiert – PNG ist bereits komprimiert)
// ---------------------------------------------------------------------------

abstract class ZipSinkBase implements ExportSink {
  files = 0;
  bytes = 0;
  private readonly zip: Zip;
  private error: Error | null = null;
  /** Kette der noch laufenden Schreibvorgänge; sorgt für Reihenfolge und Rückstau. */
  private queue: Promise<void> = Promise.resolve();
  private ended = false;

  constructor() {
    this.zip = new Zip((err, chunk) => {
      if (err) {
        this.error = err;
        return;
      }
      if (chunk && chunk.length > 0) {
        this.queue = this.queue.then(() => this.emit(chunk));
        // Fehler merken, aber die Kette nicht unbehandelt abreißen lassen.
        this.queue.catch((e: unknown) => {
          this.error = this.error ?? (e instanceof Error ? e : new Error(String(e)));
        });
      }
    });
  }

  /** Nimmt ein Stück der ZIP-Datei entgegen. */
  protected abstract emit(chunk: Uint8Array): Promise<void>;
  protected abstract finish(): Promise<SinkResult>;
  protected abstract discard(): Promise<void>;

  async write(path: string, data: Uint8Array): Promise<void> {
    if (this.error) throw this.error;
    const entry = new ZipPassThrough(path);
    this.zip.add(entry);
    entry.push(data, true);
    this.files++;
    this.bytes += data.length;
    await this.queue;
    if (this.error) throw this.error;
  }

  async close(): Promise<SinkResult> {
    if (!this.ended) {
      this.ended = true;
      this.zip.end();
    }
    await this.queue;
    if (this.error) throw this.error;
    return this.finish();
  }

  async abort(): Promise<void> {
    this.ended = true;
    try {
      this.zip.terminate();
    } catch {
      // bereits beendet
    }
    await this.queue.catch(() => undefined);
    await this.discard().catch(() => undefined);
  }
}

export class ZipFileSink extends ZipSinkBase {
  private writable: WritableLike | null = null;

  private constructor(private readonly handle: FileHandleLike) {
    super();
  }

  static async create(handle: FileHandleLike): Promise<ZipFileSink> {
    const sink = new ZipFileSink(handle);
    sink.writable = await handle.createWritable();
    return sink;
  }

  protected async emit(chunk: Uint8Array): Promise<void> {
    await this.writable!.write(chunk as Uint8Array<ArrayBuffer>);
  }

  protected async finish(): Promise<SinkResult> {
    await this.writable!.close();
    return { kind: 'zip-file', name: this.handle.name, files: this.files, bytes: this.bytes };
  }

  protected async discard(): Promise<void> {
    // Ohne close() verwirft der Browser den bisher geschriebenen Inhalt. Die beim Auswählen
    // angelegte leere Datei wird – wo der Browser das erlaubt – wieder entfernt.
    await this.writable?.abort?.();
    await this.handle.remove?.().catch(() => undefined);
  }
}

export class ZipBlobSink extends ZipSinkBase {
  private parts: Blob[] = [];
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;

  constructor(private readonly fileName: string) {
    super();
  }

  protected async emit(chunk: Uint8Array): Promise<void> {
    this.pending.push(chunk);
    this.pendingBytes += chunk.length;
    // In Blöcken zu etwa 8 MB an den Browser übergeben; dieser kann sie auslagern.
    if (this.pendingBytes >= 8 * 1024 * 1024) this.flush();
  }

  private flush(): void {
    if (this.pending.length === 0) return;
    this.parts.push(new Blob(this.pending as BlobPart[]));
    this.pending = [];
    this.pendingBytes = 0;
  }

  protected async finish(): Promise<SinkResult> {
    this.flush();
    const blob = new Blob(this.parts, { type: 'application/zip' });
    this.parts = [];
    return { kind: 'zip-download', name: this.fileName, files: this.files, bytes: this.bytes, blob };
  }

  protected async discard(): Promise<void> {
    this.parts = [];
    this.pending = [];
  }
}

// ---------------------------------------------------------------------------
// Ordner
// ---------------------------------------------------------------------------

export class FolderSink implements ExportSink {
  files = 0;
  bytes = 0;
  private readonly directories = new Map<string, Promise<DirectoryHandleLike>>();

  constructor(
    private readonly root: DirectoryHandleLike,
    private readonly label: string,
  ) {}

  /** Legt optional einen Unterordner an und liefert das Ziel. */
  static async create(base: DirectoryHandleLike, subfolder: string | null): Promise<FolderSink> {
    if (!subfolder) return new FolderSink(base, base.name);
    const root = await base.getDirectoryHandle(subfolder, { create: true });
    return new FolderSink(root, `${base.name}/${subfolder}`);
  }

  private directory(path: string): Promise<DirectoryHandleLike> {
    if (path === '') return Promise.resolve(this.root);
    let dir = this.directories.get(path);
    if (!dir) {
      const cut = path.lastIndexOf('/');
      const parent = this.directory(cut < 0 ? '' : path.slice(0, cut));
      const name = cut < 0 ? path : path.slice(cut + 1);
      dir = parent.then((p) => p.getDirectoryHandle(name, { create: true }));
      this.directories.set(path, dir);
    }
    return dir;
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    const cut = path.lastIndexOf('/');
    const dir = await this.directory(cut < 0 ? '' : path.slice(0, cut));
    const handle = await dir.getFileHandle(cut < 0 ? path : path.slice(cut + 1), { create: true });
    const writable = await handle.createWritable();
    await writable.write(data as Uint8Array<ArrayBuffer>);
    await writable.close();
    this.files++;
    this.bytes += data.length;
  }

  async close(): Promise<SinkResult> {
    return { kind: 'folder', name: this.label, files: this.files, bytes: this.bytes };
  }

  async abort(): Promise<void> {
    // Bereits geschriebene Dateien bleiben stehen; der Abschlussbericht weist darauf hin.
  }
}

// ---------------------------------------------------------------------------
// Arbeitsspeicher
// ---------------------------------------------------------------------------

export class MemorySink implements ExportSink {
  files = 0;
  bytes = 0;
  readonly entries = new Map<string, Uint8Array>();

  async write(path: string, data: Uint8Array): Promise<void> {
    this.entries.set(path, data);
    this.files++;
    this.bytes += data.length;
  }

  async close(): Promise<SinkResult> {
    return { kind: 'memory', name: 'Arbeitsspeicher', files: this.files, bytes: this.bytes };
  }

  async abort(): Promise<void> {
    this.entries.clear();
  }
}
