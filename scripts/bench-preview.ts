// Times the preview on a real book in Chrome, through the test harness's
// in-memory server: cold build, cached reload, a one-word edit, a body
// font-size restyle and a cold open mid-book. Local only (books/ is
// gitignored), so no test runs it. "view ms" is, for the edit and restyle,
// the build arriving to the centred page's segment landed (not stale, laid
// under its new generation); for the cold open, navigation to the target
// chapter's page filled on screen. "—" where the app has no hook for it.
//   deno task bench <book> [--edition e]
import { parseArgs } from "@std/cli/parse-args";
import type { Page } from "playwright";
import { book, pageCount, showPage } from "../testing/app.ts";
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
const DEEP_LINE = 15000;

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
  const spans: [number, number][] = []; // start, end
  Object.assign(globalThis, { __long: long, __spans: spans });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      long.push(e.duration);
      spans.push([e.startTime, e.startTime + e.duration]);
    }
  }).observe({ type: "longtask" });
  // deno-lint-ignore no-explicit-any
  const g = globalThis as any;
  g.__view = null;
  let arrived: number | null = null;
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      if (e.name === "wynkyn:preview: build arrives") {
        arrived = e.startTime;
        g.__view = null;
      }
    }
  }).observe({ type: "measure" });
  const deep = Number(location.hash.match(/^#line=(\d+)$/)?.[1] ?? NaN);
  const landed = () => {
    const v = g.wynkyn.view(), m = g.wynkyn.model();
    const el = v.pageEl(v.centerPage());
    const seg = el && m.segment(el.dataset.segment);
    return !!seg && !seg.pending && el.dataset.gen === seg.generation &&
      !("stale" in el.dataset) &&
      !("stale" in (document.getElementById("preview")?.dataset ?? {}));
  };
  // The target chapter: the last segment starting at or before the line.
  const shown = () => {
    const v = g.wynkyn.view(), m = g.wynkyn.model();
    const id = m.segments().findLast((s: { line: number }) => s.line <= deep)
      ?.id;
    const box = document.getElementById("preview")!.getBoundingClientRect();
    return !!id && v.mounted().some(({ el }: { el: HTMLElement }) => {
      const r = el.getBoundingClientRect();
      return el.dataset.segment === id && "filled" in el.dataset &&
        r.bottom > box.top && r.top < box.bottom;
    });
  };
  const tick = () => {
    try {
      if (g.__view === null) {
        if (!Number.isNaN(deep)) {
          if (shown()) g.__view = performance.now();
        } else if (arrived !== null && landed()) {
          g.__view = performance.now() - arrived;
        }
      }
    } catch { /* not booted, or an app without the hooks: "—" */ }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

interface Row {
  case: string;
  seconds: number;
  pages: number;
  laid: number;
  msPerPage: number | null;
  viewMs: number | string;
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
  // deno-lint-ignore no-explicit-any
  if (!fresh) await page.evaluate(() => (globalThis as any).__view = null);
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
  const { pages, longest, view } = await page.evaluate(
    ({ live, from }) => ({
      // deno-lint-ignore no-explicit-any
      view: (globalThis as any).__view as number | null,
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
    viewMs: view === null ? "—" : Math.round(view),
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
  const mid = await showPage(page, Math.floor(await pageCount(page) / 2) + 1);
  await mid.locator(".pagedjs_area p:not([data-split-from])").nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" word");
});

// Keystroke: one insertText (one input event) to the new word on a page in
// view, not stale, timed in the page; works whether the save's build or a
// buffer build puts it there. Then the save's layout, so the next case
// starts settled.
const keystroke = await (async () => {
  const before = await layouts(page);
  const mid = await showPage(page, Math.floor(await pageCount(page) / 2) + 2);
  await mid.locator(".pagedjs_area p:not([data-split-from])").nth(1).click();
  await page.keyboard.press("End");
  const word = "zqxkeystroke";
  await page.evaluate((word) => {
    // deno-lint-ignore no-explicit-any
    const g = globalThis as any;
    g.__key = null;
    // A fine save must never tab a page (drift's 3 s line, spec rule 1).
    g.__unsaved = 0;
    new MutationObserver((ms) => {
      for (const m of ms) {
        if ((m.target as HTMLElement).hasAttribute("data-unsaved")) {
          g.__unsaved++;
        }
      }
    }).observe(document.getElementById("preview")!, {
      subtree: true,
      attributeFilter: ["data-unsaved"],
    });
    document.addEventListener("beforeinput", () => {
      const t0 = performance.now();
      const box = document.getElementById("preview")!;
      const look = () => {
        const v = g.wynkyn.view();
        const r0 = box.getBoundingClientRect();
        const hit = !("stale" in box.dataset) &&
          v.mounted().some(({ el }: { el: HTMLElement }) => {
            const r = el.getBoundingClientRect();
            return r.bottom > r0.top && r.top < r0.bottom &&
              !("stale" in el.dataset) && el.textContent!.includes(word);
          });
        if (hit) g.__key = [t0, performance.now()];
        else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, { once: true, capture: true });
  }, word);
  await page.keyboard.insertText(` ${word}`);
  await until(
    () =>
      // deno-lint-ignore no-explicit-any
      page.evaluate(() => (globalThis as any).__key !== null),
    "the typed word on a page in view",
    LIMIT,
  );
  // Long-task entries are delivered after the task; let one more run.
  await page.evaluate(() => new Promise((r) => setTimeout(r)));
  const out = await page.evaluate(() => {
    // deno-lint-ignore no-explicit-any
    const g = globalThis as any;
    const [t0, t1] = g.__key as [number, number];
    const overlap = (g.__spans as [number, number][])
      .filter(([s, e]) => e > t0 && s < t1).map(([s, e]) => e - s);
    return { ms: t1 - t0, longest: Math.max(0, ...overlap) };
  });
  await laidOut(page, before, LIMIT);
  const unsaved = await page.evaluate(() =>
    // deno-lint-ignore no-explicit-any
    (globalThis as any).__unsaved as number
  );
  return { ...out, unsaved };
})();
console.error(`keystroke: ${Math.round(keystroke.ms)} ms`);

// The store-less build on the editor's text with the last push's inputs, in
// the page: what preview-from-the-buffer would run per pause in typing.
const BUILDS = 10;
type Buffer = {
  textMs: number;
  buildMs: number;
  split: Record<string, number>;
  textCloneMs: number;
  cloneMs: number;
};
const builds: Buffer[] = [];
for (let i = 0; i < BUILDS; i++) {
  const r = await page.evaluate(() =>
    // deno-lint-ignore no-explicit-any
    (globalThis as any).wynkyn.bufferBuild?.() as Buffer | null ?? null
  );
  if (!r) break;
  builds.push(r);
}

await time("body font-size restyle", async () => {
  const m = JSON.parse(styles);
  const size = parseFloat(m.elements.body["font-size"]);
  m.elements.body["font-size"] = `${size + 0.5}pt`;
  await b.write(styled, JSON.stringify(m, null, 2));
});

// Colors: "viewMs" is the metadata write to the new color computed on the
// centred page. The settle waits for idle, not a new layout: a color the
// preview applies without relaying never bumps the layout count.
const idle = (p: Page) =>
  p.evaluate(() => {
    const el = document.getElementById("preview");
    return !!el && !("rendering" in el.dataset) && !("stale" in el.dataset);
  });
// deno-lint-ignore no-explicit-any
type Meta = any;
async function colorCase(
  name: string,
  edit: (m: Meta) => void,
  probe: string,
  hex: string,
) {
  logged.length = 0;
  const longFrom = await page.evaluate(() =>
    // deno-lint-ignore no-explicit-any
    (globalThis as any).__long.length as number
  );
  const m = JSON.parse(styles);
  edit(m);
  const t0 = performance.now();
  await b.write(styled, JSON.stringify(m, null, 2));
  const has = () =>
    page.evaluate(({ probe, hex }) => {
      // deno-lint-ignore no-explicit-any
      const v = (globalThis as any).wynkyn.view();
      const pg = v.pageEl(v.centerPage()) as HTMLElement | null;
      const t = document.createElement("i");
      t.style.color = hex;
      document.body.append(t);
      const want = getComputedStyle(t).color;
      t.remove();
      return !!pg && [...pg.querySelectorAll<HTMLElement>(probe)].some((e) =>
        getComputedStyle(e).color === want
      );
    }, { probe, hex });
  await until(has, `${name}: the new color on the page in view`, LIMIT);
  const colorMs = performance.now() - t0;
  await until(() => idle(page), `${name}: the preview to settle`, LIMIT);
  const seconds = (performance.now() - t0) / 1000;
  let layMs = 0, laid = 0;
  for (const line of logged) {
    const l = line.match(/^⏱ preview: lay out \S+ (\d+) ms — (\d+) pages/);
    if (l) layMs += Number(l[1]), laid += Number(l[2]);
  }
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
    viewMs: Math.round(colorMs),
    afterLayout: null,
    longestTask: Math.round(longest),
  });
  console.error(`${name}: ${seconds.toFixed(1)} s`);
  // Back to the original styles, and let that settle before the next case.
  // Gone from the page in view proves the restore's build arrived and
  // painted; an idle check alone could pass before it started.
  await b.write(styled, styles);
  await until(
    async () => !(await has()),
    `${name}: the original color back on the page in view`,
    LIMIT,
  );
  await until(() => idle(page), "the restore to settle", LIMIT);
}
// The restyle left its font size on disk: restore, then settle.
await b.write(styled, styles);
await laidOut(page, await layouts(page), LIMIT);

await colorCase(
  "color change",
  (m) => (m.colors ??= {}, m.colors.ink = "#7a1f1f"),
  ".pagedjs_area p",
  "#7a1f1f",
);
await colorCase(
  "color added",
  (m) => {
    m.numbering.pages.css.color = "#1f3f7a";
  },
  ".pagedjs_margin-content",
  "#1f3f7a",
);

// A fresh document with no cache: the hash alone would not reload.
await page.goto("about:blank");
await (await page.context().newCDPSession(page)).send(
  "Storage.clearDataForOrigin",
  { origin: new URL(b.url()).origin, storageTypes: "all" },
);
await time(
  `cold open at line ${DEEP_LINE}`,
  () => page.goto(b.url(query) + `#line=${DEEP_LINE}`).then(() => {}),
  true,
);

console.table(rows);
console.log(
  `keystroke → word on a page in view: ${Math.round(keystroke.ms)} ms, ` +
    `longest task ${Math.round(keystroke.longest)} ms, ` +
    `pages tabbed Not saved ${keystroke.unsaved}`,
);
if (builds.length) {
  const stat = (xs: number[]) => {
    const rest = xs.slice(1).sort((a, b) => a - b);
    const med = rest[Math.floor(rest.length / 2)] ?? NaN;
    return `first ${xs[0]!.toFixed(0)}, median ${med.toFixed(0)}, max ${
      Math.max(...rest).toFixed(0)
    } ms`;
  };
  const of = (f: (b: Buffer) => number) => stat(builds.map(f));
  console.log(
    `buffer build in the page (${builds.length} runs; median and max of runs 2–${builds.length}):`,
  );
  console.log(`  build          ${of((b) => b.buildMs)}`);
  for (const k of Object.keys(builds[0]!.split)) {
    console.log(`    ${k.padEnd(16)} ${of((b) => b.split[k] ?? NaN)}`);
  }
  console.log(`  editor text    ${of((b) => b.textMs)}`);
  console.log(`  clone text     ${of((b) => b.textCloneMs)}`);
  console.log(
    `  clone result   ${
      of((b) => b.cloneMs)
    } (html, segments, title, diagnostics)`,
  );
} else console.log("buffer build: no wynkyn.bufferBuild hook in this app");
await page.context().close();
Deno.exit(0);
