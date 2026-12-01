import { assertEquals } from "@std/assert";
import {
  addable,
  type FacetEntry,
  FACETS,
  type Kind,
  ownedProps,
  sectionFacets,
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
  { key: "chapter", kind: "page", own: ["sink", "starton"] },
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
