/** Rows of slots to keep filled on each side of the viewport. */
export const SCREENS = 3;

/** Spread rows hold two slots; page 1, the first recto, sits alone on row 0. */
export function rowOfPage(index: number): number {
  return Math.ceil(index / 2);
}

/** The first and last slot of spread row `row`. */
export function pagesOfRow(row: number): { first: number; last: number } {
  return row ? { first: 2 * row - 1, last: 2 * row } : { first: 0, last: 0 };
}

export function windowOf(
  v: { scrollTop: number; height: number; rowHeight: number; rows: number },
  screens: number,
): { first: number; last: number } {
  const last = v.rows - 1;
  const clamp = (n: number) => Math.min(last, Math.max(0, n));
  return {
    first: clamp(Math.floor((v.scrollTop - screens * v.height) / v.rowHeight)),
    last: clamp(
      Math.floor((v.scrollTop + (screens + 1) * v.height) / v.rowHeight),
    ),
  };
}

/**
 * Keeps the reader's place when slots change. `moved` maps an old slot index
 * to its new index, or -1 when that slot is gone; a gone anchor falls to the
 * next surviving slot before it (offset 0), else the last one before it.
 * `count` is the old slot count, bounding that search.
 */
export function reanchor(
  before: { index: number; offset: number },
  moved: (index: number) => number,
  count = before.index + 1,
): { index: number; offset: number } {
  const at = moved(before.index);
  if (at >= 0) return { index: at, offset: before.offset };
  for (let i = before.index + 1; i < count; i++) {
    const to = moved(i);
    if (to >= 0) return { index: to, offset: 0 };
  }
  for (let i = before.index - 1; i >= 0; i--) {
    const to = moved(i);
    if (to >= 0) return { index: to, offset: 0 };
  }
  return { index: 0, offset: 0 };
}
