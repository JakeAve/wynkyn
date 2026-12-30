// renderer/hyphen-breaks.js — no word is split across two pages.
// Paged.js types its own hyphen where it cuts a word, after the page is laid,
// and that can push the line off the page, unprinted. A paragraph the cut
// would split mid-word is wrapped again without hyphenation instead, so there
// is no hyphen to type. Plain JS on the global `Paged`, like plates.js.
Paged.registerHandlers(
  class HyphenBreaks extends Paged.Handler {
    onOverflow(overflow, rendered, bounds, layout) {
      let range = overflow;
      // Re-wrapping can move the cut into another hyphenated paragraph.
      while (range && this.midWord(range)) {
        const p = range.startContainer.parentElement.closest(
          "p, li, blockquote, div",
        );
        if (p.style.hyphens === "manual") break;
        p.style.hyphens = "manual";
        range = layout.findOverflow(rendered, bounds);
      }
      // null, not undefined: Paged.js keeps the old range on undefined.
      if (range !== overflow) return range ?? null;
    }

    midWord({ startContainer: node, startOffset: at }) {
      if (node.nodeType !== Node.TEXT_NODE || at === 0) return false;
      const letter = /[\p{L}\p{N}\u00AD]/u;
      return letter.test(node.textContent[at - 1]) &&
        letter.test(node.textContent[at] ?? "");
    }
  },
);
