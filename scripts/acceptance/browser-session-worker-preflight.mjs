const DIAGNOSTIC_BODY = "{";
const MAX_EDGE_ROUTE_ATTEMPTS = 3;
const EDGE_ROUTE_RETRY_DELAYS_MS = Object.freeze([250, 500]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describeResponse(endpoint, responseDetails, attemptCount) {
  return "Browser Session POST route preflight failed before any capture: " +
    JSON.stringify({ endpoint, attemptCount, ...responseDetails });
}

export async function preflightBrowserSessionCaptureRoute({
  baseUrl,
  token,
  fetchImpl = fetch,
  sleepImpl = sleep,
}) {
  if (typeof baseUrl !== "string" || !baseUrl || typeof token !== "string" || !token) {
    throw new TypeError("Benchmark baseUrl and token are required.");
  }
  if (typeof fetchImpl !== "function" || typeof sleepImpl !== "function") {
    throw new TypeError("Benchmark fetchImpl and sleepImpl must be functions.");
  }

  const endpoint = new URL("/capture", baseUrl).toString();
  let lastEdgeFailure = null;

  for (let attempt = 1; attempt <= MAX_EDGE_ROUTE_ATTEMPTS; attempt += 1) {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "manual",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      // The deliberately malformed body is rejected by the Worker before it
      // accesses the Browser Session Durable Object or consumes Browser Time.
      body: DIAGNOSTIC_BODY,
      signal: AbortSignal.timeout(10_000),
    });

    const headers = {
      contentType: response.headers.get("content-type"),
      server: response.headers.get("server"),
      cfRay: response.headers.get("cf-ray"),
      cfErrorType: response.headers.get("cf-error-type"),
      worker: response.headers.get("x-exportflow-benchmark-worker"),
      requestId: response.headers.get("x-exportflow-benchmark-request-id"),
    };
    const body = (await response.text()).slice(0, 400);
    const responseDetails = {
      status: response.status,
      statusText: response.statusText,
      responseUrl: response.url,
      redirected: response.redirected,
      headers,
      body,
    };

    // Retry only a recognizable Cloudflare edge HTML 404 that did not carry
    // the Worker marker/correlation ID. Never retry an application response,
    // redirect, malformed Worker response, or arbitrary 404.
    const isCloudflareEdgeHtml404 =
      response.status === 404 &&
      /^text\/html(?:;|$)/i.test(headers.contentType || "") &&
      (headers.server || "").toLowerCase() === "cloudflare" &&
      Boolean(headers.cfRay) &&
      headers.worker === null &&
      headers.requestId === null;

    if (isCloudflareEdgeHtml404) {
      lastEdgeFailure = responseDetails;
      if (attempt < MAX_EDGE_ROUTE_ATTEMPTS) {
        await sleepImpl(EDGE_ROUTE_RETRY_DELAYS_MS[attempt - 1]);
        continue;
      }
      throw new Error(describeResponse(endpoint, {
        ...lastEdgeFailure,
        retryExhausted: true,
      }, attempt));
    }

    if (response.status !== 400 ||
        !/^application\/json(?:;|$)/i.test(headers.contentType || "") ||
        headers.worker !== "reached" ||
        !headers.requestId) {
      throw new Error(describeResponse(endpoint, responseDetails, attempt));
    }

    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new Error("Browser Session POST route preflight returned invalid JSON despite its JSON content type.");
    }
    if (payload?.error !== "invalid_json") {
      throw new Error("Browser Session POST route preflight returned an unexpected handler response: " +
        JSON.stringify({ requestId: headers.requestId, error: payload?.error ?? null, attemptCount: attempt }));
    }

    return {
      status: response.status,
      requestId: headers.requestId,
      cfRay: headers.cfRay,
      attempts: attempt,
    };
  }

  // The loop either returns or throws. This protects future edits from
  // accidentally introducing a silent success path.
  throw new Error(describeResponse(endpoint, lastEdgeFailure || {}, MAX_EDGE_ROUTE_ATTEMPTS));
}
