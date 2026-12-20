import { isRollNoteType } from '../core/chart/operations';
import type { ChartCommand, ChartNote, ChartProject } from '../core/chart/types';
import {
  compareRational,
  rationalToNumber,
  type Rational,
} from '../core/timing/rational';

export const BASE_PIXELS_PER_WHOLE_NOTE = 320;
export const LANE_LEFT_PADDING = 48;
export const COMMAND_LANE_HEIGHT = 44;
export const NOTE_LANE_Y = 128;
export const NOTE_RADIUS_SMALL = 14;
export const NOTE_RADIUS_BIG = 20;
export const ROLL_HANDLE_HIT_PX = 10;

export function pixelsPerWholeNote(zoom: number): number {
  return BASE_PIXELS_PER_WHOLE_NOTE * zoom;
}

export function timeToX(pos: Rational, zoom: number, scrollX: number): number {
  return LANE_LEFT_PADDING + rationalToNumber(pos) * pixelsPerWholeNote(zoom) - scrollX;
}

export function xToWholeNote(x: number, zoom: number, scrollX: number): number {
  return (x + scrollX - LANE_LEFT_PADDING) / pixelsPerWholeNote(zoom);
}

export function getTotalTimelineWidth(project: ChartProject, zoom: number): number {
  const lastMeasure = project.measures[project.measures.length - 1];
  const endWhole = lastMeasure ? rationalToNumber(lastMeasure.endPosition) : 8;
  return LANE_LEFT_PADDING * 2 + (endWhole + 1) * pixelsPerWholeNote(zoom);
}

export interface GogoInterval {
  start: Rational;
  end: Rational;
}

export function computeGogoIntervals(project: ChartProject): GogoInterval[] {
  const intervals: GogoInterval[] = [];
  let activeStart: Rational | null = null;

  for (const cmd of project.commands) {
    if (cmd.payload.type === 'gogostart') {
      if (activeStart === null) {
        activeStart = cmd.position;
      }
    } else if (cmd.payload.type === 'gogoend') {
      if (activeStart !== null && compareRational(cmd.position, activeStart) > 0) {
        intervals.push({ start: activeStart, end: cmd.position });
      }
      activeStart = null;
    }
  }

  if (activeStart !== null && project.measures.length > 0) {
    const finalEnd = project.measures[project.measures.length - 1]!.endPosition;
    if (compareRational(finalEnd, activeStart) > 0) {
      intervals.push({ start: activeStart, end: finalEnd });
    }
  }

  return intervals;
}

export type NoteHitResult =
  | { kind: 'roll-end-handle'; note: ChartNote }
  | { kind: 'note-body'; note: ChartNote }
  | { kind: 'command'; command: ChartCommand }
  | null;

export function hitTestCanvas(
  x: number,
  y: number,
  project: ChartProject,
  zoom: number,
  scrollX: number,
): NoteHitResult {
  // 1. Command lane hit test (top area)
  if (y >= 8 && y <= COMMAND_LANE_HEIGHT + 16) {
    for (let i = project.commands.length - 1; i >= 0; i--) {
      const cmd = project.commands[i]!;
      const cx = timeToX(cmd.position, zoom, scrollX);
      if (Math.abs(x - cx) <= 26) {
        return { kind: 'command', command: cmd };
      }
    }
  }

  // 2. Roll end handles first (so user can resize roll easily)
  const dy = Math.abs(y - NOTE_LANE_Y);
  if (dy <= NOTE_RADIUS_BIG + 8) {
    for (let i = project.notes.length - 1; i >= 0; i--) {
      const note = project.notes[i]!;
      if (!isRollNoteType(note.type) || !note.endPosition) continue;
      const endX = timeToX(note.endPosition, zoom, scrollX);
      if (Math.abs(x - endX) <= ROLL_HANDLE_HIT_PX) {
        return { kind: 'roll-end-handle', note };
      }
    }

    // 3. Note bodies: iterate from earliest to latest to match the visual z-order
    // (earlier-arriving notes are rendered on top and should be picked first when overlapping)
    for (let i = 0; i < project.notes.length; i++) {
      const note = project.notes[i]!;
      const startX = timeToX(note.position, zoom, scrollX);
      const radius =
        note.type === 'bigDon' || note.type === 'bigKa' || note.type === 'bigRoll'
          ? NOTE_RADIUS_BIG
          : NOTE_RADIUS_SMALL;

      if (isRollNoteType(note.type) && note.endPosition) {
        const endX = timeToX(note.endPosition, zoom, scrollX);
        if (x >= startX - radius && x <= endX + 4 && dy <= radius + 4) {
          return { kind: 'note-body', note };
        }
      } else {
        const dist = Math.hypot(x - startX, y - NOTE_LANE_Y);
        if (dist <= radius + 4) {
          return { kind: 'note-body', note };
        }
      }
    }
  }

  return null;
}
