import { assertEquals } from "@std/assert";
import { CANCELLED, LayoutFrame } from "./layout-frame.ts";
import type { FromFrame, LayRequest, LayResult } from "./layout-protocol.ts";

const request = {} as Omit<LayRequest, "id">;
const laid = (id: number) => ({ id, pages: [] } as unknown as LayResult);

function setup() {
  const sent: { type: string; request?: LayRequest }[] = [];
  const port = {
    onmessage: null as ((e: MessageEvent) => void) | null,
    postMessage: (m: unknown) => void sent.push(m as typeof sent[number]),
  };
  const reply = (m: FromFrame) => port.onmessage!({ data: m } as MessageEvent);
  return { frame: new LayoutFrame(port), sent, reply };
}

Deno.test("a second lay rejects the first with CANCELLED and tells the frame", async () => {
  const { frame, sent, reply } = setup();
  const first = frame.lay(request);
  const second = frame.lay(request);
  assertEquals(await first.catch((e) => e), CANCELLED);
  assertEquals(sent.map((m) => m.type), ["lay", "cancel", "lay"]);
  reply({ type: "laid", result: laid(2) });
  assertEquals((await second).id, 2);
});

Deno.test("messages for a stale id are ignored", async () => {
  const { frame, reply } = setup();
  let pages = 0;
  const first = frame.lay(request).catch(() => {});
  const second = frame.lay(request, () => pages++);
  await first;
  reply({ type: "page", id: 1 });
  reply({ type: "laid", result: laid(1) });
  reply({ type: "error", id: 1, message: "stale" });
  reply({ type: "page", id: 2 });
  reply({ type: "laid", result: laid(2) });
  assertEquals(pages, 1);
  assertEquals((await second).id, 2);
});
