/**
 * Linienbilder für den Export – reine Rechenfunktionen ohne Zugriff auf den Renderer.
 *
 *  - Konturen und Lineart entstehen aus den Daten-Durchläufen desselben Frames: Objekt-IDs
 *    (Umrisse), Tiefe (Überdeckungen innerhalb eines Objekts) und Normalen (Flächenknicke).
 *    Sie hängen damit nur von der Geometrie ab, nicht von Licht, Schatten oder Texturen.
 *  - Canny-Kanten entstehen aus dem Farbbild, nach demselben Verfahren und mit denselben
 *    Schwellen wie `cv2.Canny(bild, low, high)` in OpenCV (Sobel 3 × 3, L1-Norm).
 */

// ---------------------------------------------------------------------------
// Konturen und Lineart
// ---------------------------------------------------------------------------

/** Ab dieser relativen Änderung der Entfernung zwischen zwei Nachbarn kommt eine Überdeckung in Betracht (0,05 %). */
const DEPTH_JUMP_RELATIVE = 0.0005;
/** Eine Überdeckung liegt vor, wenn der Sprung so viel größer ist als das Gefälle der hinteren Fläche … */
const DEPTH_JUMP_FAR_FACTOR = 3;
/** … und zugleich größer als das Gefälle der vorderen Fläche (mit etwas Abstand gegen Rundungsfehler). */
const DEPTH_JUMP_NEAR_FACTOR = 1.25;

export interface LineSources {
  width: number;
  height: number;
  /**
   * Kennbild (RGBA je Bildpunkt): R und G tragen die Nummer des Objekts (0 = Hintergrund oder Boden),
   * B den Bereich innerhalb des Objekts (z. B. Arm, Bein, Rumpf einer Figur).
   */
  ids: Uint8Array;
  /** Kehrwert der Entfernung entlang der Kameraachse je Bildpunkt (auf einer ebenen Fläche im Bild linear). */
  inverseDepth: Float32Array;
  /** Normalenbild (RGBA je Bildpunkt, rgb = Normale · 0,5 + 0,5); nur für Flächenknicke nötig. */
  normals: Uint8Array | null;
}

export interface LineOptions {
  /** Innere Konturen zeichnen: Überdeckungen innerhalb eines Objekts und Grenzen zwischen seinen Bereichen. */
  inner: boolean;
  /** Flächenknicke ab diesem Winkel in Grad zeichnen; `null` = keine. */
  creaseAngle: number | null;
}

/**
 * Bestimmt die Linien-Bildpunkte (1 = Linie). Verglichen wird jeder Bildpunkt mit seinem rechten
 * und seinem nächsten Nachbarn der folgenden Zeile; markiert wird jeweils der Bildpunkt, der näher
 * an der Kamera liegt – die Linie gehört damit zum verdeckenden Objekt.
 *
 *  1. Verschiedene Objekte (oder Objekt und Hintergrund): Umriss.
 *  2. Dasselbe Objekt, verschiedene Bereiche (nur mit `inner`): innere Kontur.
 *  3. Derselbe Bereich, Sprung in der Entfernung (nur mit `inner`): Überdeckung. Der Sprung muss
 *     deutlich größer sein als das Gefälle der hinteren Fläche und größer als das der vorderen. Eine
 *     schräge Ebene, eine Wölbung und ein Knick zwischen zwei zusammenhängenden Flächen ergeben
 *     deshalb keine Linie – wohl aber ein Arm, der dicht vor dem Körper liegt.
 *  4. Derselbe Bereich, Normalen weichen um mehr als den Knickwinkel voneinander ab: Flächenknick.
 */
export function detectLines(src: LineSources, options: LineOptions): Uint8Array {
  const { width, height, inverseDepth: w } = src;
  const count = width * height;
  const ids = new Uint32Array(src.ids.buffer, src.ids.byteOffset, count);
  const normals = options.creaseAngle !== null ? src.normals : null;
  const cosCrease = options.creaseAngle !== null ? Math.cos((Math.min(180, Math.max(0, options.creaseAngle)) * Math.PI) / 180) : 1;
  const inner = options.inner;
  const mask = new Uint8Array(count);
  // Die Bytefolge R, G, B, A liegt je nach Rechner als ABGR oder RGBA im 32-Bit-Wert.
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const OBJECT = littleEndian ? 0x0000ffff : 0xffff0000;
  const AREA = littleEndian ? 0x00ffffff : 0xffffff00;

  const compare = (p: number, q: number, before: number, after: number): void => {
    const a = ids[p] & AREA;
    const b = ids[q] & AREA;
    const objectA = a & OBJECT;
    if (objectA !== (b & OBJECT)) {
      if (objectA === 0) mask[q] = 1;
      else if ((b & OBJECT) === 0) mask[p] = 1;
      else mask[w[p] >= w[q] ? p : q] = 1;
      return;
    }
    if (objectA === 0) return;
    const wp = w[p];
    const wq = w[q];
    if (a !== b) {
      if (inner) mask[wp >= wq ? p : q] = 1;
      return;
    }
    let hit = false;
    if (inner) {
      const jump = Math.abs(wq - wp);
      if (jump > DEPTH_JUMP_RELATIVE * (wp > wq ? wp : wq)) {
        // Gefälle der Fläche auf beiden Seiten des Paars, soweit dort derselbe Bereich weitergeht.
        const slopeP = before >= 0 && (ids[before] & AREA) === a ? Math.abs(wp - w[before]) : -1;
        const slopeQ = after >= 0 && (ids[after] & AREA) === a ? Math.abs(w[after] - wq) : -1;
        const far = wp >= wq ? slopeQ : slopeP;
        const near = wp >= wq ? slopeP : slopeQ;
        if (far >= 0) hit = jump > DEPTH_JUMP_FAR_FACTOR * far && (near < 0 || jump > DEPTH_JUMP_NEAR_FACTOR * near);
        else if (near >= 0) hit = jump > DEPTH_JUMP_FAR_FACTOR * near;
      }
    }
    if (!hit && normals) {
      const i = p * 4;
      const j = q * 4;
      const ax = normals[i] - 127.5;
      const ay = normals[i + 1] - 127.5;
      const az = normals[i + 2] - 127.5;
      const bx = normals[j] - 127.5;
      const by = normals[j + 1] - 127.5;
      const bz = normals[j + 2] - 127.5;
      const dot = ax * bx + ay * by + az * bz;
      hit = dot < cosCrease * Math.sqrt((ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz));
    }
    if (hit) mask[wp >= wq ? p : q] = 1;
  };

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      if (x + 1 < width) compare(p, p + 1, x > 0 ? p - 1 : -1, x + 2 < width ? p + 2 : -1);
      if (y + 1 < height) compare(p, p + width, y > 0 ? p - width : -1, y + 2 < height ? p + 2 * width : -1);
    }
  }
  return mask;
}

/**
 * Zeichnet die Linien in der gewünschten Stärke: Jeder Linien-Bildpunkt wird als weiche Scheibe
 * gestempelt. Die Helligkeit fällt am Rand über einen Bildpunkt ab, sodass Linien beliebiger (auch
 * gebrochener) Stärke mit geglätteten Kanten entstehen. Ergebnis 0 … 255.
 */
export function drawLines(mask: Uint8Array, width: number, height: number, lineWidth: number): Uint8Array {
  const out = new Uint8Array(width * height);
  const half = Math.max(1, lineWidth) / 2 + 0.5;
  const radius = Math.ceil(half) - 1;
  // Scheibe: Helligkeit = Halbe Linienstärke + ½ − Abstand zur Linienmitte, auf 0 … 1 begrenzt.
  const offsets: number[] = [];
  const values: number[] = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const value = Math.round(Math.min(1, half - Math.hypot(dx, dy)) * 255);
      if (value > 0) {
        offsets.push(dx, dy);
        values.push(value);
      }
    }
  }
  const stamps = values.length;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] === 0) continue;
      if (x >= radius && y >= radius && x + radius < width && y + radius < height) {
        for (let k = 0; k < stamps; k++) {
          const i = row + offsets[2 * k + 1] * width + x + offsets[2 * k];
          if (values[k] > out[i]) out[i] = values[k];
        }
      } else {
        for (let k = 0; k < stamps; k++) {
          const sx = x + offsets[2 * k];
          const sy = y + offsets[2 * k + 1];
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
          const i = sy * width + sx;
          if (values[k] > out[i]) out[i] = values[k];
        }
      }
    }
  }
  return out;
}

/**
 * Verkleinert ein Graustufenbild um den ganzzahligen Faktor `scale` (Mittelwert je Block), kehrt die
 * Zeilenfolge um (die Daten des Renderers beginnen unten) und invertiert auf Wunsch.
 */
export function resolveLines(source: Uint8Array, width: number, height: number, scale: number, invert: boolean): Uint8Array {
  const outWidth = Math.floor(width / scale);
  const outHeight = Math.floor(height / scale);
  const out = new Uint8Array(outWidth * outHeight);
  const area = scale * scale;
  let o = 0;
  for (let y = 0; y < outHeight; y++) {
    const base = (outHeight - 1 - y) * scale;
    for (let x = 0; x < outWidth; x++) {
      let sum = 0;
      for (let sy = 0; sy < scale; sy++) {
        const row = (base + sy) * width + x * scale;
        for (let sx = 0; sx < scale; sx++) sum += source[row + sx];
      }
      const value = Math.round(sum / area);
      out[o++] = invert ? 255 - value : value;
    }
  }
  return out;
}

/** Bezugsgröße der Linienstärke: kurze Bildseite, bei der die eingestellte Stärke in Bildpunkten gilt. */
export const LINE_REF_SHORT_SIDE = 512;

/** Linienstärke in Bildpunkten des Ausgabebilds (mindestens 1). */
export function lineWidthPx(width: number, height: number, setting: number): number {
  return Math.max(1, (setting * Math.min(width, height)) / LINE_REF_SHORT_SIDE);
}

/** Größte Bildfläche, bis zu der Konturen und Lineart mit doppelter Auflösung ermittelt werden (Full HD). */
export const LINE_SUPERSAMPLE_MAX_PIXELS = 1920 * 1080;
/** Längste Bildseite, bis zu der das gilt – das doppelt so große Datenbild muss in eine Textur passen. */
export const LINE_SUPERSAMPLE_MAX_SIDE = 4096;

/** Faktor, mit dem die Daten für Konturen und Lineart gerendert werden (2 = Kantenglättung durch Überabtastung). */
export function lineSupersampling(width: number, height: number): 1 | 2 {
  return width * height <= LINE_SUPERSAMPLE_MAX_PIXELS && Math.max(width, height) <= LINE_SUPERSAMPLE_MAX_SIDE ? 2 : 1;
}

// ---------------------------------------------------------------------------
// Canny
// ---------------------------------------------------------------------------

const CANNY_SHIFT = 15;
const TG22 = Math.round(0.4142135623730950488016887242097 * (1 << CANNY_SHIFT));

/**
 * Canny-Kantenbild wie `cv2.Canny(bild, low, high)` von OpenCV (Öffnung 3, L1-Norm):
 * Sobel-Ableitungen mit wiederholtem Rand, bei Farbbildern je Bildpunkt der Kanal mit dem größten
 * Betrag, Unterdrückung der Nicht-Maxima entlang der Gradientenrichtung, Hysterese mit zwei
 * Schwellen über die acht Nachbarn. Ergebnis: 255 = Kante, 0 = keine.
 *
 * `data`: Zeilen von oben nach unten, `channels` Werte je Bildpunkt (bei 4 wird der vierte ignoriert).
 */
export function canny(data: Uint8Array, width: number, height: number, channels: 1 | 3 | 4, low: number, high: number): Uint8Array {
  const count = width * height;
  const out = new Uint8Array(count);
  if (width < 1 || height < 1) return out;
  let lowT = Math.floor(Math.min(low, high));
  let highT = Math.floor(Math.max(low, high));
  if (!Number.isFinite(lowT)) lowT = 0;
  if (!Number.isFinite(highT)) highT = 0;
  const used = channels === 1 ? 1 : 3;

  const gx = new Int16Array(count);
  const gy = new Int16Array(count);
  // Betrag mit einem Rand aus Nullen (außerhalb des Bildes gibt es keinen Gradienten).
  const stride = width + 2;
  const mag = new Int32Array(stride * (height + 2));

  // Zeilenweise: waagerechte Differenz und waagerechte Glättung je Zeile, dann senkrecht verrechnen.
  const diff = new Int16Array(count);
  const smooth = new Int16Array(count);
  for (let c = 0; c < used; c++) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const left = data[(row + (x > 0 ? x - 1 : 0)) * channels + c];
        const mid = data[(row + x) * channels + c];
        const right = data[(row + (x + 1 < width ? x + 1 : x)) * channels + c];
        diff[row + x] = right - left;
        smooth[row + x] = left + 2 * mid + right;
      }
    }
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const up = (y > 0 ? y - 1 : 0) * width;
      const down = (y + 1 < height ? y + 1 : y) * width;
      const m = (y + 1) * stride + 1;
      for (let x = 0; x < width; x++) {
        const dx = diff[up + x] + 2 * diff[row + x] + diff[down + x];
        const dy = smooth[down + x] - smooth[up + x];
        const norm = (dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy);
        // Bei Farbbildern gewinnt der Kanal mit dem größten Betrag (bei Gleichstand der frühere).
        if (c === 0 || norm > mag[m + x]) {
          mag[m + x] = norm;
          gx[row + x] = dx;
          gy[row + x] = dy;
        }
      }
    }
  }

  // Unterdrückung der Nicht-Maxima: 0 = möglicher Kantenpunkt, 1 = kein Kantenpunkt, 2 = sicherer Kantenpunkt.
  const map = new Uint8Array(stride * (height + 2)).fill(1);
  const stack = new Int32Array(count);
  let top = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const m = (y + 1) * stride + 1;
    for (let x = 0; x < width; x++) {
      const i = m + x;
      const value = mag[i];
      if (value <= lowT) continue;
      const xs = gx[row + x];
      const ys = gy[row + x];
      const ax = xs < 0 ? -xs : xs;
      const ay = (ys < 0 ? -ys : ys) * (1 << CANNY_SHIFT);
      const tg22x = ax * TG22;
      let keep: boolean;
      if (ay < tg22x) {
        keep = value > mag[i - 1] && value >= mag[i + 1];
      } else {
        const tg67x = tg22x + ax * (1 << (CANNY_SHIFT + 1));
        if (ay > tg67x) {
          keep = value > mag[i - stride] && value >= mag[i + stride];
        } else {
          const s = (xs ^ ys) < 0 ? -1 : 1;
          keep = value > mag[i - stride - s] && value > mag[i + stride + s];
        }
      }
      if (!keep) continue;
      if (value > highT) {
        map[i] = 2;
        stack[top++] = i;
      } else {
        map[i] = 0;
      }
    }
  }

  // Hysterese: Mögliche Kantenpunkte zählen, wenn sie über die acht Nachbarn an einem sicheren hängen.
  const neighbours = [-stride - 1, -stride, -stride + 1, -1, 1, stride - 1, stride, stride + 1];
  while (top > 0) {
    const i = stack[--top];
    for (let k = 0; k < 8; k++) {
      const n = i + neighbours[k];
      if (map[n] === 0) {
        map[n] = 2;
        stack[top++] = n;
      }
    }
  }
  for (let y = 0; y < height; y++) {
    const m = (y + 1) * stride + 1;
    const row = y * width;
    for (let x = 0; x < width; x++) if (map[m + x] === 2) out[row + x] = 255;
  }
  return out;
}
