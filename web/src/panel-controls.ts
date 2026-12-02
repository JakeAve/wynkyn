// web/src/panel-controls.ts — DOM controls for the style panel (rows, steppers,
// segments, toggles, swatches, selects, sections). Styled by the
// `#config-overlay` rules in index.html. DOM assembly only; length maths lives
// in config-data.ts.
import type { CssProps, Metadata } from "../../metadata/types.ts";
import {
  bumpLength,
  type Case,
  convertLength,
  formatCssLines,
  LENGTH_UNITS,
  parseCssLines,
  parseLength,
} from "./config-data.ts";
import type { PanelContext } from "./style-catalog.ts";

const ICONS = {
  minus: '<path d="M4 8h8"/>',
  plus: '<path d="M4 8h8M8 4v8"/>',
  chevR: '<path d="M6.5 4 10.5 8l-4 4"/>',
  chevD: '<path d="M4 6.5 8 10.5l4-4"/>',
  alignL: '<path d="M3 4h10M3 7h6M3 10h10M3 13h6"/>',
  alignC: '<path d="M3 4h10M5 7h6M3 10h10M5 13h6"/>',
  alignR: '<path d="M3 4h10M7 7h6M3 10h10M7 13h6"/>',
  alignJ: '<path d="M3 4h10M3 7h10M3 10h10M3 13h10"/>',
  reset: '<path d="M3.5 7.5a4.5 4.5 0 1 1 1.3 3.2"/><path d="M3.5 3.5v4h4"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.5v3.5M8 5.2v.1"/>',
  x: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  up: '<path d="M8 13V3.5M4.5 7 8 3.5 11.5 7"/>',
  down: '<path d="M8 3v9.5M4.5 9 8 12.5 11.5 9"/>',
};

export function icon(name: keyof typeof ICONS): SVGSVGElement {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("class", "i");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = ICONS[name]; // constant strings above, never user input
  return s;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | undefined> = {},
  ...kids: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue;
    if (k === "class") e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}

// A view's "set" dots follow the values live: every write re-checks every mark.
export interface View {
  mark(r: HTMLElement, isSet: () => boolean): HTMLElement;
  changed(section: keyof Metadata, alone?: boolean): void;
}

// A row that was redrawn away (no longer in the document) drops out on the
// next write, so redraws don't pile up marks.
export function makeView(ctx: PanelContext, after = () => {}): View {
  let marks: Array<[HTMLElement, () => boolean]> = [];
  const paint = ([r, f]: [HTMLElement, () => boolean]) =>
    r.classList.toggle("set", f());
  return {
    mark(r, isSet) {
      marks.push([r, isSet]);
      paint([r, isSet]);
      return r;
    },
    changed(section, alone) {
      ctx.queueSave(section, alone);
      marks = marks.filter(([r]) => r.isConnected);
      marks.forEach(paint);
      after();
    },
  };
}

// Length field: takes and emits CSS lengths ("9pt"). The unit is shown beside
// the number and kept; empty means unset. `placeholder` is the inherited value.
// onChange returning false rejects the value: the field shows the old one.
// A bare non-zero number gets the field's unit — the value's or placeholder's,
// else `unit`, else "pt" — so a field whose value or placeholder is a bare
// number is a plain count and stays one. A negative is clamped to 0 unless
// `allowNegative`. `step` (counts) is read at each press, and a press lands on
// the next multiple of it.
export interface StepperOpts {
  value: string | undefined;
  placeholder?: string;
  label: string;
  unit?: string;
  step?: () => number;
  allowNegative?: boolean;
  onChange(v: string | undefined): void | false;
}

export function stepper(o: StepperOpts): HTMLElement {
  let value = o.value;
  let unit = parseLength(value ?? o.placeholder ?? "")?.unit ?? o.unit ?? "pt";
  const num = (v: string | undefined) => {
    const p = v === undefined ? null : parseLength(v);
    return p ? String(p.n) : "";
  };
  const input = h("input", {
    type: "text",
    inputmode: "decimal",
    "aria-label": o.label,
    autocomplete: "off",
  });
  // Plain counts keep a static label; lengths get a unit picker.
  const u = unit === "" ? h("span", { class: "u" }) : h("select", {
    class: "u",
    "aria-label": `${o.label} unit`,
    title: "Change unit",
  });
  const show = () => {
    input.value = num(value);
    input.placeholder = num(
      o.placeholder && convertLength(o.placeholder, unit),
    );
    if (!(u instanceof HTMLSelectElement)) return void (u.textContent = unit);
    u.replaceChildren(
      ...[...new Set([unit, ...LENGTH_UNITS])].map((x) =>
        new Option(x, x, false, x === unit)
      ),
    );
  };
  // Converts the value (or just the shown placeholder, when unset).
  u.onchange = () => {
    const to = (u as HTMLSelectElement).value;
    if (value === undefined) {
      unit = to;
      return show();
    }
    commit(convertLength(value, to));
  };
  const commit = (raw: string | undefined) => {
    const p0 = raw === undefined ? null : parseLength(raw);
    const n = p0 && !o.allowNegative ? Math.max(0, p0.n) : p0?.n;
    const v = p0 ? `${n}${p0.unit || (n === 0 ? "" : unit)}` : raw;
    if (o.onChange(v) === false) return show();
    value = v;
    const p = v === undefined ? null : parseLength(v);
    if (p) unit = p.unit;
    show();
  };
  const bump = (dir: 1 | -1) => {
    const step = o.step?.();
    if (!step) {
      return commit(
        bumpLength(
          value ?? "",
          dir,
          o.placeholder ? convertLength(o.placeholder, unit) : `0${unit}`,
        ),
      );
    }
    const n = parseLength(value ?? o.placeholder ?? "")?.n ?? 0;
    const k = dir > 0 ? Math.floor(n / step) + 1 : Math.ceil(n / step) - 1;
    commit(String(Math.round(k * step * 1000) / 1000)); // 24 × 0.05 is 1.2, not 1.2000000000000002
  };
  input.onchange = () => {
    const t = input.value.trim();
    if (!t) return commit(undefined);
    const p = parseLength(t);
    if (!p) return show(); // not a length: put the old value back
    commit(`${p.n}${p.unit || unit}`);
  };
  input.onkeydown = (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    bump(e.key === "ArrowUp" ? 1 : -1);
  };
  const btn = (name: "minus" | "plus", verb: string, dir: 1 | -1) => {
    const b = h("button", {
      type: "button",
      "aria-label": `${verb} ${o.label}`,
      tabindex: "-1",
    }, icon(name));
    b.onclick = () => bump(dir);
    return b;
  };
  show();
  return h(
    "span",
    { class: "st" },
    btn("minus", "Decrease", -1),
    input,
    u,
    btn("plus", "Increase", 1),
  );
}

// Segmented radio group. allowNone: clicking the checked option clears it
// (back to inherited).
export function seg<T extends string>(
  options: Array<{ value: T; label?: string; icon?: string; aria?: string }>,
  value: T | undefined,
  onChange: (v: T | undefined) => void,
  label: string,
  allowNone = false,
): HTMLElement {
  const g = h("span", {
    class: "seg",
    role: "radiogroup",
    "aria-label": label,
  });
  const btns = options.map((o) => {
    const b = h("button", {
      type: "button",
      role: "radio",
      "aria-checked": String(o.value === value),
      "aria-label": o.aria,
      title: o.aria,
    });
    if (o.icon) b.append(icon(o.icon as keyof typeof ICONS));
    else b.append(o.label ?? o.value);
    b.onclick = () => {
      const clear = allowNone && b.getAttribute("aria-checked") === "true";
      btns.forEach((x) =>
        x.setAttribute("aria-checked", String(!clear && x === b))
      );
      onChange(clear ? undefined : o.value);
    };
    return b;
  });
  g.append(...btns);
  return g;
}

export function toggle(
  label: string,
  on: boolean,
  onChange: (on: boolean) => void,
): HTMLElement {
  const b = h("button", {
    type: "button",
    class: "tog",
    "aria-pressed": String(on),
  }, label);
  b.onclick = () => {
    const v = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", String(v));
    onChange(v);
  };
  return b;
}

// A switch: a checkbox drawn as a pill track and knob (app.css `.sw`). Its row
// label names it, so the input itself carries only the aria-label.
export function switchInput(
  label: string,
  on: boolean,
  onChange: (on: boolean) => void,
): HTMLInputElement {
  const input = h("input", {
    type: "checkbox",
    role: "switch",
    class: "sw",
    "aria-label": label,
  });
  input.checked = on;
  input.onchange = () => onChange(input.checked);
  return input;
}

// Color swatches, then a custom color: a picker beside its code (any CSS
// color can be typed). An option whose value is "" means unset; its chip
// shows the default `--stock` (app.css). The chosen chip takes the red wash,
// or the picker does when the value is none of the options.
export function swatches(
  options: Array<{ value: string; label: string }>,
  value: string | undefined,
  onChange: (v: string | undefined) => void,
  label: string,
): HTMLElement {
  const picker = h("input", {
    type: "color",
    "aria-label": `Custom ${label.toLowerCase()}`,
    title: "Custom color",
  });
  const code = h("input", {
    type: "text",
    class: "txt",
    "aria-label": `${label} color code`,
    spellcheck: "false",
    autocomplete: "off",
  });
  const btns = options.map((o) => {
    const chip = h("i");
    chip.style.background = o.value;
    const b = h("button", {
      type: "button",
      class: "color",
      "aria-label": o.label,
      title: o.label,
    }, chip);
    b.onclick = () => set(o.value || undefined);
    return [b, o.value] as const;
  });
  const paint = (v: string | undefined) => {
    let own = v !== undefined;
    for (const [b, ov] of btns) {
      const on = ov.toLowerCase() === (v ?? "").toLowerCase();
      if (on) own = false;
      b.setAttribute("aria-pressed", String(on));
    }
    picker.classList.toggle("on", own);
    code.value = v ?? "";
    // The picker only takes #rrggbb; unset is the white it means.
    picker.value = /^#[0-9a-f]{6}$/i.test(v ?? "") ? v! : "#ffffff";
  };
  const set = (v: string | undefined) => {
    value = v;
    paint(v);
    onChange(v);
  };
  picker.onchange = () => set(picker.value); // on release: one save, not one per drag tick
  code.onchange = () => {
    const t = code.value.trim();
    if (t && !CSS.supports("color", t)) return paint(value); // not a color
    set(t || undefined);
  };
  paint(value);
  return h(
    "span",
    { class: "colors", role: "group", "aria-label": label },
    ...btns.map(([b]) => b),
    picker,
    code,
  );
}

export function select(
  options: Array<{ label: string; value: string }>,
  value: string,
  onChange: (v: string) => void,
  label: string,
): HTMLSelectElement {
  const s = h("select", { class: "sel", "aria-label": label });
  for (const o of options) {
    s.append(new Option(o.label, o.value, false, o.value === value));
  }
  s.onchange = () => onChange(s.value);
  return s;
}

// `set` puts the "set here" dot on the label; `note` is the muted "from" text
// under it.
export function row(
  label: string,
  control: Node,
  opts: { set?: boolean; note?: string; hidden?: boolean } = {},
): HTMLElement {
  const lbl = h("span", { class: "lbl" }, label);
  if (opts.note) lbl.append(h("span", { class: "from" }, opts.note));
  const r = h(
    "div",
    { class: opts.set ? "row set" : "row" },
    lbl,
    h("div", { class: "ctl" }, control),
  );
  r.hidden = !!opts.hidden;
  return r;
}

// "Add new font" / "Add new color" beside a picker of the book's own: opens
// the Book view where it is added, so styles stay on the book's fonts and
// colors (More CSS takes anything).
export function addNew(ctx: PanelContext, what: "font" | "color"): HTMLElement {
  const b = h("button", { type: "button", class: "where" }, `Add new ${what}`);
  b.onclick = () =>
    ctx.go(
      what === "font"
        ? { tab: "fonts", focus: "more-fonts" }
        : { tab: "colors", focus: "more-colors" },
    );
  return b;
}

export type Emphasis = "font-style" | "font-weight" | "text-decoration";

// The Italic, Bold and Underline toggles: one key each, set when pressed and
// cleared when released, so any mix of the three can be on.
export function emphasisToggles(
  on: { italic: boolean; bold: boolean; underline: boolean },
  set: (prop: Emphasis, v: string | undefined) => void,
): HTMLElement[] {
  return [
    toggle(
      "Italic",
      on.italic,
      (o) => set("font-style", o ? "italic" : undefined),
    ),
    toggle("Bold", on.bold, (o) => set("font-weight", o ? "bold" : undefined)),
    toggle(
      "Underline",
      on.underline,
      (o) => set("text-decoration", o ? "underline" : undefined),
    ),
  ];
}

// The case buttons: Aa, AA, Aᴀ, Small caps (`caseOf`/`caseProps`). Clicking
// the lit one unsets it.
export function caseSeg(
  value: Case | undefined,
  onChange: (c: Case | undefined) => void,
  label: string,
): HTMLElement {
  return seg(
    [
      { label: "Aa", value: "none", aria: "Normal case" },
      { label: "AA", value: "upper", aria: "Capitals" },
      { label: "Aᴀ", value: "csc", aria: "Caps and small caps" },
      { label: "Small caps", value: "small" },
    ],
    value,
    onChange,
    label,
    true,
  );
}

// A pick from the book's colors (§4.15), as Font picks from its fonts: a chip
// of the color the text sets in now, a select ("Inherited · …" first, then
// the book's colors, plus a color already set that isn't one), then "Add new
// color". `inherits` is the value used while unset (an alias or CSS).
export function colorPick(
  ctx: PanelContext,
  value: string | undefined,
  inherits: string | undefined,
  onChange: (v: string | undefined) => void,
  label: string,
): HTMLElement {
  const colors = ctx.meta.colors ?? {};
  const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
  const resolve = (c: string | undefined) => c ? (colors[c] ?? c) : "#000000";
  const name = (c: string | undefined) =>
    !c ? "black" : Object.hasOwn(colors, c) ? cap(c) : c;
  const chip = h("i", { class: "ink-chip" });
  chip.style.background = resolve(value ?? inherits);
  const opts = [
    { label: `Inherited · ${name(inherits)}`, value: "" },
    ...Object.keys(colors).map((c) => ({ label: cap(c), value: c })),
  ];
  if (value && !Object.hasOwn(colors, value)) {
    opts.push({ label: value, value });
  }
  return h(
    "span",
    { class: "ctl" },
    chip,
    select(opts, value ?? "", (c) => {
      chip.style.background = resolve(c || inherits);
      onChange(c || undefined);
    }, label),
    addNew(ctx, "color"),
  );
}

// "On N pages" for a style key: hover outlines every match, a click steps
// through them. None while the key is on no page. A view with only one of
// these shows it in its heading (config-panel.ts).
export function applies(
  ctx: PanelContext,
  key: string,
): HTMLElement | undefined {
  const n = ctx.preview.pagesFor(key);
  if (n <= 0) return undefined;
  const b = h(
    "button",
    { type: "button", class: "applies", title: "Hover to outline every match" },
    `On ${n} page${n === 1 ? "" : "s"}`,
  );
  const hl = (on: boolean) => () => ctx.preview.highlight(key, on);
  b.onmouseenter = hl(true);
  b.onmouseleave = hl(false);
  b.onfocus = hl(true);
  b.onblur = hl(false);
  b.onclick = () => ctx.preview.reveal(key);
  return b;
}

export function section(
  title: string,
  focus: string,
  children: Node[],
  aside?: Node,
): HTMLElement {
  const head = h("div", { class: "sech" }, h("h3", {}, title));
  if (aside) head.append(aside);
  return h("section", { class: "sec", "data-focus": focus }, head, ...children);
}

export function tip(text: Node | string): HTMLElement {
  return h("p", { class: "tip" }, h("span", { class: "manicule" }, "☞"), text);
}

// Collapsed CSS escape hatch. Properties in `controlled` have a control of
// their own, so they are refused here and the hint points at that control.
export function moreCss(
  label: string,
  props: CssProps,
  onChange: (props: CssProps) => void,
  controlled: string[],
): HTMLDetailsElement {
  const mine = (p: CssProps) =>
    Object.fromEntries(
      Object.entries(p).filter(([k]) => !controlled.includes(k)),
    );
  const title = (n: number) => `${label} (${n})`;
  const kept = mine(props);
  const text = h("span", {}, title(Object.keys(kept).length));
  const hint = h("p", { class: "hint" });
  hint.hidden = true;
  const ta = h("textarea", {
    "aria-label": label,
    spellcheck: "false",
    placeholder: "margin-left: 10mm",
  });
  ta.value = formatCssLines(kept);
  ta.oninput = () => {
    const parsed = parseCssLines(ta.value);
    const next = mine(parsed);
    const refused = Object.keys(parsed).filter((k) => controlled.includes(k));
    hint.hidden = !refused.length;
    hint.textContent = `Use the control above for ${refused.join(", ")}.`;
    text.textContent = title(Object.keys(next).length);
    onChange(next);
  };
  const d = h(
    "details",
    { class: "more" },
    h("summary", {}, icon("chevR"), text),
    ta,
    hint,
  );
  return d;
}

// Two compact steppers in one control cell, an arrow standing for each one's
// label (Space above/below), so the pair fits the column beside a ×.
export function pairStepper(a: StepperOpts, b: StepperOpts): HTMLElement {
  const one = (o: StepperOpts, arrow: "up" | "down") =>
    h("span", { class: "half", title: o.label }, icon(arrow), stepper(o));
  return h("span", { class: "pair" }, one(a, "up"), one(b, "down"));
}

// The × at a row's end: removes the setting the row shows.
export function removable(r: HTMLElement, onRemove: () => void): HTMLElement {
  const name = r.querySelector(".lbl")?.firstChild?.textContent ?? "";
  const b = h("button", {
    type: "button",
    class: "rm",
    "aria-label": `Remove ${name}`,
    title: "Remove",
  }, icon("x"));
  b.onclick = onRemove;
  r.classList.add("removable");
  r.append(b);
  return r;
}

// A property no control claims, shown as code so it stays readable and
// removable. Commits on change, so one edit is one undo step.
export function codeRow(
  prop: string,
  value: string,
  onChange: (v: string | undefined) => void,
): HTMLElement {
  const input = h("input", {
    type: "text",
    class: "txt code",
    "aria-label": prop,
    spellcheck: "false",
    autocomplete: "off",
  });
  input.value = value;
  input.onchange = () => onChange(input.value.trim() || undefined);
  const r = row(prop, input);
  r.querySelector(".lbl")!.classList.add("prop");
  r.title = prop; // a long name is cut short in the label column
  return removable(r, () => onChange(undefined));
}

// "Add a setting", the last row of a section: a grouped list of what else
// fits, with a search, and "Any CSS property…" last under any query so the
// list is never empty. Focus stays in the search; arrows move the pick.
export function addRow(
  groups: Array<{ group: string; items: Array<{ id: string; label: string }> }>,
  onPick: (id: string) => void,
): HTMLElement {
  const btn = h(
    "button",
    {
      type: "button",
      class: "add",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
    },
    icon("plus"),
    "Add a setting",
  );
  const r = h("div", { class: "row addrow" }, btn);
  let pop: HTMLElement | null = null;

  function close(): void {
    pop?.remove();
    pop = null;
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", outside);
  }
  function outside(e: MouseEvent): void {
    if (!r.contains(e.target as Node)) close();
  }
  // Closed first: the caller redraws the section, this row with it.
  function pick(id: string): void {
    close();
    onPick(id);
  }

  function open(): void {
    const input = h("input", {
      type: "search",
      class: "find",
      placeholder: "Find a setting",
      "aria-label": "Find a setting",
      spellcheck: "false",
      autocomplete: "off",
    });
    const list = h("ul", { role: "listbox", "aria-label": "Add a setting" });
    const option = (id: string, label: string) => {
      const li = h("li", { role: "option" }, label);
      li.onmousedown = (e) => e.preventDefault(); // keep the search focused
      li.onclick = () => pick(id);
      return li;
    };
    const heads = groups.map((g) => ({
      head: h("li", { class: "grp", "aria-hidden": "true" }, g.group),
      rows: g.items.map((it) => option(it.id, it.label)),
    }));
    const css = option("css", "Any CSS property…");
    list.append(...heads.flatMap((g) => [g.head, ...g.rows]), css);
    let shown: HTMLElement[] = [];
    let on = 0;
    const mark = () => {
      shown.forEach((li, i) =>
        li.setAttribute("aria-selected", String(i === on))
      );
      shown[on]?.scrollIntoView({ block: "nearest" });
    };
    const filter = () => {
      const q = input.value.trim().toLowerCase();
      shown = [];
      for (const g of heads) {
        for (const li of g.rows) {
          li.hidden = !li.textContent!.toLowerCase().includes(q);
          if (!li.hidden) shown.push(li);
        }
        g.head.hidden = g.rows.every((li) => li.hidden);
      }
      shown.push(css);
      on = 0;
      mark();
    };
    input.oninput = filter;
    input.onkeydown = (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        on = (on + (e.key === "ArrowDown" ? 1 : -1) + shown.length) %
          shown.length;
        mark();
      } else if (e.key === "Enter") shown[on]?.click();
      else if (e.key === "Escape") {
        e.stopPropagation(); // the app's Escape would act on the panel too
        close();
        btn.focus();
      } else return;
      e.preventDefault();
    };
    pop = h("div", { class: "addpop" }, input, list);
    r.append(pop);
    btn.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", outside);
    filter();
    pop.scrollIntoView({ block: "nearest" });
    input.focus({ preventScroll: true });
  }

  btn.onclick = () => pop ? close() : open();
  return r;
}
