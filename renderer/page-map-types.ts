// renderer/page-map-types.ts — the page map's shapes shared by the export
// (server/) and the preview (web/); renderer/folios.js produces them.

/** One physical page of a settled render; see the PageEntry JSDoc in folios.js. */
export interface PageEntry {
  index: number;
  zone: "front" | "body" | "back";
  display: boolean;
  blank: boolean;
  empty: boolean;
  opener: boolean;
  head: boolean;
  folio: number;
  folioText: string;
  refText: string;
  chapterTitle: string;
  partTitle: string;
  partNumber: string;
  chapterFirst: string;
  chapterLast: string;
  anchors: string[];
}

/** What one laid-out page says about itself; see the PageFacts JSDoc in folios.js. */
export interface PageFacts {
  zone: "front" | "body" | "back" | null;
  display: boolean;
  blank: boolean;
  empty: boolean;
  chapterStarts: string[];
  partStarts: string[];
  matter: string[];
  chapterTitles: string[];
  partTitles: string[];
  chapterNumbers: string[];
  partNumbers: string[];
  anchors: string[];
}

/** A run of the book laid out alone: where pages are forced to break
 * (renderer/render.ts `renderSegments`). */
export interface Segment {
  id: string; // the first section's slug or matter id: stable across edits
  html: string; // a whole <article class="bml">; data-line absolute
  line: number; // the first section's manuscript line
  opens: "page" | "right" | "left"; // the forced break at its start
  reads: string[]; // anchors whose page numbers it prints (TOC, {ref})
  ids: string[]; // every id it renders
}

/** A segment laid out by its own Previewer (`pageMap.segment: true`): its
 * pages, their raw facts and its layout problems (pages numbered within the
 * segment), and its stylesheet text, which every segment laid in one run
 * must share; null for a segment from the cache, which takes that run's. */
export interface Laid {
  segment: Segment;
  pages: Element[];
  facts: PageFacts[];
  problems: PageProblem[];
  sheet: string | null;
}

/** `BookPageMap.pageEnd`: the last top-level block on a laid page, its
 * manuscript line and the text of it that page holds. */
export interface PageEnd {
  line: number;
  text: string;
}

/** `BookPageMap.planAssembly`: the book's pages in order, each a segment's
 * page or `null` for a blank, and the page map they make. */
export interface AssemblyPlan {
  slots: Array<{ part: number; page: number } | null>;
  map: PageEntry[];
  seed: Seed;
  problems: PageProblem[];
}

/** Anchor id → the page number printed for it (TOC rows, `{ref}`). */
export type Seed = Record<string, string>;

/**
 * `page` is the 1-based physical page; null for a book-wide problem. A `warn`
 * problem is listed but never blocks an export.
 */
export interface PageProblem {
  page: number | null;
  message: string;
  warn?: true;
}

export function formatProblem(p: PageProblem): string {
  return p.page === null ? p.message : `page ${p.page}: ${p.message}`;
}

/** The render settled with page-map problems and `force` was not set. */
export class PaginationError extends Error {
  constructor(readonly problems: PageProblem[]) {
    super(
      `pagination problems (--force to export anyway):\n${
        problems.map((p) => `  ${formatProblem(p)}`).join("\n")
      }`,
    );
  }
}
