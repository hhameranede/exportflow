const DEFAULT_D1_CLEANUP_ATTEMPTS = 3;

function exactNameQuery(name) {
  return new URLSearchParams({
    name,
    page: "1",
    per_page: "100",
    fields: "name,uuid",
  }).toString();
}

async function listExactName(request, accountPath, name) {
  const result = await request("GET", accountPath + "?" + exactNameQuery(name));
  if (!Array.isArray(result)) {
    throw new Error("Cloudflare D1 list response was not an array.");
  }
  return result.filter((item) => item?.name === name);
}

export async function createD1DatabaseWithRecovery({
  request,
  accountPath,
  name,
  payload,
  markAttempted = () => {},
} = {}) {
  if (typeof request !== "function") throw new TypeError("A Cloudflare request callback is required.");
  if (typeof accountPath !== "string" || !accountPath.startsWith("/")) {
    throw new TypeError("A valid D1 account API path is required.");
  }
  if (typeof name !== "string" || !name.trim()) throw new TypeError("A D1 database name is required.");
  if (typeof markAttempted !== "function") throw new TypeError("markAttempted must be a function.");

  const existing = await listExactName(request, accountPath, name);
  if (existing.length !== 0) {
    throw new Error("A D1 database with this exact run-scoped name already exists; refusing to reuse it.");
  }

  markAttempted();
  try {
    const created = await request("POST", accountPath, payload);
    if (typeof created?.uuid !== "string" || created.uuid.length < 20) {
      throw new Error("Cloudflare did not return the temporary D1 database ID.");
    }
    return created.uuid;
  } catch (createError) {
    // The remote create may have succeeded even when its HTTP response was lost.
    const matches = await listExactName(request, accountPath, name);
    if (matches.length === 1 && typeof matches[0].uuid === "string") return matches[0].uuid;
    if (matches.length > 1) {
      throw new Error("Ambiguous D1 recovery: multiple exact-name databases exist for " + name,
        { cause: createError });
    }
    throw createError;
  }
}

export async function deleteD1DatabaseWithVerification({
  request,
  accountPath,
  name,
  databaseId,
  createAttempted = Boolean(databaseId),
  sleep = async () => {},
  maxAttempts = DEFAULT_D1_CLEANUP_ATTEMPTS,
} = {}) {
  if (typeof request !== "function") throw new TypeError("A Cloudflare request callback is required.");
  if (typeof accountPath !== "string" || !accountPath.startsWith("/")) {
    throw new TypeError("A valid D1 account API path is required.");
  }
  if (typeof name !== "string" || !name.trim()) throw new TypeError("A D1 database name is required.");
  if (typeof sleep !== "function") throw new TypeError("A sleep callback is required.");
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new RangeError("maxAttempts must be an integer from 1 to 5.");
  }
  if (!createAttempted && !databaseId) return { verifiedAbsent: true, notAttempted: true };

  let resolvedId = databaseId;
  if (!resolvedId) {
    const matches = await listExactName(request, accountPath, name);
    if (matches.length > 1) {
      throw new Error("Ambiguous D1 cleanup: multiple exact-name databases exist for " + name);
    }
    if (matches.length === 0) return { verifiedAbsent: true, recoveredByName: false };
    if (typeof matches[0].uuid !== "string" || matches[0].uuid.length < 20) {
      throw new Error("D1 exact-name recovery returned an invalid database UUID.");
    }
    resolvedId = matches[0].uuid;
  }

  const resourcePath = accountPath + "/" + resolvedId;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await request("DELETE", resourcePath, undefined, { allowNotFound: true });
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
    let first;
    try {
      first = await request("GET", resourcePath, undefined, { allowNotFound: true });
    } catch (error) {
      lastError = error;
      continue;
    }
    if (!first?.notFound) continue;
    await sleep(250);
    let second;
    try {
      second = await request("GET", resourcePath, undefined, { allowNotFound: true });
    } catch (error) {
      lastError = error;
      continue;
    }
    if (second?.notFound) {
      return { verifiedAbsent: true, databaseId: resolvedId, attempts: attempt };
    }
  }
  throw new Error(
    "Temporary D1 remained visible or unverified after bounded cleanup retries." +
    (lastError ? " " + String(lastError?.message || lastError).slice(0, 180) : ""),
  );
}
