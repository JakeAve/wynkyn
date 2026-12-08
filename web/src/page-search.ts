// web/src/page-search.ts — which pages a style entry appears on, read from
// page HTML rather than the live preview, so a page need not be mounted.
import type { PageEntry } from "../../renderer/page-map-types.ts";

/** Each page parsed without layout: a template's content loads no image and
 * takes no style. */
export function parsePages(pagesHtml: string[]): DocumentFragment[] {
  return pagesHtml.map((html) => {
    const t = document.createElement("template");
    t.innerHTML = html;
    return t.content;
  });
}

/** The indexes of `pages` holding a match. A live page counts ancestors
 * above it too, as `#preview`'s own query does. */
export function pagesMatching(pages: ParentNode[], selector: string): number[] {
  return pages.flatMap((p, i) => p.querySelector(selector) ? [i] : []);
}

// A margin box's text is generated content, and a stored page's boxes are
// those of the side it was laid on, which assembly may flip; the map knows.
// ponytail: a running head counts on both sides whichever box it sits in;
// only Fonts reads it, as used or not.
export function furniturePages(
  map: PageEntry[],
  section: "numbering" | "running",
): number[] {
  return map.filter((e) => section === "running" ? e.head : e.folioText)
    .map((e) => e.index);
}
