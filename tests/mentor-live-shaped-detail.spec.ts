import { expect, test } from "@playwright/test";

const mentor = {
  id: "mentor-live-shaped-qa",
  name: "QA Mentor",
  email: "mentor-live-shaped@example.invalid",
  role: "mentor",
  accountStatus: "active",
  emailVerified: true,
};

const teamId = "team-live-shaped-qa";
const richTeamId = "team-mentor-receipt-qa";

test("mentor details show the available project title and legacy team links without inventing an overview", async ({ page }) => {
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-live-shaped-mentor-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: mentor });

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/me")) {
      await route.fulfill({ json: { user: mentor } });
    } else if (path.endsWith("/mentor/dashboard")) {
      await route.fulfill({
        json: {
          teams: [{
            id: teamId,
            name: "Legacy Link QA Squad",
            hackathonId: "event-live-shaped-qa",
            leaderId: "student-live-shaped-qa",
            memberIds: ["student-live-shaped-qa"],
            status: "submitted",
            repositoryUrl: "https://github.com/example/legacy-team-repository",
            demoLink: "https://demo.example.invalid/legacy-team-demo",
            project: { name: "Title Only Project" },
            submission: { status: "submitted", projectTitle: "", description: "" },
          }],
          requests: [],
          sessions: [],
          assignments: [],
          notifications: [],
          metrics: {},
        },
      });
    } else if (path.endsWith(`/mentor/teams/${teamId}/notes`)) {
      await route.fulfill({ json: [] });
    } else {
      await route.fulfill({ json: [] });
    }
  });

  await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
  await page.getByRole("button", { name: "My Assigned Squads" }).click();
  await expect(page.getByText("Legacy Link QA Squad")).toBeVisible();
  await page.getByRole("button", { name: "Open squad" }).click();

  await expect(page.getByText("Project: Title Only Project")).toBeVisible();
  await expect(page.getByRole("status").filter({
    hasText: "No project overview was supplied in the project or submission records.",
  })).toBeVisible();
  await expect(page.getByRole("link", { name: "Project repository ↗" })).toHaveAttribute(
    "href",
    "https://github.com/example/legacy-team-repository",
  );
  await expect(page.getByRole("link", { name: "Live demo ↗" })).toHaveAttribute(
    "href",
    "https://demo.example.invalid/legacy-team-demo",
  );
});

test("mentor sees linked project context and released problem for an assigned submission", async ({ page }) => {
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-mentor-receipt-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: mentor });

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/me")) {
      await route.fulfill({ json: { user: mentor } });
    } else if (path.endsWith("/mentor/dashboard")) {
      await route.fulfill({
        json: {
          teams: [{
            id: richTeamId,
            name: "Mentor receipt integration squad",
            hackathonId: "mentor-receipt-event",
            leaderId: "student-integration-qa",
            memberIds: ["student-integration-qa"],
            status: "submitted",
            problem: { title: "Released integration problem", description: "Problem details visible to staff." },
            project: {
              id: "mentor-receipt-project",
              name: "Receipt project",
              description: "Linked project overview",
              shortDescription: "Short project context",
              githubUrl: "https://github.com/example/mentor-receipt",
              liveDemoUrl: "https://example.invalid/mentor-receipt",
              progress: 73,
            },
            submission: { id: "mentor-receipt-submission", status: "submitted", projectTitle: "Receipt project", description: "" },
          }],
          requests: [],
          sessions: [],
          assignments: [],
          notifications: [],
          metrics: {},
        },
      });
    } else if (path.endsWith(`/mentor/teams/${richTeamId}/notes`)) {
      await route.fulfill({ json: [] });
    } else {
      await route.fulfill({ json: [] });
    }
  });

  await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
  await page.getByRole("button", { name: "My Assigned Squads" }).click();
  await expect(page.getByText("Mentor receipt integration squad")).toBeVisible();
  await page.getByRole("button", { name: "Open squad" }).click();

  await expect(page.getByText("Project context")).toBeVisible();
  await expect(page.getByText("Linked project overview")).toBeVisible();
  await expect(page.getByRole("link", { name: "Project repository ↗" })).toHaveAttribute(
    "href",
    "https://github.com/example/mentor-receipt",
  );
  await expect(page.getByRole("link", { name: "Live demo ↗" })).toHaveAttribute(
    "href",
    "https://example.invalid/mentor-receipt",
  );
  await expect(page.getByText("Released integration problem")).toBeVisible();
  await expect(page.getByText("73%", { exact: true })).toBeVisible();
  await expect(page.getByText("submitted", { exact: true })).toBeVisible();
});
