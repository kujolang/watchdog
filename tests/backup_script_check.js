const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function run(args, nodeArgs = []) {
	return spawnSync(process.execPath, [...nodeArgs, 'scripts/watchdog_backup.js', ...args], {
		cwd: ROOT,
		encoding: 'utf8',
	});
}

function parseResult(result) {
	return JSON.parse(String(result.stdout || '').trim());
}

function runTest() {
	const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-backup-'));
	const db = path.join(temp, 'data', 'watchdog.db');
	const backups = path.join(temp, 'Dropbox', 'Watchdog Backups');
	const key = path.join(temp, 'backup.key');
	fs.mkdirSync(path.dirname(db), { recursive: true });
	let sqlite = spawnSync('sqlite3', [db, 'CREATE TABLE proof(value TEXT); INSERT INTO proof VALUES (\'preserved\');'], { encoding: 'utf8' });
	assert.strictEqual(sqlite.status, 0, sqlite.stderr);

	try {
		let result = run(['--db', db, '--out-dir', backups, '--retention-count', '2']);
		assert.strictEqual(result.status, 0, result.stderr || result.stdout);
		let payload = parseResult(result);
		assert.strictEqual(payload.ok, true);
		assert.strictEqual(payload.encrypted, false);
		assert.ok(fs.existsSync(payload.path));
		assert.ok(fs.existsSync(payload.checksum_path));
		assert.strictEqual(payload.sha256, crypto.createHash('sha256').update(fs.readFileSync(payload.path)).digest('hex'));
		assert.strictEqual(fs.readFileSync(payload.checksum_path, 'utf8'), payload.sha256 + '  ' + path.basename(payload.path) + '\n');
		sqlite = spawnSync('sqlite3', [payload.path, 'SELECT value FROM proof;'], { encoding: 'utf8' });
		assert.strictEqual(sqlite.stdout.trim(), 'preserved');

		fs.writeFileSync(key, 'test-only-backup-passphrase\n', { mode: 0o600 });
		result = run(['--db', db, '--out-dir', backups, '--retention-count', '2', '--encryption-key-file', key]);
		assert.strictEqual(result.status, 0, result.stderr || result.stdout);
		payload = parseResult(result);
		assert.strictEqual(payload.encrypted, true);
		assert.ok(payload.path.endsWith('.db.enc'));
		assert.ok(fs.existsSync(payload.path));
		const decrypted = path.join(temp, 'restored.db');
		const decrypt = spawnSync('openssl', [
			'enc', '-d', '-aes-256-cbc', '-pbkdf2', '-iter', '200000', '-md', 'sha256',
			'-in', payload.path, '-out', decrypted, '-pass', 'file:' + key,
		], { encoding: 'utf8' });
		assert.strictEqual(decrypt.status, 0, decrypt.stderr);
		sqlite = spawnSync('sqlite3', [decrypted, 'PRAGMA quick_check; SELECT value FROM proof;'], { encoding: 'utf8' });
		assert.strictEqual(sqlite.stdout.trim(), 'ok\npreserved');

		const resultFile = path.join(temp, 'backup-result.json');
		result = run(['--db', db, '--out-dir', backups, '--retention-count', '2', '--result-file', resultFile]);
		assert.strictEqual(result.status, 0, result.stderr || result.stdout);
		assert.strictEqual(result.stdout, '');
		assert.strictEqual(JSON.parse(fs.readFileSync(resultFile, 'utf8')).ok, true);
		const priorReceipt = fs.readFileSync(resultFile, 'utf8');
		const duplicate = run(['--db', db, '--out-dir', backups, '--retention-count', '2', '--result-file', resultFile]);
		assert.strictEqual(duplicate.status, 1, 'existing receipt must be reserved before backup runs');
		assert.strictEqual(fs.readFileSync(resultFile, 'utf8'), priorReceipt);
		const databaseAlias = path.join(temp, 'database-directory-alias');
		fs.symlinkSync(path.dirname(db), databaseAlias, 'dir');
		const aliased = run(['--db', db, '--out-dir', databaseAlias]);
		assert.strictEqual(aliased.status, 1, 'backup destination must be separate after resolving aliases');
		const retained = fs.readdirSync(backups).filter(name => /^watchdog-backup-.*\.db(?:\.enc)?$/.test(name));
		assert.strictEqual(retained.length, 2);

		fs.rmSync(path.join(backups, '.watchdog-backups.json'), { force: true });
		const orphanName = 'watchdog-backup-20000101T000000000Z-aaaaaa.db';
		fs.writeFileSync(path.join(backups, orphanName), 'orphaned-manifest-entry');
		fs.writeFileSync(path.join(backups, orphanName + '.sha256'), 'stale checksum');
		result = run(['--db', db, '--out-dir', backups, '--retention-count', '2']);
		assert.strictEqual(result.status, 0, result.stderr || result.stdout);
		const failedPublishDir = path.join(temp, 'failed-checksum');
		const injectFailure = path.join(temp, 'fail-checksum.cjs');
		fs.writeFileSync(injectFailure, `
			const fs = require('node:fs');
			const rename = fs.renameSync;
			fs.renameSync = (from, to) => {
				if (to.endsWith('.sha256')) throw new Error('fixture checksum publication failed');
				return rename(from, to);
			};
		`);
		const failure = run(['--db', db, '--out-dir', failedPublishDir], ['--require', injectFailure]);
		assert.strictEqual(failure.status, 1, failure.stderr || failure.stdout);
		assert.match(parseResult(failure).error, /fixture checksum publication failed/);
		assert.deepStrictEqual(fs.readdirSync(failedPublishDir), [], 'failed checksum publication left a discoverable backup');

		const retainedAfterManifestLoss = fs.readdirSync(backups).filter(name => /^watchdog-backup-.*\.db(?:\.enc)?$/.test(name));
		assert.strictEqual(retainedAfterManifestLoss.length, 2, 'retention should inventory files even when the manifest is missing');
		assert.strictEqual(fs.existsSync(path.join(backups, orphanName)), false, 'old orphaned backup should be pruned');
		console.log('backup_script_check: PASS');
	} finally {
		fs.rmSync(temp, { recursive: true, force: true });
	}
}

try {
	runTest();
} catch (err) {
	console.error('backup_script_check: FAIL');
	console.error(err && err.stack ? err.stack : err);
	process.exit(1);
}
