// hyphen-breaks.js: what only Chrome's line breaking knows. Sweeps widths,
// since which one breaks badly depends on the font.
import { assertEquals } from "@std/assert";
import { PAGED_JS } from "../server/export-html.ts";
import { chromeTest, hasChrome, newPage } from "../testing/chrome.ts";

const read = (f: string) => Deno.readTextFile(new URL(f, import.meta.url));

// Lays `body` out and counts lines past the page.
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
    let spill = 0;
    for (const p of document.querySelectorAll(".pagedjs_area p")) {
      const box = p.closest(".pagedjs_page_content")!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(p);
      const lines = [...range.getClientRects()].filter((r) => r.width);
      if (lines.some((r) => r.left >= box.right)) spill++;
    }
    return spill;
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
  name: "a hyphenated page break never pushes a line off the page",
  ignore: !hasChrome,
  async fn() {
    const handler = await read("./hyphen-breaks.js");
    const body = [1, 2, 3].map(() => `<p>${words(150)}</p>`).join("");
    let spill = 0;
    for (let width = 250; width <= 330; width += 5) {
      spill += await paginate(
        handler,
        `@page{size:${width}px 240px;margin:20px}` +
          "body{font:14px/20px serif}" +
          "p{margin:0;text-align:justify;hyphens:auto}",
        body,
      );
    }
    assertEquals(spill, 0);
  },
});
