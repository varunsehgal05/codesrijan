import { expect, test } from "@playwright/test";

const roleFixtures = [
  {
    role: "judge",
    user: { id: "qa-logout-judge", name: "QA Logout Judge", email: "judge-logout@example.test", role: "judge", accountStatus: "active", emailVerified: true },
    route: "/judge-command-center",
    heading: "Judge Command Center",
  },
  {
    role: "mentor",
    user: { id: "qa-logout-mentor", name: "QA Logout Mentor", email: "mentor-logout@example.test", role: "mentor", accountStatus: "active", emailVerified: true },
    route: "/mentor-command-center",
    heading: "Mentor Command Center",
  },
] as const;

for (const fixture of roleFixtures) {
  test(`${fixture.role} can log out and cannot return to the protected portal with Back`, async ({ page }) => {
    await page.addInitScript(({ user, protectedRoute }) => {
      if (location.pathname !== protectedRoute) return;
      localStorage.setItem("codesrijan_auth_token", "synthetic-role-logout-token");
      localStorage.setItem("codesrijan_user", JSON.stringify(user));
    }, { user: fixture.user, protectedRoute: fixture.route });

    await page.route("https://**/*", async route => {
      await route.fulfill({ status: 501, contentType: "text/plain", body: "External request blocked by local test" });
    });
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      let body: unknown = [];
      if (path.endsWith("/auth/me")) body = { user: fixture.user };
      if (path.endsWith("/system/status")) body = { maintenanceMode: false };
      if (path.endsWith("/judge/dashboard")) body = { submissions: [], assignments: [], evaluations: [], teams: [], hackathons: [] };
      if (path.endsWith("/mentor/dashboard")) body = { teams: [], requests: [], sessions: [], assignments: [], notifications: [], metrics: {} };
      await route.fulfill({ status: 200, json: body });
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.goto(fixture.route, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: fixture.heading })).toBeVisible();
    await page.getByRole("button", { name: "Logout", exact: true }).click({ noWaitAfter: true });
    await page.waitForURL(/\/login$/, { waitUntil: "commit", timeout: 10000 });

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "Welcome Back" })).toBeVisible();
    await expect(page.getByPlaceholder("system_override@codesrijan.com")).toBeVisible();
    await expect.poll(() => page.evaluate(() => ({
      token: localStorage.getItem("codesrijan_auth_token"),
      user: localStorage.getItem("codesrijan_user"),
    }))).toEqual({ token: null, user: null });

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: fixture.heading })).toHaveCount(0);
  });
}
