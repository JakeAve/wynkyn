// web/src/landing.ts — what to lay next and how far to trust a page's
// numbers, as functions of the model. Pure.
import type { BookModel } from "./book-model.ts";

/** `exact`: nothing before the page can still move it. `provisional`: an
 * earlier segment is being laid again. `unknown`: an earlier one was never
 * laid, so the page's number means nothing. */
export type Standing = "exact" | "provisional" | "unknown";

// A blank page has no segment; it stands with the page before it.
function segmentAt(model: BookModel, index: number): string | null {
  const slots = model.slots();
  for (let i = Math.min(index, slots.length - 1); i >= 0; i--) {
    if (slots[i]!.segment !== null) return slots[i]!.segment;
  }
  return null;
}

/** Pending segment ids, nearest the centred page's segment first (earlier
 * first on a tie). With no page to centre on, manuscript order. */
export function queueOrder(model: BookModel, center: number): string[] {
  const all = model.segments();
  const at = segmentAt(model, center);
  const from = all.findIndex((s) => s.id === at);
  return all.map((s, i) => ({ s, i }))
    .filter(({ s }) => s.pending)
    .sort((a, b) =>
      from < 0
        ? a.i - b.i
        : Math.abs(a.i - from) - Math.abs(b.i - from) || a.i - b.i
    )
    .map(({ s }) => s.id);
}

export function standing(model: BookModel, index: number): Standing {
  const all = model.segments();
  const at = segmentAt(model, index);
  const before = all.slice(0, all.findIndex((s) => s.id === at));
  if (before.some((s) => !s.pages)) return "unknown";
  return before.some((s) => s.pending) ? "provisional" : "exact";
}

/** Every segment laid under its key and the seed at its fixed point. */
export function settled(model: BookModel, seedStable: boolean): boolean {
  return seedStable && model.segments().every((s) => s.pages && !s.pending);
}
