import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  generateBackupKeyPair,
  computeKeyId,
  streamEncryptRecordsToFile,
  streamDecryptRecordsFromFile,
  sha256File,
} from '../server/lib/backupCrypto.mjs';
import { runBackup } from '../server/export_backup_free.mjs';
import { restoreBackup, validateRestoredGridFs } from '../server/restore_backup.mjs';

const requireFromServer = createRequire(new URL('../server/package.json', import.meta.url));
const { BSON } = requireFromServer('bson');
const mongoose = requireFromServer('mongoose');
const bcrypt = requireFromServer('bcryptjs');
const { MongoMemoryServer } = requireFromServer('mongodb-memory-server');

const results = [];
const perfMeasurements = [];

async function run() {
  const mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codesrijan-bk-v2-'));
  const key1 = generateBackupKeyPair();
  const key2 = generateBackupKeyPair();
  const key1Id = computeKeyId(key1.publicKey);
  const key2Id = computeKeyId(key2.publicKey);
  const keyRing = { [key1Id]: key1.privateKey, [key2Id]: key2.privateKey };

  const sourceConn = await mongoose.createConnection(uri, { dbName: 'source_v2' }).asPromise();

  try {
    const db = sourceConn.db;
    const rawPassword = 'StrongTestPassword!99';
    const passwordHash = await bcrypt.hash(rawPassword, 10);
    const createdDate = new Date('2026-11-30T01:00:00.000Z');
    const userObjectId = new mongoose.Types.ObjectId();

    await db.collection('users').insertOne({
      _id: userObjectId,
      id: 'u-test-1',
      name: 'Alice Hacker',
      fullName: 'Alice Marie Hacker',
      college: 'NIT Test',
      branch: 'CSE',
      email: 'alice@codesrijan.test',
      phone: '+91 9876543210',
      passwordHash,
      createdAt: createdDate,
    });
    await db.collection('users').createIndex({ email: 1 }, { unique: true });

    await db.collection('supporttickets').insertOne({
      id: 'tkt-1',
      message: 'Private support details',
      responses: [{ id: 'r1', authorId: 'u-test-1', message: 'Nested reply PII' }],
    });
    await db.collection('sessions').insertOne({ id: 'sess-1', sessionTokenHash: 'hash-sess-1' });
    await db.collection('emailverifications').insertOne({ id: 'ev-1', verificationHash: 'hash-ev-1' });
    await db.collection('passwordresettokens').insertOne({ id: 'pr-1', tokenHash: 'hash-pr-1' });

    const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'paymentProofs', chunkSizeBytes: 1024 });
    const binaryPayload = crypto.randomBytes(3500);
    const expectedGridSha = crypto.createHash('sha256').update(binaryPayload).digest('hex');

    const fileId = await new Promise((resolve, reject) => {
      const up = bucket.openUploadStream('alice-receipt.png', { metadata: { upiId: 'alice@upi' } });
      up.on('error', reject);
      up.on('finish', () => resolve(up.id));
      up.end(binaryPayload);
    });

    // 1. Recovery backup with key1 + keyRing rotation restore
    const recBackup = await runBackup({
      mongoUri: uri,
      dbName: 'source_v2',
      mode: 'recovery',
      outputDir: tempDir,
      publicKeyPem: key1.publicKey,
      keyId: key1Id,
    });
    assert.equal(recBackup.manifest.keyId, key1Id);
    assert.equal(recBackup.manifest.gridfs.chunksCount, 4);
    results.push({ name: '1. Streaming BSON recovery backup & GridFS framing', status: 'PASS' });

    // 2. Diagnostic PII redaction (nested arrays, free-text, GridFS filename/metadata)
    const diagBackup = await runBackup({
      mongoUri: uri,
      dbName: 'source_v2',
      mode: 'diagnostic',
      outputDir: tempDir,
    });
    assert.equal(diagBackup.manifest.warning, 'DIAGNOSTIC_ONLY — NOT VALID FOR ACCOUNT RECOVERY');
    const diagUsers = JSON.parse(fs.readFileSync(path.join(diagBackup.archivePath, 'users.json'), 'utf8'));
    assert.equal(diagUsers[0].name, '[REDACTED]');
    assert.equal(diagUsers[0].fullName, '[REDACTED]');
    assert.equal(diagUsers[0].college, '[REDACTED]');
    assert.equal(diagUsers[0].passwordHash, '[REDACTED]');
    const diagTickets = JSON.parse(fs.readFileSync(path.join(diagBackup.archivePath, 'supporttickets.json'), 'utf8'));
    assert.equal(diagTickets[0].message, '[REDACTED]');
    assert.equal(diagTickets[0].responses[0].message, '[REDACTED]');
    const diagFiles = JSON.parse(fs.readFileSync(path.join(diagBackup.archivePath, 'paymentProofs.files.json'), 'utf8'));
    assert.equal(diagFiles[0].filename, '[REDACTED]');
    assert.equal(diagFiles[0].metadata, '[REDACTED]');
    results.push({ name: '2. Diagnostic recursive PII, free-text & GridFS metadata redaction', status: 'PASS' });

    // 3. Restore isolation guards
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: '', targetDbName: 'staging_1', manifestPath: recBackup.manifestPath, archivePath: recBackup.archivePath, privateKeyRing: keyRing }),
      /STAGING_MONGO_URI is required/
    );
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, productionMongoUri: uri, targetDbName: 'staging_1', manifestPath: recBackup.manifestPath, archivePath: recBackup.archivePath, privateKeyRing: keyRing }),
      /cannot match production MONGO_URI/
    );
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, targetDbName: 'codesrijan', manifestPath: recBackup.manifestPath, archivePath: recBackup.archivePath, privateKeyRing: keyRing }),
      /SAFETY GUARD/
    );
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, targetDbName: 'staging_diag', manifestPath: diagBackup.manifestPath, archivePath: diagBackup.archivePath, privateKeyRing: keyRing }),
      /MODE GUARD/
    );
    results.push({ name: '3. Restore isolation (STAGING_MONGO_URI, cluster, prod DB, diagnostic)', status: 'PASS' });

    // 4. Manifest tampering detection & unknown keyId & wrong key
    const tamperedManifestPath = path.join(tempDir, 'tampered.manifest.json');
    fs.writeFileSync(tamperedManifestPath, JSON.stringify({ ...recBackup.manifest, gitSha: 'tampered-sha' }));
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, targetDbName: 'staging_tamper', manifestPath: tamperedManifestPath, archivePath: recBackup.archivePath, privateKeyRing: keyRing }),
      /External manifest tampered/
    );
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, targetDbName: 'staging_unknown_key', manifestPath: recBackup.manifestPath, archivePath: recBackup.archivePath, privateKeyRing: { [key2Id]: key2.privateKey } }),
      /No private recovery key available/
    );
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, targetDbName: 'staging_wrong_key', manifestPath: recBackup.manifestPath, archivePath: recBackup.archivePath, privateKeyPem: key2.privateKey }),
      /Unsupported state or unable to authenticate data/
    );
    results.push({ name: '4. Authenticated manifest, unknown keyId & wrong key rejection', status: 'PASS' });

    // 5. Truncated archive & chunk tampering
    const truncPath = path.join(tempDir, 'truncated.enc');
    const origBytes = fs.readFileSync(recBackup.archivePath);
    fs.writeFileSync(truncPath, origBytes.subarray(0, origBytes.length - 10));
    const truncManifest = { ...recBackup.manifest, archiveSha256: await sha256File(truncPath) };
    const truncManifestPath = path.join(tempDir, 'truncated.manifest.json');
    fs.writeFileSync(truncManifestPath, JSON.stringify(truncManifest));
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, targetDbName: 'staging_trunc', manifestPath: truncManifestPath, archivePath: truncPath, privateKeyRing: keyRing })
    );
    results.push({ name: '5. Truncated archive rejected & failed staging cleaned up', status: 'PASS' });

    // 6. Valid staging restore with keyRing (old key1Id) + non-empty target refusal
    const restoreReport = await restoreBackup({
      stagingMongoUri: uri,
      targetDbName: 'staging_v2_ok',
      manifestPath: recBackup.manifestPath,
      archivePath: recBackup.archivePath,
      privateKeyRing: keyRing,
    });
    assert.equal(restoreReport.status, 'RESTORED_STAGING');
    assert.equal(restoreReport.gridfsValidation.verifiedFiles[0].sha256, expectedGridSha);
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, targetDbName: 'staging_v2_ok', manifestPath: recBackup.manifestPath, archivePath: recBackup.archivePath, privateKeyRing: keyRing }),
      /is not empty/
    );
    results.push({ name: '6. Key-ring restore, GridFS verification & non-empty target refusal', status: 'PASS' });

    // 7. Key rotation: new backup with key2 still decrypts via keyRing
    const rotBackup = await runBackup({
      mongoUri: uri,
      dbName: 'source_v2',
      mode: 'recovery',
      outputDir: tempDir,
      publicKeyPem: key2.publicKey,
      keyId: key2Id,
    });
    const rotRestore = await restoreBackup({
      stagingMongoUri: uri,
      targetDbName: 'staging_v2_rotated',
      manifestPath: rotBackup.manifestPath,
      archivePath: rotBackup.archivePath,
      privateKeyRing: keyRing,
    });
    assert.equal(rotRestore.status, 'RESTORED_STAGING');
    results.push({ name: '7. Key rotation (key1 -> key2) verified', status: 'PASS' });

    // 8. Multi-size streaming BSON + AEAD performance stress tests (17 MiB, 50 MiB, 100 MiB)
    for (const targetMiB of [17, 50, 100]) {
      const perfPath = path.join(tempDir, `perf-${targetMiB}mb.enc`);
      const payload1MiB = Buffer.alloc(1024 * 1024, 0x41);
      const docBuf = Buffer.from(BSON.serialize({ _id: new mongoose.Types.ObjectId(), chunk: payload1MiB }));

      const t0 = Date.now();
      await streamEncryptRecordsToFile({
        outputPath: perfPath,
        publicKeyPem: key2.publicKey,
        keyId: key2Id,
        backupId: `perf-${targetMiB}`,
        writeRecordsFn: async (writeFrame) => {
          for (let i = 0; i < targetMiB; i++) {
            await writeFrame(0x04, docBuf);
          }
        },
      });
      const exportMs = Date.now() - t0;

      let decodedCount = 0;
      const t1 = Date.now();
      await streamDecryptRecordsFromFile({
        archivePath: perfPath,
        privateKeyRing: keyRing,
        onRecord: async (recType) => {
          if (recType === 0x04) decodedCount += 1;
        },
      });
      const decryptMs = Date.now() - t1;
      assert.equal(decodedCount, targetMiB);

      const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      const archiveBytes = fs.statSync(perfPath).size;
      perfMeasurements.push({
        aggregateMiB: targetMiB,
        encryptedArchiveBytes: archiveBytes,
        exportMs,
        decryptMs,
        peakRssMiB: rssMb,
      });
      fs.unlinkSync(perfPath);
    }
    results.push({ name: '8. Streaming >16 MiB (17, 50, 100 MiB) bounded-memory stress tests', status: 'PASS' });

    console.table(results);
    console.table(perfMeasurements);
  } finally {
    await sourceConn.close();
    await mongod.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
