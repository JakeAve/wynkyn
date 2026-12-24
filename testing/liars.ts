// testing/liars.ts — a book of values the Style panel's controls can't show, at
// paths of its own, for the tests that no set value goes unsaid.
import type { Metadata } from "../metadata/types.ts";

export const LIARS: Metadata = {
  elements: {
    em: { "font-style": "italic", "font-weight": "bold" },
    toc: {
      "font-size": "calc(1em + 2pt)",
      "toc-part": {
        display: "block",
        leader: { content: '". "', opacity: "calc(1 / 2)" },
      },
    },
    "half-title": {
      epigraph: { text: { "font-weight": "500", "font-size": "9pt" } },
    },
    "title-page": {
      year: { "text-decoration": "underline dotted", margin: "0" },
      imprint: { publisher: { "font-weight": "400", color: "ink" } },
    },
    part: {
      subtitle: {
        "text-transform": "none",
        "font-variant-caps": "all-small-caps",
        "letter-spacing": "0.1em",
      },
    },
    chapter: { "break-before": "recto" },
    heading: { "break-before": "right", "text-align": "start" },
    preface: { "line-height": "normal" },
    "break-qa": { "font-style": "oblique", content: '"*"' },
  },
  is: { telegram: { "letter-spacing": "0.1em", "font-weight": "600" } },
};
