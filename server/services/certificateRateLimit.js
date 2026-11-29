import crypto from 'node:crypto';
import { isIP } from 'node:net';
import mongoose from 'mongoose';

export const CERTIFICATE_VERIFY_LIMIT = 30;
export const CERTIFICATE_VERIFY_WINDOW_MS = 15 * 60 * 1000;
const COLLECTION_NAME = 'certificateVerificationRateLimits';
const DEVELOPMENT_HMAC_SECRET = 'codesrijan-local-certificate-rate-limit-key';

function normalizeIp(value) {
    const ip = String(value || '').trim().replace(/^\[|\]$/g, '');
    if (!isIP(ip)) return null;
    return ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip.toLowerCase();
}

export function getCertificateVerificationClientIp(req, { production = process.env.NODE_ENV === 'production' } = {}) {
    // Render currently routes public web-service traffic through Cloudflare; prefer its
    // single-value client header, which Cloudflare sets at the edge. Never use Express
    // req.ip here because the proxy chain is not configured globally for this app.
    const cloudflareIp = normalizeIp(req.get?.('cf-connecting-ip') || req.headers?.['cf-connecting-ip']);
    if (cloudflareIp) return cloudflareIp;

    // In production, missing the trusted edge header fails closed instead of trusting
    // caller-controlled forwarding headers. Local tests/dev can use the socket address.
    if (production) return null;
    const forwarded = String(req.get?.('x-forwarded-for') || req.headers?.['x-forwarded-for'] || '').split(',')[0];
    return normalizeIp(forwarded) || normalizeIp(req.socket?.remoteAddress);
}

export function createCertificateVerificationRateLimiter({
    getCollection = () => mongoose.connection.db?.collection(COLLECTION_NAME),
    secret = process.env.CERT_VERIFY_RATE_LIMIT_SECRET,
    maxRequests = CERTIFICATE_VERIFY_LIMIT,
    windowMs = CERTIFICATE_VERIFY_WINDOW_MS,
    clock = () => Date.now(),
    logger = console
} = {}) {
    let indexPromise;
    let configurationWarningLogged = false;

    return async function certificateVerificationRateLimit(req, res, next) {
        const configuredSecret = secret || (process.env.NODE_ENV === 'production' ? '' : DEVELOPMENT_HMAC_SECRET);
        if (configuredSecret.length < 32) {
            if (!configurationWarningLogged) {
                logger.error('[CERT VERIFY RATE LIMIT] Missing or invalid CERT_VERIFY_RATE_LIMIT_SECRET.');
                configurationWarningLogged = true;
            }
            return res.status(503).json({ valid: false, status: 'unavailable', message: 'Certificate verification is temporarily unavailable.' });
        }

        const clientIp = getCertificateVerificationClientIp(req);
        if (!clientIp) {
            return res.status(503).json({ valid: false, status: 'unavailable', message: 'Certificate verification is temporarily unavailable.' });
        }

        try {
            const collection = getCollection();
            if (!collection) throw new Error('Shared certificate rate-limit collection is unavailable.');

            if (!indexPromise) {
                indexPromise = collection.createIndex(
                    { expiresAt: 1 },
                    { expireAfterSeconds: 0, name: 'certificate_verification_rate_limit_expiry' }
                ).catch((error) => {
                    indexPromise = null;
                    throw error;
                });
            }
            await indexPromise;

            const now = clock();
            const windowStart = Math.floor(now / windowMs) * windowMs;
            const expiresAt = new Date(windowStart + windowMs + 60_000);
            const clientKey = crypto.createHmac('sha256', configuredSecret)
                .update(`${clientIp}:${windowStart}`)
                .digest('hex');
            const bucketId = `certificate-verify:${clientKey}`;

            const increment = () => collection.updateOne(
                { _id: bucketId },
                {
                    $inc: { count: 1 },
                    $setOnInsert: { windowStart: new Date(windowStart), expiresAt, createdAt: new Date(now) }
                },
                { upsert: true }
            );
            try {
                await increment();
            } catch (error) {
                // Concurrent first requests can race on the unique _id upsert.
                if (error?.code !== 11000) throw error;
                await collection.updateOne({ _id: bucketId }, { $inc: { count: 1 } });
            }

            const bucket = await collection.findOne({ _id: bucketId }, { projection: { count: 1 } });
            const count = Number(bucket?.count) || 0;
            const remaining = Math.max(0, maxRequests - count);
            res.setHeader('RateLimit-Limit', String(maxRequests));
            res.setHeader('RateLimit-Remaining', String(remaining));
            res.setHeader('RateLimit-Reset', String(Math.ceil((windowStart + windowMs) / 1000)));

            if (count > maxRequests) {
                const logClaim = await collection.updateOne(
                    { _id: bucketId, rateLimitLoggedAt: { $exists: false } },
                    { $set: { rateLimitLoggedAt: new Date(now) } }
                );
                if (logClaim.modifiedCount > 0) {
                    logger.warn('[CERT VERIFY RATE LIMIT] Verification request limit exceeded.', {
                        clientKey: clientKey.slice(0, 12),
                        count,
                        requestId: req.get?.('cf-ray') || null
                    });
                }
                res.setHeader('Retry-After', String(Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000))));
                return res.status(429).json({
                    valid: false,
                    status: 'rate_limited',
                    message: 'Too many verification attempts. Please try again later.'
                });
            }

            return next();
        } catch (error) {
            logger.error('[CERT VERIFY RATE LIMIT] Shared-store check failed.');
            return res.status(503).json({ valid: false, status: 'unavailable', message: 'Certificate verification is temporarily unavailable.' });
        }
    };
}
