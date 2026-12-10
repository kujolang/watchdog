# Connected Sources

The dashboard **Sources** tab is Watchdog's inbound source-management view. It
merges observed, policy-approved telemetry with operator-owned registrations
and existing OpenAI-compatible proxy profiles. Exporter destinations remain in
the separate Exporters view.

## Truth and identity model

Source status is derived only from local configuration and accepted telemetry:

- `active`: the latest matching observation falls within the past five minutes. Watchdog compares canonical timestamps by instant, including their UTC offsets;
- `stale`: a matching record exists, but not in the active window;
- `pending`: configured or registered without matching accepted telemetry;
- `disabled`: the local configuration is disabled;
- `error`: reserved for a persisted, bounded Watchdog admission or configuration failure.

Every row includes the evidence text and observation time used for its status.
Watchdog never pings a producer or upstream provider to manufacture health.
Registrations merge only on exact producer, source-application, or proxy-profile
identifiers. Display-name similarity is never a merge key.

The public source ID is `src_` plus a bounded SHA-256-derived identifier. It
does not expose credentials, paths, tenant identifiers, or raw user values.
Canonical telemetry and legacy tables remain unchanged; the panel is a read
model over those stores.

## Registry ownership and writes

Operator metadata uses `watchdog.sources.v1` in `watchdog_sources.json`, or the
server-controlled path in `WDG_SOURCES_CONFIG_PATH`. Request bodies cannot
select a path. The registry contains display/setup metadata, exact identifiers,
enabled/archive state, non-secret options, and timestamps only.

Writes require normal Watchdog API authentication, validate bounded allowlisted
fields, reject secret-bearing and policy-owned fields, use atomic replacement,
and set the file to mode `0600`. Existing registry and proxy-config symlinks or
non-regular files are refused. Mutations use the returned registry revision for
optimistic conflict protection. Watchdog serializes revision checks and writes
across server processes through an advisory lock beside each configuration file.
The lock file ends in `.watchdog-config.lock` and should remain in place while
Watchdog is running. A busy lock returns HTTP 503. Use the API to coordinate
writes across instances. A malformed file is reported and preserved.
Mutations that would exceed the 256 KiB UTF-8 file limit return HTTP 400.

Deleting a registration removes metadata only. The request must acknowledge
`retain_historical_telemetry: true`; telemetry stays subject to normal retention.

Proxy-profile changes through the API require operator opt-in with
`WDG_ALLOW_PROXY_PROFILE_EDITS=true` and token-protected API access. Enable this
only when API token holders
are trusted to choose where proxied requests and client-supplied credentials
are sent. API-managed profiles use passthrough authentication. HTTPS targets
use private-address filtering and pinned DNS. Explicit loopback HTTP is
supported for local providers. Default and credential-bearing profiles are
read-only in the API. Set their upstream URL and credentials in the
operator-owned `watchdog_proxy_config.json`.

Profile writes are atomic and private and preserve unknown valid profile fields.
Changes apply to new requests without restarting Watchdog. In-flight requests
keep the configuration snapshot they started with.

## API

All routes use the independently versioned `watchdog.sources-panel.v1` contract:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/sources` | Bounded, merged inventory and status summary |
| `GET` | `/api/sources/:id` | Safe source detail and bounded evidence |
| `GET` | `/api/sources/setup-templates` | Checked-in non-secret setup guidance |
| `POST` | `/api/sources` | Create a registration or named proxy profile |
| `PATCH` | `/api/sources/:id` | Update allowlisted registration metadata using a revision |
| `DELETE` | `/api/sources/:id` | Remove a registration after retention acknowledgement |
| `POST` | `/api/sources/:id/verify` | Query accepted local telemetry only |
| `POST` | `/api/sources/verify` | Compatibility action route for local verification |
| `POST` | `/api/sources/update` | Compatibility action route for metadata updates |
| `POST` | `/api/sources/delete` | Compatibility action route for metadata deletion |
| `POST` | `/api/sources/proxy/update` | Update a non-default named proxy profile |
| `POST` | `/api/sources/proxy/delete` | Remove a non-default named proxy profile reference |

Tenant/project query parameters scope legacy and proxy observations exactly as
they do in existing dashboard queries. Registrations are operator configuration
inside Watchdog's documented single-operator trust boundary; they do not grant
access to another tenant or project.

## Rollback

Restore the prior private registry or proxy configuration. Named proxy-profile
changes apply to new requests; restarting Watchdog is optional. Removing
`watchdog_sources.json` removes only operator registrations.
It does not modify the database. Never replace the telemetry database as part
of Connected Sources rollback.
