import { describe, expect, it } from 'vitest';
import type { CameraNode, ExportSettings, ProjectDoc } from '../src/core/types';
import { defaultExportSettings } from '../src/core/defaults';
import { parseProject, serializeProject } from '../src/core/project/serialize';
import { createSampleProject } from '../src/examples/sample';
import { LINE_REF_SHORT_SIDE, canny, detectLines, drawLines, lineSupersampling, lineWidthPx, resolveLines, type LineSources } from '../src/export/edges';
import { decodeInverseDepth } from '../src/export/exporter';
import { buildMetadata, buildReadme } from '../src/export/metadata';
import { PASS_FOLDERS, PASS_ORDER, allPasses, buildObjectIdMap, planExport, selectPasses } from '../src/export/plan';

// ---------------------------------------------------------------------------
// Canny gegen OpenCV
// ---------------------------------------------------------------------------

/**
 * Testbild nach fester Rechenvorschrift: Farbverlauf, Rechteck, Kreis mit Streifen und Rauschen.
 * Dieselbe Vorschrift lief in Python; `kanten` ist das Ergebnis von `cv2.Canny(bild, lo, hi)`
 * (OpenCV 5.1, Farbbilder in der Reihenfolge R, G, B), bitweise gepackt, Zeile für Zeile.
 */
function testbild(w: number, h: number, k: number, saat: number): Uint8Array {
  let s = saat & 0x7fffffff;
  const a = new Uint8Array(w * h * k);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < k; c++) {
        s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
        const rauschen = ((s >> 16) % 25) - 12;
        let v = (x * 3 + y * 2 + c * 40) % 256;
        if (Math.floor(w / 5) <= x && x < Math.floor(w / 2) && Math.floor(h / 4) <= y && y < Math.floor((3 * h) / 4)) v = 200 - c * 60;
        const dx = x - Math.floor((2 * w) / 3);
        const dy = y - Math.floor(h / 2);
        if (dx * dx + dy * dy < Math.floor(h / 3) * Math.floor(h / 3)) v = 40 + c * 70 + ((x + y) % 7) * 4;
        a[(y * w + x) * k + c] = Math.max(0, Math.min(255, v + rauschen));
      }
    }
  }
  return a;
}

const OPENCV: { w: number; h: number; k: number; saat: number; lo: number; hi: number; anzahl: number; kanten: string }[] = [
  { w: 64, h: 48, k: 3, saat: 1, lo: 100, hi: 200, anzahl: 310, kanten: '00000000000000200000000000000020000000000000004000000000000000c000000000000000800000000000000100000000000000030000000000000002000000000000f80400000000080f07cc00000000103000680000086ffee0000800000f900180000c000008000300006600001000060060c3030010000400c181020010000801810084000800080202008c0010001006040048001000100c180050001000201020003000100010206005200010002040c01b2000100020c18022c00010001183004c4000100023060010200010002604003020001000240000604000100010000040400008001000008040001000100003004000100008000600800010000c000c008000100004001801000010000600300303001b0f83002006020004f07d80400c0400000000c000180c000000005000700800000000cfd98010000000008026003000000001000c0020000000030008004000000002001000c000000004003000800000000c0020010000000008004003000000000800400200' },
  { w: 64, h: 48, k: 3, saat: 1, lo: 50, hi: 150, anzahl: 618, kanten: '00002000000000200000300000000020000166000e0000400004c400fa0000c0000db801800000a00051800300000100015228420000030000a26880600002000124490780f80400011b29080f07cc00001012523000680000086ffee05c0800000f900180980c000008000311406600001000062a60c303101000044ccd810210500008d1992484a048000996624c8ce9500011268c80482b9000928c1910502a1000a191a26030251000512660c5202490002244e19b203c500020d9b122c02290001183664c4021100023a62c9120251000264c5c32202c10002490a6664078100011526e4a409008001044d9924010100012d917244000100009b1164c800010000da60c9880001000044c19710000100006d8326303001b0f833024c6020004f07d80690c0400000000c110180c000000205040700800000060cfd98010000000c08026003000000051000c0020000000730008004000000022001000c000000034003000800000004c0020010000000088004003000000004800400200' },
  { w: 80, h: 50, k: 1, saat: 3, lo: 100, hi: 200, anzahl: 217, kanten: '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000070c000000000000000018f38000300007cee6606000c0002000183119918000700040000800001300019800c0001000000600002c0080001000000c000066010000100000080000820300001000001000008102000010000010000001040000100000200000008c000008000020000000880000100000400000005000001000002400000070000010000038000000a0000010000020000000a00000100000200000004000001000002000000040000010000020000000400000080000200000004000001000002000000040000008000020000000800000080000200000018000001000001000000100000010000018000003000000080000080000020000000800000c000000000000090cb00600000c00000006f34f83000018000000000000018000f000000000000000600080000000000000001c7900000000000000000384000000000000000000040000000000000000000c00000000000000000008000000000000000000100000000000000000003000000000000000000020000000000000000000400000000000000000004000000' },
  { w: 33, h: 70, k: 3, saat: 11, lo: 30, hi: 60, anzahl: 865, kanten: '53d1aa32c108d5710ebc4024d852a1040169404a408391a04bc95a92650680984701367a448ef4210e548260f4139900003310020f82420ef86b8638000f20602241026174ec08013264ecc17264c0c2325cd8c23a68f0c22244c24136a4446a2066cd20a62449a3f464a9b1365485d33264d10d39e5c08c312083883324d9903b24c09134a481033154d1937220e1d300a481911464dd978264899b5270dd9126428997346e49d386e0c1820664c1862ef0cb1b662cc9b62443c1a366c48b8b06c46993344c1992248d3493669c2313864cead7044c803324cc9bce668c7511860c9092602880c90e0001c250f59f00680330100582000c1b93050a50210a092401188cb1799844d22092c4802088463698c8622258450217304e030e11237528' },
  { w: 97, h: 61, k: 3, saat: 7, lo: 99.5, hi: 200.7, anzahl: 458, kanten: '000000000000002001000400000000000000001000800600000000000000001000c00200000000000000001800400200000000000000000800400300000000000000000800600100000000000000000c002001000000000000000004002001800000000000000004003000800000000000000006001000800000000000000002019000c000000000000000020f33e040000000000000000338000c400000000000000001300001e00000000061f85c6930000000000000002f03d1cb2000000c0000000010000000200000b3000000000800000020000030c000000008000000200c00302000000002000000300400301800000001000000100c00200600000001000000100c002001000000008000000808183000800000004000000c04083000200000001000000404183000d00000000800000202183000c80000000400000101183000440000000400000100102000d20000000200000080982000c90000000100000020583000c08000000080000010181000904000000020000008080000c02000000010000008080000c01000000008000004180000c00400000008000002180000c00400000004000001100040c00200000001000000580060400100000000800000200060d00180000000400000080060800080000000400000040060c0004000000010000001006040006000000008000000c060400060000000040000002360d00020000000020000000a20c0003000000001e1385cd660400030000000000fe3d191c0c000700000000000200100308000600000000000200180084000600000000000300080058001c00000000000100080063eff8000000000001000c00200800000000000001800400200000000000000000800400300000000000000000800600100000000000000000c002001000000000000000004002001800000000000000004003000800000000000000006001000800000000000000002001000c0000000000000000200180040000000000000000100080040000000000000' },
  { w: 5, h: 4, k: 3, saat: 5, lo: 0, hi: 0, anzahl: 12, kanten: '4deab0' },
];

describe('Canny', () => {
  it('liefert Bildpunkt für Bildpunkt dasselbe wie cv2.Canny', () => {
    for (const fall of OPENCV) {
      const kanten = canny(testbild(fall.w, fall.h, fall.k, fall.saat), fall.w, fall.h, fall.k as 1 | 3, fall.lo, fall.hi);
      let hex = '';
      let anzahl = 0;
      for (let i = 0; i < fall.w * fall.h; i += 8) {
        let byte = 0;
        for (let b = 0; b < 8; b++) {
          const an = i + b < kanten.length && kanten[i + b] === 255;
          if (an) anzahl++;
          byte = (byte << 1) | (an ? 1 : 0);
        }
        hex += byte.toString(16).padStart(2, '0');
      }
      expect(anzahl, `${fall.w}×${fall.h}, ${fall.lo}/${fall.hi}`).toBe(fall.anzahl);
      expect(hex, `${fall.w}×${fall.h}, ${fall.lo}/${fall.hi}`).toBe(fall.kanten);
    }
  });

  it('findet auf einer einfarbigen Fläche nichts und an einer Stufe genau eine Linie', () => {
    const w = 20;
    const h = 12;
    const flaeche = new Uint8Array(w * h * 3).fill(90);
    expect(canny(flaeche, w, h, 3, 100, 200).some((v) => v !== 0)).toBe(false);

    const stufe = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) stufe.fill(x < 10 ? 20 : 220, (y * w + x) * 3, (y * w + x) * 3 + 3);
    const kanten = canny(stufe, w, h, 3, 100, 200);
    for (let y = 0; y < h; y++) {
      const zeile = [...kanten.subarray(y * w, (y + 1) * w)];
      expect(zeile.filter((v) => v === 255).length).toBe(1);
      expect(zeile.indexOf(255)).toBe(9); // Gleichstand der beiden Nachbarn: der linke gewinnt, wie in OpenCV
      expect(zeile.every((v) => v === 0 || v === 255)).toBe(true);
    }
  });

  it('vertauschte Schwellen werden geordnet; ein vierter Kanal (Alpha) zählt nicht', () => {
    const bild = testbild(40, 30, 3, 4);
    expect(canny(bild, 40, 30, 3, 200, 100)).toEqual(canny(bild, 40, 30, 3, 100, 200));
    const mitAlpha = new Uint8Array(40 * 30 * 4);
    for (let i = 0; i < 40 * 30; i++) {
      mitAlpha.set(bild.subarray(i * 3, i * 3 + 3), i * 4);
      mitAlpha[i * 4 + 3] = (i * 37) % 256;
    }
    expect(canny(mitAlpha, 40, 30, 4, 100, 200)).toEqual(canny(bild, 40, 30, 3, 100, 200));
  });

  it('eine höhere obere Schwelle ergibt nie mehr Kanten', () => {
    const bild = testbild(64, 48, 3, 1);
    const anzahl = (lo: number, hi: number): number => canny(bild, 64, 48, 3, lo, hi).reduce((n, v) => n + (v ? 1 : 0), 0);
    expect(anzahl(50, 100)).toBeGreaterThanOrEqual(anzahl(50, 200));
    expect(anzahl(50, 200)).toBeGreaterThanOrEqual(anzahl(50, 400));
    expect(anzahl(50, 5000)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Konturen und Lineart
// ---------------------------------------------------------------------------

const W = 24;
const H = 16;

/**
 * Leere Quellen: Hintergrund, überall 5 m entfernt, Normalen zur Kamera. Die Kennung eines Bildpunkts
 * steht als 0xOOOOBB: die oberen 16 Bit nennen das Objekt, die unteren 8 den Bereich darin.
 */
function quellen(): LineSources & { setze: (x: number, y: number, id: number, entfernung: number, normale?: [number, number, number]) => void } {
  const ids = new Uint8Array(W * H * 4);
  const normals = new Uint8Array(W * H * 4);
  const inverseDepth = new Float32Array(W * H).fill(1 / 5);
  for (let i = 0; i < W * H; i++) {
    ids[i * 4 + 3] = 255;
    normals.set([128, 128, 255, 255], i * 4);
  }
  return {
    width: W,
    height: H,
    ids,
    inverseDepth,
    normals,
    setze(x, y, id, entfernung, normale = [0, 0, 1]) {
      const i = y * W + x;
      ids.set([(id >> 16) & 255, (id >> 8) & 255, id & 255, 255], i * 4);
      inverseDepth[i] = 1 / entfernung;
      normals.set([Math.round(normale[0] * 127.5 + 127.5), Math.round(normale[1] * 127.5 + 127.5), Math.round(normale[2] * 127.5 + 127.5), 255], i * 4);
    },
  };
}

const markiert = (maske: Uint8Array): string[] => {
  const out: string[] = [];
  maske.forEach((v, i) => {
    if (v) out.push(`${i % W},${Math.floor(i / W)}`);
  });
  return out;
};

describe('Konturen und Lineart', () => {
  it('zeichnet den Umriss eines Objekts auf dessen Randpunkten, nicht auf dem Hintergrund', () => {
    const q = quellen();
    for (let y = 4; y <= 10; y++) for (let x = 6; x <= 15; x++) q.setze(x, y, 0xff3300, 3);
    const maske = detectLines(q, { inner: false, creaseAngle: null });
    const erwartet: string[] = [];
    for (let y = 4; y <= 10; y++) for (let x = 6; x <= 15; x++) if (x === 6 || x === 15 || y === 4 || y === 10) erwartet.push(`${x},${y}`);
    expect(markiert(maske).sort()).toEqual(erwartet.sort());
  });

  it('legt die Linie zwischen zwei Objekten auf das nähere', () => {
    const q = quellen();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) q.setze(x, y, x < 12 ? 0x00aa00 : 0x00cc00, x < 12 ? 4 : 2.5);
    expect(markiert(detectLines(q, { inner: false, creaseAngle: null }))).toEqual(Array.from({ length: H }, (_, y) => `12,${y}`));
    // umgekehrte Staffelung: die Linie wechselt die Seite
    const r = quellen();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) r.setze(x, y, x < 12 ? 0x00aa00 : 0x00cc00, x < 12 ? 2.5 : 4);
    expect(markiert(detectLines(r, { inner: false, creaseAngle: null }))).toEqual(Array.from({ length: H }, (_, y) => `11,${y}`));
  });

  it('erkennt eine Überdeckung innerhalb eines Objekts am Tiefensprung – auf dem vorderen Teil', () => {
    const q = quellen();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) q.setze(x, y, 0x123456, x >= 8 && x <= 13 ? 3.0 : 3.15);
    const erwartet: string[] = [];
    for (let y = 0; y < H; y++) erwartet.push(`8,${y}`, `13,${y}`);
    expect(markiert(detectLines(q, { inner: true, creaseAngle: null })).sort()).toEqual(erwartet.sort());
    expect(markiert(detectLines(q, { inner: false, creaseAngle: null }))).toEqual([]);
  });

  it('findet auch einen Arm, der dicht vor einer Fläche liegt – obwohl seine eigene Oberfläche am Rand steil abfällt', () => {
    // Zylinder mit 8 Bildpunkten Radius, dessen Achse genau in der Ebene dahinter liegt: Am Rand ist der
    // Sprung zur Ebene (28 mm) kleiner als das Dreifache des Gefälles auf dem Zylinder (19 mm je Bildpunkt).
    const q = quellen();
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = x - 11.5;
        q.setze(x, y, 0x123400, Math.abs(d) < 8 ? 3 - 0.01 * Math.sqrt(64 - d * d) : 3);
      }
    }
    const erwartet: string[] = [];
    for (let y = 0; y < H; y++) erwartet.push(`4,${y}`, `19,${y}`);
    expect(markiert(detectLines(q, { inner: true, creaseAngle: null })).sort()).toEqual(erwartet.sort());
  });

  it('zusammenhängende Flächen ergeben auch an einem Knick keine Überdeckung', () => {
    // Boden trifft Wand (einspringende Ecke): Der Boden fällt im Bild steil ab, die Wand steht frontal.
    const ecke = quellen();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) ecke.setze(x, y, 0x123400, 1 / (y < 8 ? 0.5 - 0.03 * y : 0.5 - 0.03 * 7.4));
    expect(markiert(detectLines(ecke, { inner: true, creaseAngle: null }))).toEqual([]);
    // Würfelkante (ausspringende Ecke): frontale Fläche vorn, daneben eine steil zurückweichende.
    const kante = quellen();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) kante.setze(x, y, 0x123400, 1 / (x < 12 ? 0.4 : 0.4 - 0.02 * (x - 11.3)));
    expect(markiert(detectLines(kante, { inner: true, creaseAngle: null }))).toEqual([]);
  });

  it('trennt die Bereiche eines Objekts (Arm, Bein, Rumpf) – als innere Kontur, auch ohne Tiefensprung', () => {
    const q = quellen();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) q.setze(x, y, x < 12 ? 0x000701 : 0x000702, 3);
    expect(markiert(detectLines(q, { inner: true, creaseAngle: null }))).toEqual(Array.from({ length: H }, (_, y) => `11,${y}`));
    expect(markiert(detectLines(q, { inner: false, creaseAngle: null }))).toEqual([]);
    // Liegt ein Bereich näher an der Kamera, trägt er die Linie.
    const r = quellen();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) r.setze(x, y, x < 12 ? 0x000701 : 0x000702, x < 12 ? 3 : 2.9);
    expect(markiert(detectLines(r, { inner: true, creaseAngle: null }))).toEqual(Array.from({ length: H }, (_, y) => `12,${y}`));
    // Der Umriss gegen den Hintergrund bleibt in beiden Fällen der Rand des Objekts.
    const s = quellen();
    for (let y = 4; y < 12; y++) for (let x = 6; x < 18; x++) s.setze(x, y, x < 12 ? 0x000701 : 0x000702, 3);
    const ohne = markiert(detectLines(s, { inner: false, creaseAngle: null }));
    expect(ohne.length).toBe(2 * 12 + 2 * 6);
    expect(markiert(detectLines(s, { inner: true, creaseAngle: null })).length).toBe(ohne.length + 6);
  });

  it('eine schräge Ebene und eine gewölbte Fläche ergeben keine Linie', () => {
    // Ebene: Der Kehrwert der Entfernung ändert sich im Bild gleichmäßig – hier steil, von 2 m bis 9 m.
    const ebene = quellen();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) ebene.setze(x, y, 0x777777, 1 / (1 / 2 + ((1 / 9 - 1 / 2) * x) / (W - 1)));
    expect(markiert(detectLines(ebene, { inner: true, creaseAngle: null }))).toEqual([]);
    // Kugel mit 10 Bildpunkten Radius: Zur Mitte hin flach, am Rand steil – aber ohne Sprung.
    const kugel = quellen();
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = x - 11.5;
        const dy = y - 7.5;
        const r2 = dx * dx + dy * dy;
        if (r2 < 49) kugel.setze(x, y, 0x993311, 4 - 0.05 * Math.sqrt(49 - r2));
      }
    }
    const linien = markiert(detectLines(kugel, { inner: true, creaseAngle: null }));
    const umriss = markiert(detectLines(kugel, { inner: false, creaseAngle: null }));
    expect(linien).toEqual(umriss);
  });

  it('zeichnet Flächenknicke ab dem eingestellten Winkel – nur im Lineart', () => {
    const q = quellen();
    const s = Math.SQRT1_2;
    // Würfelkante: links blickt die Fläche nach links vorn, rechts nach rechts vorn (90° Unterschied), gleiche Entfernung
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) q.setze(x, y, 0x445566, 3, x < 12 ? [-s, 0, s] : [s, 0, s]);
    expect(markiert(detectLines(q, { inner: true, creaseAngle: null }))).toEqual([]);
    expect(markiert(detectLines(q, { inner: true, creaseAngle: 30 }))).toEqual(Array.from({ length: H }, (_, y) => `11,${y}`));
    expect(markiert(detectLines(q, { inner: true, creaseAngle: 100 }))).toEqual([]);
    // sanfte Wölbung: 6° von Bildpunkt zu Bildpunkt bleiben unter der Schwelle
    const rund = quellen();
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const winkel = ((x - W / 2) * 6 * Math.PI) / 180;
        rund.setze(x, y, 0x445566, 3, [Math.sin(winkel), 0, Math.cos(winkel)]);
      }
    }
    expect(markiert(detectLines(rund, { inner: true, creaseAngle: 30 }))).toEqual([]);
    expect(markiert(detectLines(rund, { inner: true, creaseAngle: 5 })).length).toBeGreaterThan(H * 10);
  });

  it('Hintergrund und Boden (ID 0) ergeben nie eine Linie, auch nicht bei Tiefensprüngen', () => {
    const q = quellen();
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) q.inverseDepth[y * W + x] = x < 10 ? 1 / 2 : 1 / 80;
    expect(markiert(detectLines(q, { inner: true, creaseAngle: 10 }))).toEqual([]);
  });
});

describe('Linien zeichnen', () => {
  it('Linienstärke 1 lässt die Maske unverändert; größere Stärken verbreitern mit weichem Rand', () => {
    const maske = new Uint8Array(9 * 5);
    for (let y = 0; y < 5; y++) maske[y * 9 + 4] = 1;
    const profil = (staerke: number): number[] => [...drawLines(maske, 9, 5, staerke).subarray(2 * 9, 3 * 9)];
    expect(profil(1)).toEqual([0, 0, 0, 0, 255, 0, 0, 0, 0]);
    expect(profil(0.2)).toEqual(profil(1)); // nie dünner als ein Bildpunkt
    expect(profil(2)).toEqual([0, 0, 0, 128, 255, 128, 0, 0, 0]);
    expect(profil(3)).toEqual([0, 0, 0, 255, 255, 255, 0, 0, 0]);
    expect(profil(4)).toEqual([0, 0, 128, 255, 255, 255, 128, 0, 0]);
  });

  it('stempelt auch am Bildrand, ohne über den Rand zu schreiben', () => {
    const maske = new Uint8Array(6 * 4);
    maske[0] = 1;
    maske[6 * 4 - 1] = 1;
    const bild = drawLines(maske, 6, 4, 5);
    expect(bild[0]).toBe(255);
    expect(bild[1]).toBe(255);
    expect(bild[6 * 4 - 1]).toBe(255);
    expect(bild[3]).toBe(0);
    expect(bild.length).toBe(24);
  });

  it('verkleinert mit Mittelwert, kehrt die Zeilen um und invertiert auf Wunsch', () => {
    // 4 × 4, Zeilen von unten nach oben wie vom Renderer geliefert
    const quelle = Uint8Array.from([255, 255, 0, 0, 255, 255, 0, 0, 0, 0, 0, 255, 0, 0, 0, 0]);
    expect([...resolveLines(quelle, 4, 4, 2, false)]).toEqual([0, 64, 255, 0]);
    expect([...resolveLines(quelle, 4, 4, 2, true)]).toEqual([255, 191, 0, 255]);
    expect([...resolveLines(quelle, 4, 4, 1, false)]).toEqual([0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 0, 0, 255, 255, 0, 0]);
  });

  it('rechnet die Linienstärke auf die Bildgröße um und wählt die Überabtastung', () => {
    expect(LINE_REF_SHORT_SIDE).toBe(512);
    expect(lineWidthPx(512, 512, 1.5)).toBeCloseTo(1.5, 9);
    expect(lineWidthPx(1920, 1080, 1.5)).toBeCloseTo(1.5 * (1080 / 512), 9);
    expect(lineWidthPx(1080, 1920, 1.5)).toBeCloseTo(1.5 * (1080 / 512), 9);
    expect(lineWidthPx(640, 360, 1)).toBe(1); // nie unter einem Bildpunkt
    expect(lineSupersampling(1920, 1080)).toBe(2);
    expect(lineSupersampling(1921, 1080)).toBe(1);
    expect(lineSupersampling(3840, 2160)).toBe(1);
    expect(lineSupersampling(4096, 500)).toBe(2);
    expect(lineSupersampling(4098, 500)).toBe(1); // das doppelt so große Datenbild muss in eine Textur passen
  });
});

// ---------------------------------------------------------------------------
// Exportplan, Metadaten, Projektdatei
// ---------------------------------------------------------------------------

function beispiel(...passes: Parameters<typeof selectPasses>): { doc: ProjectDoc; settings: ExportSettings } {
  const doc = createSampleProject();
  const settings = structuredClone(doc.exportSettings);
  settings.passes = selectPasses(...passes);
  return { doc, settings };
}

function metadaten(doc: ProjectDoc, settings: ExportSettings): Record<string, any> {
  const plan = planExport(doc, settings, 0);
  const camera = doc.nodes[plan.cameraId!] as CameraNode;
  return buildMetadata({
    doc,
    settings,
    plan,
    camera,
    cameraFrames: [],
    objectIds: buildObjectIdMap(doc),
    posePeople: [],
    createdAt: '2026-01-02T03:04:05.000Z',
    files: { count: plan.totalFiles - 1, bytes: 1 },
  }) as Record<string, any>;
}

describe('Linienbilder im Exportplan', () => {
  it('führt Konturen, Lineart und Canny als eigene Durchläufe mit eigenen Ordnern', () => {
    expect(PASS_ORDER.slice(-3)).toEqual(['contour', 'lineart', 'canny']);
    expect(Object.values(allPasses()).every(Boolean)).toBe(true);
    expect(Object.keys(allPasses())).toEqual([...PASS_ORDER]);
    expect(selectPasses('canny', 'rgb')).toEqual({ rgb: true, depth: false, pose: false, mask: false, normal: false, objectId: false, contour: false, lineart: false, canny: true });

    const { doc, settings } = beispiel('rgb', 'contour', 'lineart', 'canny');
    const plan = planExport(doc, settings, 0);
    expect(plan.problems).toEqual([]);
    expect(plan.outputs.map((o) => o.folder)).toEqual(['rgb', 'contour', 'lineart', 'canny']);
    expect([PASS_FOLDERS.contour, PASS_FOLDERS.lineart, PASS_FOLDERS.canny]).toEqual(['contour', 'lineart', 'canny']);
    expect(plan.imagesPerFrame).toBe(4);
    expect(plan.totalImages).toBe(4 * 120);
  });

  it('sind in neuen Projekten ausgeschaltet und stören bestehende Exporte nicht', () => {
    const settings = defaultExportSettings();
    expect([settings.passes.contour, settings.passes.lineart, settings.passes.canny]).toEqual([false, false, false]);
    expect(settings.lines).toEqual({ width: 1.5, invert: false, innerContours: true, creaseAngle: 30 });
    expect(settings.canny).toEqual({ low: 100, high: 200 });
    const doc = createSampleProject();
    expect(planExport(doc, doc.exportSettings, 0).outputs.some((o) => ['contour', 'lineart', 'canny'].includes(o.pass))).toBe(false);
  });

  it('ein einzelnes Linienbild wird als einzelne PNG-Datei gespeichert; ein Video daraus ist möglich', () => {
    const { doc, settings } = beispiel('lineart');
    settings.range.mode = 'current';
    expect(planExport(doc, settings, 12).singleImage).toBe(true);
    settings.range.mode = 'all';
    settings.video = { enabled: true, format: 'auto', passes: ['lineart'], quality: 'medium', only: false };
    expect(planExport(doc, settings, 0).videos.map((v) => v.base)).toEqual(['video/lineart']);
  });
});

describe('Linienbilder in metadata.json und LIESMICH.txt', () => {
  it('beschreibt Konturen und Lineart mit Linienstärke, Darstellung und Inhalt', () => {
    const { doc, settings } = beispiel('contour', 'lineart');
    doc.output = { aspect: '16:9', width: 1920, height: 1080 };
    settings.lines = { width: 2, invert: false, innerContours: false, creaseAngle: 45 };
    const meta = metadaten(doc, settings);
    expect(Object.keys(meta.passes)).toEqual(['contour', 'lineart']);
    expect(meta.passes.contour.files).toBe('contour/frame_%06d.png');
    expect(meta.passes.contour.lineWidthPx).toBeCloseTo((2 * 1080) / 512, 3);
    expect(meta.passes.contour).toMatchObject({ channels: 'Graustufen', bitDepth: 8, lineValue: 255, backgroundValue: 0, innerContours: false });
    expect(meta.passes.contour.content).toHaveLength(1);
    expect(meta.passes.lineart.creaseAngle).toBe(45);
    expect(meta.passes.lineart.content).toHaveLength(3);
    expect(meta.passes.lineart.content[2]).toContain('45°');
    expect(meta.passes.contour.sampling).toContain('doppelter Auflösung');
    expect(JSON.stringify(meta.passes)).not.toContain('objects'); // die Objektliste gehört nur zum Objekt-ID-Durchlauf

    settings.lines = { width: 2, invert: true, innerContours: true, creaseAngle: 45 };
    doc.output = { aspect: '16:9', width: 3840, height: 2160 };
    const gross = metadaten(doc, settings);
    expect(gross.passes.contour).toMatchObject({ lineValue: 0, backgroundValue: 255, innerContours: true });
    expect(gross.passes.contour.content).toHaveLength(2);
    expect(gross.passes.lineart.sampling).toContain('ohne Überabtastung');
  });

  it('beschreibt Canny mit den tatsächlich verwendeten Schwellen', () => {
    const { doc, settings } = beispiel('canny');
    settings.canny = { low: 180.7, high: 60.2 }; // vertauscht und gebrochen: wie bei cv2.Canny geordnet und abgerundet
    const meta = metadaten(doc, settings);
    expect(meta.passes.canny).toMatchObject({ folder: 'canny', files: 'canny/frame_%06d.png', lowThreshold: 60, highThreshold: 180, bitDepth: 8 });
    expect(meta.passes.canny.method).toContain('cv2.Canny');
    expect(meta.passes.canny.source).toContain('deckendem Hintergrund');
  });

  it('nennt die Ordner im Liesmich', () => {
    const { doc, settings } = beispiel('contour', 'lineart', 'canny');
    settings.lines.invert = true;
    const text = buildReadme({ doc, plan: planExport(doc, settings, 0), settings });
    expect(text).toMatch(/contour\/\s+Konturen: Umrisse der Objekte und innere Konturen, dunkle Linien auf weißem Grund/);
    expect(text).toMatch(/lineart\/\s+Lineart: .*Flächenknicke ab 30°/);
    expect(text).toMatch(/canny\/\s+Canny-Kanten des Farbbilds wie cv2\.Canny, Schwellen 100 und 200/);
  });
});

describe('Linienbilder in der Projektdatei', () => {
  it('speichert und lädt die Einstellungen', () => {
    const doc = createSampleProject();
    doc.exportSettings.passes = selectPasses('rgb', 'contour', 'canny');
    doc.exportSettings.lines = { width: 3.25, invert: true, innerContours: false, creaseAngle: 55 };
    doc.exportSettings.canny = { low: 40, high: 120 };
    const loaded = parseProject(serializeProject(doc)).doc;
    expect(loaded.exportSettings.passes).toEqual(selectPasses('rgb', 'contour', 'canny'));
    expect(loaded.exportSettings.lines).toEqual({ width: 3.25, invert: true, innerContours: false, creaseAngle: 55 });
    expect(loaded.exportSettings.canny).toEqual({ low: 40, high: 120 });
  });

  it('ergänzt ältere Projekte um die Vorgaben und begrenzt unsinnige Werte', () => {
    const raw = JSON.parse(serializeProject(createSampleProject()));
    delete raw.exportSettings.lines;
    delete raw.exportSettings.canny;
    delete raw.exportSettings.passes.contour;
    delete raw.exportSettings.passes.lineart;
    delete raw.exportSettings.passes.canny;
    const alt = parseProject(raw).doc.exportSettings;
    expect(alt.lines).toEqual(defaultExportSettings().lines);
    expect(alt.canny).toEqual(defaultExportSettings().canny);
    expect([alt.passes.contour, alt.passes.lineart, alt.passes.canny]).toEqual([false, false, false]);

    raw.exportSettings.lines = { width: 900, invert: 'ja', innerContours: 0, creaseAngle: -4 };
    raw.exportSettings.canny = { low: 'viel', high: 99999 };
    const begrenzt = parseProject(raw).doc.exportSettings;
    expect(begrenzt.lines).toEqual({ width: 20, invert: false, innerContours: true, creaseAngle: 1 });
    expect(begrenzt.canny).toEqual({ low: 100, high: 2000 });
  });
});

describe('Tiefe für die Linienerkennung', () => {
  it('rechnet das 24-Bit-Tiefenbild in den Kehrwert der Entfernung um', () => {
    // drei Bildpunkte: near, Mitte, far – bei near = 0,5 m und far = 100,5 m
    const pixels = Uint8Array.from([0, 0, 0, 255, 0x80, 0, 0, 255, 255, 255, 255, 255]);
    const out = decodeInverseDepth(pixels, new Float32Array(3), 0.5, 100.5);
    expect(out[0]).toBeCloseTo(1 / 0.5, 6);
    expect(out[1]).toBeCloseTo(1 / (0.5 + (100 * 0x800000) / 16777215), 6);
    expect(out[2]).toBeCloseTo(1 / 100.5, 6);
  });
});
