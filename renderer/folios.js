// renderer/folios.js — pagination as data: the page map (spec §4.7, §4.8).
// Paged.js only fragments; this reads the finished pages into a page map and
// derives every folio, TOC/ref number and running head from it. Plain JS, a
// classic script like plates.js: it sets `globalThis.BookPageMap`, so Deno
// can import it for unit tests and the browser gets it inlined.

/**
 * @typedef {import("../metadata/types.ts").NumberingStyle} NumberingStyle
 * @typedef {"front" | "body" | "back"} Zone
 * @typedef {{ style: NumberingStyle; show: boolean }} ZoneNumbering
 * @typedef {{ position: string | null }} OpenerNumbering `position` moves an opener's folio to the --folio-opener box
 * @typedef {import("../metadata/css-generator.ts").HeadSwitches} HeadSwitches
 * @typedef {import("../metadata/css-generator.ts").RangeHead} RangeHead
 * @typedef {{ front: ZoneNumbering; body: ZoneNumbering; back: ZoneNumbering; openers?: OpenerNumbering; folios?: HeadSwitches; heads?: HeadSwitches; ranges?: RangeHead[] }} PageNumberingConfig
 * @typedef {{ zone: Zone | null; display: boolean; blank: boolean; empty: boolean; chapterStarts: string[]; partStarts: string[]; matter: string[]; chapterTitles: string[]; partTitles: string[]; chapterNumbers: string[]; partNumbers: string[]; anchors: string[] }} PageFacts
 * `chapterStarts`, `partStarts`: the ids of the chapters and parts that start
 * on the page; `matter`, of the matter sections on it, started or continued.
 * `chapterNumbers`: of every chapter on it, started or continued, in order.
 * `index` is the 0-based position in the map; problems and digests use
 * 1-based physical pages.
 * `folioText` is what the margin box shows ("" when hidden, a display page or
 * a blank); `refText` is the page's number regardless, for TOC rows and
 * `{ref}`. `opener`: a chapter or part starts on it. `head`: the page carries
 * a running head — a body page that starts nothing, or one whose every
 * section `heads` switches on (§4.8); `folios` decides the folio the same way
 * (§4.7). `chapterFirst`, `chapterLast`: the
 * chapter numbers a range head prints, "" where no chapter title would print.
 * @typedef {{ index: number; zone: Zone; display: boolean; blank: boolean; empty: boolean; opener: boolean; head: boolean; folio: number; folioText: string; refText: string; chapterTitle: string; partTitle: string; partNumber: string; chapterFirst: string; chapterLast: string; anchors: string[] }} PageEntry
 * Seed and PageProblem are defined in ./page-map-types.ts; restated here for
 * this file's own checking.
 * @typedef {Record<string, string>} Seed anchor id → refText
 * @typedef {{ page: number | null; message: string; warn?: true }} PageProblem
 * @typedef {{ map: PageEntry[]; seed: Seed; problems: PageProblem[] }} RenderResult
 * @typedef {import("../metadata/ornaments.ts").OrnamentItem} OrnamentItem
 * @typedef {{ items: import("../metadata/ornaments.ts").PageOrnaments; urls: Record<string, string> }} OrnamentConfig
 * @typedef {import("./page-map-types.ts").Segment} Segment
 * @typedef {import("./page-map-types.ts").Laid} Laid
 * @typedef {import("./page-map-types.ts").PageEnd} PageEnd
 * @typedef {import("./page-map-types.ts").AssemblyPlan} AssemblyPlan
 */

(() => {
  const ROMAN = /** @type {const} */ ([
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ]);

  /** @param {number} n */
  function roman(n) {
    if (n < 1 || n > 3999) return String(n); // CSS lower-roman's range
    let out = "";
    for (const [v, s] of ROMAN) {
      for (; n >= v; n -= v) out += s;
    }
    return out;
  }

  /** a..z, aa..az, ba.. (CSS lower-alpha). @param {number} n */
  function alpha(n) {
    if (n < 1) return String(n);
    let out = "";
    for (; n > 0; n = Math.floor((n - 1) / 26)) {
      out = String.fromCharCode(97 + ((n - 1) % 26)) + out;
    }
    return out;
  }

  const ONES = [
    "",
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
    "Seven",
    "Eight",
    "Nine",
    "Ten",
    "Eleven",
    "Twelve",
    "Thirteen",
    "Fourteen",
    "Fifteen",
    "Sixteen",
    "Seventeen",
    "Eighteen",
    "Nineteen",
  ];
  const TENS = [
    "",
    "",
    "Twenty",
    "Thirty",
    "Forty",
    "Fifty",
    "Sixty",
    "Seventy",
    "Eighty",
    "Ninety",
  ];

  // ponytail: spelled numbers stop at 99; a book with a hundred chapters gets
  // digits.
  /** @param {number} n */
  function words(n) {
    if (n < 1 || n >= 100) return String(n);
    if (n < 20) return ONES[n] ?? String(n);
    const tens = TENS[Math.floor(n / 10)] ?? "";
    const ones = ONES[n % 10] ?? "";
    return ones ? `${tens}-${ones}` : tens;
  }

  const IRREGULAR = /** @type {Record<string, string>} */ ({
    One: "First",
    Two: "Second",
    Three: "Third",
    Five: "Fifth",
    Eight: "Eighth",
    Nine: "Ninth",
    Twelve: "Twelfth",
  });

  // No Intl API spells ordinals (PluralRules "ordinal" only picks 1st/2nd's
  // suffix), so only the last word of the cardinal changes.
  /** @param {number} n */
  function ordinal(n) {
    const w = words(n);
    if (!/[a-z]$/.test(w)) return w;
    return w.replace(/[A-Za-z]+$/, (last) =>
      IRREGULAR[last] ??
        (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`));
  }

  /**
   * The one number formatter: page folios here, and chapter and part numbers
   * through renderer/render.ts.
   * @param {number} n
   * @param {NumberingStyle} style
   * @returns {string}
   */
  function formatNumber(n, style) {
    switch (style) {
      case "roman-lower":
        return roman(n);
      case "roman-upper":
        return roman(n).toUpperCase();
      case "alpha-lower":
        return alpha(n);
      case "alpha-upper":
        return alpha(n).toUpperCase();
      case "words":
        return words(n);
      case "ordinal":
        return ordinal(n);
      case "none":
        return "";
      default:
        return String(n);
    }
  }

  /**
   * "words" and "ordinal" are arabic for pages (§4.7).
   * @param {number} n
   * @param {NumberingStyle} style
   */
  const formatFolio = (n, style) =>
    formatNumber(
      n,
      style === "words" || style === "ordinal" ? "arabic" : style,
    );

  // Running titles carry over through display pages, which show none, so the
  // carried value can't be read back off the previous entry; so does the
  // matter section, for a page of its notes alone.
  /** @type {WeakMap<PageEntry, { chapter: string; part: string; partNumber: string; matter: string[]; number: string; display: Set<string> }>} */
  const carried = new WeakMap();

  /**
   * The page's sections all switch this furniture on: a body page that starts
   * nothing always does. A section is its group's switch, or `dflt` while that
   * is unset, flipped when its id is an exception. A plate has no section of
   * its own: it goes with the blanks.
   * @param {HeadSwitches | undefined} on
   * @param {PageFacts} facts
   * @param {Zone} zone
   * @param {string[]} matter the page's matter sections, carried to its notes
   * @param {(group: import("../metadata/types.ts").HeadGroup, id: string) => boolean} dflt
   */
  function switchedOn(on, facts, zone, matter, dflt) {
    /** @param {import("../metadata/types.ts").HeadGroup} g @param {string} id */
    const one = (g, id) =>
      (on?.[g] ?? dflt(g, id)) !== !!on?.except[g].includes(id);
    if (facts.blank || (facts.display && !facts.matter.length)) {
      return !!on?.blank;
    }
    if (zone === "body") {
      return facts.chapterStarts.every((id) => one("chapters", id)) &&
        facts.partStarts.every((id) => one("parts", id));
    }
    const g = zone === "front" ? "front" : "back";
    return matter.length
      ? matter.every((id) => one(g, id))
      : on?.[g] ?? dflt(g, "");
  }

  /**
   * A page with no zone of its own (plate, padding blank) inherits the
   * previous one and still counts. Front starts at 1, body restarts at 1, back
   * continues body's count.
   * @param {PageEntry | null} prev
   * @param {PageFacts} facts
   * @param {PageNumberingConfig} numbering
   * @returns {PageEntry}
   */
  function pageEntry(prev, facts, numbering) {
    const zone = facts.zone ?? prev?.zone ?? "front";
    const folio = !prev || (zone === "body" && prev.zone !== "body")
      ? 1
      : prev.folio + 1;
    const { style, show } = numbering[zone];
    const before = prev
      ? carried.get(prev) ?? {
        chapter: prev.chapterTitle,
        part: prev.partTitle,
        partNumber: prev.partNumber,
        matter: [],
        number: prev.chapterLast,
        display: new Set(),
      }
      : {
        chapter: "",
        part: "",
        partNumber: "",
        matter: [],
        number: "",
        display: new Set(),
      };
    const titles = {
      chapter: facts.chapterTitles[0] ?? before.chapter,
      part: facts.partTitles[0] ?? before.part,
      partNumber: facts.partNumbers[0] ?? before.partNumber,
      matter: facts.matter.length
        ? facts.matter
        : zone === prev?.zone
        ? before.matter.slice(-1)
        : [],
      number: facts.chapterNumbers.at(-1) ?? before.number,
      // Matter sections set on display pages so far: their notes follow them.
      display: facts.display && facts.matter.length
        ? new Set([...before.display, ...facts.matter])
        : before.display,
    };
    const opener = facts.chapterStarts.length + facts.partStarts.length > 0;
    const head = switchedOn(
      numbering.heads,
      facts,
      zone,
      titles.matter,
      () => false,
    );
    // Unset, a folio is Chicago's: on everywhere but display matter (§4.7).
    const folioOn = switchedOn(
      numbering.folios,
      facts,
      zone,
      titles.matter,
      (g, id) => g === "chapters" || g === "parts" || !titles.display.has(id),
    );
    // Outside the body a head is the book's title or a literal: no chapter
    // title carries into the back matter.
    const titled = head && zone === "body";
    const entry = {
      index: prev ? prev.index + 1 : 0,
      zone,
      display: facts.display,
      blank: facts.blank,
      empty: facts.empty,
      opener,
      head,
      folio,
      folioText: show && folioOn ? formatFolio(folio, style) : "",
      refText: formatFolio(folio, style === "none" ? "arabic" : style),
      chapterTitle: titled ? titles.chapter : "",
      partTitle: titled ? titles.part : "",
      partNumber: titled ? titles.partNumber : "",
      chapterFirst: titled ? facts.chapterNumbers[0] ?? before.number : "",
      chapterLast: titled ? titles.number : "",
      anchors: facts.anchors,
    };
    carried.set(entry, titles);
    return entry;
  }

  const CHAPTER_TOKENS = new Set([
    "chapter",
    "number",
    "range",
    "first",
    "last",
  ]);

  /**
   * A chapter-range or custom head's CSS value on this page (§4.8): `{book}`
   * reads the root's --book-title; "" when it names a chapter and the page has
   * none, so no label prints bare.
   * @param {PageEntry} entry @param {RangeHead} range
   * @returns {string}
   */
  function rangeValue(entry, range) {
    const first = entry.chapterFirst;
    const last = entry.chapterLast;
    const one = first === last;
    const template = one ? range.one : range.many ?? range.one;
    if (
      !first &&
      template.some((p) => p.kind === "token" && CHAPTER_TOKENS.has(p.id))
    ) return '""';
    /** @type {Record<string, string>} */
    const values = {
      range: one ? first : `${first}\u2013${last}`,
      first,
      last,
      number: first,
      chapter: entry.chapterTitle,
      part: entry.partTitle,
      "part-number": entry.partNumber,
    };
    const parts = template.map((p) =>
      p.kind === "text"
        ? JSON.stringify(p.text)
        : p.id === "book"
        ? "var(--book-title)"
        : JSON.stringify(values[p.id] ?? "")
    );
    return parts.join(" ") || '""';
  }

  /**
   * @param {PageFacts[]} facts
   * @param {PageNumberingConfig} numbering
   * @returns {PageEntry[]}
   */
  function buildPageMap(facts, numbering) {
    /** @type {PageEntry[]} */
    const map = [];
    for (const f of facts) {
      map.push(pageEntry(map.at(-1) ?? null, f, numbering));
    }
    return map;
  }

  /** @param {PageEntry[]} map @returns {Seed} */
  function anchorFolios(map) {
    /** @type {Seed} */
    const seed = {};
    for (const page of map) {
      for (const id of page.anchors) seed[id] ??= page.refText;
    }
    return seed;
  }

  /** @param {Seed} a @param {Seed} b */
  function sameSeed(a, b) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
  }

  /**
   * @param {PageEntry[]} map
   * @param {string[]} expected anchor ids that must land on a page; the last
   *   is the book's last anchor, so its absence means a truncated render
   * @returns {PageProblem[]}
   */
  function checkPageMap(map, expected) {
    /** @type {PageProblem[]} */
    const problems = [];
    for (const p of map) {
      if (p.empty && !p.blank) {
        problems.push({
          page: p.index + 1,
          message: "stranded page: no text or image",
        });
      }
    }
    const placed = new Set(map.flatMap((p) => p.anchors));
    expected.forEach((id, i) => {
      if (placed.has(id)) return;
      problems.push({
        page: null,
        message: i === expected.length - 1
          ? `"#${id}" is on no page: the render was cut short`
          : `"#${id}" is on no page`,
      });
    });
    return problems;
  }

  /**
   * For golden tests; pages are 1-based.
   * @param {PageEntry[]} map
   * @returns {{ zones: Record<string, [number, number]>; anchors: Seed; blanks: number[] }}
   */
  function digest(map) {
    /** @type {Record<string, [number, number]>} */
    const zones = {};
    for (const p of map) {
      const z = zones[p.zone];
      if (z) z[1] = p.index + 1;
      else zones[p.zone] = [p.index + 1, p.index + 1];
    }
    return {
      zones,
      anchors: anchorFolios(map),
      blanks: map.filter((p) => p.blank).map((p) => p.index + 1),
    };
  }

  /**
   * Re-render until the folios a render produces are the ones it was seeded
   * with.
   * @param {(seed: Seed) => Promise<RenderResult>} renderOnce
   * @param {Seed} seed
   * @param {number} [maxPasses]
   * @returns {Promise<RenderResult & { passes: number }>}
   */
  async function settle(renderOnce, seed, maxPasses = 3) {
    for (let passes = 1;; passes++) {
      const result = await renderOnce(seed);
      if (sameSeed(result.seed, seed)) return { ...result, passes };
      if (passes >= maxPasses) {
        return {
          ...result,
          problems: [...result.problems, {
            page: null,
            message: `no fixed point after ${maxPasses} passes`,
          }],
          passes,
        };
      }
      seed = result.seed;
    }
  }

  /** What `pageFacts` reads off a blank Paged.js adds before a forced side. */
  /** @type {PageFacts} */
  const BLANK = {
    zone: null,
    display: false,
    blank: true,
    empty: true,
    chapterStarts: [],
    partStarts: [],
    matter: [],
    chapterTitles: [],
    partTitles: [],
    partNumbers: [],
    chapterNumbers: [],
    anchors: [],
  };

  /**
   * A blank goes before a segment that opens on the side it would miss, never
   * before page 1 (as Paged.js). Every id a segment renders or reads (a TOC
   * or {ref} target, as the Folios handler's afterParsed expects) must land,
   * the book's last id last.
   * @param {Array<{ opens: "page" | "right" | "left"; facts: PageFacts[]; problems: PageProblem[]; ids: string[]; reads: string[] }>} parts
   * @param {PageNumberingConfig} numbering
   * @returns {AssemblyPlan}
   */
  function planAssembly(parts, numbering) {
    /** @type {Array<{ part: number; page: number } | null>} */
    const slots = [];
    /** @type {PageFacts[]} */
    const facts = [];
    /** @type {PageProblem[]} */
    const problems = [];
    parts.forEach((part, p) => {
      const recto = slots.length % 2 === 0; // the next page, 1-based, is odd
      if (
        slots.length &&
        (part.opens === "right" && !recto || part.opens === "left" && recto)
      ) {
        slots.push(null);
        facts.push(BLANK);
      }
      const first = slots.length;
      part.facts.forEach((f, page) => {
        slots.push({ part: p, page });
        facts.push(f);
      });
      for (const pr of part.problems) {
        problems.push(pr.page === null ? pr : { ...pr, page: pr.page + first });
      }
    });
    const map = buildPageMap(facts, numbering);
    const ids = parts.flatMap((p) => p.ids);
    const expected = new Set([...parts.flatMap((p) => p.reads), ...ids]);
    const last = ids.at(-1);
    if (last !== undefined) {
      expected.delete(last);
      expected.add(last);
    }
    return {
      slots,
      map,
      seed: anchorFolios(map),
      problems: [...problems, ...checkPageMap(map, [...expected])],
    };
  }

  /**
   * `settle` over segments: lay each out, assemble, and re-lay only the
   * segments that print a number the assembly changed (`reads`) until the
   * folios hold. null when the stylesheets of the segments laid in this run
   * differ: their pages can't share one set of sheets, so the caller lays the
   * book out whole. A cached segment (`sheet: null`) takes this run's sheets.
   * @param {Segment[]} segments
   * @param {(s: Segment, seed: Seed) => Promise<Laid>} layOut
   * @param {(laid: Laid[]) => RenderResult} assembleAll
   * @param {Seed} seed
   * @param {number} [maxPasses]
   * @returns {Promise<(RenderResult & { passes: number }) | null>}
   */
  async function settleSegments(
    segments,
    layOut,
    assembleAll,
    seed,
    maxPasses = 3,
  ) {
    /** @type {Laid[]} */
    const laid = [];
    for (const s of segments) laid.push(await layOut(s, seed));
    for (let passes = 1;; passes++) {
      const sheets = laid.flatMap((l) => l.sheet === null ? [] : [l.sheet]);
      if (sheets.some((s) => s !== sheets[0])) return null;
      const result = assembleAll(laid);
      if (sameSeed(result.seed, seed)) return { ...result, passes };
      if (passes >= maxPasses) {
        return {
          ...result,
          problems: [...result.problems, {
            page: null,
            message: `no fixed point after ${maxPasses} passes`,
          }],
          passes,
        };
      }
      const was = seed;
      seed = result.seed;
      let relaid = false;
      for (const [i, s] of segments.entries()) {
        if (s.reads.some((id) => was[id] !== seed[id])) {
          laid[i] = await layOut(s, seed);
          relaid = true;
        }
      }
      // Nothing printed a changed number: assembling again gives these pages.
      if (!relaid) return { ...result, passes };
    }
  }

  // An image's print resolution at its laid-out size: pixels over CSS inches
  // (96 px each). The computed width is the unzoomed CSS length, so it holds
  // in the preview's zoomed pages. null for a broken image (no pixels) and for
  // vector art, which has no resolution: SVG by its extension (localBackend's
  // object URLs carry the file name as a fragment for this).
  /** @param {HTMLImageElement} img @returns {number | null} */
  function printDpi(img) {
    if (!img.naturalWidth) return null;
    if (/\.svg([?#]|$)|^data:image\/svg/i.test(img.currentSrc || img.src)) {
      return null;
    }
    const width = parseFloat(getComputedStyle(img).width);
    return width > 0 ? Math.round(img.naturalWidth / (width / 96)) : null;
  }

  /**
   * Where art sits in its square, once fit, hugged to an edge and turned: the
   * square itself would count a thin band as tall as it is wide.
   * @param {number} w natural width @param {number} h natural height
   * @param {number} side the square @param {string} position object-position,
   * in keywords ("center top") @param {number} turns quarter turns clockwise
   * @returns {{ left: number; top: number; right: number; bottom: number }}
   */
  function drawnBox(w, h, side, position, turns) {
    const fit = side / Math.max(w, h);
    const [dw, dh] = [w * fit, h * fit];
    const [px, py] = position.split(" ");
    const left = px === "left"
      ? 0
      : px === "right"
      ? side - dw
      : (side - dw) / 2;
    const top = py === "top"
      ? 0
      : py === "bottom"
      ? side - dh
      : (side - dh) / 2;
    let box = { left, top, right: left + dw, bottom: top + dh };
    for (let i = 0; i < turns; i++) {
      box = {
        left: side - box.bottom,
        top: box.left,
        right: side - box.top,
        bottom: box.right,
      };
    }
    return box;
  }

  /** @type {any} */ (globalThis).BookPageMap = {
    drawnBox,
    formatNumber,
    formatFolio,
    pageEntry,
    rangeValue,
    buildPageMap,
    anchorFolios,
    sameSeed,
    checkPageMap,
    digest,
    settle,
    planAssembly,
    settleSegments,
    printDpi,
  };

  /** @param {Node} n @returns {Node | null} */
  function nodeAfter(n) {
    for (let x = /** @type {Node | null} */ (n); x; x = x.parentNode) {
      if (x.nextSibling) return x.nextSibling;
    }
    return null;
  }

  /** @param {Node} node @param {number} offset */
  function dropFrom(node, offset) {
    if (node.nodeType === 3) {
      node.textContent = (node.textContent ?? "").slice(0, offset);
    } else while (node.childNodes.length > offset) node.lastChild?.remove();
    for (let x = /** @type {Node | null} */ (node); x; x = x.parentNode) {
      while (x.nextSibling) x.nextSibling.remove();
    }
  }

  /** @param {Element} section */
  function matterType(section) {
    return [...section.classList].find((c) =>
      c.startsWith("matter-") &&
      c !== "matter-display"
    )?.slice(7) ?? "";
  }

  /** @param {Element} section */
  function matterName(section) {
    const name = (matterType(section) || "page").replaceAll("-", " ");
    return name[0]?.toUpperCase() + name.slice(1);
  }

  /** @type {ZoneNumbering} */
  const ARABIC = { style: "arabic", show: true };
  const PAGE_ENTRY = Symbol("pageEntry");

  /** @param {Element} page @returns {PageFacts} */
  function pageFacts(page) {
    // The content and, with `notes.placement: "footnote"`, the footnote area
    // Paged.js moves `.note`s into: a page holding only a continued footnote
    // isn't stranded.
    const area = page.querySelector(".pagedjs_area") ?? page;
    const zoneEl = area.querySelector(".zone-front, .zone-body, .zone-back");
    const zone = /** @type {Zone | undefined} */ (zoneEl?.className.match(
      /\bzone-(front|body|back)\b/,
    )?.[1]);
    // Continuation fragments repeat their element's title and lose its id.
    /** @param {string} sel */
    const ids = (sel) =>
      [...area.querySelectorAll(sel)].map((el) =>
        el.id || (/** @type {HTMLElement} */ (el).dataset.id ?? "")
      );
    // Each title's name for heads: its section's short title (§3.5.9), else
    // its text.
    /** @param {string} sel @param {string} section */
    const names = (sel, section) =>
      [...area.querySelectorAll(`${sel}:not([data-split-from])`)]
        .map((el) =>
          /** @type {HTMLElement | null} */ (el.closest(section))?.dataset
            .shortTitle ?? (el.textContent ?? "").trim()
        );
    return {
      zone: zone ?? null,
      display: page.classList.contains("pagedjs_display_page"),
      blank: page.classList.contains("pagedjs_blank_page"),
      empty: !(area.textContent ?? "").trim() && !area.querySelector("img"),
      // The element itself starts here, titled or not: a continued chapter's
      // fragment (and every rebuilt ancestor) carries data-split-from.
      chapterStarts: ids(".chapter:not([data-split-from])"),
      partStarts: ids(".part:not([data-split-from])"),
      // A continued section's fragment keeps its id as data-id.
      matter: ids(".matter"),
      chapterTitles: names(".chapter .title", ".chapter"),
      // `>`: a chapter's title inside a part isn't the part's.
      partTitles: names(".part > .title", ".part"),
      // Paged.js copies data-number onto a continued chapter's fragment.
      chapterNumbers: [...area.querySelectorAll(".chapter[data-number]")]
        .map((el) => /** @type {HTMLElement} */ (el).dataset.number ?? ""),
      partNumbers: [
        ...area.querySelectorAll(".part[data-number]:not([data-split-from])"),
      ].map((el) => /** @type {HTMLElement} */ (el).dataset.number ?? ""),
      // Paged.js renames a footnote to `note-<data-ref>`; afterParsed kept
      // its own id.
      anchors: [...area.querySelectorAll("[id]:not([data-split-from])")]
        .map((el) => /** @type {HTMLElement} */ (el).dataset.noteId ?? el.id),
    };
  }

  /**
   * @param {Element} page @param {PageEntry} entry
   * @param {PageNumberingConfig} numbering
   */
  function writeEntry(page, entry, numbering) {
    /** @type {any} */ (page)[PAGE_ENTRY] = entry;
    // The page's own number as the reader sees it ("vii", "12"), shown or not,
    // for tests to read a page's number by.
    /** @type {HTMLElement} */ (page).dataset.folio = entry.refText;
    const style = /** @type {HTMLElement} */ (page).style;
    // An opener with its own folio position shows its number in the
    // --folio-opener box (metadata/css-generator.ts) and none in --folio.
    const moved = entry.opener && !!numbering.openers?.position;
    for (
      const [name, text] of [
        ["--folio", moved ? "" : entry.folioText],
        ["--folio-opener", moved ? entry.folioText : ""],
      ]
    ) {
      style.setProperty(name, JSON.stringify(text));
      // css-generator.ts folioContent reads it, to drop a book's own text.
      if (text) style.removeProperty(`${name}-off`);
      else style.setProperty(`${name}-off`, '""');
    }
    style.setProperty("--chapter-title", JSON.stringify(entry.chapterTitle));
    style.setProperty("--part-title", JSON.stringify(entry.partTitle));
    for (const range of numbering.ranges ?? []) {
      style.setProperty(range.name, rangeValue(entry, range));
    }
    // Literal and book-title running entries read var(--running-off, "…")
    // (metadata/css-generator.ts); set, it blanks them.
    if (entry.head) style.removeProperty("--running-off");
    else style.setProperty("--running-off", '""');
  }

  // Measured against the same box held to one line, so it holds for any font
  // or line-height, untrimmed (base.css) so each line counts whole. A warning:
  // it's a typographic flaw the preview shows, and never moves the text.
  /**
   * @param {Element[]} pages @param {number} first
   * @returns {PageProblem[][]} each page's
   */
  function wrappedMargins(pages, first) {
    const boxes = pages.map((page) =>
      [...page.querySelectorAll(".pagedjs_margin.hasContent")].flatMap(
        (box) => {
          const content = /** @type {HTMLElement | null} */ (
            box.querySelector(".pagedjs_margin-content")
          );
          return content ? [{ box, content, height: 0, line: 0 }] : [];
        },
      )
    );
    const all = boxes.flat();
    for (const b of all) b.content.dataset.measuring = "";
    for (const b of all) b.height = b.content.offsetHeight;
    for (const b of all) b.content.style.whiteSpace = "nowrap";
    for (const b of all) b.line = b.content.offsetHeight;
    for (const b of all) {
      b.content.style.whiteSpace = "";
      delete b.content.dataset.measuring;
    }
    return boxes.map((list, i) =>
      list.flatMap(({ box, height, line }) => {
        if (!(line > 0 && height > line * 1.5)) return [];
        const area = [...box.classList].find((c) =>
          c.startsWith("pagedjs_margin-") && c !== "pagedjs_margin-content"
        )?.slice("pagedjs_margin-".length);
        return [{
          page: first + i,
          warn: /** @type {const} */ (true),
          message: `${area} margin box runs to ${
            Math.round(height / line)
          } lines`,
        }];
      })
    );
  }

  // Warnings, not errors: a proof is worth printing anyway.
  /**
   * @param {Element} page @param {number} pageNumber
   * @returns {PageProblem[]}
   */
  function imageProblems(page, pageNumber) {
    /** @type {PageProblem[]} */
    const problems = [];
    /** @param {string} message */
    const warn = (message) =>
      problems.push({ page: pageNumber, warn: true, message });
    for (
      const el of page.querySelectorAll(
        "figure.illustration img, figure.illustration .illustration-placeholder",
      )
    ) {
      // The figure's id is its slug (plates.js strips the placeholder's
      // data-slug from a plate's copy).
      const slug = el.closest("figure")?.id ?? "";
      if (!(el instanceof HTMLImageElement) || !el.naturalWidth) {
        warn(`an illustration has no image (${slug})`);
        continue;
      }
      const dpi = printDpi(el);
      if (dpi !== null && dpi < 200) {
        warn(`${slug} prints at ${dpi} dpi (300 looks sharp)`);
      }
    }
    // Once per art: the same image in four corners is one thing to fix.
    const said = new Set();
    for (
      const el of /** @type {NodeListOf<HTMLImageElement>} */ (
        page.querySelectorAll(".page-ornament img")
      )
    ) {
      const dpi = printDpi(el);
      const slug = /** @type {HTMLElement} */ (el.parentElement).dataset.slug;
      if (dpi !== null && dpi < 200 && !said.has(slug)) {
        said.add(slug);
        warn(`${slug} prints at ${dpi} dpi (300 looks sharp)`);
      }
    }
    return problems;
  }

  // A new <img> of a URL this document has decoded has its size at once, so
  // the sync assembly can check it and a PDF never prints before it. Held here
  // because an image nothing references can leave that list.
  /** @type {Map<string, HTMLImageElement>} */
  const ornamentImages = new Map();

  /** @param {OrnamentConfig} config */
  async function loadOrnaments({ items, urls }) {
    const wanted = Object.values(items).flat().flatMap((o) =>
      o.file && urls[o.file] ? [urls[o.file]] : []
    );
    await Promise.all(
      [...new Set(wanted)].map((url) => {
        if (!url || ornamentImages.has(url)) return;
        const img = new Image();
        img.src = url;
        ornamentImages.set(url, img);
        return img.decode().catch(() => {});
      }),
    );
  }

  /** @param {OrnamentItem} o @param {string | undefined} url */
  function ornamentEl(o, url) {
    const el = document.createElement("div");
    const shape = o.kind === "art" ? "spot" : o.kind;
    el.className = `page-ornament page-ornament-${shape}`;
    el.dataset.type = o.type;
    if (o.slug) el.dataset.slug = o.slug;
    if (o.kind === "rule") {
      el.classList.add(`rule-${o.style}`);
      el.style.inset = o.inset;
      el.style.setProperty("--rule-width", o.width ?? "");
      return el;
    }
    const img = document.createElement("img");
    img.alt = "";
    img.src = url ?? "";
    el.append(img);
    if (o.kind === "frame") {
      el.style.inset = o.inset;
      return el;
    }
    el.style.width = el.style.height = o.size ?? "";
    const [y = "", x] = (o.spot ?? "").split("-");
    if (x) {
      el.style.setProperty(y, o.inset);
      el.style.setProperty(x, o.inset);
    } else {
      el.style.setProperty(y, o.inset);
      el.classList.add(y === "top" || y === "bottom" ? "mid-x" : "mid-y");
    }
    img.style.objectPosition = o.hug ?? "";
    img.style.transform = `rotate(${(o.turns ?? 0) * 90}deg)`;
    return el;
  }

  // Spec §4.17: on the page box, outside the area, so it never moves the text
  // or counts as the page's content. Plates copy their section's classes.
  /** @param {Element} page @param {OrnamentConfig} config */
  function setOrnaments(page, { items, urls }) {
    for (const old of page.querySelectorAll(".page-ornament")) old.remove();
    const box = page.querySelector(".pagedjs_pagebox");
    const area = page.querySelector(".pagedjs_area");
    if (!box || !area) return;
    // A chapter may end and the next start on one page: one border, not two.
    const seen = new Set();
    for (
      const section of area.querySelectorAll(
        "section.chapter, section.part, section.matter",
      )
    ) {
      if (section.classList.contains("plate-shell")) continue;
      const type = section.classList.contains("matter")
        ? matterType(section)
        : section.classList.contains("part")
        ? "part"
        : "chapter";
      const continued = section.hasAttribute("data-split-from");
      for (const o of items[type] ?? []) {
        if (continued && o.pages !== "all") continue;
        const key = JSON.stringify(o);
        if (seen.has(key)) continue;
        seen.add(key);
        box.append(ornamentEl(o, o.file ? urls[o.file] : undefined));
      }
    }
  }

  // A page that changed side (or stopped being first, or is a blank we made)
  // still has the margin boxes Paged.js's Margins.finalizePage set for its old
  // place. Redo them as it does (paged.js:29502): a box has content when some
  // @page rule gives it a `content` other than none, whatever the variable it
  // reads holds, so an empty folio keeps its box; then each row's template
  // from which of its boxes have content. Where Paged.js writes none (no box
  // at all: its template string comes out invalid) the stylesheet's stands,
  // and a centre beside a side box is base.css's (!important).
  // ponytail: assumes margin boxes with no width or height, as css-generator
  // writes them, and gives a row with both side boxes and no centre 1fr 0 1fr
  // where Paged.js measures the two; port that if a book needs it.
  /** @param {Element[]} pages */
  function redoMargins(pages) {
    const boxes = pages.map((page) =>
      [...page.querySelectorAll(".pagedjs_margin")].map((box) => {
        const inner = box.querySelector(".pagedjs_margin-content");
        const content = inner
          ? getComputedStyle(inner, "::after").content
          : "none";
        return /** @type {const} */ ([
          box,
          content !== "none" && content !== "normal",
        ]);
      })
    );
    pages.forEach((page, i) => {
      for (const [box, has] of boxes[i] ?? []) {
        box.classList.toggle("hasContent", has);
      }
      redoTemplates(page);
    });
  }

  /** @param {Element} page */
  function redoTemplates(page) {
    for (
      const [group, prop, boxes] of /** @type {const} */ ([
        ["top", "grid-template-columns", ["left", "center", "right"]],
        ["bottom", "grid-template-columns", ["left", "center", "right"]],
        ["left", "grid-template-rows", ["top", "middle", "bottom"]],
        ["right", "grid-template-rows", ["top", "middle", "bottom"]],
      ])
    ) {
      const [a, mid, b] = boxes.map((box) =>
        !!page.querySelector(`.pagedjs_margin-${group}-${box}.hasContent`)
      );
      const template = mid
        ? (a || b ? "" : "0 1fr 0")
        : a
        ? (b ? "1fr 0 1fr" : "1fr 0 0")
        : b
        ? "0 0 1fr"
        : "";
      const style = /** @type {HTMLElement | null} */ (
        page.querySelector(`.pagedjs_margin-${group}`)
      )?.style;
      if (template) style?.setProperty(prop, template);
      else style?.removeProperty(prop);
    }
  }

  /** Blanks blankPage made: they carry the template's margin boxes, unset. */
  const madeBlanks = new WeakSet();

  /**
   * A blank like Paged.js's `addPage(true)` (paged.js:3153): the page
   * template with `pagedjs_blank_page` and no named page, its content area
   * given the column width every page's has.
   * @param {HTMLTemplateElement} pageTemplate @param {Element | undefined} like
   */
  function blankPage(pageTemplate, like) {
    const page = /** @type {HTMLElement} */ (
      document.importNode(pageTemplate.content, true).firstElementChild
    );
    page.classList.add("pagedjs_blank_page");
    const area = /** @type {HTMLElement | null} */ (
      page.querySelector(".pagedjs_page_content")
    );
    const from = /** @type {HTMLElement | null | undefined} */ (
      like?.querySelector(".pagedjs_page_content")
    );
    if (area && from) {
      area.style.columnWidth = from.style.columnWidth;
      area.style.columnGap = from.style.columnGap;
    }
    madeBlanks.add(page);
    return page;
  }

  /**
   * fillPage's writes; true when its margin boxes need redoing.
   * @param {Element} page @param {PageEntry} entry
   * @param {PageNumberingConfig} numbering @param {OrnamentConfig} [ornaments]
   * @param {Segment["opens"]} [opens] the segment's, on its first page
   */
  function writePage(page, entry, numbering, ornaments, opens) {
    // Paged.js marks a forced break on the element it falls before and on
    // its page (paged.js:30055, :30102); a segment's first section, laid out
    // alone, has nothing before it, so it is marked here as one flow would be.
    const first = page.querySelector("section:not([data-split-from])");
    if (opens && first) {
      first.setAttribute("data-break-before", opens);
      page.setAttribute("data-break-before", opens);
    }
    const i = entry.index;
    const was = page.className;
    page.classList.toggle("pagedjs_first_page", i === 0);
    page.classList.toggle("pagedjs_right_page", i % 2 === 0);
    page.classList.toggle("pagedjs_left_page", i % 2 === 1);
    page.id = `page-${i + 1}`;
    /** @type {HTMLElement} */ (page).dataset.pageNumber = String(i + 1);
    writeEntry(page, entry, numbering);
    if (ornaments) setOrnaments(page, ornaments);
    return madeBlanks.has(page) || page.className !== was;
  }

  /**
   * Spec: windowed view, filling a slot. `page` must be in a styled document:
   * margin boxes are measured.
   * @param {Element} page @param {PageEntry} entry
   * @param {PageNumberingConfig} numbering @param {OrnamentConfig} [ornaments]
   * @param {Segment["opens"]} [opens] the segment's, when `page` is its first
   * @param {boolean} [restyled] its margin boxes were set under other page CSS
   */
  function fillPage(page, entry, numbering, ornaments, opens, restyled) {
    if (writePage(page, entry, numbering, ornaments, opens) || restyled) {
      redoMargins([page]);
    }
  }

  /**
   * Spec: segmented layout, Assembly.
   * @param {Laid[]} laid
   * @param {PageNumberingConfig} numbering
   * @param {Element} pagesArea in the document: margins are read off styles
   * @param {HTMLTemplateElement} pageTemplate
   * @param {OrnamentConfig} [ornaments]
   * @returns {RenderResult}
   */
  function assemble(laid, numbering, pagesArea, pageTemplate, ornaments) {
    const plan = planAssembly(
      laid.map((l) => ({
        opens: l.segment.opens,
        facts: l.facts,
        problems: l.problems,
        ids: l.segment.ids,
        reads: l.segment.reads,
      })),
      numbering,
    );
    const like = laid.find((l) => l.pages.length)?.pages[0];
    const pages = plan.slots.map((s) =>
      s
        ? /** @type {Element} */ (laid[s.part]?.pages[s.page])
        : blankPage(pageTemplate, like)
    );
    pagesArea.replaceChildren(...pages);
    // Writes first, then reads: a read after a write lays out every page
    // again, so interleaved per page assembly is O(pages²).
    const redo = pages.filter((page, i) => {
      const s = plan.slots[i];
      return writePage(
        page,
        /** @type {PageEntry} */ (plan.map[i]),
        numbering,
        ornaments,
        s && s.part > 0 && s.page === 0
          ? laid[s.part]?.segment.opens
          : undefined,
      );
    });
    redoMargins(redo);
    const problems = [...plan.problems, ...pageProblems(pages, 1)];
    return { map: plan.map, seed: plan.seed, problems };
  }

  /** @type {any} */ (globalThis).BookPageMap.assemble = assemble;
  /** @type {any} */ (globalThis).BookPageMap.fillPage = fillPage;
  /** @type {any} */ (globalThis).BookPageMap.blankPage = blankPage;

  /** @type {any} */ (globalThis).BookPageMap.setOrnaments = setOrnaments;
  /** @type {any} */ (globalThis).BookPageMap.loadOrnaments = loadOrnaments;

  /** @param {Element} live @param {Element} laid */
  function replaceArea(live, laid) {
    const was = live.querySelector(".pagedjs_area");
    const area = laid.querySelector(".pagedjs_area");
    if (!was || !area) throw new Error("a page without its area");
    const first = "section:not([data-split-from])";
    const mark = was.querySelector(first)?.getAttribute("data-break-before");
    if (mark) {
      area.querySelector(first)?.setAttribute("data-break-before", mark);
    }
    was.replaceWith(area);
  }

  /**
   * `html` cut from the top-level block at `line` on, its ancestors continued
   * as Paged.js's rebuildAncestors continues them; null when no block starts
   * there or it is the segment's first. `head`: that block's continuation as
   * a laid page holds it (its outerHTML), put in the block's place, so the
   * tail opens mid-block where the page did.
   * @param {string} html @param {number} line @param {string} [head]
   * @returns {string | null}
   */
  function tailOf(html, line, head) {
    const t = document.createElement("template");
    t.innerHTML = html;
    const article = t.content.firstElementChild;
    const top = "section > [data-line]:not(section)";
    const block = article?.querySelector(
      `section > [data-line="${line}"]:not(section)`,
    );
    if (
      !article || !block || (!head && block === article.querySelector(top))
    ) {
      return null;
    }
    let cut = block;
    if (head) {
      const h = document.createElement("template");
      h.innerHTML = head;
      // data-ref names an element to one run (addRefs); the rest Paged.js
      // wrote (data-split-from, data-id) it reads back as its own.
      for (const el of h.content.querySelectorAll("[data-ref]")) {
        el.removeAttribute("data-ref");
      }
      const c = h.content.firstElementChild;
      if (!c) return null;
      block.replaceWith(cut = c);
    } else {
      // A section's first block cut is the section itself, whole: Paged.js
      // only continues an element it has split.
      for (
        let up = cut.parentElement;
        up && up !== article &&
        up.querySelector(":scope > [data-line]") === cut;
        up = cut.parentElement
      ) cut = up;
    }
    for (
      let x = /** @type {Element | null} */ (cut);
      x && x !== article;
      x = x.parentElement
    ) {
      while (x.previousSibling) x.previousSibling.remove();
      if (x === cut || x.hasAttribute("data-split-from")) continue;
      x.setAttribute("data-split-from", x.getAttribute("data-ref") ?? x.id);
      if (x.id) {
        x.setAttribute("data-id", x.id);
        x.removeAttribute("id");
      }
      x.removeAttribute("data-break-before");
      x.removeAttribute("data-previous-break-after");
    }
    return t.innerHTML;
  }

  // The last section in document order is the innermost: a part's chapters
  // follow its opener.
  /** @param {Element} page @returns {PageEnd | null} */
  function pageEnd(page) {
    const sections = page.querySelectorAll(
      ".pagedjs_page_content > div > .bml section",
    );
    const block = [...sections.item(sections.length - 1)?.children ?? []]
      .findLast((el) => el.hasAttribute("data-line"));
    return block
      ? {
        line: Number(block.getAttribute("data-line")),
        text: block.textContent ?? "",
      }
      : null;
  }

  /** @type {CanvasRenderingContext2D | null} */
  let measurer = null;

  // Where a margin box's text really is: it is generated content, so it has no
  // box of its own, only a width in its font and its box's alignment.
  /** @param {Element} content @returns {DOMRect | null} */
  function marginText(content) {
    const after = getComputedStyle(content, "::after");
    // A range head computes to several strings ("Chapter " "II–III").
    const text = [...after.content.matchAll(/"((?:[^"\\]|\\.)*)"/g)]
      .map((m) => m[1]).join("");
    if (after.content === "none" || !text) return null;
    measurer ??= document.createElement("canvas").getContext("2d");
    if (!measurer) return null;
    const ctx = measurer;
    ctx.font = after.font;
    const box = content.getBoundingClientRect();
    const scale = box.width /
      (/** @type {HTMLElement} */ (content).offsetWidth || box.width);
    const w = ctx.measureText(text).width * scale;
    const align = after.textAlign;
    const x = align === "center"
      ? box.left + (box.width - w) / 2
      : align === "right" || align === "end"
      ? box.right - w
      : box.left;
    return new DOMRect(x, box.top, w, box.height);
  }

  /** @param {Element} holder @returns {DOMRect} */
  function drawnRect(holder) {
    const square = holder.getBoundingClientRect();
    const img = /** @type {HTMLImageElement | null} */ (
      holder.querySelector("img")
    );
    if (!img?.naturalWidth) return square;
    const turns = (parseFloat(img.style.transform.slice(7)) || 0) / 90;
    const box = drawnBox(
      img.naturalWidth,
      img.naturalHeight,
      square.width,
      img.style.objectPosition,
      turns,
    );
    return new DOMRect(
      square.left + box.left,
      square.top + box.top,
      box.right - box.left,
      box.bottom - box.top,
    );
  }

  // A warning, like a wrapped head: art and a page number are both choices, and
  // which should give way is the binder's call.
  /** @param {Element} page @param {number} n @returns {PageProblem[]} */
  function ornamentCollisions(page, n) {
    const ornaments = page.querySelectorAll(
      ".page-ornament-spot, .page-ornament-rule",
    );
    if (!ornaments.length) return [];
    const texts = [...page.querySelectorAll(
      ".pagedjs_margin.hasContent .pagedjs_margin-content",
    )].flatMap((c) => marginText(c) ?? []);
    /** @param {DOMRect} a @param {DOMRect} b */
    const meet = (a, b) =>
      a.left < b.right && b.left < a.right && a.top < b.bottom &&
      b.top < a.bottom;
    /** @param {DOMRect} a @param {DOMRect} b */
    const within = (a, b) =>
      a.left >= b.left && a.right <= b.right && a.top >= b.top &&
      a.bottom <= b.bottom;
    for (const o of ornaments) {
      const isRule = o.classList.contains("page-ornament-rule");
      const r = isRule ? o.getBoundingClientRect() : drawnRect(o);
      // A border is only in the way where its line runs through the text.
      const hit = texts.some((t) => meet(r, t) && !(isRule && within(t, r)));
      if (hit) {
        return [{
          page: n,
          warn: true,
          message: "an ornament runs into the head or page number",
        }];
      }
    }
    return [];
  }

  /**
   * Page `i` is page `first + i`.
   * @param {Element[]} pages @param {number} first @returns {PageProblem[]}
   */
  function pageProblems(pages, first) {
    const wrapped = wrappedMargins(pages, first);
    return pages.flatMap((page, i) => [
      ...wrapped[i] ?? [],
      ...ornamentCollisions(page, first + i),
      ...imageProblems(page, first + i),
    ]);
  }

  Object.assign(/** @type {any} */ (globalThis).BookPageMap, {
    replaceArea,
    tailOf,
    pageEnd,
    pageProblems,
    pageFacts,
  });

  /** @type {any} */
  const Paged = /** @type {any} */ (globalThis).Paged;
  if (!Paged) return; // Deno, and a document that only assembles pages

  /**
   * Paged.js 0.4.3 finds an overflowing text in the source as the first text
   * node, and first place in it, that includes it, so repeated words move the
   * break back and lose or repeat text, with or without an {em}. Rendered
   * text is always the end of its source node, so that node is taken by
   * position instead.
   * @param {any} token @param {Range} overflow
   * @param {DocumentFragment} source @param {Node | undefined} broke
   */
  function retarget(token, overflow, source, broke) {
    let text = overflow.startContainer;
    let offset = overflow.startOffset;
    const atElement = text.nodeType === 1;
    if (atElement) {
      text = text.childNodes[offset];
      offset = 0;
    }
    if (text?.nodeType !== 3) return;
    /** @param {Element} el */
    const original = (el) =>
      source.querySelector(`[data-ref="${el.getAttribute("data-ref")}"]`);
    const parent = original(/** @type {Element} */ (text.parentNode));
    let prev = /** @type {any} */ (text).previousElementSibling;
    while (prev && !prev.dataset.ref) prev = prev.previousElementSibling;
    // with no element before it, it opens the page where the last one broke
    const node = prev
      ? original(prev)?.nextSibling
      : broke?.parentNode === parent
      ? broke
      : parent?.firstChild;
    const whole = node?.textContent;
    if (node?.nodeType !== 3 || !whole?.endsWith(text.textContent ?? "")) {
      return;
    }
    offset += whole.length - (text.textContent ?? "").length;
    const opens = atElement && offset === 0 && node === parent?.firstChild;
    token.node = opens ? parent : node;
    token.offset = offset;
  }

  Paged.registerHandlers(
    class Folios extends Paged.Handler {
      /** @param {any[]} args */
      constructor(...args) {
        super(...args);
        const settings = this.chunker?.settings?.pageMap ?? {};
        /** @type {Seed} */
        this.seed = settings.seed ?? {};
        /** @type {PageNumberingConfig} */
        this.numbering = settings.numbering ??
          { front: ARABIC, body: ARABIC, back: ARABIC };
        // A segment laid out alone: the after-layout checks wait for
        // assembly, where its pages have their book sides and neighbours.
        /** @type {boolean} */
        this.segment = settings.segment ?? false;
        /** @type {OrnamentConfig | undefined} */
        this.ornaments = settings.ornaments;
        /** @type {string[]} */
        this.expected = [];
        /** @type {PageProblem[]} */
        this.problems = [];
        this.chunker?.on("renderedPage", this.enterAppended.bind(this));
      }

      // Numbers are written before layout, from the seed, so nothing in the
      // flow changes once it's paginated. Runs after Paged.js's own Footnotes
      // handler has marked the notes.
      /** @param {DocumentFragment} parsed */
      afterParsed(parsed) {
        for (const n of parsed.querySelectorAll("[data-note=footnote][id]")) {
          /** @type {HTMLElement} */ (n).dataset.noteId = n.id;
        }
        /** @type {Set<string>} */
        const targets = new Set();
        for (const a of parsed.querySelectorAll(".toc a.page, a.ref")) {
          const id = (a.getAttribute("href") ?? "").replace(/^#/, "");
          a.textContent = this.seed[id] ?? "000";
          targets.add(id);
        }
        const last = [...parsed.querySelectorAll("[id]")].at(-1)?.id;
        if (last) {
          targets.delete(last);
          targets.add(last);
        }
        this.expected = [...targets];
        /** @type {DocumentFragment} */
        this.source = parsed;
      }

      // §4.16. Paged.js ends a flow only on a page with no overflow (a null
      // token starts it over), so a section last in its flow cuts its own.
      /**
       * @param {any} token @param {Range | undefined} overflow
       * @param {Element} rendered @returns {any}
       */
      onBreakToken(token, overflow, rendered) {
        if (token && overflow && this.source) {
          retarget(token, overflow, this.source, this.broke);
        }
        /** @type {Node | undefined} */
        this.broke = token?.node;
        const node = token?.node;
        const el = node?.nodeType === 1 ? node : node?.parentElement;
        const section = el?.closest("[data-one-page]");
        if (!section || section === node) return; // the break before it
        const next = nodeAfter(section);
        if (!next) return;
        if (overflow) this.cut(rendered, section);
        return new token.constructor(next, 0);
      }

      /**
       * @param {Range | null} overflow @param {Element} rendered
       * @param {unknown} _bounds @param {any} layout
       */
      onOverflow(overflow, rendered, _bounds, layout) {
        const at = overflow?.startContainer;
        const el = at?.nodeType === 1
          ? /** @type {Element} */ (at)
          : at?.parentElement;
        const ref = el?.closest("[data-one-page]")?.getAttribute("data-ref");
        const section = ref &&
          this.source?.querySelector(`[data-ref="${ref}"]`);
        if (!overflow || !section || nodeAfter(section)) return;
        const token = layout.createBreakToken(overflow, rendered, this.source);
        if (!token?.node) return;
        retarget(token, overflow, this.source, this.broke);
        const letter = token.offset
          ? token.node.textContent?.charAt(token.offset)
          : undefined;
        dropFrom(token.node, token.offset);
        layout.removeOverflow(overflow, letter);
        this.cut(rendered, section);
        return null;
      }

      /** @param {Element} rendered @param {Element} section */
      cut(rendered, section) {
        const page = rendered.closest(".pagedjs_page");
        if (!page) return;
        this.problems.push({
          page: this.pageNumber(page),
          warn: true,
          message: `${matterName(section)} runs past one page; the rest is cut`,
        });
      }

      /** @param {Element} page */
      pageNumber(page) {
        return [...this.chunker.pagesArea.querySelectorAll(".pagedjs_page")]
          .indexOf(page) + 1;
      }

      // Each page's entry is computed once, from the previous page element's
      // stored entry (the object itself: carried titles key on it), and never
      // rewritten. That holds because a laid-out page never changes in 0.4.3:
      // its after-layout reflow (Page.checkOverflowAfterResize, the only path
      // to onOverflow and removePages) passes the start token as
      // findBreakToken's `bounds`, so never finds overflow. A Paged.js that
      // fixes this needs afterRendered to re-read each page's facts and
      // rebuild the map if they changed.
      /** @param {Element} page */
      layOut(page) {
        let prev = page.previousElementSibling;
        while (prev && !prev.classList.contains("pagedjs_page")) {
          prev = prev.previousElementSibling;
        }
        writeEntry(
          page,
          pageEntry(
            /** @type {any} */ (prev)?.[PAGE_ENTRY] ?? null,
            pageFacts(page),
            this.numbering,
          ),
          this.numbering,
        );
      }

      // Paged.js sizes the margin boxes in Margins.finalizePage, right after
      // afterPageLayout and before our finalizePage, measuring their text when
      // a row has a centre box and a side box: --folio and the titles must be
      // on the page by then. Flow pages and padding blanks get them here.
      /** @param {Element} pageElement */
      afterPageLayout(pageElement) {
        this.layOut(pageElement);
      }

      // Runs after Margins.finalizePage for the same page: a page without its
      // entry here had its margins sized from empty variables (a Paged.js that
      // reorders these hooks). Entered anyway so the map stays whole.
      /** @param {Element} pageElement */
      finalizePage(pageElement) {
        if (/** @type {any} */ (pageElement)[PAGE_ENTRY]) return;
        this.problems.push({
          page: this.pageNumber(pageElement),
          message: "margins were sized before the page map reached this page",
        });
        this.layOut(pageElement);
      }

      // Plate pages: plates.js appends them in its own finalizePage, which
      // Paged.js runs alongside ours (the second plate on a page lands after
      // an await), so they're entered once every finalizePage has settled.
      // They're display pages: no margin content to size.
      /** @param {{ element: Element }} page */
      enterAppended({ element }) {
        for (
          let el = element.nextElementSibling;
          el;
          el = el.nextElementSibling
        ) {
          if (
            el.classList.contains("pagedjs_page") &&
            !(/** @type {any} */ (el)[PAGE_ENTRY])
          ) this.layOut(el);
        }
      }

      afterRendered() {
        const pages = this.chunker.pagesArea.querySelectorAll(".pagedjs_page");
        /** @type {PageEntry[]} */
        const map = [];
        [...pages].forEach((page, i) => {
          const entry = /** @type {any} */ (page)[PAGE_ENTRY];
          if (entry) map.push(entry);
          else {
            this.problems.push({ page: i + 1, message: "no page-map entry" });
          }
          if (this.ornaments && !this.segment) {
            setOrnaments(page, this.ornaments);
          }
        });
        if (!this.segment) this.problems.push(...pageProblems([...pages], 1));
        /** @type {RenderResult & { facts: PageFacts[] }} */
        this.chunker.pageMapResult = {
          map,
          seed: anchorFolios(map),
          problems: this.segment
            ? this.problems
            : [...this.problems, ...checkPageMap(map, this.expected)],
          facts: [...pages].map(pageFacts),
        };
      }
    },
  );
})();
