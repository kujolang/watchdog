import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const root = new URL('../', import.meta.url);
const directory = await mkdtemp(join(tmpdir(), 'watchdog-pricing-refresh-'));
const output = join(directory, 'catalog.json');
const original = '{"original":true}\n';
const {aliases} = JSON.parse(await readFile(new URL('config/openrouter_pricing_aliases.json', root), 'utf8'));
const models = [...new Set(Object.values(aliases))].map(id => ({
	id, pricing: {prompt: '0.000001', completion: '0.000002'},
}));
models.push({id: 'fixture/invalid-rate', pricing: {prompt: true, completion: '1e308'}});
const server = createServer((req, res) => {
	if (req.url === '/oversized') {
		res.end(Buffer.alloc(16 * 1024 * 1024 + 1, 32));
		return;
	}
	res.end(JSON.stringify({data: req.url === '/empty' ? [] : models}));
});

function run(path) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [
			'scripts/refresh_openrouter_pricing_catalog.js',
			`--source-url=http://127.0.0.1:${server.address().port}${path}`,
			`--output=${output}`,
		], {cwd: root, stdio: ['ignore', 'ignore', 'pipe']});
		let stderr = '';
		child.stderr.on('data', chunk => { stderr += chunk; });
		child.once('error', reject);
		child.once('close', status => resolve({status, stderr}));
	});
}

try {
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	await writeFile(output, original);
	for (const [path, expected] of [['/empty', /contains no models/], ['/oversized', /exceeds 16 MiB/]]) {
		const failed = await run(path);
		assert.equal(failed.status, 1);
		assert.match(failed.stderr, expected);
		assert.equal(await readFile(output, 'utf8'), original);
	}
	const success = await run('/valid');
	assert.equal(success.status, 0, success.stderr);
	const catalog = JSON.parse(await readFile(output, 'utf8'));
	assert.equal(catalog.model_count, models.length);
	assert.equal(catalog.alias_count, Object.keys(aliases).length);
	assert.equal(catalog.models['fixture/invalid-rate'].has_pricing, false);
	assert.deepEqual(await readdir(directory), ['catalog.json']);
	console.log('pricing_refresh_publication_check: PASS');
} finally {
	await new Promise(resolve => server.close(resolve));
	await rm(directory, {recursive: true, force: true});
}
