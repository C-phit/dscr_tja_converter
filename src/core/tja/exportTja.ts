import type { ChartCommand, ChartMeasure, ChartNote, ChartProject } from '../chart/types';
import {
  ZERO,
  addRational,
  compareRational,
  divRational,
  equalsRational,
  lcm,
  rational,
  subRational,
  type Rational,
} from '../timing/rational';
import type { ExportTjaOptions, ExportTjaResult, TjaDiagnostic } from './types';

interface NotePointEvent {
  position: Rational;
  tjaChar: string;
  priority: number; // 0 for roll end '8', 1 for note start
  sourceNote: ChartNote;
}

const MAX_MEASURE_DIVISIONS = 4096;

function mapDifficultyToCourse(difficulty?: string): { course?: string; warning?: string } {
  if (difficulty === undefined || difficulty.trim() === '') {
    return {};
  }
  const d = difficulty.trim();
  const lower = d.toLowerCase();
  if (d === 'おに' || lower === 'oni') return { course: 'Oni' };
  if (d === 'むずかしい' || lower === 'hard') return { course: 'Hard' };
  if (d === 'ふつう' || lower === 'normal') return { course: 'Normal' };
  if (d === 'かんたん' || lower === 'easy') return { course: 'Easy' };
  if (d === '裏' || d === 'おに(裏)' || d === 'おに裏' || lower === 'edit' || lower === 'ura') {
    return { course: 'Edit' };
  }
  return {
    course: d,
    warning: `難易度 "${d}" は標準TJA COURSE名に一致しないためそのまま出力しました。`,
  };
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(n);
}

function findInitialBpm(project: ChartProject): number | undefined {
  if (project.metadata.bpm !== undefined) {
    return project.metadata.bpm;
  }
  const firstBpm = project.commands.find((c) => c.payload.type === 'bpm');
  if (firstBpm && firstBpm.payload.type === 'bpm') {
    return firstBpm.payload.value;
  }
  return undefined;
}

function formatCommandLine(cmd: ChartCommand, warnings: TjaDiagnostic[]): string | null {
  switch (cmd.payload.type) {
    case 'bpm':
      return `#BPMCHANGE ${formatNumber(cmd.payload.value)}`;
    case 'hs':
      if (cmd.branch !== undefined) {
        warnings.push({
          severity: 'warning',
          code: 'UNSUPPORTED_BRANCH_HS',
          message: `分岐指定付きHS命令（branch="${cmd.branch}"）は通常#SCROLLとして出力しました。`,
          line: cmd.line,
          position: cmd.position,
        });
      }
      return `#SCROLL ${formatNumber(cmd.payload.value)}`;
    case 'meter':
      return `#MEASURE ${cmd.payload.numerator}/${cmd.payload.denominator}`;
    case 'gogostart':
      return '#GOGOSTART';
    case 'gogoend':
      return '#GOGOEND';
    case 'barlineoff':
      return '#BARLINEOFF';
    case 'barlineon':
      return '#BARLINEON';
    case 'branch':
      warnings.push({
        severity: 'warning',
        code: 'UNSUPPORTED_BRANCH',
        message: `譜面分岐命令 (#branch ${cmd.payload.spec}) はTJA自動変換未対応のためコメントとして保持しました。`,
        line: cmd.line,
        position: cmd.position,
      });
      return `// [preserved] ${cmd.originalText ?? `#branch ${cmd.payload.spec}`}`;
    case 'unknown':
      warnings.push({
        severity: 'warning',
        code: 'UNSUPPORTED_COMMAND',
        message: `未対応命令 (${cmd.payload.name}) はコメントとして保持しました。`,
        line: cmd.line,
        position: cmd.position,
      });
      return `// [preserved] ${cmd.originalText ?? `${cmd.payload.name} ${cmd.payload.rawArgs}`.trim()}`;
  }
}

export function exportChartToTja(
  project: ChartProject,
  options: ExportTjaOptions = {},
): ExportTjaResult {
  const warnings: TjaDiagnostic[] = [];
  const errors: TjaDiagnostic[] = [];
  const eol = options.lineEnding ?? '\r\n';
  const overrides = options.headerOverrides ?? {};

  // 1. Expand notes into point events & collect BALLOON hit counts
  const noteEvents: NotePointEvent[] = [];
  const balloonCounts: number[] = [];

  for (const note of project.notes) {
    switch (note.type) {
      case 'don':
        noteEvents.push({ position: note.position, tjaChar: '1', priority: 1, sourceNote: note });
        break;
      case 'ka':
        noteEvents.push({ position: note.position, tjaChar: '2', priority: 1, sourceNote: note });
        break;
      case 'bigDon':
        noteEvents.push({ position: note.position, tjaChar: '3', priority: 1, sourceNote: note });
        break;
      case 'bigKa':
        noteEvents.push({ position: note.position, tjaChar: '4', priority: 1, sourceNote: note });
        break;
      case 'bomb':
        warnings.push({
          severity: 'warning',
          code: 'UNSUPPORTED_BOMB_NOTE',
          message: '爆弾音符 (B) はTJAで直接表現できないため変換対象から除外しました。',
          line: note.source?.line,
          position: note.position,
        });
        break;
      case 'roll':
        noteEvents.push({ position: note.position, tjaChar: '5', priority: 1, sourceNote: note });
        if (note.endPosition !== undefined) {
          noteEvents.push({
            position: note.endPosition,
            tjaChar: '8',
            priority: 0,
            sourceNote: note,
          });
        } else {
          errors.push({
            severity: 'error',
            code: 'MISSING_ROLL_END',
            message: '黄色連打の終了位置が設定されていません。',
            position: note.position,
          });
        }
        break;
      case 'bigRoll':
        noteEvents.push({ position: note.position, tjaChar: '6', priority: 1, sourceNote: note });
        if (note.endPosition !== undefined) {
          noteEvents.push({
            position: note.endPosition,
            tjaChar: '8',
            priority: 0,
            sourceNote: note,
          });
        } else {
          errors.push({
            severity: 'error',
            code: 'MISSING_ROLL_END',
            message: '大連打の終了位置が設定されていません。',
            position: note.position,
          });
        }
        break;
      case 'balloon':
        noteEvents.push({ position: note.position, tjaChar: '7', priority: 1, sourceNote: note });
        balloonCounts.push(note.hitCount ?? 1);
        if (note.endPosition !== undefined) {
          noteEvents.push({
            position: note.endPosition,
            tjaChar: '8',
            priority: 0,
            sourceNote: note,
          });
        } else {
          errors.push({
            severity: 'error',
            code: 'MISSING_ROLL_END',
            message: '風船の終了位置が設定されていません。',
            position: note.position,
          });
        }
        break;
      case 'specialRoll':
        warnings.push({
          severity: 'warning',
          code: 'SPECIAL_ROLL_MAPPED',
          message: `特殊連打 ([${note.specialRollKind ?? '?'}]) を TJA 音符 9（くす玉/芋）として出力しました。`,
          line: note.source?.line,
          position: note.position,
        });
        noteEvents.push({ position: note.position, tjaChar: '9', priority: 1, sourceNote: note });
        balloonCounts.push(note.hitCount ?? 1);
        if (note.endPosition !== undefined) {
          noteEvents.push({
            position: note.endPosition,
            tjaChar: '8',
            priority: 0,
            sourceNote: note,
          });
        } else {
          errors.push({
            severity: 'error',
            code: 'MISSING_ROLL_END',
            message: '特殊連打の終了位置が設定されていません。',
            position: note.position,
          });
        }
        break;
    }
  }

  // 2. Build headers (Specification 6.2: never fabricate missing values)
  const headerLines: string[] = [];
  const title = overrides.title ?? project.metadata.title;
  const subtitle = overrides.subtitle ?? project.metadata.subtitle;
  const initialBpm = overrides.bpm ?? findInitialBpm(project);
  const wave = overrides.wave ?? project.metadata.wave;
  const offset = overrides.offset ?? project.metadata.offset;
  const level = overrides.level ?? project.metadata.level;

  let course = overrides.course;
  if (course === undefined) {
    const mapped = mapDifficultyToCourse(project.metadata.difficulty);
    course = mapped.course;
    if (mapped.warning !== undefined) {
      warnings.push({
        severity: 'warning',
        code: 'UNKNOWN_COURSE_NAME',
        message: mapped.warning,
      });
    }
  }

  if (title !== undefined) {
    headerLines.push(`TITLE:${title}`);
  } else {
    warnings.push({
      severity: 'warning',
      code: 'MISSING_HEADER_TITLE',
      message: 'TITLE が未設定です。必要に応じて入力してください。',
    });
  }
  if (subtitle !== undefined) headerLines.push(`SUBTITLE:${subtitle}`);
  if (initialBpm !== undefined) {
    headerLines.push(`BPM:${formatNumber(initialBpm)}`);
  } else {
    warnings.push({
      severity: 'warning',
      code: 'MISSING_HEADER_BPM',
      message: 'BPM が未設定です。必要に応じて入力してください。',
    });
  }
  if (wave !== undefined) headerLines.push(`WAVE:${wave}`);
  if (offset !== undefined) headerLines.push(`OFFSET:${formatNumber(offset)}`);
  if (course !== undefined) headerLines.push(`COURSE:${course}`);
  if (level !== undefined) headerLines.push(`LEVEL:${level}`);
  if (balloonCounts.length > 0) {
    headerLines.push(`BALLOON:${balloonCounts.join(',')}`);
  }

  // 3. Prepare measures list (append a trailing measure if any note/roll-end falls at or after the final measure end)
  const measures: ChartMeasure[] = [...project.measures];
  const maxEventPos = noteEvents.reduce<Rational>(
    (acc, ev) => (compareRational(ev.position, acc) > 0 ? ev.position : acc),
    ZERO,
  );
  if (measures.length === 0) {
    measures.push({
      index: 0,
      numerator: 4,
      denominator: 4,
      startPosition: ZERO,
      endPosition: rational(1, 1),
      displayRow: 0,
      barlineVisible: true,
    });
  }
  while (compareRational(maxEventPos, measures[measures.length - 1]!.endPosition) >= 0) {
    const last = measures[measures.length - 1]!;
    const dur = subRational(last.endPosition, last.startPosition);
    measures.push({
      index: measures.length,
      numerator: last.numerator,
      denominator: last.denominator,
      startPosition: last.endPosition,
      endPosition: addRational(last.endPosition, dur),
      displayRow: last.displayRow,
      barlineVisible: last.barlineVisible,
    });
  }

  // 4. Emit #START ... #END body
  const bodyLines: string[] = ['#START'];

  let currentMeterNum = 4;
  let currentMeterDen = 4;
  let currentBpm = initialBpm;
  let currentHs = 1;
  let currentBarlineVisible = true;
  let isFirstMeasure = true;

  for (const measure of measures) {
    const mStart = measure.startPosition;
    const mEnd = measure.endPosition;
    const mDuration = subRational(mEnd, mStart);

    // Emit #MEASURE when meter changes
    if (measure.numerator !== currentMeterNum || measure.denominator !== currentMeterDen) {
      bodyLines.push(`#MEASURE ${measure.numerator}/${measure.denominator}`);
      currentMeterNum = measure.numerator;
      currentMeterDen = measure.denominator;
    }

    // Collect note events inside [mStart, mEnd)
    const mNotes = noteEvents.filter(
      (ev) => compareRational(ev.position, mStart) >= 0 && compareRational(ev.position, mEnd) < 0,
    );

    // Collect commands inside [mStart, mEnd)
    const mCommands = project.commands.filter(
      (cmd) =>
        cmd.payload.type !== 'meter' &&
        compareRational(cmd.position, mStart) >= 0 &&
        compareRational(cmd.position, mEnd) < 0,
    );

    // Separate commands at measure start (pos === mStart) vs sub-measure
    const headCommands: ChartCommand[] = [];
    const subCommands: ChartCommand[] = [];
    for (const cmd of mCommands) {
      if (equalsRational(cmd.position, mStart)) {
        headCommands.push(cmd);
      } else {
        subCommands.push(cmd);
      }
    }

    // Emit head commands (skip redundant initial BPM / HS / barlineon at measure 0)
    for (const cmd of headCommands) {
      if (cmd.payload.type === 'bpm') {
        if (isFirstMeasure && currentBpm === cmd.payload.value) {
          continue;
        }
        currentBpm = cmd.payload.value;
      } else if (cmd.payload.type === 'hs') {
        if (isFirstMeasure && currentHs === cmd.payload.value && cmd.branch === undefined) {
          continue;
        }
        currentHs = cmd.payload.value;
      } else if (cmd.payload.type === 'barlineoff') {
        if (!currentBarlineVisible) continue;
        currentBarlineVisible = false;
      } else if (cmd.payload.type === 'barlineon') {
        if (currentBarlineVisible) continue;
        currentBarlineVisible = true;
      }

      const formatted = formatCommandLine(cmd, warnings);
      if (formatted !== null) {
        bodyLines.push(formatted);
      }
    }

    isFirstMeasure = false;

    // If no notes and no sub-measure commands, emit empty measure ","
    if (mNotes.length === 0 && subCommands.length === 0) {
      bodyLines.push(',');
      continue;
    }

    // Compute exact measure division N = LCM of all relative ratio denominators
    let divisions = 1;
    const allPositions: Rational[] = [
      ...mNotes.map((n) => n.position),
      ...subCommands.map((c) => c.position),
    ];

    for (const pos of allPositions) {
      const rel = subRational(pos, mStart);
      const ratio = divRational(rel, mDuration);
      const nextDiv = lcm(divisions, ratio.denominator);
      if (nextDiv > MAX_MEASURE_DIVISIONS) {
        warnings.push({
          severity: 'warning',
          code: 'HIGH_MEASURE_DIVISION',
          message: `小節 ${measure.index + 1} の分割数が ${nextDiv} と非常に大きくなっています（最大推奨 ${MAX_MEASURE_DIVISIONS}）。`,
          position: mStart,
        });
        divisions = MAX_MEASURE_DIVISIONS;
        break;
      }
      divisions = nextDiv;
    }

    // Build slot array of length `divisions`
    const slots = new Array<string>(divisions).fill('0');

    // Place notes into slots (sort by priority so roll-end '8' is checked before note start)
    const sortedNotes = [...mNotes].sort((a, b) => {
      const cmp = compareRational(a.position, b.position);
      if (cmp !== 0) return cmp;
      return a.priority - b.priority;
    });

    for (const ev of sortedNotes) {
      const rel = subRational(ev.position, mStart);
      const ratio = divRational(rel, mDuration);
      const slotIndex = Math.round((ratio.numerator * divisions) / ratio.denominator);
      const safeIndex = Math.min(divisions - 1, Math.max(0, slotIndex));

      if (slots[safeIndex] !== '0') {
        warnings.push({
          severity: 'warning',
          code: 'NOTE_SLOT_COLLISION',
          message: `小節 ${measure.index + 1} のスロット ${safeIndex}/${divisions} で音符 "${slots[safeIndex]}" と "${ev.tjaChar}" が衝突しました。`,
          position: ev.position,
        });
      }
      slots[safeIndex] = ev.tjaChar;
    }

    // Map sub-measure commands to slot indices
    const commandsBeforeSlot = new Map<number, string[]>();
    for (const cmd of subCommands) {
      if (cmd.payload.type === 'bpm') currentBpm = cmd.payload.value;
      if (cmd.payload.type === 'hs') currentHs = cmd.payload.value;
      if (cmd.payload.type === 'barlineoff') currentBarlineVisible = false;
      if (cmd.payload.type === 'barlineon') currentBarlineVisible = true;

      const formatted = formatCommandLine(cmd, warnings);
      if (formatted === null) continue;

      const rel = subRational(cmd.position, mStart);
      const ratio = divRational(rel, mDuration);
      const slotIndex = Math.round((ratio.numerator * divisions) / ratio.denominator);
      const safeIndex = Math.min(divisions - 1, Math.max(0, slotIndex));
      const list = commandsBeforeSlot.get(safeIndex) ?? [];
      list.push(formatted);
      commandsBeforeSlot.set(safeIndex, list);
    }

    // Emit measure slots, splitting lines where sub-measure commands occur
    let segment = '';
    for (let s = 0; s < divisions; s++) {
      const cmds = commandsBeforeSlot.get(s);
      if (cmds && cmds.length > 0) {
        if (segment.length > 0) {
          bodyLines.push(segment);
          segment = '';
        }
        for (const line of cmds) {
          bodyLines.push(line);
        }
      }
      segment += slots[s]!;
    }
    bodyLines.push(`${segment},`);
  }

  // Emit any trailing commands positioned at or after the final measure end (e.g., final #GOGOEND)
  const finalEnd = measures[measures.length - 1]!.endPosition;
  const trailingCommands = project.commands.filter(
    (cmd) =>
      cmd.payload.type !== 'meter' && compareRational(cmd.position, finalEnd) >= 0,
  );
  for (const cmd of trailingCommands) {
    const formatted = formatCommandLine(cmd, warnings);
    if (formatted !== null) {
      bodyLines.push(formatted);
    }
  }

  bodyLines.push('#END');

  const allLines = [...headerLines, '', ...bodyLines];
  return {
    text: allLines.join(eol) + eol,
    warnings,
    errors,
  };
}
