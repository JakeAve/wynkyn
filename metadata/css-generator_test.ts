// metadata/css-generator_test.ts
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { domRules, generateDomCSS } from "./css-generator.ts";
import type { FolioPosition, HeadShow, Running } from "./types.ts";
import {
  DEFAULT_FOLIO_GAP,
  DEFAULT_HEAD_GAP,
  folioAreas,
  generatePagedCSS,
  generatePaintCSS,
  isPaint,
  pageNumberingConfig,
} from "./css-generator.ts";

Deno.test("body maps to .bml with font alias resolved", () => {
  const css = generateDomCSS({
    fonts: { body: "EB Garamond" },
    elements: { body: { "font-family": "body", "font-size": "11pt" } },
  });
  assertStringIncludes(css, ".bml {");
  assertStringIncludes(css, 'font-family: "EB Garamond";');
  assertStringIncludes(css, "font-size: 11pt;");
});

Deno.test("domRules: one rule per selector written, joining to generateDomCSS", () => {
  const m = {
    fonts: { title: "Cinzel" },
    elements: {
      "title-page": { title: { "font-family": "title" } },
      chapter: { "break-before": "page", number: { content: "No. " } },
      empty: {},
    },
    is: { caps: { "font-variant": "small-caps" } },
  };
  const rules = domRules(m);
  assertEquals(rules.map((r) => r.selector), [
    ".matter-title-page .title",
    ".chapter",
    ".chapter > .number",
    ".is-caps",
  ]);
  // The alias is resolved in the rule's text: a font change shows there.
  assertStringIncludes(rules[0]!.css, 'font-family: "Cinzel";');
  assertEquals(rules.map((r) => r.css).join(""), generateDomCSS(m));
});

Deno.test("nested page-type elements become descendant selectors", () => {
  const css = generateDomCSS({
    elements: {
      "title-page": { title: { "font-size": "26pt", "text-align": "center" } },
    },
  });
  assertStringIncludes(css, ".matter-title-page .title {");
  assertStringIncludes(css, "font-size: 26pt;");
});

Deno.test("part and chapter sub-elements are children, deeper levels descendants (§4.5)", () => {
  // A part holds its chapters and a chapter its verses: `.part .title` would
  // restyle every chapter title in the part, `.chapter .number` every verse.
  const css = generateDomCSS({
    elements: {
      part: { title: { "font-style": "italic" } },
      chapter: {
        number: { "font-size": "10pt", em: { "font-weight": "bold" } },
      },
      verses: { number: { "font-size": "7pt" } },
    },
  });
  assertStringIncludes(css, ".part > .title {");
  assertStringIncludes(css, ".chapter > .number {");
  assertStringIncludes(css, ".chapter > .number em {");
  assertStringIncludes(css, ".verses .number {");
});

Deno.test("footnote styles the note text, at the page foot or the chapter end (§4.5)", () => {
  assertStringIncludes(
    generateDomCSS({ elements: { footnote: { "font-size": "8.5pt" } } }),
    ".note {\n  font-size: 8.5pt;",
  );
});

Deno.test("a nested em styles the emphasis element, not an .em class (§4.5)", () => {
  const css = generateDomCSS({
    elements: {
      "title-page": { subtitle: { em: { "font-style": "normal" } } },
    },
  });
  assertStringIncludes(css, ".matter-title-page .subtitle em {");
});

Deno.test("flat and nested props may mix on one key", () => {
  const css = generateDomCSS({
    elements: {
      verses: { "font-size": "10pt", number: { "vertical-align": "super" } },
    },
  });
  assertStringIncludes(css, ".verses {");
  assertStringIncludes(css, ".verses .number {");
});

Deno.test("the shared title goes first, so a section's own wins", () => {
  const css = generateDomCSS({
    elements: {
      toc: { title: { "font-size": "20pt" } },
      "prose-matter": { title: { "font-size": "16pt" } },
    },
  });
  assert(
    css.indexOf(".matter-titled .title") < css.indexOf(".matter-toc .title"),
  );
});

Deno.test("em maps to .bml em", () => {
  const css = generateDomCSS({ elements: { em: { "font-style": "italic" } } });
  assertStringIncludes(css, ".bml em {");
});

Deno.test("paragraph maps to .bml p", () => {
  const css = generateDomCSS({
    elements: { paragraph: { "text-indent": "0", "margin-top": "0.5lh" } },
  });
  assertStringIncludes(
    css,
    ".bml p {\n  text-indent: 0;\n  margin-top: 0.5lh;\n}",
  );
  assert(!css.includes("+"));
});

Deno.test("a book without paragraph emits no paragraph rule", () => {
  const css = generateDomCSS({ elements: { body: { "font-size": "11pt" } } });
  assert(!css.includes(".bml p"));
});

Deno.test("content property goes to ::before, value quoted", () => {
  const css = generateDomCSS({ elements: { break: { content: "✦" } } });
  assertStringIncludes(css, ".break::before {");
  assertStringIncludes(css, 'content: "✦";');
});

Deno.test("is section emits .is-* classes with alias resolution", () => {
  const css = generateDomCSS({
    fonts: { mono: "Courier Prime" },
    is: { telegram: { "font-family": "mono", "text-transform": "uppercase" } },
  });
  assertStringIncludes(css, ".is-telegram {");
  assertStringIncludes(css, 'font-family: "Courier Prime";');
});

Deno.test("unknown font-family values pass through untouched", () => {
  const css = generateDomCSS({
    elements: { body: { "font-family": "serif" } },
  });
  assertStringIncludes(css, "font-family: serif;");
});

Deno.test("empty metadata produces empty string", () => {
  assertEquals(generateDomCSS({}), "");
});

Deno.test("page size and mirrored margins (§4.3)", () => {
  const css = generatePagedCSS({
    page: {
      size: "5.5in 8.5in",
      margins: { top: "18mm", bottom: "22mm", inside: "22mm", outside: "16mm" },
    },
  });
  assertStringIncludes(css, "size: 5.5in 8.5in;");
  assertStringIncludes(css, "margin-top: 18mm;");
  // recto (:right): spine on the left
  assertStringIncludes(
    css,
    "@page :right {\n  margin-left: 22mm;\n  margin-right: 16mm;\n}",
  );
  assertStringIncludes(
    css,
    "@page :left {\n  margin-left: 16mm;\n  margin-right: 22mm;\n}",
  );
});

Deno.test("page numbering per zone with style mapping (§4.7)", () => {
  const css = generatePagedCSS({
    numbering: {
      pages: {
        "front-matter": { style: "roman-lower", show: true },
        body: { style: "arabic", show: true },
        "back-matter": { style: "arabic", show: false },
      },
    },
  });
  assert(!css.includes("page: front")); // zone page names live in base.css
  assertStringIncludes(
    css,
    "@page front {\n  @bottom-center {\n    content: var(--folio);",
  );
  assertStringIncludes(
    css,
    "@page body {\n  @bottom-center {\n    content: var(--folio);",
  );
  assert(!css.includes("@page back {")); // show:false → no margin box for back
  // Numbers come from the page map, not Paged.js counters.
  assert(!css.includes("counter-reset: page"));
  assert(!css.includes("counter(page"));
});

const NO_HEADS = {
  blank: false,
  except: { chapters: [], parts: [], front: [], back: [] },
};
const NO_FOLIOS = NO_HEADS;

Deno.test("pageNumberingConfig: per-zone style and show, defaulting to arabic/shown (§4.7)", () => {
  assertEquals(pageNumberingConfig({}), {
    front: { style: "arabic", show: true },
    body: { style: "arabic", show: true },
    back: { style: "arabic", show: true },
    openers: { position: null },
    folios: NO_FOLIOS,
    heads: NO_HEADS,
    ranges: [],
  });
  assertEquals(
    pageNumberingConfig({
      numbering: {
        pages: {
          "front-matter": { style: "roman-lower" },
          body: { show: false },
          "back-matter": { style: "none", show: true },
        },
      },
    }),
    {
      front: { style: "roman-lower", show: true },
      body: { style: "arabic", show: false },
      back: { style: "none", show: true },
      openers: { position: null },
      folios: NO_FOLIOS,
      heads: NO_HEADS,
      ranges: [],
    },
  );
});

Deno.test("chapter-range: a variable per entry, labels parsed for the page map, never CSS (§4.8)", () => {
  const running: Running = {
    odd: [
      { content: "book-title", area: "top-left" },
      {
        content: "chapter-range",
        area: "top-right",
        "range-label": "Chapter {range}",
        "range-label-many": "Chapters {range}",
        "range-custom": "Ch. {first}",
      },
    ],
    even: [{ content: "chapter-range", area: "top-left" }],
  };
  const css = generatePagedCSS({ running });
  assertStringIncludes(
    css,
    "content: var(--running-off, var(--chapter-head-odd-1));",
  );
  assertStringIncludes(
    css,
    "content: var(--running-off, var(--chapter-head-even-0));",
  );
  assert(!css.includes("range-"));
  assertEquals(pageNumberingConfig({ running }).ranges, [
    {
      name: "--chapter-head-odd-1",
      one: [{ kind: "text", text: "Chapter " }, { kind: "token", id: "range" }],
      many: [
        { kind: "text", text: "Chapters " },
        { kind: "token", id: "range" },
      ],
    },
    {
      name: "--chapter-head-even-0",
      one: [{ kind: "token", id: "range" }],
      many: null,
    },
  ]);
});

Deno.test("custom head: its label for the page map, {author} set as text (§4.8)", () => {
  const running: Running = {
    odd: [{
      content: "custom",
      area: "top-right",
      label: "{author}: {number}",
    }],
  };
  assertStringIncludes(
    generatePagedCSS({ running }),
    "content: var(--running-off, var(--chapter-head-odd-0));",
  );
  assertEquals(
    pageNumberingConfig({ running, language: "nope!" }, ["A", "B"]).ranges,
    [{
      name: "--chapter-head-odd-0",
      one: [
        { kind: "text", text: "A and B" },
        { kind: "text", text: ": " },
        { kind: "token", id: "number" },
      ],
      many: null,
    }],
  );
});

Deno.test("running header entries: odd→body:right, even→body:left, page-map variables (§4.8)", () => {
  const css = generatePagedCSS(
    {
      running: {
        odd: [{ content: "book-title", area: "top-right", "font-size": "8pt" }],
        even: [{
          content: "chapter-title",
          area: "top-left",
          "font-style": "italic",
        }],
      },
    },
  );
  assert(!css.includes("string-set"));
  assert(!css.includes("string("));
  assertStringIncludes(
    css,
    "@page body:right {\n  @top-right {\n    content: var(--running-off, var(--book-title));\n    vertical-align: bottom;\n    padding-bottom: 4mm;\n    font-size: 8pt;",
  );
  assertStringIncludes(
    css,
    "@page body:left {\n  @top-left {\n    content: var(--chapter-title);\n    vertical-align: bottom;\n    padding-bottom: 4mm;\n    font-style: italic;",
  );
});

Deno.test("running.show: a zone any page of which may show its head gets the entries (§4.8)", () => {
  const head = { content: "book-title", area: "top-right" };
  const css = (show: NonNullable<Running["show"]>, pages = {}) =>
    generatePagedCSS({
      running: { show, odd: [head] },
      numbering: { pages },
    });
  const at = (s: string, page: string) =>
    s.includes(
      `@page ${page} {\n  @top-right {\n    content: var(--running-off`,
    );
  const none = (s: string, page: string) =>
    s.includes(`@page ${page} {\n  @top-right {\n    content: none;`);
  for (
    const [show, front, back, display, blank] of [
      [{}, false, false, false, false],
      [{ chapters: true, parts: true }, false, false, false, false],
      [{ front: true }, true, false, true, false],
      // One section switched on is enough to give its zone the entries.
      [{ except: { back: ["matter-colophon"] } }, false, true, true, false],
      [{ blank: true }, false, false, true, true],
    ] as Array<[HeadShow, boolean, boolean, boolean, boolean]>
  ) {
    const out = css(show);
    assert(at(out, "body:right"));
    assertEquals(
      [
        at(out, "front:right"),
        at(out, "back:right"),
        at(out, "display:right"),
        at(out, ":right"),
      ],
      [front, back, display, blank],
      JSON.stringify(show),
    );
    // Blanks' unnamed rule reaches front and back pages: off, they say none.
    assertEquals([none(out, "front"), none(out, "back")], [
      blank && !front,
      blank && !back,
    ]);
  }
  // …except over a zone's centred folio, which the same selector would hide.
  const top = css({ blank: true }, { position: "top-center" });
  assert(
    !none(
      generatePagedCSS({
        running: {
          show: { blank: true },
          odd: [{ ...head, area: "top-center" }],
        },
        numbering: { pages: { position: "top-center" } },
      }),
      "front",
    ),
  );
  assert(none(top, "front"));
  assertStringIncludes(
    generatePaintCSS({
      running: {
        show: { blank: true },
        odd: [{ ...head, color: "red" }],
      },
    }),
    ".pagedjs_page.pagedjs_right_page .pagedjs_margin-top-right {",
  );
});

Deno.test("running content vocabulary: page-number, none, literal (§4.8)", () => {
  const css = generatePagedCSS({
    running: {
      odd: [
        { content: "page-number", area: "bottom-right" },
        { content: "· 1943 ·", area: "top-center" },
      ],
    },
  });
  assertStringIncludes(css, "content: var(--folio);");
  // Literals go through --running-off so the page map can blank them on
  // openers and blank pages; page-number is a folio and keeps showing.
  assertStringIncludes(css, 'content: var(--running-off, "· 1943 ·");');
});

Deno.test("folio switches: display matter and blanks get the folio box only when a switch may number one (§4.7)", () => {
  const plain = generatePagedCSS({});
  assertStringIncludes(
    plain,
    "@page display {\n  @bottom-center {\n    content: none;",
  );
  assert(!plain.includes("@page  {"));
  // A plate is a display page: the blank switch numbers it too.
  assertStringIncludes(
    generatePagedCSS({ numbering: { pages: { show: { blank: true } } } }),
    "@page display {\n  @bottom-center {\n    content: var(--folio);",
  );
  const on = generatePagedCSS({
    numbering: {
      pages: { show: { blank: true, except: { front: ["matter-title"] } } },
    },
  });
  assertStringIncludes(
    on,
    "@page display {\n  @bottom-center {\n    content: var(--folio);",
  );
  assertStringIncludes(
    on,
    "@page  {\n  @bottom-center {\n    content: var(--folio);",
  );
  assert(
    !on.includes("@page display {\n  @bottom-center {\n    content: none;"),
  );
});

Deno.test("opener folios: a drop folio gets its own box, the same box gets none (§4.7)", () => {
  const dropped = generatePagedCSS({
    numbering: {
      pages: {
        position: "top-outside",
        openers: { position: "bottom-center" },
        "back-matter": { show: false },
      },
    },
  });
  assertStringIncludes(
    dropped,
    "@page body {\n  @bottom-center {\n    content: var(--folio-opener);",
  );
  assertStringIncludes(dropped, "@page front:right {\n  @top-right {");
  assert(!dropped.includes("@page back {")); // a hidden zone hides its openers
  // Display pages blank the drop box too.
  assertStringIncludes(dropped, "@page display {\n  @top-right {");
  assertStringIncludes(dropped, "  @bottom-center {\n    content: none;");

  // The opener position equal to the main one is no override at all.
  const same = pageNumberingConfig({
    numbering: {
      pages: { openers: { position: "bottom-center" } },
    },
  });
  assertEquals(same.openers, { position: null });
  assert(
    !generatePagedCSS({
      numbering: { pages: { openers: { position: "bottom-center" } } },
    }).includes("--folio-opener"),
  );
});

Deno.test("TOC and ref numbers are written by the page map, not CSS (§4.11)", () => {
  const css = generatePagedCSS({
    numbering: { pages: { "front-matter": { style: "roman-lower" } } },
  });
  assert(!css.includes("target-counter"));
  assert(!css.includes("::after"));
});

Deno.test("footnote float only when placement is footnote (§4.10)", () => {
  assertStringIncludes(
    generatePagedCSS({ notes: { placement: "footnote" } }),
    ".note { float: footnote; }",
  );
  assert(
    !generatePagedCSS({ notes: { placement: "endnote" } }).includes(
      "float: footnote",
    ),
  );
  assert(!generatePagedCSS({}).includes("float: footnote"));
});

import { generateFontLinks } from "./css-generator.ts";

Deno.test("font links: one css2 stylesheet link with all families and default variants", () => {
  const html = generateFontLinks({
    fonts: { body: "EB Garamond", display: "Playfair Display" },
  });
  assertStringIncludes(
    html,
    '<link rel="preconnect" href="https://fonts.googleapis.com">',
  );
  assertStringIncludes(
    html,
    "family=EB+Garamond:ital,wght@0,400;0,700;1,400;1,700",
  );
  assertStringIncludes(
    html,
    "family=Playfair+Display:ital,wght@0,400;0,700;1,400;1,700",
  );
  assertStringIncludes(html, "display=swap");
  assertEquals((html.match(/rel="stylesheet"/g) ?? []).length, 1);
});

Deno.test("no fonts → empty string", () => {
  assertEquals(generateFontLinks({}), "");
});

Deno.test("generateFontLinks percent-encodes special characters in family names", () => {
  const html = generateFontLinks({ fonts: { body: 'My "Weird" Font' } });
  assertStringIncludes(
    html,
    encodeURIComponent('My "Weird" Font').replace(/%20/g, "+"),
  );
  assert(!html.includes('"Weird"'));
});

Deno.test("page-number css props are emitted in the zone's @bottom-center box", () => {
  const css = generatePagedCSS({
    fonts: { display: "Cormorant Garamond" },
    numbering: {
      pages: {
        body: {
          style: "arabic",
          show: true,
          css: { "font-size": "9pt", "font-family": "display" },
        },
      },
    },
  });
  const box = css.slice(css.indexOf("@page body {"));
  assertStringIncludes(box, "content: var(--folio);");
  assertStringIncludes(box, "font-size: 9pt;");
  assertStringIncludes(box, 'font-family: "Cormorant Garamond";');
});

Deno.test("page numbering 'words' still emits the folio box — formatting is the page map's (§4.7)", () => {
  const css = generatePagedCSS({
    numbering: { pages: { body: { style: "words" } } },
  });
  assertStringIncludes(
    css,
    "@page body {\n  @bottom-center {\n    content: var(--folio);",
  );
});

Deno.test("nested sub-elements emit descendant selectors at any depth (§4.5)", () => {
  const css = generateDomCSS({
    elements: {
      toc: {
        "toc-part": {
          "margin-top": "1.4em",
          number: { "font-variant": "small-caps" },
        },
      },
    },
  });
  assertStringIncludes(css, ".matter-toc .toc-part {\n  margin-top: 1.4em;\n}");
  assertStringIncludes(
    css,
    ".matter-toc .toc-part .number {\n  font-variant: small-caps;\n}",
  );
});

Deno.test("toc leader content becomes the --leader custom property, not ::before (§4.5)", () => {
  const css = generateDomCSS({
    elements: { toc: { leader: { content: ". ", "font-size": "8pt" } } },
  });
  assertStringIncludes(
    css,
    `.matter-toc .leader {\n  --leader: "${
      ". ".repeat(20)
    }";\n  font-size: 8pt;\n}`,
  );
  assert(!css.includes(".matter-toc .leader::before"));
});

Deno.test("pages.css styles every zone's folio; a zone's own css overrides it (§4.7)", () => {
  const css = generatePagedCSS({
    fonts: { body: "Crimson Pro", display: "Cormorant Garamond" },
    numbering: {
      pages: {
        css: { "font-size": "9pt", "font-family": "body" },
        "back-matter": { css: { "font-family": "display" } },
      },
    },
  });
  for (const zone of ["front", "body", "back"]) {
    const box = css.slice(css.indexOf(`@page ${zone} {`));
    assertStringIncludes(box, "font-size: 9pt;");
  }
  assertStringIncludes(
    css.slice(css.indexOf("@page front {")),
    'font-family: "Crimson Pro";',
  );
  assertStringIncludes(
    css.slice(css.indexOf("@page back {")),
    'font-family: "Cormorant Garamond";',
  );
});

Deno.test("a folio's own content reads its box and drops with the number (§4.7)", () => {
  const css = generatePagedCSS({
    numbering: {
      pages: {
        css: { content: '"— " var(--folio) " —"' },
        openers: { position: "top-center" },
      },
    },
  });
  for (const v of ["--folio", "--folio-opener"]) {
    assertStringIncludes(css, `content: var(${v}-off, "— " var(${v}) " —");`);
  }
});

Deno.test("running-entry font aliases resolve like element styles (§4.8)", () => {
  const css = generatePagedCSS({
    fonts: { display: "Cormorant Garamond" },
    running: {
      odd: [{
        content: "book-title",
        area: "top-right",
        "font-family": "display",
        "font-size": "8pt",
      }],
    },
  });
  assertStringIncludes(css, 'font-family: "Cormorant Garamond";');
  assertStringIncludes(css, "font-size: 8pt;");
});

Deno.test("generatePagedCSS anchors the folio a gap below the text block", () => {
  const css = generatePagedCSS({ numbering: { pages: {} } });
  assertStringIncludes(
    css,
    `@page body {\n  @bottom-center {\n    content: var(--folio);\n    vertical-align: top;\n    padding-top: ${DEFAULT_FOLIO_GAP};`,
  );
  // A book's own keys win over the default.
  const own = generatePagedCSS({
    numbering: {
      pages: { gap: "7mm", body: { css: { "vertical-align": "middle" } } },
    },
  });
  const box = own.slice(own.indexOf("@page body {"));
  assertStringIncludes(box, "vertical-align: middle;");
  assertStringIncludes(box, "padding-top: 7mm;");
});

Deno.test("running heads anchor a gap above the text block (§4.8)", () => {
  const css = generatePagedCSS({
    running: {
      odd: [{ content: "book-title", area: "top-right" }],
      even: [{ content: "chapter-title", area: "bottom-left" }],
    },
  });
  assertStringIncludes(
    css,
    `@top-right {\n    content: var(--running-off, var(--book-title));\n    vertical-align: bottom;\n    padding-bottom: ${DEFAULT_HEAD_GAP};`,
  );
  assertStringIncludes(
    css,
    `vertical-align: top;\n    padding-top: 4mm;`,
  );
  const gapped = generatePagedCSS({
    running: {
      gap: "6mm",
      odd: [{ content: "x", area: "top-center", "padding-bottom": "2mm" }],
    },
  });
  assertStringIncludes(gapped, "padding-bottom: 2mm;");
  assert(!gapped.includes("padding-bottom: 6mm"));
});

Deno.test("folio position: outside mirrors to the fore-edge, top flips the anchor (§4.7)", () => {
  const css = generatePagedCSS({
    numbering: { pages: { position: "top-outside" } },
  });
  assertStringIncludes(
    css,
    "@page body:right {\n  @top-right {\n    content: var(--folio);\n    vertical-align: bottom;\n    padding-bottom: 5mm;",
  );
  assertStringIncludes(css, "@page body:left {\n  @top-left {");
  assert(!css.includes("@bottom-center"));
  const display = css.slice(css.indexOf("@page display {"));
  assertStringIncludes(display, "@top-right {\n    content: none;");
  assertStringIncludes(display, "@top-left {\n    content: none;");
  assertStringIncludes(
    generatePagedCSS({ numbering: { pages: { position: "top-center" } } }),
    "@page front {\n  @top-center {",
  );
});

Deno.test("folio position: an unknown value falls back to bottom center", () => {
  const css = generatePagedCSS({
    numbering: { pages: { position: "middle" as FolioPosition } },
  });
  assertStringIncludes(css, "@page front {\n  @bottom-center {");
  assert(!css.includes("undefined"));
  assertEquals(folioAreas("sideways-outside" as FolioPosition), [
    ["", "bottom-center"],
  ]);
});

Deno.test("keys and values that could break out of the CSS are left out (§4.10 item 0)", () => {
  const css = generateDomCSS({
    fonts: { display: 'Evil" } body { color: red' },
    elements: {
      chapter: {
        color: "red; } body { display: none",
        "margin-top": "/* swallow",
        "font-family": "display",
        "text-align": "center",
        "bad key!": "x",
        title: { "font-style": "italic" },
        "evil } x": { color: "blue" },
      },
      "x } y": { color: "green" },
      break: { content: "} </style> is fine as a string" },
    },
    is: { "a:b": { color: "red" }, "pull-quote": { "font-style": "italic" } },
  });
  assertStringIncludes(css, "text-align: center;");
  assertStringIncludes(css, ".chapter > .title {\n  font-style: italic;");
  assertStringIncludes(css, ".is-pull-quote {");
  assertStringIncludes(css, 'font-family: "Evil\\" } body { color: red";');
  assertStringIncludes(css, 'content: "} </style> is fine as a string";');
  for (const gone of ["red;", "swallow", "bad key", "evil", "x }", "a:b"]) {
    assert(!css.includes(gone), gone);
  }
});

Deno.test("page and running values are checked too; an unknown area is dropped", () => {
  const css = generatePagedCSS({
    page: { size: "5in 8in; } x {", margins: { top: "1in", bottom: "1in" } },
    running: {
      odd: [
        { area: "top-center", content: "chapter-title", color: "red;" },
        { area: "top-center } x {", content: "book-title" },
      ],
    },
  });
  assert(!css.includes("5in 8in"));
  assertStringIncludes(css, "margin-top: 1in;");
  assertStringIncludes(
    css,
    "@top-center {\n    content: var(--chapter-title);",
  );
  assert(!css.includes("color: red"));
  assert(!css.includes("} x {"));
});

Deno.test("the paper stock never reaches the printed CSS", () => {
  // page.paper tints the preview only; print and EPUB stay white (§4.3).
  const page = { size: "A5" };
  assertEquals(
    generatePagedCSS({ page: { ...page, paper: "#f3e9d2" } }),
    generatePagedCSS({ page }),
  );
});

Deno.test("margin boxes take the body's fonts, and nothing else of it (§4.7, §4.8)", () => {
  const css = generatePagedCSS({
    fonts: { body: "EB Garamond" },
    elements: {
      body: {
        "font-family": "body",
        "font-size": "11pt",
        "font-variant-numeric": "oldstyle-nums",
        "line-height": "1.5",
        "text-align": "justify",
      },
    },
    running: { odd: [{ content: "book-title", area: "top-right" }] },
  });
  assertStringIncludes(
    css,
    '.pagedjs_margin {\n  font-family: "EB Garamond";\n  font-size: 11pt;\n  font-variant-numeric: oldstyle-nums;\n}',
  );
  // Before the boxes' own rules, which win on order and specificity.
  assert(css.indexOf(".pagedjs_margin {") < css.indexOf("@top-right"));
  assertEquals(generatePagedCSS({}).includes(".pagedjs_margin {"), false);
});

Deno.test("color aliases resolve in color and *-color, everywhere (§4.15)", () => {
  const meta = {
    colors: { ink: "#111111", rubric: "#9e2a1e", bad: "red; } body {" },
    elements: {
      body: { color: "ink" },
      chapter: { number: { color: "rubric" } },
      sidebar: { "border-left-color": "rubric", border: "1px solid rubric" },
      quote: { color: "navy", "background-color": "bad" },
    },
    is: { note: { color: "rubric" } },
    numbering: { pages: { css: { color: "rubric" } } },
    running: {
      odd: [{ content: "book-title", area: "top-right", color: "rubric" }],
    },
  };
  const paint = generatePaintCSS(meta);
  assertStringIncludes(paint, ".bml {\n  color: #111111;");
  assertStringIncludes(paint, ".chapter > .number {\n  color: #9e2a1e;");
  assertStringIncludes(paint, "border-left-color: #9e2a1e;");
  assertStringIncludes(generateDomCSS(meta), "border: 1px solid rubric;"); // shorthands as written, in layout
  assertStringIncludes(paint, "color: navy;"); // not a book color: CSS as written
  assertStringIncludes(paint, "background-color: bad;"); // an unsafe value never resolves
  assertStringIncludes(paint, ".is-note {\n  color: #9e2a1e;");
  // Margin boxes take the body's ink; a folio or head its own color, on the
  // box Paged.js's own rule for that @page margin would match.
  assertStringIncludes(paint, ".pagedjs_margin {\n  color: #111111;\n}");
  assertStringIncludes(
    paint,
    ".pagedjs_page.pagedjs_named_page.pagedjs_body_page.pagedjs_right_page .pagedjs_margin-top-right {\n  color: #9e2a1e;\n}",
  );
  assertStringIncludes(
    paint,
    ".pagedjs_page.pagedjs_named_page.pagedjs_front_page .pagedjs_margin-bottom-center {\n  color: #9e2a1e;\n}",
  );
  assert(paint.indexOf(".pagedjs_margin {") < paint.indexOf("_page "));
});

Deno.test("paint declarations change only the paint sheet", () => {
  const base = {
    colors: { ink: "#111111" },
    elements: {
      body: { color: "ink", "font-size": "11pt" },
      chapter: {
        title: { "font-size": "18pt" },
        "border-top-width": "1px",
        "border-top-color": "ink",
      },
    },
    numbering: { pages: { css: { "font-size": "9pt" } } },
    running: {
      odd: [{ content: "book-title", area: "top-right", color: "ink" }],
    },
  };
  const layout = (m: typeof base) => [
    JSON.stringify(domRules(m)),
    generatePagedCSS(m),
  ];
  const variants = [
    { ...base, colors: { ink: "#222222" } },
    {
      ...base,
      running: { odd: [{ ...base.running.odd[0]!, color: "red" }] },
    },
    {
      ...base,
      elements: {
        ...base.elements,
        body: { color: "blue", "font-size": "11pt" },
      },
    },
    {
      ...base,
      elements: {
        ...base.elements,
        chapter: {
          ...base.elements.chapter,
          title: { "font-size": "18pt", color: "red" },
        },
      },
      numbering: { pages: { css: { "font-size": "9pt", color: "red" } } },
    },
  ];
  for (const v of variants) {
    assertEquals(layout(v), layout(base));
    assert(generatePaintCSS(v) !== generatePaintCSS(base));
  }
  const dom = generateDomCSS(base);
  assertStringIncludes(dom, "border-top-width: 1px;");
  assert(!dom.includes("color"));
  assert(!generatePagedCSS(base).includes("color"));
  assertStringIncludes(generatePaintCSS(base), "border-top-color: #111111;");
});

Deno.test("isPaint: colors, opacity and shadows; never a custom property", () => {
  for (const p of ["color", "border-top-color", "opacity", "box-shadow"]) {
    assert(isPaint(p), p);
  }
  for (const p of ["--x-color", "border-top", "background", "font-size"]) {
    assert(!isPaint(p), p);
  }
});

Deno.test("a null shared title is skipped, not thrown on", () => {
  const meta = { elements: { "prose-matter": { title: null } } };
  generateDomCSS(meta as unknown as Parameters<typeof generateDomCSS>[0]);
});
