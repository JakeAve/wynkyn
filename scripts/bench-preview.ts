// Times the preview on a real book in Chrome, through the test harness's
// in-memory server: cold build, cached reload, a one-word edit and a body
// font-size restyle. Local only (books/ is gitignored), so no test runs it.
//   deno task bench <book> [--edition e]
import { parseArgs } from "@std/cli/parse-args";
import type { Page } from "playwright";
import { book } from "../testing/app.ts";
import { newPage } from "../testing/chrome.ts";
import { laidOut, until } from "../testing/wait.ts";

const args = parseArgs(Deno.args, { string: ["edition"] });
const slug = String(args._[0] ?? "");
if (!slug) {
  console.error("usage: deno task bench <book> [--edition e]");
  Deno.exit(2);
}
const src = new URL(`../books/${slug}/`, import.meta.url);
const LIMIT = 20 * 60_000;
const LIVE = "#preview > :not(.preview-stage) .pagedjs_page";

const b = await book();
async function* files(dir: URL, rel = ""): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    if (e.isDirectory) {
      yield* files(new URL(`${e.name}/`, dir), `${rel}${e.name}/`);
    } else if (!rel.startsWith("export/")) yield rel + e.name;
  }
}
for await (const name of files(src)) {
  await b.write(name, await Deno.readFile(new URL(name, src)));
}
// The edition's file carries its styles; the default edition's are the book's.
const styled = args.edition ? `editions/${args.edition}.json` : "metadata.json";
const styles = await Deno.readTextFile(new URL(styled, src));
const query = args.edition ? `&edition=${args.edition}` : "";

const page: Page = await newPage({ viewport: { width: 1440, height: 900 } });
const logged: string[] = [];
page.on("console", (m) => {
  if (m.text().startsWith("⏱")) logged.push(m.text());
});
await page.addInitScript(() => {
  localStorage.setItem("wynkynPerf", "1");
  const long: number[] = [];
  Object.assign(globalThis, { __long: long });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) long.push(e.duration);
  }).observe({ type: "longtask" });
});

interface Row {
  case: string;
  seconds: number;
  pages: number;
  laid: number;
  msPerPage: number | null;
  afterLayout: number | null;
  longestTask: number;
}
const rows: Row[] = [];

const layouts = (p: Page) =>
  p.evaluate(() =>
    Number(document.getElementById("preview")?.dataset.layouts ?? 0)
  );

async function time(name: string, act: () => Promise<void>, fresh = false) {
  logged.length = 0;
  const before = fresh ? 0 : await layouts(page);
  const longFrom = fresh ? 0 : await page.evaluate(() =>
    // deno-lint-ignore no-explicit-any
    (globalThis as any).__long.length as number
  );
  const t0 = performance.now();
  await act();
  await laidOut(page, before, LIMIT);
  const seconds = (performance.now() - t0) / 1000;
  let layMs = 0, laid = 0;
  for (const line of logged) {
    const m = line.match(/^⏱ preview: lay out \S+ (\d+) ms — (\d+) pages/);
    if (m) layMs += Number(m[1]), laid += Number(m[2]);
  }
  // The case's own render is the first one logged; a later one is a no-op
  // push (a reload's "unchanged"), whose time depends on perf.ts's threshold.
  const after = logged.find((l) => l.startsWith("⏱ preview: after layout "))
    ?.match(/ (\d+) ms/);
  const { pages, longest } = await page.evaluate(
    ({ live, from }) => ({
      pages: document.querySelectorAll(live).length,
      // deno-lint-ignore no-explicit-any
      longest: Math.max(0, ...(globalThis as any).__long.slice(from)),
    }),
    { live: LIVE, from: longFrom },
  );
  rows.push({
    case: name,
    seconds: +seconds.toFixed(1),
    pages,
    laid,
    msPerPage: laid ? +(layMs / laid).toFixed(1) : null,
    afterLayout: after ? Number(after[1]) : null,
    longestTask: Math.round(longest),
  });
  console.error(`${name}: ${seconds.toFixed(1)} s`);
}

await time("cold build", () => page.goto(b.url(query)).then(() => {}), true);
// The cache is saved after the pages land, unawaited: reload once it is in.
await until(
  () => logged.some((l) => l.includes("preview: save to cache")),
  "the cache save",
  LIMIT,
);
// A restore counts as a layout, and so does the push that follows it.
await time("cached reload", async () => {
  await page.reload();
  await until(
    () => logged.some((l) => l.startsWith("⏱ preview ")),
    "the push after the restore",
    LIMIT,
  );
}, true);
await time("one-word edit", async () => {
  const pages = page.locator(LIVE);
  const mid = pages.nth(Math.floor(await pages.count() / 2));
  await mid.scrollIntoViewIfNeeded();
  await mid.locator(".pagedjs_area p:not([data-split-from])").nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" word");
});
await time("body font-size restyle", async () => {
  const m = JSON.parse(styles);
  const size = parseFloat(m.elements.body["font-size"]);
  m.elements.body["font-size"] = `${size + 0.5}pt`;
  await b.write(styled, JSON.stringify(m, null, 2));
});

console.table(rows);
await page.context().close();
Deno.exit(0);
