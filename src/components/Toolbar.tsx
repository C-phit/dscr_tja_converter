import { useRef, type ChangeEvent } from 'react';
import { SNAP_DIVISIONS, type SnapDivision } from '../core/chart/operations';
import { useChartStore } from '../store/chartStore';
import type { EditorTool } from './ScoreCanvasEditor';

interface ToolbarProps {
  activeTool: EditorTool;
  onToolChange: (tool: EditorTool) => void;
  onFileSelected: (file: File) => void;
  onSaveProject: () => void;
  onExportTja: (encoding: 'shift-jis' | 'utf-8') => void;
  showImagePane: boolean;
  onToggleImagePane: () => void;
  showAutoPlayPane: boolean;
  onToggleAutoPlayPane: () => void;
}

const TOOL_BUTTONS: Array<{ id: EditorTool; label: string; keyHint: string; color?: string }> = [
  { id: 'select', label: '選択', keyHint: 'V' },
  { id: 'don', label: 'ドン', keyHint: '1', color: '#ef4444' },
  { id: 'ka', label: 'カッ', keyHint: '2', color: '#3b82f6' },
  { id: 'bigDon', label: '大ドン', keyHint: '3', color: '#dc2626' },
  { id: 'bigKa', label: '大カッ', keyHint: '4', color: '#2563eb' },
  { id: 'roll', label: '連打', keyHint: '5', color: '#eab308' },
  { id: 'bigRoll', label: '大連打', keyHint: '6', color: '#ca8a04' },
  { id: 'balloon', label: '風船', keyHint: '7', color: '#f97316' },
];

export function Toolbar({
  activeTool,
  onToolChange,
  onFileSelected,
  onSaveProject,
  onExportTja,
  showImagePane,
  onToggleImagePane,
  showAutoPlayPane,
  onToggleAutoPlayPane,
}: ToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const createNewProject = useChartStore((s) => s.createNewProject);
  const undo = useChartStore((s) => s.undo);
  const redo = useChartStore((s) => s.redo);
  const pastLen = useChartStore((s) => s.past.length);
  const futureLen = useChartStore((s) => s.future.length);
  const snapDivision = useChartStore((s) => s.snapDivision);
  const setSnapDivision = useChartStore((s) => s.setSnapDivision);
  const zoom = useChartStore((s) => s.zoom);
  const setZoom = useChartStore((s) => s.setZoom);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onFileSelected(file);
      e.target.value = '';
    }
  };

  return (
    <header className="editor-toolbar">
      <div className="toolbar-group">
        <button type="button" className="btn" onClick={() => createNewProject(8)}>
          新規
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => fileInputRef.current?.click()}
        >
          開く (TXT/PNG/TJA/JSON)
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".txt,.png,.jpg,.jpeg,.tja,.json"
          onChange={handleFileChange}
          hidden
        />
        <button type="button" className="btn" onClick={onSaveProject} title="Ctrl+S">
          保存
        </button>
        <button
          type="button"
          className="btn btn-accent"
          onClick={() => onExportTja('shift-jis')}
          title="太鼓さん次郎向け Shift_JIS (ANSI) 形式で書き出し"
        >
          TJA出力 (ANSI)
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => onExportTja('utf-8')}
          title="UTF-8 形式で書き出し"
        >
          TJA (UTF-8)
        </button>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <button
          type="button"
          className="btn"
          disabled={pastLen === 0}
          onClick={undo}
          title="元に戻す (Ctrl+Z)"
        >
          ↶ Undo
        </button>
        <button
          type="button"
          className="btn"
          disabled={futureLen === 0}
          onClick={redo}
          title="やり直し (Ctrl+Y)"
        >
          ↷ Redo
        </button>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group" role="group" aria-label="編集ツール">
        {TOOL_BUTTONS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className={`btn tool-btn ${activeTool === tool.id ? 'active' : ''}`}
            onClick={() => onToolChange(tool.id)}
            title={`${tool.label} (${tool.keyHint})`}
          >
            {tool.color && (
              <span className="tool-dot" style={{ backgroundColor: tool.color }} />
            )}
            {tool.label}
          </button>
        ))}
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <label className="toolbar-label">
          スナップ
          <select
            className="toolbar-select"
            value={snapDivision}
            onChange={(e) => setSnapDivision(Number(e.target.value) as SnapDivision)}
          >
            {SNAP_DIVISIONS.map((d) => (
              <option key={d} value={d}>
                1/{d}
              </option>
            ))}
          </select>
        </label>

        <label className="toolbar-label">
          ズーム
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setZoom(Number((zoom * 0.8).toFixed(2)))}
          >
            -
          </button>
          <span className="zoom-readout">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setZoom(Number((zoom * 1.25).toFixed(2)))}
          >
            +
          </button>
        </label>

        <button
          type="button"
          className={`btn ${showImagePane ? 'active' : ''}`}
          onClick={onToggleImagePane}
        >
          画像ペイン
        </button>

        <button
          type="button"
          className={`btn ${showAutoPlayPane ? 'active' : 'btn-accent'}`}
          onClick={onToggleAutoPlayPane}
          title="疑似レーンでオート演奏テスト"
        >
          ▶ オート演奏
        </button>
      </div>
    </header>
  );
}
