const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_SAME_ORIGIN_REDIRECTS = 3;

export async function postJsonPreservingSameOriginRedirects(url, init, fetchImpl = fetch) {
  if (!init || String(init.method || "").toUpperCase() !== "POST") {
    throw new TypeError("The acceptance probe must use POST.");
  }

  const originUrl = new URL(url);
  if (originUrl.protocol !== "https:") {
    throw new TypeError("The acceptance probe URL must use HTTPS.");
  }

  let targetUrl = originUrl;
  for (let redirects = 0; redirects <= MAX_SAME_ORIGIN_REDIRECTS; redirects += 1) {
    const response = await fetchImpl(targetUrl.toString(), {
      ...init,
      method: "POST",
      redirect: "manual",
    });

    if (!REDIRECT_STATUSES.has(response.status)) return response;

    const location = response.headers.get("location");
    if (!location) return response;

    let nextUrl;
    try {
      nextUrl = new URL(location, targetUrl);
    } catch {
      await response.body?.cancel();
      throw new Error("Acceptance probe returned an invalid redirect location.");
    }

    if (nextUrl.origin !== originUrl.origin || nextUrl.protocol !== "https:" ||
        nextUrl.username || nextUrl.password) {
      await response.body?.cancel();
      throw new Error("Refusing cross-origin redirect for the acceptance probe.");
    }

    if (redirects === MAX_SAME_ORIGIN_REDIRECTS) {
      await response.body?.cancel();
      throw new Error("Acceptance probe exceeded the same-origin redirect limit.");
    }

    await response.body?.cancel();
    targetUrl = nextUrl;
  }

  throw new Error("Acceptance probe redirect handling stopped unexpectedly.");
}
