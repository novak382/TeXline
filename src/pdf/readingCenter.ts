import type { PdfFitMode } from '../core/settingsSchema';

export interface PdfReadingCenter {
  page: number;
  x: number;
  y: number;
  fit: PdfFitMode;
  scale: number;
}

// Both PDF surfaces exchange page fractions, never DOM pixels from another window.
export function readingCenter(value: unknown): PdfReadingCenter | undefined {
  const c = value as PdfReadingCenter | undefined;
  if (!c || !Number.isInteger(c.page) || c.page < 1 || !Number.isFinite(c.x) || !Number.isFinite(c.y) ||
      !Number.isFinite(c.scale) || c.scale <= 0 || !['fitWidth', 'fitContent', 'fitPage', 'actual'].includes(c.fit)) return;
  return { page: c.page, x: c.x, y: c.y, fit: c.fit, scale: c.scale };
}
