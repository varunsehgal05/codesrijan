import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

function loadCodeGs({
  props = {
    CODESRIJAN_RELAY_SECRET: 'test-relay-secret',
    ADMIN_NOTIFICATION_EMAIL: 'codesrijan@gmail.com',
    FRONTEND_URL: 'https://codesrijan-nine.vercel.app',
  },
  quota = 100,
  throwOnSend = null,
} = {}) {
  const sentEmails = [];
  const cacheMap = new Map();
  const code = fs.readFileSync('google-apps-script/Code.gs', 'utf8');

  const sandbox = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null),
      }),
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {},
        releaseLock: () => {},
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => cacheMap.get(k) || null,
        put: (k, v) => cacheMap.set(k, v),
      }),
    },
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (msg, secret) =>
        Array.from(crypto.createHmac('sha256', secret).update(msg, 'utf8').digest()),
    },
    MailApp: {
      getRemainingDailyQuota: () => quota,
      sendEmail: (mail) => {
        if (throwOnSend) throw throwOnSend;
        sentEmails.push(mail);
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({
        _text: text,
        setMimeType: () => {},
        getContent: () => text,
      }),
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { sandbox, sentEmails };
}

function signRequest(secret, template, to, data, timestamp = Date.now(), nonce = crypto.randomBytes(8).toString('hex')) {
  const msg = `${timestamp}.${nonce}.${template}.${to}.${JSON.stringify(data)}`;
  const signature = crypto.createHmac('sha256', secret).update(msg).digest('hex');
  return {
    postData: {
      contents: JSON.stringify({
        auth: { timestamp, nonce, signature },
        template,
        to,
        data,
      }),
    },
  };
}

function parseResp(output) {
  return JSON.parse(output.getContent());
}

const results = [];
const validPayload = {
  hackathonId: 'hack-1',
  name: 'CodeSrijan Test Hack',
  institutionName: 'NIT Campus',
  coordinatorName: 'Coordinator',
  coordinatorEmail: 'coord@campus.edu',
  coordinatorPhone: '+91 9876543210',
  mode: 'ONLINE',
  venue: 'Online Arena',
  entryType: 'FREE',
  reviewUrl: 'https://codesrijan-nine.vercel.app/admin/hackathons',
};

// 1. Valid HMAC + valid host_event_proposal
{
  const { sandbox, sentEmails } = loadCodeGs();
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', validPayload)));
  assert.equal(res.success, true);
  assert.equal(res.statusCode, 200);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'codesrijan@gmail.com');
  results.push({ name: '1. Valid HMAC & host_event_proposal', status: 'PASS' });
}

// 2. Case-insensitive admin email
{
  const { sandbox, sentEmails } = loadCodeGs();
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'CodeSrijan@GMAIL.com', validPayload)));
  assert.equal(res.success, true);
  assert.equal(sentEmails.length, 1);
  results.push({ name: '2. Case-insensitive admin email', status: 'PASS' });
}

// 3. Invalid HMAC
{
  const { sandbox, sentEmails } = loadCodeGs();
  const req = signRequest('wrong-secret', 'host_event_proposal', 'codesrijan@gmail.com', validPayload);
  const res = parseResp(sandbox.doPost(req));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.code, 'INVALID_SIGNATURE');
  assert.equal(sentEmails.length, 0);
  results.push({ name: '3. Invalid HMAC rejected', status: 'PASS' });
}

// 4. Expired timestamp
{
  const { sandbox } = loadCodeGs();
  const oldTs = Date.now() - 10 * 60 * 1000;
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', validPayload, oldTs)));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 401);
  assert.equal(res.code, 'REQUEST_EXPIRED');
  results.push({ name: '4. Expired timestamp rejected', status: 'PASS' });
}

// 5. Replayed nonce
{
  const { sandbox } = loadCodeGs();
  const req = signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', validPayload, Date.now(), 'fixed-nonce-1');
  const first = parseResp(sandbox.doPost(req));
  assert.equal(first.success, true);
  const second = parseResp(sandbox.doPost(req));
  assert.equal(second.success, false);
  assert.equal(second.statusCode, 409);
  assert.equal(second.code, 'REPLAY_DETECTED');
  results.push({ name: '5. Replayed nonce rejected', status: 'PASS' });
}

// 6. Unsupported template
{
  const { sandbox } = loadCodeGs();
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'arbitrary_spam', 'codesrijan@gmail.com', {})));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 400);
  assert.equal(res.code, 'UNSUPPORTED_TEMPLATE');
  results.push({ name: '6. Unsupported template rejected', status: 'PASS' });
}

// 7. Unauthorized recipient on host_event_proposal (does not leak configured admin email)
{
  const { sandbox, sentEmails } = loadCodeGs();
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'attacker@evil.com', validPayload)));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.code, 'FORBIDDEN_RECIPIENT');
  assert.equal(JSON.stringify(res).includes('codesrijan@gmail.com'), false);
  assert.equal(sentEmails.length, 0);
  results.push({ name: '7. Unauthorized recipient rejected without leaking admin email', status: 'PASS' });
}

// 8. Missing ADMIN_NOTIFICATION_EMAIL fails closed
{
  const { sandbox, sentEmails } = loadCodeGs({
    props: {
      CODESRIJAN_RELAY_SECRET: 'test-relay-secret',
      FRONTEND_URL: 'https://codesrijan-nine.vercel.app',
    },
  });
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', validPayload)));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 500);
  assert.equal(res.code, 'ADMIN_EMAIL_UNCONFIGURED');
  assert.equal(sentEmails.length, 0);
  results.push({ name: '8. Missing admin config fails closed', status: 'PASS' });
}

// 9. External review URL rejected
{
  const { sandbox, sentEmails } = loadCodeGs();
  const badUrl = { ...validPayload, reviewUrl: 'https://evil.com/admin/hackathons' };
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', badUrl)));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 400);
  assert.equal(res.code, 'INVALID_TEMPLATE_PAYLOAD');
  assert.equal(sentEmails.length, 0);
  results.push({ name: '9. External review URL rejected', status: 'PASS' });
}

// 10. HTTP downgrade review URL rejected
{
  const { sandbox } = loadCodeGs({
    props: {
      CODESRIJAN_RELAY_SECRET: 'test-relay-secret',
      ADMIN_NOTIFICATION_EMAIL: 'codesrijan@gmail.com',
      FRONTEND_URL: 'http://codesrijan-nine.vercel.app',
    },
  });
  const httpPayload = { ...validPayload, reviewUrl: 'http://codesrijan-nine.vercel.app/admin/hackathons' };
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', httpPayload)));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 400);
  assert.equal(res.code, 'INVALID_TEMPLATE_PAYLOAD');
  results.push({ name: '10. HTTP downgrade review URL rejected', status: 'PASS' });
}

// 11. Subject CRLF injection stripped & HTML escaped
{
  const { sandbox, sentEmails } = loadCodeGs();
  const crlfPayload = {
    ...validPayload,
    name: 'Hack 2026\r\nBcc: evil@evil.com',
    institutionName: '<script>alert(1)</script>',
  };
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', crlfPayload)));
  assert.equal(res.success, true);
  assert.equal(sentEmails[0].subject.includes('\r') || sentEmails[0].subject.includes('\n'), false);
  assert.equal(sentEmails[0].htmlBody.includes('<script>'), false);
  assert.equal(sentEmails[0].htmlBody.includes('&lt;script&gt;'), true);
  results.push({ name: '11. Subject CRLF stripped & HTML escaped', status: 'PASS' });
}

// 12. Quota exhaustion
{
  const { sandbox, sentEmails } = loadCodeGs({ quota: 0 });
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', validPayload)));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 429);
  assert.equal(res.code, 'QUOTA_EXHAUSTED');
  assert.equal(sentEmails.length, 0);
  results.push({ name: '12. Quota exhaustion rejected', status: 'PASS' });
}

// 13. MailApp dispatch failure
{
  const { sandbox } = loadCodeGs({ throwOnSend: new Error('MailApp service unavailable') });
  const res = parseResp(sandbox.doPost(signRequest('test-relay-secret', 'host_event_proposal', 'codesrijan@gmail.com', validPayload)));
  assert.equal(res.success, false);
  assert.equal(res.statusCode, 500);
  results.push({ name: '13. MailApp failure handled cleanly', status: 'PASS' });
}

console.table(results);
