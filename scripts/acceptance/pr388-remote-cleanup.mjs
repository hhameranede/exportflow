const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
const databaseId = process.env.PR388_D1_ID || "d40be4c5-5115-45c1-a1e4-b4080566ccaa";
const databaseName = "exportflow-pr388-remote-acceptance-20261217-r3";
const platformWorker = "exportflow-pr388-remote-platform-20261217";
const mcpWorker = "exportflow-pr388-remote-mcp-20261217";
if (!accountId || !token) throw new Error("Cloudflare cleanup credentials are not configured.");

async function request(path, method = "GET") {
  const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
    method,
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
  });
  let body = {};
  try { body = await response.json(); } catch {}
  if (response.status === 404) return { notFound: true };
  if (!response.ok || body?.success === false) {
    throw new Error("Cloudflare cleanup API failed: " + method + " " + path + " HTTP " + response.status);
  }
  return { result: body.result };
}

async function getDatabase() {
  return request("/accounts/" + accountId + "/d1/database/" + databaseId);
}

async function getSettings(name) {
  return request("/accounts/" + accountId + "/workers/scripts/" + name + "/settings");
}

async function assertD1Identity() {
  const db = await getDatabase();
  if (db.notFound || db.result?.name !== databaseName) {
    throw new Error("Refusing to mutate a D1 database whose ID/name does not match this isolated run.");
  }
  return db.result;
}

async function assertWorkerIdentity(name) {
  const settings = await getSettings(name);
  if (settings.notFound) return null;
  const bindings = settings.result?.bindings || [];
  const database = bindings.find((item) => item.name === "EXPORTFLOW_AUTH_DB");
  const marker = bindings.find((item) => item.name === "EXPORTFLOW_ACCEPTANCE_RUN");
  if (database?.database_id !== databaseId && database?.id !== databaseId) {
    throw new Error("Refusing to delete " + name + ": its D1 binding does not match this run.");
  }
  if (marker?.text !== "pr388-remote-20261217") {
    throw new Error("Refusing to delete " + name + ": its Acceptance marker does not match this run.");
  }
  return settings.result;
}

const mode = process.argv[2] || "--delete";
if (mode === "--assert-absent") {
  await assertD1Identity();
  for (const name of [platformWorker, mcpWorker]) {
    const settings = await getSettings(name);
    if (!settings.notFound) throw new Error("Refusing to overwrite existing isolated Worker " + name);
  }
  const namespaces = await request("/accounts/" + accountId + "/workers/durable_objects/namespaces");
  if ((namespaces.result || []).some((item) => item.script === platformWorker)) {
    throw new Error("The isolated Durable Object namespace already exists.");
  }
  console.log("Preflight passed: exact temporary D1 exists and both unique Worker names/DO namespace are absent.");
} else if (mode === "--delete") {
  await assertD1Identity();
  for (const name of [mcpWorker, platformWorker]) {
    const settings = await getSettings(name);
    if (settings.notFound) {
      console.log(name + ": already absent.");
      continue;
    }
    await assertWorkerIdentity(name);
    await request("/accounts/" + accountId + "/workers/scripts/" + name, "DELETE");
    if (!(await getSettings(name)).notFound) throw new Error("Worker deletion did not verify for " + name);
    console.log(name + ": deleted and verified absent.");
  }
  const namespaces = await request("/accounts/" + accountId + "/workers/durable_objects/namespaces");
  const remainingNamespaces = (namespaces.result || []).filter((item) => item.script === platformWorker);
  if (remainingNamespaces.length) throw new Error("Temporary Durable Object namespace remains after deleting its owner Worker.");
  await request("/accounts/" + accountId + "/d1/database/" + databaseId, "DELETE");
  if (!(await getDatabase()).notFound) throw new Error("Temporary D1 deletion did not verify.");
  console.log("Temporary D1 deleted and verified absent; no PR388 Worker-owned Durable Object namespace remains.");
} else {
  throw new Error("Use --assert-absent or --delete.");
}
