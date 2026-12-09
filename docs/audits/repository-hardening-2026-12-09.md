# Watchdog repository hardening

Watchdog exposes local AI telemetry and an observability dashboard. This pass targeted the dashboard test harness. Baseline was `main` at `ab44af5b4d6f4aae3350f3f0eba4666ef1dc4d7e` and the verified code commit is `dcac38276d91e0856f113bafaba6e55f235868a4`. Verification used Kujo 1.10.0, Node.js 26.12.1 and the npm lockfile.

| ID | Priority | Area | Finding | Status |
| --- | --- | --- | --- | --- |
| WD-01 | P2 | Test reliability | The VM harness attempted to remove startup with a regex that did not account for icon hydration. The resulting stray refresh raced with the fake fetch used by the non-JSON response test. The suite printed a backup API 404 and still reported PASS. | Fixed |

The harness now evaluates helpers before the explicit startup boundary and asserts no fetch was made as part of fixture construction. The deliberate error fixture and backup rendering checks still run. The server, dashboard assets, API, persistence, env settings, scheduling and production behavior are unchanged. No cross-repository change or performance measurement is required.

| Command | Result |
| --- | --- |
| `node tests/frontend_contract_suite.js` | Before: exit 0 with stray /api/admin/backups error. After: passed with only the expected result. |
| `node tests/connected_sources_frontend_contract_check.js` | Passed before and after. |
| `WDG_VERIFICATION_DIR=tmp/hardening-2026-12-09 npm test` | 75 passed, 0 failed, 1 optional external Agents SDK check skipped. |
| `npm ci --ignore-scripts --no-audit --no-fund`, `npm run typecheck`, `npm run build:charts` | Passed. Chart assets matched tracked files. |
| `git diff --check` | Passed. |
