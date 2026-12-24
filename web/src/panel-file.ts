// web/src/panel-file.ts — the style panel's Style file view (spec §7.5): the
// edition's JSON, to read and copy, not edit.
import { h } from "./panel-controls.ts";

export interface StyleFile {
  name: string; // in the book's folder
  text: string;
}

// `shown` stands in while the file is read again, so a refresh keeps its scroll.
export function buildFileTab(
  shown: StyleFile | null,
  read: Promise<StyleFile>,
): Node[] {
  const name = h("span", { class: "hivis" });
  const hint = h(
    "p",
    { class: "hint" },
    "This edition's settings, from ",
    name,
    ". Read only.",
  );
  const text = h("pre", {
    class: "file-text",
    tabindex: "0",
    role: "region",
    "aria-label": "Style file",
  });
  const show = (f: StyleFile) => {
    name.textContent = f.name;
    if (text.textContent !== f.text) text.textContent = f.text;
  };
  if (shown) show(shown);
  read.then(show, (err) => {
    hint.classList.add("warn");
    hint.textContent = `Couldn't read the file: ${
      err instanceof Error ? err.message : err
    }`;
  });
  return [hint, text];
}
