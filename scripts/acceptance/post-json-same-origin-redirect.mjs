export async function postJsonPreservingSameOriginRedirects(url, init, fetchImpl = fetch) {
  return fetchImpl(url, { ...init, redirect: "follow" });
}
