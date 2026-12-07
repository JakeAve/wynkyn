// web/src/perf.ts — where a slow book's time goes. Every `wynkyn:` measure
// (this module's, and buildBook's in server/pipeline.ts) shows in DevTools'
// Performance panel under Timings, and in the console at its Verbose level.

/** Measures `start` → now as `wynkyn:<name>`; returns the milliseconds. A
 * hot path passes `min` so only its slow calls are kept. */
export function measure(
  name: string,
  start: number,
  detail?: string,
  min = 0,
): number {
  const end = performance.now();
  if (end - start >= min) {
    performance.measure(`wynkyn:${name}`, { start, end, detail });
  }
  return end - start;
}

/** Logs every measure, and every main-thread task of 100 ms or more, which
 * the measures may not cover (typing that stutters). */
export function installPerfLog(): void {
  const ms = (d: number) => `${Math.round(d)} ms`;
  const types = PerformanceObserver.supportedEntryTypes;
  const observer = new PerformanceObserver((list) => {
    // In the order they ended: a render's summary after its parts.
    const end = (e: PerformanceEntry) => e.startTime + e.duration;
    for (const e of list.getEntries().sort((a, b) => end(a) - end(b))) {
      if (e.entryType === "longtask") {
        if (e.duration >= 100) console.debug(`⏱ long task ${ms(e.duration)}`);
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
