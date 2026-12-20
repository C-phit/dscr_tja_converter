export type DiagnosticSeverity = 'error' | 'warning';

export type ParserDiagnosticCode =
  | 'UNKNOWN_COMMAND'
  | 'UNKNOWN_SYMBOL'
  | 'INVALID_COMMAND_ARGS'
  | 'INVALID_NUMBER'
  | 'INVALID_METER'
  | 'INVALID_BEATCHAR'
  | 'INVALID_ROLL_START'
  | 'UNEXPECTED_ROLL_BODY'
  | 'UNEXPECTED_ROLL_END'
  | 'MISMATCHED_ROLL_END'
  | 'NESTED_ROLL'
  | 'UNCLOSED_ROLL'
  | 'INVALID_TRIPLET';

export interface ParserDiagnostic {
  severity: DiagnosticSeverity;
  code: ParserDiagnosticCode;
  message: string;
  /** 1-based line number in original text */
  line: number;
  /** 1-based column number in original text */
  column: number;
  length: number;
  raw?: string;
}

export type NoteSymbol = 'o' | 'c' | 'x' | 'O' | 'C' | 'X' | 'B';

export type NormalNoteType = 'don' | 'ka' | 'bigDon' | 'bigKa' | 'bomb';

export type RollType = 'roll' | 'bigRoll' | 'balloon' | 'specialRoll';

export type SpecialRollKind = 'k' | 'p' | 'b' | 'd';

export type RollCloseSymbol = '>' | ')' | ']';

export interface TokenSpan {
  /** 1-based line number */
  line: number;
  /** 1-based column number */
  column: number;
  /** 0-based character offset within the line */
  offset: number;
  /** Number of characters occupied in the score line */
  charLength: number;
  raw: string;
}

export interface NoteToken extends TokenSpan {
  kind: 'note';
  noteType: NormalNoteType;
  symbol: NoteSymbol;
}

export interface RestToken extends TokenSpan {
  kind: 'rest';
}

export interface RollStartToken extends TokenSpan {
  kind: 'roll-start';
  rollType: RollType;
  expectedClose: RollCloseSymbol;
  hitCount?: number;
  specialKind?: SpecialRollKind;
  /** Assigned during parsing to link start/body/end across lines */
  rollId?: string;
}

export interface RollBodyToken extends TokenSpan {
  kind: 'roll-body';
  rollId?: string;
}

export interface RollEndToken extends TokenSpan {
  kind: 'roll-end';
  closeSymbol: RollCloseSymbol;
  rollId?: string;
}

export interface TripletSlot {
  raw: string;
  kind: 'note' | 'rest';
  noteType?: NormalNoteType;
  symbol?: NoteSymbol;
}

export interface TripletToken extends TokenSpan {
  kind: 'triplet';
  slots: [TripletSlot, TripletSlot, TripletSlot];
}

export interface UnknownScoreToken extends TokenSpan {
  kind: 'unknown';
}

export type ScoreToken =
  | NoteToken
  | RestToken
  | RollStartToken
  | RollBodyToken
  | RollEndToken
  | TripletToken
  | UnknownScoreToken;

export interface EmptyLineLexToken {
  kind: 'empty-line';
  line: number;
  raw: string;
}

export interface CommentLineLexToken {
  kind: 'comment-line';
  line: number;
  raw: string;
  text: string;
}

export interface CommandLineLexToken {
  kind: 'command-line';
  line: number;
  raw: string;
  /** Lowercased command name including leading '#' (e.g. "#bpm") */
  name: string;
  /** Original command token as written */
  rawName: string;
  /** Raw argument substring after command name and separator whitespace */
  rawArgs: string;
  /** Whitespace-split argument tokens */
  args: string[];
}

export interface ScoreLineLexToken {
  kind: 'score-line';
  line: number;
  raw: string;
  /** True when the line is strictly a single ASCII space (" "), representing a full-measure rest */
  isBlankMeasure: boolean;
  tokens: ScoreToken[];
}

export type LexedLine =
  | EmptyLineLexToken
  | CommentLineLexToken
  | CommandLineLexToken
  | ScoreLineLexToken;

export interface LexResult {
  lines: LexedLine[];
  diagnostics: ParserDiagnostic[];
}

export interface SubMeasureTiming {
  division: number;
  count: number;
}

export type ParsedCommand =
  | {
      commandType: 'bpm';
      value: number;
      timing?: SubMeasureTiming;
    }
  | {
      commandType: 'hs';
      value: number;
      branch?: string;
      timing?: SubMeasureTiming;
    }
  | {
      commandType: 'meter';
      denominator: number;
      numerator: number;
    }
  | {
      commandType: 'beatchar';
      value: number;
    }
  | {
      commandType: 'begingogo';
      timing?: SubMeasureTiming;
    }
  | {
      commandType: 'endgogo';
      timing?: SubMeasureTiming;
    }
  | {
      commandType: 'barlineoff';
    }
  | {
      commandType: 'barlineon';
    }
  | {
      commandType: 'branch';
      spec: string;
    }
  | {
      commandType: 'newline';
    }
  | {
      commandType: 'unknown';
      name: string;
      rawArgs: string;
    };

export type MetadataField = 'title' | 'difficulty' | 'level' | 'genre' | 'tab';

export type ParsedEntry =
  | {
      kind: 'empty-line';
      line: number;
      raw: string;
    }
  | {
      kind: 'comment';
      line: number;
      raw: string;
      text: string;
    }
  | {
      kind: 'metadata';
      line: number;
      raw: string;
      field: MetadataField;
      value: string;
    }
  | {
      kind: 'command';
      line: number;
      raw: string;
      command: ParsedCommand;
    }
  | {
      kind: 'score-line';
      line: number;
      raw: string;
      isBlankMeasure: boolean;
      tokens: ScoreToken[];
    };

export interface UnknownMetadataEntry {
  name: string;
  rawArgs: string;
  rawLine: string;
  line: number;
}

export interface DonscoreMetadata {
  title?: string;
  difficulty?: string;
  level?: string;
  genre?: string;
  tab?: string;
  initialBpm?: number;
  initialHs?: number;
  initialMeter?: { denominator: number; numerator: number };
  initialBeatchar?: number;
  unknown: UnknownMetadataEntry[];
}

export interface DonscoreDocument {
  originalText: string;
  metadata: DonscoreMetadata;
  entries: ParsedEntry[];
  diagnostics: ParserDiagnostic[];
}
