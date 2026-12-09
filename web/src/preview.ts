// web/src/preview.ts — the preview's pages, laid out by the layout frame
// (layout-frame.ts) and landed here, + font links (spec §7.6).
import type { ServerMessage } from "../../server/pipeline.ts";
import { BUILD_ID } from "../../renderer/build-id.ts";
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
import { queueOrder, settled, standing } from "./landing.ts";
import {
  idbStore,
  memoryStore,
  type PageStore,
  type SegmentRow,
  spliced,
  type Write,
} from "./page-store.ts";
import { exposeModel, measure } from "./perf.ts";
import {
  type BookPageMapApi,
  decoded,
  fontSheets,
  linkSettled,
  pagesOf,
  type PreviewView,
  templateOf,
  type ViewSource,
  windowedView,
} from "./preview-view.ts";
import { furniturePages, pagesMatching, parsePages } from "./page-search.ts";
import { furnitureOf } from "./page-check.ts";
import type {
  Laid,
  PageEnd,
  PageEntry,
  PageProblem,
  Seed,
  Segment,
} from "../../renderer/page-map-types.ts";

// renderer/folios.js, imported by app.ts.
declare const BookPageMap: BookPageMapApi;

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
// Each style generation's sheets (scope-css.ts), while a page carries it.
// `styles`: the elements' text as scoped, for the manifest.
type Generation = { els: Element[]; styles: string[]; pageTemplate: string };
const generations = new Map<string, Generation>();
// The book's cache manifest as last saved or restored. A render of the book
// in the same styles takes its sheets, so the segments found in the cache
// need no layout to have them.
let manifest: CachedRender | null = null;
// The on-screen render's anchor folios seed the next render, so it usually
// settles in one pass.
let seed: Seed = {};
// The pages on screen. BookPageMap is a global folios.js sets, so it is
// looked up per plan.
const model = new BookModel((parts, numbering) =>
  BookPageMap.planAssembly(parts, numbering)
);

export function bookModel(): BookModel {
  return model;
}
exposeModel({ model: bookModel, view: () => previewView() });

// A book laid out as one flow is one segment of the model, under a key of
// its own per render: the view refills it and its checks are owed again.
let wholeRuns = 0;
const WHOLE_SEGMENT: Omit<Segment, "line"> = {
  id: "whole",
  html: "",
  opens: "page",
  reads: [],
  ids: [],
};

// Problems the model can't know: a restore's saved ones until the next
// landing, a render that found no fixed point.
let carried: PageProblem[] = [];
/** The page problems known now: complete only once every page has filled. */
export function known(): PageProblem[] {
  const seen = new Set<string>();
  return [...carried, ...model.problems()].filter((p) => {
    const k = JSON.stringify(p);
    return !seen.has(k) && !!seen.add(k);
  });
}
let renderingChanged: (on: boolean) => void = () => {};
/** `cb` hears a render start, and end (done, failed or cancelled) with no
 * other queued behind it. */
export function onRendering(cb: (on: boolean) => void): void {
  renderingChanged = cb;
}
let problemsChanged: (problems: PageProblem[]) => void = () => {};
/** `cb` gets the page problems anew whenever a page's checks, run as it
 * fills, change them. */
export function onPageProblems(cb: (problems: PageProblem[]) => void): void {
  problemsChanged = cb;
}

type LandingState = { settled: boolean; cursor: boolean };
let landingHeard: (state: LandingState) => void = () => {};
/** `cb` hears each landing; `settled` on the one that leaves every segment
 * laid under its key and the seed at its fixed point, `cursor` when the
 * segment landed holds the edited line. */
export function onLanding(cb: (state: LandingState) => void): void {
  landingHeard = cb;
}

/** Every segment laid under its key and the seed at rest: Print and the
 * sheet count wait on it. */
export function previewSettled(): boolean {
  return !rendering && screenFrom === "file" && settled(model, true);
}

// Every chapter laid once: a page count exists, though a render may still
// move it (spec: a first build has no M).
const counted = () => model.segments().every((s) => s.pages);

// Not on the pane: a write to an ancestor of the pages restyles every page
// while the frame lays out (roadmap, Learned in PR 1). Once per landing.
let indicatorChanged = () => {};
function showProgress(on: boolean, count = true): void {
  const line = document.getElementById("preview-progress");
  if (line) {
    const { laid, total, unit } = model.progress();
    line.textContent = !on
      ? ""
      : total && count
      ? `Setting type… ${laid.toLocaleString()} of ${total.toLocaleString()} ${unit}`
      : "Setting type…";
  }
  indicatorChanged();
}

// The segment a first build lays first: the one holding this line.
let targetLine: number | null = null;
/** The manuscript line the reader opened at (the URL's `#line=`). */
export function setPreviewTarget(line: number | null): void {
  targetLine = line;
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

// A segment's rows, or null when any is missing. Not behind the queued
// saves: a row still being written is in `fresh`, and rows are named by their
// content, so one read early is the same row, or gone (a miss).
async function readSegment(
  store: PageStore,
  key: string,
): Promise<CachedRows | null> {
  const w = fresh.get(key);
  if (w && !w.splice) return { row: w.row, pages: w.pages };
  if (w?.splice) {
    const { from, restart, end, shift } = w.splice;
    const old = await readSegment(store, from);
    return old &&
      { row: w.row, pages: spliced(old.pages, restart, end, w.pages, shift) };
  }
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
  const cached = await idbStore()?.restore(id);
  return cached?.render.build === BUILD_ID ? cached : null;
}

// Where the pages on screen can be built again from, for print: each
// segment's rows in `store` (a theme on trial's own memory store, a whole
// flow's one row of pages already assembled: `pageTemplate` null).
let onScreen: {
  store: PageStore;
  generation: string;
  // Its pages are the ones `manifest` describes (a theme preview's aren't).
  ofManifest: boolean;
  pageTemplate: string | null;
  numbering: PageNumberingConfig;
  ornaments: OrnamentConfig | undefined;
  segments: CachedRender["segments"];
  imageUrl: (name: string) => string;
} | null = null;

// The rows landings made whose save is still queued, by key: a fill reads
// them here rather than wait for IndexedDB. A failed save (storage full or
// blocked) leaves them here, so fills and print still find them.
// ponytail: failed rows stay until reload; drop the ones no render names if
// a session without storage grows too big.
const fresh = new Map<string, Write>();
let saveFailed = false;
function saveRows(writes: Write[], work: () => Promise<boolean>): void {
  for (const w of writes) fresh.set(w.key, w);
  save(async () => {
    if (!await work()) {
      if (!saveFailed) console.warn("preview: pages not saved to the cache");
      saveFailed = true;
      return;
    }
    for (const w of writes) if (fresh.get(w.key) === w) fresh.delete(w.key);
  });
}

/** Where the windowed view fills the pages on screen from. */
export function viewSource(): ViewSource | null {
  const src = onScreen;
  if (!src) return null;
  const one = async (store: PageStore | null, key: string, i: number) =>
    (await store?.pages(key, i, i + 1))?.[0] ?? null;
  // A theme on trial keeps the segments it didn't lay out: their rows are
  // the book's.
  const stored = async (key: string, i: number) =>
    await one(src.store, key, i) ?? await one(idbStore(), key, i);
  const page = async (key: string, i: number): Promise<string | null> => {
    const w = fresh.get(key);
    const sp = w?.splice;
    if (w && !sp) return w.pages[i] ?? null;
    if (w && sp) {
      const tail = i - sp.restart;
      if (tail >= 0 && tail < w.pages.length) return w.pages[tail]!;
      // A tail's pages around it are its old row's, those after it moved.
      const old = await page(
        sp.from,
        tail < 0 ? i : i + sp.end - sp.restart - w.pages.length,
      );
      if (old !== null) return tail < 0 ? old : shiftLines(old, sp.shift);
    }
    const now = await stored(key, i);
    if (now !== null) return now;
    await saving;
    return await stored(key, i);
  };
  return { ...src, page };
}

/** The pages on screen, built anew from the store for the print layer:
 * detached, in reading order, their images decoded. */
export async function printPages(): Promise<
  { pages: HTMLElement[]; generation: string }
> {
  const src = onScreen;
  if (!src) return { pages: [], generation: "" };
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
  // In the document under the generation's sheets: assembly reads the
  // margin boxes' styles.
  const holder = document.createElement("div");
  holder.hidden = true;
  holder.dataset.genRoot = src.generation;
  const area = document.createElement("div");
  area.className = "pagedjs_pages";
  holder.append(area);
  document.body.append(holder);
  try {
    // The view holds only the pages near the reader: every page is the store's.
    if (rows.some((r) => !r)) {
      throw new Error("print: a segment's rows are missing");
    }
    const gen = (pages: Element[]) => {
      for (const p of pages) (p as HTMLElement).dataset.gen = src.generation;
      return pages;
    };
    if (src.pageTemplate === null) {
      area.append(...gen(pagesOf(rows[0]!.pages, 0, src.imageUrl)));
      // reOrnament may have changed them on screen since.
      if (src.ornaments) {
        for (const p of area.children) {
          BookPageMap.setOrnaments(p, src.ornaments);
        }
      }
    } else {
      const laid = laidOf(src.segments, rows as CachedRows[], src.imageUrl);
      for (const l of laid) gen(l.pages);
      const tpl = templateOf(src.pageTemplate);
      gen([...tpl.content.children]);
      BookPageMap.assemble(laid, src.numbering, area, tpl, src.ornaments);
    }
    const pages = [...area.children] as HTMLElement[];
    await decoded(pages);
    return { pages, generation: src.generation };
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
  from: BuildFrom;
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

/** What `u` would put on screen, under the seed the pages on screen settled
 * on: two builds with equal targets show the same pages. */
export function previewTarget(u: UpdateMessage): string {
  return targetOf(u, seed);
}

/** Ids of `u`'s segments whose key differs from `file`'s segment of that
 * id: the pages only `u` holds. */
export function segmentsAhead(u: UpdateMessage, file: UpdateMessage): string[] {
  const keys = new Map(file.segments.map((s) => [s.id, keyOf(file, s, seed)]));
  return u.segments.filter((s) => keys.get(s.id) !== keyOf(u, s, seed))
    .map((s) => s.id);
}

// Segments whose pages show text the file does not hold (drift.ts): their
// pages take the "Not saved" tab, a screen mark the print layer never sees.
let unsaved = new Set<string>();
export function markUnsaved(ids: Iterable<string>): void {
  const next = new Set(ids);
  if (next.size === unsaved.size && [...next].every((id) => unsaved.has(id))) {
    return;
  }
  unsaved = next;
  for (const [i, el] of mountedPages()) decorate(i, el);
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
  return (render.paintCss ?? "") === u.paintCss &&
    targetOf(u, render.seed) ===
      target(
        render.styleHash,
        render.segments.map((s) => s.key),
        render.pageNumbering,
        render.ornaments,
      );
}

function setGeneration(gen: string, g: Generation): Generation {
  for (const el of generations.get(gen)?.els ?? []) el.remove();
  generations.set(gen, g);
  return g;
}

// Drops the sheets of every generation no page carries; true when one is
// left.
function sweepGenerations(keep?: string): boolean {
  const live = new Set(
    model.slots().flatMap((s) =>
      s.segment === null ? [] : [model.segment(s.segment)!.generation]
    ),
  );
  if (onScreen) live.add(onScreen.generation);
  if (keep) live.add(keep);
  for (const [gen, { els }] of generations) {
    if (live.has(gen)) continue;
    for (const el of els) el.remove();
    generations.delete(gen);
  }
  return generations.size <= 1;
}

function addStyles(styles: string[]): Element[] {
  const els = styles.map((css) => {
    const el = document.createElement("style");
    el.textContent = css;
    document.head.appendChild(el);
    return el;
  });
  // A layout sheet's shorthand (`border-top`) would reset a color longhand of
  // equal specificity in the paint sheet, so the paint sheet stays last.
  if (paintEl) document.head.appendChild(paintEl);
  return els;
}

// The paint sheet (spec: Paint sheet): in no segment key, so a color change
// swaps it on every page of every generation and lays out nothing.
let paintEl: HTMLStyleElement | null = null;
let paintCss = "";
// The book's paint as last pushed: what its manifest saves, not a theme's.
let bookPaint = "";
function setPaint(css: string): void {
  if (paintEl && css === paintCss) return;
  paintCss = css;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  scopeSheet(sheet);
  if (!paintEl) {
    paintEl = document.createElement("style");
    paintEl.id = "book-paint";
  }
  // As text, scoped: moving the element re-parses it.
  paintEl.textContent = [...sheet.cssRules].map((r) => r.cssText).join("\n");
  document.head.appendChild(paintEl);
}

// A generation's sheets apply to its own pages only (scope-css.ts), so the
// pages on screen keep their look while the next generation is laid out. The
// base sheet stays global: it is the same for every render, and its print
// rules need <body>.
function insertSheets(
  sheets: NonNullable<LayResult["sheets"]>,
  gen: string,
): Generation {
  const els = addStyles([sheets.base, ...sheets.styles]) as HTMLStyleElement[];
  for (const el of els.slice(1)) scopeSheet(el.sheet!, gen);
  const styles = els.map((el) =>
    [...el.sheet?.cssRules ?? []].map((r) => r.cssText).join("\n")
  );
  return setGeneration(gen, { els, styles, pageTemplate: sheets.pageTemplate });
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

// A buffer build (buffer-build.ts) is the editor's text ahead of the file:
// its rows are stored, keyed by content, but only a file build settles or
// saves the manifest (spec: Preview from the buffer, rule 3).
export type BuildFrom = "file" | "buffer";
// Which kind of build the pages on screen came from.
let screenFrom: BuildFrom = "file";
// The manifest a buffer build's landing would have saved: a file build with
// the same target saves it, so a reload opens on these pages.
let owed: CachedRender | null = null;

function confirm(cacheKey: string, hash: string): void {
  if (rendering || targetHash !== hash || screenFrom === "file") return;
  screenFrom = "file";
  if (owed) {
    const saved = manifest = { ...owed, paintCss: bookPaint };
    owed = null;
    const store = idbStore();
    if (store) save(() => store.saveManifest(cacheKey, saved));
  }
  renderingChanged(false); // settled now: Publish's page check may run
}

export function renderPreview(
  update: UpdateMessage,
  container: HTMLElement,
  cacheKey: string | null,
  from: BuildFrom = "file",
): Promise<PageProblem[]> {
  setBookTitle(update.bookTitle);
  setPaint(update.paintCss);
  if (cacheKey !== null && from === "file") bookPaint = update.paintCss;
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
    // A render under way saves bookPaint when it lands.
    if (
      cacheKey !== null && from === "file" && !rendering &&
      onScreen?.ofManifest && manifest &&
      (manifest.paintCss ?? "") !== bookPaint &&
      model.segments().every((m) =>
        m.generation === manifest!.styleHash && m.pages
      )
    ) {
      const saved = manifest = { ...manifest, paintCss: bookPaint };
      const store = idbStore();
      if (store) save(() => store.saveManifest(cacheKey, saved));
    }
    measure("preview", t0, "unchanged: the pages shown are already this");
    const out = pending ?? Promise.resolve(known());
    if (cacheKey === null || from === "buffer") return out;
    // The buffer build on screen, or on its way, is this file build's.
    return out.then((problems) => {
      confirm(cacheKey, hash);
      return problems;
    });
  }
  targetHash = hash;
  // Its start is the bench's clock for "view landed" (scripts/bench-preview).
  measure("preview: build arrives", t0);
  if (rendering) {
    // coalesce: only the latest pending update matters, and every caller
    // waiting on the queue gets its result. The render under way is for text
    // that no longer exists, so it stops here rather than running to the end.
    queuedUpdate = {
      update,
      container,
      cacheKey,
      from,
      done: queuedUpdate?.done ?? Promise.withResolvers(),
    };
    cancelCurrent?.();
    return pending = queuedUpdate.done.promise;
  }
  return pending = runRender(update, container, cacheKey, from);
}

const sameOrnaments = (u: UpdateMessage, book: CachedRender) =>
  JSON.stringify(u.pageOrnaments) === JSON.stringify(book.ornaments ?? {});

// Only the ornaments changed: they're page furniture, so no page moves and
// nothing is laid out.
function ornamentsOnly(u: UpdateMessage, book: CachedRender): boolean {
  return !!onScreen?.ofManifest && !sameOrnaments(u, book) &&
    JSON.stringify(u.pageNumbering) === JSON.stringify(book.pageNumbering) &&
    u.segments.length === book.segments.length &&
    u.segments.every((s, i) =>
      keyOf(u, s, seed) === book.segments[i]!.key &&
      s.line === book.segments[i]!.line
    );
}

// The pages in view fill again with the new ornaments, and are checked as
// they do; the rest are checked when they next fill.
function reOrnament(
  u: UpdateMessage,
  book: CachedRender,
  cacheKey: string,
  ornaments: OrnamentConfig,
  from: BuildFrom,
): PageProblem[] {
  model.clearChecked();
  carried = [];
  if (onScreen) onScreen = { ...onScreen, ornaments };
  const src = viewSource();
  if (src) previewView().sync(model, src);
  const problems = known();
  manifest = {
    ...book,
    ornaments: u.pageOrnaments,
    problems,
    paintCss: bookPaint,
  };
  if (!queuedUpdate) targetHash = targetOf(u, seed);
  screenFrom = from;
  owed = from === "buffer" ? manifest : null;
  const saved = manifest;
  const store = idbStore();
  if (store && from === "file") save(() => store.saveManifest(cacheKey, saved));
  return problems;
}

// A segment's blocks from its restart page on, laid out alone: `html` from
// tailOf, `restart` the index among its pages, `q` the first old page kept
// after it (set once laid), `by` the edit's line delta for the pages after,
// `head` the segment's own for the pages before, `row` the cache row the
// pages kept come from, `ends` and `settled` as LayRequest's tail.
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
// tail from a restart page.
type Unit = { segment: Segment; tail: Tail | null };
// A unit as the model takes it: its pages' infos, lines absolute.
type Landing = { segment: Segment; info: PageInfo[]; problems: PageProblem[] };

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

// Rows for a book's own pages when IndexedDB is blocked: kept across renders,
// so the segments a render keeps can still fill.
const noIdb = memoryStore();

// Lays out the dirty segments (key not on screen) as a queue of units,
// nearest the pages in view first, each from the cache when its key is there,
// else by the layout frame. A landing stores the units' rows, plans the book
// in the model and syncs the view, which fills the slots in view from the
// store. The first unit's sheets serve every page. When a unit's sheets
// differ, or hold rules for one run's elements (perRun), the book is laid
// out whole, and nothing is saved.
async function runRender(
  update: UpdateMessage,
  container: HTMLElement,
  cacheKey: string | null,
  from: BuildFrom,
): Promise<PageProblem[]> {
  rendering = true;
  renderingChanged(true);
  const t0 = performance.now();
  // What this render did, for its summary line (perf.ts).
  const did = {
    laid: 0,
    pages: 0,
    cached: 0,
    landings: 0,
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
  // Same book CSS as the manifest's: its sheets serve this render.
  const book = cacheKey !== null && manifest?.styleHash === sh
    ? manifest
    : null;
  const shown = onScreen?.ofManifest ? manifest : null;
  const was = new Map(shown?.segments.map((x) => [x.id, x]));
  // The first laid unit's sheets as the frame sent them: every other unit's
  // must match. `as`: keeps TS from narrowing this to null past the closures.
  let kept = null as string | null;
  const keys = new Map<Segment, string>();
  // Rows go to IndexedDB only for the book's own pages.
  const store = cacheKey === null ? memoryStore() : idbStore() ?? noIdb;
  const saves: Write[] = [];
  try {
    const ornaments = { items: update.pageOrnaments, urls: update.imageUrls };
    if (book && cacheKey !== null && ornamentsOnly(update, book)) {
      await Promise.race([BookPageMap.loadOrnaments(ornaments), abort.promise])
        .catch(() => {});
      if (cancelled) return queuedUpdate ? queuedUpdate.done.promise : known();
      const out = reOrnament(update, book, cacheKey, ornaments, from);
      measure("preview", t0, "ornaments only: nothing laid out");
      return out;
    }
    // The pages on screen keep their fonts while their generation is shown.
    setFontLinks(update.fontLinks, { keep: true });
    if (book && !generations.has(sh)) {
      setGeneration(sh, {
        els: addStyles(book.styles),
        styles: book.styles,
        pageTemplate: book.pageTemplate,
      });
    }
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
    // app.css keys the progress message and the dimming on the container's
    // attribute, not on :has(> .preview-stage), which Chrome re-evaluates on
    // every node added under the pane.
    const stage = document.createElement("div");
    stage.className = "preview-stage";
    container.dataset.rendering = container.childElementCount
      ? "again"
      : "first";
    container.appendChild(stage);
    // A segment's pages on screen: the model's as of the last landing.
    const onPage = (id: string) => {
      const m = model.segment(id);
      return m?.pages && !m.pending && was.get(id)?.key === m.key ? m : null;
    };
    const clean = new Set<Segment>();
    for (const s of update.segments) {
      const key = keyOf(update, s, seed);
      keys.set(s, key);
      if (onPage(s.id)?.key === key) clean.add(s);
    }
    // A generation's sheets come from the frame once: with none yet, one
    // unit is laid out regardless, and the first can't come from the cache:
    // the cheapest goes first, or with nothing on screen the reader's.
    const sheetless = !generations.has(sh);
    const cheapest = (ss: Segment[]) =>
      ss.reduce((a, b) => b.html.length < a.html.length ? b : a);
    if (sheetless && update.segments.length === clean.size && clean.size) {
      clean.delete(cheapest(update.segments));
    }
    const view = previewView();
    // The model knows what is pending from here, not from the first landing.
    // A laid segment gone or moved re-plans the slots: the view follows, so
    // its indexes stay the model's.
    const order = () => model.slots().map((x) => x.segment).join("\x1f");
    const planned = order();
    model.setBook(update.segments, keys, sh, update.pageNumbering);
    if (order() !== planned && onScreen && onScreen.pageTemplate !== null) {
      view.sync(model, viewSource()!);
    }
    showProgress(true);
    // A pane dimmed by a style edit dims only the pages still to be laid
    // again, so each lands sharp.
    if ("stale" in container.dataset) {
      dimPending = true;
      delete container.dataset.stale;
      for (const [i, el] of mountedPages(view)) decorate(i, el);
    }
    const queue: Unit[] = update.segments.filter((s) => !clean.has(s)).map((
      s,
    ) => ({ segment: s, tail: null }));
    // A first build starts at the reader's line; after that, nearest the
    // centred page.
    const line = targetLine;
    let first = model.pageCount() || line === null
      ? undefined
      : update.segments.findLast((s) => s.line <= line);
    const index = new Map(update.segments.map((s, i) => [s, i]));
    view.hold(first?.id ?? null);
    // Each turn, as the reader may have scrolled. Units not pending in the
    // model (laid again for the seed, or for sheets) go after.
    const pick = (): Unit | undefined => {
      if (!queue.length) return;
      const rank = new Map(
        queueOrder(model, view.centerPage()).map((id, i) => [id, i]),
      );
      const of = (u: Unit) =>
        u.segment === first
          ? -1
          : rank.get(u.segment.id) ?? rank.size + index.get(u.segment)!;
      let at = 0;
      queue.forEach((u, i) => {
        if (of(u) < of(queue[at]!)) at = i;
      });
      first = undefined;
      return queue.splice(at, 1)[0];
    };
    // The one segment edited, its pages up to the edit intact: the restart
    // page is the page where the first changed block starts, and the tail
    // runs from there until a page ends where an old one did. A restart page
    // that opens mid-block opens the tail with that continuation as Paged.js
    // laid it, so the page lays out again as it did.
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
    const times = new Map<Segment, number>();
    const landedIds = new Set([...clean].map((s) => s.id));
    let cur = seed; // the folios the units are laid under
    let stuck = false;
    const layOut = async ({ segment: s, tail }: Unit): Promise<Landing> => {
      if (cancelled) throw CANCELLED;
      const key = keyOf(update, s, cur);
      keys.set(s, key);
      const hit = !tail && cacheKey !== null && generations.has(sh) &&
        await readSegment(store, key);
      if (cancelled) throw CANCELLED;
      if (hit) {
        did.cached++;
        const { row } = hit;
        return {
          segment: s,
          problems: row.problems,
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
        () => laidHere++,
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
      if (kept === null) {
        kept = raw;
        insertSheets(sheets, sh);
      }
      if (result.perRun || raw !== kept) throw WHOLE;
      const q = tail && result.converged >= 0
        ? tail.restart + result.converged + 1
        : -1;
      did.laid++;
      did.pages += result.pages.length;
      measure(
        `preview: lay out ${s.id}`,
        laidFrom,
        `${result.pages.length} pages${
          tail ? `, a tail from page ${tail.restart + 1}` : ""
        }`,
      );
      const info = result.pages.map(infoOf);
      const { problems } = result;
      // As laid out alone: a fill numbers and places them.
      const alone = result.pages.map((p) =>
        tokenImages(shiftLines(p.html, -s.line), update.imageUrls)
      );
      if (!tail) {
        const row = { pages: movePages(info, -s.line), problems };
        saves.push({ key, row, pages: alone });
        return { segment: s, problems, info };
      }
      tail.q = q < 0 ? tail.row.pages.length : q;
      const { restart, row: had } = tail;
      did.tail = `tail of ${s.id}: from page ${restart + 1}, ${
        q < 0
          ? "never met the old pages, so laid to the end"
          : `met the old pages at ${q + 1}`
      }`;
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
            result.pages.length - (tail.q - restart),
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
        problems: row.problems,
        info: movePages(row.pages, s.line),
      };
    };
    // A segment printing a folio that moved goes again, at most three times,
    // as settleSegments does. Only once nothing else is queued: the folios
    // move with every landing until then.
    const requeue = () => {
      for (const s of update.segments) {
        if (!s.reads.length || keyOf(update, s, cur) === keys.get(s)) continue;
        if ((times.get(s) ?? 0) >= 3) {
          stuck = true;
          continue;
        }
        queue.push({ segment: s, tail: null });
        did.requeued++;
      }
    };
    // Lands units: their rows are stored, the model plans the book, and the
    // view fills what changed.
    const land = (batch: Landing[]): void => {
      did.landings++;
      model.setBook(update.segments, keys, sh, update.pageNumbering);
      for (const l of batch) {
        model.setLaid(l.segment.id, keys.get(l.segment)!, l.info, l.problems);
        landedIds.add(l.segment.id);
      }
      // A segment whose key held is laid out the same under these sheets
      // (its key names every rule reaching it), so the old ones can go.
      for (const s of update.segments) {
        const m = model.segment(s.id);
        if (m?.pages && !m.pending && m.generation !== sh) {
          model.setLaid(s.id, m.key, m.pages, m.problems);
        }
      }
      carried = [];
      // Its page indexes are the old slots'; the pages it dimmed keep their
      // mark until they fill again.
      stale = null;
      cur = seed = model.seed();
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
      const gen = generations.get(sh)!;
      const { pageTemplate } = gen;
      onScreen = {
        store,
        generation: sh,
        ofManifest: cacheKey !== null,
        pageTemplate,
        numbering: update.pageNumbering,
        ornaments,
        segments,
        imageUrl: (n) => update.imageUrls[n] ?? "",
      };
      // While pages of another style generation show, the manifest (one
      // generation's sheets) would restore them under the wrong ones; and a
      // book with chapters never laid is not one to restore.
      const mixed = model.segments().some((m) =>
        m.generation !== sh || !m.pages
      );
      if (cacheKey === null) {
        screenFrom = from;
        owed = null;
        saveRows(writes, () => store.write(writes));
      } else {
        const render: CachedRender = {
          build: BUILD_ID,
          styleHash: sh,
          bookTitle: update.bookTitle,
          styles: gen.styles,
          pageTemplate,
          fontLinks: update.fontLinks,
          pageNumbering: update.pageNumbering,
          ornaments: update.pageOrnaments,
          paintCss: bookPaint,
          seed,
          problems: known(),
          segments,
        };
        manifest = render;
        screenFrom = from;
        const own = mixed ? undefined : { id: cacheKey, render };
        owed = from === "buffer" && own ? render : null;
        // Never throws, and the render shouldn't wait on it.
        saveRows(writes, async () => {
          const t = performance.now();
          const ok = await store.write(
            writes,
            from === "file" ? own : undefined,
          );
          measure("preview: save to cache", t, `${writes.length} segments`);
          return ok;
        });
      }
      view.sync(model, viewSource()!);
      setFontLinks(update.fontLinks, { keep: !sweepGenerations(sh) });
      fitPreview(container);
    };
    const told = (landed?: Segment) => {
      if (!queue.length) requeue();
      const done = settled(model, !queue.length);
      // Contents and {ref} numbers were written from the seed their segment
      // was laid under (spec §7.6). Once a change: the attribute is an
      // ancestor of every page.
      const moving = !done &&
        update.segments.some((s) =>
          s.reads.length && keyOf(update, s, cur) !== keys.get(s)
        );
      if (moving !== "seedMoving" in container.dataset) {
        container.toggleAttribute("data-seed-moving", moving);
      }
      showProgress(true);
      const line = edited;
      landingHeard({
        settled: done,
        cursor: line !== null && !!landed &&
          update.segments.findLast((s) => s.line <= line) === landed,
      });
    };
    const work = async () => {
      if (!queue.length) {
        land([]);
        told();
      }
      for (let unit; (unit = pick());) {
        times.set(unit.segment, (times.get(unit.segment) ?? 0) + 1);
        land([await layOut(unit)]);
        told(unit.segment);
      }
      if (stuck) {
        carried = [...carried, {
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
              // One flow lands once: no count to give until it does.
              showProgress(true, false);
              return false;
            },
          ),
          abort.promise,
        ]);
      }
      if (!segmented) {
        whole = await Promise.race([
          frame.lay(
            { ...request(update.html, seed), whole: { ornaments } },
          ),
          abort.promise,
        ]);
      }
    } catch (err) {
      sweepGenerations();
      stage.remove();
      delete container.dataset.seedMoving;
      if (err === CANCELLED) {
        measure(
          "preview",
          t0,
          `cancelled for a newer update, after ${did.laid} segments laid out`,
        );
      }
      // Whoever waited on this render gets the outcome of the one replacing it.
      if (err === CANCELLED && queuedUpdate) return queuedUpdate.done.promise;
      if (err === CANCELLED) return known(); // a restore took the screen
      // The pages on screen stay, so Print is decided on them.
      model.revert(new Map(onScreen?.segments.map((x) => [x.id, x.key])));
      throw err;
    }
    stage.remove();
    if (whole) {
      delete container.dataset.seedMoving;
      // Its sheets hold rules for this run's elements: a generation of its
      // own.
      const run = ++wholeRuns;
      const gen = `${sh}-${run}`;
      insertSheets(whole.sheets!, gen);
      seed = whole.whole!.seed;
      carried = [];
      stale = null;
      lastSegments = new Map();
      // Never in IndexedDB: a whole flow has no segment keys to restore by.
      // ponytail: the book's pages held in memory; store them per page if a
      // whole-book flow grows too big for that.
      const one: Segment = { ...WHOLE_SEGMENT, line: 0 };
      const key = `whole\x1f${run}`;
      const rows = memoryStore();
      void rows.write([{
        key,
        row: { pages: whole.pages.map(infoOf), problems: whole.problems },
        pages: whole.pages.map((p) => p.html),
      }]);
      onScreen = {
        store: rows,
        generation: gen,
        ofManifest: !!book,
        pageTemplate: null,
        numbering: update.pageNumbering,
        ornaments,
        segments: [{ ...one, key }],
        imageUrl: (n) => update.imageUrls[n] ?? "",
      };
      screenFrom = from;
      owed = null;
      model.setBook(
        [one],
        new Map([[one, key]]),
        gen,
        update.pageNumbering,
      );
      model.setLaid(
        one.id,
        key,
        whole.pages.map(infoOf),
        whole.problems,
      );
      previewView().sync(model, viewSource()!);
      sweepGenerations();
      setFontLinks(update.fontLinks);
      fitPreview(container);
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
          `${did.landings} landings`,
        ].filter(Boolean).join("; "),
    );
    return known();
  } finally {
    rendering = false;
    cancelCurrent = null;
    delete container.dataset.rendering;
    showProgress(false);
    if (queuedUpdate) {
      const next = queuedUpdate;
      queuedUpdate = null;
      // targetHash is already the queued update's hash; clear it so the
      // sameness check doesn't skip the very render it was set for.
      targetHash = null;
      renderPreview(next.update, next.container, next.cacheKey, next.from)
        .then(next.done.resolve, next.done.reject);
    }
    // A queued update has just started the next render.
    if (!rendering) renderingChanged(false);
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
  for (const { els } of generations.values()) for (const el of els) el.remove();
  generations.clear();
  pending = null;
  return dropped?.done;
}

// Put a cached render on screen without laying out: the manifest plans the
// book, and each page is parsed when its slot fills. targetHash is set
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
  setGeneration(render.styleHash, {
    els: addStyles(render.styles),
    styles: render.styles,
    pageTemplate: render.pageTemplate,
  });
  setPaint(render.paintCss ?? "");
  bookPaint = render.paintCss ?? "";
  screenFrom = "file";
  owed = null;
  container.replaceChildren();
  const segments = render.segments.map((s) => ({ ...s, html: "", reads: [] }));
  model.setBook(
    segments,
    new Map(segments.map((s) => [s, s.key])),
    render.styleHash,
    render.pageNumbering,
  );
  segments.forEach((s, i) => {
    const { row } = cached.segments[i]!;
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
  // A cached render was read from IndexedDB, so its rows are there.
  onScreen = {
    store: idbStore() ?? noIdb,
    generation: render.styleHash,
    ofManifest: true,
    pageTemplate: render.pageTemplate,
    numbering: render.pageNumbering,
    ornaments,
    segments: render.segments,
    imageUrl,
  };
  manifest = render;
  targetHash = target(
    render.styleHash,
    render.segments.map((s) => s.key),
    render.pageNumbering,
    render.ornaments,
  );
  // The saved problems hold checks of pages that won't fill until read.
  seed = render.seed;
  carried = render.problems;
  stale = null;
  lastSegments = new Map();
  previewView().sync(model, viewSource()!);
  fitPreview(container);
  dropped?.resolve(known());
}

/** No pages: nothing to show until the next render. */
export function clearPreview(container: HTMLElement): void {
  const dropped = dropScreen();
  container.replaceChildren();
  targetHash = null;
  seed = {};
  carried = [];
  model.clear();
  onScreen = null;
  lastSegments = new Map();
  screenFrom = "file";
  owed = null;
  dropped?.resolve([]);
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
export function markEdited(
  container: HTMLElement,
  line: number | null,
  scroll = true,
): void {
  for (const el of container.querySelectorAll("[data-edit-hl]")) {
    el.removeAttribute("data-edit-hl");
  }
  edited = line;
  if (line === null) return;
  const { at, hits } = blocksAt(line);
  if (at < 0) return;
  for (const el of hits) el.setAttribute("data-edit-hl", "");
  if (!scroll) return;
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
  const to = next < 0 ? model.pageCount() : next;
  stale = stale
    ? { from: Math.min(stale.from, from), to: Math.max(stale.to, to) }
    : { from, to };
  const els = mountedPages();
  for (let i = from; i < to; i++) {
    const p = els.get(i);
    if (p) p.dataset.stale = "";
  }
}

// What markEdited and staleFrom marked, for the pages filled since.
let edited: number | null = null;
let stale: { from: number; to: number } | null = null;
// A style edit dimmed the pane: every page of a pending segment dims.
let dimPending = false;
function decorate(index: number, el: HTMLElement): void {
  const seg = model.slots()[index]?.segment;
  el.toggleAttribute("data-unsaved", seg != null && unsaved.has(seg));
  if (stale && index >= stale.from && index < stale.to) el.dataset.stale = "";
  const at = dimPending ? model.slots()[index]?.segment : null;
  if (at && model.segment(at)?.pending) el.dataset.stale = "";
  if (edited === null) return;
  for (const hit of blocksAt(edited).hits) hit.setAttribute("data-edit-hl", "");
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
  stale = null;
  dimPending = false;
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
): Omit<PreviewLink, "printCheck" | "onPrintCheck"> {
  const view = windowedView(container);
  // The entry highlight() has on, for the pages filled since.
  let lit: StyleEntry | null = null;
  view.onFill((_, el) => {
    if (lit) {
      for (const m of liveMatches(lit, el)) {
        m.toggleAttribute("data-style-hl", true);
      }
    }
  });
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
    counted,
    endsWithColophon: () => model.endsWithColophon(),
    pageOf: (id) => model.pageOfAnchor(id),
    async pagesFor(key) {
      const e = entryOf(key);
      return e ? (await pagesOf(e)).length : 0;
    },
    highlight(key, on) {
      const e = entryOf(key);
      if (!e) return;
      if (on) lit = e;
      else if (lit?.key === key) lit = null;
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
      // An unfilled page fills once scrolled to.
      if (at !== undefined) view.scrollToPage(at, "start");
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
  // The page's own chapter, from its segment's first page: an opener's
  // entry carries no title (it has no running head).
  const chapterOf = (at: number) => {
    const id = model.slots()[at]?.segment;
    return (id && model.segment(id)?.pages?.[0]?.facts.chapterTitles[0]) ||
      "Page –";
  };
  const update = () => {
    raf = 0;
    const at = previewView().centerPage();
    // No count until every chapter is laid once; and no number at all past
    // a chapter never laid (spec §7.6), so the chapter it is in.
    out.textContent = at < 0
      ? ""
      : standing(model, at) === "unknown"
      ? chapterOf(at)
      : counted()
      ? `Page ${at + 1} of ${model.pageCount()}`
      : `Page ${at + 1}`;
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  container.addEventListener("scroll", schedule, { passive: true });
  indicatorChanged = schedule;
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
  const page = previewView().pageSize();
  if (!page) return;
  const spread = 2 * page.width + SPREAD_GAP;
  const k = Math.min(1, (container.clientWidth - PANE_PADDING) / spread);
  // Set on the container (not .pagedjs_pages, which Paged.js recreates) so the
  // zoom survives re-renders and pages don't flash at 1:1 mid-render. app.css
  // applies it to the live pages, and to each finished page of a staged render.
  container.style.setProperty("--preview-fit", k.toFixed(3));
}

const decorated = new WeakSet<PreviewView>();
export function previewView(): PreviewView {
  const view = windowedView(document.getElementById("preview")!);
  if (!decorated.has(view)) {
    decorated.add(view);
    view.onFill(decorate);
    view.onProblems((i, found) => {
      const src = viewSource();
      model.setChecked(i, found, src ? furnitureOf(src) : "");
      problemsChanged(known());
    });
  }
  return view;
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
