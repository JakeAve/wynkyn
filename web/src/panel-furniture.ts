// web/src/panel-furniture.ts — the Page furniture parts of the Book parts tab
// (UX round 1): page numbers and running heads. Each has where it sits, its
// gap from the text block (§4.7, §4.8), type, CSS, and switches for the pages
// that show it (`numbering.pages.show`, `running.show`).
import type {
  CssProps,
  FolioPosition,
  HeadGroup,
  HeadShow,
  NumberingStyle,
  Running,
  RunningEntry,
} from "../../metadata/types.ts";
import {
  DEFAULT_FOLIO_GAP,
  DEFAULT_HEAD_GAP,
  MARGIN_AREAS,
} from "../../metadata/css-generator.ts";
import {
  caseOf,
  caseProps,
  emphasisOf,
  formatCssLines,
  HEAD_AREAS,
  headPosition,
  makeRunningEntry,
  parseCssLines,
  RUNNING_CONTENT_CHOICES,
  runningSummary,
  setHeadPosition,
  setRunningShared,
  type SharedProp,
  splitRunningEntry,
} from "./config-data.ts";
import {
  field,
  fontControl,
  selectInput,
  textInputRaw,
} from "./config-panel.ts";
import {
  addNew,
  applies,
  caseSeg,
  colorPick,
  emphasisToggles,
  h,
  icon,
  makeView,
  moreCss,
  row,
  section,
  seg,
  select,
  stepper,
  switchInput,
  type View,
} from "./panel-controls.ts";
import {
  folioClash,
  getProps,
  inheritedFont,
  inheritedValue,
  type PanelContext,
} from "./style-catalog.ts";
import type { TreeNode } from "./tree-data.ts";
import { type TokenDef, tokenField, variantFields } from "./token-field.ts";
import { chapterNumber } from "../../renderer/render.ts";
import { serializeTemplate } from "../../metadata/template.ts";

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...kids: Array<Node | string>
): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = className;
  e.append(...kids);
  return e;
};

export function buildFurniture(
  panel: PanelContext,
  part: "folios" | "heads",
): Node[] {
  // Every save in the part, advanced running heads included, repaints the dots.
  const v = makeView(panel);
  const ctx: PanelContext = { ...panel, queueSave: v.changed };
  return part === "folios" ? pageNumbers(ctx, v) : runningHeads(ctx, v);
}

// Font alias segments (Body / Display / …), then "Add new font"; clicking the
// lit one unsets it.
function fontSeg(
  ctx: PanelContext,
  value: string | undefined,
  onChange: (v: string | undefined) => void,
  label: string,
): HTMLElement {
  const fonts = seg(
    Object.keys(ctx.meta.fonts ?? {}).map((a) => ({
      value: a,
      label: a[0]!.toUpperCase() + a.slice(1),
    })),
    value,
    onChange,
    label,
    true,
  );
  return el("span", "ctl", fonts, addNew(ctx, "font"));
}

// ---- page numbers ----

const NUMERALS = [
  { label: "i, ii, iii", value: "roman-lower" },
  { label: "I, II, III", value: "roman-upper" },
  { label: "1, 2, 3", value: "arabic" },
  { label: "Hidden", value: "hidden" },
];

const ZONES = [
  ["front-matter", "Front matter"],
  ["body", "Body"],
  ["back-matter", "Back matter"],
] as const;

// [position, slot class, name], in the order the slots sit on each page.
const POSITIONS: Array<[FolioPosition, string, string]> = [
  ["top-outside", "to", "Top outside"],
  ["top-center", "tc", "Top center"],
  ["bottom-outside", "bo", "Bottom outside"],
  ["bottom-center", "bc", "Bottom center"],
];

// A two-page spread, four slots a page; both pages light the chosen position.
// The slot the other furniture (page number or head) sits in is marked taken;
// `clash` says what to do when the two share a box on body pages.
function positionPicker(o: {
  at: () => FolioPosition | undefined;
  set: (pos: FolioPosition) => void;
  taken: () => FolioPosition | undefined;
  takenBy: string;
  clash: () => string | undefined;
  unset?: () => [name: string, note: string]; // what to say when `at` is undefined
  clear?: () => void; // clicking the lit slot unsets, when given
}): { nodes: HTMLElement[]; paint: () => void } {
  const name = el("b", "");
  const note = el("span", "");
  const clash = el("p", "hint");
  const slots: Array<[FolioPosition, HTMLButtonElement]> = [];
  const paint = () => {
    const at = o.at();
    const taken = o.taken();
    for (const [pos, b] of slots) {
      b.setAttribute("aria-pressed", String(pos === at));
      b.classList.toggle("taken", pos === taken);
      const label = POSITIONS.find(([p]) => p === pos)![2];
      b.title = pos === taken ? `${label} (${o.takenBy} here)` : label;
    }
    name.textContent = at
      ? POSITIONS.find(([p]) => p === at)![2]
      : o.unset?.()[0] ?? "";
    note.textContent = at ? "Mirrored on facing pages." : o.unset?.()[1] ?? "";
    const text = o.clash();
    clash.hidden = !text;
    clash.textContent = text ?? "";
  };
  const pageOf = (side: "v" | "r") =>
    el(
      "div",
      `pm ${side}`,
      ...POSITIONS.map(([pos, cls, label]) => {
        const b = el("button", `slot ${cls}`);
        b.type = "button";
        b.setAttribute(
          "aria-label",
          `${label}, ${side === "v" ? "left" : "right"} page`,
        );
        b.onclick = () => {
          if (o.clear && pos === o.at()) o.clear();
          else o.set(pos);
          paint();
        };
        slots.push([pos, b]);
        return b;
      }),
    );
  const picker = el(
    "div",
    "pospick",
    el("div", "spread-mini", pageOf("v"), pageOf("r")),
    el("div", "label", name, note),
  );
  paint();
  return { nodes: [picker, clash], paint };
}

function pageNumbers(ctx: PanelContext, view: View): HTMLElement[] {
  const numbering = ctx.meta.numbering ??= {};
  const live = () => numbering.pages; // the dots read the current value
  // Read-only snapshot — must not eagerly create numbering.pages[zone], or an
  // edit to one zone would persist a spurious empty sibling on save, since the
  // whole "numbering" section round-trips together.
  const pages = numbering.pages ?? {};
  const css: CssProps = pages.css ?? {};
  const tidy = () => {
    if (numbering.pages && !Object.keys(numbering.pages).length) {
      delete numbering.pages;
    }
  };
  const setCss = (prop: string, v: string | undefined) => {
    const p = numbering.pages ??= {};
    const c = p.css ??= {};
    if (v) c[prop] = v;
    else delete c[prop];
    if (!Object.keys(c).length) delete p.css; // leave no empty css behind
    tidy();
    ctx.queueSave("numbering");
  };
  // "More CSS" hands back every prop without a control; swap those in.
  const putOthers = (
    holder: { css?: CssProps },
    controlled: string[],
    next: CssProps,
  ) => {
    const c = holder.css ?? {};
    for (const k of Object.keys(c)) if (!controlled.includes(k)) delete c[k];
    Object.assign(c, next);
    if (Object.keys(c).length) holder.css = c;
    else delete holder.css;
    ctx.queueSave("numbering");
  };

  // The default, bottom center, is stored as no key.
  const position = positionPicker({
    at: () => live()?.position ?? "bottom-center",
    set: (pos) => {
      const p = numbering.pages ??= {};
      if (pos === "bottom-center") delete p.position;
      else p.position = pos;
      tidy();
      ctx.queueSave("numbering");
    },
    taken: () => headPosition(ctx.meta.running),
    takenBy: "running head",
    clash: () => {
      const area = folioClash(
        live()?.position ?? "bottom-center",
        ctx.meta.running,
      );
      return area &&
        `A running head is set at ${area} too, so body pages show the head there instead of the number. Move one of them.`;
    },
  });

  // Chapter and part openers (§4.7): the folio can be dropped (the switch) or
  // moved, Chicago's drop folio. Both default to "as every other page".
  const openers = () => live()?.openers;
  const editOpeners = (
    f: (o: NonNullable<NonNullable<typeof numbering.pages>["openers"]>) => void,
  ) => {
    const p = numbering.pages ??= {};
    const o = p.openers ??= {};
    f(o);
    if (!Object.keys(o).length) delete p.openers;
    tidy();
    ctx.queueSave("numbering");
  };
  // Same picker as the Position sections; no slot lit means the opener's
  // number sits where every other page's does, and clicking the lit slot
  // goes back to that.
  const openerPosition = positionPicker({
    at: () => openers()?.position,
    set: (pos) => editOpeners((o) => o.position = pos),
    clear: () => editOpeners((o) => delete o.position),
    taken: () => undefined,
    takenBy: "",
    clash: () => undefined,
    unset: () => ["Same as other pages", ""],
  });
  const FOLIO = [
    "font-size",
    "font-family",
    "font-style",
    "font-weight",
    "text-decoration",
    "text-transform",
    "font-variant-caps",
    "color",
  ];
  const zones = ZONES.map(([zone, label]) => {
    const cfg = pages[zone] ?? {};
    const current = cfg.show === false || cfg.style === "none"
      ? "hidden"
      : cfg.style ?? "arabic";
    const options = NUMERALS.some((o) => o.value === current)
      ? NUMERALS
      : [...NUMERALS, { label: current, value: current }]; // e.g. alpha-upper
    return view.mark(
      row(
        label,
        select(options, current, (v) => {
          const z = (numbering.pages ??= {})[zone] ??= {};
          if (v === "hidden") z.show = false;
          else {
            z.style = v as NumberingStyle;
            z.show = true;
          }
          ctx.queueSave("numbering");
        }, `${label} page numbers`),
      ),
      () => {
        const z = live()?.[zone];
        return z?.style !== undefined || z?.show !== undefined;
      },
    );
  });

  return [
    section("Position", "position", [
      ...position.nodes,
      view.mark(
        row(
          "Gap from text",
          stepper({
            value: pages.gap,
            placeholder: DEFAULT_FOLIO_GAP,
            label: "Gap between page number and text",
            onChange: (g) => {
              const p = numbering.pages ??= {};
              if (g) p.gap = g;
              else delete p.gap;
              tidy();
              ctx.queueSave("numbering");
            },
          }),
        ),
        () => !!live()?.gap,
      ),
    ], applies(ctx, "numbering.pages")),
    section("Numerals", "numerals", zones),
    section("Chapter and part openers", "openers", openerPosition.nodes),
    section(
      "Show on",
      "show",
      showOn(ctx, view, {
        get: () => live()?.show,
        set: (show) => {
          const p = numbering.pages ??= {};
          if (show) p.show = show;
          else delete p.show;
          tidy();
        },
        key: "numbering",
        what: "Page number",
        dflt: (g, n) => g === "chapters" || g === "parts" || !n.display,
      }),
    ),
    section("Type", "type", [
      view.mark(
        row(
          "Size",
          stepper({
            value: css["font-size"],
            // Unset, a page number takes the body's size (§4.7).
            placeholder: getProps(ctx.meta, { path: ["elements", "body"] })[
              "font-size"
            ],
            label: "Page number size",
            onChange: (v) => setCss("font-size", v),
          }),
        ),
        () => !!live()?.css?.["font-size"],
      ),
      view.mark(
        row(
          "Font",
          fontSeg(
            ctx,
            css["font-family"],
            (v) => setCss("font-family", v),
            "Page number font",
          ),
        ),
        () => !!live()?.css?.["font-family"],
      ),
      view.mark(
        row(
          "Color",
          colorPick(
            ctx,
            css.color,
            inheritedValue(ctx.meta, {
              key: "numbering.pages",
              path: ["numbering", "pages", "css"],
              section: "numbering",
            }, "color"),
            (v) => setCss("color", v),
            "Page number color",
          ),
        ),
        () => !!live()?.css?.color,
      ),
      view.mark(
        row(
          "Style",
          el(
            "span",
            "ctl",
            ...emphasisToggles(emphasisOf(css), setCss),
            caseSeg(caseOf(css), (c) => {
              for (const [k, x] of Object.entries(caseProps(c))) setCss(k, x);
            }, "Page number case"),
          ),
        ),
        () =>
          [
            "font-style",
            "font-weight",
            "text-decoration",
            "text-transform",
            "font-variant-caps",
          ].some((k) => live()?.css?.[k]),
      ),
      moreCss("More CSS for page numbers", css, (next) => {
        if (!Object.keys(next).length && !numbering.pages?.css) return;
        putOthers(numbering.pages ??= {}, FOLIO, next);
        tidy();
      }, FOLIO),
      ...ZONES.map(([zone, label]) =>
        moreCss(
          `More CSS for ${label.toLowerCase()} page numbers`,
          pages[zone]?.css ?? {},
          (next) => {
            const p = numbering.pages;
            if (!Object.keys(next).length && !p?.[zone]?.css) return;
            const z = (numbering.pages ??= {})[zone] ??= {};
            putOthers(z, [], next);
            const all = numbering.pages!;
            if (!Object.keys(z).length) delete all[zone];
            tidy();
          },
          [],
        )
      ),
    ]),
  ];
}

// ---- running heads ----

const HEADS = [
  { label: "Chapter title", value: "chapter-title" },
  { label: "Chapter range", value: "chapter-range" },
  { label: "Book title", value: "book-title" },
  { label: "Part title", value: "part-title" },
  { label: "Custom text…", value: "custom" },
  { label: "Nothing", value: "none" },
];

const CUSTOM_HEAD = "Chapter {number}";
// What a custom head starts as, from the content it replaces (§7.5).
function customSeed(content: string | undefined): string {
  const as: Record<string, string> = {
    "chapter-title": "{chapter}",
    "book-title": "{book}",
    "part-title": "{part}",
  };
  if (content && as[content]) return as[content];
  if (
    !content ||
    (RUNNING_CONTENT_CHOICES as readonly string[]).includes(content)
  ) return CUSTOM_HEAD;
  return serializeTemplate([{ kind: "text", text: content }]);
}

// A custom head's wording (§4.8, §7.5).
function customRow(
  ctx: PanelContext,
  e: RunningEntry,
  side: "odd" | "even",
  changed: () => void,
): HTMLElement {
  const parts = ctx.sections().filter((n) => n.kind === "part");
  const first = ctx.sections().flatMap((n) =>
    n.kind === "part" ? n.children : [n]
  ).find((c) => c.kind === "chapter");
  const tokens: TokenDef[] = [
    {
      id: "chapter",
      label: "Chapter title",
      example: first?.label ?? "Chapter title",
    },
    {
      id: "number",
      label: "Chapter number",
      example: chapterNumber(1, ctx.meta.numbering?.chapters),
    },
    {
      id: "part",
      label: "Part title",
      example: parts[0]?.label ?? "",
      unavailable: parts.length ? undefined : "This book has no parts",
    },
    {
      id: "part-number",
      label: "Part number",
      example: chapterNumber(1, ctx.meta.numbering?.parts),
      unavailable: parts.length ? undefined : "This book has no parts",
    },
    { id: "book", label: "Book title", example: bookTitle() },
    { id: "author", label: "Author", example: "Author" },
  ];
  return row(
    "Wording",
    tokenField({
      value: e.label ?? "",
      tokens,
      initial: CUSTOM_HEAD,
      label: `${side === "odd" ? "Right" : "Left"} page running head wording`,
      onChange(v) {
        e.label = v;
        changed();
      },
    }),
  );
}

const bookTitle = () =>
  JSON.parse(
    getComputedStyle(document.documentElement).getPropertyValue(
      "--book-title",
    ) || '""',
  ) || "Book title";

const CUSTOM = "__custom";
const CUSTOM_LABEL = "Chapter {range}";
const RANGE_LABELS = [
  { label: "None", value: "{range}" },
  { label: "Part title", value: "{part} {range}" },
  { label: "Book title", value: "{book} {range}" },
  { label: "Custom text…", value: CUSTOM },
];
const plural = (s: string) => s.replace(/\bChapter\b/, "Chapters");
// The several-chapters wording while its switch is off (§7.5): never written,
// but back when the switch is.
const manyKept = new Map<"odd" | "even", string>();

// A chapter-range head's Label row, its custom wording, and the hint (§7.5).
function rangeRows(
  ctx: PanelContext,
  e: RunningEntry,
  side: "odd" | "even",
  changed: () => void,
): HTMLElement {
  const wrap = el("div", "rows");
  const nodes = ctx.sections();
  const parts = nodes.filter((n) => n.kind === "part");
  const n = (i: number) => chapterNumber(i, ctx.meta.numbering?.chapters);
  const vocab = (one: boolean): TokenDef[] => [
    { id: "range", label: "Range", example: one ? n(1) : `${n(1)}–${n(2)}` },
    { id: "first", label: "First", example: n(1) },
    { id: "last", label: "Last", example: one ? n(1) : n(2) },
    {
      id: "part",
      label: "Part title",
      example: parts[0]?.label ?? "",
      unavailable: parts.length ? undefined : "This book has no parts",
    },
    { id: "book", label: "Book title", example: bookTitle() },
  ];
  const draw = () => {
    const cur = e["range-label"] ?? "{range}";
    const preset = RANGE_LABELS.some((o) => o.value === cur) ? cur : CUSTOM;
    const label = select(RANGE_LABELS, preset, (v) => {
      if (v === CUSTOM) {
        e["range-label"] = e["range-custom"] ?? CUSTOM_LABEL;
        delete e["range-custom"];
      } else {
        if (preset === CUSTOM) e["range-custom"] = cur;
        const many = e["range-label-many"];
        if (many !== undefined) manyKept.set(side, many);
        delete e["range-label-many"];
        if (v === "{range}") delete e["range-label"];
        else e["range-label"] = v;
      }
      changed();
      draw();
      wrap.querySelector("select")?.focus();
    }, `${side === "odd" ? "Right" : "Left"} page range label`);
    if (!parts.length) {
      const o = label.options[1]!;
      o.disabled = true;
      o.text = "Part title (this book has no parts)";
    }
    const openers = h(
      "button",
      { type: "button", class: "where" },
      "Chapter openers",
    );
    openers.onclick = () => {
      const sw = document.querySelector<HTMLElement>(
        '[aria-label="Running head: Chapter openers"]',
      );
      sw?.scrollIntoView({ block: "center" });
      sw?.focus();
    };
    const rows: HTMLElement[] = [row("Label", label)];
    if (preset === CUSTOM) {
      let on = e["range-label-many"] !== undefined;
      rows.push(variantFields({
        fields: [{
          title: "One chapter",
          field: {
            value: cur,
            tokens: vocab(on),
            initial: CUSTOM_LABEL,
            label: "Running head wording",
            onChange(v) {
              e["range-label"] = v;
              changed();
            },
          },
        }, {
          title: "Several chapters",
          field: {
            value: e["range-label-many"] ?? manyKept.get(side) ?? "",
            tokens: vocab(false),
            initial: plural(CUSTOM_LABEL),
            label: "Running head wording for several chapters",
            onChange(v) {
              manyKept.set(side, v);
              if (on) e["range-label-many"] = v;
              changed();
            },
          },
        }],
        switchLabel: "Different wording when a page holds several chapters",
        on,
        seed: plural,
        onToggle(next) {
          on = next;
          if (on) {
            e["range-label-many"] = manyKept.get(side) ??
              plural(e["range-label"] ?? CUSTOM_LABEL);
          } else delete e["range-label-many"];
          changed();
        },
      }));
    }
    rows.push(
      h(
        "p",
        { class: "hint" },
        `Prints “${n(1)}–${
          n(2)
        }” here. A page that holds one chapter prints just its number. Also shown on `,
        openers,
      ),
    );
    wrap.replaceChildren(...rows);
  };
  draw();
  return wrap;
}

function runningHeads(ctx: PanelContext, view: View): HTMLElement[] {
  const running = ctx.meta.running ??= {};
  const now = () => runningSummary(running);
  // Redrawn in place; `.rows` lets their rows take the section's spacing.
  const content = el("div", "rows");
  const type = el("div", "rows");
  const summary = document.createElement("span");
  const advanced = advancedHeads(ctx, running, () => {
    drawSimple();
    drawSummary();
    position.paint();
  });
  const details = el(
    "details",
    "more",
    el("summary", "", icon("chevR"), summary),
    el(
      "p",
      "hint",
      "Place heads in any of the 16 margin areas, add more than one per page, or give each its own CSS.",
    ),
    advanced.el,
  );
  // An edit in the advanced editor can change what the simple view shows.
  details.addEventListener("change", () => {
    drawSimple();
    drawSummary();
    position.paint();
  });

  const drawSummary = () => {
    const all = [...(running.odd ?? []), ...(running.even ?? [])];
    const areas = [...new Set(all.map((e) => e.area))].join(", ");
    summary.textContent = `More CSS and layout: ${all.length} head${
      all.length === 1 ? "" : "s"
    }${areas ? `, ${areas}` : ""}`;
  };

  // Simple edits rebuild the advanced rows so they never show stale values.
  const changed = () => {
    ctx.queueSave("running");
    advanced.render();
    drawSummary();
    position.paint();
  };

  const folioAt = () => ctx.meta.numbering?.pages?.position ?? "bottom-center";
  const position = positionPicker({
    at: () => headPosition(running),
    set: (pos) => {
      setHeadPosition(running, pos);
      changed();
    },
    taken: folioAt,
    takenBy: "page number",
    clash: () => {
      const area = folioClash(folioAt(), running);
      return area &&
        `The page number is set at ${area} too, so body pages show the head there instead of the number. Move one of them.`;
    },
    unset: () =>
      running.odd?.length || running.even?.length
        ? ["Custom", "Placed under More CSS and layout."]
        : ["No heads", "Choose what the heads say first."],
  });

  // A range needs chapters that share pages; one already chosen stays offered.
  const runOn = ctx.meta.elements?.chapter?.["break-before"] === "auto";
  const untitled = !ctx.sections().some((n) =>
    (n.kind === "part" ? n.children : [n]).some((c) =>
      c.kind === "chapter" && c.label !== c.anchorId
    )
  );
  const sideRow = (side: "odd" | "even", label: string, current: string) => {
    const heads = HEADS.filter((o) =>
      o.value !== "chapter-range" || runOn || current === "chapter-range"
    );
    const options = heads.some((o) => o.value === current)
      ? heads
      : [...heads, {
        label: current === "page-number" ? "Page number" : `“${current}”`,
        value: current,
      }];
    const below = el("div", "rows");
    const drawBelow = (v: string) => {
      const e = running[side]?.[0];
      below.replaceChildren(
        ...v === "chapter-range" && e
          ? [rangeRows(ctx, e, side, changed)]
          : v === "custom" && e
          ? [customRow(ctx, e, side, changed)]
          : v === "chapter-title" && untitled
          ? [h(
            "p",
            { class: "hint warn" },
            "This book’s chapters have no titles, so this head is empty.",
          )]
          : [],
      );
    };
    drawBelow(current);
    return el(
      "div",
      "rows",
      view.mark(
        row(
          label,
          select(options, current, (v) => {
            const entries = running[side] ??= [];
            const e = entries[0];
            if (e) {
              if (v === "custom") e.label = customSeed(e.content);
              else delete e.label;
              e.content = v;
            } else {
              // First head on this side: mirror the other side's styling and
              // position.
              const other = running[side === "odd" ? "even" : "odd"]?.[0];
              const at = HEAD_AREAS[headPosition(running) ?? "top-outside"];
              entries.push({
                ...other,
                content: v,
                area: side === "odd" ? at[0] : at[1],
                label: v === "custom"
                  ? other?.label ?? customSeed(other?.content)
                  : undefined,
              });
            }
            // A page of several chapters always holds a chapter start.
            if (v === "chapter-range") {
              running.show = { ...running.show, chapters: true };
            }
            changed();
            drawBelow(v);
          }, `${label.replace(" pages", " page")} running head`),
        ),
        () => !!running[side]?.length,
      ),
      below,
    );
  };

  // "mixed": the entries disagree; the note stays until the control is used.
  const mixed = (r: HTMLElement, isMixed: boolean) => {
    if (!isMixed) return r;
    const ctl = r.querySelector(".ctl")!;
    const note = el("span", "from", "Mixed");
    ctl.append(note);
    ctl.addEventListener("change", () => note.remove());
    ctl.addEventListener("click", (e) => {
      if ((e.target as Element).closest("button")) note.remove();
    });
    return r;
  };

  const drawSimple = () => {
    const s = runningSummary(running);
    const shared = (
      prop: SharedProp,
      v: string | undefined,
    ) => {
      setRunningShared(running, prop, v);
      changed();
    };
    content.replaceChildren(
      sideRow("even", "Left pages", s.left),
      sideRow("odd", "Right pages", s.right),
    );
    type.replaceChildren(
      mixed(
        view.mark(
          row(
            "Size",
            stepper({
              value: s.size === "mixed" ? undefined : s.size,
              placeholder: "8pt",
              label: "Running head size",
              onChange: (v) => shared("font-size", v),
            }),
          ),
          () => !!now().size && now().size !== "mixed",
        ),
        s.size === "mixed",
      ),
      mixed(
        view.mark(
          row(
            "Font",
            fontSeg(
              ctx,
              s.font === "mixed" ? undefined : s.font,
              (v) => shared("font-family", v),
              "Running head font",
            ),
          ),
          () => !!now().font && now().font !== "mixed",
        ),
        s.font === "mixed",
      ),
      mixed(
        view.mark(
          row(
            "Color",
            colorPick(
              ctx,
              s.color === "mixed" ? undefined : s.color,
              inheritedValue(ctx.meta, {
                key: "running",
                path: ["running"],
                section: "running",
              }, "color"),
              (v) => shared("color", v),
              "Running head color",
            ),
          ),
          () => !!now().color && now().color !== "mixed",
        ),
        s.color === "mixed",
      ),
      mixed(
        view.mark(
          row(
            "Style",
            el(
              "span",
              "ctl",
              ...emphasisToggles({
                italic: s.italic === true,
                bold: s.bold === true,
                underline: s.underline === true,
              }, shared),
              caseSeg(
                s.case === "mixed" ? undefined : s.case,
                (c) => {
                  const p = caseProps(c);
                  setRunningShared(
                    running,
                    "text-transform",
                    p["text-transform"],
                  );
                  shared("font-variant-caps", p["font-variant-caps"]);
                },
                "Running head case",
              ),
            ),
          ),
          () =>
            [now().italic, now().bold, now().underline].some((x) =>
              x === true
            ) || (!!now().case && now().case !== "mixed"),
        ),
        [s.italic, s.bold, s.underline, s.case].includes("mixed"),
      ),
    );
  };

  drawSimple();
  drawSummary();
  return [
    section("Position", "position", [
      ...position.nodes,
      view.mark(
        row(
          "Gap from text",
          stepper({
            value: running.gap,
            placeholder: DEFAULT_HEAD_GAP,
            label: "Gap between running head and text",
            onChange: (g) => {
              if (g) running.gap = g;
              else delete running.gap;
              ctx.queueSave("running");
            },
          }),
        ),
        () => !!running.gap,
      ),
    ]),
    section("Content", "content", [content]),
    section("Type", "type", [type, details]),
    section(
      "Also show on",
      "show",
      showOn(ctx, view, {
        get: () => running.show,
        set: (show) => {
          if (show) running.show = show;
          else delete running.show;
        },
        key: "running",
        what: "Running head",
        dflt: () => false,
      }),
    ),
  ];
}

// Body pages carry the head; these pages drop it unless switched on (§4.8):
// a group switch for each kind of page, and under it one per section, which
// a book sets the other way by listing it in `except`. A chapter's or part's
// switch is for the page it starts on, a matter section's for all its pages.
const GROUPS: Array<[HeadGroup, string]> = [
  ["chapters", "Chapter openers"],
  ["parts", "Part openers"],
  ["front", "Front matter"],
  ["back", "Back matter"],
];

// One switch list per furniture: `running.show` for heads, all off unset;
// `numbering.pages.show` for page numbers, unset Chicago's (§4.7). `dflt` is a
// section's state while its group's switch is unset.
function showOn(ctx: PanelContext, view: View, o: {
  get: () => HeadShow | undefined;
  set: (show: HeadShow | undefined) => void;
  key: "running" | "numbering";
  what: string;
  dflt: (g: HeadGroup, n: TreeNode) => boolean;
}): Node[] {
  const show = () => o.get() ?? {};
  const isOn = (g: HeadGroup, n: TreeNode) =>
    (show()[g] ?? o.dflt(g, n)) !== !!show().except?.[g]?.includes(n.anchorId);
  const save = (next: HeadShow) => {
    const except = Object.fromEntries(
      Object.entries(next.except ?? {}).filter(([, ids]) => ids?.length),
    );
    // A group switch that every section's default already says is no key.
    const out = Object.fromEntries(
      Object.entries({ ...next, except }).filter(([k, v]) =>
        k === "except"
          ? Object.keys(except).length
          : k === "blank"
          ? v === true
          : typeof v === "boolean" &&
            !(of[k as HeadGroup].length &&
              of[k as HeadGroup].every((n) => o.dflt(k as HeadGroup, n) === v))
      ),
    );
    o.set(Object.keys(out).length ? out as HeadShow : undefined);
    ctx.queueSave(o.key);
    paint();
  };
  const nodes = ctx.sections();
  const of: Record<HeadGroup, TreeNode[]> = {
    chapters: nodes.flatMap((n) => n.kind === "part" ? n.children : [n])
      .filter((n) => n.kind === "chapter"),
    parts: nodes.filter((n) => n.kind === "part"),
    front: nodes.filter((n) => n.group === "front"),
    back: nodes.filter((n) => n.group === "back"),
  };
  // The outline names an untitled chapter or part by its slug; a number reads
  // better, a chapter's counted within its part, which its row names too.
  const names = new Map<string, string>();
  const partOf = new Map<string, string>();
  const titled = (n: TreeNode) => n.label !== n.anchorId;
  of.parts.forEach((p, i) =>
    names.set(p.anchorId, titled(p) ? p.label : `Part ${i + 1}`)
  );
  let loose = 0;
  for (const n of nodes) {
    const part = n.kind === "part" ? names.get(n.anchorId)! : "";
    (n.kind === "part" ? n.children : n.kind === "chapter" ? [n] : [])
      .forEach((c, j) => {
        names.set(
          c.anchorId,
          titled(c) ? c.label : `Chapter ${part ? j + 1 : ++loose}`,
        );
        if (part) partOf.set(c.anchorId, part);
      });
  }
  const paints: Array<() => void> = [];
  const paint = () => paints.forEach((f) => f());

  const groups = GROUPS.filter(([g]) => of[g].length).map(([g, label]) => {
    const all = switchInput(`${o.what}: ${label}`, false, (on) => {
      const { except, ...rest } = show();
      save({ ...rest, [g]: on, except: { ...except, [g]: [] } });
    });
    const count = h("span", { class: "from" });
    const rows = of[g].map((n) => {
      const name = names.get(n.anchorId) ?? n.label;
      const part = partOf.get(n.anchorId);
      const sw = switchInput(`${o.what}: ${name}`, false, (on) => {
        const ids = (show().except?.[g] ?? []).filter((id) =>
          id !== n.anchorId
        );
        if (on !== (show()[g] ?? o.dflt(g, n))) ids.push(n.anchorId);
        save({ ...show(), except: { ...show().except, [g]: ids } });
      });
      const r = row(name, sw, { note: "–" });
      const page = r.querySelector(".from")!;
      paints.push(() => {
        sw.checked = isOn(g, n);
        const at = ctx.preview.pageOf(n.anchorId);
        page.textContent = (at < 0 ? "–" : `Page ${at + 1}`) +
          (part ? ` · ${part}` : "");
      });
      return r;
    });
    paints.push(() => {
      const on = of[g].filter((n) => isOn(g, n)).length;
      all.checked = on === of[g].length;
      all.indeterminate = on > 0 && on < of[g].length;
      count.textContent = `${on} of ${of[g].length}`;
    });
    return view.mark(
      h(
        "details",
        { class: "heads" },
        h(
          "summary",
          { class: "row" },
          h("span", { class: "lbl" }, icon("chevR"), label, count),
          h("div", { class: "ctl" }, all),
        ),
        ...rows,
      ),
      () => show()[g] !== undefined || !!show().except?.[g]?.length,
    );
  });
  const blank = view.mark(
    row(
      "Blank pages and plates",
      switchInput(
        `${o.what}: Blank pages and plates`,
        false,
        (on) => save({ ...show(), blank: on }),
      ),
    ),
    () => show().blank === true,
  );
  paints.push(() => {
    blank.querySelector("input")!.checked = show().blank === true;
  });
  paint();
  ctx.onPages(paint);
  return [...groups, blank];
}

const AREA_CHOICES = MARGIN_AREAS.map((a) => ({ label: a, value: a }));
const LITERAL = "__literal"; // select sentinel for "type your own text"

// The full running-head editor: any number of entries per side, all 16 margin
// areas, raw CSS. `onEdit` fires after an entry is added or removed.
function advancedHeads(
  ctx: PanelContext,
  running: Running,
  onEdit: () => void,
): { el: HTMLElement; render: () => void } {
  const { meta, queueSave } = ctx;
  const wrap = document.createElement("div");
  const renders: Array<() => void> = [];

  for (const side of ["odd", "even"] as const) {
    const head = document.createElement("div");
    head.className = "cfg-field";
    const title = document.createElement("span");
    title.className = "cfg-label";
    title.textContent = `${side} pages`;
    const add = document.createElement("button");
    add.textContent = "+ entry";
    head.append(title, add);
    const list = document.createElement("div");

    const render = (): void => {
      list.innerHTML = "";
      (running[side] ?? []).forEach((_, i) => list.appendChild(entryRow(i)));
    };

    const entryRow = (i: number): HTMLElement => {
      const entries = running[side]!;
      const form = splitRunningEntry(entries[i]!);
      const commit = () => {
        entries[i] = makeRunningEntry(form);
        queueSave("running");
      };
      const row = document.createElement("div");
      row.className = "cfg-entry";

      const isChoice = (RUNNING_CONTENT_CHOICES as readonly string[]).includes(
        form.content,
      );
      // Raw (non-trimming): a literal running-header string may legitimately
      // need a leading/trailing space to control spacing against an adjacent
      // margin-box element (same rationale as numbering prefix/suffix).
      const literal = textInputRaw(isChoice ? "" : form.content, (v) => {
        form.content = v;
        commit();
      });
      literal.placeholder = "literal text";
      literal.hidden = isChoice;
      const contentSel = selectInput(
        [
          ...RUNNING_CONTENT_CHOICES.map((c) => ({ label: c, value: c })),
          { label: "literal…", value: LITERAL },
        ],
        isChoice ? form.content : LITERAL,
        (v) => {
          literal.hidden = v !== LITERAL;
          form.content = v === LITERAL ? literal.value : v;
          commit();
        },
      );

      const areaSel = selectInput(AREA_CHOICES, form.area, (v) => {
        form.area = v;
        commit();
      });

      const css = document.createElement("textarea");
      css.rows = 2;
      css.value = form.extraCss;
      css.placeholder = "font-size: 8pt\nfont-style: italic";

      // Unset, the margin box takes the body's font (§4.8). Same picker as
      // the Styles panel, writing font-family into the same extra-css blob
      // the textarea shows.
      const setFont = (v: string) => {
        const extras = parseCssLines(form.extraCss);
        if (v) extras["font-family"] = v;
        else delete extras["font-family"];
        form.extraCss = formatCssLines(extras);
        css.value = form.extraCss;
        commit();
      };
      const font = fontControl(
        meta,
        parseCssLines(form.extraCss)["font-family"],
        setFont,
        inheritedFont(meta, {
          key: "running",
          path: ["running"],
          section: "running",
        }),
      );

      css.oninput = () => {
        form.extraCss = css.value;
        commit();
      };
      // On blur, rebuild the rows so the font picker reflects a font-family
      // typed straight into the textarea.
      css.onchange = () => render();

      const rm = document.createElement("button");
      rm.textContent = "✕ remove entry";
      rm.onclick = () => {
        entries.splice(i, 1);
        queueSave("running");
        render(); // indices shifted — rebuild the rows
        onEdit();
      };

      row.append(
        field("content", contentSel, literal),
        field("area", areaSel),
        field("font", font),
        field("extra css", css),
        rm,
      );
      return row;
    };

    add.onclick = () => {
      const entries = running[side] ??= [];
      // Sensible seed per §4.8's example: outer top corner of the spread.
      const seed: RunningEntry = {
        content: "book-title",
        area: side === "odd" ? "top-right" : "top-left",
      };
      entries.push(seed);
      queueSave("running");
      render();
      onEdit();
    };

    render();
    renders.push(render);
    wrap.append(head, list);
  }
  return { el: wrap, render: () => renders.forEach((r) => r()) };
}
