export interface PngChunkInfo {
  type: string;
  offset: number;
  length: number;
  crcValid: boolean;
}

export interface DonscoreChunkExtractSuccess {
  ok: true;
  text: string;
  chunkType: 'dsCr';
  byteLength: number;
  crcValid: boolean;
  hadNullTerminator: boolean;
  chunks: PngChunkInfo[];
}

export type DonscoreChunkExtractErrorReason =
  | 'not-png'
  | 'corrupted-chunk'
  | 'crc-mismatch'
  | 'chunk-not-found'
  | 'decode-error';

export interface DonscoreChunkExtractFailure {
  ok: false;
  reason: DonscoreChunkExtractErrorReason;
  message: string;
  chunks: PngChunkInfo[];
}

export type DonscoreChunkExtractResult =
  | DonscoreChunkExtractSuccess
  | DonscoreChunkExtractFailure;

export interface ExtractDonscoreChunkOptions {
  /** If true, continue decoding even when dsCr CRC32 does not match. Default: false. */
  allowCrcMismatch?: boolean;
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const DONSCORE_CHUNK_TYPE = 'dsCr';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) {
    return false;
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return false;
    }
  }
  return true;
}

function readAscii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
}

/**
 * Extracts embedded donscore chart text from a PNG binary (`dsCr` chunk).
 *
 * Verified format (M0):
 * - PNG private ancillary chunk named `dsCr`
 * - Payload is UTF-16LE (no BOM), LF line endings, NUL-terminated (`0x00 0x00`)
 */
export function extractDonscoreChunk(
  bytes: Uint8Array,
  options: ExtractDonscoreChunkOptions = {},
): DonscoreChunkExtractResult {
  const chunks: PngChunkInfo[] = [];

  if (!isPngSignature(bytes)) {
    return {
      ok: false,
      reason: 'not-png',
      message: 'PNGシグネチャが見つかりません。PNG形式の画像ではない可能性があります。',
      chunks,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = PNG_SIGNATURE.length;

  let dsCrData: Uint8Array | null = null;
  let dsCrCrcValid = false;

  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = readAscii4(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const crcEnd = dataEnd + 4;

    if (crcEnd > bytes.length) {
      return {
        ok: false,
        reason: 'corrupted-chunk',
        message: `チャンク "${type}" (offset=${offset}) の長さがファイルサイズを超えています。`,
        chunks,
      };
    }

    const storedCrc = view.getUint32(dataEnd, false);
    const computedCrc = computeCrc32(bytes.subarray(offset + 4, dataEnd));
    const crcValid = storedCrc === computedCrc;

    chunks.push({
      type,
      offset,
      length,
      crcValid,
    });

    if (type === DONSCORE_CHUNK_TYPE && dsCrData === null) {
      dsCrData = bytes.subarray(dataStart, dataEnd);
      dsCrCrcValid = crcValid;
    }

    offset = crcEnd;
    if (type === 'IEND') {
      break;
    }
  }

  if (dsCrData === null) {
    return {
      ok: false,
      reason: 'chunk-not-found',
      message: 'どんすこあ埋め込みチャンク (dsCr) が見つかりませんでした。',
      chunks,
    };
  }

  if (!dsCrCrcValid && !options.allowCrcMismatch) {
    return {
      ok: false,
      reason: 'crc-mismatch',
      message: 'dsCr チャンクの CRC32 が一致しません。データが破損している可能性があります。',
      chunks,
    };
  }

  if (dsCrData.length % 2 !== 0) {
    return {
      ok: false,
      reason: 'decode-error',
      message: `dsCr チャンクのバイト長 (${dsCrData.length}) が偶数ではないため UTF-16LE としてデコードできません。`,
      chunks,
    };
  }

  let decoded: string;
  try {
    decoded = new TextDecoder('utf-16le', { fatal: true }).decode(dsCrData);
  } catch (err) {
    return {
      ok: false,
      reason: 'decode-error',
      message: `dsCr チャンクの UTF-16LE デコードに失敗しました: ${err instanceof Error ? err.message : String(err)}`,
      chunks,
    };
  }

  const hadNullTerminator = decoded.endsWith('\u0000');
  const text = hadNullTerminator ? decoded.slice(0, -1) : decoded;

  return {
    ok: true,
    text,
    chunkType: 'dsCr',
    byteLength: dsCrData.length,
    crcValid: dsCrCrcValid,
    hadNullTerminator,
    chunks,
  };
}
