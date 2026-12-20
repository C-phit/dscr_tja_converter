import type {
  ChartCommand,
  ChartDiagnostic,
  ChartMeasure,
  ChartMetadata,
  ChartNote,
  ChartProject,
  ChartSourceFormat,
} from './types';

export const PROJECT_FILE_FORMAT = 'donscore-tja-project' as const;
export const PROJECT_FILE_VERSION = 1;

export interface SerializedChartProjectFile {
  format: typeof PROJECT_FILE_FORMAT;
  version: number;
  savedAt: string;
  metadata: ChartMetadata;
  notes: ChartNote[];
  commands: ChartCommand[];
  measures: ChartMeasure[];
  diagnostics: ChartDiagnostic[];
  sourceData?: {
    sourceFormat: ChartSourceFormat;
    originalText?: string;
    originalImageBase64?: string;
    originalImageMimeType?: string;
  };
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function serializeChartProject(project: ChartProject): Promise<string> {
  let originalImageBase64: string | undefined;
  let originalImageMimeType: string | undefined;

  if (project.sourceData?.originalImage !== undefined) {
    const ab = await project.sourceData.originalImage.arrayBuffer();
    originalImageBase64 = uint8ArrayToBase64(new Uint8Array(ab));
    originalImageMimeType = project.sourceData.originalImage.type || 'image/png';
  }

  const payload: SerializedChartProjectFile = {
    format: PROJECT_FILE_FORMAT,
    version: PROJECT_FILE_VERSION,
    savedAt: new Date().toISOString(),
    metadata: project.metadata,
    notes: project.notes,
    commands: project.commands,
    measures: project.measures,
    diagnostics: project.diagnostics,
    ...(project.sourceData !== undefined
      ? {
          sourceData: {
            sourceFormat: project.sourceData.sourceFormat,
            ...(project.sourceData.originalText !== undefined
              ? { originalText: project.sourceData.originalText }
              : {}),
            ...(originalImageBase64 !== undefined
              ? { originalImageBase64, originalImageMimeType }
              : {}),
          },
        }
      : {}),
  };

  return JSON.stringify(payload, null, 2);
}

export type DeserializeProjectResult =
  | { ok: true; project: ChartProject; savedAt: string }
  | { ok: false; message: string };

export function deserializeChartProject(jsonText: string): DeserializeProjectResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      ok: false,
      message: `プロジェクトJSONの解析に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, message: 'プロジェクトファイルのルートがオブジェクトではありません。' };
  }

  const record = parsed as Record<string, unknown>;
  if (record.format !== PROJECT_FILE_FORMAT) {
    return {
      ok: false,
      message: `未知のプロジェクト形式です: "${String(record.format)}"`,
    };
  }

  if (typeof record.version !== 'number' || record.version > PROJECT_FILE_VERSION) {
    return {
      ok: false,
      message: `未対応のプロジェクトバージョンです: ${String(record.version)} (対応バージョン: ${PROJECT_FILE_VERSION})`,
    };
  }

  if (
    !Array.isArray(record.notes) ||
    !Array.isArray(record.commands) ||
    !Array.isArray(record.measures) ||
    typeof record.metadata !== 'object' ||
    record.metadata === null
  ) {
    return {
      ok: false,
      message: 'プロジェクトファイルに必須フィールド（metadata/notes/commands/measures）が不足しています。',
    };
  }

  const file = parsed as SerializedChartProjectFile;
  let originalImage: Blob | undefined;
  if (file.sourceData?.originalImageBase64 !== undefined) {
    const bytes = base64ToUint8Array(file.sourceData.originalImageBase64);
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    originalImage = new Blob([buffer], {
      type: file.sourceData.originalImageMimeType ?? 'image/png',
    });
  }

  const project: ChartProject = {
    version: file.version,
    metadata: file.metadata,
    notes: file.notes,
    commands: file.commands,
    measures: file.measures,
    diagnostics: Array.isArray(file.diagnostics) ? file.diagnostics : [],
    ...(file.sourceData !== undefined
      ? {
          sourceData: {
            sourceFormat: file.sourceData.sourceFormat,
            ...(file.sourceData.originalText !== undefined
              ? { originalText: file.sourceData.originalText }
              : {}),
            ...(originalImage !== undefined ? { originalImage } : {}),
          },
        }
      : {}),
  };

  return {
    ok: true,
    project,
    savedAt: typeof file.savedAt === 'string' ? file.savedAt : '',
  };
}
