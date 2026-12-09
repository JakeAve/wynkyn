// web/src/scope-css.ts — keep each style generation's CSS on its own pages.
// Every generation's sheets land in the app's document, so while pages laid
// under the old CSS sit beside pages laid under the new, each would take the
// other's look. preview.ts marks each page `data-gen` and the box around the
// pages `data-gen-root`, and scopes a generation's sheets here.

// The scope never goes on an ancestor of a page, so the new generation's
// `[data-gen] p` can't reach an old page: a rule on the page itself is
// anchored on it, one about the box (`:root`, `.pagedjs_pages`) on the box's
// root, and every other rule is a descendant of a page. Each adds one
// attribute, so specificity is as it was. With no `gen`, every generation's.
export function scopeSelector(list: string, gen?: string): string {
  const page = gen === undefined ? "[data-gen]" : `[data-gen="${gen}"]`;
  const root = gen === undefined
    ? "[data-gen-root]"
    : `[data-gen-root="${gen}"]`;
  return splitTop(list, ",").map((s) => {
    s = s.trim();
    const top = /^(:root|html|body)(?![\w-])/.exec(s);
    // The page's own size variables, on the box and on each page.
    if (top && s === top[0]) return `${root}, ${page}`;
    if (top) return page + s.slice(top[0].length);
    if (/^\.pagedjs_pages(?![\w-])/.test(s)) return `${root} ${s}`;
    if (/^\.pagedjs_page(?![\w-])/.test(s)) {
      // Before a pseudo-element, which must end its compound.
      const end = firstCompoundEnd(s);
      const pseudo = s.slice(0, end).search(/::/);
      const at = pseudo < 0 ? end : pseudo;
      return s.slice(0, at) + page + s.slice(at);
    }
    return `${page} ${s}`;
  }).join(", ");
}

// `list` split at `sep` outside brackets and parentheses.
function splitTop(list: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === sep && depth === 0) {
      parts.push(list.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(list.slice(start));
  return parts;
}

function firstCompoundEnd(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch)) return i;
  }
  return s.length;
}

// Every style rule in `sheet`, inside @media and @supports too, in place.
// @page, @font-face and @keyframes aren't about elements, so they stay.
export function scopeSheet(sheet: CSSStyleSheet, gen?: string): void {
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        rule.selectorText = scopeSelector(rule.selectorText, gen);
      } else if (
        rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule
      ) walk(rule.cssRules);
    }
  };
  walk(sheet.cssRules);
}
