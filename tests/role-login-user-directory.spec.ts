import { expect, test } from "@playwright/test";

const roleFixtures = [
  {
    role: "judge",
    user: {
      id: "login-directory-judge",
      name: "QA Judge",
      email: "qa.judge@example.test",
      role: "judge",
      accountStatus: "active",
      emailVerified: true,
    },
    route: "/judge-command-center",
    heading: "JUDGE COMMAND CENTER",
  },
  {
    role: "mentor",
    user: {
      id: "login-directory-mentor",
      name: "QA Mentor",
      email: "qa.mentor@example.test",
      role: "mentor",
      accountStatus: "active",
      emailVerified: true,
    },
    route: "/mentor-command-center",
    heading: "Mentor Command Center",
  },
] as const;

for (const fixture of roleFixtures) {
  test(`${fixture.role} login does not fetch the global user directory`, async ({ page }) => {
    const userDirectoryRequests: string[] = [];
    await page.addInitScript(() => {
      localStorage.removeItem("codesrijan_auth_token");
      localStorage.removeItem("codesrijan_user");
    });
    await page.route("**/identitytoolkit.googleapis.com/**", async (route) => {
      await route.fulfill({ status: 400, json: { error: { message: "INVALID_LOGIN_CREDENTIALS" } } });
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      if (pathname.endsWith("/auth/login") && request.method() === "POST") {
        await route.fulfill({ status: 200, json: { user: fixture.user, token: `token-${fixture.role}` } });
        return;
      }
      if (pathname.endsWith("/users")) {
        userDirectoryRequests.push(request.url());
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      if (pathname.endsWith("/auth/me")) {
        await route.fulfill({ status: 200, json: { user: fixture.user } });
        return;
      }
      if (pathname.endsWith("/judge/dashboard")) {
        await route.fulfill({ status: 200, json: { submissions: [], assignments: [], evaluations: [], teams: [], hackathons: [] } });
        return;
      }
      if (pathname.endsWith("/mentor/dashboard")) {
        await route.fulfill({ status: 200, json: { teams: [], requests: [], sessions: [], metrics: {} } });
        return;
      }
      if (pathname.endsWith("/system/status")) {
        await route.fulfill({ status: 200, json: { maintenanceMode: false } });
        return;
      }
      await route.fulfill({ status: 200, json: [] });
    });

    const appInitialization = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/api/system/status"));
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await expect(page.locator('form input[type="text"]')).toBeVisible();
    await appInitialization;
    await page.locator('form input[type="text"]').fill(fixture.user.email);
    await page.locator('form input[type="password"]').fill("Isolated-QA-Only-Password!");
    await page.getByRole("button", { name: /INITIALIZE SESSION/i }).click();

    await expect(page).toHaveURL(new RegExp(`${fixture.route.replaceAll("/", "\\/")}$`));
    await expect(page.getByRole("heading", { name: fixture.heading })).toBeVisible();
    expect(userDirectoryRequests).toEqual([]);
  });
}

const loginFailureCases = [
  {
    name: "network failure without asserting a connection refusal",
    expectedMessage: "Unable to reach the authentication service. Check your connection and try again.",
    respond: (route: import("@playwright/test").Route) => route.abort("failed"),
  },
  {
    name: "server-provided error message",
    expectedMessage: "This QA account is inactive.",
    respond: (route: import("@playwright/test").Route) => route.fulfill({ status: 403, json: { message: "This QA account is inactive." } }),
  },
  {
    name: "neutral message for HTTP errors without a server message",
    expectedMessage: "Unable to sign in. Please try again.",
    respond: (route: import("@playwright/test").Route) => route.fulfill({ status: 500, json: { error: "internal" } }),
  },
] as const;

for (const failureCase of loginFailureCases) {
  test(`login shows ${failureCase.name}`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.removeItem("codesrijan_auth_token");
      localStorage.removeItem("codesrijan_user");
    });
    await page.route("**/identitytoolkit.googleapis.com/**", async (route) => {
      await route.fulfill({ status: 400, json: { error: { message: "INVALID_LOGIN_CREDENTIALS" } } });
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      if (pathname.endsWith("/auth/login") && request.method() === "POST") {
        await failureCase.respond(route);
        return;
      }
      if (pathname.endsWith("/system/status")) {
        await route.fulfill({ status: 200, json: { maintenanceMode: false } });
        return;
      }
      await route.fulfill({ status: 200, json: [] });
    });

    const appInitialization = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/api/system/status"));
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await expect(page.locator('form input[type="text"]')).toBeVisible();
    await appInitialization;
    await page.locator('form input[type="text"]').fill("qa.network@example.test");
    await page.locator('form input[type="password"]').fill("Isolated-QA-Only-Password!");
    await page.getByRole("button", { name: /INITIALIZE SESSION/i }).click();

    await expect(page.getByText(failureCase.expectedMessage, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Connection to server refused/i)).toHaveCount(0);
  });
}
