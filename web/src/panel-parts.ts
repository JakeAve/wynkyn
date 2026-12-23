// web/src/panel-parts.ts — the style panel's Book parts tab (spec R1, R2, R4):
// a detail view per part with one section per style entry, its rows drawn
// from the facet table (facets.ts). Page furniture parts are built in
// panel-furniture.ts.
import type { Metadata } from "../../metadata/types.ts";
import {
  addable,
  type Facet,
  type FacetId,
  type FacetRow,
  FACETS,
  FEATURED,
  ownedProps,
  rowPath,
  sectionFacets,
  segShown,
  type Stepper,
  type Stored,
  unclaimed,
} from "./facets.ts";
import { ornamentsBlock } from "./panel-ornaments.ts";
import { caseOf, caseProps, emphasisOf } from "./config-data.ts";
import { buildFurniture } from "./panel-furniture.ts";
import {
  addNew,
  addRow,
  applies,
  caseSeg,
  codeRow,
  colorPick,
  emphasisToggles,
  icon,
  makeView,
  removable,
  row,
  section,
  seg,
  select,
  stepper,
  type StepperOpts,
  switchInput,
  tip,
  type View,
} from "./panel-controls.ts";
import {
  type BookPart,
  bookParts,
  catalogFor,
  ensureProps,
  focusOf,
  getProps,
  inheritedFont,
  inheritedValue,
  ornamentType,
  type PanelContext,
  setCount,
  type StyleEntry,
} from "./style-catalog.ts";

type Section = keyof Metadata;

export function buildPartsTab(ctx: PanelContext, part?: string): Node[] {
  const p = part ? bookParts(ctx.meta).find((x) => x.id === part) : undefined;
  if (!p) return pickTip();
  if (p.id === "folios" || p.id === "heads") return buildFurniture(ctx, p.id);
  return detail(ctx, p);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  ...kids: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  if (e instanceof HTMLButtonElement) e.type = "button";
  return e;
}

const cap = (s: string) =>
  s.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// No part chosen: the nav lists them.
function pickTip(): Node[] {
  return [
    tip(
      "Pick a part, or click anything in the preview to jump straight to its settings.",
    ),
  ];
}

// ---- writing ----

// The object at entry.path, or undefined — never creates anything.
function liveAt(
  meta: Metadata,
  entry: StyleEntry,
): Record<string, unknown> | undefined {
  let node: unknown = meta;
  for (const p of entry.path) {
    node = node && typeof node === "object"
      ? (node as Record<string, unknown>)[p]
      : undefined;
  }
  return node && typeof node === "object"
    ? node as Record<string, unknown>
    : undefined;
}

// Set a prop on the entry; empty deletes it.
function put(
  meta: Metadata,
  entry: StyleEntry,
  prop: string,
  value: string | undefined,
): void {
  if (value) ensureProps(meta, entry)[prop] = value;
  else delete liveAt(meta, entry)?.[prop];
}

function clear(meta: Metadata, entry: StyleEntry, keys: string[]): void {
  const live = liveAt(meta, entry);
  if (live) { for (const k of keys) delete live[k]; }
}

function footer(
  count: HTMLElement,
  onReset: () => void,
): HTMLElement {
  const reset = el("button", "ghost", icon("reset"), "Reset to inherited");
  reset.onclick = onReset;
  return el("div", "foot", count, reset);
}

// ---- detail ----

const LABELS: Record<string, string> = {
  body: "Text",
  paragraph: "Paragraphs",
  em: "Emphasis",
  "zone-body": "Columns",
  "verses.number": "Verse numbers",
  "copyright.isbn": "ISBN",
};

function labelOf(entry: StyleEntry, part: BookPart): string {
  const own = LABELS[entry.key];
  if (own) return own;
  if (entry.section === "is") return entry.label;
  if (entry.path.length > 2) {
    // Several sections share this part: say whose title it is.
    return part.id === "titles" && !entry.key.startsWith("prose-matter.")
      ? `${entry.group} ${entry.label.toLowerCase()}`
      : entry.label;
  }
  if (entry.label === "Everything" && entry.kind === "page") {
    return "Whole page";
  }
  if (part.keys.length < 2) return "Text";
  return entry.label === "Everything" ? entry.group : entry.label;
}

function detail(ctx: PanelContext, part: BookPart): Node[] {
  const { meta } = ctx;
  const catalog = new Map(catalogFor(meta).map((e) => [e.key, e]));
  const entries = part.keys.flatMap((k) => catalog.get(k) ?? []);
  const count = el("span", "from");
  const recount = () =>
    count.textContent = `${
      plural(setCount(meta, part), "setting")
    } in this book`;
  const v = makeView(ctx, recount);
  const sections = entries.map((e) =>
    facetSection(ctx, v, e, labelOf(e, part))
  );
  recount();
  const pointer = titlePointer(ctx, part);
  const ornaments = ornamentType(part.id)
    ? ornamentsBlock(ctx, v, ornamentType(part.id)!)
    : null;
  return [
    ...(pointer ? [pointer] : []),
    ...sections.map((s) => s.el),
    ...(ornaments ? [ornaments.el] : []),
    footer(count, () => {
      const saves = [
        ...sections.flatMap((s) => s.reset()),
        ...ornaments?.reset() ?? [],
      ];
      for (const s of new Set(saves)) ctx.queueSave(s);
      ctx.go({ tab: "parts", part: part.id });
    }),
  ];
}

// Contents and the appendix take the book's Section titles; a link says so
// until the book gives one its own title (§4.5).
function titlePointer(ctx: PanelContext, part: BookPart): Node | null {
  const type = { contents: "toc", appendix: "appendix" }[part.id];
  if (!type || part.keys.includes(`${type}.title`)) return null;
  const go = el("button", "where", "Change");
  go.onclick = () => ctx.go({ tab: "parts", part: "titles" });
  return row("Title", el("span", "ctl", el("span", "", "Section titles"), go));
}

// ---- facets ----

function readPath(meta: Metadata, path: string[]): unknown {
  let node: unknown = meta;
  for (const p of path) {
    node = node && typeof node === "object"
      ? (node as Record<string, unknown>)[p]
      : undefined;
  }
  return node;
}

function writePath(meta: Metadata, path: string[], value: Stored): void {
  if (value === undefined) return unsetPath(meta, path);
  let node = meta as unknown as Record<string, unknown>;
  for (const p of path.slice(0, -1)) {
    node = (node[p] ??= {}) as Record<string, unknown>;
  }
  node[path.at(-1)!] = value;
}

// Deletes the key, then every object it leaves empty on the way up.
function unsetPath(meta: Metadata, path: string[]): void {
  for (let i = path.length; i > 0; i--) {
    const parent = readPath(meta, path.slice(0, i - 1));
    if (!parent || typeof parent !== "object") return;
    const obj = parent as Record<string, unknown>;
    const k = path[i - 1]!;
    const child = obj[k];
    if (
      i < path.length &&
      (!child || typeof child !== "object" || Object.keys(child).length)
    ) return;
    delete obj[k];
  }
}

// Every metadata path a facet writes, beside its CSS props.
function facetPaths(entry: StyleEntry, f: Facet): string[][] {
  return f.rows.flatMap((r) => {
    const p = rowPath(entry, r);
    return p ? [p, ...(r.also ?? []).map((k) => [...p.slice(0, -1), k])] : [];
  });
}

// What an unset path switch shows: a book title above the first chapter and a
// drop cap's verse number are opt-in; one page and the chapter number are on.
const OFF_UNSET = new Set(["book-title", "per-part", "dropcap"]);

// What an unset stepper shows when nothing it inherits from sets the prop.
const UNSET: Record<string, string> = {
  "font-size": "12pt",
  "line-height": "1.5",
  "letter-spacing": "0em",
  width: "100%",
  opacity: "100%",
  orphans: "2",
  widows: "2",
  "column-count": "1",
  "column-gap": "1em",
};
const INHERITED = new Set(["font-size", "line-height", "letter-spacing"]);

function facetSection(
  ctx: PanelContext,
  v: View,
  entry: StyleEntry,
  label: string,
): { el: HTMLElement; reset(): Section[] } {
  const { meta } = ctx;
  const base = new Set<FacetId>([
    ...entry.own ?? FEATURED[entry.kind],
    ...entry.extras ?? [],
  ]);
  // Added from the list but not yet written: shown until removed or redrawn.
  let added: FacetId[] = [];
  let draft = false;
  let syncs: Array<() => void> = [];
  const holder = el("div", "rows");
  const props = () => getProps(meta, entry);
  // Paragraphs: Space and Both bring back the last space set, Indent and
  // Both the last indent.
  const p0 = props();
  let indent = isZero(p0["text-indent"]) ? undefined : p0["text-indent"];
  let space = isZero(p0["margin-top"]) ? "0.5lh" : p0["margin-top"]!;
  const secOf = (f: Facet): Section => f.section ?? entry.section;
  const save = (s: Section, alone = false) => {
    v.changed(s, alone);
    syncs.forEach((f) => f());
  };
  const shown = (): FacetId[] => {
    const ids = sectionFacets(entry, props(), meta);
    return [...ids, ...added.filter((id) => !ids.includes(id))];
  };

  const get = (r: FacetRow): Stored => {
    if (r.prop) return props()[r.prop];
    return readPath(meta, rowPath(entry, r)!) as Stored;
  };
  const write = (f: Facet, r: FacetRow, key?: string) => (x: Stored) => {
    if (r.prop) put(meta, entry, key ?? r.prop, x as string | undefined);
    else {
      const p = rowPath(entry, r)!;
      writePath(meta, key ? [...p.slice(0, -1), key] : p, x);
    }
    save(secOf(f));
  };
  const isSet = (r: FacetRow) => () => {
    const c = r.control;
    const now = props();
    if (c.type === "custom" && c.name === "separate") {
      return "text-indent" in now || "margin-top" in now;
    }
    if (r.prop) return [r.prop, ...r.also ?? []].some((p) => p in now);
    const p = rowPath(entry, r);
    if (!p) return false;
    return [p.at(-1)!, ...r.also ?? []].some((k) =>
      readPath(meta, [...p.slice(0, -1), k]) !== undefined
    );
  };

  function remove(f: Facet): void {
    const now = props();
    const keys = ownedProps(entry, f.id, now).filter((p) => p in now);
    clear(meta, entry, keys);
    const paths = facetPaths(entry, f).filter((p) =>
      readPath(meta, p) !== undefined
    );
    for (const p of paths) unsetPath(meta, p);
    added = added.filter((id) => id !== f.id);
    if (keys.length || paths.length) save(secOf(f), true);
    draw();
  }

  function placeholder(prop: string, unit: string | undefined) {
    const inh = INHERITED.has(prop)
      ? inheritedValue(meta, entry, prop)
      : undefined;
    return inh ?? UNSET[prop] ?? (unit ? `0${unit}` : undefined);
  }

  function stepOpts(
    f: Facet,
    r: FacetRow,
    s: Stepper,
    name: string,
  ): StepperOpts {
    const key = r.prop!;
    return {
      value: props()[key],
      placeholder: placeholder(key, s.unit),
      label: `${label} ${name.toLowerCase()}`,
      unit: s.unit,
      step: s.step ? () => s.step! : undefined,
      allowNegative: s.allowNegative,
      onChange: write(f, r, key),
    };
  }

  function fontPick(f: Facet, r: FacetRow): Node {
    if (entry.key === "body") {
      const ff = props()["font-family"];
      const change = el("button", "where", "Change in Fonts");
      change.onclick = () => ctx.go({ tab: "fonts", focus: ff ?? "body" });
      return el(
        "span",
        "ctl",
        el("span", "", ff ? meta.fonts?.[ff] ?? ff : "serif"),
        change,
      );
    }
    const fonts = meta.fonts ?? {};
    const ff = props()["font-family"];
    const opts = [
      { label: `Inherited · ${inheritedFont(meta, entry)}`, value: "" },
      ...Object.entries(fonts).map(([a, n]) => ({
        label: `${cap(a)} · ${n}`,
        value: a,
      })),
    ];
    if (ff && !(ff in fonts)) opts.push({ label: ff, value: ff });
    const set = write(f, r);
    return el(
      "span",
      "ctl",
      select(opts, ff ?? "", (x) => set(x || undefined), `${label} font`),
      addNew(ctx, "font"),
    );
  }

  function custom(f: Facet, r: FacetRow, name: string): HTMLElement | null {
    if (name === "style") {
      const now = props();
      return row(
        r.label,
        el(
          "span",
          "ctl",
          // Underline is a facet of its own, in Add.
          ...emphasisToggles(emphasisOf(now), (p, x) => {
            put(meta, entry, p, x);
            save(entry.section);
          }).slice(0, 2),
          caseSeg(caseOf(now), (c) => {
            for (const [k, x] of Object.entries(caseProps(c))) {
              put(meta, entry, k, x);
            }
            save(entry.section);
            draw(); // Letter spacing shows only on capitals and small caps
          }, `${label} case`),
        ),
      );
    }
    if (name === "label") {
      const path = rowPath(entry, r)!;
      const at = (k: string) => [...path.slice(0, -1), k];
      const input = (k: string, aria: string) => {
        const i = el("input", "txt");
        i.type = "text";
        i.value = String(readPath(meta, at(k)) ?? "");
        i.setAttribute("aria-label", aria);
        i.oninput = () => {
          writePath(meta, at(k), i.value);
          save(secOf(f));
        };
        return i;
      };
      const numerals = FACETS.numerals.rows[0]!.control;
      const sample = () => {
        const style = readPath(meta, at("style")) ?? "arabic";
        return numerals.type === "seg"
          ? numerals.options.find((o) => o.value === style)?.label ?? "1"
          : "1";
      };
      const num = el("span", "from", sample());
      syncs.push(() => num.textContent = sample());
      return row(
        r.label,
        el(
          "span",
          "ctl",
          input(path.at(-1)!, "Label before the number"),
          num,
          input(r.also![0]!, "Text after the number"),
        ),
      );
    }
    if (name === "language") return row(r.label, languageControl(ctx, v));
    if (name === "emph") {
      const now = props();
      return row(
        r.label,
        seg(
          [
            { label: "Italic", value: "italic" },
            { label: "Bold", value: "bold" },
            { label: "Small caps", value: "smallcaps" },
          ],
          now["font-variant-caps"]?.includes("small-caps")
            ? "smallcaps"
            : ["bold", "700"].includes(now["font-weight"] ?? "")
            ? "bold"
            : "italic",
          (s) => {
            put(
              meta,
              entry,
              "font-style",
              s === "italic" ? "italic" : "normal",
            );
            put(meta, entry, "font-weight", s === "bold" ? "bold" : undefined);
            put(
              meta,
              entry,
              "font-variant-caps",
              s === "smallcaps" ? "all-small-caps" : undefined,
            );
            save(entry.section);
          },
          "Emphasis style",
        ),
      );
    }
    if (name === "separate") {
      const g = seg(
        SEPS,
        sepOf(),
        (x) => {
          put(meta, entry, "text-indent", x === "space" ? "0" : indent);
          put(meta, entry, "margin-top", x === "indent" ? undefined : space);
          save(entry.section);
          draw();
        },
        "Separate paragraphs by",
      );
      // A stepper edit can turn one of the two off: the segment follows.
      syncs.push(() => {
        const now = sepOf();
        g.querySelectorAll("[role=radio]").forEach((b, i) =>
          b.setAttribute("aria-checked", String(SEPS[i]?.value === now))
        );
      });
      return row(r.label, g);
    }
    return null;
  }

  // An indent is on unless text-indent is 0 (unset inherits base.css's
  // 1.5em); space is on when margin-top (in lines) isn't 0.
  function sepOf(): Sep | undefined {
    const p = props();
    const i = p["text-indent"] === undefined || !isZero(p["text-indent"]);
    const s = !isZero(p["margin-top"]);
    return i && s ? "both" : i ? "indent" : s ? "space" : undefined;
  }

  function control(f: Facet, r: FacetRow): HTMLElement | null {
    const c = r.control;
    const name = `${label} ${r.label.toLowerCase()}`;
    switch (c.type) {
      case "custom":
        return custom(f, r, c.name);
      case "font":
        return row(r.label, fontPick(f, r));
      case "stepper": {
        const o = stepOpts(f, r, c, r.label);
        if (f.id === "findent") {
          o.placeholder = "1.5em";
          o.onChange = (x) => {
            indent = x;
            return write(f, r)(x);
          };
        }
        if (f.id === "between") {
          o.value = isZero(o.value) ? undefined : o.value;
          o.placeholder = space;
          o.onChange = (x) => {
            if (x && !isZero(x)) space = x;
            return write(f, r)(x);
          };
        }
        const sep = base.has("separate") ? sepOf() : undefined;
        return row(r.label, stepper(o), {
          hidden: (f.id === "findent" && sep === "space") ||
            (f.id === "between" && sep === "indent"),
        });
      }
      case "color":
        return row(
          r.label,
          colorPick(
            ctx,
            props().color,
            inheritedValue(meta, entry, "color"),
            write(f, r),
            name,
          ),
        );
      case "text": {
        const i = el("input", "txt");
        i.type = "text";
        i.value = String(get(r) ?? "");
        i.setAttribute("aria-label", name);
        const set = write(f, r);
        i.oninput = () => set(i.value || undefined);
        return row(r.label, i);
      }
      case "switch": {
        const unset = r.path
          ? (OFF_UNSET.has(r.path.at(-1)!) ? c.off : c.on)
          : undefined;
        const set = write(f, r);
        return row(
          r.label,
          switchInput(
            name,
            (get(r) ?? unset) === c.on,
            // Back to an opt-in's default clears the key, and its dot.
            (on) =>
              set(
                !on && r.path && OFF_UNSET.has(r.path.at(-1)!)
                  ? undefined
                  : on
                  ? c.on
                  : c.off,
              ),
          ),
        );
      }
      case "seg": {
        // A path seg always holds a choice, the first by default; a CSS one
        // clicked off goes back to inherited, or stores nothing for `unset`.
        const cur = get(r) as string | undefined;
        const clears = !!r.prop && c.unset === undefined && !c.shows;
        const inh = clears ? inheritedValue(meta, entry, r.prop!) : undefined;
        const note = (x: string | undefined) =>
          !x && inh
            ? `Inherited · ${
              c.options.find((o) => o.value === inh)?.label.toLowerCase() ??
                inh
            }`
            : "";
        const set = write(f, r);
        const g = seg(
          c.options,
          segShown(c, entry.key, cur) ??
            (r.path ? c.options[0]!.value : undefined),
          (x) => {
            const from = out.querySelector(".lbl .from");
            if (from) from.textContent = note(x);
            set(x === c.unset ? undefined : x);
          },
          name,
          clears,
        );
        const out = row(r.label, g, { note: inh ? " " : undefined });
        const from = out.querySelector(".lbl .from");
        if (from) from.textContent = note(cur);
        return out;
      }
    }
  }

  function facetRows(id: FacetId): HTMLElement[] {
    const f = FACETS[id];
    const owned = ownedProps(entry, id, props());
    const out: HTMLElement[] = [];
    for (const r of f.rows) {
      if (r.prop && !owned.includes(r.prop)) continue;
      const built = control(f, r);
      if (!built) continue;
      v.mark(built, isSet(r));
      if (!base.has(id) && !out.length) removable(built, () => remove(f));
      out.push(built);
    }
    return out;
  }

  // "Any CSS property…": a name, then its value; written once both are in.
  function draftRow(): HTMLElement {
    const name = el("input", "txt code");
    name.type = "text";
    name.placeholder = "property";
    name.spellcheck = false;
    name.setAttribute("aria-label", "CSS property");
    const value = el("input", "txt code");
    value.type = "text";
    value.placeholder = "value";
    value.spellcheck = false;
    value.setAttribute("aria-label", "CSS value");
    const commit = () => {
      const p = name.value.trim().toLowerCase();
      const x = value.value.trim();
      if (!/^-?[a-z][a-z0-9-]*$/.test(p) || !x) return;
      draft = false;
      put(meta, entry, p, x);
      save(entry.section);
      draw();
    };
    name.onchange = commit;
    value.onchange = commit;
    const r = el(
      "div",
      "row draft",
      el("span", "lbl", name),
      el("div", "ctl", value),
    );
    removable(r, () => {
      draft = false;
      draw();
    });
    r.querySelector(".rm")!.setAttribute("aria-label", "Remove new property");
    return r;
  }

  function draw(): void {
    syncs = [];
    const ids = shown();
    const now = props();
    const rows: Node[] = ids.flatMap(facetRows);
    if (base.has("separate")) {
      rows.push(el(
        "p",
        "hint",
        "The first paragraph after a title, drop cap or break always starts flush.",
      ));
    }
    for (const p of unclaimed(entry, ids, now)) {
      rows.push(v.mark(
        codeRow(p, now[p]!, (x) => {
          put(meta, entry, p, x);
          save(entry.section, x === undefined);
          if (x === undefined) draw();
        }),
        () => p in props(),
      ));
    }
    if (draft) rows.push(draftRow());
    rows.push(addRow(
      addable(entry, ids).map((g) => ({
        group: g.group,
        items: g.facets.map((f) => ({ id: f.id, label: f.label })),
      })),
      (id) => {
        if (id === "css") draft = true;
        else added.push(id as FacetId);
        draw();
        if (id === "css") {
          holder.querySelector<HTMLInputElement>(".draft input")?.focus();
        }
      },
    ));
    holder.replaceChildren(...rows);
  }

  draw();
  return {
    el: section(label, focusOf(entry.key), [holder], applies(ctx, entry.key)),
    reset(): Section[] {
      const out: Section[] = [];
      // Body text's font belongs to the Fonts view; this one only links there.
      const keys = Object.keys(props()).filter((k) =>
        !(entry.key === "body" && k === "font-family")
      );
      if (keys.length) {
        clear(meta, entry, keys);
        out.push(entry.section);
      }
      for (const id of shown()) {
        const f = FACETS[id];
        for (const p of facetPaths(entry, f)) {
          if (readPath(meta, p) === undefined) continue;
          unsetPath(meta, p);
          out.push(secOf(f));
        }
      }
      return out;
    },
  };
}

// ---- Body text ----

// The book's language (spec §4.2) picks the hyphenation rules and the EPUB's
// dc:language. Any BCP 47 tag works; Other… takes one the list lacks.
const LANGUAGES = [
  { label: "English", value: "en" },
  { label: "Spanish", value: "es" },
  { label: "Portuguese", value: "pt" },
  { label: "French", value: "fr" },
  { label: "German", value: "de" },
  { label: "Italian", value: "it" },
  { label: "Dutch", value: "nl" },
];

function languageControl(ctx: PanelContext, v: View): HTMLElement {
  const { meta } = ctx;
  const cur = meta.language ?? meta.ebook?.language ?? "en";
  const listed = LANGUAGES.some((l) => l.value === cur);
  const code = el("input", "");
  code.type = "text";
  code.value = listed ? "" : cur;
  code.placeholder = "e.g. ca";
  code.setAttribute("aria-label", "Language code");
  code.hidden = listed;
  const set = (tag: string) => {
    meta.language = tag;
    v.changed("language");
  };
  code.onchange = () => {
    const t = code.value.trim();
    if (/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(t)) set(t);
    else code.value = meta.language ?? "";
  };
  const pick = select(
    [...LANGUAGES, { label: "Other…", value: "" }],
    listed ? cur : "",
    (x) => {
      code.hidden = x !== "";
      if (x) set(x);
      else code.focus();
    },
    "Language",
  );
  return el("span", "ctl", pick, code);
}

type Sep = "indent" | "space" | "both";
const SEPS: Array<{ label: string; value: Sep }> = [
  { label: "Indent", value: "indent" },
  { label: "Space", value: "space" },
  { label: "Both", value: "both" },
];
const isZero = (x: string | undefined) => !x || parseFloat(x) === 0;
