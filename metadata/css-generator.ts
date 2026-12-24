// metadata/css-generator.ts — Metadata → CSS strings (spec §5.2). Pure, no I/O.
import type { CssProps, ElementStyle, Metadata } from "./types.ts";
import type {
  FolioPosition,
  HeadGroup,
  HeadShow,
  NumberingStyle,
} from "./types.ts";
import { CLASS_NAME_RE, MATTER_TYPES } from "../parser/types.ts";
import { parseTemplate, type TemplatePart } from "./template.ts";

const PROSE_MATTER = Object.keys(MATTER_TYPES).filter((t) =>
  MATTER_TYPES[t]!.prose
);

// The 16 CSS Paged Media margin boxes, in §4.8's order.
export const MARGIN_AREAS = [
  "top-left-corner",
  "top-left",
  "top-center",
  "top-right",
  "top-right-corner",
  "right-top",
  "right-middle",
  "right-bottom",
  "bottom-right-corner",
  "bottom-right",
  "bottom-center",
  "bottom-left",
  "bottom-left-corner",
  "left-bottom",
  "left-middle",
  "left-top",
] as const;

// metadata.json is hand-editable and books arrive from other people's
// folders, so a key or value is checked before it is written into CSS: one
// that could end its declaration, rule or comment (or the <style> around it)
// is left out, the way a browser drops a declaration it can't parse.
const KEY_RE = /^[a-z][a-z0-9-]*$/; // element and sub-element keys
const PROP_RE = /^-{0,2}[a-z][a-z0-9-]*$/; // property names, -vendor and --custom
const AREAS: ReadonlySet<string> = new Set(MARGIN_AREAS);

function safeValue(v: unknown): v is string {
  return typeof v === "string" && !/[{};<]|\/\*/.test(v) &&
    (v.split('"').length % 2 === 1) && (v.split("'").length % 2 === 1);
}

const safeProp = (k: string, v: unknown): v is string =>
  PROP_RE.test(k) && safeValue(v);

export function selectorFor(key: string): string {
  if (key === "body") return ".bml";
  if (key === "em") return ".bml em";
  if (key === "paragraph") return ".bml p";
  // A note's text: span.note at the page foot, div.note in the endnotes.
  if (key === "footnote") return ".note";
  if (key === "prose-matter") {
    return PROSE_MATTER.map((t) => `.matter-${t}`).join(", ");
  }
  // `epigraph` styles the epigraph block, which a {matter: epigraph} holds.
  if (Object.hasOwn(MATTER_TYPES, key) && key !== "epigraph") {
    return `.matter-${key}`;
  }
  return `.${key}`;
}

const SHARED_TITLE = ".matter-titled .title";

// Sub-element `key` under each alternative of `parent`. `em` is the emphasis
// element ({em}, §3.2.7); every other key a class. Directly under a part or a
// chapter it is a child: a part holds its chapters and a chapter its verses,
// so `.part .title` would style every chapter title in it and
// `.chapter .number` every verse number.
function subSelector(parent: string, key: string): string {
  const child = parent === ".part" || parent === ".chapter";
  const sub = key === "em" ? "em" : `.${key}`;
  return parent.split(", ").map((s) => `${s} ${child ? "> " : ""}${sub}`)
    .join(", ");
}

/** The selector the generator writes for a path under `elements`
 * (["toc", "toc-part", "number"]), or null if it refuses one of the keys. */
export function selectorAt(keys: string[]): string | null {
  const [type, ...subs] = keys;
  if (!type || !keys.every((k) => KEY_RE.test(k))) return null;
  return type === "prose-matter" && subs[0] === "title"
    ? subs.slice(1).reduce(subSelector, SHARED_TITLE)
    : subs.reduce(subSelector, selectorFor(type));
}

type Aliases = Pick<Metadata, "fonts" | "colors">;

// A font alias (§4.4) in `font-family`, or a color alias (§4.15) in `color`
// or any `*-color`, becomes what it names; any other value is CSS as written.
function resolve(prop: string, value: string, aliases: Aliases): string {
  const { fonts, colors } = aliases;
  if (prop === "font-family") {
    return fonts && Object.hasOwn(fonts, value)
      ? JSON.stringify(fonts[value])
      : value;
  }
  const color = colors && Object.hasOwn(colors, value)
    ? colors[value]
    : undefined;
  if ((prop === "color" || prop.endsWith("-color")) && safeValue(color)) {
    return color;
  }
  return value;
}

// Declarations that cannot move a line: they leave the layout sheets for the
// paint sheet, so a color change lays out nothing. Not `--x-color`: a layout
// property can read a custom property.
export function isPaint(prop: string): boolean {
  return prop === "color" || prop === "opacity" || prop === "text-shadow" ||
    prop === "box-shadow" ||
    (!prop.startsWith("--") && prop.endsWith("-color"));
}

function rule(
  selector: string,
  props: CssProps,
  aliases: Aliases,
  paint: boolean,
): string {
  const decls: string[] = [];
  const pseudo: string[] = [];
  for (const [prop, value] of Object.entries(props)) {
    // `content` is written as a JSON string, so any text is safe in it.
    if (
      prop === "content" ? typeof value !== "string" : !safeProp(prop, value)
    ) {
      continue;
    }
    if (isPaint(prop) !== paint) continue;
    if (prop === "content" && selector.endsWith(".leader")) {
      // TOC leaders repeat the string many times from base.css; hand it over
      // as a custom property instead of a single ::before content (spec §4.5).
      // Padded so base.css's fixed number of repeats outruns any row: a
      // short unit like ". " would otherwise stop short of the entry.
      const unit = String(value);
      const padded = unit.repeat(Math.ceil(40 / Math.max(unit.length, 1)));
      decls.push(`  --leader: ${JSON.stringify(padded)};`);
    } else if (prop === "content") {
      pseudo.push(`  content: ${JSON.stringify(value)};`);
    } else {
      decls.push(`  ${prop}: ${resolve(prop, value, aliases)};`);
    }
  }
  let out = "";
  if (decls.length) out += `${selector} {\n${decls.join("\n")}\n}\n`;
  if (pseudo.length) {
    const sel = selector.split(", ").map((s) => `${s}::before`).join(", ");
    out += `${sel} {\n${pseudo.join("\n")}\n}\n`;
  }
  return out;
}

/** One emitted DOM rule and the selector it was written for (`::before` and
 * its declarations included in `css`). */
export interface DomRule {
  selector: string;
  css: string;
}

function emitStyle(
  selector: string,
  style: ElementStyle,
  aliases: Aliases,
  out: DomRule[],
  paint: boolean,
): void {
  const flat: CssProps = {};
  const nested: Array<[string, ElementStyle]> = [];
  for (const [prop, value] of Object.entries(style)) {
    if (typeof value === "string") flat[prop] = value;
    else if (KEY_RE.test(prop) && value && typeof value === "object") {
      nested.push([prop, value]);
    }
  }
  if (Object.keys(flat).length) push(out, selector, flat, aliases, paint);
  for (const [sub, subStyle] of nested) {
    emitStyle(subSelector(selector, sub), subStyle, aliases, out, paint);
  }
}

function push(
  out: DomRule[],
  selector: string,
  props: CssProps,
  aliases: Aliases,
  paint: boolean,
): void {
  const css = rule(selector, props, aliases, paint);
  if (css) out.push({ selector, css });
}

/** The book's DOM CSS rule by rule, so a cache can tell which sections a
 * style change reaches (font and color aliases are already resolved). */
export function domRules(metadata: Metadata): DomRule[] {
  return walkRules(metadata, false);
}

function walkRules(metadata: Metadata, paint: boolean): DomRule[] {
  const out: DomRule[] = [];
  // The shared title goes first, so a section's own title wins the tie. It
  // reaches every titled section, not only the key's three prose types.
  const shared = metadata.elements?.["prose-matter"]?.title;
  if (shared && typeof shared === "object") {
    emitStyle(SHARED_TITLE, shared, metadata, out, paint);
  }
  for (const [key, style] of Object.entries(metadata.elements ?? {})) {
    if (!KEY_RE.test(key)) continue;
    let rest = style;
    if (
      key === "prose-matter" && style.title && typeof style.title === "object"
    ) {
      const { title: _emitted, ...others } = style;
      rest = others;
    }
    emitStyle(selectorFor(key), rest, metadata, out, paint);
  }
  for (const [cls, props] of Object.entries(metadata.is ?? {})) {
    if (CLASS_NAME_RE.test(cls)) {
      push(out, `.is-${cls}`, props, metadata, paint);
    }
  }
  return out;
}

export function generateDomCSS(metadata: Metadata): string {
  return domRules(metadata).map((r) => r.css).join("");
}

export interface ZoneNumbering {
  style: NumberingStyle;
  show: boolean;
}

export interface PageNumberingConfig {
  front: ZoneNumbering;
  body: ZoneNumbering;
  back: ZoneNumbering;
  // Chapter and part openers: `position` is null when their folio sits in
  // the same box as every other page's, so the page map and the CSS agree on
  // when the number moves to the --folio-opener box.
  openers: { position: FolioPosition | null };
  // `numbering.pages.show` (§4.7); unset groups stay unset, as Chicago.
  folios?: HeadSwitches;
  // `running.show` (§4.8): which pages that drop a head keep it.
  heads?: HeadSwitches;
  ranges?: RangeHead[];
}

// A chapter-range or custom entry's templates; the page map writes the filled
// one to `name` on each page (§4.8).
export interface RangeHead {
  name: string;
  one: TemplatePart[];
  many: TemplatePart[] | null;
}

// Per entry, not one --chapter-head: odd and even may hold different templates.
const rangeVar = (side: "odd" | "even", i: number) =>
  `--chapter-head-${side}-${i}`;

// Entry keys that are not margin-box CSS.
const RUNNING_KEYS = new Set([
  "content",
  "area",
  "label",
  "range-label",
  "range-label-many",
  "range-custom",
]);

// An unset group takes the furniture's own default (renderer/folios.js).
export interface HeadSwitches extends Partial<Record<HeadGroup, boolean>> {
  blank: boolean; // blank pages and plates
  except: Record<HeadGroup, string[]>;
}

const HEAD_GROUPS: readonly HeadGroup[] = [
  "chapters",
  "parts",
  "front",
  "back",
];

const pick = <T>(f: (g: HeadGroup) => T) =>
  Object.fromEntries(HEAD_GROUPS.map((g) => [g, f(g)])) as Record<
    HeadGroup,
    T
  >;

function switches(s: HeadShow | undefined): HeadSwitches {
  return {
    blank: s?.blank === true,
    ...Object.fromEntries(
      HEAD_GROUPS.flatMap((g) =>
        typeof s?.[g] === "boolean" ? [[g, s[g]]] : []
      ),
    ),
    except: pick((g) => s?.except?.[g] ?? []),
  };
}

export const headSwitches = (metadata: Metadata): HeadSwitches =>
  switches(metadata.running?.show);

export const folioSwitches = (metadata: Metadata): HeadSwitches =>
  switches(metadata.numbering?.pages?.show);

// Some page of the group may carry a head: its switch, or an exception to it.
const mayShow = (h: HeadSwitches, g: HeadGroup) =>
  !!h[g] || h.except[g].length > 0;

// Page zone (named page, page map) → its key under numbering.pages.
const ZONE_KEYS: ReadonlyArray<
  ["front" | "body" | "back", "front-matter" | "body" | "back-matter"]
> = [["front", "front-matter"], ["body", "body"], ["back", "back-matter"]];

// What the page map (renderer/folios.js) formats folios from, per zone (§4.7).
// `authors`: the title page's {author} lines, which `{author}` prints (§4.8).
export function pageNumberingConfig(
  metadata: Metadata,
  authors: string[] = [],
): PageNumberingConfig {
  const pages = metadata.numbering?.pages;
  const zones = Object.fromEntries(ZONE_KEYS.map(([zone, key]) => [zone, {
    style: pages?.[key]?.style ?? "arabic",
    show: pages?.[key]?.show ?? true,
  }])) as Record<"front" | "body" | "back", ZoneNumbering>;
  const at = folioAreas(pages?.position)[0]![1];
  const author = listFormat(metadata.language).format(authors);
  const openerAt = pages?.openers?.position;
  return {
    ...zones,
    folios: folioSwitches(metadata),
    openers: {
      position: openerAt && folioAreas(openerAt)[0]![1] !== at
        ? openerAt
        : null,
    },
    heads: headSwitches(metadata),
    ranges: (["odd", "even"] as const).flatMap((side) =>
      (metadata.running?.[side] ?? []).flatMap((e, i) => {
        if (e.content === "custom") {
          return [{
            name: rangeVar(side, i),
            one: withAuthor(parseTemplate(e.label ?? ""), author),
            many: null,
          }];
        }
        if (e.content !== "chapter-range") return [];
        const many = e["range-label-many"];
        return [{
          name: rangeVar(side, i),
          one: parseTemplate(e["range-label"] ?? "{range}"),
          many: many === undefined ? null : parseTemplate(many),
        }];
      })
    ),
  };
}

// `language` is any tag the author typed; a malformed one throws. Unset, the
// runtime's own locale would differ between the preview and `bml export`.
function listFormat(language: string | undefined): Intl.ListFormat {
  try {
    return new Intl.ListFormat(language ?? "en");
  } catch {
    return new Intl.ListFormat("en");
  }
}

// The author is the book's, not the page's: set as text here, so the page map
// fills only what changes page to page.
const withAuthor = (parts: TemplatePart[], author: string): TemplatePart[] =>
  parts.map((p) =>
    p.kind === "token" && p.id === "author" ? { kind: "text", text: author } : p
  );

// Strings read through --running-off, which the page map sets on pages that
// carry no running head (§4.8).
function runningContent(value: string, rangeName: string): string {
  const off = (s: string) => `var(--running-off, ${JSON.stringify(s)})`;
  switch (value) {
    case "chapter-range":
    case "custom":
      return `var(--running-off, var(${rangeName}))`;
    case "book-title":
      return "var(--running-off, var(--book-title))";
    case "chapter-title":
      return "var(--chapter-title)";
    case "part-title":
      return "var(--part-title)";
    case "page-number":
      return "var(--folio)";
    case "none":
      return "none";
    default:
      return off(value);
  }
}

export const DEFAULT_FOLIO_GAP = "5mm";
export const DEFAULT_HEAD_GAP = "4mm";

// Paged.js sizes a top/bottom margin box to the whole margin and centres its
// content, so a head or folio would float at half the margin. Pin it to the
// text block edge instead, `gap` away whatever its size: a head's baseline, a
// foot's cap height (§4.7, §4.8). base.css trims the line to cap height and
// baseline, so those are the content box's edges. Side boxes are untouched.
function anchorToTextBlock(area: string, gap: string): CssProps {
  if (area.startsWith("top-")) {
    return { "vertical-align": "bottom", "padding-bottom": gap };
  }
  if (area.startsWith("bottom-")) {
    return { "vertical-align": "top", "padding-top": gap };
  }
  return {};
}

// Folio margin box per page side; "outside" mirrors to the fore-edge. A
// position that is not a FolioPosition (hand-edited JSON) is bottom-center.
export function folioAreas(
  position: FolioPosition | undefined,
): Array<[side: "" | ":right" | ":left", area: string]> {
  const [edge, where] = (position ?? "").split("-");
  if (
    (edge !== "top" && edge !== "bottom") ||
    (where !== "center" && where !== "outside")
  ) return [["", "bottom-center"]];
  if (where === "center") return [["", `${edge}-center`]];
  return [[":right", `${edge}-right`], [":left", `${edge}-left`]];
}

function marginType(metadata: Metadata, paint: boolean): string {
  return Object.entries(metadata.elements?.body ?? {}).filter((
    e,
  ): e is [string, string] =>
    (paint ? e[0] === "color" : e[0].startsWith("font-")) &&
    safeProp(e[0], e[1])
  ).map(([k, v]) => `  ${k}: ${resolve(k, v, metadata)};`).join("\n");
}

interface MarginBox {
  page: "" | "front" | "body" | "back" | "display"; // "": any page, a blank's
  side: "" | ":right" | ":left";
  area: string;
  decls: Array<[prop: string, value: string]>;
}

function folioPages(metadata: Metadata): Array<"display" | ""> {
  const f = folioSwitches(metadata);
  return [
    // A plate is a display page (renderer/plates.js).
    ...f.blank || mayShow(f, "front") || mayShow(f, "back")
      ? ["display" as const]
      : [],
    ...f.blank ? ["" as const] : [],
  ];
}

// A book's own folio `content` ("— " var(--folio) " —") reads the box's
// variable, and prints nothing on a page with no number: the page map sets
// `<variable>-off: ""` there.
function folioContent(value: string, variable: string): string {
  return `var(${variable}-off, ${
    value.replaceAll("var(--folio)", `var(${variable})`)
  })`;
}

function furniture(metadata: Metadata): MarginBox[] {
  const out: MarginBox[] = [];

  // Page numbers per zone (§4.7). The folio text is in --folio, set on each
  // page by the page map (renderer/folios.js); the zone → named-page mapping
  // is in base.css.
  const pages = metadata.numbering?.pages;
  const numbering = pageNumberingConfig(metadata);
  const folioAt = folioAreas(pages?.position);
  for (const [name, key] of ZONE_KEYS) {
    const cfg = pages?.[key];
    const { style, show } = numbering[name];
    if (show && style !== "none") {
      // Openers with their own position read --folio-opener, which the page
      // map fills on an opener page and blanks everywhere else (and blanks
      // --folio on the opener), so no page shows two numbers.
      const boxes = [
        ...folioAt.map((b) => [...b, "--folio"] as const),
        ...(numbering.openers.position
          ? folioAreas(numbering.openers.position).map((b) =>
            [...b, "--folio-opener"] as const
          )
          : []),
      ];
      for (const [side, area, variable] of boxes) {
        const decls: MarginBox["decls"] = [["content", `var(${variable})`]];
        // Anchoring first, then shared folio styling, then the zone's own
        // `css`: a book's own keys win (§4.7).
        for (
          const [k, v] of Object.entries({
            ...anchorToTextBlock(area, pages?.gap ?? DEFAULT_FOLIO_GAP),
            ...pages?.css,
            ...cfg?.css,
          })
        ) {
          if (!safeProp(k, v)) continue;
          const css = resolve(k, v, metadata);
          decls.push([
            k,
            k === "content" ? folioContent(css, variable) : css,
          ]);
        }
        out.push({ page: name, side, area, decls });
      }
    }
  }

  // Display matter and blanks are no zone's named page; a switch that may
  // number one gives them the box too, styled by `pages.css` alone.
  for (const page of folioPages(metadata)) {
    for (const [side, area] of folioAt) {
      const decls: MarginBox["decls"] = [["content", "var(--folio)"]];
      for (
        const [k, v] of Object.entries({
          ...anchorToTextBlock(area, pages?.gap ?? DEFAULT_FOLIO_GAP),
          ...pages?.css,
        })
      ) {
        if (!safeProp(k, v)) continue;
        const css = resolve(k, v, metadata);
        decls.push([
          k,
          k === "content" ? folioContent(css, "--folio") : css,
        ]);
      }
      out.push({ page, side, area, decls });
    }
  }

  // Running headers (§4.8), odd pages are recto (:right): on body pages, and
  // on the named pages where `running.show` gives some page a head. The page map blanks them
  // (--running-off, and the titles, empty outside the body) on any page that
  // drops its head. A blank has no named page, so blanks take an unnamed rule,
  // which front and back matter, when off, answer with `content: none`.
  const gap = metadata.running?.gap ?? DEFAULT_HEAD_GAP;
  const on = headSwitches(metadata);
  const zoneOn = { front: mayShow(on, "front"), back: mayShow(on, "back") };
  const named: MarginBox["page"][] = [
    "body",
    ...zoneOn.front ? ["front" as const] : [],
    ...zoneOn.back ? ["back" as const] : [],
    ...on.blank || zoneOn.front || zoneOn.back ? ["display" as const] : [],
    ...on.blank ? ["" as const] : [],
  ];
  const headAreas = new Set<string>();
  for (
    const [side, key] of [[":right", "odd"], [":left", "even"]] as const
  ) {
    for (const [i, entry] of (metadata.running?.[key] ?? []).entries()) {
      if (!AREAS.has(entry.area) || typeof entry.content !== "string") continue;
      headAreas.add(entry.area);
      const decls: MarginBox["decls"] = [[
        "content",
        runningContent(entry.content, rangeVar(key, i)),
      ]];
      const props = { ...anchorToTextBlock(entry.area, gap), ...entry };
      for (const [k, v] of Object.entries(props)) {
        if (RUNNING_KEYS.has(k) || !safeProp(k, v)) continue;
        decls.push([k, resolve(k, v, metadata)]);
      }
      for (const page of named) {
        out.push({ page, side, area: entry.area, decls });
      }
    }
  }
  if (on.blank) {
    // Not over a zone's centred folio: same selector, so it would win.
    const folioCentre = new Set(
      [
        ...folioAreas(pages?.position),
        ...(numbering.openers.position
          ? folioAreas(numbering.openers.position)
          : []),
      ].flatMap(([side, area]) => side ? [] : [area]),
    );
    for (const zone of ["front", "back"] as const) {
      if (zoneOn[zone]) continue;
      const { style, show } = numbering[zone];
      for (const area of headAreas) {
        if (show && style !== "none" && folioCentre.has(area)) continue;
        out.push({ page: zone, side: "", area, decls: [["content", "none"]] });
      }
    }
  }
  return out;
}

/** The paint sheet: every paint declaration (`isPaint`) the DOM rules and the
 * paged CSS leave out, as plain rules. Margin boxes are matched by the
 * selector Paged.js gives its own rule for `@page <name><side> { @<area> }`,
 * so specificity is as it was; it must load after the layout sheets, whose
 * shorthands would otherwise reset these longhands. */
export function generatePaintCSS(metadata: Metadata): string {
  let css = walkRules(metadata, true).map((r) => r.css).join("");
  const ink = marginType(metadata, true);
  if (ink) css += `.pagedjs_margin {\n${ink}\n}\n`;
  for (const box of furniture(metadata)) {
    const decls = box.decls.filter(([k]) => isPaint(k));
    if (!decls.length) continue;
    const side = box.side ? `.pagedjs_${box.side.slice(1)}_page` : "";
    const name = box.page ? `.pagedjs_named_page.pagedjs_${box.page}_page` : "";
    css += `.pagedjs_page${name}${side} ` +
      `.pagedjs_margin-${box.area} {\n${
        decls.map(([k, v]) => `  ${k}: ${v};`).join("\n")
      }\n}\n`;
  }
  return css;
}

export function generatePagedCSS(metadata: Metadata): string {
  const out: string[] = [];

  // 1. Page box (§4.3)
  const page = metadata.page;
  if (page) {
    const decls: string[] = [];
    const ok = (v: string | undefined): v is string => !!v && safeValue(v);
    if (ok(page.size)) decls.push(`  size: ${page.size};`);
    if (ok(page.margins?.top)) {
      decls.push(`  margin-top: ${page.margins.top};`);
    }
    if (ok(page.margins?.bottom)) {
      decls.push(`  margin-bottom: ${page.margins.bottom};`);
    }
    if (decls.length) out.push(`@page {\n${decls.join("\n")}\n}\n`);
    const inside = page.margins?.inside;
    const outside = page.margins?.outside;
    if (ok(inside) && ok(outside)) {
      out.push(
        `@page :right {\n  margin-left: ${inside};\n  margin-right: ${outside};\n}\n`,
      );
      out.push(
        `@page :left {\n  margin-left: ${outside};\n  margin-right: ${inside};\n}\n`,
      );
    }
  }

  // 1b. Margin boxes sit outside the book body but set in its type and ink:
  // every `font-*` key of `body`, and its `color` in the paint sheet (§4.7,
  // §4.8). The rules below, more specific and later, let a folio's or head's
  // own keys win.
  const type = marginType(metadata, false);
  if (type) out.push(`.pagedjs_margin {\n${type}\n}\n`);

  // 2–3. Page numbers and running heads, one margin box each.
  for (const box of furniture(metadata)) {
    const decls = box.decls.filter(([k]) => !isPaint(k))
      .map(([k, v]) => `    ${k}: ${v};`);
    out.push(
      `@page ${box.page}${box.side} {\n  @${box.area} {\n${
        decls.join("\n")
      }\n  }\n}\n`,
    );
  }
  const pages = metadata.numbering?.pages;
  const numbering = pageNumberingConfig(metadata);
  const folioAt = folioAreas(pages?.position);
  // Display matter (half-title, title page, …) sits on the named page
  // "display" (base.css) and carries no running head or folio: blank every
  // margin box the running/page-number rules above populate.
  const usedAreas = new Set<string>([
    ...folioPages(metadata).includes("display") ? [] : folioAt,
    ...(numbering.openers.position
      ? folioAreas(numbering.openers.position)
      : []),
  ].map(([, area]) => area));
  for (
    const e of [
      ...(metadata.running?.odd ?? []),
      ...(metadata.running?.even ?? []),
    ]
  ) {
    if (AREAS.has(e.area)) usedAreas.add(e.area);
  }
  out.push(
    `@page display {\n${
      [...usedAreas].map((a) => `  @${a} {\n    content: none;\n  }`).join("\n")
    }\n}\n`,
  );

  // 4. Footnote placement (§4.9)
  if (metadata.notes?.placement === "footnote") {
    out.push(`.note { float: footnote; }\n`);
  }

  return out.join("");
}

export function generateFontLinks(metadata: Metadata): string {
  const families = Object.values(metadata.fonts ?? {});
  if (!families.length) return "";
  const params = families
    .map((f) =>
      `family=${
        encodeURIComponent(f).replace(/%20/g, "+")
      }:ital,wght@0,400;0,700;1,400;1,700`
    )
    .join("&");
  return [
    `<link rel="preconnect" href="https://fonts.googleapis.com">`,
    `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`,
    `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${params}&display=swap">`,
  ].join("\n");
}
