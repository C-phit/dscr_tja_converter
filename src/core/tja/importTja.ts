import type {
  ChartCommand,
  ChartCommandPayload,
  ChartDiagnostic,
  ChartMeasure,
  ChartMetadata,
  ChartNote,
  ChartProject,
} from '../chart/types';
import {
  ZERO,
  addRational,
  compareRational,
  mulRational,
  rational,
  type Rational,
} from '../timing/rational';

interface PendingMeasureCommand {
  digitIndex: number;
  payload: ChartCommandPayload;
  raw: string;
  line: number;
}

interface ActiveTjaRoll {
  type: 'roll' | 'bigRoll' | 'balloon' | 'specialRoll';
  startPosition: Rational;
  hitCount?: number;
  originalSymbol: string;
  line: number;
}

function stripLineComment(line: string): string {
  const idx = line.indexOf('//');
  return idx >= 0 ? line.slice(0, idx) : line;
}

function parseFiniteFloat(raw: string): number | null {
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : null;
}

export function importTjaToChart(tjaText: string): ChartProject {
  const lines = tjaText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const diagnostics: ChartDiagnostic[] = [];

  const metadata: ChartMetadata = { unknown: {} };
  const balloonQueue: number[] = [];

  const notes: ChartNote[] = [];
  const commands: ChartCommand[] = [];
  const measures: ChartMeasure[] = [];

  let inChart = false;
  let meterNum = 4;
  let meterDen = 4;
  let barlineVisible = true;
  let currentPos: Rational = ZERO;

  let noteCounter = 0;
  let commandCounter = 0;
  let activeRoll: ActiveTjaRoll | null = null;

  const nextNoteId = (): string => {
    noteCounter += 1;
    return `tja-note-${noteCounter}`;
  };

  const nextCommandId = (): string => {
    commandCounter += 1;
    return `tja-cmd-${commandCounter}`;
  };

  let currentDigits: Array<{ ch: string; line: number }> = [];
  let currentPendingCommands: PendingMeasureCommand[] = [];

  const flushMeasure = () => {
    const mStart = currentPos;
    const mDuration = rational(meterNum, meterDen);
    const mEnd = addRational(mStart, mDuration);
    const totalDigits = currentDigits.length;

    const indexToPos = (idx: number): Rational => {
      if (totalDigits === 0 || idx <= 0) return mStart;
      if (idx >= totalDigits) return mEnd;
      return addRational(mStart, mulRational(mDuration, rational(idx, totalDigits)));
    };

    for (const pc of currentPendingCommands) {
      commands.push({
        id: nextCommandId(),
        position: indexToPos(pc.digitIndex),
        payload: pc.payload,
        originalText: pc.raw,
        line: pc.line,
      });
    }

    for (let i = 0; i < totalDigits; i++) {
      const { ch, line } = currentDigits[i]!;
      const pos = indexToPos(i);

      switch (ch) {
        case '0':
          break;
        case '1':
          notes.push({
            id: nextNoteId(),
            position: pos,
            type: 'don',
            originalSymbol: '1',
            source: { kind: 'tja', line },
          });
          break;
        case '2':
          notes.push({
            id: nextNoteId(),
            position: pos,
            type: 'ka',
            originalSymbol: '2',
            source: { kind: 'tja', line },
          });
          break;
        case '3':
          notes.push({
            id: nextNoteId(),
            position: pos,
            type: 'bigDon',
            originalSymbol: '3',
            source: { kind: 'tja', line },
          });
          break;
        case '4':
          notes.push({
            id: nextNoteId(),
            position: pos,
            type: 'bigKa',
            originalSymbol: '4',
            source: { kind: 'tja', line },
          });
          break;
        case '5':
          activeRoll = {
            type: 'roll',
            startPosition: pos,
            originalSymbol: '5',
            line,
          };
          break;
        case '6':
          activeRoll = {
            type: 'bigRoll',
            startPosition: pos,
            originalSymbol: '6',
            line,
          };
          break;
        case '7': {
          const hitCount = balloonQueue.shift();
          activeRoll = {
            type: 'balloon',
            startPosition: pos,
            ...(hitCount !== undefined ? { hitCount } : {}),
            originalSymbol: '7',
            line,
          };
          break;
        }
        case '9': {
          const hitCount = balloonQueue.shift();
          activeRoll = {
            type: 'specialRoll',
            startPosition: pos,
            ...(hitCount !== undefined ? { hitCount } : {}),
            originalSymbol: '9',
            line,
          };
          break;
        }
        case '8': {
          if (activeRoll === null) {
            diagnostics.push({
              severity: 'warning',
              code: 'TJA_UNEXPECTED_ROLL_END',
              message: '開始のない連打終了 (8) が検出されました。',
              line,
              position: pos,
            });
          } else {
            notes.push({
              id: nextNoteId(),
              position: activeRoll.startPosition,
              endPosition: pos,
              type: activeRoll.type,
              ...(activeRoll.hitCount !== undefined ? { hitCount: activeRoll.hitCount } : {}),
              originalSymbol: activeRoll.originalSymbol,
              source: { kind: 'tja', line: activeRoll.line },
            });
            activeRoll = null;
          }
          break;
        }
        default:
          diagnostics.push({
            severity: 'warning',
            code: 'TJA_UNKNOWN_NOTE',
            message: `未知のTJA音符記号です: "${ch}"`,
            line,
            position: pos,
          });
          break;
      }
    }

    measures.push({
      index: measures.length,
      numerator: meterNum,
      denominator: meterDen,
      startPosition: mStart,
      endPosition: mEnd,
      displayRow: 0,
      barlineVisible,
    });

    currentPos = mEnd;
    currentDigits = [];
    currentPendingCommands = [];
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const rawLine = lines[idx]!;
    const stripped = stripLineComment(rawLine).trim();

    if (stripped.length === 0) {
      continue;
    }

    if (!inChart) {
      if (stripped.toUpperCase().startsWith('#START')) {
        inChart = true;
        if (metadata.bpm !== undefined) {
          commands.push({
            id: nextCommandId(),
            position: ZERO,
            payload: { type: 'bpm', value: metadata.bpm },
            originalText: `BPM:${metadata.bpm}`,
          });
        }
        continue;
      }

      const colonIdx = stripped.indexOf(':');
      if (colonIdx > 0) {
        const key = stripped.slice(0, colonIdx).trim().toUpperCase();
        const val = stripped.slice(colonIdx + 1).trim();

        switch (key) {
          case 'TITLE':
            metadata.title = val;
            break;
          case 'SUBTITLE':
            metadata.subtitle = val;
            break;
          case 'BPM': {
            const bpm = parseFiniteFloat(val);
            if (bpm !== null && bpm > 0) {
              metadata.bpm = bpm;
            } else {
              diagnostics.push({
                severity: 'error',
                code: 'TJA_INVALID_BPM',
                message: `BPM ヘッダーの値が不正です: "${val}"`,
                line: lineNum,
              });
            }
            break;
          }
          case 'WAVE':
            metadata.wave = val;
            break;
          case 'OFFSET': {
            const offset = parseFiniteFloat(val);
            if (offset !== null) {
              metadata.offset = offset;
            }
            break;
          }
          case 'COURSE':
            metadata.difficulty = val;
            break;
          case 'LEVEL':
            metadata.level = val;
            break;
          case 'BALLOON':
            if (val.length > 0) {
              for (const part of val.split(',')) {
                const trimmed = part.trim();
                if (trimmed.length === 0) continue;
                const n = Number.parseInt(trimmed, 10);
                if (Number.isInteger(n) && n > 0) {
                  balloonQueue.push(n);
                } else {
                  diagnostics.push({
                    severity: 'warning',
                    code: 'TJA_INVALID_BALLOON',
                    message: `BALLOON の打数が不正です: "${trimmed}"`,
                    line: lineNum,
                  });
                }
              }
            }
            break;
          default:
            metadata.unknown[key] = val;
            break;
        }
      }
      continue;
    }

    // Inside #START ... #END
    if (stripped.startsWith('#')) {
      const upper = stripped.toUpperCase();
      if (upper.startsWith('#END')) {
        // Flush any remaining trailing commands at currentPos
        for (const pc of currentPendingCommands) {
          commands.push({
            id: nextCommandId(),
            position: currentPos,
            payload: pc.payload,
            originalText: pc.raw,
            line: pc.line,
          });
        }
        currentPendingCommands = [];
        inChart = false;
        break;
      }

      if (upper.startsWith('#BPMCHANGE')) {
        const arg = stripped.slice('#BPMCHANGE'.length).trim();
        const val = parseFiniteFloat(arg);
        if (val !== null && val > 0) {
          currentPendingCommands.push({
            digitIndex: currentDigits.length,
            payload: { type: 'bpm', value: val },
            raw: stripped,
            line: lineNum,
          });
        } else {
          diagnostics.push({
            severity: 'error',
            code: 'TJA_INVALID_BPMCHANGE',
            message: `#BPMCHANGE の値が不正です: "${stripped}"`,
            line: lineNum,
          });
        }
        continue;
      }

      if (upper.startsWith('#SCROLL')) {
        const arg = stripped.slice('#SCROLL'.length).trim();
        const val = parseFiniteFloat(arg);
        if (val !== null) {
          currentPendingCommands.push({
            digitIndex: currentDigits.length,
            payload: { type: 'hs', value: val },
            raw: stripped,
            line: lineNum,
          });
        } else {
          diagnostics.push({
            severity: 'error',
            code: 'TJA_INVALID_SCROLL',
            message: `#SCROLL の値が不正です: "${stripped}"`,
            line: lineNum,
          });
        }
        continue;
      }

      if (upper.startsWith('#MEASURE')) {
        const arg = stripped.slice('#MEASURE'.length).trim();
        const match = /^(\d+)\s*\/\s*(\d+)$/.exec(arg);
        if (match) {
          const num = Number.parseInt(match[1]!, 10);
          const den = Number.parseInt(match[2]!, 10);
          if (num > 0 && den > 0) {
            meterNum = num;
            meterDen = den;
            currentPendingCommands.push({
              digitIndex: currentDigits.length,
              payload: { type: 'meter', numerator: num, denominator: den },
              raw: stripped,
              line: lineNum,
            });
            continue;
          }
        }
        diagnostics.push({
          severity: 'error',
          code: 'TJA_INVALID_MEASURE',
          message: `#MEASURE の値が不正です: "${stripped}"`,
          line: lineNum,
        });
        continue;
      }

      if (upper === '#GOGOSTART') {
        currentPendingCommands.push({
          digitIndex: currentDigits.length,
          payload: { type: 'gogostart' },
          raw: stripped,
          line: lineNum,
        });
        continue;
      }

      if (upper === '#GOGOEND') {
        currentPendingCommands.push({
          digitIndex: currentDigits.length,
          payload: { type: 'gogoend' },
          raw: stripped,
          line: lineNum,
        });
        continue;
      }

      if (upper === '#BARLINEOFF') {
        barlineVisible = false;
        currentPendingCommands.push({
          digitIndex: currentDigits.length,
          payload: { type: 'barlineoff' },
          raw: stripped,
          line: lineNum,
        });
        continue;
      }

      if (upper === '#BARLINEON') {
        barlineVisible = true;
        currentPendingCommands.push({
          digitIndex: currentDigits.length,
          payload: { type: 'barlineon' },
          raw: stripped,
          line: lineNum,
        });
        continue;
      }

      // Unknown TJA command: preserve
      const parts = stripped.split(/\s+/);
      currentPendingCommands.push({
        digitIndex: currentDigits.length,
        payload: {
          type: 'unknown',
          name: parts[0] ?? stripped,
          rawArgs: parts.slice(1).join(' '),
        },
        raw: stripped,
        line: lineNum,
      });
      continue;
    }

    // Measure data line
    for (let i = 0; i < stripped.length; i++) {
      const ch = stripped[i]!;
      if (ch === ' ' || ch === '\t') continue;
      if (ch === ',') {
        flushMeasure();
      } else {
        currentDigits.push({ ch, line: lineNum });
      }
    }
  }

  const unclosedRoll = activeRoll as ActiveTjaRoll | null;
  if (unclosedRoll !== null) {
    diagnostics.push({
      severity: 'error',
      code: 'TJA_UNCLOSED_ROLL',
      message: 'TJA内に閉じられていない連打があります。',
      line: unclosedRoll.line,
      position: unclosedRoll.startPosition,
    });
  }

  notes.sort((a, b) => compareRational(a.position, b.position));
  commands.sort((a, b) => compareRational(a.position, b.position));

  return {
    version: 1,
    metadata,
    notes,
    commands,
    measures,
    diagnostics,
    sourceData: {
      originalText: tjaText,
      sourceFormat: 'tja',
    },
  };
}
