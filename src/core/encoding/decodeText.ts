export type SupportedTextEncoding = 'utf-8' | 'shift-jis' | 'utf-16le' | 'utf-16be';

export type EncodingConfidence = 'high' | 'medium' | 'low';

export type LineEndingStyle = 'crlf' | 'lf' | 'cr' | 'mixed' | 'none';

export interface DecodedTextResult {
  text: string;
  normalizedText: string;
  encoding: SupportedTextEncoding;
  confidence: EncodingConfidence;
  hasBom: boolean;
  lineEnding: LineEndingStyle;
  needsUserConfirmation: boolean;
}

export interface DecodeTextOptions {
  /** Force a specific encoding instead of auto-detecting. */
  encoding?: SupportedTextEncoding;
}

export function detectLineEnding(text: string): LineEndingStyle {
  let crlf = 0;
  let lf = 0;
  let cr = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 0x0d) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 0x0a) {
        crlf++;
        i++;
      } else {
        cr++;
      }
    } else if (ch === 0x0a) {
      lf++;
    }
  }

  const kinds = (crlf > 0 ? 1 : 0) + (lf > 0 ? 1 : 0) + (cr > 0 ? 1 : 0);
  if (kinds === 0) return 'none';
  if (kinds > 1) return 'mixed';
  if (crlf > 0) return 'crlf';
  if (lf > 0) return 'lf';
  return 'cr';
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function isPureAscii(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i]! >= 0x80) {
      return false;
    }
  }
  return true;
}

function tryDecodeStrict(bytes: Uint8Array, encoding: SupportedTextEncoding): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function decodeDonscoreText(
  bytes: Uint8Array,
  options: DecodeTextOptions = {},
): DecodedTextResult {
  if (options.encoding !== undefined) {
    const decoder = new TextDecoder(options.encoding, { fatal: false });
    const text = decoder.decode(bytes);
    return {
      text,
      normalizedText: normalizeLineEndings(text),
      encoding: options.encoding,
      confidence: 'high',
      hasBom:
        (options.encoding === 'utf-8' &&
          bytes.length >= 3 &&
          bytes[0] === 0xef &&
          bytes[1] === 0xbb &&
          bytes[2] === 0xbf) ||
        (options.encoding === 'utf-16le' &&
          bytes.length >= 2 &&
          bytes[0] === 0xff &&
          bytes[1] === 0xfe) ||
        (options.encoding === 'utf-16be' &&
          bytes.length >= 2 &&
          bytes[0] === 0xfe &&
          bytes[1] === 0xff),
      lineEnding: detectLineEnding(text),
      needsUserConfirmation: false,
    };
  }

  // 1. Check BOMs
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      text,
      normalizedText: normalizeLineEndings(text),
      encoding: 'utf-8',
      confidence: 'high',
      hasBom: true,
      lineEnding: detectLineEnding(text),
      needsUserConfirmation: false,
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const text = new TextDecoder('utf-16le', { fatal: false }).decode(bytes);
    return {
      text,
      normalizedText: normalizeLineEndings(text),
      encoding: 'utf-16le',
      confidence: 'high',
      hasBom: true,
      lineEnding: detectLineEnding(text),
      needsUserConfirmation: false,
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const text = new TextDecoder('utf-16be', { fatal: false }).decode(bytes);
    return {
      text,
      normalizedText: normalizeLineEndings(text),
      encoding: 'utf-16be',
      confidence: 'high',
      hasBom: true,
      lineEnding: detectLineEnding(text),
      needsUserConfirmation: false,
    };
  }

  // 2. Pure ASCII is valid in both UTF-8 and Shift_JIS
  if (isPureAscii(bytes)) {
    const text = new TextDecoder('utf-8').decode(bytes);
    return {
      text,
      normalizedText: normalizeLineEndings(text),
      encoding: 'utf-8',
      confidence: 'high',
      hasBom: false,
      lineEnding: detectLineEnding(text),
      needsUserConfirmation: false,
    };
  }

  // 3. Try strict UTF-8 and strict Shift_JIS
  const utf8Text = tryDecodeStrict(bytes, 'utf-8');
  const sjisText = tryDecodeStrict(bytes, 'shift-jis');

  if (utf8Text !== null && sjisText === null) {
    return {
      text: utf8Text,
      normalizedText: normalizeLineEndings(utf8Text),
      encoding: 'utf-8',
      confidence: 'high',
      hasBom: false,
      lineEnding: detectLineEnding(utf8Text),
      needsUserConfirmation: false,
    };
  }

  if (sjisText !== null && utf8Text === null) {
    return {
      text: sjisText,
      normalizedText: normalizeLineEndings(sjisText),
      encoding: 'shift-jis',
      confidence: 'high',
      hasBom: false,
      lineEnding: detectLineEnding(sjisText),
      needsUserConfirmation: false,
    };
  }

  if (utf8Text !== null && sjisText !== null) {
    // Both decoded without fatal errors; prefer UTF-8 but mark medium confidence
    return {
      text: utf8Text,
      normalizedText: normalizeLineEndings(utf8Text),
      encoding: 'utf-8',
      confidence: 'medium',
      hasBom: false,
      lineEnding: detectLineEnding(utf8Text),
      needsUserConfirmation: true,
    };
  }

  // 4. Fallback: neither strict UTF-8 nor strict Shift_JIS succeeded
  const fallbackText = new TextDecoder('shift-jis', { fatal: false }).decode(bytes);
  return {
    text: fallbackText,
    normalizedText: normalizeLineEndings(fallbackText),
    encoding: 'shift-jis',
    confidence: 'low',
    hasBom: false,
    lineEnding: detectLineEnding(fallbackText),
    needsUserConfirmation: true,
  };
}
