import { lexDonscoreText } from './lexer';
import type {
  CommandLineLexToken,
  DonscoreDocument,
  DonscoreMetadata,
  MetadataField,
  ParsedCommand,
  ParsedEntry,
  ParserDiagnostic,
  RollCloseSymbol,
  RollStartToken,
  ScoreToken,
  SubMeasureTiming,
} from './types';

const METADATA_COMMANDS = new Set<string>([
  '#title',
  '#difficulty',
  '#level',
  '#genre',
  '#tab',
]);

function parseFiniteNumber(raw: string): number | null {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) {
    return null;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseStrictPositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseStrictNonNegativeInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function parseSubMeasureTiming(
  divRaw: string,
  countRaw: string,
  line: CommandLineLexToken,
  diagnostics: ParserDiagnostic[],
): SubMeasureTiming | null {
  const division = parseStrictPositiveInt(divRaw);
  const count = parseStrictNonNegativeInt(countRaw);
  if (division === null || count === null) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_NUMBER',
      message: `${line.rawName} の分割数/個数が不正です（分割数は正の整数、個数は0以上の整数）: "${line.raw}"`,
      line: line.line,
      column: 1,
      length: line.raw.length,
      raw: line.raw,
    });
    return null;
  }
  return { division, count };
}

function parseCommandLine(
  line: CommandLineLexToken,
  seenScoreLine: boolean,
  metadata: DonscoreMetadata,
  diagnostics: ParserDiagnostic[],
): ParsedEntry {
  if (METADATA_COMMANDS.has(line.name)) {
    const field = line.name.slice(1) as MetadataField;
    const value = line.rawArgs;
    metadata[field] = value;
    return {
      kind: 'metadata',
      line: line.line,
      raw: line.raw,
      field,
      value,
    };
  }

  const unknownFallback = (): ParsedEntry => ({
    kind: 'command',
    line: line.line,
    raw: line.raw,
    command: {
      commandType: 'unknown',
      name: line.rawName,
      rawArgs: line.rawArgs,
    },
  });

  switch (line.name) {
    case '#bpm': {
      if (line.args.length !== 1 && line.args.length !== 3) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_COMMAND_ARGS',
          message: `#bpm の引数の数が不正です（1個または3個が必要）: "${line.raw}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }
      const value = parseFiniteNumber(line.args[0]!);
      if (value === null || value <= 0) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_NUMBER',
          message: `#bpm の値は正の数値である必要があります: "${line.args[0]}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }
      let timing: SubMeasureTiming | undefined;
      if (line.args.length === 3) {
        const parsedTiming = parseSubMeasureTiming(
          line.args[1]!,
          line.args[2]!,
          line,
          diagnostics,
        );
        if (parsedTiming === null) {
          return unknownFallback();
        }
        timing = parsedTiming;
      } else if (!seenScoreLine && metadata.initialBpm === undefined) {
        metadata.initialBpm = value;
      }

      const command: ParsedCommand =
        timing !== undefined
          ? { commandType: 'bpm', value, timing }
          : { commandType: 'bpm', value };

      return { kind: 'command', line: line.line, raw: line.raw, command };
    }

    case '#hs': {
      if (line.args.length < 1 || line.args.length > 4) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_COMMAND_ARGS',
          message: `#hs の引数の数が不正です（1〜4個）: "${line.raw}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }
      const value = parseFiniteNumber(line.args[0]!);
      if (value === null) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_NUMBER',
          message: `#hs の値は数値である必要があります: "${line.args[0]}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }

      let branch: string | undefined;
      let timing: SubMeasureTiming | undefined;

      if (line.args.length === 1) {
        if (!seenScoreLine && metadata.initialHs === undefined) {
          metadata.initialHs = value;
        }
      } else if (line.args.length === 2) {
        branch = line.args[1]!;
      } else if (line.args.length === 3) {
        const parsedTiming = parseSubMeasureTiming(
          line.args[1]!,
          line.args[2]!,
          line,
          diagnostics,
        );
        if (parsedTiming === null) {
          return unknownFallback();
        }
        timing = parsedTiming;
      } else if (line.args.length === 4) {
        branch = line.args[1]!;
        const parsedTiming = parseSubMeasureTiming(
          line.args[2]!,
          line.args[3]!,
          line,
          diagnostics,
        );
        if (parsedTiming === null) {
          return unknownFallback();
        }
        timing = parsedTiming;
      }

      const command: ParsedCommand = {
        commandType: 'hs',
        value,
        ...(branch !== undefined ? { branch } : {}),
        ...(timing !== undefined ? { timing } : {}),
      };

      return { kind: 'command', line: line.line, raw: line.raw, command };
    }

    case '#meter': {
      if (line.args.length !== 2) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_METER',
          message: `#meter には分母・分子の2つの引数が必要です: "${line.raw}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }
      // Specification 3.5: #meter <denominator> <numerator>
      const denominator = parseStrictPositiveInt(line.args[0]!);
      const numerator = parseStrictPositiveInt(line.args[1]!);
      if (denominator === null || numerator === null) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_METER',
          message: `#meter の分母・分子は正の整数である必要があります: "${line.raw}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }
      if (!seenScoreLine && metadata.initialMeter === undefined) {
        metadata.initialMeter = { denominator, numerator };
      }
      return {
        kind: 'command',
        line: line.line,
        raw: line.raw,
        command: { commandType: 'meter', denominator, numerator },
      };
    }

    case '#beatchar': {
      if (line.args.length !== 1) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_BEATCHAR',
          message: `#beatchar には1つの正の整数引数が必要です: "${line.raw}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }
      const value = parseStrictPositiveInt(line.args[0]!);
      if (value === null) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_BEATCHAR',
          message: `#beatchar の値は正の整数である必要があります: "${line.args[0]}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }
      if (!seenScoreLine && metadata.initialBeatchar === undefined) {
        metadata.initialBeatchar = value;
      }
      return {
        kind: 'command',
        line: line.line,
        raw: line.raw,
        command: { commandType: 'beatchar', value },
      };
    }

    case '#begingogo':
    case '#endgogo': {
      const commandType = line.name === '#begingogo' ? 'begingogo' : 'endgogo';
      if (line.args.length !== 0 && line.args.length !== 2) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_COMMAND_ARGS',
          message: `${line.rawName} の引数は0個または2個（分割数 個数）である必要があります: "${line.raw}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
        return unknownFallback();
      }
      let timing: SubMeasureTiming | undefined;
      if (line.args.length === 2) {
        const parsedTiming = parseSubMeasureTiming(
          line.args[0]!,
          line.args[1]!,
          line,
          diagnostics,
        );
        if (parsedTiming === null) {
          return unknownFallback();
        }
        timing = parsedTiming;
      }
      const command: ParsedCommand =
        timing !== undefined ? { commandType, timing } : { commandType };
      return { kind: 'command', line: line.line, raw: line.raw, command };
    }

    case '#barlineoff':
    case '#barlineon':
    case '#newline': {
      const commandType = line.name.slice(1) as 'barlineoff' | 'barlineon' | 'newline';
      if (line.args.length > 0) {
        diagnostics.push({
          severity: 'warning',
          code: 'INVALID_COMMAND_ARGS',
          message: `${line.rawName} に不要な引数があります: "${line.raw}"`,
          line: line.line,
          column: 1,
          length: line.raw.length,
          raw: line.raw,
        });
      }
      return {
        kind: 'command',
        line: line.line,
        raw: line.raw,
        command: { commandType },
      };
    }

    case '#branch': {
      return {
        kind: 'command',
        line: line.line,
        raw: line.raw,
        command: {
          commandType: 'branch',
          spec: line.rawArgs.trim(),
        },
      };
    }

    default: {
      diagnostics.push({
        severity: 'warning',
        code: 'UNKNOWN_COMMAND',
        message: `未対応または未知の命令です（raw文字列として保持します）: "${line.rawName}"`,
        line: line.line,
        column: 1,
        length: line.rawName.length,
        raw: line.raw,
      });
      if (!seenScoreLine) {
        metadata.unknown.push({
          name: line.rawName,
          rawArgs: line.rawArgs,
          rawLine: line.raw,
          line: line.line,
        });
      }
      return unknownFallback();
    }
  }
}

interface ActiveRollState {
  rollId: string;
  startToken: RollStartToken;
  expectedClose: RollCloseSymbol;
}

export function parseDonscoreText(text: string): DonscoreDocument {
  const lexed = lexDonscoreText(text);
  const diagnostics: ParserDiagnostic[] = [...lexed.diagnostics];
  const metadata: DonscoreMetadata = { unknown: [] };
  const entries: ParsedEntry[] = [];

  let seenScoreLine = false;
  let activeRoll: ActiveRollState | null = null;
  let rollCounter = 0;

  for (const line of lexed.lines) {
    switch (line.kind) {
      case 'empty-line':
        entries.push({ kind: 'empty-line', line: line.line, raw: line.raw });
        break;

      case 'comment-line':
        entries.push({
          kind: 'comment',
          line: line.line,
          raw: line.raw,
          text: line.text,
        });
        break;

      case 'command-line':
        entries.push(parseCommandLine(line, seenScoreLine, metadata, diagnostics));
        break;

      case 'score-line': {
        seenScoreLine = true;
        const linkedTokens: ScoreToken[] = line.tokens.map((tok) => ({ ...tok }));

        for (const tok of linkedTokens) {
          if (tok.kind === 'roll-start') {
            if (activeRoll !== null) {
              diagnostics.push({
                severity: 'error',
                code: 'NESTED_ROLL',
                message: `直前の連打（L${activeRoll.startToken.line}:${activeRoll.startToken.column}）が閉じられる前に新しい連打が開始されました。`,
                line: tok.line,
                column: tok.column,
                length: tok.charLength,
                raw: tok.raw,
              });
            }
            rollCounter += 1;
            const rollId = `roll-${rollCounter}`;
            tok.rollId = rollId;
            activeRoll = {
              rollId,
              startToken: tok,
              expectedClose: tok.expectedClose,
            };
          } else if (tok.kind === 'roll-body') {
            if (activeRoll === null) {
              diagnostics.push({
                severity: 'warning',
                code: 'UNEXPECTED_ROLL_BODY',
                message: '連打開始記号のない位置に "=" が出現しました。',
                line: tok.line,
                column: tok.column,
                length: tok.charLength,
                raw: tok.raw,
              });
            } else {
              tok.rollId = activeRoll.rollId;
            }
          } else if (tok.kind === 'roll-end') {
            if (activeRoll === null) {
              diagnostics.push({
                severity: 'error',
                code: 'UNEXPECTED_ROLL_END',
                message: `対応する開始記号のない連打終了記号 "${tok.closeSymbol}" が出現しました。`,
                line: tok.line,
                column: tok.column,
                length: tok.charLength,
                raw: tok.raw,
              });
            } else if (tok.closeSymbol !== activeRoll.expectedClose) {
              diagnostics.push({
                severity: 'error',
                code: 'MISMATCHED_ROLL_END',
                message: `連打終了記号が一致しません（期待: "${activeRoll.expectedClose}", 実際: "${tok.closeSymbol}"）。`,
                line: tok.line,
                column: tok.column,
                length: tok.charLength,
                raw: tok.raw,
              });
              tok.rollId = activeRoll.rollId;
              activeRoll = null;
            } else {
              tok.rollId = activeRoll.rollId;
              activeRoll = null;
            }
          }
        }

        entries.push({
          kind: 'score-line',
          line: line.line,
          raw: line.raw,
          isBlankMeasure: line.isBlankMeasure,
          tokens: linkedTokens,
        });
        break;
      }
    }
  }

  if (activeRoll !== null) {
    diagnostics.push({
      severity: 'error',
      code: 'UNCLOSED_ROLL',
      message: `連打（L${activeRoll.startToken.line}:${activeRoll.startToken.column}, 開始記号 "${activeRoll.startToken.raw}"）がファイル末尾まで閉じられていません。`,
      line: activeRoll.startToken.line,
      column: activeRoll.startToken.column,
      length: activeRoll.startToken.charLength,
      raw: activeRoll.startToken.raw,
    });
  }

  return {
    originalText: text,
    metadata,
    entries,
    diagnostics,
  };
}
