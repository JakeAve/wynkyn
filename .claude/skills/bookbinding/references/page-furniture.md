# Page furniture: where folios and running heads go

## Drop rules

The page map (`renderer/folios.js`, `PageEntry`) decides where furniture is
dropped:

- **Folio:** hidden on display pages (`pagedjs_display_page`: half title,
  title page, copyright, dedication, epigraph…) and on blank pages. Openers keep
  theirs unless `numbering.pages.openers` (the one override, added 2026-10-22
  for the Gatsby deco edition) drops it (`show: false`) or moves it
  (`position`): the page map then blanks `--folio` on the opener and writes the
  number to `--folio-opener`, which the generator reads at the override's
  boxes. `pageNumberingConfig` normalises a position equal to the book's to no
  override so both sides agree.
- **Running head:** body zone only, and not on an opener, blank or plate, nor
  in front or back matter, unless `running.show` turns it on: a switch per
  group (chapters, parts, front, back, blank) and, per group, `except` ids set
  the other way, so Jake can pick section by section rather than the app
  deciding which pages count (2026-12-09). Stored by section id, not page, so a
  switch survives reflow. One `head` formula in `pageEntry`: every section that
  starts on (or, for matter, covers) the page must be on. The facts carry the
  ids: `chapterStarts`, `partStarts`, `matter` (a continued fragment's id is
  its `data-id`); `PageEntry.opener` stays "any start" for the opener folio.
  The CSS side only emits the boxes for a zone some page of which may show a
  head (see spec §4.8 for the unnamed `@page :right` a blank needs);
  `--running-off` and the title variables do the per-page blanking, so a
  chapter's or part's switch lays nothing out. On a body page a running head that
  shares a margin box with a top folio wins (it is emitted after the folio);
  the panel's hint says so (`folioClash` in `web/src/panel-furniture.ts`).
- **Numbering:** front matter roman, body arabic from 1, back matter continues
  the body count. `refText` carries the number even where `folioText` is empty.

Page numbers show the folio's other drops as a read-only "Where they're
dropped" list; Running heads have the switches instead. An override has one
shape: a key in metadata, read by `folios.js` (it reaches the page map as the
build's `pageNumbering`, which no segment key holds, so a page-map-only change
lays nothing out) and by the generator for the boxes. The page map is the single source for folios,
TOC numbers and running heads, so an override there changes all three
consistently. Golden page maps (`testdata/*/page-map.json`) hold the digest
(zones, anchors, blanks), so a furniture override alone does not move them.

## Anchoring to the text block

Paged.js makes each margin box exactly the size of its margin and centres
content in it, so a head would sit at half the top margin and drift as the
margin grows. The generator (`metadata/css-generator.ts`) anchors instead:
every bottom box gets `vertical-align: top` + `padding-top: <gap>`, every top
box `vertical-align: bottom` + `padding-bottom: <gap>`, emitted
before user CSS so a book's own keys still win. `renderer/base.css` trims each
top/bottom box's line to cap height and baseline (`text-box: trim-both cap
alphabetic`), so the gap is clear space from the text block edge: to the
baseline of anything above it, to the cap height of anything below, and a
bigger size doesn't change it. Oldstyle figures overshoot slightly; a book
using them adds a millimetre. Defaults `DEFAULT_FOLIO_GAP = "5mm"`,
`DEFAULT_HEAD_GAP = "4mm"`; `numbering.pages.gap` and `running.gap` tune them.
Side boxes (`left-*`/`right-*`) are not anchored: the gap is a vertical
distance from the text block.

`numbering.pages.position` picks `bottom-center | bottom-outside | top-center |
top-outside`; "outside" maps to `-right` on `:right` pages and `-left` on
`:left`, and the display-page blanking covers whichever areas are in use.

## Styling

`numbering.pages.css` is shared by all three zones and merged under each
zone's own `css` (zone wins). Running entries resolve font aliases the same way
elements do. Margin boxes are outside `.bml`, so they inherit nothing from the
body: an unset font there is the browser default, and the font picker says so.
