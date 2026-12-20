import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChartCommand, ChartProject } from '../chart/types';
import { decodeDonscoreText } from '../encoding/decodeText';
import { parseDonscoreText } from '../parser/parser';
import { equalsRational, rational } from '../timing/rational';
import { resolveDonscoreTiming } from '../timing/resolveTiming';
import { encodeShiftJis } from './encodeAnsi';
import { exportChartToTja } from './exportTja';
import { importTjaToChart } from './importTja';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

function extractStateChanges<T>(
  commands: ChartCommand[],
  type: ChartCommand['payload']['type'],
  getValue: (cmd: ChartCommand) => T,
): Array<{ pos: string; value: T }> {
  return commands
    .filter((c) => c.payload.type === type)
    .map((c) => ({
      pos: `${c.position.numerator}/${c.position.denominator}`,
      value: getValue(c),
    }));
}

function assertRoundTripMatches(original: ChartProject, reloaded: ChartProject) {
  // 1. Notes (excluding bombs which TJA cannot represent)
  const expectedNotes = original.notes.filter((n) => n.type !== 'bomb');
  expect(reloaded.notes).toHaveLength(expectedNotes.length);

  for (let i = 0; i < expectedNotes.length; i++) {
    const a = expectedNotes[i]!;
    const b = reloaded.notes[i]!;
    expect(b.type).toBe(a.type);
    expect(equalsRational(b.position, a.position)).toBe(true);
    if (a.endPosition !== undefined) {
      expect(b.endPosition).toBeDefined();
      expect(equalsRational(b.endPosition!, a.endPosition)).toBe(true);
    }
    if (a.hitCount !== undefined) {
      expect(b.hitCount).toBe(a.hitCount);
    }
  }

  // 2. Measures (numerator / denominator / start / end)
  // Note: reloaded may have 1 extra trailing measure if a roll ended exactly at the final measure end
  expect(reloaded.measures.length).toBeGreaterThanOrEqual(original.measures.length);
  for (let i = 0; i < original.measures.length; i++) {
    const mA = original.measures[i]!;
    const mB = reloaded.measures[i]!;
    expect(mB.numerator).toBe(mA.numerator);
    expect(mB.denominator).toBe(mA.denominator);
    expect(equalsRational(mB.startPosition, mA.startPosition)).toBe(true);
    expect(equalsRational(mB.endPosition, mA.endPosition)).toBe(true);
  }

  // 3. BPM changes
  const bpmA = extractStateChanges(original.commands, 'bpm', (c) =>
    c.payload.type === 'bpm' ? c.payload.value : 0,
  );
  const bpmB = extractStateChanges(reloaded.commands, 'bpm', (c) =>
    c.payload.type === 'bpm' ? c.payload.value : 0,
  );
  expect(bpmB).toEqual(bpmA);

  // 4. Scroll (HS) changes (ignoring redundant initial HS=1 at 0/1)
  const hsA = extractStateChanges(original.commands, 'hs', (c) =>
    c.payload.type === 'hs' ? c.payload.value : 0,
  ).filter((x, idx) => !(idx === 0 && x.pos === '0/1' && x.value === 1));
  const hsB = extractStateChanges(reloaded.commands, 'hs', (c) =>
    c.payload.type === 'hs' ? c.payload.value : 0,
  );
  expect(hsB).toEqual(hsA);

  // 5. GOGO start/end positions
  const gogoStartA = extractStateChanges(original.commands, 'gogostart', () => true);
  const gogoStartB = extractStateChanges(reloaded.commands, 'gogostart', () => true);
  expect(gogoStartB).toEqual(gogoStartA);

  const gogoEndA = extractStateChanges(original.commands, 'gogoend', () => true);
  const gogoEndB = extractStateChanges(reloaded.commands, 'gogoend', () => true);
  expect(gogoEndB).toEqual(gogoEndA);
}

describe('TJA Exporter & Importer (M3)', () => {
  it('exports normal notes, big notes, rolls, balloons, headers, and commands accurately', () => {
    const donscore = [
      '#title テスト曲',
      '#difficulty おに',
      '#level 8',
      '#bpm 180',
      '#beatchar 4',
      '#begingogo',
      'o   x   O   X   ',
      '#meter 8 7',
      '#beatchar 2',
      '#bpm 200 1 1',
      '#hs 1.5 2 3',
      '<==>  [@5=]   ',
      '#endgogo',
      '#meter 4 4',
      '#beatchar 4',
      '(===)           ',
    ].join('\n');

    const chart = resolveDonscoreTiming(parseDonscoreText(donscore));
    const exported = exportChartToTja(chart);

    expect(exported.errors).toEqual([]);
    expect(exported.text).toContain('TITLE:テスト曲');
    expect(exported.text).toContain('BPM:180');
    expect(exported.text).toContain('COURSE:Oni');
    expect(exported.text).toContain('LEVEL:8');
    expect(exported.text).toContain('BALLOON:5');
    expect(exported.text).toContain('#START');
    expect(exported.text).toContain('#GOGOSTART');
    expect(exported.text).toContain('#MEASURE 7/8');
    expect(exported.text).toContain('#BPMCHANGE 200');
    expect(exported.text).toContain('#SCROLL 1.5');
    expect(exported.text).toContain('#GOGOEND');
    expect(exported.text).toContain('#END');

    const reloaded = importTjaToChart(exported.text);
    expect(reloaded.diagnostics).toEqual([]);
    assertRoundTripMatches(chart, reloaded);
  });

  it('warns on bombs, special rolls, branches, and unknown commands without silently dropping data', () => {
    const donscore = [
      '#title 警告テスト',
      '#bpm 120',
      '#beatchar 4',
      '#branch r 10 20',
      'o   B   [k12==] ',
    ].join('\n');

    const chart = resolveDonscoreTiming(parseDonscoreText(donscore));
    const exported = exportChartToTja(chart);

    expect(exported.warnings.some((w) => w.code === 'UNSUPPORTED_BOMB_NOTE')).toBe(true);
    expect(exported.warnings.some((w) => w.code === 'SPECIAL_ROLL_MAPPED')).toBe(true);
    expect(exported.warnings.some((w) => w.code === 'UNSUPPORTED_BRANCH')).toBe(true);
    expect(exported.text).toContain('// [preserved] #branch r 10 20');
    expect(exported.text).toContain('BALLOON:12');

    const reloaded = importTjaToChart(exported.text);
    expect(reloaded.notes.find((n) => n.type === 'specialRoll')?.hitCount).toBe(12);
  });

  it('encodes exported TJA to Shift_JIS (ANSI) and decodes back cleanly', () => {
    const donscore = ['#title はたラク2000', '#difficulty おに', '#bpm 160', 'o   x   '].join('\n');
    const chart = resolveDonscoreTiming(parseDonscoreText(donscore));
    const exported = exportChartToTja(chart);

    const ansi = encodeShiftJis(exported.text);
    expect(ansi.unmappableChars).toEqual([]);

    const decoded = decodeDonscoreText(ansi.bytes);
    expect(decoded.encoding).toBe('shift-jis');
    expect(decoded.text).toBe(exported.text);
  });

  it('round-trips triplets without floating-point precision loss', () => {
    const donscore = ['#title 三連符テスト', '#bpm 150', '#beatchar 4', '3oxO    3c X    '].join(
      '\n',
    );
    const chart = resolveDonscoreTiming(parseDonscoreText(donscore));
    const exported = exportChartToTja(chart);
    const reloaded = importTjaToChart(exported.text);

    assertRoundTripMatches(chart, reloaded);
    expect(reloaded.notes.map((n) => n.position)).toEqual([
      rational(0, 1),
      rational(1, 12),
      rational(2, 12),
      rational(6, 12),
      rational(8, 12),
    ]);
  });

  it.each(['csmmon_x_resized.txt', 'hatara_m.txt', 'mmacut_x.txt'])(
    'integration round-trip (TXT -> Chart -> TJA -> Shift_JIS -> Reload) matches for %s',
    (fileName) => {
      const rawBytes = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, fileName)));
      const decoded = decodeDonscoreText(rawBytes);
      const originalChart = resolveDonscoreTiming(parseDonscoreText(decoded.normalizedText));

      const exported = exportChartToTja(originalChart);
      expect(exported.errors).toEqual([]);

      // ANSI (Shift_JIS) encode & decode round-trip
      const ansi = encodeShiftJis(exported.text);
      expect(ansi.unmappableChars).toEqual([]);
      const redecodedTja = new TextDecoder('shift-jis', { fatal: true }).decode(ansi.bytes);

      const reloadedChart = importTjaToChart(redecodedTja);
      expect(reloadedChart.diagnostics).toEqual([]);

      assertRoundTripMatches(originalChart, reloadedChart);
    },
  );
});
