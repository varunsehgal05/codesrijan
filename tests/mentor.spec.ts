import { expect, test, type Page } from "@playwright/test";

const mentor = {
  id: "mentor-qa",
  name: "QA Mentor",
  email: "mentor.qa@example.invalid",
  role: "mentor",
  accountStatus: "active",
  emailVerified: true,
};

const assignedSquad = {
  id: "team-qa-mentor-fallback",
  name: "Fallback Fixture Squad",
  hackathonId: "event-qa-mentor-fallback",
  hackathonName: "Mentor Fallback QA Event",
  leaderId: "student-qa",
  memberIds: ["student-qa"],
  members: [{ id: "student-qa", name: "QA Student" }],
  status: "submitted",
  updatedAt: "2026-11-26T10:00:00.000Z",
  description: "Team description fallback",
  project: {
    name: "Project title from linked project",
    shortDescription: "Project summary from linked project",
    githubUrl: "https://github.com/example/mentor-fallback-fixture",
    liveDemoUrl: "https://example.invalid/mentor-fallback-fixture",
    status: "submitted",
    progress: 80,
  },
  submission: {
    status: "submitted",
    projectTitle: "",
    description: "",
    githubUrl: "",
    liveDemoUrl: "",
  },
};

type MentorFixtureOptions = {
  teams?: unknown[];
  requests?: unknown[];
  sessions?: unknown[];
  notes?: unknown[];
  notifications?: unknown[];
  metrics?: Record<string, number>;
  failDashboardOnce?: boolean;
  failNotesOnce?: boolean;
};

async function mockMentorDashboard(
  page: Page,
  squad = assignedSquad,
  options: MentorFixtureOptions = {},
) {
  let mutationRequests = 0;
  let dashboardCalls = 0;
  let notificationFailureBudget = 0;
  let notesCalls = 0;
  await page.addInitScript(({ mentorUser }) => {
    localStorage.setItem("codesrijan_auth_token", "local-qa-mentor-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(mentorUser));
  }, { mentorUser: mentor });

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    if (request.method() !== "GET") {
      mutationRequests++;
      await route.fulfill({ status: 405, json: { message: "Read-only QA fixture" } });
      return;
    }

    if (path.endsWith("/auth/me")) {
      await route.fulfill({ json: { user: mentor } });
    } else if (path.endsWith("/mentor/dashboard")) {
      dashboardCalls++;
      if (options.failDashboardOnce && dashboardCalls === 1) {
        await route.fulfill({ status: 503, json: { message: "Temporary fixture outage" } });
        return;
      }
      await route.fulfill({
        json: {
          teams: options.teams || [squad],
          requests: options.requests || [],
          sessions: options.sessions || [],
          metrics: options.metrics || { unreadNotifications: 2 },
        },
      });
    } else if (path.endsWith(`/mentor/teams/${squad.id}/notes`)) {
      notesCalls++;
      if (options.failNotesOnce && notesCalls === 1) {
        await route.fulfill({ status: 503, json: { message: "Private notes unavailable" } });
        return;
      }
      await route.fulfill({ json: options.notes || [] });
    } else if (path.endsWith("/notifications")) {
      if (notificationFailureBudget > 0) {
        notificationFailureBudget--;
        await route.fulfill({ status: 503, json: { message: "Notifications unavailable" } });
        return;
      }
      await route.fulfill({ json: options.notifications || [] });
    } else if (path.endsWith("/hackathons") || path.endsWith("/problems")) {
      await route.fulfill({ json: [] });
    } else {
      await route.fulfill({ json: [] });
    }
  });
  return Object.assign(() => mutationRequests, {
    failNextNotifications: () => { notificationFailureBudget = 10; },
    allowNotifications: () => { notificationFailureBudget = 0; },
  });
}

async function openAssignedSquad(page: Page) {
  await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
  await page.getByRole("button", { name: "My Assigned Squads" }).click();
  await expect(page.getByText("Fallback Fixture Squad")).toBeVisible();
  await page.getByRole("button", { name: "Open squad" }).click();
}

async function clickMentorTab(page: Page, tab: string) {
  await page.getByRole("navigation", { name: "mentor navigation" })
    .getByRole("button", { name: tab, exact: true })
    .click();
}

test.describe("Mentor assigned squad details", () => {
  test("shows linked project fallbacks when submission details are sparse", async ({ page }) => {
    await mockMentorDashboard(page);
    await openAssignedSquad(page);

    await expect(page.getByText("Project: Project title from linked project")).toBeVisible();
    await expect(page.getByText("Project summary from linked project")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Project repository ↗" }),
    ).toHaveAttribute("href", "https://github.com/example/mentor-fallback-fixture");
    await expect(page.getByRole("link", { name: "Live demo ↗" })).toHaveAttribute(
      "href",
      "https://example.invalid/mentor-fallback-fixture",
    );
  });

  test("prefers submission details over linked project values", async ({ page }) => {
    const squad = {
      ...assignedSquad,
      submission: {
        ...assignedSquad.submission,
        projectTitle: "Submission title wins",
        description: "Submission summary wins",
        githubUrl: "https://github.com/example/submission-repository",
        liveDemoUrl: "https://example.invalid/submission-demo",
      },
    };
    await mockMentorDashboard(page, squad);
    await openAssignedSquad(page);

    await expect(page.getByText("Latest submission: Submission title wins")).toBeVisible();
    await expect(page.getByText("Submission summary wins")).toBeVisible();
    await expect(page.getByRole("link", { name: "Project repository ↗" })).toHaveAttribute(
      "href",
      "https://github.com/example/submission-repository",
    );
    await expect(page.getByRole("link", { name: "Live demo ↗" })).toHaveAttribute(
      "href",
      "https://example.invalid/submission-demo",
    );
  });

  test("does not render clickable links for unsafe project URL schemes", async ({ page }) => {
    const squad = {
      ...assignedSquad,
      project: {
        ...assignedSquad.project,
        githubUrl: "javascript:alert(1)",
        liveDemoUrl: "data:text/html,<script>alert(1)</script>",
      },
    };
    await mockMentorDashboard(page, squad);
    await openAssignedSquad(page);

    await expect(page.getByRole("link", { name: "Project repository ↗" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Live demo ↗" })).toHaveCount(0);
  });

  for (const [label, url] of [
    ["javascript URLs", "javascript:alert(1)"],
    ["data URLs", "data:text/html,<script>alert(1)</script>"],
    ["malformed HTTPS URLs", "https://"],
    ["HTTPS URLs with embedded credentials", "https://user:password@example.invalid/path"],
  ]) {
    test(`does not render clickable Submission links for ${label}`, async ({ page }) => {
      const squad = {
        ...assignedSquad,
        project: {
          ...assignedSquad.project,
          githubUrl: "",
          liveDemoUrl: "",
        },
        submission: {
          ...assignedSquad.submission,
          githubUrl: url,
          liveDemoUrl: "",
        },
      };
      await mockMentorDashboard(page, squad);
      await openAssignedSquad(page);

      await expect(page.getByRole("link", { name: "Project repository ↗" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Live demo ↗" })).toHaveCount(0);
    });
  }
});

test.describe("Mentor portal page coverage", () => {
  test("renders overview metrics and the five most recent guidance items", async ({ page }) => {
    const squad = {
      ...assignedSquad,
      milestones: [],
      tasks: [
        { id: "task-next", title: "Prepare architecture review", status: "open", dueDate: "2026-12-05T10:00:00.000Z" },
      ],
    };
    const requests = [
      { id: "r1", teamId: squad.id, topic: "Newest request", status: "pending", updatedAt: "2026-11-26T10:00:00.000Z" },
      { id: "r2", teamId: squad.id, topic: "Accepted request", status: "accepted", updatedAt: "2026-11-25T10:00:00.000Z" },
      { id: "r3", teamId: squad.id, topic: "Resolved request", status: "resolved", updatedAt: "2026-11-24T10:00:00.000Z" },
      { id: "r4", teamId: squad.id, topic: "Recent request four", status: "pending", updatedAt: "2026-11-23T10:00:00.000Z" },
      { id: "r5", teamId: squad.id, topic: "Recent request five", status: "cancelled", updatedAt: "2026-11-22T10:00:00.000Z" },
      { id: "r6", teamId: squad.id, topic: "Older request outside preview", status: "resolved", updatedAt: "2026-11-21T10:00:00.000Z" },
    ];
    const writes = await mockMentorDashboard(page, squad, { requests, metrics: { unreadNotifications: 0 } });
    await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();

    for (const [label, value] of [
      ["Assigned squads", "1"],
      ["Open requests", "3"],
      ["Pending requests", "2"],
      ["Resolved requests", "2"],
      ["Upcoming milestones", "1"],
      ["Unread notifications", "0"],
    ]) {
      await expect(page.getByText(label, { exact: true }).locator("..").getByText(value, { exact: true })).toBeVisible();
    }
    await expect(page.getByText("Newest request", { exact: true })).toBeVisible();
    await expect(page.getByText("Recent request five", { exact: true })).toBeVisible();
    await expect(page.getByText("Older request outside preview", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "View guidance requests" }).click();
    await expect(page.getByRole("heading", { name: "Guidance Requests" })).toBeVisible();
    expect(writes()).toBe(0);
  });

  test("renders squad roster, private notes, and read-only detail actions", async ({ page }) => {
    const squad = { ...assignedSquad, problem: { title: "Privacy-preserving campus mobility" } };
    const writes = await mockMentorDashboard(page, squad, {
      notes: [{ id: "note-1", notes: "Review caching strategy before next session.", createdAt: "2026-11-24T10:00:00.000Z" }],
    });
    await openAssignedSquad(page);

    await expect(page.getByText("Selected problem", { exact: true }).locator("..").getByText("Privacy-preserving campus mobility")).toBeVisible();
    await expect(page.getByText("Submission", { exact: true }).locator("..").getByText("submitted")).toBeVisible();
    await expect(page.getByText("80%", { exact: true })).toBeVisible();
    await expect(page.getByText("QA Student (leader)", { exact: true })).toBeVisible();
    await expect(page.getByText("Private mentor notes", { exact: true })).toBeVisible();
    await expect(page.getByText("Review caching strategy before next session.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Open squad guidance threads" }).click();
    await expect(page.getByRole("heading", { name: "Guidance Requests" })).toBeVisible();
    expect(writes()).toBe(0);
  });

  test("shows read-only request states in Guidance Requests and Communications", async ({ page }) => {
    const requests = [
      {
        id: "request-pending",
        teamId: assignedSquad.id,
        topic: "Review database design",
        description: "Please review the transaction boundary.",
        priority: "high",
        mentorId: "mentor-qa",
        status: "pending",
        createdAt: "2026-11-23T10:00:00.000Z",
        updatedAt: "2026-11-25T10:00:00.000Z",
      },
      {
        id: "request-accepted",
        teamId: assignedSquad.id,
        topic: "Accepted consultation",
        description: "We need help with deployment.",
        status: "accepted",
        meetLink: "https://meet.example.invalid/qa",
        responses: [{ id: "response-1", message: "Bring the deployment logs.", createdAt: "2026-11-25T12:00:00.000Z" }],
      },
      { id: "request-resolved", teamId: assignedSquad.id, topic: "Resolved question", description: "Resolved context.", status: "resolved" },
      { id: "request-cancelled", teamId: assignedSquad.id, topic: "Cancelled question", description: "Cancelled context.", status: "cancelled" },
    ];
    const writes = await mockMentorDashboard(page, assignedSquad, { requests });
    await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
    await clickMentorTab(page, "Guidance Requests");
    await expect(page.getByRole("heading", { name: "Guidance Requests" })).toBeVisible();

    await expect(page.getByText("Review database design", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Claim request" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark resolved" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reopen request" })).toBeVisible();
    await expect(page.getByText("Bring the deployment logs.", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open consultation link ↗" })).toHaveAttribute("href", "https://meet.example.invalid/qa");

    await clickMentorTab(page, "Communications");
    await expect(page.getByRole("heading", { name: "Communications" })).toBeVisible();
    await expect(page.getByText("Respond through assigned squad guidance threads below.")).toBeVisible();
    await expect(page.getByLabel("Response to squad")).toBeVisible();
    await expect(page.getByRole("button", { name: "Claim request" })).toBeVisible();
    expect(writes()).toBe(0);
  });

  test("renders milestones from tasks and filters unsafe meeting URLs", async ({ page }) => {
    const squad = {
      ...assignedSquad,
      milestones: [],
      tasks: [
        { id: "task-milestone", title: "Architecture checkpoint", status: "in progress", dueDate: "2026-12-02T10:00:00.000Z" },
      ],
    };
    const sessions = [
      { id: "session-safe", teamId: squad.id, title: "Mentor office hours", status: "scheduled", date: "2026-12-01T00:00:00.000Z", startTime: "10:00", meetingUrl: "https://meet.example.invalid/room" },
      { id: "session-unsafe", teamId: squad.id, title: "Unsafe session link", status: "scheduled", meetingUrl: "https://user:pass@meet.example.invalid/room" },
      { id: "session-malformed", teamId: squad.id, title: "Malformed session link", status: "scheduled", meetingUrl: "https://" },
    ];
    const writes = await mockMentorDashboard(page, squad, { sessions });
    await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
    await clickMentorTab(page, "Milestones");
    await expect(page.getByRole("heading", { name: "Milestones" })).toBeVisible();

    await expect(page.getByRole("heading", { name: "Architecture checkpoint" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Mentor office hours" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Join scheduled session ↗" })).toHaveAttribute("href", "https://meet.example.invalid/room");
    const unsafeSessionCard = page.locator("article").filter({ has: page.getByRole("heading", { name: "Unsafe session link" }) });
    const malformedSessionCard = page.locator("article").filter({ has: page.getByRole("heading", { name: "Malformed session link" }) });
    await expect(unsafeSessionCard.getByRole("link", { name: "Join scheduled session ↗" })).toHaveCount(0);
    await expect(malformedSessionCard.getByRole("link", { name: "Join scheduled session ↗" })).toHaveCount(0);
    expect(writes()).toBe(0);
  });

  test("shows read and unread notification items without marking them read", async ({ page }) => {
    const writes = await mockMentorDashboard(page, assignedSquad, {
      notifications: [
        { id: "notice-unread", title: "New squad question", message: "A squad requested help.", isRead: false, createdAt: "2026-11-26T10:00:00.000Z" },
        { id: "notice-read", title: "Session confirmed", message: "Your session is confirmed.", isRead: true, createdAt: "2026-11-25T10:00:00.000Z" },
      ],
    });
    await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
    await clickMentorTab(page, "Notifications");

    await expect(page.getByText("New squad question", { exact: true })).toBeVisible();
    await expect(page.getByText(/^Unread ·/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark read" })).toBeVisible();
    await expect(page.getByText("Session confirmed", { exact: true })).toBeVisible();
    await expect(page.getByText(/^Read ·/)).toBeVisible();
    expect(writes()).toBe(0);
  });

  test("covers empty states for squads, guidance, milestones, and notifications", async ({ page }) => {
    const writes = await mockMentorDashboard(page, assignedSquad, { teams: [] });
    await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });

    await page.getByRole("button", { name: "My Assigned Squads" }).click();
    await expect(page.getByText(/No squads assigned/)).toBeVisible();
    await clickMentorTab(page, "Guidance Requests");
    await expect(page.getByText("No guidance requests from your assigned squads.", { exact: true })).toBeVisible();
    await clickMentorTab(page, "Milestones");
    await expect(page.getByText(/No milestones or mentor sessions scheduled/)).toBeVisible();
    await clickMentorTab(page, "Notifications");
    await expect(page.getByText("No notifications yet.", { exact: true })).toBeVisible();
    expect(writes()).toBe(0);
  });

  test("retries dashboard and notification load failures", async ({ page }) => {
    const writes = await mockMentorDashboard(page, assignedSquad, {
      failDashboardOnce: true,
    });
    await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("alert")).toContainText("Temporary fixture outage");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

    writes.failNextNotifications();
    await clickMentorTab(page, "Notifications");
    await expect(page.getByRole("alert")).toContainText("Notifications unavailable");
    writes.allowNotifications();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("No notifications yet.", { exact: true })).toBeVisible();
    expect(writes()).toBe(0);
  });

  test("retries private notes and leaves save controls untouched", async ({ page }) => {
    const writes = await mockMentorDashboard(page, assignedSquad, {
      failNotesOnce: true,
      notes: [{ id: "note-retry", notes: "Notes load succeeded after retry." }],
    });
    await openAssignedSquad(page);
    await expect(page.getByRole("alert")).toContainText("Private notes unavailable");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("Notes load succeeded after retry.", { exact: true })).toBeVisible();
    await expect(page.getByLabel("New private note")).toBeVisible();
    expect(writes()).toBe(0);
  });

  test("opens the shared Mentor Profile and Settings pages", async ({ page }) => {
    const writes = await mockMentorDashboard(page);
    await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
    await page.getByRole("link", { name: "Profile", exact: true }).click();
    await expect(page.getByRole("heading", { name: "QA Mentor" })).toBeVisible();

    await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("heading", { name: "SYSTEM SETTINGS" })).toBeVisible();
    expect(writes()).toBe(0);
  });
});
