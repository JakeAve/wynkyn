// web/src/style-reset.ts — what Reset clears for a style entry, and which
// entry an undo or redo changed. Pure, so it needs no controls built.
import type { Metadata } from "../../metadata/types.ts";
import { setPaths } from "./facets.ts";
import {
  type BookPart,
  catalogFor,
  getProps,
  type StyleEntry,
} from "./style-catalog.ts";

export function readPath(meta: Metadata, path: string[]): unknown {
  let node: unknown = meta;
  for (const p of path) {
    node = node && typeof node === "object"
      ? (node as Record<string, unknown>)[p]
      : undefined;
  }
  return node;
}

// Deletes the key, then every object it leaves empty on the way up.
export function unsetPath(meta: Metadata, path: string[]): void {
  for (let i = path.length; i > 0; i--) {
    const parent = readPath(meta, path.slice(0, i - 1));
    if (!parent || typeof parent !== "object") return;
    const obj = parent as Record<string, unknown>;
    const k = path[i - 1]!;
    const child = obj[k];
    if (
      i < path.length &&
      (!child || typeof child !== "object" || Object.keys(child).length)
    ) return;
    delete obj[k];
  }
}

// Clears the entry's own properties and its settings kept elsewhere, never a
// nested entry's. Returns the sections touched, to save.
export function resetEntry(
  meta: Metadata,
  entry: StyleEntry,
): Array<keyof Metadata> {
  const touched = new Set<keyof Metadata>();
  // Body text's font belongs to the Fonts view; this one only links there.
  const keys = Object.keys(getProps(meta, entry)).filter((k) =>
    !(entry.key === "body" && k === "font-family")
  );
  for (const k of keys) {
    delete (readPath(meta, entry.path) as Record<string, unknown>)[k];
    touched.add(entry.section);
  }
  for (const p of setPaths(entry, meta)) {
    unsetPath(meta, p);
    touched.add(p[0] as keyof Metadata);
  }
  return [...touched];
}

export function changedEntry(
  before: Metadata,
  after: Metadata,
  part: BookPart,
): string | undefined {
  const catalog = new Map(catalogFor(after).map((e) => [e.key, e]));
  // Key order counts: it is CSS order, so a move past a shorthand is a change.
  const held = (meta: Metadata, entry: StyleEntry) =>
    JSON.stringify([
      getProps(meta, entry),
      setPaths(entry, meta).map((p) => [p, readPath(meta, p)]),
    ]);
  return part.keys.find((k) => {
    const entry = catalog.get(k);
    return entry && held(before, entry) !== held(after, entry);
  });
}
