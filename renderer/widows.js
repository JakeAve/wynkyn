// renderer/widows.js — no paragraph starts a page with a lone last line.
// Chrome breaks `widows` when a paragraph is too short to satisfy it and
// `orphans` both (3 lines at 2 and 2 splits 2+1). An earlier paragraph on the
// page is spaced to gain or lose a line, or the paragraph moves whole. Plain
// JS on the global `Paged`, like plates.js.
Paged.registerHandlers(
  class Widows extends Paged.Handler {
    onOverflow(overflow, rendered, bounds, layout) {
      // The cut starts inside the only paragraph that can be split here.
      // Found again: HyphenBreaks may have re-wrapped it.
      const node = overflow &&
        layout.findOverflow(rendered, bounds)?.startContainer;
      const p = (node?.nodeType === Node.TEXT_NODE ? node.parentElement : node)
        ?.closest("p");
      if (!p || !this.isWidowed(p, bounds)) return;
      this.fix(p, rendered, bounds, layout);
      // null, not undefined: Paged.js keeps the old range on undefined.
      return layout.findOverflow(rendered, bounds) ?? null;
    }

    // Lines of `p` on this page and past it (the next column).
    lines(p, bounds) {
      const range = document.createRange();
      range.selectNodeContents(p);
      const half = (parseFloat(getComputedStyle(p).lineHeight) || 14) * 0.6;
      const count = (rects) => {
        let n = 0, last = -Infinity;
        for (
          const y of rects.map((r) => r.top + r.height / 2).sort((a, b) =>
            a - b
          )
        ) {
          if (y - last > half) n++, last = y;
        }
        return n;
      };
      const all = [...range.getClientRects()].filter((r) => r.width);
      return {
        head: count(all.filter((r) => r.left < bounds.right)),
        tail: count(all.filter((r) => r.left >= bounds.right)),
      };
    }

    isWidowed(p, bounds) {
      const { head, tail } = this.lines(p, bounds);
      return head > 0 && tail > 0 &&
        tail < (parseInt(getComputedStyle(p).widows) || 2);
    }

    // Where the cut lands now. Paged.js asks no handler again, so a cut that
    // splits a word or widows another paragraph can't be accepted.
    clean(rendered, bounds, layout) {
      const cut = layout.findOverflow(rendered, bounds);
      if (!cut) return true;
      const { startContainer: node, startOffset: at } = cut;
      const letter = /[\p{L}\p{N}\u00AD]/u;
      if (
        node.nodeType === Node.TEXT_NODE && at > 0 &&
        letter.test(node.textContent[at - 1]) &&
        letter.test(node.textContent[at] ?? "")
      ) return false;
      const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
      const p = el.closest("p");
      return !p || !this.isWidowed(p, bounds);
    }

    fix(p, rendered, bounds, layout) {
      const earlier = [...rendered.querySelectorAll("p")]
        .filter((q) =>
          q !== p && !q.dataset.splitFrom && !q.dataset.widowFix &&
          q.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING &&
          this.lines(q, bounds).head > 1
        )
        // Longest first: a change spread over more lines shows less.
        .sort((a, b) => b.textContent.length - a.textContent.length);
      for (const em of this.constructor.STEPS) {
        for (const q of earlier) {
          const before = this.lines(q, bounds).head;
          this.spacing(q, em);
          const after = this.lines(q, bounds);
          if (
            after.tail === 0 && Math.abs(after.head - before) === 1 &&
            !this.isWidowed(p, bounds) && this.clean(rendered, bounds, layout)
          ) {
            q.dataset.widowFix = String(em);
            return;
          }
          this.spacing(q, 0);
        }
      }
      this.keepWhole(p);
    }

    // Tighten first: a line gained fills the page, a line added leaves one
    // blank. Past ±0.02em the paragraph's color shows.
    static STEPS = [-0.01, -0.02, 0.01, 0.02];

    spacing(p, em) {
      p.style.letterSpacing = "";
      if (!em) return;
      const cs = getComputedStyle(p);
      const base = parseFloat(cs.letterSpacing) || 0;
      p.style.letterSpacing = `${base + em * parseFloat(cs.fontSize)}px`;
    }

    // Chrome then carries the whole paragraph into the next column.
    keepWhole(p) {
      p.style.breakInside = "avoid";
      p.dataset.widowFix = "whole";
    }
  },
);
