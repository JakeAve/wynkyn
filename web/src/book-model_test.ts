import { assertEquals } from "@std/assert";
import type { PageNumberingConfig } from "../../metadata/css-generator.ts";
import type { PageFacts, Segment } from "../../renderer/page-map-types.ts";
import "../../renderer/folios.js";
import { BookModel, type PlanAssembly } from "./book-model.ts";

const { planAssembly } = (globalThis as unknown as {
  BookPageMap: { planAssembly: PlanAssembly };
}).BookPageMap;

const numbering: PageNumberingConfig = {
  front: { style: "roman-lower", show: true },
  body: { style: "arabic", show: true },
  back: { style: "arabic", show: true },
  openers: { position: null },
};

const facts = (p: Partial<PageFacts> = {}): PageFacts => ({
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
  ...p,
});
const page = (firstLine: number | null, p: Partial<PageFacts> = {}) => ({
  facts: facts(p),
  firstLine,
  end: null,
});
const seg = (
  id: string,
  line: number,
  opens: Segment["opens"] = "page",
): Segment => ({ id, html: "", line, opens, reads: [], ids: [id] });

function book(segments: Segment[]): BookModel {
  const m = new BookModel(planAssembly);
  m.setBook(
    segments,
    new Map(segments.map((s) => [s, s.id])),
    "g1",
    numbering,
  );
  return m;
}

const where = (m: BookModel) => m.slots().map((s) => `${s.segment}:${s.page}`);

Deno.test("turns: one per line, the first page that begins in it", () => {
  const a = seg("a", 1);
  const m = book([a]);
  // Line 5's block runs onto page 2, which also begins at 5.
  m.setLaid(
    "a",
    "a",
    [page(1, { chapterStarts: ["c"] }), page(5), page(5), page(9)],
    [],
  );
  assertEquals(m.turns(), [
    { line: 1, page: "1" },
    { line: 5, page: "2" },
    { line: 9, page: "4" },
  ]);
  assertEquals(m.pageOfLine(7), 1);
  assertEquals(m.pageOfLine(0), -1);
});

Deno.test("nextOpener steps past `from` either way, -1 at the ends", () => {
  const m = book([seg("whole", 0)]);
  const o = { chapterStarts: ["c"] };
  m.setLaid("whole", "whole", [page(1, o), page(3), page(5, o), page(7)], []);
  assertEquals(
    [[0, 1], [2, 1], [3, -1], [2, -1], [0, -1]].map(([from, dir]) =>
      m.nextOpener(from!, dir as 1 | -1)
    ),
    [2, -1, 2, 0, -1],
  );
});

Deno.test("a blank goes before a recto opener that would land verso", () => {
  const a = seg("a", 1);
  const b = seg("matter-colophon", 20, "right");
  const m = book([a, b]);
  m.setLaid("a", "a", [page(1)], []);
  m.setLaid("matter-colophon", "matter-colophon", [
    page(20, { anchors: ["matter-colophon"] }),
  ], [
    { page: 1, message: "x" },
  ]);
  assertEquals(where(m), ["a:0", "null:-1", "matter-colophon:0"]);
  assertEquals(m.problems()[0], { page: 3, message: "x" });
  assertEquals(m.pageOfAnchor("matter-colophon"), 2);
  assertEquals(m.endsWithColophon(), true);
});

Deno.test("a book laid out whole ends with its colophon by the anchor", () => {
  const m = book([seg("whole", 0)]);
  m.setLaid("whole", "whole", [page(1), page(20)], []);
  assertEquals(m.endsWithColophon(), false);
  m.setLaid("whole", "whole", [
    page(1),
    page(20, { anchors: ["matter-colophon"] }),
  ], []);
  assertEquals(m.endsWithColophon(), true);
});

Deno.test("a segment's new page count renumbers the slots after it", () => {
  const a = seg("a", 1);
  const b = seg("b", 10);
  const m = book([a, b]);
  m.setLaid("a", "a", [page(1)], []);
  m.setLaid("b", "b", [page(10)], []);
  assertEquals(m.slots()[1]!.entry.folioText, "2");
  m.setBook([a, b], new Map([[a, "a2"], [b, "b"]]), "g1", numbering);
  m.setLaid("a", "a2", [page(1), page(4)], []);
  assertEquals(where(m), ["a:0", "a:1", "b:0"]);
  assertEquals(m.slots()[2]!.entry.folioText, "3");
});

Deno.test("a pending segment keeps its old slots; a never-laid one has none", () => {
  const a = seg("a", 1);
  const b = seg("b", 10);
  const m = book([a]);
  m.setLaid("a", "a", [page(1), page(3)], []);
  m.setBook([a, b], new Map([[a, "a2"], [b, "b"]]), "g2", numbering);
  assertEquals(m.segment("a")!.pending, true);
  assertEquals(where(m), ["a:0", "a:1"]);
  // A landing for a key the book has moved past changes nothing.
  m.setLaid("a", "a", [page(1)], []);
  assertEquals(m.pageCount(), 2);
  assertEquals(m.segment("b")!.pages, null);
  m.setBook([b], new Map([[b, "b"]]), "g2", numbering);
  assertEquals(m.pageCount(), 0);
  assertEquals(m.segment("a"), undefined);
});

Deno.test("a kept segment's lines move with it", () => {
  const a = seg("a", 3);
  const m = book([a]);
  m.setLaid("a", "a", [page(3), page(7)], []);
  const moved = seg("a", 5);
  m.setBook([moved], new Map([[moved, "a"]]), "g1", numbering);
  assertEquals(m.segment("a")!.pending, false);
  assertEquals(m.turns().map((t) => t.line), [5, 9]);
});

Deno.test("a checked page is owed again when its place or furniture moves", () => {
  const a = seg("a", 1);
  const b = seg("b", 10);
  const m = book([a, b]);
  m.setLaid("a", "a", [page(1)], []);
  m.setLaid("b", "b", [page(10)], []);
  const pages = () => m.slots().filter((s) => s.segment).map((s) => s.index);
  assertEquals(m.unchecked("f"), pages());
  for (const i of pages()) m.setChecked(i, [], "f");
  assertEquals(m.unchecked("f"), []);
  assertEquals(m.unchecked("g"), pages());
  // a grows a page: b keeps its key but turns to the other side.
  m.setBook([a, b], new Map([[a, "a2"], [b, "b"]]), "g1", numbering);
  m.setLaid("a", "a2", [page(1), page(4)], []);
  assertEquals(m.unchecked("f"), pages());
});

Deno.test("a checked page's problems follow its slot and go with its key", () => {
  const a = seg("a", 1);
  const b = seg("b", 10);
  const m = book([a, b]);
  m.setLaid("a", "a", [page(1)], []);
  m.setLaid("b", "b", [page(10)], []);
  m.setChecked(1, [{ page: 2, message: "low dpi" }]);
  m.setBook([a, b], new Map([[a, "a2"], [b, "b"]]), "g1", numbering);
  m.setLaid("a", "a2", [page(1), page(4)], []);
  const paged = () => m.problems().filter((p) => p.page !== null);
  assertEquals(paged(), [{ page: 3, message: "low dpi" }]);
  m.setBook([a, b], new Map([[a, "a2"], [b, "b2"]]), "g1", numbering);
  assertEquals(paged(), []);
});

Deno.test("a pending segment's old pages are not checked under its new key", () => {
  const a = seg("a", 1);
  const m = book([a]);
  m.setLaid("a", "a", [page(1)], []);
  m.setBook([a], new Map([[a, "a2"]]), "g2", numbering);
  m.setChecked(0, [{ page: 1, message: "low dpi" }], "f");
  m.setLaid("a", "a2", [page(1)], []);
  assertEquals(m.unchecked("f"), [0]);
  assertEquals(m.problems().filter((p) => p.page !== null), []);
});

Deno.test("revert: laid segments go back to their keys, never-laid stay pending", () => {
  const a = seg("a", 1);
  const b = seg("b", 10);
  const m = book([a]);
  m.setLaid("a", "a", [page(1)], []);
  m.setBook([a, b], new Map([[a, "a2"], [b, "b"]]), "g2", numbering);
  m.revert(new Map([["a", "a"]]));
  assertEquals(m.segment("a")!.key, "a");
  assertEquals(m.segment("a")!.pending, false);
  assertEquals(m.segment("a")!.generation, "g1");
  assertEquals(m.segment("b")!.pending, true);
});
