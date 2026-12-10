// metadata/template_test.ts
import { assertEquals } from "@std/assert";
import {
  addText,
  insertToken,
  movePart,
  parseTemplate,
  removePart,
  renderTemplate,
  serializeTemplate,
  setText,
  type TemplatePart,
} from "./template.ts";

const t = (text: string): TemplatePart => ({ kind: "text", text });
const k = (id: string): TemplatePart => ({ kind: "token", id });

Deno.test("canonical strings round-trip", () => {
  const cases: [string, TemplatePart[]][] = [
    ["", []],
    ["{title}", [k("title")]],
    ["{a}{b-2}", [k("a"), k("b-2")]],
    [
      "  {chapter} · {title}  ",
      [t("  "), k("chapter"), t(" · "), k("title"), t("  ")],
    ],
    ["\\{x\\} \\\\ y", [t("{x} \\ y")]],
  ];
  for (const [s, parts] of cases) {
    assertEquals(parseTemplate(s), parts);
    assertEquals(serializeTemplate(parts), s);
  }
});

Deno.test("malformed braces parse as text", () => {
  const parts = parseTemplate("{Two words} { {a");
  assertEquals(parts, [t("{Two words} { {a")]);
  assertEquals(parseTemplate(serializeTemplate(parts)), parts);
});

Deno.test("parse is lenient and merges text", () => {
  assertEquals(parseTemplate("a\\b\\"), [t("a\\b\\")]);
  assertEquals(
    parseTemplate(serializeTemplate([t("a"), t("b"), t(""), k("x")])),
    [t("ab"), k("x")],
  );
});

Deno.test("render", () => {
  const p = [t("p. "), k("page"), t(" of "), k("pages"), k("none")];
  assertEquals(renderTemplate(p, { page: "3" }), "p. 3 of ");
  assertEquals(renderTemplate(p, { page: "3", pages: "9" }), "p. 3 of 9");
});

Deno.test("insertToken spacing", () => {
  assertEquals(insertToken([], "a"), [k("a")]);
  assertEquals(insertToken([k("a")], "b"), [k("a"), t(" "), k("b")]);
  assertEquals(insertToken([t("x")], "b"), [t("x"), t(" "), k("b")]);
  assertEquals(insertToken([t("x ")], "b"), [t("x "), k("b")]);
});

Deno.test("edits are pure and bounded", () => {
  const p = [k("a"), t("x"), k("b")];
  const copy = structuredClone(p);
  assertEquals(addText(p).at(-1), t(""));
  assertEquals(movePart(p, 0, 1), [t("x"), k("a"), k("b")]);
  assertEquals(movePart(p, 0, -1), p);
  assertEquals(movePart(p, 2, 1), p);
  assertEquals(removePart(p, 1), [k("a"), k("b")]);
  assertEquals(removePart(p, 9), p);
  assertEquals(setText(p, 1, "y")[1], t("y"));
  assertEquals(setText(p, 9, "y"), p);
  assertEquals(p, copy);
});
