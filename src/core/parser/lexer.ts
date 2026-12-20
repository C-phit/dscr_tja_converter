import type {
  LexResult,
  LexedLine,
  NormalNoteType,
  NoteSymbol,
  ParserDiagnostic,
  RollCloseSymbol,
  ScoreToken,
  SpecialRollKind,
  TripletSlot,
} from './types';

const NOTE_SYMBOL_MAP: Record<NoteSymbol, NormalNoteType> = {
  o: 'don',
  c: 'don',
  x: 'ka',
  O: 'bigDon',
  C: 'bigDon',
  X: 'bigKa',
  B: 'bomb',
};

const SPECIAL_ROLL_KINDS = new Set<string>(['k', 'p', 'b', 'd']);

function isNoteSymbol(ch: string): ch is NoteSymbol {
  return Object.prototype.hasOwnProperty.call(NOTE_SYMBOL_MAP, ch);
}

function isRollCloseSymbol(ch: string): ch is RollCloseSymbol {
  return ch === '>' || ch === ')' || ch === ']';
}

function splitLinesPreservingOrder(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

function lexScoreLine(
  raw: string,
  lineNumber: number,
  diagnostics: ParserDiagnostic[],
): ScoreToken[] {
  const tokens: ScoreToken[] = [];
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i]!;
    const column = i + 1;

    if (ch === ' ') {
      tokens.push({
        kind: 'rest',
        line: lineNumber,
        column,
        offset: i,
        charLength: 1,
        raw: ch,
      });
      i += 1;
      continue;
    }

    if (isNoteSymbol(ch)) {
      tokens.push({
        kind: 'note',
        noteType: NOTE_SYMBOL_MAP[ch],
        symbol: ch,
        line: lineNumber,
        column,
        offset: i,
        charLength: 1,
        raw: ch,
      });
      i += 1;
      continue;
    }

    if (ch === '<') {
      tokens.push({
        kind: 'roll-start',
        rollType: 'roll',
        expectedClose: '>',
        line: lineNumber,
        column,
        offset: i,
        charLength: 1,
        raw: ch,
      });
      i += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({
        kind: 'roll-start',
        rollType: 'bigRoll',
        expectedClose: ')',
        line: lineNumber,
        column,
        offset: i,
        charLength: 1,
        raw: ch,
      });
      i += 1;
      continue;
    }

    if (ch === '[') {
      const rest = raw.slice(i);
      const match = /^\[([@kpbd])(\d+)/.exec(rest);
      if (match) {
        const marker = match[1]!;
        const digits = match[2]!;
        const hitCount = Number.parseInt(digits, 10);
        const rawSlice = match[0];

        if (!Number.isInteger(hitCount) || hitCount <= 0) {
          diagnostics.push({
            severity: 'error',
            code: 'INVALID_ROLL_START',
            message: `特殊連打/風船の打数は1以上の自然数である必要があります: "${rawSlice}"`,
            line: lineNumber,
            column,
            length: rawSlice.length,
            raw: rawSlice,
          });
          tokens.push({
            kind: 'unknown',
            line: lineNumber,
            column,
            offset: i,
            charLength: rawSlice.length,
            raw: rawSlice,
          });
          i += rawSlice.length;
          continue;
        }

        if (marker === '@') {
          tokens.push({
            kind: 'roll-start',
            rollType: 'balloon',
            expectedClose: ']',
            hitCount,
            line: lineNumber,
            column,
            offset: i,
            charLength: rawSlice.length,
            raw: rawSlice,
          });
        } else if (SPECIAL_ROLL_KINDS.has(marker)) {
          tokens.push({
            kind: 'roll-start',
            rollType: 'specialRoll',
            specialKind: marker as SpecialRollKind,
            expectedClose: ']',
            hitCount,
            line: lineNumber,
            column,
            offset: i,
            charLength: rawSlice.length,
            raw: rawSlice,
          });
        }
        i += rawSlice.length;
        continue;
      }

      diagnostics.push({
        severity: 'error',
        code: 'INVALID_ROLL_START',
        message: '角括弧連打/風船の開始構文が不正です（例: [@5===], [k5===]）。',
        line: lineNumber,
        column,
        length: 1,
        raw: ch,
      });
      tokens.push({
        kind: 'unknown',
        line: lineNumber,
        column,
        offset: i,
        charLength: 1,
        raw: ch,
      });
      i += 1;
      continue;
    }

    if (ch === '=') {
      tokens.push({
        kind: 'roll-body',
        line: lineNumber,
        column,
        offset: i,
        charLength: 1,
        raw: ch,
      });
      i += 1;
      continue;
    }

    if (isRollCloseSymbol(ch)) {
      tokens.push({
        kind: 'roll-end',
        closeSymbol: ch,
        line: lineNumber,
        column,
        offset: i,
        charLength: 1,
        raw: ch,
      });
      i += 1;
      continue;
    }

    if (ch === '3') {
      if (i + 3 >= raw.length) {
        const remaining = raw.slice(i);
        diagnostics.push({
          severity: 'warning',
          code: 'INVALID_TRIPLET',
          message: `三連符表記 "3___" の文字数が不足しています: "${remaining}"`,
          line: lineNumber,
          column,
          length: remaining.length,
          raw: remaining,
        });
        tokens.push({
          kind: 'unknown',
          line: lineNumber,
          column,
          offset: i,
          charLength: 1,
          raw: ch,
        });
        i += 1;
        continue;
      }

      const rawTriplet = raw.slice(i, i + 4);
      const slots: TripletSlot[] = [];
      let valid = true;

      for (let k = 1; k <= 3; k++) {
        const slotChar = rawTriplet[k]!;
        if (slotChar === ' ') {
          slots.push({ raw: slotChar, kind: 'rest' });
        } else if (isNoteSymbol(slotChar)) {
          slots.push({
            raw: slotChar,
            kind: 'note',
            noteType: NOTE_SYMBOL_MAP[slotChar],
            symbol: slotChar,
          });
        } else {
          valid = false;
          break;
        }
      }

      if (!valid) {
        diagnostics.push({
          severity: 'warning',
          code: 'INVALID_TRIPLET',
          message: `三連符表記に未対応の文字が含まれています: "${rawTriplet}"`,
          line: lineNumber,
          column,
          length: 4,
          raw: rawTriplet,
        });
        tokens.push({
          kind: 'unknown',
          line: lineNumber,
          column,
          offset: i,
          charLength: 1,
          raw: ch,
        });
        i += 1;
        continue;
      }

      tokens.push({
        kind: 'triplet',
        slots: slots as [TripletSlot, TripletSlot, TripletSlot],
        line: lineNumber,
        column,
        offset: i,
        charLength: 4,
        raw: rawTriplet,
      });
      i += 4;
      continue;
    }

    diagnostics.push({
      severity: 'warning',
      code: 'UNKNOWN_SYMBOL',
      message: `未知の譜面記号です: "${ch}"`,
      line: lineNumber,
      column,
      length: 1,
      raw: ch,
    });
    tokens.push({
      kind: 'unknown',
      line: lineNumber,
      column,
      offset: i,
      charLength: 1,
      raw: ch,
    });
    i += 1;
  }

  return tokens;
}

export function lexDonscoreText(text: string): LexResult {
  const rawLines = splitLinesPreservingOrder(text);
  const lines: LexedLine[] = [];
  const diagnostics: ParserDiagnostic[] = [];

  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx]!;
    const lineNumber = idx + 1;

    if (raw.length === 0) {
      lines.push({
        kind: 'empty-line',
        line: lineNumber,
        raw,
      });
      continue;
    }

    if (raw.startsWith(';')) {
      lines.push({
        kind: 'comment-line',
        line: lineNumber,
        raw,
        text: raw.slice(1),
      });
      continue;
    }

    if (raw.startsWith('#')) {
      const match = /^(#\S+)(?:[ \t]+(.*))?$/.exec(raw);
      const rawName = match?.[1] ?? raw;
      const rawArgs = match?.[2] ?? '';
      const trimmedArgs = rawArgs.trim();
      const args = trimmedArgs.length === 0 ? [] : trimmedArgs.split(/\s+/);

      lines.push({
        kind: 'command-line',
        line: lineNumber,
        raw,
        name: rawName.toLowerCase(),
        rawName,
        rawArgs,
        args,
      });
      continue;
    }

    const tokens = lexScoreLine(raw, lineNumber, diagnostics);
    lines.push({
      kind: 'score-line',
      line: lineNumber,
      raw,
      isBlankMeasure: raw === ' ',
      tokens,
    });
  }

  return { lines, diagnostics };
}
