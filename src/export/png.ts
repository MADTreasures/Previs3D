import { zlibSync } from 'fflate';

/**
 * Eigenständiger PNG-Encoder für die Referenz-Exporte.
 *
 * Unterstützt 8 und 16 Bit pro Kanal sowie Graustufen, Graustufen + Alpha, RGB
 * und RGBA. Die Daten werden verlustfrei und ohne jede Farbumrechnung geschrieben:
 * kein Gamma-, kein sRGB-Chunk, außer er wird ausdrücklich angefordert.
 * 16-Bit-Dateien sind echte 16-Bit-PNGs (Big-Endian-Samples nach PNG-Spezifikation).
 */

export interface PngImage {
  width: number;
  height: number;
  /** 1 = Grau, 2 = Grau + Alpha, 3 = RGB, 4 = RGBA */
  channels: 1 | 2 | 3 | 4;
  bitDepth: 8 | 16;
  /** Zeilenweise von oben nach unten. Bei 16 Bit ein Uint16Array in Maschinenreihenfolge. */
  data: Uint8Array | Uint8ClampedArray | Uint16Array;
}

export interface PngOptions {
  /** zlib-Kompressionsstufe 0–9 (Standard 4: guter Kompromiss für Sequenzen). */
  level?: number;
  /** Zeilenfilter: 'adaptive' wählt je Zeile den besten Filter, 'up'/'sub' sind schneller. */
  filter?: 'adaptive' | 'none' | 'sub' | 'up';
  /** Schreibt einen sRGB-Chunk (nur für das RGB-Bild sinnvoll, nicht für Datenbilder). */
  srgb?: boolean;
  /** Textfelder (tEXt), z. B. { Software: 'Previs Studio' }. Nur Latin-1. */
  text?: Record<string, string>;
}

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const COLOR_TYPE: Record<number, number> = { 1: 0, 2: 4, 3: 2, 4: 6 };

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

export function crc32(data: Uint8Array, start = 0, end = data.length): number {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  view.setUint32(8 + payload.length, crc32(out, 4, 8 + payload.length));
  return out;
}

function latin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i] = code < 256 ? code : 63;
  }
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Wendet einen PNG-Zeilenfilter an und gibt die Summe der Absolutwerte zurück (Auswahlheuristik). */
function filterRow(
  type: number,
  cur: Uint8Array,
  prev: Uint8Array | null,
  bpp: number,
  out: Uint8Array,
  outOffset: number,
): number {
  const n = cur.length;
  const o = outOffset + 1;
  let sum = 0;
  let v = 0;
  out[outOffset] = type;
  // Je Filtertyp eine eigene Schleife: deutlich schneller als eine Verzweigung pro Byte.
  if (type === 0) {
    for (let i = 0; i < n; i++) {
      v = cur[i];
      out[o + i] = v;
      sum += v < 128 ? v : 256 - v;
    }
  } else if (type === 1) {
    for (let i = 0; i < n; i++) {
      v = (cur[i] - (i >= bpp ? cur[i - bpp] : 0)) & 0xff;
      out[o + i] = v;
      sum += v < 128 ? v : 256 - v;
    }
  } else if (type === 2) {
    // Erste Zeile: Die Zeile darüber gilt als 0, die Werte bleiben also unverändert.
    for (let i = 0; i < n; i++) {
      v = (cur[i] - (prev ? prev[i] : 0)) & 0xff;
      out[o + i] = v;
      sum += v < 128 ? v : 256 - v;
    }
  } else if (type === 3) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      v = (cur[i] - ((a + b) >> 1)) & 0xff;
      out[o + i] = v;
      sum += v < 128 ? v : 256 - v;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      v = (cur[i] - paeth(a, b, c)) & 0xff;
      out[o + i] = v;
      sum += v < 128 ? v : 256 - v;
    }
  }
  return sum;
}

export function encodePng(image: PngImage, options: PngOptions = {}): Uint8Array {
  const { width, height, channels, bitDepth } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Ungültige Bildgröße ${width} × ${height}`);
  }
  const samples = width * height * channels;
  if (image.data.length !== samples) {
    throw new Error(`Bilddaten haben ${image.data.length} Werte, erwartet werden ${samples}`);
  }
  if (bitDepth === 16 && !(image.data instanceof Uint16Array)) {
    throw new Error('16-Bit-PNG erwartet ein Uint16Array');
  }
  if (bitDepth === 8 && image.data instanceof Uint16Array) {
    throw new Error('8-Bit-PNG erwartet ein Uint8Array');
  }

  const bytesPerSample = bitDepth / 8;
  const bpp = channels * bytesPerSample;
  const rowBytes = width * bpp;

  // Rohdaten in PNG-Bytefolge (Big Endian bei 16 Bit).
  let raw: Uint8Array;
  if (bitDepth === 16) {
    const src = image.data as Uint16Array;
    raw = new Uint8Array(samples * 2);
    for (let i = 0, j = 0; i < samples; i++, j += 2) {
      const v = src[i];
      raw[j] = v >>> 8;
      raw[j + 1] = v & 0xff;
    }
  } else {
    raw = image.data as Uint8Array;
  }

  const mode = options.filter ?? 'adaptive';
  const filtered = new Uint8Array((rowBytes + 1) * height);
  const scratch = mode === 'adaptive' ? new Uint8Array(rowBytes + 1) : null;
  const fixedType = mode === 'none' ? 0 : mode === 'sub' ? 1 : mode === 'up' ? 2 : -1;

  for (let y = 0; y < height; y++) {
    const cur = raw.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? raw.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    const offset = y * (rowBytes + 1);
    if (fixedType >= 0) {
      filterRow(fixedType, cur, prev, bpp, filtered, offset);
      continue;
    }
    let bestSum = Infinity;
    for (let type = 0; type < 5; type++) {
      const sum = filterRow(type, cur, prev, bpp, scratch!, 0);
      if (sum < bestSum) {
        bestSum = sum;
        filtered.set(scratch!, offset);
      }
      if (sum === 0) break;
    }
  }

  const level = Math.min(9, Math.max(0, options.level ?? 4)) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  const compressed = zlibSync(filtered, { level });

  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = bitDepth;
  ihdr[9] = COLOR_TYPE[channels];
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const parts: Uint8Array[] = [SIGNATURE, chunk('IHDR', ihdr)];
  if (options.srgb) parts.push(chunk('sRGB', new Uint8Array([0])));
  if (options.text) {
    for (const [key, value] of Object.entries(options.text)) {
      const k = latin1(key.slice(0, 79));
      const v = latin1(value);
      const payload = new Uint8Array(k.length + 1 + v.length);
      payload.set(k, 0);
      payload.set(v, k.length + 1);
      parts.push(chunk('tEXt', payload));
    }
  }
  parts.push(chunk('IDAT', compressed), chunk('IEND', new Uint8Array(0)));

  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Spiegelt ein Bild vertikal (WebGL liefert Zeilen von unten nach oben). */
export function flipRows<T extends Uint8Array | Uint16Array>(data: T, width: number, height: number, channels: number): T {
  const row = width * channels;
  const tmp = data.slice(0, row);
  for (let y = 0; y < height >> 1; y++) {
    const top = y * row;
    const bottom = (height - 1 - y) * row;
    tmp.set(data.subarray(top, top + row));
    data.copyWithin(top, bottom, bottom + row);
    data.set(tmp, bottom);
  }
  return data;
}
