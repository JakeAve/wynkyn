// web/src/style-catalog.ts — every stylable element (spec §4.5 + page
// numbers + running heads + `is:` classes), how a preview click resolves to
// one, and how entries group into the style panel's book parts and tabs.
// Pure: the DOM adapter lives in preview.ts, so this is unit-tested in Deno.
import type { ImageFile } from "../../server/images.ts";
import type { TreeNode } from "./tree-data.ts";
import { folioAreas, selectorAt } from "../../metadata/css-generator.ts";
import { CLASS_NAME_RE, MATTER_TYPES } from "../../parser/types.ts";
import { IMPRINT } from "../../renderer/render.ts";
import { type FacetId, type Kind, setPaths } from "./facets.ts";
import type {
  CssProps,
  FolioPosition,
  Metadata,
  Running,
} from "../../metadata/types.ts";

export interface StyleEntry {
  key: string; // "chapter.title"
  group: string; // <optgroup> label
  label: string; // <option> label
  path: string[]; // where the props object lives in Metadata
  section: "elements" | "is" | "numbering" | "running"; // queueSave key
  selector: string; // rendered CSS selector — .class tokens, descendant or `>`
  kind: Kind;
  extras?: FacetId[];
  own?: FacetId[];
  closed?: boolean;
}

type Facets = Pick<StyleEntry, "kind" | "extras" | "own" | "closed">;

const ROW: Facets = { kind: "row", extras: ["showlevel", "indent"] };
const SPAN: Facets = { kind: "span" };
const PAGE: Facets = { kind: "page" };
const OPENER: Facets = {
  kind: "page",
  own: ["sink", "starton"],
  closed: true,
};

// design.md → Style entries. Unlisted keys are plain blocks.
const FACETS_OF: Record<string, Facets> = {
  body: { kind: "block", extras: ["hyphen", "language"] },
  paragraph: { kind: "block", own: ["separate", "findent", "between"] },
  em: { kind: "span", own: ["emph"] },
  // base.css floats it: Align and Space do nothing
  dropcap: { ...SPAN, extras: ["versenum"] },
  footnote: { kind: "block", extras: ["notes"] },
  // A font or size here would restyle every chapter and heading in the body.
  "zone-body": { kind: "block", own: ["columns"], closed: true },
  "half-title": PAGE,
  "title-page": PAGE,
  copyright: { kind: "page", extras: ["position"] },
  dedication: PAGE,
  colophon: PAGE,
  "toc.entry": ROW,
  "toc.toc-front": ROW,
  "toc.toc-part": ROW,
  "toc.toc-chapter": ROW,
  "toc.toc-heading": ROW,
  "toc.toc-back": ROW,
  "toc.number": SPAN,
  "toc.label": SPAN,
  "toc.subtitle": SPAN,
  "toc.page": SPAN,
  "toc.leader": { kind: "span", own: ["leader", "font"] },
  part: OPENER,
  chapter: OPENER,
  "part.number": { kind: "block", extras: ["numerals"] },
  "chapter.number": { kind: "block", extras: ["numerals", "perpart"] },
  "chapter.book-title": { kind: "block", extras: ["show"] },
  break: { kind: "block", extras: ["ornament"] },
  quote: { kind: "block", extras: ["indent"] },
  poem: { kind: "block", extras: ["indent"] },
  pullquote: { kind: "block", extras: ["indent", "border"] },
  sidebar: { kind: "block", extras: ["indent", "border"] },
  "verses.verse": { kind: "block", own: ["between"] },
  "verses.number": { kind: "span", extras: ["raised"] },
  // Width has no fit on a block; only the illustration takes it.
  illustration: { kind: "block", own: ["width", "space"] },
};

// A nested key takes the facets it has elsewhere, but only of these: others
// (a drop cap's, a note's) also write settings outside the entry.
function facetsOf(keys: string[]): Facets {
  const last = keys.at(-1)!;
  return FACETS_OF[keys.join(".")] ??
    (keys[0] === "toc" ? FACETS_OF[`toc.${last}`] : undefined) ??
    (last === "em" || last === "illustration" ? FACETS_OF[last] : undefined) ??
    { kind: "block" };
}

// Keys a book could style whose entries would read as another section's.
const OTHER_SECTIONS = new Set(["is", "numbering", "running"]);

// [group, type, sub-elements (empty = flat type)]
const ELEMENTS: Array<[string, string, string[]]> = [
  ["Body text", "body", []],
  ["Body text", "em", []],
  ["Body text", "dropcap", []],
  ["Body text", "footnote", []],
  ["Body text", "zone-body", []],
  ["Half title", "half-title", []],
  ["Half title", "half-title", ["title", "subtitle", "series"]],
  ["Title page", "title-page", []],
  ["Title page", "title-page", [
    "title",
    "subtitle",
    "author",
    "editor",
    "translator",
    "edition",
    "series",
    "series-number",
    "epigraph",
    "illustration",
    "imprint",
    "publisher",
    "publisher-location",
    "year",
  ]],
  ["Copyright", "copyright", []], // the page: position, shared type
  ["Copyright", "copyright", [
    "copyright-line",
    "rights",
    "isbn",
    "edition",
    "printer",
  ]],
  ["Dedication", "dedication", []],
  // Before Contents: a book's own `toc.title` must win the click.
  ["Section", "prose-matter", ["title", "subtitle"]],
  ["Bibliography", "bibliography", ["subtitle"]],
  ["Index", "index", ["subtitle"]],
  // Outside in: the heading, the row box, the per-level rows that override
  // it, then the spans inside a row in reading order. Per-level spans are
  // appended by TOC_NESTED.
  ["Contents", "toc", [
    "title",
    "entry",
    "toc-front",
    "toc-part",
    "toc-chapter",
    "toc-heading",
    "toc-back",
    "number",
    "label",
    "subtitle",
    "leader",
    "page",
  ]],
  // Openers read as on the page: the page box, then top to bottom.
  ["Part", "part", []],
  ["Part", "part", ["number", "title", "subtitle"]],
  ["Chapter", "chapter", []],
  ["Chapter", "chapter", ["book-title", "number", "title", "subtitle"]],
  ["Headings", "heading", []],
  ["Headings", "subheading", []],
  ["Epigraph", "epigraph", ["text", "attribution"]],
  ["Blocks", "break", []],
  ["Blocks", "pullquote", []],
  ["Blocks", "pullquote", ["attribution"]],
  ["Blocks", "quote", []],
  ["Blocks", "quote", ["attribution"]],
  ["Blocks", "poem", []],
  ["Blocks", "poem", ["attribution"]],
  ["Blocks", "sidebar", []],
  ["Verses", "verses", []],
  ["Verses", "verses", ["verse", "number"]],
  ["Columns", "columns", []],
  ["Illustration", "illustration", []],
  ["Illustration", "illustration", ["caption"]],
  ["Appendix", "appendix", ["subtitle"]],
  ["Colophon", "colophon", []],
  ["Colophon", "colophon", ["typeface", "paper", "printer", "binding"]],
];

function titleCase(s: string): string {
  return s.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

const LABELS: Record<string, string> = {
  page: "Page number",
  entry: "All rows",
  "toc-front": "Front matter rows",
  "toc-part": "Part rows",
  "toc-chapter": "Chapter rows",
  "toc-heading": "Heading rows",
  "toc-back": "Back matter rows",
  pullquote: "Pull quote",
  dropcap: "Drop cap",
  break: "Scene break",
  verses: "Verse block",
  verse: "Verses",
  footnote: "Note text",
  em: "Emphasis",
  part: "Opener page",
  chapter: "Opener page",
  "half-title": "Whole page",
  "title-page": "Whole page",
  toc: "Whole section",
};

function labelFor(sub: string): string {
  return LABELS[sub] ?? titleCase(sub);
}

// Groups of several types: a name there says the type ("Quote attribution"),
// where another group's own name already does ("Chapter title").
const MIXED = new Set(["Body text", "Headings", "Blocks"]);

function elementEntry(group: string, keys: string[]): StyleEntry | null {
  const selector = selectorAt(keys);
  if (!selector) return null;
  const [type, ...subs] = keys as [string, ...string[]];
  const named = MIXED.has(group) ? keys : subs;
  return {
    key: OTHER_SECTIONS.has(type)
      ? `elements.${keys.join(".")}`
      : keys.join("."),
    group,
    label: named.length
      ? named.map((k, i) => {
        const label = i < named.length - 1
          ? labelFor(k).replace(/(?<!^All) rows$/, "")
          : labelFor(k);
        return i ? label.toLowerCase() : label;
      }).join(" ")
      : LABELS[type] ?? "Everything",
    path: ["elements", ...keys],
    section: "elements",
    selector,
    ...facetsOf(keys),
  };
}

const STATIC_CATALOG: StyleEntry[] = ELEMENTS.flatMap(([group, type, subs]) =>
  (subs.length ? subs.map((sub) => [type, sub]) : [[type]])
    .map((keys) => elementEntry(group, keys)!)
);

// Body paragraphs, matched by tag: the click chain ends each element's
// classes with its tag name.
const PARAGRAPH = elementEntry("Body text", ["paragraph"])!;

const ZONES = [
  ["front-matter", "front"],
  ["body", "body"],
  ["back-matter", "back"],
] as const;

function pageNumberEntries(metadata: Metadata): StyleEntry[] {
  // The margin boxes a folio sits in (§4.7): outside is two boxes, so a
  // click on either side's is a folio; so is an opener's drop-folio box.
  const pages = metadata.numbering?.pages;
  const boxes = [
    ...folioAreas(pages?.position),
    ...(pages?.openers?.position ? folioAreas(pages.openers.position) : []),
  ].map(([, area]) => `.pagedjs_margin-${area}`);
  return [
    {
      key: "numbering.pages",
      group: "Page numbers",
      label: "All page numbers",
      path: ["numbering", "pages", "css"],
      section: "numbering",
      selector: boxes.join(", "),
      ...SPAN,
    },
    ...ZONES.map(([zone, name]): StyleEntry => ({
      key: `numbering.pages.${zone}`,
      group: "Page numbers",
      label: titleCase(zone),
      path: ["numbering", "pages", zone, "css"],
      section: "numbering",
      selector: boxes.map((b) => `.pagedjs_${name}_page ${b}`).join(", "),
      ...SPAN,
    })),
  ];
}

// The running head sharing a folio's margin box, as "top right", if any.
// Heads are body only and odd pages are recto, so outside is the right box on
// odd and the left on even. Heads are emitted after folios, so the head wins it.
export function folioClash(
  position: FolioPosition,
  running: Running | undefined,
): string | undefined {
  const odd = (running?.odd ?? []).map((e) => e.area);
  const even = (running?.even ?? []).map((e) => e.area);
  for (const [side, area] of folioAreas(position)) {
    const heads = side === ":right" ? odd : side === ":left" ? even : [
      ...odd,
      ...even,
    ];
    if (heads.includes(area)) return area.replace("-", " ");
  }
  return undefined;
}

// Per-level spans inside the contents: part and chapter rows get their own
// number/label/page entries so "Book One" can be small caps while the part
// title is italic (spec §4.5 recipes).
const TOC_NESTED: StyleEntry[] = ["toc-part", "toc-chapter"].flatMap((level) =>
  ["number", "label", "page"].map((sub) =>
    elementEntry("Contents", ["toc", level, sub])!
  )
);

function groupOf(type: string): string {
  const known = ELEMENTS.find(([, t]) => t === type);
  if (known) return known[0];
  const home = homeOf(type);
  if (home === "body") return "Body text";
  if (home === "dropcaps") return "Blocks";
  const custom = type.match(/^matter-(.+)$/)?.[1];
  return titleCase(
    custom && !Object.hasOwn(MATTER_TYPES, custom) ? custom : type,
  );
}

// Whatever else the book's file styles, so its values show, count and reset. A
// section's own title is one: without an entry, a click would edit the shared
// title to no effect (§4.5).
function fileEntries(metadata: Metadata, known: StyleEntry[]): StyleEntry[] {
  const seen = new Set(known.map((e) => e.key));
  const out: StyleEntry[] = [];
  const walk = (node: object, keys: string[]) => {
    const values = Object.entries(node);
    if (keys.length) {
      const entry = elementEntry(groupOf(keys[0]!), keys);
      if (!entry) return;
      if (
        !seen.has(entry.key) && values.some(([, v]) => typeof v === "string")
      ) {
        out.push(entry);
      }
    }
    for (const [k, v] of values) {
      if (v && typeof v === "object") walk(v, [...keys, k]);
    }
  };
  walk(metadata.elements ?? {}, []);
  return out;
}

// Where the panel scrolls for an entry: chapter.number → "number", a flat type
// → itself. In a part of several types the whole key, or two would share one.
export function focusOf(key: string): string {
  const type = typeOf(key);
  return isAlone(type) && key.slice(type.length + 1) || key;
}

export function entryAt(part: BookPart, focus: string): string | undefined {
  return part.keys.find((k) => focusOf(k) === focus);
}

// Give each `{is: name}` the manuscript uses an entry, empty if unstyled, so
// it can be picked and styled before it has any CSS. An empty entry whose name
// left the manuscript goes (the half-typed `{is: fo}` on the way to `foo`).
// The panel's save drops the empty ones again.
export function syncIsNames(metadata: Metadata, names: Iterable<string>): void {
  const used = new Set(names);
  for (const [n, props] of Object.entries(metadata.is ?? {})) {
    if (!used.has(n) && !Object.keys(props).length) delete metadata.is![n];
  }
  for (const n of used) (metadata.is ??= {})[n] ??= {};
}

export function catalogFor(metadata: Metadata): StyleEntry[] {
  // A name the parser rejects would be a selector that throws in every
  // closest()/querySelectorAll() the preview runs; it isn't offered.
  const names = Object.keys(metadata.is ?? {}).filter((n) =>
    CLASS_NAME_RE.test(n)
  );
  const is = names.map((name): StyleEntry => ({
    key: `is.${name}`,
    group: "Custom (is:)",
    label: name,
    path: ["is", name],
    section: "is",
    selector: `.is-${name}`,
    kind: "block",
  }));
  // Contents takes the shared title; its own is offered only to a book that
  // still sets one (§4.5).
  const own = getProps(metadata, { path: ["elements", "toc", "title"] });
  const fixed = Object.keys(own).length
    ? STATIC_CATALOG
    : STATIC_CATALOG.filter((e) => e.key !== "toc.title");
  const i = fixed.findLastIndex((e) => e.key.startsWith("toc.")) + 1;
  const known = [
    ...fixed.slice(0, i),
    ...TOC_NESTED,
    ...fixed.slice(i),
  ];
  return [
    ...known,
    ...fileEntries(metadata, [...known, PARAGRAPH]),
    PARAGRAPH,
    ...pageNumberEntries(metadata),
    ...runningEntries(metadata),
    ...is,
  ];
}

// One entry per margin area the running heads use. They are edited in the
// Running heads part, so the path is the whole `running` section.
function runningEntries(metadata: Metadata): StyleEntry[] {
  const areas = new Set(
    [...(metadata.running?.odd ?? []), ...(metadata.running?.even ?? [])]
      .map((e) => e.area),
  );
  return [...areas].map((area) => ({
    key: `running.${area}`,
    group: "Running heads",
    label: titleCase(area),
    path: ["running"],
    section: "running",
    selector: `.pagedjs_margin-${area}`,
    ...SPAN,
  }));
}

// ---- Style panel: tabs, book parts, routes (spec R1) ----

export type TabId =
  | "themes"
  | "page"
  | "fonts"
  | "colors"
  | "file"
  | "parts"
  | "publish";

export interface Route {
  tab: TabId;
  part?: string;
  focus?: string;
}

export interface PreviewLink {
  printPages(): Promise<{ pages: HTMLElement[]; generation: string }>; // built anew for the print layer; none until it paginates
  pageCount(): number; // the book model's, which a page not yet mounted still counts in
  counted(): boolean; // every chapter laid once: pageCount() is the book's, if not yet final
  endsWithColophon(): boolean; // the last page is the colophon (pinned last when printed)
  pageOf(id: string): number; // the 0-based page an element starts on; −1 until it is laid
  pagesFor(key: string): Promise<number>; // from the stored pages, so it waits on the store
  highlight(key: string, on: boolean): void;
  reveal(key: string): void;
  printCheck(): PrintCheck;
  onPrintCheck(cb: () => void): void; // one slot: the open Publish view's
}

// Publish's page check (page-check.ts): `checking` until every page has been
// checked (total 0: the pages are not set yet), then the pages with problems.
export interface PrintCheck {
  checking: { done: number; total: number } | null;
  problemPages: number;
}

// One style under a preview click, and the node it styles there.
export interface StyleStep {
  key: string;
  el: Element;
}

// The outline's state in a book part, kept above the views so a rebuild (an
// undo, an outside change) loses none of it.
export interface RowState {
  part: string; // the book part `open` is about; "" once the reader leaves it
  open: string | null; // the open entry's key; null: every row is closed
  added: Map<string, FacetId[]>; // by entry: settings added, maybe not yet set
}

export interface PanelContext {
  meta: Metadata;
  rows: RowState;
  rowToggled(): void; // the reader opened or closed a row
  // Several sections save as one undo step; `alone`: never grouped with another.
  queueSave(key: keyof Metadata | Array<keyof Metadata>, alone?: boolean): void;
  go(route: Route): void;
  preview: PreviewLink;
  sheetView: HTMLElement; // where the Publish view draws the signature
  sheetTabs: HTMLElement; // the sheet view's tabs, in the pages pane header
  exportEpub(): Promise<EpubResult>; // lands pending saves first
  toStyle(view: string, from: string): void; // Publish (section `from`) → a Style view; Back returns
  onPages(redraw: () => void): void; // called after each preview render
  tryTheme(slug: string | null): void; // the Theme view: preview a theme; null discards
  applyTheme(slug: string): void; // the Theme view's Apply…: the app asks how
  images: PanelImages;
  themeTried: string | null; // the theme being previewed, if any
  sections(): TreeNode[]; // the manuscript's outline, as Write's Contents shows it
}

// The book's images/, for a view that offers them (the page ornaments).
export interface PanelImages {
  list(): Promise<ImageFile[]>;
  url(name: string): Promise<string>;
  add(file: File, slug?: string): Promise<ImageFile>;
  note(text: string, warn?: boolean): void;
}

// The Style views with page ornaments, and the page type each sets them on
// (metadata `ornaments`, spec §4.17).
const ORNAMENT_PARTS: Record<string, string> = {
  "half-title": "half-title",
  "title-page": "title-page",
  copyright: "copyright",
  dedication: "dedication",
  contents: "toc",
  part: "part",
  chapter: "chapter",
  appendix: "appendix",
  colophon: "colophon",
};

export const ORNAMENT_VIEWS = Object.keys(ORNAMENT_PARTS);

export const ornamentType = (part: string): string | undefined =>
  ORNAMENT_PARTS[part];

export const ornamentPart = (type: string): string =>
  Object.keys(ORNAMENT_PARTS).find((p) => ORNAMENT_PARTS[p] === type) ?? type;

export interface EpubResult {
  error?: string; // the export failed outright
  file?: { name: string; url: string }; // set once the .epub was written
  documents?: number; // content documents in reading order
}

export interface BookPart {
  id: string;
  name: string;
  group: "book" | "furniture" | "front" | "body" | "back" | "custom";
  keys: string[]; // catalog entry keys, in display order
}

// [id, name, group, element types in display order]
const PARTS: Array<[string, string, BookPart["group"], string[]]> = [
  ["folios", "Page numbers", "furniture", ["numbering"]],
  ["heads", "Running heads", "furniture", ["running"]],
  ["half-title", "Half title", "front", ["half-title"]],
  ["title-page", "Title page", "front", ["title-page"]],
  ["copyright", "Copyright", "front", ["copyright"]],
  ["dedication", "Dedication", "front", ["dedication"]],
  ["contents", "Contents", "front", ["toc"]],
  ["titles", "Section titles", "book", [
    "prose-matter",
    "foreword",
    "preface",
    "introduction",
    "bibliography",
    "index",
  ]],
  ["body", "Body text", "body", ["body", "paragraph", "em", "zone-body"]],
  ["part", "Part opener", "body", ["part"]],
  ["chapter", "Chapter opener", "body", ["chapter"]],
  ["headings", "Headings", "body", ["heading", "subheading"]],
  ["epigraph", "Epigraph", "body", ["epigraph"]],
  ["blocks", "Quotes, poems and asides", "body", [
    "quote",
    "pullquote",
    "poem",
    "sidebar",
    "verses",
    "columns",
  ]],
  ["dropcaps", "Drop caps and breaks", "body", ["dropcap", "break"]],
  ["illustrations", "Illustrations", "body", ["illustration"]],
  ["footnotes", "Notes", "body", ["footnote"]],
  ["appendix", "Appendix", "back", ["appendix"]],
  ["colophon", "Colophon", "back", ["colophon"]],
];

const typeOf = (key: string) => key.split(".")[0]!;

// Whether a type has a book part to itself.
const isAlone = (type: string) =>
  PARTS.some(([, , , types]) => types.length === 1 && types[0] === type);

// The part an element type's entries sit in.
function homeOf(type: string): string {
  const part = PARTS.find(([, , , types]) => types.includes(type));
  if (part) return part[0];
  if (type.startsWith("matter-")) return "titles";
  return type.startsWith("break-") ? "dropcaps" : "body";
}

export function bookParts(metadata: Metadata): BookPart[] {
  const catalog = new Map(catalogFor(metadata).map((e) => [e.key, e]));
  const keys = [...catalog.values()].filter((e) => e.section !== "is")
    .map((e) => e.key);
  const parts = PARTS.map(([id, name, group, types]): BookPart => {
    const part: BookPart = {
      id,
      name,
      group,
      keys: [
        ...types.flatMap((t) => keys.filter((k) => typeOf(k) === t)),
        ...keys.filter((k) =>
          !types.includes(typeOf(k)) && homeOf(typeOf(k)) === id
        ),
      ],
    };
    return { ...part, keys: nested(part, catalog) };
  });
  for (const name of Object.keys(metadata.is ?? {})) {
    parts.push({
      id: `is.${name}`,
      name,
      group: "custom",
      keys: [`is.${name}`],
    });
  }
  return parts;
}

function nested(part: BookPart, catalog: Map<string, StyleEntry>): string[] {
  const under = Map.groupBy(
    part.keys,
    (k) => parentOf(catalog.get(k)!, part, catalog)?.key,
  );
  const walk = (parent?: string): string[] =>
    (under.get(parent) ?? []).flatMap((k) => [k, ...walk(k)]);
  return walk();
}

// The entry a row indents under. A type with a book part to itself is no
// parent there, or every row would indent.
export function parentOf(
  entry: StyleEntry,
  part: BookPart,
  catalog: Map<string, StyleEntry>,
): StyleEntry | undefined {
  for (const path of ancestorPaths(entry.path)) {
    if (path.length === 2 && isAlone(path[1]!)) continue;
    const at = path.join("/");
    const key = part.keys.find((k) => catalog.get(k)?.path.join("/") === at);
    if (key) return catalog.get(key);
  }
  return undefined;
}

// The entry an unset one takes its look from, for "Follows Part rows". A
// contents row and `toc.entry` are one element, as are a row's number and
// `toc.number`, so any value there counts; further out, only inherited ones.
export function followed(
  metadata: Metadata,
  entry: StyleEntry,
  part: BookPart,
  catalog: Map<string, StyleEntry>,
): StyleEntry | undefined {
  const sources: Array<[StyleEntry | undefined, boolean]> = [
    [parentOf(entry, part, catalog), false],
  ];
  if (part.id === "contents") {
    const [, sub = "", ...rest] = entry.path.slice(1);
    const isRow = FACETS_OF[`toc.${sub}`]?.kind === "row";
    if (isRow && rest.length) {
      sources.unshift([catalog.get(["toc", ...rest].join(".")), true]);
    }
    if (entry.kind !== "block" && sub !== "title" && sub !== "entry") {
      sources.push([catalog.get("toc.entry"), isRow && !rest.length]);
    }
  }
  return sources.find(([from, same]) =>
    from &&
    (same
      ? isSet(metadata, from)
      : Object.keys(getProps(metadata, from)).some((p) =>
        INHERITED_PROPS.has(p)
      ))
  )?.[0];
}

const isSet = (metadata: Metadata, entry: StyleEntry): boolean =>
  Object.keys(getProps(metadata, entry)).length > 0 ||
  setPaths(entry, metadata).length > 0;

export function firstOpen(
  metadata: Metadata,
  part: BookPart,
  catalog: Map<string, StyleEntry>,
): string {
  return part.keys.find((k) => {
    const entry = catalog.get(k);
    return entry && isSet(metadata, entry);
  }) ?? part.keys[0]!;
}

// Where a preview pick (or a "Used by" chip) opens in the panel.
export function routeFor(key: string, metadata: Metadata): Route {
  const type = typeOf(key);
  if (type === "numbering") return { tab: "parts", part: "folios" };
  if (type === "running") return { tab: "parts", part: "heads" };
  const part = bookParts(metadata).find((p) => p.keys.includes(key));
  if (!part) return { tab: "parts" };
  if (part.group === "custom") return { tab: "parts", part: part.id };
  return { tab: "parts", part: part.id, focus: focusOf(key) };
}

// The paths an entry inherits from, nearest first. The renderer sets a title
// page's publisher, place and year inside its imprint (§3.4.2).
function ancestorPaths(path: string[]): string[][] {
  const out: string[][] = [];
  for (let i = path.length - 1; i > 1; i--) {
    if (i === 2 && path[1] === "title-page" && IMPRINT.has(path[2]!)) {
      out.push([...path.slice(0, 2), "imprint"]);
    }
    out.push(path.slice(0, i));
  }
  return out;
}

// The alias an entry's text is set in: its own font-family, else the nearest
// ancestor entry's, else the body's — so inherited text counts as body.
function aliasOf(
  metadata: Metadata,
  path: string[],
  bodyAlias: string,
  prop: string,
): string {
  for (const at of [path, ...ancestorPaths(path)]) {
    const v = getProps(metadata, { path: at })[prop];
    if (v) return v;
  }
  return bodyAlias;
}

// Every part, page numbers and running heads set in `alias` (Fonts tab chips).
// `prop` "color" lists a color alias's users (§4.15) the same way.
export function usedBy(
  metadata: Metadata,
  alias: string,
  prop: "font-family" | "color" = "font-family",
): Array<{ label: string; route: Route }> {
  const catalog = new Map(catalogFor(metadata).map((e) => [e.key, e]));
  const bodyAlias = getProps(metadata, { path: ["elements", "body"] })[prop] ??
    (prop === "font-family" ? "body" : "");
  const out: Array<{ label: string; route: Route }> = [];
  for (const part of bookParts(metadata)) {
    if (part.group === "furniture") continue; // margin boxes: below
    const uses = part.keys.some((k) =>
      aliasOf(metadata, catalog.get(k)!.path, bodyAlias, prop) === alias
    );
    if (uses) {
      out.push({ label: part.name, route: { tab: "parts", part: part.id } });
    }
  }
  // Margin boxes take the body's font and color unless they name their own
  // (§4.7, §4.8); a zone's folio takes the shared one first.
  const p = metadata.numbering?.pages;
  const shared = p?.css?.[prop] ?? bodyAlias;
  const pages = ZONES.some(([z]) => (p?.[z]?.css?.[prop] ?? shared) === alias);
  if (pages) {
    out.push({
      label: "Page numbers",
      route: routeFor("numbering.pages", metadata),
    });
  }
  const heads = [
    ...(metadata.running?.odd ?? []),
    ...(metadata.running?.even ?? []),
  ]
    .some((e) => (e[prop] ?? bodyAlias) === alias);
  if (heads) {
    out.push({
      label: "Running heads",
      route: routeFor("running", metadata),
    });
  }
  return out;
}

// The change count on a Book parts row: string props set across the part's
// entries, plus the settings its entries keep elsewhere (`setPaths`). Page
// numbers add their position, gap and zone numerals; running heads count each
// entry's keys bar its area, plus the gap. Pass `catalog` (catalogFor keyed
// by key) when counting many parts of one book.
export function setCount(
  metadata: Metadata,
  part: BookPart,
  catalog = new Map(catalogFor(metadata).map((e) => [e.key, e])),
): number {
  if (part.id === "heads") {
    const r = metadata.running;
    return [...(r?.odd ?? []), ...(r?.even ?? [])].reduce(
      (n, e) => n + Object.keys(e).filter((k) => k !== "area").length,
      r?.gap ? 1 : 0,
    );
  }
  let n = metadata.ornaments?.[ORNAMENT_PARTS[part.id] ?? ""]?.length ?? 0;
  for (const k of part.keys) {
    const entry = catalog.get(k);
    if (!entry) continue;
    n += Object.keys(getProps(metadata, entry)).length +
      setPaths(entry, metadata).length;
  }
  if (part.id === "folios") {
    const p = metadata.numbering?.pages;
    const zones = ZONES.map(([z]) => p?.[z]);
    return n + (p?.position ? 1 : 0) + (p?.gap ? 1 : 0) +
      zones.reduce(
        (m, z) =>
          m + (z?.style !== undefined ? 1 : 0) +
          (z?.show !== undefined ? 1 : 0),
        0,
      );
  }
  return n;
}

// `chain[0]` is the clicked node's classes, `chain[n]` its n-th ancestor's.
// A selector's tokens must appear in order walking outward; the entry whose
// innermost token matches nearest the click wins, so ".chapter .number" beats
// ".chapter" for a click on the number; at the same depth the more specific
// selector wins, classes over tags, as in CSS: ".matter-title-page .author"
// beats ".bml p". Multi-selector entries (prose-matter)
// are comma-separated; any alternative may match. An `{is}` class beats all of
// that: wrapping text in one is how the author asks to style it apart.
export function matchKey(
  chain: string[][],
  catalog: StyleEntry[],
): string | null {
  return bestMatch(chain, catalog)?.key ?? null;
}

// Every style under a click, outermost first, each with the chain index of
// the node it styles: at each node, the entry matchKey would pick for that
// node itself. `{is}` classes are matched apart, since one wins over
// everything and would hide the base styles around it. A key styling nested
// nodes keeps the innermost, the one a click opens.
export function matchPath(
  chain: string[][],
  catalog: StyleEntry[],
): Array<{ key: string; depth: number }> {
  const plain = catalog.filter((e) => e.section !== "is");
  const is = catalog.filter((e) => e.section === "is");
  const path: Array<{ key: string; depth: number }> = [];
  for (let d = 0; d < chain.length; d++) {
    for (const entries of [is, plain]) {
      const m = bestMatch(chain.slice(d), entries);
      if (m?.depth === 0 && !path.some((p) => p.key === m.key)) {
        path.unshift({ key: m.key, depth: d });
      }
    }
  }
  return path;
}

function bestMatch(
  chain: string[][],
  catalog: StyleEntry[],
): { key: string; is: boolean; depth: number; spec: number } | null {
  let best: { key: string; is: boolean; depth: number; spec: number } | null =
    null;
  for (const entry of catalog) {
    const is = entry.section === "is";
    for (const alt of entry.selector.split(", ")) {
      // ".class" tokens match a class, bare ones ("p", "em") a tag name; a
      // `>` before a token makes the token after it its child.
      const raw = alt.trim().split(/\s+/);
      const tokens: Token[] = [];
      for (const [i, t] of raw.entries()) {
        if (t === ">") continue;
        tokens.push({
          name: t.startsWith(".") ? t.slice(1) : t,
          child: raw[i + 1] === ">",
        });
      }
      tokens.reverse(); // innermost first
      const spec = raw.reduce(
        (n, t) => n + (t === ">" ? 0 : t.startsWith(".") ? 100 : 1),
        0,
      );
      const depth = matchDepth(chain, tokens);
      if (depth === null) continue;
      if (
        !best || (is && !best.is) ||
        (is === best.is &&
          (depth < best.depth ||
            (depth === best.depth && spec >= best.spec)))
      ) {
        best = { key: entry.key, is, depth, spec };
      }
    }
  }
  return best;
}

// `child`: the token that follows (the next one inward) must be its child.
interface Token {
  name: string;
  child: boolean;
}

// Depth of the innermost token's match, or null. Descendant combinator: each
// outer token must match some strictly-farther ancestor; after a `>`, the
// next ancestor exactly.
function matchDepth(chain: string[][], tokens: Token[]): number | null {
  const first = tokens[0]!.name;
  for (let d = 0; d < chain.length; d++) {
    if (!chain[d]!.includes(first)) continue;
    let from = d + 1;
    let ok = true;
    for (const t of tokens.slice(1)) {
      const at = t.child
        ? (chain[from]?.includes(t.name) ? from : -1)
        : chain.findIndex((cls, i) => i >= from && cls.includes(t.name));
      if (at < 0) {
        ok = false;
        break;
      }
      from = at + 1;
    }
    if (ok) return d;
  }
  return null;
}

// String-valued props at entry.path (object-valued sub-elements are not
// exposed — they are their own catalog entries).
export function getProps(
  metadata: Metadata,
  entry: Pick<StyleEntry, "path">,
): CssProps {
  let node: unknown = metadata;
  for (const p of entry.path) {
    if (!node || typeof node !== "object") return {};
    node = (node as Record<string, unknown>)[p];
  }
  const out: CssProps = {};
  for (
    const [k, v] of Object.entries((node ?? {}) as Record<string, unknown>)
  ) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

// The live object at entry.path, created on demand — mutate it, then save.
export function ensureProps(
  metadata: Metadata,
  entry: StyleEntry,
): Record<string, unknown> {
  let node = metadata as unknown as Record<string, unknown>;
  for (const p of entry.path) {
    node = (node[p] ??= {}) as Record<string, unknown>;
  }
  return node;
}

// The raw value (an alias or CSS) an entry gets for `prop` when it sets none:
// the nearest ancestor entry's (.toc .toc-part .number → .toc), else the
// body's. A margin box is outside the body but given its fonts and color, a
// zone's folio the shared folio style's first. Undefined when nothing sets it.
export function inheritedValue(
  metadata: Metadata,
  entry: Pick<StyleEntry, "key" | "path" | "section">,
  prop: string,
): string | undefined {
  const body = () => getProps(metadata, { path: ["elements", "body"] })[prop];
  if (entry.section === "numbering" || entry.section === "running") {
    const shared = entry.key.startsWith("numbering.pages.")
      ? metadata.numbering?.pages?.css?.[prop]
      : undefined;
    return shared ?? body();
  }
  for (const path of ancestorPaths(entry.path)) {
    const at = getProps(metadata, { path })[prop];
    if (at) return at;
  }
  return entry.key === "body" ? undefined : body();
}

// What an entry's font actually falls back to when it sets none, shown in the
// picker; the body itself falls back to base.css's generic serif.
export function inheritedFont(
  metadata: Metadata,
  entry: Pick<StyleEntry, "key" | "path" | "section">,
): string {
  const v = inheritedValue(metadata, entry, "font-family");
  return v ? (metadata.fonts?.[v] ?? v) : "serif";
}

// ---- Inspect: where a value comes from ----

export type ValueSource =
  | { kind: "set"; label: string } // this entry sets it
  | { kind: "inherited"; label: string } // an ancestor entry sets it
  | { kind: "default" }; // nothing does — the book's default

// Props the browser passes down to descendants; every other prop (margins,
// padding, text-indent, width, break-*) applies to its own box only.
const INHERITED_PROPS = new Set([
  "font",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "font-variant",
  "font-variant-caps",
  "font-variant-numeric",
  "font-variant-ligatures",
  "font-feature-settings",
  "line-height",
  "color",
  "text-align",
  "text-align-last",
  "text-transform",
  "hyphens",
  "letter-spacing",
  "word-spacing",
]);

// The name a reader knows an entry by, as the panel shows it: group + label
// ("Chapter title"), or the group alone for a type's own box ("Chapter",
// "Copyright" for "Everything"). A path with no entry of its own (chapter
// has only sub-elements) borrows the group of any entry beneath it.
function sourceLabel(catalog: StyleEntry[], path: string[]): string {
  const same = (a: string[], b: string[]) => a.join("/") === b.join("/");
  const e = catalog.find((c) => same(c.path, path));
  if (e) {
    if (e.section !== "elements" || MIXED.has(e.group)) return e.label;
    // A type's own box goes by its group: "Chapter", not "Opener page".
    return e.path.length > 2 ? `${e.group} ${e.label.toLowerCase()}` : e.group;
  }
  const below = catalog.find((c) =>
    c.path.length > path.length && same(c.path.slice(0, path.length), path)
  );
  return below?.group ?? titleCase(path[path.length - 1] ?? "");
}

// The name Inspect shows for an entry: its source label, but a margin box by
// what it holds ("Page number", never "Folio"; "Running head", not its area).
export function entryName(entry: StyleEntry, catalog: StyleEntry[]): string {
  if (entry.section === "numbering") return "Page number";
  if (entry.section === "running") return "Running head";
  return sourceLabel(catalog, entry.path);
}

export function sourceOf(
  metadata: Metadata,
  entry: StyleEntry,
  prop: string,
  catalog: StyleEntry[],
): ValueSource {
  if (prop in getProps(metadata, entry)) {
    return { kind: "set", label: sourceLabel(catalog, entry.path) };
  }
  // A running head's type is set on its odd/even entries for that area.
  if (entry.section === "running") {
    const area = entry.key.slice("running.".length);
    const heads = [
      ...metadata.running?.odd ?? [],
      ...metadata.running?.even ?? [],
    ];
    if (heads.some((e) => e.area === area && prop in e)) {
      return { kind: "set", label: entry.group };
    }
  }
  // Margin boxes sit outside the book body; they take only its fonts and
  // color, and a zone's folio everything the shared folio style sets.
  const box = entry.section === "numbering" || entry.section === "running";
  const ancestors: string[][] = [];
  if (entry.key.startsWith("numbering.pages.")) {
    ancestors.push(["numbering", "pages", "css"]);
  }
  if (!INHERITED_PROPS.has(prop) && !ancestors.length) {
    return { kind: "default" };
  }
  // Nearest ancestor entry first, then the body (as inheritedFont does).
  if (!box) ancestors.push(...ancestorPaths(entry.path));
  if (
    entry.key !== "body" &&
    (!box || prop.startsWith("font-") || prop === "color")
  ) {
    ancestors.push(["elements", "body"]);
  }
  for (const path of ancestors) {
    if (prop in getProps(metadata, { path })) {
      return { kind: "inherited", label: sourceLabel(catalog, path) };
    }
  }
  return { kind: "default" };
}
