// web/src/preview-view.ts — the one door to the preview's page elements. A
// page is named by its index in the book model's slots. The pages box holds
// one child per slot: its page once filled, else an empty slot of the page's
// size, which app.css draws as a skeleton (spec §7.6, windowed view). Only
// slots within a few screens of the viewport are filled.
import type { PageNumberingConfig } from "../../metadata/css-generator.ts";
import type {
  AssemblyPlan,
  Laid,
  PageEntry,
  PageFacts,
  PageProblem,
  Seed,
  Segment,
} from "../../renderer/page-map-types.ts";
import type { BookModel, Slot } from "./book-model.ts";
import { type Standing, standing } from "./landing.ts";
import type { OrnamentConfig } from "./layout-protocol.ts";
import type { CachedRender } from "./preview-cache.ts";
import { shiftLines, untokenImages } from "./preview-cache.ts";
import {
  pagesOfRow,
  reanchor,
  rowOfPage,
  SCREENS,
  windowOf,
} from "./window.ts";

/** renderer/folios.js's global, which app.ts imports. */
export interface BookPageMapApi {
  sameSeed(a: Seed, b: Seed): boolean;
  planAssembly(
    parts: Array<
      & Omit<Laid, "segment" | "pages" | "sheet">
      & Pick<Segment, "opens" | "ids" | "reads">
    >,
    numbering: PageNumberingConfig,
  ): AssemblyPlan;
  assemble(
    laid: Laid[],
    numbering: PageNumberingConfig,
    pagesArea: Element,
    pageTemplate: HTMLTemplateElement,
    ornaments?: OrnamentConfig,
  ): { map: PageEntry[]; seed: Seed; problems: PageProblem[] };
  fillPage(
    page: Element,
    entry: PageEntry,
    numbering: PageNumberingConfig,
    ornaments?: OrnamentConfig,
    opens?: Segment["opens"],
    restyled?: boolean,
  ): void;
  blankPage(pageTemplate: HTMLTemplateElement, like?: Element): Element;
  setOrnaments(page: Element, config: OrnamentConfig): void;
  loadOrnaments(config: OrnamentConfig): Promise<void>;
  replaceArea(live: Element, laid: Element): void;
  pageProblems(pages: Element[], first: number): PageProblem[];
  pageFacts(page: Element): PageFacts;
  tailOf(html: string, line: number, head?: string): string | null;
}
declare const BookPageMap: BookPageMapApi;

/** What the pages on screen are built from (preview.ts's `onScreen`). */
export interface ViewSource {
  /** The newest style generation: the box's, and a blank page's. */
  generation: string;
  /** null: a book laid out whole, its stored pages already assembled. */
  pageTemplate: string | null;
  numbering: PageNumberingConfig;
  ornaments: OrnamentConfig | undefined;
  /** The segments on screen, under the keys their pages are stored by. */
  segments: CachedRender["segments"];
  imageUrl(name: string): string;
  /** Page `page` of the segment stored under `key`, as stored; null when
   * missing. */
  page(key: string, page: number): Promise<string | null>;
}

export interface PreviewView {
  /** Page `index`'s element, or null when it isn't filled. */
  pageEl(index: number): HTMLElement | null;
  mounted(): Array<{ index: number; el: HTMLElement }>;
  scrollToPage(index: number, where: "start" | "center" | "nearest"): void;
  /** The page nearest the pane's vertical centre (on a tie, the held
   * segment's, else the first of the spread); -1 when there are none. */
  centerPage(): number;
  /** A first build's segment, which chapters landing above it shift across
   * its spread: it stays the centred page while in the centred row. */
  hold(segment: string | null): void;
  /** The indexes sharing a spread row with `index`. */
  rowOf(index: number): number[];
  /** The live `.pagedjs_pages`. */
  pagesBox(): HTMLElement | null;
  /** A page's unzoomed CSS size, filled or not; null with no pages. */
  pageSize(): { width: number; height: number } | null;
  /** One slot per `model.slots()`, the reader's page kept in place. Unless
   * `now`, a change outside the window waits up to 250 ms, folded into the
   * next; `scrollToPage` and `settled` apply it first. */
  sync(model: BookModel, source: ViewSource, now?: boolean): void;
  /** A filled page's margin, ornament and image checks, its images decoded;
   * called on every fill, with [] when it has none. */
  onProblems(cb: (index: number, problems: PageProblem[]) => void): void;
  /** A page just filled, for marks the view doesn't own (stale, outlines). */
  onFill(cb: (index: number, el: HTMLElement) => void): void;
  /** Resolves once every slot in the window holds its page. */
  settled(): Promise<void>;
}

// Each book-font link's load or failure, watched from when setFontLinks adds
// it: a link that has failed fires nothing more, so a listener added later
// would wait for good (offline, fonts blocked).
export const linkSettled = new WeakMap<Element, Promise<unknown>>();

// The book's font stylesheets and then every face they list, loaded or
// failed. The frame loads its own copies; landing and filling measure the
// pages here (margin boxes, overflow), and a face is fetched only once text
// uses it.
export async function fontSheets(): Promise<void> {
  await Promise.all(
    [...document.querySelectorAll("link[data-book-font][rel=stylesheet]")]
      .map((l) => linkSettled.get(l)),
  );
  await Promise.all(
    [...document.fonts].map((f) =>
      f.status === "loaded" ? null : f.load().catch(() => {})
    ),
  );
}

// Assembly and the ornament checks read each image's resolution.
export const decoded = (pages: Element[]) =>
  Promise.all(
    pages.flatMap((p) => [...p.querySelectorAll("img")])
      .map((img) => img.decode().catch(() => {})),
  );

export function templateOf(html: string): HTMLTemplateElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return tpl;
}

// A cached segment's pages, its lines back in place and its images at this
// session's URLs. Parsed in a div, not a template, so the images load.
export function pagesOf(
  pages: string[],
  line: number,
  imageUrl: (name: string) => string,
): Element[] {
  const div = document.createElement("div");
  div.innerHTML = shiftLines(untokenImages(pages.join(""), imageUrl), line);
  return [...div.children];
}

const views = new WeakMap<HTMLElement, PreviewView>();

/** The view of `container`'s pages: one per container, since it holds the
 * window's state. */
export function windowedView(container: HTMLElement): PreviewView {
  let view = views.get(container);
  if (!view) views.set(container, view = makeView(container));
  return view;
}

const isPage = (el: Element | undefined): el is HTMLElement =>
  !!el?.classList.contains("pagedjs_page");

function emptySlot(index: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "preview-slot";
  el.dataset.page = String(index + 1);
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", `page ${index + 1}, not set yet`);
  return el;
}

function makeView(container: HTMLElement): PreviewView {
  const pagesBox = () =>
    container.querySelector<HTMLElement>(
      ":scope > :not(.preview-stage) .pagedjs_pages",
    );
  const kids = () => pagesBox()?.children ?? null;

  // Set by sync: the box it built, and per slot where its page comes from.
  let src: ViewSource | null = null;
  let book: BookModel | null = null;
  let box: HTMLElement | null = null;
  let slots: Slot[] = [];
  let firstSegment: string | null = null;
  let held: string | null = null;
  let tpl: HTMLTemplateElement | null = null;
  let ready: Promise<unknown> = Promise.resolve();
  let optsSig = "";
  // The page a slot shows: its stored row (key and page), or a blank.
  let rowSigs: string[] = [];
  // Slot → the style generation its page was laid under (scope-css.ts).
  let gens: string[] = [];
  // …and that row with the place it is filled for.
  let sigs: string[] = [];
  // Slot → the sig its child was filled (or tried) for.
  const done = new Map<number, string>();
  const rowOfEl = new WeakMap<Element, string>();
  // A page's stored HTML and line, and what fillPage last wrote on it: a
  // relaid segment's unchanged pages stay the elements on screen.
  const htmlOfEl = new WeakMap<Element, string>();
  const filledAs = new WeakMap<Element, string>();
  // Element → the generation its margin boxes are Paged.js's for. A page kept
  // in place (a new area, a new place) keeps its boxes, which a change to the
  // head or folio CSS leaves stale.
  const marginsGen = new WeakMap<Element, string>();
  let epoch = 0;
  let busy = false;
  let queued = false;
  const problemCbs: Array<(i: number, p: PageProblem[]) => void> = [];
  const fillCbs: Array<(i: number, el: HTMLElement) => void> = [];
  const waiters: Array<() => void> = [];
  const idle = () => {
    for (const w of waiters.splice(0)) w();
  };

  // One fill per task, like the frame's renderTick: a scroll is never
  // blocked behind a run of fills.
  const port = new MessageChannel();
  port.port1.onmessage = () => step();
  const schedule = () => {
    if (queued || !src) return;
    queued = true;
    port.port2.postMessage(null);
  };
  // A landing that changes nothing in the window waits here (sync): ~1,900
  // slots restyle on every sync, ~50 ms, and a book lands ~130 times.
  let pending: { model: BookModel; s: ViewSource } | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (pending) view.sync(pending.model, pending.s, true);
  };
  container.addEventListener("scroll", () => {
    flush();
    schedule();
  }, { passive: true });
  // A zoom or a pane shown again moves the window without a scroll.
  const resized = new ResizeObserver(schedule);
  resized.observe(container);

  const rowSigOf = (slot: Slot, s: ViewSource) => {
    if (slot.segment === null) return "";
    const seg = s.segments.find((x) => x.id === slot.segment);
    // The line too: a segment moved by an edit above keeps its key, but its
    // pages' data-line move with it.
    return seg ? `${seg.key}\x1f${seg.line}\x1f${slot.page}` : "\x1fmissing";
  };
  // A blank is named by the page before it (after it, at the start) and its
  // distance, so a landing keeps it on screen like any page.
  const idsOf = (list: Slot[]): string[] => {
    const id = (s: Slot) => `${s.segment}\x1f${s.page}`;
    let last = -1;
    return list.map((s, i) => {
      if (s.segment !== null) return id(list[last = i]!);
      if (last >= 0) return `${id(list[last]!)}\x1f+${i - last}`;
      const next = list.findIndex((x, j) => j > i && x.segment !== null);
      return next < 0 ? `\x1f${i}` : `${id(list[next]!)}\x1f-${next - i}`;
    });
  };

  // The slots to keep filled: SCREENS of rows each side of the viewport, in
  // zoomed px. None while the pane is hidden.
  const windowRange = (all: HTMLCollection, past = false) => {
    const first = all[0]!.getBoundingClientRect();
    const second = all[1]?.getBoundingClientRect();
    const rowHeight = second ? second.top - first.top : first.height;
    if (!(rowHeight > 0) || !container.clientHeight) return null;
    const rows = windowOf({
      scrollTop: container.getBoundingClientRect().top - first.top,
      height: container.clientHeight,
      rowHeight,
      rows: past ? Infinity : rowOfPage(all.length - 1) + 1,
    }, SCREENS);
    const hi = pagesOfRow(rows.last).last;
    return {
      lo: pagesOfRow(rows.first).first,
      hi: past ? hi : Math.min(all.length - 1, hi),
    };
  };

  // No mark on a blank or display page: it shows no furniture.
  const standingOf = (i: number): Standing | undefined => {
    const e = slots[i]?.entry;
    return !book || !e || e.blank || e.display ? undefined : standing(book, i);
  };
  const setStanding = (el: HTMLElement, st: Standing | undefined) => {
    if (el.dataset.standing === st) return;
    if (st) el.dataset.standing = st;
    else delete el.dataset.standing;
  };

  const genOf = (model: BookModel, x: Slot, s: ViewSource) =>
    (x.segment !== null && model.segment(x.segment)?.generation) ||
    s.generation;
  // Nothing the window (reaching past the last slot, where a landing appends)
  // or a mounted page shows would change: same rows, places, generations and
  // standings at the same indexes, so the view's indexes are still the
  // model's there and the reader's page can't move.
  const windowHeld = (model: BookModel, s: ViewSource) => {
    const all = kids();
    if (
      !all?.length || !box || pagesBox() !== box || !src ||
      s.generation !== src.generation ||
      JSON.stringify([s.pageTemplate, s.numbering, s.ornaments]) !== optsSig
    ) return false;
    const range = windowRange(all, true);
    if (!range) return false;
    const next = model.slots();
    const held = (i: number) => {
      const x = next[i];
      if (!x || !slots[i]) return !x === !slots[i];
      return sigs[i] === `${rowSigOf(x, s)}\x1f${JSON.stringify(x.entry)}` &&
        gens[i] === genOf(model, x, s);
    };
    for (let i = range.lo; i <= range.hi; i++) if (!held(i)) return false;
    for (const i of done.keys()) {
      if (!held(i)) return false;
      const el = all[i];
      if (isPage(el) && el.dataset.standing !== standingOf(i)) return false;
    }
    return true;
  };

  const reset = () => {
    src = null;
    box = null;
    slots = [];
    done.clear();
    epoch++;
  };

  const step = () => {
    queued = false;
    if (busy) return;
    if (!src) return idle();
    const all = kids();
    if (!all || !box || pagesBox() !== box) return reset(), idle();
    if (!all.length) return idle();
    const range = windowRange(all);
    if (!range) return idle();
    const { lo, hi } = range;
    for (const i of [...done.keys()]) {
      if (i >= lo && i <= hi) continue;
      const el = all[i];
      if (isPage(el)) el.replaceWith(emptySlot(i));
      done.delete(i);
    }
    const mid = rowOfPage(Math.max(lo, view.centerPage()));
    let best = -1;
    let dist = Infinity;
    for (let i = lo; i <= hi; i++) {
      if (done.get(i) === sigs[i]) continue;
      const d = Math.abs(rowOfPage(i) - mid);
      if (d < dist) [best, dist] = [i, d];
    }
    if (best < 0) return idle();
    busy = true;
    fill(best).catch((err) => {
      // Tried, or the same slot is picked and fails again every task.
      done.set(best, sigs[best]!);
      console.error("preview: fill", err);
    }).finally(
      () => {
        busy = false;
        schedule();
      },
    );
  };

  const fill = async (i: number) => {
    const e = epoch;
    const s = src!;
    const slot = slots[i]!;
    await ready;
    if (e !== epoch) return;
    const was = box!.children[i];
    const row = rowSigs[i]!;
    const seg = s.segments.find((x) => x.id === slot.segment);
    let page: Element | undefined;
    if (isPage(was) && rowOfEl.get(was) === row) page = was; // same row, new place
    else if (slot.segment === null) {
      if (!tpl) return void done.set(i, sigs[i]!);
      page = BookPageMap.blankPage(
        tpl,
        box!.querySelector(":scope > .pagedjs_page") ?? undefined,
      );
    } else if (seg) {
      const html = await s.page(seg.key, slot.page);
      if (e !== epoch) return;
      const source = `${seg.line}\x1f${html}`;
      const mine = isPage(was) && was.dataset.segment === seg.id;
      if (html === null) page = undefined;
      else if (mine && htmlOfEl.get(was) === source) page = was;
      else {
        page = pagesOf([html], seg.line, s.imageUrl)[0];
        // Same place in the book, new text: only the text block changes.
        if (
          page && mine &&
          filledAs.get(was)?.startsWith(JSON.stringify(slot.entry))
        ) {
          BookPageMap.replaceArea(was, page);
          filledAs.delete(was);
          page = was;
        }
      }
      if (page) htmlOfEl.set(page, source);
    }
    // Tried: a missing row stays a skeleton until the slot changes.
    done.set(i, sigs[i]!);
    if (!page) return;
    if (page !== was) marginsGen.set(page, gens[i]!);
    const restyled = marginsGen.get(page) !== gens[i];
    const at = box!.children[i]!;
    const el = page as HTMLElement;
    el.dataset.page = String(i + 1);
    el.dataset.gen = gens[i]!;
    el.dataset.filled = "";
    rowOfEl.set(el, row);
    // A book laid out whole has no segments of its own (preview.ts's
    // `together` looks for pages without one).
    if (seg && s.pageTemplate !== null) el.dataset.segment = seg.id;
    // In the document before it is filled: margin boxes measure.
    if (at !== el) at.replaceWith(el);
    const opens = slot.page === 0 && seg && seg.id !== firstSegment
      ? seg.opens
      : undefined;
    const st = standingOf(i);
    // An earlier chapter never laid: the number would be a guess (spec §7.6).
    const unknown = st === "unknown";
    const as = `${
      JSON.stringify(slot.entry)
    }\x1f${opens}\x1f${optsSig}\x1f${unknown}`;
    if (filledAs.get(el) !== as || restyled) {
      if (s.pageTemplate === null) {
        if (s.ornaments) BookPageMap.setOrnaments(el, s.ornaments);
      } else {
        const entry = unknown
          ? {
            ...slot.entry,
            folioText: slot.entry.folioText && "–",
            chapterTitle: "",
            partTitle: "",
            head: false,
          }
          : slot.entry;
        BookPageMap.fillPage(
          el,
          entry,
          s.numbering,
          s.ornaments,
          opens,
          restyled,
        );
      }
      marginsGen.set(el, gens[i]!);
      filledAs.set(el, as);
    }
    setStanding(el, st);
    // Landed: onFill marks it again if an edit since still dims it.
    delete el.dataset.stale;
    for (const cb of fillCbs) cb(i, el);
    // Off the fill's turn: an image's decode would hold up the next fill.
    void decoded([el]).then(() => {
      if (e !== epoch || !el.isConnected) return;
      const found = BookPageMap.pageProblems([el], i + 1);
      for (const cb of problemCbs) cb(i, found);
    });
  };

  const view: PreviewView = {
    pagesBox,
    pageEl(index) {
      const el = kids()?.[index];
      return isPage(el) ? el : null;
    },
    mounted() {
      const out: Array<{ index: number; el: HTMLElement }> = [];
      const all = kids();
      for (let i = 0; i < (all?.length ?? 0); i++) {
        const el = all![i];
        if (isPage(el)) out.push({ index: i, el });
      }
      return out;
    },
    pageSize() {
      const el = kids()?.[0];
      if (!el) return null;
      const s = getComputedStyle(el); // unzoomed lengths
      return { width: parseFloat(s.width), height: parseFloat(s.height) };
    },
    scrollToPage(index, where) {
      flush();
      const p = kids()?.[index];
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
      const all = kids();
      if (!all?.length) return -1;
      const mid = container.getBoundingClientRect().top +
        container.clientHeight / 2;
      // Rows run down the box: the first slot reaching the middle, then its
      // neighbours for the nearest.
      let lo = 0;
      let hi = all.length - 1;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (all[m]!.getBoundingClientRect().bottom < mid) lo = m + 1;
        else hi = m;
      }
      let at = -1;
      let best = Infinity;
      for (
        let i = Math.max(0, lo - 2);
        i <= Math.min(all.length - 1, lo + 1);
        i++
      ) {
        const r = all[i]!.getBoundingClientRect();
        const d = Math.abs((r.top + r.bottom) / 2 - mid);
        if (d < best || (d === best && slots[i]?.segment === held)) {
          [at, best] = [i, d];
        }
      }
      return at;
    },
    hold(segment) {
      held = segment;
    },
    rowOf(index) {
      const n = kids()?.length ?? 0;
      if (index < 0 || index >= n) return [];
      const { first, last } = pagesOfRow(rowOfPage(index));
      return first === last || last >= n ? [first] : [first, last];
    },
    sync(model, s, now = false) {
      if (!now && windowHeld(model, s)) {
        pending = { model, s };
        flushTimer ??= setTimeout(flush, 250);
        return;
      }
      pending = null;
      clearTimeout(flushTimer);
      flushTimer = undefined;
      let b = pagesBox();
      if (!b) {
        const root = document.createElement("div");
        b = document.createElement("div");
        b.className = "pagedjs_pages";
        root.append(b);
        container.prepend(root);
      }
      const root = b.parentElement!;
      if (root.dataset.genRoot !== s.generation) {
        root.dataset.genRoot = s.generation;
      }
      const old = [...b.children];
      const c = container.getBoundingClientRect().top;
      const at = view.centerPage();
      const before = at < 0
        ? null
        : { index: at, offset: old[at]!.getBoundingClientRect().top - c };
      // Old slots by segment and page; by index when none is still there (a
      // book laid out whole for the first time, or no longer).
      const next = model.slots();
      const newIndex = new Map(idsOf(next).map((id, i) => [id, i]));
      const ids = b === box ? idsOf(slots) : [];
      const oldIds = ids.some((id) => newIndex.has(id)) ? ids : null;
      const moved = (i: number) => {
        if (!oldIds) return i < next.length ? i : -1;
        return newIndex.get(oldIds[i]!) ?? -1;
      };
      // A page filled for a slot stays on screen at its new place until its
      // fill replaces it, so a landing never flashes skeletons in view.
      const keep = new Map<number, Element>();
      old.forEach((el, i) => {
        const to = moved(i);
        if (isPage(el) && to >= 0) keep.set(to, el);
      });
      const sig = JSON.stringify([
        s.pageTemplate,
        s.numbering,
        s.ornaments,
      ]);
      const same = sig === optsSig && b === box;
      const filled = same ? new Map(done) : new Map<number, string>();
      const was = sigs;
      epoch++;
      src = s;
      book = model;
      box = b;
      slots = next;
      optsSig = sig;
      firstSegment = next.find((x) => x.segment !== null)?.segment ?? null;
      tpl = s.pageTemplate === null ? null : templateOf(s.pageTemplate);
      rowSigs = next.map((x) => rowSigOf(x, s));
      gens = next.map((x) => genOf(model, x, s));
      sigs = next.map((x, i) => `${rowSigs[i]}\x1f${JSON.stringify(x.entry)}`);
      done.clear();
      // ponytail: every empty slot is made anew per sync, O(pages) a landing;
      // keep the empty ones too if PR 5's chapter-at-a-time landing feels it.
      const children = next.map((_, i) => {
        const el = keep.get(i);
        if (!el) return emptySlot(i);
        (el as HTMLElement).dataset.page = String(i + 1);
        // Now, not at its fill: its old generation's sheets may go this turn.
        (el as HTMLElement).dataset.gen = gens[i]!;
        const st = standingOf(i);
        // A dash goes or comes only with a fill.
        const dash = ((el as HTMLElement).dataset.standing === "unknown") !==
          (st === "unknown");
        setStanding(el as HTMLElement, st);
        // Unchanged where it was, under the same page CSS: nothing to fill.
        // A blank's sig holds no style, so the generation is checked apart.
        const from = old.indexOf(el);
        if (
          !dash && same && filled.get(from) === was[from] &&
          was[from] === sigs[i] && marginsGen.get(el) === gens[i]
        ) {
          done.set(i, sigs[i]!);
        } else done.set(i, "");
        return el;
      });
      b.replaceChildren(...children);
      const count = String(children.length);
      // Inherited by every slot: a write restyles them all.
      if (b.style.getPropertyValue("--pagedjs-page-count") !== count) {
        b.style.setProperty("--pagedjs-page-count", count);
      }
      // Chapters never laid have no slots: a chapter landing above the
      // reader's would otherwise clamp at the foot and slide the page down.
      const slack = model.segments().every((x) => x.pages)
        ? ""
        : `${container.clientHeight}px`;
      if (root.style.paddingBottom !== slack) root.style.paddingBottom = slack;
      if (before) {
        const to = reanchor(before, moved, old.length);
        const el = children[to.index];
        if (el) {
          container.scrollTop += el.getBoundingClientRect().top - c -
            to.offset;
        }
      }
      ready = Promise.all([
        fontSheets(),
        s.ornaments && BookPageMap.loadOrnaments(s.ornaments).catch(() => {}),
      ]);
      resized.observe(b);
      schedule();
    },
    onProblems(cb) {
      problemCbs.push(cb);
    },
    onFill(cb) {
      fillCbs.push(cb);
    },
    settled() {
      flush();
      return new Promise((done) => {
        waiters.push(done);
        if (src) schedule();
        else idle();
      });
    },
  };
  return view;
}
