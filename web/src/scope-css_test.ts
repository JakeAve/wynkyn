import { assertEquals } from "@std/assert";
import { scopeSelector } from "./scope-css.ts";

Deno.test("scopeSelector keeps each rule on its generation's pages", () => {
  const p = '[data-gen="g1"]';
  const r = '[data-gen-root="g1"]';
  assertEquals(
    scopeSelector(
      '.bml p, :where(.bml .toc, .x) a, [data-x="a,b"]::after',
      "g1",
    ),
    `${p} .bml p, ${p} :where(.bml .toc, .x) a, ${p} [data-x="a,b"]::after`,
  );
  // The page's variables reach the box and each page.
  assertEquals(scopeSelector(":root", "g1"), `${r}, ${p}`);
  assertEquals(scopeSelector("html body .x", "g1"), `${p} body .x`);
  assertEquals(
    scopeSelector(".rooted, bodyish", "g1"),
    `${p} .rooted, ${p} bodyish`,
  );
  assertEquals(scopeSelector(".pagedjs_pages", "g1"), `${r} .pagedjs_pages`);
  // A rule on the page itself is anchored on it, before a pseudo-element.
  assertEquals(
    scopeSelector(".pagedjs_page.pagedjs_left_page > .m:has(> .a)", "g1"),
    `.pagedjs_page.pagedjs_left_page${p} > .m:has(> .a)`,
  );
  assertEquals(
    scopeSelector(".pagedjs_page::after", "g1"),
    `.pagedjs_page${p}::after`,
  );
  assertEquals(
    scopeSelector(".pagedjs_page_content p", "g1"),
    `${p} .pagedjs_page_content p`,
  );
  // A paint sheet's margin-box rule lands on the page, any generation's.
  assertEquals(
    scopeSelector(
      ".pagedjs_page.pagedjs_named_page.pagedjs_body_page.pagedjs_right_page .pagedjs_margin-top-center",
    ),
    ".pagedjs_page.pagedjs_named_page.pagedjs_body_page.pagedjs_right_page[data-gen] .pagedjs_margin-top-center",
  );
  assertEquals(scopeSelector(":root"), "[data-gen-root], [data-gen]");
});
