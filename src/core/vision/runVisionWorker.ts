import type { ImageRecognitionResult, RecognitionOptions } from './types';
import type { VisionWorkerRequest, VisionWorkerResponse } from './visionWorker';

async function decodeImageBlobToRgba(
  blob: Blob,
): Promise<{ width: number; height: number; buffer: ArrayBuffer }> {
  const bitmap = await createImageBitmap(blob);
  const width = bitmap.width;
  const height = bitmap.height;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Canvas 2D コンテキストの取得に失敗しました。');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const imageData = ctx.getImageData(0, 0, width, height);
  return {
    width,
    height,
    buffer: imageData.data.buffer,
  };
}

/**
 * Runs donscore image recognition inside a dedicated Web Worker so the editor UI remains responsive.
 */
export async function recognizeImageBlobInWorker(
  blob: Blob,
  options: RecognitionOptions = {},
): Promise<ImageRecognitionResult> {
  const { width, height, buffer } = await decodeImageBlobToRgba(blob);

  return new Promise<ImageRecognitionResult>((resolve, reject) => {
    const worker = new Worker(new URL('./visionWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<VisionWorkerResponse>) => {
      worker.terminate();
      const res = event.data;
      if (!res.ok) {
        reject(new Error(res.message));
        return;
      }
      // Attach original image blob to the recognized ChartProject
      res.result.project.sourceData = {
        ...res.result.project.sourceData,
        sourceFormat: 'donscore-image',
        originalImage: blob,
      };
      resolve(res.result);
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || '画像認識 Web Worker でエラーが発生しました。'));
    };

    const req: VisionWorkerRequest = { width, height, buffer, options };
    worker.postMessage(req, [buffer]);
  });
}
