import { describe, expect, it } from 'vitest';
import { addCommandToProject, addNoteToProject, createEmptyChartProject } from '../core/chart/operations';
import { rational } from '../core/timing/rational';
import {
  NOTE_LANE_Y,
  computeGogoIntervals,
  hitTestCanvas,
  timeToX,
  xToWholeNote,
} from './canvasGeometry';

describe('canvasGeometry (M5)', () => {
  it('converts between time and X coordinate accurately across zoom and scroll', () => {
    const x = timeToX(rational(1, 2), 2, 100);
    const whole = xToWholeNote(x, 2, 100);
    expect(whole).toBeCloseTo(0.5, 10);
  });

  it('computes GOGO intervals including unclosed trailing GOGO', () => {
    let project = createEmptyChartProject(4);
    project = addCommandToProject(project, rational(1, 2), { type: 'gogostart' }).project;
    project = addCommandToProject(project, rational(3, 2), { type: 'gogoend' }).project;
    project = addCommandToProject(project, rational(3, 1), { type: 'gogostart' }).project;

    const intervals = computeGogoIntervals(project);
    expect(intervals).toEqual([
      { start: rational(1, 2), end: rational(3, 2) },
      { start: rational(3, 1), end: rational(4, 1) },
    ]);
  });

  it('hit-tests single notes, roll bodies, roll end handles, and commands', () => {
    let project = createEmptyChartProject(4);
    const n1 = addNoteToProject(project, { position: rational(0, 1), type: 'don' });
    project = n1.project;
    const roll = addNoteToProject(project, {
      position: rational(1, 2),
      endPosition: rational(1, 1),
      type: 'roll',
    });
    project = roll.project;

    // Hit single note
    const x1 = timeToX(rational(0, 1), 1, 0);
    const hit1 = hitTestCanvas(x1, NOTE_LANE_Y, project, 1, 0);
    expect(hit1?.kind).toBe('note-body');
    if (hit1?.kind === 'note-body') {
      expect(hit1.note.id).toBe(n1.createdNote.id);
    }

    // Hit roll end handle
    const endX = timeToX(rational(1, 1), 1, 0);
    const hitHandle = hitTestCanvas(endX, NOTE_LANE_Y, project, 1, 0);
    expect(hitHandle?.kind).toBe('roll-end-handle');
    if (hitHandle?.kind === 'roll-end-handle') {
      expect(hitHandle.note.id).toBe(roll.createdNote.id);
    }

    // Hit roll body middle
    const midX = timeToX(rational(3, 4), 1, 0);
    const hitRollBody = hitTestCanvas(midX, NOTE_LANE_Y, project, 1, 0);
    expect(hitRollBody?.kind).toBe('note-body');
    if (hitRollBody?.kind === 'note-body') {
      expect(hitRollBody.note.id).toBe(roll.createdNote.id);
    }
  });

  it('prefers earlier-arriving note when two notes overlap (matching top-layer z-order)', () => {
    let project = createEmptyChartProject(4);
    const earlier = addNoteToProject(project, { position: rational(0, 1), type: 'don' });
    project = earlier.project;
    const later = addNoteToProject(project, { position: rational(1, 64), type: 'ka' });
    project = later.project;

    // Click in the overlap zone between 0/1 and 1/64
    const overlapX = (timeToX(rational(0, 1), 1, 0) + timeToX(rational(1, 64), 1, 0)) / 2;
    const hit = hitTestCanvas(overlapX, NOTE_LANE_Y, project, 1, 0);
    expect(hit?.kind).toBe('note-body');
    if (hit?.kind === 'note-body') {
      expect(hit.note.id).toBe(earlier.createdNote.id);
    }
  });
});
