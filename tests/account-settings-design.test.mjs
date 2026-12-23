import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { FRONTEND_SURFACES_CSS } from "../src/site/frontend-surfaces.css.js";
import { MARKETING_CSS } from "../src/site/marketing-styles.js";

const styles = FRONTEND_SURFACES_CSS;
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

  assert.ok(pages.includes('id="account-delete"'), "missing account deletion danger-zone section");

  for (const hook of [
    "data-account-section-link",
    "data-account-profile-form",
    "data-auth-session-list",
    "data-auth-account-list",
    "data-account-two-factor",
    "data-freemius-account-summary",
    "data-auth-revoke-all",
    "data-account-delete",
    "data-account-delete-confirm",
    "data-account-delete-cancel",
  ]) assert.ok(pages.includes(hook), `missing existing account behavior hook: ${hook}`);
});

test("authenticated and checkout surface styles are composed into the public stylesheet", () => {
  assert.ok(MARKETING_CSS.includes(FRONTEND_SURFACES_CSS), "surface styles must be included in the delivered site CSS");
  assert.ok(MARKETING_CSS.includes(".ef-account-danger"), "account deletion must use the dedicated danger-zone treatment");
  assert.ok(MARKETING_CSS.includes(".ef-account-delete-dialog"), "account deletion must use the inline confirmation panel");
});

test("account settings layout includes narrow-screen, RTL-safe logical spacing and reduced-motion treatment", () => {
  assert.match(styles, /@media\s*\(max-width:\s*760px\)/);
  assert.match(styles, /@media\s*\(max-width:\s*420px\)/);
  assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(styles, /margin-inline/);
  assert.match(styles, /padding-inline/);
  assert.match(styles, /:focus-visible/);
});
