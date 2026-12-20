import { useEffect } from 'react';
import type { EditorTool } from '../components/ScoreCanvasEditor';
import type { Rational } from '../core/timing/rational';
import { useChartStore } from '../store/chartStore';

export type ToolKeyBindings = Record<string, EditorTool>;

export const DEFAULT_TOOL_KEY_BINDINGS: ToolKeyBindings = {
  v: 'select',
  '1': 'don',
  '2': 'ka',
  '3': 'bigDon',
  '4': 'bigKa',
  '5': 'roll',
  '6': 'bigRoll',
  '7': 'balloon',
};

interface UseEditorShortcutsOptions {
  cursorPosition: Rational;
  onToolChange: (tool: EditorTool) => void;
  onSaveProject: () => void;
  toolKeyBindings?: ToolKeyBindings;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function useEditorShortcuts({
  cursorPosition,
  onToolChange,
  onSaveProject,
  toolKeyBindings = DEFAULT_TOOL_KEY_BINDINGS,
}: UseEditorShortcutsOptions): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target)) return;

      const key = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;

      if (ctrl && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        useChartStore.getState().undo();
        return;
      }
      if ((ctrl && key === 'y') || (ctrl && e.shiftKey && key === 'z')) {
        e.preventDefault();
        useChartStore.getState().redo();
        return;
      }
      if (ctrl && key === 'c') {
        e.preventDefault();
        useChartStore.getState().copySelectedNotes();
        return;
      }
      if (ctrl && key === 'v') {
        e.preventDefault();
        useChartStore.getState().pasteNotesAt(cursorPosition);
        return;
      }
      if (ctrl && key === 's') {
        e.preventDefault();
        onSaveProject();
        return;
      }
      if (!ctrl && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        useChartStore.getState().deleteSelectedNotes();
        return;
      }

      if (!ctrl && !e.altKey) {
        const mappedTool = toolKeyBindings[key];
        if (mappedTool) {
          e.preventDefault();
          onToolChange(mappedTool);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cursorPosition, onToolChange, onSaveProject, toolKeyBindings]);
}
