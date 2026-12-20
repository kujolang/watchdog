#!/usr/bin/env node

const assert = require('assert');
const path = require('path');
const {
	loadProviderCatalog,
	loadOpenRouterCatalog,
	resolvePricing,
	computeBreakdown
} = require('../scripts/pricing_catalog_lib');
const { buildModelEntry } = require('../scripts/refresh_openrouter_pricing_catalog');

const root = path.join(__dirname, '..');
const providerCatalog = loadProviderCatalog(path.join(root, 'config', 'provider_pricing_catalog.json'));
const openrouterCatalog = loadOpenRouterCatalog(path.join(root, 'config', 'openrouter_pricing_catalog.json'));

const missingPromptRate = buildModelEntry({ id: 'test/missing-prompt', pricing: { prompt: null, completion: '0.001' } }, 'test-catalog');
assert.equal(missingPromptRate.has_pricing, false, 'null base rates must not be published as free pricing');
const emptyCompletionRate = buildModelEntry({ id: 'test/missing-completion', pricing: { prompt: '0.001', completion: '' } }, 'test-catalog');
assert.equal(emptyCompletionRate.has_pricing, false, 'empty base rates must not be published as free pricing');

const gpt54 = resolvePricing('openai/gpt-5.4', { providerCatalog, openrouterCatalog });
assert.equal(gpt54.pricing_kind, 'catalog');
assert.equal(gpt54.input_rate_per_million, 2.5);
assert.equal(gpt54.output_rate_per_million, 15);
assert.equal(gpt54.cached_input_rate_per_million, 0.25);

const astra = resolvePricing('gpt-6-astra', { providerCatalog, openrouterCatalog });
assert.equal(astra.pricing_kind, 'catalog');
assert.equal(astra.input_rate_per_million, 10);
assert.equal(astra.cached_input_rate_per_million, 1);
assert.equal(astra.cache_write_input_rate_per_million, 12.5);
assert.equal(astra.output_rate_per_million, 50);

const sol61 = resolvePricing('gpt-6.1-sol', { providerCatalog, openrouterCatalog });
assert.equal(sol61.pricing_kind, 'catalog');
assert.equal(sol61.input_rate_per_million, 2);
assert.equal(sol61.cached_input_rate_per_million, 0.1);
assert.equal(sol61.cache_write_input_rate_per_million, 2.5);
assert.equal(sol61.output_rate_per_million, 10);

const terra61 = resolvePricing('gpt-6.1-terra', { providerCatalog, openrouterCatalog });
assert.equal(terra61.pricing_kind, 'catalog');
assert.equal(terra61.input_rate_per_million, 1);
assert.equal(terra61.cached_input_rate_per_million, 0.05);
assert.equal(terra61.cache_write_input_rate_per_million, 1.25);
assert.equal(terra61.output_rate_per_million, 5);

const astra62 = resolvePricing('gpt-6.2-astra', { providerCatalog, openrouterCatalog });
assert.equal(astra62.pricing_kind, 'catalog');
assert.equal(astra62.input_rate_per_million, 8);
assert.equal(astra62.cached_input_rate_per_million, 0.4);
assert.equal(astra62.cache_write_input_rate_per_million, 10);
assert.equal(astra62.output_rate_per_million, 40);

const sol62 = resolvePricing('gpt-6.2-sol', { providerCatalog, openrouterCatalog });
assert.equal(sol62.pricing_kind, 'catalog');
assert.equal(sol62.input_rate_per_million, 2);
assert.equal(sol62.cached_input_rate_per_million, 0.1);
assert.equal(sol62.cache_write_input_rate_per_million, 2.5);
assert.equal(sol62.output_rate_per_million, 10);

const astra63 = resolvePricing('openai/gpt-6.3-astra', { providerCatalog, openrouterCatalog });
assert.equal(astra63.pricing_kind, 'catalog');
assert.equal(astra63.input_rate_per_million, 8);
assert.equal(astra63.cached_input_rate_per_million, 0.4);
assert.equal(astra63.cache_write_input_rate_per_million, 10);
assert.equal(astra63.output_rate_per_million, 40);

const opus5 = resolvePricing('anthropic/claude-opus-5', { providerCatalog, openrouterCatalog });
assert.equal(opus5.pricing_kind, 'catalog');
assert.equal(opus5.input_rate_per_million, 5);
assert.equal(opus5.output_rate_per_million, 25);
assert.equal(opus5.cache_write_input_rate_per_million, 6.25);

const directFable52 = resolvePricing('claude-fable-5-2', { providerCatalog, openrouterCatalog });
assert.equal(directFable52.pricing_kind, 'catalog');
assert.equal(directFable52.priced_model, 'claude-fable-5.2');
assert.equal(directFable52.input_rate_per_million, 8);
assert.equal(directFable52.cached_input_rate_per_million, 0.2);
assert.equal(directFable52.cache_write_input_rate_per_million, 10);
assert.equal(directFable52.output_rate_per_million, 40);

const directMythos52 = resolvePricing('claude-mythos-5-2', { providerCatalog, openrouterCatalog });
assert.equal(directMythos52.pricing_kind, 'catalog');
assert.equal(directMythos52.priced_model, 'claude-mythos-5.2');
assert.equal(directMythos52.cached_input_rate_per_million, 0.2);
assert.equal(directMythos52.cache_write_input_rate_per_million, 10);

const daybreakRed = resolvePricing('gpt-daybreak-red-latest', { providerCatalog, openrouterCatalog });
assert.equal(daybreakRed.priced_model, 'gpt-5.6-cyber');
assert.equal(daybreakRed.input_rate_per_million, 12.5);
assert.equal(daybreakRed.output_rate_per_million, 75);

const glm52 = resolvePricing('z-ai/glm-5.2', { providerCatalog, openrouterCatalog });
assert.equal(glm52.input_rate_per_million, 0.62);
assert.equal(glm52.output_rate_per_million, 2.42);
assert.equal(glm52.cached_input_rate_per_million, 0.14);

const alias = resolvePricing('~anthropic/claude-haiku-latest', { providerCatalog, openrouterCatalog });
assert.equal(alias.pricing_kind, 'catalog');
assert.equal(alias.priced_model, 'anthropic/claude-haiku-5.5');
assert.equal(alias.input_rate_per_million, 0.1);
assert.equal(alias.output_rate_per_million, 0.5);

const openaiDirect = resolvePricing('gpt-4.1', { providerCatalog, openrouterCatalog });
assert.equal(openaiDirect.pricing_kind, 'catalog');
assert.equal(openaiDirect.pricing_source, 'openai-api-pricing:2026-07-19');
assert.equal(openaiDirect.cached_input_rate_per_million, 0.5);

const codexModel = resolvePricing('gpt-5.6-terra', { providerCatalog, openrouterCatalog });
assert.equal(codexModel.pricing_kind, 'catalog');
assert.equal(codexModel.pricing_source, 'openai-api-pricing:2026-08-23:standard-short-context');
assert.equal(codexModel.input_rate_per_million, 2);
assert.equal(codexModel.cached_input_rate_per_million, 0.2);
assert.equal(codexModel.cache_write_input_rate_per_million, 2.5);
assert.equal(codexModel.output_rate_per_million, 12);

const daybreakAlias = resolvePricing('gpt-daybreak-blue-latest', { providerCatalog, openrouterCatalog });
assert.equal(daybreakAlias.priced_model, 'gpt-5.6-sol');
assert.equal(daybreakAlias.input_rate_per_million, 5);
assert.equal(daybreakAlias.output_rate_per_million, 30);

const grok46 = resolvePricing('grok-4.6', { providerCatalog, openrouterCatalog });
assert.equal(grok46.pricing_kind, 'catalog');
assert.equal(grok46.input_rate_per_million, 2);
assert.equal(grok46.cached_input_rate_per_million, 0.5);
assert.equal(grok46.output_rate_per_million, 6);

const codexSpark = resolvePricing('gpt-5.3-codex-spark', { providerCatalog, openrouterCatalog });
assert.equal(codexSpark.pricing_kind, 'unknown');
assert.match(codexSpark.pricing_source, /not-supported-in-public-api-model-cache$/);

const codexReserve = resolvePricing('gpt-reserve', { providerCatalog, openrouterCatalog });
assert.equal(codexReserve.pricing_kind, 'unknown');
assert.match(codexReserve.pricing_source, /not-listed-on-public-pricing-page$/);

const codexAutoReview = resolvePricing('codex-auto-review', { providerCatalog, openrouterCatalog });
assert.equal(codexAutoReview.pricing_kind, 'unknown');
assert.match(codexAutoReview.pricing_source, /not-listed-on-public-pricing-page$/);

const deepSeekChat = resolvePricing('deepseek-chat', { providerCatalog, openrouterCatalog });
assert.equal(deepSeekChat.pricing_kind, 'catalog');
assert.equal(deepSeekChat.priced_model, 'deepseek-v4.1-flash-1214');
assert.match(deepSeekChat.pricing_source, /^deepseek-pricing:2026-12-20#deprecated-alias/);
assert.equal(deepSeekChat.input_rate_per_million, 0.3);
assert.equal(deepSeekChat.cached_input_rate_per_million, 0.006);
assert.equal(deepSeekChat.output_rate_per_million, 1.2);

const deepSeekReasoner = resolvePricing('deepseek-reasoner', { providerCatalog, openrouterCatalog });
assert.equal(deepSeekReasoner.priced_model, 'deepseek-v4.1-flash-1214');
assert.equal(deepSeekReasoner.input_rate_per_million, 0.3);
assert.equal(deepSeekReasoner.cached_input_rate_per_million, 0.006);
assert.equal(deepSeekReasoner.output_rate_per_million, 1.2);

const deepSeekCurrent = resolvePricing('deepseek-v4.1-flash', { providerCatalog, openrouterCatalog });
assert.equal(deepSeekCurrent.priced_model, 'deepseek-v4.1-flash-1214');
assert.equal(deepSeekCurrent.input_rate_per_million, 0.3);
assert.equal(deepSeekCurrent.cached_input_rate_per_million, 0.006);
assert.equal(deepSeekCurrent.output_rate_per_million, 1.2);

const ollamaKimiK3 = resolvePricing('kimi-k3:cloud', { providerCatalog, openrouterCatalog });
assert.equal(ollamaKimiK3.pricing_kind, 'catalog');
assert.equal(ollamaKimiK3.priced_model, 'ollama-cloud/kimi-k3');
assert.match(ollamaKimiK3.pricing_source, /^ollama-cloud-pricing:/);
assert.equal(ollamaKimiK3.output_rate_per_million, 15);

const ollamaGlm53Flash = resolvePricing('glm-5.3-flash:cloud', { providerCatalog, openrouterCatalog });
assert.equal(ollamaGlm53Flash.pricing_kind, 'catalog');
assert.equal(ollamaGlm53Flash.priced_model, 'glm-5.3-flash');
assert.match(ollamaGlm53Flash.pricing_source, /^ollama-cloud-pricing:/);

const ollamaGemma4 = resolvePricing('gemma4:31b', { providerCatalog, openrouterCatalog });
assert.equal(ollamaGemma4.pricing_kind, 'catalog');
assert.equal(ollamaGemma4.priced_model, 'ollama-cloud/gemma4');
assert.equal(ollamaGemma4.cached_input_rate_per_million, 0.05);

const ollamaQwen35 = resolvePricing('qwen3.5:397b', { providerCatalog, openrouterCatalog });
assert.equal(ollamaQwen35.pricing_kind, 'unknown');
assert.equal(ollamaQwen35.priced_model, 'ollama-cloud/qwen3.5:397b');
assert.match(ollamaQwen35.pricing_source, /not-listed-in-current-table$/);
assert.equal(ollamaQwen35.input_rate_per_million, 0);
assert.equal(ollamaQwen35.cached_input_rate_per_million, 0);
assert.equal(ollamaQwen35.output_rate_per_million, 0);

const ollamaEquivalent = resolvePricing('kimi-k2.6', { providerCatalog, openrouterCatalog });
assert.equal(ollamaEquivalent.pricing_kind, 'catalog');
assert.equal(ollamaEquivalent.input_rate_per_million, 0.95);
assert.equal(ollamaEquivalent.cached_input_rate_per_million, 0.16);

const sonnetBreakdown = computeBreakdown('anthropic/claude-sonnet-5', {
	input_tokens: 1000,
	output_tokens: 200,
	cached_input_tokens: 500,
	cache_write_input_tokens: 250
}, { providerCatalog, openrouterCatalog });
assert.equal(sonnetBreakdown.input_cost_usd, 0.002);
assert.equal(sonnetBreakdown.output_cost_usd, 0.002);
assert.equal(sonnetBreakdown.cached_input_cost_usd, 0.0001);
assert.equal(sonnetBreakdown.cache_write_input_cost_usd, 0.000625);

const directSonnet = resolvePricing('claude-sonnet-5', { providerCatalog, openrouterCatalog });
assert.match(directSonnet.pricing_source, /launch-rate-confirmed-standard/);

const gemini38 = resolvePricing('gemini-3.8-flash', { providerCatalog, openrouterCatalog });
assert.equal(gemini38.pricing_kind, 'catalog');
assert.equal(gemini38.input_rate_per_million, 0.75);
assert.equal(gemini38.cached_input_rate_per_million, 0.075);
assert.equal(gemini38.output_rate_per_million, 3.75);

const unpricedAudio = resolvePricing('whisper-1', { providerCatalog, openrouterCatalog });
assert.equal(unpricedAudio.pricing_kind, 'unknown');
assert.equal(unpricedAudio.pricing_source, 'openai-api-pricing:2026-07-19#audio-minute-pricing');

const unpricedDeepSeek = resolvePricing('deepseek-v3.1-pro', { providerCatalog, openrouterCatalog });
assert.equal(unpricedDeepSeek.pricing_kind, 'unknown');
assert.equal(unpricedDeepSeek.pricing_source, 'deepseek-pricing:2026-12-20:not-listed-on-current-public-pricing-page');

const fallback = resolvePricing('unknown/provider-model', { providerCatalog, openrouterCatalog });
assert.equal(fallback.pricing_kind, 'fallback');
assert.equal(fallback.pricing_source, 'watchdog-fallback-estimate:v1');

const unknown = resolvePricing('openrouter/auto-beta', { providerCatalog, openrouterCatalog });
assert.equal(unknown.pricing_kind, 'unknown');
assert.equal(unknown.input_rate_per_million, 0);
assert.equal(unknown.output_rate_per_million, 0);

const hermesMissingNo = resolvePricing('stealth/missingno', { providerCatalog, openrouterCatalog });
assert.equal(hermesMissingNo.pricing_kind, 'unknown');
assert.match(hermesMissingNo.pricing_source, /no-public-token-rate$/);

const retiredOpenRouterFree = resolvePricing('nvidia/nemotron-3-super-120b-a12b:free', { providerCatalog, openrouterCatalog });
assert.equal(retiredOpenRouterFree.pricing_kind, 'unknown');
assert.match(retiredOpenRouterFree.pricing_source, /not-listed-in-current-catalog$/);

const retiredTencentHy3 = resolvePricing('tencent/hy3', { providerCatalog, openrouterCatalog });
assert.equal(retiredTencentHy3.pricing_kind, 'unknown');
assert.match(retiredTencentHy3.pricing_source, /^openrouter-public-catalog:2026-12-13:not-listed-in-current-catalog$/);

for (const retiredXiaomiModel of ['xiaomi/mimo-v2.5', 'xiaomi/mimo-v2.5-pro']) {
	const retiredXiaomi = resolvePricing(retiredXiaomiModel, { providerCatalog, openrouterCatalog });
	assert.equal(retiredXiaomi.pricing_kind, 'unknown');
	assert.match(retiredXiaomi.pricing_source, /^openrouter-public-catalog:2026-11-29:not-listed-in-current-catalog$/);
}

const retiredOpenRouterGemini = resolvePricing('google/gemini-2.5-flash', { providerCatalog, openrouterCatalog });
assert.equal(retiredOpenRouterGemini.pricing_kind, 'unknown');
assert.match(retiredOpenRouterGemini.pricing_source, /^openrouter-public-catalog:2026-12-07:not-listed-in-current-catalog$/);

const hermesStepfun = resolvePricing('stepfun/step-3.7-flash:free', { providerCatalog, openrouterCatalog });
assert.equal(hermesStepfun.pricing_kind, 'unknown');
assert.equal(hermesStepfun.input_rate_per_million, 0);
assert.equal(hermesStepfun.output_rate_per_million, 0);
assert.match(hermesStepfun.pricing_source, /^nous-public-catalog:/);

const hermesTencent = resolvePricing('tencent/hy4-flash:free', { providerCatalog, openrouterCatalog });
assert.equal(hermesTencent.pricing_kind, 'unknown');
assert.equal(hermesTencent.input_rate_per_million, 0);
assert.equal(hermesTencent.output_rate_per_million, 0);
assert.match(hermesTencent.pricing_source, /^nous-public-catalog:2026-12-20:/);

for (const currentNousModel of ['upstage/solar-mini-4-5:free']) {
	const currentNous = resolvePricing(currentNousModel, { providerCatalog, openrouterCatalog });
	assert.equal(currentNous.pricing_kind, 'catalog');
	assert.equal(currentNous.input_rate_per_million, 0);
	assert.equal(currentNous.output_rate_per_million, 0);
	assert.match(currentNous.pricing_source, /^nous-public-catalog:2026-12-20:zero-token-rate$/);
}

const retiredNousTinsel = resolvePricing('stealth/tinsel-alpha', { providerCatalog, openrouterCatalog });
assert.equal(retiredNousTinsel.pricing_kind, 'unknown');
assert.match(retiredNousTinsel.pricing_source, /^nous-public-catalog:2026-12-20:not-listed-in-current-catalog$/);

for (const retiredNousModel of ['meituan/longcat-2.5:free', 'qwen/qwen4-max:free']) {
	const retiredNous = resolvePricing(retiredNousModel, { providerCatalog, openrouterCatalog });
	assert.equal(retiredNous.pricing_kind, 'unknown');
	assert.match(retiredNous.pricing_source, /not-listed-in-current-catalog$/);
}

const retiredHermesBeam = resolvePricing('reflection/beam-1.0-501b-a23b:free', { providerCatalog, openrouterCatalog });
assert.equal(retiredHermesBeam.pricing_kind, 'unknown');
assert.match(retiredHermesBeam.pricing_source, /not-listed-in-current-catalog$/);

console.log('openrouter_pricing_catalog_check: PASS');
