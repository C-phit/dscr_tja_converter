import { describe, expect, it } from 'vitest';
import { parseDonscoreText } from '../parser/parser';
import { resolveDonscoreTiming } from '../timing/resolveTiming';
import {
  TAIKO_SCROLL_FACTOR,
  buildPlaybackTimeline,
  computeNoteScreenX,
  computeScrollDurationSec,
} from './timeline';

describe('playback timeline & Taiko scroll formula', () => {
  it('computes scroll duration as (240 * 0.913) / (BPM * HS) and maps right edge to judge center', () => {
    const tScroll = computeScrollDurationSec(200, 1.5);
    expect(tScroll).toBeCloseTo((240 * 0.913) / (200 * 1.5), 10);
    expect(TAIKO_SCROLL_FACTOR).toBeCloseTo(219.12, 6);

    const judgeX = 110;
    const rightX = 910;
    // At dt = T_scroll, note center sits exactly at right edge
    expect(computeNoteScreenX(5 + tScroll, 5, tScroll, judgeX, rightX)).toBeCloseTo(rightX, 8);
    // At dt = 0, note center sits exactly at judge center
    expect(computeNoteScreenX(5, 5, tScroll, judgeX, rightX)).toBeCloseTo(judgeX, 8);
    // At dt = T_scroll / 2, note center sits exactly halfway
    expect(computeNoteScreenX(5 + tScroll / 2, 5, tScroll, judgeX, rightX)).toBeCloseTo(
      (judgeX + rightX) / 2,
      8,
    );
  });

  it('converts multi-BPM, HS, and GOGO chart positions into exact seconds', () => {
    const donscore = [
      '#bpm 120',
      '#beatchar 4',
      // Measure 0 at BPM 120 => 1 whole note = 2.0 sec
      'o       x       ',
      '#bpm 240',
      '#hs 2',
      '#begingogo',
      // Measure 1 at BPM 240 => 1 whole note = 1.0 sec
      'O       X       ',
      '#endgogo',
    ].join('\n');

    const project = resolveDonscoreTiming(parseDonscoreText(donscore));
    const timeline = buildPlaybackTimeline(project);

    expect(timeline.notes).toHaveLength(4);
    expect(timeline.notes[0]!.timeSec).toBeCloseTo(0, 6);
    expect(timeline.notes[1]!.timeSec).toBeCloseTo(1.0, 6); // 1/2 whole note at BPM 120 = 1.0s
    expect(timeline.notes[2]!.timeSec).toBeCloseTo(2.0, 6); // Measure 1 start = 2.0s
    expect(timeline.notes[3]!.timeSec).toBeCloseTo(2.5, 6); // +1/2 whole note at BPM 240 = +0.5s

    // Scroll speed reflects BPM & HS at each note's position
    expect(timeline.notes[0]!.scrollTimeSec).toBeCloseTo((240 * 0.913) / 120, 6);
    expect(timeline.notes[2]!.scrollTimeSec).toBeCloseTo((240 * 0.913) / (240 * 2), 6);

    // GOGO interval in seconds: [2.0, 3.0]
    expect(timeline.gogoIntervals).toHaveLength(1);
    expect(timeline.gogoIntervals[0]!.startSec).toBeCloseTo(2.0, 6);
    expect(timeline.gogoIntervals[0]!.endSec).toBeCloseTo(3.0, 6);
  });
});
