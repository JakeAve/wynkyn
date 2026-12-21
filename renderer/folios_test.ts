import { assertEquals } from "@std/assert";
import type { NumberingStyle } from "../metadata/types.ts";
import type { HeadSwitches, RangeHead } from "../metadata/css-generator.ts";
import type {
  AssemblyPlan,
  Laid,
  PageProblem,
  Seed,
  Segment,
} from "./page-map-types.ts";
import { parseTemplate } from "../metadata/template.ts";
import "./folios.js";

type Zone = "front" | "body" | "back";
type ZoneNumbering = { style: NumberingStyle; show: boolean };
type PageNumberingConfig = Record<Zone, ZoneNumbering> & {
  openers?: { position: string | null };
  folios?: HeadSwitches;
  heads?: HeadSwitches;
  ranges?: RangeHead[];
};
type PageFacts = {
  zone: Zone | null;
  display: boolean;
  blank: boolean;
  empty: boolean;
  chapterStarts: string[];
  partStarts: string[];
  matter: string[];
  chapterTitles: string[];
  partTitles: string[];
  chapterNumbers: string[];
  partNumbers: string[];
  anchors: string[];
};
type PageEntry =
  & Omit<
    PageFacts,
    | "zone"
    | "chapterTitles"
    | "partTitles"
    | "chapterNumbers"
    | "partNumbers"
    | "chapterStarts"
    | "partStarts"
    | "matter"
  >
  & {
    index: number;
    opener: boolean;
    zone: Zone;
    head: boolean;
    folio: number;
    folioText: string;
    refText: string;
    chapterTitle: string;
    partTitle: string;
    partNumber: string;
    chapterFirst: string;
    chapterLast: string;
  };
type RenderResult = { map: PageEntry[]; seed: Seed; problems: PageProblem[] };

const {
  formatFolio,
  formatNumber,
  buildPageMap,
  rangeValue,
  anchorFolios,
  checkPageMap,
  digest,
  settle,
  planAssembly,
  settleSegments,
  drawnBox,
} = (globalThis as unknown as {
  BookPageMap: {
    drawnBox(
      w: number,
      h: number,
      side: number,
      position: string,
      turns: number,
    ): { left: number; top: number; right: number; bottom: number };
    formatFolio(n: number, style: NumberingStyle): string;
    formatNumber(n: number, style: NumberingStyle): string;
    buildPageMap(f: PageFacts[], n: PageNumberingConfig): PageEntry[];
    rangeValue(entry: PageEntry, range: RangeHead): string;
    anchorFolios(map: PageEntry[]): Seed;
    checkPageMap(map: PageEntry[], expected: string[]): PageProblem[];
    digest(map: PageEntry[]): {
      zones: Record<string, [number, number]>;
      anchors: Seed;
      blanks: number[];
    };
    settle(
      r: (seed: Seed) => Promise<RenderResult>,
      seed: Seed,
      maxPasses?: number,
    ): Promise<RenderResult & { passes: number }>;
    planAssembly(
      parts: Array<
        {
          opens: Segment["opens"];
          facts: PageFacts[];
          problems: PageProblem[];
          ids: string[];
          reads: string[];
        }
      >,
      n: PageNumberingConfig,
    ): AssemblyPlan;
    settleSegments(
      segments: Segment[],
      layOut: (s: Segment, seed: Seed) => Promise<Laid>,
      assembleAll: (laid: Laid[]) => RenderResult,
      seed: Seed,
      maxPasses?: number,
    ): Promise<(RenderResult & { passes: number }) | null>;
  };
}).BookPageMap;

const numbering: PageNumberingConfig = {
  front: { style: "roman-lower", show: true },
  body: { style: "arabic", show: true },
  back: { style: "arabic", show: true },
};
const page = (p: Partial<PageFacts> = {}): PageFacts => ({
  zone: null,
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

Deno.test("formatFolio covers every page style", () => {
  assertEquals(formatFolio(1994, "roman-upper"), "MCMXCIV");
  assertEquals(formatFolio(4, "roman-lower"), "iv");
  assertEquals(
    [1, 26, 27, 52, 703].map((n) => formatFolio(n, "alpha-lower")),
    ["a", "z", "aa", "az", "aaa"],
  );
  assertEquals(formatFolio(28, "alpha-upper"), "AB");
  assertEquals(formatFolio(7, "words"), "7");
  assertEquals(formatFolio(7, "none"), "");
});

Deno.test("formatNumber spells words for chapters and parts; the page map's folio doesn't", () => {
  assertEquals(formatNumber(7, "words"), "Seven");
  assertEquals(formatNumber(42, "words"), "Forty-Two");
  assertEquals(formatNumber(100, "words"), "100");
  assertEquals(
    formatNumber(1994, "roman-upper"),
    formatFolio(1994, "roman-upper"),
  );
});

Deno.test("front counts in roman, body restarts at 1, back continues", () => {
  const map = buildPageMap([
    page(), // first page, no zone: front
    page({ zone: "front", display: true }),
    page({ zone: "front" }),
    page({ zone: "body" }),
    page({ zone: "body" }),
    page({ zone: "back" }),
  ], numbering);
  assertEquals(map.map((p) => [p.zone, p.folio, p.folioText]), [
    ["front", 1, "i"],
    ["front", 2, ""],
    ["front", 3, "iii"],
    ["body", 1, "1"],
    ["body", 2, "2"],
    ["back", 3, "3"],
  ]);
  const hidden = buildPageMap([page({ zone: "body" })], {
    ...numbering,
    body: { style: "arabic", show: false },
  });
  assertEquals(hidden[0]?.folioText, "");
});

Deno.test("TOC/ref numbers ignore show: false, display pages and style none", () => {
  const map = buildPageMap([
    page({ zone: "front", display: true, anchors: ["title-page"] }),
    page({ zone: "front", anchors: ["preface"] }),
    page({ zone: "body", anchors: ["one"] }),
    page({ display: true, anchors: ["plate"] }),
    page({ zone: "back", anchors: ["notes"] }),
  ], {
    front: { style: "roman-lower", show: false },
    body: { style: "arabic", show: true },
    back: { style: "none", show: true },
  });
  assertEquals(map.map((p) => p.folioText), ["", "", "1", "", ""]);
  assertEquals(anchorFolios(map), {
    "title-page": "i",
    preface: "ii",
    one: "1",
    plate: "2",
    notes: "3",
  });
});

Deno.test("a plate counts, shows no folio, and titles carry past it", () => {
  const map = buildPageMap([
    page({ zone: "body", chapterTitles: ["One"], partTitles: ["Part"] }),
    page({ display: true }), // plate: inherits body
    page({ zone: "body", anchors: ["x"] }),
    page({ zone: "body", chapterTitles: ["Two", "Three"] }),
    page({ blank: true, empty: true }),
    page({ zone: "back" }),
  ], numbering);
  assertEquals(
    map.map((p) => [p.zone, p.folioText, p.chapterTitle, p.partTitle]),
    [
      ["body", "1", "One", "Part"],
      ["body", "", "", ""],
      ["body", "3", "One", "Part"],
      ["body", "4", "Two", "Part"],
      ["body", "", "", ""], // blank: neither folio nor head
      ["back", "6", "", ""],
    ],
  );
  assertEquals(anchorFolios(map), { x: "3" });
  assertEquals(digest(map), {
    zones: { body: [1, 5], back: [6, 6] },
    anchors: { x: "3" },
    blanks: [5],
  });
});

Deno.test("openers keep their folio but no running head; blanks lose both (§4.8)", () => {
  const map = buildPageMap([
    page({ zone: "body", partStarts: ["p"], partTitles: ["Part"] }),
    page({ zone: "body" }),
    page({ blank: true, empty: true }), // forced recto
    page({ zone: "body", chapterStarts: ["one"], chapterTitles: ["One"] }),
    page({ zone: "body" }),
    page({ zone: "back", matter: ["m"] }),
  ], numbering);
  assertEquals(
    map.map((p) => [p.folioText, p.refText, p.head, p.chapterTitle]),
    [
      ["1", "1", false, ""],
      ["2", "2", true, ""],
      ["", "3", false, ""],
      ["4", "4", false, ""],
      ["5", "5", true, "One"],
      ["6", "6", false, ""],
    ],
  );
  assertEquals(map[1]?.partTitle, "Part");
});

Deno.test("running.show: a section shows its head when its group's switch, or an exception, says so (§4.8)", () => {
  const facts = [
    page({ zone: "front", matter: ["a"] }),
    page({ zone: "front", display: true, matter: ["b"] }),
    page({ zone: "front" }), // b's notes
    page({ zone: "body", partStarts: ["p"], partTitles: ["Part"] }),
    page({ blank: true, empty: true }),
    page({ zone: "body", chapterStarts: ["one"], chapterTitles: ["One"] }),
    page({ zone: "body", partStarts: ["p2"], chapterStarts: ["two"] }),
    page({ zone: "body" }),
    page({ display: true }), // a plate
    page({ zone: "back", matter: ["z"] }),
  ];
  const heads = (on: Partial<HeadSwitches>): HeadSwitches => ({
    blank: false,
    chapters: false,
    parts: false,
    front: false,
    back: false,
    ...on,
    except: { chapters: [], parts: [], front: [], back: [], ...on.except },
  });
  for (
    const [on, want] of [
      [{}, "_______h__"],
      [{ front: true }, "hhh____h__"],
      [{ front: true, except: { front: ["b"] } }, "h______h__"],
      [{ except: { front: ["b"] } }, "_hh____h__"],
      [{ blank: true }, "____h__hh_"],
      [{ chapters: true }, "_____h_h__"],
      [{ chapters: true, parts: true }, "___h_hhh__"],
      [
        { chapters: true, parts: true, except: { parts: ["p2"] } },
        "___h_h_h__",
      ],
      [{ back: true }, "_______h_h"],
    ] as Array<[Partial<HeadSwitches>, string]>
  ) {
    const map = buildPageMap(facts, { ...numbering, heads: heads(on) });
    assertEquals(
      map.map((p) => p.head ? "h" : "_").join(""),
      want,
      JSON.stringify(on),
    );
  }
  const all = buildPageMap(facts, {
    ...numbering,
    heads: heads({
      blank: true,
      chapters: true,
      parts: true,
      front: true,
      back: true,
    }),
  });
  assertEquals(
    all.map((p) => p.chapterTitle),
    ["", "", "", "", "", "One", "One", "One", "One", ""],
  );
  assertEquals(
    all.map((p) => p.opener ? "o" : "_").join(""),
    "___o_oo___",
  );
});

Deno.test("chapter ranges: every chapter on a page, carried past pages with none, only where titles print (§4.8)", () => {
  const on = {
    blank: false,
    chapters: true,
    parts: true,
    front: false,
    back: true,
    except: { chapters: [], parts: [], front: [], back: [] },
  };
  const facts = [
    page({ zone: "body", chapterStarts: ["c1"], chapterNumbers: ["1"] }),
    page({ zone: "body", chapterStarts: ["c2"], chapterNumbers: ["1", "2"] }),
    page({ zone: "body", partStarts: ["p"], partTitles: ["Part"] }),
    page({ display: true }), // a plate
    page({ zone: "body" }),
    page({ zone: "back", matter: ["z"] }),
  ];
  const range = (map: PageEntry[]) =>
    map.map((p) => `${p.chapterFirst}-${p.chapterLast}`);
  assertEquals(range(buildPageMap(facts, { ...numbering, heads: on })), [
    "1-1",
    "1-2",
    "2-2",
    "-",
    "2-2",
    "-",
  ]);
  // Openers off: their pages print nothing, and the number still carries.
  assertEquals(
    range(buildPageMap(facts, {
      ...numbering,
      heads: { ...on, chapters: false, parts: false },
    })),
    ["-", "-", "-", "-", "2-2", "-"],
  );
});

Deno.test("rangeValue fills the one or the many template as CSS", () => {
  const [one, two, none] = buildPageMap([
    page({ zone: "body", chapterNumbers: ["III"], partTitles: ["Part"] }),
    page({ zone: "body", chapterNumbers: ["III", "IV"] }),
    page({ zone: "back" }),
  ], numbering);
  const head = (one: string, many: string | null = null): RangeHead => ({
    name: "--chapter-head-odd-0",
    one: parseTemplate(one),
    many: many === null ? null : parseTemplate(many),
  });
  const fill = (e: PageEntry | undefined, r: RangeHead) => rangeValue(e!, r);
  const label = head("Chapter {range}", "Chapters {range}");
  assertEquals(fill(one, label), '"Chapter " "III"');
  assertEquals(fill(two, label), '"Chapters " "III\u2013IV"');
  assertEquals(fill(two, head("Ch. {range}")), '"Ch. " "III\u2013IV"');
  assertEquals(
    fill(two, head("{book}, {first} to {last} {nope}")),
    'var(--book-title) ", " "III" " to " "IV" " " ""',
  );
  assertEquals(fill(one, head("{part}")), '"Part"');
  assertEquals(fill(one, head("")), '""');
  assertEquals(fill(none, label), '""');
  assertEquals(fill(two, head("Chapter {number}")), '"Chapter " "III"');
  assertEquals(fill(none, head("{book}")), "var(--book-title)");
  const [opener, carried] = buildPageMap([
    page({ zone: "body", partNumbers: ["II"], chapterNumbers: ["1"] }),
    page({ zone: "body", chapterNumbers: ["2"] }),
  ], numbering);
  assertEquals(fill(opener, head("{part-number}")), '"II"');
  assertEquals(
    fill(carried, head("{part-number}.{number}")),
    '"II" "." "2"',
  );
});

Deno.test("numbering.pages.show: unset is Chicago, a switch or exception sets a folio, never its number (§4.7)", () => {
  const facts = [
    page({ zone: "front", display: true, matter: ["t"] }),
    page({ zone: "front" }), // t's notes
    page({ zone: "front", matter: ["c"] }),
    page({ zone: "body", chapterStarts: ["one"] }),
    page({ blank: true, empty: true }),
    page({ zone: "body", partStarts: ["p"], chapterStarts: ["two"] }),
    page({ zone: "body" }),
  ];
  const folios = (on: Partial<HeadSwitches>): HeadSwitches => ({
    blank: false,
    ...on,
    except: { chapters: [], parts: [], front: [], back: [], ...on.except },
  });
  for (
    const [on, want] of [
      [{}, "__fn_nn"],
      [{ chapters: false }, "__f___n"],
      [{ chapters: false, except: { chapters: ["two"] } }, "__f__nn"],
      [{ parts: false }, "__fn__n"],
      [{ except: { front: ["t", "c"] } }, "ff_n_nn"],
      [{ front: true }, "fffn_nn"],
      [{ front: false, except: { front: ["c"] } }, "__fn_nn"],
      [{ blank: true }, "__fnnnn"],
    ] as Array<[Partial<HeadSwitches>, string]>
  ) {
    const map = buildPageMap(facts, { ...numbering, folios: folios(on) });
    assertEquals(
      map.map((p) => p.folioText ? (p.zone === "front" ? "f" : "n") : "_")
        .join(""),
      want,
      JSON.stringify(on),
    );
    assertEquals(map.map((p) => p.refText).join(""), "iiiiii1234");
  }
});

Deno.test("checkPageMap flags stranded pages and missing anchors", () => {
  const map = buildPageMap([
    page({ zone: "body", anchors: ["a"] }),
    page({ empty: true }),
    page({ blank: true, empty: true }),
  ], numbering);
  assertEquals(checkPageMap(map, ["a", "b", "end"]), [
    { page: 2, message: "stranded page: no text or image" },
    { page: null, message: '"#b" is on no page' },
    { page: null, message: '"#end" is on no page: the render was cut short' },
  ]);
  assertEquals(checkPageMap(map, ["a"]), [
    { page: 2, message: "stranded page: no text or image" },
  ]);
});

Deno.test("settle stops at a fixed point and gives up after 3 passes", async () => {
  const result = (seed: Seed): RenderResult => ({
    map: [],
    seed,
    problems: [],
  });
  const converging = await settle(
    (seed) => Promise.resolve(result(seed.toc ? seed : { toc: "3" })),
    {},
  );
  assertEquals([converging.passes, converging.seed, converging.problems], [
    2,
    { toc: "3" },
    [],
  ]);

  const seen: Seed[] = [];
  const flipping = await settle((seed) => {
    seen.push(seed);
    return Promise.resolve(result({ toc: seed.toc === "3" ? "4" : "3" }));
  }, {});
  assertEquals(seen.length, 3);
  assertEquals(flipping.passes, 3);
  assertEquals(flipping.problems, [
    { page: null, message: "no fixed point after 3 passes" },
  ]);
});

const part = (
  opens: Segment["opens"],
  facts: PageFacts[],
  problems: PageProblem[] = [],
) => ({
  opens,
  facts,
  problems,
  ids: facts.flatMap((f) => f.anchors),
  reads: [] as string[],
});

Deno.test("planAssembly adds a blank only where a segment would miss its side", () => {
  const body = (id: string) => page({ zone: "body", anchors: [id] });
  const plan = planAssembly([
    part("right", [body("a")]), // page 1: a recto already
    part("right", [body("b")]), // page 2 is a verso: blank, then 3
    part("left", [body("c")]), // page 4: a verso already
    part("left", [body("d")]), // page 5 is a recto: blank, then 6
    part("page", [body("e")]), // 7, wherever it falls
    part("right", [body("f")]), // 8 is a verso: blank, then 9
  ], numbering);
  assertEquals(plan.slots, [
    { part: 0, page: 0 },
    null,
    { part: 1, page: 0 },
    { part: 2, page: 0 },
    null,
    { part: 3, page: 0 },
    { part: 4, page: 0 },
    null,
    { part: 5, page: 0 },
  ]);
  assertEquals(digest(plan.map).blanks, [2, 5, 8]);
  assertEquals(plan.problems, []);

  // Page 1 never gets a leading blank, whatever side it asks for.
  assertEquals(planAssembly([part("left", [body("a")])], numbering).slots, [
    { part: 0, page: 0 },
  ]);
});

Deno.test("planAssembly continues folios across segments and offsets problems", () => {
  const plan = planAssembly([
    part("right", [
      page({ zone: "front", anchors: ["toc"] }),
      page({ zone: "front" }),
    ], [{ page: 2, message: "late", warn: true }]),
    part("right", [
      page({ zone: "body", chapterStarts: ["c"], anchors: ["one"] }),
      page({ zone: "body", chapterTitles: [] }),
      page({ zone: "body" }),
    ]),
    part("page", [
      page({ zone: "body", chapterStarts: ["c"], anchors: ["two"] }),
      page({ zone: "body", empty: true }),
    ], [{ page: 1, message: "early" }, { page: null, message: "book" }]),
  ], numbering);
  assertEquals(plan.map.map((p) => p.folioText), [
    "i",
    "ii",
    "1",
    "2",
    "3",
    "4",
    "5",
  ]);
  assertEquals(plan.seed, { toc: "i", one: "1", two: "4" });
  assertEquals(plan.problems, [
    { page: 2, message: "late", warn: true },
    { page: 6, message: "early" },
    { page: null, message: "book" },
    { page: 7, message: "stranded page: no text or image" },
  ]);
});

Deno.test("planAssembly reports an id no page carries", () => {
  const plan = planAssembly([
    { ...part("page", [page({ zone: "body", anchors: ["a"] })]), ids: ["a"] },
    // A segment cut short: its last id never reached a page.
    {
      ...part("page", [page({ zone: "body", anchors: ["b"] })]),
      ids: ["b", "c"],
    },
    { ...part("page", [page({ zone: "back", anchors: ["z"] })]), ids: ["z"] },
  ], numbering);
  assertEquals(plan.problems, [{ page: null, message: '"#c" is on no page' }]);
});

Deno.test("planAssembly reports a {ref} to an id no segment renders", () => {
  const plan = planAssembly([
    {
      ...part("page", [page({ zone: "body", anchors: ["a"] })]),
      reads: ["missing-slug", "z"],
    },
    part("page", [page({ zone: "back", anchors: ["z"] })]),
  ], numbering);
  assertEquals(plan.problems, [
    { page: null, message: '"#missing-slug" is on no page' },
  ]);
});

Deno.test("settleSegments re-lays only the segments whose numbers moved", async () => {
  const seg = (id: string, reads: string[] = []): Segment => ({
    id,
    html: "",
    line: 1,
    opens: "page",
    reads,
    ids: [id],
  });
  const segments = [seg("toc", ["one"]), seg("one"), seg("ref", ["toc"])];
  const lays: string[] = [];
  const layOut = (s: Segment, seed: Seed): Promise<Laid> => {
    lays.push(`${s.id}:${s.reads.map((r) => seed[r] ?? "000").join()}`);
    return Promise.resolve({
      segment: s,
      pages: [],
      // The TOC runs long while its number is unknown.
      facts: s.id === "toc" && !seed.one
        ? [page({ zone: "body", anchors: ["toc"] }), page({ zone: "body" })]
        : [page({ zone: "body", anchors: [s.id] })],
      problems: [],
      sheet: "css",
    });
  };
  const assembleAll = (laid: Laid[]) => {
    const { map, seed, problems } = planAssembly(
      laid.map((l) => ({
        ...l,
        opens: l.segment.opens,
        ids: l.segment.ids,
        reads: l.segment.reads,
      })),
      numbering,
    );
    return { map, seed, problems };
  };
  const result = await settleSegments(segments, layOut, assembleAll, {});
  // "one" prints no number: laid out once.
  assertEquals(lays, [
    "toc:000",
    "one:",
    "ref:000",
    "toc:3",
    "ref:1",
    "toc:2",
  ]);
  assertEquals(result?.seed, { toc: "1", one: "2", ref: "3" });
  assertEquals(result?.passes, 3);

  const odd = await settleSegments(
    segments,
    async (s, seed) => ({
      ...(await layOut(s, seed)),
      sheet: s.id === "ref" ? "other" : "css",
    }),
    assembleAll,
    {},
  );
  assertEquals(odd, null);

  // A cached segment takes this run's sheets: its old ones don't count.
  const cached = await settleSegments(
    segments,
    async (s, seed) => ({
      ...(await layOut(s, seed)),
      sheet: s.id === "ref" ? null : "css",
    }),
    assembleAll,
    {},
  );
  assertEquals(cached?.seed, { toc: "1", one: "2", ref: "3" });
});

Deno.test("drawnBox: art fits its square, hugs its edge, then turns", () => {
  const band = { left: 0, top: 0, right: 100, bottom: 10 };
  assertEquals(drawnBox(200, 20, 100, "center top", 0), band);
  assertEquals(drawnBox(200, 20, 100, "center top", 2), {
    left: 0,
    top: 90,
    right: 100,
    bottom: 100,
  });
  assertEquals(drawnBox(200, 20, 100, "center top", 1), {
    left: 90,
    top: 0,
    right: 100,
    bottom: 100,
  });
  assertEquals(drawnBox(50, 100, 100, "left bottom", 3), {
    left: 0,
    top: 50,
    right: 100,
    bottom: 100,
  });
});
