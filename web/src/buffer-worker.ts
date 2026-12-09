// web/src/buffer-worker.ts — builds the editor's text off the main thread,
// where one build of a long book blocks for 100–150 ms (research.md, PR 7).
// Bundled to web/buffer-worker.js; buffer-build.ts is the page's end.

import { type BuildInputs, buildText } from "../../server/pipeline.ts";

export type ToWorker =
  | { type: "inputs"; inputs: BuildInputs }
  | { type: "build"; seq: number; text: string };

// Only what the text decides: the rest of an update is the file build's, so
// the doc never crosses and a style field can't differ.
export type FromWorker =
  | Pick<ReturnType<typeof buildText>, "segments" | "bookTitle" | "html"> & {
    seq: number;
  }
  | { seq: number; error: string };

let inputs: BuildInputs | null = null;

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === "inputs") {
    inputs = m.inputs;
    return;
  }
  if (!inputs) return;
  let out: FromWorker;
  try {
    const u = buildText(m.text, { ...inputs, manuscriptVersion: "buffer" });
    out = {
      seq: m.seq,
      segments: u.segments,
      bookTitle: u.bookTitle,
      html: u.html,
    };
  } catch (err) {
    out = { seq: m.seq, error: String(err) };
  }
  self.postMessage(out);
};
