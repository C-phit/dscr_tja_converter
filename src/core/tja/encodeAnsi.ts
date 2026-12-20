import Encoding from 'encoding-japanese';
import type { EncodeAnsiResult } from './types';

/**
 * Encodes a JavaScript string into Shift_JIS (ANSI / CP932-compatible) bytes for TJA export.
 * Also checks whether any characters cannot be round-tripped cleanly via Shift_JIS.
 */
export function encodeShiftJis(text: string): EncodeAnsiResult {
  const unicodeArray = Encoding.stringToCode(text);
  const sjisArray = Encoding.convert(unicodeArray, {
    to: 'SJIS',
    from: 'UNICODE',
  });
  const bytes = new Uint8Array(sjisArray);

  // Detect unmappable characters by decoding back and comparing code points
  const decoded = new TextDecoder('shift-jis', { fatal: false }).decode(bytes);
  const unmappableSet = new Set<string>();
  if (decoded !== text) {
    const len = Math.min(text.length, decoded.length);
    for (let i = 0; i < len; i++) {
      if (text[i] !== decoded[i] && decoded[i] === '?') {
        unmappableSet.add(text[i]!);
      }
    }
  }

  return {
    bytes,
    unmappableChars: [...unmappableSet],
  };
}
