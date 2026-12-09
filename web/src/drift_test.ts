import { assertEquals } from "@std/assert";
import { type Drift, drift, type DriftInput, UNCONFIRMED_MS } from "./drift.ts";

const saved = { kind: "saved" } as const;
const saving = { kind: "saving" } as const;
// The save named v2; the buffer build of its text targeted "t2".
const base: DriftInput = {
  sync: saved,
  offline: false,
  bufferVersionSent: "v2",
  bufferTarget: "t2",
  fileVersion: "v2",
  fileTarget: "t2",
  unconfirmedMs: 0,
};
const file: Drift = {
  show: "file",
  marked: false,
  banner: "none",
  note: "none",
};
const buffer: Drift = { ...file, show: "buffer" };

const rows: Array<[string, Partial<DriftInput>, Drift]> = [
  ["targets equal for the same version: the file, unmarked", {}, file],
  ["targets differ: the file, said so", { fileTarget: "t2'" }, {
    ...file,
    note: "differs",
  }],
  [
    "the service rewrote the save: its build is held against a buffer build of the rewrite",
    { bufferTarget: "t-rewritten", fileTarget: "t-rewritten" },
    file,
  ],
  ["no buffer build of exactly the saved text: the file, nothing to compare", {
    bufferTarget: null,
    fileTarget: "t-any",
  }, file],
  ["no save since a reload: the file, though it is an outside version", {
    bufferVersionSent: null,
    bufferTarget: null,
    fileVersion: "v9",
  }, file],
  ["save failed", { sync: { kind: "error", detail: "500" } }, {
    ...buffer,
    marked: true,
    banner: "failed",
  }],
  ["refused (409): the buffer, even over the outside change's build", {
    sync: { kind: "conflict" },
    fileVersion: "v9",
    fileTarget: "t9",
  }, { ...buffer, marked: true, banner: "conflict" }],
  ["offline with edits unsaved: status text, no failed banner", {
    sync: { kind: "error", detail: "Failed to fetch" },
    offline: true,
  }, { ...buffer, marked: true, note: "offline" }],
  [
    "offline with everything confirmed: nothing to mark",
    { offline: true },
    file,
  ],
  ["typing inside the window: the buffer, unmarked", {
    sync: saving,
    unconfirmedMs: UNCONFIRMED_MS - 1,
  }, buffer],
  ["quiet for the window, still unsaved: marked", {
    sync: saving,
    unconfirmedMs: UNCONFIRMED_MS,
  }, { ...buffer, marked: true }],
  ["saved, its file build not pushed after the window: marked", {
    fileVersion: "v1",
    fileTarget: "t1",
    unconfirmedMs: UNCONFIRMED_MS,
  }, { ...buffer, marked: true }],
];

Deno.test("drift: what the preview shows and how it is marked", () => {
  for (const [name, over, want] of rows) {
    assertEquals(drift({ ...base, ...over }), want, name);
  }
});
