import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeCrc32, extractDonscoreChunk } from './extractDonscoreChunk';
import { decodeDonscoreText } from '../encoding/decodeText';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

function buildMinimalPng(extraChunks: Array<{ type: string; data: Uint8Array }> = []): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  function makeChunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(4 + 4 + data.length + 4);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) {
      out[4 + i] = type.charCodeAt(i);
    }
    out.set(data, 8);
    const crc = computeCrc32(out.subarray(4, 8 + data.length));
    view.setUint32(8 + data.length, crc, false);
    return out;
  }

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, 1, false);
  ihdrView.setUint32(4, 1, false);
  ihdrData[8] = 8;
  ihdrData[9] = 6;

  const parts: Uint8Array[] = [
    sig,
    makeChunk('IHDR', ihdrData),
    ...extraChunks.map((c) => makeChunk(c.type, c.data)),
    makeChunk('IEND', new Uint8Array(0)),
  ];

  const totalLength = parts.reduce((sum, p) => sum + p.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const p of parts) {
    result.set(p, offset);
    offset += p.length;
  }
  return result;
}

describe('extractDonscoreChunk (M0 verification)', () => {
  const samplePairs: Array<[string, string]> = [
    ['csmmon_x_resized.png', 'csmmon_x_resized.txt'],
    ['hatara_m.png', 'hatara_m.txt'],
    ['mmacut_x.png', 'mmacut_x.txt'],
  ];

  for (const [pngFile, txtFile] of samplePairs) {
    it(`extracts dsCr chunk from ${pngFile} matching ${txtFile} 100%`, () => {
      const pngBytes = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, pngFile)));
      const txtBytes = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, txtFile)));

      const extracted = extractDonscoreChunk(pngBytes);
      expect(extracted.ok).toBe(true);
      if (!extracted.ok) return;

      expect(extracted.chunkType).toBe('dsCr');
      expect(extracted.crcValid).toBe(true);
      expect(extracted.hadNullTerminator).toBe(true);

      const decodedTxt = decodeDonscoreText(txtBytes);
      expect(decodedTxt.encoding).toBe('shift-jis');
      expect(extracted.text).toBe(decodedTxt.normalizedText);
    });
  }

  it('returns not-png for non-PNG data', () => {
    const result = extractDonscoreChunk(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('not-png');
    }
  });

  it('returns chunk-not-found when PNG has no dsCr chunk', () => {
    const png = buildMinimalPng();
    const result = extractDonscoreChunk(png);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('chunk-not-found');
    }
  });

  it('detects CRC mismatch and allows bypass with allowCrcMismatch', () => {
    const payload = new Uint8Array([0x23, 0x00, 0x62, 0x00, 0x00, 0x00]); // "#b\0" in UTF-16LE
    const png = buildMinimalPng([{ type: 'dsCr', data: payload }]);

    // Corrupt the last byte of dsCr CRC (just before IEND which is 12 bytes)
    const crcByteIndex = png.length - 12 - 1;
    png[crcByteIndex] = png[crcByteIndex]! ^ 0xff;

    const strictResult = extractDonscoreChunk(png);
    expect(strictResult.ok).toBe(false);
    if (!strictResult.ok) {
      expect(strictResult.reason).toBe('crc-mismatch');
    }

    const lenientResult = extractDonscoreChunk(png, { allowCrcMismatch: true });
    expect(lenientResult.ok).toBe(true);
    if (lenientResult.ok) {
      expect(lenientResult.crcValid).toBe(false);
      expect(lenientResult.text).toBe('#b');
    }
  });

  it('returns corrupted-chunk when chunk length exceeds buffer', () => {
    const png = buildMinimalPng();
    // Corrupt IHDR length to a huge value
    const view = new DataView(png.buffer);
    view.setUint32(8, 999999, false);

    const result = extractDonscoreChunk(png);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('corrupted-chunk');
    }
  });
});
