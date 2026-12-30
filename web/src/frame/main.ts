// web/src/frame/main.ts — the layout frame (web/frame.html): server/export-html.ts's
// driver made long-lived. One request at a time, each by a fresh Previewer;
// the pages go back as strings. Protocol: ../layout-protocol.ts.
import "../../../renderer/plates.js";
import "../../../renderer/hyphen-breaks.js";
import "../../../renderer/widows.js";
import "../../../renderer/folios.js";
import type { PageNumberingConfig } from "../../../metadata/css-generator.ts";
import type {
  Laid,
  PageEnd,
  PageEntry,
  PageFacts,
  PageProblem,
  Seed,
} from "../../../renderer/page-map-types.ts";
import type {
  FromFrame,
  LaidPage,
  LayRequest,
  LayResult,
  OrnamentConfig,
  ToFrame,
} from "../layout-protocol.ts";

interface RenderResult {
  map: PageEntry[];
  seed: Seed;
  problems: PageProblem[];
}
interface Previewer {
  polisher: {
    base: HTMLStyleElement;
    styleEl: HTMLStyleElement;
    inserted: HTMLStyleElement[];
    destroy(): void;
  };
  chunker: {
    q: { tick: (cb: () => void) => void };
    pageTemplate: HTMLTemplateElement;
    on(event: "renderedPage", cb: (page: { element: Element }) => void): void;
  };
  preview(
    html: string,
    css: Record<string, string>[],
    el: Element,
  ): Promise<{ pageMapResult: RenderResult & { facts: Laid["facts"] } }>;
}
declare const Paged: {
  Previewer: new (
    options: {
      pageMap: {
        seed: Seed;
        numbering: PageNumberingConfig;
        segment?: boolean;
        ornaments?: OrnamentConfig;
      };
    },
  ) => Previewer;
};
declare const BookPageMap: {
  settle(
    renderOnce: (seed: Seed) => Promise<RenderResult>,
    seed: Seed,
  ): Promise<RenderResult & { passes: number }>;
  loadOrnaments(config: OrnamentConfig): Promise<void>;
  pageFacts(page: Element): PageFacts;
  pageEnd(page: Element): PageEnd | null;
};

// Rules Paged.js's Counters, target-counter() and target-text() handlers
// write for one run's elements (data-ref and the like, fresh each parse):
// pages laid by another run, or alone, don't match them.
const PER_RUN = /\[data-(?:ref|page-number|target-text|target-counter-[\w-]+)=/;

const CANCELLED = Symbol("cancelled");

type Run = { cancelled: boolean; previewer: Previewer | null; stage: Element };

let port: MessagePort | null = null;
let current: Run | null = null;
let generation: string | null = null;
let sentSheets = "";
let fontLinks: string | null = null;
const linkSettled = new WeakMap<Element, Promise<unknown>>();

const send = (m: FromFrame) => port?.postMessage(m);

// A hidden tab gets no animation frames, Paged.js's default tick; a port
// keeps ticking.
const tickPort = new MessageChannel();
function renderTick(cb: () => void): void {
  tickPort.port1.onmessage = cb;
  tickPort.port2.postMessage(null);
}

function setFontLinks(html: string): void {
  if (html === fontLinks) return;
  fontLinks = html;
  for (const el of document.querySelectorAll("link[data-book-font]")) {
    el.remove();
  }
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  for (const link of tpl.content.querySelectorAll("link")) {
    link.setAttribute("data-book-font", "");
    linkSettled.set(
      link,
      new Promise((done) => {
        link.addEventListener("load", done, { once: true });
        link.addEventListener("error", done, { once: true });
      }),
    );
    document.head.appendChild(link);
  }
}

// Paged.js waits only on the faces document.fonts already lists; a link's
// join it once its sheet is in.
async function fonts(): Promise<void> {
  await Promise.all(
    [...document.querySelectorAll("link[data-book-font][rel=stylesheet]")]
      .map((l) => linkSettled.get(l)),
  );
  await document.fonts.ready;
}

// Unscoped here, so a run's sheets must go before the next one parses.
function end(run: Run): void {
  run.cancelled = true;
  run.previewer?.polisher.destroy();
  run.stage.remove();
  if (current === run) current = null;
}

function sheetsOf(p: Previewer): { base: string; styles: string[] } {
  const { base, styleEl, inserted } = p.polisher;
  const text = (el: HTMLStyleElement) =>
    [...el.sheet?.cssRules ?? []].map((r) => r.cssText).join("\n");
  const styles = [...document.head.querySelectorAll("style")]
    .filter((el) => el !== base && (el === styleEl || inserted.includes(el)))
    .map(text);
  return { base: text(base), styles };
}

function firstLine(page: Element): number | null {
  const at = page.querySelector("[data-line]:not(:has([data-line]))")
    ?.getAttribute("data-line");
  return at == null ? null : Number(at);
}

async function lay(r: LayRequest, run: Run): Promise<LayResult> {
  document.documentElement.style.setProperty(
    "--book-title",
    JSON.stringify(r.bookTitle),
  );
  setFontLinks(r.fontLinks);
  await fonts();
  // An object, as the export feeds it: a URL would be fetched, and a cancelled
  // run could insert its sheets after the next one began.
  const css = [{ [location.href]: r.css }];
  const check = () => {
    if (run.cancelled) throw CANCELLED;
  };
  const fresh = (options: ConstructorParameters<typeof Paged.Previewer>[0]) => {
    check();
    run.previewer?.polisher.destroy();
    run.stage.replaceChildren();
    const p = run.previewer = new Paged.Previewer(options);
    p.chunker.on("renderedPage", () => send({ type: "page", id: r.id }));
    return p;
  };
  check();
  let problems: PageProblem[];
  let facts: PageFacts[] | null = null;
  let converged = -1;
  let whole: LayResult["whole"];
  if (r.whole) {
    const ornaments = r.whole.ornaments;
    await BookPageMap.loadOrnaments(ornaments);
    const result = await BookPageMap.settle(async (seed) => {
      const p = fresh({ pageMap: { seed, numbering: r.numbering, ornaments } });
      p.chunker.q.tick = (cb) => {
        if (!run.cancelled) renderTick(cb);
      };
      return (await p.preview(r.html, css, run.stage)).pageMapResult;
    }, r.seed);
    ({ problems } = result);
    whole = { map: result.map, seed: result.seed, passes: result.passes };
  } else {
    const p = fresh({
      pageMap: { seed: r.seed, numbering: r.numbering, segment: true },
    });
    // A tail ends at convergence as a cancel does: the queue stops ticking
    // (Paged.js's stop() would start the flow over), its promise is dropped
    // unsettled, and the pages laid so far are taken.
    const tail = r.tail;
    const done = Promise.withResolvers<null>();
    p.chunker.q.tick = (cb) => {
      if (!run.cancelled && converged < 0) renderTick(cb);
    };
    if (tail) {
      p.chunker.on("renderedPage", ({ element }) => {
        const end = BookPageMap.pageEnd(element);
        if (!end || end.line < tail.settled) return;
        converged = tail.ends.findIndex((e) =>
          e?.line === end.line - tail.by && e.text === end.text
        );
        if (converged >= 0) done.resolve(null);
      });
    }
    const flow = await Promise.race([
      p.preview(r.html, css, run.stage),
      done.promise,
    ]);
    problems = flow?.pageMapResult.problems ?? [];
    facts = flow?.pageMapResult.facts ?? null;
  }
  check();
  const p = run.previewer!;
  const elements = [
    ...run.stage.querySelectorAll(".pagedjs_pages > .pagedjs_page"),
  ];
  await Promise.all(
    elements.flatMap((e) => [...e.querySelectorAll("img")])
      .map((img) => img.decode().catch(() => {})),
  );
  check();
  const pages: LaidPage[] = elements.map((e, i) => ({
    html: e.outerHTML,
    facts: facts?.[i] ?? BookPageMap.pageFacts(e),
    firstLine: firstLine(e),
    end: BookPageMap.pageEnd(e),
  }));
  const { base, styles } = sheetsOf(p);
  const sheets = {
    base,
    styles,
    pageTemplate: p.chunker.pageTemplate.innerHTML,
  };
  const text = JSON.stringify(sheets);
  const changed = r.generation !== generation || text !== sentSheets;
  generation = r.generation;
  sentSheets = text;
  return {
    id: r.id,
    pages,
    problems,
    converged,
    ...changed && { sheets },
    perRun: [base, ...styles].some((s) => PER_RUN.test(s)),
    ...whole && { whole },
  };
}

function onMessage(m: ToFrame): void {
  if (current) end(current);
  if (m.type !== "lay") return;
  const r = m.request;
  const stage = document.createElement("div");
  document.body.append(stage);
  const run: Run = current = { cancelled: false, previewer: null, stage };
  lay(r, run).then(
    (result) => {
      end(run);
      send({ type: "laid", result });
    },
    (err) => {
      const cancelled = run.cancelled;
      end(run);
      if (err !== CANCELLED && !cancelled) {
        send({ type: "error", id: r.id, message: String(err) });
      }
    },
  );
}

addEventListener("message", (e: MessageEvent) => {
  const got = e.ports[0];
  if (e.origin !== location.origin || !got) return;
  port = got;
  port.onmessage = (m: MessageEvent<ToFrame>) => onMessage(m.data);
});
