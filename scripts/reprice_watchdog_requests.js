#!/usr/bin/env node

const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const { computeBreakdown, loadOpenRouterCatalog, loadProviderCatalog, normalizeModelId } = require('./pricing_catalog_lib');

const ROOT = path.join(__dirname, '..');
const DEFAULT_DB_PATH = path.join(ROOT, 'data', 'watchdog.db');

function parseArgs(argv) {
	const out = {
		dbPath: process.env.WDG_DB_PATH ? path.resolve(process.env.WDG_DB_PATH) : DEFAULT_DB_PATH,
		providerCatalogPath: process.env.WDG_PROVIDER_PRICING_CATALOG_PATH ? path.resolve(process.env.WDG_PROVIDER_PRICING_CATALOG_PATH) : path.join(ROOT, 'config', 'provider_pricing_catalog.json'),
		catalogPath: process.env.WDG_OPENROUTER_PRICING_CATALOG_PATH ? path.resolve(process.env.WDG_OPENROUTER_PRICING_CATALOG_PATH) : path.join(ROOT, 'config', 'openrouter_pricing_catalog.json'),
		apply: false,
		fromMs: 0,
		untilMs: 0,
		sourceApp: '',
		models: [],
		limit: 5000,
	};

	for (const token of argv) {
		if (token === '--apply') out.apply = true;
		else if (token.startsWith('--db=')) out.dbPath = path.resolve(token.slice('--db='.length));
		else if (token.startsWith('--provider-catalog=')) out.providerCatalogPath = path.resolve(token.slice('--provider-catalog='.length));
		else if (token.startsWith('--catalog=')) out.catalogPath = path.resolve(token.slice('--catalog='.length));
		else if (token.startsWith('--from-ms=')) out.fromMs = Number(token.slice('--from-ms='.length) || 0);
		else if (token.startsWith('--until-ms=')) out.untilMs = Number(token.slice('--until-ms='.length) || 0);
		else if (token.startsWith('--source-app=')) out.sourceApp = token.slice('--source-app='.length).trim();
		else if (token.startsWith('--models=')) out.models = token.slice('--models='.length).split(',').map(normalizeModelId).filter(Boolean);
		else if (token.startsWith('--limit=')) out.limit = Number(token.slice('--limit='.length));
		else fail(`Unknown repricing option: ${token}`);
	}

	return out;
}

function validateArgs(args) {
	if (!Number.isSafeInteger(args.fromMs) || args.fromMs < 0) fail('--from-ms must be a non-negative safe integer.');
	if (!Number.isSafeInteger(args.untilMs) || args.untilMs < 0) fail('--until-ms must be a non-negative safe integer.');
	if (args.fromMs > 0 && args.untilMs > 0 && args.fromMs > args.untilMs) fail('--from-ms must not be greater than --until-ms.');
	if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 25000) fail('--limit must be an integer from 1 to 25000.');
}

function fail(message) {
	console.error(message);
	process.exit(1);
}

function selectRows(db, args) {
	const conditions = ["(pricing_kind IS NULL OR pricing_kind != 'provider_reported')"];
	const params = [];
	if (args.fromMs > 0) {
		conditions.push('CAST(created_at AS INTEGER) >= ?');
		params.push(args.fromMs);
	}
	if (args.untilMs > 0) {
		conditions.push('CAST(created_at AS INTEGER) <= ?');
		params.push(args.untilMs);
	}
	if (args.sourceApp) {
		conditions.push('source_app = ?');
		params.push(args.sourceApp);
	}
	if (args.models.length) {
		conditions.push(`lower(model) IN (${args.models.map(() => '?').join(', ')})`);
		params.push(...args.models);
	}
	return db.prepare(`
		SELECT id, source_app, model, input_tokens, output_tokens,
			cached_input_tokens, cache_write_input_tokens, cost_usd, input_cost_usd, output_cost_usd,
			cached_input_cost_usd, cache_write_input_cost_usd, input_rate_per_million, output_rate_per_million,
			cached_input_rate_per_million, cache_write_input_rate_per_million, pricing_source, pricing_kind, priced_model,
			(SELECT COALESCE(MAX(cached_input_tokens),0) FROM traces WHERE request_dbid = requests.id) AS trace_cached_input_tokens,
			(SELECT COALESCE(MAX(cache_write_input_tokens),0) FROM traces WHERE request_dbid = requests.id) AS trace_cache_write_input_tokens
		FROM requests WHERE ${conditions.join(' AND ')}
		ORDER BY CAST(created_at AS INTEGER), id LIMIT ?
	`).all(...params, args.limit);
}

function buildSelector(args) {
	return {
		from_ms: args.fromMs || 0,
		until_ms: args.untilMs || 0,
		source_app: args.sourceApp || '',
		models: args.models,
		limit: args.limit,
	};
}

function mergeUsage(row) {
	return {
		input_tokens: Number(row.input_tokens || 0),
		output_tokens: Number(row.output_tokens || 0),
		cached_input_tokens: Math.max(Number(row.cached_input_tokens || 0), Number(row.trace_cached_input_tokens || 0)),
		cache_write_input_tokens: Math.max(Number(row.cache_write_input_tokens || 0), Number(row.trace_cache_write_input_tokens || 0))
	};
}

function applyPricing(db, candidates, summary) {
	const { run_id: runId, selector, pricing_sources: sources } = summary;
	const nowMs = String(Date.now());
	db.prepare(`
		INSERT INTO pricing_reprice_runs
			(run_id, dry_run, selector_json, pricing_source, candidate_count, applied_change_count, created_at)
		VALUES (?, 0, ?, ?, ?, ?, ?)
	`).run(runId, JSON.stringify(selector), JSON.stringify(sources), candidates.length, candidates.length, nowMs);
	// These column names come exclusively from the fixed pricing projection below.
	const traceColumns = Object.keys(candidates[0].after).filter(column => column !== 'cost_usd');
	const traceFields = traceColumns.map(column => column + ' = ?').join(', ');
	const updateRequest = db.prepare(`
		UPDATE requests SET cost_usd = ?, cached_input_tokens = ?, cache_write_input_tokens = ?, ${traceFields}
		WHERE id = ?
	`);
	const updateTraces = db.prepare(`
		UPDATE traces SET model = ?, ${traceFields}
		WHERE request_dbid = ? AND (pricing_kind IS NULL OR pricing_kind != 'provider_reported')
	`);
	const audit = db.prepare(`
		INSERT INTO pricing_reprice_changes
			(run_id, request_dbid, trace_id, source_app, model, before_record_json, after_record_json, applied, created_at)
		VALUES (?, ?, '', ?, ?, ?, ?, 1, ?)
	`);
	for (const { row, before, after, breakdown } of candidates) {
		const prices = traceColumns.map(column => after[column]);
		updateRequest.run(after.cost_usd, breakdown.cached_input_tokens, breakdown.cache_write_input_tokens, ...prices, row.id);
		updateTraces.run(row.model, ...prices, row.id);
		const auditBefore = {...before, cached_input_tokens: row.cached_input_tokens, cache_write_input_tokens: row.cache_write_input_tokens};
		const auditAfter = {...after, cached_input_tokens: breakdown.cached_input_tokens, cache_write_input_tokens: breakdown.cache_write_input_tokens};
		audit.run(runId, row.id, row.source_app, row.model, JSON.stringify(auditBefore), JSON.stringify(auditAfter), nowMs);
	}
}

function main() {
	const args = parseArgs(process.argv.slice(2));
	validateArgs(args);
	if (!fs.existsSync(args.dbPath)) fail(`Watchdog DB not found: ${args.dbPath}`);
	if (!fs.existsSync(args.providerCatalogPath)) fail(`Provider pricing catalog not found: ${args.providerCatalogPath}`);
	if (!fs.existsSync(args.catalogPath)) fail(`Pricing catalog not found: ${args.catalogPath}`);
	if (!(args.fromMs > 0 || args.untilMs > 0 || args.sourceApp || args.models.length > 0)) {
		fail('Pass at least one bounded selector: --from-ms, --until-ms, --source-app, or --models.');
	}

	const providerCatalog = loadProviderCatalog(args.providerCatalogPath);
	const catalog = loadOpenRouterCatalog(args.catalogPath);
	const db = new DatabaseSync(args.dbPath, {readOnly: !args.apply});
	try {
		db.exec('PRAGMA busy_timeout = 5000');
		// Hold the write reservation from candidate selection through audit commit.
		if (args.apply) db.exec('BEGIN IMMEDIATE');
		const summary = reprice(db, args, providerCatalog, catalog);
		if (args.apply) db.exec('COMMIT');
		console.log(JSON.stringify(summary, null, 2));
	} finally {
		// Closing a connection with an open transaction rolls back its writes.
		db.close();
	}
}

function reprice(db, args, providerCatalog, catalog) {
	const rows = selectRows(db, args);
	const runId = `reprice-${Date.now()}-${randomUUID()}`;
	const selector = buildSelector(args);
	const candidates = [];
	for (const row of rows) {
		const before = {
			cost_usd: Number(row.cost_usd || 0),
			input_cost_usd: Number(row.input_cost_usd || 0),
			output_cost_usd: Number(row.output_cost_usd || 0),
			cached_input_cost_usd: Number(row.cached_input_cost_usd || 0),
			cache_write_input_cost_usd: Number(row.cache_write_input_cost_usd || 0),
			input_rate_per_million: Number(row.input_rate_per_million || 0),
			output_rate_per_million: Number(row.output_rate_per_million || 0),
			cached_input_rate_per_million: Number(row.cached_input_rate_per_million || 0),
			cache_write_input_rate_per_million: Number(row.cache_write_input_rate_per_million || 0),
			pricing_source: String(row.pricing_source || ''),
			pricing_kind: String(row.pricing_kind || ''),
			priced_model: String(row.priced_model || '')
		};
		const usage = mergeUsage(row);
		const breakdown = computeBreakdown(row.model, usage, { providerCatalog, openrouterCatalog: catalog });
		const after = {
			cost_usd: breakdown.total_cost_usd,
			input_cost_usd: breakdown.input_cost_usd,
			output_cost_usd: breakdown.output_cost_usd,
			cached_input_cost_usd: breakdown.cached_input_cost_usd,
			cache_write_input_cost_usd: breakdown.cache_write_input_cost_usd,
			input_rate_per_million: breakdown.input_rate_per_million,
			output_rate_per_million: breakdown.output_rate_per_million,
			cached_input_rate_per_million: breakdown.cached_input_rate_per_million,
			cache_write_input_rate_per_million: breakdown.cache_write_input_rate_per_million,
			pricing_source: breakdown.pricing_source,
			pricing_kind: breakdown.pricing_kind,
			priced_model: breakdown.priced_model
		};
		if (JSON.stringify(before) !== JSON.stringify(after) ||
			row.cached_input_tokens !== breakdown.cached_input_tokens ||
			row.cache_write_input_tokens !== breakdown.cache_write_input_tokens) {
			candidates.push({row, before, after, breakdown});
		}
	}

	const summary = {
		run_id: runId,
		dry_run: !args.apply,
		db_path: args.dbPath,
		provider_catalog_path: args.providerCatalogPath,
		catalog_path: args.catalogPath,
		provider_catalog_id: providerCatalog.catalog_id || '',
		catalog_id: catalog.catalog_id || '',
		selector,
		scanned_rows: rows.length,
		candidate_rows: candidates.length,
		changed_request_ids: candidates.map(({row}) => row.id),
	};
	const pricingSources = [...new Set(candidates.map(row => String(row.breakdown.pricing_source || '')).filter(Boolean))].sort();
	summary.pricing_sources = pricingSources;

	if (args.apply && candidates.length) applyPricing(db, candidates, summary);
	return summary;
}

main();
