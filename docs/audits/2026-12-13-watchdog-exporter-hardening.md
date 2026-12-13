# Watchdog exporter and verification hardening · 2026-12-13

## Repository and baseline

Watchdog's `main` started at `d25c0b019cf76487f1f895e58c51a286ba214d08`.
The implementation ends at `b883e1d31325e7945080a423168d594a99b47c91`.
This pass focused on the OTLP worker, SQLite delivery journal and verification
runner. Earlier audits cover HTTP proxy hardening, producer replay, pricing,
backups and the dashboard.

The archived baseline ran `npm test` with Kujo 1.6.0 and Node 26.12.1 on macOS.
It passed 76 checks and skipped the optional Agents SDK integration. The
unchanged exporter conformance suite also passed as a standalone loopback run.
Local receipts and comparison logs are stored under ignored
`tmp/hardening-dec13-*`.

## Findings

| ID | Priority | Area | Evidence and implemented correction |
| --- | --- | --- | --- |
| E01 | P0 | Queue admission and backfill | An individually oversized record counted toward the space needed for admission, causing eviction of fitting records. A permanently unfit first backfill candidate could consume the entire candidate limit. Admission now computes demand from individually fitting records. Backfill applies the byte filter before the candidate limit. |
| E02 | P0 | Collector acknowledgements | The JSON path treated invalid successful responses as delivered. The Protobuf count parser assumed field order and could read beyond the partial-success field boundary. Both encodings now distinguish empty success, zero rejections, partial success and malformed acknowledgements. Malformed acknowledgements are recorded with terminal unknown delivery. |
| E03 | P0 | Worker progress | A malformed local row could stay queued while neighboring rows succeeded. Profile validation returned before expiry and history maintenance. The worker retires malformed and individually oversized rows in the same cycle it sends valid rows. Paused profiles still receive local age and history processing. |
| E04 | P0 | Exporter headers | Operator header mappings could replace worker-owned content framing or introduce two names differing only by case. The worker validates HTTP field names, rejects duplicates and reserves framing and hop-by-hop headers. |
| E05 | P1 | Verification receipts | The test runner wrote its only JSON receipt after the last check. The prior ENOSPC interruption therefore prevented a structured partial receipt. The runner atomically checkpoints completed results and marks interrupted runs incomplete. |

The journal now performs one whole-queue count/byte aggregate per profile on
admission. The previous path performed three aggregate reads, including the
final post-eviction scan. Queue mutation and the admission calculation still
share the caller's transaction. This is a statement-count comparison. Wire
latency, token usage and memory consumption were outside measurement scope.

## Coverage and compatibility

Phases 0–2 reviewed prior audits, canonical sources and root mirrors, operator
configuration, CI and fixture entry points. Phases 3–6 reviewed queue aggregate
work, mapped payload limits, retry amplification and progressive verification
receipts. Export retains payload limits and policy-approved canonical metadata.
Watchdog does not register model tools or construct model prompts. Phases
7–10 reviewed collector envelopes, header configuration, database transaction
ownership, profile pause and queue retirement. Phases 11–16 checked dependency
and asset surfaces, current test discovery, documentation and opportunities to
remove dead code. Phases 17–18 implemented fixes and exercised baseline and
candidate fixtures.

Endpoint paths, canonical telemetry and SQLite schemas, package requirements,
and environment variable names are preserved. Verification receipts retain
their existing fields and gain `complete`, `total` and an optional runner
`error`. Remove any exporter environment mapping for worker-owned framing
headers. An invalid acknowledgement or partial success receives terminal
diagnostics because the collector does not identify which records arrived.

Delivery remains at least once if a worker stops between collector
acknowledgement and local commit, as documented in the exporter contract.
Live collectors and cross-platform local verification were outside this pass.
The previously recorded Kujo streaming response header follow-up belongs to
that runtime and did not require a change here.

## Verification receipt

- `KUJO_BIN=<Kujo 1.6.0> AGENTS_SDK_PATH=<local Agents SDK checkout> npm test`
  passed all 78 checks in the archived candidate at `a51b32b`, including the
  optional Agents SDK integration. The final ProtoJSON compatibility
  refinement was verified separately with the updated exporter conformance
  suite at `b883e1d`.

- `KUJO_BIN=<Kujo 1.6.0> WDG_BACKUP_ENABLED=false node tests/exporter_conformance_suite.js`
  passed with loopback collectors and journal checks for both encodings,
  pending expiry under a paused profile, framing protection and malformed rows.
- `KUJO_BIN=<Kujo 1.6.0> node tests/telemetry_delivery_check.js` and
  `node tests/telemetry_otlp_protobuf_check.js` passed with the same runtime.
- `node tests/verification_receipt_check.js` passed, preserving the first
  result when opening the second log fails and completing on rerun.
- The three updated regression assertions failed against the archived baseline
  for queue displacement, reordered acknowledgement fields and the
  interrupted receipt. The candidate passed them.
- `npm ci --ignore-scripts --no-audit --no-fund`, `npm run typecheck`,
  `npm run build:charts`, `git diff --exit-code -- vendor`, and
  `npm audit --json` passed. The audit reported zero advisories.
- `node scripts/benchmark_profiles.js --fixture --profiles=quick,soak --json-out=tmp/hardening-dec13-benchmark-fixture.json`
  passed the benchmark fixture path.
- `node scripts/sync_compat_entrypoints.js --check`,
  `node tests/docs_link_check.js` and `git diff --check` passed.
