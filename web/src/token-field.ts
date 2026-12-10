import {
  addText,
  insertToken,
  movePart,
  parseTemplate,
  removePart,
  renderTemplate,
  serializeTemplate,
  setText,
  type TemplatePart,
} from "../../metadata/template.ts";
import { h, icon, row, switchInput } from "./panel-controls.ts";

export interface TokenDef {
  id: string;
  label: string;
  example: string;
  unavailable?: string;
}

export interface TokenFieldOpts {
  value: string;
  tokens: TokenDef[];
  initial: string;
  label: string;
  onChange(next: string): void;
  sample?(parts: TemplatePart[]): string;
}

let ids = 0;

export function tokenField(o: TokenFieldOpts): HTMLElement {
  let parts = parseTemplate(o.value);
  const defs = new Map(o.tokens.map((t) => [t.id, t]));
  const examples = Object.fromEntries(o.tokens.map((t) => [t.id, t.example]));
  const box = h("div", {
    class: "tokf-box",
    role: "group",
    "aria-label": o.label,
  });
  const sample = h("span", { class: "tokf-sample", "aria-live": "polite" });
  let focusables: HTMLElement[] = [];

  const showSample = () =>
    sample.textContent = o.sample?.(parts) ?? renderTemplate(parts, examples);
  const changed = () => {
    showSample();
    o.onChange(serializeTemplate(parts));
  };
  const edit = (next: TemplatePart[], focus?: number) => {
    parts = next;
    draw();
    changed();
    if (focus !== undefined) focusables[focus]?.focus();
  };
  const move = (e: KeyboardEvent, i: number) => {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) {
      return false;
    }
    e.preventDefault();
    const by = e.key === "ArrowLeft" ? -1 : 1;
    if (parts[i + by]) edit(movePart(parts, i, by), i + by);
    return true;
  };
  const remove = (i: number) => {
    const next = removePart(parts, i);
    edit(next, Math.min(i, next.length - 1));
    if (!next.length) insert.querySelector("button")?.focus();
  };

  const removeBtn = (label: string, i: number) => {
    const x = h(
      "button",
      { type: "button", class: "tokf-x", "aria-label": label },
      icon("x"),
    );
    x.onclick = () => remove(i);
    return x;
  };

  const draw = () => {
    const els: HTMLElement[] = [];
    focusables = parts.map((p, i) => {
      if (p.kind === "text") {
        const input = h("input", {
          type: "text",
          class: "tokf-text",
          "aria-label": "Text",
          autocomplete: "off",
          spellcheck: "false",
          size: String(Math.max(1, p.text.length)),
        });
        input.value = p.text;
        // An empty box prints nothing but can't be selected to delete, so it
        // gets a × of its own.
        const x = removeBtn("Remove empty text", i);
        x.hidden = !!p.text;
        // Rebuilding the box would move the caret, so typing leaves the DOM be.
        input.oninput = () => {
          parts = setText(parts, i, input.value);
          input.size = Math.max(1, input.value.length);
          x.hidden = !!input.value;
          changed();
        };
        input.onkeydown = (e) => {
          if (move(e, i)) return;
          if (e.key === "Backspace" && !input.value) {
            e.preventDefault();
            remove(i);
          }
        };
        els.push(h("span", { class: "tokf-txt" }, input, x));
        return input;
      }
      const def = defs.get(p.id);
      const name = def?.label ?? `{${p.id}}`;
      const chip = h("button", { type: "button", class: "tokf-name" }, name);
      chip.onkeydown = (e) => {
        if (move(e, i)) return;
        if (e.key === "Backspace" || e.key === "Delete") {
          e.preventDefault();
          remove(i);
        }
      };
      const x = removeBtn(`Remove ${name}`, i);
      els.push(
        h("span", { class: def ? "tokf-tok" : "tokf-tok warn" }, chip, x),
      );
      return chip;
    });
    box.replaceChildren(...els);
  };

  const add = (label: string, onclick: () => void, unavailable?: string) => {
    const b = h(
      "button",
      {
        type: "button",
        "aria-disabled": unavailable ? "true" : undefined,
        title: unavailable,
      },
      icon("plus"),
      label,
    );
    b.onclick = () => unavailable || onclick();
    return b;
  };
  const reset = h("button", { type: "button", class: "tokf-reset" }, "Reset");
  reset.onclick = () => edit(parseTemplate(o.initial));
  const insertLbl = h("span", { class: "tokf-lbl" }, "Insert");
  insertLbl.id = `tokf-${++ids}`;
  const insert = h(
    "div",
    { class: "tokf-ins", role: "group", "aria-labelledby": insertLbl.id },
    insertLbl,
    ...o.tokens.map((t) =>
      add(t.label, () => {
        const next = insertToken(parts, t.id);
        edit(next, next.length - 1);
      }, t.unavailable)
    ),
    add("Text", () => {
      const next = addText(parts);
      edit(next, next.length - 1);
    }),
    reset,
  );

  draw();
  showSample();
  return h(
    "div",
    { class: "tokf" },
    box,
    insert,
    h(
      "div",
      { class: "tokf-look" },
      h("span", { class: "tokf-lbl" }, "Looks like"),
      sample,
    ),
  );
}

export interface VariantFieldsOpts {
  fields: Array<{ title: string; field: TokenFieldOpts }>;
  switchLabel: string;
  on: boolean;
  onToggle(on: boolean): void;
  seed?(first: string): string;
}

export function variantFields(o: VariantFieldsOpts): HTMLElement {
  const current = o.fields.map((f) => f.field.value);
  const build = (k: number) => {
    const { title, field } = o.fields[k]!;
    return h(
      "div",
      { class: "tokf-var" },
      h("span", { class: "tokf-title" }, title),
      tokenField({
        ...field,
        value: current[k]!,
        onChange(v) {
          current[k] = v;
          field.onChange(v);
        },
      }),
    );
  };
  const blocks = o.fields.map((_, k) => build(k));
  // Off, one wording covers every page, so the first needs no title.
  const show = (on: boolean) =>
    blocks.forEach((b, k) =>
      k
        ? b.hidden = !on
        : b.querySelector<HTMLElement>(".tokf-title")!.hidden = !on
    );
  const sw = switchInput(o.switchLabel, o.on, (on) => {
    const second = o.fields[1]?.field;
    if (on && o.seed && second && current[1] === "") {
      current[1] = o.seed(current[0]!);
      const b = build(1);
      blocks[1]!.replaceWith(b);
      blocks[1] = b;
      second.onChange(current[1]);
    }
    show(on);
    o.onToggle(on);
  });
  show(o.on);
  return h("div", { class: "tokf-vars" }, row(o.switchLabel, sw), ...blocks);
}
