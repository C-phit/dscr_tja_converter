import type { SpecialRollKind } from '../parser/types';
import type { Rational } from '../timing/rational';

export type ChartNoteType =
  | 'don'
  | 'ka'
  | 'bigDon'
  | 'bigKa'
  | 'bomb'
  | 'roll'
  | 'bigRoll'
  | 'balloon'
  | 'specialRoll';

export interface NoteSourceInfo {
  kind: 'image' | 'text' | 'tja' | 'manual';
  x?: number;
  y?: number;
  line?: number;
  column?: number;
  confidence?: number;
}

export interface ChartNote {
  id: string;
  /** Time position in whole-note units (e.g., 1/4 = quarter note, 1/1 = 1 measure in 4/4) */
  position: Rational;
  type: ChartNoteType;
  /** End position for rolls, bigRolls, balloons, and specialRolls */
  endPosition?: Rational;
  /** Required hit count for balloons and special rolls */
  hitCount?: number;
  /** Preserved identifier ('k' | 'p' | 'b' | 'd') for donscore special rolls */
  specialRollKind?: SpecialRollKind;
  /** Original symbol from source format (e.g., 'o', 'c', 'O', 'C', '[@5') */
  originalSymbol?: string;
  /** Visual display row index (affected by #newline only, never affects timing) */
  displayRow?: number;
  source?: NoteSourceInfo;
}

export type ChartCommandPayload =
  | { type: 'bpm'; value: number }
  | { type: 'hs'; value: number }
  | { type: 'meter'; numerator: number; denominator: number }
  | { type: 'gogostart' }
  | { type: 'gogoend' }
  | { type: 'barlineoff' }
  | { type: 'barlineon' }
  | { type: 'branch'; spec: string }
  | { type: 'unknown'; name: string; rawArgs: string };

export interface ChartCommand {
  id: string;
  position: Rational;
  payload: ChartCommandPayload;
  originalText?: string;
  branch?: string;
  line?: number;
}

export interface ChartMeasure {
  index: number;
  numerator: number;
  denominator: number;
  startPosition: Rational;
  endPosition: Rational;
  displayRow: number;
  barlineVisible: boolean;
}

export interface ChartMetadata {
  title?: string;
  subtitle?: string;
  difficulty?: string;
  level?: string;
  genre?: string;
  bpm?: number;
  wave?: string;
  offset?: number;
  tab?: string;
  unknown: Record<string, string>;
}

export interface ChartDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  line?: number;
  column?: number;
  position?: Rational;
}

export type ChartSourceFormat = 'donscore-txt' | 'donscore-image' | 'tja';

export interface ChartSourceData {
  originalText?: string;
  originalImage?: Blob;
  sourceFormat: ChartSourceFormat;
}

export interface ChartProject {
  version: number;
  metadata: ChartMetadata;
  notes: ChartNote[];
  commands: ChartCommand[];
  measures: ChartMeasure[];
  diagnostics: ChartDiagnostic[];
  sourceData?: ChartSourceData;
}
