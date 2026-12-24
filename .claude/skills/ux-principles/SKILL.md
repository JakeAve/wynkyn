---
name: ux-principles
description: Use when designing or changing how the editor behaves for its user — adding a control, mode, panel section, flow, shortcut, status or error message, click-to-style behaviour, wording — or when judging whether a feature belongs in the UI at all and in which column. Read it before touching web/src/config-panel.ts, panel-*.ts, preview.ts, the mode handling in app.ts, or spec §7, and before proposing UI from another book-making tool.
---

# UX principles

## Who it is for

A hobby binder making a book or two, who does not know CSS and should not need
to. Plain words ("Space between paragraphs"), steppers and toggles, raw CSS only
behind "Any CSS property…" in Add a setting and in the Style file, set apart at
the foot of the nav. The panel never hides power — it
orders it.

## The book is the interface

- Clicking anything in the preview is the main way in. In **Style** it opens
  that element's styles in the middle column; in **Write** it moves the cursor
  to the element's source line. Page furniture has no source line, so a click on
  it always opens its style. Hover outlines only what a click would style.
- You style a rule, not a page: a change applies to every chapter title, every
  pullquote. So every control says where it applies — "On N pages" — and
  hovering that label outlines every match.
- The preview is not an approximation. It is the same Paged.js layout the
  export prints, so anything shown must be true on paper.

## Three columns, one rule

**Left is where you are, middle is what you're changing, right is the
result.** The mode switch (Write ⌘1, Style ⌘2, Publish ⌘3; ⌘, also opens Style)
picks all three, and the mode persists across reloads. ⌘K opens the command
palette in any mode: commands, sentinels, chapters, pages and styles in one
list, and a pick that lives in another mode switches there first; one that
can't run now shows dimmed.

| Mode | Left | Middle | Right |
| --- | --- | --- | --- |
| Write | outline | BML editor | preview |
| Style | groups of book parts | the chosen book part's style entries | preview |
| Publish | print and e-book rows | page setup and exports | the first signature as it prints |

Tabs and lists are for what you cannot click on. Contents toggles from the
toolbar (⌘\); in Write the pages hide with ⌘. alone, no button (Style and
Publish always show them); both persist; gutters
drag. The write pane and the pages pane each expand from their header's
top-right corner (⌘⇧↩, esc returns), per mode. A hidden preview still lays out,
since Paged.js paginates by measuring.

## Terms

Style mode's nouns, largest first. Use these words in code, specs, skills and
talk; the UI shows the names, not the nouns.

| Term | What it is | Examples | Code |
| --- | --- | --- | --- |
| **Group** | A heading in the style nav | Front matter, Body, Back matter, Page furniture | `BookPart.group` |
| **Book part** | A nav row; the middle column shows one | Title page, Body text, Chapter opener | `BookPart` |
| **Style entry** | One styled thing: a metadata path and the selector it renders to; a row of its book part's outline | Title, Subtitle, Author, Paragraph, Drop cap | `StyleEntry` |
| **Facet** or **setting** | One or more CSS properties on a style entry, edited together with their controls | Size, Letter spacing, Columns (count, gap, rule) | `facets.ts` |

- Always "book part", never "part" alone: **Part** is also the book's own
  division (`{part}`, "Part One"), and "Part opener" is a book part.
- "Styles here" chips and "On N pages" name and count style entries.
- Facets: a style entry has a kind (block, span, row, page) that picks its
  featured settings; any setting the book sets also shows. "Add a setting" lists
  the fitting rest. One table (`web/src/facets.ts`) describes every facet, so a
  new property is a row in it, not a new control in `panel-parts.ts`.

## The file stays the truth

- `manuscript.md` and `metadata.json` on disk are the only state. The panel is
  a view of the JSON: it never drops a key it doesn't understand and never
  converts a unit silently (steppers keep pt/em/mm; step 0.5 pt, 0.05 em, 1 mm).
- Edits land on disk debounced; the live loop pushes the result back. Versions
  are tagged: a client ignores what it already reflects, reloads silently when
  it has no unsaved edits, otherwise shows the changed-on-disk banner (Reload /
  Keep mine). A save on a stale version is refused (409), never merged.
- The pages may run ahead of the save (built from the editor's text), but the
  file's build is the authority: it alone settles Print and Publish, and when
  it differs it replaces the pages and the footer says so. Nothing is marked
  while typing; a page is tabbed "Not saved" only when its save failed, was
  refused, is offline or went unconfirmed for about 3 s (spec §6).
- Inherited values show greyed with their source; edited values carry a dot; a
  per-view Reset clears only that view's keys, a row's Reset only that entry's.

## Taste

- One visible setting beats an invisible default. A book part's closed rows show
  no controls, so each states its values in words instead ("12 pt, centered",
  "Follows Part rows").
- Two controls for two stored values; never a third that restates them (the
  "setup" dropdown was cut for this).
- Derived facts are shown, not editable: the imposition summary, where page
  numbers are dropped, "Used by" chips on a font.
- Status text is short and says what to do next ("Server restarted — reload").
- Print waits for Publish's page check rather than surprise: "Checking pages…
  640 of 1,780" with "You can print when every page has been checked.", then,
  with problems, "2 pages to check before you print." and "Show page 412" in
  the pages' footer. Problems never disable Print; the binder decides.
- A number that may still change says so: while the chapters before a page
  are laid again its folio and running head dim; opened mid-book before they
  were ever laid, its folio is "–" and its running head is blank. The text
  itself never dims for this. The pages' footer reads "Page 391" with no "of
  M" until every chapter has been laid once (a first build has no M; a
  restyle keeps it), and names the chapter where the folio is "–".
  Progress counts what is set: "Setting type… 212 of 1,780 pages", or on a
  first build, with no page count yet, "1 of 128 chapters".
- Print waits for the book to be set before it checks: "You can print when
  every page is set. EPUB export does not wait." Sheet and signature counts
  say "About 224 sheets in 112 signatures. Final when the book is set." only
  while a first build has no page count.
- Don't copy Vellum or Atticus; they only toggle things on and off. The
  differentiators here are typographic control (TOC leaders, numbering styles,
  furniture placement) presented in plain words.
- Controls live with what they control: a pane carries its own controls in its
  own header; the toolbar holds only what is global.
- Follow the Rubric look (`rubric-design` skill, `design-language.md`); the
  panel never covers the preview.

## Read next

- Spec §7.1 (layout), §7.2–7.6 (tree, editor, sentinel styling, panel,
  preview) — update the section you change in the same diff.
- `web/src/style-catalog.ts` — how a click resolves to a metadata path and
  how parts group; `panel-controls.ts` — the primitives.
