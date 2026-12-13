const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {spawn} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const {resolveKujoBinOrThrow} = require('./_kujo_bin');

const root = path.resolve(__dirname, '..');
const kujoBin = resolveKujoBinOrThrow(__filename);
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-exporter-conformance-'));
const dbPath = path.join(tempDir, 'watchdog.db');
const configPath = path.join(tempDir, 'exporters.json');
const watchdogPort = 17728;
const successPort = 17729;
const retryPort = 17730;
const protobufPort = 17732;

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function createCollector(port, status, protobuf = false) {
	const received = [];
	let holdResponse;
	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on('data', (chunk) => { chunks.push(chunk); });
		req.on('end', async () => {
			const body = Buffer.concat(chunks);
			received.push({method: req.method, url: req.url, headers: req.headers, body});
			if (holdResponse) await holdResponse();
			res.writeHead(req.url === '/partial/v1/traces' ? 200 : status, {'Content-Type': protobuf ? 'application/x-protobuf' : 'application/json', ...(status === 429 ? {'Retry-After': '1'} : {})});
			if (req.url === '/partial/v1/traces') {
				res.end(protobuf ? Buffer.from([0x0a, 0x02, 0x08, 0x01]) : '{"partialSuccess":{"rejectedSpans":"1e0"}}');
				return;
			}
			if (req.url === '/malformed/v1/traces') {
				res.end(protobuf ? Buffer.from([10, 2, 8]) : 'invalid response');
				return;
			}
			if (req.url === '/collector/v1/traces' || req.url === '/langfuse/v1/traces') {
				res.end(req.url === '/collector/v1/traces' ? '{"partialSuccess":null}' : '{"partial_success":{"rejected_spans":"0e0"}}');
				return;
			}
			res.end(status >= 200 && status < 300 ? (protobuf ? Buffer.alloc(0) : '{}') : JSON.stringify({error: 'rate limited'}));
		});
	});
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, '127.0.0.1', () => resolve({server, received, hold: callback => { holdResponse = callback; }}));
	});
}

function request(method, pathname, payload) {
	return new Promise((resolve, reject) => {
		const body = payload == null ? '' : JSON.stringify(payload);
		const req = http.request({host: '127.0.0.1', port: watchdogPort, method, path: pathname, headers: body ? {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)} : {}}, (res) => {
			let text = '';
			res.on('data', (chunk) => { text += chunk; });
			res.on('end', () => resolve({status: res.statusCode || 0, body: text}));
		});
		req.on('error', reject);
		if (body) req.write(body);
		req.end();
	});
}

async function startWatchdog() {
	const child = spawn(kujoBin, ['run', '--interpreter', 'dashboard_server.kujo'], {
		cwd: root,
		env: {...process.env, WDG_DB_PATH: dbPath, WDG_PORT: String(watchdogPort), WDG_API_AUTH_MODE: 'off', WDG_PROXY_AUTHZ_MODE: 'off', WDG_EXPORTERS_CONFIG_PATH: configPath},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let output = '';
	child.stdout.on('data', (chunk) => { output += chunk; });
	child.stderr.on('data', (chunk) => { output += chunk; });
	for (const startupDeadline = performance.now() + 30_000; performance.now() < startupDeadline;) {
		try { if ((await request('GET', '/readyz')).status === 200) return {child, output: () => output}; } catch (error) { if (child.exitCode != null) break; }
		await delay(100);
	}
	child.kill('SIGTERM');
	throw new Error(`Watchdog did not start\n${output}`);
}

function runWorker() {
	return new Promise((resolve, reject) => {
		const child = spawn(kujoBin, ['run', '--interpreter', 'export_worker.kujo'], {
			cwd: root,
			env: {...process.env, WDG_DB_PATH: dbPath, WDG_EXPORTERS_CONFIG_PATH: configPath, WDG_TEST_OTLP_AUTH: 'Bearer exporter-secret-canary', WDG_TEST_DATADOG_KEY: 'datadog-secret-canary', WDG_TEST_HONEYCOMB_KEY: 'honeycomb-secret-canary'},
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let output = '';
		child.stdout.on('data', (chunk) => { output += chunk; });
		child.stderr.on('data', (chunk) => { output += chunk; });
		child.once('error', reject);
		child.once('close', (code) => code === 0 ? resolve(output) : reject(new Error(`worker failed (${code})\n${output}`)));
	});
}

async function closeServer(server) {
	if (!server) return;
	server.closeAllConnections?.();
	await new Promise((resolve) => server.close(resolve));
}

async function run() {
	let watchdog;
	let successCollector;
	let retryCollector;
	let protobufCollector;
	try {
		successCollector = await createCollector(successPort, 202);
		retryCollector = await createCollector(retryPort, 429);
		protobufCollector = await createCollector(protobufPort, 200, true);
		fs.writeFileSync(configPath, JSON.stringify({schema_version: 'watchdog.exporters.v1', exporters: [
			{id: 'success', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${successPort}/v1/traces`, mapping_profile: 'openinference.v1', headers_from_env: {Authorization: 'WDG_TEST_OTLP_AUTH'}, batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'collector', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${successPort}/collector/v1/traces`, mapping_profile: 'otel.genai.v1', headers_from_env: {Authorization: 'WDG_TEST_OTLP_AUTH'}, batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'langfuse', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${successPort}/langfuse/v1/traces`, mapping_profile: 'otel.genai.v1', headers_from_env: {Authorization: 'WDG_TEST_OTLP_AUTH'}, batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'phoenix', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${successPort}/phoenix/v1/traces`, mapping_profile: 'openinference.v1', headers_from_env: {Authorization: 'WDG_TEST_OTLP_AUTH'}, batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'grafana-tempo', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${successPort}/tempo/v1/traces`, mapping_profile: 'otel.genai.v1', headers_from_env: {Authorization: 'WDG_TEST_OTLP_AUTH'}, batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'datadog', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${successPort}/datadog/v1/traces`, mapping_profile: 'otel.genai.v1', headers_from_env: {'DD-API-KEY': 'WDG_TEST_DATADOG_KEY'}, batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'honeycomb', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${successPort}/honeycomb/v1/traces`, mapping_profile: 'otel.genai.v1', headers_from_env: {'x-honeycomb-team': 'WDG_TEST_HONEYCOMB_KEY'}, batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'retry', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${retryPort}/v1/traces`, mapping_profile: 'otel.genai.v1', batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'protobuf', type: 'otlp_http', enabled: true, endpoint: `http://127.0.0.1:${protobufPort}/v1/traces`, mapping_profile: 'otel.genai.v1', encoding: 'protobuf', compression: 'gzip', batch_records: 32, timeout_seconds: 3, max_attempts: 3},
			{id: 'partial-json', type: 'otlp_http', endpoint: `http://127.0.0.1:${successPort}/partial/v1/traces`},
			{id: 'partial-protobuf', type: 'otlp_http', endpoint: `http://127.0.0.1:${protobufPort}/partial/v1/traces`, encoding: 'protobuf'},
			{id: 'malformed-json', type: 'otlp_http', endpoint: `http://127.0.0.1:${successPort}/malformed/v1/traces`},
			{id: 'malformed-protobuf', type: 'otlp_http', endpoint: `http://127.0.0.1:${protobufPort}/malformed/v1/traces`, encoding: 'protobuf'},
			{id: 'invalid-headers', type: 'otlp_http', endpoint: `http://127.0.0.1:${successPort}/v1/traces`, headers_from_env: {'content-TYPE': 'WDG_TEST_OTLP_AUTH'}},
			{id: 'paused-expired', type: 'otlp_http', endpoint: `http://127.0.0.1:${successPort}/v1/traces`, headers_from_env: {Authorization: 'WDG_TEST_MISSING_EXPORTER_CREDENTIAL'}, max_queue_age_seconds: 60},
			{id: 'expired', type: 'otlp_http', enabled: true, endpoint: 'http://127.0.0.1:17731/v1/traces', mapping_profile: 'otel.genai.v1', batch_records: 32, timeout_seconds: 1, max_attempts: 3, max_queue_age_seconds: 60},
		]}));
		watchdog = await startWatchdog();
		const batch = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/telemetry-v2/canonical-model-batch.json'), 'utf8'));
		batch.batch_id = 'exporter-conformance-1';
		const costCases = [
			{kind: 'catalog_estimated', amount: 0.001, source: 'fixture-catalog'},
			{kind: 'provider_reported', amount: 0.002, source: 'provider-response'},
			{kind: 'subscription_value_estimate', amount: 0.003, source: 'subscription-catalog'},
			{kind: 'unknown', amount: null, source: 'unavailable'},
		];
		batch.records = costCases.map((cost, index) => {
			const record = structuredClone(batch.records[0]);
			record.record_id = `span:model:cost:${index}`;
			record.span_id = (index + 1).toString(16).padStart(16, '0');
			record.costs = [{...cost, currency: 'USD', catalog_version: null, calculated_at: '2026-09-01T12:00:01Z', components: null}];
			record.content = [{class: 'prompt', media_type: 'text/plain', value: 'export-content-canary', truncated: false}];
			record.privacy.content_mode = 'full';
			return record;
		});
		const queueDb = new DatabaseSync(dbPath);
		try {
			queueDb.exec(`CREATE TRIGGER block_delivery_fixture BEFORE INSERT ON telemetry_export_deliveries
				WHEN NEW.profile_id = 'retry' BEGIN SELECT RAISE(ABORT, 'fixture journal write failed'); END;`);
			const aborted = await request('POST', '/telemetry/v2/batches', batch);
			assert.strictEqual(aborted.status, 500, aborted.body);
			for (const table of ['telemetry_batches_v2', 'telemetry_records_v2', 'telemetry_export_deliveries']) {
				assert.strictEqual(queueDb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, `${table} retained a partial write`);
			}
			queueDb.exec('DROP TRIGGER block_delivery_fixture');
		} finally { queueDb.close(); }
		const intake = await request('POST', '/telemetry/v2/batches', batch);
		assert.strictEqual(intake.status, 200, intake.body);
		assert.strictEqual(JSON.parse(intake.body).data.deduplicated, false, 'retry must create the complete batch and its journal');
		const expiryDb = new DatabaseSync(dbPath);
		expiryDb.prepare("UPDATE telemetry_export_deliveries SET created_at_ms = ? WHERE profile_id IN ('expired','paused-expired')").run(Date.now() - 120_000);
		expiryDb.close();

		const workerOutput = await runWorker();
		assert.match(workerOutput, /"status":"sent"/);
		assert.match(workerOutput, /"status":"retry"/);
		assert.match(workerOutput, /"profile":"expired"[^}]*"status":"idle"/);
		assert.strictEqual(successCollector.received.length, 9, 'destination-profile delivery count drift');
		assert.strictEqual(retryCollector.received.length, 1, 'retry collector delivery count drift');
		assert.strictEqual(protobufCollector.received.length, 3, 'protobuf collector delivery count drift: ' + workerOutput);
		const delivered = successCollector.received.find((item) => item.url === '/v1/traces');
		assert.strictEqual(delivered.method, 'POST');
		assert.strictEqual(delivered.url, '/v1/traces');
		assert.strictEqual(delivered.headers.authorization, 'Bearer exporter-secret-canary');
		assert.ok(JSON.parse(delivered.body.toString()).resourceSpans, 'OTLP request shape missing resourceSpans');
		assert.ok(delivered.body.includes(Buffer.from('openinference.span.kind')), 'OpenInference mapping profile was not applied');
		for (const cost of costCases) assert.ok(delivered.body.includes(Buffer.from(cost.kind)), `OTLP lost cost provenance ${cost.kind}`);
		assert.ok(!delivered.body.includes(Buffer.from('export-content-canary')), 'exporter bypassed authoritative content policy');
		const protobufDelivery = protobufCollector.received.find(item => item.url === '/v1/traces');
		assert.strictEqual(protobufDelivery.headers['content-type'], 'application/x-protobuf');
		assert.strictEqual(protobufDelivery.headers['content-encoding'], 'gzip');
		const uncompressedProtobuf = zlib.gunzipSync(protobufDelivery.body);
		assert.strictEqual(uncompressedProtobuf[0], 0x0a, `protobuf request must start with resource_spans field; bytes=${uncompressedProtobuf.length}; worker=${workerOutput}`);
		assert.ok(uncompressedProtobuf.includes(Buffer.from('gen_ai.usage.input_tokens')), 'protobuf GenAI mapping was not applied');
		assert.ok(!uncompressedProtobuf.includes(Buffer.from('export-content-canary')), 'protobuf exporter bypassed authoritative content policy');
		assert.ok(!workerOutput.includes('exporter-secret-canary'), 'worker output leaked exporter credential');
		assert.ok(!workerOutput.includes('datadog-secret-canary'), 'worker output leaked Datadog credential');
		assert.ok(!workerOutput.includes('honeycomb-secret-canary'), 'worker output leaked Honeycomb credential');
		const byPath = new Map(successCollector.received.map((item) => [item.url, item]));
		for (const pathname of ['/collector/v1/traces', '/langfuse/v1/traces', '/phoenix/v1/traces', '/tempo/v1/traces', '/datadog/v1/traces', '/honeycomb/v1/traces']) assert.ok(byPath.has(pathname), `missing destination profile ${pathname}`);
		assert.strictEqual(byPath.get('/datadog/v1/traces').headers['dd-api-key'], 'datadog-secret-canary');
		assert.strictEqual(byPath.get('/honeycomb/v1/traces').headers['x-honeycomb-team'], 'honeycomb-secret-canary');
		assert.ok(byPath.get('/phoenix/v1/traces').body.includes(Buffer.from('openinference.span.kind')), 'Phoenix profile did not apply OpenInference');
		assert.ok(byPath.get('/langfuse/v1/traces').body.includes(Buffer.from('gen_ai.usage.input_tokens')), 'Langfuse OTLP profile lost GenAI usage');

		const statusResponse = await request('GET', '/api/telemetry/v2/export-status');
		assert.strictEqual(statusResponse.status, 200, statusResponse.body);
		const rows = JSON.parse(statusResponse.body).data.deliveries;
		assert.ok(rows.some((row) => row.profile_id === 'success' && row.status === 'sent' && row.records === 4));
		assert.ok(rows.some((row) => row.profile_id === 'retry' && row.status === 'retry' && row.records === 4));
		assert.ok(rows.some((row) => row.profile_id === 'protobuf' && row.status === 'sent' && row.records === 4));
		for (const profileId of ['collector', 'langfuse', 'phoenix', 'grafana-tempo', 'datadog', 'honeycomb']) assert.ok(rows.some((row) => row.profile_id === profileId && row.status === 'sent' && row.records === 4), `profile ${profileId} was not sent`);
		const canaryDb = new DatabaseSync(dbPath);
		canaryDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
		canaryDb.close();
		for (const candidate of [dbPath, dbPath + '-wal']) {
			if (!fs.existsSync(candidate)) continue;
			const bytes = fs.readFileSync(candidate);
			for (const canary of ['export-content-canary', 'exporter-secret-canary', 'datadog-secret-canary', 'honeycomb-secret-canary']) assert.ok(!bytes.includes(Buffer.from(canary)), `${path.basename(candidate)} retained ${canary}`);
		}
		assert.ok(rows.some((row) => row.profile_id === 'expired' && row.status === 'dropped' && row.records === 4));

		assert.ok(rows.some(row => row.profile_id === 'paused-expired' && row.status === 'dropped' && row.records === 4));
		assert.ok(rows.some(row => row.profile_id === 'invalid-headers' && row.status === 'pending' && row.paused_reason === 'invalid header environment mapping'));
		for (const profile of ['malformed-json', 'malformed-protobuf']) {
			assert.ok(rows.some(row => row.profile_id === profile && row.status === 'dead' && row.records === 4));
			assert.ok(rows.some(row => row.profile_id === profile && row.paused_reason === 'OTLP acknowledgement was malformed'));
		}

		for (const profile of ['partial-json', 'partial-protobuf']) {
			assert.ok(rows.some(row => row.profile_id === profile && row.status === 'dead' && row.records === 4),
				`partial success on ${profile} must be terminal`);
		}

		const boundDb = new DatabaseSync(dbPath);
		try {
			assert.strictEqual(boundDb.prepare("SELECT DISTINCT last_http_status FROM telemetry_export_deliveries WHERE profile_id = 'success'").get().last_http_status, 202);
			const profile = JSON.parse(fs.readFileSync(configPath, 'utf8')).exporters.find(entry => entry.id === 'success');
			fs.writeFileSync(configPath, JSON.stringify({exporters: [{...profile, timeout_seconds: 30}]}));
			const batchId = boundDb.prepare('SELECT batch_dbid FROM telemetry_records_v2 LIMIT 1').get().batch_dbid;
			const insertRecord = boundDb.prepare("INSERT INTO telemetry_records_v2 (batch_dbid, producer_name, record_id, record_type, trace_id, observed_at, canonical_json, created_at) VALUES (?, 'fixture', ?, 'span', ?, ?, ?, ?)");
			const enqueue = boundDb.prepare("INSERT INTO telemetry_export_deliveries (profile_id, record_dbid, status, created_at_ms, updated_at_ms) VALUES ('success', ?, 'pending', ?, ?)");
			const malformed = insertRecord.run(batchId, 'bound-malformed', batch.records[0].trace_id, batch.records[0].observed_at, 'invalid fixture record', String(Date.now()));
			enqueue.run(malformed.lastInsertRowid, Date.now(), Date.now());
			for (let index = 0; index < 2; index++) {
				const record = structuredClone(batch.records[index]);
				record.record_id = `bound-${index}`;
				record.span_id = String(index + 6).padStart(16, '0');
				record.attributes = Object.fromEntries(Array.from({length: 36}, (_, key) => [`watchdog.fixture.${key}`, 'é'.repeat(4000)]));
				const insert = insertRecord.run(batchId, record.record_id, record.trace_id, record.observed_at, JSON.stringify(record), String(Date.now()));
				enqueue.run(insert.lastInsertRowid, Date.now(), Date.now());
			}
		} finally { boundDb.close(); }
		const previousCount = successCollector.received.length;
		await runWorker();
		const invalidDb = new DatabaseSync(dbPath, {readOnly: true});
		try {
			const invalid = invalidDb.prepare("SELECT d.status FROM telemetry_export_deliveries d JOIN telemetry_records_v2 r ON r.id = d.record_dbid WHERE r.record_id = 'bound-malformed'").get();
			assert.equal(invalid.status, 'dead', 'malformed record must leave the queue in the same pass as valid deliveries');
		} finally { invalidDb.close(); }
		await runWorker();
		const bounded = successCollector.received.slice(previousCount);
		assert.strictEqual(bounded.length, 2, 'large multibyte records must be delivered in separate batches');
		assert.ok(bounded.every(item => item.body.length <= 512 * 1024), 'export wire bytes exceeded the batch cap');
		assert.deepStrictEqual(bounded.map(item => {
			const [span] = JSON.parse(item.body).resourceSpans[0].scopeSpans[0].spans;
			return span.attributes.find(attribute => attribute.key === 'watchdog.record.id').value.stringValue;
		}), ['bound-0', 'bound-1']);

		const journal = new DatabaseSync(dbPath);
		try {
			const ids = journal.prepare("SELECT id FROM telemetry_export_deliveries WHERE profile_id = 'success' ORDER BY id LIMIT 2").all().map(row => row.id);
			journal.prepare("UPDATE telemetry_export_deliveries SET status = 'pending', attempts = 0 WHERE id IN (?, ?)").run(...ids);
			const countBeforeOverlap = successCollector.received.length;
			let respond;
			const responseBarrier = new Promise(resolve => { respond = resolve; });
			const received = new Promise(resolve => successCollector.hold(() => {
				successCollector.hold(null);
				resolve();
				return responseBarrier;
			}));
			const firstWorker = runWorker();
			try {
				await Promise.race([received, firstWorker.then(() => assert.fail('worker exited before reaching the collector'))]);
				await assert.rejects(runWorker(), /database is locked/i);
				assert.strictEqual(successCollector.received.length, countBeforeOverlap + 1, 'overlapping worker sent another request');
			} finally {
				respond();
				successCollector.hold(null);
				await firstWorker;
			}

			journal.prepare("UPDATE telemetry_export_deliveries SET status = 'pending', attempts = 0 WHERE id IN (?, ?)").run(...ids);
			journal.exec(`CREATE TRIGGER block_worker_ack BEFORE UPDATE ON telemetry_export_deliveries
				WHEN NEW.id = ${ids[1]} AND NEW.status = 'sent'
				BEGIN SELECT RAISE(ABORT, 'fixture acknowledgement failed'); END`);
			await assert.rejects(runWorker(), /fixture acknowledgement failed/);
			const states = journal.prepare('SELECT status, attempts FROM telemetry_export_deliveries WHERE id IN (?, ?) ORDER BY id');
			assert.deepStrictEqual(states.all(...ids).map(row => [row.status, row.attempts]), [['pending', 0], ['pending', 0]],
				'first acknowledgement survived rollback of the second');
			journal.exec('DROP TRIGGER block_worker_ack');
			await runWorker();
			assert.deepStrictEqual(states.all(...ids).map(row => [row.status, row.attempts]), [['sent', 1], ['sent', 1]]);
		} finally { journal.close(); }
	} catch (error) {
		if (watchdog) error.stack += `\nWatchdog output:\n${watchdog.output().slice(-4000)}`;
		throw error;
	} finally {
		if (watchdog && watchdog.child.exitCode == null) {
			watchdog.child.kill('SIGTERM');
			await delay(200);
			if (watchdog.child.exitCode == null) watchdog.child.kill('SIGKILL');
		}
		await closeServer(successCollector && successCollector.server);
		await closeServer(retryCollector && retryCollector.server);
		await closeServer(protobufCollector && protobufCollector.server);
		fs.rmSync(tempDir, {recursive: true, force: true});
	}
}

run().then(() => console.log('exporter_conformance_suite: PASS')).catch((error) => {
	console.error(error.stack || error);
	process.exit(1);
});
