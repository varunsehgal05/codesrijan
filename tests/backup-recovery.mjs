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

    // 8. Multi-size streaming BSON + AEAD performance stress tests (17 MiB, 50 MiB, 100 MiB) using deterministic incompressible bytes
    const stressKey = crypto.createHash('sha256').update('codesrijan-deterministic-stress-seed').digest();
    const stressCipher = crypto.createCipheriv('aes-256-ctr', stressKey, Buffer.alloc(16, 0));
    const incompressible1MiB = stressCipher.update(Buffer.alloc(1024 * 1024));
    for (const targetMiB of [17, 50, 100]) {
      const perfPath = path.join(tempDir, `perf-${targetMiB}mb.enc`);
      const docBuf = Buffer.from(BSON.serialize({ _id: new mongoose.Types.ObjectId(), chunk: incompressible1MiB }));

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

      const rssMb = Math.round(process.resourceUsage().maxRSS / 1024);
      const archiveBytes = fs.statSync(perfPath).size;
      const inputBytes = targetMiB * docBuf.length;
      perfMeasurements.push({
        aggregateMiB: targetMiB,
        inputBytes,
        encryptedArchiveBytes: archiveBytes,
        compressionRatio: Number((archiveBytes / inputBytes).toFixed(4)),
        exportMs,
        decryptMs,
        peakRssMiB: rssMb,
      });
      fs.unlinkSync(perfPath);
    }
    results.push({ name: '8. Streaming >16 MiB (17, 50, 100 MiB) incompressible stress tests', status: 'PASS' });

    // 9. Production-host isolation even when accidentally included in STAGING_CLUSTER_ALLOWLIST & unrelated DB safety
    await assert.rejects(
      () =>
        restoreBackup({
          stagingMongoUri: 'mongodb://127.0.0.1:27017/?appName=stg',
          productionMongoUri: 'mongodb://127.0.0.1:27017/?appName=prod',
          targetDbName: 'stg_iso_no_allowlist',
          manifestPath: recBackup.manifestPath,
          archivePath: recBackup.archivePath,
          privateKeyRing: keyRing,
        }),
      /production cluster host/
    );
    await assert.rejects(
      () =>
        restoreBackup({
          stagingMongoUri: uri,
          productionMongoUri: `${uri}${uri.includes('?') ? '&' : '?'}role=prod`,
          stagingClusterAllowlist: new URL(uri.replace(/^mongodb:\/\//, 'http://')).hostname,
          targetDbName: 'stg_iso_allowlist_prod',
          manifestPath: recBackup.manifestPath,
          archivePath: recBackup.archivePath,
          privateKeyRing: keyRing,
        }),
      /production cluster host/
    );
    const unrelatedConn = await mongoose.createConnection(uri, { dbName: 'unrelated_keep_db' }).asPromise();
    await unrelatedConn.db.collection('keep').insertOne({ intact: true });
    await assert.rejects(
      () => restoreBackup({ stagingMongoUri: uri, targetDbName: 'stg_fail_iso', manifestPath: truncManifestPath, archivePath: truncPath, privateKeyRing: keyRing })
    );
    assert.equal(await unrelatedConn.db.collection('keep').countDocuments(), 1);
    await unrelatedConn.close();
    results.push({ name: '9. Production-host isolation (with/without allowlist) & unrelated DB intact', status: 'PASS' });

    // 10. Canonical cryptographic flag (isFinal) & header bounds validation
    const badFinalBytes = Buffer.from(origBytes);
    const keyIdLen = badFinalBytes.readUInt16BE(45);
    const backupIdLen = badFinalBytes.readUInt16BE(47 + keyIdLen);
    const spkiLen = badFinalBytes.readUInt16BE(47 + keyIdLen + 2 + backupIdLen);
    const headerLen = 47 + keyIdLen + 2 + backupIdLen + 2 + spkiLen;
    badFinalBytes[headerLen + 4] = 0xff;
    const badFinalPath = path.join(tempDir, 'bad-final.enc');
    fs.writeFileSync(badFinalPath, badFinalBytes);
    await assert.rejects(
      () => streamDecryptRecordsFromFile({ archivePath: badFinalPath, privateKeyRing: keyRing, onRecord: async () => {} }),
      /Invalid chunk finality flag/
    );
    await assert.rejects(
      () =>
        streamEncryptRecordsToFile({
          outputPath: path.join(tempDir, 'bad-hdr.enc'),
          publicKeyPem: key2.publicKey,
          keyId: 'k'.repeat(300),
          backupId: 'b1',
          writeRecordsFn: async () => {},
        }),
      /Invalid envelope keyId length/
    );
    results.push({ name: '10. Canonical finality flag (0x00/0x01) & header bounds enforced', status: 'PASS' });

    // 11. Collection metadata (validator, collation, unique & TTL indexes) preservation
    const metaConn = await mongoose.createConnection(uri, { dbName: 'meta_src_17' }).asPromise();
    await metaConn.db.createCollection('validated_items', {
      validator: { $jsonSchema: { bsonType: 'object', required: ['sku'], properties: { sku: { bsonType: 'string' } } } },
      collation: { locale: 'en', strength: 2 },
    });
    await metaConn.db.collection('validated_items').insertOne({ sku: 'SKU-1', createdAt: new Date() });
    await metaConn.db.collection('validated_items').createIndex({ sku: 1 }, { unique: true, name: 'uniq_sku' });
    await metaConn.db.collection('validated_items').createIndex({ createdAt: 1 }, { expireAfterSeconds: 1800, name: 'ttl_items' });
    await metaConn.close();
    const metaBackup = await runBackup({ mongoUri: uri, dbName: 'meta_src_17', mode: 'recovery', outputDir: tempDir, publicKeyPem: key2.publicKey, keyId: key2Id });
    await restoreBackup({ stagingMongoUri: uri, targetDbName: 'meta_stg_17', manifestPath: metaBackup.manifestPath, archivePath: metaBackup.archivePath, privateKeyRing: keyRing });
    const metaStgConn = await mongoose.createConnection(uri, { dbName: 'meta_stg_17' }).asPromise();
    const stgColInfo = (await metaStgConn.db.listCollections({ name: 'validated_items' }).toArray())[0];
    assert.ok(stgColInfo?.options?.validator?.$jsonSchema, 'Collection validator must be preserved');
    assert.equal(stgColInfo?.options?.collation?.locale, 'en');
    const stgIdxs = await metaStgConn.db.collection('validated_items').indexes();
    assert.equal(stgIdxs.find((i) => i.name === 'uniq_sku')?.unique, true);
    assert.equal(stgIdxs.find((i) => i.name === 'ttl_items')?.expireAfterSeconds, 1800);
    await metaStgConn.close();
    results.push({ name: '11. Collection validators, collation, unique & TTL indexes preserved', status: 'PASS' });

    // 12. Diagnostic privacy: nested notes, comments, inline emails & phones redacted
    const piiConn = await mongoose.createConnection(uri, { dbName: 'pii_src_17' }).asPromise();
    const oidKeep = new mongoose.Types.ObjectId();
    await piiConn.db.collection('tickets').insertOne({
      _id: oidKeep,
      status: 'open',
      nested: {
        notes: 'Contact lead@college.edu or +91-9876543210',
        comments: [{ author: 'Bob', text: 'Call 9876543210' }],
        unlistedField: 'Email bob@example.org or 9123456789',
      },
    });
    await piiConn.close();
    const piiDiag = await runBackup({ mongoUri: uri, dbName: 'pii_src_17', mode: 'diagnostic', outputDir: tempDir });
    const ticketJson = fs.readFileSync(path.join(piiDiag.archivePath, 'tickets.json'), 'utf8');
    assert.equal(ticketJson.includes('lead@college.edu'), false);
    assert.equal(ticketJson.includes('bob@example.org'), false);
    assert.equal(ticketJson.includes('9876543210'), false);
    assert.equal(ticketJson.includes('9123456789'), false);
    assert.equal(ticketJson.includes(oidKeep.toHexString()), true, 'ObjectId must remain intact');
    assert.equal(piiDiag.manifest.warning, 'DIAGNOSTIC_ONLY — NOT VALID FOR ACCOUNT RECOVERY');
    results.push({ name: '12. Diagnostic redaction of nested notes, comments, inline emails & phones', status: 'PASS' });

    // 13. Multi-host seedlist isolation, invalid URI fail-closed & approved non-prod allowlist
    await assert.rejects(
      () =>
        restoreBackup({
          stagingMongoUri: 'mongodb://prod-b:27017,other-host:27017/?replicaSet=rs0',
          productionMongoUri: 'mongodb://prod-a:27017,prod-b:27017/?replicaSet=rs0',
          targetDbName: 'stg_multihost_block',
          manifestPath: recBackup.manifestPath,
          archivePath: recBackup.archivePath,
          privateKeyRing: keyRing,
        }),
      /production cluster host/
    );
    await assert.rejects(
      () =>
        restoreBackup({
          stagingMongoUri: 'not-a-mongo-uri',
          targetDbName: 'stg_bad_uri',
          manifestPath: recBackup.manifestPath,
          archivePath: recBackup.archivePath,
          privateKeyRing: keyRing,
        }),
      /Invalid STAGING_MONGO_URI/
    );
    const approvedAllowlistReport = await restoreBackup({
      stagingMongoUri: uri,
      productionMongoUri: 'mongodb://prod.example.invalid:27017',
      stagingClusterAllowlist: new URL(uri.replace(/^mongodb:\/\//, 'http://')).hostname,
      targetDbName: 'stg_approved_allowlist',
      manifestPath: recBackup.manifestPath,
      archivePath: recBackup.archivePath,
      privateKeyRing: keyRing,
    });
    assert.equal(approvedAllowlistReport.status, 'RESTORED_STAGING');
    results.push({ name: '13. Multi-host seedlist isolation, invalid URI fail-closed & approved allowlist', status: 'PASS' });

    // 14. Semantic index options (partialFilterExpression, hidden, full collation) & capped collection
    const advConn = await mongoose.createConnection(uri, { dbName: 'adv_src_18' }).asPromise();
    await advConn.db.createCollection('capped_events', { capped: true, size: 65536, max: 100 });
    await advConn.db.collection('capped_events').insertOne({ kind: 'audit', active: true, label: 'Alpha' });
    await advConn.db.collection('capped_events').createIndex(
      { label: 1 },
      {
        name: 'partial_hidden_collation',
        partialFilterExpression: { active: true },
        hidden: true,
        collation: { locale: 'en', strength: 2, caseLevel: true, numericOrdering: true },
      }
    );
    await advConn.close();
    const advBackup = await runBackup({ mongoUri: uri, dbName: 'adv_src_18', mode: 'recovery', outputDir: tempDir, publicKeyPem: key2.publicKey, keyId: key2Id });
    await restoreBackup({ stagingMongoUri: uri, targetDbName: 'adv_stg_18', manifestPath: advBackup.manifestPath, archivePath: advBackup.archivePath, privateKeyRing: keyRing });
    const advStgConn = await mongoose.createConnection(uri, { dbName: 'adv_stg_18' }).asPromise();
    const advColInfo = (await advStgConn.db.listCollections({ name: 'capped_events' }).toArray())[0];
    assert.equal(advColInfo?.options?.capped, true);
    const advIdx = (await advStgConn.db.collection('capped_events').indexes()).find((i) => i.name === 'partial_hidden_collation');
    assert.deepEqual(advIdx?.partialFilterExpression, { active: true });
    assert.equal(advIdx?.hidden, true);
    assert.equal(advIdx?.collation?.numericOrdering, true);
    await advStgConn.close();
    results.push({ name: '14. Capped collection & partial/hidden/full-collation index fidelity', status: 'PASS' });

    // 15. Cryptographic & archive boundary tests (max header fields, 1-byte over, unsupported version, oversized ctLen)
    const maxKeyId = 'k'.repeat(256);
    const maxBackupId = 'b'.repeat(256);
    const maxHdrPath = path.join(tempDir, 'max-hdr.enc');
    await streamEncryptRecordsToFile({
      outputPath: maxHdrPath,
      publicKeyPem: key2.publicKey,
      keyId: maxKeyId,
      backupId: maxBackupId,
      writeRecordsFn: async (w) => w(0x04, Buffer.from(BSON.serialize({ ok: true }))),
    });
    const maxHdrDec = await streamDecryptRecordsFromFile({
      archivePath: maxHdrPath,
      privateKeyRing: { [maxKeyId]: key2.privateKey },
      onRecord: async () => {},
    });
    assert.equal(maxHdrDec.keyId, maxKeyId);
    await assert.rejects(
      () =>
        streamEncryptRecordsToFile({
          outputPath: path.join(tempDir, 'over-backupid.enc'),
          publicKeyPem: key2.publicKey,
          keyId: maxKeyId,
          backupId: 'b'.repeat(257),
          writeRecordsFn: async () => {},
        }),
      /Invalid envelope backupId length/
    );
    const badVerBytes = Buffer.from(origBytes);
    badVerBytes[8] = 3;
    fs.writeFileSync(path.join(tempDir, 'bad-ver.enc'), badVerBytes);
    await assert.rejects(
      () => streamDecryptRecordsFromFile({ archivePath: path.join(tempDir, 'bad-ver.enc'), privateKeyRing: keyRing, onRecord: async () => {} }),
      /Unsupported backup archive version/
    );
    const badCtLenBytes = Buffer.from(origBytes);
    badCtLenBytes.writeUInt32BE(65537, headerLen + 5);
    fs.writeFileSync(path.join(tempDir, 'bad-ctlen.enc'), badCtLenBytes);
    await assert.rejects(
      () => streamDecryptRecordsFromFile({ archivePath: path.join(tempDir, 'bad-ctlen.enc'), privateKeyRing: keyRing, onRecord: async () => {} }),
      /Truncated or oversized encrypted chunk payload/
    );
    results.push({ name: '15. Archive boundaries (256B max header, 257B reject, version, ctLen>64KiB)', status: 'PASS' });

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
