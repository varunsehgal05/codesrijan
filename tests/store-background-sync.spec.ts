import { expect, test } from "@playwright/test";

const mentor = {
  id: "mentor-sync-qa",
  name: "QA Mentor",
  email: "mentor-sync@example.invalid",
  role: "mentor",
  teamId: "team-existing-mentor",
  accountStatus: "active",
  emailVerified: true,
};

test("mentor background sync does not reference state outside its updater", async ({ page }) => {
  const backgroundSyncErrors: string[] = [];
  const assignedSquads = [
    {
      id: "team-sync-submitted",
      name: "Submitted QA Squad",
      hackathonId: "event-sync-qa",
      hackathonName: "Background Sync QA Event",
      leaderId: "student-qa-1",
      memberIds: ["student-qa-1"],
      status: "submitted",
      submission: { status: "submitted", projectTitle: "Submitted QA Project" },
      project: { name: "Submitted QA Project" },
    },
    {
      id: "team-sync-forming",
      name: "Forming QA Squad",
      hackathonId: "event-sync-qa",
      hackathonName: "Background Sync QA Event",
      leaderId: "student-qa-2",
      memberIds: ["student-qa-2"],
      status: "forming",
    },
  ];
  page.on("console", (message) => {
    if (message.type() === "warning" && message.text().includes("Failed to complete background sync")) {
      backgroundSyncErrors.push(message.text());
    }
  });

  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-qa-mentor-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: mentor });

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/me")) {
      await route.fulfill({ json: { user: mentor } });
    } else if (path.endsWith("/teams")) {
      await route.fulfill({ json: [] });
    } else if (path.endsWith("/mentor/dashboard")) {
      await route.fulfill({ json: { teams: assignedSquads, requests: [], sessions: [], metrics: {} } });
    } else if (path.endsWith("/mentor/teams/team-sync-submitted/notes")) {
      await route.fulfill({ json: [] });
    } else {
      await route.fulfill({ json: [] });
    }
  });

  await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
  await expect.poll(async () => page.evaluate(() => {
    const raw = localStorage.getItem("codesrijan_user");
    return raw ? JSON.parse(raw).teamId : null;
  })).toBe("team-existing-mentor");
  await expect.poll(() => backgroundSyncErrors).toEqual([]);

  await page.getByRole("button", { name: "My Assigned Squads" }).click();
  await expect(page.getByRole("article")).toHaveCount(2);
  await page.getByRole("article").filter({ hasText: "Submitted QA Squad" })
    .getByRole("button", { name: "Open squad" }).click();
  await expect(page.getByText("submitted", { exact: true })).toBeVisible();
});
