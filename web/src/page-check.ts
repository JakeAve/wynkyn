// web/src/page-check.ts — Publish's check (spec §7.7): every page whose
// checks are owed is filled once, off screen, and its margin, ornament and
// image checks run, so the page problems are complete before Print.
import type { BookModel } from "./book-model.ts";
import {
  type BookPageMapApi,
  decoded,
  fontSheets,
  pagesOf,
  type ViewSource,
} from "./preview-view.ts";

declare const BookPageMap: BookPageMapApi;

/** What a page's checks read beside its entry and its segment's key. */
export const furnitureOf = (s: ViewSource): string =>
  JSON.stringify([s.numbering, s.ornaments ?? null]);

// A few pages a task: a keystroke or a scroll never waits long behind it.
const PER_TASK = 4;

const tick = () =>
  new Promise<void>((done) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => done();
    c.port2.postMessage(null);
  });

export interface PageCheck {
  /** Checks every owed page; false when cancelled before the end, or with
   * no pages on screen yet. */
  run(): Promise<boolean>;
  cancel(): void;
}

export function installPageCheck(deps: {
  model(): BookModel;
  source(): ViewSource | null;
  /** `done` of `total` pages checked, blanks and pages checked before
   * included. */
  onProgress(done: number, total: number): void;
}): PageCheck {
  let runs = 0;
  return {
    cancel() {
      runs++;
    },
    async run() {
      const me = ++runs;
      const live = () => me === runs;
      const src = deps.source();
      if (!src) return false;
      // Margin boxes measure in the book's faces.
      await Promise.all([
        fontSheets(),
        src.ornaments &&
        BookPageMap.loadOrnaments(src.ornaments).catch(() => {}),
      ]);
      if (!live()) return false;
      const model = deps.model();
      const furniture = furnitureOf(src);
      const slots = model.slots();
      const todo = model.unchecked(furniture);
      let done = slots.length - todo.length;
      deps.onProgress(done, slots.length);
      if (!todo.length) return true;
      const first = slots.find((s) => s.segment !== null)?.segment;
      // Under the pages' generations so they are styled as on screen, outside
      // #preview so no reader of the live pages sees them. Off screen, not
      // hidden: a hidden page's margin boxes measure zero.
      const layer = document.createElement("div");
      layer.className = "page-check";
      layer.dataset.genRoot = src.generation;
      layer.setAttribute("aria-hidden", "true");
      const area = document.createElement("div");
      area.className = "pagedjs_pages";
      layer.append(area);
      document.body.append(layer);
      try {
        for (let at = 0; at < todo.length; at += PER_TASK) {
          await tick();
          if (!live()) return false;
          const batch = await Promise.all(
            todo.slice(at, at + PER_TASK).map(async (i) => {
              const slot = slots[i]!;
              const seg = src.segments.find((s) => s.id === slot.segment);
              const html = seg ? await src.page(seg.key, slot.page) : null;
              return { i, slot, seg, html };
            }),
          );
          if (!live()) return false;
          const filled: Array<{ i: number; el: Element }> = [];
          for (const { i, slot, seg, html } of batch) {
            // A missing row stays owed; printPages reports it.
            const el = seg && html !== null
              ? pagesOf([html], seg.line, src.imageUrl)[0]
              : undefined;
            if (!seg || !el) continue;
            (el as HTMLElement).dataset.gen =
              model.segment(seg.id)?.generation ?? src.generation;
            area.append(el);
            if (src.pageTemplate === null) {
              if (src.ornaments) BookPageMap.setOrnaments(el, src.ornaments);
            } else {
              BookPageMap.fillPage(
                el,
                slot.entry,
                src.numbering,
                src.ornaments,
                slot.page === 0 && seg.id !== first ? seg.opens : undefined,
              );
            }
            filled.push({ i, el });
          }
          // The dpi check reads each image's resolution.
          await decoded(filled.map((f) => f.el));
          if (!live()) return false;
          for (const { i, el } of filled) {
            model.setChecked(
              i,
              BookPageMap.pageProblems([el], i + 1),
              furniture,
            );
          }
          area.replaceChildren();
          done += batch.length;
          deps.onProgress(done, slots.length);
        }
        return true;
      } finally {
        layer.remove();
      }
    },
  };
}
