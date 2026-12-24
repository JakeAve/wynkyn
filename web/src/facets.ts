// web/src/facets.ts — the facet table: every setting a style entry in Style →
// Book parts can show or add, which kinds of entry each fits, and which
// properties each owns. Pure, so the section logic is unit-tested in Deno.
import type { CssProps, Metadata } from "../../metadata/types.ts";
import { matterType } from "../../parser/types.ts";
import {
  caseOf,
  caseProps,
  emphOf,
  emphProps,
  parseLength,
} from "./config-data.ts";

export type Kind = "block" | "span" | "row" | "page";

export type FacetId =
  | "font"
  | "size"
  | "style"
  | "align"
  | "space"
  | "line"
  | "color"
  | "underline"
  | "indent"
  | "border"
  | "columns"
  | "keep"
  | "newpage"
  | "raised"
  | "showlevel"
  | "onepage"
  | "position"
  | "width"
  | "linegap"
  | "hyphen"
  | "language"
  | "separate"
  | "findent"
  | "between"
  | "emph"
  | "numerals"
  | "perpart"
  | "versenum"
  | "show"
  | "notes"
  | "ornament"
  | "leader"
  | "sink"
  | "starton";

// A value a seg or switch stores; undefined deletes the key.
export type Stored = string | boolean | undefined;

export interface Stepper {
  unit?: string; // undefined: the value's or placeholder's own unit
  step?: number; // undefined: stepFor(unit)
  allowNegative?: boolean;
}

export type Control =
  | ({ type: "stepper" } & Stepper)
  | {
    type: "seg";
    options: Array<
      { label: string; value: string; icon?: string; aria?: string }
    >;
    unset?: string; // the option that stores nothing (what base.css does)
    // What base.css does per entry key when nothing is set; every click stores.
    shows?: Record<string, string>;
  }
  | { type: "switch"; on: Stored; off: Stored }
  | { type: "font" }
  | { type: "color" }
  | { type: "text" }
  // Built by name in the renderer: no declarative control fits.
  | { type: "custom"; name: string };

export interface FacetRow {
  label: string;
  prop?: string; // a CSS property on the entry's props
  // A non-CSS metadata path. `<which>` resolves to the entry key's first
  // segment plus "s" (chapter.number → chapters), `<type>` to that segment
  // (copyright → copyright); `rowPath` does both.
  path?: string[];
  // Further keys the row's control writes: CSS properties beside `prop`, or
  // keys beside the last of `path` (the Numerals Label's suffix).
  also?: string[];
  control: Control;
}

export interface Facet {
  id: FacetId;
  label: string;
  group?: "Type" | "Spacing" | "Layout" | "Lines" | "Page"; // none: extra-only, never in Add
  kinds: Kind[];
  rows: FacetRow[];
  // Where the rows save when they write `path`s; unset, they write `prop`s,
  // which save in the entry's own section (`elements` or `is`).
  section?: keyof Metadata;
  fits?: (entry: FacetEntry) => boolean; // beyond its kinds
}

export interface FacetEntry {
  key: string;
  kind: Kind;
  extras?: FacetId[];
  own?: FacetId[]; // replaces FEATURED[kind]
  // A setting here would style everything inside (an opener's chapter), so
  // Add offers only Any CSS property….
  closed?: boolean;
}

const ALL: Kind[] = ["block", "span", "row", "page"];
const stepper = (s: Stepper = {}): Control => ({ type: "stepper", ...s });
const css = (label: string, prop: string, control: Control): FacetRow => ({
  label,
  prop,
  control,
});
const on = (on: Stored, off: Stored): Control => ({ type: "switch", on, off });

// Table order is the order value-set facets show in. Where design.md's "In
// Add" table and the mock disagree on a fit, design.md wins.
const TABLE: Facet[] = [
  {
    id: "font",
    label: "Font",
    group: "Type",
    kinds: ALL,
    rows: [css("Font", "font-family", { type: "font" })],
  },
  {
    id: "size",
    label: "Size",
    group: "Type",
    kinds: ALL,
    rows: [css("Size", "font-size", stepper())],
  },
  {
    id: "style",
    label: "Style",
    group: "Type",
    kinds: ["block", "span", "row"],
    rows: [
      {
        label: "Style",
        prop: "font-style",
        also: ["font-weight", "text-transform", "font-variant-caps"],
        control: { type: "custom", name: "style" },
      },
      // Shown only on capitals or small caps: see ownedProps.
      css(
        "Letter spacing",
        "letter-spacing",
        stepper({ unit: "em", allowNegative: true }),
      ),
    ],
  },
  {
    id: "align",
    label: "Align",
    group: "Type",
    kinds: ["block"],
    rows: [css("Align", "text-align", {
      type: "seg",
      options: [
        { label: "Left", value: "left", icon: "alignL" },
        { label: "Center", value: "center", icon: "alignC" },
        { label: "Right", value: "right", icon: "alignR" },
        { label: "Justified", value: "justify", icon: "alignJ" },
      ],
    })],
  },
  {
    id: "space",
    label: "Space above/below",
    group: "Spacing",
    kinds: ["block", "row"],
    rows: [
      css(
        "Space above",
        "margin-top",
        stepper({ unit: "pt", allowNegative: true }),
      ),
      css(
        "Space below",
        "margin-bottom",
        stepper({ unit: "pt", allowNegative: true }),
      ),
    ],
  },
  {
    id: "line",
    label: "Line spacing",
    group: "Type",
    kinds: ["block", "row", "page"],
    // A multiple of the size, as Body text's.
    rows: [
      css("Line spacing", "line-height", stepper({ unit: "", step: 0.05 })),
    ],
  },
  {
    id: "color",
    label: "Color",
    group: "Type",
    kinds: ALL,
    rows: [css("Color", "color", { type: "color" })],
  },
  {
    id: "underline",
    label: "Underline",
    group: "Type",
    kinds: ["block", "span"],
    rows: [css("Underline", "text-decoration", on("underline", undefined))],
  },
  {
    id: "indent",
    label: "Indent",
    group: "Spacing",
    kinds: ["block", "row"],
    rows: [
      css(
        "Indent left",
        "margin-left",
        stepper({ unit: "mm", allowNegative: true }),
      ),
      css(
        "Indent right",
        "margin-right",
        stepper({ unit: "mm", allowNegative: true }),
      ),
    ],
  },
  {
    id: "border",
    label: "Border",
    group: "Lines",
    kinds: ["block"],
    rows: [
      css("Border", "border-left", { type: "text" }),
      css("Padding", "padding-left", stepper({ unit: "pt" })),
    ],
  },
  {
    id: "columns",
    label: "Columns",
    group: "Layout",
    // Only the body zone's own entry: on a block, columns would split it
    // alone, not let chapters flow through them (§4.5).
    kinds: [],
    rows: [
      css("Columns", "column-count", stepper({ unit: "", step: 1 })),
      css("Gap", "column-gap", stepper({ unit: "pt" })),
      css("Rule", "column-rule", { type: "text" }),
    ],
  },
  {
    id: "keep",
    label: "Keep lines together",
    group: "Layout",
    kinds: ["block"],
    rows: [
      css("Lines at foot", "orphans", stepper({ unit: "", step: 1 })),
      css("Lines at top", "widows", stepper({ unit: "", step: 1 })),
    ],
  },
  {
    id: "newpage",
    label: "Start on a new page",
    group: "Layout",
    kinds: ["block"],
    rows: [css("New page", "break-before", on("page", undefined))],
  },
  {
    id: "raised",
    label: "Raised",
    group: "Type",
    kinds: ["span"],
    rows: [css("Raised", "vertical-align", on("super", undefined))],
  },
  {
    id: "showlevel",
    label: "Show this level",
    group: "Layout",
    kinds: ["row"],
    rows: [css("Show", "display", on(undefined, "none"))],
  },
  {
    id: "onepage",
    label: "One page",
    group: "Page",
    kinds: ["page"],
    section: "one-page",
    // Only display pages (§4.16): a chapter opener is a page kind too.
    fits: (e) => matterType(e.key.split(".")[0]!).display,
    rows: [{
      label: "One page",
      path: ["one-page", "<type>"],
      control: on(true, false),
    }],
  },
  {
    // Extra-only: base.css lays out only the copyright page as a flex column,
    // so on any other page justify-content does nothing.
    id: "position",
    label: "Position on page",
    kinds: ["page"],
    rows: [css("On the page", "justify-content", {
      type: "seg",
      options: [
        { label: "Top", value: "flex-start" },
        { label: "Middle", value: "center" },
        { label: "Bottom", value: "flex-end" },
      ],
      unset: "flex-end",
    })],
  },
  {
    id: "width",
    label: "Width",
    group: "Page",
    kinds: ["page"],
    rows: [css("Width", "width", stepper({ unit: "%", step: 5 }))],
  },
  {
    id: "linegap",
    label: "Line gap",
    group: "Page",
    kinds: ["page"],
    // gap needs a flex box, and base.css makes only the copyright page one.
    fits: (e) => e.key === "copyright",
    rows: [css("Line gap", "gap", stepper({ unit: "mm" }))],
  },
  // Extras: featured on named style entries only, never in Add.
  {
    id: "hyphen",
    label: "Hyphenation",
    kinds: ["block"],
    rows: [css("Hyphenation", "hyphens", on("auto", "manual"))],
  },
  {
    id: "language",
    label: "Language",
    kinds: ["block"],
    section: "language",
    // A select with Other… for any BCP 47 tag the list lacks.
    rows: [{
      label: "Language",
      path: ["language"],
      control: { type: "custom", name: "language" },
    }],
  },
  {
    // Owns nothing: it reads and writes the indent and space that First-line
    // indent and Space between own, and remembers the last of each.
    id: "separate",
    label: "Separate by",
    kinds: ["block"],
    rows: [{
      label: "Separate by",
      control: { type: "custom", name: "separate" },
    }],
  },
  {
    id: "findent",
    label: "First-line indent",
    kinds: ["block"],
    rows: [css("First-line indent", "text-indent", stepper({ unit: "em" }))],
  },
  {
    id: "between",
    label: "Space between",
    kinds: ["block"],
    rows: [
      css("Space between", "margin-top", stepper({ unit: "lh", step: 0.25 })),
    ],
  },
  {
    id: "emph",
    label: "Emphasis",
    kinds: ["span"],
    rows: [{
      label: "Style",
      prop: "font-style",
      also: ["font-weight", "font-variant-caps"],
      control: { type: "custom", name: "emph" },
    }],
  },
  {
    id: "numerals",
    label: "Numerals",
    kinds: ["block"],
    section: "numbering",
    rows: [
      {
        label: "Numerals",
        path: ["numbering", "<which>", "style"],
        control: {
          type: "seg",
          options: [
            { label: "1", value: "arabic", aria: "1, 2, 3" },
            { label: "I", value: "roman-upper", aria: "I, II, III" },
            { label: "i", value: "roman-lower", aria: "i, ii, iii" },
            { label: "One", value: "words", aria: "One, Two, Three" },
            { label: "First", value: "ordinal", aria: "First, Second, Third" },
            { label: "None", value: "none" },
          ],
          unset: "none",
        },
      },
      {
        label: "Show",
        path: ["numbering", "<which>", "show"],
        control: on(true, false),
      },
      // Prefix, a sample numeral, suffix; raw, since a trailing space or
      // full stop is the point.
      {
        label: "Label",
        path: ["numbering", "<which>", "prefix"],
        also: ["suffix"],
        control: { type: "custom", name: "label" },
      },
    ],
  },
  {
    id: "perpart",
    label: "Restart each part",
    kinds: ["block"],
    section: "numbering",
    rows: [{
      label: "Restart each part",
      path: ["numbering", "chapters", "per-part"],
      control: on(true, false),
    }],
  },
  {
    id: "versenum",
    label: "Verse number",
    kinds: ["span"],
    section: "numbering",
    rows: [{
      label: "Verse number",
      path: ["numbering", "verses", "show", "dropcap"],
      control: on(true, false),
    }],
  },
  {
    id: "show",
    label: "Show",
    kinds: ["block"],
    section: "openers",
    rows: [{
      label: "Show",
      path: ["openers", "book-title"],
      control: on(true, false),
    }],
  },
  {
    id: "notes",
    label: "Place notes",
    kinds: ["block"],
    section: "notes",
    rows: [{
      label: "Place notes",
      path: ["notes", "placement"],
      control: {
        type: "seg",
        options: [
          { label: "Page foot", value: "footnote" },
          { label: "Chapter end", value: "endnote" },
        ],
        unset: "endnote",
      },
    }],
  },
  {
    id: "ornament",
    label: "Ornament",
    kinds: ["block"],
    rows: [css("Ornament", "content", { type: "text" })],
  },
  {
    id: "leader",
    label: "Leader",
    kinds: ["span"],
    rows: [
      css("Leader", "content", { type: "text" }),
      css("Fade", "opacity", stepper({ unit: "%", step: 5 })),
    ],
  },
  {
    id: "sink",
    label: "Sink",
    kinds: ["page"],
    rows: [css("Sink", "padding-top", stepper({ unit: "pt", step: 6 }))],
  },
  {
    id: "starton",
    label: "Start on",
    kinds: ["page"],
    rows: [css("Start on", "break-before", {
      type: "seg",
      options: [
        { label: "Run on", value: "auto" },
        { label: "New page", value: "page" },
        { label: "Right-hand", value: "right" },
      ],
      shows: { chapter: "page", part: "right" },
    })],
  },
];

export const FACETS = Object.fromEntries(TABLE.map((f) => [f.id, f])) as Record<
  FacetId,
  Facet
>;

// Position on page is not featured for page: it fits only the copyright
// page, which takes it as an extra.
export const FEATURED: Record<Kind, FacetId[]> = {
  block: ["font", "size", "style", "align", "space"],
  span: ["font", "size", "style"],
  row: ["font", "size", "style", "space"],
  page: ["onepage"],
};

const GROUPS = ["Type", "Spacing", "Layout", "Lines", "Page"] as const;

export function rowPath(
  entry: FacetEntry,
  row: FacetRow,
): string[] | undefined {
  const type = entry.key.split(".")[0]!;
  return row.path?.map((p) =>
    p === "<which>" ? `${type}s` : p === "<type>" ? type : p
  );
}

// Every key a facet's rows write, as CSS props or metadata paths.
function declaredProps(f: Facet): string[] {
  return f.rows.flatMap((r) => r.prop ? [r.prop, ...r.also ?? []] : []);
}

export function facetPaths(entry: FacetEntry, f: Facet): string[][] {
  return f.rows.flatMap((r) => {
    const p = rowPath(entry, r);
    if (!p) return [];
    return [p, ...(r.also ?? []).map((k) => [...p.slice(0, -1), k])];
  });
}

function base(entry: FacetEntry): FacetId[] {
  return [...entry.own ?? FEATURED[entry.kind], ...entry.extras ?? []];
}

// Grouped facets of the entry's kind, less any that would own a property the
// entry's own or extra facets own (Space on paragraphs, Style on emphasis).
function fitting(entry: FacetEntry): FacetId[] {
  if (entry.closed) return [];
  const own = base(entry);
  const taken = new Set(own.flatMap((id) => declaredProps(FACETS[id])));
  return TABLE.filter((f) =>
    f.group && f.kinds.includes(entry.kind) && (f.fits?.(entry) ?? true) &&
    !own.includes(f.id) &&
    !declaredProps(f).some((p) => taken.has(p))
  ).map((f) => f.id);
}

function lookup(meta: Metadata, path: string[]): unknown {
  let node: unknown = meta;
  for (const p of path) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[p];
  }
  return node;
}

function hasValue(
  entry: FacetEntry,
  id: FacetId,
  props: CssProps,
  meta: Metadata,
): boolean {
  return ownedProps(entry, id, props).some((p) => p in props) ||
    facetPaths(entry, FACETS[id]).some((p) => lookup(meta, p) !== undefined);
}

export function sectionFacets(
  entry: FacetEntry,
  props: CssProps,
  meta: Metadata,
): FacetId[] {
  const shown = [...new Set(base(entry))];
  for (const id of fitting(entry)) {
    if (!shown.includes(id) && hasValue(entry, id, props, meta)) shown.push(id);
  }
  return shown;
}

// The set metadata paths among an entry's shown facets.
export function setPaths(entry: FacetEntry, meta: Metadata): string[][] {
  // A path facet shows by its path, never by the entry's properties.
  return sectionFacets(entry, {}, meta)
    .flatMap((id) => facetPaths(entry, FACETS[id]))
    .filter((p) => lookup(meta, p) !== undefined);
}

export function addable(
  entry: FacetEntry,
  shown: FacetId[],
  props: CssProps = {},
): Array<{ group: string; facets: Facet[] }> {
  // With every property set and none of them shown, the code rows hold them.
  const full = (f: Facet) => {
    const own = declaredProps(f);
    return own.length > 0 && own.every((p) => p in props);
  };
  const left = fitting(entry).filter((id) => !shown.includes(id)).map((id) =>
    FACETS[id]
  ).filter((f) => !full(f));
  return GROUPS.map((group) => ({
    group,
    facets: left.filter((f) => f.group === group),
  })).filter((g) => g.facets.length);
}

// The option a seg shows lit: the stored value, else what nothing stores.
export function segShown(
  c: Extract<Control, { type: "seg" }>,
  key: string,
  cur: string | undefined,
): string | undefined {
  return cur ?? c.unset ?? c.shows?.[key];
}

// Whether the row's control can show what `props` stores for `prop`.
function canShow(c: Control, prop: string, props: CssProps): boolean {
  const value = props[prop]!;
  switch (c.type) {
    case "stepper":
      return parseLength(value) !== null;
    case "seg":
      return c.options.some((o) => o.value === value);
    case "switch":
      return value === c.on || value === c.off;
    case "custom":
      if (c.name === "emph") {
        const weight = prop === "font-weight" && value === "700";
        return emphProps(emphOf(props))[prop] === (weight ? "bold" : value);
      }
      if (prop === "font-style") return ["normal", "italic"].includes(value);
      if (prop === "font-weight") {
        return ["400", "normal", "700", "bold"].includes(value);
      }
      if (prop === "font-variant-caps" && value === "normal") {
        return ["none", "upper"].includes(caseOf(props) ?? "");
      }
      return Object.entries(caseProps(caseOf(props))).some(([p, x]) =>
        p === prop && x === value
      );
    default:
      return true;
  }
}

// The properties a facet answers for: unset ones, and set ones its control
// can show. 55 of the books' 64 letter-spacing values sit on capitals or small
// caps, so Style claims it only there; elsewhere it is a code row.
export function ownedProps(
  _entry: FacetEntry,
  id: FacetId,
  props: CssProps,
): string[] {
  const c = caseOf(props);
  const caps = c === "upper" || c === "csc" || c === "small";
  const owns = (c: Control, p: string) =>
    (id !== "style" || p !== "letter-spacing" || caps) &&
    (!(p in props) || canShow(c, p, props));
  return FACETS[id].rows.flatMap((r) =>
    r.prop ? [r.prop, ...r.also ?? []].filter((p) => owns(r.control, p)) : []
  );
}

// The set values a facet's controls may read; the rest are code rows.
export function claimedProps(
  entry: FacetEntry,
  id: FacetId,
  props: CssProps,
): CssProps {
  const own = ownedProps(entry, id, props);
  return Object.fromEntries(
    Object.entries(props).filter(([p]) => own.includes(p)),
  );
}

export function unclaimed(
  entry: FacetEntry,
  shown: FacetId[],
  props: CssProps,
): string[] {
  const owned = new Set(shown.flatMap((id) => ownedProps(entry, id, props)));
  return Object.keys(props).filter((p) => !owned.has(p));
}

// Which shorthands set each property a control writes, in a left-to-right
// book. Shorthands reset what they leave out, so `font` covers the caps too.
const SIDES = [
  ["top", "block", "start"],
  ["bottom", "block", "end"],
  ["left", "inline", "start"],
  ["right", "inline", "end"],
];
const SHORTHANDS = new Map<string, string[]>([
  ...["margin", "padding"].flatMap((box) =>
    SIDES.map(([side, axis, end]): [string, string[]] => [
      `${box}-${side}`,
      [box, `${box}-${axis}`, `${box}-${axis}-${end}`],
    ])
  ),
  ["border-left", ["border", "border-inline", "border-inline-start"]],
  ["font-family", ["font"]],
  ["font-size", ["font"]],
  ["font-style", ["font"]],
  ["font-weight", ["font"]],
  ["line-height", ["font"]],
  ["font-variant-caps", ["font", "font-variant"]],
  ["column-count", ["columns"]],
  ["column-gap", ["gap"]],
  ["justify-content", ["place-content"]],
]);

// The shorthand that decides `prop`, if one does: key order is CSS order, so
// the last wins, and a set `prop` loses only to one written after it. Skips
// nested entries, which the live metadata node also holds.
export function coveredBy(props: CssProps, prop: string): string | undefined {
  const by = SHORTHANDS.get(prop);
  if (!by) return undefined;
  const set = Object.keys(props).filter((k) => typeof props[k] === "string");
  return set.slice(set.indexOf(prop) + 1).findLast((k) => by.includes(k));
}

// Writes `prop` so that it takes effect: after any shorthand that beats it.
export function setProp(
  node: Record<string, unknown>,
  prop: string,
  value: string | undefined,
): void {
  if (!value || coveredBy(node as CssProps, prop)) delete node[prop];
  if (value) node[prop] = value;
}
