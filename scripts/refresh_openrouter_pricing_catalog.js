#!/usr/bin/env node

const { randomUUID } = require('node:crypto');
const fs = require('fs');
const path = require('path');
const { normalizeModelId } = require('./openrouter_pricing_lib');

const ROOT = path.join(__dirname, '..');
const ALIAS_PATH = path.join(ROOT, 'config', 'openrouter_pricing_aliases.json');
const DEFAULT_OUTPUT_PATH = path.join(ROOT, 'config', 'openrouter_pricing_catalog.json');
const SOURCE_URL = 'https://openrouter.ai/api/v1/models';

function parseArgs(argv) {
	const out = { output: DEFAULT_OUTPUT_PATH, sourceUrl: SOURCE_URL };
	for (let i = 0; i < argv.length; i += 1) {
		const token = String(argv[i] || '');
		if (token.startsWith('--output=')) out.output = path.resolve(token.slice('--output='.length));
		if (token.startsWith('--source-url=')) out.sourceUrl = token.slice('--source-url='.length).trim() || SOURCE_URL;
	}
	return out;
}

function readJson(filePath) {
	return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

async function fetchJson(url) {
	const response = await fetch(url, {
		headers: { Accept: 'application/json' },
		signal: AbortSignal.timeout(30000),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`OpenRouter catalog request failed with HTTP ${response.status}`);
	}
	const maxBytes = 16 * 1024 * 1024;
	const chunks = [];
	let bytes = 0;
	for await (const chunk of response.body) {
		bytes += chunk.length;
		if (bytes > maxBytes) throw new Error('OpenRouter catalog response exceeds 16 MiB');
		chunks.push(chunk);
	}
	return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
}

function toRatePerMillion(value) {
	const parsed = Number(value);
	if (!hasNonNegativeRate(value)) return 0;
	return Number((parsed * 1e6).toFixed(6));
}

function hasNonNegativeRate(value) {
	if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return false;
	const parsed = Number(value);
	return Number.isFinite(parsed * 1e6) && parsed >= 0;
}

function buildModelEntry(model, pricingSource) {
	const pricing = model && model.pricing && typeof model.pricing === 'object' ? model.pricing : {};
	const hasBasePricing = hasNonNegativeRate(pricing.prompt) && hasNonNegativeRate(pricing.completion);
	return {
		model_id: normalizeModelId(model.id),
		canonical_slug: String(model.canonical_slug || ''),
		display_name: String(model.name || ''),
		priced_model: normalizeModelId(model.id),
		pricing_source: pricingSource,
		has_pricing: Boolean(hasBasePricing),
		input_rate_per_million: hasBasePricing ? toRatePerMillion(pricing.prompt) : 0,
		output_rate_per_million: hasBasePricing ? toRatePerMillion(pricing.completion) : 0,
		cached_input_rate_per_million: hasBasePricing ? toRatePerMillion(pricing.input_cache_read) : 0,
		cache_write_input_rate_per_million: hasBasePricing ? toRatePerMillion(pricing.input_cache_write) : 0
	};
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const aliasConfig = readJson(ALIAS_PATH);
	const raw = await fetchJson(args.sourceUrl);
	if (!Array.isArray(raw?.data) || raw.data.length === 0) throw new Error('OpenRouter catalog contains no models');
	const refreshedAt = new Date().toISOString();
	const catalogDate = refreshedAt.slice(0, 10);
	const pricingSource = `openrouter-public-catalog:${catalogDate}`;
	const models = Object.create(null);

	for (const model of raw.data) {
		if (typeof model?.id !== 'string') continue;
		const key = normalizeModelId(model.id);
		if (key) models[key] = buildModelEntry(model, pricingSource);
	}

	if (Object.keys(models).length === 0) throw new Error('OpenRouter catalog contains no valid model IDs');
	const aliases = Object.create(null);
	for (const [aliasId, targetId] of Object.entries((aliasConfig && aliasConfig.aliases) || {})) {
		const aliasKey = normalizeModelId(aliasId);
		const targetKey = normalizeModelId(targetId);
		if (!models[targetKey]) {
			throw new Error(`Alias target missing from OpenRouter catalog: ${aliasId} -> ${targetId}`);
		}
		aliases[aliasKey] = {
			target_model_id: targetKey,
			pricing_source: `${pricingSource}#alias`
		};
	}

	const catalog = {
		schema_version: 1,
		catalog_id: pricingSource,
		source_url: args.sourceUrl,
		refreshed_at: refreshedAt,
		model_count: Object.keys(models).length,
		alias_count: Object.keys(aliases).length,
		models,
		aliases
	};

	fs.mkdirSync(path.dirname(args.output), { recursive: true });
	const temporary = args.output + '.' + randomUUID() + '.tmp';
	try {
		fs.writeFileSync(temporary, JSON.stringify(catalog, null, 2) + '\n', {flag: 'wx'});
		fs.renameSync(temporary, args.output);
	} finally {
		fs.rmSync(temporary, {force: true});
	}
	console.log(`openrouter_pricing_catalog refreshed ${args.output} models=${catalog.model_count} aliases=${catalog.alias_count} source=${catalog.catalog_id}`);
}

if (require.main === module) {
	main().catch(err => {
		console.error('refresh_openrouter_pricing_catalog: FAIL');
		console.error(err && err.stack ? err.stack : err);
		process.exit(1);
	});
}

module.exports = { buildModelEntry, hasNonNegativeRate, toRatePerMillion };
