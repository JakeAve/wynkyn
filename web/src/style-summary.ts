// web/src/style-summary.ts — what a style entry sets, in plain words, for its
// closed row in Style → Book parts. Pure, so it is unit-tested in Deno.
import type {
  CssProps,
  Metadata,
  NumberingStyle,
} from "../../metadata/types.ts";
import { formatNumber } from "../../renderer/render.ts";
import { type Case, caseOf, parseLength } from "./config-data.ts";
import {
  claimedProps,
  coveredBy,
  type FacetId,
  facetPaths,
  FACETS,
  sectionFacets,
  unclaimed,
} from "./facets.ts";
import { getProps, type StyleEntry } from "./style-catalog.ts";

// `now`: what the facet's settings hold, less what a shorthand overrides.
// Undefined reads as a code row does; "" says nothing.
type Word = (
  value: string,
  now: CssProps,
  meta: Metadata,
) => string | undefined;

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function amount(n: number, unit: string): string {
  if (unit === "%") return `${n}%`;
  if (unit === "lh") return count(n, "line");
  return unit ? `${n} ${unit}` : String(n);
}

function length(
  say: (x: string) => string,
  zero?: string,
  negative?: (x: string) => string,
): Word {
  return (value) => {
    const p = parseLength(value);
    if (!p) return undefined;
    if (p.n === 0 && zero) return zero;
    return p.n < 0 && negative
      ? negative(amount(-p.n, p.unit))
      : say(amount(p.n, p.unit));
  };
}

const counted = (noun: string, say = (x: string) => x): Word => (value) =>
  isNaN(Number(value)) ? undefined : say(count(Number(value), noun));

const oneOf = (words: Record<string, string>): Word => (value) => words[value];

const own = (names: Record<string, string> | undefined, name: string) =>
  names && Object.hasOwn(names, name) ? names[name]! : name;

const CASES: Record<Case, string> = {
  none: "normal case",
  upper: "capitals",
  csc: "caps and small caps",
  small: "small caps",
};
const letterCase: Word = (_, now) => {
  const c = caseOf(now);
  return c && CASES[c];
};

const bold = oneOf({
  "400": "not bold",
  normal: "not bold",
  "700": "bold",
  bold: "bold",
});

const numbered = (now: CssProps) => !!now.style && now.style !== "none";

function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch { // not a well-formed tag
    return tag;
  }
}

// By facet, then by the last key of what it stores; a facet that stores one
// thing has just its word.
const WORDS: Record<FacetId, Word | Record<string, Word>> = {
  font: (v, _, meta) => own(meta.fonts, v),
  size: length((x) => x),
  style: {
    "font-style": oneOf({ italic: "italic", normal: "not italic" }),
    "font-weight": bold,
    "text-transform": letterCase,
    "font-variant-caps": letterCase,
    "letter-spacing": length(
      (x) => `letters ${x} apart`,
      "no letter spacing",
      (x) => `letters ${x} closer`,
    ),
  },
  align: oneOf({
    left: "left",
    center: "centered",
    right: "right",
    justify: "justified",
  }),
  space: {
    "margin-top": length(
      (x) => `${x} above`,
      "no space above",
      (x) => `${x} closer above`,
    ),
    "margin-bottom": length(
      (x) => `${x} below`,
      "no space below",
      (x) => `${x} closer below`,
    ),
  },
  line: length((x) => `line spacing ${x}`),
  color: (v) => `color ${v}`,
  underline: () => "underlined",
  indent: {
    "margin-left": length(
      (x) => `indented ${x}`,
      "no indent",
      (x) => `outdented ${x}`,
    ),
    "margin-right": length(
      (x) => `indented ${x} on the right`,
      "no right indent",
      (x) => `outdented ${x} on the right`,
    ),
  },
  border: {
    "border-left": (v) => `border ${v}`,
    "padding-left": length((x) => `padding ${x}`, "no padding"),
  },
  columns: {
    "column-count": counted("column"),
    "column-gap": length(
      (x) => `${x} between columns`,
      "no space between columns",
    ),
    "column-rule": (v) => `rule ${v}`,
  },
  keep: {
    orphans: counted("line", (x) => `at least ${x} at the foot`),
    widows: counted("line", (x) => `at least ${x} at the top`),
  },
  newpage: () => "starts a new page",
  raised: () => "raised",
  showlevel: () => "hidden",
  onepage: oneOf({ true: "one page", false: "can run past one page" }),
  position: oneOf({
    "flex-start": "top of the page",
    center: "middle of the page",
    "flex-end": "bottom of the page",
  }),
  width: length((x) => `${x} wide`),
  linegap: length((x) => `${x} between lines`, "no space between lines"),
  hyphen: oneOf({ auto: "hyphenated", manual: "not hyphenated" }),
  language: languageName,
  separate: {}, // the indent and the space it sets speak for it
  findent: length(
    (x) => `first line indented ${x}`,
    "no first-line indent",
    (x) => `first line outdented ${x}`,
  ),
  between: length(
    (x) => `${x} between`,
    "no space between",
    (x) => `${x} closer`,
  ),
  emph: {
    // Bold and Small caps store an upright style too: one choice, one phrase.
    "font-style": (v, now) =>
      v === "italic"
        ? "italic"
        : now["font-weight"] || now["font-variant-caps"]
        ? ""
        : "not italic",
    "font-weight": bold,
    "font-variant-caps": letterCase,
  },
  numerals: {
    style: (v, now) =>
      numbered(now)
        ? `numbered ${
          [1, 2, 3].map((n) => formatNumber(n, v as NumberingStyle)).join(", ")
        }`
        : "no numerals",
    // Without a numeral style no number prints, and the switch shows off.
    show: (v, now) =>
      v === "true" && numbered(now) ? "number shown" : "number hidden",
    prefix: (v) => `“${v}” before`,
    suffix: (v) => `“${v}” after`,
  },
  perpart: oneOf({
    true: "restarts each part",
    false: "counts through the book",
  }),
  versenum: oneOf({
    true: "verse number shown",
    false: "verse number hidden",
  }),
  show: oneOf({ true: "shown", false: "hidden" }),
  notes: oneOf({
    footnote: "at the page foot",
    endnote: "at the chapter end",
  }),
  ornament: (v) => `ornament “${v}”`,
  leader: {
    content: (v) => `leader “${v}”`,
    opacity: length((x) => `fade ${x}`),
  },
  sink: length((x) => `sink ${x}`, "no sink"),
  starton: oneOf({
    auto: "runs on",
    page: "starts a new page",
    right: "starts a right-hand page",
  }),
};

const TABLE = Object.keys(FACETS) as FacetId[];

export function phrases(meta: Metadata, entry: StyleEntry): string[] {
  const props = getProps(meta, entry);
  const says = (p: string) => props[p] !== "" && !coveredBy(props, p);
  const shown = sectionFacets(entry, props, meta);
  const out: string[] = [];
  for (const id of TABLE.filter((id) => shown.includes(id))) {
    const f = FACETS[id];
    const claimed = claimedProps(entry, id, props);
    const now: CssProps = {};
    for (const p of f.rows.flatMap((r) => [r.prop ?? "", ...r.also ?? []])) {
      if (p in claimed && says(p)) now[p] = claimed[p]!;
    }
    for (const path of facetPaths(entry, f)) {
      const value = path.reduce<unknown>(
        (node, k) => (node as Record<string, unknown> | undefined)?.[k],
        meta,
      );
      if (value !== undefined && value !== "") now[path.at(-1)!] = `${value}`;
    }
    const words = WORDS[id];
    for (const [k, value] of Object.entries(now)) {
      const word = typeof words === "function" ? words : words[k];
      out.push(word?.(value, now, meta) ?? `${k} ${value}`);
    }
  }
  for (const p of unclaimed(entry, shown, props)) {
    if (says(p)) out.push(`${p} ${props[p]}`);
  }
  // A case held in two keys reads once.
  return [...new Set(out)].filter(Boolean);
}

export function summary(meta: Metadata, entry: StyleEntry): string {
  const all = phrases(meta, entry);
  const more = all.length > 4 ? ` +${all.length - 4} more` : "";
  return all.slice(0, 4).join(", ") + more;
}
