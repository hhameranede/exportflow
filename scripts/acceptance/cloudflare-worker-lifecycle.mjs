const DEFAULT_MAX_DEPLOY_ATTEMPTS = 3;
const DEFAULT_CLEANUP_ATTEMPTS = 4;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(error) {
  return [
    error?.stderr == null ? "" : String(error.stderr),
    error?.message == null ? String(error) : String(error.message),
  ].filter(Boolean).join("\n");
}

function isTransientSubdomainRace(error) {
  const detail = errorText(error);
  return /subdomain/i.test(detail) &&
    (/(?:\b10007\b)/i.test(detail) || /does not exist on your account/i.test(detail));
}

export async function deployWorkerWithSubdomainRetry(deploy, {
  sleep = defaultSleep,
  maxAttempts = DEFAULT_MAX_DEPLOY_ATTEMPTS,
} = {}) {
  if (typeof deploy !== "function") throw new TypeError("A Worker deploy callback is required.");
  if (typeof sleep !== "function") throw new TypeError("A sleep callback is required.");
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new RangeError("maxAttempts must be an integer from 1 to 5.");
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await deploy();
    } catch (error) {
      if (!isTransientSubdomainRace(error) || attempt === maxAttempts) throw error;
      await sleep(1500 * attempt);
    }
  }
  throw new Error("Worker deployment retry loop exited unexpectedly.");
}

export async function deleteWorkerWithVerification({
  request,
  workerPath,
  sleep = defaultSleep,
  maxAttempts = DEFAULT_CLEANUP_ATTEMPTS,
} = {}) {
  if (typeof request !== "function") throw new TypeError("A Cloudflare request callback is required.");
  if (typeof workerPath !== "string" || !workerPath.startsWith("/")) {
    throw new TypeError("A valid Worker API path is required.");
  }
  if (typeof sleep !== "function") throw new TypeError("A sleep callback is required.");
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 6) {
    throw new RangeError("maxAttempts must be an integer from 1 to 6.");
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await request("DELETE", workerPath, undefined, { allowNotFound: true });
    } catch (error) {
      lastError = error;
    }

    await sleep(1000);
    let firstCheck;
    try {
      firstCheck = await request("GET", workerPath, undefined, { allowNotFound: true });
    } catch (error) {
      lastError = error;
      continue;
    }
    if (!firstCheck?.notFound) continue;

    await sleep(1000);
    let secondCheck;
    try {
      secondCheck = await request("GET", workerPath, undefined, { allowNotFound: true });
    } catch (error) {
      lastError = error;
      continue;
    }
    if (secondCheck?.notFound) {
      return { verifiedAbsent: true, attempts: attempt };
    }
  }

  throw new Error(
    "Temporary Worker remained visible or unverified after bounded cleanup retries." +
    (lastError ? " " + String(lastError?.message || lastError).slice(0, 180) : ""),
  );
}
