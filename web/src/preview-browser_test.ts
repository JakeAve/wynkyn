// web/src/preview-browser_test.ts — the preview's loading states in the real
// app: the render finishes without requestAnimationFrame (a background tab
// never fires it), an edit dims the pages until the re-render lands, and an
// edit or a style change lays out only the segments it reaches.
import { assert, assertEquals } from "@std/assert";
import {
  appTest,
  book,
  openApp,
  pageCount,
  showPage,
} from "../../testing/app.ts";
import { newPage } from "../../testing/chrome.ts";
import { laidOut, until } from "../../testing/wait.ts";
import type { Page } from "playwright";

// The book's cache manifest's segment keys, once one is saved.
const cachedKeys = (page: Page) =>
  page.evaluate(() =>
    new Promise<string | null>((resolve) => {
      const req = indexedDB.open("preview-cache");
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("books")) return resolve(null);
        const get = db.transaction("books").objectStore("books").getAll();
        get.onsuccess = () =>
          resolve(
            get.result.length
              ? JSON.stringify(
                get.result.map((b) =>
                  b.segments.map((s: { key: string }) => s.key)
                ),
              )
              : null,
          );
      };
    })
  );

// The book model's pages beside the pages it shows: count, each page's
// printed number and first leaf line, and the page turns. Each page is
// scrolled to first: pages out of view are not in the DOM.
const parity = async (page: Page) => {
  type Turn = { line: number; page: string };
  const model = await page.evaluate(() => {
    const model = (globalThis as unknown as {
      wynkyn: {
        model(): {
          pageCount(): number;
          slots(): Array<{
            index: number;
            entry: { refText: string };
            segment: string | null;
            page: number;
          }>;
          segment(id: string): {
            pages: Array<{ firstLine: number | null }> | null;
          } | undefined;
          turns(): Turn[];
        };
      };
    }).wynkyn.model();
    const slots = model.slots();
    return {
      count: model.pageCount(),
      folios: slots.map((s) => s.entry.refText || null),
      firstLines: slots.map((s) =>
        s.segment === null
          ? null
          : model.segment(s.segment)!.pages![s.page]!.firstLine
      ),
      turns: model.turns(),
    };
  });
  const count = await page.locator(
    "#preview > :not(.preview-stage) .pagedjs_pages > *",
  ).count();
  const shown: Array<{ folio: string | null; line: number | null }> = [];
  for (let n = 1; n <= count; n++) {
    shown.push(
      await (await showPage(page, n)).evaluate((p: HTMLElement) => {
        const at = p.querySelector("[data-line]:not(:has([data-line]))")
          ?.getAttribute("data-line");
        return { folio: p.dataset.folio || null, line: at ? Number(at) : null };
      }),
    );
  }
  const turns: Turn[] = [];
  let last = 0;
  for (const { folio, line } of shown) {
    if (line === null || line <= last) continue;
    last = line;
    if (folio) turns.push({ line, page: folio });
  }
  return {
    model,
    dom: {
      count,
      folios: shown.map((p) => p.folio),
      firstLines: shown.map((p) => p.line),
      turns,
    },
  };
};

// An edit dims the preview, or only the pages it can move.
const dimmed = (page: Page) =>
  page.locator("#preview[data-stale], #preview .pagedjs_page[data-stale]")
    .first().waitFor();

appTest({
  name: "preview: renders with no animation frames; edits dim the old pages",
  async fn() {
    const lines = Array.from(
      { length: 100 },
      (_, i) => `Line ${i + 1} of two, plain.`,
    );
    const b = await book({
      manuscript: [
        "{chapter: one}\n{title}\nChapter One\n\nSome words in one.\n",
        `{chapter: two}\n{title}\nChapter Two\n\n${lines.join("\n\n")}\n`,
        "{chapter: three}\n{title}\nChapter Three\n\nSome words.\n",
      ].join("\n"),
    });
    const page = await newPage();
    // Like a hidden tab: animation frames never come. Only Paged.js must
    // not depend on them; the editor and chrome keep working regardless.
    await page.addInitScript(() => {
      globalThis.requestAnimationFrame = () => 0;
      // What a reader sees of the first build, recorded as it happens: each
      // time the slots are laid down and how many, and whether the pages
      // being laid out show or stretch the pane. Slots, not pages: pages
      // fill into them as the window does.
      const build = { landings: 0, slots: new Set<number>(), staged: false };
      Object.assign(globalThis, { build });
      new MutationObserver((records) => {
        const p = document.getElementById("preview");
        if (!p || p.dataset.layouts) return;
        const box = p.querySelector(
          ":scope > :not(.preview-stage) .pagedjs_pages",
        );
        const live = box?.children.length ?? 0;
        // A landing replaces every slot at once; a fill, one.
        build.landings += records.filter((r) =>
          r.target === box && live > 1 && r.addedNodes.length === live
        ).length;
        if (live) {
          build.slots.add(live);
        }
        const stage = p.querySelector(":scope > .preview-stage");
        if (!stage || live) {
          return;
        }
        build.staged ||= getComputedStyle(stage).visibility !== "hidden" ||
          p.scrollHeight > p.clientHeight;
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(b.url());
    const first = await laidOut(page);
    const build = await page.evaluate(() => {
      const { landings, slots, staged } = (globalThis as unknown as {
        build: { landings: number; slots: Set<number>; staged: boolean };
      }).build;
      return { landings, slots: slots.size, staged };
    });
    assertEquals(
      build.slots,
      3,
      "a first build lands chapter by chapter",
    );
    assert(!build.staged, "pages being laid out neither show nor scroll");
    // Without Paged.js in the app's document nothing there can build a
    // Previewer; the layout frame lays out every page.
    assert(
      await page.evaluate(() => !("Paged" in globalThis)),
      "Paged.js loads in the frame only",
    );

    // Which pages the edit marks, and which look dimmed once its render is
    // staged, recorded in the page as each happens, so a render that lands
    // before the next poll can't hide them. The look is read off `filter`,
    // which the dim rule doesn't transition, unlike opacity.
    await page.locator("#preview").evaluate((el) => {
      const LIVE = ":scope > :not(.preview-stage) .pagedjs_page";
      const dim = (e: Element) => getComputedStyle(e).filter !== "none";
      const seen: boolean[] = [];
      const staged: boolean[] = [];
      Object.assign(globalThis, { seen, staged });
      new MutationObserver(() => {
        const pages = [...el.querySelectorAll(LIVE)];
        if (!seen.length) {
          seen.push(...pages.map((p) => p.hasAttribute("data-stale")));
        }
        if (staged.length || !("rendering" in el.dataset)) return;
        staged.push(dim(el.querySelector(":scope > :not(.preview-stage)")!));
        staged.push(...pages.map(dim));
      }).observe(el, {
        subtree: true,
        attributeFilter: ["data-stale", "data-rendering"],
      });
    });
    const segments = await page.locator("#preview .pagedjs_page").evaluateAll(
      (ps) => ps.map((p) => (p as HTMLElement).dataset.segment!),
    );
    const [two, three] = [segments.indexOf("two"), segments.indexOf("three")];
    const perPage = await page.locator(
      '#preview .pagedjs_page[data-segment="two"]',
    ).first().locator("p").count();
    // A page click puts the cursor at the paragraph's line (Write mode).
    await page.locator("#preview p", { hasText: `Line ${perPage + 3} of two,` })
      .click();
    await page.keyboard.press("End");
    await page.keyboard.type(" edited");
    // The save lands, the server rebuilds, the render lands: undimmed.
    await laidOut(page, first);
    const moved = segments.map((_, i) => two + 1 <= i && i < three);
    assertEquals(
      await page.evaluate(() => // deno-lint-ignore no-explicit-any
      [(globalThis as any).seen, (globalThis as any).staged]),
      [moved, [false, ...moved]],
      "dimmed from the edited page to its chapter's end, while it renders too",
    );
    assertEquals(await page.locator("#preview [data-stale]").count(), 0);
  },
});

appTest({
  name: "preview: the pages on screen keep their look while the next renders",
  async fn() {
    const b = await book();
    const page = await openApp(b);
    // While a render is staged — the moment it is added, then every 10ms —
    // the face of the pages on screen not yet laid again (each segment lands
    // as it is laid). Recorded in the page, so a render that comes and goes
    // between two polls from here is still caught.
    await page.evaluate(() => {
      const el = document.getElementById("preview")!;
      const model = (globalThis as unknown as {
        wynkyn: { model(): { segment(id: string): { pending: boolean } } };
      }).wynkyn.model();
      const seen = new Set<string>();
      const sample = () => {
        if (!el.querySelector(".preview-stage")) return;
        Object.assign(globalThis, { staged: true });
        const p = [
          ...el.querySelectorAll<HTMLElement>(
            ":scope > :not(.preview-stage) .pagedjs_page[data-segment]",
          ),
        ].find((p) => model.segment(p.dataset.segment!)?.pending)
          ?.querySelector("p");
        if (p) seen.add(getComputedStyle(p).fontFamily);
      };
      Object.assign(globalThis, { seen, staged: false });
      new MutationObserver(sample).observe(el, { childList: true });
      setInterval(sample, 10);
    });

    const meta = JSON.parse((await b.read("metadata.json"))!);
    meta.fonts.body = "Libre Caslon Text";
    await b.write("metadata.json", JSON.stringify(meta, null, 2));
    await page.waitForFunction(
      () =>
        // deno-lint-ignore no-explicit-any
        (globalThis as any).staged &&
        !document.querySelector("#preview .preview-stage"),
      undefined,
      { timeout: 30_000 },
    );
    const seen = await page.evaluate(() => // deno-lint-ignore no-explicit-any
    [...(globalThis as any).seen as Set<string>]);
    assert(seen.length > 0, "sampled the pages mid-render");
    assert(
      seen.every((f) => f.includes("EB Garamond")),
      `the old pages kept their face: ${seen.join(" | ")}`,
    );
    const now = await page.locator("#preview .pagedjs_page p").first()
      .evaluate((p) => getComputedStyle(p).fontFamily);
    assert(now.includes("Libre Caslon"), `the new pages: ${now}`);
  },
});

appTest({
  name:
    "preview: an edit lays out one segment, its undo and a reload none, a title-page font one, a title-page edit in place",
  async fn() {
    const chapter = (slug: string, title: string) =>
      `{chapter: ${slug}}\n{title}\n${title}\n\nSome words in ${title}.\n`;
    const b = await book({
      manuscript: [
        "{matter: title-page}\n{title}\nDemo Book\n",
        "{matter: toc}\n{title}\nContents\n",
        chapter("one", "Chapter One"),
        chapter("two", "Chapter Two"),
        chapter("three", "Chapter Three"),
      ].join("\n"),
    });
    const page = await newPage();
    const savedKeys = () => cachedKeys(page);
    const laid = () =>
      page.locator("#preview").evaluate((el) =>
        Number((el as HTMLElement).dataset.segmentsLaid ?? 0)
      );
    const pagesLaid = () =>
      page.locator("#preview").evaluate((el) =>
        Number((el as HTMLElement).dataset.pagesLaid ?? 0)
      );
    await page.goto(b.url());
    const first = await laidOut(page);
    // Every segment, then the contents again with the folios it read.
    const cold = await laid();
    assertEquals(cold, 6, "five segments and the contents' second pass");
    let keys: string | null = null;
    await until(async () => (keys = await savedKeys()) !== null, "a save");

    // A page of another chapter, marked so its element can be told apart.
    await page.locator("#one").evaluate((el) =>
      el.closest(".pagedjs_page")!.setAttribute("data-kept", "")
    );
    const pagesBefore = await pagesLaid();
    const threePages = await page.locator(
      '#preview .pagedjs_page[data-segment="three"]',
    ).count();
    await page.locator("#editor .cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" edited");
    await dimmed(page);
    await laidOut(page, first);
    assertEquals(await laid(), cold + 1, "only the edited chapter");
    assertEquals(
      await pagesLaid() - pagesBefore,
      threePages,
      "only the edited chapter's pages",
    );
    assertEquals(
      await page.locator("#preview .pagedjs_page[data-kept]", {
        has: page.locator("#one"),
      }).count(),
      1,
      "the other chapter's page is the one that was on screen",
    );
    await until(async () => await savedKeys() !== keys, "the edit's save");

    await page.reload();
    // The restore, then the first update's paint, which it answers.
    await laidOut(page, 1);
    assertEquals(await laid(), 0, "nothing laid out after a reload");
    assert(
      await page.locator("#preview .pagedjs_page", { hasText: "edited" })
        .count() > 0,
      "the restored pages carry the edit",
    );

    // A style reaching only the title page lays out only the title page.
    const meta = JSON.parse((await b.read("metadata.json"))!);
    meta.fonts.title = "Cinzel";
    meta.elements["title-page"] = { title: { "font-family": "title" } };
    let n = await laidOut(page);
    await b.write("metadata.json", JSON.stringify(meta, null, 2));
    n = await laidOut(page, n);
    assertEquals(await laid(), 1, "only the title page");
    const face = await page.locator("#preview .matter-title-page .title")
      .first().evaluate((t) => getComputedStyle(t).fontFamily);
    assert(face.includes("Cinzel"), `the title's face: ${face}`);

    // An edit, then its undo: the undo finds the old pages in the cache.
    await page.locator("#editor .cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" again");
    await dimmed(page);
    n = await laidOut(page, n);
    assertEquals(await laid(), 2, "only the edited chapter");
    await page.keyboard.press("ControlOrMeta+z");
    await dimmed(page);
    n = await laidOut(page, n);
    assertEquals(await laid(), 2, "the undo lays out nothing");
    assertEquals(
      await page.locator("#preview .pagedjs_page", { hasText: "again" })
        .count(),
      0,
      "the undone pages",
    );

    const other = await page.locator("#preview .pagedjs_page", {
      has: page.locator("#one"),
    }).elementHandle();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await page.keyboard.type(" Revised");
    await dimmed(page);
    await laidOut(page, n);
    assertEquals(await laid(), 3, "only the title page");
    assertEquals(
      await page.locator("#preview .matter-title-page .title").textContent(),
      "Demo Book Revised",
    );
    assert(
      await other!.evaluate((el) => el.isConnected),
      "the chapter's page is the one that was on screen",
    );
  },
});

appTest({
  name:
    "preview: an edit in a long chapter lays out its tail, a page added moves the next chapter, a reload restores it",
  async fn() {
    // One-line paragraphs: none splits across pages, so every page starts
    // with a block of its own and the restart page is the edited one.
    const lines = (n: number, of: string) =>
      Array.from({ length: n }, (_, i) => `Line ${i + 1} of ${of}, plain.`);
    // Prose: paragraphs longer than a page, so pages open mid-paragraph, each
    // followed by a short one an added word can't push onto another line.
    const prose = Array.from(
      { length: 6 },
      (_, i) =>
        `${
          Array.from({ length: 45 }, () => "the quick brown fox jumps over it")
            .join(" ")
        }.\n\nShort ${i + 1}.`,
    );
    const b = await book({
      manuscript: [
        "{matter: title-page}\n{title}\nDemo Book\n",
        "{chapter: one}\n{title}\nChapter One\n\nSome words in one.\n",
        `{chapter: two}\n{title}\nChapter Two\n\n${
          lines(100, "two").join("\n\n")
        }\n\nThe end of two.\n`,
        "{chapter: three}\n{title}\nChapter Three\n\nSome words in three.\n",
        `{chapter: four}\n{title}\nChapter Four\n\n${prose.join("\n\n")}\n`,
      ].join("\n"),
    });
    const page = await openApp(b);
    let n = await laidOut(page);
    let p = await parity(page);
    assertEquals(p.model, p.dom, "the model describes the pages on screen");
    await showPage(page, 1);
    const pages = (segment: string) =>
      page.locator(`#preview .pagedjs_page[data-segment="${segment}"]`);
    const folios = (segment: string) =>
      pages(segment).evaluateAll((ps) =>
        ps.map((p) => Number((p as HTMLElement).dataset.folio))
      );
    const texts = (segment: string) =>
      pages(segment).evaluateAll((ps) =>
        ps.map((p) => p.querySelector(".pagedjs_area")!.textContent)
      );
    const pagesLaid = () =>
      page.locator("#preview").evaluate((el) =>
        Number((el as HTMLElement).dataset.pagesLaid ?? 0)
      );
    const savedKeys = () => cachedKeys(page);
    let keys: string | null = null;
    await until(async () => (keys = await savedKeys()) !== null, "a save");
    const twoPages = await pages("two").count();
    assert(twoPages >= 3, `a chapter of several pages: ${twoPages}`);
    const total = await pageCount(page);
    const threeFolios = await folios("three");
    await pages("two").evaluateAll((ps) =>
      ps.forEach((p) => p.setAttribute("data-kept", ""))
    );
    const kept = () =>
      page.locator('#preview .pagedjs_page[data-segment="two"][data-kept]')
        .count();
    const perPage = await pages("two").nth(1).locator("p").count();
    const saved = async () => {
      await until(async () => await savedKeys() !== keys, "the edit's save");
      keys = await savedKeys();
    };
    // A word in a line on the second page: the tail is that page, and ends
    // where the page did; the pages around it stay, in place.
    let laid = await pagesLaid();
    // A page click puts the cursor at the paragraph's line (Write mode); the
    // editor draws only the lines near its viewport, so a click there can't.
    await page.locator("#preview p", { hasText: `Line ${perPage + 3} of two,` })
      .click();
    await page.keyboard.press("End");
    await page.keyboard.type(" edited");
    await dimmed(page);
    n = await laidOut(page, n);
    assertEquals(await pagesLaid() - laid, 1, "the edited page alone");
    assertEquals(await kept(), twoPages, "every page is the one on screen");
    assertEquals(await pageCount(page), total);
    assertEquals(await folios("three"), threeFolios, "nothing after moved");
    assert(
      (await texts("two"))[1]!.includes(
        `Line ${perPage + 3} of two, plain. edited`,
      ),
      "the edit is on the second page",
    );
    await saved();

    // A word on the last page: that page alone, to the chapter's end.
    laid = await pagesLaid();
    await page.locator("#preview p", { hasText: "The end of two." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" edited");
    await dimmed(page);
    n = await laidOut(page, n);
    assertEquals(await pagesLaid() - laid, 1, "the last page alone");
    assertEquals(await kept(), twoPages);
    assertEquals(await pageCount(page), total);
    assertEquals(await folios("three"), threeFolios, "nothing after moved");
    assert(
      (await texts("two")).at(-1)!.includes("The end of two. edited"),
      "the edit is on the last page",
    );
    await saved();

    // The cursor in a paragraph's continuation outlines its first fragment,
    // on the page before (staleFrom starts from the same page).
    const ref = await pages("four").evaluateAll((ps) =>
      ps.map((p) =>
        p.querySelector(".pagedjs_area section > [data-split-from]")
      )
        .find((el) => el)?.getAttribute("data-ref")
    );
    assert(ref, "a page of four opens mid-paragraph");
    await page.locator(`#preview [data-ref="${ref}"][data-split-from]`).first()
      .click();
    await page.locator(
      `#preview [data-ref="${ref}"]:not([data-split-from])[data-edit-hl]`,
    ).waitFor();

    // A word in a short paragraph on a page that opens mid-paragraph: the
    // tail opens with that continuation, so it is that page alone, or the
    // next too when its paragraph runs on.
    const short = await pages("four").evaluateAll((ps) => {
      for (const p of ps.slice(1)) {
        const top = p.querySelector(".pagedjs_area section > [data-line]");
        if (!top?.hasAttribute("data-split-from")) continue;
        const own = [...p.querySelectorAll("p:not([data-split-from])")]
          .find((el) => /^Short \d+\.$/.test(el.textContent ?? ""));
        if (own) return own.textContent;
      }
      return null;
    });
    assert(short, "a page of four opens mid-paragraph and holds a short one");
    // From the model: four's last pages may be out of view.
    const fourCount = () =>
      page.evaluate(() =>
        (globalThis as unknown as {
          wynkyn: { model(): { segment(id: string): { pages: unknown[] } } };
        }).wynkyn.model().segment("four").pages.length
      );
    const fourPages = await fourCount();
    laid = await pagesLaid();
    await page.locator("#preview p", { hasText: short }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" edited");
    await dimmed(page);
    n = await laidOut(page, n);
    assert(await pagesLaid() - laid <= 2, `${await pagesLaid() - laid} pages`);
    assertEquals(await fourCount(), fourPages);
    assert(
      (await texts("four")).join("").includes(`${short} edited`),
      "the edit landed",
    );
    await saved();

    // A page's worth of paragraphs pasted after two's last one: the chapter
    // grows a page and the chapter after it moves by one.
    await page.locator("#preview p", { hasText: "The end of two." }).click();
    await page.keyboard.press("End");
    laid = await pagesLaid();
    await page.locator("#editor .cm-content").evaluate((el, text) => {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, `\n\n${lines(perPage, "more").join("\n\n")}`);
    await dimmed(page);
    n = await laidOut(page, n);
    assert(await pagesLaid() - laid < twoPages, "not the whole chapter");
    assertEquals(await pages("two").count(), twoPages + 1);
    // The relaid page keeps its element too, its text block swapped
    // (preview-view.ts fill): only the added page is new.
    assertEquals(
      await pages("two").evaluateAll((ps) =>
        ps.map((p) => p.hasAttribute("data-kept"))
      ),
      [...Array(twoPages).fill(true), false],
      "the pages before it stay",
    );
    assertEquals(
      await folios("three"),
      threeFolios.map((f) => f + 1),
      "the next chapter moved by one page",
    );
    p = await parity(page);
    assertEquals(p.model, p.dom, "the model follows a page added");
    await saved();
    const before = {
      total: await pageCount(page),
      three: await folios("three"),
      two: await texts("two"),
    };

    await page.reload();
    await laidOut(page, 1);
    assertEquals(
      {
        total: await pageCount(page),
        three: await folios("three"),
        two: await texts("two"),
      },
      before,
      "the cache holds the pages as laid",
    );
  },
});

appTest({
  name: "preview: a counter in the book's CSS lays the book out whole",
  async fn() {
    const chapter = (slug: string) =>
      `{chapter: ${slug}}\n{title}\n${slug}\n\nSome words.\n`;
    const page = await openApp(
      await book({
        manuscript: ["one", "two", "three"].map(chapter).join("\n"),
        // Paged.js's Counters handler writes a rule per run for each chapter.
        metadata: (meta) => {
          meta.elements = {
            ...meta.elements,
            chapter: { "counter-increment": "chap" },
          };
        },
      }),
    );
    assertEquals(
      await page.locator("#preview").evaluate((el) =>
        (el as HTMLElement).dataset.segmentsLaid
      ),
      "1",
      "the first segment, then the book whole",
    );
    const { model, dom } = await parity(page);
    assertEquals(model, dom, "the model describes the book laid out whole");

    // Each whole render's pages replace the last one's on screen.
    let n = await laidOut(page);
    for (const word of ["edited", "again"]) {
      await page.locator("#editor .cm-content").click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type(` ${word}`);
      await dimmed(page);
      n = await laidOut(page, n);
      await until(
        async () =>
          await page.locator("#preview .pagedjs_page", { hasText: word })
            .count() > 0,
        `"${word}" on screen`,
      );
    }
  },
});
