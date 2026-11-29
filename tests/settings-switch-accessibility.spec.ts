import { expect, test } from "@playwright/test";

const student = {
  id: "qa-settings-switch-student",
  name: "QA Settings Student",
  email: "settings-switch@example.test",
  role: "student",
  accountStatus: "active",
  emailVerified: true,
};

test("notification preferences expose switch semantics and support keyboard toggling", async ({ page }) => {
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-settings-switch-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
    localStorage.removeItem("codesrijan_pref_notifications");
  }, { user: student });

  await page.route("https://**/*", async route => {
    await route.fulfill({ status: 501, contentType: "text/plain", body: "External request blocked by local test" });
  });
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/auth/me")) {
      await route.fulfill({ status: 200, json: { user: student } });
    } else if (path.endsWith("/system/status")) {
      await route.fulfill({ status: 200, json: { maintenanceMode: false } });
    } else if (request.method() !== "GET") {
      await route.fulfill({ status: 501, json: { message: "Unexpected write blocked by test" } });
    } else {
      await route.fulfill({ status: 200, json: [] });
    }
  });

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "SYSTEM SETTINGS" })).toBeVisible();

  const broadcasts = page.getByRole("switch", { name: /Tournament Broadcasts/ });
  await expect(broadcasts).toHaveAttribute("aria-checked", "true");
  await broadcasts.focus();
  await broadcasts.press("Space");
  await expect(broadcasts).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("codesrijan_pref_notifications") || "{}").broadcasts)).toBe(false);

  await broadcasts.press("Space");
  await expect(broadcasts).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("codesrijan_pref_notifications") || "{}").broadcasts)).toBe(true);
});
