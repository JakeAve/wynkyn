// The test files for one of CI's macOS e2e jobs:
// `deno run --allow-read --allow-run=git scripts/shard.ts <shard> <of>`.
// A file belongs here when it takes a page from the shared Chrome harness or
// runs only on macOS; CI's unit job (Ubuntu, no Chrome) runs every file but
// skips these tests.

const MACOS = /testing\/(chrome|app|store-contract-page)\.ts|Deno\.build\.os/;

// Twice as slow as any other file, so it gets shard 1 to itself.
const ALONE = "server/pagination_test.ts";

export interface TestFile {
  path: string;
  size: number;
}

/** `of` lists of paths, each file in exactly one. Shard 1 holds `ALONE`;
 * the rest go to the lightest of the others, heaviest first, with source
 * size standing in for run time. */
// ponytail: size is a rough proxy for time; weigh by CI timings if a shard drags.
export function shards(files: TestFile[], of: number): string[][] {
  if (of < 2) throw new Error("shards: need at least 2");
  const out: { paths: string[]; size: number }[] = Array.from(
    { length: of },
    () => ({ paths: [], size: 0 }),
  );
  const rest = [...files].sort((a, b) => b.size - a.size);
  for (const f of rest) {
    const into = f.path === ALONE
      ? out[0]!
      : out.slice(1).reduce((a, b) => (b.size < a.size ? b : a));
    into.paths.push(f.path);
    into.size += f.size;
  }
  return out.map((s) => s.paths.sort());
}

export async function macosTestFiles(): Promise<TestFile[]> {
  const ls = await new Deno.Command("git", { args: ["ls-files", "*_test.ts"] })
    .output();
  if (!ls.success) throw new Error("git ls-files failed");
  const out: TestFile[] = [];
  for (const path of new TextDecoder().decode(ls.stdout).split("\n")) {
    if (!path) continue;
    const text = await Deno.readTextFile(path);
    if (MACOS.test(text)) out.push({ path, size: text.length });
  }
  return out;
}

if (import.meta.main) {
  const [shard, of] = Deno.args.map(Number);
  if (!shard || !of || shard > of) {
    console.error("usage: shard.ts <shard> <of>, e.g. 2 4");
    Deno.exit(2);
  }
  const mine = shards(await macosTestFiles(), of)[shard - 1]!;
  // An empty list would make `deno test` run every file instead of none.
  if (mine.length === 0) {
    console.error(`shard ${shard}/${of} has no files`);
    Deno.exit(1);
  }
  console.log(mine.join("\n"));
}
