import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createCertificateVerificationRateLimiter } from './services/certificateRateLimit.js';

function invoke(middleware, { headers = {}, identifier = 'bad-id' } = {}) {
    const response = { headers: {}, statusCode: 200, body: null };
    const res = {
        setHeader(name, value) { response.headers[name.toLowerCase()] = String(value); },
        status(code) { response.statusCode = code; return this; },
        json(body) { response.body = body; return response; }
    };
    let nextCalled = false;
    const req = {
        headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])),
        params: { identifier },
        get(name) { return this.headers[name.toLowerCase()]; },
        socket: { remoteAddress: '127.0.0.1' }
    };
    return Promise.resolve(middleware(req, res, () => { nextCalled = true; })).then(() => {
        response.nextCalled = nextCalled;
        return response;
    });
}

test('certificate verification rate limit is shared, atomic, and proxy-aware', async () => {
    process.env.NODE_ENV = 'production';
    const mongo = await MongoMemoryServer.create();
    const dbName = 'isolated_certificate_rate_limit';
    await mongoose.connect(mongo.getUri(), { dbName });
    const secondConnection = await mongoose.createConnection(mongo.getUri(), { dbName }).asPromise();
    assert.equal(mongoose.connection.host, '127.0.0.1');
    assert.equal(mongoose.connection.name, dbName);
    assert.equal(secondConnection.host, '127.0.0.1');
    assert.equal(secondConnection.name, dbName);
    const collection = mongoose.connection.db.collection('certificateVerificationRateLimits');
    const secondCollection = secondConnection.db.collection('certificateVerificationRateLimits');
    const warnings = [];
    const logger = {
        error: (message) => warnings.push({ level: 'error', message }),
        warn: (message, metadata) => warnings.push({ level: 'warn', message, metadata })
    };
    const secret = 'local-test-certificate-rate-limit-secret-32chars';
    let now = Date.UTC(2026, 10, 20, 12, 0, 0);
    const createInstance = (store) => createCertificateVerificationRateLimiter({
        getCollection: () => store,
        secret,
        maxRequests: 3,
        windowMs: 60_000,
        clock: () => now,
        logger
    });
    const instanceA = createInstance(collection);
    const instanceB = createInstance(secondCollection);
    const trustedIp = { 'CF-Connecting-IP': '198.51.100.42', 'X-Forwarded-For': '203.0.113.222' };

    try {
    // Independent middleware instances share MongoDB state and one quota.
    assert.equal((await invoke(instanceA, { headers: trustedIp })).nextCalled, true);
    assert.equal((await invoke(instanceB, { headers: { ...trustedIp, 'X-Forwarded-For': '192.0.2.9' } })).nextCalled, true);
    const third = await invoke(instanceA, { headers: trustedIp });
    assert.equal(third.nextCalled, true);
    assert.equal(third.headers['ratelimit-limit'], '3');
    assert.equal(third.headers['ratelimit-remaining'], '0');

    const blockedValidId = await invoke(instanceB, { identifier: 'valid-certificate', headers: trustedIp });
    assert.equal(blockedValidId.statusCode, 429);
    assert.ok(Number(blockedValidId.headers['retry-after']) > 0);
    assert.deepEqual(blockedValidId.body, {
        valid: false,
        status: 'rate_limited',
        message: 'Too many verification attempts. Please try again later.'
    });
    const blockedPrintedCode = await invoke(instanceA, { identifier: 'printed-code', headers: trustedIp });
    assert.equal(blockedPrintedCode.statusCode, 429);

    // A second client does not inherit the first client's quota. Caller supplied
    // X-Forwarded-For cannot override the trusted Cloudflare client header.
    const otherClient = await invoke(instanceB, {
        identifier: 'valid-certificate',
        headers: { 'CF-Connecting-IP': '198.51.100.43', 'X-Forwarded-For': '198.51.100.42' }
    });
    assert.equal(otherClient.nextCalled, true);
    const missingTrustedHeader = await invoke(instanceA, {
        identifier: 'valid-certificate', headers: { 'X-Forwarded-For': '198.51.100.44' }
    });
    assert.equal(missingTrustedHeader.statusCode, 503);
    assert.deepEqual(missingTrustedHeader.body, {
        valid: false,
        status: 'unavailable',
        message: 'Certificate verification is temporarily unavailable.'
    });
    const missingSecret = await invoke(createCertificateVerificationRateLimiter({
        getCollection: () => collection,
        secret: '',
        logger
    }), { headers: trustedIp });
    assert.equal(missingSecret.statusCode, 503);
    assert.equal(missingSecret.nextCalled, false);
    const missingStore = await invoke(createCertificateVerificationRateLimiter({
        getCollection: () => null,
        secret,
        logger
    }), { headers: trustedIp });
    assert.equal(missingStore.statusCode, 503);
    assert.equal(missingStore.nextCalled, false);
    const unavailableStore = await invoke(createCertificateVerificationRateLimiter({
        getCollection: () => ({ createIndex: async () => { throw new Error('private Mongo connection detail'); } }),
        secret,
        logger
    }), { headers: trustedIp });
    assert.equal(unavailableStore.statusCode, 503);
    assert.equal(unavailableStore.nextCalled, false);
    assert.equal(JSON.stringify(unavailableStore.body).includes('private Mongo connection detail'), false);

    const buckets = await collection.find({}).toArray();
    assert.equal(buckets.length, 2);
    assert.equal(buckets.some(bucket => JSON.stringify(bucket).includes('198.51.100.42')), false);
    assert.equal(buckets.find(bucket => bucket.count === 5)?.rateLimitLoggedAt instanceof Date, true);
    assert.equal(warnings.filter(entry => entry.level === 'warn').length, 1);
    const indexes = await collection.indexes();
    assert.ok(indexes.some(index => index.name === 'certificate_verification_rate_limit_expiry' && index.expireAfterSeconds === 0));
    assert.ok(indexes.some(index => index.name === '_id_')); // MongoDB's intrinsic _id index is unique.

    const concurrentAttempts = await Promise.all(Array.from({ length: 20 }, (_, index) => invoke(index % 2 ? instanceA : instanceB, {
        identifier: 'parallel-guess',
        headers: { 'CF-Connecting-IP': '198.51.100.45' }
    })));
    assert.ok(concurrentAttempts.every(response => response.statusCode === 200 || response.statusCode === 429));
    assert.ok(concurrentAttempts.filter(response => response.nextCalled).length <= 3);
    assert.ok(concurrentAttempts.filter(response => response.statusCode === 429).length >= 17);
    const concurrentWindow = Math.floor(now / 60_000) * 60_000;
    const concurrentClientKey = crypto.createHmac('sha256', secret).update(`198.51.100.45:${concurrentWindow}`).digest('hex');
    const concurrentBucket = await collection.findOne({ _id: `certificate-verify:${concurrentClientKey}` });
    assert.equal(concurrentBucket?.count, 20);

    const rotatedSecretInstance = createCertificateVerificationRateLimiter({
        getCollection: () => secondCollection,
        secret: `${secret}-rotated`,
        maxRequests: 3,
        windowMs: 60_000,
        clock: () => now,
        logger
    });
    const afterSecretRotation = await invoke(rotatedSecretInstance, { headers: trustedIp });
    assert.equal(afterSecretRotation.nextCalled, true);
    const resetClientKey = crypto.createHmac('sha256', `${secret}-rotated`).update(`198.51.100.42:${Math.floor(now / 60_000) * 60_000}`).digest('hex');
    const resetBucket = await secondCollection.findOne({ _id: `certificate-verify:${resetClientKey}` });
    assert.equal(resetBucket?.count, 1);

    now += 60_001;
    const nextWindow = await invoke(instanceA, { identifier: 'valid-certificate', headers: trustedIp });
    assert.equal(nextWindow.nextCalled, true);
    } finally {
        await secondConnection.close();
        await mongoose.disconnect();
        await mongo.stop();
    }
});
