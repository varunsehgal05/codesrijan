import { expect, test } from "@playwright/test";

const admin = {
  id: "qa-mobile-admin",
  name: "QA Mobile Admin",
  email: "mobile-admin@example.test",
  role: "admin",
  accountStatus: "active",
  emailVerified: true,
};

test.describe("Admin mobile navigation", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(({ user }) => {
      localStorage.setItem("codesrijan_auth_token", "synthetic-mobile-admin-token");
      localStorage.setItem("codesrijan_user", JSON.stringify(user));
    }, { user: admin });

    await page.route("https://**/*", async route => {
      await route.fulfill({ status: 501, contentType: "text/plain", body: "External request blocked by local test" });
    });
    await page.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/auth/me")) {
        await route.fulfill({ status: 200, json: { user: admin } });
      } else if (path.endsWith("/system/status")) {
        await route.fulfill({ status: 200, json: { maintenanceMode: false } });
      } else if (request.method() !== "GET") {
        await route.fulfill({ status: 501, json: { message: "Unexpected write blocked by test" } });
      } else {
        await route.fulfill({ status: 200, json: [] });
      }
    });

    await page.goto("/admin", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "TELEMETRY" })).toBeVisible();
  });

  test("opens the drawer and closes it after selecting a route", async ({ page }) => {
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const navigation = page.locator("#admin-navigation");
    await expect(menu).toBeVisible();
    await expect(navigation).toBeHidden();

    await menu.click();
    await expect(page.getByRole("button", { name: "Close menu", exact: true })).toHaveAttribute("aria-expanded", "true");
    await expect(navigation).toBeVisible();

    await navigation.getByRole("link", { name: "Participants" }).click();
    await expect(page).toHaveURL(/\/admin\/users$/);
    await expect(navigation).toBeHidden();
    await expect(page.getByRole("button", { name: "Menu", exact: true })).toHaveAttribute("aria-expanded", "false");
  });

  test("dismisses the open drawer from its backdrop", async ({ page }) => {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await expect(page.locator("#admin-navigation")).toBeVisible();
    await page.getByRole("button", { name: "Close admin navigation" }).click({ position: { x: 350, y: 400 } });
    await expect(page.locator("#admin-navigation")).toBeHidden();
    await expect(page.getByRole("button", { name: "Menu", exact: true })).toHaveAttribute("aria-expanded", "false");
  });
});
