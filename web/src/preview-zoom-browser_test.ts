// web/src/preview-zoom-browser_test.ts — zoom in the real app: 200% is twice
// the page's true size whatever the pane's width, a spread still sits side by
// side past it, the zoom survives a reload, and Fit spread follows the pane.
import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import type { Page } from "playwright";
import { appTest, book, openApp } from "../../testing/app.ts";
import { eventually, laidOut } from "../../testing/wait.ts";

const LIVE = "#preview > :not(.preview-stage) .pagedjs_page";
const rect = (page: Page, i: number) =>
  page.locator(LIVE).nth(i).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { width: r.width, top: r.top };
  });

appTest({
  name: "preview zoom: 200% doubles the pages, keeps spreads, persists",
  async fn() {
    const page = await openApp(await book());
    const zoom = page.locator('#zoom [data-zoom="menu"]');
    assertEquals(await zoom.innerText(), "Fit");
    const fitted = await rect(page, 1);
    const natural = await page.locator(LIVE).nth(1).evaluate((el) =>
      parseFloat(getComputedStyle(el).width)
    );

    while (await zoom.innerText() !== "200%") {
      await page.getByRole("button", { name: "Zoom in" }).click();
    }
    const at200 = await rect(page, 1);
    assertAlmostEquals(at200.width, 2 * natural, 1);
    // Pages 2 and 3 are a spread: still one row, though wider than the pane.
    assertEquals((await rect(page, 2)).top, at200.top);
    assert(
      await page.locator("#preview").evaluate((el) =>
        el.scrollWidth > el.clientWidth
      ),
      "scrolls sideways",
    );

    await page.reload();
    await laidOut(page);
    assertEquals(await zoom.innerText(), "200%");
    assertEquals(
      await page.evaluate(() => localStorage.getItem("preview-scale")),
      "2",
    );
    assertAlmostEquals((await rect(page, 1)).width, at200.width, 1);

    const size = page.viewportSize()!;
    const fit = () =>
      page.locator("#preview").evaluate((el) =>
        el.style.getPropertyValue("--preview-fit")
      );
    const wide = await fit();
    await page.setViewportSize({ ...size, width: size.width - 200 });
    await eventually(async () => assert(await fit() !== wide, "pane refitted"));
    assertAlmostEquals((await rect(page, 1)).width, at200.width, 1);
    await page.setViewportSize(size);

    await zoom.click();
    await page.getByRole("menuitemradio", { name: /Fit spread/ }).click();
    assertEquals(await zoom.innerText(), "Fit");
    await eventually(async () =>
      assertAlmostEquals((await rect(page, 1)).width, fitted.width, 1)
    );
  },
});
