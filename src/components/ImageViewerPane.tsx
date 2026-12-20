import { useEffect, useRef, useState, type MouseEvent, type WheelEvent } from 'react';
import type { ChartNote } from '../core/chart/types';
import { useChartStore } from '../store/chartStore';
import {
  getPositionedImageNotes,
  hitTestImageNotes,
  imageToView,
  isLowConfidenceNote,
  normalizeImageRect,
  viewToImage,
  zoomAroundViewportPoint,
  type ImagePoint,
  type ImageRect,
  type ImageViewTransform,
} from './imageViewerGeometry';

export type ImageViewerMode = 'pan' | 'region' | 'link';

interface ImageViewerPaneProps {
  imageBlob?: Blob;
  selectedRegion: ImageRect | null;
  onRegionChange: (rect: ImageRect | null) => void;
  onFocusNoteInEditor: (note: ChartNote) => void;
  onRunRecognition?: () => void;
  isRecognizing?: boolean;
}

type ViewerDrag =
  | { kind: 'none' }
  | { kind: 'pan'; startView: ImagePoint; startOffset: ImagePoint }
  | { kind: 'region'; startImg: ImagePoint; currentImg: ImagePoint };

function getNoteOverlayColor(note: ChartNote): string {
  switch (note.type) {
    case 'don':
    case 'bigDon':
      return '#ef4444';
    case 'ka':
    case 'bigKa':
      return '#3b82f6';
    case 'roll':
    case 'bigRoll':
      return '#eab308';
    case 'balloon':
      return '#fb923c';
    case 'specialRoll':
      return '#e879f9';
    case 'bomb':
      return '#a855f7';
  }
}

export function ImageViewerPane({
  imageBlob,
  selectedRegion,
  onRegionChange,
  onFocusNoteInEditor,
  onRunRecognition,
  isRecognizing = false,
}: ImageViewerPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 380, height: 480 });
  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [transform, setTransform] = useState<ImageViewTransform>({
    scale: 1,
    offsetX: 12,
    offsetY: 12,
  });
  const [mode, setMode] = useState<ImageViewerMode>('pan');
  const [showOverlay, setShowOverlay] = useState(true);
  const [drag, setDrag] = useState<ViewerDrag>({ kind: 'none' });

  const project = useChartStore((s) => s.project);
  const selectedNoteIds = useChartStore((s) => s.selectedNoteIds);
  const selectNotes = useChartStore((s) => s.selectNotes);
  const updateNote = useChartStore((s) => s.updateNote);

  // Observe pane resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setViewportSize({ width: Math.floor(width), height: Math.floor(height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load Blob into HTMLImageElement and fit to width initially
  useEffect(() => {
    if (!imageBlob) {
      setLoadedImage(null);
      return;
    }
    const url = URL.createObjectURL(imageBlob);
    const img = new Image();
    img.onload = () => {
      setLoadedImage(img);
      const containerW = containerRef.current?.clientWidth ?? 380;
      const fitScale = Math.min(1, Math.max(0.15, (containerW - 24) / img.naturalWidth));
      setTransform({
        scale: Number(fitScale.toFixed(3)),
        offsetX: 12,
        offsetY: 12,
      });
    };
    img.src = url;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [imageBlob]);

  // Auto-center image view when a single note with image coordinates is selected in the editor
  useEffect(() => {
    if (!project || !loadedImage || selectedNoteIds.length !== 1) return;
    const note = project.notes.find((n) => n.id === selectedNoteIds[0]);
    if (!note || note.source?.x === undefined || note.source?.y === undefined) return;

    const pt = imageToView({ x: note.source.x, y: note.source.y }, transform);
    const margin = 40;
    const isOutside =
      pt.x < margin ||
      pt.x > viewportSize.width - margin ||
      pt.y < margin ||
      pt.y > viewportSize.height - margin;

    if (isOutside) {
      setTransform((prev) => ({
        ...prev,
        offsetX: viewportSize.width / 2 - note.source!.x! * prev.scale,
        offsetY: viewportSize.height / 2 - note.source!.y! * prev.scale,
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNoteIds]);

  // Render image + overlays
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(viewportSize.width * dpr);
    canvas.height = Math.floor(viewportSize.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { width, height } = viewportSize;
    ctx.fillStyle = '#090f1d';
    ctx.fillRect(0, 0, width, height);

    if (!loadedImage) return;

    // Draw source image
    ctx.save();
    ctx.translate(transform.offsetX, transform.offsetY);
    ctx.scale(transform.scale, transform.scale);
    ctx.drawImage(loadedImage, 0, 0);
    ctx.restore();

    // Draw selected region (or active drag region)
    const activeRect =
      drag.kind === 'region'
        ? normalizeImageRect(
            drag.startImg,
            drag.currentImg,
            loadedImage.naturalWidth,
            loadedImage.naturalHeight,
          )
        : selectedRegion;

    if (activeRect && activeRect.width > 0 && activeRect.height > 0) {
      const topLeft = imageToView({ x: activeRect.x, y: activeRect.y }, transform);
      const rectW = activeRect.width * transform.scale;
      const rectH = activeRect.height * transform.scale;
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.fillRect(topLeft.x, topLeft.y, rectW, rectH);
      ctx.strokeRect(topLeft.x, topLeft.y, rectW, rectH);
      ctx.setLineDash([]);
    }

    // Draw note overlays
    if (showOverlay && project) {
      const selectedSet = new Set(selectedNoteIds);
      const positionedNotes = getPositionedImageNotes(project.notes);

      for (const note of positionedNotes) {
        const pt = imageToView({ x: note.source!.x!, y: note.source!.y! }, transform);
        if (pt.x < -30 || pt.x > width + 30 || pt.y < -30 || pt.y > height + 30) continue;

        const isSelected = selectedSet.has(note.id);
        const lowConf = isLowConfidenceNote(note);
        const color = getNoteOverlayColor(note);

        // Marker ring
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isSelected ? 13 : 9, 0, Math.PI * 2);
        ctx.fillStyle = `${color}44`;
        ctx.fill();
        ctx.strokeStyle = isSelected ? '#38bdf8' : lowConf ? '#facc15' : color;
        ctx.lineWidth = isSelected ? 3 : 2;
        ctx.stroke();

        // Outer pulse ring for selected note
        if (isSelected) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 18, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        // Low confidence warning badge
        if (lowConf) {
          ctx.fillStyle = '#facc15';
          ctx.beginPath();
          ctx.arc(pt.x + 9, pt.y - 9, 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0f172a';
          ctx.font = 'bold 9px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('!', pt.x + 9, pt.y - 9);
          ctx.textAlign = 'start';
          ctx.textBaseline = 'alphabetic';
        }
      }
    }
  }, [
    loadedImage,
    viewportSize,
    transform,
    showOverlay,
    project,
    selectedNoteIds,
    selectedRegion,
    drag,
  ]);

  const positionedCount = project ? getPositionedImageNotes(project.notes).length : 0;
  const lowConfidenceCount = project
    ? project.notes.filter((n) => isLowConfidenceNote(n)).length
    : 0;
  const singleSelectedNote =
    project && selectedNoteIds.length === 1
      ? project.notes.find((n) => n.id === selectedNoteIds[0]) ?? null
      : null;

  const getLocalPoint = (e: MouseEvent<HTMLCanvasElement>): ImagePoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handleMouseDown = (e: MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !loadedImage) return;
    const viewPt = getLocalPoint(e);
    const imgPt = viewToImage(viewPt, transform);

    if (mode === 'link') {
      if (singleSelectedNote) {
        const clampedX = Math.round(Math.max(0, Math.min(loadedImage.naturalWidth, imgPt.x)));
        const clampedY = Math.round(Math.max(0, Math.min(loadedImage.naturalHeight, imgPt.y)));
        updateNote(singleSelectedNote.id, {
          source: {
            ...singleSelectedNote.source,
            kind: 'image',
            x: clampedX,
            y: clampedY,
          },
        });
        setMode('pan');
      }
      return;
    }

    if (mode === 'region') {
      setDrag({ kind: 'region', startImg: imgPt, currentImg: imgPt });
      return;
    }

    // Pan / Select mode: check if user clicked an overlaid note marker first
    if (showOverlay && project) {
      const hitNote = hitTestImageNotes(viewPt, project.notes, transform);
      if (hitNote) {
        selectNotes([hitNote.id]);
        onFocusNoteInEditor(hitNote);
        return;
      }
    }

    setDrag({
      kind: 'pan',
      startView: viewPt,
      startOffset: { x: transform.offsetX, y: transform.offsetY },
    });
  };

  const handleMouseMove = (e: MouseEvent<HTMLCanvasElement>) => {
    if (drag.kind === 'none') return;
    const viewPt = getLocalPoint(e);

    if (drag.kind === 'pan') {
      setTransform((prev) => ({
        ...prev,
        offsetX: drag.startOffset.x + (viewPt.x - drag.startView.x),
        offsetY: drag.startOffset.y + (viewPt.y - drag.startView.y),
      }));
    } else if (drag.kind === 'region') {
      const imgPt = viewToImage(viewPt, transform);
      setDrag({ ...drag, currentImg: imgPt });
    }
  };

  const handleMouseUp = () => {
    if (drag.kind === 'region' && loadedImage) {
      const rect = normalizeImageRect(
        drag.startImg,
        drag.currentImg,
        loadedImage.naturalWidth,
        loadedImage.naturalHeight,
      );
      onRegionChange(rect.width >= 4 && rect.height >= 4 ? rect : null);
    }
    setDrag({ kind: 'none' });
  };

  const handleWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    if (!loadedImage) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const viewPt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    setTransform((prev) => zoomAroundViewportPoint(prev, viewPt, prev.scale * factor));
  };

  const handleFitWidth = () => {
    if (!loadedImage) return;
    const fitScale = Math.min(2, Math.max(0.15, (viewportSize.width - 24) / loadedImage.naturalWidth));
    setTransform({ scale: Number(fitScale.toFixed(3)), offsetX: 12, offsetY: 12 });
  };

  return (
    <section className="image-pane">
      <div className="image-pane-toolbar">
        <div className="toolbar-group">
          <button
            type="button"
            className={`btn btn-sm ${mode === 'pan' ? 'active' : ''}`}
            onClick={() => setMode('pan')}
            title="ドラッグで移動 / マーカークリックで音符選択"
          >
            パン/選択
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'region' ? 'active' : ''}`}
            onClick={() => setMode('region')}
            disabled={!loadedImage}
            title="画像上の矩形領域を選択"
          >
            領域選択
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'link' ? 'active' : ''}`}
            onClick={() => setMode(mode === 'link' ? 'pan' : 'link')}
            disabled={!loadedImage || !singleSelectedNote}
            title="右側で選択中の音符に元画像上の座標を紐付け"
          >
            座標紐付け
          </button>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!loadedImage}
            onClick={() =>
              setTransform((prev) =>
                zoomAroundViewportPoint(
                  prev,
                  { x: viewportSize.width / 2, y: viewportSize.height / 2 },
                  prev.scale * 0.8,
                ),
              )
            }
          >
            -
          </button>
          <span className="zoom-readout">{Math.round(transform.scale * 100)}%</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!loadedImage}
            onClick={() =>
              setTransform((prev) =>
                zoomAroundViewportPoint(
                  prev,
                  { x: viewportSize.width / 2, y: viewportSize.height / 2 },
                  prev.scale * 1.25,
                ),
              )
            }
          >
            +
          </button>
          <button type="button" className="btn btn-sm" disabled={!loadedImage} onClick={handleFitWidth}>
            幅フィット
          </button>
          <button
            type="button"
            className={`btn btn-sm ${showOverlay ? 'active' : ''}`}
            onClick={() => setShowOverlay((v) => !v)}
          >
            重畳
          </button>
          {onRunRecognition && (
            <button
              type="button"
              className="btn btn-sm btn-accent"
              disabled={!loadedImage || isRecognizing}
              onClick={onRunRecognition}
              title="Web Worker で画像認識を実行（選択領域がある場合はその範囲のみ）"
            >
              {isRecognizing ? '認識中...' : '画像認識'}
            </button>
          )}
        </div>
      </div>

      {mode === 'link' && singleSelectedNote && (
        <div className="image-pane-hint">
          画像上をクリックして選択中の音符 ({singleSelectedNote.type}) に対応位置を設定します。
        </div>
      )}

      <div className="image-canvas-container" ref={containerRef}>
        {loadedImage ? (
          <canvas
            ref={canvasRef}
            className="image-viewer-canvas"
            style={{
              width: viewportSize.width,
              height: viewportSize.height,
              cursor: mode === 'pan' ? (drag.kind === 'pan' ? 'grabbing' : 'grab') : 'crosshair',
            }}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onWheel={handleWheel}
          />
        ) : (
          <div className="image-empty-state">
            <p className="muted-text">
              どんすこあ PNG 画像を読み込むと、ここに元画像が表示されます。
              <br />
              ホイールで拡大縮小、ドラッグでパン、マーカークリックで右側エディタと連動します。
            </p>
          </div>
        )}
      </div>

      <div className="image-pane-footer">
        <span>
          {loadedImage ? `${loadedImage.naturalWidth}×${loadedImage.naturalHeight}px` : '画像なし'}
        </span>
        <span>座標紐付済: {positionedCount}</span>
        {lowConfidenceCount > 0 && (
          <span className="diag-warning">要確認: {lowConfidenceCount}</span>
        )}
        {selectedRegion && (
          <span>
            領域: ({selectedRegion.x},{selectedRegion.y}) {selectedRegion.width}×
            {selectedRegion.height}
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 4 }}
              onClick={() => onRegionChange(null)}
            >
              解除
            </button>
          </span>
        )}
      </div>
    </section>
  );
}
