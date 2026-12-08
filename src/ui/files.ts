/** Dateiauswahl und Drag-and-drop – ohne Abhängigkeit von React. */

export const MODEL_ACCEPT = '.glb,.gltf,.fbx,.obj,.mtl,.bin,.png,.jpg,.jpeg,.webp,.ktx2,.avif,.basis,.tga,.bmp,.gif';
export const PROJECT_ACCEPT = '.previs,.zip,.json';

export function pickFiles(options: { accept?: string; multiple?: boolean; directory?: boolean }): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (options.accept) input.accept = options.accept;
    input.multiple = !!options.multiple || !!options.directory;
    if (options.directory) input.setAttribute('webkitdirectory', '');
    input.style.display = 'none';
    input.dataset.testid = 'file-input';
    document.body.appendChild(input);
    let done = false;
    const finish = (files: File[]) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => finish(Array.from(input.files ?? [])));
    input.addEventListener('cancel', () => finish([]));
    input.click();
  });
}

interface EntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (ok: (file: File) => void, fail: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (entries: EntryLike[]) => void, fail: (e: unknown) => void) => void };
}

function withPath(file: File, path: string): File {
  // Der relative Pfad wird beim Import benötigt, um Begleitdateien in Unterordnern zuzuordnen.
  Object.defineProperty(file, 'relativePath', { value: path.replace(/^\/+/, ''), configurable: true });
  return file;
}

async function readEntry(entry: EntryLike, out: File[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, fail) => entry.file!(ok, fail));
    out.push(withPath(file, entry.fullPath || file.name));
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    // readEntries liefert die Einträge in Portionen; so lange lesen, bis nichts mehr kommt.
    for (;;) {
      const batch = await new Promise<EntryLike[]>((ok, fail) => reader.readEntries(ok, fail));
      if (batch.length === 0) break;
      for (const child of batch) await readEntry(child, out);
    }
  }
}

/** Sammelt alle abgelegten Dateien ein, auch aus ganzen Ordnern (mit relativem Pfad). */
export async function collectDroppedFiles(data: DataTransfer): Promise<File[]> {
  const entries: EntryLike[] = [];
  const plain: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue;
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => EntryLike | null }).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
    else {
      const file = item.getAsFile();
      if (file) plain.push(file);
    }
  }
  if (entries.length === 0 && plain.length === 0) return Array.from(data.files ?? []);
  const out: File[] = [...plain];
  for (const entry of entries) {
    try {
      await readEntry(entry, out);
    } catch (e) {
      console.warn('Abgelegter Eintrag konnte nicht gelesen werden', entry.name, e);
    }
  }
  return out;
}

export function hasFiles(e: DragEvent | React.DragEvent): boolean {
  const types = e.dataTransfer?.types;
  return !!types && Array.from(types).includes('Files');
}
