import { assertAlmostEquals, assertEquals } from "@std/assert";
import { fitPageZoom, stepZoom } from "./preview-zoom.ts";

Deno.test("stepZoom walks the steps, from between them to the next one", () => {
  assertEquals(stepZoom(1, 1), 1.1);
  assertEquals(stepZoom(1, -1), 0.9);
  assertEquals(stepZoom(2, 1), 2.1);
  assertEquals(stepZoom(1.25, 1), 1.3);
  assertEquals(stepZoom(1.25, -1), 1.2);
  assertEquals(stepZoom(4, 1), 4);
  assertEquals(stepZoom(0.2, -1), 0.2);
  assertEquals(stepZoom(0.25, -1), 0.2);
});

Deno.test("fitPageZoom fits one page by its tighter side", () => {
  assertAlmostEquals(fitPageZoom(600, 900, 400, 600), 1.5);
  // A wide, short pane: the height decides; a tall, narrow one: the width.
  assertAlmostEquals(fitPageZoom(2000, 300, 400, 600), 0.5);
  assertAlmostEquals(fitPageZoom(200, 2000, 400, 600), 0.5);
});
