import { assert, assertEquals } from "@std/assert";
import { macosTestFiles, shards } from "./shard.ts";

Deno.test("every Chrome or macOS-only test file runs in exactly one e2e shard", async () => {
  const files = await macosTestFiles();
  assert(files.some((f) => f.path === "server/pagination_test.ts"));
  assert(files.some((f) => f.path === "server/local-fonts_test.ts"));
  const split = shards(files, 4);
  assertEquals(split[0], ["server/pagination_test.ts"]);
  for (const s of split) assert(s.length > 0);
  assertEquals(
    split.flat().sort(),
    files.map((f) => f.path).sort(),
  );
});
