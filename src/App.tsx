import { useCallback, useEffect, useState, type DragEvent } from 'react';
import { AutoPlayLanePanel } from './components/AutoPlayLanePanel';
import { ImageViewerPane } from './components/ImageViewerPane';
import { InspectorPanel } from './components/InspectorPanel';
import { ScoreCanvasEditor, type EditorTool } from './components/ScoreCanvasEditor';
import { Toolbar } from './components/Toolbar';
import { timeToX } from './components/canvasGeometry';
import type { ImageRect } from './components/imageViewerGeometry';
import { serializeChartProject } from './core/chart/projectFile';
import type { ChartNote } from './core/chart/types';
import type { SupportedTextEncoding } from './core/encoding/decodeText';
import {
  downloadTjaFile,
  loadChartFromFile,
  triggerBlobDownload,
} from './core/io/fileIo';
import { ZERO, type Rational } from './core/timing/rational';
import {
  recognizeImageBlobInWorker,
  type ImageRecognitionResult,
} from './core/vision';
import { useEditorShortcuts } from './hooks/useEditorShortcuts';
import { useChartStore } from './store/chartStore';

interface BannerState {
  level: 'info' | 'warning' | 'error';
  message: string;
}

export function App() {
  const [activeTool, setActiveTool] = useState<EditorTool>('select');
  const [cursorPosition, setCursorPosition] = useState<Rational>(ZERO);
  const [showImagePane, setShowImagePane] = useState<boolean>(false);
  const [showAutoPlayPane, setShowAutoPlayPane] = useState<boolean>(false);
  const [selectedRegion, setSelectedRegion] = useState<ImageRect | null>(null);
  const [fallbackImageBlob, setFallbackImageBlob] = useState<Blob | undefined>(undefined);
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string>('新規プロジェクト');
  const [lastTextFile, setLastTextFile] = useState<File | null>(null);
  const [currentEncoding, setCurrentEncoding] = useState<SupportedTextEncoding | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [isRecognizing, setIsRecognizing] = useState(false);
  const [pendingRecognition, setPendingRecognition] = useState<ImageRecognitionResult | null>(
    null,
  );
  const [canOfferRecognition, setCanOfferRecognition] = useState(false);

  const project = useChartStore((s) => s.project);
  const isDirty = useChartStore((s) => s.isDirty);
  const zoom = useChartStore((s) => s.zoom);
  const createNewProject = useChartStore((s) => s.createNewProject);
  const loadProject = useChartStore((s) => s.loadProject);
  const setScrollX = useChartStore((s) => s.setScrollX);
  const markSaved = useChartStore((s) => s.markSaved);

  useEffect(() => {
    if (!useChartStore.getState().project) {
      createNewProject(8);
    }
  }, [createNewProject]);

  // Warn before closing/reloading tab when unsaved edits exist
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (useChartStore.getState().isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const handleSaveProject = useCallback(async () => {
    const current = useChartStore.getState().project;
    if (!current) return;
    const json = await serializeChartProject(current);
    const baseName = (current.metadata.title?.trim() || 'chart').replace(/[\\/:*?"<>|]/g, '_');
    triggerBlobDownload(
      new Blob([json], { type: 'application/json;charset=utf-8' }),
      `${baseName}.dsproj.json`,
    );
    markSaved();
    setBanner({ level: 'info', message: `プロジェクトを保存しました (${baseName}.dsproj.json)` });
  }, [markSaved]);

  useEditorShortcuts({
    cursorPosition,
    onToolChange: setActiveTool,
    onSaveProject: () => {
      void handleSaveProject();
    },
  });

  const handleFileSelected = useCallback(
    async (file: File, explicitEncoding?: SupportedTextEncoding) => {
      const outcome = await loadChartFromFile(file, explicitEncoding);
      if (!outcome.ok) {
        if (outcome.imageBlob) {
          setFallbackImageBlob(outcome.imageBlob);
          setShowImagePane(true);
          setCanOfferRecognition(Boolean(outcome.needsImageRecognition));
        }
        setBanner({ level: 'error', message: `${outcome.fileName}: ${outcome.message}` });
        return;
      }

      setFallbackImageBlob(undefined);
      setCanOfferRecognition(false);
      setPendingRecognition(null);
      setSelectedRegion(null);
      loadProject(outcome.project);
      setCursorPosition(ZERO);
      setSourceLabel(`${outcome.fileName} — ${outcome.sourceDescription}`);

      if (outcome.detectedEncoding) {
        setLastTextFile(file);
        setCurrentEncoding(outcome.detectedEncoding);
      } else {
        setLastTextFile(null);
        setCurrentEncoding(null);
      }

      if (outcome.project.sourceData?.originalImage) {
        setShowImagePane(true);
      }

      const diagCount = outcome.project.diagnostics.length;
      if (outcome.needsEncodingConfirmation) {
        setBanner({
          level: 'warning',
          message: `${outcome.fileName} の文字コード判定が不確かです（現在: ${outcome.detectedEncoding}）。文字化けしている場合は右の文字コード切替から再読み込みしてください。`,
        });
      } else if (diagCount > 0) {
        setBanner({
          level: 'warning',
          message: `${outcome.fileName} を読み込みました（診断メッセージ ${diagCount} 件）。`,
        });
      } else {
        setBanner({
          level: 'info',
          message: `${outcome.fileName} を読み込みました（${outcome.project.notes.length} 音符 / ${outcome.project.measures.length} 小節）。`,
        });
      }
    },
    [loadProject],
  );

  const handleJumpToPosition = useCallback(
    (pos: Rational) => {
      setCursorPosition(pos);
      const absX = timeToX(pos, zoom, 0);
      setScrollX(Math.max(0, Math.round(absX - 220)));
    },
    [zoom, setScrollX],
  );

  const handleFocusNoteInEditor = useCallback(
    (note: ChartNote) => {
      handleJumpToPosition(note.position);
    },
    [handleJumpToPosition],
  );

  const handleExportTja = useCallback((encoding: 'shift-jis' | 'utf-8') => {
    const current = useChartStore.getState().project;
    if (!current) return;
    const res = downloadTjaFile(current, encoding);
    if (res.errors.length > 0) {
      setBanner({
        level: 'error',
        message: `TJA書き出し時に ${res.errors.length} 件のエラーがありました。メタ・TJAタブを確認してください。`,
      });
    } else if (res.warnings.length > 0 || res.unmappableChars.length > 0) {
      const extra =
        res.unmappableChars.length > 0
          ? ` / Shift_JIS未対応文字: ${res.unmappableChars.join('')}`
          : '';
      setBanner({
        level: 'warning',
        message: `TJA (${encoding.toUpperCase()}) を書き出しました（警告 ${res.warnings.length} 件${extra}）。`,
      });
    } else {
      setBanner({
        level: 'info',
        message: `TJA (${encoding.toUpperCase()}) を正常に書き出しました。`,
      });
    }
  }, []);

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDraggingFile) setIsDraggingFile(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget === e.target) {
      setIsDraggingFile(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileSelected(file);
    }
  };

  const activeImageBlob = project?.sourceData?.originalImage ?? fallbackImageBlob;

  const handleRunRecognition = useCallback(async () => {
    if (!activeImageBlob || isRecognizing) return;
    setIsRecognizing(true);
    setPendingRecognition(null);
    setBanner({ level: 'info', message: 'Web Worker で画像認識を実行しています...' });

    try {
      const snapDiv = useChartStore.getState().snapDivision;
      const result = await recognizeImageBlobInWorker(activeImageBlob, {
        region: selectedRegion,
        snapDivision: snapDiv,
        autoGrid: true,
      });
      setPendingRecognition(result);
      setCanOfferRecognition(false);
      setBanner({
        level: result.lowConfidenceCount > 0 ? 'warning' : 'info',
        message: `画像認識完了（${result.lanes.length} レーン / ${result.project.measures.length} 小節 / ${result.project.notes.length} 音符 / 要確認 ${result.lowConfidenceCount} 件 / ${result.durationMs}ms）。内容を確認してエディタに反映してください。`,
      });
    } catch (err) {
      setBanner({
        level: 'error',
        message: `画像認識に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsRecognizing(false);
    }
  }, [activeImageBlob, isRecognizing, selectedRegion]);

  const handleApplyRecognition = useCallback(() => {
    if (!pendingRecognition) return;
    loadProject(pendingRecognition.project);
    setCursorPosition(ZERO);
    setSourceLabel(`画像認識結果 (${pendingRecognition.project.notes.length} 音符)`);
    setPendingRecognition(null);
    setBanner({
      level: 'info',
      message: '認識結果をエディタに反映しました。黄色警告マーカーや音符位置を確認・修正してください。',
    });
  }, [pendingRecognition, loadProject]);

  return (
    <div
      className="app-shell"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <Toolbar
        activeTool={activeTool}
        onToolChange={setActiveTool}
        onFileSelected={(file) => {
          void handleFileSelected(file);
        }}
        onSaveProject={() => {
          void handleSaveProject();
        }}
        onExportTja={handleExportTja}
        showImagePane={showImagePane}
        onToggleImagePane={() => setShowImagePane((v) => !v)}
        showAutoPlayPane={showAutoPlayPane}
        onToggleAutoPlayPane={() => setShowAutoPlayPane((v) => !v)}
      />

      {showAutoPlayPane && (
        <AutoPlayLanePanel
          cursorPosition={cursorPosition}
          onClose={() => setShowAutoPlayPane(false)}
        />
      )}

      {banner && (
        <div className={`status-banner ${banner.level}`}>
          <span>{banner.message}</span>
          <div className="toolbar-group">
            {canOfferRecognition && activeImageBlob && (
              <button
                type="button"
                className="btn btn-sm btn-accent"
                disabled={isRecognizing}
                onClick={() => {
                  void handleRunRecognition();
                }}
              >
                {isRecognizing ? '認識中...' : '画像認識を実行'}
              </button>
            )}
            {pendingRecognition && (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={handleApplyRecognition}
                >
                  エディタに反映して修正
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setPendingRecognition(null)}
                >
                  破棄
                </button>
              </>
            )}
            {lastTextFile && currentEncoding && (
              <label className="toolbar-label" style={{ color: 'inherit' }}>
                文字コード再読込:
                <select
                  className="toolbar-select"
                  value={currentEncoding}
                  onChange={(e) => {
                    const enc = e.target.value as SupportedTextEncoding;
                    void handleFileSelected(lastTextFile, enc);
                  }}
                >
                  <option value="shift-jis">Shift_JIS</option>
                  <option value="utf-8">UTF-8</option>
                  <option value="utf-16le">UTF-16LE</option>
                </select>
              </label>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setBanner(null)}>
              閉じる
            </button>
          </div>
        </div>
      )}

      <div className="workspace-split">
        {showImagePane && (
          <ImageViewerPane
            imageBlob={activeImageBlob}
            selectedRegion={selectedRegion}
            onRegionChange={setSelectedRegion}
            onFocusNoteInEditor={handleFocusNoteInEditor}
            onRunRecognition={() => {
              void handleRunRecognition();
            }}
            isRecognizing={isRecognizing}
          />
        )}

        <div className="editor-main-area">
          <div className="canvas-column">
            <ScoreCanvasEditor
              activeTool={activeTool}
              cursorPosition={cursorPosition}
              onCursorChange={setCursorPosition}
            />
          </div>
          <InspectorPanel
            cursorPosition={cursorPosition}
            onJumpToPosition={handleJumpToPosition}
          />
        </div>
      </div>

      <footer className="status-bar">
        <div className="status-bar-items">
          <span>
            {project?.metadata.title || '(無題)'}
            {isDirty ? ' *' : ''}
          </span>
          <span>ソース: {sourceLabel}</span>
        </div>
        <div className="status-bar-items">
          <span>音符: {project?.notes.length ?? 0}</span>
          <span>小節: {project?.measures.length ?? 0}</span>
          <span>命令: {project?.commands.length ?? 0}</span>
          <span>診断: {project?.diagnostics.length ?? 0}</span>
        </div>
      </footer>

      {isDraggingFile && (
        <div className="drop-overlay">
          どんすこあ PNG / TXT / TJA / プロジェクト JSON をドロップして読み込み
        </div>
      )}
    </div>
  );
}
