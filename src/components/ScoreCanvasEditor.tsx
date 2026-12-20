import { useEffect, useRef, useState, type MouseEvent, type WheelEvent } from 'react';
import {
  isRollNoteType,
  snapFloatToGrid,
} from '../core/chart/operations';
import type { ChartCommand, ChartNote, ChartNoteType } from '../core/chart/types';
import {
  addRational,
  compareRational,
  formatRational,
  rational,
  rationalToNumber,
  subRational,
  type Rational,
} from '../core/timing/rational';
import { useChartStore } from '../store/chartStore';
import {
  COMMAND_LANE_HEIGHT,
  NOTE_LANE_Y,
  NOTE_RADIUS_BIG,
  NOTE_RADIUS_SMALL,
  computeGogoIntervals,
  getTotalTimelineWidth,
  hitTestCanvas,
  pixelsPerWholeNote,
  timeToX,
  xToWholeNote,
} from './canvasGeometry';

export type EditorTool =
  | 'select'
  | 'don'
  | 'ka'
  | 'bigDon'
  | 'bigKa'
  | 'roll'
  | 'bigRoll'
  | 'balloon';

interface ScoreCanvasEditorProps {
  activeTool: EditorTool;
  cursorPosition: Rational;
  onCursorChange: (pos: Rational) => void;
}

type DragState =
  | { kind: 'none' }
  | { kind: 'marquee'; startX: number; currentX: number }
  | {
      kind: 'move-notes';
      originWhole: number;
      anchorPosition: Rational;
      currentDelta: Rational;
    }
  | {
      kind: 'resize-roll';
      noteId: string;
      startPosition: Rational;
      previewEnd: Rational;
    };

function getCommandLabel(cmd: ChartCommand): { text: string; color: string } {
  switch (cmd.payload.type) {
    case 'bpm':
      return { text: `BPM ${cmd.payload.value}`, color: '#f59e0b' };
    case 'hs':
      return { text: `HS ${cmd.payload.value}`, color: '#38bdf8' };
    case 'gogostart':
      return { text: 'GOGO+', color: '#facc15' };
    case 'gogoend':
      return { text: 'GOGO-', color: '#94a3b8' };
    case 'barlineoff':
      return { text: 'BAR OFF', color: '#a78bfa' };
    case 'barlineon':
      return { text: 'BAR ON', color: '#818cf8' };
    case 'branch':
      return { text: 'BRANCH', color: '#f472b6' };
    case 'meter':
      return {
        text: `${cmd.payload.numerator}/${cmd.payload.denominator}`,
        color: '#34d399',
      };
    case 'unknown':
      return { text: cmd.payload.name, color: '#64748b' };
  }
}

export function ScoreCanvasEditor({
  activeTool,
  cursorPosition,
  onCursorChange,
}: ScoreCanvasEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 900, height: 240 });
  const [dragState, setDragState] = useState<DragState>({ kind: 'none' });
  const [hoverPos, setHoverPos] = useState<Rational | null>(null);

  const project = useChartStore((s) => s.project);
  const selectedNoteIds = useChartStore((s) => s.selectedNoteIds);
  const selectedCommandId = useChartStore((s) => s.selectedCommandId);
  const snapDivision = useChartStore((s) => s.snapDivision);
  const zoom = useChartStore((s) => s.zoom);
  const scrollX = useChartStore((s) => s.scrollX);

  const setScrollX = useChartStore((s) => s.setScrollX);
  const setZoom = useChartStore((s) => s.setZoom);
  const addNote = useChartStore((s) => s.addNote);
  const deleteNotes = useChartStore((s) => s.deleteNotes);
  const updateNote = useChartStore((s) => s.updateNote);
  const moveSelectedNotes = useChartStore((s) => s.moveSelectedNotes);
  const selectNotes = useChartStore((s) => s.selectNotes);
  const toggleNoteSelection = useChartStore((s) => s.toggleNoteSelection);
  const selectNotesInRange = useChartStore((s) => s.selectNotesInRange);
  const selectCommand = useChartStore((s) => s.selectCommand);
  const clearSelection = useChartStore((s) => s.clearSelection);

  // Observe container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setCanvasSize({ width: Math.floor(width), height: Math.max(220, Math.floor(height)) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Main Canvas render effect
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !project) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(canvasSize.width * dpr);
    canvas.height = Math.floor(canvasSize.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { width, height } = canvasSize;

    // 1. Background
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);

    // Command lane background
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, width, COMMAND_LANE_HEIGHT + 16);

    // Note lane track
    const laneTop = NOTE_LANE_Y - 46;
    const laneHeight = 92;
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, laneTop, width, laneHeight);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, laneTop);
    ctx.lineTo(width, laneTop);
    ctx.moveTo(0, laneTop + laneHeight);
    ctx.lineTo(width, laneTop + laneHeight);
    ctx.stroke();

    // 2. GOGO TIME highlight intervals
    const gogoIntervals = computeGogoIntervals(project);
    for (const iv of gogoIntervals) {
      const gx1 = timeToX(iv.start, zoom, scrollX);
      const gx2 = timeToX(iv.end, zoom, scrollX);
      if (gx2 < 0 || gx1 > width) continue;
      ctx.fillStyle = 'rgba(250, 204, 21, 0.14)';
      ctx.fillRect(Math.max(0, gx1), laneTop, Math.min(width, gx2) - Math.max(0, gx1), laneHeight);
    }

    // 3. Snap grid lines & measure lines
    const pxPerWhole = pixelsPerWholeNote(zoom);
    const gridStepPx = pxPerWhole / snapDivision;
    const drawSubGrid = gridStepPx >= 6;

    for (const m of project.measures) {
      const x1 = timeToX(m.startPosition, zoom, scrollX);
      const x2 = timeToX(m.endPosition, zoom, scrollX);
      if (x2 < -60 || x1 > width + 60) continue;

      // Sub-measure snap lines
      if (drawSubGrid) {
        const startNum = rationalToNumber(m.startPosition);
        const endNum = rationalToNumber(m.endPosition);
        const firstTick = Math.ceil(startNum * snapDivision);
        const lastTick = Math.floor(endNum * snapDivision);
        for (let t = firstTick; t <= lastTick; t++) {
          const gx = timeToX(rational(t, snapDivision), zoom, scrollX);
          if (gx < 0 || gx > width) continue;
          const isQuarter = (t * 4) % snapDivision === 0;
          ctx.strokeStyle = isQuarter ? 'rgba(148, 163, 184, 0.32)' : 'rgba(148, 163, 184, 0.12)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(gx, laneTop);
          ctx.lineTo(gx, laneTop + laneHeight);
          ctx.stroke();
        }
      }

      // Measure barline
      ctx.save();
      ctx.strokeStyle = m.barlineVisible ? '#e2e8f0' : '#64748b';
      ctx.lineWidth = m.barlineVisible ? 2 : 1.5;
      if (!m.barlineVisible) {
        ctx.setLineDash([4, 4]);
      }
      ctx.beginPath();
      ctx.moveTo(x1, COMMAND_LANE_HEIGHT + 16);
      ctx.lineTo(x1, laneTop + laneHeight + 22);
      ctx.stroke();
      ctx.restore();

      // Measure number & time signature label
      ctx.fillStyle = '#94a3b8';
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`#${m.index + 1} (${m.numerator}/${m.denominator})`, x1 + 4, laneTop + laneHeight + 16);
    }

    // Final closing barline
    const lastMeasure = project.measures[project.measures.length - 1];
    if (lastMeasure) {
      const endX = timeToX(lastMeasure.endPosition, zoom, scrollX);
      if (endX >= 0 && endX <= width) {
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(endX, COMMAND_LANE_HEIGHT + 16);
        ctx.lineTo(endX, laneTop + laneHeight + 22);
        ctx.stroke();
      }
    }

    // 4. Command markers
    const placedCmdX: number[] = [];
    for (const cmd of project.commands) {
      if (cmd.payload.type === 'meter') continue;
      const cx = timeToX(cmd.position, zoom, scrollX);
      if (cx < -80 || cx > width + 80) continue;

      // Stack vertically if commands are close horizontally
      let row = 0;
      for (let i = placedCmdX.length - 1; i >= 0; i--) {
        if (Math.abs(cx - placedCmdX[i]!) < 52) {
          row = (row + 1) % 2;
        }
      }
      placedCmdX.push(cx);

      const { text, color } = getCommandLabel(cmd);
      const isSelected = cmd.id === selectedCommandId;
      const y = 8 + row * 22;

      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const textW = ctx.measureText(text).width;
      const pillW = textW + 10;

      ctx.fillStyle = isSelected ? '#ffffff' : color;
      ctx.beginPath();
      ctx.roundRect(cx - pillW / 2, y, pillW, 18, 4);
      ctx.fill();

      if (isSelected) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      ctx.fillStyle = '#0f172a';
      ctx.fillText(text, cx - textW / 2, y + 12.5);

      // Vertical guide line
      ctx.strokeStyle = `${color}55`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, y + 18);
      ctx.lineTo(cx, laneTop);
      ctx.stroke();
    }

    // 5. Notes (render rolls first, then single notes on top)
    const selectedSet = new Set(selectedNoteIds);
    const getEffectivePos = (note: ChartNote): Rational => {
      if (dragState.kind === 'move-notes' && selectedSet.has(note.id)) {
        const moved = addRational(note.position, dragState.currentDelta);
        return compareRational(moved, rational(0, 1)) < 0 ? rational(0, 1) : moved;
      }
      return note.position;
    };

    const getEffectiveEndPos = (note: ChartNote): Rational | undefined => {
      if (!note.endPosition) return undefined;
      if (dragState.kind === 'resize-roll' && dragState.noteId === note.id) {
        return dragState.previewEnd;
      }
      if (dragState.kind === 'move-notes' && selectedSet.has(note.id)) {
        return addRational(note.endPosition, dragState.currentDelta);
      }
      return note.endPosition;
    };

    const rollNotes = project.notes.filter((n) => isRollNoteType(n.type));
    const singleNotes = project.notes.filter((n) => !isRollNoteType(n.type));

    // Render from later notes to earlier notes so earlier-arriving notes appear on the top layer
    for (let i = rollNotes.length - 1; i >= 0; i--) {
      const note = rollNotes[i]!;
      const pos = getEffectivePos(note);
      const endPos = getEffectiveEndPos(note) ?? addRational(pos, rational(1, 4));
      const x1 = timeToX(pos, zoom, scrollX);
      const x2 = timeToX(endPos, zoom, scrollX);
      if (x2 < -40 || x1 > width + 40) continue;

      const isSelected = selectedSet.has(note.id);
      const radius = note.type === 'bigRoll' ? NOTE_RADIUS_BIG : NOTE_RADIUS_SMALL;
      const barColor =
        note.type === 'balloon'
          ? '#fb923c'
          : note.type === 'specialRoll'
            ? '#e879f9'
            : '#facc15';

      // Roll body bar
      ctx.fillStyle = barColor;
      ctx.beginPath();
      ctx.roundRect(x1, NOTE_LANE_Y - radius, Math.max(8, x2 - x1), radius * 2, radius);
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#38bdf8' : '#ffffff';
      ctx.lineWidth = isSelected ? 3 : 2;
      ctx.stroke();

      // Head circle
      ctx.beginPath();
      ctx.arc(x1, NOTE_LANE_Y, radius, 0, Math.PI * 2);
      ctx.fillStyle = barColor;
      ctx.fill();
      ctx.stroke();

      // Balloon / special roll hit count label
      if (note.hitCount !== undefined) {
        const label =
          note.type === 'specialRoll'
            ? `${note.specialRollKind ?? 's'}:${note.hitCount}`
            : String(note.hitCount);
        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, (x1 + x2) / 2, NOTE_LANE_Y);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
      }

      // End resize handle
      ctx.fillStyle = isSelected ? '#38bdf8' : '#f8fafc';
      ctx.fillRect(x2 - 3, NOTE_LANE_Y - radius + 2, 6, radius * 2 - 4);
    }

    // Render from later notes to earlier notes so earlier-arriving notes sit on top
    for (let i = singleNotes.length - 1; i >= 0; i--) {
      const note = singleNotes[i]!;
      const pos = getEffectivePos(note);
      const x = timeToX(pos, zoom, scrollX);
      if (x < -30 || x > width + 30) continue;

      const isSelected = selectedSet.has(note.id);
      const isBig = note.type === 'bigDon' || note.type === 'bigKa';
      const radius = isBig ? NOTE_RADIUS_BIG : NOTE_RADIUS_SMALL;

      let fill = '#ef4444';
      if (note.type === 'ka' || note.type === 'bigKa') fill = '#3b82f6';
      if (note.type === 'bomb') fill = '#4c1d95';

      // Outer ring
      ctx.beginPath();
      ctx.arc(x, NOTE_LANE_Y, radius, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#38bdf8' : '#f8fafc';
      ctx.lineWidth = isSelected ? 3.5 : 2.5;
      ctx.stroke();

      if (note.type === 'bomb') {
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('B', x, NOTE_LANE_Y);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
      }
    }

    // 6. Cursor line (paste / command insertion target)
    const cursorX = timeToX(cursorPosition, zoom, scrollX);
    if (cursorX >= 0 && cursorX <= width) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cursorX, COMMAND_LANE_HEIGHT + 16);
      ctx.lineTo(cursorX, laneTop + laneHeight + 22);
      ctx.stroke();
    }

    // 7. Placement hover ghost
    if (hoverPos && activeTool !== 'select') {
      const hx = timeToX(hoverPos, zoom, scrollX);
      if (hx >= 0 && hx <= width) {
        ctx.save();
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.arc(hx, NOTE_LANE_Y, activeTool.startsWith('big') ? NOTE_RADIUS_BIG : NOTE_RADIUS_SMALL, 0, Math.PI * 2);
        ctx.fillStyle =
          activeTool === 'ka' || activeTool === 'bigKa'
            ? '#3b82f6'
            : activeTool === 'roll' || activeTool === 'bigRoll'
              ? '#facc15'
              : activeTool === 'balloon'
                ? '#fb923c'
                : '#ef4444';
        ctx.fill();
        ctx.restore();
      }
    }

    // 8. Marquee selection box
    if (dragState.kind === 'marquee') {
      const rx = Math.min(dragState.startX, dragState.currentX);
      const rw = Math.abs(dragState.currentX - dragState.startX);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.fillRect(rx, laneTop, rw, laneHeight);
      ctx.strokeRect(rx, laneTop, rw, laneHeight);
    }
  }, [
    project,
    canvasSize,
    selectedNoteIds,
    selectedCommandId,
    snapDivision,
    zoom,
    scrollX,
    cursorPosition,
    hoverPos,
    activeTool,
    dragState,
  ]);

  if (!project) return null;

  const getLocalCoords = (e: MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handleMouseDown = (e: MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const { x, y } = getLocalCoords(e);
    const whole = xToWholeNote(x, zoom, scrollX);
    const snapped = snapFloatToGrid(Math.max(0, whole), snapDivision);
    onCursorChange(snapped);

    if (activeTool !== 'select') {
      addNote({ position: snapped, type: activeTool as ChartNoteType });
      return;
    }

    const hit = hitTestCanvas(x, y, project, zoom, scrollX);
    if (!hit) {
      clearSelection();
      setDragState({ kind: 'marquee', startX: x, currentX: x });
      return;
    }

    if (hit.kind === 'command') {
      selectCommand(hit.command.id);
      return;
    }

    if (hit.kind === 'roll-end-handle') {
      selectNotes([hit.note.id]);
      setDragState({
        kind: 'resize-roll',
        noteId: hit.note.id,
        startPosition: hit.note.position,
        previewEnd: hit.note.endPosition ?? addRational(hit.note.position, rational(1, 4)),
      });
      return;
    }

    // hit.kind === 'note-body'
    if (e.shiftKey) {
      toggleNoteSelection(hit.note.id);
    } else if (!selectedNoteIds.includes(hit.note.id)) {
      selectNotes([hit.note.id]);
    }
    setDragState({
      kind: 'move-notes',
      originWhole: whole,
      anchorPosition: hit.note.position,
      currentDelta: rational(0, 1),
    });
  };

  const handleMouseMove = (e: MouseEvent<HTMLCanvasElement>) => {
    const { x } = getLocalCoords(e);
    const whole = xToWholeNote(x, zoom, scrollX);
    const snapped = snapFloatToGrid(Math.max(0, whole), snapDivision);
    setHoverPos(snapped);

    if (dragState.kind === 'marquee') {
      setDragState({ ...dragState, currentX: x });
    } else if (dragState.kind === 'move-notes') {
      // Snap the dragged anchor note's absolute target position onto the active snap grid
      // so off-grid notes cleanly lock onto grid lines when moved.
      const rawTarget =
        rationalToNumber(dragState.anchorPosition) + (whole - dragState.originWhole);
      const snappedTarget = snapFloatToGrid(Math.max(0, rawTarget), snapDivision);
      setDragState({
        ...dragState,
        currentDelta: subRational(snappedTarget, dragState.anchorPosition),
      });
    } else if (dragState.kind === 'resize-roll') {
      const minEnd = addRational(dragState.startPosition, rational(1, snapDivision));
      const candidate =
        compareRational(snapped, minEnd) < 0 ? minEnd : snapped;
      setDragState({ ...dragState, previewEnd: candidate });
    }
  };

  const handleMouseUp = () => {
    if (dragState.kind === 'marquee') {
      const w1 = Math.max(0, xToWholeNote(dragState.startX, zoom, scrollX));
      const w2 = Math.max(0, xToWholeNote(dragState.currentX, zoom, scrollX));
      if (Math.abs(dragState.currentX - dragState.startX) >= 4) {
        selectNotesInRange(
          snapFloatToGrid(Math.min(w1, w2), 96),
          snapFloatToGrid(Math.max(w1, w2), 96),
        );
      }
    } else if (dragState.kind === 'move-notes') {
      if (dragState.currentDelta.numerator !== 0) {
        moveSelectedNotes(dragState.currentDelta);
      }
    } else if (dragState.kind === 'resize-roll') {
      const target = project.notes.find((n) => n.id === dragState.noteId);
      if (
        target &&
        (!target.endPosition ||
          subRational(dragState.previewEnd, target.endPosition).numerator !== 0)
      ) {
        updateNote(dragState.noteId, { endPosition: dragState.previewEnd });
      }
    }
    setDragState({ kind: 'none' });
  };

  const handleContextMenu = (e: MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { x, y } = getLocalCoords(e);
    const hit = hitTestCanvas(x, y, project, zoom, scrollX);
    if (hit && (hit.kind === 'note-body' || hit.kind === 'roll-end-handle')) {
      deleteNotes([hit.note.id]);
    }
  };

  const handleWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      setZoom(Number((zoom * factor).toFixed(2)));
    } else {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const maxScroll = Math.max(0, getTotalTimelineWidth(project, zoom) - canvasSize.width);
      setScrollX(Math.min(maxScroll, Math.max(0, scrollX + delta)));
    }
  };

  const totalWidth = getTotalTimelineWidth(project, zoom);
  const maxScroll = Math.max(0, Math.ceil(totalWidth - canvasSize.width));

  return (
    <div className="canvas-editor-shell">
      <div className="canvas-wrapper" ref={containerRef}>
        <canvas
          ref={canvasRef}
          className="score-canvas"
          style={{ width: canvasSize.width, height: canvasSize.height }}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => {
            setHoverPos(null);
            if (dragState.kind !== 'none') handleMouseUp();
          }}
          onContextMenu={handleContextMenu}
          onWheel={handleWheel}
        />
      </div>

      <div className="timeline-scrollbar-bar">
        <span className="scrollbar-hint">
          カーソル: {formatRational(cursorPosition)} / ホバー:{' '}
          {hoverPos ? formatRational(hoverPos) : '-'}
        </span>
        <input
          type="range"
          min={0}
          max={maxScroll}
          value={Math.min(scrollX, maxScroll)}
          onChange={(e) => setScrollX(Number(e.target.value))}
          className="timeline-range"
          aria-label="横スクロール"
        />
        <span className="scrollbar-hint">ホイール: 横スクロール / Ctrl+ホイール: ズーム / 右クリック: 削除</span>
      </div>
    </div>
  );
}
