import { assertEquals } from "@std/assert";
import type { Metadata } from "../../metadata/types.ts";
import { bookParts, catalogFor } from "./style-catalog.ts";
import { changedEntry, resetEntry } from "./style-reset.ts";

const book = () =>
  ({
    language: "es",
    elements: {
      body: { "font-family": "body", "font-size": "11pt" },
      toc: {
        "toc-part": {
          "font-size": "12pt",
          "white-space": "nowrap",
          number: { color: "ink" },
        },
      },
      chapter: {
        "padding-top": "90pt",
        number: { "font-size": "9pt" },
        title: { "font-size": "20pt" },
      },
      dedication: { width: "80%" },
    },
    numbering: {
      chapters: { style: "arabic", show: true, suffix: "", "per-part": false },
      parts: { style: "words" },
      verses: { show: { dropcap: true } },
    },
    "one-page": { dedication: false },
    is: { shout: { "font-weight": "700" }, plain: {} },
  }) as unknown as Metadata;

const reset = (key: string) => {
  const meta = book();
  const entry = catalogFor(meta).find((e) => e.key === key)!;
  return { meta, sections: resetEntry(meta, entry) };
};

Deno.test("resetEntry: the entry's own values and paths, no one else's", () => {
  // deno-lint-ignore no-explicit-any
  const cases: Array<[string, string[], (want: any) => void]> = [
    ["toc.toc-part", ["elements"], (m) => {
      m.elements.toc["toc-part"] = { number: { color: "ink" } };
    }],
    ["chapter.number", ["elements", "numbering"], (m) => {
      m.elements.chapter.number = {};
      delete m.numbering.chapters;
    }],
    ["body", ["elements", "language"], (m) => {
      m.elements.body = { "font-family": "body" };
      delete m.language;
    }],
    // The last page setting takes its emptied section with it.
    ["dedication", ["elements", "one-page"], (m) => {
      m.elements.dedication = {};
      delete m["one-page"];
    }],
    ["dropcap", ["numbering"], (m) => delete m.numbering.verses],
    ["is.shout", ["is"], (m) => m.is.shout = {}],
    ["chapter.subtitle", [], () => {}],
  ];
  for (const [key, sections, edit] of cases) {
    const want = book();
    edit(want);
    const got = reset(key);
    assertEquals(got.meta, want, key);
    assertEquals<string[]>(got.sections, sections, key);
  }
});

Deno.test("changedEntry: the entry that differs, by property or path", () => {
  const changed = (part: string, from: Metadata, to: Metadata) =>
    changedEntry(from, to, bookParts(to).find((p) => p.id === part)!);
  const { meta } = reset("chapter.number");
  assertEquals(changed("chapter", meta, book()), "chapter.number");
  assertEquals(changed("contents", meta, book()), undefined);

  const path = book();
  path.numbering!.chapters!.style = "words";
  assertEquals(changed("chapter", path, book()), "chapter.number");

  // A nested entry's change is not its parent's.
  const nested = reset("toc.toc-part.number").meta;
  assertEquals(changed("contents", nested, book()), "toc.toc-part.number");

  // Empty `is` entries come and go with the manuscript (syncIsNames).
  const bare = book();
  delete bare.is!.plain;
  assertEquals(changed("is.plain", bare, book()), undefined);
});
