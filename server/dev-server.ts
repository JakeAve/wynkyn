// server/dev-server.ts — the local server (spec §5.4, §6): HTTP + WebSockets
// in front of a BookService over the books/ folder, plus the app shell and the
// e-book export. Print PDFs come from the browser's print dialog, or from
// `bml export`.
import { NotFoundError } from "./pipeline.ts";
import { BookService, ServiceError, themedTemplate } from "./book-service.ts";
import type { RestoreScope } from "./history.ts";
import { type BookStore, diskStore } from "./store.ts";
import { defaultPort } from "./port.ts";
import { installedFonts } from "./local-fonts.ts";
import type { Metadata } from "../metadata/types.ts";
import { safeName } from "./editions.ts";
import { siteFile } from "../scripts/build-site.ts";

const WEB_DIR = new URL("../web/", import.meta.url);
const ROOT = new URL("../", import.meta.url);
const TEMPLATE = new URL("../templates/metadata.json", import.meta.url);

// A new book's metadata.json text with the posted theme applied, or a 400
// for an unknown one (never a silent House).
async function template(
  theme: unknown,
  locale: unknown,
): Promise<string | Response> {
  if (theme !== undefined && typeof theme !== "string") {
    return new Response("bad theme", { status: 400 });
  }
  if (locale !== undefined && typeof locale !== "string") {
    return new Response("bad locale", { status: 400 });
  }
  try {
    return themedTemplate(await Deno.readTextFile(TEMPLATE), theme, locale);
  } catch {
    return new Response(`no such theme: ${theme}`, { status: 400 });
  }
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".epub": "application/epub+zip",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".woff2": "font/woff2",
};
const contentType = (name: string) =>
  CONTENT_TYPES[name.slice(name.lastIndexOf("."))] ??
    "application/octet-stream";

export interface ServerOptions {
  booksRoot?: string; // default "books"
  store?: BookStore; // in place of booksRoot: the Chrome tests' memory library
  port?: number; // 0 = OS-assigned (tests); default 8000
}

export interface RunningServer {
  port: number;
  stop(): Promise<void>;
}

export async function startServer(
  opts: ServerOptions = {},
): Promise<RunningServer> {
  let store = opts.store;
  if (!store) {
    const booksRoot = opts.booksRoot ?? "books";
    try {
      await Deno.stat(booksRoot); // fail fast at startup if the root is missing
    } catch {
      throw new Error(
        `${booksRoot}/ not found — in a worktree, \`deno task setup\` links it to the main checkout's library`,
      );
    }
    store = diskStore(booksRoot);
  }
  const service = new BookService({ store });

  async function json(req: Request): Promise<Record<string, unknown>> {
    try {
      return await req.json();
    } catch {
      throw new ServiceError(400, "invalid JSON body");
    }
  }

  // book/edition keys with an export running; one at a time each.
  const exporting = new Set<string>();
  const exportPath = (book: string, edition: string | null, file: string) =>
    `${book}/export${edition === null ? "" : `/${edition}`}/${file}`;

  // The Publish tab's e-book export (spec §7.8): `bml epub` behind an
  // endpoint, through the service so a style save under way lands first. The
  // file lands in the book's export folder, served by
  // GET /api/books/<book>/export/<file>.
  async function handleEpub(
    book: string,
    edition: string | null,
  ): Promise<Response> {
    const key = `${book}/${edition}`;
    if (exporting.has(key)) {
      return new Response("an export is already running", { status: 409 });
    }
    exporting.add(key);
    try {
      const { epub, documents } = await service.exportEpub(book, edition);
      const path = exportPath(book, edition, "book.epub");
      if (!await service.store.create(path, epub)) {
        await service.store.write(path, epub);
      }
      return Response.json({ file: "book.epub", documents });
    } catch (err) {
      return new Response((err as Error).message, { status: 500 });
    } finally {
      exporting.delete(key);
    }
  }

  function handleWebSocket(req: Request, url: URL): Response {
    const book = url.searchParams.get("book");
    const edition = url.searchParams.get("edition");
    if (!book || !safeName(book) || (edition !== null && !safeName(edition))) {
      return new Response("missing or bad book/edition param", { status: 400 });
    }
    const clientId = url.searchParams.get("client") ?? crypto.randomUUID();
    const { socket, response } = Deno.upgradeWebSocket(req);
    let unsubscribe = () => {};
    socket.onopen = () => {
      unsubscribe = service.subscribe(book, edition, clientId, (m) => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify(m));
        }
      });
    };
    socket.onclose = () => unsubscribe();
    socket.onerror = () => unsubscribe();
    return response;
  }

  async function serveStatic(
    dirUrl: URL,
    name: string,
  ): Promise<Response> {
    const ok = dirUrl === ROOT || safeName(name);
    if (!ok) return new Response("bad path", { status: 400 });
    try {
      const data = await Deno.readFile(new URL(name, dirUrl));
      return new Response(data, {
        headers: { "content-type": contentType(name) },
      });
    } catch {
      return new Response("not found", { status: 404 });
    }
  }

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const edition = url.searchParams.get("edition");

    if (path === "/ws") return handleWebSocket(req, url);

    // The hosted site's files, served from their sources (scripts/build-site.ts):
    // the landing pages at the root, the app at /app/, the crawler files.
    const site = siteFile(path);
    if (site) {
      if (site.endsWith("/")) return Response.redirect(url.origin + site, 301);
      return serveStatic(ROOT, site);
    }
    if (path.startsWith("/web/")) {
      return serveStatic(WEB_DIR, path.slice("/web/".length));
    }

    if (path === "/api/library" && req.method === "GET") {
      return Response.json({ id: await service.libraryId() });
    }
    if (path === "/api/books" && req.method === "GET") {
      return Response.json(await service.list());
    }
    if (path === "/api/books" && req.method === "POST") {
      const { slug, title, theme, locale } = await json(req);
      if (typeof slug !== "string" || !safeName(slug)) {
        return new Response("bad book slug", { status: 400 });
      }
      const meta = await template(theme, locale);
      if (meta instanceof Response) return meta;
      const made = await service.createBook(
        slug,
        meta,
        typeof title === "string" ? title : slug,
      );
      return made
        ? Response.json({ ok: true }, { status: 201 })
        : new Response("book already exists", { status: 409 });
    }
    if (path === "/api/import-zip" && req.method === "POST") {
      const books = await service.importZip(
        new Uint8Array(await req.arrayBuffer()),
        url.searchParams.get("name") ?? "",
      );
      return Response.json({ books }, { status: 201 });
    }
    if (path === "/api/fonts" && req.method === "GET") {
      return Response.json({ installed: await installedFonts() });
    }

    const m = (re: RegExp) => path.match(re)?.slice(1) as string[] | undefined;
    let p: string[] | undefined;

    if ((p = m(/^\/api\/books\/([^/]+)$/)) && req.method === "GET") {
      return Response.json(await service.build(p[0]!, edition));
    }

    if ((p = m(/^\/api\/books\/([^/]+)\/zip$/)) && req.method === "GET") {
      return new Response(
        await service.zipBook(p[0]!, url.searchParams.has("history")),
        { headers: { "content-type": "application/zip" } },
      );
    }

    // Build in a style the caller passes, writing nothing (try on, §4.13).
    if ((p = m(/^\/api\/books\/([^/]+)\/try$/)) && req.method === "POST") {
      const { edition, metadata } = await json(req);
      if (
        (edition !== null && typeof edition !== "string") ||
        metadata === null || typeof metadata !== "object" ||
        Array.isArray(metadata)
      ) {
        return new Response(
          "body must be { edition: string | null, metadata: object }",
          { status: 400 },
        );
      }
      return Response.json(
        await service.build(p[0]!, edition, metadata as Metadata),
      );
    }

    if ((p = m(/^\/api\/books\/([^/]+)\/manuscript$/))) {
      if (req.method === "GET") {
        return Response.json(await service.manuscript(p[0]!));
      }
      if (req.method === "POST") {
        const body = await json(req);
        if (typeof body.text !== "string") {
          return new Response(
            "body must be { text: string, clientId?: string, base?: string }",
            { status: 400 },
          );
        }
        const r = await service.saveManuscript(p[0]!, {
          text: body.text,
          clientId: typeof body.clientId === "string" ? body.clientId : null,
          base: typeof body.base === "string" ? body.base : null,
        });
        return Response.json(r, { status: "conflict" in r ? 409 : 200 });
      }
    }

    if ((p = m(/^\/api\/books\/([^/]+)\/history$/)) && req.method === "GET") {
      return Response.json(await service.history(p[0]!));
    }
    if (
      (p = m(/^\/api\/books\/([^/]+)\/history\/name$/)) &&
      req.method === "POST"
    ) {
      const { id, name } = await json(req);
      if ((id !== null && typeof id !== "string") || typeof name !== "string") {
        return new Response(
          "body must be { id: string | null, name: string }",
          {
            status: 400,
          },
        );
      }
      return Response.json(await service.nameVersion(p[0]!, id, name));
    }
    if (
      (p = m(/^\/api\/books\/([^/]+)\/history\/snapshot$/)) &&
      req.method === "POST"
    ) {
      const { reason, overrides } = await json(req);
      if (reason !== "close" && reason !== "before-reload") {
        return new Response("bad snapshot reason", { status: 400 });
      }
      if (
        overrides !== undefined &&
        (overrides === null || typeof overrides !== "object" ||
          Object.values(overrides).some((v) => typeof v !== "string"))
      ) {
        return new Response("overrides must be { path: text }", {
          status: 400,
        });
      }
      return Response.json(
        await service.takeSnapshot(
          p[0]!,
          reason,
          overrides as Record<string, string> | undefined,
        ),
      );
    }
    if (
      (p = m(/^\/api\/books\/([^/]+)\/history\/([^/]+)$/)) &&
      req.method === "GET"
    ) {
      return Response.json(await service.versionFiles(p[0]!, p[1]!));
    }
    if (
      (p = m(/^\/api\/books\/([^/]+)\/history\/([^/]+)\/build$/)) &&
      req.method === "GET"
    ) {
      return Response.json(await service.buildVersion(p[0]!, p[1]!, edition));
    }
    if (
      (p = m(/^\/api\/books\/([^/]+)\/history\/([^/]+)\/restore$/)) &&
      req.method === "POST"
    ) {
      const { scope } = await json(req);
      if (scope === undefined || scope === null) {
        return new Response("body must be { scope }", { status: 400 });
      }
      return Response.json(
        await service.restoreVersion(p[0]!, p[1]!, scope as RestoreScope),
      );
    }

    // An import done in the page: the manuscript and base64 images (§7.9).
    if ((p = m(/^\/api\/books\/([^/]+)\/import$/)) && req.method === "POST") {
      const body = await json(req);
      if (
        typeof body.manuscript !== "string" || body.images === null ||
        typeof body.images !== "object"
      ) {
        return new Response(
          "body must be { manuscript: string, images: {path: base64} }",
          { status: 400 },
        );
      }
      const images: Record<string, Uint8Array> = {};
      for (const [path, b64] of Object.entries(body.images)) {
        if (typeof b64 !== "string") {
          return new Response("bad image", { status: 400 });
        }
        images[path] = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      }
      const meta = await template(body.theme, body.locale);
      if (meta instanceof Response) return meta;
      const made = await service.importBook(
        p[0]!,
        meta,
        { manuscript: body.manuscript, images },
      );
      return made
        ? Response.json({ ok: true }, { status: 201 })
        : new Response("book already exists", { status: 409 });
    }

    // The unnamed edition's metadata and a named edition's: same handlers.
    if (
      (p = m(/^\/api\/books\/([^/]+)\/metadata$/)) ||
      (p = m(/^\/api\/books\/([^/]+)\/editions\/([^/]+)\/metadata$/))
    ) {
      const [book, ed = null] = p;
      if (req.method === "GET") {
        return Response.json(await service.metadata(book!, ed));
      }
      if (req.method === "POST") {
        const { sections } = await json(req);
        if (
          sections === null || typeof sections !== "object" ||
          Array.isArray(sections)
        ) {
          return new Response("body must be { sections: object }", {
            status: 400,
          });
        }
        return Response.json({
          ok: true,
          ...await service.saveMetadata(book!, ed, sections),
        });
      }
    }

    if ((p = m(/^\/api\/books\/([^/]+)\/dictionary$/))) {
      if (req.method === "GET") {
        return Response.json({ words: await service.dictionary(p[0]!) });
      }
      if (req.method === "POST") {
        const { word } = await json(req);
        if (typeof word !== "string") {
          return new Response("body must be { word: string }", { status: 400 });
        }
        return Response.json({ words: await service.addWord(p[0]!, word) });
      }
    }

    // An image added from the page: the file's bytes as the body.
    if ((p = m(/^\/api\/books\/([^/]+)\/images$/))) {
      if (req.method === "GET") {
        return Response.json({ images: await service.images(p[0]!) });
      }
      if (req.method === "POST") {
        const filename = url.searchParams.get("filename");
        if (!filename) {
          return new Response("filename query required", { status: 400 });
        }
        return Response.json(
          await service.addImage(
            p[0]!,
            filename,
            new Uint8Array(await req.arrayBuffer()),
            url.searchParams.get("slug") ?? undefined,
          ),
          { status: 201 },
        );
      }
    }

    if ((p = m(/^\/api\/books\/([^/]+)\/editions$/))) {
      if (req.method === "GET") {
        return Response.json({ editions: await service.editions(p[0]!) });
      }
      if (req.method === "POST") {
        const { slug, from } = await json(req);
        if (typeof slug !== "string") {
          return new Response("bad edition slug", { status: 400 });
        }
        // "default" names the unnamed edition here, as in the rename route.
        await service.createEdition(
          p[0]!,
          slug,
          typeof from === "string" && from !== "default" ? from : null,
        );
        return Response.json({ ok: true }, { status: 201 });
      }
    }

    if (
      (p = m(/^\/api\/books\/([^/]+)\/editions\/([^/]+)$/)) &&
      req.method === "DELETE"
    ) {
      await service.deleteEdition(p[0]!, p[1]!);
      return Response.json({ ok: true });
    }

    if (
      (p = m(/^\/api\/books\/([^/]+)\/editions\/([^/]+)\/rename$/)) &&
      req.method === "POST"
    ) {
      const body = await json(req);
      if (p[1] === "default") {
        if (typeof body.name !== "string") {
          return new Response("body must be { name: string }", { status: 400 });
        }
        await service.renameDefault(p[0]!, body.name);
      } else {
        if (typeof body.slug !== "string") {
          return new Response("bad edition slug", { status: 400 });
        }
        await service.renameEdition(p[0]!, p[1]!, body.slug);
      }
      return Response.json({ ok: true });
    }

    if ((p = m(/^\/api\/books\/([^/]+)\/export(?:\/([^/]+))?$/))) {
      const [book, file] = p;
      if (!safeName(book!) || (edition !== null && !safeName(edition))) {
        return new Response("bad path", { status: 400 });
      }
      if (file && req.method === "GET") {
        if (!safeName(file)) return new Response("bad path", { status: 400 });
        const data = await service.store.read(exportPath(book!, edition, file));
        return data
          ? new Response(data, {
            headers: { "content-type": contentType(file) },
          })
          : new Response("not found", { status: 404 });
      }
    }

    if ((p = m(/^\/api\/books\/([^/]+)\/epub$/)) && req.method === "POST") {
      if (!safeName(p[0]!) || (edition !== null && !safeName(edition))) {
        return new Response("bad path", { status: 400 });
      }
      return handleEpub(p[0]!, edition);
    }

    if (
      (p = m(/^\/books\/([^/]+)\/images\/([^/]+)$/)) && req.method === "GET"
    ) {
      // The name as written in the URL (`Orchard%201943.png`).
      let name: string;
      try {
        name = decodeURIComponent(p[1]!);
      } catch {
        return new Response("bad path", { status: 400 });
      }
      const data = await service.image(p[0]!, name);
      return data === null
        ? new Response("not found", { status: 404 })
        : new Response(data, {
          headers: { "content-type": contentType(name) },
        });
    }

    return new Response("not found", { status: 404 });
  }

  async function handleRequest(req: Request): Promise<Response> {
    try {
      return await route(req);
    } catch (err) {
      if (err instanceof ServiceError) {
        return new Response(err.message, { status: err.status });
      }
      if (err instanceof NotFoundError) {
        return new Response(err.message, { status: 404 });
      }
      return new Response(String(err), { status: 500 });
    }
  }

  const server = Deno.serve(
    { port: opts.port ?? 8000, onListen: () => {} },
    handleRequest,
  );

  return {
    port: server.addr.port,
    async stop() {
      await service.stop();
      await server.shutdown();
    },
  };
}

if (import.meta.main) {
  const running = await startServer({ port: defaultPort() });
  console.log(`wynkyn dev server → http://localhost:${running.port}/`);
}
