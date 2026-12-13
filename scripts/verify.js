#!/usr/bin/env node
// Keep detailed per-check evidence off the console; emit a compact receipt.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const out = path.resolve(root, process.env.WDG_VERIFICATION_DIR || 'tmp/verification');
fs.mkdirSync(out, {recursive: true});
// Backup tests set their own private directories. Other fixtures must never
// schedule backups or run retention in an operator's configured folder.
const testEnv = {
	...process.env,
	WDG_BACKUP_ENABLED: 'false',
	WDG_BACKUP_DIR: path.join(out, 'backup-fixtures'),
};
const tests = fs.readdirSync(path.join(root, 'tests')).filter(name => /\.(?:js|mjs)$/.test(name) && !name.startsWith('_')).sort();
const results = [];
const receiptPath = path.join(out, 'receipt.json');
const stageDir = fs.mkdtempSync(path.join(out, '.receipt-'));
const stagedReceipt = path.join(stageDir, 'receipt.json');

function checkpoint(complete, error) {
	const receipt = {
		passed: results.filter(x => x.status === 'passed').length,
		failed: results.filter(x => x.status === 'failed').length,
		skipped: results.filter(x => x.status === 'skipped').length,
		results, complete, total: tests.length, ...(error ? {error} : {}),
	};
	fs.writeFileSync(stagedReceipt, JSON.stringify(receipt, null, 2) + '\n');
	fs.renameSync(stagedReceipt, receiptPath);
	return receipt;
}

function runTest(name) {
	if (name === 'agents_sdk_shared_client_integration.mjs' && !process.env.AGENTS_SDK_PATH) {
		return {test: name, status: 'skipped', reason: 'Set AGENTS_SDK_PATH to run the external integration'};
	}
	const log = path.join(out, name + '.log');
	const fd = fs.openSync(log, 'w');
	const start = performance.now();
	let result;
	try {
		result = spawnSync(process.execPath, [path.join('tests', name)], {cwd: root, env: testEnv, stdio: ['ignore', fd, fd]});
	} finally { fs.closeSync(fd); }
	const passed = !result.error && result.status === 0;
	console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
	if (!passed) console.error(`Details: ${log}${result.error ? ': ' + result.error.message : ''}`);
	return {test: name, status: passed ? 'passed' : 'failed', exit_code: result.status, signal: result.signal, seconds: (performance.now() - start) / 1000, log, ...(result.error ? {error: result.error.message} : {})};
}

try {
	checkpoint(false);
	for (const name of tests) {
		results.push(runTest(name));
		checkpoint(false);
	}
	const receipt = checkpoint(true);
	console.log(`Verification: ${receipt.passed} passed, ${receipt.failed} failed, ${receipt.skipped} skipped; ${receiptPath}`);
	process.exitCode = receipt.failed ? 1 : 0;
} catch (error) {
	process.exitCode = 1;
	console.error(`Verification stopped after ${results.length}/${tests.length} checks: ${error.message}`);
	try {
		checkpoint(false, error.message);
	} catch (receiptError) {
		console.error(`Could not update ${receiptPath}: ${receiptError.message}`);
	}
} finally {
	fs.rmSync(stageDir, {recursive: true, force: true});
}
