// web/src/preview-cache.ts — the keys laid-out segments are stored under
// (page-store.ts), so an edit re-lays only the segments it touched, and the
// rewrites that make a segment's pages hold wherever it sits.
import type { PageOrnaments } from "../../metadata/ornaments.ts";
import type {
  PageFacts,
  PageProblem,
  Seed,
  Segment,
} from "../../renderer/page-map-types.ts";
import type {
  DomRule,
  PageNumberingConfig,
} from "../../metadata/css-generator.ts";
import { BUILD_ID } from "../../renderer/build-id.ts";
import { escapeHtml } from "../../renderer/render.ts";
import { idbStore } from "./page-store.ts";

/** A book's manifest: what assembly needs besides the segment rows. */
export interface CachedRender {
  styleHash: string;
  scope: string;
  styles: string[];
  pageTemplate: string;
  fontLinks: string;
  bookTitle?: string;
  pageNumbering: PageNumberingConfig;
  ornaments?: PageOrnaments; // set at assembly, so no segment's key names them
  seed: Seed;
  // The book's problems as laid out: a restore assembles before its images
  // load, so it can't judge them itself.
  problems: PageProblem[];
  segments: Array<
    {
      id: string;
      key: string;
      line: number;
      opens: Segment["opens"];
      ids: string[];
    }
  >;
  // Keys the book named before, newest first: the sweep spares their rows so
  // undoing an edit finds its pages. PageStore.saveManifest keeps it.
  kept?: string[];
}

const SEP = "\x1f"; // ASCII unit separator; cannot appear in HTML/CSS.
const TOKEN = "wynkyn-image:";

// cyrb53: a fast non-cryptographic 53-bit string hash. Sync and available on
// plain http over a LAN IP, where crypto.subtle is undefined.
function hash(parts: string[]): string {
  const text = parts.join(SEP);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

export function styleHash(
  u: { baseCss: string; domCss: string; pagedCss: string; fontLinks: string },
): string {
  return hash([u.baseCss, u.domCss, u.pagedCss, u.fontLinks]);
}

// A compound selector read here: an optional tag, then classes.
const COMPOUND = /^([a-z][a-z0-9-]*)?((?:\.[A-Za-z0-9_-]+)*)$/;

/** Whether a selector can match anything in `html`: some alternative whose
 * every tag and class appears there. A part it can't read counts as present;
 * over-reaching only costs a cache miss. */
export function reacher(html: string): (selector: string) => boolean {
  const classes = new Set(
    [...html.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)),
  );
  const tags = new Set(
    [...html.matchAll(/<([a-z][a-z0-9-]*)/g)].map((m) => m[1]!),
  );
  return (selector) =>
    selector.split(",").some((alt) =>
      alt.trim().split(/\s*>\s*|\s+/).every((part) => {
        const m = part.match(COMPOUND);
        return !m || ((!m[1] || tags.has(m[1])) &&
          m[2]!.split(".").slice(1).every((c) => classes.has(c)));
      })
    );
}

/** The styles one segment's layout depends on: base.css, the paged CSS and
 * the DOM rules that reach it. Font links are left out: a family changes
 * pages only through a `font-family` rule, whose text names it. */
export function segmentStyleHash(
  s: Segment,
  u: { baseCss: string; pagedCss: string; domRules: DomRule[] },
): string {
  const reaches = reacher(s.html);
  return hash([
    u.baseCss,
    u.pagedCss,
    ...u.domRules.filter((r) => reaches(r.selector)).map((r) => r.css),
  ]);
}

/** Names a segment's layout: its own text (wherever it sits in the
 * manuscript, whatever URL its images have this session), its styles
 * (`segmentStyleHash`), the page numbers it prints and the layout code. `pageNumbering` is left
 * out: assembly applies it, so a numbering change lays out nothing. */
export function segmentKey(
  s: Segment,
  segmentStyle: string,
  seed: Seed,
  imageUrls: Record<string, string>,
): string {
  return hash([
    tokenImages(shiftLines(s.html, -s.line), imageUrls),
    segmentStyle,
    ...s.reads.map((a) => seed[a] ?? "000"),
    BUILD_ID,
  ]);
}

/** Adds `delta` to every `data-line`. */
export function shiftLines(html: string, delta: number): string {
  return html.replace(
    /data-line="(-?\d+)"/g,
    (_, n: string) => `data-line="${Number(n) + delta}"`,
  );
}

/** Image URLs (file name → URL, `BuildResult.imageUrls`) → `wynkyn-image:<name>`. */
export function tokenImages(
  html: string,
  imageUrls: Record<string, string>,
): string {
  for (const [name, url] of Object.entries(imageUrls)) {
    const token = `"${TOKEN}${encodeURIComponent(name)}"`;
    html = html.replaceAll(`"${escapeHtml(url)}"`, () => token);
  }
  return html;
}

/** `wynkyn-image:<name>` → this session's URL for the file. */
export function untokenImages(
  html: string,
  url: (name: string) => string,
): string {
  return html.replace(
    new RegExp(`"${TOKEN}([^"]*)"`, "g"),
    (_, n: string) => `"${escapeHtml(url(decodeURIComponent(n)))}"`,
  );
}

export function cacheId(book: string, edition: string | null): string {
  return `${book}|${edition ?? ""}`;
}

// Shims over the PageStore until preview.ts and app.ts use it (preview PR 2,
// task 3). Pages are split back out with a template, so browser only.
export interface CachedSegment {
  pages: string;
  facts: PageFacts[];
  problems: PageProblem[];
}

export async function loadCachedSegment(
  key: string,
): Promise<CachedSegment | null> {
  const store = idbStore();
  const row = await store?.segment(key);
  const pages = row && await store!.pages(key);
  return pages
    ? {
      pages: pages.join(""),
      facts: row.pages.map((p) => p.facts),
      problems: row.problems,
    }
    : null;
}

export async function loadCachedRender(
  id: string,
): Promise<{ render: CachedRender; segments: CachedSegment[] } | null> {
  const render = await idbStore()?.manifest(id);
  if (!render) return null;
  const segments: CachedSegment[] = [];
  for (const s of render.segments) {
    const row = await loadCachedSegment(s.key);
    if (!row) return null;
    segments.push(row);
  }
  return { render, segments };
}

export async function saveCachedRender(
  id: string,
  render: CachedRender,
  rows: Map<string, CachedSegment>,
): Promise<void> {
  const store = idbStore();
  if (!store) return;
  for (const [key, row] of rows) {
    const tpl = document.createElement("template");
    tpl.innerHTML = row.pages;
    await store.put(key, {
      pages: row.facts.map((facts) => ({ facts, firstLine: null, end: null })),
      problems: row.problems,
    }, [...tpl.content.children].map((p) => p.outerHTML));
  }
  await store.saveManifest(id, render);
}

export async function deleteCachedRender(id: string): Promise<void> {
  await idbStore()?.drop(id);
}
