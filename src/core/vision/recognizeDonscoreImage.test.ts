import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parseDonscoreText } from '../parser/parser';
import { extractDonscoreChunk } from '../png/extractDonscoreChunk';
import { resolveDonscoreTiming } from '../timing/resolveTiming';
import { recognizeDonscoreImage } from './recognizeDonscoreImage';
import type { RgbaImageInput } from './types';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

function createSyntheticDonscoreImage(): RgbaImageInput {
  const width = 440;
  const height = 160;
  const data = new Uint8ClampedArray(width * height * 4);

  // Fill white background
  data.fill(255);

  const setPixel = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const i = (y * width + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };

  const fillRect = (
    x1: number,
    y1: number,
    w: number,
    h: number,
    r: number,
    g: number,
    b: number,
  ) => {
    for (let y = y1; y < y1 + h; y++) {
      for (let x = x1; x < x1 + w; x++) {
        setPixel(x, y, r, g, b);
      }
    }
  };

  const fillCircle = (cx: number, cy: number, radius: number, r: number, g: number, b: number) => {
    for (let y = cy - radius; y <= cy + radius; y++) {
      for (let x = cx - radius; x <= cx + radius; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= radius * radius) {
          setPixel(x, y, r, g, b);
        }
      }
    }
  };

  // Lane 0 (normal gray, y=30..65, h=36, 2 measures: x=20..220 and x=220..420)
  fillRect(20, 30, 400, 36, 204, 204, 204);
  fillRect(20, 30, 400, 1, 0, 0, 0);
  fillRect(20, 65, 400, 1, 0, 0, 0);
  // Barlines at x=20, 220, 419
  fillRect(20, 30, 2, 36, 0, 0, 0);
  fillRect(220, 30, 2, 36, 0, 0, 0);
  fillRect(418, 30, 2, 36, 0, 0, 0);

  // Measure 0: don at 0 (x=28), ka at 1/4 (x=70), bigDon at 1/2 (x=120), bigKa at 3/4 (x=170)
  fillCircle(28, 48, 7, 255, 66, 66);
  fillCircle(70, 48, 7, 67, 200, 255);
  fillCircle(120, 48, 12, 255, 66, 66);
  fillCircle(170, 48, 12, 67, 200, 255);

  // Measure 1: yellow roll from x=230 to x=320
  fillRect(230, 41, 90, 14, 255, 191, 67);

  // Lane 1 (GOGO pink, y=94..129, h=36, 1 measure: x=20..220)
  fillRect(20, 94, 200, 36, 255, 192, 192);
  fillRect(20, 94, 200, 1, 0, 0, 0);
  fillRect(20, 129, 200, 1, 0, 0, 0);
  fillRect(20, 94, 2, 36, 0, 0, 0);
  fillRect(218, 94, 2, 36, 0, 0, 0);
  fillCircle(70, 112, 7, 255, 66, 66);

  return { width, height, data };
}

function decodePngRgbaForTest(buf: Buffer): RgbaImageInput {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idatParts: Buffer[] = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9]!;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const out = new Uint8ClampedArray(width * height * 4);
  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++]!;
    for (let x = 0; x < stride; x++) {
      const f = raw[inPos++]!;
      const a = x >= bpp ? curr[x - bpp]! : 0;
      const b = prev[x]!;
      const c = x >= bpp ? prev[x - bpp]! : 0;
      let v = f;
      if (filter === 1) v = (f + a) & 0xff;
      else if (filter === 2) v = (f + b) & 0xff;
      else if (filter === 3) v = (f + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) v = (f + paeth(a, b, c)) & 0xff;
      curr[x] = v;
    }
    for (let x = 0; x < width; x++) {
      const oi = (y * width + x) * 4;
      out[oi] = curr[x * bpp]!;
      out[oi + 1] = curr[x * bpp + 1]!;
      out[oi + 2] = curr[x * bpp + 2]!;
      out[oi + 3] = 255;
    }
    prev.set(curr);
  }
  return { width, height, data: out };
}

describe('recognizeDonscoreImage (M7)', () => {
  it('detects lanes, barlines, normal/big notes, yellow roll as single object, and GOGO intervals', () => {
    const img = createSyntheticDonscoreImage();
    const res = recognizeDonscoreImage(img, { snapDivision: 16 });

    expect(res.lanes).toHaveLength(2);
    expect(res.project.measures).toHaveLength(3);
    expect(res.project.notes.map((n) => n.type)).toEqual([
      'don',
      'ka',
      'bigDon',
      'bigKa',
      'roll',
      'don',
    ]);

    // Roll should be recognized as a single object with endPosition > position
    const roll = res.project.notes.find((n) => n.type === 'roll');
    expect(roll?.endPosition).toBeDefined();
    expect(roll?.source?.kind).toBe('image');

    // GOGO interval detected on lane 1 (measure 2)
    expect(res.project.commands.some((c) => c.payload.type === 'gogostart')).toBe(true);
    expect(res.project.commands.some((c) => c.payload.type === 'gogoend')).toBe(true);
  });

  it('respects region crop option', () => {
    const img = createSyntheticDonscoreImage();
    const res = recognizeDonscoreImage(img, {
      region: { x: 0, y: 80, width: 440, height: 80 },
    });

    expect(res.lanes).toHaveLength(1);
    expect(res.project.notes).toHaveLength(1);
    expect(res.project.notes[0]?.type).toBe('don');
  });

  it('recognizes real sample hatara_m.png and evaluates against dsCr ground truth', () => {
    const pngBuf = fs.readFileSync(path.join(SAMPLES_DIR, 'hatara_m.png'));
    const extracted = extractDonscoreChunk(new Uint8Array(pngBuf));
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;

    const groundTruth = resolveDonscoreTiming(parseDonscoreText(extracted.text));
    const rgba = decodePngRgbaForTest(pngBuf);
    const recognized = recognizeDonscoreImage(rgba, { snapDivision: 16 });

    const gtSingleNotes = groundTruth.notes.filter(
      (n) => n.type === 'don' || n.type === 'ka' || n.type === 'bigDon' || n.type === 'bigKa',
    ).length;
    const smallNotes = recognized.project.notes.filter(
      (n) => n.type === 'don' || n.type === 'ka',
    ).length;
    const bigNotes = recognized.project.notes.filter(
      (n) => n.type === 'bigDon' || n.type === 'bigKa',
    ).length;
    const recSingleNotes = smallNotes + bigNotes;

    // Verify lane, measure splitting, GOGO, BPM/HS OCR, small-vs-big, and roll classification
    expect(recognized.lanes.length).toBeGreaterThanOrEqual(25);
    expect(recognized.project.measures.length).toBeGreaterThanOrEqual(
      Math.floor(groundTruth.measures.length * 0.75),
    );
    expect(recognized.project.commands.some((c) => c.payload.type === 'gogostart')).toBe(true);

    // Blue BPM OCR reads initial ~156.64 (not default 120) and multiple BPM changes
    expect(recognized.project.metadata.bpm).toBeCloseTo(156.64, 1);
    expect(recognized.project.commands.filter((c) => c.payload.type === 'bpm').length).toBeGreaterThanOrEqual(5);

    // Red HS OCR reads multiple scroll speed changes
    expect(recognized.project.commands.filter((c) => c.payload.type === 'hs').length).toBeGreaterThanOrEqual(5);

    // Small notes must dominate over big notes (not all big notes)
    expect(smallNotes).toBeGreaterThan(700);
    expect(bigNotes).toBeLessThan(50);

    // Yellow rolls must be classified as 'roll' or 'bigRoll', never misclassified as balloons
    expect(
      recognized.project.notes.filter((n) => n.type === 'roll' || n.type === 'bigRoll').length,
    ).toBeGreaterThanOrEqual(1);
    expect(recognized.project.notes.filter((n) => n.type === 'balloon').length).toBe(0);

    // Mixed meters exist in hatara_m.png (e.g., 8/4, 9/8, 7/4) and should produce non-4/4 measures
    expect(
      recognized.project.measures.some((m) => m.numerator !== 4 || m.denominator !== 4),
    ).toBe(true);

    // Detection ratio on unmodified donscore image should be high (>= 75% recall, no wild explosion)
    const ratio = recSingleNotes / gtSingleNotes;
    expect(ratio).toBeGreaterThan(0.75);
    expect(ratio).toBeLessThan(1.25);

    // Every recognized note carries image coordinates and confidence
    for (const note of recognized.project.notes) {
      expect(note.source?.kind).toBe('image');
      expect(typeof note.source?.x).toBe('number');
      expect(typeof note.source?.y).toBe('number');
      expect(typeof note.source?.confidence).toBe('number');
    }
  });

  it('infers mixed meters (3/4, 5/4, 7/8) from 8th-note vertical line spacing and ignores empty wrap-around barlines', () => {
    // Build a donscore-style dark-gray lane image with 24px 8th-note spacing:
    // Lane 0: 3/4 (6*24=144px) + 5/4 (10*24=240px), right-end barline empty
    // Lane 1: 7/8 (7*24=168px) with a note at the very start of the lane (x=24)
    const width = 440;
    const height = 160;
    const data = new Uint8ClampedArray(width * height * 4);
    data.fill(204);

    const setPixel = (x: number, y: number, r: number, g: number, b: number) => {
      if (x < 0 || x >= width || y < 0 || y >= height) return;
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    };

    const fillRect = (x1: number, y1: number, w: number, h: number, r: number, g: number, b: number) => {
      for (let y = y1; y < y1 + h; y++) {
        for (let x = x1; x < x1 + w; x++) setPixel(x, y, r, g, b);
      }
    };

    const fillCircle = (cx: number, cy: number, radius: number, r: number, g: number, b: number) => {
      for (let y = cy - radius; y <= cy + radius; y++) {
        for (let x = cx - radius; x <= cx + radius; x++) {
          if ((x - cx) ** 2 + (y - cy) ** 2 <= radius * radius) setPixel(x, y, r, g, b);
        }
      }
    };

    const drawDonscoreLane = (yTop: number, barPositions: number[]) => {
      const xStart = barPositions[0]!;
      const xEnd = barPositions[barPositions.length - 1]!;
      // Include donscore's real leading & trailing padding (~22px) drawn outside the first/last barlines for note circles
      const padLeft = Math.max(0, xStart - 22);
      const padRight = Math.min(width - 1, xEnd + 22);
      fillRect(padLeft, yTop, padRight - padLeft + 1, 20, 128, 128, 128);
      // Draw 8th-note vertical subdivision lines every 24px
      for (let bi = 0; bi < barPositions.length - 1; bi++) {
        const bx1 = barPositions[bi]!;
        const bx2 = barPositions[bi + 1]!;
        for (let x = bx1 + 24; x < bx2; x += 24) {
          const isQuarter = ((x - bx1) / 24) % 2 === 0;
          const v = isQuarter ? 191 : 159;
          fillRect(x, yTop, 2, 20, v, v, v);
        }
      }
      // Draw white barlines (including above-lane ticks)
      for (const bx of barPositions) {
        fillRect(bx, yTop - 8, 2, 28, 255, 255, 255);
      }
    };

    // Lane 0 (y=30..49): 3/4 (144px) + 5/4 (240px)
    drawDonscoreLane(30, [24, 168, 408]);
    fillCircle(24, 40, 6, 255, 66, 66); // measure 0 start (0)
    fillCircle(168, 40, 6, 67, 200, 255); // measure 1 start (3/4)
    // Right-end barline at x=408 intentionally has NO note

    // Lane 1 (y=94..113): 7/8 (168px) with a note right on the left barline x=24
    drawDonscoreLane(94, [24, 192]);
    fillCircle(24, 104, 6, 255, 66, 66); // measure 2 start (3/4 + 5/4 = 2/1)

    const res = recognizeDonscoreImage({ width, height, data }, { snapDivision: 16 });
    expect(res.project.measures.map((m) => `${m.numerator}/${m.denominator}`)).toEqual([
      '3/4',
      '5/4',
      '7/8',
    ]);
    // 3 notes total (empty right-end barline on Lane 0 ignored, Lane 1 head note captured at 2/1)
    expect(res.project.notes).toHaveLength(3);
    expect(res.project.notes.map((n) => `${n.position.numerator}/${n.position.denominator}`)).toEqual([
      '0/1',
      '3/4',
      '2/1',
    ]);
  });

  it('preserves 12th notes (triplets) and 64th notes via adaptive multi-grid quantization', () => {
    // Lane with 2 measures of 4/4 (width = 384px each, so 1/12 = 32px, 1/64 = 6px)
    const width = 820;
    const height = 80;
    const data = new Uint8ClampedArray(width * height * 4);
    data.fill(204);

    const setPixel = (x: number, y: number, r: number, g: number, b: number) => {
      if (x < 0 || x >= width || y < 0 || y >= height) return;
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    };

    const fillRect = (x1: number, y1: number, w: number, h: number, r: number, g: number, b: number) => {
      for (let y = y1; y < y1 + h; y++) {
        for (let x = x1; x < x1 + w; x++) setPixel(x, y, r, g, b);
      }
    };

    const fillCircle = (cx: number, cy: number, radius: number, r: number, g: number, b: number) => {
      for (let y = cy - radius; y <= cy + radius; y++) {
        for (let x = cx - radius; x <= cx + radius; x++) {
          if ((x - cx) ** 2 + (y - cy) ** 2 <= radius * radius) setPixel(x, y, r, g, b);
        }
      }
    };

    const yTop = 30;
    const bars = [24, 408, 792];
    fillRect(2, yTop, 816, 20, 128, 128, 128);
    for (let bi = 0; bi < bars.length - 1; bi++) {
      for (let x = bars[bi]! + 48; x < bars[bi + 1]!; x += 48) {
        fillRect(x, yTop, 2, 20, 175, 175, 175);
      }
    }
    for (const bx of bars) {
      fillRect(bx, yTop - 8, 2, 28, 255, 255, 255);
    }

    // Measure 0 (x=24..408, w=384): 12th notes at 0, 1/12 (+32), 2/12 (+64), 3/12 (+96)
    fillCircle(24, 40, 6, 255, 66, 66);
    fillCircle(56, 40, 6, 67, 200, 255);
    fillCircle(88, 40, 6, 255, 66, 66);
    fillCircle(120, 40, 6, 67, 200, 255);

    // Measure 1 (x=408..792, w=384): 64th notes alternating don/ka at 0, 1/64 (+6), 2/64 (+12), 3/64 (+18)
    fillCircle(408, 40, 3, 255, 66, 66);
    fillCircle(414, 40, 3, 67, 200, 255);
    fillCircle(420, 40, 3, 255, 66, 66);
    fillCircle(426, 40, 3, 67, 200, 255);

    const res = recognizeDonscoreImage({ width, height, data }, { autoGrid: true });
    expect(res.project.notes.map((n) => `${n.position.numerator}/${n.position.denominator}`)).toEqual([
      '0/1',
      '1/12',
      '1/6',
      '1/4',
      '1/1',
      '65/64',
      '33/32',
      '67/64',
    ]);
  });

  it('accurately detects 8/4 meter even when resized 8th-note spacing is non-integer (10.5px) instead of 15/8', () => {
    // Reproduces RAGING FIRE (Ura) resized layout: 2 measures of 8/4 per lane,
    // barWidth = 168px => exact 8th-note spacing = 168 / 16 = 10.5px (non-integer).
    const width = 380;
    const height = 140;
    const data = new Uint8ClampedArray(width * height * 4);
    data.fill(204);

    const setPixel = (x: number, y: number, r: number, g: number, b: number) => {
      if (x < 0 || x >= width || y < 0 || y >= height) return;
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    };

    const fillRect = (x1: number, y1: number, w: number, h: number, r: number, g: number, b: number) => {
      for (let y = y1; y < y1 + h; y++) {
        for (let x = x1; x < x1 + w; x++) setPixel(x, y, r, g, b);
      }
    };

    const fillCircle = (cx: number, cy: number, radius: number, r: number, g: number, b: number) => {
      for (let y = cy - radius; y <= cy + radius; y++) {
        for (let x = cx - radius; x <= cx + radius; x++) {
          if ((x - cx) ** 2 + (y - cy) ** 2 <= radius * radius) setPixel(x, y, r, g, b);
        }
      }
    };

    const draw84Lane = (yTop: number) => {
      const bars = [16, 184, 352]; // 168px per 8/4 measure
      fillRect(2, yTop, 376, 18, 128, 128, 128);
      for (let bi = 0; bi < bars.length - 1; bi++) {
        const bx1 = bars[bi]!;
        const bw = bars[bi + 1]! - bx1;
        for (let k = 1; k < 16; k++) {
          const x = Math.round(bx1 + (bw * k) / 16);
          const v = k % 2 === 0 ? 191 : 159;
          fillRect(x, yTop, 1, 18, v, v, v);
        }
      }
      for (const bx of bars) {
        fillRect(bx, yTop - 7, 2, 25, 255, 255, 255);
      }
    };

    draw84Lane(26);
    draw84Lane(82);
    // Add dense notes that partially occlude subdivision lines in lane 0
    for (let k = 0; k < 8; k++) {
      fillCircle(Math.round(16 + (168 * k) / 8), 35, 5, 255, 66, 66);
    }

    const res = recognizeDonscoreImage({ width, height, data }, { autoGrid: true });
    expect(res.project.measures.map((m) => `${m.numerator}/${m.denominator}`)).toEqual([
      '8/4',
      '8/4',
      '8/4',
      '8/4',
    ]);
  });
});
