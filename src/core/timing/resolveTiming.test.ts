import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeDonscoreText } from '../encoding/decodeText';
import { parseDonscoreText } from '../parser/parser';
import {
  ONE,
  ZERO,
  compareRational,
  equalsRational,
  rational,
} from './rational';
import { resolveDonscoreTiming } from './resolveTiming';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

describe('resolveDonscoreTiming (M2)', () => {
  it('resolves 4/4 and 7/8 meters with #meter <denominator> <numerator>', () => {
    const input = [
      '#meter 4 4',
      '#beatchar 4',
      'o   x   o   x   ',
      '#meter 8 7',
      '#beatchar 2',
      'o x o x o x o ',
    ].join('\n');

    const chart = resolveDonscoreTiming(parseDonscoreText(input));
    expect(chart.diagnostics).toEqual([]);
    expect(chart.measures).toHaveLength(2);
    expect(chart.measures[0]).toMatchObject({
      index: 0,
      numerator: 4,
      denominator: 4,
      startPosition: ZERO,
      endPosition: ONE,
    });
    expect(chart.measures[1]).toMatchObject({
      index: 1,
      numerator: 7,
      denominator: 8,
      startPosition: ONE,
      endPosition: rational(15, 8),
    });

    // Notes in measure 0: 0, 1/4, 1/2, 3/4
    expect(chart.notes.slice(0, 4).map((n) => n.position)).toEqual([
      rational(0, 1),
      rational(1, 4),
      rational(1, 2),
      rational(3, 4),
    ]);
    // Notes in measure 1 (7/8, beatchar 2 => 1 char = 1/16): 1 + 0/8, 1 + 1/8, ..., 1 + 6/8
    expect(chart.notes.slice(4).map((n) => n.position)).toEqual([
      rational(8, 8),
      rational(9, 8),
      rational(10, 8),
      rational(11, 8),
      rational(12, 8),
      rational(13, 8),
      rational(14, 8),
    ]);
  });

  it('does not shift earlier notes when #beatchar changes', () => {
    const input = [
      '#beatchar 4',
      'o   x   ',
      '#beatchar 12',
      'o           x           ',
    ].join('\n');

    const chart = resolveDonscoreTiming(parseDonscoreText(input));
    expect(chart.notes.map((n) => n.position)).toEqual([
      rational(0, 1),
      rational(1, 4),
      rational(1, 1),
      rational(5, 4),
    ]);
  });

  it('handles multi-measure lines, trailing space omission, blank measures, and #newline', () => {
    const input = [
      '#beatchar 4',
      // 2 measures on 1 line (32 chars)
      'o               x               ',
      '#newline',
      // trailing space omitted (2 chars -> padded to 1 measure)
      'o ',
      // blank full-measure rest
      ' ',
      'O',
    ].join('\n');

    const chart = resolveDonscoreTiming(parseDonscoreText(input));
    expect(chart.measures).toHaveLength(5);
    expect(chart.measures.map((m) => [m.startPosition, m.endPosition, m.displayRow])).toEqual([
      [rational(0, 1), rational(1, 1), 0],
      [rational(1, 1), rational(2, 1), 0],
      [rational(2, 1), rational(3, 1), 1],
      [rational(3, 1), rational(4, 1), 1],
      [rational(4, 1), rational(5, 1), 1],
    ]);

    // #newline did not change timing positions
    expect(chart.notes.map((n) => [n.type, n.position, n.displayRow])).toEqual([
      ['don', rational(0, 1), 0],
      ['ka', rational(1, 1), 0],
      ['don', rational(2, 1), 1],
      ['bigDon', rational(4, 1), 1],
    ]);
  });

  it('resolves sub-measure BPM, HS, and GOGO commands accurately', () => {
    const input = [
      '#bpm 150',
      '#beatchar 4',
      '#bpm 200 1 3',
      '#hs 2 2 5',
      '#begingogo',
      '#endgogo 4 1',
      'o   x   o   x   ',
      '#endgogo',
    ].join('\n');

    const chart = resolveDonscoreTiming(parseDonscoreText(input));
    const summary = chart.commands.map((c) => [c.payload.type, c.position]);
    expect(summary).toEqual([
      ['bpm', rational(0, 1)],
      ['gogostart', rational(0, 1)],
      ['gogoend', rational(1, 16)],
      ['hs', rational(5, 8)],
      ['bpm', rational(3, 4)],
      ['gogoend', rational(1, 1)],
    ]);
  });

  it('resolves roll/balloon endPosition as endOffset + 1 char, including cross-line rolls with #beatchar change', () => {
    const input = [
      '#beatchar 4',
      // 0..3: <==> (start=0, end='>' at 3 => endPosition = 4/16 = 1/4)
      '<==>    [@5=]   ',
      // Cross-line roll starting at char 12 (3/4), spanning into next measure after #beatchar 8
      '            (===',
      '#beatchar 8',
      // 8 chars of '=' + ')' at offset 8 => endPosition = 1 + 9/32 = 41/32
      '========)',
    ].join('\n');

    const chart = resolveDonscoreTiming(parseDonscoreText(input));
    expect(chart.diagnostics).toEqual([]);
    expect(chart.notes).toHaveLength(3);

    expect(chart.notes[0]).toMatchObject({
      type: 'roll',
      position: rational(0, 1),
      endPosition: rational(1, 4),
    });

    // [@5=] starts at col 8 (8/16 = 1/2), ']' at col 12 => endPosition = 13/16
    expect(chart.notes[1]).toMatchObject({
      type: 'balloon',
      hitCount: 5,
      position: rational(1, 2),
      endPosition: rational(13, 16),
    });

    // Cross-line bigRoll: starts at measure 1 offset 12/16 = 7/4, ends at measure 2 offset 9/32 = 73/32
    expect(chart.notes[2]).toMatchObject({
      type: 'bigRoll',
      position: rational(7, 4),
      endPosition: rational(73, 32),
    });
  });

  it('resolves triplet 3___ as 4 / beatchar beats divided into 3 equal slots', () => {
    const input = [
      '#beatchar 4',
      // 4/4, beatchar 4 => 3___ spans 4/4 beats = 1 quarter note (1/4 whole note), each slot = 1/12
      '3o x3OXc',
      '#beatchar 8',
      // 4/4, beatchar 8 => 3___ spans 4/8 beats = 1 eighth note (1/8 whole note), each slot = 1/24
      '3oxO',
    ].join('\n');

    const chart = resolveDonscoreTiming(parseDonscoreText(input));
    expect(chart.diagnostics).toEqual([]);

    expect(chart.notes.map((n) => [n.type, n.position])).toEqual([
      // 3o x at 0..1/4
      ['don', rational(0, 1)],
      ['ka', rational(2, 12)],
      // 3OXc at 1/4..1/2
      ['bigDon', rational(3, 12)],
      ['bigKa', rational(4, 12)],
      ['don', rational(5, 12)],
      // Measure 2 (beatchar 8): 3oxO at 1..9/8
      ['don', rational(24, 24)],
      ['ka', rational(25, 24)],
      ['bigDon', rational(26, 24)],
    ]);
  });

  it.each(['csmmon_x_resized.txt', 'hatara_m.txt', 'mmacut_x.txt'])(
    'resolves real sample chart %s cleanly with contiguous measures and valid rolls',
    (fileName) => {
      const bytes = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, fileName)));
      const decoded = decodeDonscoreText(bytes);
      const doc = parseDonscoreText(decoded.normalizedText);
      const chart = resolveDonscoreTiming(doc);

      expect(chart.diagnostics).toEqual([]);
      expect(chart.measures.length).toBeGreaterThan(10);
      expect(chart.notes.length).toBeGreaterThan(10);

      // Verify measures are strictly contiguous starting at 0
      expect(equalsRational(chart.measures[0]!.startPosition, ZERO)).toBe(true);
      for (let i = 0; i < chart.measures.length; i++) {
        const m = chart.measures[i]!;
        expect(compareRational(m.endPosition, m.startPosition)).toBe(1);
        if (i > 0) {
          expect(equalsRational(m.startPosition, chart.measures[i - 1]!.endPosition)).toBe(true);
        }
      }

      // Verify all rolls/balloons have valid endPosition > position
      for (const note of chart.notes) {
        if (
          note.type === 'roll' ||
          note.type === 'bigRoll' ||
          note.type === 'balloon' ||
          note.type === 'specialRoll'
        ) {
          expect(note.endPosition).toBeDefined();
          expect(compareRational(note.endPosition!, note.position)).toBe(1);
        }
      }
    },
  );
});
