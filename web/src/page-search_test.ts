import { assertEquals } from "@std/assert";
import { chromeTest, newPage } from "../../testing/chrome.ts";
import type { PageEntry } from "../../renderer/page-map-types.ts";
import { furniturePages, pagesMatching, parsePages } from "./page-search.ts";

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

Deno.test("furniturePages: a margin box shows on the sides its heads and folios are set for", () => {
  const entry = (index: number, over: Partial<PageEntry>): PageEntry => ({
    index,
    zone: "body",
    display: false,
    blank: false,
    empty: false,
    opener: false,
    head: true,
    folio: index + 1,
    folioText: String(index + 1),
    refText: String(index + 1),
    chapterTitle: "",
    partTitle: "",
    partNumber: "",
    chapterFirst: "",
    chapterLast: "",
    anchors: [],
    ...over,
  });
  // A front page, a chapter opener, then body pages with heads.
  const map = [
    entry(0, { zone: "front", head: false, folioText: "i" }),
    entry(1, { zone: "front", head: false, folioText: "" }),
    entry(2, { opener: true, head: false }),
    entry(3, {}),
    entry(4, {}),
    entry(5, {}),
  ];
  const running = {
    odd: [{ area: "top-right", content: "chapter-title" }],
    even: [{ area: "top-left", content: "book-title" }],
  };
  for (
    const [position, areas, want] of [
      ["bottom-center", ["top-right"], [4]],
      ["bottom-center", ["top-left"], [3, 5]],
      ["bottom-center", ["bottom-center"], [0, 2, 3, 4, 5]],
      // The head's rule takes the outside box on body pages, so an opener,
      // which shows no head, shows nothing there; a front page its folio.
      ["top-outside", ["top-right"], [0, 4]],
      ["top-outside", ["top-right", "top-left"], [0, 3, 4, 5]],
    ] as const
  ) {
    assertEquals(
      furniturePages(map, [...areas], {
        running,
        numbering: { pages: { position } },
      }),
      [...want],
      `${position} ${areas}`,
    );
  }
});
