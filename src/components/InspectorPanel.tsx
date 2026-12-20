import { useMemo, useState } from 'react';
import { isRollNoteType } from '../core/chart/operations';
import type { ChartNoteType } from '../core/chart/types';
import {
  addRational,
  formatRational,
  rational,
  subRational,
  type Rational,
} from '../core/timing/rational';
import { exportChartToTja } from '../core/tja/exportTja';
import { useChartStore } from '../store/chartStore';

interface InspectorPanelProps {
  cursorPosition: Rational;
  onJumpToPosition?: (pos: Rational) => void;
}

type InspectorTab = 'note' | 'commands' | 'metadata';

const NOTE_TYPE_LABELS: Array<{ value: ChartNoteType; label: string }> = [
  { value: 'don', label: 'ドン (1)' },
  { value: 'ka', label: 'カッ (2)' },
  { value: 'bigDon', label: '大ドン (3)' },
  { value: 'bigKa', label: '大カッ (4)' },
  { value: 'roll', label: '黄色連打 (5)' },
  { value: 'bigRoll', label: '大連打 (6)' },
  { value: 'balloon', label: '風船 (7)' },
  { value: 'specialRoll', label: '特殊連打 (9)' },
  { value: 'bomb', label: '爆弾 (B)' },
];

export function InspectorPanel({
  cursorPosition,
  onJumpToPosition,
}: InspectorPanelProps) {
  const [tab, setTab] = useState<InspectorTab>('note');
  const [newBpm, setNewBpm] = useState('180');
  const [newHs, setNewHs] = useState('1');
  const [measureIdx, setMeasureIdx] = useState(0);
  const [meterNum, setMeterNum] = useState(4);
  const [meterDen, setMeterDen] = useState(4);

  const project = useChartStore((s) => s.project);
  const selectedNoteIds = useChartStore((s) => s.selectedNoteIds);
  const snapDivision = useChartStore((s) => s.snapDivision);

  const updateNote = useChartStore((s) => s.updateNote);
  const deleteSelectedNotes = useChartStore((s) => s.deleteSelectedNotes);
  const snapSelectedNotesToGrid = useChartStore((s) => s.snapSelectedNotesToGrid);
  const addCommand = useChartStore((s) => s.addCommand);
  const deleteCommand = useChartStore((s) => s.deleteCommand);
  const updateMeasureMeter = useChartStore((s) => s.updateMeasureMeter);
  const appendMeasure = useChartStore((s) => s.appendMeasure);
  const updateMetadata = useChartStore((s) => s.updateMetadata);

  const tjaPreview = useMemo(() => {
    if (!project || tab !== 'metadata') return null;
    return exportChartToTja(project, { lineEnding: '\n' });
  }, [project, tab]);

  if (!project) return null;

  const selectedNotes = project.notes.filter((n) => selectedNoteIds.includes(n.id));
  const primaryNote = selectedNotes.length === 1 ? selectedNotes[0]! : null;

  return (
    <aside className="inspector-panel">
      <div className="inspector-tabs">
        <button
          type="button"
          className={`tab-btn ${tab === 'note' ? 'active' : ''}`}
          onClick={() => setTab('note')}
        >
          音符 ({selectedNotes.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'commands' ? 'active' : ''}`}
          onClick={() => setTab('commands')}
        >
          命令・小節
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'metadata' ? 'active' : ''}`}
          onClick={() => setTab('metadata')}
        >
          メタ・TJA
        </button>
      </div>

      <div className="inspector-body">
        {tab === 'note' && (
          <div className="inspector-section">
            {selectedNotes.length === 0 && (
              <p className="muted-text">
                音符を選択するとプロパティを編集できます。
                <br />
                ドラッグで移動、Shift+クリックで複数選択、右クリックで削除できます。
              </p>
            )}

            {selectedNotes.length > 1 && (
              <div>
                <p>{selectedNotes.length} 個の音符を選択中</p>
                <div className="btn-row">
                  <button type="button" className="btn" onClick={snapSelectedNotesToGrid}>
                    1/{snapDivision} グリッドに吸着
                  </button>
                  <button type="button" className="btn btn-danger" onClick={deleteSelectedNotes}>
                    選択音符を削除
                  </button>
                </div>
              </div>
            )}

            {primaryNote && (
              <div className="form-grid">
                <label>
                  種類
                  <select
                    value={primaryNote.type}
                    onChange={(e) =>
                      updateNote(primaryNote.id, { type: e.target.value as ChartNoteType })
                    }
                  >
                    {NOTE_TYPE_LABELS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="kv-row">
                  <span>開始位置</span>
                  <code>{formatRational(primaryNote.position)}</code>
                </div>

                {isRollNoteType(primaryNote.type) && primaryNote.endPosition && (
                  <>
                    <div className="kv-row">
                      <span>終了位置</span>
                      <code>{formatRational(primaryNote.endPosition)}</code>
                    </div>
                    <div className="kv-row">
                      <span>連打長調整 (1/{snapDivision})</span>
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            updateNote(primaryNote.id, {
                              endPosition: subRational(
                                primaryNote.endPosition!,
                                rational(1, snapDivision),
                              ),
                            })
                          }
                        >
                          短く
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            updateNote(primaryNote.id, {
                              endPosition: addRational(
                                primaryNote.endPosition!,
                                rational(1, snapDivision),
                              ),
                            })
                          }
                        >
                          長く
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {(primaryNote.type === 'balloon' || primaryNote.type === 'specialRoll') && (
                  <label>
                    打数
                    <input
                      type="number"
                      min={1}
                      value={primaryNote.hitCount ?? 5}
                      onChange={(e) => {
                        const v = Number.parseInt(e.target.value, 10);
                        if (Number.isInteger(v) && v > 0) {
                          updateNote(primaryNote.id, { hitCount: v });
                        }
                      }}
                    />
                  </label>
                )}

                {primaryNote.source && (
                  <div className="kv-row">
                    <span>由来</span>
                    <code>
                      {primaryNote.source.kind}
                      {primaryNote.source.line !== undefined
                        ? ` L${primaryNote.source.line}:${primaryNote.source.column ?? 1}`
                        : ''}
                    </code>
                  </div>
                )}

                <div className="btn-row">
                  <button type="button" className="btn" onClick={snapSelectedNotesToGrid}>
                    1/{snapDivision} グリッドに吸着
                  </button>
                  <button type="button" className="btn btn-danger" onClick={deleteSelectedNotes}>
                    この音符を削除
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'commands' && (
          <div className="inspector-section">
            <h4>カーソル位置 ({formatRational(cursorPosition)}) に命令追加</h4>
            <div className="inline-action">
              <input
                type="number"
                step="any"
                value={newBpm}
                onChange={(e) => setNewBpm(e.target.value)}
                aria-label="BPM値"
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const v = Number(newBpm);
                  if (Number.isFinite(v) && v > 0) {
                    addCommand(cursorPosition, { type: 'bpm', value: v });
                  }
                }}
              >
                + BPM
              </button>
            </div>

            <div className="inline-action">
              <input
                type="number"
                step="0.05"
                value={newHs}
                onChange={(e) => setNewHs(e.target.value)}
                aria-label="HS値"
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const v = Number(newHs);
                  if (Number.isFinite(v)) {
                    addCommand(cursorPosition, { type: 'hs', value: v });
                  }
                }}
              >
                + HS
              </button>
            </div>

            <div className="btn-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => addCommand(cursorPosition, { type: 'gogostart' })}
              >
                + GOGO開始
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => addCommand(cursorPosition, { type: 'gogoend' })}
              >
                + GOGO終了
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => addCommand(cursorPosition, { type: 'barlineoff' })}
              >
                小節線OFF
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => addCommand(cursorPosition, { type: 'barlineon' })}
              >
                小節線ON
              </button>
            </div>

            <hr className="panel-hr" />

            <h4>小節・拍子編集 ({project.measures.length} 小節)</h4>
            <div className="inline-action">
              <select
                value={Math.min(measureIdx, Math.max(0, project.measures.length - 1))}
                onChange={(e) => {
                  const idx = Number(e.target.value);
                  setMeasureIdx(idx);
                  const m = project.measures[idx];
                  if (m) {
                    setMeterNum(m.numerator);
                    setMeterDen(m.denominator);
                  }
                }}
              >
                {project.measures.map((m) => (
                  <option key={m.index} value={m.index}>
                    #{m.index + 1} ({m.numerator}/{m.denominator})
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                style={{ width: 52 }}
                value={meterNum}
                onChange={(e) => setMeterNum(Number(e.target.value))}
                aria-label="拍子分子"
              />
              <span>/</span>
              <input
                type="number"
                min={1}
                style={{ width: 52 }}
                value={meterDen}
                onChange={(e) => setMeterDen(Number(e.target.value))}
                aria-label="拍子分母"
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => updateMeasureMeter(measureIdx, meterNum, meterDen)}
              >
                適用
              </button>
            </div>
            <div className="btn-row">
              {onJumpToPosition && project.measures[measureIdx] && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onJumpToPosition(project.measures[measureIdx]!.startPosition)}
                >
                  #{measureIdx + 1} へ移動
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={appendMeasure}>
                + 末尾に小節を追加
              </button>
            </div>

            <hr className="panel-hr" />

            <h4>命令一覧 ({project.commands.length})</h4>
            <ul className="command-list">
              {project.commands.map((cmd) => (
                <li key={cmd.id} className="command-item">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onJumpToPosition?.(cmd.position)}
                    title="この命令の位置へ移動"
                  >
                    <code>{formatRational(cmd.position)}</code>
                  </button>
                  <span className="command-desc">
                    {cmd.payload.type}
                    {'value' in cmd.payload ? ` ${cmd.payload.value}` : ''}
                    {cmd.payload.type === 'meter'
                      ? ` ${cmd.payload.numerator}/${cmd.payload.denominator}`
                      : ''}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => deleteCommand(cmd.id)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {tab === 'metadata' && (
          <div className="inspector-section">
            <div className="form-grid">
              <label>
                TITLE
                <input
                  type="text"
                  value={project.metadata.title ?? ''}
                  onChange={(e) => updateMetadata({ title: e.target.value })}
                />
              </label>
              <label>
                SUBTITLE
                <input
                  type="text"
                  value={project.metadata.subtitle ?? ''}
                  onChange={(e) => updateMetadata({ subtitle: e.target.value })}
                />
              </label>
              <label>
                BPM
                <input
                  type="number"
                  step="any"
                  value={project.metadata.bpm ?? ''}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v > 0) updateMetadata({ bpm: v });
                  }}
                />
              </label>
              <label>
                COURSE / 難易度
                <input
                  type="text"
                  value={project.metadata.difficulty ?? ''}
                  onChange={(e) => updateMetadata({ difficulty: e.target.value })}
                />
              </label>
              <label>
                LEVEL
                <input
                  type="text"
                  value={project.metadata.level ?? ''}
                  onChange={(e) => updateMetadata({ level: e.target.value })}
                />
              </label>
              <label>
                WAVE
                <input
                  type="text"
                  value={project.metadata.wave ?? ''}
                  placeholder="例: song.ogg"
                  onChange={(e) => updateMetadata({ wave: e.target.value || undefined })}
                />
              </label>
              <label>
                OFFSET
                <input
                  type="number"
                  step="0.001"
                  value={project.metadata.offset ?? ''}
                  placeholder="例: -1.23"
                  onChange={(e) => {
                    if (e.target.value === '') {
                      updateMetadata({ offset: undefined });
                      return;
                    }
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) updateMetadata({ offset: v });
                  }}
                />
              </label>
            </div>

            {project.diagnostics.length > 0 && (
              <div className="diag-box">
                <h4>読み込み・認識診断 ({project.diagnostics.length} 件)</h4>
                <ul>
                  {project.diagnostics.slice(0, 20).map((d, i) => (
                    <li key={i} className={`diag-${d.severity}`}>
                      [{d.code}]
                      {d.line !== undefined ? ` L${d.line}:${d.column ?? 1}` : ''} {d.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {tjaPreview && (tjaPreview.warnings.length > 0 || tjaPreview.errors.length > 0) && (
              <div className="diag-box">
                <h4>TJA変換診断 ({tjaPreview.errors.length} エラー / {tjaPreview.warnings.length} 警告)</h4>
                <ul>
                  {[...tjaPreview.errors, ...tjaPreview.warnings].slice(0, 10).map((d, i) => (
                    <li key={i} className={`diag-${d.severity}`}>
                      [{d.code}] {d.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {tjaPreview && (
              <div className="tja-preview-box">
                <h4>TJAプレビュー</h4>
                <pre className="tja-preview-pre">{tjaPreview.text.slice(0, 4000)}</pre>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
