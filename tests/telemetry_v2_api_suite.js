const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {spawn, spawnSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const {resolveKujoBinOrThrow} = require('./_kujo_bin');

const root = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-telemetry-v2-api-'));
const dbPath = path.join(tempDir, 'watchdog.db');
const exportersPath = path.join(tempDir, 'exporters.json');
const port = 17718;
const kujoBin = resolveKujoBinOrThrow(__filename);
fs.writeFileSync(exportersPath, JSON.stringify({schema_version: 'watchdog.exporters.v1', exporters: [{id: 'fixture-collector', type: 'otlp_http', enabled: true, endpoint: 'http://127.0.0.1:4318/v1/traces', mapping_profile: 'otel.genai.v1'}]}));

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function request(method, pathname, payload, extraHeaders = {}) {
	return new Promise((resolve, reject) => {
		const body = payload == null ? '' : (Buffer.isBuffer(payload) ? payload : (typeof payload === 'string' ? payload : JSON.stringify(payload)));
		const req = http.request({host: '127.0.0.1', port, method, path: pathname, headers: body.length ? {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...extraHeaders} : extraHeaders}, (res) => {
			let text = '';
			res.on('data', (chunk) => { text += chunk; });
			res.on('end', () => resolve({status: res.statusCode || 0, body: text, headers: res.headers || {}}));
		});
		req.on('error', reject);
		if (body) req.write(body);
		req.end();
	});
}

async function startServer() {
	const child = spawn(kujoBin, ['run', '--interpreter', 'dashboard_server.kujo'], {
		cwd: root,
		env: {...process.env, WDG_DB_PATH: dbPath, WDG_PORT: String(port), WDG_HOST: '127.0.0.1', WDG_API_AUTH_MODE: 'off', WDG_PROXY_AUTHZ_MODE: 'off', WDG_MAX_PARSE_BODY_BYTES: '65536', WDG_EXPORTERS_CONFIG_PATH: exportersPath},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let output = '';
	child.stdout.on('data', (chunk) => { output += chunk; });
	child.stderr.on('data', (chunk) => { output += chunk; });
	for (const startupDeadline = performance.now() + 30_000; performance.now() < startupDeadline;) {
		try {
			if ((await request('GET', '/readyz')).status === 200) return {child, output: () => output};
		} catch (error) {
			if (child.exitCode != null) break;
		}
		await delay(100);
	}
	child.kill('SIGTERM');
	throw new Error(`Watchdog did not start\n${output}`);
}

async function stopServer(child) {
	if (!child || child.exitCode != null) return;
	child.kill('SIGTERM');
	await delay(200);
	if (child.exitCode == null) child.kill('SIGKILL');
}

async function run() {
	let server;
	try {
		server = await startServer();
		assert(server.output().includes(`Server listening on http://127.0.0.1:${port}`), 'configured loopback bind must be used');
		const batch = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/telemetry-v2/canonical-minimal.json'), 'utf8'));
		batch.batch_id = 'fixture:api:privacy';
		batch.records[0].attributes['kujo.operation.attempt'] = 1;
		batch.records[0].attributes['kujo.source.occurred_at_ms'] = 1788836289375;
		batch.records[0].attributes.authorization = 'Bearer secret-canary-value';
		batch.records[0].attributes.password = 'ordinary-sensitive-value';
		batch.records[0].attributes.input_tokens = 7;
		batch.records[0].attributes['gen_ai.usage.input_tokens'] = 7;
		batch.records[0].name = 'Bearer name-credential-canary';
		batch.records[0].content = [{class: 'prompt', media_type: 'text/plain', value: 'raw-content-canary', truncated: false}];
		batch.records[0].privacy = {content_mode: 'full', policy_version: 'producer-policy', transformations: []};

		const first = await request('POST', '/telemetry/v2/batches', batch);
		assert.strictEqual(first.status, 200, first.body);
		assert.strictEqual(JSON.parse(first.body).data.deduplicated, false);
		const replay = await request('POST', '/telemetry/v2/batches', batch);
		assert.strictEqual(replay.status, 200, replay.body);
		assert.strictEqual(JSON.parse(replay.body).data.deduplicated, true);

		const invalid = structuredClone(batch);
		invalid.batch_id = 'fixture:api:invalid';
		invalid.records[0].record_id = 'trace:invalid';
		invalid.records[0].trace_id = '00000000000000000000000000000000';
		assert.strictEqual((await request('POST', '/telemetry/v2/batches', invalid)).status, 400, 'zero trace ID must be rejected');

		// Filtering must not silently accept only the usable subset of a batch.
		for (const records of [[batch.records[0], null], [batch.records[0], "invalid"], [batch.records[0], ...Array(100).fill(null)]]) {
			const rejected = await request('POST', '/telemetry/v2/batches', {...batch, records});
			assert.strictEqual(rejected.status, 400, 'malformed or oversized raw batch was silently reduced');
		}

		const recordsResponse = await request('GET', '/api/telemetry/v2/records?producer=fixture');
		assert.strictEqual(recordsResponse.status, 200, recordsResponse.body);
		const records = JSON.parse(recordsResponse.body).data.records;
		assert.strictEqual(records.length, 1, 'canonical replay duplicated persisted records');
		const stored = records[0].record;
		assert.strictEqual(stored.attributes['kujo.operation.attempt'], 1, 'integer attempt erased by intake privacy policy');
		assert.strictEqual(stored.attributes['kujo.source.occurred_at_ms'], 1788836289375, 'source occurrence erased by intake privacy policy');
		assert.deepStrictEqual(stored.content, [], 'authoritative policy retained raw content');
		assert.strictEqual(stored.privacy.content_mode, 'off');
		assert.ok(stored.privacy.transformations.includes('content_dropped_by_watchdog_policy'));
		assert.ok(!JSON.stringify(stored).includes('raw-content-canary'), 'content canary leaked');
		assert.ok(!JSON.stringify(stored).includes('secret-canary-value'), 'credential canary leaked');
		assert.ok(!JSON.stringify(stored).includes('ordinary-sensitive-value'), 'sensitive-key value leaked');
		assert.ok(!JSON.stringify(stored).includes('name-credential-canary'), 'name credential leaked');
		assert.strictEqual(stored.attributes.input_tokens, 7, 'legitimate token metric was redacted');
		assert.strictEqual(stored.attributes['gen_ai.usage.input_tokens'], 7, 'namespaced token metric was redacted');
		for (const patch of [{usage: {input_tokens: {password: 'typed-canary'}}}, {error: {retryable: {password: 'typed-canary'}}}, {costs: [{kind: 'unknown', currency: 'USD', amount: {password: 'typed-canary'}, source: 'fixture'}]}]) {
			const malformed = {...structuredClone(batch), batch_id: 'invalid-typed-field', records: [{...structuredClone(batch.records[0]), ...patch}]};
			const result = await request('POST', '/telemetry/v2/batches', malformed);
			assert.strictEqual(result.status, 400, result.body);
		}

		const exportStatus = JSON.parse((await request('GET', '/api/telemetry/v2/export-status')).body).data;
		assert.strictEqual(exportStatus.configured_profiles, 1);
		assert.ok(exportStatus.deliveries.some((row) => row.profile_id === 'fixture-collector' && row.status === 'pending' && row.records === 1), 'canonical intake did not enqueue exporter delivery');

		const jsonl = await request('GET', '/telemetry/v2/jsonl?limit=10');
		assert.strictEqual(jsonl.status, 200, jsonl.body);
		assert.strictEqual(jsonl.headers['x-watchdog-jsonl-version'], 'watchdog.jsonl.v2');
		const initialManifest = JSON.parse(Buffer.from(jsonl.headers['x-watchdog-manifest'], 'base64').toString());
		assert.match(initialManifest.store_epoch, /^[a-f0-9]{32}$/);
		assert.match(initialManifest.next_anchor, /^[a-f0-9]{64}$/);
		const jsonlLines = jsonl.body.trim().split('\n').filter(Boolean);
		assert.strictEqual(jsonlLines.length, 1, 'JSONL v2 export count drift');
		const envelope = JSON.parse(jsonlLines[0]);
		assert.strictEqual(envelope.record_id, stored.record_id);
		assert.strictEqual(envelope.record.privacy.content_mode, 'off');
		assert.ok(!jsonl.body.includes('raw-content-canary'), 'JSONL exported dropped content');
		const cursor = jsonl.headers['x-watchdog-next-cursor'];
		assert.match(String(cursor), /^v2:\d+:[0-9a-f]{24}$/);
		assert.strictEqual((await request('GET', '/telemetry/v2/jsonl?cursor=v2:1:invalid')).status, 400, 'tampered JSONL cursor was accepted');
		const after = await request('GET', `/telemetry/v2/jsonl?cursor=${cursor}`);
		assert.strictEqual(after.status, 200);
		assert.strictEqual(after.body, '', 'cursor resume repeated records');
		const replayFirst = await request('POST', '/telemetry/v2/jsonl/replay', jsonl.body);
		assert.strictEqual(replayFirst.status, 200, replayFirst.body);
		assert.strictEqual(JSON.parse(replayFirst.body).data.accepted, 0);
		assert.strictEqual(JSON.parse(replayFirst.body).data.deduplicated, 1, 'lossless JSONL replay should deduplicate an existing canonical record');
		const newLine = JSON.stringify({...envelope, record_id: 'preflight-fixture', record: {...envelope.record, record_id: 'preflight-fixture'}});
		const invalidRecord = JSON.stringify({...envelope, record: {...envelope.record, record_type: 'invalid'}});
		for (const invalidSuffix of ['incomplete-json', invalidRecord, Array(100).fill(newLine).join('\n')]) {
			const rejected = await request('POST', '/telemetry/v2/jsonl/replay', newLine + '\n' + invalidSuffix);
			assert.strictEqual(rejected.status, 400, rejected.body);
			const current = await request('GET', `/telemetry/v2/jsonl?cursor=${cursor}`);
			assert.strictEqual(current.body, '', 'invalid replay must leave the valid prefix uncommitted');
		}
		const replaySecond = await request('POST', '/telemetry/v2/jsonl/replay', jsonl.body);
		assert.strictEqual(JSON.parse(replaySecond.body).data.deduplicated, 1, 'JSONL replay was not idempotent');

		const v1 = await request('POST', '/api/telemetry/traces', {
			schema_version: 'kujo.telemetry.v1', source_app: 'v1-client', trace_id: 'v1-trace', session_id: 'v1-session',
			trace: {trace_id: 'v1-trace', name: 'compatibility', status: 'success', started_at_ms: 1000, ended_at_ms: 1200},
			events: [{event_id: 'v1-event', event_name: 'completed', sequence: 1, occurred_at_ms: 1200}],
		});
		assert.strictEqual(v1.status, 200, v1.body);
		const appendBundle = {schema_version: 'kujo.telemetry.v1', source_app: 'v1-client', trace_id: 'v1-trace', session_id: 'v1-session', events: [{event_id: 'v1-event-2', event_name: 'persisted', sequence: 2, occurred_at_ms: 1300}]};
		assert.strictEqual((await request('POST', '/api/telemetry/traces', appendBundle)).status, 200);
		assert.strictEqual((await request('POST', '/api/telemetry/traces', appendBundle)).status, 200, 'v1 replay must remain accepted');
		const v1Records = JSON.parse((await request('GET', '/api/telemetry/v2/records?producer=v1-client')).body).data.records;
		assert.strictEqual(v1Records.length, 3, 'v1 append/replay did not preserve canonical records idempotently');
		assert.ok(v1Records.every((item) => item.record.privacy.content_mode === 'off'));
		const modelBatch = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/telemetry-v2/canonical-model-batch.json'), 'utf8'));
		modelBatch.batch_id = 'fixture:model:api';
		const modelIntake = await request('POST', '/telemetry/v2/batches', modelBatch);
		assert.strictEqual(modelIntake.status, 200, modelIntake.body);
		const costKinds = [
			{kind: 'provider_reported', amount: 0.002, source: 'provider-response'},
			{kind: 'catalog_estimated', amount: 0.001, source: 'fixture-catalog'},
			{kind: 'subscription_value_estimate', amount: 0.003, source: 'subscription-catalog'},
			{kind: 'unknown', amount: null, source: 'unavailable'},
		];
		const costBatch = structuredClone(modelBatch);
		costBatch.batch_id = 'fixture:cost-provenance';
		costBatch.records = costKinds.map((cost, index) => {
			const record = structuredClone(modelBatch.records[0]);
			record.record_id = `span:cost:${index}`;
			record.span_id = (index + 20).toString(16).padStart(16, '0');
			record.costs = [{...cost, currency: 'USD', catalog_version: null, calculated_at: '2026-09-01T12:00:01Z', components: null}];
			return record;
		});
		assert.strictEqual((await request('POST', '/telemetry/v2/batches', costBatch)).status, 200);
		const costJsonl = await request('GET', '/telemetry/v2/jsonl?limit=100');
		const exportedCostRecords = costJsonl.body.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).record).filter(record => String(record.record_id).startsWith('span:cost:'));
		assert.strictEqual(exportedCostRecords.length, 4);
		assert.deepStrictEqual(new Set(exportedCostRecords.map(record => record.costs[0].kind)), new Set(costKinds.map(cost => cost.kind)));
		assert.strictEqual(exportedCostRecords.find(record => record.costs[0].kind === 'unknown').costs[0].amount, null, 'unknown cost must remain null, not zero');
		const otlpPayload = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/telemetry-v2/otlp-ai-traces.json'), 'utf8'));
		const otlpIntake = await request('POST', '/telemetry/v2/otlp/v1/traces', otlpPayload);
		assert.strictEqual(otlpIntake.status, 200, otlpIntake.body);
		assert.strictEqual(JSON.parse(otlpIntake.body).partialSuccess.rejectedSpans, 1, 'generic OTLP span was not partially rejected');
		const otlpRecords = JSON.parse((await request('GET', '/api/telemetry/v2/records?producer=fixture-otel-agent')).body).data.records;
		assert.strictEqual(otlpRecords.length, 2, 'guarded OTLP records were not persisted');
		assert.strictEqual((await request('POST', '/telemetry/v2/otlp/v1/traces', otlpPayload)).status, 200, 'identical OTLP retry must succeed');
		const conflictingOtlp = structuredClone(otlpPayload);
		conflictingOtlp.resourceSpans[0].scopeSpans[0].spans[0].name = 'different-span-name';
		assert.strictEqual((await request('POST', '/telemetry/v2/otlp/v1/traces', conflictingOtlp)).status, 409, 'OTLP must not acknowledge an identity conflict');

		assert.ok(!JSON.stringify(otlpRecords).includes('otlp-raw-prompt-canary'), 'OTLP prompt content leaked into storage');
		assert.strictEqual((await request('POST', '/telemetry/v2/otlp/v1/logs', {})).status, 404, 'OTLP logs must not be accepted');
		assert.strictEqual((await request('POST', '/telemetry/v2/otlp/v1/metrics', {})).status, 404, 'OTLP metrics must not be accepted');
		const protobufFixture = spawnSync(kujoBin, ['run', '--interpreter', 'tests/fixtures/telemetry_otlp_protobuf_check.kujo'], {cwd: root, encoding: 'utf8', env: process.env, timeout: 30000});
		assert.strictEqual(protobufFixture.status, 0, protobufFixture.stderr);
		const protobufPayload = Buffer.from(protobufFixture.stdout.trim().split(/\n/).pop(), 'base64');
		const protobufIntake = await request('POST', '/telemetry/v2/otlp/v1/traces', protobufPayload, {'Content-Type': 'application/x-protobuf'});
		assert.strictEqual(protobufIntake.status, 200, protobufIntake.body);
		assert.strictEqual(protobufIntake.headers['content-type'], 'application/x-protobuf');
		assert.strictEqual(protobufIntake.body, '', 'successful protobuf intake should return an empty OTLP response');
		assert.strictEqual((await request('POST', '/telemetry/v2/otlp/v1/traces', Buffer.from([255]), {'Content-Type': 'application/x-protobuf'})).status, 400, 'malformed protobuf was accepted');
		assert.strictEqual((await request('POST', '/telemetry/v2/otlp/v1/traces', protobufPayload, {'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'gzip'})).status, 400, 'malformed compressed OTLP was accepted');
		assert.strictEqual((await request('POST', '/telemetry/v2/otlp/v1/traces', zlib.gzipSync(protobufPayload), {'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'gzip'})).status, 200, 'valid gzip protobuf intake failed');
		const frameworkPayload = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/telemetry-v2/otlp-framework-traces.json'), 'utf8'));
		const frameworkIntake = await request('POST', '/telemetry/v2/otlp/v1/traces', frameworkPayload);
		assert.strictEqual(frameworkIntake.status, 200, frameworkIntake.body);
		assert.strictEqual(JSON.parse(frameworkIntake.body).partialSuccess.rejectedSpans, 0);
		const frameworkRecords = JSON.parse((await request('GET', '/api/telemetry/v2/records?producer=framework-interop-fixture&limit=20')).body).data.records;
		assert.strictEqual(frameworkRecords.length, 7, 'framework OTLP fixture should accept all AI spans');
		const frameworkText = JSON.stringify(frameworkRecords);
		for (const scope of ['opentelemetry.instrumentation.langchain', 'openinference.instrumentation.llama_index', 'crewai.telemetry', 'autogen.telemetry', 'pydantic-ai', 'microsoft.semantic_kernel', 'openinference.instrumentation']) assert.ok(frameworkText.includes(scope), `missing framework scope ${scope}`);
		assert.ok(frameworkText.includes('llm.token_count.prompt'), 'OpenInference token provenance was not preserved');
		assert.ok(!frameworkText.includes('sensitive-document-canary'), 'OTLP retrieval content leaked into storage');

		const checkpointDb = new DatabaseSync(dbPath);
		checkpointDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
		checkpointDb.close();
		for (const candidate of [dbPath, dbPath + '-wal']) {
			if (!fs.existsSync(candidate)) continue;
			const bytes = fs.readFileSync(candidate);
			for (const canary of ['raw-content-canary', 'secret-canary-value', 'otlp-raw-prompt-canary', 'sensitive-document-canary']) assert.ok(!bytes.includes(Buffer.from(canary)), `${path.basename(candidate)} retained ${canary}`);
		}
		const backupDir = path.join(tempDir, 'backups');
		const backup = spawnSync(process.execPath, ['scripts/watchdog_backup.js', '--db', dbPath, '--out-dir', backupDir, '--retention-count', '1'], {cwd: root, encoding: 'utf8'});
		assert.strictEqual(backup.status, 0, backup.stderr || backup.stdout);
		const backupPath = JSON.parse(backup.stdout).path;
		const backupBytes = fs.readFileSync(backupPath);
		for (const canary of ['raw-content-canary', 'secret-canary-value', 'otlp-raw-prompt-canary', 'sensitive-document-canary']) assert.ok(!backupBytes.includes(Buffer.from(canary)), `backup retained ${canary}`);
		await stopServer(server.child);
		server = await startServer();
		const resumed = await request('GET', '/telemetry/v2/jsonl?cursor=' + initialManifest.next_cursor);
		assert.strictEqual(resumed.status, 200, resumed.body);
		const resumedManifest = JSON.parse(Buffer.from(resumed.headers['x-watchdog-manifest'], 'base64').toString());
		assert.strictEqual(resumedManifest.store_epoch, initialManifest.store_epoch, 'restart changed store epoch');
		assert.strictEqual(resumedManifest.cursor_anchor, initialManifest.next_anchor, 'restart lost cursor anchor');
		const retentionDb = new DatabaseSync(dbPath);
		retentionDb.exec('DELETE FROM telemetry_records_v2 WHERE id=1');
		retentionDb.close();
		const retained = await request('GET', '/telemetry/v2/jsonl?cursor=' + initialManifest.next_cursor);
		assert.strictEqual(JSON.parse(Buffer.from(retained.headers['x-watchdog-manifest'], 'base64').toString()).cursor_anchor, '', 'retention must expose missing anchor');
		await stopServer(server.child);
		const restoreDb = new DatabaseSync(dbPath); restoreDb.exec('PRAGMA wal_checkpoint(TRUNCATE)'); restoreDb.close();
		fs.renameSync(dbPath, dbPath + '.replaced');
		server = await startServer();
		const replaced = await request('GET', '/telemetry/v2/jsonl');
		const replacedManifest = JSON.parse(Buffer.from(replaced.headers['x-watchdog-manifest'], 'base64').toString());
		assert.notStrictEqual(replacedManifest.store_epoch, initialManifest.store_epoch, 'new store reused epoch');
		assert.strictEqual(replacedManifest.store_last_sequence, 0);
	} catch (error) {
		if (server) error.message += `\nServer output:\n${server.output().slice(-4000)}`;
		throw error;
	} finally {
		await stopServer(server && server.child);
		fs.rmSync(tempDir, {recursive: true, force: true});
	}
}

run().then(() => console.log('telemetry_v2_api_suite: PASS')).catch((error) => {
	console.error(error.stack || error);
	process.exit(1);
});
