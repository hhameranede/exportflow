# Extract measured EF Credits pricing — design proposal

**Status:** Measurement capture is implemented on PR #532 as a non-billable foundation; measured pricing remains a design proposal. No EF Credits formula, rate rule, billing flag, or Production state is activated.

## Context and current behavior

The current task lifecycle reserves EF Credits before adapter execution and settles only after immutable output receipts have been written, read back, validated, and bound to the Task's `usage_json.billableOutput` receipt-set digest. Settlement uses a task-scoped idempotency key; partial operations settle only verified successful receipts and release the unused reservation.

Extract currently has two billing shapes:

- Default `successful_document`: one reserved unit for the document, regardless of format or measured parser work.
- Optional `successful_pdf_page`: a 10-page reservation ceiling and a receipt carrying PDF page count (bounded to 1–10).

The PDF receipt table is append-only and task-scoped. Other Extract formats use the generic output receipt, which currently records source digest, HTTP status, and response bytes but not parser-specific work metrics.

### Current PR #532 measurement-capture implementation

- Added `buildExtractMeasurement()` as a deterministic, measurement-only validator. It accepts only successful, non-truncated single-source results with matching final URL, one 2xx HTTP evidence record, bounded source bytes, SHA-256 provenance, known parser identity/version, and parser-specific counters that exactly match parser evidence.
- Supported observed counters are PDF pages/output characters; CSV/TSV data rows/columns; Office output characters and spreadsheet sheet count where exposed. Unsupported or mismatched evidence returns no measurement. No caller-provided counter is trusted.
- Added append-only `task_extract_measurement_receipts` with a task-scoped unique key, strict format/parser/counter/byte constraints, source provenance, and UPDATE/DELETE guards. Shared migration: `migrations/0030_extract_measurement_receipts.sql`; customer-tenant counterpart: `tenant-migrations/0021_extract_measurement_receipts.sql`.
- `task-store` writes the measurement receipt in the same D1 batch as the terminal Task update, then reads back and compares every persisted field. The isolated customer migration Acceptance now checks that the table and both append-only triggers exist and that schema creation creates no measurement rows.
- This is deliberately separate from `task_output_receipts` and `task_extract_output_receipts`. It does not add `workUnits`, change `usage_json.billableOutput`, alter quotes or `settleTaskCredits`, or affect the existing one-`successful_document` default / optional PDF-page billing paths. Invalid parser measurement does not invent a price or bypass the existing document receipt contract.
- Exact-head Worker CI, Usage Metering, and Site UI checks for the latest follow-up commit must complete before this implementation is considered verified. No Production migration, Worker deployment, merge, or ChatGPT submission archive change is authorized by this work.

The parser's resource ceilings are safety controls, not commercial quotas. They must remain independent from the pricing model.

## Goals

1. Price deterministic, measurable parser work rather than caller-provided estimates or output claims.
2. Reserve a safe maximum before network/parser execution; never execute a metered task with an under-sized reservation.
3. Settle only measured, immutable, verified output receipts.
4. Release unused reservation after successful partial measurement; release all on failed/unbillable extraction.
5. Preserve task idempotency, tenant isolation, policy-version pinning, retry/recovery safety, and existing historical receipt compatibility.
6. Keep receipt data minimal: no raw document bytes, extracted content, credentials, or unnecessary personal data.

## Proposed metering contract (v2)

Introduce one versioned unit, tentatively `successful_extract_work_unit_v2`, with a deterministic integer `workUnits` computed by trusted parser code. Do not accept a caller-supplied work-unit count.

Each successful Extract receipt should bind:

- tenant/task/operation and stable receipt ID;
- `meterSchemaVersion` and `pricingPolicyVersion`;
- normalized format and exact parser ID/version;
- source SHA-256, successful HTTP status, and actual input response bytes;
- parser-specific measured counters where applicable:
  - PDF: pages successfully processed;
  - CSV/TSV: the existing parser exposes bounded `rowCount`, `headers` (column count), and `inputBytes`; define whether `rowCount` includes the header before using it in a billing formula.
  - Office: the existing parser exposes `sheetCount`, output `characters`, `truncated`, and parser version. It does **not** currently expose parsed-cell count; do not claim or bill by cells until trusted instrumentation is added. The parser already enforces 1 MiB input, 8 MiB uncompressed bytes, 25,000 table cells, 100,000 XML elements, 65,536 output characters, and a 5-second deadline.
  - HTML/JSON/JSONL/XML/TXT: bounded parser work counter(s), such as parsed nodes/records and output characters;
- final deterministic `workUnits`, computed from those counters by a pure, versioned function.

The receipt is the authoritative measurement. `usage_json.billableOutput` remains only a candidate/manifest containing the receipt IDs, unit code, total work units, count, and canonical receipt-set SHA-256. Settlement must recompute and compare the receipt set and each receipt's measured units; it must never trust the candidate total alone.

### Candidate deterministic formula

Keep the first pricing revision simple and auditable:

`workUnits = baseUnit + byteUnits + parserUnits`

- `baseUnit = 1` for one successfully extracted document.
- `byteUnits = ceil(inputBytes / 65,536)`.
- `parserUnits` is format-specific and derived only from parser-returned counters (for example PDF pages, CSV parsed cells per fixed block, or Office parsed cells per fixed block).

The exact parser-unit divisors and per-format counters are **not approved yet**. Current inspected limits include PDF 1 MiB/10 pages/65,536 output characters/100,000 text items; CSV 256 KiB/1,000 rows/100 columns; and Office 1 MiB compressed input/8 MiB uncompressed/25,000 table cells/100,000 XML elements/65,536 output characters. These are safety ceilings, not proposed prices. Divisors must be calibrated against measured CPU/runtime and Cloudflare Free budgets. Do not infer Office cell counts from output shape. A format without a trustworthy bounded metric should remain on the existing document unit until instrumentation exists.

The formula, counter names, rounding, and meter schema must be versioned. Never silently change the calculation behind an existing unit code.

## Reservation and settlement safety

1. Before execution, derive a conservative maximum `workUnits` from the validated operation contract and parser safety ceilings. Convert that ceiling through the same immutable pricing policy version that will be stored on the reservation.
2. If the format cannot produce a provable upper bound before execution, do not activate v2 metering for that format. Keep the existing unit path rather than reserve an optimistic estimate.
3. Reserve the maximum credits before Fetch/parser work. Enforce the policy rule's `max_units` and the parser's existing byte/page/row/cell/time ceilings.
4. After successful parsing, persist exactly one immutable receipt with the measured counters and `workUnits`. Verify the inserted/read-back row byte-for-byte at the field level.
5. On settlement, re-read all task receipts in bounded keyset batches, validate tenant/task/operation/unit/parser/meter version and counter bounds, recompute each receipt's work units, verify the sorted receipt IDs and SHA-256 set digest, then settle through the existing task-scoped ledger idempotency key.
6. The ledger settles the measured amount and releases the unused reservation. If no valid receipt exists, release the entire reservation. Parser failures, unsupported formats, timeouts, and rejected/truncated outputs are not billable unless a separately reviewed policy explicitly defines otherwise.
7. If receipt persistence or settlement is interrupted, retry finalization from persisted receipts; never refetch or parse again solely to reconstruct a billable receipt. Existing receipt IDs and ledger idempotency keys must make replay a no-op.
8. Reject any measured total above the reservation ceiling before settlement. Do not silently increase the reservation after execution or create a negative balance. The task must fail closed for billing reconciliation and retain an operator-visible error for repair.

## Schema and migration direction

Do not alter the existing `task_extract_output_receipts` contract in place: it is already used by the optional PDF-page path and has append-only triggers.

Prefer a new versioned receipt table (shared and customer-tenant migration parity) for v2, with:

- unique `(tenant_id, task_id, operation)` identity for the single-document Extract task;
- strict CHECK constraints for integer non-negative counters, supported format/parser identifiers, meter version, and bounded `work_units`;
- source digest/status/bytes and immutable billing-candidate status;
- append-only UPDATE/DELETE guards matching existing receipt protections;
- a composite `(tenant_id, task_id, receipt_id)` index for bounded settlement reads;
- foreign key to the tenant-scoped Task row.

The rate-rule allowlist and billing gate must add the new unit only when the migration, receipt verifier, quote path, settlement path, and tests are all ready. Keep the policy DRAFT until a separate explicit pricing approval and activation decision.

## Required tests before implementation can be considered complete

- Golden unit-calculation fixtures for every supported format and parser version.
- Exact boundary tests: zero bytes, 1 byte, 65,536/65,537 bytes, maximum input, maximum pages/rows/cells, and one over each bound.
- Tampered or missing parser metrics, unknown parser versions, inconsistent format, and candidate-vs-receipt mismatch all fail closed.
- Receipt insert/read-back mismatch, duplicate receipt ID, cross-tenant/task receipt, and attempted UPDATE/DELETE are rejected.
- Reservation ceiling is sufficient for every accepted maximum-size fixture; above-ceiling measurement cannot settle or debit.
- Partial settlement releases the unused reservation; failed/unsupported/truncated extraction releases all.
- Retry after receipt insert, interrupted receipt batch, lease expiry, Worker restart, and settlement retry produce one receipt set and one ledger settlement without another upstream fetch.
- Concurrent finalizers and duplicate Task submissions remain idempotent.
- Quote and settlement calculate identical amounts from the same pinned policy version.
- Workerd + D1 acceptance measures CPU/bytes/rows/writes for representative workloads and checks Cloudflare Free resource budgets.

## Rollout sequence

1. Add parser metrics and pure meter-v2 calculation tests without enabling billing.
2. Add the new receipt schema and shared/customer-tenant migration parity.
3. Add receipt persistence/read-back, quote verification, settlement verification, and bounded-read indexes.
4. Run local SQLite tests, Workerd + disposable D1 acceptance, retry/restart/partial-settlement tests, and representative resource measurements.
5. Review the proposed unit formula and rate card separately; keep policy DRAFT.
6. Only after explicit approval, activate a versioned policy and separately approve any required Production migrations/deployment.

## Explicit non-goals

- No change to existing Fetch/Map/Crawl/Research prices.
- No removal or expansion of parser safety ceilings.
- No change to current customer plans, monthly EF grants, top-up prices, or Freemius billing.
- No Production D1 migration, Worker deployment, billing flag change, merge, or ChatGPT submission archive change.
