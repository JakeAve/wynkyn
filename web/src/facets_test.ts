import { assert, assertEquals } from "@std/assert";
import type { Metadata } from "../../metadata/types.ts";
import { catalogFor, getProps } from "./style-catalog.ts";
import {
  addable,
  type FacetEntry,
  FACETS,
  type Kind,
  ownedProps,
  sectionFacets,
  segShown,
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

// Every styled key in a real book shows on some entry: under a facet or as a
// code row, and at a path the catalog has an entry for.
Deno.test("every property in the testdata books shows somewhere", async () => {
  for await (const dir of Deno.readDir("testdata")) {
    const file = `testdata/${dir.name}/metadata.json`;
    const meta: Metadata = JSON.parse(await Deno.readTextFile(file));
    const catalog = catalogFor(meta);
    for (const entry of catalog) {
      const props = getProps(meta, entry);
      const shown = sectionFacets(entry, props, meta);
      const owned = shown.flatMap((id) => ownedProps(entry, id, props));
      const rows = unclaimed(entry, shown, props);
      for (const p of Object.keys(props)) {
        assert(
          owned.includes(p) || rows.includes(p),
          `${file} ${entry.key} ${p}`,
        );
      }
    }
    const paths = new Set(catalog.map((e) => e.path.join("/")));
    const walk = (node: unknown, path: string[]) => {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (typeof v === "string") {
          assert(paths.has(path.join("/")), `${file} ${path.join("/")} ${k}`);
        } else if (v && typeof v === "object") walk(v, [...path, k]);
      }
    };
    walk(meta.elements ?? {}, ["elements"]);
    walk(meta.is ?? {}, ["is"]);
  }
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
