import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

test('public certificate verification returns an allowlisted response', async () => {
    const mongo = await MongoMemoryServer.create();
    process.env.NODE_ENV = 'test';
    process.env.MONGO_URI = mongo.getUri();
    process.env.MONGO_DB_NAME = 'isolated_certificate_verification';

    const originalConnect = mongoose.connect.bind(mongoose);
    mongoose.connect = (uri, options) => {
        assert.equal(uri, mongo.getUri());
        assert.equal(options.dbName, 'isolated_certificate_verification');
        return originalConnect(uri, options);
    };

    let server;
    try {
        ({ httpServer: server } = await import('./server.js'));
        await mongoose.connection.asPromise();
        assert.equal(mongoose.connection.host, '127.0.0.1');
        assert.equal(mongoose.connection.name, 'isolated_certificate_verification');

        const { Certificate, User } = await import('./models/index.js');
        const { Sponsor } = await import('./models/secondary.js');
        const readyUntil = Date.now() + 5000;
        while (Date.now() < readyUntil) {
            const [admin, sponsorCount] = await Promise.all([
                User.findOne({ email: 'admin@codesrijan.com' }).lean(),
                Sponsor.countDocuments({ id: { $in: ['sp-1', 'sp-2', 'sp-3', 'sp-4', 'sp-5'] } })
            ]);
            if (admin && sponsorCount === 5) break;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${server.address().port}/api/certificates/verify`;
        const privateFields = {
            userId: 'internal-user-91',
            teamId: 'internal-team-27',
            hackathonId: 'internal-event-44',
            issuedBy: 'Private Admin Name',
            metadata: {
                title: 'Local QA Award',
                eventName: 'Isolated QA Event',
                verificationCode: 'CS-LOCAL-VERIFICATION-CODE',
                recipientEmail: 'private-recipient@example.test',
                fileUrl: 'https://private.example.test/certificate.pdf',
                storageKey: 'private-storage-object-key',
                notes: 'private admin note'
            }
        };
        await Certificate.create({
            id: 'cert-local-91',
            userName: 'Local QA Recipient',
            type: 'winner',
            issueDate: new Date('2026-11-20T12:00:00.000Z'),
            status: 'valid',
            ...privateFields
        });
        await Certificate.create({
            id: 'cert-local-revoked',
            userName: 'Revoked QA Recipient',
            status: 'revoked',
            metadata: { fileUrl: 'https://private.example.test/revoked.pdf', recipientEmail: 'revoked@example.test' }
        });

        const byId = await fetch(`${base}/cert-local-91`);
        assert.equal(byId.status, 200);
        const valid = await byId.json();
        assert.deepEqual(Object.keys(valid).sort(), [
            'valid', 'certificateId', 'recipientName', 'certificateTitle', 'eventName', 'issuedBy', 'issuedAt', 'status'
        ].sort());
        assert.deepEqual(valid, {
            valid: true,
            certificateId: 'cert-local-91',
            recipientName: 'Local QA Recipient',
            certificateTitle: 'Local QA Award',
            eventName: 'Isolated QA Event',
            issuedBy: 'CodeSrijan',
            issuedAt: '2026-11-20T12:00:00.000Z',
            status: 'valid'
        });
        for (const privateValue of [
            privateFields.userId,
            privateFields.teamId,
            privateFields.hackathonId,
            privateFields.issuedBy,
            privateFields.metadata.verificationCode,
            privateFields.metadata.recipientEmail,
            privateFields.metadata.fileUrl,
            privateFields.metadata.storageKey,
            privateFields.metadata.notes
        ]) {
            assert.equal(JSON.stringify(valid).includes(privateValue), false);
        }
        for (const key of ['_id', '__v', 'userId', 'teamId', 'hackathonId', 'fileUrl', 'storageKey', 'recipientEmail', 'notes', 'issuedBy']) {
            if (key === 'issuedBy') assert.equal(valid.issuedBy, 'CodeSrijan');
            else assert.equal(Object.hasOwn(valid, key), false, `Response must not expose ${key}`);
        }

        const byVerificationCode = await fetch(`${base}/${encodeURIComponent('CS-LOCAL-VERIFICATION-CODE')}`);
        assert.equal(byVerificationCode.status, 200);
        assert.equal((await byVerificationCode.json()).certificateId, 'cert-local-91');

        const revokedResponse = await fetch(`${base}/cert-local-revoked`);
        assert.equal(revokedResponse.status, 200);
        const revoked = await revokedResponse.json();
        assert.deepEqual(revoked, { valid: false, certificateId: 'cert-local-revoked', status: 'revoked' });

        const invalidResponse = await fetch(`${base}/not-a-real-certificate`);
        assert.equal(invalidResponse.status, 404);
        assert.deepEqual(await invalidResponse.json(), {
            valid: false,
            status: 'invalid',
            message: 'Certificate could not be verified.'
        });

        const oversized = await fetch(`${base}/${'x'.repeat(129)}`);
        assert.equal(oversized.status, 400);
        assert.deepEqual(await oversized.json(), {
            valid: false,
            status: 'invalid',
            message: 'Invalid certificate identifier.'
        });

        const originalFindOne = Certificate.findOne;
        Certificate.findOne = () => { throw new Error('PRIVATE_DATABASE_FAILURE_DETAIL'); };
        try {
            const failed = await fetch(`${base}/temporary-database-error`);
            assert.equal(failed.status, 500);
            const error = await failed.json();
            assert.deepEqual(error, {
                valid: false,
                status: 'error',
                message: 'Certificate verification is temporarily unavailable.'
            });
            assert.equal(JSON.stringify(error).includes('PRIVATE_DATABASE_FAILURE_DETAIL'), false);
        } finally {
            Certificate.findOne = originalFindOne;
        }

        // The mounted route also enforces its shared limiter. Six requests above
        // have already used this local client bucket; the next 24 reach the limit.
        for (let attempt = 0; attempt < 24; attempt += 1) {
            const response = await fetch(`${base}/invalid-${attempt}`);
            assert.equal(response.status, 404);
        }
        const rateLimited = await fetch(`${base}/cert-local-91`);
        assert.equal(rateLimited.status, 429);
        assert.deepEqual(await rateLimited.json(), {
            valid: false,
            status: 'rate_limited',
            message: 'Too many verification attempts. Please try again later.'
        });
    } finally {
        if (server?.listening) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
        mongoose.connect = originalConnect;
    }
});
