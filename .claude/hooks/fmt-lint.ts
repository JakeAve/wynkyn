// PostToolUse hook: formats the file Claude just wrote, then lints it. Lint
// errors exit 2, which hands them back to Claude to fix.
//
// Deno formats a file named on the command line even when deno.json excludes
// it, so the hook skips excluded and gitignored files itself: testdata
// goldens and books/ manuscripts must stay byte for byte as written.

const input = JSON.parse(await new Response(Deno.stdin.readable).text());
const path: string | undefined = input.tool_input?.file_path;
const ext = path?.match(/\.(\w+)$/)?.[1];
if (!path || !ext || !["ts", "js", "json", "md", "css"].includes(ext)) {
  Deno.exit(0);
}
// A worktree's books/ is a symlink to the main checkout's, and git won't
// check a path through a link.
const file = await Deno.realPath(path).catch(() => Deno.exit(0));

const dir = file.slice(0, file.lastIndexOf("/"));
const run = (cmd: string, ...args: string[]) =>
  new Deno.Command(cmd, {
    args,
    cwd: dir,
    stdin: "null",
    env: { NO_COLOR: "1" },
  }).output().catch(() => null);

if ((await run("git", "check-ignore", "-q", file))?.success) Deno.exit(0);

// The nearest deno.json, so a worktree uses its own.
let root = dir;
while (!(await Deno.stat(`${root}/deno.json`).catch(() => null))) {
  const up = root.slice(0, root.lastIndexOf("/"));
  if (!up || up === root) Deno.exit(0);
  root = up;
}
const rel = file.slice(root.length + 1);
const { exclude = [] }: { exclude?: string[] } = JSON.parse(
  await Deno.readTextFile(`${root}/deno.json`),
);
const excluded = exclude.some((p) =>
  p.startsWith("**/")
    ? `/${rel}`.includes(`/${p.slice(3)}`)
    : p.endsWith("/")
    ? rel.startsWith(p)
    : rel === p
);
if (excluded) Deno.exit(0);

await run("deno", "fmt", "--quiet", file);

if (ext === "ts" || ext === "js") {
  const lint = await run("deno", "lint", "--quiet", file);
  if (lint && !lint.success) {
    const d = new TextDecoder();
    console.error(d.decode(lint.stdout) + d.decode(lint.stderr));
    Deno.exit(2);
  }
}
