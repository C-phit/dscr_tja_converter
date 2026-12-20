import { recognizeDonscoreImage } from './recognizeDonscoreImage';
import type { ImageRecognitionResult, RecognitionOptions } from './types';

export interface VisionWorkerRequest {
  width: number;
  height: number;
  buffer: ArrayBuffer;
  options: RecognitionOptions;
}

export type VisionWorkerResponse =
  | { ok: true; result: ImageRecognitionResult }
  | { ok: false; message: string };

self.onmessage = (event: MessageEvent<VisionWorkerRequest>) => {
  try {
    const { width, height, buffer, options } = event.data;
    const data = new Uint8ClampedArray(buffer);
    const result = recognizeDonscoreImage({ width, height, data }, options);
    const response: VisionWorkerResponse = { ok: true, result };
    self.postMessage(response);
  } catch (err) {
    const response: VisionWorkerResponse = {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
