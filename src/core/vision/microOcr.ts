import type { DetectedLane, RgbaImageInput } from './types';

// Exact 4x5 normalized bitmap templates extracted from donscore rendered header labels
const DIGIT_TEMPLATES: Record<string, string[]> = {
  '0': ['####', '#..#', '#..#', '#..#', '####'],
  '1': ['.##.', '###.', '.##.', '.##.', '####'],
  '2': ['####', '...#', '####', '#...', '####'],
  '3': ['####', '...#', '.###', '...#', '####'],
  '4': ['..##', '#.##', '#.##', '####', '..##'],
  '5': ['####', '#...', '####', '...#', '####'],
  '6': ['###.', '#...', '####', '#..#', '####'],
  '7': ['####', '#..#', '...#', '...#', '...#'],
  '8': ['####', '#..#', '####', '#..#', '####'],
  '9': ['####', '#..#', '####', '...#', '.###'],
};

const TEMPLATE_VECTORS: Array<{ char: string; vec: number[] }> = Object.entries(
  DIGIT_TEMPLATES,
).map(([char, rows]) => {
  const vec: number[] = [];
  for (const row of rows) {
    for (const ch of row) {
      vec.push(ch === '#' ? 1 : 0);
    }
  }
  return { char, vec };
});

export interface OcrHeaderEvent {
  kind: 'bpm' | 'hs';
  value: number;
  x: number;
  laneIndex: number;
  rawText: string;
  confidence: number;
}

function isBlueHeaderText(r: number, g: number, b: number): boolean {
  // Donscore BPM label: pure blue rgb(0,0,255), with tolerance for JPEG compression
  return b >= 140 && b - r >= 60 && b - g >= 50 && r <= 130 && g <= 135;
}

function isRedHeaderText(r: number, g: number, b: number): boolean {
  // Donscore HS label: pure red rgb(255,0,0), excluding GOGO pink (255,192,192)
  return r >= 150 && r - g >= 75 && r - b >= 75 && g <= 120 && b <= 120;
}

interface GlyphBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  pixels: number;
}

function sampleGlyphTo4x5(
  mask: Uint8Array,
  maskW: number,
  box: GlyphBox,
): number[] {
  const bw = box.maxX - box.minX + 1;
  const bh = box.maxY - box.minY + 1;
  const vec = new Array<number>(20).fill(0);

  for (let ty = 0; ty < 5; ty++) {
    const sy0 = box.minY + (ty * bh) / 5;
    const sy1 = box.minY + ((ty + 1) * bh) / 5;
    for (let tx = 0; tx < 4; tx++) {
      const sx0 = box.minX + (tx * bw) / 4;
      const sx1 = box.minX + ((tx + 1) * bw) / 4;

      let hits = 0;
      let total = 0;
      for (let y = Math.floor(sy0); y <= Math.min(box.maxY, Math.ceil(sy1) - 1); y++) {
        for (let x = Math.floor(sx0); x <= Math.min(box.maxX, Math.ceil(sx1) - 1); x++) {
          if (mask[y * maskW + x] === 1) hits++;
          total++;
        }
      }
      vec[ty * 4 + tx] = total > 0 && hits / total >= 0.4 ? 1 : 0;
    }
  }
  return vec;
}

function matchDigitGlyph(
  mask: Uint8Array,
  maskW: number,
  box: GlyphBox,
  lineHeight: number,
  lineBottomY: number,
): { char: string; score: number } {
  const bw = box.maxX - box.minX + 1;
  const bh = box.maxY - box.minY + 1;

  // Decimal point '.' is small and sits near the bottom of the text line
  if (bh <= Math.max(2, Math.round(lineHeight * 0.45)) && bw <= Math.max(2, Math.round(lineHeight * 0.5)) && box.maxY >= lineBottomY - 1) {
    return { char: '.', score: 0.95 };
  }

  // Narrow vertical stroke is '1' (width <= 2 in 5px font)
  if (bw <= Math.max(2, Math.round(lineHeight * 0.42)) && bh >= Math.round(lineHeight * 0.7)) {
    return { char: '1', score: 0.9 };
  }

  const vec = sampleGlyphTo4x5(mask, maskW, box);
  let bestChar = '';
  let bestScore = -1;

  for (const tmpl of TEMPLATE_VECTORS) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (let i = 0; i < 20; i++) {
      const a = vec[i]!;
      const b = tmpl.vec[i]!;
      if (a === 1 && b === 1) tp++;
      else if (a === 1 && b === 0) fp++;
      else if (a === 0 && b === 1) fn++;
    }
    const denom = 2 * tp + fp + fn;
    const f1 = denom > 0 ? (2 * tp) / denom : 0;
    if (f1 > bestScore) {
      bestScore = f1;
      bestChar = tmpl.char;
    }
  }

  return { char: bestChar, score: bestScore };
}

function extractColorClustersInHeader(
  img: RgbaImageInput,
  lane: DetectedLane,
  kind: 'bpm' | 'hs',
): OcrHeaderEvent[] {
  const { width, data } = img;
  const yStart = Math.max(0, lane.y1 - 38);
  const yEnd = Math.max(yStart, lane.y1 - 2);
  const h = yEnd - yStart + 1;
  const xStart = Math.max(0, lane.xLeft - 6);
  const xEnd = Math.min(width - 1, lane.xRight + 24);
  const w = xEnd - xStart + 1;
  if (h < 3 || w < 10) return [];

  const matcher = kind === 'bpm' ? isBlueHeaderText : isRedHeaderText;
  const mask = new Uint8Array(w * h);

  for (let ly = 0; ly < h; ly++) {
    const y = yStart + ly;
    for (let lx = 0; lx < w; lx++) {
      const i = (y * width + (xStart + lx)) * 4;
      if (matcher(data[i]!, data[i + 1]!, data[i + 2]!)) {
        mask[ly * w + lx] = 1;
      }
    }
  }

  // Find connected components (8-connected) as individual glyphs
  const visited = new Uint8Array(w * h);
  const glyphs: GlyphBox[] = [];

  for (let ly = 0; ly < h; ly++) {
    for (let lx = 0; lx < w; lx++) {
      const idx = ly * w + lx;
      if (!mask[idx] || visited[idx]) continue;

      const qx: number[] = [lx];
      const qy: number[] = [ly];
      visited[idx] = 1;
      let minX = lx;
      let maxX = lx;
      let minY = ly;
      let maxY = ly;
      let pixels = 0;

      for (let hi = 0; hi < qx.length; hi++) {
        const cx = qx[hi]!;
        const cy = qy[hi]!;
        pixels++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const nIdx = ny * w + nx;
            if (mask[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              qx.push(nx);
              qy.push(ny);
            }
          }
        }
      }

      const gh = maxY - minY + 1;
      const gw = maxX - minX + 1;
      if (gh <= 12 && gw <= 14) {
        glyphs.push({ minX, maxX, minY, maxY, pixels });
      }
    }
  }

  if (glyphs.length === 0) return [];

  // Group glyphs horizontally into words (BPMxxx or HSx.x) on the same baseline
  glyphs.sort((a, b) => a.minX - b.minX);
  const words: GlyphBox[][] = [];

  for (const g of glyphs) {
    let placed = false;
    for (const word of words) {
      const last = word[word.length - 1]!;
      const yOverlap =
        Math.min(last.maxY, g.maxY) >= Math.max(last.minY, g.minY) - 3;
      const xGap = g.minX - last.maxX;
      if (yOverlap && xGap <= 10) {
        word.push(g);
        placed = true;
        break;
      }
    }
    if (!placed) {
      words.push([g]);
    }
  }

  const events: OcrHeaderEvent[] = [];
  const prefixLen = kind === 'bpm' ? 3 : 2; // "BPM" = 3 glyphs, "HS" = 2 glyphs

  for (const word of words) {
    word.sort((a, b) => a.minX - b.minX);
    if (word.length <= prefixLen) continue;

    // Estimate text line height and bottom Y from tallest glyphs in this word
    let maxH = 1;
    let bottomY = 0;
    for (const g of word) {
      maxH = Math.max(maxH, g.maxY - g.minY + 1);
      bottomY = Math.max(bottomY, g.maxY);
    }

    // Skip prefix glyphs ("BPM" or "HS") and decode the numeric value glyphs
    // Note: In JPEG compression, two adjacent prefix letters may occasionally merge into 1 blob,
    // so if word width suggests prefix occupied ~15px (BPM) or ~10px (HS), skip by X if needed.
    const wordLeft = word[0]!.minX;
    const expectedPrefixWidth = kind === 'bpm' ? maxH * 3.1 : maxH * 1.9;
    let valueGlyphs = word.slice(prefixLen);

    // If prefix letters merged due to JPEG blur, fall back to X-offset slicing
    if (
      valueGlyphs.length === 0 ||
      (word[prefixLen - 1]!.maxX - wordLeft > expectedPrefixWidth * 1.35)
    ) {
      valueGlyphs = word.filter((g) => g.minX >= wordLeft + expectedPrefixWidth * 0.85);
    }

    if (valueGlyphs.length === 0) continue;

    let decoded = '';
    let scoreSum = 0;
    for (const g of valueGlyphs) {
      const m = matchDigitGlyph(mask, w, g, maxH, bottomY);
      if (m.char) {
        decoded += m.char;
        scoreSum += m.score;
      }
    }

    // Clean up leading/trailing dots or multiple dots
    const cleaned = decoded.replace(/^\.+|\.+$/g, '');
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) continue;

    const value = Number(cleaned);
    if (!Number.isFinite(value)) continue;
    if (kind === 'bpm' && (value < 20 || value > 999)) continue;
    if (kind === 'hs' && (value < 0 || value > 20)) continue;

    const avgConf = scoreSum / valueGlyphs.length;
    events.push({
      kind,
      value,
      x: xStart + wordLeft,
      laneIndex: lane.index,
      rawText: `${kind.toUpperCase()}${cleaned}`,
      confidence: Number(avgConf.toFixed(2)),
    });
  }

  return events;
}

export function detectHeaderBpmAndHs(
  img: RgbaImageInput,
  lanes: readonly DetectedLane[],
): OcrHeaderEvent[] {
  const allEvents: OcrHeaderEvent[] = [];
  for (const lane of lanes) {
    allEvents.push(...extractColorClustersInHeader(img, lane, 'bpm'));
    allEvents.push(...extractColorClustersInHeader(img, lane, 'hs'));
  }
  return allEvents;
}
