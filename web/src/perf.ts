// web/src/perf.ts — where a slow book's time goes. With the flag on
// (`wynkyn.perf(true)`), every `wynkyn:` measure (this module's, and
// buildBook's in server/pipeline.ts) shows in DevTools' Performance panel
// under Timings, and in the console at its Verbose level. Off, none is taken:
// only the log clears them, so they would pile up.

import { type BuildResult, buildText } from "../../server/pipeline.ts";
import { UNCONFIRMED_MS } from "./drift.ts";

const FLAG = "wynkynPerf"; // server/pipeline.ts reads it too
// Storage blocked for the site throws on read: then it is off.
let on = false;
try {
  on = !!localStorage.getItem(FLAG);
} catch { /* off */ }

/** Measures `start` → now as `wynkyn:<name>`; returns the milliseconds. A
 * hot path passes `min` so only its slow calls are kept. */
export function measure(
  name: string,
  start: number,
  detail?: string,
  min = 0,
): number {
  const end = performance.now();
  if (on && end - start >= min) {
    performance.measure(`wynkyn:${name}`, { start, end, detail });
  }
  return end - start;
}

// Registered by preview.ts: perf.ts sits below it and can't import it.
let hooks: { model(): unknown; view(): unknown } = {
  model: () => null,
  view: () => null,
};
/** Lets tests read the preview's book model as `wynkyn.model()` and its
 * view as `wynkyn.view()` (testing/app.ts `pageCount`, `showPage`). */
export function exposeModel(h: typeof hooks): void {
  hooks = h;
}

let buffer: {
  text(): string;
  push(): BuildResult | null;
  targets(): unknown;
} = {
  text: () => "",
  push: () => null,
  targets: () => null,
};
/** Lets the bench time `wynkyn.bufferBuild()`: the editor's text built with
 * the last push's inputs, as preview-from-the-buffer would. Tests read
 * `wynkyn.targets()`: the last answered save's two preview targets. */
export function exposeBuffer(h: typeof buffer): void {
  buffer = h;
}

/** Read live by the app: `wynkyn.knobs.unconfirmedMs` is drift's 3 s line. */
export const knobs = { unconfirmedMs: UNCONFIRMED_MS };

// The split comes from buildText's own measures, so only with the flag on.
// `clone` is what a Worker would post back, cloned here: both halves of the
// copy, an upper bound on the main thread's share.
function bufferBuild() {
  const push = buffer.push();
  if (!push) return null;
  const t0 = performance.now();
  const text = buffer.text();
  const textMs = performance.now() - t0;
  const t1 = performance.now();
  const u = buildText(text, { ...push, manuscriptVersion: "buffer" });
  const buildMs = measure("buffer build", t1);
  const split: Record<string, number> = {};
  for (const e of performance.getEntriesByType("measure")) {
    if (e.startTime >= t1 && e.name.startsWith("wynkyn:build: ")) {
      split[e.name.slice(14)] = e.duration;
    }
  }
  const t2 = performance.now();
  structuredClone(text);
  const textCloneMs = performance.now() - t2;
  const t3 = performance.now();
  structuredClone({
    html: u.html, // renderPreview's whole-flow fallback lays it
    segments: u.segments,
    bookTitle: u.bookTitle,
    diagnostics: u.diagnostics,
  });
  const cloneMs = performance.now() - t3;
  return { textMs, buildMs, split, textCloneMs, cloneMs };
}

/** Puts `wynkyn.perf(on)` on the console; on, logs every measure and every
 * main-thread task of 500 ms or more, which the measures may not cover
 * (typing that stutters), from the next load. */
export function installPerfLog(): void {
  (globalThis as { wynkyn?: object }).wynkyn = {
    model: () => hooks.model(),
    view: () => hooks.view(),
    bufferBuild,
    targets: () => buffer.targets(),
    knobs,
    perf(on: boolean) {
      if (on) localStorage.setItem(FLAG, "1");
      else localStorage.removeItem(FLAG);
      return `perf log ${on ? "on" : "off"} from the next load`;
    },
  };
  if (!on) return;
  const ms = (d: number) => `${Math.round(d)} ms`;
  const types = PerformanceObserver.supportedEntryTypes;
  const observer = new PerformanceObserver((list) => {
    // In the order they ended: a render's summary after its parts.
    const end = (e: PerformanceEntry) => e.startTime + e.duration;
    for (const e of list.getEntries().sort((a, b) => end(a) - end(b))) {
      if (e.entryType === "longtask") {
        if (e.duration >= 500) console.debug(`⏱ long task ${ms(e.duration)}`);
        continue;
      }
      if (!e.name.startsWith("wynkyn:")) continue;
      const { detail } = e as PerformanceMeasure;
      console.debug(
        `⏱ ${e.name.slice(7)} ${ms(e.duration)}${detail ? ` — ${detail}` : ""}`,
      );
      // The timeline keeps every entry for good; the panel has its own copy.
      performance.clearMeasures(e.name);
    }
  });
  observer.observe({ type: "measure", buffered: true });
  if (types.includes("longtask")) observer.observe({ type: "longtask" });
}
