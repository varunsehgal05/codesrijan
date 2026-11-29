import { expect, test } from "@playwright/test";

const student = {
  id: "qa-invite-student",
  name: "QA Invite Student",
  email: "invite-student@example.test",
  role: "student",
  accountStatus: "active",
  emailVerified: true,
};

test("student reviews and accepts an invitation using the recipient-scoped API", async ({ page }) => {
  const apiRequests: Array<{ method: string; path: string }> = [];
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-invite-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: student });

  await page.route("https://**/*", async route => {
    await route.fulfill({ status: 501, contentType: "text/plain", body: "External request blocked by local test" });
  });
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    apiRequests.push({ method: request.method(), path });

    if (path.endsWith("/auth/me")) {
      await route.fulfill({ status: 200, json: { user: student } });
    } else if (path.endsWith("/teams/invitations/synthetic-invite-token")) {
      await route.fulfill({ status: 200, json: {
        id: "synthetic-invite-id",
        team: { id: "synthetic-team-id", name: "Synthetic QA Squad" },
        sender: { name: "Synthetic Team Leader" },
      } });
    } else if (path.endsWith("/teams/accept-invite/synthetic-invite-id") && request.method() === "POST") {
      await route.fulfill({ status: 200, json: { message: "Invitation accepted" } });
    } else if (path.endsWith("/system/status")) {
      await route.fulfill({ status: 200, json: { maintenanceMode: false } });
    } else if (request.method() !== "GET") {
      await route.fulfill({ status: 501, json: { message: "Unexpected write blocked by test" } });
    } else {
      await route.fulfill({ status: 200, json: [] });
    }
  });

  await page.goto("/invite/synthetic-invite-token", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "You’re invited" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Synthetic QA Squad" })).toBeVisible();
  await page.getByRole("button", { name: "ACCEPT INVITATION" }).click();

  await expect(page).toHaveURL(/\/workspace$/);
  expect(apiRequests).toContainEqual({ method: "GET", path: "/api/teams/invitations/synthetic-invite-token" });
  expect(apiRequests).toContainEqual({ method: "POST", path: "/api/teams/accept-invite/synthetic-invite-id" });
  expect(apiRequests.filter(request => request.method !== "GET")).toEqual([
    { method: "POST", path: "/api/teams/accept-invite/synthetic-invite-id" },
  ]);
});
