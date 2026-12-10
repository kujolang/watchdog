# Watchdog security hardening · 2026-12-09

## Repository and baseline

Watchdog proxies OpenAI-compatible HTTP, ingests and exports AI telemetry, and
stores operational data in SQLite. This audit began at
`ab44af5b4d6f4aae3350f3f0eba4666ef1dc4d7e` on `main`. The implementation
was rebased onto `929f2d5aba82843f2adf93ca3f4122a2c0662d83` and ends at
`6b73e6a07f246893cdac50d92f574526b5f70d31`. This report follows that
implementation. The November audit reports document prior runs.

The baseline and targeted HTTP checks used CI's Kujo 1.6.0 release with
Node.js 26.12.1 on macOS. Dashboard compilation, typechecking, asset comparison,
and the npm advisory check passed. Baseline `npm test` encountered startup
deadlines, loopback delivery timeouts, and benchmark failures on this host.
Disk exhaustion affected an earlier attempt. Local logs are under
`tmp/security-*`. Performance, resource, and token effects were outside the
measurement scope.

## Findings and changes

| ID | Priority | Boundary | Evidence and root cause | Implemented protection |
|---|---|---|---|---|
| W01 | P0 | Browser to local service | API and proxy route guards accepted browser-supplied origins and Host values under the local profile. | Reject cross-origin browser calls at shared API and proxy entry points. Require loopback Host values for local loopback listeners. Same-origin dashboard and non-browser requests remain supported. |
| W02 | P0 | API to provider configuration | Connected Sources could change credential-bearing routing and select a server environment variable. | Require operator opt-in and API token authentication for profile edits. Permit passthrough profiles only, keep credential-bearing profiles operator-managed, and apply pinned DNS and private-address filtering to API-managed HTTPS requests. |
| W03 | P0 | Provider to browser | The buffered response preserved upstream media types and the incremental response inherited upstream headers. | Apply a sandbox and same-origin resource policy to both paths. Override browser state and navigation directives on streams while forwarding body chunks incrementally. |
| W04 | P0 | Proxy authorization and accounting | Proxy exemptions applied across methods, credential filtering covered only the active proxy token, and production rate limits trusted caller-chosen headers. Config summaries could echo URL credential components. | Limit exemptions to exact GET paths, strip both service bearer credentials before passthrough, require distinct production tokens, group production quotas by the TCP peer, and suppress sensitive URL components in diagnostics. |
| W05 | P0 | Backup filesystem and helper | API settings selected a destination and deletion accepted stored receipt paths. The helper opened result files without exclusive creation. | Select the destination at startup, restrict deletion to generated files in that folder, derive checksum paths, reject backup destination aliases to the database directory, and reserve a unique result file before backup work. |
| W06 | P0 | JavaScript spool | Durable queues shared an origin-based directory across credentials. Replay sent parsed disk records directly. | Scope the queue to endpoint and credential identity, and apply the client metadata projection and byte limit again before network delivery. |

## Coverage

| Checklist phases | Review evidence |
|---|---|
| 0–2 | Traced root and canonical entrypoints, shared modules, HTTP contracts, dashboard, adapters, package configuration, prior audits and CI. |
| 3–4 | Reviewed request, response, decompression, parser, queue, exporter retry and backup staging bounds. Preserved incremental proxy streaming. |
| 5–6 | Reviewed model-facing telemetry capture, producer replay, exporter retries, dashboard drill-down and bounded export. Watchdog supplies no model-facing tools or prompts. |
| 7–10 | Reviewed auth, upstream credential flow, browser origin, config file mutation and locking, tenant/project query scope, SQLite boundaries, transport errors, backup paths and receipt failures. |
| 11–14 | Checked the lockfile and generated assets, existing auth/rate-limit CI, targeted regression fixtures and deployment documentation. |
| 15–16 | Preserved CLI surfaces, runtime mirrors and compatibility entrypoints. Kept efficiency cleanup outside the security scope. |
| 17–18 | Updated implementation and focused fixtures for the boundaries above. Recorded verification limits below. |

## Compatibility and operational changes

Routes, CLI arguments, SQLite schemas, and telemetry wire versions are
preserved. API-managed proxy edits require `WDG_ALLOW_PROXY_PROFILE_EDITS=true`
and a token-protected API. Operators manage provider credentials in the private
config. Preserve the browser-facing Host header at production reverse proxies.
A production reverse proxy shares a Watchdog quota per TCP peer and can apply
per-client limits at the edge.

Set `WDG_BACKUP_DIR` to the previous custom destination before upgrading if the
path was entered in an older dashboard. Use the real directory path for a
synced folder. Existing backup history remains readable, and deletion operates
on files in the current configured directory. Review older spool queues before
recovering them with the original authorization context.

## Remaining work

- **P1, Kujo runtime** — Incremental HTTP responses need a header replacement
  or allowlist primitive to match Watchdog's buffered proxy policy. The pinned
  runtime exposes additive header APIs. Watchdog overrides known browser
  directives and preserves incremental delivery.
- **Needs more evidence** — Platform behavior beyond the local macOS fixtures,
  and hosted provider and collector behavior, remain outside this verification.
- **Out of scope** — Independent tenant authorization is a deployment model
  change. Current tenant/project filters operate within a single operator's API
  permissions.

## Verification

- `npm ci --ignore-scripts`, `npm run build:charts`, `npm run typecheck`,
  `git diff --exit-code -- vendor`, and `npm audit --json` passed.
- `node scripts/sync_compat_entrypoints.js --check`, `git diff --check`,
  `node tests/docs_link_check.js`, and the dashboard contract and XSS checks
  passed.
- `node tests/backup_script_check.js` and
  `node tests/shared_client_lifecycle_check.mjs` passed.
- With `KUJO_BIN` pointing to 1.6.0, isolated reruns of
  `node tests/api_auth_mode_check.js`, `node tests/backup_api_check.js`, and
  `node tests/proxy_authz_mode_check.js` passed during implementation after
  extending fixture startup deadlines in the ignored test copy.
  The shared-client and Agents SDK loopback suites also passed with longer
  fixture transport deadlines. Repository deadlines were kept.
- The full `npm test` run did not establish a clean end-to-end result.
  Baseline and implementation attempts had readiness and timing failures.
  A subsequent run after the host restart logged 38 passes and two failed
  checks before disk exhaustion stopped the runner. The proxy integration
  fixture could not write its configuration. The direct config visibility
  check passed separately.
- After the restart, the suite passed API auth and the backup API with the
  repository deadlines. Direct runs of
  `node tests/connected_sources_management_suite.js`,
  `node tests/production_startup_guard_check.js`,
  `node tests/proxy_stream_timing_suite.js`, and
  `node tests/proxy_config_visibility_check.js` passed with Kujo 1.6.0.
  The first two used the isolated harness with a longer startup deadline.
- Hosted Linux verification runs in
  [Watchdog CI](https://github.com/kujolang/watchdog/actions/runs/48459045775).
