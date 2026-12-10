#!/usr/bin/env node

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function parseArgs(argv) {
	const args = { db: '', outDir: '', retentionCount: 30, encryptionKeyFile: '', opensslBin: 'openssl', resultFile: '' };
	for (let i = 0; i < argv.length; i += 1) {
		const token = String(argv[i] || '');
		if (token === '--db') args.db = String(argv[++i] || '');
		else if (token === '--out-dir') args.outDir = String(argv[++i] || '');
		else if (token === '--retention-count') args.retentionCount = Number(argv[++i]);
		else if (token === '--encryption-key-file') args.encryptionKeyFile = String(argv[++i] || '');
		else if (token === '--openssl-bin') args.opensslBin = String(argv[++i] || 'openssl');
		else if (token === '--result-file') args.resultFile = String(argv[++i] || '');
	}
	return args;
}

function emitResult(payload, fd = 1) {
	fs.writeSync(fd, JSON.stringify(payload) + '\n');
}

function run(program, args, label) {
	const result = spawnSync(program, args, { encoding: 'utf8', windowsHide: true });
	if (result.error || result.status !== 0) {
		const detail = String(result.stderr || result.stdout || result.error || '').trim();
		throw new Error(label + ' failed' + (detail ? ': ' + detail.slice(0, 500) : ''));
	}
	return String(result.stdout || '').trim();
}

function sqliteStringLiteral(value) {
	return "'" + String(value).replace(/'/g, "''") + "'";
}

function utcStamp(date = new Date()) {
	return date.toISOString().replace(/[-:]/g, '').replace('.', '');
}

function sha256(filePath) {
	const hash = crypto.createHash('sha256');
	const fd = fs.openSync(filePath, 'r');
	try {
		const buffer = Buffer.allocUnsafe(1024 * 1024);
		let bytes;
		while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
			hash.update(buffer.subarray(0, bytes));
		}
	} finally {
		fs.closeSync(fd);
	}
	return hash.digest('hex');
}

function assertSecureKeyFile(keyPath) {
	const stat = fs.statSync(keyPath);
	if (!stat.isFile()) throw new Error('Encryption key path is not a file');
	if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
		throw new Error('Encryption key file must not be accessible by group or others (use chmod 600)');
	}
}

function pruneOldBackups(outDir, retentionCount, latestPath) {
	const manifestPath = path.join(outDir, '.watchdog-backups.json');
	const knownPattern = /^watchdog-backup-\d{8}T\d{9}Z-[a-f0-9]{6}\.db(?:\.enc)?$/;
	const candidates = fs.readdirSync(outDir, {withFileTypes: true})
		.filter(entry => entry.isFile() && knownPattern.test(entry.name))
		.map(entry => path.join(outDir, entry.name))
		.filter(target => target !== latestPath)
		.sort();
	const removeCount = Math.max(0, candidates.length + 1 - retentionCount);
	const removed = candidates.slice(0, removeCount);
	for (const target of removed) {
		fs.rmSync(target, { force: true });
		fs.rmSync(target + '.sha256', { force: true });
	}
	const retained = [...candidates.slice(removeCount), latestPath].sort();
	const manifestTemp = manifestPath + '.' + crypto.randomUUID() + '.tmp';
	try {
		fs.writeFileSync(manifestTemp, JSON.stringify(retained, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
		fs.renameSync(manifestTemp, manifestPath);
	} finally {
		fs.rmSync(manifestTemp, { force: true });
	}
	return removed;
}

function main(args) {
	if (!args.db || !args.outDir) throw new Error('--db and --out-dir are required');
	if (!Number.isInteger(args.retentionCount) || args.retentionCount < 1 || args.retentionCount > 3650) {
		throw new Error('--retention-count must be an integer from 1 to 3650');
	}

	const dbPath = path.resolve(args.db);
	const outDir = path.resolve(args.outDir);
	if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) throw new Error('Watchdog database does not exist');
	if (outDir === path.dirname(dbPath)) throw new Error('Backup directory must be separate from the database directory');
	fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
	const realOutDir = fs.realpathSync(outDir);
	if (realOutDir === path.dirname(fs.realpathSync(dbPath)) || realOutDir === fs.realpathSync(path.dirname(dbPath))) {
		throw new Error('Backup directory must be separate from the database directory');
	}
	if (fs.lstatSync(outDir).isSymbolicLink()) throw new Error('Backup directory must not be a symbolic link');

	const stamp = utcStamp();
	const baseName = 'watchdog-backup-' + stamp + '-' + crypto.randomBytes(3).toString('hex') + '.db';
	const finalPath = path.join(outDir, baseName + (args.encryptionKeyFile ? '.enc' : ''));
	const checksumPath = finalPath + '.sha256';
	let resultPayload = null;

	if (fs.existsSync(finalPath) || fs.existsSync(checksumPath)) throw new Error('A backup with this timestamp already exists');
	const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-backup-'));
	const plainTemp = path.join(workDir, baseName);
	const encryptedTemp = path.join(workDir, baseName + '.enc');
	let publishDir;
	let checksumPublished = false;
	let backupPublished = false;
	try {
		// Keep staging private and on the destination volume for atomic publication.
		publishDir = fs.mkdtempSync(path.join(outDir, '.watchdog-backup-'));
		const destinationTemp = path.join(publishDir, 'backup');
		const checksumTemp = path.join(publishDir, 'checksum');
		run('sqlite3', [dbPath, '.timeout 10000', 'VACUUM INTO ' + sqliteStringLiteral(plainTemp) + ';'], 'SQLite online backup');
		const quickCheck = run('sqlite3', [plainTemp, 'PRAGMA quick_check;'], 'Backup integrity check');
		if (quickCheck.trim().toLowerCase() !== 'ok') throw new Error('Backup integrity check did not return ok');

		if (args.encryptionKeyFile) {
			const keyPath = path.resolve(args.encryptionKeyFile);
			assertSecureKeyFile(keyPath);
			run(args.opensslBin, [
				'enc', '-aes-256-cbc', '-salt', '-pbkdf2', '-iter', '200000', '-md', 'sha256',
				'-in', plainTemp, '-out', encryptedTemp, '-pass', 'file:' + keyPath,
			], 'Backup encryption');
		}
		const completedTemp = args.encryptionKeyFile ? encryptedTemp : plainTemp;
		fs.copyFileSync(completedTemp, destinationTemp, fs.constants.COPYFILE_EXCL);
		fs.chmodSync(destinationTemp, 0o600);
		const stat = fs.statSync(destinationTemp);
		const digest = sha256(destinationTemp);
		fs.writeFileSync(checksumTemp, digest + '  ' + path.basename(finalPath) + '\n', { mode: 0o600, flag: 'wx' });
		fs.renameSync(checksumTemp, checksumPath);
		checksumPublished = true;
		// The dashboard discovers the backup by its final database filename.
		fs.renameSync(destinationTemp, finalPath);
		backupPublished = true;
		const removed = pruneOldBackups(outDir, args.retentionCount, finalPath);
		resultPayload = {
			ok: true,
			path: finalPath,
			checksum_path: checksumPath,
			sha256: digest,
			size_bytes: stat.size,
			encrypted: Boolean(args.encryptionKeyFile),
			retention_removed: removed.length,
		};
	} finally {
		if (checksumPublished && !backupPublished) fs.rmSync(checksumPath, { force: true });
		if (publishDir) fs.rmSync(publishDir, { recursive: true, force: true });
		fs.rmSync(workDir, { recursive: true, force: true });
	}
	return resultPayload;
}

const cliArgs = parseArgs(process.argv.slice(2));
let resultFd;
try {
	// Claim the result file before any backup or retention work.
	if (cliArgs.resultFile) resultFd = fs.openSync(path.resolve(cliArgs.resultFile), 'wx', 0o600);
} catch (err) {
	fs.writeSync(2, 'Cannot create backup result file: ' + err.message + '\n');
	process.exit(1);
}
let payload;
try {
	payload = main(cliArgs);
} catch (err) {
	payload = { ok: false, error: String(err && err.message ? err.message : err || 'Backup failed') };
}
try {
	emitResult(payload, resultFd);
} finally {
	if (resultFd !== undefined) fs.closeSync(resultFd);
}
process.exitCode = payload.ok ? 0 : 1;
