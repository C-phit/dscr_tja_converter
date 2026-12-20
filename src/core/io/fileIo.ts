import { deserializeChartProject } from '../chart/projectFile';
import type { ChartProject } from '../chart/types';
import {
  decodeDonscoreText,
  type SupportedTextEncoding,
} from '../encoding/decodeText';
import { parseDonscoreText } from '../parser/parser';
import { extractDonscoreChunk } from '../png/extractDonscoreChunk';
import { resolveDonscoreTiming } from '../timing/resolveTiming';
import { encodeShiftJis } from '../tja/encodeAnsi';
import { exportChartToTja } from '../tja/exportTja';
import { importTjaToChart } from '../tja/importTja';
import type { TjaDiagnostic } from '../tja/types';

export type LoadedFileOutcome =
  | {
      ok: true;
      project: ChartProject;
      fileName: string;
      sourceDescription: string;
      detectedEncoding?: SupportedTextEncoding;
      needsEncodingConfirmation?: boolean;
      rawBytes?: Uint8Array;
    }
  | {
      ok: false;
      fileName: string;
      message: string;
      needsImageRecognition?: boolean;
      imageBlob?: Blob;
    };

export async function loadChartFromFile(
  file: File,
  explicitEncoding?: SupportedTextEncoding,
): Promise<LoadedFileOutcome> {
  const nameLower = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (nameLower.endsWith('.json')) {
    const text = new TextDecoder('utf-8').decode(bytes);
    const res = deserializeChartProject(text);
    if (!res.ok) {
      return { ok: false, fileName: file.name, message: res.message };
    }
    return {
      ok: true,
      project: res.project,
      fileName: file.name,
      sourceDescription: 'プロジェクトファイル (.json)',
    };
  }

  if (nameLower.endsWith('.png') || file.type === 'image/png') {
    const imageBlob = new Blob([buffer], { type: 'image/png' });
    const extracted = extractDonscoreChunk(bytes);
    if (!extracted.ok) {
      return {
        ok: false,
        fileName: file.name,
        message: `${extracted.message} 画像認識フォールバックを実行できます。`,
        needsImageRecognition: true,
        imageBlob,
      };
    }
    const doc = parseDonscoreText(extracted.text);
    const project = resolveDonscoreTiming(doc, {
      sourceFormat: 'donscore-image',
      originalImage: imageBlob,
    });
    return {
      ok: true,
      project,
      fileName: file.name,
      sourceDescription: 'どんすこあ PNG (dsCrチャンク復元)',
    };
  }

  if (nameLower.endsWith('.jpg') || nameLower.endsWith('.jpeg') || file.type === 'image/jpeg') {
    const imageBlob = new Blob([buffer], { type: 'image/jpeg' });
    return {
      ok: false,
      fileName: file.name,
      message: 'JPEG画像には dsCr チャンクが含まれません。画像認識フォールバックを実行できます。',
      needsImageRecognition: true,
      imageBlob,
    };
  }

  if (nameLower.endsWith('.tja')) {
    const decoded = decodeDonscoreText(bytes, { encoding: explicitEncoding });
    const project = importTjaToChart(decoded.normalizedText);
    return {
      ok: true,
      project,
      fileName: file.name,
      sourceDescription: `TJA (${decoded.encoding})`,
      detectedEncoding: decoded.encoding,
      needsEncodingConfirmation: decoded.needsUserConfirmation,
      rawBytes: bytes,
    };
  }

  // Default: treat as donscore TXT
  const decoded = decodeDonscoreText(bytes, { encoding: explicitEncoding });
  const doc = parseDonscoreText(decoded.normalizedText);
  const project = resolveDonscoreTiming(doc, { sourceFormat: 'donscore-txt' });
  return {
    ok: true,
    project,
    fileName: file.name,
    sourceDescription: `どんすこあ TXT (${decoded.encoding})`,
    detectedEncoding: decoded.encoding,
    needsEncodingConfirmation: decoded.needsUserConfirmation,
    rawBytes: bytes,
  };
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadTjaFile(
  project: ChartProject,
  encoding: 'shift-jis' | 'utf-8',
): { warnings: TjaDiagnostic[]; errors: TjaDiagnostic[]; unmappableChars: string[] } {
  const exported = exportChartToTja(project, { lineEnding: '\r\n' });
  const baseName = (project.metadata.title?.trim() || 'chart').replace(/[\\/:*?"<>|]/g, '_');

  let unmappableChars: string[] = [];
  if (encoding === 'shift-jis') {
    const encoded = encodeShiftJis(exported.text);
    unmappableChars = encoded.unmappableChars;
    const buf = encoded.bytes.buffer.slice(
      encoded.bytes.byteOffset,
      encoded.bytes.byteOffset + encoded.bytes.byteLength,
    ) as ArrayBuffer;
    triggerBlobDownload(new Blob([buf], { type: 'text/plain;charset=shift_jis' }), `${baseName}.tja`);
  } else {
    triggerBlobDownload(
      new Blob([exported.text], { type: 'text/plain;charset=utf-8' }),
      `${baseName}.tja`,
    );
  }

  return {
    warnings: exported.warnings,
    errors: exported.errors,
    unmappableChars,
  };
}
