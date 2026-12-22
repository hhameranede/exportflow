import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const styles = await readFile(new URL("../src/site/marketing-styles.js", import.meta.url), "utf8");
const pages = await readFile(new URL("../src/site/auth-pages.js", import.meta.url), "utf8");

test("account settings redesign styles the existing account workspace without changing its hooks", () => {
  for (const selector of [
    "[data-account-workspace]",
    ".ef-account-settings-nav",
    ".ef-account-hero-row",
    ".ef-account-grid",
    ".ef-account-card",
    "#account-profile",
    "#account-connected",
    "#account-security",
    "#account-billing",
    "#account-sessions",
  ]) assert.ok(styles.includes(selector), `missing account style selector: ${selector}`);

  for (const hook of [
    "data-account-section-link",
    "data-account-profile-form",
    "data-auth-session-list",
    "data-auth-account-list",
    "data-account-two-factor",
    "data-freemius-account-summary",
    "data-auth-revoke-all",
  ]) assert.ok(pages.includes(hook), `missing existing account behavior hook: ${hook}`);
});

test("account settings layout includes narrow-screen, RTL-safe logical spacing and reduced-motion treatment", () => {
  assert.match(styles, /@media\s*\(max-width:\s*760px\)/);
  assert.match(styles, /@media\s*\(max-width:\s*420px\)/);
  assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(styles, /margin-inline/);
  assert.match(styles, /padding-inline/);
  assert.match(styles, /:focus-visible/);
});
