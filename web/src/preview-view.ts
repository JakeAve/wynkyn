// web/src/preview-view.ts — the one door to the preview's page elements. A
// page is named by its index in the book model's slots; whether its element
// exists is the view's business (every page is in the document for now).

/** The pages on screen, not a render being staged beside them. */
export const LIVE_PAGE = ":scope > :not(.preview-stage) .pagedjs_page";

export interface PreviewView {
  /** Page `index`'s element, or null when it isn't mounted. */
  pageEl(index: number): HTMLElement | null;
  mounted(): Array<{ index: number; el: HTMLElement }>;
  scrollToPage(index: number, where: "start" | "center" | "nearest"): void;
  /** The page nearest the pane's vertical centre (the first of a spread, on
   * a tie); -1 when there are none. */
  centerPage(): number;
  /** The indexes sharing a spread row with `index`. */
  rowOf(index: number): number[];
  /** The live `.pagedjs_pages`. */
  pagesBox(): HTMLElement | null;
}

export function fullView(container: HTMLElement): PreviewView {
  const pages = () => [...container.querySelectorAll<HTMLElement>(LIVE_PAGE)];
  return {
    pageEl: (index) => pages()[index] ?? null,
    mounted: () => pages().map((el, index) => ({ index, el })),
    scrollToPage(index, where) {
      const p = pages()[index];
      if (!p) return;
      // By hand, not scrollIntoView: the pages are CSS-zoomed (fitPreview),
      // and Chrome scrolls a zoomed element to the wrong place.
      const r = p.getBoundingClientRect();
      const c = container.getBoundingClientRect();
      const h = container.clientHeight;
      if (where === "start") container.scrollTop += r.top - c.top;
      else if (where === "center") {
        // Shorter than the pane: centred, so it is the page the indicator
        // then names. Taller: its top.
        container.scrollTop += r.top - c.top -
          (r.height < h ? (h - r.height) / 2 : 16);
      } else if (r.top < c.top || r.height > c.height) {
        container.scrollTop += r.top - c.top - 24;
      } else if (r.bottom > c.bottom) {
        container.scrollTop += r.bottom - c.bottom + 24;
      }
    },
    centerPage() {
      const mid = container.getBoundingClientRect().top +
        container.clientHeight / 2;
      let at = -1;
      let best = Infinity;
      pages().forEach((p, i) => {
        const r = p.getBoundingClientRect();
        const d = Math.abs((r.top + r.bottom) / 2 - mid);
        if (d < best) [at, best] = [i, d];
      });
      return at;
    },
    rowOf(index) {
      const all = pages();
      const top = all[index]?.offsetTop;
      if (top === undefined) return [];
      let from = index;
      while (all[from - 1]?.offsetTop === top) from--;
      let to = index;
      while (all[to + 1]?.offsetTop === top) to++;
      return Array.from({ length: to - from + 1 }, (_, i) => from + i);
    },
    pagesBox: () =>
      container.querySelector<HTMLElement>(
        ":scope > :not(.preview-stage) .pagedjs_pages",
      ),
  };
}
