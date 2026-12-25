import { assertEquals, assertRejects } from "@std/assert";
import { strToU8, unzipSync, zipSync } from "fflate";
import { type BookStore, diskStore } from "./store.ts";
import { memoryStore } from "../testing/memory-store.ts";
import { unzipBooks, zipBook, zipLibrary } from "./book-zip.ts";
import { BookService, ServiceError } from "./book-service.ts";

const root = new URL("testdata", import.meta.url).pathname;
const files = [
  "README.txt",
  "editions/pocket.json",
  "images/ornament.svg",
  "manuscript.md",
  "metadata.json",
];

for (
  const [name, zip, prefix] of [
    ["zipBook", zipBook, ""],
    ["zipLibrary", (s: BookStore, b: string) => zipLibrary(s, [b]), "Books/"],
  ] as const
) {
  Deno.test(`${name}: the book's files under ${prefix}<book>/, nothing else`, async () => {
    const out = unzipSync(await zip(diskStore(root), "demo-book"));
    assertEquals(
      Object.keys(out).sort(),
      files.map((f) => `${prefix}demo-book/${f}`),
    );
    assertEquals(
      new TextDecoder().decode(out[`${prefix}demo-book/manuscript.md`]),
      await Deno.readTextFile(`${root}/demo-book/manuscript.md`),
    );
  });
}

Deno.test("zipBook: .history/ only when asked", async () => {
  const store = memoryStore();
  await store.write("b/manuscript.md", "text");
  await store.write("b/.history/objects/abc", "x");
  await store.write("b/.history/versions/v.json", "{}");
  const keys = async (opts?: { history?: boolean }) =>
    Object.keys(unzipSync(await zipBook(store, "b", opts))).sort();
  assertEquals(await keys(), ["b/README.txt", "b/manuscript.md"]);
  assertEquals(await keys({ history: true }), [
    "b/.history/objects/abc",
    "b/.history/versions/v.json",
    "b/README.txt",
    "b/manuscript.md",
  ]);
});

Deno.test("importZip: a downloaded book comes back whole, beside one of its name", async () => {
  const src = diskStore(root);
  const have = new Map([
    ["demo-book/manuscript.md", strToU8("ours")],
    ["demo-book-2/metadata.json", strToU8("no manuscript yet")],
  ]);
  const service = new BookService({ store: memoryStore(have) });
  try {
    const zip = await zipBook(src, "demo-book");
    assertEquals(await service.importZip(zip, "demo-book.zip"), [
      "demo-book-3",
    ]);
    assertEquals(have.get("demo-book/manuscript.md"), strToU8("ours"));
    assertEquals(
      have.get("demo-book-2/metadata.json"),
      strToU8("no manuscript yet"),
    );
    const added = [...have.keys()].filter((k) => k.startsWith("demo-book-3/"));
    assertEquals(
      added.sort(),
      files.filter((f) => f !== "README.txt").map((f) => `demo-book-3/${f}`),
    );
    for (const path of added) {
      assertEquals(
        have.get(path),
        new Uint8Array(
          (await src.read(path.replace("demo-book-3/", "demo-book/")))!,
        ),
      );
    }
    assertEquals(
      await service.importZip(await zipLibrary(src, ["demo-book"]), "x.zip"),
      ["demo-book-4"],
      "a library's zip, its books under Books/",
    );
  } finally {
    await service.stop();
  }
});

Deno.test("importZip: refuses what is not a book, and writes nothing", async () => {
  const have = new Map<string, Uint8Array>();
  const service = new BookService({ store: memoryStore(have) });
  try {
    for (
      const bytes of [
        strToU8("not a zip"),
        zipSync({ "photos/a.png": strToU8("x") }),
        zipSync({
          "b/manuscript.md": strToU8("x"),
          "b/metadata.json": strToU8("{"),
        }),
      ]
    ) {
      await assertRejects(
        () => service.importZip(new Uint8Array(bytes), "b.zip"),
        ServiceError,
      );
    }
    assertEquals([...have.keys()], []);
  } finally {
    await service.stop();
  }
});

Deno.test("unzipBooks: only a book's own files, none that leave its folder", () => {
  const x = strToU8("x");
  const books = unzipBooks(
    zipSync({
      "manuscript.md": x,
      "images/a.png": x,
      "images/..": x,
      "images/../../evil": x,
      "../evil": x,
      "editions/..json": x,
      "export/book.pdf": x,
      ".DS_Store": x,
    }),
    "My Book.wynkyn.zip",
  );
  assertEquals(books.map((b) => [b.slug, Object.keys(b.files).sort()]), [
    ["my-book", ["images/a.png", "manuscript.md"]],
  ]);
});
