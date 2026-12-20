import type {
  ChartCommand,
  ChartDiagnostic,
  ChartMeasure,
  ChartNote,
  ChartNoteType,
  ChartProject,
} from '../chart/types';
import {
  ZERO,
  addRational,
  compareRational,
  rational,
  type Rational,
} from '../timing/rational';
import { detectHeaderBpmAndHs } from './microOcr';
import type {
  DetectedLane,
  DetectedRawNote,
  ImageRecognitionResult,
  RecognitionOptions,
  RgbaImageInput,
} from './types';

type PixelClass = 'red' | 'blue' | 'yellow' | null;

function isDarkLaneBgGray(r: number, g: number, b: number): boolean {
  // Actual donscore note lane background: rgb(128, 128, 128) (with JPEG tolerance)
  const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
  return maxDiff <= 22 && r >= 88 && r <= 162;
}

function isLightLaneBgGray(r: number, g: number, b: number): boolean {
  const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
  return maxDiff <= 22 && r >= 165 && r <= 232;
}

function isGogoBgPink(r: number, g: number, b: number): boolean {
  return (
    r >= 215 &&
    g >= 150 &&
    g <= 225 &&
    b >= 150 &&
    b <= 225 &&
    r - g >= 25 &&
    Math.abs(g - b) <= 24
  );
}

function isDarkLine(r: number, g: number, b: number): boolean {
  return r <= 75 && g <= 75 && b <= 75;
}

function isBrightBarlinePixel(r: number, g: number, b: number): boolean {
  const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
  return maxDiff <= 24 && r >= 210 && g >= 210 && b >= 210;
}

function classifyNotePixel(r: number, g: number, b: number): PixelClass {
  // Don red (donscore: rgb(255,66,66) etc.) — exclude GOGO pink (255,192,192)
  if (r >= 180 && g <= 130 && b <= 130 && r - g >= 75 && r - b >= 75) {
    return 'red';
  }
  // Ka blue/cyan (donscore: rgb(67,200,255) or rgb(0,0,255))
  if (b >= 165 && r <= 140 && b - r >= 55) {
    return 'blue';
  }
  // Yellow roll (both golden yellow rgb(255,191,67) and bright lemon yellow rgb(255,239,67))
  if (r >= 195 && g >= 145 && b <= 125 && r - b >= 90 && g - b >= 60) {
    return 'yellow';
  }
  return null;
}

function findRowBands(
  img: RgbaImageInput,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  bgMatcher: (r: number, g: number, b: number) => boolean,
  minHeight: number,
): Array<{ y1: number; y2: number }> {
  const { width, data } = img;
  const rowIsLane = new Uint8Array(img.height);

  for (let y = yMin; y < yMax; y++) {
    let laneBgCount = 0;
    let laneContentCount = 0;
    let sampled = 0;
    for (let x = xMin; x < xMax; x += 2) {
      const i = (y * width + x) * 4;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      if (bgMatcher(r, g, b)) {
        laneBgCount++;
        laneContentCount++;
      } else if (classifyNotePixel(r, g, b) !== null) {
        laneContentCount++;
      }
      sampled++;
    }
    if (sampled > 0 && laneBgCount / sampled >= 0.03 && laneContentCount / sampled >= 0.2) {
      rowIsLane[y] = 1;
    }
  }

  const rawBands: Array<{ y1: number; y2: number }> = [];
  let startY = -1;
  for (let y = yMin; y <= yMax; y++) {
    const active = y < yMax && rowIsLane[y] === 1;
    if (active && startY === -1) {
      startY = y;
    } else if (!active && startY !== -1) {
      const h = y - startY;
      if (h >= minHeight && h <= 64) {
        rawBands.push({ y1: startY, y2: y - 1 });
      }
      startY = -1;
    }
  }
  return rawBands;
}

function detectLaneBarlines(
  img: RgbaImageInput,
  band: { y1: number; y2: number },
  xLeft: number,
  xRight: number,
  useDarkMode: boolean,
): number[] {
  const { width, data } = img;
  const barCandidates: number[] = [];

  if (useDarkMode) {
    // In donscore images, each barline has a crisp white vertical tick extending ABOVE the note lane
    // (unobstructed by notes!) as well as a white vertical line inside the dark-gray lane.
    const aboveY1 = Math.max(0, band.y1 - 9);
    const aboveY2 = Math.max(aboveY1, band.y1 - 2);
    const aboveH = aboveY2 - aboveY1 + 1;
    const laneH = band.y2 - band.y1 + 1;

    for (let x = xLeft; x <= xRight; x++) {
      let brightAbove = 0;
      let lumAbove = 0;
      for (let y = aboveY1; y <= aboveY2; y++) {
        const i = (y * width + x) * 4;
        const r = data[i]!;
        const g = data[i + 1]!;
        const b = data[i + 2]!;
        lumAbove += (r + g + b) / 3;
        if (isBrightBarlinePixel(r, g, b)) brightAbove++;
      }

      // Compare against local horizontal neighbors to survive JPEG compression darkening
      let neighborLum = 0;
      let neighborSamples = 0;
      for (const dx of [-4, -3, 3, 4]) {
        const nx = x + dx;
        if (nx < xLeft || nx > xRight) continue;
        for (let y = aboveY1; y <= aboveY2; y += 2) {
          const i = (y * width + nx) * 4;
          neighborLum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
          neighborSamples++;
        }
      }
      const avgAbove = aboveH > 0 ? lumAbove / aboveH : 0;
      const avgNeighbor = neighborSamples > 0 ? neighborLum / neighborSamples : avgAbove;

      let brightInLane = 0;
      for (let y = band.y1 + 1; y <= band.y2 - 1; y++) {
        const i = (y * width + x) * 4;
        if (isBrightBarlinePixel(data[i]!, data[i + 1]!, data[i + 2]!)) {
          brightInLane++;
        }
      }

      const aboveRatio = aboveH > 0 ? brightAbove / aboveH : 0;
      const inLaneRatio = laneH > 2 ? brightInLane / (laneH - 2) : 0;

      // Strong white tick above lane, OR strong white line inside lane, OR bright contrast ridge above lane (JPEG)
      if (
        aboveRatio >= 0.65 ||
        inLaneRatio >= 0.65 ||
        (aboveRatio >= 0.4 && avgAbove - avgNeighbor >= 18) ||
        (avgAbove >= 218 && avgAbove - avgNeighbor >= 14 && inLaneRatio >= 0.25)
      ) {
        barCandidates.push(x);
      }
    }
  } else {
    // Generic / synthetic light-lane barlines (dark vertical lines)
    for (let x = xLeft; x <= xRight; x++) {
      let darkCount = 0;
      let total = 0;
      for (let y = band.y1 + 1; y <= band.y2 - 1; y++) {
        const i = (y * width + x) * 4;
        if (isDarkLine(data[i]!, data[i + 1]!, data[i + 2]!)) {
          darkCount++;
        }
        total++;
      }
      if (total > 0 && darkCount / total >= 0.75) {
        barCandidates.push(x);
      }
    }
  }

  // Cluster consecutive barline columns into centers
  const barlinesX: number[] = [];
  let clusterStart = -1;
  let prevX = -10;
  for (const bx of barCandidates) {
    if (bx > prevX + 3) {
      if (clusterStart !== -1) {
        barlinesX.push(Math.round((clusterStart + prevX) / 2));
      }
      clusterStart = bx;
    }
    prevX = bx;
  }
  if (clusterStart !== -1) {
    barlinesX.push(Math.round((clusterStart + prevX) / 2));
  }

  // In donscore images, padding exists to the left of the first barline (and right of the last barline)
  // purely so circular notes centered on the barline are not clipped.
  // Therefore, when >= 2 actual barlines are detected, never synthesize fake measures from xLeft/xRight padding.
  if (barlinesX.length < 2) {
    if (barlinesX.length === 0 || barlinesX[0]! > xLeft + 18) {
      barlinesX.unshift(xLeft);
    }
    if (barlinesX[barlinesX.length - 1]! < xRight - 18) {
      barlinesX.push(xRight);
    }
  }

  // Filter out tiny spurious intervals (< 28px)
  const filteredBars: number[] = [barlinesX[0]!];
  for (let i = 1; i < barlinesX.length; i++) {
    if (barlinesX[i]! - filteredBars[filteredBars.length - 1]! >= 28) {
      filteredBars.push(barlinesX[i]!);
    }
  }

  return filteredBars;
}

function detectLanes(
  img: RgbaImageInput,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
): DetectedLane[] {
  const { width, data } = img;
  const scanW = Math.max(1, xMax - xMin);

  // Prefer actual donscore dark-gray note lanes (rgb(128,128,128));
  // fall back to light-gray/pink lanes for synthetic or alternative themes.
  const darkBands = findRowBands(img, xMin, xMax, yMin, yMax, isDarkLaneBgGray, 10);
  const useDarkMode = darkBands.length > 0;
  const rawBands = useDarkMode
    ? darkBands
    : findRowBands(
        img,
        xMin,
        xMax,
        yMin,
        yMax,
        (r, g, b) => isLightLaneBgGray(r, g, b) || isGogoBgPink(r, g, b),
        18,
      );

  const bgCheck = useDarkMode
    ? isDarkLaneBgGray
    : (r: number, g: number, b: number) => isLightLaneBgGray(r, g, b) || isGogoBgPink(r, g, b);

  const lanes: DetectedLane[] = [];
  const sampleStep = Math.max(1, Math.floor(scanW / 400));

  for (const band of rawBands) {
    const bandH = band.y2 - band.y1 + 1;
    let xLeft = xMin;
    let xRight = xMax - 1;

    const isColInLane = (x: number): boolean => {
      let hits = 0;
      for (let y = band.y1; y <= band.y2; y += 2) {
        const i = (y * width + x) * 4;
        const r = data[i]!;
        const g = data[i + 1]!;
        const b = data[i + 2]!;
        if (bgCheck(r, g, b) || isDarkLine(r, g, b) || classifyNotePixel(r, g, b) !== null) {
          hits++;
        }
      }
      return hits >= Math.max(2, Math.floor(bandH / 4));
    };

    for (let x = xMin; x < xMax; x += sampleStep) {
      if (isColInLane(x)) {
        xLeft = x;
        break;
      }
    }
    for (let x = xMax - 1; x >= xLeft; x -= sampleStep) {
      if (isColInLane(x)) {
        xRight = x;
        break;
      }
    }

    if (xRight - xLeft < 40) continue;

    // Expand horizontal scan bounds slightly so white barlines sitting flush on lane edges are always captured
    const barScanLeft = Math.max(xMin, xLeft - 4);
    const barScanRight = Math.min(xMax - 1, xRight + 4);
    const barlinesX = detectLaneBarlines(img, band, barScanLeft, barScanRight, useDarkMode);

    lanes.push({
      index: lanes.length,
      y1: band.y1,
      y2: band.y2,
      xLeft,
      xRight,
      barlinesX,
    });
  }

  return lanes;
}

interface RawBlob {
  cls: Exclude<PixelClass, null>;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  area: number;
  laneIndex: number;
  laneH: number;
}

function extractLaneBlobs(img: RgbaImageInput, lane: DetectedLane): RawBlob[] {
  const { width, data } = img;
  const h = lane.y2 - lane.y1 + 1;
  const w = lane.xRight - lane.xLeft + 1;
  const visited = new Uint8Array(w * h);
  const blobs: RawBlob[] = [];

  for (let ly = 0; ly < h; ly++) {
    const y = lane.y1 + ly;
    for (let lx = 0; lx < w; lx++) {
      const idx = ly * w + lx;
      if (visited[idx]) continue;

      const x = lane.xLeft + lx;
      const pi = (y * width + x) * 4;
      const cls = classifyNotePixel(data[pi]!, data[pi + 1]!, data[pi + 2]!);
      if (!cls) continue;

      // 4-connected BFS
      const queueX: number[] = [lx];
      const queueY: number[] = [ly];
      visited[idx] = 1;
      let head = 0;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (head < queueX.length) {
        const cx = queueX[head]!;
        const cy = queueY[head]!;
        head++;
        area++;

        const ax = lane.xLeft + cx;
        const ay = lane.y1 + cy;
        if (ax < minX) minX = ax;
        if (ax > maxX) maxX = ax;
        if (ay < minY) minY = ay;
        if (ay > maxY) maxY = ay;

        const neighbors: Array<[number, number]> = [
          [cx + 1, cy],
          [cx - 1, cy],
          [cx, cy + 1],
          [cx, cy - 1],
        ];
        for (const [nx, ny] of neighbors) {
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const nIdx = ny * w + nx;
          if (visited[nIdx]) continue;
          const npi = ((lane.y1 + ny) * width + (lane.xLeft + nx)) * 4;
          const nCls = classifyNotePixel(data[npi]!, data[npi + 1]!, data[npi + 2]!);
          if (nCls === cls) {
            visited[nIdx] = 1;
            queueX.push(nx);
            queueY.push(ny);
          }
        }
      }

      if (area >= 12) {
        blobs.push({
          cls,
          minX,
          maxX,
          minY,
          maxY,
          area,
          laneIndex: lane.index,
          laneH: h,
        });
      }
    }
  }

  return blobs;
}

/**
 * Estimates the small-vs-big note height ratio threshold adaptively from the chart's own single-note
 * height distribution, falling back to 0.80 (verified donscore small=0.70, big=0.90).
 */
function computeBigNoteThreshold(allBlobs: readonly RawBlob[]): number {
  const ratios: number[] = [];
  for (const b of allBlobs) {
    if (b.cls !== 'red' && b.cls !== 'blue') continue;
    const bw = b.maxX - b.minX + 1;
    const bh = b.maxY - b.minY + 1;
    if (bw < 4 || bh < 4) continue;
    const aspect = bw / bh;
    if (aspect > 2.2 || aspect < 0.45) continue;
    ratios.push(bh / b.laneH);
  }

  if (ratios.length < 4) {
    return 0.8;
  }

  ratios.sort((a, b) => a - b);
  // Small notes dominate in typical charts; take the 35th percentile as the small-note baseline
  const smallBaseline = ratios[Math.floor(ratios.length * 0.35)]!;
  // Big notes are ~1.25x-1.6x taller than small notes
  const adaptiveThreshold = smallBaseline * 1.18;
  return Math.min(0.86, Math.max(0.54, adaptiveThreshold));
}

function classifyLaneBlobs(
  lane: DetectedLane,
  blobs: RawBlob[],
  bigNoteRatioThreshold: number,
): DetectedRawNote[] {
  const laneH = lane.y2 - lane.y1 + 1;
  const results: DetectedRawNote[] = [];

  // Merge horizontally adjacent yellow segments into single roll objects
  const rollBlobs = blobs
    .filter((b) => b.cls === 'yellow')
    .sort((a, b) => a.minX - b.minX);

  const mergedRolls: RawBlob[] = [];
  for (const b of rollBlobs) {
    const prev = mergedRolls[mergedRolls.length - 1];
    if (prev && b.minX <= prev.maxX + 8) {
      prev.maxX = Math.max(prev.maxX, b.maxX);
      prev.minY = Math.min(prev.minY, b.minY);
      prev.maxY = Math.max(prev.maxY, b.maxY);
      prev.area += b.area;
    } else {
      mergedRolls.push({ ...b });
    }
  }

  for (const r of mergedRolls) {
    const bw = r.maxX - r.minX + 1;
    const bh = r.maxY - r.minY + 1;
    if (bw < 6 || bh < 4) continue;
    const hRatio = bh / laneH;
    // Yellow bars are yellow rolls (roll / bigRoll), never misclassified as balloons
    const type: ChartNoteType = hRatio >= bigNoteRatioThreshold ? 'bigRoll' : 'roll';
    const confidence = bw >= 12 ? 0.86 : 0.65;
    results.push({
      type,
      x: r.minX + Math.min(6, Math.round(bw / 4)),
      endX: r.maxX,
      y: Math.round((r.minY + r.maxY) / 2),
      width: bw,
      height: bh,
      laneIndex: lane.index,
      confidence,
    });
  }

  // Classify red (don/bigDon) and blue (ka/bigKa) single notes
  // Note: Dense 24th/32nd/64th streams of same-color notes can overlap horizontally into a wider blob;
  // detect and split them into individual notes instead of discarding them.
  const singleBlobs = blobs.filter((b) => b.cls === 'red' || b.cls === 'blue');
  for (const b of singleBlobs) {
    const bw = b.maxX - b.minX + 1;
    const bh = b.maxY - b.minY + 1;
    if (bw < 4 || bh < 4) continue;

    const aspect = bw / bh;
    if (aspect < 0.4) continue;

    const hRatio = bh / laneH;
    const isBig = hRatio >= bigNoteRatioThreshold;
    const type: ChartNoteType =
      b.cls === 'red' ? (isBig ? 'bigDon' : 'don') : isBig ? 'bigKa' : 'ka';

    // If blob is noticeably wider than a single circular note, split into overlapping stream notes
    if (aspect > 1.65) {
      // In donscore, overlapping 64th/32nd/24th notes have center-to-center spacing ~ 0.35..0.65 * diameter
      const approxStep = Math.max(3, bh * 0.5);
      const count = Math.max(2, Math.round((bw - bh * 0.5) / approxStep) + 1);
      const radius = bh / 2;
      const startCx = b.minX + radius;
      const endCx = b.maxX - radius;
      const cy = Math.round((b.minY + b.maxY) / 2);

      for (let k = 0; k < count; k++) {
        const cx =
          count === 1
            ? Math.round((b.minX + b.maxX) / 2)
            : Math.round(startCx + ((endCx - startCx) * k) / (count - 1));
        results.push({
          type,
          x: cx,
          y: cy,
          width: bh,
          height: bh,
          laneIndex: lane.index,
          // Flag split dense stream notes with medium confidence so user can verify if needed
          confidence: 0.72,
        });
      }
      continue;
    }

    let confidence = 0.92;
    if (Math.abs(hRatio - bigNoteRatioThreshold) < 0.04) {
      confidence -= 0.25;
    }
    if (Math.abs(aspect - 1) > 0.45) {
      confidence -= 0.15;
    }

    results.push({
      type,
      x: Math.round((b.minX + b.maxX) / 2),
      y: Math.round((b.minY + b.maxY) / 2),
      width: bw,
      height: bh,
      laneIndex: lane.index,
      confidence: Number(Math.max(0.2, confidence).toFixed(2)),
    });
  }

  return results.sort((a, b) => a.x - b.x);
}

function isMeasureGogo(
  img: RgbaImageInput,
  lane: DetectedLane,
  x1: number,
  x2: number,
): boolean {
  const { width, data } = img;
  const yStart = Math.max(0, lane.y1 - 24);
  const yEnd = lane.y2 - 1;
  let pinkCount = 0;
  let total = 0;
  for (let y = yStart; y <= yEnd; y += 2) {
    for (let x = x1 + 2; x < x2 - 2; x += 4) {
      const i = (y * width + x) * 4;
      if (isGogoBgPink(data[i]!, data[i + 1]!, data[i + 2]!)) {
        pinkCount++;
      }
      total++;
    }
  }
  return total > 0 && pinkCount / total >= 0.15;
}

const PROFILE_BINS = 256;
const RARE_ODD_EIGHTH_COUNTS = new Set<number>([11, 13, 15, 17, 19]);

interface MeasureBgProfile {
  laneIndex: number;
  barIndex: number;
  barWidth: number;
  /** Positive luminance contrast above gray lane baseline; -1 means occluded by a note */
  ridge: Float32Array;
}

/**
 * Extracts background-only (non-note) vertical subdivision line contrast profile for a single measure.
 */
function extractMeasureBgProfile(
  img: RgbaImageInput,
  lane: DetectedLane,
  barIndex: number,
  bx1: number,
  bx2: number,
): MeasureBgProfile {
  const { width, data } = img;
  const bw = bx2 - bx1;
  const colLum = new Float32Array(bw + 1);
  const validLums: number[] = [];

  for (let k = 0; k <= bw; k++) {
    const x = bx1 + k;
    let sum = 0;
    let cnt = 0;
    for (let y = lane.y1 + 2; y <= lane.y2 - 2; y++) {
      const i = (y * width + x) * 4;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      // Exclude saturated note pixels (red/blue/yellow)
      if (Math.max(r, g, b) - Math.min(r, g, b) > 30) continue;
      sum += (r + g + b) / 3;
      cnt++;
    }
    if (cnt >= 3) {
      const avg = sum / cnt;
      colLum[k] = avg;
      // Ignore barline edges when estimating the flat gray lane baseline
      if (k >= 3 && k <= bw - 3) {
        validLums.push(avg);
      }
    } else {
      colLum[k] = -1;
    }
  }

  let baseLum = 128;
  if (validLums.length >= 4) {
    validLums.sort((a, b) => a - b);
    baseLum = validLums[Math.floor(validLums.length * 0.35)]!;
  }

  const ridge = new Float32Array(bw + 1);
  for (let k = 0; k <= bw; k++) {
    ridge[k] = colLum[k]! < 0 ? -1 : Math.max(0, colLum[k]! - baseLum);
  }

  return {
    laneIndex: lane.index,
    barIndex,
    barWidth: bw,
    ridge,
  };
}

function sampleRidgeAtRatio(ridge: Float32Array, ratio: number): number | null {
  const maxIdx = ridge.length - 1;
  if (maxIdx <= 0) return null;
  const f = ratio * maxIdx;
  const i0 = Math.max(0, Math.min(maxIdx, Math.floor(f)));
  const i1 = Math.max(0, Math.min(maxIdx, Math.ceil(f)));
  const v0 = ridge[i0]!;
  const v1 = ridge[i1]!;
  if (v0 < 0 && v1 < 0) return null;
  if (v0 < 0) return v1;
  if (v1 < 0) return v0;
  const frac = f - i0;
  return v0 * (1 - frac) + v1 * frac;
}

function sampleProfileMaxAround(profile: Float32Array, ratio: number, halfWindowBins = 1): number {
  const center = Math.round(ratio * (PROFILE_BINS - 1));
  let best = -1;
  for (let d = -halfWindowBins; d <= halfWindowBins; d++) {
    const idx = Math.max(0, Math.min(PROFILE_BINS - 1, center + d));
    const v = profile[idx]!;
    if (v > best) best = v;
  }
  return best;
}

/**
 * Evaluates how well a measure's averaged background ridge profile matches an N-part (8th-note)
 * equal subdivision using fractional coordinates (eliminating integer pixel rounding drift),
 * plus donscore's 2-beat (quarter-note line brighter than 8th-note line) periodicity.
 */
function scoreSubdivisionCount(
  avgProfile: Float32Array,
  barWidth: number,
  n: number,
): number {
  const stepPx = barWidth / n;
  if (stepPx < 5.5 || stepPx > 56) {
    return Number.NEGATIVE_INFINITY;
  }

  let peakSum = 0;
  let peakCnt = 0;
  let evenSum = 0;
  let evenCnt = 0;
  let oddSum = 0;
  let oddCnt = 0;

  // Half-window of ~1.2px expressed in profile bins to tolerate sub-pixel alignment / JPEG blur
  const halfWin = Math.max(1, Math.min(3, Math.round((1.2 / barWidth) * PROFILE_BINS)));

  for (let k = 1; k < n; k++) {
    const v = sampleProfileMaxAround(avgProfile, k / n, halfWin);
    if (v < 0) continue;
    peakSum += v;
    peakCnt++;
    if (k % 2 === 0) {
      evenSum += v;
      evenCnt++;
    } else {
      oddSum += v;
      oddCnt++;
    }
  }

  let midSum = 0;
  let midCnt = 0;
  for (let k = 0; k < n; k++) {
    // Use the same halfWin at midpoints so sub-harmonics (e.g. N=4 or N=8 for an N=16 bar)
    // correctly detect the intermediate subdivision lines and get penalized.
    const m = sampleProfileMaxAround(avgProfile, (k + 0.5) / n, halfWin);
    if (m < 0) continue;
    midSum += m;
    midCnt++;
  }

  if (peakCnt === 0) return Number.NEGATIVE_INFINITY;

  const meanPeak = peakSum / peakCnt;
  const meanMid = midCnt > 0 ? midSum / midCnt : 0;
  const peakContrast = meanPeak - meanMid;

  // Donscore draws quarter-note lines (even k) brighter than 8th-note lines (odd k)
  const evenMean = evenCnt > 0 ? evenSum / evenCnt : meanPeak;
  const oddMean = oddCnt > 0 ? oddSum / oddCnt : meanPeak;
  const twoBeatBonus = evenCnt > 0 && oddCnt > 0 ? Math.max(0, evenMean - oddMean) * 0.25 : 0;

  // Gentle tie-breaker against rare large odd meters (11/8, 13/8, 15/8, 17/8, 19/8) when scores are close
  const rareOddPenalty = RARE_ODD_EIGHTH_COUNTS.has(n) ? 1.2 : 0;

  return peakContrast + twoBeatBonus - rareOddPenalty;
}

interface MeasureMeterMap {
  /** Keyed by `${laneIndex}:${barIndex}` */
  byMeasure: Map<string, { numerator: number; denominator: number }>;
}

function eighthCountToMeter(eighthCount: number): { numerator: number; denominator: number } {
  const clamped = Math.max(1, Math.min(32, eighthCount));
  if (clamped % 2 === 0) {
    return { numerator: clamped / 2, denominator: 4 };
  }
  return { numerator: clamped, denominator: 8 };
}

/**
 * Infers per-measure time signatures across the entire chart by:
 * 1. Stacking (averaging) background ridge profiles of same-width measures to cancel note occlusion.
 * 2. Running a fractional-coordinate comb filter over N = 2..20 8th-note subdivisions (with quarter/8th alternation).
 * 3. Deriving a sub-pixel `eighthNotePx` from the dominant cluster to accurately resolve isolated mixed-meter bars.
 */
function inferChartMeasureMeters(
  img: RgbaImageInput,
  lanes: readonly DetectedLane[],
): MeasureMeterMap {
  const profiles: MeasureBgProfile[] = [];
  for (const lane of lanes) {
    const bars = lane.barlinesX;
    for (let bi = 0; bi < bars.length - 1; bi++) {
      const bx1 = bars[bi]!;
      const bx2 = bars[bi + 1]!;
      if (bx2 - bx1 < 16) continue;
      profiles.push(extractMeasureBgProfile(img, lane, bi, bx1, bx2));
    }
  }

  const byMeasure = new Map<string, { numerator: number; denominator: number }>();
  if (profiles.length === 0) return { byMeasure };

  // Cluster measures with nearly identical pixel widths (±3px)
  interface WidthCluster {
    widths: number[];
    avgWidth: number;
    members: MeasureBgProfile[];
    avgProfile: Float32Array;
    bestN: number;
    bestScore: number;
  }

  const clusters: WidthCluster[] = [];
  for (const p of profiles) {
    let target = clusters.find((c) => Math.abs(c.avgWidth - p.barWidth) <= 3);
    if (!target) {
      target = {
        widths: [],
        avgWidth: p.barWidth,
        members: [],
        avgProfile: new Float32Array(PROFILE_BINS),
        bestN: 8,
        bestScore: Number.NEGATIVE_INFINITY,
      };
      clusters.push(target);
    }
    target.members.push(p);
    target.widths.push(p.barWidth);
    target.avgWidth =
      target.widths.reduce((acc, w) => acc + w, 0) / target.widths.length;
  }

  // Build stacked average background ridge profile and run comb filter per cluster
  for (const cluster of clusters) {
    const sumBins = new Float32Array(PROFILE_BINS);
    const cntBins = new Uint32Array(PROFILE_BINS);

    for (const m of cluster.members) {
      for (let b = 0; b < PROFILE_BINS; b++) {
        const val = sampleRidgeAtRatio(m.ridge, b / (PROFILE_BINS - 1));
        if (val !== null) {
          sumBins[b] = sumBins[b]! + val;
          cntBins[b] = cntBins[b]! + 1;
        }
      }
    }

    for (let b = 0; b < PROFILE_BINS; b++) {
      cluster.avgProfile[b] = cntBins[b]! > 0 ? sumBins[b]! / cntBins[b]! : -1;
    }

    let bestN = 8;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let n = 2; n <= 20; n++) {
      const score = scoreSubdivisionCount(cluster.avgProfile, cluster.avgWidth, n);
      if (score > bestScore) {
        bestScore = score;
        bestN = n;
      }
    }
    cluster.bestN = bestN;
    cluster.bestScore = bestScore;
  }

  // Derive sub-pixel eighthNotePx from the strongest well-supported cluster(s)
  const validClusters = clusters
    .filter((c) => c.bestScore >= 5)
    .sort((a, b) => b.members.length * b.bestScore - a.members.length * a.bestScore);

  let refinedEighthPx: number | null = null;
  if (validClusters.length > 0) {
    const dominant = validClusters[0]!;
    refinedEighthPx = dominant.avgWidth / dominant.bestN;
  } else {
    // Fallback when no internal subdivision lines exist (e.g. clean synthetic images): median bar width / 8
    const allWidths = profiles.map((p) => p.barWidth).sort((a, b) => a - b);
    refinedEighthPx = allWidths[Math.floor(allWidths.length / 2)]! / 8;
  }

  // Assign final meter to every measure
  for (const cluster of clusters) {
    let chosenN: number;
    if (cluster.bestScore >= 6) {
      // Strong direct comb-filter match on this cluster's own stacked profile
      chosenN = cluster.bestN;
    } else if (refinedEighthPx !== null && refinedEighthPx > 0) {
      // Fall back to sub-pixel refinedEighthPx from dominant cluster
      chosenN = Math.max(1, Math.min(32, Math.round(cluster.avgWidth / refinedEighthPx)));
    } else {
      chosenN = 8;
    }

    const meter = eighthCountToMeter(chosenN);
    for (const m of cluster.members) {
      byMeasure.set(`${m.laneIndex}:${m.barIndex}`, meter);
    }
  }

  return { byMeasure };
}

const AUTO_GRID_CANDIDATES = [16, 12, 24, 32, 48, 64] as const;

/**
 * Selects the best whole-note grid division for a single measure's notes from
 * [16, 12, 24, 32, 48, 64], avoiding collisions and preserving 12th/24th/32nd/64th rhythms.
 */
function selectBestMeasureGrid(
  barNotes: readonly DetectedRawNote[],
  bx1: number,
  barWidth: number,
  meter: { numerator: number; denominator: number },
  fixedSnapDiv?: number,
): number {
  if (fixedSnapDiv !== undefined) {
    return fixedSnapDiv;
  }
  if (barNotes.length === 0) {
    return 16;
  }

  let bestGrid = 16;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let gi = 0; gi < AUTO_GRID_CANDIDATES.length; gi++) {
    const grid = AUTO_GRID_CANDIDATES[gi]!;
    const measureTicks = (meter.numerator * grid) / meter.denominator;
    if (!Number.isFinite(measureTicks) || measureTicks < 1) continue;

    const usedTicks = new Set<number>();
    let collisions = 0;
    let totalWholeNoteError = 0;

    for (const rn of barNotes) {
      const ratio = Math.max(0, Math.min(0.9999, (rn.x - bx1) / barWidth));
      const rawTicks = ratio * measureTicks;
      const snappedTicks = Math.min(Math.floor(measureTicks) - 1, Math.max(0, Math.round(rawTicks)));
      if (usedTicks.has(snappedTicks)) {
        collisions++;
      } else {
        usedTicks.add(snappedTicks);
      }
      // Error in whole-note units so different grids are compared on the exact same physical time scale
      const tickErr = Math.abs(rawTicks - snappedTicks);
      totalWholeNoteError += tickErr / grid;
    }

    const avgError = totalWholeNoteError / barNotes.length;
    // Small complexity tie-breaker prefers simpler grids (e.g. 16 over 32/48/64) when fit is equally exact,
    // while heavily penalizing slot collisions and timing mismatch (e.g. 12th notes on 16th grid).
    const complexityPenalty = gi * 0.0022;
    const score = collisions * 0.25 + avgError + complexityPenalty;

    if (score < bestScore) {
      bestScore = score;
      bestGrid = grid;
    }
  }

  return bestGrid;
}

export function recognizeDonscoreImage(
  img: RgbaImageInput,
  options: RecognitionOptions = {},
): ImageRecognitionResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const autoGrid = options.autoGrid ?? true;
  const fallbackSnapDiv = options.snapDivision ?? 16;
  const fallbackBpm = options.defaultBpm ?? 120;

  const xMin = options.region ? Math.max(0, options.region.x) : 0;
  const yMin = options.region ? Math.max(0, options.region.y) : 0;
  const xMax = options.region
    ? Math.min(img.width, options.region.x + options.region.width)
    : img.width;
  const yMax = options.region
    ? Math.min(img.height, options.region.y + options.region.height)
    : img.height;

  const lanes = detectLanes(img, xMin, xMax, yMin, yMax);

  // Extract all blobs first so we can compute an adaptive small-vs-big threshold across the whole chart
  const blobsByLane: RawBlob[][] = lanes.map((lane) => extractLaneBlobs(img, lane));
  const allBlobs = blobsByLane.flat();
  const bigNoteThreshold = computeBigNoteThreshold(allBlobs);

  // OCR blue BPM and red HS labels in the header bands above each lane
  const headerOcrEvents = detectHeaderBpmAndHs(img, lanes);

  // Infer per-measure time signatures using stacked profiles + fractional comb filter
  const meterMap = inferChartMeasureMeters(img, lanes);

  // Pre-classify notes per lane so wrap-around barline boundary checks can inspect the next lane's head
  const notesByLane: DetectedRawNote[][] = lanes.map((lane, li) =>
    classifyLaneBlobs(lane, blobsByLane[li]!, bigNoteThreshold),
  );

  const rawNotes: DetectedRawNote[] = notesByLane.flat();
  const notes: ChartNote[] = [];
  const commands: ChartCommand[] = [];
  const measures: ChartMeasure[] = [];
  const diagnostics: ChartDiagnostic[] = [];

  if (lanes.length === 0) {
    diagnostics.push({
      severity: 'error',
      code: 'VISION_NO_LANES_DETECTED',
      message: '譜面レーン領域を検出できませんでした。領域選択または手動編集を行ってください。',
    });
  }

  let currentPos: Rational = ZERO;
  let inGogo = false;
  let noteCounter = 0;
  let cmdCounter = 0;
  let initialBpm: number | undefined;
  let firstBpmValue: number | undefined;
  let lastBpmValue: number | undefined;
  let lastHsValue: number | undefined;
  let currentMeterNum = 4;
  let currentMeterDen = 4;

  for (let li = 0; li < lanes.length; li++) {
    const lane = lanes[li]!;
    const laneNotes = notesByLane[li]!;
    const nextLane = lanes[li + 1];
    const nextLaneNotes = notesByLane[li + 1];

    const laneOcr = headerOcrEvents.filter((ev) => ev.laneIndex === lane.index);
    const bars = lane.barlinesX;

    // Rightmost barline of a wrapped line represents the exact end of its last measure
    // (same timing position as the leftmost barline of the next line).
    for (let bi = 0; bi < bars.length - 1; bi++) {
      const bx1 = bars[bi]!;
      const bx2 = bars[bi + 1]!;
      const barWidth = bx2 - bx1;
      if (barWidth < 16) continue;

      const isLastMeasureInLane = bi === bars.length - 2;
      const meter = meterMap.byMeasure.get(`${lane.index}:${bi}`) ?? {
        numerator: 4,
        denominator: 4,
      };
      const mStart = currentPos;
      const mDuration = rational(meter.numerator, meter.denominator);
      const mEnd = addRational(mStart, mDuration);

      if (meter.numerator !== currentMeterNum || meter.denominator !== currentMeterDen) {
        cmdCounter++;
        commands.push({
          id: `rec-cmd-${cmdCounter}`,
          position: mStart,
          payload: {
            type: 'meter',
            numerator: meter.numerator,
            denominator: meter.denominator,
          },
        });
        currentMeterNum = meter.numerator;
        currentMeterDen = meter.denominator;
      }

      // Map lane notes falling inside [bx1, bx2).
      // At a line wrap point, an empty right-end barline is ignored; if a note sits on the next line's
      // left barline, it will be captured at the start of the next lane's first measure.
      const barNotes = laneNotes.filter((n) => n.x >= bx1 - 4 && n.x < bx2 - 4);

      // Choose the best rhythmic grid for this measure (16, 12, 24, 32, 48, or 64)
      const measureGrid = selectBestMeasureGrid(
        barNotes,
        bx1,
        barWidth,
        meter,
        autoGrid ? undefined : fallbackSnapDiv,
      );
      const measureGridTicks = Math.max(
        1,
        Math.round((meter.numerator * measureGrid) / meter.denominator),
      );

      // Map OCR BPM / HS events falling inside this measure's horizontal span
      const barOcr = laneOcr
        .filter((ev) => ev.x >= bx1 - 6 && ev.x < bx2 - 4)
        .sort((a, b) => a.x - b.x);

      for (const ev of barOcr) {
        const ratio = Math.max(0, Math.min(0.9999, (ev.x - bx1) / barWidth));
        const pos =
          ratio <= 0.08
            ? mStart
            : addRational(
                mStart,
                rational(
                  Math.min(measureGridTicks - 1, Math.round(ratio * measureGridTicks)),
                  measureGrid,
                ),
              );

        if (ev.kind === 'bpm') {
          if (firstBpmValue === undefined) {
            firstBpmValue = ev.value;
          }
          if (initialBpm === undefined && compareRational(pos, ZERO) === 0) {
            initialBpm = ev.value;
          }
          if (lastBpmValue !== ev.value) {
            cmdCounter++;
            commands.push({
              id: `rec-cmd-${cmdCounter}`,
              position: pos,
              payload: { type: 'bpm', value: ev.value },
              originalText: ev.rawText,
            });
            lastBpmValue = ev.value;
          }
        } else if (ev.kind === 'hs') {
          if (lastHsValue !== ev.value) {
            cmdCounter++;
            commands.push({
              id: `rec-cmd-${cmdCounter}`,
              position: pos,
              payload: { type: 'hs', value: ev.value },
              originalText: ev.rawText,
            });
            lastHsValue = ev.value;
          }
        }
      }

      // GOGO background detection
      const gogoNow = isMeasureGogo(img, lane, bx1, bx2);
      if (gogoNow && !inGogo) {
        cmdCounter++;
        commands.push({
          id: `rec-cmd-${cmdCounter}`,
          position: mStart,
          payload: { type: 'gogostart' },
        });
        inGogo = true;
      } else if (!gogoNow && inGogo) {
        cmdCounter++;
        commands.push({
          id: `rec-cmd-${cmdCounter}`,
          position: mStart,
          payload: { type: 'gogoend' },
        });
        inGogo = false;
      }

      for (const rn of barNotes) {
        const ratio = Math.max(0, Math.min(0.9999, (rn.x - bx1) / barWidth));
        const rawTicks = ratio * measureGridTicks;
        const snappedTicks = Math.min(measureGridTicks - 1, Math.max(0, Math.round(rawTicks)));
        const quantError = Math.abs(rawTicks - snappedTicks);

        const finalConfidence = Number(
          Math.max(0.2, rn.confidence - (quantError > 0.25 ? 0.25 : 0)).toFixed(2),
        );

        const pos = addRational(mStart, rational(snappedTicks, measureGrid));
        let endPosition: Rational | undefined;
        if (rn.endX !== undefined) {
          const endRatio = Math.max(ratio + 1 / measureGridTicks, (rn.endX - bx1) / barWidth);
          const endTicks = Math.max(snappedTicks + 1, Math.round(endRatio * measureGridTicks));
          endPosition = addRational(mStart, rational(endTicks, measureGrid));
        }

        noteCounter++;
        notes.push({
          id: `rec-note-${noteCounter}`,
          position: pos,
          type: rn.type,
          ...(endPosition !== undefined ? { endPosition } : {}),
          displayRow: lane.index,
          source: {
            kind: 'image',
            x: rn.x,
            y: rn.y,
            confidence: finalConfidence,
          },
        });
      }

      // If a note actually sits directly on the wrapped line's rightmost barline (bx2) AND
      // the next lane's leftmost barline does NOT already have a note on it, carry it to mEnd (= next measure start).
      if (isLastMeasureInLane) {
        const rightEndNotes = laneNotes.filter((n) => n.x >= bx2 - 4 && n.x <= bx2 + 4);
        if (rightEndNotes.length > 0) {
          const nextBar0 = nextLane?.barlinesX[0];
          const nextLaneHasHeadNote =
            nextBar0 !== undefined &&
            nextLaneNotes !== undefined &&
            nextLaneNotes.some((n) => Math.abs(n.x - nextBar0) <= 5);

          if (!nextLaneHasHeadNote) {
            for (const rn of rightEndNotes) {
              noteCounter++;
              notes.push({
                id: `rec-note-${noteCounter}`,
                position: mEnd,
                type: rn.type,
                displayRow: lane.index,
                source: {
                  kind: 'image',
                  x: rn.x,
                  y: rn.y,
                  confidence: rn.confidence,
                },
              });
            }
          }
        }
      }

      measures.push({
        index: measures.length,
        numerator: meter.numerator,
        denominator: meter.denominator,
        startPosition: mStart,
        endPosition: mEnd,
        displayRow: lane.index,
        barlineVisible: true,
      });

      currentPos = mEnd;
    }
  }

  if (inGogo) {
    cmdCounter++;
    commands.push({
      id: `rec-cmd-${cmdCounter}`,
      position: currentPos,
      payload: { type: 'gogoend' },
    });
  }

  // Ensure initial BPM command exists
  const resolvedInitialBpm = initialBpm ?? firstBpmValue ?? fallbackBpm;
  if (!commands.some((c) => c.payload.type === 'bpm' && compareRational(c.position, ZERO) === 0)) {
    commands.unshift({
      id: 'rec-cmd-bpm-0',
      position: ZERO,
      payload: { type: 'bpm', value: resolvedInitialBpm },
    });
  }

  notes.sort((a, b) => compareRational(a.position, b.position));
  commands.sort((a, b) => compareRational(a.position, b.position));

  const lowConfidenceCount = notes.filter(
    (n) => n.source?.confidence !== undefined && n.source.confidence < 0.7,
  ).length;

  if (lowConfidenceCount > 0) {
    diagnostics.push({
      severity: 'warning',
      code: 'VISION_LOW_CONFIDENCE_NOTES',
      message: `認識信頼度が低い音符が ${lowConfidenceCount} 件あります。画像ビューア上の黄色マーカーを確認してください。`,
    });
  }

  const project: ChartProject = {
    version: 1,
    metadata: {
      bpm: resolvedInitialBpm,
      unknown: {},
    },
    notes,
    commands,
    measures,
    diagnostics,
    sourceData: {
      sourceFormat: 'donscore-image',
    },
  };

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    project,
    lanes,
    rawNotes,
    lowConfidenceCount,
    durationMs: Math.max(0, Math.round(t1 - t0)),
  };
}
