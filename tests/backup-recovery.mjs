import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const requireFromServer = createRequire(new URL('../server/package.json', import.meta.url));
const mongoose = requireFromServer('mongoose');
const bcrypt = requireFromServer('bcryptjs');
const { MongoMemoryServer } = requireFromServer('mongodb-memory-server');
import { generateBackupKeyPair } from '../server/lib/backupCrypto.mjs';
import { runBackup } from '../server/export_backup_free.mjs';
import { restoreBackup, validateRestoredGridFs } from '../server/restore_backup.mjs';

const results = [];

async function run() {
  const mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codesrijan-bk-test-'));
  const { publicKey, privateKey } = generateBackupKeyPair();
  const wrongKeys = generateBackupKeyPair();

  const sourceConn = await mongoose.createConnection(uri, { dbName: 'source_db' }).asPromise();

  try {
    const db = sourceConn.db;
    const rawPassword = 'StrongTestPassword!99';
    const passwordHash = await bcrypt.hash(rawPassword, 10);
    const createdDate = new Date('2026-11-30T01:00:00.000Z');
    const userObjectId = new mongoose.Types.ObjectId();

    await db.collection('users').insertOne({
      _id: userObjectId,
      id: 'u-test-1',
      email: 'hacker@codesrijan.test',
      passwordHash,
      createdAt: createdDate,
    });
    await db.collection('users').createIndex({ email: 1 }, { unique: true });

    await db.collection('sessions').insertOne({ id: 'sess-1', sessionTokenHash: 'hash-sess-1' });
    await db.collection('emailverifications').insertOne({ id: 'ev-1', verificationHash: 'hash-ev-1' });
    await db.collection('passwordresettokens').insertOne({ id: 'pr-1', tokenHash: 'hash-pr-1' });
    await db.collection('securityevents').insertOne({ id: 'sec-1', type: 'LOGIN_OK', createdAt: createdDate });

    // Upload multi-chunk GridFS file (> 255 KB -> 3 chunks with 255 KB default, or explicit 1024 chunkSizeBytes)
    const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'paymentProofs', chunkSizeBytes: 1024 });
    const binaryPayload = crypto.randomBytes(3500); // 4 chunks (1024+1024+1024+428)
    const expectedGridSha = crypto.createHash('sha256').update(binaryPayload).digest('hex');

    const fileId = await new Promise((resolve, reject) => {
      const up = bucket.openUploadStream('receipt.png', { contentType: 'image/png' });
      up.on('error', reject);
      up.on('finish', () => resolve(up.id));
      up.end(binaryPayload);
    });

    // 1-2 & 5-8 & 12-13 & 17-18: Full recovery backup + restore round-trip
    const recBackup = await runBackup({
      mongoUri: uri,
      dbName: 'source_db',
      mode: 'recovery',
      outputDir: tempDir,
      publicKeyPem: publicKey,
    });

    assert.equal(recBackup.manifest.mode, 'recovery');
    assert.equal(recBackup.manifest.gridfs.filesCount, 1);
    assert.equal(recBackup.manifest.gridfs.chunksCount, 4);
    assert.equal(recBackup.manifest.gridfs.fileDigests[String(fileId)].sha256, expectedGridSha);
    results.push({ name: '1-2,8,12-13. Encrypted recovery backup, multi-chunk GridFS & SHA-256 manifest', status: 'PASS' });

    // 3-4: Diagnostic mode redaction & restore rejection
    const diagBackup = await runBackup({
      mongoUri: uri,
      dbName: 'source_db',
      mode: 'diagnostic',
      outputDir: tempDir,
    });
    assert.equal(diagBackup.manifest.warning, 'DIAGNOSTIC_ONLY — NOT VALID FOR ACCOUNT RECOVERY');
    const diagUsers = JSON.parse(fs.readFileSync(path.join(diagBackup.archivePath, 'users.json'), 'utf8'));
    assert.equal(diagUsers[0].passwordHash, '[REDACTED]');
    assert.equal(diagUsers[0].email, '[REDACTED]');
    await assert.rejects(
      () => restoreBackup({
        mongoUri: uri,
        targetDbName: 'staging_diag_fail',
        manifestPath: diagBackup.manifestPath,
        archivePath: diagBackup.archivePath,
        privateKeyPem: privateKey,
      }),
      /MODE GUARD/
    );
    results.push({ name: '3-4. Diagnostic redaction & restore rejection', status: 'PASS' });

    // 16: Production DB target rejection
    await assert.rejects(
      () => restoreBackup({
        mongoUri: uri,
        targetDbName: 'codesrijan',
        manifestPath: recBackup.manifestPath,
        archivePath: recBackup.archivePath,
        privateKeyPem: privateKey,
      }),
      /SAFETY GUARD/
    );
    results.push({ name: '16. Production database restore rejected', status: 'PASS' });

    // 14: Wrong decryption key rejection
    await assert.rejects(
      () => restoreBackup({
        mongoUri: uri,
        targetDbName: 'staging_wrong_key',
        manifestPath: recBackup.manifestPath,
        archivePath: recBackup.archivePath,
        privateKeyPem: wrongKeys.privateKey,
      })
    );
    results.push({ name: '14. Wrong decryption key rejected', status: 'PASS' });

    // 15: Corrupted archive rejection
    const corruptPath = path.join(tempDir, 'corrupt.enc');
    const origBytes = fs.readFileSync(recBackup.archivePath);
    origBytes[origBytes.length - 5] ^= 0xff;
    fs.writeFileSync(corruptPath, origBytes);
    await assert.rejects(
      () => restoreBackup({
        mongoUri: uri,
        targetDbName: 'staging_corrupt',
        manifestPath: recBackup.manifestPath,
        archivePath: corruptPath,
        privateKeyPem: privateKey,
      }),
      /SHA-256 integrity check failed/
    );
    results.push({ name: '15. Corrupted archive rejected', status: 'PASS' });

    // Valid isolated staging restore
    const restoreReport = await restoreBackup({
      mongoUri: uri,
      targetDbName: 'staging_restore_ok',
      manifestPath: recBackup.manifestPath,
      archivePath: recBackup.archivePath,
      privateKeyPem: privateKey,
    });
    assert.equal(restoreReport.status, 'RESTORED_STAGING');
    assert.equal(restoreReport.gridfsValidation.verifiedFiles[0].sha256, expectedGridSha);

    const stagingConn = await mongoose.createConnection(uri, { dbName: 'staging_restore_ok' }).asPromise();
    try {
      const sdb = stagingConn.db;
      const restoredUser = await sdb.collection('users').findOne({ id: 'u-test-1' });
      assert.equal(restoredUser._id instanceof mongoose.Types.ObjectId, true);
      assert.equal(restoredUser._id.equals(userObjectId), true);
      assert.equal(restoredUser.createdAt instanceof Date, true);
      assert.equal(restoredUser.createdAt.toISOString(), createdDate.toISOString());
      assert.equal(await bcrypt.compare(rawPassword, restoredUser.passwordHash), true);
      assert.equal(await sdb.collection('sessions').countDocuments(), 0);
      assert.equal(await sdb.collection('emailverifications').countDocuments(), 0);
      assert.equal(await sdb.collection('passwordresettokens').countDocuments(), 0);
      assert.equal(await sdb.collection('securityevents').countDocuments(), 1);
      results.push({ name: '5-7,17-18. BSON ObjectId/Date, GridFS Binary, session invalidation & bcrypt login', status: 'PASS' });

      // 9-11: Missing chunk, chunk sequence gap, and orphaned chunk detection
      const chunksCol = sdb.collection('paymentProofs.chunks');
      const chunkN2 = await chunksCol.findOne({ files_id: fileId, n: 2 });
      await chunksCol.deleteOne({ _id: chunkN2._id });
      await assert.rejects(() => validateRestoredGridFs(sdb), /chunk count mismatch/);
      await chunksCol.insertOne({ ...chunkN2, n: 9 }); // restore count=4 but create sequence gap (0,1,3,9)
      await assert.rejects(() => validateRestoredGridFs(sdb), /sequence gap/);
      await chunksCol.deleteOne({ _id: chunkN2._id });
      await chunksCol.insertOne(chunkN2); // restore valid 0..3
      await chunksCol.insertOne({ _id: new mongoose.Types.ObjectId(), files_id: new mongoose.Types.ObjectId(), n: 0, data: Buffer.from('orphan') });
      await assert.rejects(() => validateRestoredGridFs(sdb), /Orphaned GridFS chunk/);
      results.push({ name: '9-11. Missing chunk, sequence gap & orphaned chunk detected', status: 'PASS' });
    } finally {
      await stagingConn.close();
    }

    console.table(results);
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
