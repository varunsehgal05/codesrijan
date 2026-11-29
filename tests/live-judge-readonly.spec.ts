import { expect, test } from "@playwright/test";

const API_BASE = "https://codesrijan-api-6tfr.onrender.com/api";
const SITE_URL = "https://codesrijan-nine.vercel.app";
const ALLOWED_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

test.describe.configure({ mode: "serial", retries: 0 });
test.use({ trace: "off" });

test("read-only live Judge session bootstrap and dashboard load", async ({ page, request }) => {
  test.skip(
    process.env.ALLOW_LIVE_JUDGE_READONLY !== "true",
    "Opt in explicitly before a real QA Judge login and live read-only browser check.",
  );
  test.setTimeout(90_000);

  const email = process.env.QA_JUDGE_EMAIL;
  const password = process.env.QA_JUDGE_PASSWORD;
  expect(email, "QA_JUDGE_EMAIL must identify an existing approved Judge account").toBeTruthy();
  expect(password, "QA_JUDGE_PASSWORD must be supplied outside the repository").toBeTruthy();

  // A login creates/refreshes only the QA account's auth session. The user has
  // explicitly authorized live QA logins; no account or business records are created.
  const loginResponse = await request.post(`${API_BASE}/auth/login`, {
    data: { email, password },
    timeout: 20_000,
  });
  expect(loginResponse.status(), "QA Judge login should succeed").toBe(200);
  const login = await loginResponse.json();
  expect(login.needsVerification, "QA Judge account must already be verified").not.toBe(true);
  expect(login.user?.role, "the supplied QA identity must have the Judge role").toBe("judge");
  expect(typeof login.token, "login response must provide a session token").toBe("string");

  const requests = new Map<string, { method: string; startedAt: number }>();
  const responses: Array<{ method: string; path: string; status: number; durationMs: number }> = [];
  const blockedMethods: string[] = [];
  let blockedWebSockets = 0;
  const consoleErrors: string[] = [];
  const startedAt = new Date().toISOString();

  await page.addInitScript((token) => {
    localStorage.setItem("codesrijan_auth_token", token);
    localStorage.removeItem("codesrijan_user");
  }, login.token as string);

  // Keep this reproduction read-only after the one approved login request.
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const isCodeSrijanHost =
      url.hostname === "codesrijan-nine.vercel.app" ||
      url.hostname === "codesrijan-api-6tfr.onrender.com";
    if (isCodeSrijanHost && !ALLOWED_METHODS.has(request.method())) {
      blockedMethods.push(`${request.method()} ${url.pathname}`);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
  await page.routeWebSocket(/socket\.io/, (webSocket) => {
    blockedWebSockets++;
    webSocket.close();
  });

  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.hostname === "codesrijan-api-6tfr.onrender.com") {
      requests.set(request.url(), { method: request.method(), startedAt: Date.now() });
    }
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.hostname !== "codesrijan-api-6tfr.onrender.com") return;
    const request = requests.get(response.url());
    responses.push({
      method: response.request().method(),
      path: url.pathname,
      status: response.status(),
      durationMs: request ? Date.now() - request.startedAt : -1,
    });
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.hostname === "codesrijan-api-6tfr.onrender.com") {
      responses.push({
        method: request.method(),
        path: url.pathname,
        status: 0,
        durationMs: requests.has(request.url())
          ? Date.now() - requests.get(request.url())!.startedAt
          : -1,
      });
    }
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message.slice(0, 240)));

  await page.goto(`${SITE_URL}/judge-command-center`, {
    waitUntil: "domcontentloaded",
    timeout: 30_000,
  });
  await page.waitForTimeout(30_000);

  const state = await page.evaluate(() => ({
    path: location.pathname,
    title: document.title,
    verifyingSession: document.body.innerText.toLowerCase().includes("verifying your session"),
    loadingIndicators: document.querySelectorAll('[role="progressbar"], .animate-spin').length,
    judgePortalVisible: document.body.innerText.toLowerCase().includes("judge command center"),
  }));

  // Store no screenshots containing Judge assignment data. A screenshot is
  // captured only when the page is still on its generic session loader.
  if (state.verifyingSession) {
    await page.screenshot({ path: "test-results/live-judge-session-loader.png", fullPage: false });
  }

  console.log("LIVE_JUDGE_READONLY_EVIDENCE", JSON.stringify({
    startedAtUtc: startedAt,
    state,
    apiResponses: responses,
    blockedMethods,
    blockedWebSockets,
    consoleErrors,
    sessionCleanup: "Not performed; browser context closes, server-side auth session may remain.",
  }));

  // Every recorded method outside the allowlist was aborted by the route guard.
  expect(state.path).toBe("/judge-command-center");
  expect(state.verifyingSession, "Judge session bootstrap should finish within 30 seconds").toBe(false);
  expect(state.judgePortalVisible, "Judge portal should render after session bootstrap").toBe(true);
});
