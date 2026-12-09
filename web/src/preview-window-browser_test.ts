// web/src/preview-window-browser_test.ts — a book longer than the preview's
// window: only the pages near the view are in the DOM, a far page shows a
// skeleton until it fills, a landing keeps the page at the centre, and a
// far page's problem is found by Publish's check before Print is enabled.
import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import type { Page } from "playwright";
import {
  appTest,
  book,
  openApp,
  pageCount,
  showPage,
} from "../../testing/app.ts";
import { laidOut } from "../../testing/wait.ts";

// A 1×1 PNG: set at a page's width it prints far below 200 dpi.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==";

const chapter = (n: number, extra = "") =>
  `{chapter: c${n}}\n{title}\nChapter ${n}\n\nSome words in chapter ${n}.\n${extra}`;

// Where the page whose first block reads `first` sits: its slot, and its top
// in the pane. Any filled page, or the one at the pane's centre.
const placeOf = (page: Page, first?: string) =>
  page.evaluate((first) => {
    const pane = document.getElementById("preview")!;
    const at = (globalThis as unknown as {
      wynkyn: { view(): { centerPage(): number } };
    }).wynkyn.view().centerPage();
    const text = (el: Element) =>
      el.querySelector("[data-line]:not(:has([data-line]))")?.textContent;
    const el = [
      ...pane.querySelectorAll<HTMLElement>(
        ":scope > :not(.preview-stage) .pagedjs_pages > [data-filled]",
      ),
    ].find((el) =>
      first === undefined
        ? el.dataset.page === String(at + 1)
        : text(el) === first
    );
    return el && {
      page: Number(el.dataset.page),
      first: text(el)!,
      top: el.getBoundingClientRect().top - pane.getBoundingClientRect().top,
    };
  }, first);

appTest({
  name:
    "preview window: far pages fill when shown, a landing keeps the centre, Publish checks every page",
  async fn() {
    const chapters = Array.from({ length: 40 }, (_, i) => i + 1);
    const manuscript = (one = "") =>
      chapters.map((n) =>
        chapter(
          n,
          n === 1 ? one : n === 16 ? "\n{illustration: speck}\n" : "",
        )
      ).join("\n");
    const b = await book();
    await b.write(
      "images/speck.png",
      Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0)),
    );
    // After the image: a write of images alone holds a rebuild back
    // (book-service.ts IMAGE_HOLD_MS) that would land as a stray layout
    // mid-test; the manuscript's write takes it with it.
    await b.write("manuscript.md", manuscript());
    // Style: Write's preview follows the cursor after each landing.
    const page = await openApp(b, "&mode=style");
    let n = await laidOut(page);
    const total = await pageCount(page);
    const mounted = await page.evaluate(
      () =>
        (globalThis as unknown as {
          wynkyn: { view(): { mounted(): unknown[] } };
        }).wynkyn.view().mounted().length,
    );
    assert(mounted < total, `${mounted} of ${total} pages in the DOM`);

    // The last page: a skeleton the moment it is scrolled to, then the page.
    const skeleton = await page.evaluate((last) => {
      (globalThis as unknown as {
        wynkyn: { view(): { scrollToPage(i: number, w: string): void } };
      }).wynkyn.view().scrollToPage(last - 1, "center");
      const slot = document.querySelector(
        `#preview > :not(.preview-stage) .pagedjs_pages > [data-page="${last}"]`,
      );
      return {
        filled: slot?.hasAttribute("data-filled"),
        label: slot?.getAttribute("aria-label"),
        role: slot?.getAttribute("role"),
      };
    }, total);
    assertEquals(skeleton, {
      filled: false,
      label: `page ${total}, not set yet`,
      role: "img",
    });
    const last = await showPage(page, total);
    assert((await last.innerText()).includes("Some words in chapter 40."));

    // Pages added to chapter 1 move every page after it; the one at the
    // centre stays there.
    await showPage(page, total - 4);
    const was = await placeOf(page);
    assert(was, "a page at the centre");
    await b.write(
      "manuscript.md",
      manuscript(
        `\n${
          Array.from({ length: 60 }, (_, i) => `Another line ${i + 1}.`)
            .join("\n\n")
        }\n`,
      ),
    );
    n = await laidOut(page, n);
    const grew = await pageCount(page) - total;
    // Two pages: the page lands a row lower, so the view must scroll to
    // keep it (one would only move it across its spread).
    assertEquals(grew, 2, "chapter 1 grew two pages");
    const now = await placeOf(page, was.first);
    assertEquals(now?.page, was.page + grew, "the page moved in the book");
    // Within a pixel: scrollTop is whole pixels, the pages are zoomed.
    assertAlmostEquals(
      now!.top,
      was.top,
      1,
      "and stays where it was on screen",
    );

    // Publish: Print waits for every page to be checked, then the far page's
    // problem is listed.
    await page.evaluate(() => {
      const seen: Array<{ disabled: boolean; text: string }> = [];
      Object.assign(globalThis, { seen });
      new MutationObserver(() => {
        const line = document.querySelector(".print-check");
        const print = [...document.querySelectorAll("button")].find((b) =>
          b.textContent?.trim() === "Print sheets"
        );
        if (!line || !print) return;
        seen.push({
          disabled: print.disabled,
          text: line.textContent ?? "",
        });
      }).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["disabled"],
        characterData: true,
      });
    });
    const seen = () =>
      page.evaluate(() =>
        (globalThis as unknown as {
          seen: Array<{ disabled: boolean; text: string }>;
        }).seen.splice(0)
      );
    // Chapter 16's page was never in view: its problem is not known yet.
    const listed = () =>
      page.locator("#page-problems > span").evaluateAll((items) =>
        items.map((i) => i.textContent ?? "")
      );
    const speck = (items: string[]) =>
      items.filter((t) => /^speck prints at \d+ dpi/.test(t));
    assertEquals(speck(await listed()), [], "not listed before the check");
    await page.locator("#modes button[data-mode=publish]").click();
    const print = page.getByRole("button", { name: "Print sheets" });
    await page.locator(".print-check", {
      hasText: "1 page to check before you print.",
    }).first().waitFor();
    assert(await print.isEnabled(), "Print once every page is checked");
    const checking = (await seen()).filter((s) => s.disabled);
    assert(
      checking.some((s) => /Checking pages… [\d,]+ of [\d,]+/.test(s.text)),
      `Print waited on the check: ${JSON.stringify(checking.slice(0, 3))}`,
    );
    const found = speck(await listed());
    assertEquals(found.length, 1, "listed after the check");
    const at = Number(found[0]!.match(/Show page (\d+)$/)![1]);

    // Show page N goes to the pages in Style and fills that page.
    await page.getByRole("button", { name: `Show page ${at}` }).click();
    await page.locator("html[data-mode=style]").waitFor();
    await page.locator(
      `#preview > :not(.preview-stage) .pagedjs_pages > [data-page="${at}"][data-filled]`,
    ).waitFor();

    // Nothing changed: back in Publish, Print is ready at once.
    await page.locator("#modes button[data-mode=publish]").click();
    await page.locator(".print-check", {
      hasText: "1 page to check before you print.",
    }).first().waitFor();
    assert(await print.isEnabled());
    assertEquals((await seen()).filter((s) => s.disabled), [], "never off");
  },
});
