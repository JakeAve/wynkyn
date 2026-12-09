import { assertEquals } from "@std/assert";
import { installBufferBuild, type WorkerLike } from "./buffer-build.ts";
import type { FromWorker, ToWorker } from "./buffer-worker.ts";
import type { UpdateMessage } from "./preview.ts";
import { until } from "../../testing/wait.ts";

const push = (metadataVersion: string) =>
  ({
    type: "update",
    book: "b",
    edition: null,
    metadataVersion,
    images: {},
  }) as unknown as UpdateMessage;

Deno.test("a buffer build paints only the latest text, and a restyle drops one in flight", async () => {
  const sent: ToWorker[] = [];
  const worker: WorkerLike = {
    postMessage: (m) => sent.push(m),
    onmessage: null,
  };
  const reply = (seq: number, title: string) =>
    worker.onmessage!({
      data: { seq, segments: [], bookTitle: title, html: "" },
    } as unknown as MessageEvent<FromWorker>);
  const builds = () =>
    sent.flatMap((m) => m.type === "build" ? [m.seq, m.text] : []);
  let text = "one";
  let file = push("m1");
  const painted: string[] = [];
  const b = installBufferBuild({
    text: () => text,
    lastFile: () => file,
    paint: (u) => painted.push(u.bookTitle),
    holding: () => false,
    delayMs: 0,
    worker: () => worker,
  });

  b.edited();
  await until(() => builds().length === 2, "the first build");
  text = "two"; // typed while it builds: it goes when the first returns
  b.edited();
  // clock: timers run in order, so the edit's zero delay has run after this
  await new Promise((r) => setTimeout(r, 0));
  reply(1, "one");
  assertEquals(painted, []); // superseded by "two"
  assertEquals(builds(), [1, "one", 2, "two"]);
  reply(2, "two");
  assertEquals(painted, ["two"]);

  text = "three";
  b.edited();
  await until(() => builds().length === 6, "the third build");
  file = push("m2");
  assertEquals(b.fileBuilt(file), true);
  await until(() => builds().length === 8, "the rebuild in the new style");
  reply(3, "three, old style");
  reply(4, "three");
  assertEquals(painted, ["two", "three"]);
  assertEquals(sent.filter((m) => m.type === "inputs").length, 2);
});
