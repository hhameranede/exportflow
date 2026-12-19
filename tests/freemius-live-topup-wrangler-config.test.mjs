import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");

test("Live top-up runtime variables use the names consumed by the Platform code", () => {
  const expected = {
    FREEMIUS_TOPUPS_ENABLED: "false",
    FREEMIUS_TOPUP_PLAN_ID: "86546",
    FREEMIUS_TOPUP_PRICING_1500_ID: "135913",
    FREEMIUS_TOPUP_PRICING_2000_ID: "135910",
    FREEMIUS_TOPUP_PRICING_3000_ID: "135911",
    FREEMIUS_TOPUP_PRICING_4000_ID: "135912",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUPS_ENABLED: "false",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PLAN_ID: "86546",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_1500_ID: "135913",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_2000_ID: "135910",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_3000_ID: "135911",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_4000_ID: "135912",
  };

  for (const [name, value] of Object.entries(expected)) {
    assert.match(
      config,
      new RegExp("^" + name + "\\s*=\\s*\"" + value + "\"$", "m"),
      name + " must be present with the reviewed value.",
    );
  }

  assert.doesNotMatch(config, /^\\s*FREMIUS_/m, "No misspelled FREMIUS variables may remain.");
  assert.match(config, /^keep_vars\\s*=\\s*true$/m, "Existing Production runtime variables must be preserved on deploy.");
});
