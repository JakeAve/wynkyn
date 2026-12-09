// web/src/buffer-build.ts — preview from the buffer: the editor's text built
// a pause after typing, ahead of the save, with the last file build's inputs
// (spec: Preview from the buffer). The file build stays the authority.

import type { UpdateMessage } from "./preview.ts";
import type { FromWorker, ToWorker } from "./buffer-worker.ts";
import { measure } from "./perf.ts";

export const BUFFER_VERSION = "buffer"; // a buffer build's manuscriptVersion
const RECENT = 4; // builds kept by text: a save's text may be a build behind

export interface WorkerLike {
  postMessage(m: ToWorker): void;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null;
}

export interface BufferBuildDeps {
  text(): string;
  lastFile(): UpdateMessage | null;
  paint(u: UpdateMessage): void;
  /** A theme preview or History holds the pages, or the mode edits no text. */
  holding(): boolean;
  delayMs?: number;
  worker?: () => WorkerLike;
}

export interface BufferBuild {
  /** The editor's text changed. */
  edited(): void;
  /** A file build was pushed. True when its inputs differ from the last
   * buffer build's: one in flight is dropped, and pages a buffer build put
   * up are in the old style until the next. */
  fileBuilt(u: UpdateMessage): boolean;
  /** Forget every build, pending, in flight or kept. */
  drop(): void;
  /** A build is waiting on its delay or in the worker. */
  busy(): boolean;
  /** `u` is the latest buffer build and no edit has come since. */
  fresh(u: UpdateMessage): boolean;
  /** The latest buffer build painted. */
  latest(): UpdateMessage | null;
  /** The buffer build of exactly `text`, if one is kept. */
  forText(text: string): UpdateMessage | null;
}

// What a build reads besides the text; a push that changes any of these
// makes a buffer build from the old ones wrong.
const inputsKey = (u: UpdateMessage) =>
  JSON.stringify([
    u.book,
    u.edition,
    u.metadataVersion,
    u.images,
    u.imageUrls,
    u.imageFiles,
    u.editionTokens,
  ]);

export function installBufferBuild(deps: BufferBuildDeps): BufferBuild {
  const delay = deps.delayMs ?? 150;
  let worker: WorkerLike | null = null;
  let sentKey: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;
  let inflight:
    | { seq: number; text: string; file: UpdateMessage; at: number }
    | null = null;
  let again = false; // an edit came while the worker was busy
  let recent: { text: string; u: UpdateMessage }[] = [];

  const start = () => {
    timer = null;
    const file = deps.lastFile();
    if (!file || deps.holding()) return;
    // One build at a time; the latest text goes when it returns.
    if (inflight) {
      again = true;
      return;
    }
    worker ??= deps.worker?.() ??
      new Worker("/web/buffer-worker.js", { type: "module" });
    worker.onmessage = landed;
    const key = inputsKey(file);
    if (key !== sentKey) {
      const {
        book,
        edition,
        metadata,
        notes,
        images,
        imageUrls,
        imageFiles,
        editionTokens,
        baseCss,
        manuscriptVersion,
        metadataVersion,
      } = file;
      worker.postMessage({
        type: "inputs",
        inputs: {
          book,
          edition,
          metadata,
          notes,
          images,
          imageUrls,
          imageFiles,
          editionTokens,
          baseCss,
          manuscriptVersion,
          metadataVersion,
        },
      });
      sentKey = key;
    }
    const text = deps.text();
    inflight = { seq: ++seq, text, file, at: performance.now() };
    worker.postMessage({ type: "build", seq, text });
  };

  const landed = ({ data: r }: MessageEvent<FromWorker>) => {
    const was = inflight;
    if (!was || r.seq !== was.seq) return; // dropped
    inflight = null;
    measure("buffer: build in the worker", was.at);
    if (again) {
      again = false;
      start();
      return;
    }
    if ("error" in r) {
      console.warn(`buffer build: ${r.error}`);
      return;
    }
    if (timer !== null || deps.holding()) return;
    const u: UpdateMessage = {
      ...was.file,
      segments: r.segments,
      bookTitle: r.bookTitle,
      html: r.html,
      manuscriptVersion: BUFFER_VERSION,
    };
    recent = [...recent.filter((x) => x.text !== was.text), {
      text: was.text,
      u,
    }].slice(-RECENT);
    deps.paint(u);
  };

  const dropInflight = () => {
    inflight = null;
    again = false;
  };

  return {
    edited() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (!deps.lastFile() || deps.holding()) return;
      timer = setTimeout(start, delay);
    },
    fileBuilt(u) {
      const used = inflight?.file ?? recent.at(-1)?.u;
      if (!used || inputsKey(used) === inputsKey(u)) return false;
      recent = []; // a target of old inputs would read as the file differing
      if (inflight) {
        dropInflight();
        timer ??= setTimeout(start, 0);
      }
      return true;
    },
    drop() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      dropInflight();
      recent = [];
    },
    busy: () => timer !== null || inflight !== null,
    fresh: (u) => recent.at(-1)?.u === u && timer === null && !inflight,
    latest: () => recent.at(-1)?.u ?? null,
    forText: (text) => recent.find((x) => x.text === text)?.u ?? null,
  };
}
