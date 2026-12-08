import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Dateien des Serverprozesses: Exportordner und gespeicherte Projekte.
 *
 * Der Editor liefert Namen und Pfade. Sie werden hier geprüft, bevor etwas geschrieben oder
 * gelesen wird: nur einfache Namen, keine Wege aus dem jeweiligen Ordner hinaus.
 */

export const PROJECT_EXTENSION = '.previs';
const MAX_NAME = 100;
/** Unter Windows nicht erlaubte Gerätenamen. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

export class FileError extends Error {}

/**
 * Macht aus einem Anzeigenamen einen Datei- oder Ordnernamen: Trennzeichen und Steuerzeichen
 * werden ersetzt, Punkte und Leerzeichen am Rand entfernt. Liefert '' bei unbrauchbaren Namen.
 * @param {unknown} input
 */
export function safeName(input) {
  let name = String(input ?? '')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '');
  if (name.length > MAX_NAME) name = name.slice(0, MAX_NAME).replace(/[. ]+$/g, '');
  if (name === '' || RESERVED.test(name)) return '';
  return name;
}

/**
 * Prüft einen Pfad innerhalb eines Exportpakets, z. B. "kamera_1/depth/frame_000012.png".
 * Erlaubt sind nur Teile aus Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich.
 * @param {unknown} input
 * @returns {string[]} die Teile des Pfads
 */
export function safeRelativePath(input) {
  const text = String(input ?? '');
  if (text === '' || text.length > 400) throw new FileError('Ungültiger Dateipfad.');
  const parts = text.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..' || !/^[\p{L}\p{N}._-]+$/u.test(part) || part.startsWith('.') || part.endsWith('.') || RESERVED.test(part.split('.')[0])) {
      throw new FileError(`Ungültiger Dateipfad „${text.slice(0, 80)}“.`);
    }
  }
  if (parts.length > 8) throw new FileError('Der Dateipfad ist zu tief verschachtelt.');
  return parts;
}

/** Liegt `target` innerhalb von `base`? Beide Pfade müssen bereits aufgelöst sein. */
function isInside(base, target) {
  const relative = path.relative(base, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/** Erster freier Name: „name“, „name-2“, „name-3“ … */
async function freeName(dir, name, extension = '') {
  for (let i = 1; i < 10000; i++) {
    const candidate = i === 1 ? `${name}${extension}` : `${name}-${i}${extension}`;
    if (!(await exists(path.join(dir, candidate)))) return candidate;
  }
  throw new FileError('Es ließ sich kein freier Name finden.');
}

function megabytes(bytes) {
  return `${Math.round(bytes / (1024 * 1024)).toLocaleString('de-DE')} MB`;
}

/**
 * Ein laufender Schreibauftrag des Editors: ein Exportordner oder eine Projektdatei.
 * Geschrieben wird unter einem vorläufigen Namen; erst `commit()` macht das Ergebnis sichtbar.
 */
class WriteJob {
  files = 0;
  bytes = 0;
  closed = false;
  /** Bereits angelegte Unterordner. */
  #dirs = new Set();

  /**
   * @param {'export' | 'project'} kind
   * @param {string} root        Zielordner (Exporte bzw. Projekte)
   * @param {string} temp        vorläufiger Ordner bzw. vorläufige Datei
   * @param {string} name        gewünschter endgültiger Name
   * @param {{ overwrite: boolean, maxBytes: number, maxFiles: number }} options
   */
  constructor(kind, root, temp, name, options) {
    this.kind = kind;
    this.root = root;
    this.temp = temp;
    this.name = name;
    this.options = options;
  }

  /**
   * @param {string} relativePath
   * @param {Uint8Array} data
   */
  async write(relativePath, data) {
    if (this.closed) throw new FileError('Der Schreibauftrag ist bereits abgeschlossen.');
    if (this.files + 1 > this.options.maxFiles) throw new FileError(`Der Export überschreitet die Höchstzahl von ${this.options.maxFiles.toLocaleString('de-DE')} Dateien.`);
    if (this.bytes + data.length > this.options.maxBytes) {
      throw new FileError(`Der Export überschreitet die zulässige Gesamtgröße von ${megabytes(this.options.maxBytes)} (Startoption --max-export-gb).`);
    }
    if (this.kind === 'project') {
      if (this.files > 0) throw new FileError('Ein Projekt besteht aus genau einer Datei.');
      await writeFile(this.temp, data);
    } else {
      const parts = safeRelativePath(relativePath);
      const target = path.join(this.temp, ...parts);
      if (!isInside(this.temp, target)) throw new FileError('Ungültiger Dateipfad.');
      const dir = path.dirname(target);
      if (!this.#dirs.has(dir)) {
        await mkdir(dir, { recursive: true });
        this.#dirs.add(dir);
      }
      await writeFile(target, data);
    }
    this.files += 1;
    this.bytes += data.length;
  }

  /** Schließt ab und liefert den endgültigen Pfad. */
  async commit() {
    if (this.closed) throw new FileError('Der Schreibauftrag ist bereits abgeschlossen.');
    this.closed = true;
    if (this.files === 0) {
      await this.#discard();
      throw new FileError('Es wurde keine Datei übertragen.');
    }
    let finalName;
    if (this.kind === 'project') {
      finalName = `${this.name}${PROJECT_EXTENSION}`;
      if (!this.options.overwrite && (await exists(path.join(this.root, finalName)))) {
        await this.#discard();
        throw new FileError(`„${finalName}“ gibt es im Projektordner bereits. Mit overwrite: true wird die Datei ersetzt.`);
      }
    } else {
      finalName = await freeName(this.root, this.name);
    }
    const target = path.join(this.root, finalName);
    await rename(this.temp, target);
    return { path: target, name: finalName, files: this.files, bytes: this.bytes };
  }

  /** Bricht ab und entfernt alles, was dieser Auftrag angelegt hat. */
  async abort() {
    if (this.closed) return;
    this.closed = true;
    await this.#discard();
  }

  async #discard() {
    // Der vorläufige Name wurde von diesem Prozess selbst gebildet und liegt im Zielordner.
    if (isInside(this.root, this.temp)) await rm(this.temp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export class FileStore {
  /**
   * @param {{ dir: string, maxExportBytes?: number, maxFiles?: number }} options
   */
  constructor(options) {
    this.base = path.resolve(options.dir);
    this.exports = path.join(this.base, 'exporte');
    this.projects = path.join(this.base, 'projekte');
    this.maxExportBytes = options.maxExportBytes ?? 20 * 1024 ** 3;
    this.maxFiles = options.maxFiles ?? 200_000;
  }

  folders() {
    return { exports: this.exports, projects: this.projects };
  }

  /**
   * Beginnt einen Schreibauftrag.
   * @param {'export' | 'project'} kind
   * @param {unknown} name
   * @param {{ overwrite?: boolean }} [options]
   */
  async open(kind, name, options = {}) {
    if (kind !== 'export' && kind !== 'project') throw new FileError('Unbekannte Art von Schreibauftrag.');
    let clean = safeName(name);
    if (kind === 'project' && clean.toLowerCase().endsWith(PROJECT_EXTENSION)) clean = safeName(clean.slice(0, -PROJECT_EXTENSION.length));
    if (clean === '') throw new FileError(kind === 'project' ? 'Der Dateiname ist nicht verwendbar.' : 'Der Ordnername ist nicht verwendbar.');
    const root = kind === 'project' ? this.projects : this.exports;
    await mkdir(root, { recursive: true });
    const token = randomBytes(4).toString('hex');
    const temp = path.join(root, `.${clean}.unvollstaendig-${token}`);
    if (kind === 'project') {
      if (!options.overwrite && (await exists(path.join(root, `${clean}${PROJECT_EXTENSION}`)))) {
        throw new FileError(`„${clean}${PROJECT_EXTENSION}“ gibt es im Projektordner bereits. Mit overwrite: true wird die Datei ersetzt.`);
      }
    } else {
      await mkdir(temp);
    }
    return new WriteJob(kind, root, temp, clean, {
      overwrite: options.overwrite === true,
      maxBytes: kind === 'project' ? Math.min(this.maxExportBytes, 2 * 1024 ** 3) : this.maxExportBytes,
      maxFiles: kind === 'project' ? 1 : this.maxFiles,
    });
  }

  /** Gespeicherte Projekte im Projektordner, neueste zuerst. */
  async listProjects(limit = 100) {
    let names;
    try {
      names = await readdir(this.projects);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (name.startsWith('.') || !name.toLowerCase().endsWith(PROJECT_EXTENSION)) continue;
      try {
        const info = await stat(path.join(this.projects, name));
        if (info.isFile()) out.push({ file_name: name, bytes: info.size, modified: info.mtime.toISOString() });
      } catch {
        // inzwischen gelöscht
      }
    }
    out.sort((a, b) => (a.modified < b.modified ? 1 : -1));
    return out.slice(0, limit);
  }

  /**
   * Liest ein gespeichertes Projekt.
   * @param {unknown} fileName  Name im Projektordner, mit oder ohne Endung
   */
  async readProject(fileName) {
    let clean = safeName(fileName);
    if (clean === '' || clean !== String(fileName ?? '').trim()) throw new FileError('Der Dateiname ist nicht verwendbar. Erwartet wird ein Name aus dem Projektordner, ohne Ordnerangabe.');
    if (!clean.toLowerCase().endsWith(PROJECT_EXTENSION)) clean += PROJECT_EXTENSION;
    const target = path.join(this.projects, clean);
    if (!isInside(this.projects, target)) throw new FileError('Der Dateiname ist nicht verwendbar.');
    let info;
    try {
      info = await stat(target);
    } catch {
      const known = (await this.listProjects(20)).map((entry) => entry.file_name);
      throw new FileError(`„${clean}“ liegt nicht im Projektordner ${this.projects}.${known.length > 0 ? ` Vorhanden: ${known.join(', ')}.` : ' Der Ordner enthält noch keine Projekte.'}`);
    }
    if (!info.isFile()) throw new FileError(`„${clean}“ ist keine Datei.`);
    if (info.size > 2 * 1024 ** 3) throw new FileError(`„${clean}“ ist zu groß (${megabytes(info.size)}).`);
    return { name: clean, path: target, data: await readFile(target) };
  }
}
