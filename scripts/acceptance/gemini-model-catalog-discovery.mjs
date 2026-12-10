import assert from "node:assert/strict";

const apiKey = typeof process.env.GEMINI_ACCEPTANCE_API_KEY === "string"
  ? process.env.GEMINI_ACCEPTANCE_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_ACCEPTANCE_API_KEY is required.");

const models = [];
const seenTokens = new Set();
let pageToken = "";
let pageCount = 0;

do {
  pageCount += 1;
  assert.ok(pageCount <= 100, "Gemini model catalog exceeded the 100-page safety limit.");

  const params = new URLSearchParams({ pageSize: "1000" });
  if (pageToken) params.set("pageToken", pageToken);

  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models?" + params.toString(),
    {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(20_000),
    },
  );

  assert.equal(
    response.ok,
    true,
    "Gemini model catalog request failed with HTTP " + response.status + ".",
  );

  const payload = await response.json();
  assert.ok(payload && Array.isArray(payload.models), "Gemini model catalog response has no models array.");

  for (const model of payload.models) {
    assert.equal(typeof model?.name, "string", "Every returned model must have a name.");
    models.push({
      name: model.name,
      displayName: typeof model.displayName === "string" ? model.displayName : null,
      version: typeof model.version === "string" ? model.version : null,
      supportedGenerationMethods: Array.isArray(model.supportedGenerationMethods)
        ? model.supportedGenerationMethods.filter((method) => typeof method === "string")
        : [],
    });
  }

  const next = typeof payload.nextPageToken === "string" ? payload.nextPageToken : "";
  if (next) {
    assert.equal(seenTokens.has(next), false, "Gemini model catalog repeated a pagination token.");
    seenTokens.add(next);
  }
  pageToken = next;
} while (pageToken);

models.sort((a, b) => a.name.localeCompare(b.name));
const uniqueNames = new Set(models.map((model) => model.name));
assert.equal(uniqueNames.size, models.length, "Gemini model catalog returned duplicate model names.");
assert.ok(models.length > 0, "Gemini model catalog returned no models.");

console.log("Gemini API model catalog discovery completed.");
console.log("Pages fetched: " + pageCount);
console.log("Total available models: " + models.length);
for (const model of models) {
  console.log(
    model.name +
    " | " + (model.displayName ?? "—") +
    " | methods: " + (model.supportedGenerationMethods.join(", ") || "not reported"),
  );
}
