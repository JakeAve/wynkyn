// web/src/panel-parts.ts — the style panel's Book parts tab (spec R1, R2, R4):
// a detail view per part, its style entries an outline with one open, whose
// rows are drawn from the facet table (facets.ts). Page furniture parts are
// built in panel-furniture.ts.
import type { Metadata, NumberingStyle } from "../../metadata/types.ts";
import { formatNumber } from "../../renderer/render.ts";
import {
  addable,
  claimedProps,
  coveredBy,
  type Facet,
  type FacetId,
  facetPaths,
  type FacetRow,
  FACETS,
  FEATURED,
  ownedProps,
  rowPath,
  sectionFacets,
  segShown,
  setProp,
  type Stepper,
  type Stored,
  unclaimed,
} from "./facets.ts";
import { ornamentsBlock } from "./panel-ornaments.ts";
import {
  caseOf,
  caseProps,
  type Emph,
  emphasisOf,
  emphOf,
  emphProps,
} from "./config-data.ts";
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
  entryAt,
  firstOpen,
  focusOf,
  followed,
  getProps,
  inheritedFont,
  inheritedValue,
  ornamentType,
  type PanelContext,
  parentOf,
  setCount,
  type StyleEntry,
} from "./style-catalog.ts";
import { readPath, resetEntry, unsetPath } from "./style-reset.ts";
import { summary } from "./style-summary.ts";

type Section = keyof Metadata;

export function buildPartsTab(
  ctx: PanelContext,
  part?: string,
  focus?: string,
): Node[] {
  const p = part ? bookParts(ctx.meta).find((x) => x.id === part) : undefined;
  if (!p) return pickTip();
  if (p.id === "folios" || p.id === "heads") return buildFurniture(ctx, p.id);
  return detail(ctx, p, focus);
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
  if (value) setProp(ensureProps(meta, entry), prop, value);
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

function detail(ctx: PanelContext, part: BookPart, focus?: string): Node[] {
  const { meta, rows } = ctx;
  const catalog = new Map(catalogFor(meta).map((e) => [e.key, e]));
  const entries = part.keys.flatMap((k) => catalog.get(k) ?? []);
  const count = el("span", "from");
  const clicked = focus && entryAt(part, focus);
  if (clicked) rows.open = clicked;
  else if (
    rows.part !== part.id || (rows.open && !part.keys.includes(rows.open))
  ) rows.open = firstOpen(meta, part, catalog);
  rows.part = part.id;
  const outlined = entries.length > 1;
  const list: Row[] = [];
  const repaint = () => {
    count.textContent = `${
      plural(setCount(meta, part), "setting")
    } in this book`;
    list.forEach((r) => r.paint());
  };
  const v = makeView(ctx, repaint);
  if (outlined) list.push(...outline(ctx, v, part, entries, catalog));
  repaint();
  const sections = outlined ? list.map((r) => r.el) : entries.map((e) => {
    const label = labelOf(e, part);
    return section(
      label,
      focusOf(e.key),
      [facetRows(ctx, v, e, label)],
      applies(ctx, e.key),
    );
  });
  const pointer = titlePointer(ctx, part, outlined);
  const ornaments = ornamentType(part.id)
    ? ornamentsBlock(ctx, v, ornamentType(part.id)!)
    : null;
  return [
    ...(pointer ? [pointer] : []),
    ...sections,
    ...(ornaments ? [ornaments.el] : []),
    footer(count, () => {
      const saves = [
        ...entries.flatMap((e) => resetEntry(meta, e)),
        ...ornaments?.reset() ?? [],
      ];
      for (const e of entries) rows.added.delete(e.key);
      if (saves.length) ctx.queueSave(saves, true);
      ctx.go({ tab: "parts", part: part.id });
    }),
  ];
}

// ---- the outline ----

interface Row {
  el: HTMLElement;
  paint(): void; // its closed words, which another entry's edit can change
}

function outline(
  ctx: PanelContext,
  v: View,
  part: BookPart,
  entries: StyleEntry[],
  catalog: Map<string, StyleEntry>,
): Row[] {
  const { meta, rows } = ctx;
  const depth = (e: StyleEntry): number => {
    const p = parentOf(e, part, catalog);
    return p ? depth(p) + 1 : 0;
  };
  let close = () => {}; // the open row, if any

  const list = entries.map((entry): Row => {
    const { key } = entry;
    const label = labelOf(entry, part);
    const words = el("span", "words");
    const fold = el(
      "button",
      "fold",
      icon("chevR"),
      el("span", "name", label),
      words,
    );
    const head = el("div", "enth", el("h3", "", fold));
    const row = el("section", "sec entry", head);
    row.dataset.focus = focusOf(key);
    row.style.setProperty("--depth", String(depth(entry)));

    const paint = () => {
      const open = rows.open === key;
      fold.setAttribute("aria-expanded", String(open));
      if (open) return words.replaceChildren();
      const from = followed(meta, entry, part, catalog);
      words.textContent = summary(meta, entry) ||
        (from ? `Follows ${labelOf(from, part)}` : "Nothing set");
    };
    const open = () => {
      const onPages = applies(ctx, key);
      const body = facetRows(ctx, v, entry, label, () => fold.focus());
      head.append(onPages);
      row.append(body);
      close = () => {
        ctx.preview.highlight(key, false); // no mouseleave once it is gone
        onPages.remove();
        body.remove();
        close = () => {};
      };
    };
    // Focus moves on the click, not the press: a field commits as it loses
    // focus, which can redraw the rows above and slide this one out from under
    // the pointer.
    fold.onmousedown = (e) => e.preventDefault();
    fold.onclick = () => {
      const pane = fold.closest(".pbody")!;
      const top = fold.getBoundingClientRect().top;
      fold.focus({ preventScroll: true });
      const opening = rows.open !== key;
      close();
      rows.open = opening ? key : null;
      if (opening) open();
      list.forEach((r) => r.paint());
      pane.scrollTop += fold.getBoundingClientRect().top - top;
      ctx.rowToggled();
    };
    if (rows.open === key) open();
    return { el: row, paint };
  });
  return list;
}

// Contents and the appendix take the book's Section titles; a link says so
// until the book gives one its own title (§4.5).
function titlePointer(
  ctx: PanelContext,
  part: BookPart,
  outlined: boolean,
): Node | null {
  const type = { contents: "toc", appendix: "appendix" }[part.id];
  if (!type || part.keys.includes(`${type}.title`)) return null;
  const go = el("button", "where", "Change");
  go.onclick = () => ctx.go({ tab: "parts", part: "titles" });
  if (outlined) {
    const fold = el(
      "div",
      "fold",
      el("span", "name", "Title"),
      el("span", "words", "Section titles"),
    );
    return el("div", "sec entry", el("div", "enth", fold, go));
  }
  return row("Title", el("span", "ctl", el("span", "", "Section titles"), go));
}

// ---- facets ----

function writePath(meta: Metadata, path: string[], value: Stored): void {
  if (value === undefined) return unsetPath(meta, path);
  let node = meta as unknown as Record<string, unknown>;
  for (const p of path.slice(0, -1)) {
    node = (node[p] ??= {}) as Record<string, unknown>;
  }
  node[path.at(-1)!] = value;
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
  "text-indent": "1.5em",
};
const INHERITED = new Set(["font-size", "line-height", "letter-spacing"]);

// An entry's settings. `onReset`, in the outline: they end in a Reset of their
// own, and this runs after it, since the button goes.
function facetRows(
  ctx: PanelContext,
  v: View,
  entry: StyleEntry,
  label: string,
  onReset?: () => void,
): HTMLElement {
  const { meta } = ctx;
  const base = new Set<FacetId>([
    ...entry.own ?? FEATURED[entry.kind],
    ...entry.extras ?? [],
  ]);
  const added = () => ctx.rows.added.get(entry.key) ?? [];
  let draft = false;
  let syncs: Array<() => void> = [];
  let codeRows = "";
  const holder = el("div", "rows");
  const props = () => getProps(meta, entry);
  const claimed = (id: FacetId) => claimedProps(entry, id, props());
  // The shorthand that decides `prop` once nothing sets it.
  const underlying = (prop: string) => {
    const { [prop]: _, ...rest } = props();
    return coveredBy(rest, prop);
  };
  // Paragraphs: Space and Both bring back the last space set, Indent and
  // Both the last indent.
  let indent: string | undefined;
  let space = "0.5lh";
  const remember = () => {
    const now = props();
    const { "text-indent": ti, "margin-top": mt } = now;
    if (!isZero(ti) || !("text-indent" in now)) indent = ti;
    // One a later shorthand overrides never printed.
    if (!isZero(mt) && !coveredBy(now, "margin-top")) space = mt!;
  };
  remember();
  const secOf = (f: Facet): Section => f.section ?? entry.section;
  const save = (s: Section, alone = false) => {
    v.changed(s, alone);
    remember();
    if (codeProps().join() !== codeRows) draw();
    else syncs.forEach((f) => f());
  };
  const shown = (): FacetId[] => {
    const ids = sectionFacets(entry, props(), meta);
    return [...ids, ...added().filter((id) => !ids.includes(id))];
  };
  const codeProps = () => unclaimed(entry, shown(), props());

  const get = (f: Facet, r: FacetRow): Stored => {
    if (r.prop) return claimed(f.id)[r.prop];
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
  const isSet = (f: Facet, r: FacetRow) => () => {
    const c = r.control;
    if (c.type === "custom" && c.name === "separate") {
      return "text-indent" in claimed("findent") ||
        "margin-top" in claimed("between");
    }
    if (r.prop) {
      const now = claimed(f.id);
      return [r.prop, ...r.also ?? []].some((p) => p in now);
    }
    const p = rowPath(entry, r);
    if (!p) return false;
    return [p.at(-1)!, ...r.also ?? []].some((k) =>
      readPath(meta, [...p.slice(0, -1), k]) !== undefined
    );
  };

  // Names the shorthand that decides one of the row's properties.
  function noteShorthand(built: HTMLElement, keys: string[]): void {
    const from = el("span", "from");
    const paint = () => {
      const now = props();
      const by = keys.filter((p) => coveredBy(now, p));
      const p = by.find((p) => p in now) ?? by[0];
      if (!p) return from.remove();
      from.textContent = `${p in now ? "Overridden" : "Set"} by ${
        coveredBy(now, p)
      }`;
      built.querySelector(".lbl")!.append(from);
    };
    paint();
    syncs.push(paint);
  }

  // A seg that another control's edit can change follows the stored value.
  function follow(
    g: HTMLElement,
    options: Array<{ value: string }>,
    lit: () => string | undefined,
  ): void {
    syncs.push(() => {
      const now = lit();
      g.querySelectorAll("[role=radio]").forEach((b, i) =>
        b.setAttribute("aria-checked", String(options[i]!.value === now))
      );
    });
  }

  // The numeral that prints; none does without a style.
  const stylePath = () => rowPath(entry, FACETS.numerals.rows[0]!)!;
  function numeral(): NumberingStyle | undefined {
    const s = readPath(meta, stylePath()) as NumberingStyle | undefined;
    return s && s !== "none" ? s : undefined;
  }

  function remove(f: Facet): void {
    const keys = Object.keys(claimed(f.id));
    clear(meta, entry, keys);
    const paths = facetPaths(entry, f).filter((p) =>
      readPath(meta, p) !== undefined
    );
    for (const p of paths) unsetPath(meta, p);
    ctx.rows.added.set(entry.key, added().filter((id) => id !== f.id));
    if (keys.length || paths.length) save(secOf(f), true);
    draw();
  }

  function placeholder(prop: string, unit: string | undefined) {
    if (underlying(prop)) return undefined;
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
    const value = claimed(f.id)[key];
    return {
      // A bare 0 would make the field a plain count, and its next press a
      // length with no unit.
      value: s.unit && value && Number(value) === 0 ? `0${s.unit}` : value,
      placeholder: placeholder(key, s.unit),
      label: `${label} ${name.toLowerCase()}`,
      unit: s.unit,
      step: s.step ? () => s.step! : undefined,
      allowNegative: s.allowNegative,
      onChange: write(f, r, key),
    };
  }

  function fontPick(f: Facet, r: FacetRow): Node {
    const ff = claimed(f.id)["font-family"];
    const by = underlying("font-family");
    if (entry.key === "body") {
      const change = el("button", "where", "Change in Fonts");
      change.onclick = () => ctx.go({ tab: "fonts", focus: ff ?? "body" });
      return el(
        "span",
        "ctl",
        el("span", "", ff ? meta.fonts?.[ff] ?? ff : by ? "" : "serif"),
        change,
      );
    }
    const fonts = meta.fonts ?? {};
    const opts = [
      {
        label: by
          ? `Set by ${by}`
          : `Inherited · ${inheritedFont(meta, entry)}`,
        value: "",
      },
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
      const now = claimed(f.id);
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
            const to = caseProps(c);
            // Cleared, a shorthand's small caps would print under Aa or AA.
            if (c && underlying("font-variant-caps")) {
              to["font-variant-caps"] ??= "normal";
            }
            for (const [k, x] of Object.entries(to)) {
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
      const sample = () => {
        const n = numeral();
        return n ? formatNumber(1, n) : "";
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
      const lit = () => {
        const now = props();
        const e = emphOf(now);
        const upright = "font-style" in now
          ? !("font-style" in claimed(f.id))
          : coveredBy(now, "font-style");
        return e === "italic" && upright ? undefined : e;
      };
      const g = seg(EMPHS, lit(), (e) => {
        for (const [k, x] of Object.entries(emphProps(e!))) {
          put(meta, entry, k, x);
        }
        save(entry.section);
      }, "Emphasis style");
      follow(g, EMPHS, lit);
      return row(r.label, g);
    }
    if (name === "separate") {
      const g = seg(
        SEPS,
        sepOf(),
        (x) => {
          put(meta, entry, "text-indent", x === "space" ? "0" : indent);
          put(
            meta,
            entry,
            "margin-top",
            x !== "indent" ? space : underlying("margin-top") ? "0" : undefined,
          );
          save(entry.section);
          draw();
        },
        "Separate paragraphs by",
      );
      // A stepper edit can turn one of the two off: the segment follows.
      follow(g, SEPS, sepOf);
      return row(r.label, g);
    }
    return null;
  }

  // An indent is on unless text-indent is 0 (unset inherits base.css's
  // 1.5em); space is on when margin-top (in lines) isn't 0. Neither shows when
  // a code row or a shorthand decides one of them.
  function sepOf(): Sep | undefined {
    const now = props();
    const p = { ...claimed("findent"), ...claimed("between") };
    if (
      coveredBy(now, "margin-top") ||
      ["text-indent", "margin-top"].some((k) => k in now && !(k in p))
    ) return undefined;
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
        const sep = base.has("separate") ? sepOf() : undefined;
        return row(r.label, stepper(stepOpts(f, r, c, r.label)), {
          hidden: (f.id === "findent" && sep === "space") ||
            (f.id === "between" && sep === "indent"),
        });
      }
      case "color":
        return row(
          r.label,
          colorPick(
            ctx,
            claimed(f.id).color,
            inheritedValue(meta, entry, "color"),
            write(f, r),
            name,
          ),
        );
      case "text": {
        const i = el("input", "txt");
        i.type = "text";
        i.value = String(get(f, r) ?? "");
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
        const isOn = () =>
          (get(f, r) ?? unset) === c.on &&
          (f.id !== "numerals" || !!numeral());
        const input = switchInput(name, isOn(), (on) => {
          if (on && f.id === "numerals" && !numeral()) {
            writePath(meta, stylePath(), "arabic");
          }
          // Back to an opt-in's default clears the key, and its dot.
          const optIn = r.path && OFF_UNSET.has(r.path.at(-1)!);
          set(on ? c.on : optIn ? undefined : c.off);
        });
        syncs.push(() => input.checked = isOn());
        return row(r.label, input);
      }
      case "seg": {
        // A CSS seg clicked off goes back to inherited, or stores nothing for
        // `unset`.
        const cur = get(f, r) as string | undefined;
        // A path has no code row, so a choice not offered joins the options.
        const options =
          !r.path || !cur || c.options.some((o) => o.value === cur)
            ? c.options
            : [...c.options, {
              label: f.id === "numerals"
                ? formatNumber(1, cur as NumberingStyle)
                : cap(cur),
              value: cur,
            }];
        const by = r.prop && underlying(r.prop);
        const lit = () => {
          const now = get(f, r) as string | undefined;
          return !now && by ? undefined : segShown(c, entry.key, now);
        };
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
          options,
          lit(),
          (x) => {
            const from = out.querySelector(".lbl .from");
            if (from) from.textContent = note(x);
            set(x === c.unset && !by ? undefined : x);
          },
          name,
          clears,
        );
        follow(g, options, lit);
        const out = row(r.label, g, { note: inh ? " " : undefined });
        const from = out.querySelector(".lbl .from");
        if (from) from.textContent = note(cur);
        return out;
      }
    }
  }

  function rowsOf(id: FacetId): HTMLElement[] {
    const f = FACETS[id];
    const owned = ownedProps(entry, id, props());
    const out: HTMLElement[] = [];
    for (const r of f.rows) {
      if (r.prop && !r.also && !owned.includes(r.prop)) continue;
      const built = control(f, r);
      if (!built) continue;
      v.mark(built, isSet(f, r));
      // Style's case first: its shorthand is the one to name.
      if (r.prop) noteShorthand(built, [r.prop, ...r.also ?? []].toReversed());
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
    const rows: Node[] = ids.flatMap(rowsOf);
    if (base.has("separate")) {
      rows.push(el(
        "p",
        "hint",
        "The first paragraph after a title, drop cap or break always starts flush.",
      ));
    }
    const code = codeProps();
    codeRows = code.join();
    for (const p of code) {
      const built = codeRow(p, now[p]!, (x) => {
        put(meta, entry, p, x);
        save(entry.section, x === undefined);
      });
      noteShorthand(built, [p]);
      rows.push(v.mark(built, () => p in props()));
    }
    if (draft) rows.push(draftRow());
    rows.push(addRow(
      addable(entry, ids, now).map((g) => ({
        group: g.group,
        items: g.facets.map((f) => ({ id: f.id, label: f.label })),
      })),
      (id) => {
        if (id === "css") draft = true;
        else ctx.rows.added.set(entry.key, [...added(), id as FacetId]);
        draw();
        if (id === "css") {
          holder.querySelector<HTMLInputElement>(".draft input")?.focus();
        }
      },
    ));
    if (onReset) rows.push(resetRow(onReset));
    holder.replaceChildren(...rows);
  }

  // app.css shows it only while it carries mark()'s `set`.
  function resetRow(done: () => void): HTMLElement {
    const reset = el("button", "ghost reset", icon("reset"), "Reset");
    reset.setAttribute("aria-label", `Reset ${label}`);
    reset.onclick = () => {
      ctx.rows.added.delete(entry.key);
      draft = false;
      const sections = resetEntry(meta, entry);
      if (sections.length) v.changed(sections, true);
      remember();
      draw();
      done();
    };
    return v.mark(
      reset,
      () =>
        added().length > 0 ||
        resetEntry(structuredClone(meta), entry).length > 0,
    );
  }

  draw();
  return holder;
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

const EMPHS: Array<{ label: string; value: Emph }> = [
  { label: "Italic", value: "italic" },
  { label: "Bold", value: "bold" },
  { label: "Small caps", value: "smallcaps" },
];

type Sep = "indent" | "space" | "both";
const SEPS: Array<{ label: string; value: Sep }> = [
  { label: "Indent", value: "indent" },
  { label: "Space", value: "space" },
  { label: "Both", value: "both" },
];
const isZero = (x: string | undefined) => !x || parseFloat(x) === 0;
