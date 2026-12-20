import type { Rational } from '../timing/rational';

export type TjaDiagnosticSeverity = 'error' | 'warning';

export interface TjaDiagnostic {
  severity: TjaDiagnosticSeverity;
  code: string;
  message: string;
  line?: number;
  position?: Rational;
}

export interface TjaHeaderOverrides {
  title?: string;
  subtitle?: string;
  bpm?: number;
  wave?: string;
  offset?: number;
  course?: string;
  level?: string;
}

export interface ExportTjaOptions {
  headerOverrides?: TjaHeaderOverrides;
  /** Line ending for output text. Default: '\r\n' (Windows/Taikojiro standard) */
  lineEnding?: '\r\n' | '\n';
}

export interface ExportTjaResult {
  text: string;
  warnings: TjaDiagnostic[];
  errors: TjaDiagnostic[];
}

export interface EncodeAnsiResult {
  bytes: Uint8Array;
  unmappableChars: string[];
}
