import { expect, test } from "@playwright/test";

test("waits for session hydration before showing the unauthenticated Settings state", async ({ page }) => {
  const student = {
    id: "settings-hydration-student",
    name: "Settings QA Student",
    email: "settings.qa@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
  };
  let releaseAuthResponse!: () => void;
  let markAuthRequested!: () => void;
  const authResponseGate = new Promise<void>((resolve) => { releaseAuthResponse = resolve; });
  const authRequestStarted = new Promise<void>((resolve) => { markAuthRequested = resolve; });

  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-settings-session");
  });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      markAuthRequested();
      await authResponseGate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ user: student }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });

  try {
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await authRequestStarted;
    await expect(page.getByText("Verifying account access…", { exact: true })).toBeVisible({ timeout: 2000 });
    await expect(page.getByText("ACCESS RESTRICTED", { exact: true })).toHaveCount(0);

    releaseAuthResponse();
    await expect(page.getByRole("heading", { name: "SYSTEM SETTINGS" })).toBeVisible();
    await expect(page.getByText("ACCESS RESTRICTED", { exact: true })).toHaveCount(0);
  } finally {
    releaseAuthResponse();
  }
});

test("keeps a new login when an older session check resolves later", async ({ page }) => {
  const oldUser = {
    id: "old-session-student",
    name: "Old Session Student",
    email: "old.session@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
  };
  const newUser = {
    id: "new-session-student",
    name: "New Session Student",
    email: "new.session@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
  };
  let releaseAuthResponse!: () => void;
  let markAuthRequested!: () => void;
  const authResponseGate = new Promise<void>((resolve) => { releaseAuthResponse = resolve; });
  const authRequestStarted = new Promise<void>((resolve) => { markAuthRequested = resolve; });
  let oldAuthCalls = 0;

  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "old-session-token");
  });
  await page.route("**/identitytoolkit.googleapis.com/**", async (route) => {
    await route.fulfill({ status: 400, json: { error: { message: "INVALID_LOGIN_CREDENTIALS" } } });
  });
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      const authorization = route.request().headers().authorization;
      if (authorization === "Bearer old-session-token") {
        oldAuthCalls++;
        markAuthRequested();
        await authResponseGate;
        await route.fulfill({ status: 200, json: { user: oldUser } });
      } else {
        await route.fulfill({ status: 200, json: { user: newUser } });
      }
      return;
    }
    if (pathname.endsWith("/auth/login") && route.request().method() === "POST") {
      await route.fulfill({ status: 200, json: { user: newUser, token: "new-session-token" } });
      return;
    }
    await route.fulfill({ status: 200, json: [] });
  });

  try {
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await authRequestStarted;
    await expect(page.getByText("Verifying account access…", { exact: true })).toBeVisible();
    // Use client-side navigation so the test submits only after the app hydrates.
    await page.getByRole("link", { name: "Login", exact: true }).first().click();
    await expect(page).toHaveURL(/\/login$/);
    await page.locator('input[type="text"]').first().fill(newUser.email);
    await page.locator('input[type="password"]').fill("synthetic-password");
    await page.getByRole("button", { name: /INITIALIZE SESSION/i }).click();
    await expect(page.getByText(newUser.name, { exact: true })).toBeVisible();
    releaseAuthResponse();
    await expect(page.getByText(newUser.name, { exact: true })).toBeVisible();
    await expect(page.getByText(oldUser.email, { exact: true })).toHaveCount(0);
    expect(oldAuthCalls).toBeGreaterThanOrEqual(1);
  } finally {
    releaseAuthResponse();
  }
});

test("does not let a late unauthorized response from an old session clear a newer login", async ({ page }) => {
  const newUser = {
    id: "late-401-new-student",
    name: "Late 401 New Student",
    email: "late.401.new@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
  };
  let releaseOldAuth!: () => void;
  let markOldAuthRequested!: () => void;
  const oldAuthGate = new Promise<void>((resolve) => { releaseOldAuth = resolve; });
  const oldAuthRequested = new Promise<void>((resolve) => { markOldAuthRequested = resolve; });

  await page.addInitScript(() => localStorage.setItem("codesrijan_auth_token", "late-401-old-token"));
  await page.route("**/identitytoolkit.googleapis.com/**", async (route) => {
    await route.fulfill({ status: 400, json: { error: { message: "INVALID_LOGIN_CREDENTIALS" } } });
  });
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      const authorization = route.request().headers().authorization;
      if (authorization === "Bearer late-401-old-token") {
        markOldAuthRequested();
        await oldAuthGate;
        await route.fulfill({ status: 401, json: { message: "Old session expired" } });
      } else {
        await route.fulfill({ status: 200, json: { user: newUser } });
      }
      return;
    }
    if (pathname.endsWith("/auth/login") && route.request().method() === "POST") {
      await route.fulfill({ status: 200, json: { user: newUser, token: "late-401-new-token" } });
      return;
    }
    await route.fulfill({ status: 200, json: [] });
  });

  try {
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await oldAuthRequested;
    // Use client-side navigation so the test submits only after the app hydrates.
    await page.getByRole("link", { name: "Login", exact: true }).first().click();
    await expect(page).toHaveURL(/\/login$/);
    await page.locator('input[type="text"]').first().fill(newUser.email);
    await page.locator('input[type="password"]').fill("synthetic-password");
    await page.getByRole("button", { name: /INITIALIZE SESSION/i }).click();
    await expect(page.getByText(newUser.name, { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("codesrijan_auth_token"))).toBe("late-401-new-token");
    releaseOldAuth();
    await expect(page.getByText(newUser.name, { exact: true })).toBeVisible();
    await expect(page.getByText("ACCESS RESTRICTED", { exact: true })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("codesrijan_auth_token"))).toBe("late-401-new-token");
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("codesrijan_user") || "null")?.email)).toBe(newUser.email);
  } finally {
    releaseOldAuth();
  }
});

test("does not let an old account data sync overwrite a newer login", async ({ page }) => {
  const oldUser = {
    id: "old-sync-student",
    name: "Old Sync Student",
    email: "old.sync@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
    teamId: "old-sync-team",
  };
  const newUser = {
    id: "new-sync-student",
    name: "New Sync Student",
    email: "new.sync@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
    teamId: "new-sync-team",
  };
  let releaseOldTeams!: () => void;
  let markOldTeamsRequested!: () => void;
  const oldTeamsGate = new Promise<void>((resolve) => { releaseOldTeams = resolve; });
  const oldTeamsRequested = new Promise<void>((resolve) => { markOldTeamsRequested = resolve; });

  await page.addInitScript(() => {
    if (!localStorage.getItem("sync-race-fixture-installed")) {
      localStorage.setItem("codesrijan_auth_token", "old-sync-token");
      localStorage.setItem("sync-race-fixture-installed", "1");
    }
  });
  await page.route("**/identitytoolkit.googleapis.com/**", async (route) => {
    await route.fulfill({ status: 400, json: { error: { message: "INVALID_LOGIN_CREDENTIALS" } } });
  });
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const auth = route.request().headers().authorization;
    if (pathname.endsWith("/auth/me")) {
      await route.fulfill({ status: 200, json: { user: auth === "Bearer old-sync-token" ? oldUser : newUser } });
      return;
    }
    if (pathname.endsWith("/auth/login") && route.request().method() === "POST") {
      await route.fulfill({ status: 200, json: { user: newUser, token: "new-sync-token" } });
      return;
    }
    if (pathname.endsWith("/teams") && auth === "Bearer old-sync-token") {
      markOldTeamsRequested();
      await oldTeamsGate;
      await route.fulfill({ status: 200, json: [{ id: "old-sync-team", name: "Old Account Squad", members: [oldUser] }] });
      return;
    }
    if (pathname.endsWith("/teams")) {
      await route.fulfill({ status: 200, json: [{ id: "new-sync-team", name: "New Account Squad", members: [newUser] }] });
      return;
    }
    await route.fulfill({ status: 200, json: [] });
  });

  try {
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await oldTeamsRequested;
    await page.getByRole("button", { name: /LOCAL DETACH \(LOG OUT\)/i }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: /Welcome Back/i })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("codesrijan_auth_token"))).toBeNull();
    // Model the next session being persisted after the logout has advanced
    // the generation; the production login flow is separately covered above.
    await page.evaluate(({ user }) => {
      localStorage.setItem("codesrijan_auth_token", "new-sync-token");
      localStorage.setItem("codesrijan_user", JSON.stringify(user));
      localStorage.setItem("codesrijan_platform_cache_v2", JSON.stringify({
        teams: [{ id: "new-sync-team", name: "New Account Squad" }],
        _cachedAt: Date.now(),
      }));
    }, { user: newUser });

    releaseOldTeams();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("codesrijan_user") || "null")?.email)).toBe(newUser.email);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("codesrijan_platform_cache_v2") || "{}").teams?.[0]?.name)).toBe("New Account Squad");
    await expect(page.getByText(oldUser.name, { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("codesrijan_auth_token"))).toBe("new-sync-token");
  } finally {
    releaseOldTeams();
  }
});

test("retries a transient session check and opens Settings after the service recovers", async ({ page }) => {
  const student = {
    id: "settings-retry-student",
    name: "Retry QA Student",
    email: "retry.qa@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
  };
  let authCalls = 0;

  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-settings-retry-session");
  });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      authCalls++;
      if (authCalls === 1) {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ message: "Temporary cold start" }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ user: student }),
        });
      }
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await expect.poll(() => authCalls).toBe(2);
  await expect(page.getByRole("heading", { name: "SYSTEM SETTINGS" })).toBeVisible();
  await expect(page.getByText("retry.qa@example.test", { exact: true })).toBeVisible();
  expect(authCalls).toBe(2);
});

test("retries a transient squad load and refreshes the Student dashboard with recovered data", async ({ page }) => {
  const student = {
    id: "startup-retry-student",
    name: "Startup Retry Student",
    email: "startup.retry@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
    teamId: "startup-retry-team",
  };
  const squad = {
    id: "startup-retry-team",
    name: "Recovered QA Squad",
    leaderId: student.id,
    memberIds: [student.id],
    members: [student],
    hackathonId: "startup-retry-event",
    status: "forming",
  };
  let teamCalls = 0;

  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-startup-retry-session");
  });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: student }) });
    } else if (pathname.endsWith("/teams") && route.request().method() === "GET") {
      teamCalls++;
      if (teamCalls === 1) {
        await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Temporary cold start" }) });
      } else {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([squad]) });
      }
    } else {
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    }
  });

  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Recovered QA Squad", { exact: true })).toBeVisible();
  await expect(page.getByText("LONE WOLF DETECTED", { exact: true })).toHaveCount(0);
  expect(teamCalls).toBe(2);
});

test("shows a retryable service error after exactly three session attempts instead of denying the account", async ({ page }) => {
  let authCalls = 0;
  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-session-outage");
  });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      authCalls++;
      await route.fulfill({ status: 503, json: { message: "Service temporarily unavailable" } });
    } else {
      await route.fulfill({ status: 200, json: [] });
    }
  });

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await expect.poll(() => authCalls).toBe(3);
  await expect(page.getByRole("alert")).toContainText("SERVICE UNAVAILABLE");
  await expect(page.getByText("ACCESS RESTRICTED", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "TRY AGAIN" })).toBeEnabled();
  expect(authCalls).toBe(3);
});

test("does not retry an unauthorized session and keeps the anonymous access state", async ({ page }) => {
  let authCalls = 0;
  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-expired-session");
  });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      authCalls++;
      await route.fulfill({ status: 401, json: { message: "Session expired" } });
    } else {
      await route.fulfill({ status: 200, json: [] });
    }
  });

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await expect.poll(() => authCalls).toBe(1);
  await expect(page.getByText("ACCESS RESTRICTED", { exact: true })).toBeVisible();
  expect(authCalls).toBe(1);
});

test("shows unavailable squad data after exactly three failed attempts instead of falsely reporting no squad", async ({ page }) => {
  const student = {
    id: "startup-teams-outage-student",
    name: "Squad Data QA Student",
    email: "squad.data.qa@example.test",
    role: "student",
    accountStatus: "active",
    emailVerified: true,
  };
  let teamCalls = 0;

  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-teams-outage-session");
  });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      await route.fulfill({ status: 200, json: { user: student } });
    } else if (pathname.endsWith("/teams") && route.request().method() === "GET") {
      teamCalls++;
      await route.fulfill({ status: 503, json: { message: "Squad service temporarily unavailable" } });
    } else {
      await route.fulfill({ status: 200, json: [] });
    }
  });

  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect.poll(() => teamCalls).toBe(3);
  await expect(page.getByRole("alert")).toContainText("SQUAD DATA UNAVAILABLE");
  await expect(page.getByText("LONE WOLF DETECTED", { exact: true })).toHaveCount(0);
  expect(teamCalls).toBe(3);
});
