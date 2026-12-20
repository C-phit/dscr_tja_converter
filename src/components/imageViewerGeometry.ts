import type { ChartNote } from '../core/chart/types';

export interface ImagePoint {
  x: number;
  y: number;
}

export interface ImageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageViewTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export const LOW_CONFIDENCE_THRESHOLD = 0.7;

export function imageToView(pt: ImagePoint, transform: ImageViewTransform): ImagePoint {
  return {
    x: pt.x * transform.scale + transform.offsetX,
    y: pt.y * transform.scale + transform.offsetY,
  };
}

export function viewToImage(pt: ImagePoint, transform: ImageViewTransform): ImagePoint {
  return {
    x: (pt.x - transform.offsetX) / transform.scale,
    y: (pt.y - transform.offsetY) / transform.scale,
  };
}

export function normalizeImageRect(
  start: ImagePoint,
  end: ImagePoint,
  imageWidth: number,
  imageHeight: number,
): ImageRect {
  const x1 = Math.max(0, Math.min(imageWidth, Math.min(start.x, end.x)));
  const y1 = Math.max(0, Math.min(imageHeight, Math.min(start.y, end.y)));
  const x2 = Math.max(0, Math.min(imageWidth, Math.max(start.x, end.x)));
  const y2 = Math.max(0, Math.min(imageHeight, Math.max(start.y, end.y)));
  return {
    x: Math.round(x1),
    y: Math.round(y1),
    width: Math.round(x2 - x1),
    height: Math.round(y2 - y1),
  };
}

export function zoomAroundViewportPoint(
  current: ImageViewTransform,
  viewportPoint: ImagePoint,
  nextScale: number,
): ImageViewTransform {
  const clampedScale = Math.min(8, Math.max(0.1, nextScale));
  const imgPt = viewToImage(viewportPoint, current);
  return {
    scale: clampedScale,
    offsetX: viewportPoint.x - imgPt.x * clampedScale,
    offsetY: viewportPoint.y - imgPt.y * clampedScale,
  };
}

export function isLowConfidenceNote(note: ChartNote): boolean {
  return (
    note.source?.confidence !== undefined &&
    note.source.confidence < LOW_CONFIDENCE_THRESHOLD
  );
}

export function getPositionedImageNotes(notes: readonly ChartNote[]): ChartNote[] {
  return notes.filter(
    (n) => n.source?.x !== undefined && n.source?.y !== undefined,
  );
}

export function hitTestImageNotes(
  viewportPoint: ImagePoint,
  notes: readonly ChartNote[],
  transform: ImageViewTransform,
  hitRadiusPx = 14,
): ChartNote | null {
  let closest: ChartNote | null = null;
  let closestDist = hitRadiusPx;

  for (const note of notes) {
    if (note.source?.x === undefined || note.source?.y === undefined) continue;
    const viewPt = imageToView({ x: note.source.x, y: note.source.y }, transform);
    const dist = Math.hypot(viewportPoint.x - viewPt.x, viewportPoint.y - viewPt.y);
    if (dist <= closestDist) {
      closest = note;
      closestDist = dist;
    }
  }

  return closest;
}
