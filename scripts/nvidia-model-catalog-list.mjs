const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) {
  console.log(JSON.stringify({ status: "skipped", reason: "NVIDIA_API_KEY is not configured." }, null, 2));
  process.exit(0);
}
const response = await fetch("https://integrate.api.nvidia.com/v1/models", {
  headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
  signal: AbortSignal.timeout(20_000),
});
const payload = await response.json().catch(() => ({}));
if (!response.ok) {
  const detail = payload?.detail || payload?.message || payload?.error?.message || "request failed";
  throw new Error(`NVIDIA /v1/models HTTP ${response.status}: ${String(detail).slice(0, 240)}`);
}
const models = (payload.data || []).map((item) => ({
  id: item.id,
  object: item.object || null,
  owned_by: item.owned_by || null,
})).filter((item) => typeof item.id === "string");
console.log(JSON.stringify({
  status: "catalog-read-success",
  testedAt: new Date().toISOString(),
  modelCount: models.length,
  models,
}, null, 2));
