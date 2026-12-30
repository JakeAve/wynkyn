// widows.js: what only Chrome's line breaking knows. Many lengths, since
// which one makes three lines depends on the font.
import { assertEquals } from "@std/assert";
import { PAGED_JS } from "../server/export-html.ts";
import { chromeTest, hasChrome, newPage } from "../testing/chrome.ts";

const read = (f: string) => Deno.readTextFile(new URL(f, import.meta.url));

// Lays `body` out and counts one-line continuations.
async function paginate(handler: string, css: string, body: string) {
  const page = await newPage();
  await page.setContent('<!doctype html><html lang="en"><body></body></html>');
  await page.addScriptTag({ content: PAGED_JS });
  await page.addScriptTag({ content: handler });
  return await page.evaluate(async ({ css, body }) => {
    const Paged = (globalThis as unknown as {
      // deno-lint-ignore no-explicit-any
      Paged: any;
    }).Paged;
    await new Paged.Previewer().preview(
      document.createRange().createContextualFragment(body),
      [{ "x.css": css }],
      document.body,
    );
    let widows = 0;
    for (const p of document.querySelectorAll(".pagedjs_area p")) {
      const range = document.createRange();
      range.selectNodeContents(p);
      const lines = [...range.getClientRects()].filter((r) => r.width);
      if (
        p.hasAttribute("data-split-from") &&
        new Set(lines.map((r) => Math.round(r.top))).size === 1
      ) widows++;
    }
    return widows;
  }, { css, body });
}

// Never repeats: Paged.js finds its cut by searching for the text.
const vocab =
  ("extraordinarily considerable understanding of the circumstances " +
    "a neighbourhood acknowledged it to be particularly disagreeable").split(
      " ",
    );
let seed = 1;
const words = (n: number) =>
  Array.from(
    { length: n },
    () => vocab[(seed = (seed * 48271) % 2147483647) % vocab.length],
  ).join(" ");

chromeTest({
  name: "a paragraph too short to split never leaves a widow",
  ignore: !hasChrome,
  async fn() {
    // 10 lines a page: each paragraph starts with 2 of them left.
    const body = Array.from(
      { length: 20 },
      (_, i) => `<div></div><p>${words(10 + i)}</p>`,
    ).join("");
    const widows = await paginate(
      await read("./widows.js"),
      "@page{size:300px 240px;margin:20px}body{font:14px/20px serif}" +
        "p{margin:0;text-align:justify}" +
        "div{height:160px;break-before:page}",
      body,
    );
    assertEquals(widows, 0);
  },
});
