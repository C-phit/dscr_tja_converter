import type {
  ChartCommand,
  ChartDiagnostic,
  ChartMeasure,
  ChartMetadata,
  ChartNote,
  ChartProject,
  ChartSourceFormat,
} from '../chart/types';
import type { DonscoreDocument, SpecialRollKind, SubMeasureTiming } from '../parser/types';
import {
  ZERO,
  addRational,
  ceilDivRational,
  compareRational,
  mulRational,
  rational,
  type Rational,
} from './rational';

export interface ResolveTimingOptions {
  sourceFormat?: ChartSourceFormat;
  originalImage?: Blob;
}

interface ActiveResolvedRoll {
  rollId: string;
  startPosition: Rational;
  type: 'roll' | 'bigRoll' | 'balloon' | 'specialRoll';
  hitCount?: number;
  specialRollKind?: SpecialRollKind;
  originalSymbol: string;
  displayRow: number;
  line: number;
  column: number;
}

function subMeasureOffset(timing: SubMeasureTiming): Rational {
  // Specification 3.7 / 3.8:
  // "division" divides a quarter note (1/4 whole note), and "count" advances by that unit.
  // Therefore offset in whole notes = count / (4 * division).
  return rational(timing.count, 4 * timing.division);
}

export function resolveDonscoreTiming(
  doc: DonscoreDocument,
  options: ResolveTimingOptions = {},
): ChartProject {
  const diagnostics: ChartDiagnostic[] = doc.diagnostics.map((d) => ({
    severity: d.severity,
    code: d.code,
    message: d.message,
    line: d.line,
    column: d.column,
  }));

  const unknownMeta: Record<string, string> = {};
  for (const u of doc.metadata.unknown) {
    unknownMeta[u.name] = u.rawArgs;
  }

  const metadata: ChartMetadata = {
    ...(doc.metadata.title !== undefined ? { title: doc.metadata.title } : {}),
    ...(doc.metadata.difficulty !== undefined ? { difficulty: doc.metadata.difficulty } : {}),
    ...(doc.metadata.level !== undefined ? { level: doc.metadata.level } : {}),
    ...(doc.metadata.genre !== undefined ? { genre: doc.metadata.genre } : {}),
    ...(doc.metadata.initialBpm !== undefined ? { bpm: doc.metadata.initialBpm } : {}),
    ...(doc.metadata.tab !== undefined ? { tab: doc.metadata.tab } : {}),
    unknown: unknownMeta,
  };

  const notes: ChartNote[] = [];
  const commands: ChartCommand[] = [];
  const measures: ChartMeasure[] = [];

  let meterDenominator = 4;
  let meterNumerator = 4;
  let beatchar = 4;
  let currentPos: Rational = ZERO;
  let displayRow = 0;
  let barlineVisible = true;

  let noteCounter = 0;
  let commandCounter = 0;
  let activeRoll: ActiveResolvedRoll | null = null;

  const nextNoteId = (): string => {
    noteCounter += 1;
    return `note-${noteCounter}`;
  };

  const nextCommandId = (): string => {
    commandCounter += 1;
    return `cmd-${commandCounter}`;
  };

  for (const entry of doc.entries) {
    if (entry.kind === 'empty-line' || entry.kind === 'comment' || entry.kind === 'metadata') {
      continue;
    }

    if (entry.kind === 'command') {
      const cmd = entry.command;
      switch (cmd.commandType) {
        case 'newline':
          // Specification 4.3: #newline affects visual displayRow only, never timing.
          displayRow += 1;
          break;

        case 'meter':
          meterDenominator = cmd.denominator;
          meterNumerator = cmd.numerator;
          commands.push({
            id: nextCommandId(),
            position: currentPos,
            payload: {
              type: 'meter',
              numerator: cmd.numerator,
              denominator: cmd.denominator,
            },
            originalText: entry.raw,
            line: entry.line,
          });
          break;

        case 'beatchar':
          beatchar = cmd.value;
          break;

        case 'bpm': {
          const pos =
            cmd.timing !== undefined
              ? addRational(currentPos, subMeasureOffset(cmd.timing))
              : currentPos;
          commands.push({
            id: nextCommandId(),
            position: pos,
            payload: { type: 'bpm', value: cmd.value },
            originalText: entry.raw,
            line: entry.line,
          });
          break;
        }

        case 'hs': {
          const pos =
            cmd.timing !== undefined
              ? addRational(currentPos, subMeasureOffset(cmd.timing))
              : currentPos;
          commands.push({
            id: nextCommandId(),
            position: pos,
            payload: { type: 'hs', value: cmd.value },
            originalText: entry.raw,
            ...(cmd.branch !== undefined ? { branch: cmd.branch } : {}),
            line: entry.line,
          });
          break;
        }

        case 'begingogo': {
          const pos =
            cmd.timing !== undefined
              ? addRational(currentPos, subMeasureOffset(cmd.timing))
              : currentPos;
          commands.push({
            id: nextCommandId(),
            position: pos,
            payload: { type: 'gogostart' },
            originalText: entry.raw,
            line: entry.line,
          });
          break;
        }

        case 'endgogo': {
          const pos =
            cmd.timing !== undefined
              ? addRational(currentPos, subMeasureOffset(cmd.timing))
              : currentPos;
          commands.push({
            id: nextCommandId(),
            position: pos,
            payload: { type: 'gogoend' },
            originalText: entry.raw,
            line: entry.line,
          });
          break;
        }

        case 'barlineoff':
          barlineVisible = false;
          commands.push({
            id: nextCommandId(),
            position: currentPos,
            payload: { type: 'barlineoff' },
            originalText: entry.raw,
            line: entry.line,
          });
          break;

        case 'barlineon':
          barlineVisible = true;
          commands.push({
            id: nextCommandId(),
            position: currentPos,
            payload: { type: 'barlineon' },
            originalText: entry.raw,
            line: entry.line,
          });
          break;

        case 'branch':
          commands.push({
            id: nextCommandId(),
            position: currentPos,
            payload: { type: 'branch', spec: cmd.spec },
            originalText: entry.raw,
            line: entry.line,
          });
          break;

        case 'unknown':
          commands.push({
            id: nextCommandId(),
            position: currentPos,
            payload: {
              type: 'unknown',
              name: cmd.name,
              rawArgs: cmd.rawArgs,
            },
            originalText: entry.raw,
            line: entry.line,
          });
          break;
      }
      continue;
    }

    // entry.kind === 'score-line'
    const measureDuration = rational(meterNumerator, meterDenominator);
    const charDuration = rational(1, meterDenominator * beatchar);

    if (entry.isBlankMeasure) {
      const endPos = addRational(currentPos, measureDuration);
      measures.push({
        index: measures.length,
        numerator: meterNumerator,
        denominator: meterDenominator,
        startPosition: currentPos,
        endPosition: endPos,
        displayRow,
        barlineVisible,
      });
      currentPos = endPos;
      continue;
    }

    let lineOffset: Rational = ZERO;

    for (const tok of entry.tokens) {
      const tokenPos = addRational(currentPos, lineOffset);

      switch (tok.kind) {
        case 'rest':
          lineOffset = addRational(lineOffset, charDuration);
          break;

        case 'note':
          notes.push({
            id: nextNoteId(),
            position: tokenPos,
            type: tok.noteType,
            originalSymbol: tok.symbol,
            displayRow,
            source: {
              kind: 'text',
              line: tok.line,
              column: tok.column,
            },
          });
          lineOffset = addRational(lineOffset, charDuration);
          break;

        case 'roll-start': {
          activeRoll = {
            rollId: tok.rollId ?? nextNoteId(),
            startPosition: tokenPos,
            type: tok.rollType,
            ...(tok.hitCount !== undefined ? { hitCount: tok.hitCount } : {}),
            ...(tok.specialKind !== undefined ? { specialRollKind: tok.specialKind } : {}),
            originalSymbol: tok.raw,
            displayRow,
            line: tok.line,
            column: tok.column,
          };
          lineOffset = addRational(
            lineOffset,
            mulRational(charDuration, rational(tok.charLength, 1)),
          );
          break;
        }

        case 'roll-body':
          lineOffset = addRational(lineOffset, charDuration);
          break;

        case 'roll-end': {
          // Confirmed specification: roll end position is endOffset + 1 character
          const endPos = addRational(tokenPos, charDuration);
          if (activeRoll !== null) {
            if (compareRational(endPos, activeRoll.startPosition) <= 0) {
              diagnostics.push({
                severity: 'error',
                code: 'INVALID_ROLL_END_POSITION',
                message: '連打の終了位置が開始位置以前になっています。',
                line: tok.line,
                column: tok.column,
                position: endPos,
              });
            } else {
              notes.push({
                id: nextNoteId(),
                position: activeRoll.startPosition,
                endPosition: endPos,
                type: activeRoll.type,
                ...(activeRoll.hitCount !== undefined
                  ? { hitCount: activeRoll.hitCount }
                  : {}),
                ...(activeRoll.specialRollKind !== undefined
                  ? { specialRollKind: activeRoll.specialRollKind }
                  : {}),
                originalSymbol: activeRoll.originalSymbol,
                displayRow: activeRoll.displayRow,
                source: {
                  kind: 'text',
                  line: activeRoll.line,
                  column: activeRoll.column,
                },
              });
            }
            activeRoll = null;
          }
          lineOffset = addRational(lineOffset, charDuration);
          break;
        }

        case 'triplet': {
          // Confirmed specification: 3___ spans 4 / beatchar beats (= 4 * charDuration),
          // divided evenly into 3 slots.
          const tripletDuration = rational(4, meterDenominator * beatchar);
          const slotDuration = rational(4, 3 * meterDenominator * beatchar);

          for (let k = 0; k < 3; k++) {
            const slot = tok.slots[k]!;
            if (slot.kind === 'note' && slot.noteType !== undefined) {
              const slotPos = addRational(
                tokenPos,
                mulRational(slotDuration, rational(k, 1)),
              );
              notes.push({
                id: nextNoteId(),
                position: slotPos,
                type: slot.noteType,
                originalSymbol: slot.symbol,
                displayRow,
                source: {
                  kind: 'text',
                  line: tok.line,
                  column: tok.column + 1 + k,
                },
              });
            }
          }

          lineOffset = addRational(lineOffset, tripletDuration);
          break;
        }

        case 'unknown':
          lineOffset = addRational(
            lineOffset,
            mulRational(charDuration, rational(tok.charLength, 1)),
          );
          break;
      }
    }

    const measureCount = Math.max(1, ceilDivRational(lineOffset, measureDuration));
    for (let m = 0; m < measureCount; m++) {
      const startPos = currentPos;
      const endPos = addRational(currentPos, measureDuration);
      measures.push({
        index: measures.length,
        numerator: meterNumerator,
        denominator: meterDenominator,
        startPosition: startPos,
        endPosition: endPos,
        displayRow,
        barlineVisible,
      });
      currentPos = endPos;
    }
  }

  // Stable sort notes and commands by position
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
      originalText: doc.originalText,
      ...(options.originalImage !== undefined
        ? { originalImage: options.originalImage }
        : {}),
      sourceFormat: options.sourceFormat ?? 'donscore-txt',
    },
  };
}
