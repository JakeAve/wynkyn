# The web app

`web/` is the browser app. `web/src/app.ts` bundles to `web/app.js`
(gitignored, built per checkout); `web/index.html` holds the DOM;
`web/app.css` is the chrome's stylesheet; its tokens live in `web/tokens.css`
(`rubric-design` skill, `design-language.md`). Paged.js paginates the preview
in a hidden same-origin iframe (`web/frame.html`, bundled from
`web/src/frame/main.ts` to `web/frame.js`) so the app's big document isn't
re-rendered for every page. The editor's text is built for the preview in
a Worker (`web/src/buffer-worker.ts` to `web/buffer-worker.js`, driven by
`buffer-build.ts`) ahead of the save. The rules for adding to
it are in `SKILL.md`, The web app; this is the map.

## Wiring

`app.ts` wires the modules below and owns the mode. One job each beside it:

| Module | Job |
| --- | --- |
| `library.ts` | `connect()`: the dev server, or with none the folder / browser-storage choice (remembered in localStorage `library`) |
| `switcher.ts` | `installSwitcher`: the crumb (Book / Edition · size) and the book/edition switcher — search, Rename, Delete, New edition, download as zip, Change library |
| `create-book.ts` | `installCreateBook`: Create a new manuscript (import a file or web page, copy in from a folder, start blank), the title and web dialogs; `renderImportNotes` for the footer's import notes |
| `theme-preview.ts` | `ThemePreview`: try a theme with nothing saved, hold pushed builds meanwhile, Apply |
| `text-view.ts` | `installTextView`: the write pane's header — Prose \| Source (`#editor[data-view]`, `setWriteView`, Mod+/), the Aa menu (face, size, dim, page turns) and Spelling; a reader preference in localStorage `text-view`, not the book (`readPrefs` migrates the old `font`/`hide`) |
| `panes.ts` | `installPanes`: the Contents toggle (pins the outline while expanded), Pages hidden by Mod+., and each pane's expand (`#panes.expand-writing` / `expand-pages`, localStorage `expanded:<mode>`); returns what the shortcuts call |
| `shortcuts.ts` | `installShortcuts`: every app shortcut — one command table (ids, sections, default keys), one capture-phase keydown with esc's order (popups, History, Inspect, an expanded pane), and the label pass that writes each `data-command` key into titles, `aria-keyshortcuts` and `kbd`; overrides in localStorage `keys`. The key model (combos, labels, resolve) is pure in `keys.ts` |
| `undo.ts` | `installUndo`: the toolbar's Undo and Redo — the editor's history in Write, `style-undo.ts`'s in Style and Publish; disabled while History is open (`paused`) |
| `style-undo.ts` | Pure undo/redo stacks for style edits: one step per save window over the whole sections a save replaces; app.ts feeds it every metadata save, and an outside metadata change clears it |
| `versions.ts` | `installVersions`: History — the toolbar's menu of versions; a previewed version as a URL state (`?history=<id>`) over the mode, not a fourth `Mode`, its pages through the preview paint path with pushed builds held, and what it changed in place of the editor's left and middle columns (modes locked, nothing editable) until Back to editing; the restore and preview banners, Name version, and the `close` / `before-reload` snapshots |
| `history-view.ts` | `createHistoryView`: History's versions list for the menu (by day, folded thinned runs, edition filter) and what-changed column (style `old → new`, text diffs, Restore menu, Name/Rename) over the `Backend` history methods; pure grouping and labels exported for tests |
| `dom.ts` | `$`, `brief` — the helpers every module shares |

Editor side: `editor.ts` (the CodeMirror pane; `setWriteView` swaps Prose and
Source, `setDim` fades all but the cursor's paragraph or sentence), `prose-model.ts` (pure: how Prose shows each line, folded or shown,
its rubric, kind, stand-in and notes, plus the footer's word count and
chapter) → `prose.ts` (`prose()`, the decorations and margin widgets that draw
it; `setPageTurns` takes `preview.ts`'s `pageTurns` after each layout, and app.ts
calls it), `bml-language.ts`,
`editor-insert.ts` + `snippets.ts` (inserting sentinels), `editor-images.ts`
(dropped/pasted images), `search-panel.ts`, `spelling.ts`, `diagnostics.ts`.
Outline: `tree-data.ts` (pure) → `tree-view.ts`. Storage in the page:
`fs-store.ts`, `book-zip.ts`, `preview-cache.ts` (IndexedDB: each segment's
laid-out pages by content key, plus a manifest per book + edition that
`preview.ts` restores from: the book model plans the pages, and the windowed
view (`preview-view.ts`) fills only the slots near the reader from the store), `web-source.ts` (a web page as an
import source).

## Talking to the book

- `backend.ts` is what the app talks to, and it never knows which it has:
  `httpBackend` (the dev server, HTTP plus a WebSocket for pushed rebuilds) or
  `localBackend` (the same `BookService` run in the page over the author's own
  folder via the File System Access API, or the browser's private storage).
  The hosted site has no server at all (`references/hosted-site.md`).
- `sync.ts` is the client's save state machine for one book and edition: the
  manuscript and metadata queues, debounce, one save in flight per channel,
  retry with backoff, the versions the buffer and panel are based on, the
  conflict hand-off, and `status()`, the one place Saved / Saving / Not saved
  is decided (spec §6). No DOM; `app.ts` adapts it to the toolbar and banners.
- `leave(href)` in `app.ts` is every page switch: it flushes Sync and asks
  before dropping an unsaved edit. Modules get it as a dep.

## Modes and columns

The Write/Style/Publish mode (`setMode` in `app.ts`, persisted) decides the
three columns in `#panes`:

| Mode | Left | Middle | Right |
| --- | --- | --- | --- |
| Write | `#tree` | `#editor` | `#preview` |
| Style | `#style-nav` | `#config-overlay` | `#preview` |
| Publish | `#style-nav` | `#config-overlay` | `#sheet-view` |

The right column is `#pages`: its header, then `#preview` or `#sheet-view`.

`preview.ts`'s `installPreviewClicks` routes a page click to the source line
(Write) or the style (Style), by mode. `style-catalog.ts` maps preview clicks
and book parts to metadata keys; `preview.ts` is only the DOM adapter.

## The style panel

`config-panel.ts` is the panel shell: nav, routing, and `queueSave`, which
hands each edited section to Sync's debounce. The views are built from
`panel-controls.ts` primitives (pure form maths in `config-data.ts`):
`panel-page.ts` (Page and Publish views), `panel-file.ts` (Style file;
`style-json.ts` decides what may save), `panel-fonts.ts` (with
`font-picker.ts`, `fonts-list.ts`), `panel-parts.ts` (Book parts: an
outline of style entries, one open, its closed rows' words from
`style-summary.ts` and Reset from `style-reset.ts`, both pure), `panel-furniture.ts` (page numbers and running heads),
`panel-themes.ts` (the Theme view's cards). An undo or outside change rebuilds
the view, so what must outlive that (the open row, settings added but not
filled in) is in `PanelContext.rows`, which `createConfigPanel` holds.

The Publish view is grouped Binding / PDF / E-book:

- **Binding** — the binding setup, whose first signature it draws with
  `server/imposition.ts`, and its Print sheets button (`print.ts`), which
  imposes the live preview's pages onto sheet-sized print layers and opens the
  browser's print dialog.
- **PDF** — Print pages: the preview's pages at the page size.
- Both Print buttons wait for `page-check.ts` (`installPageCheck`, wired in
  `app.ts`): opening Publish fills every owed page off screen and runs its
  checks (`BookModel.unchecked`), so the problems are complete first.
- **E-book** — Export EPUB (`POST /api/books/<book>/epub`, the same
  `exportEpub` as `bml epub`; in-page on the hosted site).

No print export runs on the server; sheet PDFs and proofs on disk are
`bml export`'s.

## History

A preview click into Style leaves no history entry; two jumps push one so
Back returns: Write's footer Go to style (`goToStyle`, back to the line the
writer left) and Paper's "Change in Style" in Publish (`toStyle`, back to
Publish). `installHistory` restores mode, view and line on Back/Forward.
