const DIAGNOSTIC_BODY = "{";

export async function preflightBrowserSessionCaptureRoute({
  baseUrl,
  token,
  fetchImpl = fetch,
}) {
  if (typeof baseUrl !== "string" || !baseUrl || typeof token !== "string" || !token) {
    throw new TypeError("Benchmark baseUrl and token are required.");
  }

  const endpoint = new URL("/capture", baseUrl).toString();
  const response = await fetchImpl(endpoint, {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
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

  if (response.status !== 400 ||
      !/^application\/json(?:;|$)/i.test(headers.contentType || "") ||
      headers.worker !== "reached" ||
      !headers.requestId) {
    throw new Error("Browser Session POST route preflight failed before any capture: " +
      JSON.stringify({
        endpoint,
        status: response.status,
        statusText: response.statusText,
        responseUrl: response.url,
        redirected: response.redirected,
        headers,
        body,
      }));
  }

  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error("Browser Session POST route preflight returned invalid JSON despite its JSON content type.");
  }
  if (payload?.error !== "invalid_json") {
    throw new Error("Browser Session POST route preflight returned an unexpected handler response: " +
      JSON.stringify({ requestId: headers.requestId, error: payload?.error ?? null }));
  }

  return { status: response.status, requestId: headers.requestId, cfRay: headers.cfRay };
}
