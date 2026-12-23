import { assert, assertEquals } from "@std/assert";
import type { Metadata } from "../../metadata/types.ts";
import { catalogFor, getProps } from "./style-catalog.ts";
import {
  addable,
  claimedProps,
  coveredBy,
  type FacetEntry,
  FACETS,
  type Kind,
  ownedProps,
  sectionFacets,
  segShown,
  setProp,
  unclaimed,
} from "./facets.ts";

// design.md's entries with their own or extra facets, plus a plain one of
// each kind; caps on so Style claims letter-spacing too.
const ENTRIES: FacetEntry[] = [
  ...(["block", "span", "row", "page"] as Kind[]).map((kind) => ({
    key: "x",
    kind,
  })),
  { key: "body", kind: "block", extras: ["hyphen", "language"] },
  { key: "paragraph", kind: "block", own: ["separate", "findent", "between"] },
  { key: "em", kind: "span", own: ["emph"] },
  { key: "chapter.number", kind: "block", extras: ["numerals"] },
  { key: "chapter.book-title", kind: "block", extras: ["show"] },
  { key: "footnote", kind: "block", extras: ["notes"] },
  { key: "break", kind: "block", extras: ["ornament"] },
  { key: "sidebar", kind: "block", extras: ["indent", "border"] },
  { key: "copyright", kind: "page", extras: ["position"] },
  { key: "toc.entry", kind: "row", extras: ["showlevel", "indent"] },
  { key: "toc.leader", kind: "span", own: ["leader", "font"] },
  { key: "verses.number", kind: "span", extras: ["raised"] },
  { key: "chapter", kind: "page", own: ["sink", "starton"], closed: true },
];

Deno.test("no property is owned by two facets of one entry", () => {
  const caps = { "text-transform": "uppercase" };
  for (const entry of ENTRIES) {
    const shown = sectionFacets(entry, caps, {});
    const all = [
      ...shown,
      ...addable(entry, shown).flatMap((g) => g.facets.map((f) => f.id)),
    ];
    const props = all.flatMap((id) => ownedProps(entry, id, caps));
    assertEquals(props.length, new Set(props).size, entry.key + entry.kind);
  }
});

Deno.test("every facet's rows write one section", () => {
  for (const f of Object.values(FACETS)) {
    for (const r of f.rows) {
      if (f.section) {
        assertEquals(r.prop, undefined, f.id);
        assertEquals(r.path?.[0], f.section, f.id);
      } else assertEquals(r.path, undefined, f.id);
    }
  }
});

Deno.test("sectionFacets: featured, extras, then set facets in table order", () => {
  const props = { color: "red", "line-height": "1.2" };
  assertEquals(sectionFacets({ key: "x", kind: "block" }, props, {}), [
    "font",
    "size",
    "style",
    "align",
    "space",
    "line",
    "color",
  ]);
  assertEquals(
    sectionFacets(
      { key: "body", kind: "block", extras: ["hyphen", "language"] },
      props,
      {},
    ).slice(5),
    ["hyphen", "language", "line", "color"],
  );
  // Space between owns margin-top, so Space above/below stays away.
  assertEquals(
    sectionFacets(
      {
        key: "paragraph",
        kind: "block",
        own: ["separate", "findent", "between"],
      },
      { "margin-top": "1lh" },
      {},
    ),
    ["separate", "findent", "between"],
  );
});

Deno.test("letter-spacing is Style's only on capitals or small caps", () => {
  const entry: FacetEntry = { key: "x", kind: "block" };
  const shown = sectionFacets(entry, {}, {});
  assertEquals(unclaimed(entry, shown, { "letter-spacing": "0.1em" }), [
    "letter-spacing",
  ]);
  assertEquals(
    unclaimed(entry, shown, {
      "letter-spacing": "0.1em",
      "font-variant-caps": "small-caps",
    }),
    [],
  );
});

Deno.test("One page is offered on display pages only, never an opener", () => {
  const meta = { "one-page": { chapter: true, dedication: true } };
  const opener: FacetEntry = {
    key: "chapter",
    kind: "page",
    own: ["sink", "starton"],
  };
  const shown = sectionFacets(opener, {}, meta);
  assertEquals(shown, ["sink", "starton"]);
  const add = addable(opener, shown).flatMap((g) => g.facets.map((f) => f.id));
  assertEquals(add.includes("onepage"), false);
  assertEquals(sectionFacets({ key: "dedication", kind: "page" }, {}, meta), [
    "onepage",
  ]);
});

// Every styled key shows on some entry: under a facet or as a code row, and at
// a path the catalog has an entry for. Returns the code rows.
function codeRowsOf(meta: Metadata, name: string): string[] {
  const catalog = catalogFor(meta);
  const out: string[] = [];
  for (const entry of catalog) {
    const props = getProps(meta, entry);
    const shown = sectionFacets(entry, props, meta);
    const owned = shown.flatMap((id) => ownedProps(entry, id, props));
    const rows = unclaimed(entry, shown, props);
    for (const p of Object.keys(props)) {
      assert(
        owned.includes(p) || rows.includes(p),
        `${name} ${entry.key} ${p}`,
      );
    }
    out.push(...rows.map((p) => `${entry.key} ${p}`));
  }
  const paths = new Set(catalog.map((e) => e.path.join("/")));
  const walk = (node: unknown, path: string[]) => {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (typeof v === "string") {
        assert(paths.has(path.join("/")), `${name} ${path.join("/")} ${k}`);
      } else if (v && typeof v === "object") walk(v, [...path, k]);
    }
  };
  walk(meta.elements ?? {}, ["elements"]);
  walk(meta.is ?? {}, ["is"]);
  return out;
}

Deno.test("every property in the testdata books shows somewhere", async () => {
  for await (const dir of Deno.readDir("testdata")) {
    const file = `testdata/${dir.name}/metadata.json`;
    codeRowsOf(JSON.parse(await Deno.readTextFile(file)), file);
  }
});

Deno.test("what no control can show, at a path of the book's own, is a code row", () => {
  const meta: Metadata = {
    elements: {
      em: { "font-style": "italic", "font-weight": "bold" },
      toc: {
        "font-size": "calc(1em + 2pt)",
        "toc-part": {
          display: "block",
          leader: { content: '". "', opacity: "calc(1 / 2)" },
        },
      },
      "half-title": {
        epigraph: { text: { "font-weight": "500", "font-size": "9pt" } },
      },
      "title-page": {
        year: { "text-decoration": "underline dotted", margin: "0" },
        imprint: { publisher: { "font-weight": "400", color: "ink" } },
      },
      part: {
        subtitle: {
          "text-transform": "none",
          "font-variant-caps": "all-small-caps",
          "letter-spacing": "0.1em",
        },
      },
      chapter: { "break-before": "recto" },
      heading: { "break-before": "right", "text-align": "start" },
      preface: { "line-height": "normal" },
      "break-qa": { "font-style": "oblique", content: '"*"' },
    },
    is: { telegram: { "letter-spacing": "0.1em", "font-weight": "600" } },
  };
  assertEquals(codeRowsOf(meta, "fixture").toSorted(), [
    "break-qa content",
    "break-qa font-style",
    "chapter break-before",
    "em font-style",
    "half-title.epigraph.text font-weight",
    "heading break-before",
    "heading text-align",
    "is.telegram font-weight",
    "is.telegram letter-spacing",
    "part.subtitle text-transform",
    "preface line-height",
    "title-page.year margin",
    "title-page.year text-decoration",
    "toc font-size",
    "toc.toc-part display",
    "toc.toc-part.leader opacity",
  ]);
});

Deno.test("Start on shows base.css's default and keeps a run-on chapter", () => {
  const c = FACETS.starton.rows[0]!.control;
  assert(c.type === "seg" && c.unset === undefined);
  assertEquals(segShown(c, "chapter", undefined), "page");
  assertEquals(segShown(c, "part", undefined), "right");
  assertEquals(segShown(c, "chapter", "auto"), "auto");
});

Deno.test("an opener page's Add offers nothing; its set values are code rows", () => {
  const opener: FacetEntry = {
    key: "chapter",
    kind: "page",
    own: ["sink", "starton"],
    closed: true,
  };
  const props = { "font-size": "12pt" };
  const shown = sectionFacets(opener, props, {});
  assertEquals(addable(opener, shown), []);
  assertEquals(unclaimed(opener, shown, props), ["font-size"]);
});

Deno.test("Line gap fits the copyright page only", () => {
  const ids = (key: string) =>
    addable({ key, kind: "page" }, []).flatMap((g) =>
      g.facets.map((f) => f.id)
    );
  assert(ids("copyright").includes("linegap"));
  assertEquals(ids("dedication").includes("linegap"), false);
});

Deno.test("a value a control can't show is a code row, never claimed", () => {
  const block: FacetEntry = { key: "x", kind: "block" };
  const row: FacetEntry = { key: "toc.entry", kind: "row" };
  const em: FacetEntry = { key: "em", kind: "span", own: ["emph"] };
  const cases: Array<[FacetEntry, Record<string, string>, string[]]> = [
    [block, { "font-weight": "500" }, ["font-weight"]],
    [block, { "font-weight": "600" }, ["font-weight"]],
    [block, { "font-style": "oblique" }, ["font-style"]],
    [block, { "font-size": "calc(1em + 2pt)" }, ["font-size"]],
    [block, { "line-height": "normal" }, ["line-height"]],
    [block, { "text-align": "start" }, ["text-align"]],
    [block, { "text-decoration": "underline dotted" }, ["text-decoration"]],
    [block, { "break-before": "right" }, ["break-before"]],
    [row, { display: "block" }, ["display"]],
    [
      block,
      { "text-transform": "none", "font-variant-caps": "all-small-caps" },
      ["text-transform"],
    ],
    [
      block,
      { "text-transform": "uppercase", "letter-spacing": "normal" },
      ["letter-spacing"],
    ],
    [em, { "font-style": "italic", "font-weight": "bold" }, ["font-style"]],
    [em, { "font-style": "normal" }, ["font-style"]],
    [em, { "font-variant-caps": "small-caps" }, ["font-variant-caps"]],
    [block, { "font-variant-caps": "normal" }, ["font-variant-caps"]],
    // What the controls do show stays theirs.
    [block, { "font-weight": "400", "font-style": "normal" }, []],
    [block, { "font-weight": "normal", "font-style": "italic" }, []],
    [block, { "font-weight": "700", "line-height": "1.2" }, []],
    [block, { "font-weight": "bold", "text-decoration": "underline" }, []],
    [block, { "break-before": "page", "text-transform": "none" }, []],
    [block, { "text-transform": "none", "font-variant-caps": "normal" }, []],
    [
      block,
      { "text-transform": "uppercase", "font-variant-caps": "normal" },
      [],
    ],
    [row, { display: "none" }, []],
    [em, { "font-style": "italic" }, []],
    [em, { "font-style": "normal", "font-weight": "700" }, []],
    [
      em,
      { "font-style": "normal", "font-variant-caps": "all-small-caps" },
      [],
    ],
  ];
  for (const [entry, props, code] of cases) {
    const shown = sectionFacets(entry, props, {});
    assertEquals(unclaimed(entry, shown, props), code, JSON.stringify(props));
    const read = shown.flatMap((id) =>
      Object.entries(claimedProps(entry, id, props))
    );
    const rest = Object.entries(props).filter(([p]) => !code.includes(p));
    assertEquals(
      Object.fromEntries(read),
      Object.fromEntries(rest),
      JSON.stringify(props),
    );
  }
});

Deno.test("Add leaves out a setting whose every property is a code row", () => {
  const ids = (kind: Kind, props: Record<string, string>) => {
    const entry: FacetEntry = { key: "dedication", kind, own: [] };
    return addable(entry, [], props).flatMap((g) => g.facets.map((f) => f.id));
  };
  const right = ids("block", { "break-before": "right", orphans: "inherit" });
  assertEquals(right.includes("newpage"), false);
  assert(right.includes("keep")); // widows is still free
  assert(ids("page", {}).includes("onepage")); // it has no property to set
});

Deno.test("coveredBy: the last shorthand that beats the property", () => {
  const cases: Array<[Record<string, unknown>, string, string | undefined]> = [
    [{ margin: "0" }, "margin-top", "margin"],
    [{ margin: "0", "margin-block": "1em" }, "margin-top", "margin-block"],
    [{ margin: "0", "margin-block": "1em" }, "margin-left", "margin"],
    [{ "margin-inline-end": "0" }, "margin-right", "margin-inline-end"],
    [{ "margin-inline-end": "0" }, "margin-left", undefined],
    [{ "margin-top": "1em", margin: "0" }, "margin-top", "margin"],
    [{ margin: "0", "margin-top": "1em" }, "margin-top", undefined],
    [{ font: "12pt x", "font-variant": "normal" }, "font-size", "font"],
    [{ font: { size: "1em" } }, "font-size", undefined],
    [{ margin: "0" }, "constructor", undefined],
  ];
  for (const [props, prop, by] of cases) {
    assertEquals(
      coveredBy(props as Record<string, string>, prop),
      by,
      `${prop} in ${JSON.stringify(props)}`,
    );
  }
});

Deno.test("setProp writes after a shorthand that beats it, else in place", () => {
  const after = (
    node: Record<string, unknown>,
    prop: string,
    value?: string,
  ) => {
    setProp(node, prop, value);
    return JSON.stringify(node);
  };
  assertEquals(
    after(
      { "margin-top": "1em", margin: "0", color: "red" },
      "margin-top",
      "2em",
    ),
    '{"margin":"0","color":"red","margin-top":"2em"}',
  );
  assertEquals(
    after(
      { margin: "0", "margin-top": "1em", color: "red" },
      "margin-top",
      "2em",
    ),
    '{"margin":"0","margin-top":"2em","color":"red"}',
  );
  assertEquals(
    after({ "font-size": "1em", font: { color: "red" } }, "font-size", "2em"),
    '{"font-size":"2em","font":{"color":"red"}}',
  );
  assertEquals(
    after({ margin: "0", "margin-top": "1em" }, "margin-top", ""),
    '{"margin":"0"}',
  );
  assertEquals(after({ "margin-top": "1em" }, "margin-top"), "{}");
});
