import { assertEquals } from "@std/assert";
import type { PageNumberingConfig } from "../../metadata/css-generator.ts";
import type { PageFacts, Segment } from "../../renderer/page-map-types.ts";
import "../../renderer/folios.js";
import { BookModel, type PlanAssembly } from "./book-model.ts";
import { queueOrder, settled, standing } from "./landing.ts";

const { planAssembly } = (globalThis as unknown as {
  BookPageMap: { planAssembly: PlanAssembly };
}).BookPageMap;

const numbering: PageNumberingConfig = {
  front: { style: "roman-lower", show: true },
  body: { style: "arabic", show: true },
  back: { style: "arabic", show: true },
  openers: { position: null },
};
const facts = (): PageFacts => ({
  zone: "body",
  display: false,
  blank: false,
  empty: false,
  chapterStarts: [],
  partStarts: [],
  matter: [],
  chapterTitles: [],
  partTitles: [],
  chapterNumbers: [],
  partNumbers: [],
  anchors: [],
});
const ids = ["a", "b", "c", "d", "e"];
const segs: Segment[] = ids.map((id, i) => ({
  id,
  html: "",
  line: i * 10 + 1,
  opens: "page",
  reads: [],
  ids: [id],
}));
const keys = (k: string) => new Map(segs.map((s) => [s, k + s.id]));
const setBook = (m: BookModel, k: string) =>
  m.setBook(segs, keys(k), k, numbering);
const lay = (m: BookModel, k: string, which = ids) =>
  which.forEach((id) =>
    m.setLaid(id, k + id, [{ facts: facts(), firstLine: 1, end: null }], [])
  );

function laidBook(): BookModel {
  const m = new BookModel(planAssembly);
  setBook(m, "1");
  lay(m, "1");
  return m;
}

Deno.test("queueOrder: pending segments, nearest the centred page first", () => {
  const m = laidBook();
  setBook(m, "2");
  assertEquals(queueOrder(m, 2), ["c", "b", "d", "a", "e"]);
  lay(m, "2", ["c"]);
  assertEquals(queueOrder(m, 2), ["b", "d", "a", "e"]);
});

Deno.test("queueOrder: never-laid segments sort by manuscript distance", () => {
  const m = new BookModel(planAssembly);
  setBook(m, "1");
  assertEquals(queueOrder(m, 0), ids);
  lay(m, "1", ["d"]);
  assertEquals(queueOrder(m, 0), ["c", "e", "b", "a"]);
});

Deno.test("standing: exact, provisional after a pending one, unknown before a never-laid one", () => {
  const m = laidBook();
  assertEquals(standing(m, 4), "exact");
  setBook(m, "2");
  assertEquals(standing(m, 0), "exact");
  assertEquals(standing(m, 3), "provisional");
  lay(m, "2", ["a", "b", "c"]);
  assertEquals(standing(m, 3), "exact");

  const cold = new BookModel(planAssembly);
  setBook(cold, "1");
  lay(cold, "1", ["d"]);
  assertEquals(standing(cold, 0), "unknown");
});

Deno.test("settled needs every segment laid and the seed stable", () => {
  const m = new BookModel(planAssembly);
  setBook(m, "1");
  lay(m, "1", ["a", "b", "c", "d"]);
  assertEquals(settled(m, true), false);
  lay(m, "1", ["e"]);
  assertEquals(settled(m, false), false);
  assertEquals(settled(m, true), true);
  setBook(m, "2");
  assertEquals(settled(m, true), false);
});

Deno.test("progress counts chapters until every one is laid, then pages", () => {
  const m = new BookModel(planAssembly);
  setBook(m, "1");
  lay(m, "1", ["a", "b"]);
  assertEquals(m.progress(), { laid: 2, total: 5, unit: "chapters" });
  lay(m, "1", ["c", "d", "e"]);
  assertEquals(m.progress(), { laid: 5, total: 5, unit: "pages" });
  setBook(m, "2");
  lay(m, "2", ["a", "b"]);
  assertEquals(m.progress(), { laid: 2, total: 5, unit: "pages" });
});
