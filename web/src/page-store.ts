// web/src/page-store.ts — laid-out segments by segment key: a meta row (each
// page's PageInfo, problems) and one row of HTML per page, plus one manifest
// per book+edition naming the keys it is assembled from. Page HTML is stored
// with `data-line`s relative to the segment and images tokenised
// (preview-cache.ts), so a key's rows hold wherever the segment sits.
import type { PageProblem } from "../../renderer/page-map-types.ts";
import type { PageInfo } from "./book-model.ts";
import { type CachedRender, shiftLines } from "./preview-cache.ts";

export interface SegmentRow {
  pages: PageInfo[];
  problems: PageProblem[];
}

/** A segment's rows. A splice is a tail's save: `key` gets `from`'s pages
 * before `restart`, then `pages`, then `from`'s pages from `end` on with their
 * lines shifted by `shift`; it writes nothing when `from` is missing. */
export interface Write {
  key: string;
  row: SegmentRow;
  pages: string[];
  splice?: { from: string; restart: number; end: number; shift: number };
}

export interface Manifest {
  id: string;
  render: CachedRender;
}

export interface Restored {
  render: CachedRender;
  segments: { row: SegmentRow; pages: string[] }[];
}

export interface PageStore {
  segment(key: string): Promise<SegmentRow | null>;
  /** Pages `from` (default 0) up to `to` (exclusive, default all); null when
   * the segment or any page in the range is missing. */
  pages(key: string, from?: number, to?: number): Promise<string[] | null>;
  /** Writes the rows in order, then `manifest` as saveManifest would, all
   * or nothing. */
  write(writes: Write[], manifest?: Manifest): Promise<void>;
  /** The manifest and every row it names; null when any is missing. */
  restore(id: string): Promise<Restored | null>;
  /** Saves the manifest; when it names other keys than before, sweeps rows no
   * manifest names or keeps. The keys the old one named are kept a while
   * (`kept`, at most KEEP), so an undo hits. */
  saveManifest(id: string, render: CachedRender): Promise<void>;
  // Courtesy cleanup when an edition is renamed or deleted; an orphan row is
  // never read, it just takes up space until the browser evicts it.
  drop(id: string): Promise<void>;
}

// Rows a book no longer names that are kept for undo, per book.
const KEEP = 300;

function withKept(was: CachedRender | undefined, render: CachedRender) {
  const now = new Set(render.segments.map((x) => x.key));
  const kept = [
    ...new Set([...was?.segments.map((x) => x.key) ?? [], ...was?.kept ?? []]),
  ].filter((k) => !now.has(k)).slice(0, KEEP);
  // Same keys as before: no row lost its name, so there's nothing to sweep.
  const same = was?.segments.length === now.size &&
    was.segments.every((x) => now.has(x.key));
  return { render: { ...render, kept }, sweep: !same };
}

const named = (books: CachedRender[]) =>
  new Set(
    books.flatMap((b) => [...b.segments.map((x) => x.key), ...b.kept ?? []]),
  );

function spliced(
  old: string[],
  restart: number,
  end: number,
  pages: string[],
  shift: number,
): string[] {
  return [
    ...old.slice(0, restart),
    ...pages,
    ...old.slice(end).map((p) => shiftLines(p, shift)),
  ];
}

export function memoryStore(): PageStore {
  const rows = new Map<string, { row: SegmentRow; pages: string[] }>();
  const books = new Map<string, CachedRender>();
  const sweep = () => {
    const keep = named([...books.values()]);
    for (const k of rows.keys()) if (!keep.has(k)) rows.delete(k);
  };
  return {
    segment: (key) => Promise.resolve(rows.get(key)?.row ?? null),
    pages(key, from = 0, to) {
      const r = rows.get(key);
      return Promise.resolve(r ? r.pages.slice(from, to) : null);
    },
    write(writes, manifest) {
      for (const { key, row, pages, splice: sp } of writes) {
        const old = sp ? rows.get(sp.from) : { pages: [] };
        if (!old) continue;
        rows.set(key, {
          row,
          pages: sp
            ? spliced(old.pages, sp.restart, sp.end, pages, sp.shift)
            : [...pages],
        });
      }
      return manifest
        ? this.saveManifest(manifest.id, manifest.render)
        : Promise.resolve();
    },
    restore(id) {
      const render = books.get(id);
      const segments = render?.segments.map((s) => rows.get(s.key));
      return Promise.resolve(
        render && segments!.every((x) => x)
          ? {
            render,
            segments: segments!.map((x) => ({
              row: x!.row,
              pages: [...x!.pages],
            })),
          }
          : null,
      );
    },
    saveManifest(id, render) {
      const next = withKept(books.get(id), render);
      books.set(id, next.render);
      if (next.sweep) sweep();
      return Promise.resolve();
    },
    drop(id) {
      books.delete(id);
      sweep();
      return Promise.resolve();
    },
  };
}

const DB_NAME = "preview-cache";
const META = "segments";
const PAGES = "pages"; // keyed [segment key, page index]
const BOOKS = "books";

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  return dbPromise ??= new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 3);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      // A cache: older layouts are dropped, not migrated.
      const db = req.result;
      for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
      for (const name of [META, PAGES, BOOKS]) db.createObjectStore(name);
    };
    req.onsuccess = () => {
      // Let a tab with a newer version upgrade instead of blocking on us;
      // the next transaction opens the upgraded database.
      req.result.onversionchange = () => {
        req.result.close();
        dbPromise = null;
      };
      resolve(req.result);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

type Stores = {
  meta: IDBObjectStore;
  pages: IDBObjectStore;
  books: IDBObjectStore;
};

// Runs `fn` in one transaction over every store; resolves with what its
// returned getter reads once the transaction commits, or null on any failure.
async function transact<T>(
  mode: IDBTransactionMode,
  fn: (s: Stores) => () => T,
): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([META, PAGES, BOOKS], mode);
      const result = fn({
        meta: tx.objectStore(META),
        pages: tx.objectStore(PAGES),
        books: tx.objectStore(BOOKS),
      });
      tx.oncomplete = () => resolve(result());
      tx.onerror = tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

const pageRange = (key: string, from = 0, to = Infinity) =>
  IDBKeyRange.bound([key, from], [key, to], false, true);

function idbPut(s: Stores, key: string, row: SegmentRow, pages: string[]) {
  s.pages.delete(pageRange(key));
  s.meta.put(row, key);
  pages.forEach((p, i) => s.pages.put(p, [key, i]));
}

function idbWrite(s: Stores, { key, row, pages, splice }: Write) {
  if (!splice) return idbPut(s, key, row, pages);
  const { from, restart, end, shift } = splice;
  const head = s.pages.getAll(pageRange(from, 0, restart));
  const tail = s.pages.getAll(pageRange(from, end));
  const meta = s.meta.get(from);
  meta.onsuccess = () => {
    if (!meta.result) return;
    // Requests run in order, so head and tail have read the old rows
    // before put deletes them (when from === key).
    idbPut(s, key, row, [
      ...head.result as string[],
      ...spliced(tail.result as string[], 0, 0, pages, shift),
    ]);
  };
}

function idbSaveManifest(s: Stores, { id, render }: Manifest) {
  const old = s.books.get(id);
  old.onsuccess = () => {
    const next = withKept(old.result as CachedRender | undefined, render);
    s.books.put(next.render, id);
    if (next.sweep) idbSweep(s);
  };
}

// Deletes the rows no manifest names or keeps.
function idbSweep(s: Stores): void {
  const books = s.books.getAll();
  books.onsuccess = () => {
    const keep = named(books.result as CachedRender[]);
    const keys = s.meta.getAllKeys();
    keys.onsuccess = () => {
      for (const k of keys.result as string[]) {
        if (keep.has(k)) continue;
        s.meta.delete(k);
        s.pages.delete(pageRange(k));
      }
    };
  };
}

/** Null when there is no IndexedDB; a blocked or failing database reads as
 * empty and saves nothing. */
export function idbStore(): PageStore | null {
  if (typeof indexedDB === "undefined") return null;
  return {
    async segment(key) {
      return await transact("readonly", (s) => {
        const req = s.meta.get(key);
        return () => (req.result as SegmentRow | undefined) ?? null;
      });
    },
    async pages(key, from = 0, to) {
      return await transact("readonly", (s) => {
        const meta = s.meta.get(key);
        let req: IDBRequest<unknown[]> | null = null;
        let want = 0;
        meta.onsuccess = () => {
          const row = meta.result as SegmentRow | undefined;
          if (!row) return;
          const stop = Math.min(to ?? row.pages.length, row.pages.length);
          want = Math.max(0, stop - from);
          req = s.pages.getAll(pageRange(key, from, stop));
        };
        return () =>
          req && req.result.length === want ? req.result as string[] : null;
      });
    },
    async write(writes, manifest) {
      await transact("readwrite", (s) => {
        for (const w of writes) idbWrite(s, w);
        if (manifest) idbSaveManifest(s, manifest);
        return () => {};
      });
    },
    async restore(id) {
      return await transact("readonly", (s) => {
        const book = s.books.get(id);
        const reads: [IDBRequest, IDBRequest][] = [];
        book.onsuccess = () => {
          const render = book.result as CachedRender | undefined;
          for (const seg of render?.segments ?? []) {
            reads.push([
              s.meta.get(seg.key),
              s.pages.getAll(pageRange(seg.key)),
            ]);
          }
        };
        return () => {
          const render = book.result as CachedRender | undefined;
          const segments = reads.map(([meta, pages]) => ({
            row: meta.result as SegmentRow | undefined,
            pages: pages.result as string[],
          }));
          return render &&
              segments.every((x) => x.row?.pages.length === x.pages.length)
            ? { render, segments: segments as Restored["segments"] }
            : null;
        };
      });
    },
    async saveManifest(id, render) {
      await transact("readwrite", (s) => {
        idbSaveManifest(s, { id, render });
        return () => {};
      });
    },
    async drop(id) {
      await transact("readwrite", (s) => {
        s.books.delete(id);
        idbSweep(s);
        return () => {};
      });
    },
  };
}
