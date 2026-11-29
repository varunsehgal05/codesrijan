import { expect, test } from "@playwright/test";

const admin = {
  id: "qa-admin-lifecycle",
  name: "QA Admin",
  email: "qa-admin@example.test",
  role: "admin",
  accountStatus: "active",
  emailVerified: true,
};

const endedEvent = {
  id: "qa-ended-event",
  name: "QA Ended Event",
  status: "registration_open",
  registrationStart: new Date(Date.now() - 10 * 86_400_000).toISOString(),
  registrationEnd: new Date(Date.now() - 5 * 86_400_000).toISOString(),
  startDate: new Date(Date.now() - 4 * 86_400_000).toISOString(),
  endDate: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  registrationWindowState: "closed",
  lifecycleState: "completed",
};

async function installAdminApi(page: import("@playwright/test").Page) {
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-admin-lifecycle-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: admin });

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    let body: unknown = [];
    if (path === "/auth/me") body = { user: admin };
    if (path === "/system/status") body = { maintenanceMode: false };
    if (path === "/admin/hackathons") body = [endedEvent];
    if (path === "/admin/hackathon-operations") {
      body = { operations: [{ ...endedEvent, phase: "concluded", metrics: {} }] };
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
}

test("Admin event catalog derives ended registration and lifecycle states from dates", async ({ page }) => {
  await installAdminApi(page);
  await page.goto("/admin/hackathons", { waitUntil: "domcontentloaded" });

  const row = page.locator("tr").filter({ hasText: endedEvent.name });
  await expect(row).toBeVisible();
  await expect(row.getByText("CLOSED", { exact: true })).toBeVisible();
  await expect(row.getByText("completed", { exact: true })).toBeVisible();

  await page.locator("select").filter({ has: page.locator('option[value="registration_closed"]') }).selectOption("registration_closed");
  await expect(page.locator("tr").filter({ hasText: endedEvent.name })).toBeVisible();
});

test("Operations hides the Start Live action for concluded events", async ({ page }) => {
  await installAdminApi(page);
  await page.goto("/admin/operations", { waitUntil: "domcontentloaded" });

  await expect(page.getByText(endedEvent.name)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Hackathon Live" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Mark Hackathon Concluded" })).toHaveCount(0);
});
