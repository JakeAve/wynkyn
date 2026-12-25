// server/book-zip.ts — a bundle: a book's folder as one zip, to keep or send (spec
// §7.9), and back: unzipping gives `<book>/` with its files, which "Import a
// folder", "Import a file" and `deno task bml` all take as-is.
import { strToU8, unzipSync, zipSync } from "fflate";
import { safeName, slugify } from "./editions.ts";
import { safeImageName } from "./images.ts";
import type { BookStore } from "./store.ts";

const MANUSCRIPT = "manuscript.md";

/** Whether `rel`, a path inside a book's folder, is the book's own: what a zip
 * carries and what an import takes. The zip may be a stranger's, so a name
 * that could leave the folder is not. */
export function isBookFile(rel: string): boolean {
  if ([MANUSCRIPT, "metadata.json", "dictionary.json"].includes(rel)) {
    return true;
  }
  const [, dir, name] =
    rel.match(/^(editions|images|\.history\/(?:objects|versions))\/([^/]+)$/) ??
      [];
  if (!dir || !name) return false;
  if (dir === "editions") {
    return name.endsWith(".json") && safeName(name.slice(0, -5));
  }
  return safeImageName(name);
}

export async function bookFiles(
  store: BookStore,
  book: string,
  history = false,
): Promise<string[]> {
  const rels = ["metadata.json", "dictionary.json"];
  for (const dir of ["editions", "images"]) {
    for (const name of await store.listDir(`${book}/${dir}`)) {
      rels.push(`${dir}/${name}`);
    }
  }
  if (history) {
    for (const dir of ["objects", "versions"]) {
      for (const name of await store.listDir(`${book}/.history/${dir}`)) {
        rels.push(`.history/${dir}/${name}`);
      }
    }
  }
  // Last: copyBooks counts a book present by its manuscript.
  return [...rels.filter(isBookFile), MANUSCRIPT];
}

const README =
  `This is a Wynkyn bundle: a book and everything needed to edit and print it.

To open it in Wynkyn: go to https://jakeave.github.io/wynkyn/app/, choose
Import a file, and pick the zip this came in.

To read it without Wynkyn: manuscript.md is plain text and opens in any text
editor. metadata.json and editions/ hold the styling, images/ the pictures.
`;

async function zipBooks(
  store: BookStore,
  books: string[],
  prefix: string,
  history = false,
): Promise<Uint8Array<ArrayBuffer>> {
  const files: Record<string, Uint8Array> = {};
  for (const book of books) {
    files[`${prefix}${book}/README.txt`] = strToU8(README);
    for (const rel of await bookFiles(store, book, history)) {
      const data = await store.read(`${book}/${rel}`);
      if (data) files[`${prefix}${book}/${rel}`] = data;
    }
  }
  return new Uint8Array(zipSync(files, { level: 9 })); // a plain ArrayBuffer, for Blob
}

export const zipBook = (
  store: BookStore,
  book: string,
  opts: { history?: boolean } = {},
): Promise<Uint8Array<ArrayBuffer>> =>
  zipBooks(store, [book], "", opts.history);

// Under `Books/`, so the unzipped folder opens as a library.
export const zipLibrary = (
  store: BookStore,
  books: string[],
): Promise<Uint8Array<ArrayBuffer>> => zipBooks(store, books, "Books/");

// The folders in the zip that hold a manuscript.md, "" for its top level,
// read from its directory alone.
function bookRoots(bytes: Uint8Array): string[] {
  const roots: string[] = [];
  unzipSync(bytes, {
    filter: ({ name }) => {
      if (name === MANUSCRIPT || name.endsWith(`/${MANUSCRIPT}`)) {
        roots.push(name.slice(0, -MANUSCRIPT.length));
      }
      return false;
    },
  });
  return roots;
}

export function isBookZip(bytes: Uint8Array): boolean {
  try {
    return bookRoots(bytes).length > 0;
  } catch {
    return false; // not a zip
  }
}

/** The books in a zip, each named by its folder (or by the zip, `name`, when
 * its files are at the top), with its files by their path in the book. */
export function unzipBooks(
  bytes: Uint8Array,
  name: string,
): { slug: string; files: Record<string, Uint8Array> }[] {
  return bookRoots(bytes).map((root) => {
    const files = unzipSync(bytes, {
      filter: (f) =>
        f.name.startsWith(root) && isBookFile(f.name.slice(root.length)),
    });
    const folder = root.split("/").at(-2) ??
      name.replace(/(\.wynkyn)?(\.zip)?$/i, "");
    return {
      slug: slugify(folder) || "book",
      files: Object.fromEntries(
        Object.entries(files).map(([k, v]) => [k.slice(root.length), v]),
      ),
    };
  });
}
