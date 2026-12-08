import { ToolError } from './args';

/**
 * Gemeinsame Typen der Werkzeuge der KI-Anbindung.
 */

export interface ToolImage {
  mime: string;
  base64: string;
  label?: string;
}

export interface ToolAnswer {
  data: unknown;
  images?: ToolImage[];
}

/** Schreibauftrag beim MCP-Server: ein Exportordner oder eine Projektdatei. */
export interface FileJob {
  write(path: string, data: Uint8Array): Promise<void>;
  commit(): Promise<{ path: string; name: string; files: number; bytes: number }>;
  abort(): Promise<void>;
}

export type OpenFileJob = (kind: 'export' | 'project', name: string, options?: { overwrite?: boolean }) => Promise<FileJob>;

export interface ToolContext {
  /** Name des aufrufenden Programms (ChatGPT, Claude …), soweit bekannt. */
  client: string;
  signal: AbortSignal;
  /** Dateien, die der Server dem Auftrag mitgegeben hat (open_project). */
  attachments: { name: string; data: Uint8Array }[];
  /** Nur lesen: ändernde Werkzeuge werden abgelehnt. */
  readOnly: boolean;
  /** Öffnet einen Schreibauftrag beim Server; null ohne Serververbindung (Tests). */
  openFileJob: OpenFileJob | null;
}

export const answer = (data: unknown, images?: ToolImage[]): ToolAnswer => ({ data, images });

/** Macht aus einem Fehler der Anwendung (deutsche Meldung) einen Werkzeugfehler. */
export function toolError(error: unknown): ToolError {
  if (error instanceof ToolError) return error;
  return new ToolError(error instanceof Error ? error.message : String(error));
}
