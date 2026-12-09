// web/src/page-search.ts — which pages a style entry appears on, read from
// page HTML rather than the live preview, so a page need not be mounted.
import type { PageEntry } from "../../renderer/page-map-types.ts";
import type { FolioPosition, Metadata } from "../../metadata/types.ts";
import { folioAreas } from "../../metadata/css-generator.ts";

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
 * above it too, as `#preview`'s own query does; a parsed page has none, so a
 * selector needing context above the page matches only live. */
export function pagesMatching(pages: ParentNode[], selector: string): number[] {
  return pages.flatMap((p, i) => p.querySelector(selector) ? [i] : []);
}

// A margin box's text is generated content, and a stored page's boxes are
// those of the side it was laid on, which assembly may flip; the map and the
// metadata that wrote the @page rules (css-generator.ts) say what shows.
/** The pages on which any of the margin boxes `areas` shows text: a running
 * head set for that side (odd is recto, index even), which takes the box
 * on body pages and any other page that carries a head; else a folio placed
 * there. */
export function furniturePages(
  map: PageEntry[],
  areas: string[],
  meta: Pick<Metadata, "running" | "numbering">,
): number[] {
  const at = (p: FolioPosition | undefined, side: string) =>
    folioAreas(p).flatMap(([s, a]) => !s || s === side ? [a] : []);
  const pages = meta.numbering?.pages;
  return map.filter((e) => {
    const recto = e.index % 2 === 0;
    const heads = e.zone !== "body" && !e.head
      ? []
      : (recto ? meta.running?.odd : meta.running?.even)?.map((r) => r.area) ??
        [];
    const folio = e.folioText
      ? at(
        e.opener && pages?.openers?.position
          ? pages.openers.position
          : pages?.position,
        recto ? ":right" : ":left",
      ).filter((a) => !heads.includes(a))
      : [];
    return areas.some((a) =>
      (e.head && heads.includes(a)) || folio.includes(a)
    );
  }).map((e) => e.index);
}
