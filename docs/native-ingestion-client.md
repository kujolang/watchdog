# Shared native telemetry client

`clients/javascript/watchdog-telemetry.mjs` is the reference producer client for JavaScript hosts and adapters. It submits `watchdog.telemetry.v2` batches to `/telemetry/v2/batches` and provides a bounded atomic local spool when Watchdog is unavailable.

The client is deliberately not an instrumentation SDK. Producers own lifecycle hooks and map them through the versioned ingestion-adapter contract. The client owns only endpoint validation, timeout, authenticated delivery, metadata-only enforcement, private spool files, replay, and byte/file/age bounds.

Content is removed before network or disk by default. The spool directory uses a digest of the endpoint and credential identity. Raw credentials are held in memory. Spool directories are mode `0700`; batch files are atomically published with mode `0600`. The spool removes expired batches and evicts the oldest queued batches to make room for a new batch. An individual batch larger than the configured byte budget fails submission before evicting existing batches. The client rejects batches over 512 KiB of UTF-8 JSON before sending them. Replay reads only owned regular batch files, discards oversized or malformed entries, and reports storage I/O errors. It reapplies metadata-only projection to
persisted batches before sending them.

Changing credentials selects a different queue. Earlier origin-only spool
folders and queues for previous credentials remain on disk. Recover them only
after verifying their intended destination and submitting their batches with
the original authorization context.

HTTP is allowed only to explicit loopback; remote endpoints require HTTPS. Redirects are not followed. Retryable network, timeout, `408`, `429`, `5xx`, and authentication failures remain spooled. Permanent malformed-request failures are dropped because replay cannot repair them; Watchdog's local audit and producer diagnostics should surface the rejection.

This reference implementation is suitable for Pi and JavaScript host adapters. Kujo-native systems should implement the same fixtures and wire contract rather than shelling out to JavaScript or injecting telemetry into model context.

Concurrent `flush()` calls on one client share one replay operation. Independent
processes/clients must use separate spool directories or coordinate externally;
the spool is an at-least-once delivery mechanism, not a cross-process lease.
The client needs only HTTP status and cancels unread response bodies immediately.
Metadata projection removes content before cloning, so discarded content does not
produce duplicate temporary copies. `node scripts/benchmark_client.mjs` measures
this CPU path with fixed fixtures and no network or disk writes.
