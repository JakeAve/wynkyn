// web/src/drift.ts — what the preview shows while the buffer is ahead of the
// file, and how it is marked (spec, Preview from the buffer, drift rules 1–2).
import type { SyncStatus } from "./sync.ts";

export interface DriftInput {
  sync: SyncStatus; // `Sync.manuscriptStatus()`: the buffer is text only
  offline: boolean;
  // The last answered save: the version it named (`Sync` onSaved) and the
  // target of the buffer build of exactly the text it saved (the rewrite, if
  // the service made one); null when no buffer build had that text. The
  // caller clears both on a reload or rebase, when the file is the buffer.
  bufferVersionSent: string | null;
  bufferTarget: string | null;
  fileVersion: string | null; // the last file build's manuscriptVersion
  fileTarget: string | null;
  // Since the last manuscript edit. The save debounce restarts on every
  // keystroke, so no save goes while typing: measured from a send or from
  // the first unconfirmed edit, steady typing would mark.
  unconfirmedMs: number;
}

export type Drift = {
  show: "buffer" | "file";
  marked: boolean;
  banner: "none" | "failed" | "conflict";
  note: "none" | "offline" | "differs";
};

export const UNCONFIRMED_MS = 3000;

// `line`: a Chrome test raises it (`wynkyn.knobs`), so a slow runner's fine
// save never marks.
export function drift(i: DriftInput, line = UNCONFIRMED_MS): Drift {
  const d = (
    show: Drift["show"],
    marked = false,
    banner: Drift["banner"] = "none",
    note: Drift["note"] = "none",
  ): Drift => ({ show, marked, banner, note });
  // A refused save keeps the editor's text on screen until Load file from
  // disk or Keep my edits: the one exception to "the file wins".
  if (i.sync.kind === "conflict") return d("buffer", true, "conflict");
  const answered = i.bufferVersionSent !== null &&
    i.bufferVersionSent === i.fileVersion;
  const ahead = i.sync.kind !== "saved" ||
    (i.bufferVersionSent !== null && !answered);
  // Offline saves fail as network errors; the status text says so, not the
  // failed banner.
  if (ahead && i.offline) return d("buffer", true, "none", "offline");
  if (i.sync.kind === "error") return d("buffer", true, "failed");
  // With no buffer build of the saved text there is nothing to compare, and
  // the file wins.
  if (answered && i.bufferTarget !== null && i.bufferTarget !== i.fileTarget) {
    return d("file", false, "none", "differs");
  }
  if (!ahead) return d("file");
  return d("buffer", i.unconfirmedMs >= line);
}
