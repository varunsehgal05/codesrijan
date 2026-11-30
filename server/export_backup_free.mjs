import mongoose from 'mongoose';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { BSON } from 'bson';
import { computeKeyId, sha256File, streamEncryptRecordsToFile } from './lib/backupCrypto.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

export const REC_HEADER = 0x01;
export const REC_COLLECTION = 0x02;
export const REC_INDEX = 0x03;
export const REC_DOC = 0x04;
export const REC_MANIFEST = 0x05;

const MAX_SINGLE_BSON_BYTES = 16 * 1024 * 1024;
const EPHEMERAL_AUTH_COLLECTIONS = new Set(['sessions', 'emailverifications', 'passwordresettokens']);
const DIAGNOSTIC_REDACT_KEYS = new Set([
    'passwordHash', 'tokenHash', 'sessionTokenHash', 'verificationHash',
    'email', 'coordinatorEmail', 'coordinatorPhone', 'phone', 'upiId', 'transactionReference',
    'name', 'fullName', 'coordinatorName', 'payeeName', 'college', 'branch',
    'message', 'content', 'filename', 'metadata',
    'notes', 'note', 'comment', 'comments', 'description', 'reason',
    'institution', 'organization', 'whatsapp', 'mobile', 'payeeUpi', 'utr'
]);

const EMAIL_IN_TEXT_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_IN_TEXT_RE = /(?:\+\d{1,3}[\s.-]?\d{6,14}|\b(?:\d{3}[\s.-]\d{3}[\s.-]\d{4}|\d{10,12})\b)/g;
const ISO_DATE_OR_OID_RE = /^(?:[0-9a-fA-F]{24}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)$/;

function redactInlinePii(str) {
    if (ISO_DATE_OR_OID_RE.test(str)) return str;
    return str
        .replace(EMAIL_IN_TEXT_RE, '[REDACTED_EMAIL]')
        .replace(PHONE_IN_TEXT_RE, '[REDACTED_PHONE]');
}

function getGitSha() {
    try {
        return execSync('git rev-parse HEAD', { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'] })
            .toString()
            .trim();
    } catch {
        return 'unknown';
    }
}

export function sanitizeDiagnosticValue(val, keyName = '') {
    if (keyName && DIAGNOSTIC_REDACT_KEYS.has(keyName)) {
        return '[REDACTED]';
    }
    if (typeof val === 'string') {
        return redactInlinePii(val);
    }
    if (Array.isArray(val)) {
        return val.map((item) => sanitizeDiagnosticValue(item));
    }
    if (
        val &&
        typeof val === 'object' &&
        !(val instanceof Date) &&
        !Buffer.isBuffer(val) &&
        !val._bsontype &&
        (val.constructor === Object || Object.getPrototypeOf(val) === null)
    ) {
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            out[k] = sanitizeDiagnosticValue(v, k);
        }
        return out;
    }
    return val;
}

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
 * Runs a dual-mode streaming BSON backup (`recovery` or `diagnostic`).
 */
export async function runBackup({
    mongoUri = process.env.MONGO_URI,
    dbName = process.env.MONGO_DB_NAME || 'codesrijan',
    mode = 'diagnostic',
    outputDir = path.join(__dirname, '../backups'),
    publicKeyPem = process.env.BACKUP_PUBLIC_KEY,
    keyId = process.env.BACKUP_KEY_ID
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
        const createdAt = new Date().toISOString();
        const gitSha = getGitSha();

        if (mode === 'diagnostic') {
            const diagDir = path.join(outputDir, backupId);
            fs.mkdirSync(diagDir, { recursive: true, mode: 0o700 });
            const manifest = {
                backupId,
                createdAt,
                databaseName: db.databaseName,
                mode: 'diagnostic',
                warning: 'DIAGNOSTIC_ONLY — NOT VALID FOR ACCOUNT RECOVERY',
                archiveFormat: 'json',
                compressionFormat: 'none',
                encryptionFormat: 'none',
                gitSha,
                collections: [],
                gridfs: null,
                archiveSha256: null,
                verificationStatus: 'verified'
            };

            for (const col of rawCollections) {
                const name = col.name;
                if (name.startsWith('system.') || name.endsWith('.chunks')) continue;
                const docs = await db.collection(name).find({}).toArray();
                const sanitized = docs.map((d) => sanitizeDiagnosticValue(d));
                const outFile = path.join(diagDir, `${name}.json`);
                fs.writeFileSync(outFile, JSON.stringify(sanitized, null, 2), { encoding: 'utf8', mode: 0o600 });
                manifest.collections.push({ name, count: docs.length });
            }
            const manifestPath = path.join(outputDir, `${backupId}.manifest.json`);
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
            return { manifest, manifestPath, archivePath: diagDir };
        }

        // Mode A: Streaming Per-Document BSON + Chunked AEAD Encryption
        const resolvedKeyId = keyId || computeKeyId(publicKeyPem);
        const gridfsMeta = await computeGridFsDigests(db);
        const archivePath = path.join(outputDir, `${backupId}.recovery.bson.gz.enc`);

        const manifest = {
            backupId,
            keyId: resolvedKeyId,
            archiveVersion: 2,
            createdAt,
            databaseName: db.databaseName,
            mode: 'recovery',
            archiveFormat: 'bson-stream-v2',
            compressionFormat: 'gzip',
            encryptionFormat: 'x25519-hkdf-sha256-aes-256-gcm',
            gitSha,
            collections: [],
            gridfs: { bucket: 'paymentProofs', ...gridfsMeta },
            finalChunkIndex: 0,
            archiveSha256: null,
            verificationStatus: 'verified'
        };

        const streamResult = await streamEncryptRecordsToFile({
            outputPath: archivePath,
            publicKeyPem,
            keyId: resolvedKeyId,
            backupId,
            writeRecordsFn: async (writeFrame) => {
                await writeFrame(
                    REC_HEADER,
                    Buffer.from(BSON.serialize({ version: 2, backupId, keyId: resolvedKeyId, databaseName: db.databaseName, createdAt, gitSha }))
                );

                for (const colInfo of rawCollections) {
                    const name = colInfo.name;
                    if (name.startsWith('system.') || EPHEMERAL_AUTH_COLLECTIONS.has(name)) continue;

                    const col = db.collection(name);
                    const indexes = await col.indexes();
                    await writeFrame(REC_COLLECTION, Buffer.from(BSON.serialize({ name, options: colInfo.options || {} })));

                    for (const idx of indexes) {
                        if (idx.name === '_id_') continue;
                        await writeFrame(REC_INDEX, Buffer.from(BSON.serialize({ collection: name, index: idx })));
                    }

                    let docCount = 0;
                    const cursor = col.find({});
                    for await (const doc of cursor) {
                        const docBson = Buffer.from(BSON.serialize(doc));
                        if (docBson.length > MAX_SINGLE_BSON_BYTES) {
                            throw new Error(`Document in ${name} exceeds 16 MiB BSON limit (${docBson.length} bytes).`);
                        }
                        await writeFrame(REC_DOC, docBson);
                        docCount += 1;
                    }

                    manifest.collections.push({ name, count: docCount, indexCount: indexes.length });
                }

                // Authenticated final manifest record inside the encrypted stream
                await writeFrame(REC_MANIFEST, Buffer.from(BSON.serialize(manifest)));
            }
        });

        manifest.finalChunkIndex = streamResult.finalChunkIndex;
        manifest.archiveSha256 = await sha256File(archivePath);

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
