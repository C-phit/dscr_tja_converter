import type { ChartNote, ChartNoteType, ChartProject } from '../chart/types';
import {
  ZERO,
  compareRational,
  rationalToNumber,
  type Rational,
} from '../timing/rational';

/**
 * Taiko no Tatsujin arcade reference scroll duration from lane right edge to judge circle center:
 * T_scroll = (240 * 0.913) / (BPM * HS) [seconds]
 */
export const TAIKO_SCROLL_FACTOR = 240 * 0.913;

export interface BpmSegment {
  startPos: number; // whole notes
  startSec: number;
  bpm: number;
}

export interface HsChange {
  pos: number; // whole notes
  hs: number;
}

export interface PlaybackNote {
  id: string;
  type: ChartNoteType;
  position: Rational;
  timeSec: number;
  endTimeSec?: number;
  hitCount?: number;
  bpm: number;
  hs: number;
  /** Seconds taken for note center to travel from right edge to judge circle center */
  scrollTimeSec: number;
}

export interface PlaybackBarline {
  measureIndex: number;
  timeSec: number;
  bpm: number;
  hs: number;
  scrollTimeSec: number;
  visible: boolean;
}

export interface PlaybackGogoInterval {
  startSec: number;
  endSec: number;
}

export interface PlaybackTimeline {
  bpmSegments: BpmSegment[];
  hsChanges: HsChange[];
  notes: PlaybackNote[];
  barlines: PlaybackBarline[];
  gogoIntervals: PlaybackGogoInterval[];
  totalDurationSec: number;
}

export function computeScrollDurationSec(bpm: number, hs: number): number {
  const speed = bpm * hs;
  if (!Number.isFinite(speed) || Math.abs(speed) < 1e-6) {
    return Number.POSITIVE_INFINITY;
  }
  return TAIKO_SCROLL_FACTOR / speed;
}

/**
 * Computes the screen X coordinate of a note/barline at `currentTimeSec`.
 * At `dt = scrollTimeSec`, X === laneRightX.
 * At `dt = 0`, X === judgeX.
 */
export function computeNoteScreenX(
  targetTimeSec: number,
  currentTimeSec: number,
  scrollTimeSec: number,
  judgeX: number,
  laneRightX: number,
): number {
  if (!Number.isFinite(scrollTimeSec) || scrollTimeSec === 0) {
    return laneRightX + 1000;
  }
  const dt = targetTimeSec - currentTimeSec;
  const distance = laneRightX - judgeX;
  return judgeX + (dt / scrollTimeSec) * distance;
}

export function positionNumberToSeconds(posWhole: number, segments: readonly BpmSegment[]): number {
  if (segments.length === 0) return 0;
  if (posWhole <= 0) return 0;

  let seg = segments[0]!;
  for (let i = 1; i < segments.length; i++) {
    if (segments[i]!.startPos <= posWhole) {
      seg = segments[i]!;
    } else {
      break;
    }
  }
  const deltaWhole = posWhole - seg.startPos;
  return seg.startSec + deltaWhole * (240 / seg.bpm);
}

export function rationalToSeconds(pos: Rational, segments: readonly BpmSegment[]): number {
  return positionNumberToSeconds(rationalToNumber(pos), segments);
}

export function getBpmAtPosition(posWhole: number, segments: readonly BpmSegment[]): number {
  if (segments.length === 0) return 120;
  let bpm = segments[0]!.bpm;
  for (let i = 1; i < segments.length; i++) {
    if (segments[i]!.startPos <= posWhole + 1e-9) {
      bpm = segments[i]!.bpm;
    } else {
      break;
    }
  }
  return bpm;
}

export function getHsAtPosition(posWhole: number, hsChanges: readonly HsChange[]): number {
  let hs = 1;
  for (let i = 0; i < hsChanges.length; i++) {
    if (hsChanges[i]!.pos <= posWhole + 1e-9) {
      hs = hsChanges[i]!.hs;
    } else {
      break;
    }
  }
  return hs;
}

export function getBpmAtTime(timeSec: number, segments: readonly BpmSegment[]): number {
  if (segments.length === 0) return 120;
  let bpm = segments[0]!.bpm;
  for (let i = 1; i < segments.length; i++) {
    if (segments[i]!.startSec <= timeSec + 1e-6) {
      bpm = segments[i]!.bpm;
    } else {
      break;
    }
  }
  return bpm;
}

export function buildPlaybackTimeline(project: ChartProject): PlaybackTimeline {
  const initialBpm =
    project.metadata.bpm ??
    (() => {
      const first = project.commands.find((c) => c.payload.type === 'bpm');
      return first && first.payload.type === 'bpm' ? first.payload.value : 120;
    })();

  // 1. Build BPM segments
  const bpmEvents: Array<{ pos: number; bpm: number }> = [{ pos: 0, bpm: initialBpm }];
  for (const cmd of project.commands) {
    if (cmd.payload.type !== 'bpm') continue;
    if (cmd.payload.value <= 0) continue;
    const pos = rationalToNumber(cmd.position);
    const last = bpmEvents[bpmEvents.length - 1]!;
    if (Math.abs(pos - last.pos) < 1e-9) {
      last.bpm = cmd.payload.value;
    } else {
      bpmEvents.push({ pos, bpm: cmd.payload.value });
    }
  }

  const bpmSegments: BpmSegment[] = [];
  let accSec = 0;
  for (let i = 0; i < bpmEvents.length; i++) {
    const ev = bpmEvents[i]!;
    if (i > 0) {
      const prev = bpmEvents[i - 1]!;
      accSec += (ev.pos - prev.pos) * (240 / prev.bpm);
    }
    bpmSegments.push({
      startPos: ev.pos,
      startSec: accSec,
      bpm: ev.bpm,
    });
  }

  // 2. Build HS change table
  const hsChanges: HsChange[] = [{ pos: 0, hs: 1 }];
  for (const cmd of project.commands) {
    if (cmd.payload.type !== 'hs') continue;
    const pos = rationalToNumber(cmd.position);
    const last = hsChanges[hsChanges.length - 1]!;
    if (Math.abs(pos - last.pos) < 1e-9) {
      last.hs = cmd.payload.value;
    } else {
      hsChanges.push({ pos, hs: cmd.payload.value });
    }
  }

  // 3. Build PlaybackNotes
  const notes: PlaybackNote[] = project.notes.map((n: ChartNote) => {
    const posNum = rationalToNumber(n.position);
    const timeSec = positionNumberToSeconds(posNum, bpmSegments);
    const endTimeSec =
      n.endPosition !== undefined
        ? rationalToSeconds(n.endPosition, bpmSegments)
        : undefined;
    const bpm = getBpmAtPosition(posNum, bpmSegments);
    const hs = getHsAtPosition(posNum, hsChanges);
    return {
      id: n.id,
      type: n.type,
      position: n.position,
      timeSec,
      ...(endTimeSec !== undefined ? { endTimeSec } : {}),
      ...(n.hitCount !== undefined ? { hitCount: n.hitCount } : {}),
      bpm,
      hs,
      scrollTimeSec: computeScrollDurationSec(bpm, hs),
    };
  });

  // 4. Build PlaybackBarlines
  const barlines: PlaybackBarline[] = project.measures.map((m) => {
    const posNum = rationalToNumber(m.startPosition);
    const timeSec = positionNumberToSeconds(posNum, bpmSegments);
    const bpm = getBpmAtPosition(posNum, bpmSegments);
    const hs = getHsAtPosition(posNum, hsChanges);
    return {
      measureIndex: m.index,
      timeSec,
      bpm,
      hs,
      scrollTimeSec: computeScrollDurationSec(bpm, hs),
      visible: m.barlineVisible,
    };
  });

  // 5. Build GOGO intervals in seconds
  const gogoIntervals: PlaybackGogoInterval[] = [];
  let gogoStartPos: Rational | null = null;
  for (const cmd of project.commands) {
    if (cmd.payload.type === 'gogostart') {
      if (gogoStartPos === null) gogoStartPos = cmd.position;
    } else if (cmd.payload.type === 'gogoend') {
      if (gogoStartPos !== null && compareRational(cmd.position, gogoStartPos) > 0) {
        gogoIntervals.push({
          startSec: rationalToSeconds(gogoStartPos, bpmSegments),
          endSec: rationalToSeconds(cmd.position, bpmSegments),
        });
      }
      gogoStartPos = null;
    }
  }

  const lastMeasureEnd =
    project.measures.length > 0
      ? project.measures[project.measures.length - 1]!.endPosition
      : ZERO;
  const lastMeasureSec = rationalToSeconds(lastMeasureEnd, bpmSegments);
  if (gogoStartPos !== null) {
    const startSec = rationalToSeconds(gogoStartPos, bpmSegments);
    if (lastMeasureSec > startSec) {
      gogoIntervals.push({ startSec, endSec: lastMeasureSec });
    }
  }

  let maxSec = lastMeasureSec;
  for (const n of notes) {
    if (n.timeSec > maxSec) maxSec = n.timeSec;
    if (n.endTimeSec !== undefined && n.endTimeSec > maxSec) maxSec = n.endTimeSec;
  }

  return {
    bpmSegments,
    hsChanges,
    notes,
    barlines,
    gogoIntervals,
    totalDurationSec: Math.max(1, maxSec + 1.5),
  };
}
