# Telemetry summary index performance

The observability endpoint sorts by logical request, attempt with nulls last, effective start time, and ingest ID. The previous index covered only the first term of that order. SQLite sorted the remaining terms in a temporary B-tree. The replacement index covers the complete order. Startup creates the replacement before dropping the superseded index, so existing telemetry rows and the query contract are preserved.

The paired profile used the production table and index definitions with 60,000 fixture records and a 3,200-row limit. All returned rows and their order matched. Unfiltered median query time dropped from 52.24 ms to 14.04 ms. The application-filtered median went from 32.86 ms to 33.90 ms, and the 60,000-row insertion median went from 1,968.55 ms to 2,027.20 ms. The result favors the unfiltered dashboard view at the measured insertion cost.

The canonical query benchmark now verifies that SQLite uses the replacement index and avoids the temporary sort. The telemetry API and proxy integration fixtures passed with the replacement schema.
