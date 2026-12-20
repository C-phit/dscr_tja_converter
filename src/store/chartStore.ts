import { create } from 'zustand';
import {
  addCommandToProject,
  addNoteToProject,
  appendMeasureToProject,
  createEmptyChartProject,
  deleteCommandFromProject,
  deleteNotesFromProject,
  moveNotesInProject,
  pasteNotesIntoProject,
  snapNotesToGridInProject,
  updateCommandInProject,
  updateMeasureMeterInProject,
  updateMetadataInProject,
  updateNoteInProject,
  type AddNoteInput,
  type SnapDivision,
  type UpdateNotePatch,
} from '../core/chart/operations';
import type {
  ChartCommandPayload,
  ChartMetadata,
  ChartNote,
  ChartProject,
  ChartSourceFormat,
} from '../core/chart/types';
import { parseDonscoreText } from '../core/parser/parser';
import { compareRational, type Rational } from '../core/timing/rational';
import { resolveDonscoreTiming } from '../core/timing/resolveTiming';
import { importTjaToChart } from '../core/tja/importTja';

const MAX_HISTORY_SIZE = 100;

export interface ChartEditorState {
  project: ChartProject | null;
  selectedNoteIds: string[];
  selectedCommandId: string | null;
  clipboard: ChartNote[];
  snapDivision: SnapDivision;
  zoom: number;
  scrollX: number;
  isDirty: boolean;
  past: ChartProject[];
  future: ChartProject[];

  // Loading & initialization
  createNewProject: (measureCount?: number) => void;
  loadProject: (project: ChartProject) => void;
  loadFromDonscoreText: (
    text: string,
    options?: { sourceFormat?: ChartSourceFormat; originalImage?: Blob },
  ) => ChartProject;
  loadFromTjaText: (tjaText: string) => ChartProject;

  // Note editing (recorded in Undo/Redo history)
  addNote: (input: AddNoteInput) => ChartNote | null;
  deleteNotes: (noteIds: string[]) => void;
  deleteSelectedNotes: () => void;
  updateNote: (noteId: string, patch: UpdateNotePatch) => void;
  moveSelectedNotes: (delta: Rational) => void;
  snapSelectedNotesToGrid: () => void;
  pasteNotesAt: (targetPosition: Rational) => string[];

  // Command / Measure / Metadata editing (recorded in Undo/Redo history)
  addCommand: (position: Rational, payload: ChartCommandPayload) => void;
  updateCommand: (
    commandId: string,
    patch: { position?: Rational; payload?: ChartCommandPayload },
  ) => void;
  deleteCommand: (commandId: string) => void;
  updateMeasureMeter: (measureIndex: number, numerator: number, denominator: number) => void;
  appendMeasure: () => void;
  updateMetadata: (patch: Partial<Omit<ChartMetadata, 'unknown'>>) => void;

  // Selection & clipboard (not recorded in history)
  selectNotes: (noteIds: string[]) => void;
  toggleNoteSelection: (noteId: string) => void;
  selectNotesInRange: (start: Rational, end: Rational) => void;
  clearSelection: () => void;
  selectCommand: (commandId: string | null) => void;
  copySelectedNotes: () => void;

  // View settings (never mutates existing notes)
  setSnapDivision: (division: SnapDivision) => void;
  setZoom: (zoom: number) => void;
  setScrollX: (scrollX: number) => void;

  // History & persistence state
  undo: () => void;
  redo: () => void;
  markSaved: () => void;
}

function pushHistory(past: ChartProject[], current: ChartProject): ChartProject[] {
  const next = [...past, current];
  if (next.length > MAX_HISTORY_SIZE) {
    return next.slice(next.length - MAX_HISTORY_SIZE);
  }
  return next;
}

export const useChartStore = create<ChartEditorState>((set, get) => ({
  project: null,
  selectedNoteIds: [],
  selectedCommandId: null,
  clipboard: [],
  snapDivision: 16,
  zoom: 1,
  scrollX: 0,
  isDirty: false,
  past: [],
  future: [],

  createNewProject: (measureCount = 8) => {
    const project = createEmptyChartProject(measureCount);
    set({
      project,
      selectedNoteIds: [],
      selectedCommandId: null,
      past: [],
      future: [],
      isDirty: false,
      scrollX: 0,
    });
  },

  loadProject: (project) => {
    set({
      project,
      selectedNoteIds: [],
      selectedCommandId: null,
      past: [],
      future: [],
      isDirty: false,
      scrollX: 0,
    });
  },

  loadFromDonscoreText: (text, options) => {
    const doc = parseDonscoreText(text);
    const project = resolveDonscoreTiming(doc, {
      sourceFormat: options?.sourceFormat ?? 'donscore-txt',
      originalImage: options?.originalImage,
    });
    set({
      project,
      selectedNoteIds: [],
      selectedCommandId: null,
      past: [],
      future: [],
      isDirty: false,
      scrollX: 0,
    });
    return project;
  },

  loadFromTjaText: (tjaText) => {
    const project = importTjaToChart(tjaText);
    set({
      project,
      selectedNoteIds: [],
      selectedCommandId: null,
      past: [],
      future: [],
      isDirty: false,
      scrollX: 0,
    });
    return project;
  },

  addNote: (input) => {
    const { project, past } = get();
    if (!project) return null;
    const { project: nextProject, createdNote } = addNoteToProject(project, input);
    set({
      project: nextProject,
      selectedNoteIds: [createdNote.id],
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
    return createdNote;
  },

  deleteNotes: (noteIds) => {
    const { project, past, selectedNoteIds } = get();
    if (!project || noteIds.length === 0) return;
    const idSet = new Set(noteIds);
    const nextProject = deleteNotesFromProject(project, idSet);
    if (nextProject.notes.length === project.notes.length) return;
    set({
      project: nextProject,
      selectedNoteIds: selectedNoteIds.filter((id) => !idSet.has(id)),
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  deleteSelectedNotes: () => {
    const { selectedNoteIds, deleteNotes } = get();
    deleteNotes(selectedNoteIds);
  },

  updateNote: (noteId, patch) => {
    const { project, past } = get();
    if (!project) return;
    const nextProject = updateNoteInProject(project, noteId, patch);
    if (nextProject === project) return;
    set({
      project: nextProject,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  moveSelectedNotes: (delta) => {
    const { project, past, selectedNoteIds } = get();
    if (!project || selectedNoteIds.length === 0) return;
    const nextProject = moveNotesInProject(project, new Set(selectedNoteIds), delta);
    if (nextProject === project) return;
    set({
      project: nextProject,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  snapSelectedNotesToGrid: () => {
    const { project, past, selectedNoteIds, snapDivision } = get();
    if (!project || selectedNoteIds.length === 0) return;
    const nextProject = snapNotesToGridInProject(
      project,
      new Set(selectedNoteIds),
      snapDivision,
    );
    if (nextProject === project) return;
    set({
      project: nextProject,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  pasteNotesAt: (targetPosition) => {
    const { project, past, clipboard } = get();
    if (!project || clipboard.length === 0) return [];
    const { project: nextProject, pastedIds } = pasteNotesIntoProject(
      project,
      clipboard,
      targetPosition,
    );
    set({
      project: nextProject,
      selectedNoteIds: pastedIds,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
    return pastedIds;
  },

  addCommand: (position, payload) => {
    const { project, past } = get();
    if (!project) return;
    const { project: nextProject, createdCommand } = addCommandToProject(
      project,
      position,
      payload,
    );
    set({
      project: nextProject,
      selectedCommandId: createdCommand.id,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  updateCommand: (commandId, patch) => {
    const { project, past } = get();
    if (!project) return;
    const nextProject = updateCommandInProject(project, commandId, patch);
    if (nextProject === project) return;
    set({
      project: nextProject,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  deleteCommand: (commandId) => {
    const { project, past, selectedCommandId } = get();
    if (!project) return;
    const nextProject = deleteCommandFromProject(project, commandId);
    if (nextProject === project) return;
    set({
      project: nextProject,
      selectedCommandId: selectedCommandId === commandId ? null : selectedCommandId,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  updateMeasureMeter: (measureIndex, numerator, denominator) => {
    const { project, past } = get();
    if (!project) return;
    const nextProject = updateMeasureMeterInProject(
      project,
      measureIndex,
      numerator,
      denominator,
    );
    if (nextProject === project) return;
    set({
      project: nextProject,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  appendMeasure: () => {
    const { project, past } = get();
    if (!project) return;
    const nextProject = appendMeasureToProject(project);
    set({
      project: nextProject,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  updateMetadata: (patch) => {
    const { project, past } = get();
    if (!project) return;
    const nextProject = updateMetadataInProject(project, patch);
    set({
      project: nextProject,
      past: pushHistory(past, project),
      future: [],
      isDirty: true,
    });
  },

  selectNotes: (noteIds) => set({ selectedNoteIds: [...new Set(noteIds)] }),

  toggleNoteSelection: (noteId) => {
    const { selectedNoteIds } = get();
    if (selectedNoteIds.includes(noteId)) {
      set({ selectedNoteIds: selectedNoteIds.filter((id) => id !== noteId) });
    } else {
      set({ selectedNoteIds: [...selectedNoteIds, noteId] });
    }
  },

  selectNotesInRange: (start, end) => {
    const { project } = get();
    if (!project) return;
    const low = compareRational(start, end) <= 0 ? start : end;
    const high = compareRational(start, end) <= 0 ? end : start;
    const ids = project.notes
      .filter(
        (n) =>
          compareRational(n.position, low) >= 0 && compareRational(n.position, high) <= 0,
      )
      .map((n) => n.id);
    set({ selectedNoteIds: ids });
  },

  clearSelection: () => set({ selectedNoteIds: [], selectedCommandId: null }),

  selectCommand: (commandId) => set({ selectedCommandId: commandId }),

  copySelectedNotes: () => {
    const { project, selectedNoteIds } = get();
    if (!project || selectedNoteIds.length === 0) return;
    const idSet = new Set(selectedNoteIds);
    const copied = project.notes
      .filter((n) => idSet.has(n.id))
      .map((n) => ({ ...n }));
    set({ clipboard: copied });
  },

  setSnapDivision: (division) => {
    // Specification 7.2: Changing snap setting must never mutate existing note positions.
    set({ snapDivision: division });
  },

  setZoom: (zoom) => {
    const clamped = Math.min(8, Math.max(0.25, zoom));
    set({ zoom: clamped });
  },

  setScrollX: (scrollX) => {
    set({ scrollX: Math.max(0, scrollX) });
  },

  undo: () => {
    const { project, past, future } = get();
    if (!project || past.length === 0) return;
    const previous = past[past.length - 1]!;
    set({
      project: previous,
      past: past.slice(0, -1),
      future: [project, ...future],
      selectedNoteIds: [],
      selectedCommandId: null,
      isDirty: true,
    });
  },

  redo: () => {
    const { project, past, future } = get();
    if (!project || future.length === 0) return;
    const next = future[0]!;
    set({
      project: next,
      past: [...past, project],
      future: future.slice(1),
      selectedNoteIds: [],
      selectedCommandId: null,
      isDirty: true,
    });
  },

  markSaved: () => set({ isDirty: false }),
}));
