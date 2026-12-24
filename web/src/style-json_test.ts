import { assert, assertEquals, assertMatch } from "@std/assert";
import { applyTheme, THEMES } from "../../metadata/themes.ts";
import type { Metadata } from "../../metadata/types.ts";
import { changedSections, readStyleJson, savedForm } from "./style-json.ts";

const read = (o: unknown) => readStyleJson(JSON.stringify(o), "0.8");
const held = (o: unknown) => {
  const r = read(o);
  return "error" in r ? r.error : "";
};

Deno.test("style json: what the panel only holds is neither shown nor saved", () => {
  const meta = {
    spec: "0.8",
    fonts: { body: "EB Garamond", new: "" },
    colors: { fresh: "" },
    is: { letter: {}, note: { color: "red" } },
    elements: { chapter: { title: {} } },
  } as Metadata;
  assertEquals(savedForm(meta), {
    spec: "0.8",
    fonts: { body: "EB Garamond" },
    is: { note: { color: "red" } },
  });
});

Deno.test("style json: only changed sections save; a removed one is null, order counts", () => {
  const a: Metadata = {
    fonts: { body: "A" },
    colors: { ink: "red" },
    elements: { body: { margin: "0", "margin-top": "1em" } },
  };
  const b: Metadata = {
    fonts: { body: "A" },
    elements: { body: { "margin-top": "1em", margin: "0" } },
  };
  assertEquals<unknown>(changedSections(a, b), {
    colors: null,
    elements: b.elements,
  });
});

Deno.test("style json: text that can't be saved says why", () => {
  const broken = readStyleJson('{\n  "a": "b"\n  "c": 1\n}', "0.8");
  assertMatch("error" in broken ? broken.error : "", /near line 3\.$/);
  assertEquals(held([]), "the file needs settings in { }.");
  assertEquals(held({ page: {} }), 'leave spec at "0.8".');
  const say = (o: object) => held({ spec: "0.8", ...o });
  assertEquals(
    say({ elements: { chapter: { title: { "font-size": 12 } } } }),
    "put elements.chapter.title.font-size in quotes.",
  );
  assertEquals(
    say({ page: { margins: "1in" } }),
    "page.margins needs settings in { }.",
  );
  assertEquals(
    say({ running: { odd: {} } }),
    "running.odd needs a list in [ ].",
  );
  assertEquals(
    say({ running: { odd: [{}] } }),
    "running.odd[0] needs an area and a content.",
  );
  assertEquals(
    say({ toc: { headings: "true" } }),
    "toc.headings is true or false, without quotes.",
  );
});

Deno.test("style json: a key this app doesn't know is kept", () => {
  assertEquals<unknown>(
    read({ spec: "0.8", later: { x: 1 }, page: { y: 2 } }),
    {
      meta: { spec: "0.8", later: { x: 1 }, page: { y: 2 } },
    },
  );
});

Deno.test("style json: the fixtures and every theme can be saved as they are", async () => {
  const books = [
    "metadata/testdata/valid/metadata.json",
    "server/testdata/demo-book/metadata.json",
    "templates/metadata.json",
    "testdata/common-sense/metadata.json",
    "testdata/great-gatsby/metadata.json",
  ].map((p) => new URL(`../../${p}`, import.meta.url));
  for (const url of books) {
    const meta = JSON.parse(await Deno.readTextFile(url));
    for (const t of THEMES) {
      const r = readStyleJson(
        JSON.stringify(applyTheme(meta, t.slug)),
        meta.spec,
      );
      assert("meta" in r, `${url} in ${t.slug}: ${JSON.stringify(r)}`);
    }
  }
});
