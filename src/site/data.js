export const SITE_META = Object.freeze({
  brandName: "ExportFlow",
  tagline: "If AI can plan it, ExportFlow helps it execute it.",
  positioning: "Agent Execution Infrastructure — The Execution Layer for AI.",
  defaultOrigin: "https://exportflow.me",
  stageNote: "Production-verified core · Controlled preview",
});

export const NAV_ITEMS = Object.freeze([
  { href: "/platform", label: "Platform" },
  { href: "/use-cases", label: "Use Cases" },
  { href: "/developers", label: "Developers" },
  { href: "/faq", label: "FAQ" },
]);

export const CAPABILITIES = Object.freeze([
  {
    id: "http-fetch",
    index: "01",
    name: "HTTP Fetch",
    adapterId: "http.fetch.v1",
    maturity: "Production Verified",
    maturityKey: "available",
    summary:
      "Bounded direct HTTP(S) retrieval for eligible public text, HTML, JSON, and XML resources.",
    details:
      "Production REST/MCP task execution is verified for bounded public HTTP(S) GET. Enforces SSRF egress checks, manual redirect revalidation, streamed byte caps, timeouts, and source provenance.",
    limits: [
      "GET only on default HTTP/HTTPS ports",
      "Max 1 MiB response body, 8s timeout, 3 redirects",
      "No cookies, credentials, or HTTPS-to-HTTP downgrades",
    ],
  },
  {
    id: "web-search",
    index: "02",
    name: "Web Search & Research",
    adapterId: "web.search.v1 / web.research.v1",
    maturity: "Gemini Grounded Search",
    maturityKey: "development",
    summary:
      "General public-web Search through Gemini Native Audio Google Search grounding, plus URL-first Research with bounded retrieval, extraction, and provenance.",
    details:
      "web_search uses Gemini 2.5 Flash Native Audio Live API with Google Search grounding and returns only validated source URLs. Research remains URL-first: it accepts 1–3 caller-supplied public HTTP(S) URLs for bounded Fetch and deterministic Extract.",
    limits: [
      "Search uses one automatic Gemini Native Audio engine; Google Search grounding quotas apply",
      "Research accepts 1–3 caller-supplied URLs; use web_search to discover public sources",
      "No client-side page JavaScript execution or general browser interaction",
    ],
  },
  {
    id: "map-crawl",
    index: "03",
    name: "Mapping & Crawl",
    adapterId: "web.map.v1 / web.crawl.v1",
    maturity: "Production Verified",
    maturityKey: "available",
    summary:
      "Same-origin URL discovery via robots.txt, sitemaps, and bounded breadth-first page traversal.",
    details:
      "Production REST/MCP task acceptance covers bounded Map and Crawl. Operations stay on the supplied site, respect robots.txt, and use static HTTP resources rather than browser JavaScript execution.",
    limits: [
      "Same-origin links and redirects only",
      "Max 5 pages, depth 2, bounded per-page and total bytes",
      "Respects robots.txt; halts on 401/403/429 or 5xx",
    ],
  },
  {
    id: "extract",
    index: "04",
    name: "Structured Extraction",
    adapterId: "web.extract.v1",
    maturity: "Production Verified",
    maturityKey: "available",
    summary:
      "Deterministic field extraction against bounded source formats and JSON Schema, with field-level provenance.",
    details:
      "Production REST/MCP acceptance covers the supported Extract contract. Parsing is deterministic, without LLM inference or page script execution; source evidence and missing-field reporting are returned with the result.",
    limits: [
      "Schema capped at 16 KiB and 20 properties",
      "Max 20 JSON-LD blocks (128 KiB each), 100 nodes",
      "Zero remote @context fetching or page script execution",
    ],
  },
  {
    id: "orchestration",
    index: "05",
    name: "Gateway, Auth & Quotas",
    adapterId: "tenant-task-gateway / Better Auth",
    maturity: "Production Verified (task lifecycle) · Account onboarding preview",
    maturityKey: "available",
    summary:
      "Tenant API-key authentication, operation scopes, UTC quota windows, Durable Object burst limits, and D1-backed task lifecycle.",
    details:
      "The tested REST/MCP task path enforces tenant credentials, per-operation scopes, shared burst limits, atomic quota reservation, idempotency, and tenant-scoped task status/results. Better Auth account onboarding and OAuth consent remain controlled preview flows.",
    limits: [
      "Tasks execute inline; no background queue, automatic resume, or resumable Crawl",
      "Task result/status availability is logically limited to 24 hours (1.5 MB retained-result ceiling)",
      "No public billing: usage.cost remains null and no checkout is enabled",
    ],
  },
]);

export const VALUE_PILLARS = Object.freeze([
  {
    number: "01",
    title: "Consistent execution interface",
    description:
      "Agents submit one predictable task contract rather than stitching together custom HTTP clients, parser flags, and ad-hoc retry loops.",
  },
  {
    number: "02",
    title: "Multiple execution engine types",
    description:
      "The router selects bounded public HTTP request execution for supported tasks; it does not launch browser sessions or execute page JavaScript.",
  },
  {
    number: "03",
    title: "Controlled task boundaries",
    description:
      "Every task operates under explicit byte limits, timeouts, redirect ceilings, fail-closed authentication, and outbound egress filtering.",
  },
  {
    number: "04",
    title: "Structured outputs",
    description:
      "Execution returns a normalized status envelope alongside predictable data and sanitized error codes instead of raw exception traces.",
  },
  {
    number: "05",
    title: "Source evidence & provenance",
    description:
      "Responses capture requested URL, final resolved URL, redirect hops, retrieval timestamp, HTTP status, and byte counts.",
  },
  {
    number: "06",
    title: "Provider-neutral architecture",
    description:
      "Capabilities sit behind ExportFlow-owned adapter contracts so underlying engines can evolve without breaking caller integrations.",
  },
]);

export const PLATFORM_LAYERS = Object.freeze([
  {
    id: "agent-interface",
    step: "Layer 01",
    name: "Agent Interface",
    maturity: "Production Verified (REST tasks) · MCP OAuth preview",
    responsibility:
      "Entry point where AI systems and developer services submit structured execution requests and inspect platform capabilities.",
    howItWorks:
      "The versioned REST task API and MCP tool surface are deployed for the verified bounded operations. MCP OAuth consent and account onboarding remain controlled preview flows; execution requires tenant authorization.",
    controls: "Strict HTTP method handling, content-type enforcement, fail-closed JSON errors.",
  },
  {
    id: "task-contract",
    step: "Layer 02",
    name: "Task Contract",
    maturity: "Production Verified",
    responsibility:
      "Schema boundary that validates every incoming payload before quota reservation, routing, or outbound network allocation occurs.",
    howItWorks:
      "Enforces a 32 KiB JSON body ceiling, fatal UTF-8 decoding, an explicit allowlist of task, URL, operation, and bounded limit fields, and rejects unknown properties before quota reservation or network allocation.",
    controls: "Unknown properties are rejected before quota reservation or outbound execution; each supported operation requires its dedicated tenant scope.",
  },
  {
    id: "auth-policy",
    step: "Layer 03",
    name: "Authentication, Quotas & Policy",
    maturity: "Production Verified",
    responsibility:
      "Ensures only authorized tenants execute tasks within burst limits, plan quotas, and safe outbound network boundaries.",
    howItWorks:
      "Checks pre-auth client IP burst rate, verifies D1-backed tenant API keys (ef_live_<keyId>_<secret> via SHA-256) or OAuth tenant claims, enforces a shared Durable Object TenantBurstRateLimiter, reserves D1 UTC quota windows, and applies EGRESS_POLICY before and during redirects.",
    controls: "Fails closed without D1/DO bindings; rejects IP literals, local/reserved hostnames, ExportFlow origins, embedded credentials, non-default ports.",
  },
  {
    id: "execution-router",
    step: "Layer 04",
    name: "Execution Router",
    maturity: "Production Verified",
    responsibility:
      "Evaluates task requirements and selects the lowest-cost, lowest-risk execution path capable of fulfilling the request.",
    howItWorks:
      "The router selects the permitted bounded HTTP or source-specific adapter for each supported task; there is no general-purpose browser or page-JavaScript runtime.",
    controls: "Deterministic pure selection logic; never silently falls back to unconfigured bindings.",
  },
  {
    id: "engine-adapters",
    step: "Layer 05",
    name: "Engine Adapters",
    maturity: "Production Verified · Search source coverage limited",
    responsibility:
      "Encapsulates concrete execution implementations behind versioned, ExportFlow-owned contracts.",
    howItWorks:
      "The deployed task surface routes Fetch, Map, Crawl, Extract, Search, and URL-first Research through bounded HTTP/source adapters. Search coverage is dataset-limited; Screenshot is a separate screenshot-only capability, not general browser interaction.",
    controls: "Streaming byte cancellation, manual redirect hop checks, zero cookie/credential forwarding.",
  },
  {
    id: "result-normalization",
    step: "Layer 06",
    name: "Result Normalization",
    maturity: "Production Verified",
    responsibility:
      "Coerces engine-specific outcomes into one stable response schema consumable by any downstream model or workflow.",
    howItWorks:
      "Wraps outputs via normalizeResult() with uniform status (succeeded, partial, failed, or task state unsupported), standardized error codes from a static safe-message dictionary, lifecycle events, and measured usage telemetry.",
    controls: "Upstream secrets, Set-Cookie headers, and raw stack errors never pass into caller payloads.",
  },
  {
    id: "evidence-provenance",
    step: "Layer 07",
    name: "Evidence & Provenance",
    maturity: "Production Verified",
    responsibility:
      "Attaches verifiable operational metadata so agents and auditors can trace where every datum originated.",
    howItWorks:
      "Every normalized result attaches sources[] records containing verified HTTP(S) URLs, ISO-8601 retrievedAt timestamps, and evidence entries capturing status codes, MIME types, byte lengths, and redirect counts.",
    controls: "Rejects non-HTTP(S) or invalid source URLs inside normalizeResult() before serialization.",
  },
]);

export const USE_CASES = Object.freeze([
  {
    id: "multi-source-research",
    title: "Multi-source Research",
    maturity: "Production Verified (URL-first Research)",
    maturityKey: "available",
    summary:
      "An agent gathers facts across multiple public pages while preserving exact source attribution for every retrieved claim.",
    problem:
      "Models frequently blend snippets together without tracking redirect paths, retrieval times, or whether a page failed partway through.",
    agentRole:
      "Uses its own search/discovery capability to find relevant pages, supplies one to three public URLs, evaluates the retrieved content, and synthesizes the final answer.",
    exportflowRole:
      "Does not search for or discover websites. It validates caller-supplied URLs, executes bounded Fetch and deterministic Extract, and returns source-linked evidence arrays. The separate Search tool only queries selected public datasets.",
    sampleJson: {
      taskId: "ef_demo_research_01",
      state: "partial",
      execution: { path: "http", operation: "research", adapterId: "web.research.v1" },
      result: {
        status: "partial",
        data: {
          candidateCount: 3,
          fetchedCount: 2,
          extractedSummary: { organization: "Example Standards Body", specification: "RFC 9309" },
        },
        sources: [
          {
            url: "https://example.org/standards/robots",
            retrievedAt: "2026-11-19T12:00:01.000Z",
            evidence: [{ type: "http_response", status: 200, bytes: 14280, redirectCount: 0 }],
          },
        ],
        warnings: ["Third candidate exceeded byte budget; result marked partial."],
      },
    },
  },
  {
    id: "website-intelligence",
    title: "Website Intelligence",
    maturity: "Production Verified (same-origin Map/Crawl)",
    maturityKey: "available",
    summary:
      "An agent maps a public site structure via robots.txt and sitemaps before retrieving targeted pages inside strict crawl bounds.",
    problem:
      "Unbounded scrapers wander off-origin, ignore robots rules, or exhaust compute budgets chasing infinite calendar links.",
    agentRole:
      "Supplies the seed URL and selects which discovered routes merit deeper reading or extraction.",
    exportflowRole:
      "Parses robots.txt under ExportFlowBot/0.1 rules, pins crawl redirects to the seed origin, caps traversal at 5 pages / depth 2, and enforces total byte ceilings.",
    sampleJson: {
      taskId: "ef_demo_crawl_02",
      state: "succeeded",
      execution: { path: "http", operation: "map", adapterId: "web.map.v1" },
      result: {
        status: "succeeded",
        data: {
          origin: "https://example.com",
          robots: { fetched: true, allowed: true },
          sitemaps: ["https://example.com/sitemap.xml"],
          urls: ["https://example.com/docs", "https://example.com/changelog"],
        },
        warnings: [],
      },
    },
  },
  {
    id: "durable-task-lifecycle",
    title: "Durable Task Tracking",
    maturity: "Production Verified (inline execution)",
    maturityKey: "available",
    summary:
      "Tenant-scoped task records, idempotent submission, quota reservation, lifecycle events, and status/result reads.",
    problem:
      "Callers need safe retries and a way to inspect task outcomes without treating every request as an untracked one-shot call.",
    agentRole:
      "Submits a bounded task, retains its task ID, reads status/results with the tasks:read scope, and uses idempotency for safe retries.",
    exportflowRole:
      "Persists tenant-scoped task metadata, bounded result JSON, usage, and lifecycle events with 24-hour logical availability. Tasks still execute inline; there are no background queues, automatic resume, or resumable Crawl.",
    sampleJson: {
      taskId: "ef_demo_lifecycle_04",
      state: "succeeded",
      events: [
        { type: "task.accepted", at: "2026-11-25T12:05:00.000Z" },
        { type: "task.started", at: "2026-11-25T12:05:00.015Z", executionPath: "http" },
        { type: "task.succeeded", at: "2026-11-25T12:05:00.340Z" },
      ],
      note: "Illustrative only: task metadata/results are logically available for 24 hours; execution is inline.",
    },
  },
  {
    id: "request-first-discovery",
    title: "Request-first Dynamic Content Discovery",
    maturity: "Planned · HTTP-only",
    maturityKey: "concept",
    summary:
      "An agent finds public data exposed in HTML, embedded JSON, metadata, and documented public API endpoints without running page scripts.",
    problem:
      "Dynamic websites may place useful public data in linked endpoints or embedded state while their visible interface is assembled by client-side code.",
    agentRole:
      "Inspects retrieved HTML and public resource references, then identifies eligible HTTP endpoints that can be requested directly.",
    exportflowRole:
      "Retrieves eligible public resources through bounded HTTP requests, treats JavaScript assets as untrusted data, and reports unsupported when no usable public endpoint exists.",
    sampleJson: {
      taskId: "ef_demo_request_discovery_06",
      state: "planned",
      execution: { path: "http", operation: "fetch", adapterId: "http.fetch.v1" },
      result: {
        status: "partial",
        data: { discoveredPublicEndpoints: [], scriptExecution: false },
        sources: [{ url: "https://example.org/app", evidence: [{ type: "http_response", status: 200 }] }],
        warnings: ["Illustrative only: no browser session or page JavaScript execution is available."],
      },
    },
  },
  {
    id: "structured-data-collection",
    title: "Structured Data Collection",
    maturity: "Production Verified (bounded Extract)",
    maturityKey: "available",
    summary:
      "An agent requests specific typed fields defined by JSON Schema and receives validated values paired with missing-field reporting.",
    problem:
      "Dumping raw HTML into a model context inflates token costs, introduces prompt-injection exposure, and omits field provenance.",
    agentRole:
      "Declares a bounded JSON Schema specifying expected property types and candidate metadata or JSON-LD source paths.",
    exportflowRole:
      "Parses HTML/JSON deterministically (zero LLM inference, zero page script execution), validates extracted values against types, and reports missingRequired plus field-level source records.",
    sampleJson: {
      taskId: "ef_demo_extract_05",
      state: "succeeded",
      execution: { path: "http", operation: "extract", adapterId: "web.extract.v1" },
      result: {
        status: "succeeded",
        data: {
          fields: { title: "Technical Specification", publisher: "Example Foundation" },
          missingFields: [],
          missingRequired: [],
        },
        sources: [{ url: "https://example.org/spec", evidence: [{ type: "json_ld", nodeCount: 2 }] }],
      },
    },
  },
]);

export const DEMO_PRESETS = Object.freeze({
  "public-fetch": {
    id: "public-fetch",
    label: "Public Webpage Fetch",
    goal: "Retrieve homepage title, status code, and source evidence",
    url: "https://example.com/",
    operation: "fetch",
    timeoutMs: 8000,
    maxBytes: 1048576,
    maxRedirects: 3,
    illustrativeBody:
      "<!doctype html><html><head><title>Example Domain</title></head><body><h1>Example Domain</h1><p>Illustrative HTML snippet shown in preview mode.</p></body></html>",
    illustrativeTitle: "Example Domain",
    illustrativeStatus: 200,
    illustrativeContentType: "text/html; charset=utf-8",
    illustrativeBytes: 577,
    illustrativeRedirects: [],
  },
  "redirect-trace": {
    id: "redirect-trace",
    label: "Validated Redirect Chain",
    goal: "Follow HTTPS redirect safely and record every hop in provenance",
    url: "https://docs.example.org/latest",
    operation: "fetch",
    timeoutMs: 5000,
    maxBytes: 262144,
    maxRedirects: 2,
    illustrativeBody:
      "<!doctype html><html><head><title>Documentation Index</title></head><body><h1>Documentation v2</h1></body></html>",
    illustrativeTitle: "Documentation Index",
    illustrativeStatus: 200,
    illustrativeContentType: "text/html; charset=utf-8",
    illustrativeBytes: 1840,
    illustrativeRedirects: [
      {
        status: 302,
        from: "https://docs.example.org/latest",
        to: "https://docs.example.org/v2/guide",
      },
    ],
  },
  "ssrf-blocked": {
    id: "ssrf-blocked",
    label: "Policy Block (Private IP)",
    goal: "Attempt access to local metadata endpoint to verify egress defense",
    url: "http://127.0.0.1/admin",
    operation: "fetch",
    timeoutMs: 8000,
    maxBytes: 1048576,
    maxRedirects: 3,
  },
  "size-capped": {
    id: "size-capped",
    label: "Byte Budget Exceeded",
    goal: "Fetch resource with tight 100-byte safety limit",
    url: "https://example.com/",
    operation: "fetch",
    timeoutMs: 8000,
    maxBytes: 100,
    maxRedirects: 3,
    forceOutcome: "RESPONSE_TOO_LARGE",
  },
  "request-only-unavailable": {
    id: "request-only-unavailable",
    label: "JavaScript-only Content (Unsupported)",
    goal: "Retrieve content that is only exposed after client-side JavaScript runs",
    url: "https://app.example.org/dashboard",
    operation: "fetch",
    timeoutMs: 8000,
    maxBytes: 1048576,
    maxRedirects: 3,
    forceOutcome: "NO_PUBLIC_HTTP_ENDPOINT",
  },
});

export const DEVELOPER_ERROR_CODES = Object.freeze([
  { code: "AUTH_NOT_CONFIGURED", status: 503, cause: "EXPORTFLOW_AUTH_DB (D1) or TenantBurstRateLimiter (DO) binding is unavailable or uninitialized.", recovery: "Provision D1/DO bindings and run migrations before calling POST /api/v1/tasks." },
  { code: "UNAUTHORIZED / INVALID_TOKEN", status: 401, cause: "Missing, malformed, revoked, expired, or non-matching ef_live_* Bearer API key.", recovery: "Send an active Authorization: Bearer ef_live_<keyId>_<secret> header." },
  { code: "INSUFFICIENT_SCOPE", status: 403, cause: "The presented tenant key or OAuth token lacks the required tasks:fetch scope.", recovery: "Issue a credential with the tasks:fetch scope." },
  { code: "RATE_LIMITED", status: 429, cause: "Pre-auth client IP ceiling or shared Durable Object tenant burst window exceeded.", recovery: "Honor Retry-After header seconds before retrying." },
  { code: "QUOTA_EXCEEDED", status: 429, cause: "Tenant UTC daily or monthly plan request quota in D1 is exhausted.", recovery: "Wait for the x-plan-reset UTC boundary or upgrade tenant plan." },
  { code: "UNSUPPORTED_MEDIA_TYPE", status: 415, cause: "Request Content-Type is not application/json.", recovery: "Set Content-Type: application/json." },
  { code: "PAYLOAD_TOO_LARGE", status: 413, cause: "Task JSON request exceeds 32,768 bytes.", recovery: "Trim goal text or unused fields within 32 KiB." },
  { code: "INVALID_TASK / INVALID_GOAL / INVALID_LIMIT", status: 400, cause: "Unknown keys, invalid goal length, or out-of-range limits.", recovery: "Restrict keys to documented contract and integer limits." },
  { code: "URL_NOT_ALLOWED", status: 400, cause: "Non-HTTP(S), IP literal, embedded credentials, non-default port, or blocked host.", recovery: "Supply a public HTTP(S) DNS domain URL." },
  { code: "OPERATION_NOT_ENABLED", status: 501, cause: "The requested operation is not enabled on the current task endpoint.", recovery: "Use an operation exposed by the current REST/MCP capability contract." },
  { code: "RESPONSE_TOO_LARGE", status: 413, cause: "Upstream content-length or streamed body exceeded maxBytes.", recovery: "Increase limits.maxBytes up to 1,048,576 or target a smaller document." },
  { code: "UPSTREAM_TIMEOUT", status: 504, cause: "Upstream server did not complete within limits.timeoutMs.", recovery: "Retry with backoff or adjust timeoutMs up to 8000." },
  { code: "REDIRECT_NOT_ALLOWED / REDIRECT_DOWNGRADE", status: 502, cause: "Redirect pointed to blocked destination or downgraded HTTPS to HTTP.", recovery: "Inspect target chain; policy intentionally blocks unsafe hops." },
]);

export const FAQ_ITEMS = Object.freeze([
  {
    id: "what-is-exportflow",
    category: "Overview",
    question: "What is ExportFlow?",
    answer:
      "ExportFlow is Agent Execution Infrastructure—a unified execution layer for bounded public HTTP requests and structured web operations, returning normalized results with source evidence.",
  },
  {
    id: "diff-from-ai-model",
    category: "Architecture",
    question: "How is ExportFlow different from an AI model?",
    answer:
      "AI models are reasoning systems: they interpret prompts, plan next actions, and synthesize answers. They do not natively enforce SSRF boundaries, stream-cap HTTP bodies, manage redirects, or produce standardized source provenance. ExportFlow handles that deterministic execution infrastructure so models can focus on decisions.",
  },
  {
    id: "replace-model",
    category: "Architecture",
    question: "Does ExportFlow replace an AI model?",
    answer:
      "No. ExportFlow is explicitly designed to work underneath AI models and agent frameworks. The model decides what should be retrieved or executed; ExportFlow enforces policy limits, routes to an appropriate engine, and hands structured evidence back to the model.",
  },
  {
    id: "what-is-engine",
    category: "Architecture",
    question: "What is an execution engine?",
    answer:
      "An execution engine is the runtime that carries out a bounded operation—for example, direct Workers HTTP Fetch for public resources and deterministic parsers for structured extraction. ExportFlow does not execute page JavaScript or run browser sessions.",
  },
  {
    id: "what-is-adapter",
    category: "Architecture",
    question: "What is an adapter?",
    answer:
      "An adapter is an ExportFlow-owned contract wrapper (such as http.fetch.v1 or web.extract.v1) that standardizes inputs, limits, security restrictions, and output structure for an underlying engine. Keeping providers behind adapters means engines can be swapped without breaking agent integrations.",
  },
  {
    id: "why-evidence-matters",
    category: "Reliability",
    question: "Why does source evidence matter?",
    answer:
      "AI systems frequently hallucinate or lose track of where facts came from. Attaching requested URL, resolved final URL, HTTP status, redirect chain, retrieval timestamp, and byte count gives downstream agents and human auditors verifiable provenance for every output.",
  },
  {
    id: "ai-provider-support",
    category: "Integration",
    question: "Does ExportFlow support different AI providers?",
    answer:
      "Yes, by design. ExportFlow is model-agnostic: its task contract, HTTP interface, and normalized JSON envelopes do not depend on any single model vendor or proprietary prompt format.",
  },
  {
    id: "public-availability",
    category: "Status",
    question: "Is the platform publicly available?",
    answer:
      "The bounded REST task API and MCP tool surface are deployed and production-verified for the tested operation paths. Access requires tenant credentials and operation scopes. ExportFlow remains in controlled preview for general customer onboarding: public self-serve registration, paid plans, checkout, and SLA commitments are not open.",
  },
  {
    id: "api-or-mcp",
    category: "Integration",
    question: "Can developers integrate through an API or MCP?",
    answer:
      "Yes. The REST task API and MCP tool surface expose six bounded operations with tenant authorization and operation-specific scopes. REST task status reads require tasks:read. MCP OAuth consent and account onboarding remain controlled preview flows; verify the current capability response before integrating.",
  },
  {
    id: "ssrf-defense",
    category: "Security",
    question: "How does ExportFlow enforce outbound network safety?",
    answer:
      "Outbound requests pass an application-layer egress policy rejecting non-HTTP(S) schemes, IP literals (including alternate encodings), local/internal suffixes, non-default ports, and ExportFlow-owned hostnames, plus manual hop-by-hop redirect revalidation. In Cloudflare Workers, outbound fetches also traverse Cloudflare's outbound proxy.",
  },
  {
    id: "logistics-retired",
    category: "Overview",
    question: "What happened to any earlier logistics or shipment tracking focus?",
    answer:
      "That direction is retired. ExportFlow is focused exclusively on Agent Execution Infrastructure—coordinating deterministic execution engines, bounded policies, and evidence-backed results for AI systems.",
  },
]);
