// web/src/style-json.ts — the Style file view's text and what of it may be
// saved (spec §7.5). Pure; panel-file.ts holds the editor.
import {
  domRules,
  generateFontLinks,
  generatePagedCSS,
  generatePaintCSS,
} from "../../metadata/css-generator.ts";
import type { Metadata } from "../../metadata/types.ts";
import { upgradeMetadata } from "../../metadata/upgrade.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A copy without what the panel keeps but never saves: a font or color not
 * picked yet, an unstyled `{is}` name, and objects a view made to edit. */
export function savedForm(meta: Metadata): Metadata {
  const prune = (o: Obj): Obj =>
    Object.fromEntries(
      Object.entries(o).flatMap(([k, v]) => {
        if (v === undefined) return [];
        if (!isObj(v)) return [[k, structuredClone(v)]];
        const kept = prune(v);
        return Object.keys(kept).length ? [[k, kept]] : [];
      }),
    );
  const out = prune(meta as Obj);
  for (const k of ["fonts", "colors"]) {
    if (!isObj(out[k])) continue;
    out[k] = Object.fromEntries(
      Object.entries(out[k]).filter(([, v]) => v !== ""),
    );
    if (!Object.keys(out[k] as Obj).length) delete out[k];
  }
  return out as Metadata;
}

/** The sections that differ, whole, a removed one as null. Key order counts:
 * it is CSS order. */
export function changedSections(
  from: Metadata,
  to: Metadata,
): Partial<Metadata> {
  const a = from as Obj, b = to as Obj;
  const out: Obj = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = b[k] ?? null;
  }
  return out as Partial<Metadata>;
}

// What the app reads without checking. `*` is any other key; a key named
// nowhere is kept as it is, for a newer spec.
type Shape = "text" | "switch" | "tree" | [Shape] | { [key: string]: Shape };
const TEXTS: Shape = { "*": "text" };
const COUNT: Shape = {
  style: "text",
  show: "switch",
  prefix: "text",
  suffix: "text",
  "per-part": "switch",
  css: TEXTS,
};
const SHOW: Shape = {
  blank: "switch",
  chapters: "switch",
  parts: "switch",
  front: "switch",
  back: "switch",
  except: { "*": ["text"] },
};
const SHAPE: Shape = {
  name: "text",
  language: "text",
  page: {
    size: "text",
    margins: TEXTS,
    sheet: "text",
    fold: "text",
    duplex: "text",
    flip: "text",
    paper: "text",
    "reverse-backs": "switch",
    marks: { show: "switch", folds: "switch", cuts: "switch" },
  },
  fonts: TEXTS,
  colors: TEXTS,
  elements: { "*": "tree" },
  is: { "*": TEXTS },
  numbering: {
    chapters: COUNT,
    parts: COUNT,
    verses: { show: { dropcap: "switch" } },
    pages: {
      css: TEXTS,
      position: "text",
      gap: "text",
      "front-matter": COUNT,
      body: COUNT,
      "back-matter": COUNT,
      openers: { show: "switch", position: "text" },
      show: SHOW,
    },
  },
  running: { gap: "text", show: SHOW, odd: [TEXTS], even: [TEXTS] },
  print: {},
  notes: { placement: "text" },
  toc: { headings: "switch" },
  openers: { "book-title": "switch" },
  "one-page": { "*": "switch" },
  ornaments: {
    "*": [{
      kind: "text",
      image: "text",
      "drawn-for": "text",
      at: ["text"],
      size: "text",
      style: "text",
      width: "text",
      inset: "text",
      pages: "text",
    }],
  },
  ebook: TEXTS,
};

function misfit(v: unknown, shape: Shape, at: string): string | null {
  if (shape === "text") {
    return typeof v === "string" ? null : `put ${at} in quotes.`;
  }
  if (shape === "switch") {
    return typeof v === "boolean"
      ? null
      : `${at} is true or false, without quotes.`;
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(v)) return `${at} needs a list in [ ].`;
    return first(v.map((x, i) => [x, shape[0], `${at}[${i}]`]));
  }
  if (shape === "tree" && typeof v !== "object") {
    return typeof v === "string" ? null : `put ${at} in quotes.`;
  }
  if (!isObj(v)) return `${at} needs settings in { }.`;
  return first(
    Object.entries(v).flatMap(([k, x]) => {
      const s = shape === "tree"
        ? shape
        : Object.hasOwn(shape, k)
        ? shape[k]
        : shape["*"];
      return s ? [[x, s, at ? `${at}.${k}` : k]] : [];
    }),
  );
}

function first(all: Array<[unknown, Shape, string]>): string | null {
  for (const [v, s, at] of all) {
    const m = misfit(v, s, at);
    if (m) return m;
  }
  return null;
}

/** Firefox and newer Chrome name the line, older Chrome a position, Safari
 * neither. */
function errorLine(text: string, message: string): string {
  const line = /line (\d+)/.exec(message)?.[1];
  const pos = /position (\d+)/.exec(message)?.[1];
  const n = line ?? (pos && text.slice(0, Number(pos)).split("\n").length);
  return n ? ` near line ${n}` : "";
}

/** The metadata `text` holds, or why it can't be saved. `spec` is the file's
 * own version, which the app writes. */
export function readStyleJson(
  text: string,
  spec: string | undefined,
): { meta: Metadata } | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return {
      error: `check the quotes and commas${
        errorLine(text, (e as Error).message)
      }.`,
    };
  }
  if (!isObj(value)) return { error: "the file needs settings in { }." };
  if (value.spec !== spec) return { error: `leave spec at "${spec}".` };
  const wrong = misfit(value, SHAPE, "");
  if (wrong) return { error: wrong };
  // Every reader of a head takes both for granted.
  for (const side of ["odd", "even"] as const) {
    const i = (value as Metadata).running?.[side]?.findIndex((e) =>
      e.area === undefined || e.content === undefined
    ) ?? -1;
    if (i >= 0) {
      return { error: `running.${side}[${i}] needs an area and a content.` };
    }
  }
  const meta = savedForm(upgradeMetadata(value as Metadata));
  try {
    domRules(meta);
    generatePagedCSS(meta);
    generatePaintCSS(meta);
    generateFontLinks(meta);
  } catch (e) {
    return { error: `${(e as Error).message}.` };
  }
  return { meta };
}
