import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import rateLimit from 'express-rate-limit';

const results = [];

async function run() {
  // 1. Verify no hardcoded fallback seed passwords in server/server.js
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
    serverSource.includes("process.env.ALLOW_STARTUP_SEED === 'true'"),
    true,
    'Startup seeding must be gated by ALLOW_STARTUP_SEED=true'
  );
  results.push({ name: 'No hardcoded seed passwords', status: 'PASS' });

  // 2. Verify maintenance bypass & startedAt field in server/server.js
  assert.equal(serverSource.includes("path === '/api/ready'"), true, 'Maintenance must bypass /api/ready');
  assert.equal(serverSource.includes("path === '/api/version'"), true, 'Maintenance must bypass /api/version');
  assert.equal(serverSource.includes('startedAt: SERVER_BOOT_TIME'), true, '/api/version should expose startedAt');
  results.push({ name: 'Maintenance bypass & startedAt', status: 'PASS' });

  // 3. Verify spoofed X-Forwarded-For cannot bypass express-rate-limit with trust proxy = 1
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    '/api/hackathons/host-request',
    rateLimit({
      windowMs: 60 * 1000,
      limit: 5,
      standardHeaders: true,
      legacyHeaders: false,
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
        headers: { 'X-Forwarded-For': `203.0.113.${i}, 198.51.100.42` },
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
