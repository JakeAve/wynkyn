// web/src/panels-facets-browser_test.ts — the style panel's rows say what the
// file holds; a setting added from a section's Add list moves the page, its ×
// removes it, and one Undo brings it back.
import { assertEquals, assertNotEquals } from "@std/assert";
import type { Page } from "playwright";
import { appTest, book, openApp, showPage } from "../../testing/app.ts";
import { eventually, laidOut, quietFor, until } from "../../testing/wait.ts";

const TITLE = "#preview > :not(.preview-stage) .chapter .title";

// Pages showing a match on screen, counted as "On N pages" was before it read
// the stored pages: a margin box counts where its generated text shows.
const onScreen = (page: Page, selector: string, margin: boolean) =>
  page.evaluate(([selector, margin]) => {
    const shows = (box: Element) => {
      const inner = box.querySelector(".pagedjs_margin-content");
      if (!inner || !box.classList.contains("hasContent")) return false;
      const c = getComputedStyle(inner, "::after").content;
      return c !== "none" && c !== "normal" && c.replace(/["\s]/g, "") !== "";
    };
    return [
      ...document.querySelectorAll(
        "#preview > :not(.preview-stage) .pagedjs_page",
      ),
    ].filter((p) =>
      [...p.querySelectorAll(selector)].some((el) => !margin || shows(el))
    ).length;
  }, [selector, margin] as const);

appTest({
  name: "facets: Add a setting → Indent moves the title; × and Undo",
  async fn() {
    // Pages enough for folios on both sides, each in its own box.
    const b = await book({
      manuscript: (demo) =>
        `${demo.replace("{author}\n", "{year}\n1984\n{author}\n")}\n${
          "\nThe clocks struck again, and again, all day.\n".repeat(200)
        }\n{chapter: two}\n{title}\nChapter Two\n\nThe clocks stopped.\n`,
      metadata: (m) => {
        m.numbering!.pages!.position = "bottom-outside";
        m.running = {
          odd: [{ content: "book-title", area: "top-right" }],
          even: [{ content: "book-title", area: "top-left" }],
        };
        m.colors = { ink: "#111111" };
        m.elements!.chapter = {
          title: {
            "margin-top": "1mm",
            margin: "24pt 0",
            "font-weight": "500",
          },
          number: { "font-variant": "small-caps" },
        };
        m.elements!.paragraph = {
          "text-indent": "calc(1em + 2pt)",
          "margin-top": "calc(1pt + 1pt)",
        };
        m.elements!.body = { ...m.elements!.body, color: "ink" };
      },
    });
    const page = await openApp(b, "&mode=style&view=chapter");
    const sec = page.locator('#config-overlay .sec[data-focus="title"]');
    const fold = (entry: string) =>
      page.locator(`#config-overlay .sec[data-focus="${entry}"] .fold`);
    const open = async (entry: string) => {
      const row = fold(entry);
      await row.waitFor();
      if (await row.getAttribute("aria-expanded") === "false") {
        await row.click();
      }
    };
    const openRows = () =>
      page.locator('#config-overlay .fold[aria-expanded="true"] .name')
        .allTextContents();
    const saved = () => b.read("metadata.json").then((m) => JSON.parse(m!));
    const indent = () =>
      saved().then((m) => m.elements?.chapter?.title?.["margin-left"]);
    const margin = () =>
      page.locator(TITLE).first().evaluate((t) =>
        getComputedStyle(t).marginLeft
      );

    // A shorthand that decides a value is named; an edit goes after it.
    await open("title");
    const above = sec.locator(".row", { hasText: "Space above" });
    const notes = () => above.locator(".from").allTextContents();
    assertEquals(await notes(), ["Overridden by margin"]);
    assertEquals(
      await sec.locator(".row", { hasText: "Space below" }).locator(".from")
        .textContent(),
      "Set by margin",
    );
    const top = () =>
      page.locator(TITLE).first().evaluate((t) =>
        getComputedStyle(t).marginTop
      );
    assertEquals(await top(), "32px");
    await sec.getByLabel("Increase Title space above").click();
    assertEquals(await notes(), []);
    await eventually(async () => assertEquals(await top(), "7.55906px"));
    await eventually(async () =>
      assertEquals((await saved()).elements.chapter.title, {
        margin: "24pt 0",
        "font-weight": "500",
        "margin-top": "2mm",
      })
    );
    assertEquals(Object.keys((await saved()).elements.chapter.title), [
      "margin",
      "font-weight",
      "margin-top",
    ]);

    // A weight Bold can't show is a code row until Bold overwrites it.
    const bold = sec.getByRole("button", { name: "Bold", exact: true });
    const weight = sec.getByLabel("font-weight", { exact: true });
    assertEquals(await weight.inputValue(), "500");
    assertEquals(await bold.getAttribute("aria-pressed"), "false");
    // Another row's click commits what is still being typed.
    await weight.press("ControlOrMeta+a");
    await weight.pressSequentially("600");
    await fold("number").click();
    assertEquals(await openRows(), ["Number"]);
    await eventually(async () =>
      assertEquals(
        (await saved()).elements.chapter.title["font-weight"],
        "600",
      )
    );
    await open("title");
    await bold.click();
    assertEquals(await weight.count(), 0);
    assertEquals(await bold.getAttribute("aria-pressed"), "true");

    // Without a numeral no number prints, so Show is off, and turning it on
    // picks one.
    const number = page.locator('#config-overlay .sec[data-focus="number"]');
    await open("number");
    const show = number.getByRole("switch", { name: "Number show" });
    const none = number.getByRole("radio", { name: "None" });
    await none.click();
    assertEquals(await show.isChecked(), false);
    await show.click();
    assertEquals(await none.getAttribute("aria-checked"), "false");
    await eventually(async () =>
      assertEquals((await saved()).numbering.chapters, {
        show: true,
        prefix: "",
        suffix: ".",
        style: "arabic",
      })
    );

    // Normal case undoes a shorthand's small caps; released, it leaves nothing.
    const normal = number.getByRole("radio", { name: "Normal case" });
    const caps = () => saved().then((m) => m.elements.chapter.number);
    await normal.click();
    await eventually(async () =>
      assertEquals(await caps(), {
        "font-variant": "small-caps",
        "text-transform": "none",
        "font-variant-caps": "normal",
      })
    );
    await eventually(async () =>
      assertEquals(
        await page.locator(TITLE.replace(".title", ".number")).first()
          .evaluate((n) => getComputedStyle(n).fontVariantCaps),
        "normal",
      )
    );
    await normal.click();
    await eventually(async () =>
      assertEquals(await caps(), { "font-variant": "small-caps" })
    );

    const before = await margin();
    const pages = (n: number) => `On ${n} page${n === 1 ? "" : "s"}`;

    await open("title");
    await sec.locator(".addrow > .add").click();
    await sec.getByRole("option", { name: "Indent", exact: true }).click();
    const row = sec.locator(".row", { hasText: "Indent left" });
    await row.waitFor();
    assertEquals(
      await row.evaluate((r) => r.classList.contains("set")),
      false,
      "an added setting writes nothing",
    );

    // One row is open at a time. Opening another writes nothing, keeps the
    // focus on it, and forgets no setting still to be filled in.
    const unopened = await saved();
    await fold("number").click();
    assertEquals(await openRows(), ["Number"]);
    assertEquals(
      await fold("number").evaluate((b) => b === document.activeElement),
      true,
    );
    await fold("number").click();
    assertEquals(await openRows(), []);
    await quietFor(500);
    assertEquals(await saved(), unopened);
    await open("number");
    await number.getByRole("button", { name: "Bold", exact: true }).click();
    await eventually(async () => assertNotEquals(await saved(), unopened));
    await fold("number").click();
    await page.keyboard.press("ControlOrMeta+z");
    await eventually(async () => assertEquals(await openRows(), ["Number"]));
    await eventually(async () => assertEquals(await saved(), unopened));
    await open("title");
    await row.waitFor();

    let n = await laidOut(page);
    await sec.getByLabel("Increase Title indent left").click();
    n = await laidOut(page, n);
    await eventually(async () => assertNotEquals(await margin(), before));
    await eventually(async () => assertEquals(await indent(), "1mm"));

    await sec.getByRole("button", { name: "Remove Indent left" }).click();
    assertEquals(await row.count(), 0);
    await eventually(async () => assertEquals(await indent(), undefined));

    await page.keyboard.press("ControlOrMeta+z");
    await eventually(async () => assertEquals(await indent(), "1mm"));
    await row.waitFor();
    n = await laidOut(page, n);
    await eventually(async () => assertNotEquals(await margin(), before));

    const styled = await saved();
    await sec.getByRole("button", { name: "Reset Title" }).click();
    assertEquals(await row.count(), 0);
    await eventually(async () =>
      assertEquals((await saved()).elements.chapter, {
        ...styled.elements.chapter,
        title: {},
      })
    );
    await page.keyboard.press("ControlOrMeta+z");
    await eventually(async () => assertEquals(await saved(), styled));
    n = await laidOut(page, n);

    // The part's Reset touches two sections, and is one Undo, which returns to
    // the part it was made in, at an entry it changed.
    await page.locator("#config-overlay .foot button").click();
    await eventually(async () => {
      const now = await saved();
      assertEquals(now.elements.chapter, { title: {}, number: {} });
      assertEquals(now.numbering, { pages: styled.numbering.pages });
    });
    n = await laidOut(page, n);
    await page.locator("#style-nav .ni", { hasText: "Page numbers" }).click();
    await page.keyboard.press("ControlOrMeta+z");
    await eventually(async () => assertEquals(await openRows(), ["Number"]));
    await eventually(async () => assertEquals(await saved(), styled));
    n = await laidOut(page, n);

    await page.locator("#style-nav .ni", { hasText: "Page numbers" }).click();
    const folios = await onScreen(
      page,
      ".pagedjs_margin-bottom-right, .pagedjs_margin-bottom-left",
      true,
    );
    assertNotEquals(folios, 0);
    // The view's only count sits in its heading.
    const onPages = page.locator("#config-overlay .vh-row .applies:visible");
    await eventually(async () =>
      assertEquals(await onPages.textContent(), pages(folios))
    );
    await onPages.hover();
    await eventually(async () =>
      assertEquals(await page.locator("[data-style-hl]").count(), folios)
    );
    const scroll = () => page.locator("#preview").evaluate((p) => p.scrollTop);
    await onPages.click();
    await until(async () => await scroll() > 0, "the first page number");
    const first = await scroll();
    await onPages.click();
    await until(async () => await scroll() > first, "the next page number");
    await page.locator("#style-nav .ni", { hasText: "Chapter opener" }).click();
    await open("title");
    await eventually(async () =>
      assertEquals(
        await sec.locator(".applies:visible").textContent(),
        pages(await onScreen(page, ".chapter > .title", false)),
      )
    );

    // A new head position re-lays the margin boxes of the pages kept on
    // screen too, not only of the pages laid again: a blank's among them,
    // which has no segment to be laid again.
    await page.locator("#style-nav .ni", { hasText: "Running heads" }).click();
    n = await laidOut(page);
    await page.getByRole("switch", {
      name: "Running head: Blank pages and plates",
    }).click();
    n = await laidOut(page, n);
    const blank = await page.evaluate(() =>
      (globalThis as unknown as {
        wynkyn: { model(): { slots(): Array<{ entry: { blank: boolean } }> } };
      }).wynkyn.model().slots().findIndex((s) => s.entry.blank) + 1
    );
    assertNotEquals(blank, 0);
    await showPage(page, blank);
    await page.getByRole("button", { name: "Top center, right page" }).click();
    n = await laidOut(page, n);
    await eventually(async () =>
      assertEquals(
        await page.evaluate((blank) => {
          const pages = [
            ...document.querySelectorAll(
              "#preview > :not(.preview-stage) .pagedjs_page[data-filled]",
            ),
          ];
          const at = (box: string) =>
            pages.filter((p) => {
              const el = p.querySelector(`.pagedjs_margin-${box}.hasContent`);
              return el && el.getBoundingClientRect().width > 0;
            }).length;
          const centred = (p: Element | null) =>
            !!p?.querySelector(".pagedjs_margin-top-center.hasContent");
          return [
            at("top-left") + at("top-right"),
            at("top-center") > 0,
            centred(document.querySelector(
              `#preview > :not(.preview-stage) [data-page="${blank}"]`,
            )),
          ];
        }, blank),
        [0, true, true],
      )
    );

    // A blank has no named page: its switch gives it the folio box too.
    await page.locator("#style-nav .ni", { hasText: "Page numbers" }).click();
    await page.getByRole("switch", {
      name: "Page number: Blank pages and plates",
    }).click();
    n = await laidOut(page, n);
    await eventually(async () =>
      assertNotEquals(
        await page.locator(
          `#preview > :not(.preview-stage) [data-page="${blank}"] ` +
            "[class*=pagedjs_margin-bottom-].hasContent",
        ).count(),
        0,
      )
    );

    // A color lays out nothing and dims nothing: the paint sheet swaps.
    const laid = () => page.locator("#preview").getAttribute("data-pages-laid");
    n = await laidOut(page);
    const laidBefore = await laid();
    await page.evaluate(() => {
      const w = window as unknown as { staled: number };
      w.staled = 0;
      new MutationObserver((rs) => {
        w.staled += rs.filter((r) =>
          (r.target as Element).matches("#preview, .pagedjs_page")
        ).length;
      }).observe(document.getElementById("preview")!, {
        subtree: true,
        attributeFilter: ["data-stale"],
      });
    });
    await page.locator("#style-nav .ni", { hasText: "Colors" }).click();
    await page.getByLabel("ink color").fill("#aa0000");
    await eventually(async () =>
      assertEquals(
        await page.locator("#preview > :not(.preview-stage) .pagedjs_page p")
          .first().evaluate((p) => getComputedStyle(p).color),
        "rgb(170, 0, 0)",
      )
    );
    await laidOut(page, n);
    assertEquals(await laid(), laidBefore);
    assertEquals(
      await page.evaluate(() =>
        (window as unknown as { staled: number }).staled
      ),
      0,
    );

    // A chapter's own switch sets it apart from its group's, and neither lays
    // anything out: only the page map changes.
    await page.locator("#style-nav .ni", { hasText: "Running heads" }).click();
    n = await laidOut(page);
    const laidHeads = await laid();
    const openerHeads = () =>
      page.evaluate(() =>
        (globalThis as unknown as {
          wynkyn: {
            model(): { map(): Array<{ opener: boolean; head: boolean }> };
          };
        }).wynkyn.model().map().filter((e) => e.opener).map((e) => e.head)
      );
    await page.getByRole("switch", { name: "Running head: Chapter openers" })
      .click();
    await eventually(async () =>
      assertEquals(await openerHeads(), [true, true])
    );
    n = await laidOut(page, n);
    await page.locator("details.heads summary", { hasText: "Chapter openers" })
      .click();
    await page.getByRole("switch", { name: "Running head: Chapter One" })
      .click();
    await eventually(async () =>
      assertEquals(await openerHeads(), [false, true])
    );
    await laidOut(page, n);
    assertEquals(await laid(), laidHeads);

    // A chapter range: offered once chapters run on, it turns opener heads
    // on, and its wording reaches each page's range head.
    const meta = JSON.parse((await b.read("metadata.json"))!);
    meta.elements.chapter = {
      ...meta.elements.chapter,
      "break-before": "auto",
    };
    delete meta.running.show;
    await b.write("metadata.json", JSON.stringify(meta));
    const left = page.getByLabel("Left page running head");
    await eventually(async () => {
      await page.locator("#style-nav .ni", { hasText: "Page numbers" }).click();
      await page.locator("#style-nav .ni", { hasText: "Running heads" })
        .click();
      assertEquals(
        await left.locator("option", { hasText: "Chapter range" }).count(),
        1,
      );
    });
    await left.selectOption("chapter-range");
    const running = async () =>
      JSON.parse((await b.read("metadata.json"))!)
        .running;
    await eventually(async () =>
      assertEquals((await running()).show, { chapters: true })
    );
    // Each page's range head, by how many chapters it holds.
    const heads = () =>
      page.evaluate(() => {
        const out = { one: [] as string[], many: [] as string[] };
        for (
          const p of document.querySelectorAll<HTMLElement>(
            "#preview > :not(.preview-stage) .pagedjs_page",
          )
        ) {
          const v = p.style.getPropertyValue("--chapter-head-even-0");
          if (v && v !== '""') out[v.includes("–") ? "many" : "one"].push(v);
        }
        return out;
      });
    await page.getByLabel("Left page range label").selectOption("__custom");
    await eventually(async () =>
      assertEquals((await heads()).one[0]?.startsWith('"Chapter "'), true)
    );
    const texts = page.getByRole("textbox", { name: "Text", exact: true });
    const boxes = await texts.count();
    await page.getByRole("button", { name: "Text", exact: true }).click();
    assertEquals(await texts.count(), boxes + 1);
    await page.getByRole("button", { name: "Remove text" }).last().click();
    assertEquals(await texts.count(), boxes);
    let prev = await heads();
    await page.getByRole("button", { name: "First", exact: true }).click();
    await eventually(async () => {
      const now = await heads();
      assertEquals(now.one.length, prev.one.length);
      // Every head, not any: a half-updated snapshot can't be compared below.
      assertEquals(now.one.filter((v, i) => v === prev.one[i]), []);
      assertNotEquals(now.many.length, 0);
    });
    prev = await heads();
    await page.getByRole("switch", {
      name: "Different wording when a page holds several chapters",
    }).click();
    await page.getByRole("group", {
      name: "Running head wording for several chapters",
      exact: true,
    }).getByRole("textbox", { name: "Text" }).first().fill("Many ");
    await eventually(async () => {
      const now = await heads();
      assertEquals(now.one, prev.one);
      assertNotEquals(now.many.length, 0);
      assertEquals(now.many.every((v) => v.startsWith('"Many "')), true);
    });
    assertEquals(
      (await running()).even[0]["range-label-many"],
      "Many {range} {first}",
    );

    // Custom text starts as the content it replaces, and fills every page.
    const right = page.getByLabel("Right page running head");
    const was = (await running()).odd[0].content;
    await right.selectOption("custom");
    await eventually(async () =>
      assertEquals(
        (await running()).odd[0].label,
        was === "book-title" ? "{book}" : "{chapter}",
      )
    );
    await page.getByRole("button", { name: "Chapter number", exact: true })
      .click();
    await eventually(async () =>
      assertEquals(
        await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(
            "#preview > :not(.preview-stage) .pagedjs_page",
          )].some((p) =>
            /" " "\w+"$/.test(
              p.style.getPropertyValue("--chapter-head-odd-0"),
            )
          )
        ),
        true,
      )
    );

    await (await showPage(page, 1)).locator(".year").click();
    await eventually(async () =>
      assertEquals(
        await page.locator('#config-overlay .chip[aria-current="true"]')
          .textContent(),
        "Title page year",
      )
    );
    assertEquals(await openRows(), ["Year"]);
    // The page marks the style whose row is open.
    const marked = (entry: string) =>
      page.locator(`#preview .${entry}[data-style-selected]`).count();
    assertEquals([await marked("year"), await marked("imprint")], [1, 0]);
    await fold("imprint").click();
    assertEquals([await marked("year"), await marked("imprint")], [0, 1]);
    await fold("year").click();
    // Closed by hand, it is no longer the style here, and stays closed through
    // a trip to Publish.
    await fold("year").click();
    assertEquals(
      await page.locator("#config-overlay .chip[aria-current]").count(),
      0,
    );
    await page.locator('#modes [data-mode="publish"]').click();
    await page.locator('#modes [data-mode="style"]').click();
    await fold("year").waitFor();
    assertEquals(await openRows(), []);

    // Separate by brings back an indent and a space its steppers can't show.
    await page.locator("#style-nav .ni", { hasText: "Body text" }).click();
    await open("paragraph");
    const paragraph = () => saved().then((m) => m.elements.paragraph);
    for (
      const [by, kept] of [
        ["Space", { "text-indent": "0", "margin-top": "calc(1pt + 1pt)" }],
        ["Indent", { "text-indent": "calc(1em + 2pt)" }],
        ["Both", {
          "text-indent": "calc(1em + 2pt)",
          "margin-top": "calc(1pt + 1pt)",
        }],
      ] as const
    ) {
      await page.getByRole("radiogroup", { name: "Separate paragraphs by" })
        .getByRole("radio", { name: by }).click();
      await eventually(async () => assertEquals(await paragraph(), kept));
    }
  },
});
