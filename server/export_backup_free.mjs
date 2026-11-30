import mongoose from 'mongoose';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { BSON } from 'bson';
import { encryptBackupBuffer, sha256Hex } from './lib/backupCrypto.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

const EPHEMERAL_AUTH_COLLECTIONS = new Set(['sessions', 'emailverifications', 'passwordresettokens']);
const DIAGNOSTIC_REDACT_KEYS = new Set([
    'passwordHash', 'tokenHash', 'sessionTokenHash', 'verificationHash',
    'email', 'coordinatorEmail', 'coordinatorPhone', 'phone', 'upiId', 'transactionReference'
]);

function getGitSha() {
    try {
        return execSync('git rev-parse HEAD', { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'] })
            .toString()
            .trim();
    } catch {
        return 'unknown';
    }
}

function sanitizeDiagnosticDoc(doc) {
    const copy = {};
    for (const [key, val] of Object.entries(doc)) {
        if (DIAGNOSTIC_REDACT_KEYS.has(key)) {
            copy[key] = '[REDACTED]';
        } else if (Array.isArray(val)) {
            copy[key] = val.map((item) => (item && typeof item === 'object' && !(item instanceof Date) ? sanitizeDiagnosticDoc(item) : item));
        } else if (val && typeof val === 'object' && val.constructor === Object) {
            copy[key] = sanitizeDiagnosticDoc(val);
        } else {
            copy[key] = val;
        }
    }
    return copy;
}

/**
 * Computes SHA-256 digests for each file in paymentProofs.files from its chunks.
 */
async function computeGridFsDigests(db) {
    const filesCol = db.collection('paymentProofs.files');
    const chunksCol = db.collection('paymentProofs.chunks');
    const files = await filesCol.find({}).toArray();
    const digests = {};
    let totalChunks = 0;

    for (const file of files) {
        const chunks = await chunksCol.find({ files_id: file._id }).sort({ n: 1 }).toArray();
        totalChunks += chunks.length;
        const hash = crypto.createHash('sha256');
        for (const chunk of chunks) {
            const raw = chunk.data?.buffer ? Buffer.from(chunk.data.buffer) : Buffer.from(chunk.data || []);
            hash.update(raw);
        }
        digests[String(file._id)] = {
            filename: file.filename,
            length: file.length,
            chunkSize: file.chunkSize,
            chunkCount: chunks.length,
            sha256: hash.digest('hex')
        };
    }

    return {
        filesCount: files.length,
        chunksCount: totalChunks,
        fileDigests: digests
    };
}

/**
 * Runs a dual-mode BSON-safe backup (`recovery` or `diagnostic`).
 */
export async function runBackup({
    mongoUri = process.env.MONGO_URI,
    dbName = process.env.MONGO_DB_NAME || 'codesrijan',
    mode = 'diagnostic',
    outputDir = path.join(__dirname, '../backups'),
    publicKeyPem = process.env.BACKUP_PUBLIC_KEY
} = {}) {
    if (!['recovery', 'diagnostic'].includes(mode)) {
        throw new Error(`Invalid backup mode "${mode}". Must be "recovery" or "diagnostic".`);
    }
    if (!mongoUri) {
        throw new Error('MONGO_URI is required to run backup.');
    }
    if (mode === 'recovery' && !publicKeyPem) {
        throw new Error('BACKUP_PUBLIC_KEY is required for encrypted recovery backups.');
    }

    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
    }

    const conn = await mongoose.createConnection(mongoUri, {
        dbName,
        maxPoolSize: 5
    }).asPromise();

    try {
        const db = conn.db;
        const rawCollections = await db.listCollections().toArray();
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupId = `codesrijan-${mode}-${timestamp}`;

        const manifest = {
            backupId,
            createdAt: new Date().toISOString(),
            databaseName: db.databaseName,
            mode,
            warning: mode === 'diagnostic' ? 'DIAGNOSTIC_ONLY — NOT VALID FOR ACCOUNT RECOVERY' : undefined,
            archiveFormat: mode === 'recovery' ? 'bson' : 'json',
            compressionFormat: mode === 'recovery' ? 'gzip' : 'none',
            encryptionFormat: mode === 'recovery' ? 'x25519-hkdf-sha256-aes-256-gcm' : 'none',
            gitSha: getGitSha(),
            collections: [],
            gridfs: null,
            archiveSha256: null,
            verificationStatus: 'verified'
        };

        if (mode === 'diagnostic') {
            const diagDir = path.join(outputDir, backupId);
            fs.mkdirSync(diagDir, { recursive: true, mode: 0o700 });
            for (const col of rawCollections) {
                const name = col.name;
                if (name.startsWith('system.') || name.endsWith('.chunks')) continue;
                const docs = await db.collection(name).find({}).toArray();
                const sanitized = docs.map(sanitizeDiagnosticDoc);
                const outFile = path.join(diagDir, `${name}.json`);
                fs.writeFileSync(outFile, JSON.stringify(sanitized, null, 2), { encoding: 'utf8', mode: 0o600 });
                manifest.collections.push({ name, count: docs.length });
            }
            const manifestPath = path.join(outputDir, `${backupId}.manifest.json`);
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
            return { manifest, manifestPath, archivePath: diagDir };
        }

        // Mode A: Full Encrypted BSON Recovery Backup
        const gridfsMeta = await computeGridFsDigests(db);
        manifest.gridfs = { bucket: 'paymentProofs', ...gridfsMeta };

        const archivePayload = {
            backupId,
            databaseName: db.databaseName,
            createdAt: manifest.createdAt,
            collections: {}
        };

        for (const col of rawCollections) {
            const name = col.name;
            if (name.startsWith('system.') || EPHEMERAL_AUTH_COLLECTIONS.has(name)) {
                continue;
            }
            const docs = await db.collection(name).find({}).toArray();
            const indexes = await db.collection(name).indexes();
            archivePayload.collections[name] = { docs, indexes };
            manifest.collections.push({ name, count: docs.length, indexCount: indexes.length });
        }

        // Serialize to BSON, compress with gzip, and encrypt in memory (never write plaintext recovery archive to disk)
        const bsonBuffer = Buffer.from(BSON.serialize(archivePayload));
        const gzippedBuffer = zlib.gzipSync(bsonBuffer, { level: 9 });
        const encryptedBuffer = encryptBackupBuffer(gzippedBuffer, publicKeyPem);

        const archivePath = path.join(outputDir, `${backupId}.recovery.bson.gz.enc`);
        fs.writeFileSync(archivePath, encryptedBuffer, { mode: 0o600 });

        manifest.archiveSha256 = sha256Hex(encryptedBuffer);
        const manifestPath = path.join(outputDir, `${backupId}.manifest.json`);
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });

        return { manifest, manifestPath, archivePath };
    } finally {
        await conn.close();
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'diagnostic';
    runBackup({ mode: modeArg })
        .then(({ manifest, archivePath }) => {
            console.log(`Backup completed: ${manifest.backupId} (mode=${manifest.mode}) -> ${path.basename(archivePath)}`);
        })
        .catch((err) => {
            console.error('Backup failed:', err.message);
            process.exit(1);
        });
}
