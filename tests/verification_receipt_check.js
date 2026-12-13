const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-verification-receipt-'));
try {
	const runner = path.join(root, 'scripts', 'verify.js');
	const tests = path.join(root, 'tests');
	const out = path.join(root, 'receipts');
	fs.mkdirSync(path.dirname(runner));
	fs.mkdirSync(tests);
	fs.mkdirSync(out);
	fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'verify.js'), runner);
	fs.writeFileSync(path.join(tests, 'a.js'), "console.log('first')\n");
	fs.writeFileSync(path.join(tests, 'b.js'), "console.log('second')\n");
	const blockedLog = path.join(out, 'b.js.log');
	fs.mkdirSync(blockedLog);
	const env = {...process.env, WDG_VERIFICATION_DIR: out};
	const interrupted = spawnSync(process.execPath, [runner], {env, encoding: 'utf8'});
	assert.equal(interrupted.status, 1);
	assert.match(interrupted.stderr, /Verification stopped after 1\/2 checks/);
	const readReceipt = () => JSON.parse(fs.readFileSync(path.join(out, 'receipt.json'), 'utf8'));
	const partial = readReceipt();
	assert.equal(partial.complete, false);
	assert.equal(partial.total, 2);
	assert.equal(partial.passed, 1);
	assert.equal(partial.results[0].test, 'a.js');
	assert.match(partial.error, /EISDIR/);
	fs.rmdirSync(blockedLog);
	const completed = spawnSync(process.execPath, [runner], {env, encoding: 'utf8'});
	assert.equal(completed.status, 0, completed.stderr);
	assert.equal(readReceipt().complete, true);
	assert.equal(readReceipt().passed, 2);
	assert.ok(!fs.readdirSync(out).some(name => name.startsWith('.receipt-')));
	console.log('verification_receipt_check: PASS');
} finally {
	fs.rmSync(root, {recursive: true, force: true});
}
