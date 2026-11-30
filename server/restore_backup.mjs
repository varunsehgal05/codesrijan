import mongoose from 'mongoose';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BSON } from 'bson';
import { sha256File, streamDecryptRecordsFromFile } from './lib/backupCrypto.mjs';
import { REC_COLLECTION, REC_DOC, REC_HEADER, REC_INDEX, REC_MANIFEST } from './export_backup_free.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTECTED_PRODUCTION_DBS = new Set(['codesrijan', 'production', 'prod']);
const EPHEMERAL_AUTH_COLLECTIONS = ['sessions', 'emailverifications', 'passwordresettokens'];

function extractMongoHost(uri) {
    try {
        const normalized = uri.replace(/^mongodb\+srv:\/\//, 'https://').replace(/^mongodb:\/\//, 'http://');
        return new URL(normalized).hostname.toLowerCase();
    } catch {
        return '';
    }
}

export async function validateRestoredGridFs(db, expectedFileDigests = {}) {
    const filesCol = db.collection('paymentProofs.files');
    const chunksCol = db.collection('paymentProofs.chunks');
    const files = await filesCol.find({}).toArray();
    const allChunks = await chunksCol.find({}).toArray();

    const fileIds = new Set(files.map((f) => String(f._id)));

    for (const chunk of allChunks) {
        if (!fileIds.has(String(chunk.files_id))) {
            throw new Error(`Orphaned GridFS chunk detected for missing files_id: ${String(chunk.files_id)}`);
        }
    }

    const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'paymentProofs' });
    const verifiedFiles = [];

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
 * Safely restores a streaming encrypted v2 recovery backup into an isolated staging database.
 */
export async function restoreBackup({
    stagingMongoUri = process.env.STAGING_MONGO_URI,
    productionMongoUri = process.env.MONGO_URI,
    productionDbName = process.env.PRODUCTION_DB_NAME || 'codesrijan',
    stagingClusterAllowlist = process.env.STAGING_CLUSTER_ALLOWLIST,
    targetDbName,
    forceEmptyStaging = false,
    confirmTargetDb,
    manifestPath,
    archivePath,
    privateKeyPem = process.env.BACKUP_PRIVATE_KEY,
    privateKeyRing = {}
} = {}) {
    const startMs = Date.now();

    if (!stagingMongoUri) {
        throw new Error('STAGING_MONGO_URI is required. Restore never falls back to MONGO_URI.');
    }
    if (productionMongoUri && stagingMongoUri.trim() === productionMongoUri.trim()) {
        throw new Error('SAFETY GUARD: STAGING_MONGO_URI cannot match production MONGO_URI.');
    }
    if (!targetDbName || typeof targetDbName !== 'string' || !/^[a-zA-Z0-9_-]{3,64}$/.test(targetDbName)) {
        throw new Error('A valid non-empty staging targetDbName is required.');
    }
    const lowerTarget = targetDbName.trim().toLowerCase();
    if (PROTECTED_PRODUCTION_DBS.has(lowerTarget) || lowerTarget === String(productionDbName).trim().toLowerCase()) {
        throw new Error(`SAFETY GUARD: Refusing to restore into protected production database "${targetDbName}".`);
    }

    if (stagingClusterAllowlist) {
        const allowedHosts = stagingClusterAllowlist.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
        const stagingHost = extractMongoHost(stagingMongoUri);
        if (!allowedHosts.includes(stagingHost)) {
            throw new Error(`SAFETY GUARD: Staging host "${stagingHost}" is not in STAGING_CLUSTER_ALLOWLIST.`);
        }
    } else if (productionMongoUri) {
        const prodHost = extractMongoHost(productionMongoUri);
        const stagingHost = extractMongoHost(stagingMongoUri);
        if (prodHost && stagingHost && prodHost === stagingHost) {
            throw new Error(`SAFETY GUARD: Refusing to restore onto production cluster host "${stagingHost}".`);
        }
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

    const actualArchiveSha = await sha256File(archivePath);
    if (!manifest.archiveSha256 || actualArchiveSha !== manifest.archiveSha256) {
        throw new Error('Archive SHA-256 integrity check failed before decryption.');
    }

    const conn = await mongoose.createConnection(stagingMongoUri, {
        dbName: targetDbName,
        maxPoolSize: 5
    }).asPromise();

    let createdStaging = false;
    try {
        const db = conn.db;
        const existingCols = await db.listCollections().toArray();
        if (existingCols.length > 0) {
            if (!forceEmptyStaging || confirmTargetDb !== targetDbName) {
                throw new Error(
                    `SAFETY GUARD: Staging database "${targetDbName}" is not empty. Pass forceEmptyStaging with exact confirmTargetDb to replace it.`
                );
            }
            for (const c of existingCols) {
                if (!c.name.startsWith('system.')) {
                    await db.collection(c.name).drop().catch(() => {});
                }
            }
        }
        createdStaging = true;

        let currentCollection = null;
        let docBatch = [];
        let authenticatedManifest = null;
        const restoredCounts = {};

        const flushBatch = async () => {
            if (currentCollection && docBatch.length > 0) {
                await db.collection(currentCollection).insertMany(docBatch, { ordered: true });
                restoredCounts[currentCollection] = (restoredCounts[currentCollection] || 0) + docBatch.length;
                docBatch = [];
            }
        };

        await streamDecryptRecordsFromFile({
            archivePath,
            privateKeyPem,
            privateKeyRing,
            onRecord: async (recType, payload) => {
                const decoded = BSON.deserialize(payload);
                if (recType === REC_HEADER) {
                    if (decoded.backupId !== manifest.backupId) {
                        throw new Error('Manifest backupId mismatch against authenticated archive header.');
                    }
                    return;
                }
                if (recType === REC_COLLECTION) {
                    await flushBatch();
                    currentCollection = decoded.name;
                    restoredCounts[currentCollection] = 0;
                    return;
                }
                if (recType === REC_INDEX) {
                    if (decoded.collection && decoded.index) {
                        const { key, v, ns, ...opts } = decoded.index;
                        await db.collection(decoded.collection).createIndex(key, opts).catch(() => {});
                    }
                    return;
                }
                if (recType === REC_DOC) {
                    if (!currentCollection) throw new Error('Document record encountered before collection header.');
                    if (EPHEMERAL_AUTH_COLLECTIONS.includes(currentCollection)) return;
                    docBatch.push(decoded);
                    if (docBatch.length >= 250) {
                        await flushBatch();
                    }
                    return;
                }
                if (recType === REC_MANIFEST) {
                    await flushBatch();
                    authenticatedManifest = decoded;
                    return;
                }
                throw new Error(`Unknown framed record type: ${recType}`);
            }
        });

        await flushBatch();

        if (!authenticatedManifest) {
            throw new Error('Missing authenticated final manifest record inside encrypted archive.');
        }

        // Verify external manifest matches AEAD-authenticated internal manifest
        if (
            authenticatedManifest.backupId !== manifest.backupId ||
            authenticatedManifest.gitSha !== manifest.gitSha ||
            authenticatedManifest.mode !== manifest.mode ||
            JSON.stringify(authenticatedManifest.collections) !== JSON.stringify(manifest.collections)
        ) {
            throw new Error('External manifest tampered: mismatch with AEAD-authenticated manifest.');
        }

        for (const ephemeralCol of EPHEMERAL_AUTH_COLLECTIONS) {
            await db.collection(ephemeralCol).deleteMany({});
        }

        const gridfsValidation = await validateRestoredGridFs(db, authenticatedManifest.gridfs?.fileDigests || {});

        return {
            status: 'RESTORED_STAGING',
            targetDbName,
            sourceBackupId: authenticatedManifest.backupId,
            durationMs: Date.now() - startMs,
            restoredCollections: Object.entries(restoredCounts).map(([name, count]) => ({ name, count })),
            ephemeralSessionsInvalidated: true,
            gridfsValidation
        };
    } catch (err) {
        if (createdStaging) {
            await conn.db.dropDatabase().catch(() => {});
        }
        throw err;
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
