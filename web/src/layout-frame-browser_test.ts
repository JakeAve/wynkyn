// web/src/layout-frame-browser_test.ts — the layout frame (web/frame.html) as
// the dev server serves it lays a corpus book out to its golden page map, and
// stops a tail where it converges.
import { assertEquals } from "@std/assert";
import { appTest, book } from "../../testing/app.ts";
import { newPage } from "../../testing/chrome.ts";
import { buildBook } from "../../server/pipeline.ts";
import type { LayRequest, LayResult } from "./layout-protocol.ts";
import type { PageEnd, PageFacts } from "../../renderer/page-map-types.ts";

const ROOT = new URL("../../testdata/", import.meta.url).pathname;

appTest({
  name:
    "layout frame: great-gatsby matches its golden digest, a tail converges",
  async fn() {
    const built = await buildBook(ROOT, "great-gatsby");
    const golden = JSON.parse(
      await Deno.readTextFile(`${ROOT}great-gatsby/page-map.json`),
    );
    const page = await newPage();
    // The frame page itself, not the app: the test talks to it over a port as
    // the app does, and reads BookPageMap off the same window.
    await page.goto(new URL("/web/frame.html", (await book()).url()).href);
    const { digest, tail } = await page.evaluate(
      async ({ segments, base }) => {
        // deno-lint-ignore no-explicit-any
        const { BookPageMap } = globalThis as any;
        const { port1, port2 } = new MessageChannel();
        postMessage(null, location.origin, [port2]);
        let id = 0;
        const lay = (r: Omit<LayRequest, "id">) =>
          new Promise<LayResult>((resolve, reject) => {
            const want = ++id;
            port1.onmessage = ({ data: m }) => {
              if (m.type === "laid" && m.result.id === want) resolve(m.result);
              if (m.type === "error") reject(new Error(m.message));
            };
            port1.postMessage({ type: "lay", request: { ...r, id: want } });
          });
        const request = (html: string, seed: Record<string, string>) => ({
          ...base,
          html,
          seed,
        });
        const laid = new Map<string, LayResult>();
        const r = await BookPageMap.settleSegments(
          segments,
          async (
            s: (typeof segments)[number],
            seed: Record<string, string>,
          ) => {
            const result = await lay(request(s.html, seed));
            laid.set(s.id, result);
            return {
              segment: s,
              pages: [],
              facts: result.pages.map((p) => p.facts),
              problems: result.problems,
              sheet: null,
            };
          },
          // deno-lint-ignore no-explicit-any
          (all: any[]) =>
            BookPageMap.planAssembly(
              all.map((l) => ({
                opens: l.segment.opens,
                facts: l.facts,
                problems: l.problems,
                ids: l.segment.ids,
                reads: l.segment.reads,
              })),
              base.numbering,
            ),
          {},
        );

        // pagination_test.ts's tail case: chapter three from the first page
        // after page 1 that a block starts on, told to stop two pages later.
        const three = segments.find((s) => s.id === "three")!;
        const whole = laid.get("three")!.pages;
        const tpl = document.createElement("template");
        const top = (html: string) => {
          tpl.innerHTML = html;
          return tpl.content.querySelector(
            ".pagedjs_area section > [data-line]:not(section)",
          );
        };
        let restart = 1;
        while (top(whole[restart]!.html)?.hasAttribute("data-split-from")) {
          restart++;
        }
        const ends = whole.slice(restart).map((p) => p.end);
        const laidTail = await lay({
          ...request(
            BookPageMap.tailOf(
              three.html,
              Number(top(whole[restart]!.html)!.getAttribute("data-line")),
            ),
            r.seed,
          ),
          tail: { ends, settled: ends[2]!.line, by: 0 },
        });
        const shape = (p: { facts: PageFacts; end: PageEnd | null }) => ({
          facts: p.facts,
          end: p.end,
        });
        return {
          digest: BookPageMap.digest(r.map),
          tail: {
            converged: laidTail.converged,
            pages: laidTail.pages.slice(0, 3).map(shape),
            whole: whole.slice(restart, restart + 3).map(shape),
          },
        };
      },
      {
        segments: built.segments,
        base: {
          generation: "test",
          css: `${built.baseCss}\n${built.domCss}\n${built.pagedCss}`,
          fontLinks: built.fontLinks,
          bookTitle: built.bookTitle,
          numbering: built.pageNumbering,
        },
      },
    );
    assertEquals(digest, golden);
    assertEquals(tail.converged, 2, "the tail stops two pages on");
    assertEquals(tail.pages, tail.whole);
  },
});
