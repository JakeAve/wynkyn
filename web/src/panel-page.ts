// web/src/panel-page.ts — the style panel's Page and Publish tabs (spec R1).
// Page: trim size and margins (page numbers and running heads are Page
// furniture parts, panel-furniture.ts). Publish, by what the author is
// making: the e-book (§7.8); a PDF of the pages at their trim size; or sheets
// for binding — paper, signatures and the imposition they derive to (§4.3),
// the first signature drawn as it prints into the sheet view (R7), and printing
// from this browser. Both write the `page` section; Publish reads the trim size
// the Page tab set and links back to it.
import type {
  Duplex,
  Flip,
  Fold,
  PageConfig,
  PageMarks,
} from "../../metadata/types.ts";
import {
  DEFAULT_SIZE,
  fmtLength,
  isValidFolios,
  isValidSize,
  PAGE_SIZE_PRESETS,
  parseLength,
  presetFor,
  resolvePageSetup,
  SHEET_PRESETS,
  type SizePreset,
  tryParseDims,
} from "./config-data.ts";
import {
  icon,
  makeView,
  row,
  section,
  seg,
  select,
  stepper,
  swatches,
  switchInput,
  tip,
} from "./panel-controls.ts";
import type { PanelContext } from "./style-catalog.ts";
import {
  impose,
  type Imposition,
  sidesFor,
  type Slot,
} from "../../server/imposition.ts";
import {
  FOLD_VALUES,
  isTrueFold,
  type PageSetup,
  type ResolvedMarks,
  resolveMarks,
  TRUE_FOLDS,
} from "../../metadata/page-setup.ts";
import { marksFor, type SideMarks } from "../../server/marks.ts";
import { printSheets, sheetSides } from "./print.ts";
import { brief } from "./dom.ts";

const FOLD_LABELS: Record<Fold, string> = {
  folio: "Folio",
  quarto: "Quarto",
  octavo: "Octavo",
  cut: "Cut, then fold",
  leaves: "Loose leaves",
};

// The preview's paper (design-language.md §2.5); print and EPUB stay white.
const PAPER_STOCKS = [
  { value: "", label: "Bright white" },
  { value: "#fbf8f1", label: "Natural" },
  { value: "#f8f2e3", label: "Ivory" },
  { value: "#f3e9d2", label: "Cream" },
  { value: "#f1f0ec", label: "Recycled grey" },
];

const MARGINS = [
  ["top", "Top"],
  ["bottom", "Bottom"],
  ["inside", "Inside"],
  ["outside", "Outside"],
] as const;

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...kids: Array<Node | string>
): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = className;
  e.append(...kids);
  return e;
};

// A CSS length in inches, for drawing only; 0 when it isn't one.
const inches = (v: string | undefined) =>
  v ? tryParseDims(`${v} ${v}`)?.w ?? 0 : 0;

export function buildPageTab(panel: PanelContext): Node[] {
  // Every save in this tab repaints the dots.
  const v = makeView(panel);
  const ctx: PanelContext = { ...panel, queueSave: v.changed };
  const page: PageConfig = ctx.meta.page ??= {};
  // Read-only snapshot — must not eagerly create page.margins, or an edit to
  // an unrelated field (e.g. size) would persist a spurious empty margins
  // object on save (the whole "page" section round-trips together).
  const margins = page.margins ?? {};

  const H = 8.625; // rem, the drawn page height (matches .mpage in app.css)
  const block = el("div", "mblock");
  const vblock = el("div", "mblock");
  const pageR = el("div", "mpage", block);
  const pageV = el("div", "mpage v", vblock);
  const draw = () => {
    const trim = tryParseDims(page.size ?? DEFAULT_SIZE) ??
      tryParseDims(DEFAULT_SIZE)!;
    const s = H / trim.h;
    const w = H * trim.w / trim.h;
    pageR.style.width = `${w.toFixed(3)}rem`;
    pageV.style.width = `${(w / 2.4).toFixed(3)}rem`;
    const m = page.margins ?? {};
    const rem = (v: string | undefined) => `${inches(v) * s}rem`;
    Object.assign(block.style, {
      top: rem(m.top),
      bottom: rem(m.bottom),
      left: rem(m.inside),
      right: rem(m.outside),
    });
    Object.assign(vblock.style, {
      top: rem(m.top),
      bottom: rem(m.bottom),
      left: "0",
      right: rem(m.inside),
    });
  };
  draw();

  const unit = Object.values(margins).map((v) => parseLength(v)?.unit)
    .find(Boolean) ?? "mm";
  const diag = el(
    "div",
    "mdiag",
    el("div", "stage", pageV, pageR),
    ...MARGINS.map(([key, label]) =>
      el(
        "label",
        `mlab m${key[0]}`,
        label,
        stepper({
          value: margins[key],
          placeholder: `0${unit}`,
          label: `${label} margin`,
          onChange: (v) => {
            const m = page.margins ??= {};
            if (v) m[key] = v;
            else delete m[key];
            draw();
            ctx.queueSave("page");
          },
        }),
      )
    ),
  );

  return [
    section("Trim size", "trim", [
      v.mark(
        row(
          "Page",
          sizeControl(page.size, "Trim size", (size) => {
            page.size = size;
            draw();
            ctx.queueSave("page");
          }),
        ),
        () => !!page.size,
      ),
      v.mark(
        row(
          "Paper stock",
          swatches(PAPER_STOCKS, page.paper, (paper) => {
            if (paper) page.paper = paper;
            else delete page.paper;
            ctx.queueSave("page");
          }, "Paper stock"),
        ),
        () => !!page.paper,
      ),
      el(
        "p",
        "hint",
        "For previewing purposes only. Print background will always be transparent.",
      ),
    ]),
    section("Margins", "margins", [
      diag,
      el(
        "p",
        "hint",
        "Inside is the spine edge. The preview shows the spread as it will fold.",
      ),
      tip(
        "Page numbers and running heads are under Book parts, Page furniture.",
      ),
    ]),
  ];
}

export function buildPublishTab(ctx: PanelContext): Node[] {
  const page: PageConfig = ctx.meta.page ??= {};
  const readout = el("div", "readout");
  // Redrawn on every edit and every repagination: a booklet's size and the
  // pages that land on each sheet both follow the book's page count.
  const redraw = () => {
    const pages = ctx.preview.pageCount();
    const setup = resolvePageSetup(page, { pageCount: pages || undefined });
    showSetup(setup, pages, ctx.preview.counted(), readout);
    const show = sheetTabs(ctx.sheetTabs, page, redraw);
    if (show === "layout") {
      printed++; // a print build still on its way lands nowhere
      drawSignature(
        ctx,
        setup,
        pages,
        page.flip ?? "short-edge",
        resolveMarks(page.marks),
        ctx.sheetView,
      );
    } else void drawPrinted(ctx, page, show, ctx.sheetView);
    // Auto names what it picked; loose leaves have no signatures to set.
    foldSel.options[0]!.text = setup.error === null
      ? `Auto: ${FOLD_LABELS[setup.fold].toLowerCase()}`
      : "Auto";
    signatures.hidden = setup.error === null && setup.fold === "leaves";
    // Each mark's row shows only while marks are on and it applies to the fold.
    const fold = setup.error === null ? setup.fold : null;
    const on = page.marks?.show === true;
    foldsRow.hidden = sewingRow.hidden = !on || fold === "leaves";
    cutsRow.hidden = !on || (fold !== "cut" && fold !== "leaves");
    stationsRow.hidden = kettleRow.hidden = sewingRow.hidden ||
      page.marks?.sewing === false;
  };
  const v = makeView(ctx, redraw);
  const save = () => v.changed("page");
  ctx.onPages(redraw);

  // Printing the backs by hand: how the stack goes back in.
  const manual = [
    v.mark(
      row(
        "Turn over",
        seg<Flip>(
          [
            { label: "Short edge", value: "short-edge" },
            { label: "Long edge", value: "long-edge" },
          ],
          page.flip ?? "short-edge",
          (f) => {
            if (f) page.flip = f;
            save();
          },
          "Edge the stack turns over on",
        ),
      ),
      () => !!page.flip,
    ),
    v.mark(
      row(
        "Last sheet first",
        switchInput(
          "Last sheet first",
          page["reverse-backs"] === true,
          (on) => {
            if (on) page["reverse-backs"] = true;
            else delete page["reverse-backs"];
            save();
          },
        ),
      ),
      () => page["reverse-backs"] === true,
    ),
    tip(
      "Print the fronts, turn the stack over on that edge and put it back in, then print the backs. Last sheet first suits printers that stack face up.",
    ),
  ];
  const FPS = "folios-per-signature";
  let lastFolios = typeof page[FPS] === "number" ? page[FPS] : undefined;
  const folioRow = v.mark(
    row(
      "Folios each",
      stepper({
        value: lastFolios?.toString(),
        placeholder: "4",
        label: "Folios per signature",
        // A folded quarto or octavo nests whole: step by its folios a sheet.
        step: () => {
          const s = resolvePageSetup(page);
          return s.error === null && isTrueFold(s.fold) ? s.foliosPerSheet : 1;
        },
        onChange: (n) => {
          if (n === undefined) delete page[FPS];
          else if (isValidFolios(n)) page[FPS] = lastFolios = Number(n);
          else return false; // 0 or a fraction: show the saved value
          save();
        },
      }),
    ),
    () => typeof page[FPS] === "number",
  );
  folioRow.hidden = page[FPS] === "booklet";

  const duplex = v.mark(
    row(
      "Auto duplex",
      seg<Duplex>(
        [
          { label: "Short edge", value: "short-edge" },
          { label: "Long edge", value: "long-edge" },
          { label: "By hand", value: "none" },
        ],
        page.duplex ?? "short-edge",
        (d) => {
          if (d) page.duplex = d;
          showManual();
          save();
        },
        "Duplex",
      ),
    ),
    () => !!page.duplex,
  );
  duplex.querySelector(".lbl")!.append(
    info(
      "If your printer does not support duplex / two-sided printing for the sheet size, choose “By hand”.",
    ),
  );
  // The printer's settings sit with the buttons they change.
  const gate = printGate(ctx);
  const printing = printSection(ctx, page, [duplex, ...manual], gate);
  const showManual = () => {
    for (const m of manual) m.hidden = (page.duplex ?? "short-edge") !== "none";
    printing.update();
  };
  showManual();

  const foldSel = select(
    [
      { label: "Auto", value: "" },
      ...FOLD_VALUES.map((f) => ({ label: FOLD_LABELS[f], value: f })),
    ],
    page.fold ?? "",
    (f) => {
      if (f) page.fold = f as Fold;
      else delete page.fold;
      save();
    },
    "Fold",
  );
  const signatures = section("Signatures", "folios-per-signature", [
    v.mark(
      row(
        "Booklet",
        switchInput("One signature", page[FPS] === "booklet", (on) => {
          if (on) page[FPS] = "booklet";
          else if (lastFolios !== undefined) page[FPS] = lastFolios;
          else delete page[FPS];
          folioRow.hidden = on;
          save();
        }),
      ),
      () => page[FPS] === "booklet",
    ),
    folioRow,
  ]);

  // Binding marks (§4.3): `show` is the master and the rest stay stored while
  // it is off. A mark is on while unset, so switching one on deletes its key,
  // and `marks` goes once nothing is left in it.
  type Sewing = Exclude<NonNullable<PageMarks["sewing"]>, boolean>;
  const tidy = (m: PageMarks) => {
    if (!Object.keys(m).length) delete page.marks;
    save();
  };
  // Turning sewing off and on again brings back its stations and kettle.
  let lastSewing = typeof page.marks?.sewing === "object"
    ? page.marks.sewing
    : undefined;
  const markRow = (label: string, key: "folds" | "cuts" | "sewing") =>
    v.mark(
      row(
        label,
        switchInput(label, page.marks?.[key] !== false, (on) => {
          const m = page.marks ??= {};
          if (!on) m[key] = false;
          else if (key === "sewing" && lastSewing) m.sewing = lastSewing;
          else delete m[key];
          tidy(m);
        }),
      ),
      () => page.marks?.[key] !== undefined,
    );
  // A stepper writes sewing as an object; emptied, it goes back to unset.
  const sewing = (edit: (s: Sewing) => void) => {
    const m = page.marks ??= {};
    const s = typeof m.sewing === "object" ? m.sewing : {};
    edit(s);
    lastSewing = Object.keys(s).length ? s : undefined;
    if (lastSewing) m.sewing = lastSewing;
    else delete m.sewing;
    tidy(m);
  };
  const foldsRow = markRow("Fold lines", "folds");
  const cutsRow = markRow("Cut marks", "cuts");
  const sewingRow = markRow("Sewing stations", "sewing");
  const stationsRow = v.mark(
    row(
      "Stations",
      stepper({
        value: lastSewing?.stations?.toString(),
        placeholder: "3",
        unit: "",
        label: "Stations",
        onChange: (n) => {
          if (n !== undefined && !Number.isInteger(Number(n))) return false;
          sewing((s) => {
            if (n === undefined) delete s.stations;
            else s.stations = Number(n);
          });
        },
      }),
    ),
    () =>
      typeof page.marks?.sewing === "object" &&
      page.marks.sewing.stations !== undefined,
  );
  const kettleRow = v.mark(
    row(
      "Kettle stitch",
      stepper({
        value: lastSewing?.kettle,
        placeholder: "0.5in",
        label: "Kettle stitch",
        onChange: (k) =>
          sewing((s) => {
            if (k === undefined) delete s.kettle;
            else s.kettle = k;
          }),
      }),
    ),
    () =>
      typeof page.marks?.sewing === "object" &&
      page.marks.sewing.kettle !== undefined,
  );
  const marks = section("Binding marks", "marks", [
    v.mark(
      row(
        "Binding marks",
        switchInput("Binding marks", page.marks?.show === true, (on) => {
          (page.marks ??= {}).show = on;
          save();
        }),
      ),
      () => page.marks?.show !== undefined,
    ),
    foldsRow,
    cutsRow,
    sewingRow,
    stationsRow,
    kettleRow,
    el(
      "p",
      "hint",
      "Marks print on the sheets only: fold lines on the fronts, sewing dots on each signature's centre fold.",
    ),
  ]);
  redraw();

  return [
    section("Paper", "sheet", [
      pageSizeRow(ctx, page),
      v.mark(
        row(
          "Sheet",
          sizeControl(page.sheet, "Sheet size", (sheet) => {
            page.sheet = sheet;
            save();
          }, SHEET_PRESETS),
        ),
        () => !!page.sheet,
      ),
    ]),
    section("Folding", "fold", [
      v.mark(row("Fold", foldSel), () => page.fold !== undefined),
      readout,
    ]),
    signatures,
    marks,
    printing.sec,
    pagesSection(ctx, gate),
    ebookSection(ctx),
  ];
}

// The pages as they land on sheets, from the live preview's count: the same
// impose() the export runs, so the sheet view, the browser print and the
// PDFs agree. Before the preview paginates, one signature's worth.
function liveImposition(
  ctx: PanelContext,
  setup: Extract<PageSetup, { error: null }>,
  pageCount: number,
  flip: Flip,
): Imposition {
  return impose(pageCount || setup.pagesPerSignature, {
    folios: setup.folios,
    fold: setup.fold,
    sheet: setup.sheetDims,
    page: setup.page,
    duplex: setup.duplex,
    flip,
    tail: pageCount && ctx.preview.endsWithColophon() ? 1 : 0,
  });
}

// Print from this browser: the sheets, imposed like sheets.pdf, straight to
// the print dialog, so the server needs no Chrome. A by-hand job is two runs,
// fronts then backs, like its two PDFs. update() follows the duplex setting.
function printSection(
  ctx: PanelContext,
  page: PageConfig,
  settings: HTMLElement[],
  gate: PrintGate,
): { sec: HTMLElement; update(): void } {
  const status = el("div", "export-status");
  status.setAttribute("aria-live", "polite");
  const run = async (b: HTMLButtonElement, mode: Mode) => {
    status.replaceChildren();
    b.disabled = true;
    try {
      const built = await ctx.preview.printPages();
      const n = built.pages.length;
      if (!n) {
        status.append(
          el("p", "err", "Nothing to print until the preview has paginated."),
        );
        return;
      }
      const setup = resolvePageSetup(page, { pageCount: n });
      if (setup.error !== null) {
        status.append(el("p", "err", setup.error));
        return;
      }
      const imp = liveImposition(ctx, setup, n, page.flip ?? "short-edge");
      const marks = marksFor(imp, setup.page, resolveMarks(page.marks));
      printSheets(
        built,
        sidesFor(imp, mode, page["reverse-backs"] === true, marks),
        { sheet: imp.sheet, page: setup.page },
      );
    } catch (err) {
      status.append(el("p", "err", `Print failed: ${brief(err)}`));
    } finally {
      b.disabled = !gate.ready();
    }
  };
  type Mode = "duplex" | "fronts" | "backs";
  const btn = (label: string, mode: Mode) => {
    // One primary on a screen: Print sheets.
    const b = el(
      "button",
      mode === "duplex" ? "tog primary" : "tog outline",
      label,
    );
    b.type = "button";
    b.onclick = () => run(b, mode);
    return b;
  };
  const sheets = btn("Print sheets", "duplex");
  const fronts = btn("Print fronts", "fronts");
  const backs = btn("Print backs", "backs");
  const dialog = el("span", "");
  const update = () => {
    const duplex = page.duplex ?? "short-edge";
    sheets.hidden = duplex === "none";
    fronts.hidden = backs.hidden = duplex !== "none";
    dialog.textContent = duplex === "none"
      ? "In the print dialog choose the sheet size and 100% scale, for the fronts and again for the backs."
      : `In the print dialog choose the sheet size, 100% scale and two-sided on the ${
        duplex === "short-edge" ? "short" : "long"
      } edge.`;
  };
  update();
  return {
    update,
    sec: section("Print", "print", [
      ...settings,
      el("div", "actions", sheets, fronts, backs),
      gate.line([sheets, fronts, backs]),
      tip(dialog),
      status,
    ]),
  };
}

// Print waits for Publish's page check (page-check.ts, spec §7.7): its
// buttons stay off and a line says how far it has got, then how many pages
// have problems (listed with Show page N in the pages' footer).
type PrintGate = ReturnType<typeof printGate>;
function printGate(ctx: PanelContext) {
  const lines: Array<() => void> = [];
  ctx.preview.onPrintCheck(() => lines.forEach((f) => f()));
  return {
    ready: () => !ctx.preview.printCheck().checking,
    line(buttons: HTMLButtonElement[]): HTMLElement {
      const box = el("div", "print-check");
      box.setAttribute("role", "status");
      const update = () => {
        const { checking, problemPages: n } = ctx.preview.printCheck();
        for (const b of buttons) b.disabled = !!checking;
        const wait = "You can print when every page has been checked.";
        box.replaceChildren(
          ...!checking
            ? n
              ? [
                el(
                  "p",
                  "warn",
                  `${n} page${n > 1 ? "s" : ""} to check before you print.`,
                ),
              ]
              : []
            : checking.total
            ? [
              el(
                "p",
                "busy",
                `Checking pages… ${checking.done.toLocaleString()} of ${checking.total.toLocaleString()}`,
              ),
              el("p", "hint", wait),
            ]
            : [
              el(
                "p",
                "hint",
                "You can print when every page is set. EPUB export does not wait.",
              ),
            ],
        );
      };
      lines.push(update);
      update();
      return box;
    },
  };
}

// A hover/focus tip beside a row label: the native title is the tooltip.
function info(text: string): HTMLElement {
  const b = el("button", "info", icon("info"));
  b.type = "button";
  b.title = text;
  b.setAttribute("aria-label", text);
  return b;
}

// The page size is Style's to set; Publish shows it, with the way there. The
// trip leaves a history entry, so Back returns here.
function pageSizeRow(ctx: PanelContext, page: PageConfig): HTMLElement {
  const change = el("button", "where", "Change in Style");
  change.type = "button";
  change.onclick = () =>
    ctx.toStyle(
      "page",
      change.closest<HTMLElement>("[data-focus]")!.dataset.focus!,
    );
  return row(
    "Page",
    el(
      "span",
      "cfg-row",
      (page.size ?? DEFAULT_SIZE).replace(" ", " × "),
      change,
    ),
  );
}

// The book's pages in reading order, one per printed page at the page size,
// no imposition: Save as PDF gives a file the size of the book.
function pagesSection(ctx: PanelContext, gate: PrintGate): HTMLElement {
  const status = el("div", "export-status");
  status.setAttribute("aria-live", "polite");
  const btn = el("button", "tog outline", "Print pages");
  btn.type = "button";
  btn.onclick = async () => {
    status.replaceChildren();
    btn.disabled = true;
    try {
      const built = await ctx.preview.printPages();
      const size = tryParseDims(ctx.meta.page?.size ?? DEFAULT_SIZE);
      if (!built.pages.length || !size) {
        status.append(
          el("p", "err", "Nothing to print until the preview has paginated."),
        );
        return;
      }
      const sides = built.pages.map((_, i) => ({
        label: `page ${i + 1}`,
        slots: [{ page: i, rotate: 0 as const, folio: 0, x: 0, y: 0 }],
        marks: { dots: [], lines: [] }, // book pages never carry binding marks
      }));
      printSheets(built, sides, { sheet: size, page: size });
    } catch (err) {
      status.append(el("p", "err", `Print failed: ${brief(err)}`));
    } finally {
      btn.disabled = !gate.ready();
    }
  };
  return section("PDF", "pdf", [
    el("div", "actions", btn),
    gate.line([btn]),
    tip("Choose Save as PDF in the print dialog."),
    status,
  ]);
}

// One button: the EPUB, then a link to it. It reflows on the reader's screen,
// so nothing above it (sheet, signatures, folios) applies.
function ebookSection(ctx: PanelContext): HTMLElement {
  const status = el("div", "export-status");
  status.setAttribute("aria-live", "polite");
  const file = el("button", "where", "Open the Style file");
  file.type = "button";
  file.onclick = () => ctx.toStyle("file", "ebook");
  const btn = el("button", "tog outline", "Export EPUB");
  btn.type = "button";
  btn.dataset.command = "export-epub";
  btn.onclick = async () => {
    btn.disabled = true;
    status.replaceChildren(el("p", "", "Building the e-book…"));
    const r = await ctx.exportEpub();
    btn.disabled = false;
    status.replaceChildren();
    if (r.error || !r.file) {
      status.append(el("p", "err", r.error ?? "The export failed."));
      return;
    }
    const a = el("a", "", r.file.name);
    a.href = r.file.url;
    a.download = r.file.name;
    status.append(
      el("p", "", `${r.documents} documents.`),
      el("div", "files", a),
      tip("Open it in Apple Books, or send it to a Kindle, to check it."),
    );
  };
  return section("E-book", "ebook", [
    el("div", "actions", btn),
    el(
      "p",
      "hint",
      "An EPUB reflows to the reader's screen: paper, signatures and page numbers do not apply. Notes go to the end of their chapter. Its language is the one set in Body text; cover and identifier come from the ebook section of the Style file.",
    ),
    el("div", "", file),
    status,
  ]);
}

// The derived half of the setup: what these values actually produce on paper.
function showSetup(
  setup: PageSetup,
  pageCount: number,
  counted: boolean,
  readout: HTMLElement,
): void {
  readout.textContent = "";
  readout.classList.toggle("cfg-readout-bad", setup.error !== null);
  const line = (text: string) => readout.append(el("p", "", text));
  if (setup.error !== null) {
    line(setup.error);
    return;
  }
  const sheets = (n: number) => `${n} sheet${n === 1 ? "" : "s"}`;
  // No page count until every chapter is laid (spec §7.6).
  const count = (text: string) =>
    line(counted ? text : `About ${text}. Final when the book is set.`);
  if (isTrueFold(setup.fold)) {
    const times = TRUE_FOLDS[setup.fold].folds.length;
    line(
      `${FOLD_LABELS[setup.fold]} on ${setup.sheet}: folded ${
        ["once", "twice", "three times"][times - 1]
      }, ${2 * setup.nUp} pages a sheet, no cuts`,
    );
    if (times > 1) {
      line(
        `Slit the folds at the ${
          times > 2 ? "head and fore edge" : "head"
        } before sewing`,
      );
    }
  } else if (setup.fold === "leaves") {
    line(
      `${setup.nUp}-up on ${setup.sheet}: ${setup.nUp} leaves a sheet, ${setup.cutsPerSheet} cut${
        setup.cutsPerSheet === 1 ? "" : "s"
      }, no folds`,
    );
    if (pageCount) {
      count(`${sheets(setup.sheetsPerSignature)} for ${pageCount} pages`);
    } else line("Sheets counted once the preview has paginated");
  } else {
    const folioWord = setup.foliosPerSheet === 1 ? "folio" : "folios";
    const cuts = setup.cutsPerSheet === 0
      ? "fold only, no cuts"
      : `${setup.cutsPerSheet} cut${setup.cutsPerSheet === 1 ? "" : "s"}`;
    // The grid only earns a mention once it has more than one row — that is
    // where the sheet turns portrait and gets cut across before folding.
    const grid = setup.rows === 1 ? "" : ` (${setup.cols} × ${setup.rows})`;
    line(
      `${setup.nUp}-up on ${setup.sheet}${grid}: ${setup.foliosPerSheet} ${folioWord} per sheet, ${cuts}`,
    );
    if (setup.rows > 1) {
      line(
        `Sheet prints ${
          setup.landscape ? "landscape" : "portrait"
        }: cut across, then fold each piece down its center`,
      );
    }
  }
  if (setup.fold !== "leaves") {
    const nested = isTrueFold(setup.fold) && setup.sheetsPerSignature > 1
      ? " nested"
      : "";
    if (setup.booklet && !pageCount) {
      line("Booklet: sized once the preview has paginated");
    } else if (setup.booklet) {
      line(
        `Booklet: all ${pageCount} pages in one ${setup.folios}-folio signature, ${
          sheets(setup.sheetsPerSignature)
        }${nested}`,
      );
    } else {
      line(
        `${
          sheets(setup.sheetsPerSignature)
        }${nested} per ${setup.folios}-folio signature = ${setup.pagesPerSignature} book pages`,
      );
      if (pageCount) {
        const n = Math.ceil(pageCount / setup.pagesPerSignature);
        count(
          `${sheets(n * setup.sheetsPerSignature)} in ${n} signature${
            n === 1 ? "" : "s"
          }`,
        );
      }
    }
  }
  const EPS = 5e-4;
  if (setup.slackAcross > EPS || setup.slackDown > EPS) {
    line(
      `Leftover paper: ${fmtLength(setup.slackAcross, setup.unit)} across, ${
        fmtLength(setup.slackDown, setup.unit)
      } down, trimmed off${setup.fold === "leaves" ? "" : " after folding"}`,
    );
  } else {
    line("The page tiles the sheet exactly, nothing to trim off");
  }
}

const SVG = "http://www.w3.org/2000/svg";
const svg = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  ...kids: Array<Node | string>
): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
};

// The sheet view's tabs (spec §7.7): the layout, or the sides as they print,
// one tab for a duplex run and one per run by hand. The reader's choice, kept
// for the session; a duplex change swaps Print for Fronts and back.
type SheetShow = "layout" | "print" | "fronts" | "backs";
let shown: SheetShow = "layout";
let tabsFor = "";
let redrawTabs = () => {}; // the open view's: a kept seg outlives its view

function sheetTabs(
  host: HTMLElement,
  page: PageConfig,
  redraw: () => void,
): SheetShow {
  redrawTabs = redraw;
  const byHand = (page.duplex ?? "short-edge") === "none";
  const opts: Array<{ value: SheetShow; label: string }> = byHand
    ? [
      { value: "layout", label: "Layout" },
      { value: "fronts", label: "Fronts" },
      { value: "backs", label: "Backs" },
    ]
    : [{ value: "layout", label: "Layout" }, {
      value: "print",
      label: "Print",
    }];
  if (shown === "print" && byHand) shown = "fronts";
  if ((shown === "fronts" || shown === "backs") && !byHand) shown = "print";
  // Rebuilt only when the tabs change, so a focused tab keeps its focus.
  const key = `${byHand}:${shown}`;
  if (key !== tabsFor || !host.firstChild) {
    tabsFor = key;
    host.replaceChildren(seg(opts, shown, (v) => {
      shown = v ?? "layout";
      tabsFor = `${byHand}:${shown}`;
      redrawTabs();
    }, "Sheet view"));
  }
  return shown;
}

let printed = 0;

// The first signature's sides as they print: the book's pages on the sheets
// that Print sheets would send, scaled to the column.
async function drawPrinted(
  ctx: PanelContext,
  page: PageConfig,
  show: Exclude<SheetShow, "layout">,
  host: HTMLElement,
): Promise<void> {
  const at = ++printed;
  // Hidden outside Publish, where every repagination would still land here;
  // the panel redraws on the way back.
  if (!host.checkVisibility()) return;
  let built;
  try {
    built = await ctx.preview.printPages();
  } catch (err) {
    if (at === printed) {
      host.replaceChildren(el("p", "hint err", `No sheets: ${brief(err)}`));
    }
    return;
  }
  if (at !== printed || !host.checkVisibility()) return;
  const n = built.pages.length;
  // From the pages built, not the count on screen: mid-pagination they differ.
  const setup = resolvePageSetup(page, { pageCount: n || undefined });
  if (!n || setup.error !== null) {
    host.replaceChildren(
      el(
        "p",
        "hint",
        setup.error ?? "The sheets appear once the preview has paginated.",
      ),
    );
    return;
  }
  const flip = page.flip ?? "short-edge";
  const imp = liveImposition(ctx, setup, n, flip);
  const count = Math.min(
    SHOWN_SHEETS,
    imp.sheets.filter((sh) => sh.signature === 0).length,
  );
  const marks = marksFor(imp, setup.page, resolveMarks(page.marks));
  const sides = sidesFor(
    { ...imp, sheets: imp.sheets.slice(0, count) },
    show === "print" ? "duplex" : show,
    false,
    marks,
  );
  const sheets = sheetSides(built.pages, sides, {
    sheet: imp.sheet,
    page: setup.page,
  });
  // A 1pt sewing dot vanishes at the column's scale: the Layout drawing's size.
  for (const s of sheets) {
    for (const c of s.querySelectorAll(".print-marks circle")) {
      c.setAttribute("r", "0.06");
    }
  }
  const per = show === "print" ? 2 : 1;
  const wrap = el("div", "printed");
  // The pages' styles are scoped to their generation (preview.ts).
  if (built.generation) wrap.dataset.genRoot = built.generation;
  for (let i = 0; i < sheets.length; i += per) {
    const row = el("div", per === 2 ? "side-row" : "side-row one");
    sheets.slice(i, i + per).forEach((s, j) => {
      const face = show === "print"
        ? (j ? "back" : "front")
        : show.slice(0, -1);
      row.append(
        el(
          "figure",
          "",
          s,
          el("figcaption", "", `Sheet ${i / per + 1} ${face}`),
        ),
      );
    });
    wrap.append(row);
  }
  const edge = (page.duplex ?? "short-edge") === "none"
    ? flip
    : page.duplex ?? "short-edge";
  const more = imp.sheets.filter((sh) => sh.signature === 0).length - count;
  host.replaceChildren(
    wrap,
    el(
      "p",
      "hint",
      [
        more > 0 ? `And ${more} more sheet${more === 1 ? "" : "s"}.` : "",
        `Each side as it prints; a back as it looks once the sheet is turned over on the ${
          edge === "short-edge" ? "short" : "long"
        } edge.`,
      ].filter(Boolean).join(" "),
    ),
  );
  fitSheets(host, imp.sheet.w);
}

// Sheets are laid out at their size in inches; CSS zoom fits each to its
// figure, as the pages pane zooms its 1:1 layout.
let fitting: ResizeObserver | null = null;
function fitSheets(host: HTMLElement, sheetW: number): void {
  fitting?.disconnect();
  const fit = () => {
    for (
      const f of host.querySelectorAll<HTMLElement>(".printed > div > figure")
    ) {
      const s = f.firstElementChild as HTMLElement;
      if (s) s.style.zoom = String(f.clientWidth / (sheetW * 96));
    }
  };
  fitting = new ResizeObserver(fit);
  fitting.observe(host);
  fit();
}

const SHOWN_SHEETS = 4; // a booklet can run to dozens; the first few tell the story

// The first signature as it prints (spec R7): each sheet's front and back with
// the book pages that land on it, the folds dashed and the cuts solid. Uses
// the same impose() the export does, so the drawing is the printed sheet.
function drawSignature(
  ctx: PanelContext,
  setup: PageSetup,
  pageCount: number,
  flip: Flip,
  marks: ResolvedMarks | null,
  host: HTMLElement,
): void {
  host.replaceChildren();
  if (setup.error !== null) return;
  const imp = liveImposition(ctx, setup, pageCount, flip);
  const first = imp.sheets.filter((sh) => sh.signature === 0);
  // Signature 0's sheets come first in imp.sheets, so indexes line up.
  const sheetMarks = marksFor(imp, setup.page, marks);
  const { w: W, h: H } = imp.sheet;
  const { w: pw, h: ph } = setup.page;
  const folded = isTrueFold(imp.fold);
  const side = (slots: Slot[], label: string, m?: SideMarks) => {
    const s = svg("svg", {
      viewBox: `0 0 ${W} ${H}`,
      role: "img",
      "aria-label": `${label}: pages ${
        slots.map((t) => t.page === null ? "blank" : t.page + 1).join(", ")
      }`,
    }, svg("rect", { class: "paper", width: W, height: H }));
    for (const slot of slots) {
      s.append(svg("rect", {
        class: slot.page === null ? "slot blank" : "slot",
        x: slot.x,
        y: slot.y,
        width: pw,
        height: ph,
      }));
      if (slot.page === null) continue;
      const cx = slot.x + pw / 2;
      const cy = slot.y + ph / 2;
      s.append(svg("text", {
        x: cx,
        y: cy,
        "font-size": Math.min(pw, ph) * 0.4,
        transform: slot.rotate ? `rotate(180 ${cx} ${cy})` : "",
      }, String(slot.page + 1)));
    }
    // The sheet as it prints: every line is a binding mark, and with marks off
    // there are none. A dot is drawn bigger than it prints (1pt) so it can be
    // seen at this scale. The page outlines stand for the printed pages.
    for (const { kind, ...at } of m?.lines ?? []) {
      s.append(svg("line", { class: `mark ${kind}`, ...at }));
    }
    for (const d of m?.dots ?? []) {
      s.append(svg("circle", { class: "mark", cx: d.x, cy: d.y, r: 0.06 }));
    }
    return el("figure", "", s, el("figcaption", "", label));
  };
  first.slice(0, SHOWN_SHEETS).forEach((sh, i) =>
    host.append(
      el(
        "div",
        "sheet",
        side(sh.front, `Sheet ${i + 1} front`, sheetMarks[i]?.front),
        side(sh.back, `Sheet ${i + 1} back`, sheetMarks[i]?.back),
      ),
    )
  );
  const more = first.length - SHOWN_SHEETS;
  const how = folded
    ? `Fold ${
      TRUE_FOLDS[imp.fold as keyof typeof TRUE_FOLDS].folds.map((f) =>
        f === "v"
          ? "the left half back behind the right"
          : "the top half back behind the bottom"
      ).join(", then ")
    }, printed front facing you.${
      imp.sheetsPerSignature > 1
        ? " Nest each signature's folded sheets in order, sheet 1 outermost."
        : ""
    }`
    : imp.fold === "leaves"
    ? "Cut the stack between the pages and pile the pieces in reading order, top row first."
    : setup.cutsPerSheet
    ? "Cut the sheet between the folios, then fold each one at its spine."
    : "Fold each sheet at its spine.";
  // Where the sewing stations land: the innermost sheet, which may be past
  // the ones shown.
  const sewn = first.findIndex((_, i) =>
    [sheetMarks[i]?.front, sheetMarks[i]?.back].some((f) => f?.dots.length)
  );
  const sewnFace = sewn < 0
    ? ""
    : sheetMarks[sewn]?.front.dots.length
    ? "front"
    : "back";
  const notes = [
    more > 0 ? `And ${more} more sheet${more === 1 ? "" : "s"}.` : "",
    how,
    marks
      ? "Every line here prints."
      : "Switch on Binding marks to print fold and cut lines.",
    sewn < 0
      ? ""
      : `Sewing stations: sheet ${sewn + 1} ${sewnFace}, on the fold.`,
    first.some((sh) => [...sh.front, ...sh.back].some((t) => t.rotate))
      ? "Upside-down numbers print upside down, which is how the sheet lines up."
      : "",
  ];
  host.append(el("p", "hint", notes.filter(Boolean).join(" ")));
}

// Preset dropdown + custom-dimensions input (spec §7.5: named presets and
// custom dimensions), over either the book-page or the sheet preset list.
// Calls onChange only with valid values; invalid custom input shows an error.
function sizeControl(
  current: string | undefined,
  label: string,
  onChange: (size: string) => void,
  presets: SizePreset[] = PAGE_SIZE_PRESETS,
): HTMLElement {
  const wrap = el("span", "cfg-row");
  const preset = presetFor(current, presets);
  const custom = document.createElement("input");
  custom.type = "text";
  custom.className = "txt";
  custom.placeholder = "5.5in 8.5in";
  custom.setAttribute("aria-label", `Custom ${label.toLowerCase()}`);
  custom.value = preset === "custom" ? (current ?? "") : "";
  custom.hidden = preset !== "custom";
  const error = el("span", "cfg-error");
  const sel = select(
    [
      ...presets.map((p) => ({ label: p.label, value: p.value })),
      { label: "Custom…", value: "custom" },
    ],
    preset,
    (v) => {
      custom.hidden = v !== "custom";
      error.textContent = "";
      if (v !== "custom") onChange(v);
    },
    label,
  );
  custom.oninput = () => {
    const v = custom.value.trim();
    if (isValidSize(v)) {
      error.textContent = "";
      onChange(v);
    } else {
      error.textContent = "e.g. “5.5in 8.5in” or a named size";
    }
  };
  wrap.append(sel, custom, error);
  return wrap;
}
