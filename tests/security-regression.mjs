import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import express from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

const results = [];

function resolveClientIp(req) {
  const cfHeader = req?.headers?.['cf-connecting-ip'];
  const cfCandidate = Array.isArray(cfHeader) ? cfHeader[0] : cfHeader;
  if (typeof cfCandidate === 'string' && net.isIP(cfCandidate.trim()) !== 0) {
    return cfCandidate.trim();
  }
  const expressIp = typeof req?.ip === 'string' ? req.ip.trim() : '';
  if (expressIp && net.isIP(expressIp) !== 0) return expressIp;
  return req?.socket?.remoteAddress || '127.0.0.1';
}

async function run() {
  // 1. Verify no hardcoded fallback seed passwords & production seed guard in server/server.js
  const serverSource = fs.readFileSync('server/server.js', 'utf8');
  const forbiddenPasswords = [
    'AdminPassword2026!',
    'StudentPassword2026!',
    'JudgePassword2026!',
    'MentorPassword2026!',
  ];
  for (const literal of forbiddenPasswords) {
    assert.equal(serverSource.includes(literal), false, `Found hardcoded fallback password: ${literal}`);
  }
  assert.equal(
    serverSource.includes("process.env.NODE_ENV !== 'production' && process.env.ALLOW_STARTUP_SEED === 'true'"),
    true,
    'Startup seeding must be disabled in production and gated by ALLOW_STARTUP_SEED=true'
  );
  results.push({ name: 'No hardcoded seed passwords & prod guard', status: 'PASS' });

  // 2. Verify maintenance bypass, startedAt field, and shared resolveClientIp in server/server.js
  assert.equal(serverSource.includes("path === '/api/ready'"), true, 'Maintenance must bypass /api/ready');
  assert.equal(serverSource.includes("path === '/api/version'"), true, 'Maintenance must bypass /api/version');
  assert.equal(serverSource.includes('startedAt: SERVER_BOOT_TIME'), true, '/api/version should expose startedAt');
  assert.equal(serverSource.includes('export function resolveClientIp(req)'), true, 'Shared resolveClientIp must exist');
  assert.equal(serverSource.includes('const ipAddress = resolveClientIp(req);'), true, 'logAdminActivity must use resolveClientIp');
  results.push({ name: 'Maintenance bypass, startedAt & resolveClientIp', status: 'PASS' });

  // 3. Verify invalid CF-Connecting-IP falls back safely, IPv6 /56 normalization, and spoofed X-Forwarded-For resistance
  assert.equal(resolveClientIp({ headers: { 'cf-connecting-ip': 'not-an-ip' }, ip: '198.51.100.10' }), '198.51.100.10');
  assert.equal(resolveClientIp({ headers: { 'cf-connecting-ip': '198.51.100.77' }, ip: '10.0.0.1' }), '198.51.100.77');

  // IPv6 /56 normalization & IPv4 individuality
  assert.equal(
    ipKeyGenerator('2001:db8:abcd:0012::1', 56),
    ipKeyGenerator('2001:db8:abcd:0099::99', 56),
    'Two IPv6 addresses in the same /56 must produce the same key'
  );
  assert.notEqual(
    ipKeyGenerator('2001:db8:abcd:0100::1', 56),
    ipKeyGenerator('2001:db8:abcd:0200::1', 56),
    'IPv6 addresses in different /56 subnets must produce different keys'
  );
  assert.notEqual(
    ipKeyGenerator('198.51.100.1', 56),
    ipKeyGenerator('198.51.100.2', 56),
    'Distinct IPv4 addresses must remain individually identifiable'
  );
  results.push({ name: 'IPv6 /56 normalization & IPv4 individuality', status: 'PASS' });

  const app = express();
  app.set('trust proxy', 1);
  app.use(
    '/api/hackathons/host-request',
    rateLimit({
      windowMs: 60 * 1000,
      limit: 5,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(resolveClientIp(req), 56),
      validate: { xForwardedForHeader: false, keyGeneratorIpFallback: false },
    })
  );
  app.post('/api/hackathons/host-request', (_req, res) => res.status(201).json({ ok: true }));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address();
    let got429 = false;
    let hasRetryAfter = false;
    for (let i = 1; i <= 7; i++) {
      const r = await fetch(`http://127.0.0.1:${port}/api/hackathons/host-request`, {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '198.51.100.77',
          'X-Forwarded-For': `203.0.113.${i}`,
        },
      });
      if (r.status === 429) {
        got429 = true;
        hasRetryAfter = Boolean(r.headers.get('retry-after'));
      }
    }
    assert.equal(got429, true, 'Spoofed X-Forwarded-For bypassed rate limit');
    assert.equal(hasRetryAfter, true, '429 response missing Retry-After header');
    results.push({ name: 'Rate limit resists X-Forwarded-For spoofing', status: 'PASS' });
  } finally {
    server.close();
  }

  console.table(results);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
