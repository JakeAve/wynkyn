import { assertEquals } from "@std/assert";
import { chromeTest, newPage } from "../../testing/chrome.ts";
import { pagesMatching, parsePages } from "./page-search.ts";

const page = (body: string) =>
  `<div class="pagedjs_page pagedjs_right_page"><article class="bml">${body}</article></div>`;

// A template needs a browser: Deno has no DOM.
chromeTest({
  name: "pagesMatching: stored pages parsed without layout",
  async fn() {
    const tab = await newPage();
    const pages = [
      page('<p class="is-verse">a</p>'),
      page("<p>b</p>"),
      page('<div class="chapter"><h2 class="title is-verse">c</h2></div>'),
    ];
    for (
      const [selector, want] of [
        [".is-verse", [0, 2]],
        [".pagedjs_right_page .chapter .title", [2]],
        [".bml > p", [0, 1]],
        [".epigraph", []],
      ] as const
    ) {
      assertEquals(
        await tab.evaluate(
          `(${pagesMatching})((${parsePages})(${JSON.stringify(pages)}), ${
            JSON.stringify(selector)
          })`,
        ),
        want,
        selector,
      );
    }
  },
});
