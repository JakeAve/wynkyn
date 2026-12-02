// web/src/panels-facets-browser_test.ts — a setting added from a section's
// Add list moves the page, its × removes it, and one Undo brings it back.
import { assertEquals, assertNotEquals } from "@std/assert";
import { appTest, book, openApp } from "../../testing/app.ts";
import { eventually, laidOut } from "../../testing/wait.ts";

const TITLE = "#preview > :not(.preview-stage) .chapter .title";

appTest({
  name: "facets: Add a setting → Indent moves the title; × and Undo",
  async fn() {
    const b = await book();
    const page = await openApp(b, "&mode=style&view=chapter");
    const sec = page.locator('#config-overlay .sec[data-focus="title"]');
    const indent = () =>
      b.read("metadata.json").then((m) =>
        JSON.parse(m!).elements?.chapter?.title?.["margin-left"]
      );
    const margin = () =>
      page.locator(TITLE).first().evaluate((t) =>
        getComputedStyle(t).marginLeft
      );
    const before = await margin();

    await sec.locator(".addrow > .add").click();
    await sec.getByRole("option", { name: "Indent", exact: true }).click();
    const row = sec.locator(".row", { hasText: "Indent left" });
    await row.waitFor();
    assertEquals(
      await row.evaluate((r) => r.classList.contains("set")),
      false,
      "an added setting writes nothing",
    );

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
    await laidOut(page, n);
    await eventually(async () => assertNotEquals(await margin(), before));
  },
});
