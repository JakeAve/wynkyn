import { assertEquals } from "@std/assert";
import { pagesOfRow, reanchor, rowOfPage, windowOf } from "./window.ts";

const v = { height: 100, rowHeight: 50, rows: 100 };

Deno.test("windowOf clamps at the top, fills mid book and stops at the last row", () => {
  assertEquals(windowOf({ ...v, scrollTop: 0 }, 3), { first: 0, last: 8 });
  assertEquals(windowOf({ ...v, scrollTop: 2000 }, 3), { first: 34, last: 48 });
  assertEquals(windowOf({ ...v, scrollTop: 4900 }, 3), { first: 92, last: 99 });
});

Deno.test("rowOfPage puts page 1 alone then pairs", () => {
  assertEquals([0, 1, 2, 3, 4].map(rowOfPage), [0, 1, 1, 2, 2]);
  for (const i of [0, 1, 2, 3, 4]) {
    const { first, last } = pagesOfRow(rowOfPage(i));
    assertEquals(first <= i && i <= last, true);
  }
});

Deno.test("reanchor follows inserted pages above", () => {
  assertEquals(reanchor({ index: 10, offset: 7 }, (i) => i >= 4 ? i + 2 : i), {
    index: 12,
    offset: 7,
  });
});

Deno.test("reanchor takes the next surviving page when the anchor is gone", () => {
  const moved = (i: number) => i === 5 || i === 6 ? -1 : i > 6 ? i - 2 : i;
  assertEquals(reanchor({ index: 5, offset: 7 }, moved, 10), {
    index: 5,
    offset: 0,
  });
  assertEquals(reanchor({ index: 9, offset: 3 }, () => -1, 10), {
    index: 0,
    offset: 0,
  });
});
