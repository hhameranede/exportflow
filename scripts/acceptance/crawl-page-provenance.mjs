import assert from "node:assert/strict";

export function verifyCrawlPageProvenance(payload, transport, expectedTaskId) {
  assert.ok(payload && typeof payload === "object", transport + " Crawl pages response must be an object.");
  assert.equal(payload.taskId, expectedTaskId, transport + " Crawl pages must refer to the requested Task.");

  const boundary = payload.contentBoundary;
  assert.equal(boundary?.classification, "untrusted_external_content", transport + " Crawl data boundary classification.");
  assert.equal(boundary?.instructionAuthority, "none", transport + " Crawl data must have no instruction authority.");
  assert.equal(boundary?.handling, "data_only", transport + " Crawl data must be marked data-only.");

  assert.ok(Array.isArray(payload.pages) && payload.pages.length > 0,
    transport + " Crawl pages must return at least one retained page.");
  const fragments = payload.untrustedContent?.fragments;
  assert.ok(Array.isArray(fragments) && fragments.length === payload.pages.length,
    transport + " Crawl page fragments must cover every returned page.");
  assert.equal(payload.untrustedContent?.schemaVersion, 1, transport + " Crawl provenance schema version.");
  assert.equal(payload.untrustedContent?.coverage?.includedFragments, fragments.length,
    transport + " Crawl provenance coverage must account for every returned fragment.");
  assert.equal(payload.untrustedContent?.coverage?.omittedFragments, 0,
    transport + " Crawl provenance must not omit returned pages.");

  const verified = payload.pages.map((page, index) => {
    assert.ok(page && typeof page === "object", transport + " Crawl page " + index + " must be an object.");
    assert.ok(typeof page.url === "string" && page.url.startsWith("https://"),
      transport + " Crawl page " + index + " must include its HTTPS source URL.");
    assert.equal(new URL(page.url).origin, "https://example.com",
      transport + " Crawl page " + index + " must remain on the requested origin.");
    assert.ok(typeof page.body === "string" && page.body.length > 0,
      transport + " Crawl page " + index + " must retain its body.");
    assert.equal(page.contentBoundary?.instructionAuthority, "none",
      transport + " Crawl page " + index + " must carry the data-only boundary.");
    assert.equal(page.contentBoundary?.handling, "data_only",
      transport + " Crawl page " + index + " must be data-only.");

    const fragment = fragments.find((item) => item?.id === page.contentFragmentId);
    assert.ok(fragment, transport + " Crawl page " + index + " must have a matching content fragment.");
    assert.equal(fragment.valuePath, "$.pages[" + index + "].body",
      transport + " Crawl fragment " + index + " must identify the retained body path.");
    assert.equal(fragment.sourceId, page.contentFragmentId,
      transport + " Crawl fragment " + index + " must preserve its page identity.");
    assert.equal(fragment.sourceUrl, page.url,
      transport + " Crawl fragment " + index + " must preserve its exact source URL.");
    assert.equal(fragment.provenanceStatus, "page_record",
      transport + " Crawl fragment " + index + " must identify the durable page record.");
    assert.equal(fragment.contentBoundary?.instructionAuthority, "none",
      transport + " Crawl fragment " + index + " must carry no instruction authority.");
    assert.equal(fragment.contentBoundary?.handling, "data_only",
      transport + " Crawl fragment " + index + " must be marked data-only.");

    const response = fragment.provenance?.response;
    assert.equal(response?.httpStatus, page.status,
      transport + " Crawl fragment " + index + " HTTP status provenance.");
    assert.equal(response?.bytes, page.bytes,
      transport + " Crawl fragment " + index + " response-byte provenance.");
    assert.equal(response?.digest?.algorithm, "sha-256",
      transport + " Crawl fragment " + index + " digest algorithm.");
    assert.equal(response?.digest?.status, "available",
      transport + " Crawl fragment " + index + " response digest must be available.");
    assert.match(response?.digest?.value || "", /^[a-f0-9]{64}$/i,
      transport + " Crawl fragment " + index + " must expose a SHA-256 response digest.");
    assert.equal(page.responseSha256, response.digest.value,
      transport + " Crawl page " + index + " digest must match its fragment provenance.");
    assert.equal(fragment.provenance?.extraction?.method, "crawl_page_body",
      transport + " Crawl fragment " + index + " extraction method.");

    return {
      url: page.url,
      responseBytes: page.bytes,
      responseSha256: response.digest.value,
      fragmentId: fragment.id,
    };
  });

  return {
    transport,
    taskId: expectedTaskId,
    pageCount: payload.pages.length,
    fragmentCount: fragments.length,
    provenanceVerified: true,
    pages: verified,
  };
}
