// server/live-sync-browser_test.ts — the live-sync loop (spec §6) in the real
// app: a change on disk under a clean buffer, under a dirty one (the
// changed-on-disk banner), and the editor's own save, whose buffer-built
// preview must match the file's build (drift rule 4).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Page } from "playwright";
import { startServer } from "./dev-server.ts";
import { contentVersion } from "./pipeline.ts";
import { chromeTest, newPage } from "../testing/chrome.ts";
import { eventually, laidOut, until } from "../testing/wait.ts";

const appBuilt = await Deno.stat(new URL("../web/app.js", import.meta.url))
  .then(() => true, () => false);

// Polls a Deno-side condition; the client's save debounce is fixed in app.ts.
// The buffer, read from the rendered lines: CodeMirror's view object hangs
// off internal DOM properties that change between versions, while
// `.cm-line` per document line is stable. The fixture is short enough that
// every line is in the viewport, and it has no {only} spans, so no widget
// text gets mixed in.
const buffer = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("#editor .cm-content .cm-line")]
      .map((l) => l.textContent).join("\n")
  );

// The caret as [line index, column], from the DOM selection, which
// CodeMirror keeps in sync with its own while the editor has focus.
const caret = (page: Page) =>
  page.evaluate(() => {
    const sel = getSelection()!;
    const line = sel.focusNode?.parentElement?.closest(".cm-line");
    if (!line) return null;
    const r = document.createRange();
    r.setStart(line, 0);
    r.setEnd(sel.focusNode!, sel.focusOffset);
    const lines = [...document.querySelectorAll("#editor .cm-line")];
    return [lines.indexOf(line), r.toString().length];
  });

const bannerShown = (page: Page) => page.locator("#disk-banner").isVisible();

const previewText = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(
      "#preview > :not(.preview-stage) .pagedjs_page",
    )]
      .map((p) => p.textContent).join("")
  );
const unsavedPages = (page: Page) =>
  page.locator("#preview [data-unsaved]").count();

type Targets = { version: string; buffer: string; file: string };
// The answered save's two targets, once the push of `version` has come.
async function targetsFor(page: Page, version: string): Promise<Targets> {
  let t: Targets | null = null;
  await until(async () => {
    t = await page.evaluate(() =>
      (globalThis as unknown as { wynkyn: { targets(): Targets | null } })
        .wynkyn.targets()
    );
    return t?.version === version;
  }, `the push of ${version}`);
  return t!;
}

chromeTest({
  name: "live sync: disk changes reach the editor, conflicts get the banner, " +
    "own saves land quietly",
  ignore: !appBuilt,
  async fn(t) {
    const root = await Deno.makeTempDir();
    const file = `${root}/demo-book/manuscript.md`;
    // The way most editors save, and the server's own write: never half a file.
    const writeDisk = async (text: string) => {
      await Deno.writeTextFile(`${file}.tmp`, text);
      await Deno.rename(`${file}.tmp`, file);
    };
    const disk = () => Deno.readTextFile(file);
    const src = new URL("./testdata/demo-book", import.meta.url).pathname;
    const cp = await new Deno.Command("cp", {
      args: ["-R", src, `${root}/demo-book`],
    }).output();
    assert(cp.success, "copy the fixture book");
    const server = await startServer({
      booksRoot: root,
      port: 0,
    });
    try {
      const page = await newPage();
      let updates = 0; // build pushes over the socket
      page.on("websocket", (ws) =>
        ws.on("framereceived", ({ payload }) => {
          if (String(payload).startsWith('{"type":"update"')) updates++;
        }));
      // Source: every line as typed, so the DOM reads back as the buffer
      // (Prose folds markup away).
      await page.addInitScript(() =>
        localStorage.setItem("text-view", '{"view":"source"}')
      );
      await page.goto(`http://localhost:${server.port}/app/?book=demo-book`);
      await page.locator('#status[data-kind="saved"]').waitFor();
      // A slow runner's fine save must not reach the "Not saved" line.
      await page.evaluate(() =>
        (globalThis as unknown as {
          wynkyn: { knobs: { unconfirmedMs: number } };
        })
          .wynkyn.knobs.unconfirmedMs = 600_000
      );
      // The first layout counted: a refused save below holds every later one.
      await laidOut(page);
      const original = await disk();
      assertEquals(await buffer(page), original);
      const edit = page.locator("#editor .cm-content");

      await t.step("a disk change under a clean buffer loads", async () => {
        const next = original.replace("Demo Book", "Demo Book (a)");
        await writeDisk(next);
        await until(
          async () => await buffer(page) === next,
          "the buffer to load it",
        );
        assert(!await bannerShown(page));
      });

      // Typing, then writing the file at once: the disk change lands long
      // before the client's 600ms save debounce, so the editor is dirty when
      // the update arrives (banner), and its save, based on the old version,
      // gets a 409 (banner) either way.
      const conflict = async (typed: string, onDisk: string) => {
        await edit.click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.type(typed);
        const before = await disk();
        await writeDisk(before.replace(/Demo Book.*/, onDisk));
        await page.locator("#disk-banner").waitFor();
      };

      await t.step("a conflict, then Reload: the disk wins", async () => {
        await conflict(" typed", "Demo Book (b)");
        // The push alone shows the banner; only the save's 409 marks pages.
        await until(
          async () => await unsavedPages(page) > 0,
          "the refused save to mark the pages",
        );
        await laidOut(page);
        await eventually(async () =>
          assertStringIncludes(await previewText(page), " typed")
        );
        assertStringIncludes(
          await page.locator("#disk-banner").innerText(),
          "The preview shows your edits",
        );
        // Restyled in Style mode while refused: the new style, the typed text.
        await page.keyboard.press("ControlOrMeta+2");
        await page.locator('html[data-mode="style"]').waitFor();
        const meta = `${root}/demo-book/metadata.json`;
        await Deno.writeTextFile(
          meta,
          (await Deno.readTextFile(meta)).replace('"11pt"', '"12pt"'),
        );
        // Every page: a render lays out a page at a time.
        const restyled = () =>
          page.evaluate(() => {
            const ps = [...document.querySelectorAll(
              "#preview > :not(.preview-stage) .pagedjs_page p",
            )];
            return ps.length > 0 &&
              ps.every((p) => getComputedStyle(p).fontSize === "16px");
          });
        await until(restyled, "the pages in the new style");
        assertStringIncludes(await previewText(page), " typed");
        await page.keyboard.press("ControlOrMeta+1");
        await page.locator('html[data-mode="write"]').waitFor();
        await page.locator("#disk-reload").click();
        const now = await disk();
        assert(now.includes("Demo Book (b)") && !now.includes(" typed"));
        assertEquals(await buffer(page), now);
        assert(!await bannerShown(page));
        await page.locator('#status[data-kind="saved"]').waitFor();
        await eventually(async () => {
          assertEquals(await unsavedPages(page), 0);
          const shown = await previewText(page);
          assertStringIncludes(shown, "Demo Book (b)");
          assert(!shown.includes(" typed"));
        });
      });

      await t.step("a conflict, then Keep mine: the buffer wins", async () => {
        await conflict(" mine", "Demo Book (c)");
        await page.locator("#disk-keep").click();
        await until(
          async () => await disk() === await buffer(page),
          "the save to land",
        );
        const now = await disk();
        assert(now.includes(" mine") && !now.includes("Demo Book (c)"));
        assert(!await bannerShown(page));
        await page.locator('#status[data-kind="saved"]').waitFor();
      });

      await t.step("an own save lands without moving the cursor", async () => {
        await page.evaluate(() => {
          const preview = document.getElementById("preview")!;
          const w = globalThis as unknown as { unsavedSeen: boolean };
          const look = () => {
            if (preview.querySelector("[data-unsaved]")) w.unsavedSeen = true;
          };
          w.unsavedSeen = false;
          look();
          new MutationObserver(look).observe(preview, {
            subtree: true,
            childList: true,
            attributeFilter: ["data-unsaved"],
          });
        });
        // Mid-buffer, so a reload of our own text would show as a jump.
        await page.locator(".cm-line", { hasText: "Demo Book (b)" }).click();
        await page.keyboard.press("End");
        await page.keyboard.type(" own");
        const typed = await buffer(page);
        const at = await caret(page);
        assertEquals(at, [5, "Demo Book (b) own".length]);
        const seen = updates;
        await until(async () => await disk() === typed, "the save to land");
        // The watcher's update for our own write is the echo to ignore.
        await until(() => updates > seen, "its update to arrive");
        await page.locator('#status[data-kind="saved"]').waitFor();
        assertEquals(await buffer(page), typed);
        assertEquals(await caret(page), at);
        assert(!await bannerShown(page));
        const t = await targetsFor(page, await contentVersion(typed));
        assertEquals(t.buffer, t.file);
        assert(
          !await page.evaluate(() =>
            (globalThis as unknown as { unsavedSeen: boolean }).unsavedSeen
          ),
          "a page was marked Not saved",
        );
      });

      await t.step(
        "a save the service rewrites: targets still match",
        async () => {
          // Renamed while this tab is open, so its next save still carries the
          // old token and the service rewrites it.
          const res = await fetch(
            `http://localhost:${server.port}/api/books/demo-book/editions/pocket/rename`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ slug: "pocket-2" }),
            },
          );
          assert(res.ok, await res.text());
          await edit.click();
          await page.keyboard.press("ControlOrMeta+End");
          // insertText: typed, `{` would open completion.
          await page.keyboard.insertText(
            "\n\n{only: default | pocket}\nPocket only\n{/only}",
          );
          await until(
            async () => (await disk()).includes("{only: default | pocket-2}"),
            "the rewritten save to land",
          );
          // Only a buffer build of the rewritten text has a target for it.
          const t = await targetsFor(page, await contentVersion(await disk()));
          assertEquals(t.buffer, t.file);
          assert(!await page.locator("#page-drift").isVisible());
        },
      );
    } finally {
      await server.stop();
      await Deno.remove(root, { recursive: true });
    }
  },
});
