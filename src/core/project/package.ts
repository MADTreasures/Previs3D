import { Zip, ZipDeflate, ZipPassThrough, strToU8, strFromU8, unzipSync } from 'fflate';
import type { ProjectDoc } from '../types';
import { ProjectFormatError, parseProject, serializeProject } from './serialize';

/**
 * Portables Projektpaket (.previs).
 *
 * Ein .previs ist ein ZIP-Archiv mit festem Aufbau:
 *
 *   project.json                    Szenen- und Projektdaten (Format siehe core/types.ts)
 *   assets/<assetId>/<pfad>         alle importierten Dateien: GLB, glTF, .bin, Texturen
 *
 * Die Asset-IDs im Archiv entsprechen `doc.assets`. Das Paket enthält damit alles,
 * was zum vollständigen Wiederöffnen auf einem anderen Rechner nötig ist.
 */

export const PACKAGE_EXTENSION = '.previs';
export const PACKAGE_MIME = 'application/zip';
export const PROJECT_FILE = 'project.json';
export const ASSET_DIR = 'assets';

export function assetFileKey(assetId: string, path: string): string {
  return `${assetId}/${path}`;
}

export function normalizeAssetPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

export type AssetFileReader = (assetId: string, path: string) => Promise<Uint8Array | null>;

export interface PackageWriteResult {
  blob: Blob;
  /** Dateien, die im Projekt verzeichnet, aber nicht mehr auffindbar waren. */
  missing: string[];
}

/** Bereits komprimierte Formate werden nur gespeichert, nicht erneut komprimiert. */
function isCompressed(path: string): boolean {
  return /\.(png|jpe?g|webp|ktx2|avif|basis|glb|zip)$/i.test(path);
}

export async function writePackage(
  doc: ProjectDoc,
  readAssetFile: AssetFileReader,
  onProgress?: (done: number, total: number) => void,
): Promise<PackageWriteResult> {
  const chunks: Uint8Array[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else chunks.push(chunk);
  });

  const add = (name: string, data: Uint8Array, compress: boolean) => {
    const entry = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    zip.add(entry);
    entry.push(data, true);
  };

  add(PROJECT_FILE, strToU8(serializeProject(doc)), true);

  const entries: { assetId: string; path: string }[] = [];
  for (const asset of Object.values(doc.assets)) {
    for (const file of asset.files) entries.push({ assetId: asset.id, path: file.path });
  }
  const missing: string[] = [];
  let done = 0;
  for (const entry of entries) {
    const data = await readAssetFile(entry.assetId, entry.path);
    if (!data) missing.push(assetFileKey(entry.assetId, entry.path));
    else add(`${ASSET_DIR}/${entry.assetId}/${normalizeAssetPath(entry.path)}`, data, !isCompressed(entry.path));
    done++;
    onProgress?.(done, entries.length);
    if (failure) throw failure;
  }
  zip.end();
  if (failure) throw failure;
  return { blob: new Blob(chunks as BlobPart[], { type: PACKAGE_MIME }), missing };
}

export interface PackageReadResult {
  doc: ProjectDoc;
  warnings: string[];
  /** Enthaltene Assetdateien, Schlüssel: assetFileKey(assetId, pfad). */
  files: Map<string, Uint8Array>;
  /** Im Projekt verzeichnete, im Paket aber fehlende Dateien. */
  missing: string[];
}

function isZip(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && (data[2] === 3 || data[2] === 5) && (data[3] === 4 || data[3] === 6);
}

export function readPackage(data: Uint8Array): PackageReadResult {
  if (data.length === 0) throw new ProjectFormatError('Die Projektdatei ist leer.');

  if (!isZip(data)) {
    // Reine project.json (ohne Assets) wird ebenfalls akzeptiert.
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      throw new ProjectFormatError('Die Datei ist weder ein Previs-Studio-Paket (.previs) noch eine Projekt-JSON-Datei.');
    }
    const { doc, warnings } = parseProject(text);
    const missing = listExpectedFiles(doc);
    if (missing.length > 0) {
      warnings.push(
        'Diese Datei enthält nur die Szenendaten. Die importierten 3D-Modelle fehlen und werden als Platzhalter angezeigt.',
      );
    }
    return { doc, warnings, files: new Map(), missing };
  }

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data);
  } catch (error) {
    throw new ProjectFormatError('Das Projektpaket ist beschädigt und lässt sich nicht entpacken.', [
      error instanceof Error ? error.message : String(error),
    ]);
  }
  const projectEntry = entries[PROJECT_FILE];
  if (!projectEntry) {
    throw new ProjectFormatError(
      'Das Archiv ist kein Previs-Studio-Paket: Die Datei „project.json“ fehlt. (ZIP-Dateien mit exportierten Bildsequenzen lassen sich nicht als Projekt öffnen.)',
    );
  }
  const { doc, warnings } = parseProject(strFromU8(projectEntry));

  const files = new Map<string, Uint8Array>();
  const prefix = `${ASSET_DIR}/`;
  for (const [name, bytes] of Object.entries(entries)) {
    if (!name.startsWith(prefix) || name.endsWith('/')) continue;
    const rest = name.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) continue;
    const assetId = rest.slice(0, slash);
    const path = normalizeAssetPath(rest.slice(slash + 1));
    if (!path) continue;
    files.set(assetFileKey(assetId, path), bytes);
  }

  const missing = listExpectedFiles(doc).filter((key) => !files.has(key));
  if (missing.length > 0) {
    warnings.push(
      `Im Paket fehlen ${missing.length === 1 ? 'eine Assetdatei' : `${missing.length} Assetdateien`}. Betroffene Modelle werden als Platzhalter angezeigt.`,
    );
  }
  return { doc, warnings, files, missing };
}

function listExpectedFiles(doc: ProjectDoc): string[] {
  const out: string[] = [];
  for (const asset of Object.values(doc.assets)) {
    for (const file of asset.files) out.push(assetFileKey(asset.id, normalizeAssetPath(file.path)));
  }
  return out;
}

export function packageFileName(projectName: string): string {
  const safe = projectName
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  return `${safe || 'Projekt'}${PACKAGE_EXTENSION}`;
}
