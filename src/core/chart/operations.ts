import {
  ZERO,
  addRational,
  compareRational,
  rational,
  rationalToNumber,
  subRational,
  type Rational,
} from '../timing/rational';
import type {
  ChartCommand,
  ChartCommandPayload,
  ChartMeasure,
  ChartMetadata,
  ChartNote,
  ChartNoteType,
  ChartProject,
  NoteSourceInfo,
} from './types';

export const SNAP_DIVISIONS = [4, 8, 12, 16, 24, 32, 48, 64, 96] as const;
export type SnapDivision = (typeof SNAP_DIVISIONS)[number];

let opIdCounter = 0;
function generateId(prefix: string): string {
  opIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${opIdCounter}`;
}

export function isRollNoteType(type: ChartNoteType): boolean {
  return type === 'roll' || type === 'bigRoll' || type === 'balloon' || type === 'specialRoll';
}

/**
 * Snaps a whole-note time position to the nearest grid point for the given note division.
 * Example: division=16 snaps to multiples of 1/16 whole note.
 * Note: Changing snap settings never mutates existing notes (Specification 7.2).
 */
export function snapPositionToGrid(position: Rational, division: SnapDivision): Rational {
  const num = rationalToNumber(position);
  const snappedTicks = Math.max(0, Math.round(num * division));
  return rational(snappedTicks, division);
}

export function snapFloatToGrid(wholeNoteValue: number, division: SnapDivision): Rational {
  const snappedTicks = Math.max(0, Math.round(wholeNoteValue * division));
  return rational(snappedTicks, division);
}

export interface AddNoteInput {
  position: Rational;
  type: ChartNoteType;
  endPosition?: Rational;
  hitCount?: number;
  source?: NoteSourceInfo;
}

export function addNoteToProject(
  project: ChartProject,
  input: AddNoteInput,
): { project: ChartProject; createdNote: ChartNote } {
  const pos = compareRational(input.position, ZERO) < 0 ? ZERO : input.position;
  let endPosition = input.endPosition;

  if (isRollNoteType(input.type) && endPosition === undefined) {
    // Default roll length: 1 quarter note (1/4)
    endPosition = addRational(pos, rational(1, 4));
  }

  const createdNote: ChartNote = {
    id: generateId('note'),
    position: pos,
    type: input.type,
    ...(endPosition !== undefined ? { endPosition } : {}),
    ...(input.hitCount !== undefined
      ? { hitCount: input.hitCount }
      : input.type === 'balloon' || input.type === 'specialRoll'
        ? { hitCount: 5 }
        : {}),
    source: input.source ?? { kind: 'manual' },
  };

  const notes = [...project.notes, createdNote].sort((a, b) =>
    compareRational(a.position, b.position),
  );

  return {
    project: { ...project, notes },
    createdNote,
  };
}

export function deleteNotesFromProject(
  project: ChartProject,
  noteIds: ReadonlySet<string>,
): ChartProject {
  if (noteIds.size === 0) return project;
  const notes = project.notes.filter((n) => !noteIds.has(n.id));
  return { ...project, notes };
}

export interface UpdateNotePatch {
  type?: ChartNoteType;
  position?: Rational;
  endPosition?: Rational;
  hitCount?: number;
  source?: NoteSourceInfo;
}

export function updateNoteInProject(
  project: ChartProject,
  noteId: string,
  patch: UpdateNotePatch,
): ChartProject {
  let changed = false;
  const notes = project.notes.map((note) => {
    if (note.id !== noteId) return note;
    changed = true;

    const nextType = patch.type ?? note.type;
    const nextPos =
      patch.position !== undefined
        ? compareRational(patch.position, ZERO) < 0
          ? ZERO
          : patch.position
        : note.position;

    let nextEnd = patch.endPosition !== undefined ? patch.endPosition : note.endPosition;
    if (isRollNoteType(nextType)) {
      if (nextEnd === undefined || compareRational(nextEnd, nextPos) <= 0) {
        nextEnd = addRational(nextPos, rational(1, 16));
      }
    } else {
      nextEnd = undefined;
    }

    const nextHitCount =
      nextType === 'balloon' || nextType === 'specialRoll'
        ? patch.hitCount ?? note.hitCount ?? 5
        : undefined;

    const updated: ChartNote = {
      ...note,
      type: nextType,
      position: nextPos,
      ...(patch.source !== undefined ? { source: patch.source } : {}),
    };

    if (nextEnd !== undefined) {
      updated.endPosition = nextEnd;
    } else {
      delete updated.endPosition;
    }

    if (nextHitCount !== undefined) {
      updated.hitCount = nextHitCount;
    } else {
      delete updated.hitCount;
    }

    return updated;
  });

  if (!changed) return project;

  notes.sort((a, b) => compareRational(a.position, b.position));
  return { ...project, notes };
}

export function moveNotesInProject(
  project: ChartProject,
  noteIds: ReadonlySet<string>,
  delta: Rational,
): ChartProject {
  if (noteIds.size === 0 || delta.numerator === 0) return project;

  // Clamp delta so no selected note moves below ZERO
  let effectiveDelta = delta;
  for (const note of project.notes) {
    if (!noteIds.has(note.id)) continue;
    const candidate = addRational(note.position, effectiveDelta);
    if (compareRational(candidate, ZERO) < 0) {
      effectiveDelta = subRational(ZERO, note.position);
    }
  }

  if (effectiveDelta.numerator === 0) return project;

  const notes = project.notes.map((note) => {
    if (!noteIds.has(note.id)) return note;
    const nextPos = addRational(note.position, effectiveDelta);
    const nextEnd =
      note.endPosition !== undefined
        ? addRational(note.endPosition, effectiveDelta)
        : undefined;
    return {
      ...note,
      position: nextPos,
      ...(nextEnd !== undefined ? { endPosition: nextEnd } : {}),
    };
  });

  notes.sort((a, b) => compareRational(a.position, b.position));
  return { ...project, notes };
}

export function snapNotesToGridInProject(
  project: ChartProject,
  noteIds: ReadonlySet<string>,
  division: SnapDivision,
): ChartProject {
  if (noteIds.size === 0) return project;

  let changed = false;
  const notes = project.notes.map((note) => {
    if (!noteIds.has(note.id)) return note;
    const nextPos = snapPositionToGrid(note.position, division);
    let nextEnd = note.endPosition;
    if (nextEnd !== undefined) {
      const snappedEnd = snapPositionToGrid(nextEnd, division);
      nextEnd =
        compareRational(snappedEnd, nextPos) <= 0
          ? addRational(nextPos, rational(1, division))
          : snappedEnd;
    }

    if (
      compareRational(nextPos, note.position) !== 0 ||
      (nextEnd !== undefined &&
        note.endPosition !== undefined &&
        compareRational(nextEnd, note.endPosition) !== 0)
    ) {
      changed = true;
      return {
        ...note,
        position: nextPos,
        ...(nextEnd !== undefined ? { endPosition: nextEnd } : {}),
      };
    }
    return note;
  });

  if (!changed) return project;
  notes.sort((a, b) => compareRational(a.position, b.position));
  return { ...project, notes };
}

export function pasteNotesIntoProject(
  project: ChartProject,
  clipboardNotes: readonly ChartNote[],
  targetPosition: Rational,
): { project: ChartProject; pastedIds: string[] } {
  if (clipboardNotes.length === 0) {
    return { project, pastedIds: [] };
  }

  const sortedClipboard = [...clipboardNotes].sort((a, b) =>
    compareRational(a.position, b.position),
  );
  const anchorPos = sortedClipboard[0]!.position;
  const safeTarget = compareRational(targetPosition, ZERO) < 0 ? ZERO : targetPosition;
  const shift = subRational(safeTarget, anchorPos);

  const pastedNotes: ChartNote[] = [];
  const pastedIds: string[] = [];

  for (const note of sortedClipboard) {
    const newId = generateId('note');
    const newPos = addRational(note.position, shift);
    const newEnd =
      note.endPosition !== undefined ? addRational(note.endPosition, shift) : undefined;
    pastedNotes.push({
      ...note,
      id: newId,
      position: newPos,
      ...(newEnd !== undefined ? { endPosition: newEnd } : {}),
      source: { kind: 'manual' },
    });
    pastedIds.push(newId);
  }

  const notes = [...project.notes, ...pastedNotes].sort((a, b) =>
    compareRational(a.position, b.position),
  );

  return {
    project: { ...project, notes },
    pastedIds,
  };
}

export function addCommandToProject(
  project: ChartProject,
  position: Rational,
  payload: ChartCommandPayload,
): { project: ChartProject; createdCommand: ChartCommand } {
  const safePos = compareRational(position, ZERO) < 0 ? ZERO : position;
  const createdCommand: ChartCommand = {
    id: generateId('cmd'),
    position: safePos,
    payload,
  };

  const commands = [...project.commands, createdCommand].sort((a, b) =>
    compareRational(a.position, b.position),
  );

  return {
    project: { ...project, commands },
    createdCommand,
  };
}

export function updateCommandInProject(
  project: ChartProject,
  commandId: string,
  patch: { position?: Rational; payload?: ChartCommandPayload },
): ChartProject {
  let changed = false;
  const commands = project.commands.map((cmd) => {
    if (cmd.id !== commandId) return cmd;
    changed = true;
    return {
      ...cmd,
      ...(patch.position !== undefined
        ? { position: compareRational(patch.position, ZERO) < 0 ? ZERO : patch.position }
        : {}),
      ...(patch.payload !== undefined ? { payload: patch.payload } : {}),
    };
  });

  if (!changed) return project;
  commands.sort((a, b) => compareRational(a.position, b.position));
  return { ...project, commands };
}

export function deleteCommandFromProject(
  project: ChartProject,
  commandId: string,
): ChartProject {
  const commands = project.commands.filter((c) => c.id !== commandId);
  if (commands.length === project.commands.length) return project;
  return { ...project, commands };
}

/**
 * Updates a measure's time signature and recalculates contiguous start/end positions
 * for all subsequent measures.
 */
export function updateMeasureMeterInProject(
  project: ChartProject,
  measureIndex: number,
  numerator: number,
  denominator: number,
): ChartProject {
  if (
    measureIndex < 0 ||
    measureIndex >= project.measures.length ||
    !Number.isInteger(numerator) ||
    numerator <= 0 ||
    !Number.isInteger(denominator) ||
    denominator <= 0
  ) {
    return project;
  }

  const nextMeasures: ChartMeasure[] = [];
  let cursor: Rational = ZERO;

  for (let i = 0; i < project.measures.length; i++) {
    const m = project.measures[i]!;
    const num = i === measureIndex ? numerator : m.numerator;
    const den = i === measureIndex ? denominator : m.denominator;
    const dur = rational(num, den);
    const endPos = addRational(cursor, dur);
    nextMeasures.push({
      ...m,
      index: i,
      numerator: num,
      denominator: den,
      startPosition: cursor,
      endPosition: endPos,
    });
    cursor = endPos;
  }

  return { ...project, measures: nextMeasures };
}

export function appendMeasureToProject(project: ChartProject): ChartProject {
  const last = project.measures[project.measures.length - 1];
  const numerator = last?.numerator ?? 4;
  const denominator = last?.denominator ?? 4;
  const startPosition = last?.endPosition ?? ZERO;
  const endPosition = addRational(startPosition, rational(numerator, denominator));

  const nextMeasure: ChartMeasure = {
    index: project.measures.length,
    numerator,
    denominator,
    startPosition,
    endPosition,
    displayRow: last?.displayRow ?? 0,
    barlineVisible: last?.barlineVisible ?? true,
  };

  return {
    ...project,
    measures: [...project.measures, nextMeasure],
  };
}

export function updateMetadataInProject(
  project: ChartProject,
  patch: Partial<Omit<ChartMetadata, 'unknown'>>,
): ChartProject {
  return {
    ...project,
    metadata: {
      ...project.metadata,
      ...patch,
    },
  };
}

export function createEmptyChartProject(measureCount = 8): ChartProject {
  const measures: ChartMeasure[] = [];
  let cursor: Rational = ZERO;
  for (let i = 0; i < measureCount; i++) {
    const endPos = addRational(cursor, rational(1, 1));
    measures.push({
      index: i,
      numerator: 4,
      denominator: 4,
      startPosition: cursor,
      endPosition: endPos,
      displayRow: 0,
      barlineVisible: true,
    });
    cursor = endPos;
  }

  return {
    version: 1,
    metadata: {
      title: '',
      bpm: 120,
      difficulty: 'おに',
      level: '8',
      unknown: {},
    },
    notes: [],
    commands: [
      {
        id: generateId('cmd'),
        position: ZERO,
        payload: { type: 'bpm', value: 120 },
      },
    ],
    measures,
    diagnostics: [],
  };
}
