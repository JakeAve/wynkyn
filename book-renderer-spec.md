# Book Markup & Renderer — Master Specification and Build Plan

**Status:** Draft v1 — single source of truth for a fresh repository. This
document is self-contained: a reader with no prior context on this project
should be able to build the whole system from it.

---

## 0. Vision

A completely web-based book editing and printing application for hand-bound and
independently produced books. A user takes a plain manuscript and marks it up in
**BML** (Book Markup Language, specified in full in §3) — a plain-text,
semantic, renderer-agnostic notation. The application then:

1. Lets the user edit BML in a browser, with live syntax awareness and a project
   tree reflecting document structure.
2. Renders a live, print-accurate preview — odd/even page spreads exactly as
   they will appear on paper, accounting for trim size, margins, page numbers,
   running headers, columns, verses, table of contents, and every other
   layout-affecting feature.
3. Lets the user style every sentinel (semantic markup element) with a CSS-like
   cascading system — by type, by slug, by sibling position — without leaving
   the browser or hand-editing JSON.
4. Produces a final, print-ready, imposed output: pages arranged onto physical
   sheets according to a chosen signature size (folios per signature), ready to
   be printed, cut, folded, and hand-bound.

Two concerns are permanently separated, by design of BML itself: **what the
content is** (BML, semantic) and **how it looks** (metadata.json + the styling
UI, presentational). Nothing in BML ever expresses a font, color, size, or page
break.

---

## 1. Repository Structure

This is a fresh repository, built entirely from this specification. Nothing is
carried over from any prior codebase. Deno is the runtime for the whole backend.
Target module layout:

```
parser/
  types.ts            — BmlDocument tree types (see §5.1)
  parser.ts           — parse(source: string): BmlDocument
  parser_test.ts       — unit tests covering the full BML grammar, one case per construct in §3

metadata/
  types.ts            — Metadata schema types (see §4)
  loader.ts           — loadMetadata(bookDir): Promise<Metadata | null>
  upgrade.ts          — on-load schema upgrades for books written against an older shape
  page-setup.ts       — page/sheet geometry and the named setups (see §4.3); shared with web/
  css-generator.ts     — generatePagedCSS / generateDomCSS / generateFontLinks (see §5.2)
  css-generator_test.ts

renderer/
  render.ts            — render(doc: BmlDocument, opts): string (BML tree → HTML)
  base.css             — base structural CSS (page box, typography resets), independent of any book's metadata.json

server/
  dev-server.ts        — Deno live dev server: watches manuscript.md/metadata.json, re-renders, pushes updates over a WebSocket (see §6)
  print-export.ts      — imposes the paginated book onto physical sheets and produces the print-ready file (see §7.7)
  epub-export.ts       — the same render split into chapter files and zipped as an EPUB 3 (see §7.8)

web/
  ...                  — browser app: project tree, CodeMirror editor, preview pane, configuration panels (see §7)

books/
  common-sense/
    manuscript.md        — full BML source
    metadata.json        — full styling config
    images/              — image files referenced by {illustration:} and {dropcap | image:} slugs
  great-gatsby/
    manuscript.md
    metadata.json
    images/
```

Two validation books (`common-sense`, `great-gatsby`) are authored as part of
Plan 0 (§9) specifically to exercise the full BML grammar and metadata schema
end to end — they are test fixtures as much as they are content.

---

## 2. Workflow

A user takes a plain manuscript and manually converts it into a BML-compliant
document (§3). The user previews their book layout identical to how it will
appear in print. Once the document is ready, the user prints using a specified
number of folios per signature. The "sheet" and "page" are not necessarily 1:1 —
how many book pages fit on each sheet side is derived from the sheet and
book-page dimensions (§7.7). A 4.25in × 7in book page quarters US Legal and
prints 4-up (8 book pages per duplex sheet); a 5.5in × 8.5in page on the same
sheet prints 2-up (4 book pages per sheet). The sheet is then folded whole —
once (folio), twice (quarto) or three times (octavo) — or cut into pieces that
are each folded once, or cut into loose leaves (§7.7 `fold`). Every folded piece
is made of **folios** — 2 leaves, 4 book pages — and folios nest inside one
another to form signatures. These are the binding styles in scope (see §8,
Non-Goals).

---

## 3. The BML Language Specification (v0.8)

### 3.1 Philosophy

BML is a plain-text semantic markup language designed for book manuscripts,
particularly for hand-bound and independently produced books. It separates
**what something is** from **how it looks**. Font size, color, page dimensions,
and typographic style are never expressed in BML. Those decisions belong to the
rendering layer.

BML is:

- Human-readable without any tooling
- Renderer-agnostic
- Stable under reordering
- Purely semantic — no visual or layout information

BML is not:

- A typesetting language
- A replacement for InDesign, LaTeX, or similar tools
- A format for expressing design decisions

### 3.2 Core Syntax Rules

#### 3.2.1 Comments

Lines beginning with `%%` are comments. They are stripped entirely from all
output and never appear in the final product. Comments may appear anywhere in
the document.

```
%%  This is a comment — never printed
%%  ─────────────────────────────────
%%  Use for notes, reminders, instructions to compositors
```

#### 3.2.2 Sentinels

Sentinels are semantic markers enclosed in curly braces. They declare the nature
of the content that follows. They never appear in the final output.

```
{sentinel}
{sentinel: slug}
{sentinel: slug | key: value | key: value}
```

The first colon separates the sentinel name from its slug. Pipes separate
additional key-value pairs. Colons within a pair separate key from value. The
slug is a special case of the first positional value — it has no key name.

#### 3.2.3 Open and Closed Sentinels

Every sentinel takes one of four closing forms.

**Paragraph (implicit close)** — the sentinel applies to exactly one paragraph
of content. No closing tag. The association ends at the next blank line or the
next sentinel, whichever comes first. A paragraph is the unit here, not a
physical line: content may wrap across several source lines (as in the
`{rights}` example in §3.4.3) and remains one paragraph until a blank line or
sentinel ends it.

```
{title}
The Orchard at the End of the Road
```

`{title}`, `{subtitle}`, `{short-title}`, `{author}`, `{dropcap}`,
`{attribution}`, and similar component sentinels all close this way.

**Structural (nesting close)** — `{matter:}`, `{part:}`, and `{chapter:}`
organize the document itself rather than marking a single piece of content, so
they never take a closing tag at all — not even an implicit one at the next
blank line. Instead, closing follows from BML's one structural nesting
relationship: **a `{chapter:}` may nest inside a `{part:}`.** Nothing else nests
inside anything else — `{matter:}` never contains a `{part:}` or `{chapter:}`,
and a `{part:}` never contains another `{part:}`.

The rule: **opening a structural sentinel closes any currently-open structural
sentinel, unless that open sentinel is a `{part:}` and the incoming one is a
`{chapter:}`** (the one legal nesting case). Concretely:

- `{chapter:}` closes an open `{chapter:}` or `{matter:}`, but leaves an open
  `{part:}` untouched — the chapter nests inside it.
- `{part:}` closes an open `{part:}`, `{chapter:}`, or `{matter:}` — nothing can
  hold a part open across it.
- `{matter:}` closes an open `{matter:}`, `{part:}`, or `{chapter:}` — matter
  marks a new top-level zone (front matter, body matter, back matter), so
  nothing carries over into it.

A structural sentinel stays open — through paragraphs, blank lines, dropcaps,
epigraphs, illustrations, and any other non-structural content — until one of
its closers begins. This is the rule referenced throughout §§3.4–3.6 as "ends at
the next \_\_\_."

**Block (explicit close)** — the sentinel wraps multiple paragraphs of
non-structural content. A closing tag is required. Blank lines within the block
are preserved.

```
{sidebar}
A note on apple varieties in this region.

They were primarily cultivated in the eastern valleys.
{/sidebar}
```

`{sidebar}`, `{pullquote}`, `{quote}`, `{poem}`, `{columns:}`, `{is:}`,
`{verses:}`, and multi-paragraph `{epigraph}` all close this way.

**Inline (in-prose)** — the sentinel sits inside a line of prose rather than on
a line of its own. Inline sentinels come in two kinds:

- **Wrapping** — encloses a span of text and requires a closing tag:
  `{em}the Queen Mary{/em}`. The span must open and close within the same
  paragraph.
- **Point** — marks a single position, has no content, and never takes a closing
  tag: `{footnote: slug}`, `{ref: slug}`.

See §3.2.7 for emphasis, §3.6.8 for footnotes, and §3.7 for cross-references.

**Rule:** structural sentinels (matter, part, chapter) never take a closing tag,
under any circumstances. Block sentinels require the closing tag when the
content spans more than one paragraph; for single-paragraph content the closing
tag may be omitted. If no closing tag is present, the block ends at the next
blank line or sentinel, exactly like an implicit close — a forgotten closing tag
is not an error, but the content after the first paragraph falls outside the
block (the same failure mode as an unclosed element in HTML).

**Nesting of blocks.** Three rules govern what may appear inside a block
sentinel:

1. **Blocks nest properly.** A block opened inside another block must close
   before it — last opened, first closed. Overlapping blocks are not legal.
2. **No same-type direct nesting.** A `{sidebar}` may not contain a `{sidebar}`.
   `{is:}` blocks of _different_ classes may nest, since each closing tag names
   its class.
3. **Structure trumps blocks.** Paragraph and inline sentinels may appear inside
   any block. Structural sentinels may not — an opening `{matter:}`, `{part:}`,
   or `{chapter:}`, or the end of the document, implicitly closes every open
   block.

```
{columns: 2}
{verses: psalm-19}
The heavens declare the glory of God;
and the firmament sheweth his handywork.
{/verses}
{/columns}
```

#### 3.2.4 Slugs

A slug is a stable short identifier attached to a sentinel. It is used for
navigation, cross-referencing, and tooling.

Slugs:

- Are lowercase only
- Use hyphens, not underscores
- Are drawn from the content where possible
- Are three words maximum
- Never appear in the final output
- Remain stable even if the associated title or content changes
- Are not required to be unique — the same slug may appear on multiple sentinels

Uniqueness is left to the author, and slugs deliberately blur the line between
classes and ids. A recurring slug groups sentinels so they can be styled alike —
`{is: handwritten-letter}` on every letter in the book. A one-off slug singles
one out — `{is: handwritten-letter-charles}` for the letter that needs its own
treatment. Cross-references (`{ref:}`) and footnote matching
(`{footnote:}`/`{note:}`) are only reliable when the slug they point at is
unique; when a slug is duplicated, tools resolve to the first matching
occurrence.

```
{chapter: thaw}
{part: frost}
{illustration: orchard-1943}
```

#### 3.2.5 Prose Content

All content not enclosed in sentinels and not beginning with `%%` is treated as
manuscript prose and flows to the output. Blank lines between paragraphs are
standard paragraph breaks.

#### 3.2.6 Line Breaks

A hard line break within a paragraph — ending a line without starting a new
paragraph — is marked with `\` at the end of the line.

```
{epigraph}
The water does not ask\
where it is going.
```

Use for poetry, addresses, epigraphs that span multiple lines, and any content
where the line ending is part of the meaning.

#### 3.2.7 Emphasis

`{em}` marks a span of prose as emphasized. It is a wrapping inline sentinel
(§3.2.3): it sits inside the paragraph and requires a closing tag. Use it for
stressed words, thoughts, foreign phrases, titles of works, ship names —
anywhere the manuscript itself carries the distinction, whatever the renderer's
visual treatment turns out to be (conventionally italics, but that is a
rendering decision).

```
She had never seen the {em}Queen Mary{/em} at dock, and she
never would. {em}Never{/em}, she thought, was a long word.
```

An `{em}` span must open and close within the same paragraph.

#### 3.2.8 Escapes

A backslash removes the markup meaning of what follows it. The backslash itself
never appears in the output.

- `\{` — a literal opening brace in prose.
- `\` at the start of a line strips the markup meaning of the line's leading
  characters — use it when a line would otherwise be read as a list item or a
  comment: `\- not a list item`, `\1943. It was a hard year.`,
  `\%% not a comment`.
- `\\` at the end of a line — a literal backslash, not a hard line break
  (§3.2.6).

#### 3.2.9 Edition Spans (EXPERIMENTAL)

> **EXPERIMENTAL.** `{only}` may change or be removed in a later version. No
> other sentinel, and nothing outside `{only}` handling, depends on it.

`{only}` gates a run of whole blocks to some of the book's editions (§4.1). Its
edition list is the slug plus any further pipe-separated names; the default
edition's token is always `default`, whatever its display name, and a named
edition's token is its slug.

```
{only: pocket | default}
Appears in the pocket and default editions, not in large-print.
{/only}
```

- Building an edition keeps the content of spans that list its token and drops
  the rest. The `{only}` and `{/only}` lines are never output, and line numbers
  never shift: tag lines and dropped content read as blank lines.
- With no edition chosen (`bml check`), every span's content is parsed.
  `bml check` prints a `file:line: experimental: {only}` note per span to
  stderr; the notes never change its exit code.
- `{only}` must open outside any block and outside another `{only}`, must be
  closed by `{/only}`, and must name at least one edition. A token no edition of
  the book answers to is a diagnostic.
- Renaming a named edition rewrites its token in every `{only}` opening line of
  `manuscript.md`; nothing else in the manuscript changes.

### 3.3 Document Structure

A BML document is divided into three implicit sections — front matter, body
matter, and back matter — determined entirely by the sentinel types present. No
section marker or comment header is required.

**Front matter** is the sequence of `{matter:}` blocks at the opening of the
document (half-title, title-page, copyright, dedication, epigraph, toc,
foreword, preface, introduction).

**Body matter** begins at the first `{part:}` or `{chapter:}` sentinel.

**Back matter** begins at the first `{matter:}` sentinel following body matter
(appendix, bibliography, index, colophon).

A consequence, accepted deliberately: `{matter:}` blocks cannot appear in the
middle of body matter. The first `{matter:}` after a `{part:}` or `{chapter:}`
always begins back matter. Mid-book material — an interlude, a photo insert, a
note between parts — should be expressed as a chapter or an `{is:}` block
instead.

Authors may use decorative comments as visual landmarks in long manuscripts, but
these carry no structural meaning.

### 3.4 Front Matter

Front matter pages are declared with `{matter: type}`. Each matter block
contains sentinels for its semantic components. Content appears on the line
immediately following its sentinel. Per the structural closing rule (§3.2.3), a
matter block is closed by the next `{matter:}`, `{part:}`, or `{chapter:}`
sentinel, whichever comes first.

Following Chicago, every matter section, every part and the first body page open
on a recto (`break-before: right` in `renderer/base.css`, a blank verso inserted
when needed), so odd folios fall on rectos. Two exceptions: the copyright page
is the title page's verso, and the colophon is not forced to a recto because
print imposition pins it to the last page of the last signature (§7.7). Chapters
open on a new page of either hand unless a book says otherwise. Display pages
(half-title, title page, copyright, dedication, epigraph, colophon) are held to
one page; what doesn't fit is cut, not run on (§4.16).

#### 3.4.1 Half-Title Page

The recto page preceding the full title page. Traditionally contains the title
only, sometimes a series name.

```
{matter: half-title}
{title}
The Orchard at the End of the Road
```

#### 3.4.2 Title Page

```
{matter: title-page}
{title}
The Orchard at the End of the Road
{subtitle}
A Novel
{author}
Jane Ellory
{publisher}
Thornfield Press
{publisher-location}
Edinburgh
{year}
2024
```

The renderer gathers `{publisher}`, `{publisher-location}` and `{year}` into one
`imprint` block after the rest of the title page, keeping their source order;
`title-page.imprint` styles it (§4.5).

For multiple authors, repeat `{author}`:

```
{author}
Jane Ellory
{author}
Thomas Vane
```

For edited or translated works:

```
{editor}
Marcus Holt
{translator}
Sofia Bergmann
```

For series:

```
{series}
The Voronin Novels
{series-number}
2
```

#### 3.4.3 Copyright Page

```
{matter: copyright}
{copyright-line}
© 2024 Jane Ellory
{edition}
First edition, 2024
{rights}
All rights reserved. No part of this publication may be reproduced
without prior written permission of the publisher.
{isbn}
978-0-000-00000-0
{printer}
Printed and bound by hand in Edinburgh
%%  Add CIP data here if seeking library distribution
```

The copyright page sits at the foot of its text block by default, as is
conventional. `"justify-content"` on the `copyright` section moves it:
`"flex-start"` (top), `"center"` (middle) or `"flex-end"` (bottom, the default).
The style panel's Copyright part sets it as "On the page".

#### 3.4.4 Dedication

```
{matter: dedication}
For my father, who kept the trees.
```

#### 3.4.5 Epigraph (Book-Level)

A quotation placed before the body of the book, distinct from chapter epigraphs.

```
{matter: epigraph}
{epigraph}
The orchard does not grieve the winter.
{attribution}
— Anna Voronin, 1932
```

#### 3.4.6 Table of Contents

```
{matter: toc}
{title}
Contents
```

When the block holds nothing but a `{title}`, the renderer generates the
contents from the document tree (§4.10 item 10): front matter that has a
`{title}` (except the display pages — half-title, title page, copyright,
dedication, epigraph, and the contents itself), every part and chapter with its
number when `numbering` shows one and its `{subtitle}` if present, level-1
headings that carry a slug when metadata `toc.headings` is `true` (§4.11), and
back matter that has a `{title}` (except the colophon, §3.7). An untitled
chapter lists as its number alone, or its slug if numbers are off. A part or
chapter with a `{short-title}` (§3.5.9) is listed by it. Page numbers come from
the page map (§4.7); front- and back-matter rows use their zone's page-number
style (§4.7), so a preface shows `v`.

Any prose inside the block replaces the generated list and is rendered verbatim
— the manual fallback for one-off layouts.

#### 3.4.7 Foreword, Preface, Introduction

Prose sections. The section title uses the `{title}` sentinel; the flowing prose
content follows.

```
{matter: foreword}
{title}
Foreword

{matter: preface}
{title}
Preface

{matter: introduction}
{title}
Introduction
```

### 3.5 Body Matter

#### 3.5.1 Parts

A part groups multiple chapters under a common heading. The slug is the stable
identifier. The title is given with the `{title}` sentinel; `{subtitle}` is
available too. Rendering decides whether to number parts and in what style. Per
the structural closing rule (§3.2.3), a part is closed by the next `{part:}` or
`{matter:}` sentinel — a `{chapter:}` never closes it, since chapters nest
inside parts.

```
{part: frost}
{title}
Before the Frost
```

Parts with a subtitle:

```
{part: frost}
{title}
Book One
{subtitle}
Before the Frost
```

#### 3.5.2 Chapters

The slug is the stable identifier. The title is given with the `{title}`
sentinel; `{subtitle}` is available too. Rendering decides whether to number
chapters and in what style. Per the structural closing rule (§3.2.3), a chapter
is closed by the next `{chapter:}`, `{part:}`, or `{matter:}` sentinel.

```
{chapter: thaw}
{title}
The First Thaw
```

Untitled chapters omit `{title}` entirely:

```
{chapter: crossing}
```

#### 3.5.3 Headings

For titled sections within a chapter. A heading never opens a chapter or matter
block — it subdivides the chapter it appears in. (Named sections like a Preface
or Acknowledgements are matter blocks, not headings — see §3.4.7.) Two levels
are available.

```
{chapter: letters}
{title}
The Letters

{heading}
Spring, 1943

{subheading}
The First Letter
```

A slug is optional:

```
{heading: spring-1943}
Spring, 1943
```

#### 3.5.4 Drop Caps and Initials

Placed immediately before the opening paragraph of a chapter or section. Applies
to the first letter of the following paragraph only.

```
{chapter: thaw}
{title}
The First Thaw

{dropcap}
The morning came slowly, the way mornings do in late February...
```

For an ornamental initial as an image rather than a typeset character:

```
{dropcap | image: initial-T}
The morning came slowly...
```

#### 3.5.5 Epigraphs (Chapter-Level)

A quotation opening a chapter. Placed after the chapter title, before the first
paragraph. An epigraph, here or book-level, is set as a block as wide as its
longest line and centred; `"epigraph": { "margin-left": … }` overrides that.

```
{chapter: river}
{title}
What the River Said

{epigraph}
The water does not ask where it is going.
{attribution}
— Old Voronin proverb

{dropcap}
It rained for six days after the funeral...
```

Multi-line epigraphs use the line break marker:

```
{epigraph}
The water does not ask\
where it is going.
{attribution}
— Old Voronin proverb
```

#### 3.5.6 Breaks

`{break}` marks a deliberate discontinuity within a chapter without beginning a
new chapter — a shift in time, location, point of view, or mood. A blank line
alone is ambiguous and must not be used for breaks. The renderer decides the
visual treatment — blank space, asterisks, an ornament, etc.

Bare `{break}` is the common case. An optional slug names a kind of break, so
that different kinds can carry different treatments:

```
She did not look back at the house.

{break}

The train left at quarter past six.

{break: passage-of-years}

By the time the orchard bloomed again, the town had a new name.
```

#### 3.5.7 Verses

Used for versed texts such as scripture. The sentinel declares the block; the
parser assigns verse numbers automatically, one number per paragraph. The
renderer decides how verse numbers are displayed.

```
{verses: genesis-1}
In the beginning God created the heaven and the earth.

And the earth was without form, and void; and darkness was
upon the face of the deep.

And God said, Let there be light: and there was light.
{/verses}
```

For passages that begin mid-chapter, declare the starting verse number:

```
{verses: genesis-1 | start: 3}
And God said, Let there be light: and there was light.
{/verses}
```

A `{dropcap}` may open a verse, for an illuminated initial on the first verse of
a chapter. As printed Bibles do, that verse sets no number; the count still
includes it. `numbering.verses.show.dropcap: true` prints it (§4.7).

#### 3.5.8 Poems

For poetry set within the text — a poem a character recites, song lyrics, an
inscription in verse. Unlike `{verses:}`, nothing is numbered. Each paragraph is
a stanza; line endings within a stanza use the line break marker (§3.2.6). An
`{attribution}` may follow the poem.

```
{poem}
The apples fall\
in ordered rows.

The winter comes\
to count them all.
{/poem}
{attribution}
— from Anna's notebook
```

#### 3.5.9 Short Titles

A part or chapter may carry a `{short-title}`: the conventional name used where
the full one is too long, such as "1 Nephi" for "The First Book of Nephi" or
"Genesis" for "The First Book of Moses, Called Genesis". Like `{title}`, it
takes one paragraph, read as plain text. It may stand anywhere directly in the
part or chapter, not inside another block; the first one counts.

```
{part: 1-nephi}
{title}
The First Book of Nephi
{subtitle}
His Reign and Ministry
{short-title}
1 Nephi
```

It prints nothing where it stands and has no effect on layout: the opener sets
exactly as it would without it. It replaces `{title}` in:

- running heads: `chapter-title`, `part-title` and the `{part}` token (§4.8);
- the generated table of contents (§3.4.6), the e-book's navigation and the text
  of an e-book `{ref}` (§7.8). A listed `{subtitle}` still follows it.

Everywhere else, `{title}` is used. A block without a `{short-title}` behaves as
if its short title were its title. A `{short-title}` in a block with no
`{title}`, or in a `{matter:}` block, is ignored (it still prints nothing), and
`bml check` reports it.

### 3.6 Special Blocks

#### 3.6.1 Illustrations

The slug identifies the image file. The caption is manuscript content on the
line following the sentinel. Placement is a metadata hint to the renderer.

```
{illustration: orchard-1943 | placement: full-page}
The Orchard, circa 1943

{illustration: portrait-anna | placement: inline}
Anna Voronin at the farm, undated

{illustration: map-district | placement: half-page}
The Voronin district, showing field boundaries
```

Valid placement values: `inline`, `half-page`, `full-page`, `full-spread`,
`margin`

`full-page` makes the illustration a plate: it goes on a page of its own right
after the page where its sentinel falls, centred in the text block and shrunk to
fit, with no running head or folio. The text keeps filling whole pages around
it, even when that splits a paragraph across the plate (`renderer/plates.js`).

If no placement is specified, the renderer decides:

```
{illustration: orchard-1943}
The Orchard, circa 1943
```

#### 3.6.2 Sidebars

```
{sidebar}
A brief aside that fits in one paragraph.

{sidebar}
A longer aside spanning multiple paragraphs.

The second paragraph continues here.
{/sidebar}
```

#### 3.6.3 Pull Quotes

A pull quote repeats a phrase from the surrounding prose as a decorative
element. The text also remains in the running prose; the renderer decides where
and how the pulled copy is displayed.

```
{pullquote}
The orchard remembers what the house has forgotten.
```

#### 3.6.4 Block Quotations

A quotation set off from the running prose — an extract from a letter, a cited
passage, a recited speech. Unlike a pull quote, the quotation is part of the
text, not a decorative repetition; unlike an epigraph, it may appear anywhere in
the prose. An `{attribution}` may follow.

```
{quote}
We hold these truths to be self-evident, that all men are created equal.
{attribution}
— Declaration of Independence

{quote}
The first paragraph of a longer extract.

The second paragraph of the same extract.
{/quote}
```

#### 3.6.5 Columns

Declares a section of content set across multiple columns. The column count is
declared on the opening sentinel. `{col}` is optional, and its presence or
absence determines which of two modes applies.

**Flow mode (default, no `{col}`)** — the content is a single stream of prose
that the renderer reflows across the declared number of columns wherever it
decides to break: a glossary, a word list, a passage inside a chapter set in
columns to fit more on the page, where there is no meaningful "break point" for
a human to choose. The renderer decides all visual treatment — widths, gutters,
and where the text divides. A whole book set in columns, like a Bible, is
styling, not markup: `elements.zone-body` (§4.5), which chapters flow through.

```
{columns: 2}
A long passage of ordinary prose that should simply flow
across two columns on the page, wherever the renderer
decides to break it.
{/columns}
```

**Parallel mode (`{col}` present)** — the columns hold different, deliberately
paired content — parallel translations, a text alongside its commentary — where
only the author knows where one column's content ends and the next begins.
`{col}` marks that boundary explicitly, and the renderer must not reflow across
it.

```
{columns: 2}
The heavens declare the glory of God;
and the firmament sheweth his handywork.
{col}
Die Himmel erzählen die Ehre Gottes,
und die Feste verkündigt seiner Hände Werk.
{/columns}
```

Any positive integer is valid as the column count. In parallel mode, the number
of `{col}` dividers within the block must be exactly one fewer than the declared
count.

#### 3.6.6 Custom Semantic Blocks

`{is}` wraps content with a user-defined semantic class. The class name is
passed to the renderer, which maps it to appropriate styling. This is the
extension point for content types that are structural and recurring but not
covered by built-in sentinels — epistolary inserts, telegrams, newspaper
clippings, diary entries, legal documents, and similar.

The class name follows slug conventions: lowercase, hyphenated, drawn from the
content type.

```
{is: handwritten-letter}
My dearest friend,

I write to you from the shores of the Arctic, where the cold is a living thing.

Yours faithfully,
R. Walton
{/is: handwritten-letter}
```

The closing tag repeats the class name for readability. Single-paragraph blocks
follow the standard implicit-close rule and do not require a closing tag.

Other sentinels may appear inside an `{is}` block:

```
{is: telegram}
{dropcap}
ARRIVED SAFELY STOP WIRE FUNDS TO EDINBURGH STOP
{/is: telegram}
```

#### 3.6.7 Lists

Unordered and ordered lists use plain text notation. No sentinel is required.

```
- First item
- Second item
- Third item

1. Step one
2. Step two
3. Step three
```

A line that would be read as a list item but isn't one can be escaped with a
leading `\` (§3.2.8).

#### 3.6.8 Footnotes and Endnotes

The footnote anchor sits inline in the prose, immediately after the word or
punctuation it attaches to, with no space. The note content lives separately
with a matching slug. Whether notes render as footnotes or endnotes is a
rendering decision (configured in `metadata.json`, §4.9). The anchor and its
note may appear anywhere within the same structural block — the enclosing
chapter or matter block — so front and back matter can carry notes too. The slug
is the link between them.

```
The harvest that year was poor.{footnote: harvest-1943}

{note: harvest-1943}
Regional records show a 40% reduction in yield across the district.
```

### 3.7 Back Matter

```
{matter: appendix | label: A}
{title}
The Voronin Family Tree

{matter: appendix | label: B}
{title}
Glossary of Regional Terms

{matter: bibliography}
{title}
Bibliography

{matter: index}
{title}
Index

%%  entries generated by tooling or entered manually

{matter: colophon}
{typeface}
Set in Garamond
{paper}
Printed on 80gsm cream stock
{binding}
Bound by hand in Edinburgh
{printer}
%%  Add printer name if applicable
```

Every back-matter section that carries a heading names it with `{title}`,
exactly as prose front matter does (§3.4.7) — the generated contents lists only
matter blocks that have one (§3.4.6), so a section written without it silently
disappears from the contents. The colophon is the exception: it is built from
components (§3.8) and carries no heading, and is not listed. `bml check` reports
a matter block that is missing a `{title}` it needs.

### 3.8 Cross-References

Internal cross-references use the `{ref}` sentinel with the target slug. They
never render literally — the renderer resolves them to a page number, chapter
title, or other appropriate form.

```
As discussed in {ref: thaw}, the season had already turned.
%%  {ref} sentinels may also appear in comments for author navigation
```

### 3.9 Complete Tag Reference

**Structure Tags**

| Tag                              | Closes                 | Description                                               |
| -------------------------------- | ---------------------- | --------------------------------------------------------- |
| `{part: slug}`                   | nesting close (§3.2.3) | Part divider; title via `{title}` (optional)              |
| `{chapter: slug}`                | nesting close (§3.2.3) | Chapter opener; title via `{title}` (optional)            |
| `{heading}` or `{heading: slug}` | —                      | Section heading within a chapter; title on next line      |
| `{subheading}`                   | —                      | Second-level heading within a chapter; title on next line |
| `{break}` or `{break: slug}`     | —                      | Break within a chapter; optional slug names the kind      |

**Matter Tags**

| Tag                              | Closes                 | Description              |
| -------------------------------- | ---------------------- | ------------------------ |
| `{matter: half-title}`           | nesting close (§3.2.3) | Half-title page          |
| `{matter: title-page}`           | nesting close (§3.2.3) | Full title page          |
| `{matter: copyright}`            | nesting close (§3.2.3) | Copyright page           |
| `{matter: dedication}`           | nesting close (§3.2.3) | Dedication page          |
| `{matter: epigraph}`             | nesting close (§3.2.3) | Book-level epigraph page |
| `{matter: toc}`                  | nesting close (§3.2.3) | Table of contents        |
| `{matter: foreword}`             | nesting close (§3.2.3) | Foreword                 |
| `{matter: preface}`              | nesting close (§3.2.3) | Preface                  |
| `{matter: introduction}`         | nesting close (§3.2.3) | Introduction             |
| `{matter: appendix \| label: X}` | nesting close (§3.2.3) | Appendix with label      |
| `{matter: bibliography}`         | nesting close (§3.2.3) | Bibliography             |
| `{matter: index}`                | nesting close (§3.2.3) | Index                    |
| `{matter: colophon}`             | nesting close (§3.2.3) | Colophon                 |

**Title Tags**

| Tag             | Description                                                          |
| --------------- | -------------------------------------------------------------------- |
| `{title}`       | Title of the enclosing matter block, part, or chapter                |
| `{subtitle}`    | Subtitle of the enclosing matter block, part, or chapter             |
| `{short-title}` | Name of the enclosing part or chapter in heads and contents (§3.5.9) |

**Title Page Component Tags**

| Tag                    | Description                              |
| ---------------------- | ---------------------------------------- |
| `{author}`             | Author name; repeat for multiple authors |
| `{editor}`             | Editor name                              |
| `{translator}`         | Translator name                          |
| `{publisher}`          | Publisher name                           |
| `{publisher-location}` | Publisher city                           |
| `{year}`               | Publication year                         |
| `{edition}`            | Edition statement                        |
| `{series}`             | Series name                              |
| `{series-number}`      | Volume number within series              |
| `{copyright-line}`     | Copyright notice                         |
| `{rights}`             | Rights reservation text                  |
| `{isbn}`               | ISBN                                     |
| `{printer}`            | Printer or binder credit                 |

**Body Tags**

| Tag                                              | Closes        | Description                                                                                   |
| ------------------------------------------------ | ------------- | --------------------------------------------------------------------------------------------- |
| `{dropcap}` or `{dropcap \| image: slug}`        | —             | Drop cap on following paragraph                                                               |
| `{epigraph}`                                     | `{/epigraph}` | Quotation; implicit close if single paragraph                                                 |
| `{quote}`                                        | `{/quote}`    | Block quotation; implicit close if single paragraph                                           |
| `{attribution}`                                  | —             | Source of a quotation; binds to the immediately preceding epigraph, quote, poem, or pullquote |
| `{verses: slug}` or `{verses: slug \| start: n}` | `{/verses}`   | Versed block; auto-numbered by paragraph                                                      |
| `{poem}`                                         | `{/poem}`     | Poem; each paragraph is a stanza, no numbering                                                |

**Block Tags**

| Tag                                                                  | Closes         | Description                                                                  |
| -------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------- |
| `{illustration: slug}` or `{illustration: slug \| placement: value}` | —              | Image placeholder; caption on next line                                      |
| `{sidebar}`                                                          | `{/sidebar}`   | Sidebar or inset text                                                        |
| `{pullquote}`                                                        | `{/pullquote}` | Pull quote                                                                   |
| `{columns: n}`                                                       | `{/columns}`   | Multi-column section; auto-flows unless `{col}` is present                   |
| `{col}` (optional)                                                   | —              | Marks a manual column boundary; presence switches the block to parallel mode |
| `{is: class}`                                                        | `{/is: class}` | Custom semantic block; implicit close if single paragraph                    |

**Inline Tags**

| Tag                | Description                                                       |
| ------------------ | ----------------------------------------------------------------- |
| `{em}...{/em}`     | Emphasized span; wrapping, must close within the paragraph        |
| `{footnote: slug}` | Footnote anchor in prose; point marker, no closing tag            |
| `{ref: slug}`      | Cross-reference; point marker, renderer resolves to page or title |

**Note Tags**

| Tag            | Description                                          |
| -------------- | ---------------------------------------------------- |
| `{note: slug}` | Footnote or endnote content; matches footnote anchor |

**Colophon Component Tags**

| Tag          | Description             |
| ------------ | ----------------------- |
| `{typeface}` | Typeface credit         |
| `{paper}`    | Paper stock description |
| `{binding}`  | Binding method          |

### 3.10 What BML Does Not Express

The following belong to the rendering or design layer and are explicitly outside
BML's scope:

- Page break placement (all page boundaries are determined by the styling spec)
- Font family, size, weight, or style
- Color of any element
- Page dimensions or margins
- Running headers or footers
- Page numbers
- Leading, tracking, or kerning
- Column gutters or widths
- Image dimensions or resolution
- Chapter number style (Arabic, Roman, written out, suppressed)
- Break visual treatment (per break kind)
- Emphasis visual form (italic, small caps, letterspacing)
- Drop cap size or style
- Verse number display style

---

## 4. Metadata Schema (`metadata.json`)

Each book lives in its own directory alongside a `manuscript.md` (BML source)
and a `metadata.json` (design configuration). The metadata file is fully
self-contained — no inheritance from a global default. It controls page
dimensions, fonts, per-element typography, custom `{is:}` block styles,
numbering, and running headers.

The schema is CSS-centric: property names and values match CSS directly wherever
possible, so there is no translation layer between what you write and what the
renderer emits. The two exceptions are `numbering` (semantic style names like
`"roman-upper"`) and `running` content values (like `"chapter-title"`), where
CSS has no direct equivalent.

**The schema is a living document.** BML deliberately defers every visual
decision to this layer, so the schema must grow whenever a sentinel or feature
needs a styling home it does not yet have — §3.10's list of what BML does not
express is, equivalently, the checklist of what `metadata.json` must eventually
be able to express. Where this section does not yet define a key for something,
the renderer applies a sensible default, and adding the key is routine schema
work (a new entry in `metadata/types.ts` plus `css-generator.ts` support), not a
design change. Expanding this schema is an expected, ongoing task across all
plans.

### 4.1 Book directory structure

```
books/
  common-sense/
    manuscript.md
    metadata.json          ← the unnamed edition
    editions/              ← optional: named editions, one complete metadata file each
      pocket.json
    dictionary.json        ← optional: the book's own spelling words (§7.3)
    images/
    .history/              ← kept versions (§6, §7.10); not part of the book
  great-gatsby/
    manuscript.md
    metadata.json
```

> **Editions.** A book may carry several _editions_: purely styling variants of
> the same manuscript. `metadata.json` is the unnamed edition; each
> `editions/<slug>.json` is a named one, and every one is a complete
> self-contained metadata file (no inheritance). Editions share `manuscript.md`
> and `images/` byte for byte, with one experimental exception: `{only}` spans
> (§3.2.9) keep a run of blocks to some editions, and each edition is built with
> its own spans applied. Everything that takes a book also takes an optional
> edition: `?edition=` in the app, `--edition` on the CLI, and
> `/api/books/:book/editions/:edition/metadata` on the server.
>
> The unnamed edition is the book's _default_ edition. Its display name is
> `metadata.json`'s top-level `name` (default `"Standard"`), renamed through
> `POST /api/books/:book/editions/default/rename` with `{ name }`; a named
> edition's display name is its slug, title-cased. `default` is reserved and is
> never a named edition's slug. A new edition may be cloned from any edition
> (`from`), and never takes the default edition's `name`.

### 4.2 Full schema

```json
{
  "spec": "0.8",
  "name": "Standard",
  "language": "en",
  "page": { ... },
  "fonts": { ... },
  "colors": { ... },
  "elements": { ... },
  "is": { ... },
  "numbering": { ... },
  "running": { ... },
  "notes": { ... },
  "toc": { ... },
  "openers": { ... },
  "one-page": { ... },
  "ebook": { ... }
}
```

`spec` is the version of this specification the file complies with, as written
at the head of §3. The template stamps it on new books and the loader stamps it
on files that lack one (they predate the key). The app compares it to its own
`SPEC_VERSION` (`metadata/upgrade.ts`) and warns on a book newer than itself;
unknown keys are kept, never dropped. Bumping `spec` after an on-load upgrade is
not done yet; see the todo in `docs/`.

`language` is the book's BCP 47 tag, default `"en"`: the renderer stamps it on
the article as `lang`, which is what `hyphens: auto` (§4.5) and the EPUB's
`dc:language` (§4.12) read. A Spanish book that leaves it unset hyphenates by
English rules.

### 4.3 Section: `page`

The physical setup of the edition: the book page, the sheet it is printed on,
and how those sheets fold into signatures. These are one decision, not two — a
page size only means something against the paper it has to tile — so they live
in one section.

```json
"page": {
  "size": "3.5in 8.5in",
  "margins": {
    "top": "12mm",
    "bottom": "14mm",
    "inside": "14mm",
    "outside": "10mm"
  },
  "sheet": "legal",
  "folios-per-signature": 4,
  "duplex": "short-edge"
}
```

- `size` — the book page, and the only part of this section the preview sees.
  Accepts any value valid in CSS `@page { size: ... }`: named sizes (`"A5"`,
  `"A4"`, `"letter"`) or explicit dimensions (`"5.5in 8.5in"`, `"148mm 210mm"`).
  This handles half-letter, quarter-legal, and any custom size.
- `margins` use `inside`/`outside` rather than `left`/`right` so the renderer
  can mirror them correctly for verso/recto pages. The fore edge of a folded
  signature is trimmed by hand after binding; compensate for that here rather
  than by shrinking `size`.
- `sheet` — the physical paper the printer loads. Same value space as `size`.
- `fold` — how a printed sheet becomes leaves (§7.7): `folio` (folded once),
  `quarto` (twice), `octavo` (three times), `cut` (cut into pieces, each folded
  once) or `leaves` (cut, never folded). Unset: whichever puts the most pages on
  a sheet, a true fold winning a tie.
- `folios-per-signature` — signature thickness in folios (one folio = one folded
  piece = 4 book pages, §7.7). Signature page count = `folios-per-signature`
  × 4. `"booklet"` puts every page in one signature: its folios are the page
  count ÷ 4, rounded up, sized from the preview in the panel and from the
  rendered `book.pdf` at export. A true fold rounds it up to whole folded sheets
  (quarto: even; octavo: a multiple of 4); loose leaves ignore it.
- `duplex` — `short-edge` (book-style turn, default), `long-edge`
  (calendar-style turn), or `none` (separate fronts/backs files, the backs
  printed by hand).
- `flip` — with `duplex: none`, the edge the stack turns over on before its
  backs are printed: `short-edge` (default) or `long-edge`. Lays the backs out
  as §7.7 step 3 does for `duplex`.
- `reverse-backs` — with `duplex: none`, `true` writes the backs file last sheet
  first, for printers that stack face up. Default `false`.
- `paper` — the paper stock, any CSS color (`"#f3e9d2"`); unset is the default
  page stock, shown as Bright white. It tints the preview's pages only, so the
  author sees the book on the stock it will be printed on: print sheets, the PDF
  of the pages, `bml export` and the EPUB stay white, and nothing is written
  into the manuscript or the colophon. The panel offers Bright white (unset),
  Natural, Ivory, Cream and Recycled grey, and a custom color, over a hint that
  the stock is for the preview only.
- `marks` — binding marks: `{ "show", "folds", "cuts", "sewing" }`. Unset or
  `show` not `true` means no marks, so existing books print unchanged. With
  `show` on, `folds` (fold lines), `cuts` (cut marks) and `sewing` (sewing
  stations) each default to on; `false` turns one off. `sewing` is `true` or
  `{ "stations", "kettle" }`: `kettle` is a CSS length, the distance from the
  head and tail of the page to its kettle-stitch hole (default `"0.5in"`), and
  `stations` is the number of holes evenly spaced between the two kettle holes
  (a whole number ≥ 0, default 3); an unparseable value falls back to the
  default; a `kettle` too large for the page (2 × kettle ≥ page height) draws no
  stations. The sub-settings persist while `show` is off. Marks are drawn only
  on the imposed sheets (§7.7), never in the preview or the page PDF.
  `sewing.type` is reserved for future sewing station types.

CLI flags (`bml export --sheet/--fold/--folios/--duplex/--flip/--reverse-backs`)
override any of these per run.

Everything else about the setup is **derived**, never stored: the grid of pages
on a sheet side and which orientation it prints in (§7.7's `cols` × `rows`),
folios and cuts per sheet, sheets per signature, and the leftover paper trimmed
off after folding. `metadata/page-setup.ts` resolves a `page` section into all
of it, and is shared by the configuration panel (§7.5) and print export (§7.7)
so the two can never disagree. A setup whose page cannot fit two-up on its sheet
is an error the panel shows as you pick it, and `bml export` refuses before
rendering.

The panel offers `size` and `sheet` as two independent dropdowns — there is no
third "setup" control, because the pair already is the setup and a page that
will not tile its sheet is reported inline as you pick it. The page-size list
includes the folded formats (half letter, quarter legal, A5 folded, …), each
**derived** from its sheet by `foldedSize(sheet, cols, rows)` rather than
written out, so a named size can never drift from the paper it comes off.
Halving folds once and splits the sheet's long side; quartering halves **both**
of its dimensions, so a quarter legal is 4.25in × 7in — a scaled-down sheet, not
a strip of one.

> Page setup is what makes one edition different from another, so it is the lead
> line in the edition picker. Named editions export to `export/<edition>/` and
> render to `render.<edition>.html`; the unnamed edition keeps `export/` and
> `render.html`. Setup always comes from the edition's own metadata.

### 4.4 Section: `fonts`

Named aliases pointing to font family names: a Google Fonts family, or a font
installed on the machine that renders the book. Elements reference aliases by
key.

```json
"fonts": {
  "body": "EB Garamond",
  "display": "Playfair Display",
  "mono": "Courier Prime"
}
```

- Values are exact family names. For Google Fonts families the renderer
  generates the font `<link>` tags automatically (not `@import` — see §5.2 note
  on the split between processed and unprocessed CSS).
- Any other name is an installed font: Chrome finds it by family name on the
  machine doing the preview or the print export, so nothing is loaded or copied.
  A book using one only renders right where that font is installed; the Fonts
  tab and print export warn when a family is neither a Google family nor
  installed (macOS only — elsewhere every non-Google family warns). EPUB export
  embeds no fonts of either kind, so readers fall back to their own.
- Any number of aliases can be defined. `body`, `display`, `mono` are a typical
  starting set.
- Elements reference these by alias key (e.g. `"font-family": "display"`). The
  renderer resolves the alias to the actual family name.

### 4.5 Section: `elements`

Per-element CSS overrides. Property names and values are CSS. Elements that
represent a _page type_ (half-title, title-page, copyright, etc.) nest their
sub-elements. Elements that are a single typographic unit (heading, dropcap,
etc.) are flat. Sub-elements may themselves nest, to any depth; each level
becomes a descendant selector (`toc → toc-part → number` is
`.matter-toc .toc-part .number`), except the first level under `part` and
`chapter`, which is a child (`chapter → number` is `.chapter > .number`): a part
holds its chapters and a chapter its verses, so a descendant would style their
titles and numbers too. `footnote` styles a note's text (`.note`), at the page
foot or in the endnotes. One property is special: `content` on `toc.leader` is
emitted as the `--leader` custom property that the base stylesheet repeats
across the row (§4.5 recipes); everywhere else `content` sets the element's
`::before`, as for `break`. One sub-element key is special: `em` styles the
emphasis element (§3.2.7) inside its parent, so `title-page → subtitle → em` is
`.matter-title-page .subtitle em`. `paragraph` styles body paragraphs
(`.bml p`), and only those: a line under a component sentinel (`{subtitle}`,
`{author}`, `{attribution}` …) renders as a `<div>` and takes its style from its
own key. Its typical keys are `text-indent` (the base default is `1.5em`) and
`margin-top` in `lh` units for space between paragraphs (`"0.5lh"`). The
paragraph that opens a block (`.lead`: first in its container, or after a title,
heading or break) and the drop-cap paragraph stay flush and tight whatever
`paragraph` says; one after a quote, poem, list or other block keeps its indent.
Pullquote text and attributions are flush. `body` is the whole text block
(`.bml`); `"hyphens": "auto"` there turns on the browser's dictionary
hyphenation for the book's `language` (the template ships with it on, since
justified text without it sets rivers). No word is split across two pages: a
paragraph that would be is wrapped without hyphenation on the first of them
(`renderer/hyphen-breaks.js`). Where a paragraph is too short for the `widows`
and `orphans` in force, an earlier paragraph on the page is spaced by up to
0.02em to gain or lose a line, or the paragraph moves whole
(`renderer/widows.js`). Titles and headings set in the text's weight, never the
browser's bold; a book that wants them bold says `"font-weight": "bold"`.
Titles, numbers and headings never hyphenate whatever `body` says, and the base
stylesheet allows no fragment under three letters
(`hyphenate-limit-chars: 6 3 3`). Display matter (half-title, title-page,
copyright, dedication, epigraph, colophon) sets lines, not prose: its paragraphs
take `text-indent` from the section, none by default, so
`"dedication": { "text-indent": "1.5em" }` indents a dedication; a line's own
key (`title-page → author → text-indent`) still overrides the section.

```json
"elements": {

  "body": {
    "font-family": "body",
    "font-size": "11pt",
    "line-height": "1.5",
    "text-align": "justify"
  },

  "paragraph": { "text-indent": "1.5em", "margin-top": "0" },

  "half-title": {
    "title": {
      "font-family": "display",
      "font-size": "22pt",
      "text-align": "center"
    }
  },

  "title-page": {
    "title": { "font-family": "display", "font-size": "26pt", "text-align": "center" },
    "subtitle": { "font-size": "13pt", "font-style": "italic", "text-align": "center" },
    "author": { "font-size": "12pt", "text-transform": "uppercase", "letter-spacing": "0.08em", "text-align": "center" },
    "edition": { "font-size": "9pt", "font-style": "italic", "text-align": "center" },
    "epigraph": { "font-size": "9.5pt", "font-style": "italic" },
    "imprint": { "font-size": "9pt", "text-align": "center" }
  },

  "copyright": {
    "copyright-line": { "font-size": "9pt" },
    "rights": { "font-size": "8.5pt" },
    "isbn": { "font-size": "8.5pt" },
    "edition": { "font-size": "8.5pt", "font-style": "italic" }
  },

  "dedication": { "font-style": "italic", "text-align": "center" },

  "toc": {
    "entry": { "font-size": "10pt" },
    "leader": { "content": ". " },
    "toc-part": { "margin-top": "1.2em", "font-variant": "small-caps" }
  },

  "prose-matter": {
    "title": { "font-family": "display", "font-size": "16pt", "text-align": "center" }
  },

  "part": {
    "title": { "font-family": "display", "font-size": "20pt", "text-align": "center" },
    "number": { "font-size": "11pt", "text-transform": "uppercase", "letter-spacing": "0.1em" }
  },

  "chapter": {
    "title": { "font-family": "display", "font-size": "15pt", "text-align": "center", "margin-top": "30pt", "margin-bottom": "30pt" },
    "number": { "font-size": "10pt", "text-transform": "uppercase", "letter-spacing": "0.08em" }
  },

  "heading": { "font-size": "11pt", "text-transform": "uppercase", "letter-spacing": "0.06em", "text-align": "center" },
  "subheading": { "font-size": "11pt", "font-style": "italic" },

  "epigraph": {
    "text": { "font-size": "9.5pt", "font-style": "italic" },
    "attribution": { "font-size": "8.5pt", "text-align": "right" }
  },

  "dropcap": { "font-family": "display", "font-size": "3.4em", "line-height": "0.82" },
  "em": { "font-style": "italic" },
  "break": { "content": "✦" },
  "pullquote": { "font-size": "13pt", "font-style": "italic", "text-align": "center" },
  "quote": { "font-size": "10pt", "margin-left": "10mm", "margin-right": "10mm" },
  "poem": { "font-size": "10pt", "margin-left": "15%" },
  "sidebar": { "font-size": "9pt", "border-left": "2pt solid #bbb", "padding-left": "12pt" },

  "verses": {
    "font-size": "10pt",
    "number": { "font-size": "7pt", "vertical-align": "super" },
    "verse": { "margin-top": "0.25lh" }
  },

  "illustration": {
    "caption": { "font-size": "8.5pt", "font-style": "italic", "text-align": "center" }
  },

  "footnote": { "font-size": "8.5pt" },
  "colophon": { "font-size": "9pt", "text-align": "center" }
}
```

**Contents sub-elements.** `title` is the heading, styled by
`prose-matter.title` (below) unless the book sets `toc.title`. Each listed item
is an `entry` row with a level class — `toc-front`, `toc-part`, `toc-chapter`,
`toc-heading`, `toc-back` (rows under a part also `in-part`, indented 1.5em by
default) — containing `number` (when `numbering` shows one), the `label` link,
`subtitle` (when present), an empty `leader`, and the `page` link whose
`::after` is the folio. Sub-elements nest, so `toc-part` may hold its own
`number`/`label`/`page` blocks. `leader.content` is any string, repeated across
the row and aligned right; `""` (the default) is no leader. Since every row
carries both `entry` and its level class, `.matter-toc .entry` and
`.matter-toc .toc-part` (etc.) have identical specificity — when both set the
same property, the one written later in `elements.toc` wins, so put level-class
keys (`toc-part`, `toc-chapter`, `toc-heading`, `toc-front`, `toc-back`) after
`entry` in `metadata.json`.

| Want                                     | `elements.toc`                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spaced dot leaders                       | `"leader": { "content": ". " }` — also `"."`, `"· "`, `"– "`                                                                                                                                                                                                                                                                        |
| Light dots                               | `"leader": { "content": ". ", "font-size": "0.85em", "opacity": "0.45" }`                                                                                                                                                                                                                                                           |
| Hairline rule                            | `"leader": { "content": "", "border-bottom": "0.3pt solid" }`                                                                                                                                                                                                                                                                       |
| Ornament                                 | `"leader": { "content": "✦ ", "font-size": "0.55em", "letter-spacing": "0.9em" }`                                                                                                                                                                                                                                                   |
| Folio before the title                   | `"page": { "order": "-1", "width": "2.4em", "text-align": "right", "margin-right": "1em" }, "leader": { "display": "none" }`                                                                                                                                                                                                        |
| No folios                                | `"page": { "display": "none" }, "leader": { "display": "none" }`                                                                                                                                                                                                                                                                    |
| Number column                            | `"number": { "width": "2.2em" }` (numbers appear when `numbering.chapters.show` is true)                                                                                                                                                                                                                                            |
| Close-set, no leaders                    | `"leader": { "display": "none" }, "entry": { "max-width": "80%", "margin": "0.4em auto 0" }`                                                                                                                                                                                                                                        |
| Parts as heads, no folio                 | `"toc-part": { "margin-top": "1.4em", "font-variant": "small-caps", "letter-spacing": "0.1em", "page": { "display": "none" }, "leader": { "display": "none" } }`                                                                                                                                                                    |
| Centered "Book One" over an italic title | `"toc-part": { "display": "block", "text-align": "center", "margin-top": "1.4em", "number": { "display": "block", "font-variant": "small-caps", "letter-spacing": "0.14em" }, "label": { "font-family": "display", "font-style": "italic", "font-size": "13pt" }, "leader": { "display": "none" }, "page": { "display": "none" } }` |
| Parts only                               | `"toc-chapter": { "display": "none" }`                                                                                                                                                                                                                                                                                              |
| Hide front matter                        | `"toc-front": { "display": "none" }`                                                                                                                                                                                                                                                                                                |
| Hanging indent for long titles           | `"label": { "padding-left": "1.5em", "text-indent": "-1.5em" }`                                                                                                                                                                                                                                                                     |

Notes on specific keys:

- `prose-matter` applies to the prose matter types — foreword, preface, and
  introduction.
- `prose-matter.title` reaches further: it is the one title style for every
  matter section that is not a display page, so Contents, the prose types, the
  appendix, bibliography, index and custom types. The panel calls it Section
  titles. A title set on a section's own key (`toc.title`, `appendix.title`,
  `matter-<type>.title`) wins over it, and the panel offers such a title only
  while the book sets one.
- `break` styles every `{break}` sentinel type-wide. Per-kind treatment for
  slugged breaks (`{break: passage-of-years}`) is addressed by slug, via the
  per-slug override mechanism added in Plan 4 (§7.4, §9) — the same way any
  other slugged sentinel gets a one-off or per-kind style.
- `verses.number` styles the auto-assigned verse numbers; `illustration.caption`
  styles the caption line. A verse number takes no line height of its own, so a
  raised one (`vertical-align: super`) leaves the line spacing even.
- `verses.verse` styles each verse (`.verses .verse`). Its `margin-top`, in `lh`
  units like `paragraph`'s, is the space between verses (`"0.25lh"`); the first
  verse of a block stays tight, and a verse that opens a page or column takes no
  space. Unset, verses sit line on line: `paragraph` spacing never reaches them,
  and the space around the whole block is `verses`'s own `margin-top` and
  `margin-bottom`.
- `zone-body` (and `zone-front`, `zone-back`) styles a zone's text block: the
  body's chapters and parts, or the front or back matter. Its usual keys are
  `column-count`, `column-gap` and `column-rule`, which set the body in columns
  the way a Bible is: sections that run on into each other
  (`"chapter": { "break-before": "auto" }`) share one set of columns, so a
  chapter starts in the column where the last one ended. A section that opens a
  page takes its own. Set in columns, a part's number and title and a
  `half-page` illustration cross all of them (`column-span: all`); a chapter's
  number stays in its column. A heading that would leave too little room for the
  columns under it moves to the next page.

  ```json
  "zone-body": { "column-count": "2", "column-gap": "1.2em", "column-rule": "0.4pt solid" }
  ```
- This list mirrors the tag reference in §3.9 but is not yet exhaustive — per
  the living-document rule (§4 intro), keys are added as books need them.

Styles for custom semantic blocks declared with `{is: class-name}` in the
markup. Each key matches the slug used in BML. Values are CSS property objects.
The renderer emits `.is-letter { ... }` etc. Paragraphs inside an `is` block are
not indented unless the block sets `text-indent` (it inherits), so an
`author-signature` aligns flush right. The style panel gives each `is` class one
CSS box, and lists every class the manuscript uses, styled or not.

```json
"is": {
  "letter": { "font-style": "italic", "margin-left": "10mm", "margin-right": "10mm" },
  "telegram": { "font-family": "mono", "text-transform": "uppercase", "letter-spacing": "0.05em" },
  "author-signature": { "text-align": "right", "font-style": "italic", "margin-top": "12pt" },
  "diary-entry": { "font-style": "italic", "border-left": "1pt solid #999", "padding-left": "10mm" }
}
```

### 4.7 Section: `numbering`

Controls how chapters, parts, and pages are numbered. Uses semantic style names
since CSS has no direct equivalent.

**`style` options:** `"arabic"`, `"roman-upper"`, `"roman-lower"`,
`"alpha-upper"`, `"alpha-lower"`, `"words"` (One, Two … Ninety-Nine; digits from
100), `"ordinal"` (First, Second … Ninety-Ninth; digits from 100), `"none"`.
`"words"` and `"ordinal"` apply to `chapters` and `parts` only — on
`pages.*.style` they render as arabic and the configuration panel does not offer
them there.

```json
"numbering": {
  "chapters": { "style": "roman-upper", "show": true, "prefix": "", "suffix": "." },
  "parts": { "style": "roman-upper", "show": true, "prefix": "Part ", "suffix": "" },
  "pages": {
    "css": { "font-family": "body", "font-size": "9pt" },
    "front-matter": { "style": "roman-lower", "show": true },
    "body": { "style": "arabic", "show": true },
    "back-matter": { "style": "arabic", "show": true, "css": { "font-family": "display" } },
    "openers": { "position": "bottom-center" }
  }
}
```

- `show` on chapters/parts controls whether the number is prepended to the title
  at all.
- `prefix`/`suffix` wrap the number: `"Chapter "` + `1` + `""` → "Chapter 1", or
  `""` + `IV` + `"."` → "IV."
- `"per-part": true` on chapters starts the count again in each part, as the
  books of a Bible do; unset, chapters count through the whole book. A chapter
  before the first part counts from 1 as usual.
- `verses.show.dropcap` prints the number of a verse opened by a `{dropcap}`
  (§3.5.7). Unset is `false`. Edited as "Verse number" on the Drop cap style.
- `show` on pages toggles page numbers on/off per section.
- Page counting follows the Chicago Manual of Style: front matter counts from 1
  in its own style, the body restarts at 1, and back matter continues the body's
  count (no restart). Every page counts, including display pages, plates and
  blank padding pages, but display pages (half-title, title page, copyright,
  dedication, epigraph, colophon, plates) and blank pages print no folio.
  Chapter and part openers keep theirs. `show` on pages changes any of this. TOC
  and `{ref}` numbers are the page's number regardless of whether its folio
  prints.
- `show` on pages (an object, not a zone's boolean `show`) switches the folio
  section by section, in the shape of `running.show` (§4.8): `chapters`,
  `parts`, `front`, `back`, `blank` and `except`. Unlike a head's, an unset
  group is Chicago's: chapter and part openers on, a matter section on unless it
  is display matter, blanks and plates off. `true` or `false` sets every section
  of the group, and an id under `except` is set the other way from whatever its
  group's state is, so `{ "except": { "front": ["matter-title-page"] } }`
  numbers the title page and `{ "chapters": false }` drops every chapter
  opener's folio. A page holding the start of a chapter and a part prints its
  folio only when both are on; a page of a matter section's notes follows that
  section. A zone whose numerals are hidden prints none whatever `show` says.
  Edited under "Show on" in the Page numbers part (§7.5). A theme leaves `show`
  as it is (§4.13). The retired `openers.show: false` loads as
  `{ "chapters": false, "parts": false }`.
- `css` on pages styles the folio's margin box (CSS properties, font aliases
  resolved like §4.5). `pages.css` applies to every zone; a zone's own `css`
  overrides it property by property. Margin boxes are not descendants of the
  book body, but they set in its type and ink: every `font-*` key of
  `elements.body` and its `color` reach them, and `pages.css` or a zone's `css`
  overrides them (§4.8). No book font or color falls back to the system's. A
  `content` there sets text around the number (`"— " var(--folio) " —"`); a page
  with no number prints none of it. Edited by the Styles panel (§7.4), which
  lists "All page numbers" alongside the three zones.
- `position` on pages places the folio: `"bottom-center"` (default),
  `"bottom-outside"`, `"top-center"` or `"top-outside"`. Outside is the
  fore-edge: `bottom-right`/`top-right` on recto (`:right`), `-left` on verso
  (`:left`). It applies to every zone.
- `openers` on pages moves the folio of a page holding the start of a chapter or
  part (titled or not, in any zone, at the top of the page or run on below the
  last chapter's end) to the foot of the page (a _drop folio_), or anywhere
  else: `position` (a folio position, as above) moves it, so a book with
  `"position": "top-outside"` and `"openers": { "position": "bottom-center" }`
  numbers its openers at the foot. Unset, or set to the book's own position, an
  opener's folio sits where every other page's does. The opener's number still
  counts, so its TOC entry and `{ref}`s are unaffected. Edited in the Page
  numbers part of the Styles panel (§7.4).
- `gap` on pages (default `5mm`) is the clear space between the text block and
  the folio, whatever the folio's size: to the top of its figures (cap height)
  below the text block, to its baseline above it. The folio belongs to the text
  block, not the margin: raising a margin moves text and folio together. The
  generator emits this as `vertical-align: top; padding-top: <gap>` on a bottom
  box (`bottom` / `padding-bottom` on a top box) ahead of `css`, so a book's own
  keys win; `renderer/base.css` trims every top and bottom margin box's line to
  its cap height and baseline (`text-box: trim-both cap alphabetic`), so those
  are the box's edges. Oldstyle figures rise or dip a little past them; a book
  that uses them adds a millimetre to taste.
- **Current implementation note:** folios are not Paged.js counters. A handler
  (`renderer/folios.js`) builds a page map after layout: for every page its
  zone, its folio (counted per zone, body restarting at 1, formatted in the
  zone's `style`) and its running titles. It writes the folio to the page as the
  CSS variable `--folio`, and generated CSS reads it in one
  `@page front|body|back { @bottom-center { content: var(--folio); } }` rule per
  shown zone for a centred folio (not per-odd/even, because Paged.js support for
  `@bottom-center` nested inside `@page :left`/`:right` is unreliable across
  versions). An outside folio gets a `front:right { @bottom-right }` and
  `front:left { @bottom-left }` pair per zone (top boxes for `top-outside`). A
  zone with `show: false` or style `"none"` gets no rule. Display matter and
  blanks have no zone's named page: when `show` may number one, `@page display`
  and an unnamed `@page` get the box too, styled by `pages.css` alone, and the
  display page's blanking of margin boxes leaves the folio's alone. An `openers`
  position that differs from the book's gets the same rules again at its own
  boxes reading `var(--folio-opener)`: the handler fills `--folio-opener` and
  blanks `--folio` on an opener page, and the reverse on every other page, so no
  page shows two numbers. Where either is blank the handler also sets
  `--folio-off` (or `--folio-opener-off`) to `""`, which a book's own `content`
  is wrapped in. `pageNumberingConfig` resolves an opener position equal to the
  book's to no override, so the CSS and the handler agree. The per-zone `style`
  and `show`, `openers` and `show` on pages reach the handler as the build's
  `pageNumbering`.

### 4.8 Section: `running`

Controls what appears in the page margin boxes (headers/footers other than the
plain page number, which is handled by `numbering.pages`, §4.7). `odd` and
`even` each take an array of entries — any number of items, each placed in an
independent margin box.

**`area`** — any of the 16 CSS Paged Media margin boxes: `top-left-corner`,
`top-left`, `top-center`, `top-right`, `top-right-corner`, `right-top`,
`right-middle`, `right-bottom`, `bottom-right-corner`, `bottom-right`,
`bottom-center`, `bottom-left`, `bottom-left-corner`, `left-bottom`,
`left-middle`, `left-top`

**`content`** — `"book-title"`, `"chapter-title"`, `"part-title"`,
`"page-number"`, `"chapter-range"`, `"custom"`, `"none"`, or a literal string.
(`"page-number"` remains a legal value for a running entry, e.g. if a user wants
the page number paired in the same margin box as a title, but the common case —
a plain page number in its own box — is handled automatically by
`numbering.pages`, not by a `running` entry.)

**`chapter-range`** prints the chapters on the page through a template, as a
Bible or a book of short chapters does ("Chapters 3–4"). Three keys on the
entry, none of them CSS:

- `range-label` — the template that prints; unset is `"{range}"`.
- `range-label-many` — the template for a page holding more than one chapter;
  unset uses `range-label`.
- `range-custom` — a custom template the configuration panel keeps with the book
  while a preset label is chosen; nothing renders it.

A template is text with tokens in braces (`\{`, `\}` and `\\` escape): `{range}`
the first and last chapter on the page joined by an en dash, collapsing to one
number when they are the same chapter (then `range-label` prints, otherwise
`range-label-many` if set); `{first}` and `{last}` either end alone; `{part}`
the short title of the page's part, else its title (§3.5.9); `{book}` the book's
title. Chapter numbers are set in the chapter numbering style without its prefix
or suffix; a book whose chapter numbers are hidden (style `none` or
`show: false`) prints them arabic. Each range entry reads its own variable,
`--chapter-head-odd-<i>` or `--chapter-head-even-<i>` by side and its index in
that side's array, rather than one `--chapter-head`, since the odd and even
entries can hold different templates; the page map writes the filled template
there, through `--running-off` like the other heads.

**`custom`** prints a template of the entry's own, `label`, not CSS (unset
prints nothing): "Chapter {number}", "{part} · {chapter}", "{author}". It takes
the tokens of a chapter range and four more: `{chapter}` the page's chapter
title (what `chapter-title` prints), `{number}` that chapter's number, set like
`{first}` (so a book whose chapters are numbered in upper roman gets "Chapter V"
with no title written in the manuscript), `{part-number}` the page's part's
number, set the same way in the part numbering style ("Part II · Chapter
{number}" is `Part {part-number} · Chapter {number}`), and `{author}` the title
page's `{author}` lines, joined as a list in the book's `language` ("A and B").
Like a range, a template with a chapter token (`{chapter}`, `{number}`,
`{range}`, `{first}`, `{last}`) prints nothing on a page with no chapter, and
the page map writes the filled template to the entry's `--chapter-head-*`
variable.

All other properties in an entry are CSS and apply to that margin box.
`font-family` accepts a font alias and is resolved like §4.5. A margin box is
not a descendant of the book body, and takes nothing else from it, but it sets
in the book's type and ink: every `font-*` key of `elements.body` (face, size,
style, figures) and its `color` reach each margin box, and the entry's own keys
override them. The configuration panel offers the same font picker as the Styles
panel on each running entry (§7.5).

**`show`** (on `running`) — which of the pages that drop a running head keep it.
A switch per group, each `true` or unset (unset is off): `chapters` (the page a
chapter starts on), `parts` (a part's), `front` and `back` (every page of the
front or back matter, display matter included), and `blank` (blank padding pages
and plates, which belong to no section). Under `except`, per group, the ids of
sections set the other way from their group's switch: a chapter's or part's
slug, a matter section's id (`matter-<type>[-<label>]`, as the renderer gives
it). So `{ "front": true, "except": { "front": ["matter-half-title"] } }` gives
every front matter page its head but the half title's. A page holding the start
of two sections (a part opener that starts a chapter, a run-on chapter starting
below the last one's end) shows its head only when every one of them is on; a
page of a matter section's notes alone follows that section. A book whose
chapters run on (`break-before: auto`) holds a chapter start on most pages, so
it wants `"chapters": true`. Edited under "Also show on" in the Running heads
part (§7.5). A theme leaves `show` as it is (§4.13).

**`gap`** (on `running`, default `4mm`) — the clear space between a head and the
text block, whatever the head's size: to its baseline above the text block, to
its cap height below (as for folios, §4.7). Paged.js makes each top/bottom
margin box as tall as the margin and centres its content, so without anchoring a
head floats at half the margin. The generator anchors every `top-*` box to its
bottom edge and every `bottom-*` box to its top edge (`vertical-align` plus
`padding-bottom`/`padding-top` of `gap`), ahead of the entry's own keys, which
win. Side boxes (`left-*`, `right-*`) are not anchored.

```json
"running": {
  "gap": "4mm",
  "odd": [
    { "content": "book-title", "area": "top-right", "font-size": "8pt", "font-style": "italic" }
  ],
  "even": [
    { "content": "chapter-title", "area": "top-left", "font-size": "8pt", "font-style": "italic" }
  ]
}
```

Implemented from the page map (§4.7): after layout, `renderer/folios.js` records
each body page's chapter and part name (the short title where there is one,
§3.5.9; the first on the page, else carried over from the previous page) and
writes them to the page as `--chapter-title` and `--part-title`.
`chapter-title`, `part-title` and `page-number` read `var(--chapter-title)`,
`var(--part-title)` and `var(--folio)` in the margin box; `book-title` reads
`var(--running-off, var(--book-title))` and a literal string
`var(--running-off, "<string>")`, and the page map sets `--running-off: ""` on
every page that carries no running head. The book's title is set as
`--book-title` on the document's root, outside the book's CSS, so a new title
lays out again only the pages that print it in their text. Paged.js does the
fragmentation for both preview and export (§5.4, §6), so no native-Chrome
fallback is needed.

A top or bottom row holding a centre box and a side box (a centred head beside
an outside folio) is laid out by `renderer/base.css`, not by Paged.js's text
measuring (0.4.3 squeezes the centre when only the right box has content): the
centre takes its natural width and the two sides share the rest equally, so the
head sits centred on the text block, the same on a recto as on a verso. Rows
with only a centre or only side boxes keep Paged.js's layout. A head that still
runs to a second line is a page-map warning (§5.4).

Running entries apply to body pages (`@page body:right` / `@page body:left`),
and to the pages of a group `show` may give a head (its switch, or an exception
to it): `@page front:*` and `@page back:*` for the matter, `@page display:*`
when either may or blanks are on, and for blanks an unnamed `@page :right` /
`@page :left`, since Paged.js gives a blank padding page no named page and reads
only one pseudo-class (`:blank:left` is `:left`). Front and back matter with no
head anywhere then get `@page front|back { @<area> { content:
none } }`,
outranking the unnamed rule, except over a zone's own centred folio box, which
the same selector would hide. With every switch off, front and back matter keep
their folios (§4.7) but carry no running head, display matter carries neither,
and heads are also omitted on chapter and part openers (the folio stays unless
`numbering.pages.show` drops it, §4.7) and on blank padding pages (which also
lose their folio unless switched on). Whether a page carries its head is the
page map's `head`: the CSS only makes the boxes, and the page map blanks them
through `--running-off` and the title variables wherever `head` is false.
`page-number` entries are folios and follow §4.7 instead. The page map leaves
the title variables empty outside the body, so a head can't carry the final
chapter's title into the back matter: there a head is the book's title or a
literal.

### 4.9 Section: `notes`

Controls how `{note:}` content (§3.6.8) is placed.

```json
"notes": {
  "placement": "footnote"
}
```

- `placement` — `"footnote"` (bottom of the page carrying the anchor) or
  `"endnote"` (collected at the end of the enclosing chapter or matter block).

### 4.10 Renderer responsibilities

When `metadata.json` is present, the renderer:

0. Checks every key and value before writing it into CSS, and leaves out one
   that could end its declaration, rule or comment: an `elements` or sub-element
   key that isn't lowercase letters, digits and hyphens, an `is` name that isn't
   a slug (§3.2.4), a property name that isn't a CSS ident, a value containing
   `{`, `}`, `;`, `<` or `/*` or an unbalanced quote, and a `running` entry
   whose `area` isn't one of the 16 margin boxes. `content` is written as a CSS
   string, so any text is safe in it. A dropped value fails the way a typo does
   — the browser would ignore it anyway.
1. Loads Google Fonts via `<link>` tags for each entry in `fonts`, requesting
   the default variant set (400, 400 italic, 700, 700 italic) for each family
   (Google skips names it doesn't serve, which leaves installed fonts to Chrome;
   §4.4).
2. Resolves font aliases in `elements` and `is` to actual family names.
3. Emits `@page { size; margin-inside; margin-outside; }` from `page`.
4. Generates CSS rules for each element, mapping the nested structure to the
   appropriate CSS selectors.
5. Generates `.is-*` classes from `is`.
6. Applies chapter/part number formatting from `numbering`.
7. Emits page-number `@page` rules from `numbering.pages`, and margin-box rules
   from `running`; both read the page map's CSS variables (§4.7, §4.8).
8. Resolves image slugs (`{illustration: slug}`, `{dropcap | image: slug}`)
   against the book's `images/` directory, trying `<slug>.svg`, `.png`, `.jpg`,
   `.jpeg`, `.webp` in that order and using the first match. A resolved drop-cap
   image stands for the paragraph's first letter, which becomes its `alt`; an
   unresolved one falls back to the typeset initial. An unresolved illustration
   slug renders a visible placeholder, not an error:
   `<div class="illustration-placeholder" data-slug="<slug>">` reading "No image
   named <slug> yet" over "Click to add one". The copy is part of the render, so
   a `bml export` proof prints it too, and the page map warns of it (§5.4); the
   editor makes it a way to add the image (§7.6).
9. Resolves `{ref: slug}` to the target's page number: the page map (§4.7)
   records the page each anchor lands on, and its folio is written into the
   `a.ref` link as text.
10. Generates the table of contents for a `{matter: toc}` block from the
    document tree (§3.4.6): one `.entry` row per item, classed `toc-front`,
    `toc-part`, `toc-chapter`, `toc-heading` or `toc-back` (rows under a part
    also `in-part`), each holding optional `.number` and `.subtitle`, a `.label`
    link, an empty `.leader`, and a `.page` link whose text is the target's
    folio from the page map, in its zone's page-number style (§4.7). If the toc
    block contains manuscript prose, that prose is used verbatim instead.
11. Places `{note:}` content as footnotes or endnotes per `notes.placement`
    (§4.9).

### 4.11 Section: `toc`

What the generated contents (§3.4.6) lists beyond the structure it always lists.
Everything _visual_ about the contents is CSS under `elements.toc` (§4.5).

```json
"toc": { "headings": true }
```

- `headings` — list level-1 `{heading: slug}` entries under their chapter,
  indented one step further than the chapter row (class `toc-heading`). Only
  headings with a slug are listed, since only they have an anchor to link to;
  `{subheading}` is never listed. Default `false`. Only headings that are direct
  children of the chapter are listed — a heading nested inside a `{quote}`,
  `{sidebar}`, `{is:}`, or `{columns}` block belongs to that block, not to the
  chapter's outline, and is never collected into the contents.

---

### 4.12 Section: `ebook`

What the e-book export (§7.8) carries that print has no use for. Every key is
optional.

```json
"ebook": {
  "identifier": "urn:isbn:9780000000000",
  "language": "en",
  "cover": "cover"
}
```

- `identifier` — the package's unique identifier (`dc:identifier`). Default: a
  `urn:uuid` derived from the book slug and edition, the same on every export,
  so a reader's library sees a re-export as the same book. Set an ISBN urn here
  to publish through a store.
- `language` — the older spelling of the top-level `language` (§4.2), read only
  when that is unset.
- `cover` — an image slug in `images/`. Becomes the package's cover image and
  the first page of the spine.

---

### 4.13 Themes

A theme is a preset look laid over a book's metadata, not a section of it:
nothing in `metadata.json` records which theme a book has. The themes are an
array in `templates/themes.json`, shown in name order, each
`{ slug, name, description, fonts?, elements?, numbering?, running? }`, read by
`metadata/themes.ts`.

**House = template.** Each theme is written as overrides on the House look: the
`fonts`, `elements`, `numbering` and `running` of `templates/metadata.json`.
House itself is `{}`, so a new book and House can never disagree. A theme's look
is House deep-merged with its overrides: objects merge key by key, arrays and
strings replace, and `null` deletes the House key.

**What a theme owns.** Applying a theme changes only these, and replaces them
rather than mixing with the book's:

- `fonts` — the look's aliases are set; the book's other aliases (`mono`, any
  alias an `is` style uses) stay. `colors` (§4.15) are the book's, never a
  theme's: a look's elements may name them, and applying one leaves them as they
  are.
- `elements` — each element the look names replaces the book's entry for it
  wholesale. Elements it doesn't name stay.
- `numbering` — `chapters` and `parts` `style`/`prefix`/`suffix`; `pages`
  `css`/`position`/`gap`, `openers.position`, and each zone's `style`. These are
  cleared first, so a key the look leaves unset falls back to the renderer's
  default (Caslon's folio in the head goes back to the foot under House). Never
  any `show`: whether numbers appear is the book's choice. A zone's own `css`
  stays.
- `running` — replaced wholesale, but for `show` (§4.8), which stays the book's.

Never touched: `page`, `is`, `notes`, `toc`, `openers`, `ebook`, `language`,
`name`, `spec`, and any key this schema doesn't know.

**A new book** can start from any theme: its `metadata.json` is the template
with the theme applied (§7.9). House, or no theme, is the template as it is. One
made in the app also gets the paper the author's browser locale suggests:
`sheet` `"letter"` and `size` `"5.5in 8.5in"` where letter is the local paper
(CLDR's US-Letter regions: the US, Canada, Mexico, the Philippines and parts of
Latin America), otherwise `sheet` `"A4"` and `size` `"A5"`. `bml new` keeps the
template's own page.

### 4.14 Section: `openers`

What an opener page carries beyond its number and title. Page furniture, not
text, so the manuscript says nothing about it.

```json
"openers": { "book-title": true }
```

- `book-title` — the book's title (the title page's `{title}`, as for running
  heads, §4.8) set above the first chapter's number, as many trade editions open
  the text. It renders as `<p class="book-title">`, first in that chapter,
  styled by `elements.chapter.book-title` (centred by default). Default `false`.
  Only the first chapter of the body carries it, inside a part or not.

### 4.15 Section: `colors`

Named book colors, like font aliases (§4.4): a name → any CSS color.

```json
"colors": { "ink": "#000000", "rubric": "#9e2a1e" }
```

- A `color` or any `*-color` value (`border-left-color`,
  `text-decoration-color`) that is one of these names becomes its color, in
  `elements`, `is`, page numbers and running heads. Any other value is CSS as
  written; so are shorthands (`border: 1px solid rubric` is left alone).
- `ink` is the text color: the template sets `elements.body.color` to `"ink"`,
  so every part, running head and folio inherits it (§4.7, §4.8) unless it names
  another. Changing a color recolors everything that names it.
- The template ships `ink` alone; a book adds its own. A book without `colors`
  sets in the browser's black.

### 4.16 Section: `one-page`

Which matter pages are held to a single page. A display page is one page by
nature, and holding it there means no edit to it can push a page onto the rest
of the book.

```json
"one-page": { "copyright": false, "foreword": true }
```

- Keys are matter types (§3.4); `true` holds that type's section to one page.
  The display types (half-title, title-page, copyright, dedication, epigraph,
  colophon) default to `true`, every other type to `false`.
- A held section never breaks onto a second page: what doesn't fit is cut at the
  foot of its text block, whole lines kept, and the page lists a warning ("Title
  page runs past one page; the rest is cut") that never blocks an export
  (§4.10). What follows it starts where it would have had the section fit.
- The style panel's Whole page block on each display page sets it as "One page".
- The renderer marks a held section `data-one-page`; `renderer/folios.js` ends
  its flow at the page's foot, one flow or a segment alone (§7.6).

### 4.17 Section: `ornaments`

Art and rules fixed to the page, measured from the trim. Page furniture, not
text: the manuscript says nothing about them and they never move a line. Keys
are matter types (§3.4), `part` and `chapter`; each holds a list.

```json
"ornaments": {
  "part": [
    { "kind": "rule", "style": "double", "inset": "7mm" },
    { "image": "bloom", "drawn-for": "bottom-left", "at": ["top-left", "bottom-right"], "size": "30mm" }
  ],
  "chapter": [{ "kind": "frame", "image": "vine-frame", "pages": "all" }]
}
```

- `kind` — `art` (default), `rule` or `frame`.
- `image` — a slug in `images/`, for `art` and `frame`. A slug with no file sets
  nothing.
- `at` — for `art`: spots, either corners (`top-left`, `top-right`,
  `bottom-right`, `bottom-left`) or edge centres (`top`, `right`, `bottom`,
  `left`), one kind per placement.
- `drawn-for` — the spot the art faces as drawn, default the first of its kind.
  The art is turned, not mirrored, to each other spot.
- `size` — for `art`: the square each piece sits in, default `25mm`. The art
  hugs the page's edge within it.
- `style`, `width` — for `rule`: `single` (default), `double` or `thin-thick`;
  the thin line's width, default `0.75pt`.
- `inset` — from the page's edges, default `6mm`.
- `pages` — `first` (default) or `all` pages of the section. A `part` is always
  `first`: its section holds its chapters.

They are set at assembly, like folios, so an edit to them lays nothing out.
Blank pages and plates carry none. The EPUB has no pages and carries none. Art
over a running head or page number lists a warning; it never blocks an export
(§4.10). Art under 200 dpi warns once per image on the page.

## 5. Module Contracts

These are the contracts each module must satisfy, per the layout in §1. Plan 0
(§9) implements §5.1–§5.3; Plan 1 implements the live half of §5.4; Plan 5
implements the print-export half.

### 5.1 `parser/` — BML → tree

- `parse(source: string): BmlDocument` in `parser.ts`. Pure function, no I/O.
- `BmlDocument = { frontMatter: FrontMatterBlock[], body: BodyBlock[], backMatter: BackMatterBlock[] }`
  — the full node type hierarchy (chapters, parts, paragraphs, epigraphs,
  verses, illustrations, sidebars, columns, `is` blocks, lists, notes, all
  front/back matter variants) is defined in `parser/types.ts` and mirrors the
  tag reference in §3.9 one-to-one.
- Any UI that needs to reflect document structure (the project tree, §7.2;
  sentinel click targets, §7.4) walks this tree — it does not re-parse BML
  itself.
- `parser_test.ts` is the executable specification of the grammar in §3: one
  test per construct, covering the closing-form rules in §3.2.3 in particular.
  When BML syntax is extended later, tests are added here first.

### 5.2 `metadata/` — styling config → CSS

- `loadMetadata(bookDir: string): Promise<Metadata | null>` in `loader.ts`,
  applying `upgrade.ts`'s on-load schema upgrades so a book written against an
  older shape keeps working and converges on the current one when next saved.
- `Metadata` type tree in `types.ts` mirrors §4's schema one-to-one
  (`PageConfig`, `Elements`, `Numbering`, `Running`, etc.).
- `page-setup.ts` resolves a `page` section into the full physical setup of §4.3
  — sizes parsed, named setups matched, imposition derived, unusable
  combinations named. Pure and free of Deno APIs so the browser-side
  configuration panel and the print exporter share it (§7.5, §7.7).
- `css-generator.ts` exports four functions, all consumed by both preview and
  export since Paged.js is the single pagination engine (§6):
  - `generatePagedCSS(metadata, { bookTitle }): string` — `@page`, numbering,
    and margin-box rules targeting Paged.js, reading the page map's CSS
    variables for folios and running heads (§4.7, §4.8).
  - `generateDomCSS(metadata): string` — plain per-element selector rules
    (fonts, sizes); ordinary page CSS.
  - `generatePaintCSS(metadata): string` — every declaration `isPaint(prop)`
    holds for (`color`, `*-color`, `opacity`, `text-shadow`, `box-shadow`; never
    a `--custom` property), which the two sheets above leave out: the DOM rules'
    paint under their own selectors, the body's ink on `.pagedjs_margin`, and
    folio and running-head paint on the margin box Paged.js's own rule for that
    `@page` would match. Loaded after every layout sheet, so a color change lays
    out nothing.
  - `generateFontLinks(metadata): string` — `<link>` tags for Google Fonts,
    resolved from `fonts` aliases.
- `css-generator_test.ts` covers each generator function against representative
  metadata fragments.

### 5.3 `renderer/` — tree → HTML

- `render(doc: BmlDocument, opts: { numbering?: Numbering }): string` in
  `render.ts` — walks the parsed tree and emits semantic HTML (one element per
  BML construct), applying chapter/part number formatting from `opts.numbering`.
  Used identically by both consumers in §5.4 — it emits plain semantic HTML and
  has no knowledge of pagination.
- `base.css` — base structural CSS (page box baseline, typography resets) that
  is always included, independent of any book's `metadata.json`.

### 5.4 `server/` — one pipeline, two consumers

Both entry points compose the same pipeline — `parse` → `render` →
`generatePagedCSS` + `generateDomCSS` + `generateFontLinks` (§5.1–§5.3) — with
Paged.js as the single pagination engine. Because preview and export share the
layout engine, the preview is the export by construction.

- `dev-server.ts` — **live preview** (§6, §7.6). Serves the pipeline output to
  the browser wrapped with Paged.js for on-screen pagination, and pushes updates
  over a WebSocket whenever a watched book's `manuscript.md`/`metadata.json`
  changes.
- `print-export.ts` — **print export** (§7.7). Prints the Paged.js document to
  `book.pdf` at trim size via headless Chrome, then imposes at the PDF level
  (pdf-lib) onto sheet-sized pages. Preview == export still holds: the pages are
  Paged.js's own, untouched.
- `history.ts` — **version history** (§6, §7.10). Snapshots, thinning and
  restore over a `BookStore`, so it runs in the browser too; `history-diff.ts`
  is its paragraph and style diff.
- `epub-export.ts` — **e-book export** (§7.8). The same `render()` output,
  without Paged.js: split at the article's top-level blocks into XHTML documents
  and zipped as EPUB 3. Reflowable, so nothing from the page map applies.

**Page map and the multi-pass driver.** Paged.js only fragments; folios, TOC and
`{ref}` numbers and running heads come from the page map (§4.7) that
`renderer/folios.js` builds from the finished pages. TOC and ref numbers are
written into the flow before layout from a _seed_ (anchor id → folio text), so a
render is only right once the folios it produces are the ones it was seeded
with. `toHtml` (shared by `bml render` and print export) sets
`PagedConfig.auto = false` and inlines a driver that runs on load: it takes the
book's `<style>` once and lays the book out through its segments
(`BuildResult.segments`, cut where pages are forced to break): each with its own
`Paged.Previewer` in an off-screen stage, then assembled into one run of pages —
blanks where a side is forced, every page renumbered and its folio, heads and
margin boxes redone (`BookPageMap.assemble`). The first pass is seeded `{}` (or
the last export's folios); a next pass re-lays only the segments that print a
number that changed (the TOC, `{ref}`), until the seed settles (normally two
passes), at most three. One Previewer's sheets are kept for printing; if the
segments' sheets differ, the book is laid out whole instead, as one flow with a
fresh Previewer per pass (`toHtml(b, { whole: true })` does that directly, and a
Chrome test holds the two to the same pages). It then sets
`html[data-paged=done|error]` and a JSON report in `html[data-paged-report]`:
`{ problems, passes, digest }`.

**Checks** run on the map after every pass — after assembly, on the book's
pages, never on a segment alone; each problem names its 1-based physical page
where it has one:

- a stranded page: no text and no image, and not a deliberate blank;
- a `{ref}` or TOC target that is on no page;
- the book's last anchor on no page — the render was cut short;
- no fixed point after three passes.

Some checks are **warnings**, listed with the rest but never blocking an export:

- a margin box (running head or folio) that runs to a second line, measured
  against the same box held to one line (§4.8);
- an illustration whose image prints under 200 dpi at its laid-out size (its
  pixel width over its width in CSS inches), as "<slug> prints at <N> dpi (300
  looks sharp)"; vector art (SVG) has no resolution and is never warned;
- an illustration with no image — its placeholder (§4.10 item 8) or a file that
  won't load — as "an illustration has no image (<slug>)".

Print export fails on any other problem, listing each as `page N: message`,
before `book.pdf` is written; `bml export --force` prints them as warnings and
exports anyway.

---

## 6. Web Application Architecture

- **Backend:** Deno throughout — the parser, metadata/CSS generation, renderer,
  dev server, and print export all run on Deno. No other backend
  language/runtime.
- **Frontend:** Vanilla TypeScript + CodeMirror 6 for the BML editor pane. The
  application surface (tree, editor, preview, a couple of form panels) does not
  need a component framework; CodeMirror provides syntax highlighting,
  decorations (for clickable sentinels, §7.4), and cursor/selection APIs for
  free, which is most of what the UI needs.
- **Live loop:** `dev-server.ts` (§5.4) watches each open book's `manuscript.md`
  and `metadata.json`, re-runs `parse` → `render` → `css-generator` on change,
  and pushes the updated HTML/CSS to the browser over a WebSocket — instant
  feedback with no manual refresh. This is the first thing built (Plan 1, §9)
  because every other feature depends on it. Updates are version-tagged: a
  client ignores versions its buffer already reflects, reloads silently when it
  has no unsaved edits, and otherwise shows a changed-on-disk banner (Reload /
  Keep mine); a save based on a stale version is refused (409) rather than
  overwriting.
- **Saving:** the service answers after it writes; there is no server-side
  debounce, and a failed write is that save's own error. A store's `watch`
  reports every change, its own writes included. Tabs over one library (the
  browser's folder or private storage) hear each other through a
  BroadcastChannel named for the library, and each version check + write runs
  under a lock (`navigator.locks`), so two tabs cannot both pass the check. The
  client keeps one save in flight per channel (manuscript, metadata) and shows
  "Saved" only when every channel is idle with nothing pending, failed or in
  conflict; a failed save keeps its edit and retries. Switching book or edition
  waits for saves; closing or hiding the tab sends them, and prompts while any
  remain.
- **Preview from the buffer:** about 150 ms after typing, the client builds the
  editor's text with the last file build's metadata, images and edition (in a
  Worker, with the service's build code) and paints it ahead of the save. The
  file's build stays the authority: only it settles the preview, saves the
  cached pages, and opens Print and Publish. When the save's answer names the
  version a push then builds, the two builds' targets are compared: equal, the
  pages stand; unequal, the file's build replaces them and the pages' footer
  says "The saved file set differently. Showing the file." A page showing text
  the file does not hold takes a "Not saved" tab at its outer top corner, on
  screen only, when its save failed (a banner says why, with Try again), the tab
  is offline (the save status reads "Marked pages are not saved"), the save was
  refused (409), or nothing confirmed it within about 3 s of the last keystroke.
  While a save is refused the pages keep the editor's text, and the
  changed-on-disk banner says "The preview shows your edits"; Load file from
  disk or Keep my edits ends it.
- **History store:** `<book>/.history/` holds every kept version (§7.10) and is
  not part of the book: no rebuild or push reacts to it, and the book zip leaves
  it out unless asked. A version is `versions/<id>.json`, where `<id>` is its
  ISO time with `:` as `-` (`2026-10-23T15-42-07.123Z`, with `-2`, `-3` for a
  collision), so names sort by time. It records the reason, an optional name,
  what changed since the version before, and a map from each snapshotted file
  (`manuscript.md`, `metadata.json`, `dictionary.json`, `editions/*.json`,
  `images/*`) to the SHA-256 of its bytes. The bytes live once each in
  `objects/<sha256>`, deflated, so an unchanged file or image costs nothing
  again. Both are written through the `BookStore`, so it is the same on disk and
  in the browser's storage.
- **One pagination engine (§5.4):** Paged.js paginates both the live preview and
  the print export. Chosen deliberately over a hybrid
  Paged.js-preview/native-Chrome-export split: (a) the preview and the exported
  file come from the same layout engine, so the preview is exact by construction
  rather than by careful synchronization of two CSS generators; (b) running
  headers (`string-set`/`string()`), `{ref:}` page numbers, and TOC page numbers
  (`target-counter()`) all require CSS features Paged.js implements and Chrome
  does not support natively. Export works by printing the already-paginated,
  sheet-imposed DOM (§5.4, §7.7) — at that point printing is 1:1 and the browser
  contributes no layout.
- **State of truth:** `manuscript.md` and `metadata.json` on disk remain the
  only source of truth. The UI never holds authoritative state client-side
  beyond an in-memory editor buffer that is flushed to disk on change
  (debounced) — no database, no separate document format.
- **Multi-book:** the app operates over the `books/` directory; a book switcher
  (part of the project tree, §7.2) lets the user move between books without
  restarting the server.

---

## 7. Feature Specifications

### 7.1 Overall Layout

```
+---------------------------------------------------------------+
| [Contents] Book · Edition  Write|Style|Publish  theme [Pages] |
+-----------+----------------------------+----------------------+
|           |                            |                      |
|   where   |   what you're changing     |      the result      |
|  you are  |                            |                      |
+-----------+----------------------------+----------------------+
```

Three columns under a fixed toolbar, decided by one rule: **left is where you
are, middle is what you're changing, right is the result.** The toolbar's mode
switch (Write Mod+1, Style Mod+2, Publish Mod+3; Mod+, also opens Style) picks
all three, and the mode persists across reloads. Shortcuts are written Mod+key:
Mod is Ctrl on Windows and Linux, ⌘ on Mac. Every one comes from one command
table (`web/src/shortcuts.ts`), and the chrome labels them for the platform
(Ctrl+Shift+F, ⌘⇧F).

Mod+K opens the command palette from any mode: one filtered list of every
command (its key on the row), every sentinel, the outline's chapters and
headings, a page by number ("12" or "page 12", counted as the footer counts),
and every style. Matching is a substring of the name or description; a leading
`{` keeps only sentinels. In Write the sentinels lead, elsewhere the commands;
with nothing typed, the last five picks come first. A pick that lives in another
mode switches there first (a sentinel or a chapter to Write, a style to Style);
one that can't run now shows dimmed and Enter passes it by. While a History
version is open, only what may run over it (§7.10) stays lit.

| Mode    | Left                    | Middle                               | Right                            |
| ------- | ----------------------- | ------------------------------------ | -------------------------------- |
| Write   | outline (§7.2)          | BML editor (§7.3)                    | preview (§7.6)                   |
| Style   | book settings and parts | the chosen part's styles (§7.4)      | preview (§7.6)                   |
| Publish | print and e-book rows   | page setup, print and e-book exports | the first signature as it prints |

The toolbar holds only what is global: the Contents toggle at the far left
before the crumb (Mod+\), drawn as a panel icon whose side is half filled while
the left column shows; the crumb (Mod+O switches the book, Mod+Alt+N starts a
new one); the modes; and at the right Undo and Redo (Mod+Z, Mod+Shift+Z, also
Ctrl+Y off the Mac), History (Mod+Shift+Y; ⌥⌘Y on a Mac, where ⌘⇧Y is taken;
§7.10), then the light/dark toggle (Mod+Shift+L). Undo and Redo work on what the
mode edits: the text in Write (the editor's history), the styles in Style and
Publish (§7.5); a button is disabled with nothing to undo. In Write the pages
hide with Mod+. (no button; while they are hidden the write pane's corner button
reads "Show the pages" and brings them back); Style and Publish always show
them. Both choices persist. The crumb reads library / book / edition. The
library step, muted so the title leads, is an icon for where the books live (a
folder on this device, or this browser) and its name (the folder's, or "This
browser"); its tooltip says where, and a click opens Change library (§7.9) to
pick another. The dev server has only its `books/`, so there the crumb starts at
the book. Gutters between the columns drag to resize them. A hidden preview
still lays out (it leaves the grid, never `display: none`), since Paged.js
paginates by measuring.

Each pane carries its own controls in a header along its top: the write pane
(Write's middle column) has Prose | Source, Aa and Spelling (the text view,
§7.3), the pages pane (the right column in every mode) none yet. Both headers
end in an expand button at the top right corner:

- **Writing expanded** (Write only): the outline and the pages leave and the
  text centres at its measure. While typing, the toolbar, footer and pane header
  (all but the expand button) fade, and return when the mouse moves.
- **Pages expanded** (any mode): the pages, or Publish's sheet view, take the
  whole width; the middle column leaves.
- In either, the mouse at the left edge slides the left column in over the view,
  and the Contents toggle pins it there; the pane header moves right of it.
- The same button or esc returns (esc first closes an open dialog, find bar or
  menu). Mod+Shift+Enter expands the pane last used, or returns (Mod+Shift+F
  stays Footnote). The expanded pane is remembered per mode.

### 7.2 Project Tree

Write's left column. Reflects the `BmlDocument` tree (§5.1) directly, grouped
under Front matter, Chapters and Back matter headings: front matter blocks,
parts with their chapters nested under them (§3.2.3), back matter blocks. Each
row is labelled by its `{title}`, falling back to the slug for a chapter and the
humanized matter type for matter ("Half title"); the half title and title page
always show their type, since their title is the book's. The book switcher sits
in the toolbar. Clicking a node scrolls the editor to and highlights the
corresponding source range, and scrolls the preview pane to the corresponding
page. The tree is read-only with respect to structure in v1 (reordering/dragging
nodes is out of scope, §8) — it is a navigation aid, not a structural editor.

### 7.3 Markup Editing Pane

CodeMirror 6 over plain BML text.

- Syntax highlighting distinguishes sentinels, slugs, key-value pairs, comments,
  and escapes (§3.2).
- Parse-on-change (debounced): the buffer is re-parsed with `parse()` after each
  edit pause; parse/structural errors (unclosed blocks, illegal nesting per
  §3.2.3, mismatched `{is:}` class names) are shown as inline gutter markers,
  not as blocking dialogs — BML tolerates an unclosed block by falling back to
  implicit-close (§3.2.3), so most "errors" are really just "here's where it
  fell back."
- Sentinels are styled by closing form (§3.2.3), one rule: nesting-close lines
  (`matter`, `part`, `chapter`) get a faint band, a hairline above and a gutter
  mark; explicit-close pairs (`quote`, `poem`, `is`, …) are joined by a 1px rail
  from opening to closing tag, so an unclosed block shows at a glance; every
  other sentinel line (`{title}`, `{author}`, `{heading}`, `{break}`,
  `{illustration}`) is small and muted; `{em}` tags dim while their text is
  italic. The line after `{title}`, `{heading}` or `{subheading}` is bold, after
  `{subtitle}` or `{short-title}` italic. A `%%` line of only box-drawing
  characters draws as a hairline rule, and a `%%` label between two rules as
  small caps.
- The selection is a green-grey tint, distinct from the quieter active line.
- The text view (in the write pane's header, §7.1) is a per-reader preference in
  localStorage, not part of the book. Two views of the same file, switched by
  **Prose | Source** or Mod+/: **Source** sets every line in the system
  monospace at 13/17 of the reader's size, with the sentinel treatments above;
  **Prose** (the default, `web/src/prose.ts`, design-language.md §8.1) sets the
  writing in the chosen face and draws the markup instead of showing it: each
  sentinel is a red small-caps rubric in the left margin (a structural one with
  its slug beneath and a hairline across the text), the line after `{title}` or
  `{heading}` is large, after `{subtitle}` or `{short-title}` italic, `{em}`
  text italic, quotes and poems indented, `{break}` a ⁂, and `%%` notes a ☞ in
  the right margin that reads on hover. Inline tags (`{em}`, `{footnote}`,
  `{ref}`) get rubrics too, `Em`, `Footnote`, `Ref`, once per line beneath its
  own. The sentinel lines, `%%` lines and `{em}` tags fold away; a click on a
  rubric, ⁂, ☞ or image shows that paragraph's markup in place, in monospace and
  editable, until the cursor leaves it. Moving or selecting into text never
  shows them, though a sentinel or `%%` line shows while the cursor is on it; a
  key that would change folded markup shows its paragraph instead. An
  `{illustration}` whose file is in `images/` draws its image (at most 12rem
  tall) above its line, its caption in italics beneath, and stays drawn while
  its markup shows. Plates, drop-cap images, illustrations whose file is
  missing, and footnote and ref tags stay as markup. This replaces Hide markup.
  The **Aa** menu holds the face (Alegreya, Alegreya Sans, or the book's body
  face), the size (12–24px, default 17), dim (Off, Paragraph, Sentence) and page
  turns (on). Dim, in either view, fades all the text but the cursor's
  paragraph, or but its sentence (one ends at `.`, `?` or `!`, with any closing
  quotes, before a space or the line's end); the margins stay. Page turns put a
  short rule and the page's printed folio (its number in the finished book,
  "vii" or "12") in the right margin beside the block each printed page begins
  in, from the last layout; a paragraph edited since hides its turn until the
  next layout lands. The text holds a reading measure of about 70 characters
  (36em), centred in the pane while the pages are hidden or the writing
  expanded. Expanded, the writing grows by 19/17 and the measure with it, and
  Prose's margins widen so notes are written out beside their line (which grows
  to hold them), page turns read "p. 12" and slugs show in full on up to two
  lines.
- The preview follows the cursor: the rendered block the cursor's line is part
  of (the nearest `data-line` at or above it) is outlined and scrolled into
  view, so the writer sees where they are on the page. The footer is split by
  column: under the editor, the writer's cell (the chapter at the cursor, the
  word count and the words added this session — "Marley's Ghost · 41,210 words ·
  +512 this session", the last in red once it is above 0 — then parse warnings,
  import notes, and "Go to style:" naming the style that block belongs to —
  "Chapter · Title", "Body text · Paragraph", a custom `{is}` name); under the
  pages, the page count and page problems. Go to style opens that style in Style
  mode, the way a preview click does (§7.4), and leaves a history entry, so Back
  returns to Write with the cursor where it was. The style is read from the
  enclosing matter type, part or chapter, the enclosing block, and the field
  sentinel whose text runs on to the line.
- Find and replace is a bar pinned to the top of the editor, in the chrome's
  colors: find and replace fields, match case / whole word / regex toggles, an
  "n of m" count, previous / next / close, Replace, All, and an "in chapter"
  scope that limits Replace All to the structural block under the cursor. The
  current hit is outlined; other hits are tinted.
- Spell check underlines (wavy, `--err`) prose words that are in neither the
  English word list (SCOWL, vendored at `vendor/scowl/en.txt`, US and British
  spellings) nor the book's `dictionary.json`, `{ "words": [...] }`, shared by
  every edition. Markup, `%%` comments and the word being typed are skipped. A
  lowercase entry matches any capitalization; a capitalized one (a name) needs
  its capital; a possessive is checked without its `'s`. Hovering an underlined
  word offers up to five suggestions and **Add to dictionary**, which writes the
  word (a possessive as its name) to `dictionary.json` through
  `POST /api/books/:book/dictionary` with `{ word }`. **Spelling** in the write
  pane's header is a menu of the word lists, English (the default) or None, kept
  with the reader's other text view choices; each language is one list in
  `vendor/` and a row in `WORD_LISTS` (`text-view.ts`), and `dictionary.json` is
  the same whatever the language.
- **EXPERIMENTAL:** `{only}` spans (§3.2.9) carry an amber mark on every line's
  gutter and a tag naming their editions; lines the open edition skips are
  dimmed.
- Sentinels are inserted from inside the editor, never a toolbar menu. Every
  insertion writes the correct open/close pair for the sentinel's closing form
  (§3.2.3) and selects its placeholder; where a snippet has a slug and a title
  (or content), Tab moves from the slug to the title.
  - Typing `{` offers completions grouped as Structure, Blocks and In the
    paragraph; each row shows the name, a description, and how it closes
    (`{/quote}`, "wraps", "point", or "—" for none). Blocks include `{only}`,
    marked experimental.
  - A selection the writer makes shows a wrap bar above it: Emphasis (Mod+I)
    wraps it in `{em}…{/em}`, Quote encloses its lines in `{quote}`/`{/quote}`,
    Footnote puts a `{footnote: slug}` anchor after it, and Wrap in… opens the
    command palette (§7.1) with `{` typed.
  - A sentinel picked in the palette (Mod+K) goes in at the editor's selection,
    enclosing it for wraps and closed blocks, else placing it after the
    selection.
  - Per-sentinel shortcuts remain (em Mod+E, chapter Mod+Shift+C, heading
    Mod+Shift+H, footnote Mod+Shift+F, quote Mod+Shift+Q, break Mod+Shift+B), in
    Write only.
- Image files dropped or pasted on the editor go in the book's `images/`
  (`POST /api/books/:book/images`, named for the file, never over one already
  there) and come back as `{illustration: slug}` / `Caption` blocks, one per
  file in drop order, at the nearest paragraph break (for a paste, the end of
  the cursor's paragraph), with a blank line either side and the first `Caption`
  selected. While a file is dragged over the editor a line marks that break,
  labelled "Drop to add an illustration here". The writer's footer says "Added
  to the book's images as <name>", or why a file was refused ("Only PNG, JPEG,
  WebP or SVG images can go in a book") and nothing goes in for it. A drag with
  no files (moving text) is CodeMirror's own, and so is a paste that carries
  text beside its files (Word and Pages copy a picture of the text with it). A
  file dropped anywhere else in the app is ignored, never opened in the tab. The
  image and the save that names it paginate once: the service holds a rebuild
  for a change to `images/` alone a moment, and the next change to the book
  takes it along.
- In the slug of `{illustration: …}` or `{dropcap | image: …}`, completions list
  the book's `images/` under "Images in this book": a small thumbnail, the slug,
  and "Not in the text yet" for an image no `{illustration:}` or `image:` in the
  manuscript names. The last row, "Add image from your computer…" ("Copies it
  into the book's images folder"), opens a file picker (PNG, JPEG, WebP, SVG),
  puts the file in `images/` as a drop does, and writes its slug; a refusal goes
  to the writer's footer. After `placement:` in an `{illustration}` tag the list
  offers `full-page` ("a page of its own") and `inline` ("in the text"), the
  placements that lay out.

### 7.4 Sentinel Styling

A visual layer over the _existing_ `metadata.json` schema (§4) — no new file
format, no new schema. In Style, clicking a sentinel's rendered output in the
preview opens its style in the middle column; in Write the same click moves the
editor cursor to its manuscript line (the nearest rendered block's `data-line`).
Page furniture (page numbers, running heads) has no source line, so a click on
it always opens its style, switching to Style; a click on corner art opens its
page's Page ornaments (§4.17) the same way. The hover outline shows only where a
click would style: everything in Style, only furniture in Write. From the
editor, Go to style in the writer's footer (§7.3) opens the same style the
preview click would for that block.

The panel exposes the selector model already implicit in `elements`/`is` (§4.5,
§4.6):

- **By type** — every sentinel of this kind (e.g. all `{chapter:}` titles) →
  writes to `elements.chapter.title`. Nested sub-elements (§4.5) are their own
  entries — the Contents group lists part and chapter `number`/`label`/`page`
  separately — and a preview click resolves to the deepest matching selector, so
  clicking a part number in the contents opens `elements.toc.toc-part.number`.
  One spot can sit under several styles (a drop cap in a paragraph in the body),
  so a "Styles here" row under the view heading lists them all, outermost first,
  the opened one current: hovering one outlines what it styles there, clicking
  it opens it. An `{is}` class counts beside the base style it wraps, not
  instead of it.
- **By slug** — every sentinel sharing this slug (e.g. every
  `{is: handwritten-letter}`) → writes to `is.handwritten-letter`.
- **By single instance** — this one occurrence only, addressed by its slug, so
  the rule survives tree reorganization (per §3.2.4's slug-stability guarantee)
  → requires extending the schema with a per-slug override map, since v1 of the
  schema (§4) only supports type-wide and class-wide rules, not one-off
  overrides. This is a schema addition, tracked explicitly in Plan 4 (§9).

Style edits write CSS property values directly (matching §4.5's CSS-centric
design — no translation layer), and the live loop (§6) re-renders immediately so
the effect is visible in the preview pane without a save step.

The font picker's empty option names what the box actually renders in when it
sets no font of its own — `(unset — Crimson Pro)` for an element inside the book
body, `(unset — serif)` for the body itself (base.css), and the body's font for
a margin box, which is outside the body but given its fonts (§4.7, §4.8).
"Inherit" would be a lie for the last two.

### 7.5 Document Configuration Panel

Form UI mapped 1:1 to `metadata.json`'s `page`, `fonts`, `numbering`, `running`,
and `notes` sections (§4.3, §4.4, §4.7–§4.9) — replacing hand-editing JSON for
the settings that apply to the whole book rather than one sentinel type. Its
style settings are Style's columns and its print settings Print's (§7.1).
Includes:

- Page setup as one unit (§4.3): the book page size (named presets and custom
  dimensions), its margins, the sheet, folios per signature (or a booklet),
  duplex, and for backs printed by hand the flip and back order — with the
  derived imposition (pages across a sheet, folios and cuts per sheet, sheets
  per signature, leftover paper) shown live as those change, and an unprintable
  combination reported here rather than at export time
- The first signature drawn as it prints: each sheet's front and back with the
  book pages that land on it, from the same `impose()` export uses, and lines
  only where binding marks will print them (§7.7), so the drawing and the paper
  agree; with marks off the note beneath says how to fold. Tabs in the sheet
  view's pane header switch between this Layout and the sides as they print: the
  book's own pages on the sheets Print sheets sends, a back as it looks once the
  sheet is turned over. A duplex run has one such tab, Print (each sheet's front
  beside its back); by hand there are two, Fronts and Backs, one per run. The
  tab is the reader's for the session, not the book's
- The Publish view grouped by what the author is making: **Binding** — Paper
  (the page size, with a link to Style's Page view that Back returns from, and
  the sheet), Folding (the fold, Auto naming its pick, and what the setup
  derives to), Signatures (hidden for loose leaves), Binding marks (§4.3), and
  Print (auto duplex or by hand, the by-hand flip and back order, and the Print
  sheets buttons, §7.7); **PDF**, the pages in reading order at the page size,
  one per printed page (Print pages; Save as PDF gives the file `book.pdf` would
  be); and **E-book** (Export EPUB, Mod+Shift+E, §7.8). All printing runs in the
  browser; proofs and the sheet PDFs on disk are `bml
  export`'s
- Font aliases (name → font family, with a searchable picker over every Google
  family and the fonts installed on this Mac, each drawn in its own face, and a
  warning under a family that is neither; §4.4)
- Book colors (§4.15), after Fonts in Style's Book group: one section per color
  with one picker showing it, "Used by" chips, and for any but `ink` a name and
  Remove; Add a color. A rename follows every style that names the color. Every
  part's style picks from the book's own: a Font select of its fonts and a Color
  select of its colors (with a chip of the color the text sets in now; Page
  numbers and Running heads have the Color select too), each "Inherited · …"
  first and followed by an "Add new font" / "Add new color" link to the Fonts or
  Colors view. Each style entry has a kind (block, span, row or page) that picks
  the settings it shows: block, Font, Size, Style, Align, Space above/below;
  span, Font, Size, Style; row, Font, Size, Style, Space above/below; page, One
  page (display pages only) and Position on page (the copyright page only, which
  alone offers Line gap in Add), plus extras for named entries. Any setting the
  book sets shows too. An "Add a setting" row lists the fitting settings not
  shown, grouped, with a search and "Any CSS property…"; an added setting shows
  inherited values greyed and writes nothing until changed. × removes every
  value the setting shows in one undo step. A control claims a value only if it
  can show it; every other property gets its own code row (`font-weight: 500`, a
  `calc()` size), so everything the book sets is on the panel. A row whose value
  a shorthand decides says so: "Set by margin", or "Overridden by margin" for a
  value written before it. Key order is CSS order, so an edit there writes its
  key after the shorthand. Underline, Line spacing (a multiple of the size,
  `line-height: 1.2`, stepping by 0.05) and Color live in Add and show whenever
  set; Style is Italic and Bold beside the case, and Letter spacing appears
  under it when the case is capitals or small caps. Chapter and part have an
  Opener page entry (Sink; Start on: Run on, New page or Right-hand, lit at the
  page's default when unset) whose Add offers only "Any CSS property…", since a
  setting there styles the whole chapter; the title page and half title a Whole
  page entry, and Illustration has Width and Space. Book parts have no More CSS;
  Page numbers and Running heads keep theirs, with the same Style row and Line
  spacing.
- A book part of several style entries is an outline: a row per entry, whether
  the book uses it or not, nested ones under their parent, and one open at most.
  A closed row says what its entry sets in plain words, the first four and then
  "+2 more"; with nothing set, "Follows Part rows" when the text takes its look
  from another row, else "Nothing set". A click on the pages opens the entry
  clicked; otherwise a part opens at its first entry with something set, else
  its first. Opening another row closes the open one, and a click on the open
  row closes it; neither writes anything. Undo, a trip to Publish and an outside
  change keep the open row; another view forgets it. A setting added but not
  filled in stays until the book closes. Reset, at the open entry's foot, clears
  that entry's own settings, never a nested entry's, and Reset to inherited, at
  the part's foot, every entry's and its ornaments; each is one undo step. A
  part of one entry shows it open, with no row.
- Chapter/part numbering style, prefix/suffix, show/hide. With no style no
  number prints, so None is lit and Show is off; turning Show on also picks 1,
  2, 3
- Running header/footer entries per margin box, odd/even
- A running head's Content (Left pages, Right pages) offers Chapter range (§4.8)
  when chapters run on (`elements.chapter["break-before"]: "auto"`) or the side
  already prints one; choosing it turns `running.show.chapters` on, as a page of
  several chapters always holds a chapter start. Under it a Label select: None
  (`{range}`, the key unset), Part title (`{part} {range}`, disabled with "this
  book has no parts" when it has none), Book title (`{book}
  {range}`) or
  Custom text…, which shows a token field (`design-language.md` §6.15) starting
  at `Chapter {range}`, with Range, First, Last, Part title and Book title chips
  whose examples follow the chapter numbering style, and a switch, "Different
  wording when a page holds several chapters", that adds a second field
  (`range-label-many`, seeded with "Chapter" made "Chapters"; off deletes the
  key but the panel keeps the text for the session). A preset moves the custom
  template to `range-custom` and Custom brings it back. A hint gives the range
  it prints and links to the Chapter openers switch. Chapter title on a book
  whose chapters have no titles warns that the head is empty.
- A running head's Content also offers Custom text…, a token field
  (`design-language.md` §6.15) writing `label` (§4.8), with Chapter title,
  Chapter number, Part title, Part number, Book title and Author chips. Chosen
  from another Content it starts as that content's template (Chapter title →
  `{chapter}`, a literal → its text), from Nothing or Chapter range as
  `Chapter {number}`.
- Which pages also carry the running head (`running.show`, §4.8): "Also show on"
  lists the book's sections in groups, Chapter openers, Part openers, Front
  matter and Back matter (a group only when the book has one), each folded under
  a row with the group's switch and how many of its sections are on ("3 of 5").
  Unfolded, a row per section: its title (an untitled chapter or part is
  "Chapter 2", "Part 1", a chapter counted within its part), the page it starts
  on ("Page 12", "–" until laid out) with a chapter's part after it ("Page 12 ·
  The First Book of Nephi"), and its switch. The group's switch shows mixed
  (half lit, knob midway) when its sections differ; flipping it sets every
  section and clears the exceptions. A last row, Blank pages and plates, has one
  switch. Switching a chapter or part lays nothing out, only renumbers.
- Which pages print their page number (`numbering.pages.show`, §4.7): "Show on"
  in the Page numbers part, the same list as the running heads' "Also show on",
  lit where Chicago prints a folio until a switch says otherwise. Chapter and
  part openers keep a section of their own for where their number sits (a drop
  folio, `openers.position`).
- Note placement: footnotes vs. endnotes, lit at Chapter end when unset (§4.9)
- A **Style file** view, under no group at the foot of Style's nav: the
  edition's whole JSON (`metadata.json` or `editions/<name>.json`) in a code
  editor. A change saves half a second after the typing stops, or on leaving the
  view, and only the sections that differ are written. Text that can't be saved
  is held, and nothing reaches the disk or the pages: bad JSON (naming the line
  when the browser does), a known setting of the wrong type, or a changed
  `spec`. One line says why, the nav row reads "Not saved", and the text waits
  through trips to other views; closing the book asks first. A setting the app
  doesn't know is kept. When the settings change elsewhere, text with nothing
  held follows; held text stays, with Reload it to take theirs. The E-book
  section links here for the cover and identifier.
- Undo for style edits (the toolbar's Undo and Redo, §7.1): in Style and Publish
  they take back the session's style edits one at a time, a theme's Replace
  included, opening the view each was made in, at the entry it changed, so the
  change shows. Quick edits to one section, a stepper's clicks or a typed
  number, are one step. A change to `metadata.json` from outside (another tab,
  the disk) clears both, since an old step would overwrite it. A reload from
  disk never joins the editor's history.
- Style's Book group opens from the keyboard too: Mod+Shift+1–4 for Theme, Page
  size & margins, Fonts and Body (⌥⌘1–4 on a Mac, where ⌘⇧3 and ⌘⇧4 take
  screenshots).
- A **Theme** view, first in Style's Book group: a grid of cards, one per preset
  theme (§4.13), each drawn in the theme's own fonts (its name in the display
  face, a chapter label, a line of body text and the description), in name
  order. When the book's look matches no theme (applying any would change it), a
  **Custom** card comes first, drawn in the book's own style and naming its
  fonts. The pressed card is the previewed theme, or with none the book's own:
  Custom, or the theme it matches; clicking that card discards. Clicking a card
  previews the theme: the preview shows the book built with the theme applied
  and nothing is saved. A row stuck to the top of the Theme view, next to the
  cards, reads "Previewing {Theme}" with **Apply…** and **Discard**. While a
  theme is previewed, live updates are held rather than shown; a manuscript
  change rebuilds the previewed theme with the new text. Discard, leaving the
  Theme view, switching mode or switching edition ends the preview and shows the
  newest build of the book's own style. Clicking another card switches the
  preview to that theme.
- **Apply…** always asks first, in an in-page dialog: "Apply {Theme} to
  {edition}? Fonts, part styles, chapter numbering and running heads change.
  Page size, margins and your custom styles stay." Its choices:
  - **Apply as new edition** (the recommended one): the current edition stays as
    it is; a new named edition (slug from the theme, de-duplicated: `caslon`,
    `caslon-2`, …) is copied from it with the theme applied, and the app
    switches to it.
  - **Replace this edition's style**: the theme's `fonts`, `elements`,
    `numbering` and `running` replace the edition's, saved like any panel edit
    (version checks and the changed-on-disk banner apply). Mod+Z undoes it.
  - **Cancel** closes the dialog and keeps the preview.

### 7.6 Preview Pane

The right column in Write and Style (§7.1): the live, print-accurate spread
view, under the pages pane's header, whose corner button expands it to the whole
width (§7.1).

**Zoom.** The pages open at Fit spread: a spread fits the pane's width (never
larger than 1:1) and follows it as the pane resizes, and the header reads `Fit`.
A percentage is a scale of the page's true size (100% is 1:1) and holds whatever
the pane's width. The header's `−` `Fit` `+`, just before the expand button,
steps by 10% from 20% to 400%, starting from the size on screen; the middle
button opens a menu with Fit spread and Fit page (one whole page fits the pane,
centred, as a percentage); Mod+= and Mod+− step, Mod+0 fits the spread, while
the pages are shown (otherwise the browser zooms). Mod-scroll or a trackpad
pinch over the pages zooms continuously between 20% and 400% around the pointer;
the buttons and menu zoom around the pane's centre. Wider than the pane, the
spread stays side by side and the pane scrolls sideways. Zoom is the reader's
own (remembered in the browser, `preview-scale`), not the book's: it is CSS zoom
over a layout made at 1:1, so it never re-renders and never reaches paper. The
sheet view in Publish has no zoom.

**Turning pages.** Alt+] and Alt+[ move to the next or previous page, the next
spread when pages sit side by side; Alt+Shift+] and Alt+Shift+[ to the next or
previous chapter or part opening. On a Mac they are ⌃] and ⌃[ (with ⇧ for
chapters), since ⌥] and ⌥[ type ’ and ‘. The page lands centred, so the footer's
indicator names it.

**Inspect.** The header's Inspect toggle (Mod+'), after zoom, turns the pages
into something to point at, as a browser's element picker does; it starts off
and isn't remembered, and clicks on the pages then belong to it rather than
going to the source line or the style. Pointing at a block outlines it in blue,
shades its space above and below (amber), its first-line indent (green) and its
content (light blue), and tags it with its name, its size in the book's own
units (mm when the page size is metric, else inches) and its face and size of
type. A click pins it, with a minium outline: the block, or a span clicked
directly (an italic, a cross-reference, a drop cap, a footnote reference), or,
below a page's last block, the empty space that makes the page short. With
something pinned, holding ⌥ while pointing at something else draws the distances
between them. A running head or page number the page map dropped (a chapter
opening, a display or blank page) shows as a dashed ghost in its margin box, and
can be pinned too. A click on the desk unpins; esc unpins, then leaves Inspect,
then returns an expanded pane.

What is pinned opens the drawer under the pages: a breadcrumb of where it sits
(Body › the chapter's title › Paragraph › Line 3; each crumb pins that), the
reasons it sits where it does, each with where the reason comes from (a Style
setting, the page map, the layout, the book's defaults: "Starts a new page",
"Continues on page 29", "Not printed: this page opens a chapter"), its box
(space above and below, first-line indent, width × height) and its type (face,
size, leading, alignment, hyphenation), a value the element doesn't set itself
greyed with where it comes from. A block lists its lines as numbered chips; a
chip pins that line, drawing every line's baseline and marking a word the line
breaks with a hyphen. Show in manuscript and Open in Style go where a click
would in Write and Style. The drawer only explains; changing a value is Style's.

Every mark is drawn in a layer of its own over the pages, never in them, and
only on screen: nothing of Inspect reaches the print sheets or a PDF. Publish
has no Inspect.

```
+-------------------+  +--------------------+
|                    |  |                    |
|     Odd Page       |  |     Even Page      |
|                    |  |                    |
+-------------------+  +--------------------+
```

Rendered via the live preview pipeline (§5.4, §6), updated over the WebSocket
whenever `manuscript.md` or `metadata.json` changes. Must faithfully reflect
page size, margins, running headers, page numbers, verses, columns, and table of
contents exactly as the print export (§7.7) will — the whole point of the live
preview is that it is not an approximation.

The preview lays the book out a segment at a time, as export does (§5.4): each
front or back matter section, part opening and chapter whose text, styles and
printed page numbers are unchanged comes from the browser's cache (IndexedDB),
so an edit to one chapter lays out that chapter, and the contents again only if
its page numbers moved. An edit dims the pages from the edited one to its
chapter's end, from the moment of the edit; the chapter's other pages and the
other chapters stay as they are. Only the pages the edit moves are laid out
again, from the edited page until the layout rejoins the old pages (a page
ending where an old page ended), and they land in place. Laid out again to as
many pages with the same zones, titles and anchors, they change no other page,
so nothing else on screen moves; otherwise the folios after the chapter move
when the book is assembled. A display page held to one page (§4.16) always lands
in place unless its zone, titles or anchors change. Whole chapters (an edit that
reaches several, a chapter whose first page changed, a style change, a book's
first build, a new version of the app) are laid out nearest the pages in view
first, a first build from the chapter the reader opened at, with "Setting type…
N of M pages" at the pane's foot ("N of M chapters" on a first build, which has
no page count yet). Each lands as it finishes, and a landing never moves the
view; pages being laid out are never shown before they land. After a style edit
the pages of chapters still to be laid again stay up in their old look, dimmed,
beside those already landed in the new. A page with an earlier chapter still to
be laid again shows its folio and running heads dimmed: the number is the
current one and may still move, as may the page's side. Where an earlier chapter
has never been laid (a cold open mid-book) the folio is a dash, the running
heads are left off, and the footer names the chapter instead of the page. A
blank or display page has no mark. Contents and cross-reference numbers are body
text: while the page numbers they read are moving only the numbers dim, and
their pages are laid again once the numbers settle. The book is **settled** when
every chapter is laid under the current text and styles and the page numbers
have stopped moving: then the count goes, the footer's "Page N" gains "of M",
Publish checks every page and its sheet counts are final, and Print is enabled
("You can print when every page is set"); EPUB export does not wait. A render
with no edit behind it (a change on disk, a restore) dims nothing. Opening a
book shows its cached pages before its first build arrives. The layout keeps
going in a background tab. An update that arrives mid-render abandons that
render and starts its own, so a run of edits costs one render after the last,
not one per edit.

Only the pages near the view are in the document; the rest wait in the cache and
are set as the reader scrolls toward them, and a page seen before it is set
shows as a skeleton of its size. A page's margin, ornament and image checks run
as it is set, so the page problems are complete only after Publish's check has
set every page once (§7.7).

An illustration whose image is missing shows its placeholder (§4.10 item 8). In
Write, a click on it moves the editor's cursor to its line, as any page click
does, then opens the file picker; a file dropped on it is taken too. Either way
the file goes in `images/` under exactly the placeholder's slug (its extension
from the file), and the rebuild shows the image. Any slug safe as a file name
can be filled (`orchard.1943`, `Orchard 1943`); one that is empty, starts with
`.`, or holds `/`, `\` or a control character is refused. A slug is taken only
by a file the renderer can show (a `harbour.tif` doesn't block `harbour`). A
taken slug or a refused type is reported in the footer note. In Style the
placeholder is the illustration's style target like any other part.

Every illustration under 200 dpi at its laid-out size, and every placeholder, is
a page-map warning in the page problems (§5.4). While the editor's cursor is on
an illustration — its `{illustration}` line or its caption line — the footer
note says "Prints at N dpi here; 300 looks sharp", in the warning color below
200.

### 7.7 Page Setup & Print Imposition

The one subsystem with no analogue in §5's other modules — a new algorithm, not
an adaptation of existing logic. This is where "book pages" (the trim size the
manuscript is laid out at, e.g. 5.5in × 8.5in) get imposed onto physical
"sheets" (what the printer/binder actually prints on, e.g. US Legal) for
hand-binding.

**Configuration** (from `metadata.json`'s `page` section, §4.3): `sheet`, `fold`
and `folios-per-signature`, resolved together with `size` by
`metadata/page-setup.ts`.

**Binding model.** A **folio** is one folded piece of paper: 2 leaves, 4 book
pages, folded down the spine. Folios nest inside one another to form a
**signature** of `folios-per-signature` folios (= `folios-per-signature` × 4
book pages); the book is a sequence of signatures. `fold` says how a printed
sheet becomes folios:

| `fold`   | The sheet                                   | Grid             | Pages a sheet |
| -------- | ------------------------------------------- | ---------------- | ------------- |
| `folio`  | folded once, down the spine                 | 2 × 1, landscape | 4             |
| `quarto` | folded twice: head, then spine              | 2 × 2, portrait  | 8             |
| `octavo` | folded three times: spine-wise, head, spine | 4 × 2, landscape | 16            |
| `cut`    | cut into pieces, each folded once           | derived, below   | 4 × pieces    |
| `leaves` | cut into single leaves, no fold             | derived, below   | 2 × pieces    |

**True folds** (`folio`, `quarto`, `octavo`) halve the whole sheet each time, so
each page gets an equal cell of the sheet (`sheet ÷ grid`) and a page must fit
its cell. Each fold takes one half **back** behind the other, with the printed
front facing the folder: "v" folds take the left half behind the right, "h"
folds the top half behind the bottom; folio is v, quarto h v, octavo v h v. The
last fold is the spine. Folds that end up at the head or fore edge (quarto's
head; octavo's head and fore edge) join leaves that must be slit before sewing,
and are trimmed away. A folded sheet carries `cols × rows / 2` folios that nest
as one, so a true fold rounds `folios-per-signature` up to whole sheets, and
several folded sheets nest one inside the next. A quarto's head-to-head rows
mean its top row prints upside down; so does an octavo's.

**Cut then fold** (`cut`) tiles the sheet in a grid of `cols` × `rows`: `cols`
is the largest **even** number of page-widths that fit across the sheet, `rows`
the number of page-heights that fit down it, evaluated in **both sheet
orientations** with the one yielding more pages winning. A tie goes to the
single-row landscape layout, which needs fewer cuts. Each pair of columns is one
folio, so a sheet carries `rows × cols/2` folios, separated by `rows − 1` cuts
across and `cols/2 − 1` cuts down each row — `rows × cols/2 − 1` cuts in all —
each piece then folded once down its center.

- 2 × 1 — no cut: the same sheet as `folio`.
- 4 × 1 — the sheet is cut at its vertical center and each half folded; one
  sheet = two folios. The page is a narrow strip of the sheet.
- 2 × 2 (**quartering**) — the sheet is cut at its horizontal center and each
  half folded. Both sheet dimensions are halved, so the page keeps the sheet's
  proportions: US Legal 8.5in × 14in quarters to 4.25in × 7in, and the sheet
  prints portrait rather than landscape. `quarto` gets the same page from the
  same sheet without the cut.

**Loose leaves** (`leaves`) tile the sheet like `cut` but any number across, odd
included: nothing folds, every piece is one leaf (its front the recto, its back
the verso), for stab, Japanese or glued bindings. There are no signatures.
Sheets are imposed **cut and stack**: slot _s_ of sheet _t_ carries leaf _s_ ·
_N_ + _t_ (_N_ sheets), so cutting the printed stack along the grid and piling
the pieces in slot order — top row first, left to right — gives the leaves in
reading order.

**With no `fold` set** the setup takes the option that puts the most pages on a
sheet side, a true fold winning a tie with `cut` (so a quartered sheet folds as
a real quarto, and a half sheet is a folio either way). `leaves` is never
picked. If nothing fits two book pages, export fails with a clear configuration
error, as does a `fold` whose cell the page does not fit.

Example, on US Legal: a 3.5in × 4.25in page is an octavo (16 pages a sheet); a
4.25in × 7in page a quarto (8); a 3.5in × 8.5in page gives `cut` 4 × 1 strips
(also 8 pages, but a very different book); a 5.5in × 8.5in page a folio (4).

**Imposition algorithm (`server/imposition.ts`, Plan 5):**

1. Take the total page count from the Paged.js-paginated document (§5.4); pad
   the final signature with blank pages up to a multiple of
   `folios-per-signature` × 4 (loose leaves: to whole sheets). When the book
   ends in `{matter: colophon}`, its page is pinned to the final page of the
   signature (the last verso) and the blanks go before it, after the body's last
   page.
2. For each signature of _F_ folios (_P_ = 4_F_ local pages), assign pages to
   folios by the standard nesting mapping — folio _k_ (1 = outermost) carries,
   on its front face, local pages [_P_−2_k_+2 | 2_k_−1] (left | right of the
   fold) and, on its back face, [2_k_ | _P_−2_k_+1] — so that folding and
   nesting reconstructs reading order. (Check, _P_ = 16: folio 1 is [16 | 1]
   front, [2 | 15] back.)
3. Pack folios onto physical sheets. `cut`: row-major, `cols/2` folios per row.
   True folds: by simulating the folds on one sheet and reading the folded stack
   as leaves (layer _i_ carries local pages 2_i_+1 facing and 2_i_+2 away),
   which gives the standard formes — quarto front [5↓ 4↓ | 8 1], back [3↓ 6↓ | 2
   7]; octavo front [5↓ 12↓ 9↓ 8↓ | 4 13 16 1], back [7↓ 10↓ 11↓ 6↓ | 2 15 14 3]
   (↓ upside down, top row first). Nested folded sheets take the signature's
   leaves from the outside in: the outermost sheet carries its first and last
   `cols × rows` leaves. Back-side layout follows `page.duplex`, whose effect
   depends on the sheet orientation the grid chose: turning the sheet about a
   left/right edge mirrors the folio **column** order (each `[2k | P−2k+1]` pair
   intact), turning it about a top/bottom edge mirrors the **rows** — which is
   that same layout rotated 180° as a whole. Those left/right edges are the
   short ones on a landscape sheet and the long ones on a portrait sheet, so
   `short-edge` mirrors columns on a 2-up landscape job and rows on a quartered
   portrait one. The exporter maps this; `duplex` always names the setting to
   pick on the printer.
4. Place each page. `cut` and `leaves` pack the pages edge to edge, the grid
   centred on the sheet. A true fold puts each page against the spine edge of
   its cell (a recto's left, a verso's right, swapped when it prints upside
   down), centred head to tail, so every leaf registers on the spine fold and
   the slack is trimmed from the fore edge, head and tail.
5. Emit the final print file via `print-export.ts` (§5.4, §6) — one output page
   per sheet side, at the sheet's physical dimensions, with the
   already-paginated book pages positioned at their exact trim size.

**Binding marks** (`page.marks`, §4.3; `server/marks.ts`) are computed once per
sheet face, in inches in the face's printed frame, and both renderers only draw
that list: dots about 1pt, hairlines, mid grey. Nothing is drawn within 0.2in of
the sheet edge, where home printers can't print.

- **Fold lines** (dashed): a true fold's folds take each half behind the rest,
  so what faces the folder stays printed-front-up and every fold line is on the
  **front**, across only the region the earlier folds left — folio: the spine,
  full height; quarto: the head fold full width, then the spine on the bottom
  half; octavo: the first spine fold full height, the head fold on the right
  half, the last spine fold on the bottom-right quarter. `cut`: one line per
  folio at its spine, on the front. None for `leaves`.
- **Cut marks** (`cut` and `leaves` only, front): short ticks on each cut line
  where it meets the sheet edges — every row edge, and the folio edges (`cut`)
  or every column edge (`leaves`). True folds have none; their slits are trimmed
  after sewing.
- **Sewing stations** (not `leaves`): dots at the spine edge of each signature's
  centre recto (the inside of its innermost folio, whichever face of whichever
  sheet that lands on) — two kettle holes `kettle` from the head and tail of the
  page, and `stations` holes evenly spaced between them.

**Output:** one `sheets.pdf` (or `sheets-fronts.pdf` + `sheets-backs.pdf` for
`duplex: none`), built by embedding `book.pdf` pages onto sheet-sized PDF pages;
`--proof` emits numbered placeholders for a one-sheet printer check (a booklet's
proof needs `--pages`, the book's page count). The files land in
`books/<book>/export/` (or `export/<edition>/`).

**Printing from the browser** (`web/src/print.ts`): the Publish tab's Print
sheets button needs no Chrome on the server. It clones the live preview's
Paged.js pages onto sheet-sized print layers laid out by the same `impose()` and
`sidesFor()` the exporter uses (one layer per sheet side, pages at their trim
size, rotated slots turned 180°), overrides `@page` with the sheet size, and
opens the browser's print dialog; `afterprint` removes the layer. A printer gets
the sheets directly; Save as PDF gives the same file as `sheets.pdf`.
`duplex:
none` is two runs, Print fronts and Print backs, honouring `flip` and
`reverse-backs`. Print pages is the same layer with a 1 × 1 grid at the page
size and no imposition. Chrome and Edge; proofs stay with the exporter.

**The check before printing** (`web/src/page-check.ts`): the preview fills only
the pages near the reader (§7.6), and a page's margin, ornament and image checks
run as it fills, so a page never viewed has not been checked. Opening Publish
fills every page whose checks are owed once, off screen under the pages' styles,
a few pages at a time, and the Print buttons stay off until it ends: "Checking
pages… 640 of 1,780" over "You can print when every page has been checked." Then
the problems are complete and nothing new turns up after the click; with
problems, Print stays on and the area says "2 pages to check before you print.",
each listed in the pages' footer with "Show page 412" (which opens the page in
Style). A page is owed again only when its segment's key, its number, side or
folio, or the numbering and ornaments change, so reopening Publish with nothing
changed checks nothing. A render starting stops the check; it starts again when
the render ends.

### 7.8 E-book Export

`bml epub <book> [--edition e] [--out dir]`, or the Publish tab's E-book
section, writes `book.epub` beside the print files in `books/<book>/export/`
(the dev server runs it behind `POST /api/books/<book>/epub`). An EPUB is a zip
of XHTML documents with a package file and a navigation document, and is
**reflowable**: the reader chooses the page size and font, so folios, running
heads, sheets and signatures have no meaning in it, and the page map (§5.4) is
not consulted.

**What it reuses.** The same `render()` output as print, with notes forced to
endnotes (there is no page foot to float to), the base CSS and the metadata's
element CSS. Font links are dropped: readers block remote resources and
substitute their own faces. Images referenced by the render are copied in.

**Documents.** The article is split at its top-level blocks: each matter block,
each chapter outside a part, and each part with its chapters becomes one XHTML
file, with the block's endnotes kept in it. HTML5 void tags are self-closed; ids
are mapped to files so `href="#slug"` links cross documents.

**Navigation.** The TOC rows (§3.4.6) become the EPUB 3 nav document, nested
parts → chapters → headings. When the book has a `{matter: toc}` block, that
block's document _is_ the nav (its title kept, the printed rows replaced by the
list) at the same place in the reading order; otherwise the nav exists for the
reader's menu only.

**Notes and refs.** Each `{footnote}` anchor is an `epub:type="noteref"` and its
note an `epub:type="footnote"`, so readers that support it pop the note up. A
`{ref}` has no page number to resolve to: it renders as a link whose text is the
target's contents label (its short title or title, else its number, else its
slug). Prose written around a page number ("on page {ref: x}") should use
edition spans (§3.2.9) to word the e-book differently.

**Metadata.** Title from the title page, author from its `{author}`, and the
`ebook` section (§4.12) for identifier, language and cover.

### 7.9 First Run & Import

A new user has no books and does not know BML. The first run is a short sequence
of one-question dialogs, and an imported manuscript is itself the tutorial: the
user lands in Write mode looking at their own words wrapped in the tags,
paginated in the house template, with the importer's notes in the footer. There
is no settings form; the editor is the review step.

**The library dialog — where books live.** One dialog in three modes, each
ending with the privacy line: _Your books are yours. Wynkyn never reads,
analyses, trains on, shares or sells your manuscripts, and never will. Free
users store everything on device._ The folder rows need the File System Access
API (Chrome, Edge, Brave); without it they stay and carry a "Chromium only" tag,
and a click fails with the browser's own error. Browser storage works
everywhere.

- **Welcome**, when no folder is remembered: "Welcome to Wynkyn", "Choose where
  your books will live. You can change it later." Three rows: _Create a new
  folder_ (recommended; Wynkyn creates a folder on your device), _Open a folder
  I already have_, _Keep books in this browser_ (nothing to set up, but browsers
  can clear site storage, so export what you want to keep).
- **Welcome back**, when the remembered folder's permission has lapsed: Chrome
  asks again before Wynkyn can open it, and only on a click. One large row,
  _Open `<name>` again_, noted with the last book open (`last-book`) when known.
  Under a small-caps "Or keep books somewhere else", compact rows without notes:
  _Open a different folder_, _Create a new folder_, _Keep books in this
  browser_.
- **Change library**, from the crumb's library step: a current row in the wash
  ("Now: the `<name>` folder" or "Now: this browser", with the book count), then
  the other kinds of library, then Cancel, which changes nothing. From a folder:
  _Open a different folder_, _Create a new folder_, _Keep books in this
  browser_. From this browser: _Create a new folder_ and _Open a folder I
  already have_, and, when the browser holds books, "Next you choose whether
  your books come along." A pick sets the library and reloads to the bare path.

**Bring your books along?** After a change from this browser to a folder, when
the browser holds books the folder lacks: "You have N books in this browser that
are not saved to the `<name>` folder. Would you like to copy them to your
folder?" _Copy them into `<name>`_ (recommended; this browser keeps its copies
too) or _Open `<name>` without them_ (they stay in this browser; switch back any
time from the library). Copying never overwrites: a book the folder already has
is left out of N and named in a warning line ("Already in `<name>`, so not
copied: …"). A copied book keeps its history (§7.10). A failed copy shows in the
dialog, which stays open.

**Create a new folder.** A location picker and a folder name (default `Books`),
with the resulting path shown. Then _Create a new manuscript_.

**Select an existing folder.** The native picker, then permission to edit. An
empty folder goes to _Create a new manuscript_.

**Choose a book.** A bare address (no `?book=`, or one naming a book the library
lacks) on a library with books opens it; a reload keeps `?book=` and skips it.
"Choose a book", with "N in `<name>`" (the folder, "this browser", or the dev
server's `books`) at the right; a "Find a book…" search, the switcher's filter;
then a row per book, its title alone. The last book open (localStorage
`last-book`, set whenever a book opens) is active and noted "Last open", else
the first row. Arrows move, Enter or a click opens, and `esc` does nothing, as
there is no book behind it. Footer: _Change library…_ at the left (no server
only), _New book_ at the right, which opens _Create a new manuscript_ over it;
Cancel there returns to it.

**Export bundle.** Over the switcher's editions, the selected book's name with
_Export bundle_: `<slug>.wynkyn.zip`, small enough to keep or send. It holds the
book's folder (manuscript, `metadata.json`, dictionary, editions, images;
history with its switch, §7.10) and a `README.txt` saying how to open it with
and without Wynkyn. The open book's edits are saved first; if they can't be,
nothing is exported. It is a download, not a share sheet: Chrome's refuses zips.

**Export library, in browser storage only.** Browser storage can be cleared, so
there the switcher offers the way out: under _New book_, _Export library_
(`library.wynkyn.zip`, every book under `Books/`, so the unzipped folder is one
_Open a folder I already have_ takes), then "Your library is currently in
browser storage and could be cleared by your browser at any time.", which is
also the crumb's library tooltip. A folder library is already on disk and shows
none of these.

**Import a bundle.** _Import a file_ also takes a bundle. It is known by its
contents, not its name (`.wynkyn.zip`, `.zip` and `.wynkyn` all do): a zip
holding a folder with a `manuscript.md`, so a book folder zipped by hand works
too. There is no marker file; `metadata.json`'s `spec` says which version of the
format it follows, and a newer one warns as any book's does. It has its title
and styles already, so nothing is asked: it is added as it is and opened (the
first of several). A name the library has gets `-2`, `-3`, …, never an
overwrite. Only a book's own files are taken. A zip with no book in it, or with
a style file that isn't valid, is refused whole.

**Create a new manuscript.** Three rows: _Import a file_ (a Wynkyn bundle, Word,
EPUB, plain text, Markdown, HTML), _Import from the web_ (a Project Gutenberg
book, a shared Google Doc, a web page), _Start blank_. The book switcher's _New
manuscript…_ opens the same dialog once a library has books.

**Import from the web.** One address field and _Fetch_. The page fetches the
address itself when the site lets a web page read it (Standard Ebooks,
Wikisource). When it doesn't (Project Gutenberg, the Internet Archive) the same
dialog shows the paste step: open the address in a new tab (a Gutenberg link
opens as its plain-text file), select all, copy, and paste into the box; the
paste imports at once. The clipboard's HTML is used when it has paragraphs or
headings, else its plain text. EPUB is file-only. The title dialog shows the
address and the manuscript's summary comment names it.

**Choose a book title.** One dialog for all three; a bundle asks nothing.
Imports show their source (file name and size, or the address) above the title
field and prefill the title from the file's metadata, falling back to the file
name; blank starts empty. The folder slug is shown live under the field and the
book can be renamed later. The button reads _Import_ or _Create book_. Under the
folder line a **Theme** row of small cards, one per theme (§4.13) in its own
fonts, in name order, House picked; the line under them names the picked theme
and describes it. The new book's `metadata.json` is the template with that theme
applied, the same as `bml new <slug> --theme <t>` and
`bml import <file> --theme <t>` (an unknown theme is an error, never House; a
re-import keeps the existing `metadata.json`). Blank then opens the editor on a
half-title page carrying the title.

**No wizard.** An import always makes its best guess and opens the editor; the
editor and preview are the review step. Structural decisions the detector could
not settle (two heading patterns that both fire, verse or hard-wrapped prose)
are not asked up front, when a new user cannot answer them, but offered
afterwards: the import notes list opens with _Read it differently_ and the two
or three alternative readings as pills. Picking one re-imports from the source
file and replaces the manuscript, so re-import is the undo for a lossy choice
such as reflowing verse. The section appears only when a second reading was
plausible; most books never see it. Everything line-local is a `%% check:`
comment, never a question.

**The imported manuscript.** The importer writes BML in the house shape of the
`convert-manuscript` skill (half-title, title page, copyright, toc, chapters
with `{dropcap}`, colophon). A `%%` block at the top says what it did (chapters
found and how, italic runs made `{em}`, what was dropped, illustrations copied)
and that `{` shows every tag. Each guess gets a `%% check:` comment on the line
above it; the footer lists them as "N import notes to check", click to jump, and
the user deletes the comment when satisfied. BML's one inline tag means bold,
underline and small caps become `{em}` or plain text, and the summary says so.

**Pipeline (the design, not yet built).** Runtime-agnostic like `buildBook`
(§5.4), so it runs in the page and in Deno: one reader per format emits the same
flat block stream (heading with level, paragraph, verse lines, quote, break,
image, note); one detector turns the stream into parts, chapters, front and back
matter; one emitter writes the BML. Readers: text and Markdown (trim Gutenberg
START/END markers, join hard-wrapped lines, `_x_` to `{em}`, `[Illustration:]`,
`* * *` to `{break}`); HTML (a DOM walk: h1–h6, p, blockquote, em/i, br, img,
hr); EPUB (fflate, the OPF spine through the HTML walker, nav/NCX titles as the
chapter filter, images to `images/`); DOCX (fflate, `word/document.xml`
paragraph styles and italic runs, `footnotes.xml` to `{footnote}`/`{note}`,
`word/media` to `images/`, skipping ornaments laid behind or over the text; a
document with no heading styles has its headings read from their look, a short
line set larger than the body text or all in bold, and one with them its volumes
and parts set that way; the first run of Title lines is the book's title, and a
Title line ending a section of its own is a Google Docs tab name, dropped;
tables are skipped, as in HTML). Lines ending in a dot leader and a page number
are a contents list typed by hand, in any format, and are dropped. Chapter
detection: the shallowest heading level with at least two headings; a deeper
level with twice as many headings under at most twelve shallow ones makes the
shallow ones parts; for text, "Chapter N" or `#` or standalone ALL-CAPS lines,
whichever fires at least twice. Title and author from EPUB metadata, DOCX
`core.xml` or the Gutenberg header lines. No new dependencies except deno-dom
for the CLI's HTML parsing (Deno has no `DOMParser`). Web import in the browser
is fetch-or-paste in the page, so it needs no server. PDF is out: export to Word
or text first.

### 7.10 History

Every book keeps its earlier versions (§6, History store), and the author can go
back to any of them, whole or in part. It works the same over the dev server and
over the browser's own storage: one service does the work in either.

**What is kept, and when.** A snapshot holds the manuscript, `metadata.json`,
the editions, the dictionary and the images (§6). One identical to the latest is
not written. They are taken:

- 3 minutes after the last change (idle): a save, an image added, an edition
  made, renamed or deleted; and at most 20 minutes apart while changes keep
  coming (max gap);
- when a book is first opened by a client, which catches changes made outside
  the app while it was closed (an agent, the CLI, another editor); that version
  is listed only when something differs from the one before it;
- when the tab is hidden or closed, with the editor's text when it has unsaved
  edits;
- before `bml import --force` replaces a manuscript, before an edition is
  deleted, before Load file from disk replaces unsaved text (the buffer is
  kept), and before every restore;
- when the author names one (below).

Thinning runs after each snapshot: everything under a day old stays; then the
last version of each hour for a week, of each day for 30 days, of each ISO week
after that (UTC). A named version is never thinned. Images no kept version uses
are dropped.

**The menu.** The toolbar's History button, or Mod+Shift+Y (⌥⌘Y on a Mac), opens
a menu under it: the versions by day, newest first, each row its time and its
name or what changed (the chapters touched, the parts styled, images), starting
with **Now**. Where the book has more than one edition, a This edition | All
editions filter hides versions that changed only the others. A run of thinned
versions folds into one row. Its foot holds **Name this version…**.

**Preview.** Picking a row previews that version, and nothing can be edited
meanwhile. What it changed takes the left and middle columns together, whatever
the mode: its name, its reason (Opened, changed outside the app; Before import;
Before deleting edition; Before reload; Before restore) and a one-line summary,
with Restore ▾ and Name…; then style changes by part as `old → new`, in the
panel's words (the file's `spec` version is not a style and is left out), and
text changes by chapter, paragraph by paragraph, inserted words underlined and
deleted words struck through, selectable to copy. The pages show the version
built as the current edition, through the same path as live updates, with the
book's current images, even in Publish or where they were hidden or a pane
expanded; a banner over them reads "Previewing {name or what changed}, {when}.
Nothing changes until you restore." Pushed rebuilds are held, the pages are not
clickable, and the mode switch, Undo and Redo are off. A preview is a place in
the address (`?history=<id>`). **← Back to editing**, Esc once the menu is
closed, or the browser's Back ends it and returns the mode, view, panes and
scroll as they were.

**Restore.** Restore ▾ takes one of three scopes:

- **Everything**: every kept file; files the version lacks (an edition made
  since) are removed;
- **Text only**: `manuscript.md`;
- **Styles only**: the edition being edited, its one file (`metadata.json` or
  `editions/<slug>.json`), named in the menu. Editions inherit nothing from each
  other, so the others stay as they are. A version made before that edition has
  no styles for it: the choice is disabled, and the service refuses it (400)
  rather than delete the edition.

Unsaved edits are saved first, the book is snapshotted (Before restore), and the
files are put back; open tabs take the change as any outside one, so the editor
reloads without joining its undo history and the style undo stack clears (§7.5).
The preview ends, and the banner over the pages reads "Restored {what} from
{when}." with **Undo**, which restores the Before restore snapshot with the same
scope. The snapshot stays in the list, so a restore can also be undone later by
restoring it.

**Name version.** Name this version… (Rename version… once it has a name), in
the menu or over what changed, names the previewed version, or with nothing
previewed takes a snapshot of the book as it is and names it ("Sent to
printer"). When nothing changed since the latest version, Now names that one
instead, unless it already has a name: then a new version with the same files
takes this one. A named version is kept indefinitely.

**Export bundle.** The switcher's Export bundle zips the book without
`.history/`; its With history switch includes it.

---

## 8. Non-Goals

Explicitly out of scope, to bound the work below:

- Binding styles other than the §7.7 model — folio, quarto, octavo, cut then
  fold, or loose leaves (no sextodecimo or other folds past three, no
  work-and-turn or work-and-tumble layouts, no perfect binding with spine text,
  etc.)
- Font files carried with a book, or fonts embedded in an EPUB (fonts are Google
  families or installed ones, §4.4)
- Multi-user/collaborative real-time editing
- Structural editing via drag-and-drop in the project tree (§7.2) — tree is
  navigation-only in v1
- Automated table-of-contents _authoring_ beyond what the renderer already
  generates from the tree (manual TOC entry per §3.4.6 remains available as a
  fallback)
- Import from PDF (§7.9: export to Word or text first)
- Output formats other than the print PDFs (§7.7) and EPUB (§7.8); EPUB
  accessibility metadata beyond what the semantic markup gives for free

---

## 9. Build Plan

Each plan below is scoped to be handed to one agent working somewhat
independently, with a clear dependency chain. Plans 2–4 can be parallelized
across agents once Plan 1 lands, since they touch mostly-disjoint UI surfaces
sharing the same live-server contract. Plan 5 has no UI dependency and can start
any time after Plan 0.

### Plan 0 — Core Pipeline

- **Depends on:** nothing.
- **Goal:** implement `parser/`, `metadata/`, and `renderer/` (§5.1–§5.3) from
  this spec, and author the two validation books.
- **Deliverables:** `parser.ts` implementing §3's full grammar with
  `parser_test.ts` covering every construct in §3.9; `metadata/types.ts` +
  `loader.ts` + `css-generator.ts` (all three functions, §5.2) with tests;
  `renderer/render.ts` + `base.css`; `books/common-sense/manuscript.md` +
  `metadata.json` and `books/great-gatsby/manuscript.md` + `metadata.json`, both
  exercising front matter, parts/chapters, at least one of each special block
  (§3.6), and a full `metadata.json` (§4). A throwaway script wiring
  `parse → render → css-generator` together is fine for manual verification
  during this plan — it is not a deliverable and is discarded once Plan 1 lands.
- **Definition of done:** `deno test` green across `parser/` and `metadata/`;
  both validation books produce valid, inspectable HTML+CSS output with no
  errors.

### Plan 1 — Live Dev Server

- **Depends on:** Plan 0.
- **Goal:** `server/dev-server.ts` (§5.4) — the live preview pipeline with
  instant feedback, per §6.
- **Deliverables:** a Deno server that (a) serves the app shell, (b) watches the
  active book's `manuscript.md`/`metadata.json`, (c) on change re-runs
  `parse → render → generatePagedCSS/generateDomCSS/generateFontLinks` and
  pushes updated HTML/CSS over a WebSocket to any connected client, (d) exposes
  an endpoint to write editor buffer changes back to `manuscript.md`
  (debounced).
- **Definition of done:** editing `manuscript.md` in any text editor updates a
  connected browser tab within ~1s with no manual refresh.

### Plan 2 — Editor Shell

- **Depends on:** Plan 1.
- **Goal:** the three-pane layout in §7.1, with the tree (§7.2) and CodeMirror
  editor (§7.3) wired to the live server.
- **Deliverables:** toolbar, project tree walking `BmlDocument`, CodeMirror pane
  with BML syntax highlighting, parse-error gutter markers, sentinel-insertion
  toolbar buttons, click-to-scroll between tree/editor/preview.
- **Definition of done:** a user can open `common-sense`, navigate via the tree,
  edit BML, and see inline parse feedback, with changes flushed to disk.

### Plan 3 — Document Configuration Panel

- **Depends on:** Plan 1 (can run parallel to Plan 2).
- **Goal:** §7.5 — forms over `page`, `fonts`, `numbering`, `running`, and
  `notes`.
- **Deliverables:** panel UI reading/writing `metadata.json`'s book-wide
  sections; live-loop re-render on save. (`page`'s sheet, folios and duplex feed
  Plan 5's export; the panel resolves them alongside `size` and shows the
  derived imposition, §4.3.)
- **Definition of done:** every field in §4.3/4.4/4.7–4.9 is editable without
  hand-touching JSON, and edits are visible in the preview immediately (the
  page-setup fields that only affect export excepted — those report what they
  derive to in the panel instead).

### Plan 4 — Sentinel Styling UI

- **Depends on:** Plan 2 (needs the editor's sentinel spans) and Plan 3 (shares
  form-panel patterns).
- **Goal:** §7.4 — clickable sentinel styling with the three-tier selector model
  (type / slug / single-instance).
- **Deliverables:** click-to-style from editor or preview; type- and slug-level
  rules writing to `elements`/`is`; the schema extension for single-instance
  overrides (new section, e.g. `overrides: { <slug>: CssProps }`, resolved with
  highest specificity) plus the corresponding `css-generator.ts` support and
  tests.
- **Definition of done:** styling a single occurrence of a sentinel by slug does
  not affect other sentinels of the same type or class.

### Plan 5 — Print Imposition & Export

- **Depends on:** Plan 0 only.
- **Goal:** §7.7 and `server/print-export.ts` (§5.4) — the imposition algorithm
  and print-ready export, configured by `metadata.json`'s `page` section (§4.3).
  (The form UI for those settings lives in Plan 3's config panel.)
- **Deliverables:** imposition module deriving the n-up layout from sheet/page
  dimensions and computing the folio page-position mapping of §7.7, generalized
  to F folios per signature, with unit tests hand-verified against at least one
  2-up and one 4-up signature; `print-export.ts` producing a single print-ready
  file from the Paged.js-paginated document.
- **Definition of done:** for a known book page count and a chosen
  folios-per-signature value, the generated print file's page order reconstructs
  correct reading order when cut and folded per the §7.7 binding model (verify
  by hand-simulating one signature, physically if needed).

### Plan 6 — Integration & Polish

- **Depends on:** Plans 2, 3, 4, 5.
- **Goal:** tie the pieces together into one coherent app.
- **Deliverables:** multi-book switching end-to-end, consistent error states
  across panels, an end-to-end smoke test per book, a short README covering how
  to run the app and add a new book.
- **Definition of done:** a new user can clone the repo, run one command, open
  the app, pick a book, edit it, style it, and export a print file — without
  reading any code.

### Plan 7 — Table of Contents

- **Depends on:** Plans 0 and 4.
- **Goal:** §3.4.6, §4.5 (contents sub-elements and recipes), §4.11 — a
  generated contents page whose every visual choice is a CSS block in
  `metadata.json`, edited live in the style panel.
- **Deliverables:** row/span markup with level classes; right-anchored
  repeated-string leaders (`--leader`); zone-aware folios via
  `target-counter()`; numbers, subtitles, front and back matter, optional
  slugged headings; recursive element sub-styles; `words` numbering;
  style-catalog entries for every contents span.
- **Definition of done:** each recipe in §4.5 reproduces its layout on a real
  book in both the preview and `bml export`, with no change to the renderer.
