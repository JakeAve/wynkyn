// web/src/book-model.ts — the book's pages as facts, per segment, and the
// page map renderer/folios.js plans from them. Pure: no DOM, no storage.
import type { PageNumberingConfig } from "../../metadata/css-generator.ts";
import type {
  AssemblyPlan,
  PageEnd,
  PageEntry,
  PageFacts,
  PageProblem,
  Seed,
  Segment,
} from "../../renderer/page-map-types.ts";

/** `BookPageMap.planAssembly` (renderer/folios.js). */
export type PlanAssembly = (
  parts: Array<
    & { facts: PageFacts[]; problems: PageProblem[] }
    & Pick<Segment, "opens" | "ids" | "reads">
  >,
  numbering: PageNumberingConfig,
) => AssemblyPlan;

export interface PageInfo {
  facts: PageFacts;
  firstLine: number | null;
  end: PageEnd | null;
}

/** `pages` with every line moved by `by`. */
export function movePages(pages: PageInfo[], by: number): PageInfo[] {
  return by
    ? pages.map((p) => ({
      facts: p.facts,
      firstLine: p.firstLine === null ? null : p.firstLine + by,
      end: p.end && { ...p.end, line: p.end.line + by },
    }))
    : pages;
}

export interface SegmentState {
  id: string;
  key: string;
  generation: string;
  line: number;
  opens: Segment["opens"];
  ids: string[];
  reads: string[];
  pages: PageInfo[] | null;
  problems: PageProblem[];
  pending: boolean;
  /** Page within the segment → what a filled page's checks found, its page
   * numbers as of the check, and the place and furniture it was checked for
   * (`checkKey`). */
  checked: Map<number, { as: string; problems: PageProblem[] }>;
}

export interface Slot {
  index: number;
  entry: PageEntry;
  segment: string | null;
  page: number;
}

// Where each printed page begins in the manuscript (design-language.md §8.1
// page turns), 1-based lines. `page` is its printed folio ("vii", "12"), as
// numbered even when hidden.
export interface PageTurn {
  line: number;
  page: string;
}

// A page's checks read its number, side and folio (its entry) and the
// furniture drawn on it, beside its segment's key.
const checkKey = (entry: PageEntry, furniture: string) =>
  `${JSON.stringify(entry)}\x1f${furniture}`;

export class BookModel {
  #segments: SegmentState[] = [];
  #generation = "";
  #numbering: PageNumberingConfig | null = null;
  #plan: { slots: Slot[]; result: AssemblyPlan } | null = null;

  constructor(private readonly planAssembly: PlanAssembly) {}

  setBook(
    segments: Segment[],
    keys: Map<Segment, string>,
    generation: string,
    numbering: PageNumberingConfig,
  ): void {
    const was = new Map(this.#segments.map((s) => [s.id, s]));
    // A page's checks read its folio, side and furniture too.
    const renumbered = JSON.stringify(numbering) !==
      JSON.stringify(this.#numbering);
    this.#segments = segments.map((s) => {
      const key = keys.get(s) ?? "";
      const old = was.get(s.id);
      return {
        id: s.id,
        key,
        generation: old?.pages ? old.generation : generation,
        line: s.line,
        opens: s.opens,
        ids: s.ids,
        reads: s.reads,
        // A key holds wherever the segment sits, so kept pages move with it.
        pages: old?.pages ? movePages(old.pages, s.line - old.line) : null,
        problems: old?.problems ?? [],
        pending: old?.key !== key || old.pending,
        checked: old?.key === key && !renumbered ? old.checked : new Map(),
      };
    });
    this.#generation = generation;
    this.#numbering = numbering;
    this.#plan = null;
  }

  // A landing for a key the book has moved past is dropped: a newer one
  // follows it.
  setLaid(
    id: string,
    key: string,
    pages: PageInfo[],
    problems: PageProblem[],
  ): void {
    const s = this.segment(id);
    if (!s || s.key !== key) return;
    Object.assign(s, {
      pages,
      problems,
      pending: false,
      generation: this.#generation,
    });
    this.#plan = null;
  }

  /** A failed render lays nothing: each segment with pages goes back to the
   * key they were laid under. One never laid stays pending. */
  revert(keys: Map<string, string>): void {
    for (const s of this.#segments) {
      const key = keys.get(s.id);
      if (s.pages && key !== undefined) {
        Object.assign(s, { key, pending: false });
      }
    }
  }

  segment(id: string): SegmentState | undefined {
    return this.#segments.find((s) => s.id === id);
  }

  #planned(): { slots: Slot[]; result: AssemblyPlan } {
    if (this.#plan) return this.#plan;
    const laid = this.#segments.filter((s) => s.pages);
    const result = this.#numbering && laid.length
      ? this.planAssembly(
        laid.map((s) => ({
          opens: s.opens,
          facts: s.pages!.map((p) => p.facts),
          problems: s.problems,
          ids: s.ids,
          reads: s.reads,
        })),
        this.#numbering,
      )
      : { slots: [], map: [], seed: {}, problems: [] };
    const slots = result.slots.map((at, index): Slot => ({
      index,
      entry: result.map[index]!,
      segment: at ? laid[at.part]!.id : null,
      page: at ? at.page : -1,
    }));
    return this.#plan = { slots, result };
  }

  slots(): Slot[] {
    return this.#planned().slots;
  }

  segments(): readonly SegmentState[] {
    return this.#segments;
  }

  /** Chapters (segments) while any was never laid, as the page count is not
   * known yet; else pages of segments that are not pending. Blanks count as
   * laid. */
  progress(): { laid: number; total: number; unit: "pages" | "chapters" } {
    if (this.#segments.some((s) => !s.pages)) {
      return {
        laid: this.#segments.filter((s) => s.pages && !s.pending).length,
        total: this.#segments.length,
        unit: "chapters",
      };
    }
    const slots = this.slots();
    return {
      laid:
        slots.filter((s) =>
          s.segment === null || !this.segment(s.segment)!.pending
        ).length,
      total: slots.length,
      unit: "pages",
    };
  }

  pageCount(): number {
    return this.slots().length;
  }

  map(): PageEntry[] {
    return this.#planned().result.map;
  }

  seed(): Seed {
    return this.#planned().result.seed;
  }

  /** What slot `index`'s checks found when it was filled, with `furniture`
   * (numbering and ornaments) as it was filled with. */
  setChecked(
    index: number,
    problems: PageProblem[],
    furniture = "",
  ): void {
    const slot = this.slots()[index];
    // ponytail: a blank page's checks are dropped; its ornaments are the
    // book's, checked on the pages beside it.
    if (slot?.segment == null) return;
    const s = this.segment(slot.segment)!;
    // Its slots still show the old key's pages.
    if (s.pending) return;
    s.checked.set(slot.page, {
      as: checkKey(slot.entry, furniture),
      problems,
    });
  }

  /** The slots whose checks are owed: never checked, or checked at another
   * number or side, or under other furniture. Blanks are never owed. */
  unchecked(furniture = ""): number[] {
    return this.slots().filter((slot) =>
      slot.segment !== null &&
      this.segment(slot.segment)!.checked.get(slot.page)?.as !==
        checkKey(slot.entry, furniture)
    ).map((slot) => slot.index);
  }

  /** Every checked page's problems are owed again (ornaments changed). */
  clearChecked(): void {
    for (const s of this.#segments) s.checked = new Map();
  }

  // Once each: a book laid out whole is one segment whose problems already
  // hold checkPageMap's, which the plan adds again. Checked pages are
  // renumbered to where their slot is now.
  problems(): PageProblem[] {
    const seen = new Set<string>();
    const checked = this.slots().flatMap((slot) =>
      slot.segment === null
        ? []
        : (this.segment(slot.segment)!.checked.get(slot.page)?.problems ?? [])
          .map((p) => p.page === null ? p : { ...p, page: slot.index + 1 })
    );
    return [...this.#planned().result.problems, ...checked].filter((p) => {
      const k = JSON.stringify(p);
      return !seen.has(k) && !!seen.add(k);
    });
  }

  #firstLine(slot: Slot): number | null {
    return slot.segment === null
      ? null
      : this.segment(slot.segment)!.pages![slot.page]!.firstLine;
  }

  /** The 0-based slot whose first line is the greatest at or below `line`
   * (the first such, when a block spans pages); −1 for none. */
  pageOfLine(line: number): number {
    let best = -1;
    let at = 0;
    for (const slot of this.slots()) {
      const first = this.#firstLine(slot);
      if (first !== null && first <= line && first > at) {
        at = first;
        best = slot.index;
      }
    }
    return best;
  }

  pageOfAnchor(id: string): number {
    return this.map().findIndex((e) => e.anchors.includes(id));
  }

  /** The first opener page past `from` going `dir`; −1 for none. */
  nextOpener(from: number, dir: 1 | -1): number {
    const map = this.map();
    for (let i = from + dir; i >= 0 && i < map.length; i += dir) {
      if (map[i]!.opener) return i;
    }
    return -1;
  }

  // refText: a page's number even where it is hidden.
  turns(): PageTurn[] {
    const out: PageTurn[] = [];
    let last = 0;
    for (const slot of this.slots()) {
      const line = this.#firstLine(slot);
      if (line === null || line <= last) continue;
      last = line;
      if (slot.entry.refText) out.push({ line, page: slot.entry.refText });
    }
    return out;
  }

  // renderer/render.ts matterIds: "matter-colophon[-label]". A book laid
  // out whole is one segment, so its colophon shows only as an anchor.
  endsWithColophon(): boolean {
    const last = this.slots().at(-1);
    const colophon = (id: string | null | undefined) =>
      id?.startsWith("matter-colophon") ?? false;
    return colophon(last?.segment) || !!last?.entry.anchors.some(colophon);
  }

  clear(): void {
    this.#segments = [];
    this.#numbering = null;
    this.#plan = null;
  }
}
