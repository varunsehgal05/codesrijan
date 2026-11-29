import { expect, test } from "@playwright/test";

const mentor = {
  id: "mentor-workspace-qa",
  name: "Mentor Workspace QA",
  email: "mentor-workspace@example.invalid",
  role: "mentor",
  accountStatus: "active",
  emailVerified: true,
};

async function installMentorSession(page: import("@playwright/test").Page) {
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-mentor-workspace-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: mentor });

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    const json = (data: unknown) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(data),
    });

    if (path === "/auth/me") return json({ user: mentor });
    if (path === "/mentor/dashboard") {
      return json({ teams: [], requests: [], sessions: [], assignments: [], notifications: [], metrics: {} });
    }
    return json([]);
  });
}

test("Mentor Profile hides Workspace and direct Workspace visits return to Mentor Command Center", async ({ page }) => {
  await installMentorSession(page);

  await page.goto("/profile", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Mentor Workspace QA", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /workspace/i })).toHaveCount(0);
  await expect(page.locator('a[href="/workspace"]')).toHaveCount(0);

  await page.goto("/workspace", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/mentor-command-center$/);
  await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
  await expect(page.getByText("There are no squads yet", { exact: false })).toHaveCount(0);
});

