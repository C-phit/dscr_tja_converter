import { beforeEach, describe, expect, it } from 'vitest';
import { SNAP_DIVISIONS, snapPositionToGrid } from '../core/chart/operations';
import { equalsRational, rational } from '../core/timing/rational';
import { useChartStore } from './chartStore';

describe('useChartStore & editing operations (M4)', () => {
  beforeEach(() => {
    useChartStore.getState().createNewProject(4);
  });

  it('adds, updates, moves, and deletes notes with full Undo / Redo', () => {
    const store = useChartStore.getState();
    const n1 = store.addNote({ position: rational(0, 1), type: 'don' });
    const n2 = store.addNote({ position: rational(1, 4), type: 'ka' });
    expect(n1).not.toBeNull();
    expect(n2).not.toBeNull();
    expect(useChartStore.getState().project?.notes).toHaveLength(2);
    expect(useChartStore.getState().isDirty).toBe(true);

    // Change note type to balloon -> automatically gets endPosition and hitCount
    useChartStore.getState().updateNote(n1!.id, { type: 'balloon', hitCount: 12 });
    const updatedN1 = useChartStore.getState().project?.notes.find((n) => n.id === n1!.id);
    expect(updatedN1?.type).toBe('balloon');
    expect(updatedN1?.hitCount).toBe(12);
    expect(updatedN1?.endPosition).toBeDefined();

    // Update roll length
    useChartStore.getState().updateNote(n1!.id, { endPosition: rational(1, 2) });
    expect(
      equalsRational(
        useChartStore.getState().project!.notes.find((n) => n.id === n1!.id)!.endPosition!,
        rational(1, 2),
      ),
    ).toBe(true);

    // Move selected notes by +1/4
    useChartStore.getState().selectNotes([n1!.id, n2!.id]);
    useChartStore.getState().moveSelectedNotes(rational(1, 4));
    expect(useChartStore.getState().project?.notes.map((n) => n.position)).toEqual([
      rational(1, 4),
      rational(1, 2),
    ]);

    // Delete selected notes
    useChartStore.getState().deleteSelectedNotes();
    expect(useChartStore.getState().project?.notes).toHaveLength(0);

    // Undo deletion -> 2 notes restored
    useChartStore.getState().undo();
    expect(useChartStore.getState().project?.notes).toHaveLength(2);

    // Undo move -> back to 0 and 1/4
    useChartStore.getState().undo();
    expect(useChartStore.getState().project?.notes.map((n) => n.position)).toEqual([
      rational(0, 1),
      rational(1, 4),
    ]);

    // Redo move -> back to 1/4 and 1/2
    useChartStore.getState().redo();
    expect(useChartStore.getState().project?.notes.map((n) => n.position)).toEqual([
      rational(1, 4),
      rational(1, 2),
    ]);
  });

  it('supports range selection, copy, and paste preserving relative offsets', () => {
    const s = useChartStore.getState();
    s.addNote({ position: rational(0, 1), type: 'don' });
    s.addNote({ position: rational(1, 8), type: 'ka' });
    s.addNote({ position: rational(1, 1), type: 'bigDon' });

    useChartStore.getState().selectNotesInRange(rational(0, 1), rational(1, 4));
    expect(useChartStore.getState().selectedNoteIds).toHaveLength(2);

    useChartStore.getState().copySelectedNotes();
    const pastedIds = useChartStore.getState().pasteNotesAt(rational(2, 1));
    expect(pastedIds).toHaveLength(2);

    const positions = useChartStore.getState().project!.notes.map((n) => n.position);
    expect(positions).toEqual([
      rational(0, 1),
      rational(1, 8),
      rational(1, 1),
      rational(2, 1),
      rational(17, 8),
    ]);
  });

  it('never alters existing note positions when snap division changes', () => {
    const s = useChartStore.getState();
    // Place a triplet note at 1/12
    s.addNote({ position: rational(1, 12), type: 'don' });

    // Change snap across all supported divisions including 4, 16, 64, 96
    for (const div of SNAP_DIVISIONS) {
      useChartStore.getState().setSnapDivision(div);
    }

    const note = useChartStore.getState().project!.notes[0]!;
    expect(equalsRational(note.position, rational(1, 12))).toBe(true);

    // Snap helper works accurately for new placements
    expect(snapPositionToGrid(rational(5, 48), 16)).toEqual(rational(1, 8));
    expect(snapPositionToGrid(rational(1, 12), 12)).toEqual(rational(1, 12));
    expect(snapPositionToGrid(rational(1, 96), 96)).toEqual(rational(1, 96));

    // Explicit snapSelectedNotesToGrid snaps off-grid notes onto active grid and supports Undo
    useChartStore.getState().setSnapDivision(16);
    useChartStore.getState().selectNotes([note.id]);
    useChartStore.getState().snapSelectedNotesToGrid();
    expect(equalsRational(useChartStore.getState().project!.notes[0]!.position, rational(1, 16))).toBe(
      true,
    );
    useChartStore.getState().undo();
    expect(equalsRational(useChartStore.getState().project!.notes[0]!.position, rational(1, 12))).toBe(
      true,
    );
  });

  it('edits commands, measure meters, and metadata with Undo/Redo', () => {
    const s = useChartStore.getState();
    s.addCommand(rational(1, 2), { type: 'bpm', value: 200 });
    s.addCommand(rational(1, 2), { type: 'hs', value: 1.5 });
    expect(useChartStore.getState().project?.commands).toHaveLength(3);

    // Change measure 1 to 7/8 -> recalculates measure 1, 2, 3 positions contiguously
    useChartStore.getState().updateMeasureMeter(1, 7, 8);
    const measures = useChartStore.getState().project!.measures;
    expect(measures[1]).toMatchObject({
      numerator: 7,
      denominator: 8,
      startPosition: rational(1, 1),
      endPosition: rational(15, 8),
    });
    expect(measures[2]).toMatchObject({
      startPosition: rational(15, 8),
      endPosition: rational(23, 8),
    });

    useChartStore.getState().updateMetadata({ title: '新しい曲', level: '10' });
    expect(useChartStore.getState().project?.metadata.title).toBe('新しい曲');

    // Undo metadata & meter change
    useChartStore.getState().undo();
    expect(useChartStore.getState().project?.metadata.title).toBe('');
    useChartStore.getState().undo();
    expect(useChartStore.getState().project!.measures[1]!.numerator).toBe(4);
    expect(useChartStore.getState().project!.measures[1]!.denominator).toBe(4);
  });

  it('loads donscore text and TJA text directly into store', () => {
    useChartStore.getState().loadFromDonscoreText('#title テスト\n#bpm 180\no   x   ');
    expect(useChartStore.getState().project?.metadata.title).toBe('テスト');
    expect(useChartStore.getState().project?.notes).toHaveLength(2);
    expect(useChartStore.getState().isDirty).toBe(false);

    useChartStore.getState().loadFromTjaText('TITLE:TJA曲\nBPM:150\n#START\n1234,\n#END');
    expect(useChartStore.getState().project?.metadata.title).toBe('TJA曲');
    expect(useChartStore.getState().project?.notes).toHaveLength(4);
  });
});
