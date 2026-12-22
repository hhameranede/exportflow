import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BRAND_CAT_MARK_PATHS } from "../src/site/icons.js";
import { BRAND_MARK_SVG } from "../src/site/diagrams.js";
import { SEOManager } from "../src/site/seo-manager.js";

test("ExportFlow uses the exact legacy cat-and-mouse mark", () => {
  assert.match(BRAND_CAT_MARK_PATHS, /M44\.5 56\.5H20\.5/);
  assert.match(BRAND_CAT_MARK_PATHS, /M53\.8 29\.8/);
  assert.doesNotMatch(BRAND_CAT_MARK_PATHS, /M32 3\.5 57 18/);
});

test("favicon and static brand asset use the legacy charcoal mark", async () => {
  assert.match(BRAND_MARK_SVG, /#101820/);
  assert.match(BRAND_MARK_SVG, /M44\.5 56\.5H20\.5/);
  assert.match(BRAND_MARK_SVG, /#F4F6F8/);
  const asset = await readFile(new URL("../assets/exportflow-mark.svg", import.meta.url), "utf8");
  assert.match(asset, /M44\.5 56\.5H20\.5/);
  assert.match(asset, /#101820/);
});

test("dynamic and static social previews share the restored brand identity", () => {
  const svg = SEOManager.renderOgImageSvg(new URLSearchParams());
  assert.match(svg, /#101820/);
  assert.match(svg, /M44\.5 56\.5H20\.5/);
  assert.doesNotMatch(svg, /M107 137/);
});

test("the document loads font families used by the new design tokens", async () => {
  const layout = await readFile(new URL("../src/site/layout.js", import.meta.url), "utf8");
  assert.match(layout, /family=Sora/);
  assert.match(layout, /family=Manrope/);
  assert.match(layout, /family=JetBrains\+Mono/);
  assert.match(layout, /family=IBM\+Plex\+Sans\+Arabic/);
  assert.match(layout, /assets\/mark\.svg\?v=3/);
  assert.match(layout, /marketing\.css\?v=17/);
});

test("homepage execution stages remain present and editorial capabilities are enabled", async () => {
  const marketing = await readFile(new URL("../src/site/marketing.js", import.meta.url), "utf8");
  assert.match(marketing, /ef-bento-grid ef-execution-capability-list/);
  assert.match(marketing, /t\.steps\.map/);
  assert.match(marketing, /hybrid-process-title/);
});
