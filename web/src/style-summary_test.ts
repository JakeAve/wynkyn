import { assert, assertEquals } from "@std/assert";
import type { CssProps, Metadata } from "../../metadata/types.ts";
import { LIARS } from "../../testing/liars.ts";
import { caseOf } from "./config-data.ts";
import { coveredBy, setPaths } from "./facets.ts";
import { catalogFor, getProps, type StyleEntry } from "./style-catalog.ts";
import { phrases, summary } from "./style-summary.ts";

function entryOf(meta: Metadata, key: string): StyleEntry {
  const entry = catalogFor(meta).find((e) => e.key === key);
  assert(entry, key);
  return entry;
}

// The phrases of one entry, given its own properties and the rest of the book.
function said(key: string, props: CssProps, rest: Metadata = {}): string[] {
  const { path } = entryOf({}, key);
  const elements = path.slice(1).reduceRight<unknown>(
    (inner, k) => ({ [k]: inner }),
    props,
  );
  const meta = { ...rest, elements } as Metadata;
  return phrases(meta, entryOf(meta, key));
}

Deno.test("every setting reads as its words", () => {
  const book: Metadata = {
    fonts: { display: "Old Standard" },
    colors: { ink: "#111" },
  };
  const title = "chapter.title";
  const cases: Array<[string, CssProps, string[], Metadata?]> = [
    [title, { "font-family": "display" }, ["Old Standard"], book],
    [title, { "font-family": "serif" }, ["serif"], book],
    [title, { "font-size": "12pt" }, ["12 pt"]],
    [title, { color: "ink" }, ["color ink"], book],
    [title, { "font-style": "italic" }, ["italic"]],
    [title, { "font-style": "normal" }, ["not italic"]],
    [title, { "font-weight": "bold" }, ["bold"]],
    [title, { "font-weight": "700" }, ["bold"]],
    [title, { "font-weight": "400" }, ["not bold"]],
    [title, { "font-weight": "normal" }, ["not bold"]],
    [title, { "text-transform": "none" }, ["normal case"]],
    [title, { "text-transform": "uppercase" }, ["capitals"]],
    [
      title,
      { "text-transform": "uppercase", "font-variant-caps": "normal" },
      ["capitals"],
    ],
    [title, { "font-variant-caps": "small-caps" }, ["caps and small caps"]],
    [title, { "font-variant-caps": "all-small-caps" }, ["small caps"]],
    ...([
      ["0.04em", "letters 0.04 em apart"],
      ["-0.02em", "letters 0.02 em closer"],
      ["0", "no letter spacing"],
    ] as const).map(([v, words]): [string, CssProps, string[]] => [
      title,
      { "letter-spacing": v, "text-transform": "uppercase" },
      ["capitals", words],
    ]),
    [title, { "text-align": "left" }, ["left"]],
    [title, { "text-align": "center" }, ["centered"]],
    [title, { "text-align": "right" }, ["right"]],
    [title, { "text-align": "justify" }, ["justified"]],
    [
      title,
      { "margin-bottom": "12pt", "margin-top": "6mm" },
      ["6 mm above", "12 pt below"],
    ],
    [
      title,
      { "margin-top": "0", "margin-bottom": "0pt" },
      ["no space above", "no space below"],
    ],
    [
      title,
      { "margin-top": "-28pt", "margin-bottom": "-1lh" },
      ["28 pt closer above", "1 line closer below"],
    ],
    [title, { "line-height": "1.2" }, ["line spacing 1.2"]],
    [title, { "text-decoration": "underline" }, ["underlined"]],
    ["verses.number", { "vertical-align": "super" }, ["raised"]],
    [
      "quote",
      { "margin-left": "5mm", "margin-right": "15%" },
      ["indented 5 mm", "indented 15% on the right"],
    ],
    [
      "quote",
      { "margin-left": "0", "margin-right": "0" },
      ["no indent", "no right indent"],
    ],
    [
      "quote",
      { "margin-left": "-5mm", "margin-right": "-5mm" },
      ["outdented 5 mm", "outdented 5 mm on the right"],
    ],
    [
      "sidebar",
      { "border-left": "1px solid", "padding-left": "4pt" },
      ["border 1px solid", "padding 4 pt"],
    ],
    ["sidebar", { "padding-left": "0" }, ["no padding"]],
    [
      "zone-body",
      { "column-count": "2", "column-gap": "10pt", "column-rule": "1px solid" },
      ["2 columns", "10 pt between columns", "rule 1px solid"],
    ],
    [
      "zone-body",
      { "column-count": "1", "column-gap": "0" },
      ["1 column", "no space between columns"],
    ],
    [
      title,
      { orphans: "2", widows: "1" },
      ["at least 2 lines at the foot", "at least 1 line at the top"],
    ],
    [title, { "break-before": "page" }, ["starts a new page"]],
    ["toc.toc-part", { display: "none" }, ["hidden"]],
    ["dedication", {}, ["one page"], { "one-page": { dedication: true } }],
    ["dedication", {}, ["can run past one page"], {
      "one-page": { dedication: false },
    }],
    ["copyright", { "justify-content": "flex-start" }, ["top of the page"]],
    ["copyright", { "justify-content": "center" }, ["middle of the page"]],
    ["copyright", { "justify-content": "flex-end" }, ["bottom of the page"]],
    ["dedication", { width: "80%" }, ["80% wide"]],
    ["copyright", { gap: "3mm" }, ["3 mm between lines"]],
    ["copyright", { gap: "0" }, ["no space between lines"]],
    ["body", { hyphens: "auto" }, ["hyphenated"]],
    ["body", { hyphens: "manual" }, ["not hyphenated"]],
    ["body", {}, ["Spanish"], { language: "es" }],
    ["body", {}, ["not a tag"], { language: "not a tag" }],
    ["paragraph", { "text-indent": "1.5em" }, ["first line indented 1.5 em"]],
    ["paragraph", { "text-indent": "0" }, ["no first-line indent"]],
    ["paragraph", { "text-indent": "-1em" }, ["first line outdented 1 em"]],
    ["paragraph", { "margin-top": "0.5lh" }, ["0.5 lines between"]],
    ["paragraph", { "margin-top": "0" }, ["no space between"]],
    ["paragraph", { "margin-top": "-2pt" }, ["2 pt closer"]],
    ["em", { "font-style": "italic" }, ["italic"]],
    ["em", { "font-style": "normal", "font-weight": "bold" }, ["bold"]],
    [
      "em",
      { "font-style": "normal", "font-variant-caps": "all-small-caps" },
      ["small caps"],
    ],
    [
      "chapter.number",
      {},
      ["numbered 1, 2, 3", "number shown", "“Chapter ” before", "“.” after"],
      {
        numbering: {
          chapters: {
            suffix: ".",
            prefix: "Chapter ",
            show: true,
            style: "arabic",
          },
        },
      },
    ],
    [
      "part.number",
      {},
      ["numbered A, B, C", "number hidden"],
      {
        numbering: {
          parts: { style: "alpha-upper", show: false, prefix: "", suffix: "" },
        },
      },
    ],
    // The switch shows off: no number prints without a numeral style.
    ["part.number", {}, ["no numerals", "number hidden"], {
      numbering: { parts: { style: "none", show: true } },
    }],
    ["chapter.number", {}, ["restarts each part"], {
      numbering: { chapters: { "per-part": true } },
    }],
    ["chapter.number", {}, ["counts through the book"], {
      numbering: { chapters: { "per-part": false } },
    }],
    ["dropcap", {}, ["verse number shown"], {
      numbering: { verses: { show: { dropcap: true } } },
    }],
    ["dropcap", {}, ["verse number hidden"], {
      numbering: { verses: { show: { dropcap: false } } },
    }],
    ["chapter.book-title", {}, ["shown"], { openers: { "book-title": true } }],
    ["chapter.book-title", {}, ["hidden"], {
      openers: { "book-title": false },
    }],
    ["footnote", {}, ["at the page foot"], {
      notes: { placement: "footnote" },
    }],
    ["footnote", {}, ["at the chapter end"], {
      notes: { placement: "endnote" },
    }],
    ["break", { content: "❦" }, ["ornament “❦”"]],
    [
      "toc.leader",
      { opacity: "0.45", content: ". " },
      ["leader “. ”", "fade 0.45"],
    ],
    ["toc.leader", { content: "" }, []],
    ["chapter", { "padding-top": "90pt" }, ["sink 90 pt"]],
    ["chapter", { "padding-top": "0" }, ["no sink"]],
    ["chapter", { "break-before": "auto" }, ["runs on"]],
    ["chapter", { "break-before": "page" }, ["starts a new page"]],
    ["chapter", { "break-before": "right" }, ["starts a right-hand page"]],
    [title, { "white-space": "nowrap" }, ["white-space nowrap"]],
  ];
  for (const [key, props, words, rest] of cases) {
    assertEquals(
      said(key, props, rest),
      words,
      `${key} ${JSON.stringify(props)}`,
    );
  }
});

Deno.test("a value a later shorthand overrides says nothing", () => {
  assertEquals(said("quote", { "margin-top": "1em", margin: "0" }), [
    "margin 0",
  ]);
  assertEquals(said("quote", { margin: "0", "margin-top": "1em" }), [
    "1 em above",
    "margin 0",
  ]);
  assertEquals(
    said("quote", {
      "font-variant-caps": "small-caps",
      "font-variant": "normal",
    }),
    ["font-variant normal"],
  );
  // A code row can lose too, and the bold that {em} loses leaves it upright.
  assertEquals(
    said("em", {
      "font-weight": "bold",
      "font-size": "calc(1em)",
      font: "9pt x",
      "font-style": "normal",
    }),
    ["not italic", "font 9pt x"],
  );
});

Deno.test("phrases follow the facet table, then the file's code rows", () => {
  const props = {
    "white-space": "nowrap",
    color: "red",
    hyphens: "auto",
    "font-variant-ligatures": "none",
    "font-size": "10pt",
    "text-align": "left",
  };
  assertEquals(said("body", props), [
    "10 pt",
    "left",
    "color red",
    "hyphenated",
    "white-space nowrap",
    "font-variant-ligatures none",
  ]);
  const at = (props: CssProps) => {
    const meta: Metadata = { elements: { body: props } };
    return summary(meta, entryOf(meta, "body"));
  };
  assertEquals(at(props), "10 pt, left, color red, hyphenated +2 more");
  assertEquals(at({ color: "red", "font-size": "10pt" }), "10 pt, color red");
  assertEquals(at({}), "");
});

// Taking a value away changes the phrases, unless it had nothing to say.
function everyValueSpeaks(meta: Metadata, name: string): void {
  for (const entry of catalogFor(meta)) {
    const all = phrases(meta, entry);
    const props = getProps(meta, entry);
    const paths = [
      ...Object.keys(props).map((p) => [...entry.path, p]),
      ...setPaths(entry, meta),
    ];
    for (const path of paths) {
      const without = structuredClone(meta);
      const parent = path.slice(0, -1).reduce(
        (node, k) => node[k] as Record<string, unknown>,
        without as Record<string, unknown>,
      );
      const key = path.at(-1)!;
      const value = parent[key];
      delete parent[key];
      if (value === "" || coveredBy(props, key)) continue;
      // Emphasis's Bold and Small caps store an upright style of their own.
      const shared = ["text-transform", "font-variant-caps"].includes(key)
        ? caseOf(getProps(without, entry)) === caseOf(props)
        : entry.own?.includes("emph") && key === "font-style" &&
          value === "normal";
      if (shared && all.length) continue;
      assert(
        phrases(without, entry).join() !== all.join(),
        `${name} ${path.join(".")}: ${value}`,
      );
    }
  }
}

Deno.test("every value a book sets says something", async () => {
  everyValueSpeaks(LIARS, "fixture");
  for await (const dir of Deno.readDir("testdata")) {
    const file = `testdata/${dir.name}/metadata.json`;
    everyValueSpeaks(JSON.parse(await Deno.readTextFile(file)), file);
  }
});
