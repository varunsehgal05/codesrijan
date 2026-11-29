import { expect, test } from "@playwright/test";

const student = {
  id: "qa-notifications-student",
  name: "QA Notifications Student",
  email: "notifications@example.test",
  role: "student",
  accountStatus: "active",
  emailVerified: true,
};

test.describe("Notifications direct navigation and auth hydration", () => {
  test("keeps a direct /notifications load in place while auth hydrates, then survives refresh", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("codesrijan_auth_token", "synthetic-notifications-token");
      localStorage.removeItem("codesrijan_user");
    });

    let releaseAuth!: () => void;
    let signalAuthRequest!: () => void;
    const authRequestStarted = new Promise<void>((resolve) => { signalAuthRequest = resolve; });
    const authResponse = new Promise<void>((resolve) => { releaseAuth = resolve; });
    const unexpectedWrites: string[] = [];

    await page.route("https://**/*", async (route) => {
      await route.fulfill({ status: 501, contentType: "text/plain", body: "External request blocked by local test" });
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      if (request.method() !== "GET") {
        unexpectedWrites.push(`${request.method()} ${pathname}`);
        await route.fulfill({ status: 501, contentType: "application/json", body: JSON.stringify({ message: "Unexpected write blocked by test" }) });
        return;
      }
      if (pathname.endsWith("/auth/me")) {
        signalAuthRequest();
        await authResponse;
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: student }) });
        return;
      }
      const body = pathname.endsWith("/notifications") ? []
        : pathname.endsWith("/system/status") ? { maintenanceMode: false }
        : [];
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });

    await page.goto("/notifications", { waitUntil: "domcontentloaded" });
    await authRequestStarted;
    await expect(page).toHaveURL(/\/notifications$/);
    releaseAuth();
    await expect(page.getByText("Notification Center")).toBeVisible();
    await expect(page).toHaveURL(/\/notifications$/);
    expect(unexpectedWrites).toEqual([]);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByText("Notification Center")).toBeVisible();
    await expect(page).toHaveURL(/\/notifications$/);
    expect(unexpectedWrites).toEqual([]);
  });

  test("redirects an unauthenticated visitor to login without API writes", async ({ page }) => {
    const unexpectedWrites: string[] = [];
    await page.addInitScript(() => {
      localStorage.removeItem("codesrijan_auth_token");
      localStorage.removeItem("codesrijan_user");
    });
    await page.route("https://**/*", async (route) => {
      await route.fulfill({ status: 501, contentType: "text/plain", body: "External request blocked by local test" });
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      if (request.method() !== "GET") {
        unexpectedWrites.push(`${request.method()} ${new URL(request.url()).pathname}`);
        await route.fulfill({ status: 501, contentType: "application/json", body: "{}" });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });

    await page.goto("/notifications", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/login$/);
    expect(unexpectedWrites).toEqual([]);
  });
});
