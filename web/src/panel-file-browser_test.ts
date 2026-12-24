// web/src/panel-file-browser_test.ts — the Style file view: an edit reaches
// the pages and the disk, broken text reaches neither and is never lost.
import { assert, assertEquals } from "@std/assert";
import { appTest, book, openApp } from "../../testing/app.ts";
import { eventually, laidOut } from "../../testing/wait.ts";

appTest({
  name: "style file: an edit saves and undoes; broken text is held, not saved",
  async fn() {
    const b = await book();
    const page = await openApp(b, "&mode=style&view=file");
    const disk = async () => JSON.parse((await b.read("metadata.json"))!);
    const ed = page.locator("#config-overlay .file-ed .cm-content");
    const nav = (name: string) =>
      page.locator("#style-nav .ni", { hasText: name });
    const why = page.locator(".file-view > .warn", { hasText: "Not saved" });
    // The find bar's Replace: a typed edit wherever the text is scrolled.
    const replace = async (from: string, to: string) => {
      await ed.click();
      await page.keyboard.press("ControlOrMeta+f");
      await page.getByLabel("Find", { exact: true }).fill(from);
      await page.getByLabel("Replace", { exact: true }).fill(to);
      await page.getByRole("button", { name: "Replace all" }).click();
      await page.keyboard.press("Escape");
    };
    const size = async () => (await disk()).elements.body["font-size"];

    let n = await laidOut(page);
    assertEquals(await size(), "11pt");
    await replace('"font-size": "11pt"', '"font-size": "14pt"');
    await eventually(async () => assertEquals(await size(), "14pt"));
    n = await laidOut(page, n);
    await eventually(async () =>
      assertEquals(
        await page.locator("#preview > :not(.preview-stage) .chapter p").first()
          .evaluate((p) =>
            Math.round(parseFloat(getComputedStyle(p).fontSize) * 72 / 96)
          ),
        14,
      )
    );

    await page.locator("#undo").click();
    await eventually(async () => assertEquals(await size(), "11pt"));
    await eventually(async () =>
      assert((await ed.textContent())!.includes('"font-size": "11pt"'))
    );

    // Broken: held through another view, whose own edit still saves.
    await replace('"font-size": "11pt"', '"font-size": 12pt');
    await why.waitFor();
    await nav("Body text").click();
    await nav("Style file").locator(".k", { hasText: "Not saved" }).waitFor();
    await b.write(
      "metadata.json",
      JSON.stringify({ ...await disk(), language: "es" }),
    );
    await nav("Style file").click();
    await page.locator(".file-view > .warn", { hasText: "changed elsewhere" })
      .waitFor();
    assert((await ed.textContent())!.includes('"font-size": 12pt'));
    assertEquals(await size(), "11pt");

    // Fixed: only its own section saves, over what changed meanwhile.
    await replace('"font-size": 12pt', '"font-size": "12pt"');
    await eventually(async () => assertEquals(await size(), "12pt"));
    assertEquals((await disk()).language, "es");
    await ed.click();
    await page.keyboard.press("ControlOrMeta+End"); // far lines aren't drawn
    await eventually(async () =>
      assert((await ed.textContent())!.includes('"language": "es"'))
    );
    assertEquals(await why.isVisible(), false);
  },
});
