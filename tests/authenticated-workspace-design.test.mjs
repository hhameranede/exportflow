import test from "node:test";
import assert from "node:assert/strict";
import { MARKETING_CSS } from "../src/site/marketing-styles.js";

test("authenticated workspace receives a scoped execution-console visual system", () => {
  assert.match(MARKETING_CSS, /\.ef-auth-section-wide:has\(\[data-workspace-shell\]\)/);
  assert.match(MARKETING_CSS, /\.ef-workspace-stats/);
  assert.match(MARKETING_CSS, /\.ef-code-card/);
});

test("workspace visual system preserves responsive, focus and reduced-motion behavior", () => {
  assert.match(MARKETING_CSS, /@media \(max-width: 760px\)/);
  assert.match(MARKETING_CSS, /@media \(max-width: 390px\)/);
  assert.match(MARKETING_CSS, /:focus-visible/);
  assert.match(MARKETING_CSS, /prefers-reduced-motion/);
});
