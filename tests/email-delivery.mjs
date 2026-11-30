import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  dispatchViaAppsScript,
  resolveSmtpIpv4Host,
  createSmtpTransportOptions,
  sendHostEventNotificationEmail,
  setTestAppsScriptDispatcher,
  setTestTransporter,
  setTestDnsResolver,
} from '../server/services/email.js';

const results = [];
const sampleHackathon = {
  id: 'hack-qa-email-01',
  name: 'QA Email Test Hack',
  institutionName: 'CodeSrijan QA',
  coordinatorName: 'QA Coordinator',
  coordinatorEmail: 'qa.coord@codesrijan.test',
  coordinatorPhone: '+91 9876543210',
  mode: 'online',
  venue: 'Online Arena',
  entryType: 'free',
};

async function run() {
  // A1. Code.gs supports host_event_proposal
  const codeGs = fs.readFileSync('google-apps-script/Code.gs', 'utf8');
  assert.equal(codeGs.includes("template === 'host_event_proposal'"), true);
  results.push({ name: 'A1. Code.gs supports host_event_proposal', status: 'PASS' });

  // A2. Missing configuration returns null
  const origUrl = process.env.APPS_SCRIPT_URL;
  const origSecret = process.env.APPS_SCRIPT_SECRET;
  const origRelaySecret = process.env.CODESRIJAN_RELAY_SECRET;
  delete process.env.APPS_SCRIPT_URL;
  delete process.env.APPS_SCRIPT_SECRET;
  delete process.env.CODESRIJAN_RELAY_SECRET;
  setTestAppsScriptDispatcher(null);
  assert.equal(await dispatchViaAppsScript('host_event_proposal', 'codesrijan@gmail.com', {}), null);
  results.push({ name: 'A2. Missing Apps Script config returns null', status: 'PASS' });

  // A3-A6. Real HTTP fetch behavior against mocked fetch
  const origFetch = globalThis.fetch;
  process.env.APPS_SCRIPT_URL = 'https://script.google.com/macros/s/mock/exec';
  process.env.APPS_SCRIPT_SECRET = 'mock-secret';

  try {
    // Success response
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, remainingQuota: 99, timestamp: 12345 }),
    });
    const okRes = await dispatchViaAppsScript('host_event_proposal', 'codesrijan@gmail.com', { name: 'Hack' });
    assert.equal(okRes.success, true);
    assert.equal(okRes.provider, 'apps_script');
    results.push({ name: 'A3. Apps Script valid 200 success', status: 'PASS' });

    // Application-level rejection (unsupported action)
    globalThis.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({ success: false, error: 'Unsupported template: host_event_proposal' }),
    });
    const appErr = await dispatchViaAppsScript('host_event_proposal', 'codesrijan@gmail.com', {});
    assert.equal(appErr.success, false);
    assert.equal(appErr.status, 400);
    assert.equal(appErr.error.includes('Unsupported template'), true);
    results.push({ name: 'A4. Apps Script 400 unsupported action handled', status: 'PASS' });

    // Transport HTTP 200 with ContentService application-level rejection (statusCode: 403)
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: false,
        statusCode: 403,
        code: 'FORBIDDEN_RECIPIENT',
        error: 'Recipient is not authorized for this administrative template.',
      }),
    });
    const contentServiceErr = await dispatchViaAppsScript('host_event_proposal', 'other@evil.com', {});
    assert.equal(contentServiceErr.success, false);
    assert.equal(contentServiceErr.status, 403);
    assert.equal(contentServiceErr.code, 'FORBIDDEN_RECIPIENT');
    results.push({ name: 'A4b. ContentService HTTP 200 + success:false handled', status: 'PASS' });

    // HTTP 502 rejection
    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      json: async () => ({}),
    });
    const httpErr = await dispatchViaAppsScript('host_event_proposal', 'codesrijan@gmail.com', {});
    assert.equal(httpErr.success, false);
    assert.equal(httpErr.status, 502);
    results.push({ name: 'A5. Apps Script HTTP 502 rejection handled', status: 'PASS' });

    // Invalid non-JSON response body
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('Unexpected token <'); },
    });
    const badJson = await dispatchViaAppsScript('host_event_proposal', 'codesrijan@gmail.com', {});
    assert.equal(badJson.success, false);
    results.push({ name: 'A6. Apps Script invalid JSON body handled', status: 'PASS' });
  } finally {
    globalThis.fetch = origFetch;
    if (origUrl !== undefined) process.env.APPS_SCRIPT_URL = origUrl; else delete process.env.APPS_SCRIPT_URL;
    if (origSecret !== undefined) process.env.APPS_SCRIPT_SECRET = origSecret; else delete process.env.APPS_SCRIPT_SECRET;
    if (origRelaySecret !== undefined) process.env.CODESRIJAN_RELAY_SECRET = origRelaySecret; else delete process.env.CODESRIJAN_RELAY_SECRET;
  }

  // B1-B3. IPv4 DNS resolution & TLS servername preservation
  const ipv4 = await resolveSmtpIpv4Host('smtp.gmail.com', async () => ['2607:f8b0::1', '142.250.102.108']);
  assert.equal(ipv4, '142.250.102.108');
  const opts = createSmtpTransportOptions('smtp.gmail.com', ipv4, 465, 'codesrijan@gmail.com', 'app-pass');
  assert.equal(opts.host, '142.250.102.108');
  assert.equal(opts.tls.servername, 'smtp.gmail.com');
  assert.equal(opts.tls.minVersion, 'TLSv1.2');
  await assert.rejects(
    () => resolveSmtpIpv4Host('smtp.gmail.com', async () => []),
    /No IPv4 A record found/
  );
  results.push({ name: 'B1. IPv4 A-record resolution, TLS servername & DNS failure', status: 'PASS' });

  // C1. Relay succeeds -> SMTP NOT invoked
  let smtpCalls = 0;
  setTestAppsScriptDispatcher(async () => ({ success: true, messageId: 'relay-1' }));
  setTestTransporter({
    sendMail: async () => {
      smtpCalls += 1;
      return { messageId: 'smtp-1' };
    },
  });
  const relayWin = await sendHostEventNotificationEmail(sampleHackathon);
  assert.equal(relayWin.success, true);
  assert.equal(smtpCalls, 0);
  results.push({ name: 'C1. Relay succeeds -> SMTP not invoked (no duplicates)', status: 'PASS' });

  // C2. Relay rejects -> SMTP fallback succeeds
  smtpCalls = 0;
  setTestAppsScriptDispatcher(async () => ({ success: false, error: 'Unsupported template' }));
  setTestTransporter({
    sendMail: async (mail) => {
      smtpCalls += 1;
      assert.equal(mail.to, 'codesrijan@gmail.com');
      return { messageId: 'smtp-ok-2' };
    },
  });
  const smtpWin = await sendHostEventNotificationEmail(sampleHackathon);
  assert.equal(smtpWin.success, true);
  assert.equal(smtpWin.provider, 'smtp');
  assert.equal(smtpCalls, 1);
  results.push({ name: 'C2. Relay rejects -> SMTP fallback succeeds', status: 'PASS' });

  // C3. Relay rejects & SMTP auth/connection fails -> accurate failure
  setTestAppsScriptDispatcher(async () => ({ success: false, error: 'Relay rejected' }));
  setTestTransporter({
    sendMail: async () => {
      const err = new Error('Invalid login: 535-5.7.8 Username and Password not accepted');
      throw err;
    },
  });
  const bothFail = await sendHostEventNotificationEmail(sampleHackathon);
  assert.equal(bothFail.success, false);
  assert.equal(bothFail.provider, 'smtp');
  assert.equal(bothFail.error.includes('535'), true);
  results.push({ name: 'C3. Relay & SMTP both fail -> accurate failure returned', status: 'PASS' });

  setTestAppsScriptDispatcher(null);
  setTestTransporter(null);
  setTestDnsResolver(null);
  console.table(results);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
