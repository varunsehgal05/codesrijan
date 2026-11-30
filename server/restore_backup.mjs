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

function extractMongoHosts(uri) {
    if (!uri || typeof uri !== 'string') return [];
    const trimmed = uri.trim();
    const schemeMatch = trimmed.match(/^mongodb(?:\+srv)?:\/\/(.+)$/i);
    if (!schemeMatch) return [];
    let authority = schemeMatch[1].split('/')[0].split('?')[0];
    const atIdx = authority.lastIndexOf('@');
    if (atIdx !== -1) {
        authority = authority.slice(atIdx + 1);
    }
    return authority
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean)
        .map((entry) => {
            if (entry.startsWith('[')) {
                const endBracket = entry.indexOf(']');
                return endBracket !== -1 ? entry.slice(1, endBracket) : '';
            }
            return entry.split(':')[0];
        })
        .filter(Boolean);
}

const SAFE_COLLECTION_OPTIONS = new Set([
    'validator', 'validationLevel', 'validationAction', 'collation',
    'capped', 'size', 'max', 'timeseries', 'expireAfterSeconds',
    'indexOptionDefaults', 'storageEngine', 'changeStreamPreAndPostImages'
]);

function pickSafeCollectionOptions(options) {
    if (!options || typeof options !== 'object') return {};
    const out = {};
    for (const [k, v] of Object.entries(options)) {
        if (SAFE_COLLECTION_OPTIONS.has(k) && v !== undefined) {
            out[k] = v;
        }
    }
    return out;
}

function canonicalizeValue(val) {
    if (Array.isArray(val)) return val.map(canonicalizeValue);
    if (val && typeof val === 'object' && !(val instanceof Date) && !Buffer.isBuffer(val) && !val._bsontype) {
        const sorted = {};
        for (const k of Object.keys(val).sort()) {
            if (val[k] !== undefined) {
                sorted[k] = canonicalizeValue(val[k]);
            }
        }
        return sorted;
    }
    return val;
}

function normalizeIndexSpec(idx) {
    if (!idx || typeof idx !== 'object') return null;
    const IGNORED_META = new Set(['v', 'ns', 'name', 'background']);
    const norm = {};
    for (const [k, v] of Object.entries(idx)) {
        if (IGNORED_META.has(k) || v === undefined) continue;
        if (k === 'unique' || k === 'sparse' || k === 'hidden') {
            if (v) norm[k] = true;
            continue;
        }
        if (k === 'collation' && v && typeof v === 'object') {
            const { version: _colVer, ...colRest } = v;
            norm[k] = canonicalizeValue(colRest);
            continue;
        }
        norm[k] = canonicalizeValue(v);
    }
    return canonicalizeValue(norm);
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

    const stagingHosts = extractMongoHosts(stagingMongoUri);
    if (stagingHosts.length === 0) {
        throw new Error('SAFETY GUARD: Invalid STAGING_MONGO_URI (unable to extract target host).');
    }
    if (productionMongoUri) {
        const prodHosts = new Set(extractMongoHosts(productionMongoUri));
        const overlap = stagingHosts.find((h) => prodHosts.has(h));
        if (overlap) {
            throw new Error(`SAFETY GUARD: Refusing to restore onto production cluster host "${overlap}".`);
        }
    }
    if (stagingClusterAllowlist) {
        const allowedHosts = new Set(stagingClusterAllowlist.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
        const disallowed = stagingHosts.find((h) => !allowedHosts.has(h));
        if (disallowed) {
            throw new Error(`SAFETY GUARD: Staging host "${disallowed}" is not in STAGING_CLUSTER_ALLOWLIST.`);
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
        const expectedIndexes = [];

        const areIndexesEquivalent = (actual, expected) => {
            if (!actual || !expected) return false;
            return JSON.stringify(normalizeIndexSpec(actual)) === JSON.stringify(normalizeIndexSpec(expected));
        };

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
                    const safeColOpts = pickSafeCollectionOptions(decoded.options);
                    if (Object.keys(safeColOpts).length > 0) {
                        try {
                            await db.createCollection(decoded.name, safeColOpts);
                        } catch (colErr) {
                            if (colErr?.code !== 48 && !/already exists/i.test(colErr?.message || '')) {
                                throw colErr;
                            }
                        }
                    }
                    return;
                }
                if (recType === REC_INDEX) {
                    if (decoded.collection && decoded.index) {
                        expectedIndexes.push({ collection: decoded.collection, index: decoded.index });
                        const { key, v, ns, ...opts } = decoded.index;
                        try {
                            await db.collection(decoded.collection).createIndex(key, opts);
                        } catch (idxErr) {
                            const existing = await db.collection(decoded.collection).indexes();
                            const match = existing.find(
                                (i) => (opts.name && i.name === opts.name) || JSON.stringify(i.key) === JSON.stringify(key)
                            );
                            if (!match || !areIndexesEquivalent(match, decoded.index)) {
                                throw new Error(
                                    `Index restoration failed on ${decoded.collection}.${opts.name || JSON.stringify(key)}: ${idxErr.message}`
                                );
                            }
                        }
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

        // Verify all expected indexes exist and match definitions
        const indexesByCol = new Map();
        for (const { collection, index } of expectedIndexes) {
            if (!indexesByCol.has(collection)) {
                indexesByCol.set(collection, await db.collection(collection).indexes());
            }
            const actualIndexes = indexesByCol.get(collection);
            const match = actualIndexes.find(
                (i) => (index.name && i.name === index.name) || JSON.stringify(i.key) === JSON.stringify(index.key)
            );
            if (!match || !areIndexesEquivalent(match, index)) {
                throw new Error(`Index verification failed: missing or mismatched index "${index.name}" on "${collection}".`);
            }
        }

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
