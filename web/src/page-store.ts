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

export interface PageStore {
  segment(key: string): Promise<SegmentRow | null>;
  /** Pages `from` (default 0) up to `to` (exclusive, default all); null when
   * the segment or any page in the range is missing. */
  pages(key: string, from?: number, to?: number): Promise<string[] | null>;
  put(key: string, row: SegmentRow, pages: string[]): Promise<void>;
  /** A tail's save: `to` gets `from`'s pages before `restart`, then `pages`,
   * then `from`'s pages from `end` on with their lines shifted by `shift`.
   * Writes nothing when `from` is missing. */
  splice(
    from: string,
    to: string,
    row: SegmentRow,
    restart: number,
    end: number,
    pages: string[],
    shift: number,
  ): Promise<void>;
  /** Null when any segment it names has no meta row (a restore is all or
   * nothing). */
  manifest(id: string): Promise<CachedRender | null>;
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
    put(key, row, pages) {
      rows.set(key, { row, pages: [...pages] });
      return Promise.resolve();
    },
    splice(from, to, row, restart, end, pages, shift) {
      const old = rows.get(from);
      if (old) {
        rows.set(to, {
          row,
          pages: spliced(old.pages, restart, end, pages, shift),
        });
      }
      return Promise.resolve();
    },
    manifest(id) {
      const b = books.get(id);
      return Promise.resolve(
        b && b.segments.every((s) => rows.has(s.key)) ? b : null,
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
    async put(key, row, pages) {
      await transact("readwrite", (s) => {
        idbPut(s, key, row, pages);
        return () => {};
      });
    },
    async splice(from, to, row, restart, end, pages, shift) {
      await transact("readwrite", (s) => {
        const head = s.pages.getAll(pageRange(from, 0, restart));
        const tail = s.pages.getAll(pageRange(from, end));
        const meta = s.meta.get(from);
        meta.onsuccess = () => {
          if (!meta.result) return;
          // Requests run in order, so head and tail have read the old rows
          // before put deletes them (when from === to).
          idbPut(s, to, row, [
            ...head.result as string[],
            ...spliced(tail.result as string[], 0, 0, pages, shift),
          ]);
        };
        return () => {};
      });
    },
    async manifest(id) {
      return await transact("readonly", (s) => {
        const book = s.books.get(id);
        const rows: IDBRequest<number>[] = [];
        book.onsuccess = () => {
          for (
            const seg of (book.result as CachedRender | undefined)?.segments ??
              []
          ) {
            rows.push(s.meta.count(seg.key));
          }
        };
        return () => {
          const render = book.result as CachedRender | undefined;
          return render && rows.every((r) => r.result > 0) ? render : null;
        };
      });
    },
    async saveManifest(id, render) {
      await transact("readwrite", (s) => {
        const old = s.books.get(id);
        old.onsuccess = () => {
          const next = withKept(old.result as CachedRender | undefined, render);
          s.books.put(next.render, id);
          if (next.sweep) idbSweep(s);
        };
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
