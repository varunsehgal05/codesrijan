import mongoose from 'mongoose';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BSON } from 'bson';
import { decryptBackupBuffer, sha256Hex } from './lib/backupCrypto.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTECTED_PRODUCTION_DBS = new Set(['codesrijan', 'production', 'prod']);
const EPHEMERAL_AUTH_COLLECTIONS = ['sessions', 'emailverifications', 'passwordresettokens'];

/**
 * Validates GridFS files and chunks independently after restoration.
 */
export async function validateRestoredGridFs(db, expectedFileDigests = {}) {
    const filesCol = db.collection('paymentProofs.files');
    const chunksCol = db.collection('paymentProofs.chunks');
    const files = await filesCol.find({}).toArray();
    const allChunks = await chunksCol.find({}).toArray();

    const fileIds = new Set(files.map((f) => String(f._id)));

    // 1. Detect orphaned chunks referencing a non-existent file
    for (const chunk of allChunks) {
        if (!fileIds.has(String(chunk.files_id))) {
            throw new Error(`Orphaned GridFS chunk detected for missing files_id: ${String(chunk.files_id)}`);
        }
    }

    const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'paymentProofs' });
    const verifiedFiles = [];

    // 2. Validate each file's chunk sequence, count, stream readability, and SHA-256
    for (const file of files) {
        const chunks = await chunksCol.find({ files_id: file._id }).sort({ n: 1 }).toArray();
        const chunkSize = file.chunkSize || 261120;
        const expectedCount = file.length === 0 ? 0 : Math.ceil(file.length / chunkSize);

        if (chunks.length !== expectedCount) {
            throw new Error(
                `GridFS chunk count mismatch for ${file._id}: expected ${expectedCount}, found ${chunks.length}`
            );
        }

        for (let i = 0; i < chunks.length; i++) {
            if (chunks[i].n !== i) {
                throw new Error(
                    `GridFS chunk sequence gap/mismatch for ${file._id}: expected n=${i}, found n=${chunks[i].n}`
                );
            }
        }

        // Reconstruct stream via GridFSBucket to verify readability and SHA-256
        const downloaded = await new Promise((resolve, reject) => {
            const parts = [];
            const stream = bucket.openDownloadStream(file._id);
            stream.on('data', (d) => parts.push(d));
            stream.on('error', reject);
            stream.on('end', () => resolve(Buffer.concat(parts)));
        });

        const actualSha256 = crypto.createHash('sha256').update(downloaded).digest('hex');
        const expectedMeta = expectedFileDigests[String(file._id)];
        if (expectedMeta && expectedMeta.sha256 && actualSha256 !== expectedMeta.sha256) {
            throw new Error(
                `GridFS SHA-256 mismatch for ${file._id}: expected ${expectedMeta.sha256}, got ${actualSha256}`
            );
        }

        verifiedFiles.push({
            fileId: String(file._id),
            filename: file.filename,
            length: downloaded.length,
            chunkCount: chunks.length,
            sha256: actualSha256
        });
    }

    return {
        filesCount: files.length,
        chunksCount: allChunks.length,
        verifiedFiles
    };
}

/**
 * Safely restores an encrypted recovery backup into an isolated staging database.
 */
export async function restoreBackup({
    mongoUri = process.env.STAGING_MONGO_URI || process.env.MONGO_URI,
    targetDbName,
    manifestPath,
    archivePath,
    privateKeyPem = process.env.BACKUP_PRIVATE_KEY
} = {}) {
    const startMs = Date.now();

    if (!targetDbName || typeof targetDbName !== 'string' || !/^[a-zA-Z0-9_-]{3,64}$/.test(targetDbName)) {
        throw new Error('A valid non-empty staging targetDbName is required.');
    }
    if (PROTECTED_PRODUCTION_DBS.has(targetDbName.trim().toLowerCase())) {
        throw new Error(`SAFETY GUARD: Refusing to restore into protected production database "${targetDbName}".`);
    }
    if (!mongoUri) {
        throw new Error('Staging MongoDB URI is required.');
    }
    if (!manifestPath || !fs.existsSync(manifestPath)) {
        throw new Error('Backup manifest file not found.');
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.mode !== 'recovery') {
        throw new Error(
            `MODE GUARD: Refusing to restore "${manifest.mode}" export (${manifest.warning || 'not a recovery backup'}).`
        );
    }
    if (!archivePath || !fs.existsSync(archivePath)) {
        throw new Error('Encrypted recovery archive file not found.');
    }

    const encryptedBuffer = fs.readFileSync(archivePath);
    const actualArchiveSha = sha256Hex(encryptedBuffer);
    if (!manifest.archiveSha256 || actualArchiveSha !== manifest.archiveSha256) {
        throw new Error('Archive SHA-256 integrity check failed before decryption.');
    }

    // Decrypt and decompress in memory
    const gzippedBuffer = decryptBackupBuffer(encryptedBuffer, privateKeyPem);
    const bsonBuffer = zlib.gunzipSync(gzippedBuffer);
    const archive = BSON.deserialize(bsonBuffer);

    const conn = await mongoose.createConnection(mongoUri, {
        dbName: targetDbName,
        maxPoolSize: 5
    }).asPromise();

    try {
        const db = conn.db;
        const restoredCollections = [];

        for (const [colName, colData] of Object.entries(archive.collections || {})) {
            if (EPHEMERAL_AUTH_COLLECTIONS.includes(colName)) continue;

            const col = db.collection(colName);
            await col.deleteMany({});
            if (Array.isArray(colData.docs) && colData.docs.length > 0) {
                await col.insertMany(colData.docs, { ordered: true });
            }

            if (Array.isArray(colData.indexes)) {
                for (const idx of colData.indexes) {
                    if (idx.name === '_id_') continue;
                    const { key, v, ns, ...opts } = idx;
                    await col.createIndex(key, opts).catch(() => {});
                }
            }

            restoredCollections.push({ name: colName, count: colData.docs?.length || 0 });
        }

        // Explicitly invalidate any ephemeral sessions & verification/reset tokens
        for (const ephemeralCol of EPHEMERAL_AUTH_COLLECTIONS) {
            await db.collection(ephemeralCol).deleteMany({});
        }

        const gridfsValidation = await validateRestoredGridFs(db, manifest.gridfs?.fileDigests || {});

        return {
            status: 'RESTORED_STAGING',
            targetDbName,
            sourceBackupId: manifest.backupId,
            durationMs: Date.now() - startMs,
            restoredCollections,
            ephemeralSessionsInvalidated: true,
            gridfsValidation
        };
    } finally {
        await conn.close();
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    const targetDb = process.argv.find((a) => a.startsWith('--target-db='))?.split('=')[1];
    const manifestArg = process.argv.find((a) => a.startsWith('--manifest='))?.split('=')[1];
    const archiveArg = process.argv.find((a) => a.startsWith('--archive='))?.split('=')[1];
    restoreBackup({ targetDbName: targetDb, manifestPath: manifestArg, archivePath: archiveArg })
        .then((report) => {
            console.log(JSON.stringify(report, null, 2));
        })
        .catch((err) => {
            console.error('Restore failed:', err.message);
            process.exit(1);
        });
}
