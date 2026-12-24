// web/src/panel-file.ts — the Style file view (spec §7.5): the edition's whole
// JSON in CodeMirror. Text that can be saved is, after a pause; text that can't
// is held here with the reason, through trips to other views.
import { basicSetup } from "codemirror";
import { json } from "@codemirror/lang-json";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Metadata } from "../../metadata/types.ts";
import { chromeTheme, reloadSpec } from "./editor.ts";
import { h } from "./panel-controls.ts";
import { searchPanel } from "./search-panel.ts";
import { changedSections, readStyleJson, savedForm } from "./style-json.ts";

export interface FileView {
  el: HTMLElement;
  /** Takes the panel's metadata as it is now; held text stays. */
  show(): void;
  /** Applies what was typed without waiting for the pause; true if some of
   * it can't be saved. */
  settle(): boolean;
  held(): boolean;
  /** The edition is going away, and what is held with it. */
  drop(): void;
}

export interface FileViewOptions {
  metadata(): Metadata;
  save(sections: Partial<Metadata>): void;
  heldChanged(): void;
}

// A size half typed is valid JSON too ("1in" on the way to "11in"), and each
// apply lays the book out again.
const PAUSE_MS = 500;

const highlight = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--syn-k)" },
  { tag: tags.string, color: "var(--syn-t)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--syn-v)" },
  {
    tag: [tags.separator, tags.squareBracket, tags.brace],
    color: "var(--syn-p)",
  },
]));

const print = (m: Metadata) => JSON.stringify(m, null, 2);
const same = (a: Metadata, b: Metadata) =>
  Object.keys(changedSections(a, b)).length === 0;

export function createFileView(opts: FileViewOptions): FileView {
  let base = savedForm(opts.metadata()); // what the text was last in step with
  let error: string | null = null;
  let changed = false; // the file moved on under held text
  let loading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const why = h("p", { class: "hint warn", role: "status" });
  const reload = h("button", { type: "button", class: "where" }, "Reload it");
  const moved = h(
    "p",
    { class: "hint warn", role: "status" },
    "The settings changed elsewhere. ",
    reload,
  );
  const holder = h("div", { class: "file-ed" });
  const el = h(
    "div",
    { class: "file-view" },
    why,
    moved,
    holder,
  );

  const view = new EditorView({
    parent: holder,
    state: EditorState.create({
      doc: print(base),
      extensions: [
        basicSetup,
        chromeTheme,
        json(),
        highlight,
        searchPanel(false),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ "aria-label": "Style file" }),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged || loading) return;
          clearTimeout(timer);
          timer = setTimeout(apply, PAUSE_MS);
        }),
      ],
    }),
  });

  function paint(): void {
    why.hidden = error === null;
    why.textContent = error === null ? "" : `Not saved: ${error}`;
    moved.hidden = !changed;
  }

  // `undoable`: Mod+Z in the text brings back what this replaces.
  function setText(text: string, undoable = false): void {
    const spec = reloadSpec(view.state.doc.toString(), text);
    if (!spec) return;
    loading = true;
    view.dispatch(
      undoable
        ? { ...spec, annotations: Transaction.addToHistory.of(true) }
        : spec,
    );
    loading = false;
  }

  function apply(): void {
    clearTimeout(timer);
    timer = undefined;
    const was = error;
    const r = readStyleJson(view.state.doc.toString(), base.spec);
    error = "error" in r ? r.error : null;
    if ("meta" in r) {
      const sections = changedSections(base, r.meta);
      base = r.meta;
      if (Object.keys(sections).length) opts.save(structuredClone(sections));
      if (changed) take(); // the sections left alone here, as they are now
    }
    paint();
    if ((was === null) !== (error === null)) opts.heldChanged();
  }

  function take(undoable = false): void {
    changed = false;
    const now = savedForm(opts.metadata());
    // The author's own spacing stays while it says the same thing.
    if (undoable || !same(base, now)) setText(print(now), undoable);
    base = now;
  }

  function settle(): boolean {
    if (timer !== undefined) apply();
    return error !== null;
  }

  reload.onclick = () => {
    take(true);
    error = null;
    paint();
    opts.heldChanged();
    view.focus();
  };
  paint();

  return {
    el,
    settle,
    held: () => error !== null,
    drop() {
      clearTimeout(timer);
      timer = undefined;
      error = null;
    },
    show() {
      if (settle()) changed = !same(base, savedForm(opts.metadata()));
      else take();
      paint();
    },
  };
}
