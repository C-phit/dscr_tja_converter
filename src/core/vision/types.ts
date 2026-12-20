import type { ImageRect } from '../../components/imageViewerGeometry';
import type { ChartNoteType, ChartProject } from '../chart/types';

export interface RgbaImageInput {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface RecognitionOptions {
  /** Optional crop region in image pixel coordinates */
  region?: ImageRect | null;
  /**
   * Quantization grid division per whole note when autoGrid is false.
   * Default: 16.
   */
  snapDivision?: number;
  /**
   * When true (default), automatically selects the best rhythmic grid per measure
   * from [16, 12, 24, 32, 48, 64] so 12th/24th/32nd/64th notes are preserved without rounding to 2^n.
   */
  autoGrid?: boolean;
  /** Default BPM assigned to recognized chart when OCR is unavailable. Default: 120 */
  defaultBpm?: number;
}

export interface DetectedLane {
  index: number;
  y1: number;
  y2: number;
  xLeft: number;
  xRight: number;
  barlinesX: number[];
}

export interface DetectedRawNote {
  type: ChartNoteType;
  x: number;
  y: number;
  endX?: number;
  width: number;
  height: number;
  laneIndex: number;
  confidence: number;
}

export interface ImageRecognitionResult {
  project: ChartProject;
  lanes: DetectedLane[];
  rawNotes: DetectedRawNote[];
  lowConfidenceCount: number;
  durationMs: number;
}

export interface RecognitionEvaluationMetrics {
  groundTruthCount: number;
  detectedCount: number;
  matchedCount: number;
  missedCount: number;
  falsePositiveCount: number;
  misclassifiedCount: number;
  precision: number;
  recall: number;
}
