# Telemetry exporters

Watchdog exports policy-approved canonical telemetry through a bounded SQLite delivery journal. Canonical ingestion commits accepted records and their configured delivery references in one SQLite transaction. Ingestion only enqueues local references; remote latency and outages do not sit on the model/proxy request path. `export_worker.kujo` maps and sends due deliveries. Run it once from a scheduler or with `--watch` under a local supervisor.

Copy `config/exporters.example.json` to an operator-owned path and set `WDG_EXPORTERS_CONFIG_PATH`. A profile has an independent ID, endpoint, mapping profile, retry state, and delivery row. Up to 16 enabled OTLP/HTTP profiles may run together. Watchdog supports OTLP/HTTP JSON and Protobuf; direct it to an OpenTelemetry Collector or a destination’s documented OTLP endpoint.

Supported mapping profiles:

- `otel.base.v1`: structural Watchdog attributes only.
- `otel.genai.v1`: pinned GenAI usage/provider/model projection plus namespaced Watchdog semantics.
- `openinference.v1`: the same OTLP transport plus OpenInference span kinds for model, agent, tool, retrieval, evaluation, and chain-like workflow spans.

Grafana/Tempo, Datadog, Honeycomb, New Relic, Elastic, SigNoz, Jaeger, Zipkin, and custom collectors should use OTLP. Langfuse should initially use its OTLP endpoint and `otel.genai.v1`. Phoenix should initially use `openinference.v1`. Watchdog does not ship dedicated trace transports for these destinations.

## Credentials and endpoints

Committed profiles contain environment-variable names, never credential values:

```json
{
  "id": "production-collector",
  "type": "otlp_http",
  "endpoint": "https://collector.example.com/v1/traces",
  "mapping_profile": "otel.genai.v1",
  "headers_from_env": {"Authorization": "WATCHDOG_OTLP_AUTH"}
}
```

HTTPS is mandatory except for explicit loopback HTTP (`127.0.0.1`, `localhost`, or `[::1]`). User-info, query strings, and fragments are rejected. The worker never forwards source request credentials and does not print resolved header values.

Redirects are disabled, response bodies are capped at 64 KiB, and remote HTTPS profiles default to Kujo's DNS-pinned `deny_private` destination policy. This blocks private, loopback, link-local, multicast, and unspecified DNS answers. Set `allow_private_network: true` only for an operator-controlled internal collector; loopback HTTP collectors are recognized explicitly. Transport and content framing headers are owned by the worker. Header
mappings reject hop-by-hop headers, Host, cookies, content type and encoding,
content length, and case-insensitive duplicates.

## Delivery semantics

A file-backed database has one exporter worker at a time. Watchdog takes a write reservation in the separate SQLite file `<database>.watchdog-export.lock` beside the resolved telemetry database. A second invocation exits with a lock error and can be retried by its supervisor. Use one scheduler or one `--watch` process per database. Keep the lock file in place while workers run. A process exit releases the lock.

A collector response and its journal updates are committed as one SQLite transaction after network I/O. An interruption between the response and the local commit can still cause replay, so delivery remains at least once. Queue eviction during a request remains terminal in the journal.


- `2xx`: an empty response or a valid acknowledgement with zero rejected spans
  marks the batch sent. An unparseable acknowledgement is terminal with an
  unknown delivery outcome, like a partial success without record identities.
  JSON acknowledgements accept unset fields and numeric count forms from
  [ProtoJSON](https://protobuf.dev/programming-guides/json/).
- network errors, timeouts, `408`, `429`, and `5xx`: retry with capped exponential jitter; integer `Retry-After` is honored up to five minutes.
- `401/403`: pause the profile to prevent credential hammering.
- other `4xx`: dead-letter with bounded reason and payload hash.
- attempt limit: dead-letter.
- OTLP partial success with rejected spans: terminal dead-letter metadata records the affected batch. The collector gives a rejected count, so each record’s delivery outcome is unknown. The [OTLP/HTTP specification](https://opentelemetry.io/docs/specs/otlp/#partial-success-1) prohibits replaying this batch.
- queue capacity: the oldest pending/retry deliveries make room for fitting
  incoming records. A record larger than the full byte budget is dropped
  without displacing fitting records. Backfill skips records larger than
  available capacity before applying its candidate limit.
- queue age: pending/retry rows older than the profile bound become `dropped`
  during each worker cycle, including when a profile is paused for invalid
  config or missing credentials.
- terminal history ages out independently of canonical telemetry. Dead letters
  also have a count bound. Malformed local queue records and records whose
  mapped payload exceeds the transport cap leave the queue even when a valid
  batch can be delivered in the same cycle.

Defaults are 50,000 pending/retry records per profile, a seven-day queue age, seven-day terminal history, 10,000 dead letters, 256 records or 512 KiB per request, ten attempts, and a 10-second request timeout. The request cap applies to the encoded JSON or Protobuf bytes before compression. The mapper preserves RFC 3339 offsets and fractional seconds from canonical records. Intake and backfill commit their capacity checks and journal writes under SQLite’s write lock. Global caps are enforced. `GET /api/telemetry/v2/export-status` exposes queue/profile health, and the local dashboard renders it without requiring a remote destination. Optional exporter failure never fails proxy forwarding. `/api/admin/prune` covers canonical records and terminal exporter history in addition to the legacy tables; pending/retry delivery rows remain protected until delivery policy drops or sends them.

The worker maps repository records through a pure exporter contract and receives no raw source payload. Content removed by Watchdog policy cannot be reconstructed by a mapping profile.
