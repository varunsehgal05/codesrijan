import { chromium } from 'playwright';

const FRONTEND_URL = process.env.FRONTEND_URL || 'https://codesrijan-nine.vercel.app';
const API_URL = process.env.API_URL || 'https://codesrijan-api-6tfr.onrender.com/api';

const routesToCheck = ['/', '/hackathons', '/host-event', '/login'];
const results = [];

async function run() {
  // 1. Backend Health Check
  const healthRes = await fetch(`${API_URL}/health`);
  const healthJson = await healthRes.json();
  results.push({
    name: 'API /health',
    status: healthRes.ok && healthJson.status === 'healthy' ? 'PASS' : 'FAIL',
    detail: `HTTP ${healthRes.status} (${healthJson.status})`,
  });

  // 2. Unauthenticated Admin API RBAC Check
  const adminRes = await fetch(`${API_URL}/admin/hackathons`);
  results.push({
    name: 'RBAC /api/admin/hackathons unauthenticated',
    status: adminRes.status === 401 || adminRes.status === 403 ? 'PASS' : 'FAIL',
    detail: `HTTP ${adminRes.status}`,
  });

  // 3. Public Browser Smoke Checks
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();

  for (const route of routesToCheck) {
    const consoleErrors = [];
    const onError = (err) => consoleErrors.push(err.message);
    const onConsole = (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    };
    page.on('pageerror', onError);
    page.on('console', onConsole);

    await page.goto(`${FRONTEND_URL}${route}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1000);
    const title = await page.title();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

    page.off('pageerror', onError);
    page.off('console', onConsole);

    results.push({
      name: `Route ${route}`,
      status: title && !overflow && consoleErrors.length === 0 ? 'PASS' : 'FAIL',
      detail: `title="${title}", overflow=${overflow}, errors=${consoleErrors.length}${consoleErrors.length ? ' (' + consoleErrors[0] + ')' : ''}`,
    });
  }

  await browser.close();

  console.table(results);
  const failed = results.filter((r) => r.status !== 'PASS');
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
