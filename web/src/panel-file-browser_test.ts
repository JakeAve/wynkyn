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

    // The find bar's Mod+Z is its own, not a style step.
    await ed.click();
    await page.keyboard.press("ControlOrMeta+f");
    await page.keyboard.type("abc");
    await page.keyboard.press("ControlOrMeta+z");
    assertEquals(await size(), "14pt");
    await page.keyboard.press("Escape");

    await page.locator("#undo").click();
    await eventually(async () => assertEquals(await size(), "11pt"));
    await eventually(async () =>
      assert((await ed.textContent())!.includes('"font-size": "11pt"'))
    );

    // From another view, a step made here comes back here; then in place.
    await nav("Body text").click();
    await page.locator("#redo").click();
    await page.locator("#config-overlay h2", { hasText: "Style file" })
      .waitFor();
    await eventually(async () => assertEquals(await size(), "14pt"));
    await page.locator("#undo").click();
    await eventually(async () => assertEquals(await size(), "11pt"));

    // Broken: held through another view, whose own edit still saves.
    await replace('"font-size": "11pt"', '"font-size": 12pt');
    // At once, before the pause ends: the nav must not redraw under the click.
    await nav("Body text").click({ delay: 80 });
    await page.locator("#config-overlay h2", { hasText: "Body text" })
      .waitFor();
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

    // Renaming the edition asks first: held text can't follow it.
    await b.write("editions/small.json", (await b.read("metadata.json"))!);
    await page.goto(b.url("&edition=small&mode=style&view=file"));
    await replace('"font-size": "12pt"', '"font-size": 9pt');
    await why.waitFor();
    const asked: string[] = [];
    page.on("dialog", (d) => {
      asked.push(d.message());
      void d.dismiss();
    });
    await page.locator("#edition-switcher").click();
    await page.getByRole("button", { name: "Rename" }).last().click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("tiny");
    await page.keyboard.press("Enter");
    await eventually(() => assertEquals(asked.length, 1));
    assert(await b.read("editions/small.json"));
  },
});
