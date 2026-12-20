import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOTE_LANE_Y, hitTestCanvas, timeToX } from '../../components/canvasGeometry';
import { deserializeChartProject, serializeChartProject } from '../chart/projectFile';
import { parseDonscoreText } from '../parser/parser';
import { extractDonscoreChunk } from '../png/extractDonscoreChunk';
import { equalsRational, rational } from '../timing/rational';
import { resolveDonscoreTiming } from '../timing/resolveTiming';
import { encodeShiftJis } from '../tja/encodeAnsi';
import { exportChartToTja } from '../tja/exportTja';
import { importTjaToChart } from '../tja/importTja';
import { useChartStore } from '../../store/chartStore';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

describe('M8 Integration & Stress Verification', () => {
  it.each(['csmmon_x_resized.png', 'hatara_m.png', 'mmacut_x.png'])(
    'runs full E2E pipeline (PNG -> dsCr -> Edit -> Save/Load -> TJA ANSI -> Reload) for %s',
    async (pngFile) => {
      const pngBytes = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, pngFile)));
      const extracted = extractDonscoreChunk(pngBytes);
      expect(extracted.ok).toBe(true);
      if (!extracted.ok) return;

      const store = useChartStore.getState();
      const loaded = store.loadFromDonscoreText(extracted.text, {
        sourceFormat: 'donscore-image',
        originalImage: new Blob([pngBytes], { type: 'image/png' }),
      });

      const originalNoteCount = loaded.notes.length;

      // Perform edit -> undo -> verify exact restoration
      const added = useChartStore.getState().addNote({ position: rational(0, 1), type: 'bigDon' });
      expect(added).not.toBeNull();
      expect(useChartStore.getState().project!.notes.length).toBe(originalNoteCount + 1);
      useChartStore.getState().undo();
      expect(useChartStore.getState().project!.notes.length).toBe(originalNoteCount);

      // Save & reload project file
      const savedJson = await serializeChartProject(useChartStore.getState().project!);
      const restored = deserializeChartProject(savedJson);
      expect(restored.ok).toBe(true);
      if (!restored.ok) return;

      // Export TJA (Shift_JIS) & reload
      const exported = exportChartToTja(restored.project);
      expect(exported.errors).toEqual([]);
      const ansi = encodeShiftJis(exported.text);
      expect(ansi.unmappableChars).toEqual([]);

      const redecoded = new TextDecoder('shift-jis', { fatal: true }).decode(ansi.bytes);
      const reloadedTja = importTjaToChart(redecoded);
      expect(reloadedTja.diagnostics).toEqual([]);
      expect(reloadedTja.notes.length).toBe(originalNoteCount);
    },
  );

  it('handles high-density charts (3,200 notes / 200 measures) rapidly and accurately', () => {
    const lines = ['#title ストレステスト3200', '#bpm 240', '#difficulty おに', '#level 10', '#beatchar 4'];
    // 200 measures × 16 notes per measure = 3,200 notes
    for (let m = 0; m < 200; m++) {
      lines.push('oxoxOXOXoxoxOXOX');
    }
    const text = lines.join('\n');

    const t0 = performance.now();
    const doc = parseDonscoreText(text);
    const chart = resolveDonscoreTiming(doc);
    const exported = exportChartToTja(chart);
    const ansi = encodeShiftJis(exported.text);
    const reloaded = importTjaToChart(new TextDecoder('shift-jis').decode(ansi.bytes));
    const elapsedMs = performance.now() - t0;

    expect(doc.diagnostics).toEqual([]);
    expect(chart.notes).toHaveLength(3200);
    expect(chart.measures).toHaveLength(200);
    expect(exported.errors).toEqual([]);
    expect(reloaded.notes).toHaveLength(3200);
    expect(equalsRational(reloaded.notes[3199]!.position, rational(3199, 16))).toBe(true);

    // Hit test at the far end of the 200-measure chart
    const lastNote = reloaded.notes[3199]!;
    const targetX = timeToX(lastNote.position, 1, 60000);
    const hit = hitTestCanvas(targetX, NOTE_LANE_Y, reloaded, 1, 60000);
    expect(hit?.kind).toBe('note-body');

    // Entire 3,200-note pipeline should complete well under 1.5 seconds
    expect(elapsedMs).toBeLessThan(1500);
  });
});
