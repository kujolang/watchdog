# Watchdog maintenance hardening · 2026-12-12

Watchdog on `main` started at `aec1465f96aec315024f981181db8643749b5e3e`.
The verified code ends at `3f8611a44e7b52712f074210c1909f3e08110708`.
This pass focused on historical repricing, pricing catalog publication,
JSONL replay and the Claude Code command hook. Earlier reports cover the
proxy and browser trust boundaries, SQLite backup paths and delivery queues.

## Findings

| ID | Priority | Area | Finding and evidence | Action and status |
| --- | --- | --- | --- | --- |
| M01 | P0 | Historical repricing | The tool read estimates and later wrote through a separate SQLite subprocess. One 1,200-row fixture exceeded the operating system's argument limit. The old trace update also replaced provider-reported pricing on traces attached to estimated requests. | Fixed. A read-only dry run and a reserved write transaction use bound parameters through Node's SQLite driver. Estimated requests, eligible traces and the audit commit together. Equal timestamps are ordered by ID. Audit records include changes to cached-token counts. |
| M02 | P0 | Catalog refresh | The fetch had no response budget or deadline and publication overwrote the catalog in place. Rate validation admitted values that cannot become finite per-million rates. | Fixed. Cap the response at 16 MiB and 30 seconds. Validate before writing and publish from a temporary sibling with an atomic rename. |
| M03 | P0 | JSONL replay | The server wrote each line before validating subsequent lines, so malformed or oversized-in-count documents could leave a committed prefix. | Fixed for input validation. Validate the complete bounded request and policy-approved canonical shapes before persistence. Keep existing per-line storage semantics for database conflicts and document them. |
| M04 | P0 | Claude Code entry point | The adapter compared a raw filesystem path with an encoded module URL. Direct CLI invocation could silently do nothing when the checkout path contained spaces. | Fixed. Use Node's entry-point marker and test a copied installation with spaces. |
| M05 | P1 | Trace joins during repricing | SQLite scanned the trace table for each selected request. The new apply transaction holds its writer reservation across this query. | Fixed. Schema initialization adds an index on `traces.request_dbid`. The migration suite checks that startup recreates it on an existing database. |

## Coverage and compatibility

Phases 0–2 reviewed repository history, previous audits, compatibility
mirrors, CLI entry points and their tests. Phases 3–6 reviewed subprocess I/O,
response bytes, JSONL replay amplification, adapter projection and verification
output. The adapter keeps metadata-only projection and supplies no model tools
or prompts. Phases 7–10 reviewed transactional failures, storage boundaries,
external catalog input, concurrent readers and replay identity. Phases 11–16
checked Node engine versions, asset reproducibility, existing CI discovery,
affected docs and downstream surfaces. Phases 17–18 added targeted regressions
and retained baseline and follow-up logs under ignored `tmp/hardening-dec12-*`.

Watchdog retains its route names, telemetry schemas, SQLite column schemas,
catalog format and config variables. Repricing uses the supported Node
runtime, reports unknown options, and treats run identifiers as opaque strings.
Before/after audit JSON gains cached-token counts. JSONL replay validation
returns the existing error statuses. The Claude hook keeps its fail-open
behavior. The scope includes no dependency or lockfile changes.

## Verification

Node 26.12.1 and Kujo 1.6.0 were used for local tests. The previous security
pass's [hosted Linux workflow](https://github.com/kujolang/watchdog/actions/runs/48459045775)
completed successfully. Local baseline and candidate `npm test` runs used
separate archived checkouts. The baseline logged 64 passes and seven
failures before the runner stopped. The candidate logged 44 passes and
two failed checks, including the same Agents SDK loopback failure, before
`ENOSPC` stopped receipt creation. The rate-limit eviction check produced
an empty log during the disk failure. Full Linux verification for the
final implementation runs in
[Watchdog CI](https://github.com/kujolang/watchdog/actions/runs/49018757499).
The focused migration suite passed with the final index code and its
existing-database regression assertion.


- `node tests/reprice_workflow_check.js` passed, including transaction
  rollback after a late audit insert failure, idempotent retry, preservation
  of provider-reported trace pricing and the 1,200-row apply.
- The matched 1,200-row comparison used identical isolated SQLite fixtures
  on macOS. The original CLI exited 1 with `E2BIG` and wrote zero audit
  changes. The updated CLI exited 0 and wrote 1,200 audit changes.
  A second fixture timed only the two cached-token lookups on an
  in-memory database with 20,000 traces and 1,200 selected requests.
  After one warmup per variant, median time was 9,731 ms without the index
  and 5.86 ms with it. The three samples ranged from 6,160 to 11,306 ms
  and 4.50 to 58.38 ms respectively, under variable host load. Both
  returned 1,200 rows with checksum 17,972. The query plan showed indexed
  searches after the change. These timings exclude SQLite startup,
  index construction and the apply transaction.
- `node tests/pricing_refresh_publication_check.mjs` and
  `node tests/openrouter_pricing_catalog_check.js` passed. Refresh was tested
  with loopback fixtures, including an oversized response and recovery.
- `KUJO_BIN=<Kujo 1.6.0> WDG_BACKUP_ENABLED=false node tests/telemetry_v2_api_suite.js`
  passed, including malformed JSON, an invalid canonical record, and
  101-line input with a valid leading record. Running the new assertion
  against the archived baseline confirmed that an invalid second line
  previously left the first one committed.
- `node tests/claude_code_adapter_suite.mjs` passed on supported Node 22,
  24 and 26 installations.
- `npm ci --ignore-scripts --no-audit --no-fund`, `npm run typecheck`,
  `npm run build:charts`, and `git diff --exit-code -- vendor` passed.
  `npm audit --json` reported zero advisories.
- `node scripts/sync_compat_entrypoints.js --check`,
  `node tests/docs_link_check.js`, and `git diff --check` passed.

## Remaining work

JSONL still applies valid lines individually. A conflict with persisted data
can leave earlier valid lines applied, and exact replays remain idempotent.
The previous Kujo runtime streaming-header follow-up remains tracked separately.
Live providers and non-macOS local runtimes were outside this pass's validation.
