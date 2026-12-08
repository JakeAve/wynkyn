// web/src/layout-protocol.ts — what the app and the layout frame
// (web/frame.html, web/src/frame/main.ts) say to each other. The app posts
// one MessagePort to the frame's window once it has loaded
// (`frame.contentWindow.postMessage(null, origin, [port])`); every message
// after that goes over the port.
import type { PageNumberingConfig } from "../../metadata/css-generator.ts";
import type { PageOrnaments } from "../../metadata/ornaments.ts";
import type {
  PageEnd,
  PageEntry,
  PageFacts,
  PageProblem,
  Seed,
} from "../../renderer/page-map-types.ts";

export interface OrnamentConfig {
  items: PageOrnaments;
  urls: Record<string, string>;
}

/** `generation`: styleHash of the update. `whole`: lay `html` out as one
 * flow and settle its folios. `tail`: stop at the first page that ends where
 * `ends[k]` did, `by` lines later, on or past line `settled`. */
export interface LayRequest {
  id: number;
  generation: string;
  css: string;
  fontLinks: string;
  bookTitle: string;
  html: string;
  seed: Seed;
  numbering: PageNumberingConfig;
  whole?: { ornaments: OrnamentConfig };
  tail?: { ends: (PageEnd | null)[]; settled: number; by: number };
}

/** `html`: the page's outerHTML as laid, lines absolute, image URLs real. */
export interface LaidPage {
  html: string;
  facts: PageFacts;
  firstLine: number | null;
  end: PageEnd | null;
}

/** `converged`: k of the tail's `ends`, else −1. `sheets`: sent when the
 * generation or the sheets' text differ from the last sent; all unscoped,
 * `styles` in head order. `perRun`: the sheets hold rules for one run's
 * elements, so pages laid apart can't share them. */
export interface LayResult {
  id: number;
  pages: LaidPage[];
  problems: PageProblem[];
  converged: number;
  sheets?: { base: string; styles: string[]; pageTemplate: string };
  perRun: boolean;
  whole?: { map: PageEntry[]; seed: Seed; passes: number };
}

export type ToFrame = { type: "lay"; request: LayRequest } | {
  type: "cancel";
};

export type FromFrame =
  | { type: "page"; id: number }
  | { type: "laid"; result: LayResult }
  | { type: "error"; id: number; message: string };
