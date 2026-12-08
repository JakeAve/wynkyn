import { assertEquals } from "@std/assert";
import type { PageInfo } from "./book-model.ts";
import { memoryStore, type SegmentRow } from "./page-store.ts";
import type { CachedRender } from "./preview-cache.ts";

const info = (firstLine: number): PageInfo => ({
  facts: {} as PageInfo["facts"],
  firstLine,
  end: null,
});
const row = (n: number): SegmentRow => ({
  pages: Array.from({ length: n }, (_, i) => info(i)),
  problems: [],
});
const page = (line: number) => `<div data-line="${line}"></div>`;

function manifest(keys: string[]): CachedRender {
  return {
    segments: keys.map((key) => ({
      id: key,
      key,
      line: 0,
      opens: "page",
      ids: [],
    })),
  } as unknown as CachedRender;
}

Deno.test("put then read a page range", async () => {
  const s = memoryStore();
  await s.write([{
    key: "a",
    row: row(4),
    pages: [page(0), page(1), page(2), page(3)],
  }]);
  assertEquals(await s.pages("a", 1, 3), [page(1), page(2)]);
  assertEquals((await s.pages("a"))?.length, 4);
  assertEquals(await s.pages("b"), null);
});

Deno.test("splice keeps the head, adds the new pages, shifts the tail", async () => {
  const s = memoryStore();
  await s.write([{
    key: "a",
    row: row(4),
    pages: [page(0), page(10), page(20), page(30)],
  }]);
  const splice = (from: string) => ({ from, restart: 1, end: 3, shift: 5 });
  await s.write([
    { key: "b", row: row(4), pages: [page(11), page(15)], splice: splice("a") },
  ]);
  assertEquals(await s.pages("b"), [page(0), page(11), page(15), page(35)]);
  assertEquals(await s.pages("a"), [page(0), page(10), page(20), page(30)]);
  await s.write([
    { key: "c", row: row(1), pages: [page(0)], splice: splice("missing") },
  ]);
  assertEquals(await s.segment("c"), null);
});

Deno.test("a manifest naming a missing row is null", async () => {
  const s = memoryStore();
  await s.write([{ key: "a", row: row(1), pages: [page(0)] }]);
  await s.saveManifest("book", manifest(["a", "b"]));
  assertEquals(await s.restore("book"), null);
  await s.write([{ key: "b", row: row(1), pages: [page(0)] }]);
  assertEquals((await s.restore("book"))?.segments.length, 2);
});

Deno.test("sweep keeps the keys a book named before, drops the rest", async () => {
  const s = memoryStore();
  for (const k of ["a", "b"]) {
    await s.write([{ key: k, row: row(1), pages: [page(0)] }]);
  }
  await s.saveManifest("book", manifest(["a", "b"]));
  for (const k of ["c", "orphan"]) {
    await s.write([{ key: k, row: row(1), pages: [page(0)] }]);
  }
  await s.saveManifest("book", manifest(["c"]));
  assertEquals((await s.restore("book"))?.render.kept, ["a", "b"]);
  assertEquals(await s.segment("orphan"), null);
  for (const k of ["a", "b", "c"]) assertEquals(await s.segment(k), row(1));
  await s.drop("book");
  assertEquals(await s.segment("c"), null);
});
