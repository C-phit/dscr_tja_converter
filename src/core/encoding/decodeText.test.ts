import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeDonscoreText, detectLineEnding } from './decodeText';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

describe('decodeDonscoreText', () => {
  it.each(['csmmon_x_resized.txt', 'hatara_m.txt', 'mmacut_x.txt'])(
    'detects Shift_JIS and CRLF for sample %s',
    (fileName) => {
      const bytes = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, fileName)));
      const result = decodeDonscoreText(bytes);
      expect(result.encoding).toBe('shift-jis');
      expect(result.confidence).toBe('high');
      expect(result.hasBom).toBe(false);
      expect(result.lineEnding).toBe('crlf');
      expect(result.needsUserConfirmation).toBe(false);
      expect(result.normalizedText).not.toContain('\r');
    },
  );

  it('detects UTF-8 with BOM', () => {
    const content = new TextEncoder().encode('#title テスト譜面\n#bpm 180\n');
    const withBom = new Uint8Array(3 + content.length);
    withBom.set([0xef, 0xbb, 0xbf], 0);
    withBom.set(content, 3);

    const result = decodeDonscoreText(withBom);
    expect(result.encoding).toBe('utf-8');
    expect(result.hasBom).toBe(true);
    expect(result.confidence).toBe('high');
    expect(result.lineEnding).toBe('lf');
    expect(result.text).toBe('#title テスト譜面\n#bpm 180\n');
  });

  it('detects UTF-8 without BOM containing Japanese text', () => {
    const bytes = new TextEncoder().encode('#title 太鼓の達人\n#difficulty おに\n');
    const result = decodeDonscoreText(bytes);
    expect(result.encoding).toBe('utf-8');
    expect(result.hasBom).toBe(false);
    expect(result.text).toContain('太鼓の達人');
  });

  it('handles pure ASCII with high confidence', () => {
    const bytes = new TextEncoder().encode('#title Test\r\n#bpm 120\r\no x o x\r\n');
    const result = decodeDonscoreText(bytes);
    expect(result.encoding).toBe('utf-8');
    expect(result.confidence).toBe('high');
    expect(result.lineEnding).toBe('crlf');
    expect(result.normalizedText).toBe('#title Test\n#bpm 120\no x o x\n');
  });

  it('respects explicit encoding override', () => {
    const bytes = new TextEncoder().encode('#title Test\n');
    const result = decodeDonscoreText(bytes, { encoding: 'shift-jis' });
    expect(result.encoding).toBe('shift-jis');
    expect(result.needsUserConfirmation).toBe(false);
  });

  it('detects line ending styles accurately', () => {
    expect(detectLineEnding('abc')).toBe('none');
    expect(detectLineEnding('a\nb\n')).toBe('lf');
    expect(detectLineEnding('a\r\nb\r\n')).toBe('crlf');
    expect(detectLineEnding('a\rb\r')).toBe('cr');
    expect(detectLineEnding('a\r\nb\nc')).toBe('mixed');
  });
});
