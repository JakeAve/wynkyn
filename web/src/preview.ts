// web/src/preview.ts — Paged.js re-render + font links (spec §7.6).
// Paged.js is the global from the vendored /vendor/paged.js (index.html loads
// it, dev-server.ts serves it); there is no npm build to bundle.
import type { ServerMessage } from "../../server/pipeline.ts";
import type { PageNumberingConfig } from "../../metadata/css-generator.ts";
import type { PageOrnaments } from "../../metadata/ornaments.ts";
import {
  matchKey,
  matchPath,
  ornamentPart,
  type PreviewLink,
  type StyleEntry,
  type StyleStep,
} from "./style-catalog.ts";
import {
  type CachedRender,
  type CachedSegment,
  loadCachedSegment,
  saveCachedRender,
  segmentKey,
  segmentStyleHash,
  shiftLines,
  styleHash,
  tokenImages,
  untokenImages,
} from "./preview-cache.ts";
import { scopeSheet } from "./scope-css.ts";
import { measure } from "./perf.ts";
import type {
  AssemblyPlan,
  Laid,
  PageEnd,
  PageEntry,
  PageFacts,
  PageProblem,
  Seed,
  Segment,
} from "../../renderer/page-map-types.ts";

interface RenderResult {
  map: PageEntry[];
  seed: Seed;
  problems: PageProblem[];
}
interface Previewer {
  // Polisher: styleEl holds the rules Paged.js generates (insertRule, so no
  // textContent); inserted holds its base sheet and the converted book CSS.
  polisher: {
    styleEl: HTMLStyleElement;
    inserted: HTMLStyleElement[];
    destroy(): void;
  };
  // The render queue's scheduler (see renderTick below); the page blanks
  // are made from; each page as it is laid out.
  chunker: {
    q: { tick: (cb: () => void) => void };
    pageTemplate: HTMLTemplateElement;
    on(event: "renderedPage", cb: (page: { element: Element }) => void): void;
  };
  // preview() resolves to the chunker; folios.js leaves the result on it.
  preview(
    html: string,
    css: string[],
    el: Element,
  ): Promise<{
    pageMapResult: RenderResult & { facts: Laid["facts"] };
    pagesArea: HTMLElement;
  }>;
}
interface OrnamentConfig {
  items: PageOrnaments;
  urls: Record<string, string>;
}
declare const Paged: {
  Previewer: new (
    options: {
      pageMap: {
        seed: Seed;
        numbering: PageNumberingConfig;
        segment?: boolean;
        ornaments?: OrnamentConfig;
      };
    },
  ) => Previewer;
  // A handler sees the render it's part of; its hooks are its methods.
  Handler: new (...args: never[]) => {
    chunker: { pagesArea: HTMLElement };
    polisher: {
      base: HTMLStyleElement;
      inserted: HTMLStyleElement[];
      styleEl: HTMLStyleElement;
    };
  };
  registerHandlers(...handlers: unknown[]): void;
};

// Each render's sheets apply to its own pages only (scope-css.ts), so the
// pages on screen keep their look while the next render is laid out. Done
// after parsing: Paged.js has put in the book's sheets and its generated
// rules, and laid nothing out or waited on a font yet. Its base sheet stays
// global; it is the same for every render, and its print rules need <body>.
let scoped = false;
function scopeRenders(): void {
  if (scoped) return;
  scoped = true;
  Paged.registerHandlers(
    class ScopeSheets extends Paged.Handler {
      afterParsed(): void {
        const root = this.chunker.pagesArea.parentElement!;
        root.dataset.scope ||= Math.random().toString(36).slice(2, 10);
        const scope = `[data-scope="${root.dataset.scope}"]`;
        const { base, inserted, styleEl } = this.polisher;
        for (const el of [...inserted, styleEl]) {
          if (el !== base && el.sheet) scopeSheet(el.sheet, scope);
        }
      }
    },
  );
}
// renderer/folios.js, imported by app.ts.
declare const BookPageMap: {
  settle(
    renderOnce: (seed: Seed) => Promise<RenderResult>,
    seed: Seed,
    maxPasses?: number,
  ): Promise<RenderResult & { passes: number }>;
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
  ): RenderResult;
  setOrnaments(page: Element, config: OrnamentConfig): void;
  loadOrnaments(config: OrnamentConfig): Promise<void>;
  replaceArea(live: Element, laid: Element): void;
  pageProblems(pages: Element[], first: number): PageProblem[];
  pageFacts(page: Element): PageFacts;
  tailOf(html: string, line: number, head?: string): string | null;
  pageEnd(page: Element): PageEnd | null;
};

export type UpdateMessage = Extract<ServerMessage, { type: "update" }>;

// Paged.js lays out one page per tick of its queue, and ticks on
// requestAnimationFrame — which a hidden tab never fires, so a book opened
// and then left in the background sat at "Setting type…" until it was
// looked at again. A message port isn't throttled in the background; the
// browser still paints between tasks, so pages appear as they are laid out.
const tickPort = new MessageChannel();
function renderTick(cb: () => void): void {
  tickPort.port1.onmessage = cb;
  tickPort.port2.postMessage(null);
}

/** The pages on screen, not a render being staged beside them. */
export const LIVE_PAGE = ":scope > :not(.preview-stage) .pagedjs_page";

let currentBlobUrl: string | null = null;
let rendering = false;
// Abandons the render under way: a newer update has made it pointless.
let cancelCurrent: (() => void) | null = null;
const CANCELLED = Symbol("render cancelled");
// Thrown by a segment's layout when the book must be laid out whole.
const WHOLE = Symbol("lay the book out whole");
// Rules Paged.js's Counters, target-counter() and target-text() handlers
// write for one run's elements (data-ref and the like, fresh each parse):
// pages laid by another run, or alone, don't match them.
const PER_RUN = /\[data-(?:ref|page-number|target-text|target-counter-[\w-]+)=/;
// What the render on screen or being produced for it is of (`target`); every
// accepted call sets it synchronously, so a queued render can't be skipped as
// "same".
let targetHash: string | null = null;
// The Previewer whose pages are on screen; its polisher owns their sheets.
let livePreviewer: Previewer | null = null;
// The sheets of a render with no Previewer of its own (restored from the
// cache, or every segment found there).
let restoredStyles: Element[] = [];
// The book's cache manifest as last saved or restored. A render of the book
// in the same styles takes its scope, so the sheets it names apply to the
// pages of the segments found in the cache.
let manifest: CachedRender | null = null;
// The on-screen render's anchor folios seed the next render, so it usually
// settles in one pass.
let seed: Seed = {};
let problems: PageProblem[] = [];
// The on-screen render's page map, for Inspect; [] when unknown.
let map: PageEntry[] = [];

/** The page map of the pages on screen: index = physical page − 1. */
export function pageMap(): PageEntry[] {
  return map;
}

/** Anchor id → refText of the pages on screen (cross-references). */
export function pageSeed(): Seed {
  return seed;
}
// The render for targetHash (in flight, queued or done); null after a restore.
let pending: Promise<PageProblem[]> | null = null;
let queuedUpdate: {
  update: UpdateMessage;
  container: HTMLElement;
  cacheKey: string | null;
  done: PromiseWithResolvers<PageProblem[]>;
} | null = null;

// The book's styles, each segment's key and the page numbering: two renders
// with the same target show the same pages.
function target(
  styles: string,
  keys: string[],
  numbering: PageNumberingConfig,
  ornaments: PageOrnaments = {},
): string {
  return [styles, ...keys, JSON.stringify(numbering), JSON.stringify(ornaments)]
    .join(" ");
}

// Each update's segment keys, with the numbers each was keyed under: a
// segment's styles are hashed once, and its key again only when a number it
// prints changed.
const keyMemo = new WeakMap<
  UpdateMessage,
  Map<Segment, { style: string; read: string; key: string }>
>();

// A segment's cache key: its text, the styles that reach it, the numbers it
// prints.
function keyOf(u: UpdateMessage, s: Segment, from: Seed): string {
  let memo = keyMemo.get(u);
  if (!memo) keyMemo.set(u, memo = new Map());
  const read = s.reads.map((a) => from[a] ?? "000").join("\x1f");
  const was = memo.get(s);
  if (was?.read === read) return was.key;
  const style = was?.style ?? segmentStyleHash(s, u);
  const key = segmentKey(s, style, from, u.imageUrls);
  memo.set(s, { style, read, key });
  return key;
}

function targetOf(u: UpdateMessage, from: Seed): string {
  return target(
    styleHash(u),
    u.segments.map((s) => keyOf(u, s, from)),
    u.pageNumbering,
    u.pageOrnaments,
  );
}

/** Whether `render`'s pages are what rendering `u` would show. */
export function cacheHolds(render: CachedRender, u: UpdateMessage): boolean {
  return targetOf(u, render.seed) ===
    target(
      render.styleHash,
      render.segments.map((s) => s.key),
      render.pageNumbering,
      render.ornaments,
    );
}

// A Previewer's sheets as text, in head order (the cascade's): its base
// sheet, the rules it generates, then the book CSS.
function sheetsOf(p: Previewer): string[] {
  const { styleEl, inserted } = p.polisher;
  return [...document.head.querySelectorAll("style")]
    .filter((el) => el === styleEl || inserted.includes(el))
    .map((el) =>
      [...el.sheet?.cssRules ?? []].map((r) => r.cssText).join("\n")
    );
}

function addStyles(styles: string[]): Element[] {
  return styles.map((css) => {
    const el = document.createElement("style");
    el.textContent = css;
    document.head.appendChild(el);
    return el;
  });
}

function templateOf(html: string): HTMLTemplateElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return tpl;
}

// A cached segment's pages, its lines back in place and its images at this
// session's URLs. Parsed in a div, not a template, so the images load.
function pagesOf(
  row: CachedSegment,
  line: number,
  imageUrl: (name: string) => string,
): Element[] {
  const div = document.createElement("div");
  div.innerHTML = shiftLines(untokenImages(row.pages, imageUrl), line);
  return [...div.children];
}

// Each book-font link's load or failure, watched from when setFontLinks adds
// it: a link that has failed fires nothing more, so a listener added later
// would wait for good (offline, fonts blocked).
const linkSettled = new WeakMap<Element, Promise<unknown>>();

// The book's font stylesheets, loaded or failed: Paged.js waits only on the
// faces document.fonts already lists, and a link's join it once its sheet is
// in. Without this a first segment, laid out at once, set type in a fallback
// face.
function fontSheets(): Promise<unknown> {
  return Promise.all(
    [...document.querySelectorAll("link[data-book-font][rel=stylesheet]")]
      .map((l) => linkSettled.get(l)),
  );
}

// Resolves to the page-map problems of the render that ends up on screen.
// A null cacheKey renders without the cache (a theme preview, spec §7.5):
// every segment is laid out and nothing is saved.
// The running heads' book title (§4.8): on the root, so it reaches the print
// sheets' copies of the pages too, and outside the page CSS, so a new title
// lays out only the pages that print it in their text.
function setBookTitle(title: string): void {
  document.documentElement.style.setProperty(
    "--book-title",
    JSON.stringify(title),
  );
}

export function renderPreview(
  update: UpdateMessage,
  container: HTMLElement,
  cacheKey: string | null,
): Promise<PageProblem[]> {
  setBookTitle(update.bookTitle);
  const t0 = performance.now();
  const hash = targetOf(update, seed);
  measure("preview: key segments", t0, undefined, 16);
  // Same content as what's on screen or already on its way (e.g. the first
  // update after a restore): Paged.js would spend seconds reproducing it, so
  // share that render's outcome.
  if (hash === targetHash) {
    // A restore has no segments in memory; the update it answers is theirs.
    if (!rendering && !lastSegments.size) {
      lastSegments = new Map(update.segments.map((s) => [s.id, s]));
    }
    measure("preview", t0, "unchanged: the pages shown are already this");
    return pending ?? Promise.resolve(problems);
  }
  targetHash = hash;
  if (rendering) {
    // coalesce: only the latest pending update matters, and every caller
    // waiting on the queue gets its result. The render under way is for text
    // that no longer exists, so it stops here rather than running to the end.
    queuedUpdate = {
      update,
      container,
      cacheKey,
      done: queuedUpdate?.done ?? Promise.withResolvers(),
    };
    cancelCurrent?.();
    return pending = queuedUpdate.done.promise;
  }
  return pending = runRender(update, container, cacheKey);
}

const sameOrnaments = (u: UpdateMessage, book: CachedRender) =>
  JSON.stringify(u.pageOrnaments) === JSON.stringify(book.ornaments ?? {});

// Only the ornaments changed: they're page furniture, so no page moves and
// nothing is laid out.
function ornamentsOnly(
  u: UpdateMessage,
  container: HTMLElement,
  book: CachedRender,
): boolean {
  const shown = container.querySelector<HTMLElement>(
    ":scope > :not(.preview-stage)",
  );
  return shown?.dataset.scope === book.scope && !sameOrnaments(u, book) &&
    JSON.stringify(u.pageNumbering) === JSON.stringify(book.pageNumbering) &&
    u.segments.length === book.segments.length &&
    u.segments.every((s, i) =>
      keyOf(u, s, seed) === book.segments[i]!.key &&
      s.line === book.segments[i]!.line
    );
}

// Only the pages that had or have ornaments can change their problems.
async function reOrnament(
  u: UpdateMessage,
  container: HTMLElement,
  book: CachedRender,
  cacheKey: string,
  ornaments: { items: PageOrnaments; urls: Record<string, string> },
): Promise<PageProblem[]> {
  const pages = [
    ...container.querySelectorAll<HTMLElement>(
      ":scope > :not(.preview-stage) .pagedjs_page",
    ),
  ];
  const n = (p: HTMLElement) => Number(p.dataset.pageNumber);
  const had = pages.filter((p) => p.querySelector(".page-ornament"));
  // Only what the check itself reports: a layout's own problem ("the rest is
  // cut") stays. A page newly ornamented repeats what it had, hence the Set.
  const gone = new Set(
    had.flatMap((p) => BookPageMap.pageProblems([p], n(p)))
      .map((p) => JSON.stringify(p)),
  );
  for (const p of pages) BookPageMap.setOrnaments(p, ornaments);
  const affected = [
    ...new Set([
      ...had,
      ...pages.filter((p) => p.querySelector(".page-ornament")),
    ]),
  ];
  // A restored page's images may still be loading, and the check reads them.
  await Promise.all(
    affected.flatMap((p) => [...p.querySelectorAll("img")])
      .map((img) => img.decode().catch(() => {})),
  );
  problems = [
    ...new Set(
      [
        ...problems.filter((p) => !gone.has(JSON.stringify(p))),
        ...affected.flatMap((p) => BookPageMap.pageProblems([p], n(p))),
      ].map((p) => JSON.stringify(p)),
    ),
  ].map((p) => JSON.parse(p) as PageProblem);
  manifest = { ...book, ornaments: u.pageOrnaments, problems };
  if (!queuedUpdate) targetHash = targetOf(u, seed);
  void saveCachedRender(cacheKey, manifest, new Map());
  return problems;
}

// A segment's blocks from its restart page on, laid out alone: `html` from
// tailOf, `restart` the index among its live pages, `q` the first live page
// kept after it (set once laid), `by` the edit's line delta for the pages
// after, `head` the segment's own for the pages before, `row` the cache row
// the pages kept come from.
type Tail = {
  html: string;
  restart: number;
  q: number;
  by: number;
  head: number;
  row: CachedSegment;
  converges(page: Element): number;
};
// One turn of the work queue: a segment laid out whole (`tail` null), or its
// tail from a restart page. `from`: the index of the first live page it
// replaces; −1 when none of its pages is on screen.
type Unit = { segment: Segment; from: number; tail: Tail | null };

// The segments whose pages are on screen, by id, as of the last landing.
let lastSegments = new Map<string, Segment>();

// The blocks a tail is cut at (tailOf), in document order.
const TOP = "section > [data-line]:not(section)";
const blocksOf = (
  html: string,
) => [...templateOf(html).content.querySelectorAll(TOP)];
const lineOf = (el: Element | null | undefined) =>
  Number(el?.getAttribute("data-line"));
// A line shift alone is no change.
const same = (a: Element, b: Element) =>
  a.outerHTML.replace(/ data-line="-?\d+"/g, "") ===
    b.outerHTML.replace(/ data-line="-?\d+"/g, "");
const shiftBy = (pages: Element[], by: number) => {
  if (!by) return;
  for (const p of pages) {
    for (const el of p.querySelectorAll<HTMLElement>("[data-line]")) {
      el.dataset.line = String(Number(el.dataset.line) + by);
    }
  }
};

// Lays out the dirty segments (key not on screen) as a queue of units,
// nearest the pages in view first, each from the cache when its key is there,
// else by its own Previewer in its own stage, and lands each among the live
// pages as it finishes. One Previewer's sheets serve every page (all are
// scoped alike); the others' come down. When a unit's sheets differ, or hold
// rules for one run's elements (PER_RUN), the book is laid out whole, and
// nothing is saved.
async function runRender(
  update: UpdateMessage,
  container: HTMLElement,
  cacheKey: string | null,
): Promise<PageProblem[]> {
  rendering = true;
  const t0 = performance.now();
  // What this render did, for its summary line (perf.ts).
  const did = {
    laid: 0,
    pages: 0,
    cached: 0,
    assembled: 0,
    inPlace: 0,
    requeued: 0,
    tail: "",
    whole: "",
  };
  // Cancelling rejects the race below and stops the queue ticking: Paged.js
  // finishes the page it is on and goes quiet, its promise dropped unsettled.
  let cancelled = false;
  const abort = Promise.withResolvers<never>();
  cancelCurrent = () => {
    cancelled = true;
    abort.reject(CANCELLED);
  };
  const tick = (cb: () => void) => {
    if (!cancelled) renderTick(cb);
  };
  scopeRenders();
  const sh = styleHash(update);
  // Same book CSS as the manifest's: its sheets and scope serve this render.
  const book = cacheKey !== null && manifest?.styleHash === sh
    ? manifest
    : null;
  // The manifest's pages are the ones on screen (a theme preview's aren't).
  let root = container.querySelector<HTMLElement>(
    ":scope > :not(.preview-stage)",
  );
  const shown = manifest && root?.dataset.scope === manifest.scope
    ? manifest
    : null;
  const was = new Map(shown?.segments.map((x) => [x.id, x]));
  // A segment's pages on screen, in order, marked as they land.
  const live = (id: string) => [
    ...container.querySelectorAll<HTMLElement>(
      `${LIVE_PAGE}[data-segment="${CSS.escape(id)}"]`,
    ),
  ];
  // `kept`: the first Previewer, whose sheets stay. `laying`: the one at
  // work. `copies`: the manifest's sheets, when every unit came from the
  // cache. `as`: keeps TS from narrowing these to null past the closures.
  let kept = null as { previewer: Previewer; styles: string[] } | null;
  let laying = null as Previewer | null;
  let whole = null as Previewer | null;
  let copies: Element[] = [];
  const keys = new Map<Segment, string>();
  const rows = new Map<string, CachedSegment>();
  try {
    const ornaments = { items: update.pageOrnaments, urls: update.imageUrls };
    if (book && cacheKey !== null && ornamentsOnly(update, container, book)) {
      await Promise.race([BookPageMap.loadOrnaments(ornaments), abort.promise])
        .catch(() => {});
      if (cancelled) return queuedUpdate ? queuedUpdate.done.promise : problems;
      const out = await reOrnament(
        update,
        container,
        book,
        cacheKey,
        ornaments,
      );
      measure("preview", t0, "ornaments only: nothing laid out");
      return out;
    }
    // The pages on screen keep their fonts until the first landing.
    setFontLinks(update.fontLinks, { keep: true });
    // pagedCss must go through the Previewer so Paged.js processes @page;
    // base + dom CSS ride along in the same sheet.
    const css = [update.baseCss, update.domCss, update.pagedCss].join("\n");
    const blobUrl = URL.createObjectURL(new Blob([css], { type: "text/css" }));
    // Each unit is laid out invisibly in the stage beside the live pages and
    // landed among them — the old pages stay on screen for the seconds
    // Paged.js takes, no white flash.
    const stage = document.createElement("div");
    stage.className = "preview-stage";
    stage.dataset.scope = book?.scope ??
      Math.random().toString(36).slice(2, 10);
    // app.css keys the progress message and the dimming on this attribute,
    // not on :has(> .preview-stage): Chrome re-evaluates :has() on every
    // node Paged.js inserts, which made a re-render twenty times slower.
    container.dataset.rendering = container.childElementCount
      ? "again"
      : "first";
    container.appendChild(stage);
    const clean = new Set<Segment>();
    for (const s of update.segments) {
      const key = keyOf(update, s, seed);
      keys.set(s, key);
      if (was.get(s.id)?.key === key && live(s.id).length) clean.add(s);
    }
    // With new CSS a cached segment needs this run's sheets, so one unit is
    // laid out regardless, and the first can't come from the cache: the
    // cheapest goes first.
    const cheapest = (ss: Segment[]) =>
      ss.reduce((a, b) => b.html.length < a.html.length ? b : a);
    if (!book && update.segments.length === clean.size && clean.size) {
      clean.delete(cheapest(update.segments));
    }
    const c = container.getBoundingClientRect();
    const near = (s: Segment) => {
      const p = live(s.id)[0];
      return p
        ? Math.abs(p.getBoundingClientRect().top - c.top)
        : Number.MAX_VALUE;
    };
    const queue: Unit[] = update.segments.filter((s) => !clean.has(s)).map((
      s,
    ) => ({ segment: s, from: -1, tail: null }));
    const dist = new Map(queue.map((u) => [u, near(u.segment)]));
    if (!book && queue.length) {
      dist.set(
        queue.find((u) => u.segment === cheapest(queue.map((u) => u.segment)))!,
        -1,
      );
    }
    queue.sort((a, b) => dist.get(a)! - dist.get(b)!);
    // The one segment edited, its pages up to the edit intact: the restart
    // page is the live page where the first changed block starts, and the
    // tail runs from there until a page ends where an old one did. A restart
    // page that opens mid-block opens the tail with that continuation as
    // Paged.js laid it, so the page lays out again as it did.
    const tailFor = async (s: Segment): Promise<Tail | null> => {
      const old = lastSegments.get(s.id);
      const w = was.get(s.id);
      const pages = live(s.id);
      if (!old || !w || !pages.length) return null;
      const olds = blocksOf(old.html);
      const news = blocksOf(s.html);
      let i = 0;
      while (i < olds.length && i < news.length && same(olds[i]!, news[i]!)) {
        i++;
      }
      const block = olds[Math.min(i, olds.length - 1)];
      if (!block) return null;
      const restart = pages.findIndex((p) =>
        p.querySelector(`[data-line="${lineOf(block)}"]:not([data-split-from])`)
      );
      if (restart < 1) return null;
      const first = pages[restart]!.querySelector(`.pagedjs_area ${TOP}`);
      const at = news[olds.findIndex((b) => lineOf(b) === lineOf(first))];
      const head = first?.hasAttribute("data-split-from")
        ? shiftLines(first.outerHTML, s.line - w.line)
          .replace(/ data-edit-hl=""/g, "")
        : undefined;
      const html = at && BookPageMap.tailOf(s.html, lineOf(at), head);
      const row = html && await loadCachedSegment(w.key);
      if (!html || !row) return null;
      // Blocks after the last changed one keep their text and move by the
      // edit's delta; only there can a page end where an old one did.
      let t = 0;
      while (
        t < Math.min(olds.length, news.length) - i &&
        same(olds[olds.length - 1 - t]!, news[news.length - 1 - t]!)
      ) t++;
      const settled = t ? lineOf(news[news.length - t]) : Infinity;
      const by = (lineOf(news.at(-1)) - lineOf(olds.at(-1))) || 0;
      const ends = pages.slice(restart).map((p) => BookPageMap.pageEnd(p));
      return {
        html,
        restart,
        q: -1,
        by,
        head: s.line - w.line,
        row,
        converges: (page) => {
          const end = BookPageMap.pageEnd(page);
          if (!end || end.line < settled) return -1;
          const k = ends.findIndex((e) =>
            e?.line === end.line - by && e.text === end.text
          );
          return k < 0 ? -1 : restart + k + 1;
        },
      };
    };
    if (queue.length === 1 && book && shown) {
      queue[0]!.tail = await tailFor(queue[0]!.segment);
    }
    // Units land one at a time only among this CSS's own pages, where each
    // takes its old pages' place. New sheets would restyle the pages waiting
    // to be laid out again; a book with nothing kept (a first build, a new
    // build id) would grow under the reader a chapter at a time; and pages
    // laid as one flow (no segment of their own) no unit could replace.
    const together = !book || !shown ||
      queue.length === update.segments.length ||
      container.querySelector(`${LIVE_PAGE}:not([data-segment])`) !== null;
    const pending: { unit: Unit; laid: Laid }[] = [];
    const times = new Map<Segment, number>();
    const landedIds = new Set([...clean].map((s) => s.id));
    let cur = seed; // the folios the units are laid under
    let landed = false;
    let assembled = false;
    let stuck = false;
    // A tail's Laid is the whole segment: its live pages before the restart
    // and from convergence on (the same elements), the tail's between.
    const layOut = async ({ segment: s, tail }: Unit): Promise<Laid> => {
      if (cancelled) throw CANCELLED;
      const key = keyOf(update, s, cur);
      keys.set(s, key);
      const row = !tail && cacheKey !== null && (book || kept) &&
        await loadCachedSegment(key);
      if (cancelled) throw CANCELLED;
      if (row) {
        const pages = pagesOf(row, s.line, (n) => update.imageUrls[n] ?? "");
        // Assembly checks each image's resolution.
        await Promise.all(
          pages.flatMap((p) => [...p.querySelectorAll("img")])
            .map((img) => img.decode().catch(() => {})),
        );
        if (cancelled) throw CANCELLED;
        did.cached++;
        const { facts, problems } = row;
        return { segment: s, pages, facts, problems, sheet: null };
      }
      // Scoped like the rest before Paged.js parses (ScopeSheets keeps it).
      const laidFrom = performance.now();
      const own = document.createElement("div");
      own.dataset.scope = stage.dataset.scope;
      stage.append(own);
      const previewer = laying = new Paged.Previewer({
        pageMap: { seed: cur, numbering: update.pageNumbering, segment: true },
      });
      // A tail ends at convergence as a cancel ends a render: its queue stops
      // ticking (Paged.js's stop() would start the flow over), its promise
      // is dropped unsettled, and the pages laid so far are taken.
      let q = -1;
      const converged = Promise.withResolvers<null>();
      previewer.chunker.q.tick = (cb) => {
        if (q < 0) tick(cb);
      };
      previewer.chunker.on("renderedPage", ({ element }) => {
        container.dataset.pagesLaid = String(
          Number(container.dataset.pagesLaid ?? 0) + 1,
        );
        if (tail && (q = tail.converges(element)) >= 0) converged.resolve(null);
      });
      const flow = await Promise.race([
        previewer.preview(tail?.html ?? s.html, [blobUrl], own),
        converged.promise,
      ]);
      if (cancelled) throw CANCELLED;
      laying = null;
      container.dataset.segmentsLaid = String(
        Number(container.dataset.segmentsLaid ?? 0) + 1,
      );
      const styles = sheetsOf(previewer);
      if (kept) previewer.polisher.destroy();
      else kept = { previewer, styles };
      if (
        styles.some((css) => PER_RUN.test(css)) ||
        styles.join("\n") !== kept.styles.join("\n")
      ) throw WHOLE;
      const pages = [
        ...(flow?.pagesArea ?? own).querySelectorAll(
          ".pagedjs_pages > .pagedjs_page",
        ),
      ];
      did.laid++;
      did.pages += pages.length;
      measure(
        `preview: lay out ${s.id}`,
        laidFrom,
        `${pages.length} pages${
          tail ? `, a tail from page ${tail.restart + 1}` : ""
        }`,
      );
      const { facts, problems } = flow
        ? flow.pageMapResult
        : { facts: pages.map((p) => BookPageMap.pageFacts(p)), problems: [] };
      // As laid out alone: landing renumbers and moves them next.
      const alone = tokenImages(
        shiftLines(pages.map((p) => p.outerHTML).join(""), -s.line),
        update.imageUrls,
      );
      const sheet = styles.join("\n");
      if (!tail) {
        if (cacheKey !== null) rows.set(key, { pages: alone, facts, problems });
        return { segment: s, pages, facts, problems, sheet };
      }
      const old = live(s.id);
      tail.q = q < 0 ? old.length : q;
      const { restart, row: had } = tail;
      did.tail = `tail of ${s.id}: from page ${restart + 1}, ${
        q < 0
          ? "never met the old pages, so laid to the end"
          : `met the old pages at ${q + 1}`
      }`;
      const splice = <T>(
        old: T[],
        mid: T[],
      ) => [...old.slice(0, restart), ...mid, ...old.slice(tail.q)];
      const on = (list: PageProblem[], by: number) =>
        list.map((p) => p.page === null ? p : { ...p, page: p.page + by });
      // The row's lines are relative to the segment: the old pages before
      // the restart stay as they are, those after move by the edit's delta
      // less the segment's own.
      const olds = [...templateOf(had.pages).content.children]
        .map((p, i) =>
          i < restart
            ? p.outerHTML
            : shiftLines(p.outerHTML, tail.by - tail.head)
        );
      rows.set(key, {
        pages: splice(olds, [alone]).join(""),
        facts: splice(had.facts, facts),
        problems: [
          ...had.problems.filter((p) => p.page === null || p.page <= restart),
          ...on(problems, restart),
          ...on(
            had.problems.filter((p) => p.page !== null && p.page > tail.q),
            pages.length - (tail.q - restart),
          ),
        ],
      });
      return {
        segment: s,
        pages: splice(old, pages),
        facts: splice(old.map((p) => BookPageMap.pageFacts(p)), facts),
        problems: on(problems, restart),
        sheet,
      };
    };
    // The book's parts in order: a unit's pages, else the segment's live ones.
    // Until every segment has landed, what a part reads may be on no page
    // yet, so no part reads.
    const partsOf = (laid: Laid[]): Laid[] => {
      const partial = landedIds.size < update.segments.length;
      const of = (s: Segment) => partial ? { ...s, reads: [] } : s;
      return update.segments.flatMap((s) => {
        const own = laid.find((l) => l.segment === s);
        if (own) return [{ ...own, segment: of(s) }];
        const pages = live(s.id);
        return pages.length
          ? [{
            segment: of(s),
            pages,
            facts: pages.map((p) => BookPageMap.pageFacts(p)),
            problems: [],
            sheet: null,
          }]
          : [];
      });
    };
    // The pages on screen are this update's: its segments in order, numbered
    // and ornamented alike. Otherwise one assembly is owed.
    const exact = () =>
      shown !== null &&
      JSON.stringify(update.pageNumbering) ===
        JSON.stringify(shown.pageNumbering) &&
      sameOrnaments(update, shown) &&
      [
          ...new Set(
            [...container.querySelectorAll<HTMLElement>(LIVE_PAGE)]
              .flatMap((p) => p.dataset.segment ?? []),
          ),
        ].join("\x1f") === update.segments.map((s) => s.id).join("\x1f");
    // Folios moved: the segments that print one go again, each at most three
    // times, as settleSegments does.
    const requeue = (next: Seed) => {
      const before = cur;
      cur = next;
      if (BookPageMap.sameSeed(before, next)) return;
      for (const s of update.segments) {
        if (
          !s.reads.some((id) => before[id] !== next[id]) ||
          queue.some((u) => u.segment === s)
        ) continue;
        if ((times.get(s) ?? 0) >= 3) {
          stuck = true;
          continue;
        }
        queue.push({ segment: s, from: -1, tail: null });
        did.requeued++;
      }
    };
    // The first landing: the old sheets, fonts and scope belong to the pages
    // that go now; the pages kept move their lines by the edit's delta.
    const arrive = () => {
      landed = true;
      if (!root) {
        root = document.createElement("div");
        const area = document.createElement("div");
        area.className = "pagedjs_pages";
        root.append(area);
        container.prepend(root);
      }
      root.dataset.scope = stage.dataset.scope;
      if (!kept) copies = addStyles(book!.styles);
      livePreviewer?.polisher.destroy();
      for (const el of restoredStyles) el.remove();
      livePreviewer = kept?.previewer ?? null;
      restoredStyles = copies;
      setFontLinks(update.fontLinks);
      for (const s of clean) {
        shiftBy(live(s.id), s.line - (was.get(s.id)?.line ?? s.line));
      }
    };
    // Lands units on screen: one that lays out to as many pages with the
    // same facts keeps its pages' numbers, sides and folios, and no other
    // page can move, so only its text changes; otherwise every page is
    // assembled again. Returns the folios on screen.
    const land = (batch: { unit: Unit; laid: Laid }[]): Seed => {
      if (!landed) arrive();
      const area = root!.querySelector<HTMLElement>(".pagedjs_pages")!;
      for (const { unit, laid } of batch) {
        const old = live(unit.segment.id);
        for (const p of laid.pages) {
          p.setAttribute("data-segment", unit.segment.id);
        }
        landedIds.add(unit.segment.id);
        for (const p of [...old, ...laid.pages]) {
          p.removeAttribute("data-stale");
        }
        // The pages kept around a tail hold lines the edit moved.
        if (unit.tail) {
          shiftBy(old.slice(0, unit.tail.restart), unit.tail.head);
          shiftBy(old.slice(unit.tail.q), unit.tail.by);
        }
      }
      const one = batch.length === 1 ? batch[0] : undefined;
      const old = one ? live(one.unit.segment.id) : [];
      let next = cur;
      if (
        one && one.unit.from >= 0 && (assembled || exact()) &&
        JSON.stringify(one.laid.facts) ===
          JSON.stringify(old.map((p) => BookPageMap.pageFacts(p)))
      ) {
        did.inPlace++;
        const n = one.unit.from + 1;
        const on = (list: PageProblem[]) =>
          list.map((p) => p.page === null ? p : { ...p, page: p.page - 1 + n });
        // A relaid segment can change which pages hold a section's continuation.
        old.forEach((p, i) => {
          if (one.laid.pages[i] === p) return; // kept around a tail
          BookPageMap.replaceArea(p, one.laid.pages[i]!);
          BookPageMap.setOrnaments(p, ornaments);
        });
        // Its pages' own problems, as a plan of it alone reports them.
        const own = BookPageMap.planAssembly([{
          opens: "page",
          facts: one.laid.facts,
          problems: one.laid.problems,
          ids: [],
          reads: [],
        }], update.pageNumbering).problems;
        problems = [
          ...problems.filter((p) =>
            p.page === null || p.page < n || p.page >= n + old.length
          ),
          ...on(own),
          ...BookPageMap.pageProblems(old, n),
        ];
      } else {
        const from = performance.now();
        const r = BookPageMap.assemble(
          partsOf(batch.map((b) => b.laid)),
          update.pageNumbering,
          area,
          kept?.previewer.chunker.pageTemplate ??
            templateOf(book!.pageTemplate),
          ornaments,
        );
        area.style.setProperty("--pagedjs-page-count", String(r.map.length));
        measure("preview: assemble", from, `${r.map.length} pages`);
        did.assembled++;
        assembled = true;
        ({ problems, map } = r);
        next = r.seed;
      }
      seed = next;
      // The units' own stages: their pages are landed now.
      stage.replaceChildren();
      fitPreview(container);
      lastSegments = new Map(update.segments.flatMap((s) => {
        const seg = landedIds.has(s.id) || clean.has(s)
          ? s
          : lastSegments.get(s.id);
        return seg ? [[s.id, seg] as const] : [];
      }));
      if (cacheKey !== null) {
        const render: CachedRender = {
          styleHash: sh,
          bookTitle: update.bookTitle,
          scope: root!.dataset.scope!,
          styles: kept?.styles ?? book!.styles,
          pageTemplate: kept?.previewer.chunker.pageTemplate.innerHTML ??
            book!.pageTemplate,
          fontLinks: update.fontLinks,
          pageNumbering: update.pageNumbering,
          ornaments: update.pageOrnaments,
          seed,
          problems,
          segments: update.segments.flatMap((s) => {
            if (landedIds.has(s.id)) {
              return [{
                id: s.id,
                key: keys.get(s)!,
                line: s.line,
                opens: s.opens,
                ids: s.ids,
              }];
            }
            const w = was.get(s.id);
            return w ? [w] : [];
          }),
        };
        manifest = render;
        // fire-and-forget: never throws, and the render shouldn't wait on it
        const saving = performance.now();
        const n = rows.size;
        void saveCachedRender(cacheKey, render, new Map(rows)).then(() =>
          measure("preview: save to cache", saving, `${n} segments`)
        );
        rows.clear();
      }
      return next;
    };
    const work = async () => {
      for (;;) {
        const unit = queue.shift();
        if (!unit) {
          if (pending.length) requeue(land(pending.splice(0)));
          else if (!assembled && !exact()) requeue(land([]));
          else break;
          continue;
        }
        times.set(unit.segment, (times.get(unit.segment) ?? 0) + 1);
        const first = live(unit.segment.id)[0];
        unit.from = first
          ? [...container.querySelectorAll(LIVE_PAGE)].indexOf(first)
          : -1;
        const laid = await layOut(unit);
        if (together && !landed) {
          const again = pending.findIndex((p) =>
            p.unit.segment === unit.segment
          );
          if (again !== -1) {
            for (const p of pending[again]!.laid.pages) p.remove();
            pending.splice(again, 1);
          }
          pending.push({ unit, laid });
          requeue(
            BookPageMap.planAssembly(
              partsOf(pending.map((p) => p.laid)).map((l) => ({
                opens: l.segment.opens,
                facts: l.facts,
                problems: l.problems,
                ids: l.segment.ids,
                reads: l.segment.reads,
              })),
              update.pageNumbering,
            ).seed,
          );
        } else requeue(land([{ unit, laid }]));
      }
      if (!landed) arrive();
      if (stuck) {
        problems = [...problems, {
          page: null,
          message: "no fixed point after 3 passes",
        }];
      }
    };
    let result: RenderResult & { passes: number } | null = null;
    let segmented = false;
    try {
      const waited = performance.now();
      await Promise.race([
        Promise.all([fontSheets(), BookPageMap.loadOrnaments(ornaments)]),
        abort.promise,
      ]);
      measure("preview: wait for fonts", waited, undefined, 16);
      if (update.segments.length) {
        segmented = await Promise.race([
          work().then(
            () => true,
            (err) => {
              if (err !== WHOLE) return Promise.reject(err);
              did.whole = "segments' sheets differ or hold per-run rules";
              return false;
            },
          ),
          abort.promise,
        ]);
      }
      if (!segmented) {
        if (kept && kept.previewer !== livePreviewer) {
          kept.previewer.polisher.destroy();
        }
        kept = null;
        stage.replaceChildren();
        // Each pass renders into the stage; a pass that didn't settle leaves
        // its pages and sheets behind for the next one to clear.
        result = await Promise.race([
          BookPageMap.settle(async (passSeed) => {
            if (cancelled) throw CANCELLED; // no sheets for a pass nobody wants
            if (whole) {
              whole.polisher.destroy();
              stage.replaceChildren();
            }
            whole = new Paged.Previewer({
              pageMap: {
                seed: passSeed,
                numbering: update.pageNumbering,
                ornaments,
              },
            });
            whole.chunker.q.tick = tick;
            return (await whole.preview(update.html, [blobUrl], stage))
              .pageMapResult;
          }, seed),
          abort.promise,
        ]);
      }
    } catch (err) {
      for (const p of [laying, whole]) p?.polisher.destroy();
      if (kept && kept.previewer !== livePreviewer) {
        kept.previewer.polisher.destroy();
      }
      stage.remove();
      URL.revokeObjectURL(blobUrl);
      if (err === CANCELLED) {
        measure(
          "preview",
          t0,
          `cancelled for a newer update, after ${did.laid} segments laid out`,
        );
      }
      // Whoever waited on this render gets the outcome of the one replacing it.
      if (err === CANCELLED && queuedUpdate) return queuedUpdate.done.promise;
      if (err === CANCELLED) return problems; // a restore took the screen
      throw err;
    }
    if (result) {
      // A copy: removing from the live collection would skip every other one.
      for (const old of [...container.children]) {
        if (old !== stage) old.remove();
      }
      // The old sheets and fonts belong to the pages that just went away.
      livePreviewer?.polisher.destroy();
      for (const el of restoredStyles) el.remove();
      restoredStyles = [];
      setFontLinks(update.fontLinks);
      livePreviewer = whole;
      stage.className = "";
      fitPreview(container);
      ({ seed, problems, map } = result);
      lastSegments = new Map();
    } else {
      // A Previewer that came after cached units: its sheets take over from
      // the manifest's copies.
      if (kept && kept.previewer !== livePreviewer) {
        for (const el of restoredStyles) el.remove();
        restoredStyles = [];
        livePreviewer = kept.previewer;
      }
      stage.remove();
    }
    if (currentBlobUrl) URL.revokeObjectURL(currentBlobUrl);
    currentBlobUrl = blobUrl;
    // The pages on screen, named under the seed they settled on.
    if (!queuedUpdate) targetHash = targetOf(update, seed);
    measure(
      "preview",
      t0,
      result
        ? `whole book in ${result.passes} pass${
          result.passes === 1 ? "" : "es"
        }, ${map.length} pages${
          did.whole
            ? ` (${did.whole})`
            : update.segments.length
            ? ""
            : " (no segments)"
        }`
        : [
          `${update.segments.length} segments: ${did.laid} laid out by Paged.js (${did.pages} pages)`,
          `${did.cached} from the cache`,
          `${clean.size} kept on screen`,
          did.tail,
          did.requeued && `${did.requeued} laid again for moved page numbers`,
          `${did.inPlace} landed in place, ${did.assembled} full assemblies`,
        ].filter(Boolean).join("; "),
    );
    return problems;
  } finally {
    rendering = false;
    cancelCurrent = null;
    delete container.dataset.rendering;
    if (queuedUpdate) {
      const next = queuedUpdate;
      queuedUpdate = null;
      // targetHash is already the queued update's hash; clear it so the
      // sameness check doesn't skip the very render it was set for.
      targetHash = null;
      renderPreview(next.update, next.container, next.cacheKey).then(
        next.done.resolve,
        next.done.reject,
      );
    }
  }
}

/** A book's cached render, with this session's URL for each image it shows. */
export interface CachedBook {
  render: CachedRender;
  segments: CachedSegment[];
  imageUrl(name: string): string;
}

// Drops the render under way or queued and the sheets of the pages on screen;
// returns the queued render's waiters, for the caller to answer.
function dropScreen(): PromiseWithResolvers<PageProblem[]> | undefined {
  const dropped = queuedUpdate;
  queuedUpdate = null;
  cancelCurrent?.();
  livePreviewer?.polisher.destroy();
  livePreviewer = null;
  for (const el of restoredStyles) el.remove();
  restoredStyles = [];
  pending = null;
  return dropped?.done;
}

// Put a cached render on screen without Paged.js: every segment's pages,
// assembled, plus the sheets Paged.js had inserted for them. targetHash is set
// so the first WebSocket update, which carries the same content, is skipped.
// A render under way or queued is dropped, and the sheets of the pages it
// replaces come down. `imageUrl`: this session's URL for an image file.
export function restoreCachedRender(
  cached: { render: CachedRender; segments: CachedSegment[] },
  container: HTMLElement,
  imageUrl: (name: string) => string,
): void {
  const { render } = cached;
  const dropped = dropScreen();
  setFontLinks(render.fontLinks);
  if (render.bookTitle !== undefined) setBookTitle(render.bookTitle);
  restoredStyles = addStyles(render.styles);
  const root = document.createElement("div");
  root.dataset.scope = render.scope;
  const area = document.createElement("div");
  area.className = "pagedjs_pages";
  root.append(area);
  container.replaceChildren(root);
  const laid = render.segments.map((s, i): Laid => {
    const row = cached.segments[i]!;
    const pages = pagesOf(row, s.line, imageUrl);
    for (const p of pages) p.setAttribute("data-segment", s.id);
    return {
      segment: { ...s, html: "", reads: [] },
      pages,
      facts: row.facts,
      problems: row.problems,
      sheet: null,
    };
  });
  const r = BookPageMap.assemble(
    laid,
    render.pageNumbering,
    area,
    templateOf(render.pageTemplate),
    render.ornaments && {
      items: render.ornaments,
      urls: Object.fromEntries(
        Object.values(render.ornaments).flat().flatMap((o) =>
          o.file ? [[o.file, imageUrl(o.file)]] : []
        ),
      ),
    },
  );
  area.style.setProperty("--pagedjs-page-count", String(r.map.length));
  manifest = render;
  targetHash = target(
    render.styleHash,
    render.segments.map((s) => s.key),
    render.pageNumbering,
    render.ornaments,
  );
  // The saved problems: these images haven't loaded, so assembly can't
  // judge them.
  ({ seed, problems } = render);
  map = r.map;
  lastSegments = new Map();
  fitPreview(container);
  dropped?.resolve(problems);
}

/** No pages: nothing to show until the next render. */
export function clearPreview(container: HTMLElement): void {
  const dropped = dropScreen();
  container.replaceChildren();
  targetHash = null;
  seed = {};
  problems = [];
  map = [];
  lastSegments = new Map();
  dropped?.resolve(problems);
}

// The book's font links, as `html` lists them. A link already in the page
// stays put rather than load again; `keep` leaves the ones `html` doesn't list.
export function setFontLinks(html: string, { keep = false } = {}): void {
  const key = (l: Element) =>
    `${l.getAttribute("rel")} ${l.getAttribute("href")}`;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const want = new Map(
    [...tpl.content.querySelectorAll("link")].map((l) => [key(l), l]),
  );
  for (const el of document.querySelectorAll("link[data-book-font]")) {
    if (!want.delete(key(el)) && !keep) el.remove();
  }
  for (const link of want.values()) {
    link.setAttribute("data-book-font", "");
    linkSettled.set(
      link,
      new Promise((done) => {
        link.addEventListener("load", done, { once: true });
        link.addEventListener("error", done, { once: true });
      }),
    );
    document.head.appendChild(link);
  }
}

// Scroll the preview pane to a rendered section anchor (renderer id formats:
// "<slug>" for parts/chapters, "matter-<type>[-<label>]" for matter blocks).
// Duplicate slugs resolve to the first occurrence, per spec §3.2.4.
export function scrollPreviewTo(
  anchorId: string,
  container: HTMLElement,
): void {
  const el = container.querySelector(`#${CSS.escape(anchorId)}`);
  // Scroll the page, not the element: the section start is the page start,
  // and instant scroll can't be raced by the next Paged.js re-render.
  (el?.closest(".pagedjs_page") ?? el)?.scrollIntoView({
    block: "start",
    behavior: "auto",
  });
}

// Follow the cursor (spec §7.3): outline the rendered block the editor's line
// is part of — the nearest `data-line` at or above it, every fragment of it
// when a page break splits it — and keep it in view. null clears the outline.
export function markEdited(container: HTMLElement, line: number | null): void {
  for (const el of container.querySelectorAll("[data-edit-hl]")) {
    el.removeAttribute("data-edit-hl");
  }
  if (line === null) return;
  const hits = blocksAt(container, line);
  for (const el of hits) el.setAttribute("data-edit-hl", "");
  // By hand, not scrollIntoView: the pages are CSS-zoomed (fitPreview), and
  // Chrome scrolls a zoomed element to the wrong place.
  const r = hits[0]?.getBoundingClientRect();
  const c = container.getBoundingClientRect();
  if (!r) return;
  if (r.top < c.top || r.height > c.height) {
    container.scrollTop += r.top - c.top - 24;
  } else if (r.bottom > c.bottom) {
    container.scrollTop += r.bottom - c.bottom + 24;
  }
}

// Spec §7.6: an edit can move only the pages from its own to its chapter's
// end, so only those dim. With no page holding the line, the whole preview
// dims.
export function staleFrom(container: HTMLElement, line: number): void {
  const pages = [...container.querySelectorAll<HTMLElement>(LIVE_PAGE)];
  const hit = blocksAt(container, line)[0]?.closest(".pagedjs_page");
  const from = hit ? pages.indexOf(hit as HTMLElement) : -1;
  if (from < 0) {
    container.dataset.stale = "";
    return;
  }
  for (let i = from; pages[i]; i++) {
    if (i > from && pages[i]!.querySelector(OPENER)) break;
    pages[i]!.dataset.stale = "";
  }
}

// The live block the editor's line is part of: the nearest `data-line` at
// or above it, every fragment of it when a page break splits it.
function blocksAt(container: HTMLElement, line: number): Element[] {
  const live = [...container.querySelectorAll(`${LIVE_PAGE} [data-line]`)];
  const best = Math.max(0, ...live.map(lineOf).filter((n) => n <= line));
  return best ? live.filter((el) => lineOf(el) === best) : [];
}

export function clearStale(container: HTMLElement): void {
  delete container.dataset.stale;
  for (const p of container.querySelectorAll("[data-stale]")) {
    p.removeAttribute("data-stale");
  }
}

// The app's mode (spec §7.1): what the middle column edits.
export type Mode = "write" | "style" | "publish";

// The stylable node at or above `target` and its catalog key: matchKey picks
// the entry from the target's class+tag chain, closest() finds the node its
// selector matched. Nothing inside a staged (half-rendered) preview. Page
// furniture (folios, running heads) has no source line, so it always styles.
// Inspect (inspect.ts) names what it points at the same way.
export function resolveStyle(
  target: Element | null,
  container: HTMLElement,
  catalog: StyleEntry[],
): { key: string; el: Element; furniture: boolean } | null {
  if (!target || target.closest(".preview-stage")) return null;
  const key = matchKey(
    chainOf(target, container).map((c) => c.classes),
    catalog,
  );
  const entry = catalog.find((e) => e.key === key);
  const el = entry && target.closest(entry.selector);
  if (!entry || !el || !container.contains(el)) return null;
  const furniture = entry.section === "numbering" ||
    entry.section === "running";
  return { key: entry.key, el, furniture };
}

function chainOf(
  target: Element,
  container: HTMLElement,
): Array<{ el: Element; classes: string[] }> {
  const chain = [];
  for (
    let el: Element | null = target;
    el && el !== container;
    el = el.parentElement
  ) {
    chain.push({ el, classes: [...el.classList, el.localName] }); // tag last: matches `.bml p`
  }
  return chain;
}

// Every style under a click, outermost first, for the panel's crumb.
export function stylePath(
  target: Element,
  container: HTMLElement,
  catalog: StyleEntry[],
): StyleStep[] {
  const chain = chainOf(target, container);
  return matchPath(chain.map((c) => c.classes), catalog).map((m) => ({
    key: m.key,
    el: chain[m.depth]!.el,
  }));
}

// Where a click on the pages goes (spec §7.4): in Style, to the clicked
// element's style; in Write, to its manuscript line (the nearest rendered
// block's data-line), and on an empty illustration placeholder then to
// `addImage` with its slug (no file: the app opens the picker). A file dropped
// on a placeholder in Write goes to `addImage` too (spec §7.6). Furniture
// always goes to its style. A styled node is outlined until the next pick or
// re-render; consumed clicks don't let the TOC's links navigate. `catalog` is
// read per click — `is:` entries change with the metadata. While Inspect is on
// (`inspecting`), clicks are its own and nothing here runs.
export function installPreviewClicks(
  container: HTMLElement,
  catalog: () => StyleEntry[],
  on: {
    mode(): Mode;
    style(key: string, path: StyleStep[]): void;
    ornament?(part: string): void;
    source(line: number): void;
    addImage?(slug: string, file?: File): void;
    inspecting(): boolean;
  },
): void {
  // The slug of the live placeholder at or above `target`, in Write only.
  const placeholder = (target: EventTarget | null) => {
    if (on.mode() !== "write" || !(target instanceof Element)) return;
    if (target.closest(".preview-stage")) return;
    return target.closest<HTMLElement>(".illustration-placeholder")?.dataset
      .slug;
  };
  container.addEventListener("dragover", (e) => {
    if (!on.addImage || !placeholder(e.target)) return;
    if (![...e.dataTransfer?.types ?? []].includes("Files")) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
  });
  container.addEventListener("drop", (e) => {
    const slug = placeholder(e.target);
    const file = e.dataTransfer?.files[0];
    if (!on.addImage || !slug || !file) return;
    e.preventDefault();
    on.addImage(slug, file);
  });
  container.addEventListener("click", (e) => {
    if (on.inspecting()) return;
    const target = e.target as Element | null;
    const mode = on.mode();
    const ornament = target?.closest<HTMLElement>(".page-ornament");
    if (ornament && on.ornament) {
      e.preventDefault();
      on.ornament(ornamentPart(ornament.dataset.type ?? ""));
      return;
    }
    const hit = resolveStyle(target, container, catalog());
    if (hit && (hit.furniture || mode === "style")) {
      e.preventDefault();
      container.querySelector("[data-style-selected]")?.removeAttribute(
        "data-style-selected",
      );
      hit.el.setAttribute("data-style-selected", "");
      on.style(hit.key, stylePath(target!, container, catalog()));
      return;
    }
    if (mode !== "write" || target?.closest(".preview-stage")) return;
    const line = Number(
      target?.closest("[data-line]")?.getAttribute("data-line"),
    );
    if (!line) return;
    e.preventDefault();
    on.source(line);
    const slug = placeholder(target);
    if (slug) on.addImage?.(slug);
  });
}

// Hover outline (spec R3): the node a click would style, once per frame —
// everywhere in Style, only furniture in Write; nothing while Inspect is on.
// A re-render replaces the nodes, which takes the attribute with them.
export function installStyleHover(
  container: HTMLElement,
  catalog: () => StyleEntry[],
  mode: () => Mode,
  inspecting: () => boolean,
): void {
  let raf = 0;
  let pointed: Element | null = null;
  let hovered: Element | null = null;
  const set = (el: Element | null) => {
    if (el === hovered) return;
    hovered?.removeAttribute("data-style-hover");
    hovered = el;
    el?.setAttribute("data-style-hover", "");
  };
  container.addEventListener("mousemove", (e) => {
    pointed = e.target as Element | null;
    raf ||= requestAnimationFrame(() => {
      raf = 0;
      const hit = inspecting()
        ? null
        : resolveStyle(pointed, container, catalog());
      set(hit && (hit.furniture || mode() === "style") ? hit.el : null);
    });
  }, { passive: true });
  container.addEventListener("mouseleave", () => {
    cancelAnimationFrame(raf);
    raf = 0;
    set(null);
  });
}

// The panel's view of the preview (spec R3): the pages an entry appears on,
// outlining every match, scrolling from one to the next.
export function previewLink(
  container: HTMLElement,
  catalog: () => StyleEntry[],
): PreviewLink {
  let step: { key: string; el: Element; i: number } | null = null;
  const matches = (key: string): Element[] => {
    const entry = catalog().find((e) => e.key === key);
    if (!entry) return [];
    const margin = entry.section === "numbering" ||
      entry.section === "running";
    return [...container.querySelectorAll(entry.selector)].filter((el) =>
      !el.closest(".preview-stage") && (!margin || marginShows(el))
    );
  };
  // Page counts hold until the pages they were counted on are replaced (a
  // re-render or a cache restore disconnects the first live page).
  const counts = new Map<string, number>();
  let countedOn: Element | null = null;
  const firstPage = () =>
    [...container.querySelectorAll(".pagedjs_page")].find((p) =>
      !p.closest(".preview-stage")
    ) ?? null;
  const pages = () => [...container.querySelectorAll<HTMLElement>(
    ":scope > :not(.preview-stage) .pagedjs_page",
  )];
  return {
    pages,
    pageCount: () => pages().length,
    endsWithColophon: () =>
      pages().at(-1)?.querySelector(".matter-colophon") != null,
    pagesFor(key) {
      if (!countedOn?.isConnected) {
        counts.clear();
        countedOn = firstPage();
      }
      let n = counts.get(key);
      if (n === undefined) {
        n = new Set(matches(key).map((el) => el.closest(".pagedjs_page")))
          .size;
        if (countedOn) counts.set(key, n); // nothing paginated yet: don't keep
      }
      return n;
    },
    highlight(key, on) {
      for (const el of matches(key)) el.toggleAttribute("data-style-hl", on);
    },
    // Steps through the matches, wrapping; a new key, or a re-render (which
    // disconnects the last revealed node), starts again from the first.
    reveal(key) {
      const all = matches(key);
      const i = step?.key === key && step.el.isConnected
        ? (step.i + 1) % all.length
        : 0;
      const el = all[i];
      step = el ? { key, el, i } : null;
      (el?.closest(".pagedjs_page") ?? el)?.scrollIntoView({
        block: "start",
        behavior: "auto",
      });
    },
  };
}

// A margin box's text is CSS-generated (Paged.js puts the @page content on
// its .pagedjs_margin-content::after, fed by --folio and friends), so
// "non-empty" means that content is more than empty strings.
export function marginShows(box: Element): boolean {
  const inner = box.querySelector(".pagedjs_margin-content");
  if (!inner || !box.classList.contains("hasContent")) return false;
  const content = getComputedStyle(inner, "::after").content;
  return content !== "none" && content !== "normal" &&
    content.replace(/["\s]/g, "") !== "";
}

// Where each printed page begins in the manuscript (design-language.md §8.1
// page turns), 1-based lines, read from the live pages of the last layout.
// `page` is its printed folio ("vii", "12"), as numbered even when hidden.
export interface PageTurn {
  line: number;
  page: string;
}
export function pageTurns(container: HTMLElement): PageTurn[] {
  const out: PageTurn[] = [];
  let last = 0;
  for (
    const p of container.querySelectorAll<HTMLElement>(
      ":scope > :not(.preview-stage) .pagedjs_page",
    )
  ) {
    // The first leaf block on the page: a section's own data-line is its
    // opening, not where this page starts. A block split across pages keeps
    // its data-line on the continuation, so the turn lands on that block.
    // ponytail: block granularity, not the exact line where the page breaks.
    const line = Number(
      p.querySelector("[data-line]:not(:has([data-line]))")
        ?.getAttribute("data-line"),
    );
    const page = p.dataset.folio;
    // One turn per line: the first page that begins in it.
    if (!(line > last)) continue;
    last = line;
    if (page) out.push({ line, page });
  }
  return out;
}

// The live pages and the index of the one nearest the pane's vertical centre
// (the first of a spread, on a tie); -1 when there are none.
function nearestPage(
  container: HTMLElement,
): { pages: HTMLElement[]; at: number } {
  const pages = [...container.querySelectorAll<HTMLElement>(LIVE_PAGE)];
  const mid = container.getBoundingClientRect().top +
    container.clientHeight / 2;
  let at = -1;
  let bestDist = Infinity;
  pages.forEach((p, i) => {
    const r = p.getBoundingClientRect();
    const d = Math.abs((r.top + r.bottom) / 2 - mid);
    if (d < bestDist) [at, bestDist] = [i, d];
  });
  return { pages, at };
}

// "Page 12 of 208" for the footer: the page nearest the pane's vertical
// centre, refreshed on scroll and after each render.
export function installPageIndicator(
  container: HTMLElement,
  out: HTMLElement,
): () => void {
  let raf = 0;
  const update = () => {
    raf = 0;
    const { pages, at } = nearestPage(container);
    out.textContent = pages[at]
      ? `Page ${pages[at].dataset.pageNumber ?? "?"} of ${pages.length}`
      : "";
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  container.addEventListener("scroll", schedule, { passive: true });
  return schedule;
}

// Where a chapter or part begins: the fragment with its id, not a split
// continuation (folios.js's `opener`).
const OPENER = ".chapter:not([data-split-from]), .part:not([data-split-from])";

// The next or previous page, or page holding a chapter or part opening, from
// the one the indicator names. Pages sit in spreads, so a step leaves the
// current row: next page from a spread is the next spread.
export function stepPreview(
  container: HTMLElement,
  dir: 1 | -1,
  unit: "page" | "chapter",
): void {
  const { pages, at } = nearestPage(container);
  const here = pages[at];
  if (!here) return;
  const top = here.offsetTop;
  let i = at;
  while (pages[i]?.offsetTop === top) i += dir;
  if (unit === "chapter") {
    while (pages[i] && !pages[i]!.querySelector(OPENER)) i += dir;
  }
  const p = pages[i];
  if (!p) return;
  // By hand, not scrollIntoView (see markEdited). A page shorter than the
  // pane is centred, so it is the one the indicator then names; a taller one
  // shows its top.
  const r = p.getBoundingClientRect();
  const c = container.getBoundingClientRect();
  const h = container.clientHeight;
  container.scrollTop += r.top - c.top -
    (r.height < h ? (h - r.height) / 2 : 16);
}

// Fit a full spread (two pages + gap) to the pane width via CSS zoom, never
// upscaling past 1:1. Called after each render and on pane resize. This is
// 100%; the reader's zoom (preview-zoom.ts, --preview-user) multiplies it.
const SPREAD_GAP = 8;
const PANE_PADDING = 48; // 2×16px pane padding + slack so the spread never wraps
export function fitPreview(container: HTMLElement): void {
  const pages = container.querySelector<HTMLElement>(".pagedjs_pages");
  const page = pages?.querySelector<HTMLElement>(".pagedjs_page");
  if (!pages || !page) return;
  // Computed width is the unzoomed CSS length, so measuring is zoom-independent.
  const spread = 2 * parseFloat(getComputedStyle(page).width) + SPREAD_GAP;
  const k = Math.min(1, (container.clientWidth - PANE_PADDING) / spread);
  // Set on the container (not .pagedjs_pages, which Paged.js recreates) so the
  // zoom survives re-renders and pages don't flash at 1:1 mid-render. app.css
  // applies it to the live pages, and to each finished page of a staged render.
  container.style.setProperty("--preview-fit", k.toFixed(3));
}

// The book's paper stock (`page.paper`, design-language.md §2.5) on the live
// pages only: print clears the page background, so sheets and PDFs stay white.
// A value that isn't a color leaves the default stock, not a see-through page.
export function setPaperStock(color: string | undefined): void {
  const preview = document.getElementById("preview")!;
  if (color && CSS.supports("color", color)) {
    preview.style.setProperty("--stock", color);
  } else preview.style.removeProperty("--stock");
}
