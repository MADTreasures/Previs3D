import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { crc32, encodePng, flipRows } from '../src/export/png';

function decode(bytes: Uint8Array, options: Record<string, unknown> = {}) {
  return PNG.sync.read(Buffer.from(bytes), options);
}

describe('PNG-Encoder', () => {
  it('berechnet CRC-32 korrekt', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('schreibt 8-Bit-RGBA verlustfrei, auch bei transparenten Pixeln', () => {
    const width = 37;
    const height = 23;
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < data.length; i++) data[i] = (i * 73 + (i >> 3) * 11) & 0xff;
    for (const filter of ['adaptive', 'none', 'sub', 'up'] as const) {
      const png = decode(encodePng({ width, height, channels: 4, bitDepth: 8, data }, { filter }));
      expect(png.width).toBe(width);
      expect(png.height).toBe(height);
      expect(Array.from(png.data)).toEqual(Array.from(data));
    }
  });

  it('schreibt 8-Bit-Graustufen als echten Graustufenkanal', () => {
    const width = 16;
    const height = 9;
    const data = new Uint8Array(width * height);
    for (let i = 0; i < data.length; i++) data[i] = (i * 7) & 0xff;
    const bytes = encodePng({ width, height, channels: 1, bitDepth: 8, data });
    expect(bytes[24]).toBe(8); // Bittiefe
    expect(bytes[25]).toBe(0); // Farbtyp 0 = Graustufen
    const png = decode(bytes);
    for (let i = 0; i < data.length; i++) expect(png.data[i * 4]).toBe(data[i]);
  });

  it('schreibt echte 16-Bit-Graustufen ohne Genauigkeitsverlust', () => {
    const width = 64;
    const height = 5;
    const data = new Uint16Array(width * height);
    for (let i = 0; i < data.length; i++) data[i] = (i * 211 + 3) & 0xffff;
    data[0] = 0;
    data[1] = 65535;
    data[2] = 256;
    data[3] = 255;
    const bytes = encodePng({ width, height, channels: 1, bitDepth: 16, data });
    expect(bytes[24]).toBe(16);
    expect(bytes[25]).toBe(0);
    // pngjs liefert bei skipRescale die unveränderten 16-Bit-Samples als Uint16Array (RGBA).
    const png = decode(bytes, { skipRescale: true });
    const view = png.data as unknown as Uint16Array;
    expect(view).toBeInstanceOf(Uint16Array);
    expect(view.length).toBe(width * height * 4);
    for (let i = 0; i < data.length; i++) expect(view[i * 4]).toBe(data[i]);
  });

  it('schreibt RGB ohne Alphakanal', () => {
    const data = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
    const bytes = encodePng({ width: 2, height: 2, channels: 3, bitDepth: 8, data });
    expect(bytes[25]).toBe(2);
    const png = decode(bytes);
    expect(Array.from(png.data)).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 255]);
  });

  it('fügt Farb- und Gamma-Angaben nur auf Anforderung ein', () => {
    const data = new Uint8Array(4 * 4);
    const plain = Buffer.from(encodePng({ width: 4, height: 4, channels: 1, bitDepth: 8, data })).toString('latin1');
    expect(plain).not.toContain('sRGB');
    expect(plain).not.toContain('gAMA');
    const tagged = Buffer.from(
      encodePng({ width: 2, height: 2, channels: 4, bitDepth: 8, data }, { srgb: true, text: { Software: 'Previs Studio' } }),
    ).toString('latin1');
    expect(tagged).toContain('sRGB');
    expect(tagged).toContain('Software\u0000Previs Studio');
  });

  it('lehnt unpassende Eingaben ab', () => {
    expect(() => encodePng({ width: 2, height: 2, channels: 1, bitDepth: 8, data: new Uint8Array(3) })).toThrow();
    expect(() => encodePng({ width: 2, height: 2, channels: 1, bitDepth: 16, data: new Uint8Array(4) })).toThrow();
    expect(() => encodePng({ width: 0, height: 2, channels: 1, bitDepth: 8, data: new Uint8Array(0) })).toThrow();
  });

  it('spiegelt Zeilen (WebGL liefert von unten nach oben)', () => {
    const data = new Uint8Array([1, 2, 3, 4, 5, 6]);
    expect(Array.from(flipRows(data, 2, 3, 1))).toEqual([5, 6, 3, 4, 1, 2]);
    const even = new Uint8Array([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(Array.from(flipRows(even, 1, 4, 2))).toEqual([4, 4, 3, 3, 2, 2, 1, 1]);
  });
});
