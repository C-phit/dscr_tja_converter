import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeDonscoreText } from '../encoding/decodeText';
import { parseDonscoreText } from './parser';
import type { NoteToken, RollEndToken, RollStartToken, TripletToken } from './types';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

describe('parseDonscoreText (M1)', () => {
  it('parses metadata fields and preserves unknown metadata as warning', () => {
    const input = [
      '#title テスト曲 名',
      '#difficulty おに',
      '#level 10',
      '#genre ナムコオリジナル',
      '#bpm 180',
      '#hs 1.5',
      '#meter 8 7',
      '#beatchar 12',
      '#tab 4',
      '#custommeta foo bar',
    ].join('\n');

    const doc = parseDonscoreText(input);
    expect(doc.metadata.title).toBe('テスト曲 名');
    expect(doc.metadata.difficulty).toBe('おに');
    expect(doc.metadata.level).toBe('10');
    expect(doc.metadata.genre).toBe('ナムコオリジナル');
    expect(doc.metadata.initialBpm).toBe(180);
    expect(doc.metadata.initialHs).toBe(1.5);
    expect(doc.metadata.initialMeter).toEqual({ denominator: 8, numerator: 7 });
    expect(doc.metadata.initialBeatchar).toBe(12);
    expect(doc.metadata.tab).toBe('4');
    expect(doc.metadata.unknown).toHaveLength(1);
    expect(doc.metadata.unknown[0]).toMatchObject({
      name: '#custommeta',
      rawArgs: 'foo bar',
      line: 10,
    });
    expect(doc.diagnostics).toHaveLength(1);
    expect(doc.diagnostics[0]).toMatchObject({
      severity: 'warning',
      code: 'UNKNOWN_COMMAND',
      line: 10,
    });
  });

  it('recognizes all normal notes including c/C aliases and bomb B', () => {
    const doc = parseDonscoreText('ocxOCXB');
    expect(doc.diagnostics).toHaveLength(0);
    const score = doc.entries[0];
    expect(score?.kind).toBe('score-line');
    if (score?.kind !== 'score-line') return;

    const notes = score.tokens as NoteToken[];
    expect(notes.map((n) => [n.symbol, n.noteType, n.offset, n.column])).toEqual([
      ['o', 'don', 0, 1],
      ['c', 'don', 1, 2],
      ['x', 'ka', 2, 3],
      ['O', 'bigDon', 3, 4],
      ['C', 'bigDon', 4, 5],
      ['X', 'bigKa', 5, 6],
      ['B', 'bomb', 6, 7],
    ]);
  });

  it('distinguishes empty lines, blank full-measure rest (" "), spaces, and #newline', () => {
    const input = ['o  x', '', ' ', '#newline', '  o'].join('\n');
    const doc = parseDonscoreText(input);
    expect(doc.diagnostics).toHaveLength(0);

    expect(doc.entries.map((e) => e.kind)).toEqual([
      'score-line',
      'empty-line',
      'score-line',
      'command',
      'score-line',
    ]);

    const first = doc.entries[0];
    if (first?.kind === 'score-line') {
      expect(first.isBlankMeasure).toBe(false);
      expect(first.tokens.map((t) => t.kind)).toEqual(['note', 'rest', 'rest', 'note']);
    }

    const blankMeasure = doc.entries[2];
    if (blankMeasure?.kind === 'score-line') {
      expect(blankMeasure.isBlankMeasure).toBe(true);
      expect(blankMeasure.tokens).toHaveLength(1);
      expect(blankMeasure.tokens[0]?.kind).toBe('rest');
    }

    const nl = doc.entries[3];
    if (nl?.kind === 'command') {
      expect(nl.command.commandType).toBe('newline');
    }

    const indented = doc.entries[4];
    if (indented?.kind === 'score-line') {
      expect(indented.tokens.map((t) => t.kind)).toEqual(['rest', 'rest', 'note']);
    }
  });

  it('parses yellow roll, big roll, balloon, and k/p/b/d special rolls', () => {
    const input = '<===> (===) [@5===] [k10==] [p3=] [b8==] [d12===]';
    const doc = parseDonscoreText(input);
    expect(doc.diagnostics).toHaveLength(0);

    const score = doc.entries[0];
    expect(score?.kind).toBe('score-line');
    if (score?.kind !== 'score-line') return;

    const starts = score.tokens.filter((t): t is RollStartToken => t.kind === 'roll-start');
    const ends = score.tokens.filter((t): t is RollEndToken => t.kind === 'roll-end');

    expect(starts).toHaveLength(7);
    expect(ends).toHaveLength(7);

    expect(
      starts.map((s) => ({
        rollType: s.rollType,
        hitCount: s.hitCount,
        specialKind: s.specialKind,
        charLength: s.charLength,
        rollId: s.rollId,
      })),
    ).toEqual([
      { rollType: 'roll', hitCount: undefined, specialKind: undefined, charLength: 1, rollId: 'roll-1' },
      { rollType: 'bigRoll', hitCount: undefined, specialKind: undefined, charLength: 1, rollId: 'roll-2' },
      { rollType: 'balloon', hitCount: 5, specialKind: undefined, charLength: 3, rollId: 'roll-3' },
      { rollType: 'specialRoll', hitCount: 10, specialKind: 'k', charLength: 4, rollId: 'roll-4' },
      { rollType: 'specialRoll', hitCount: 3, specialKind: 'p', charLength: 3, rollId: 'roll-5' },
      { rollType: 'specialRoll', hitCount: 8, specialKind: 'b', charLength: 3, rollId: 'roll-6' },
      { rollType: 'specialRoll', hitCount: 12, specialKind: 'd', charLength: 4, rollId: 'roll-7' },
    ]);

    expect(ends.map((e) => e.rollId)).toEqual(starts.map((s) => s.rollId));
  });

  it('links rolls spanning multiple lines and intervening commands', () => {
    const input = ['o   <====', '#beatchar 24', '====>   [@14====', '====]'].join('\n');
    const doc = parseDonscoreText(input);
    expect(doc.diagnostics).toHaveLength(0);

    const scoreLines = doc.entries.filter((e) => e.kind === 'score-line');
    expect(scoreLines).toHaveLength(3);

    const start1 = scoreLines[0]!.tokens.find((t) => t.kind === 'roll-start');
    const end1 = scoreLines[1]!.tokens.find((t) => t.kind === 'roll-end');
    const start2 = scoreLines[1]!.tokens.find((t) => t.kind === 'roll-start');
    const end2 = scoreLines[2]!.tokens.find((t) => t.kind === 'roll-end');

    expect(start1?.rollId).toBe('roll-1');
    expect(end1?.rollId).toBe('roll-1');
    expect(start2?.rollId).toBe('roll-2');
    expect(end2?.rollId).toBe('roll-2');
  });

  it('parses sub-measure BPM, HS (with branch), GOGO, barline, and branch commands', () => {
    const input = [
      '#bpm 200 1 3',
      '#hs 2 2 5',
      '#hs 1.5 m 4 3',
      '#hs 0.5 e',
      '#begingogo',
      '#begingogo 12 12',
      '#endgogo 4 1',
      '#endgogo',
      '#barlineoff',
      '#barlineon',
      '#branch r 10 20',
      ';this is a comment',
    ].join('\n');

    const doc = parseDonscoreText(input);
    expect(doc.diagnostics).toHaveLength(0);

    const commands = doc.entries
      .filter((e) => e.kind === 'command')
      .map((e) => e.command);

    expect(commands).toEqual([
      { commandType: 'bpm', value: 200, timing: { division: 1, count: 3 } },
      { commandType: 'hs', value: 2, timing: { division: 2, count: 5 } },
      { commandType: 'hs', value: 1.5, branch: 'm', timing: { division: 4, count: 3 } },
      { commandType: 'hs', value: 0.5, branch: 'e' },
      { commandType: 'begingogo' },
      { commandType: 'begingogo', timing: { division: 12, count: 12 } },
      { commandType: 'endgogo', timing: { division: 4, count: 1 } },
      { commandType: 'endgogo' },
      { commandType: 'barlineoff' },
      { commandType: 'barlineon' },
      { commandType: 'branch', spec: 'r 10 20' },
    ]);

    const comment = doc.entries.find((e) => e.kind === 'comment');
    expect(comment).toMatchObject({ kind: 'comment', text: 'this is a comment', line: 12 });
  });

  it('parses triplet syntax 3___ and reports invalid triplets', () => {
    const doc = parseDonscoreText('3o x3OXc');
    expect(doc.diagnostics).toHaveLength(0);
    const score = doc.entries[0];
    if (score?.kind !== 'score-line') return;

    const triplets = score.tokens as TripletToken[];
    expect(triplets).toHaveLength(2);
    expect(triplets[0]?.raw).toBe('3o x');
    expect(triplets[0]?.slots).toEqual([
      { raw: 'o', kind: 'note', noteType: 'don', symbol: 'o' },
      { raw: ' ', kind: 'rest' },
      { raw: 'x', kind: 'note', noteType: 'ka', symbol: 'x' },
    ]);
    expect(triplets[1]?.raw).toBe('3OXc');

    const invalidDoc = parseDonscoreText('3ox');
    expect(invalidDoc.diagnostics.some((d) => d.code === 'INVALID_TRIPLET')).toBe(true);
  });

  it('reports syntax errors with line and column numbers', () => {
    const input = [
      '#meter 4',
      '#meter 0 4',
      '#beatchar -2',
      '#bpm abc',
      '#bpm 120 2',
      '#begingogo 4',
      '<===)',
      '<===',
      'o ? x',
    ].join('\n');

    const doc = parseDonscoreText(input);
    const codes = doc.diagnostics.map((d) => `${d.line}:${d.code}`);
    expect(codes).toContain('1:INVALID_METER');
    expect(codes).toContain('2:INVALID_METER');
    expect(codes).toContain('3:INVALID_BEATCHAR');
    expect(codes).toContain('4:INVALID_NUMBER');
    expect(codes).toContain('5:INVALID_COMMAND_ARGS');
    expect(codes).toContain('6:INVALID_COMMAND_ARGS');
    expect(codes).toContain('7:MISMATCHED_ROLL_END');
    expect(codes).toContain('8:UNCLOSED_ROLL');
    expect(codes).toContain('9:UNKNOWN_SYMBOL');
  });

  it.each(['csmmon_x_resized.txt', 'hatara_m.txt', 'mmacut_x.txt'])(
    'parses real sample chart %s with zero errors or warnings',
    (fileName) => {
      const bytes = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, fileName)));
      const decoded = decodeDonscoreText(bytes);
      const doc = parseDonscoreText(decoded.normalizedText);

      expect(doc.diagnostics).toEqual([]);
      expect(doc.metadata.title).toBeTruthy();
      expect(doc.entries.some((e) => e.kind === 'score-line')).toBe(true);
    },
  );
});
