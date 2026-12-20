import { describe, expect, it } from 'vitest';
import type { ChartNote } from '../core/chart/types';
import { rational } from '../core/timing/rational';
import {
  getPositionedImageNotes,
  hitTestImageNotes,
  imageToView,
  isLowConfidenceNote,
  normalizeImageRect,
  viewToImage,
  zoomAroundViewportPoint,
} from './imageViewerGeometry';

describe('imageViewerGeometry (M6)', () => {
  it('converts between image and viewport coordinates cleanly', () => {
    const transform = { scale: 1.5, offsetX: 40, offsetY: -20 };
    const viewPt = imageToView({ x: 100, y: 200 }, transform);
    expect(viewPt).toEqual({ x: 190, y: 280 });
    expect(viewToImage(viewPt, transform)).toEqual({ x: 100, y: 200 });
  });

  it('keeps the focal image point stationary when zooming around viewport cursor', () => {
    const initial = { scale: 1, offsetX: 20, offsetY: 30 };
    const cursor = { x: 120, y: 180 };
    const imgBefore = viewToImage(cursor, initial);

    const zoomed = zoomAroundViewportPoint(initial, cursor, 2);
    const imgAfter = viewToImage(cursor, zoomed);

    expect(imgAfter.x).toBeCloseTo(imgBefore.x, 8);
    expect(imgAfter.y).toBeCloseTo(imgBefore.y, 8);
  });

  it('normalizes and clamps region selection rectangles to image bounds', () => {
    const rect = normalizeImageRect({ x: 300, y: 400 }, { x: -20, y: 100 }, 816, 1200);
    expect(rect).toEqual({ x: 0, y: 100, width: 300, height: 300 });
  });

  it('hit-tests positioned image notes and flags low confidence notes', () => {
    const notes: ChartNote[] = [
      {
        id: 'n1',
        position: rational(0, 1),
        type: 'don',
        source: { kind: 'image', x: 100, y: 100, confidence: 0.95 },
      },
      {
        id: 'n2',
        position: rational(1, 4),
        type: 'ka',
        source: { kind: 'image', x: 120, y: 100, confidence: 0.55 },
      },
      {
        id: 'n3',
        position: rational(1, 2),
        type: 'bigDon',
        source: { kind: 'text', line: 5, column: 1 },
      },
    ];

    expect(getPositionedImageNotes(notes)).toHaveLength(2);
    expect(isLowConfidenceNote(notes[0]!)).toBe(false);
    expect(isLowConfidenceNote(notes[1]!)).toBe(true);
    expect(isLowConfidenceNote(notes[2]!)).toBe(false);

    const transform = { scale: 2, offsetX: 0, offsetY: 0 };
    // (100, 100) -> view (200, 200); (120, 100) -> view (240, 200)
    const hit1 = hitTestImageNotes({ x: 203, y: 198 }, notes, transform);
    expect(hit1?.id).toBe('n1');

    const hit2 = hitTestImageNotes({ x: 238, y: 202 }, notes, transform);
    expect(hit2?.id).toBe('n2');

    const miss = hitTestImageNotes({ x: 500, y: 500 }, notes, transform);
    expect(miss).toBeNull();
  });
});
