// web/src/preview.ts — the preview's pages, laid out by the layout frame
// (layout-frame.ts) and landed here, + font links (spec §7.6).
import type { ServerMessage } from "../../server/pipeline.ts";
import type { PageNumberingConfig } from "../../metadata/css-generator.ts";
import type { PageOrnaments } from "../../metadata/ornaments.ts";
import type { Metadata } from "../../metadata/types.ts";
import { CANCELLED, LayoutFrame } from "./layout-frame.ts";
import type { LayResult, OrnamentConfig } from "./layout-protocol.ts";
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
  segmentKey,
  segmentStyleHash,
  shiftLines,
  styleHash,
  tokenImages,
  untokenImages,
} from "./preview-cache.ts";
import { scopeSheet } from "./scope-css.ts";
import { BookModel, movePages, type PageInfo } from "./book-model.ts";
import {
  idbStore,
  memoryStore,
  type PageStore,
  type SegmentRow,
  type Write,
} from "./page-store.ts";
import { exposeModel, measure } from "./perf.ts";
import { fullView, LIVE_PAGE, type PreviewView } from "./preview-view.ts";
import { furniturePages, pagesMatching, parsePages } from "./page-search.ts";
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
// renderer/folios.js, imported by app.ts.
declare const BookPageMap: {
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
  fillPage(
    page: Element,
    entry: PageEntry,
    numbering: PageNumberingConfig,
    ornaments?: OrnamentConfig,
    opens?: Segment["opens"],
  ): void;
  blankPage(pageTemplate: HTMLTemplateElement, like?: Element): Element;
  setOrnaments(page: Element, config: OrnamentConfig): void;
  loadOrnaments(config: OrnamentConfig): Promise<void>;
  replaceArea(live: Element, laid: Element): void;
  pageProblems(pages: Element[], first: number): PageProblem[];
  pageFacts(page: Element): PageFacts;
  tailOf(html: string, line: number, head?: string): string | null;
};

export type UpdateMessage = Extract<ServerMessage, { type: "update" }>;

const frame = new LayoutFrame();
let rendering = false;
// Abandons the render under way: a newer update has made it pointless.
let cancelCurrent: (() => void) | null = null;
// Thrown by a segment's layout when the book must be laid out whole.
const WHOLE = Symbol("lay the book out whole");
// What the render on screen or being produced for it is of (`target`); every
// accepted call sets it synchronously, so a queued render can't be skipped as
// "same".
let targetHash: string | null = null;
// The sheets of the pages on screen.
let liveStyles: Element[] = [];
// The book's cache manifest as last saved or restored. A render of the book
// in the same styles takes its scope, so the sheets it names apply to the
// pages of the segments found in the cache.
let manifest: CachedRender | null = null;
// The on-screen render's anchor folios seed the next render, so it usually
// settles in one pass.
let seed: Seed = {};
let problems: PageProblem[] = [];
// The pages on screen. BookPageMap is a global folios.js sets, so it is
// looked up per plan.
const model = new BookModel((parts, numbering) =>
  BookPageMap.planAssembly(parts, numbering)
);

export function bookModel(): BookModel {
  return model;
}
exposeModel(bookModel);

// A book laid out as one flow is one segment of the model.
const WHOLE_KEY = "whole";
const WHOLE_SEGMENT: Omit<Segment, "line"> = {
  id: WHOLE_KEY,
  html: "",
  opens: "page",
  reads: [],
  ids: [],
};

// While assembly still lays out the pages, the model must plan the same.
function assertModel(r: { map: PageEntry[]; seed: Seed }): void {
  console.assert(
    model.pageCount() === r.map.length &&
      BookPageMap.sameSeed(model.seed(), r.seed),
    "book model: its plan differs from the pages assembled",
  );
}

/** The page map of the pages on screen: index = physical page − 1. */
export function pageMap(): PageEntry[] {
  return model.map();
}

/** Anchor id → refText of the pages on screen (cross-references). */
export function pageSeed(): Seed {
  return model.seed();
}

/** A segment's cache rows: lines relative to it, images tokenised. */
export interface CachedRows {
  row: SegmentRow;
  pages: string[];
}

// Cache writes in the order made: a manifest's sweep must not run between
// another landing's row writes and the manifest that names them. Reads wait
// for it too, or they miss rows the last landing has yet to write.
let saving: Promise<unknown> = Promise.resolve();
function save(work: () => Promise<unknown>): void {
  saving = saving.then(work);
}

/** Drops an edition's cached render once the writes queued for it are in. */
export function dropCachedRender(id: string): Promise<unknown> {
  const store = idbStore();
  if (store) save(() => store.drop(id));
  return saving;
}

// A segment's rows, or null when any is missing.
async function readSegment(
  store: PageStore,
  key: string,
): Promise<CachedRows | null> {
  await saving;
  const row = await store.segment(key);
  const pages = row && await store.pages(key);
  return pages ? { row, pages } : null;
}

/** The book's cached render as the store holds it; null when any row is
 * missing. */
export async function readCachedRender(
  id: string,
): Promise<{ render: CachedRender; segments: CachedRows[] } | null> {
  await saving;
  return await idbStore()?.restore(id) ?? null;
}

// Where the pages on screen can be built again from, for print: each
// segment's rows in `store` (a theme on trial's own memory store, a whole
// flow's one row of pages already assembled: `pageTemplate` null).
let onScreen: {
  store: PageStore;
  scope: string;
  pageTemplate: string | null;
  numbering: PageNumberingConfig;
  ornaments: OrnamentConfig | undefined;
  segments: CachedRender["segments"];
  imageUrl: (name: string) => string;
} | null = null;

/** The pages on screen, built anew from the store for the print layer:
 * detached, in reading order, their images decoded. */
export async function printPages(): Promise<
  { pages: HTMLElement[]; scope: string }
> {
  const src = onScreen;
  if (!src) return { pages: [], scope: "" };
  await Promise.all([
    fontSheets(),
    src.ornaments && BookPageMap.loadOrnaments(src.ornaments),
  ]);
  // A theme on trial keeps the segments it didn't lay out on screen: their
  // rows are the book's.
  const idb = idbStore();
  const rows = await Promise.all(
    src.segments.map(async (s) =>
      await readSegment(src.store, s.key) ??
        (idb && await readSegment(idb, s.key))
    ),
  );
  // In the document under the render's scope: assembly reads the margin
  // boxes' styles.
  const holder = document.createElement("div");
  holder.hidden = true;
  holder.dataset.scope = src.scope;
  const area = document.createElement("div");
  area.className = "pagedjs_pages";
  holder.append(area);
  document.body.append(holder);
  try {
    if (rows.some((r) => !r)) {
      // A blocked IndexedDB saves nothing: copies of the pages on screen.
      area.innerHTML = previewView().mounted().map((p) => p.el.outerHTML).join(
        "",
      );
    } else if (src.pageTemplate === null) {
      area.append(...pagesOf(rows[0]!.pages, 0, src.imageUrl));
      // reOrnament may have changed them on screen since.
      if (src.ornaments) {
        for (const p of area.children) {
          BookPageMap.setOrnaments(p, src.ornaments);
        }
      }
    } else {
      BookPageMap.assemble(
        laidOf(src.segments, rows as CachedRows[], src.imageUrl),
        src.numbering,
        area,
        templateOf(src.pageTemplate),
        src.ornaments,
      );
    }
    const pages = [...area.children] as HTMLElement[];
    await decoded(pages);
    return { pages, scope: src.scope };
  } finally {
    holder.remove();
  }
}

// Stored segments as assembly takes them.
function laidOf(
  segments: CachedRender["segments"],
  rows: CachedRows[],
  imageUrl: (name: string) => string,
): Laid[] {
  return segments.map((s, i) => {
    const { row, pages } = rows[i]!;
    return {
      segment: { ...s, html: "", reads: [] },
      pages: pagesOf(pages, s.line, imageUrl),
      facts: row.pages.map((p) => p.facts),
      problems: row.problems,
      sheet: null,
    };
  });
}

const infoOf = (p: PageInfo): PageInfo => ({
  facts: p.facts,
  firstLine: p.firstLine,
  end: p.end,
});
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

function addStyles(styles: string[]): Element[] {
  return styles.map((css) => {
    const el = document.createElement("style");
    el.textContent = css;
    document.head.appendChild(el);
    return el;
  });
}

// Each render's sheets apply to its own pages only (scope-css.ts), so the
// pages on screen keep their look while the next render is laid out. The
// base sheet stays global: it is the same for every render, and its print
// rules need <body>. `styles`: the elements' text as scoped, for the cache.
function insertSheets(
  sheets: NonNullable<LayResult["sheets"]>,
  scope: string,
): { els: HTMLStyleElement[]; styles: string[] } {
  const els = addStyles([sheets.base, ...sheets.styles]) as HTMLStyleElement[];
  for (const el of els.slice(1)) {
    scopeSheet(el.sheet!, `[data-scope="${scope}"]`);
  }
  const styles = els.map((el) =>
    [...el.sheet?.cssRules ?? []].map((r) => r.cssText).join("\n")
  );
  return { els, styles };
}

// Assembly and the ornament checks read each image's resolution.
const decoded = (pages: Element[]) =>
  Promise.all(
    pages.flatMap((p) => [...p.querySelectorAll("img")])
      .map((img) => img.decode().catch(() => {})),
  );

function templateOf(html: string): HTMLTemplateElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return tpl;
}

// A cached segment's pages, its lines back in place and its images at this
// session's URLs. Parsed in a div, not a template, so the images load.
function pagesOf(
  pages: string[],
  line: number,
  imageUrl: (name: string) => string,
): Element[] {
  const div = document.createElement("div");
  div.innerHTML = shiftLines(untokenImages(pages.join(""), imageUrl), line);
  return [...div.children];
}

// Each book-font link's load or failure, watched from when setFontLinks adds
// it: a link that has failed fires nothing more, so a listener added later
// would wait for good (offline, fonts blocked).
const linkSettled = new WeakMap<Element, Promise<unknown>>();

// The book's font stylesheets and then every face they list, loaded or
// failed. The frame loads its own copies; landing measures the pages here
// (margin boxes, overflow), and a face is fetched only once text uses it.
async function fontSheets(): Promise<void> {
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
  // A restored page's images may still be loading.
  await decoded(affected);
  problems = [
    ...new Set(
      [
        ...problems.filter((p) => !gone.has(JSON.stringify(p))),
        ...affected.flatMap((p) => BookPageMap.pageProblems([p], n(p))),
      ].map((p) => JSON.stringify(p)),
    ),
  ].map((p) => JSON.parse(p) as PageProblem);
  manifest = { ...book, ornaments: u.pageOrnaments, problems };
  if (onScreen) onScreen = { ...onScreen, ornaments };
  if (!queuedUpdate) targetHash = targetOf(u, seed);
  const saved = manifest;
  const store = idbStore();
  if (store) save(() => store.saveManifest(cacheKey, saved));
  return problems;
}

// A segment's blocks from its restart page on, laid out alone: `html` from
// tailOf, `restart` the index among its live pages, `q` the first live page
// kept after it (set once laid), `by` the edit's line delta for the pages
// after, `head` the segment's own for the pages before, `row` the cache row
// the pages kept come from, `ends` and `settled` as LayRequest's tail.
type Tail = {
  html: string;
  restart: number;
  q: number;
  by: number;
  head: number;
  key: string;
  row: SegmentRow;
  ends: (PageEnd | null)[];
  settled: number;
};
// One turn of the work queue: a segment laid out whole (`tail` null), or its
// tail from a restart page. `from`: the index of the first live page it
// replaces; −1 when none of its pages is on screen.
type Unit = { segment: Segment; from: number; tail: Tail | null };
// A unit's pages, and its PageInfos as the model takes them: lines absolute.
type Landing = Laid & { info: PageInfo[] };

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
// else by the layout frame, and lands each among the live pages as it
// finishes. The first unit's sheets serve every page. When a unit's sheets
// differ, or hold rules for one run's elements (perRun), the book is laid
// out whole, and nothing is saved.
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
  let cancelled = false;
  const abort = Promise.withResolvers<never>();
  cancelCurrent = () => {
    cancelled = true;
    frame.cancel();
    abort.reject(CANCELLED);
  };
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
  // `kept`: the first laid unit's sheets, which stay (`raw` as the frame
  // sent them). `copies`: the manifest's sheets, when every unit came from
  // the cache. `as`: keeps TS from narrowing this to null past the closures.
  let kept = null as
    | { raw: string; els: Element[]; styles: string[]; pageTemplate: string }
    | null;
  let copies: Element[] = [];
  const keys = new Map<Segment, string>();
  // Rows go to IndexedDB only for the book's own pages.
  const store = (cacheKey === null ? null : idbStore()) ?? memoryStore();
  const saves: Write[] = [];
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
    // pagedCss must go through Paged.js so it processes @page; base + dom
    // CSS ride along in the same sheet.
    const request = (html: string, seed: Seed) => ({
      generation: sh,
      css: [update.baseCss, update.domCss, update.pagedCss].join("\n"),
      fontLinks: update.fontLinks,
      bookTitle: update.bookTitle,
      html,
      seed,
      numbering: update.pageNumbering,
    });
    // Units laid out wait in the stage beside the live pages to be landed
    // among them — the old pages stay on screen meanwhile, no white flash.
    const stage = document.createElement("div");
    stage.className = "preview-stage";
    stage.dataset.scope = book?.scope ??
      Math.random().toString(36).slice(2, 10);
    // app.css keys the progress message and the dimming on this attribute,
    // not on :has(> .preview-stage), which Chrome re-evaluates on every
    // node added under the pane.
    let pagesLaid = 0;
    const tick = () => container.dataset.staged = String(++pagesLaid);
    container.dataset.staged = "0";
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
      if (old && w) await saving;
      const row = old && w && await store.segment(w.key);
      if (!old || !w || !row?.pages.length) return null;
      const olds = blocksOf(old.html);
      const news = blocksOf(s.html);
      let i = 0;
      while (i < olds.length && i < news.length && same(olds[i]!, news[i]!)) {
        i++;
      }
      const block = olds[Math.min(i, olds.length - 1)];
      if (!block) return null;
      const info = movePages(row.pages, w.line);
      // Blocks run in order, so the block starts on the first page that ends
      // at or after it.
      const restart = info.findIndex((p) =>
        p.end !== null && p.end.line >= lineOf(block)
      );
      if (restart < 1) return null;
      const page = await store.pages(w.key, restart, restart + 1);
      if (!page?.[0]) return null;
      const first = templateOf(shiftLines(
        untokenImages(page[0], (n) => update.imageUrls[n] ?? ""),
        w.line,
      )).content.querySelector(`.pagedjs_area ${TOP}`);
      const at = news[olds.findIndex((b) => lineOf(b) === lineOf(first))];
      const head = first?.hasAttribute("data-split-from")
        ? shiftLines(first.outerHTML, s.line - w.line)
        : undefined;
      const html = at && BookPageMap.tailOf(s.html, lineOf(at), head);
      if (!html) return null;
      // Blocks after the last changed one keep their text and move by the
      // edit's delta; only there can a page end where an old one did.
      let t = 0;
      while (
        t < Math.min(olds.length, news.length) - i &&
        same(olds[olds.length - 1 - t]!, news[news.length - 1 - t]!)
      ) t++;
      const settled = t ? lineOf(news[news.length - t]) : Infinity;
      const by = (lineOf(news.at(-1)) - lineOf(olds.at(-1))) || 0;
      return {
        html,
        restart,
        q: -1,
        by,
        head: s.line - w.line,
        key: w.key,
        row,
        ends: info.slice(restart).map((p) => p.end),
        settled,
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
    const pending: { unit: Unit; laid: Landing }[] = [];
    const times = new Map<Segment, number>();
    const landedIds = new Set([...clean].map((s) => s.id));
    let cur = seed; // the folios the units are laid under
    let landed = false;
    let assembled = false;
    let stuck = false;
    // A tail's Laid is the whole segment: its live pages before the restart
    // and from convergence on (the same elements), the tail's between.
    const layOut = async ({ segment: s, tail }: Unit): Promise<Landing> => {
      if (cancelled) throw CANCELLED;
      const key = keyOf(update, s, cur);
      keys.set(s, key);
      const hit = !tail && cacheKey !== null && (book || kept) &&
        await readSegment(store, key);
      if (cancelled) throw CANCELLED;
      if (hit) {
        const pages = pagesOf(
          hit.pages,
          s.line,
          (n) => update.imageUrls[n] ?? "",
        );
        await decoded(pages);
        if (cancelled) throw CANCELLED;
        did.cached++;
        const { row } = hit;
        return {
          segment: s,
          pages,
          facts: row.pages.map((p) => p.facts),
          problems: row.problems,
          sheet: null,
          info: movePages(row.pages, s.line),
        };
      }
      const laidFrom = performance.now();
      let laidHere = 0;
      const result = await frame.lay(
        {
          ...request(tail?.html ?? s.html, cur),
          ...tail && {
            tail: { ends: tail.ends, settled: tail.settled, by: tail.by },
          },
        },
        () => {
          laidHere++;
          tick();
        },
      );
      if (cancelled) throw CANCELLED;
      container.dataset.pagesLaid = String(
        Number(container.dataset.pagesLaid ?? 0) + laidHere,
      );
      container.dataset.segmentsLaid = String(
        Number(container.dataset.segmentsLaid ?? 0) + 1,
      );
      const sheets = result.sheets!;
      const raw = [sheets.base, ...sheets.styles].join("\n");
      kept ??= {
        raw,
        pageTemplate: sheets.pageTemplate,
        ...insertSheets(sheets, stage.dataset.scope!),
      };
      if (result.perRun || raw !== kept.raw) throw WHOLE;
      const html = result.pages.map((p) => p.html).join("");
      const own = document.createElement("div");
      own.dataset.scope = stage.dataset.scope;
      own.innerHTML = html;
      stage.append(own);
      const pages = [...own.children];
      await decoded(pages);
      if (cancelled) throw CANCELLED;
      const q = tail && result.converged >= 0
        ? tail.restart + result.converged + 1
        : -1;
      did.laid++;
      did.pages += pages.length;
      measure(
        `preview: lay out ${s.id}`,
        laidFrom,
        `${pages.length} pages${
          tail ? `, a tail from page ${tail.restart + 1}` : ""
        }`,
      );
      const facts = result.pages.map((p) => p.facts);
      const info = result.pages.map(infoOf);
      const { problems } = result;
      // As laid out alone: landing renumbers and moves them next.
      const alone = result.pages.map((p) =>
        tokenImages(shiftLines(p.html, -s.line), update.imageUrls)
      );
      const sheet = kept.styles.join("\n");
      if (!tail) {
        const row = { pages: movePages(info, -s.line), problems };
        saves.push({ key, row, pages: alone });
        return { segment: s, pages, facts, problems, sheet, info };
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
      const shift = tail.by - tail.head;
      const row: SegmentRow = {
        pages: [
          ...had.pages.slice(0, restart),
          ...movePages(info, -s.line),
          ...movePages(had.pages.slice(tail.q), shift),
        ],
        problems: [
          ...had.problems.filter((p) => p.page === null || p.page <= restart),
          ...on(problems, restart),
          ...on(
            had.problems.filter((p) => p.page !== null && p.page > tail.q),
            pages.length - (tail.q - restart),
          ),
        ],
      };
      const { key: from, q: end } = tail;
      saves.push({
        key,
        row,
        pages: alone,
        splice: { from, restart, end, shift },
      });
      return {
        segment: s,
        pages: splice(old, pages),
        facts: row.pages.map((p) => p.facts),
        problems: on(problems, restart),
        sheet,
        info: movePages(row.pages, s.line),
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
      for (const el of liveStyles) el.remove();
      liveStyles = kept?.els ?? copies;
      setFontLinks(update.fontLinks);
      for (const s of clean) {
        shiftBy(live(s.id), s.line - (was.get(s.id)?.line ?? s.line));
      }
    };
    // Lands units on screen: one that lays out to as many pages with the
    // same facts keeps its pages' numbers, sides and folios, and no other
    // page can move, so only its text changes; otherwise every page is
    // assembled again. Returns the folios on screen.
    const land = (batch: { unit: Unit; laid: Landing }[]): Seed => {
      if (!landed) arrive();
      const area = root!.querySelector<HTMLElement>(".pagedjs_pages")!;
      model.setBook(update.segments, keys, sh, update.pageNumbering);
      for (const { unit, laid } of batch) {
        model.setLaid(
          unit.segment.id,
          keys.get(unit.segment)!,
          laid.info,
          laid.problems,
        );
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
          templateOf(kept?.pageTemplate ?? book!.pageTemplate),
          ornaments,
        );
        area.style.setProperty("--pagedjs-page-count", String(r.map.length));
        measure("preview: assemble", from, `${r.map.length} pages`);
        assertModel(r);
        did.assembled++;
        assembled = true;
        problems = r.problems;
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
      const writes = saves.splice(0);
      const segments = update.segments.flatMap((s) => {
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
      });
      const pageTemplate = kept?.pageTemplate ?? book!.pageTemplate;
      onScreen = {
        store,
        scope: root!.dataset.scope!,
        pageTemplate,
        numbering: update.pageNumbering,
        ornaments,
        segments,
        imageUrl: (n) => update.imageUrls[n] ?? "",
      };
      if (cacheKey === null) save(() => store.write(writes));
      else {
        const render: CachedRender = {
          styleHash: sh,
          bookTitle: update.bookTitle,
          scope: root!.dataset.scope!,
          styles: kept?.styles ?? book!.styles,
          pageTemplate,
          fontLinks: update.fontLinks,
          pageNumbering: update.pageNumbering,
          ornaments: update.pageOrnaments,
          seed,
          problems,
          segments,
        };
        manifest = render;
        // Never throws, and the render shouldn't wait on it.
        save(async () => {
          const from = performance.now();
          await store.write(writes, { id: cacheKey, render });
          measure("preview: save to cache", from, `${writes.length} segments`);
        });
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
    let whole: LayResult | null = null;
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
        if (kept && kept.els !== liveStyles) {
          for (const el of kept.els) el.remove();
        }
        kept = null;
        stage.replaceChildren();
        whole = await Promise.race([
          frame.lay(
            { ...request(update.html, seed), whole: { ornaments } },
            tick,
          ),
          abort.promise,
        ]);
      }
    } catch (err) {
      if (kept && kept.els !== liveStyles) {
        for (const el of kept.els) el.remove();
      }
      stage.remove();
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
    if (whole) {
      // A copy: removing from the live collection would skip every other one.
      for (const old of [...container.children]) {
        if (old !== stage) old.remove();
      }
      // The old sheets and fonts belong to the pages that just went away.
      for (const el of liveStyles) el.remove();
      liveStyles = insertSheets(whole.sheets!, stage.dataset.scope!).els;
      setFontLinks(update.fontLinks);
      const area = document.createElement("div");
      area.className = "pagedjs_pages";
      area.innerHTML = whole.pages.map((p) => p.html).join("");
      area.style.setProperty(
        "--pagedjs-page-count",
        String(whole.pages.length),
      );
      stage.append(area);
      stage.className = "";
      fitPreview(container);
      seed = whole.whole!.seed;
      problems = whole.problems;
      lastSegments = new Map();
      // For print. Never in IndexedDB: a whole flow has no segment keys to
      // restore by. ponytail: the book's pages twice in memory; build print
      // from the map alone if a whole-book flow grows too big for that.
      const one: Segment = { ...WHOLE_SEGMENT, line: 0 };
      const rows = memoryStore();
      void rows.write([{
        key: WHOLE_KEY,
        row: { pages: whole.pages.map(infoOf), problems },
        pages: whole.pages.map((p) => p.html),
      }]);
      onScreen = {
        store: rows,
        scope: stage.dataset.scope!,
        pageTemplate: null,
        numbering: update.pageNumbering,
        ornaments,
        segments: [{ ...one, key: WHOLE_KEY }],
        imageUrl: (n) => update.imageUrls[n] ?? "",
      };
      model.setBook(
        [one],
        new Map([[one, WHOLE_KEY]]),
        sh,
        update.pageNumbering,
      );
      model.setLaid(WHOLE_KEY, WHOLE_KEY, whole.pages.map(infoOf), problems);
      assertModel(whole.whole!);
    } else {
      // A unit laid after cached ones: its sheets take over from the
      // manifest's copies.
      if (kept && kept.els !== liveStyles) {
        for (const el of liveStyles) el.remove();
        liveStyles = kept.els;
      }
      stage.remove();
    }
    // The pages on screen, named under the seed they settled on.
    if (!queuedUpdate) targetHash = targetOf(update, seed);
    measure(
      "preview",
      t0,
      whole
        ? `whole book in ${whole.whole!.passes} pass${
          whole.whole!.passes === 1 ? "" : "es"
        }, ${whole.pages.length} pages${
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
    delete container.dataset.staged;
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
  segments: CachedRows[];
  imageUrl(name: string): string;
}

// Drops the render under way or queued and the sheets of the pages on screen;
// returns the queued render's waiters, for the caller to answer.
function dropScreen(): PromiseWithResolvers<PageProblem[]> | undefined {
  const dropped = queuedUpdate;
  queuedUpdate = null;
  cancelCurrent?.();
  for (const el of liveStyles) el.remove();
  liveStyles = [];
  pending = null;
  return dropped?.done;
}

// Put a cached render on screen without laying out: every segment's pages,
// assembled, plus the sheets laid out with them. targetHash is set
// so the first WebSocket update, which carries the same content, is skipped.
// A render under way or queued is dropped, and the sheets of the pages it
// replaces come down. `imageUrl`: this session's URL for an image file.
export function restoreCachedRender(
  cached: { render: CachedRender; segments: CachedRows[] },
  container: HTMLElement,
  imageUrl: (name: string) => string,
): void {
  const { render } = cached;
  const dropped = dropScreen();
  setFontLinks(render.fontLinks);
  if (render.bookTitle !== undefined) setBookTitle(render.bookTitle);
  liveStyles = addStyles(render.styles);
  const root = document.createElement("div");
  root.dataset.scope = render.scope;
  const area = document.createElement("div");
  area.className = "pagedjs_pages";
  root.append(area);
  container.replaceChildren(root);
  const segments = render.segments.map((s) => ({ ...s, html: "", reads: [] }));
  model.setBook(
    segments,
    new Map(segments.map((s) => [s, s.key])),
    render.styleHash,
    render.pageNumbering,
  );
  const laid = laidOf(render.segments, cached.segments, imageUrl);
  segments.forEach((s, i) => {
    const pages = laid[i]!.pages;
    const { row } = cached.segments[i]!;
    for (const p of pages) p.setAttribute("data-segment", s.id);
    model.setLaid(s.id, s.key, movePages(row.pages, s.line), row.problems);
  });
  const ornaments = render.ornaments && {
    items: render.ornaments,
    urls: Object.fromEntries(
      Object.values(render.ornaments).flat().flatMap((o) =>
        o.file ? [[o.file, imageUrl(o.file)]] : []
      ),
    ),
  };
  const r = BookPageMap.assemble(
    laid,
    render.pageNumbering,
    area,
    templateOf(render.pageTemplate),
    ornaments,
  );
  const store = idbStore();
  onScreen = store && {
    store,
    scope: render.scope,
    pageTemplate: render.pageTemplate,
    numbering: render.pageNumbering,
    ornaments,
    segments: render.segments,
    imageUrl,
  };
  area.style.setProperty("--pagedjs-page-count", String(r.map.length));
  assertModel(r);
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
  model.clear();
  onScreen = null;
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
export function scrollPreviewTo(anchorId: string): void {
  const at = model.pageOfAnchor(anchorId);
  if (at >= 0) previewView().scrollToPage(at, "start");
}

// Follow the cursor (spec §7.3): outline the rendered block the editor's line
// is part of — the nearest `data-line` at or above it, every fragment of it
// when a page break splits it — and keep it in view. null clears the outline.
export function markEdited(container: HTMLElement, line: number | null): void {
  for (const el of container.querySelectorAll("[data-edit-hl]")) {
    el.removeAttribute("data-edit-hl");
  }
  if (line === null) return;
  const { at, hits } = blocksAt(line);
  if (at < 0) return;
  for (const el of hits) el.setAttribute("data-edit-hl", "");
  const r = hits[0]?.getBoundingClientRect();
  if (!r) {
    previewView().scrollToPage(at, "nearest");
    return;
  }
  // The block, not its page, which can be taller than the pane. By hand, not
  // scrollIntoView: the pages are CSS-zoomed (fitPreview), and Chrome
  // scrolls a zoomed element to the wrong place.
  const c = container.getBoundingClientRect();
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
  const from = blocksAt(line).at;
  if (from < 0) {
    container.dataset.stale = "";
    return;
  }
  const next = model.nextOpener(from, 1);
  const els = mountedPages();
  for (let i = from; i < (next < 0 ? model.pageCount() : next); i++) {
    const p = els.get(i);
    if (p) p.dataset.stale = "";
  }
}

// For a loop over pages: one query, where each pageEl call queries them all.
function mountedPages(view = previewView()): Map<number, HTMLElement> {
  return new Map(view.mounted().map((m) => [m.index, m.el]));
}

// The block the editor's line is part of: the nearest `data-line` at or
// above it, every fragment of it when page breaks split it, and the page its
// first fragment is on (-1 when no page holds the line). The model names the
// page a split block continues on, as that page's first line is the block's,
// so the block is looked for from the page before, then followed both ways
// while the next page holds more of it.
function blocksAt(line: number): { at: number; hits: Element[] } {
  const at = model.pageOfLine(line);
  if (at < 0) return { at, hits: [] };
  const els = mountedPages();
  const lines = (i: number) => [
    ...els.get(i)?.querySelectorAll("[data-line]") ?? [],
  ];
  const near = [at - 1, at, at + 1];
  const best = Math.max(
    0,
    ...near.flatMap(lines).map(lineOf).filter((n) => n <= line),
  );
  const of = (i: number) => lines(i).filter((el) => lineOf(el) === best);
  const on = best ? near.filter((i) => of(i).length) : [];
  if (!on.length) return { at, hits: [] };
  let from = on[0]!;
  let to = on.at(-1)!;
  while (of(from - 1).length) from--;
  while (of(to + 1).length) to++;
  const hits = [];
  for (let i = from; i <= to; i++) hits.push(...of(i));
  return { at: from, hits };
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
  meta: () => Pick<Metadata, "running" | "numbering">,
): PreviewLink {
  const view = fullView(container);
  let step: { key: string; el: Element; page: number; n: number } | null = null;
  const furniture = (e: StyleEntry) =>
    e.section === "numbering" || e.section === "running";
  const liveMatches = (e: StyleEntry, page: Element): Element[] =>
    [...page.querySelectorAll(e.selector)].filter((el) =>
      !furniture(e) || marginShows(el)
    );
  // A segment's stored pages, parsed once for a burst of asks (Fonts asks for
  // every key at once), then let go: parsed, a book is as big as its pages.
  const parsing = new Map<string, Promise<DocumentFragment[] | null>>();
  const rowsOf = (key: string) => {
    let p = parsing.get(key);
    if (!p) {
      const store = idbStore();
      p = (store ? readSegment(store, key) : Promise.resolve(null))
        .then((r) => r && parsePages(r.pages));
      parsing.set(key, p);
      void p.finally(() => parsing.delete(key));
    }
    return p;
  };
  // Segment key → selector → its pages that match. A key's pages never change.
  const found = new Map<string, Map<string, Set<number>>>();
  const pagesOf = async (e: StyleEntry): Promise<number[]> => {
    if (e.section === "numbering" || e.section === "running") {
      // "numbering.pages.front-matter" is the front zone's.
      const zone = e.key.split(".")[2]?.replace("-matter", "");
      return furniturePages(
        model.map().filter((p) => !zone || p.zone === zone),
        [...e.selector.matchAll(/pagedjs_margin-([a-z-]+)/g)].map((m) => m[1]!),
        meta(),
      );
    }
    const sel = e.selector;
    const bySegment = Map.groupBy(
      model.slots().filter((s) => s.segment !== null),
      (s) => model.segment(s.segment!)!,
    );
    const keys = new Set([...bySegment.keys()].map((s) => s.key));
    for (const k of found.keys()) if (!keys.has(k)) found.delete(k);
    const hits = await Promise.all(
      [...bySegment].map(async ([s, slots]) => {
        // A pending segment's slots are still its old pages, not its key's.
        let at = s.pending ? undefined : found.get(s.key)?.get(sel);
        const rows = !at && !s.pending ? await rowsOf(s.key) : null;
        if (rows) {
          at = new Set(pagesMatching(rows, sel));
          found.set(s.key, (found.get(s.key) ?? new Map()).set(sel, at));
        }
        // Not stored (a whole-book flow, a theme on trial): its live pages.
        const live = at ? null : mountedPages(view);
        return slots.filter((slot) =>
          at ? at.has(slot.page) : !!live?.get(slot.index)?.querySelector(sel)
        ).map((slot) => slot.index);
      }),
    );
    return hits.flat().sort((a, b) => a - b);
  };
  const entryOf = (key: string) => catalog().find((e) => e.key === key);
  return {
    printPages,
    pageCount: () => model.pageCount(),
    endsWithColophon: () => model.endsWithColophon(),
    async pagesFor(key) {
      const e = entryOf(key);
      return e ? (await pagesOf(e)).length : 0;
    },
    highlight(key, on) {
      const e = entryOf(key);
      if (!e) return;
      for (const { el } of view.mounted()) {
        for (const m of liveMatches(e, el)) {
          m.toggleAttribute("data-style-hl", on);
        }
      }
    },
    // Steps through every match, a page's in turn, wrapping; a new key, or a
    // re-render (which disconnects the last revealed page), starts again from
    // the first.
    async reveal(key) {
      const e = entryOf(key);
      const pages = e ? await pagesOf(e) : [];
      let at = pages[0];
      let n = 0;
      if (e && step?.key === key && step.el.isConnected) {
        if (step.n + 1 < liveMatches(e, step.el).length) {
          [at, n] = [step.page, step.n + 1];
        } else at = pages[(pages.indexOf(step.page) + 1) % pages.length];
      }
      const el = at === undefined ? null : view.pageEl(at);
      step = el ? { key, el, page: at!, n } : null;
      if (el) view.scrollToPage(at!, "start");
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

// "Page 12 of 208" for the footer: the page nearest the pane's vertical
// centre, refreshed on scroll and after each render.
export function installPageIndicator(
  container: HTMLElement,
  out: HTMLElement,
): () => void {
  let raf = 0;
  const update = () => {
    raf = 0;
    const at = previewView().centerPage();
    out.textContent = at < 0 ? "" : `Page ${at + 1} of ${model.pageCount()}`;
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  container.addEventListener("scroll", schedule, { passive: true });
  return schedule;
}

// The next or previous page, or page holding a chapter or part opening, from
// the one the indicator names. Pages sit in spreads, so a step leaves the
// current row: next page from a spread is the next spread.
export function stepPreview(dir: 1 | -1, unit: "page" | "chapter"): void {
  const view = previewView();
  const row = view.rowOf(view.centerPage());
  const edge = dir > 0 ? row.at(-1) : row[0];
  if (edge === undefined) return;
  const i = unit === "chapter" ? model.nextOpener(edge, dir) : edge + dir;
  if (i >= 0 && i < model.pageCount()) view.scrollToPage(i, "center");
}

// Fit a full spread (two pages + gap) to the pane width via CSS zoom, never
// upscaling past 1:1. Called after each render and on pane resize. This is
// 100%; the reader's zoom (preview-zoom.ts, --preview-user) multiplies it.
const SPREAD_GAP = 8;
const PANE_PADDING = 48; // 2×16px pane padding + slack so the spread never wraps
export function fitPreview(container: HTMLElement): void {
  const page = previewView().pageEl(0);
  if (!page) return;
  // Computed width is the unzoomed CSS length, so measuring is zoom-independent.
  const spread = 2 * parseFloat(getComputedStyle(page).width) + SPREAD_GAP;
  const k = Math.min(1, (container.clientWidth - PANE_PADDING) / spread);
  // Set on the container (not .pagedjs_pages, which Paged.js recreates) so the
  // zoom survives re-renders and pages don't flash at 1:1 mid-render. app.css
  // applies it to the live pages, and to each finished page of a staged render.
  container.style.setProperty("--preview-fit", k.toFixed(3));
}

export function previewView(): PreviewView {
  return fullView(document.getElementById("preview")!);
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
