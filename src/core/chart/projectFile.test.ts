import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDonscoreText } from '../parser/parser';
import { extractDonscoreChunk } from '../png/extractDonscoreChunk';
import { resolveDonscoreTiming } from '../timing/resolveTiming';
import {
  PROJECT_FILE_FORMAT,
  PROJECT_FILE_VERSION,
  deserializeChartProject,
  serializeChartProject,
} from './projectFile';

const SAMPLES_DIR = path.resolve(process.cwd(), 'samples');

describe('ChartProject serialization / deserialization (M4)', () => {
  it('round-trips ChartProject with originalText and originalImage Blob intact', async () => {
    const pngBytes = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, 'hatara_m.png')));
    const extracted = extractDonscoreChunk(pngBytes);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;

    const imageBlob = new Blob([pngBytes], { type: 'image/png' });
    const project = resolveDonscoreTiming(parseDonscoreText(extracted.text), {
      sourceFormat: 'donscore-image',
      originalImage: imageBlob,
    });

    const json = await serializeChartProject(project);
    const parsedJson = JSON.parse(json) as { format: string; version: number };
    expect(parsedJson.format).toBe(PROJECT_FILE_FORMAT);
    expect(parsedJson.version).toBe(PROJECT_FILE_VERSION);

    const restored = deserializeChartProject(json);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;

    expect(restored.project.metadata).toEqual(project.metadata);
    expect(restored.project.notes).toEqual(project.notes);
    expect(restored.project.commands).toEqual(project.commands);
    expect(restored.project.measures).toEqual(project.measures);
    expect(restored.project.sourceData?.sourceFormat).toBe('donscore-image');
    expect(restored.project.sourceData?.originalText).toBe(extracted.text);
    expect(restored.project.sourceData?.originalImage).toBeDefined();

    const restoredBytes = new Uint8Array(
      await restored.project.sourceData!.originalImage!.arrayBuffer(),
    );
    expect(restoredBytes).toEqual(pngBytes);
  });

  it('rejects malformed JSON, unknown format, and unsupported future version', () => {
    const badJson = deserializeChartProject('{not valid json');
    expect(badJson.ok).toBe(false);

    const badFormat = deserializeChartProject(JSON.stringify({ format: 'other', version: 1 }));
    expect(badFormat.ok).toBe(false);

    const futureVersion = deserializeChartProject(
      JSON.stringify({
        format: PROJECT_FILE_FORMAT,
        version: PROJECT_FILE_VERSION + 1,
        metadata: { unknown: {} },
        notes: [],
        commands: [],
        measures: [],
      }),
    );
    expect(futureVersion.ok).toBe(false);
  });
});
