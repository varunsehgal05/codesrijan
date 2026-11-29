import { expect, test, type Page } from "@playwright/test";

const mentor = {
  id: "mentor-actions-qa",
  name: "QA Mentor Actions",
  email: "mentor.actions@example.invalid",
  role: "mentor",
  accountStatus: "active",
  emailVerified: true,
};

const team = {
  id: "team-mentor-actions-qa",
  name: "Mentor Actions QA Squad",
  hackathonId: "event-mentor-actions-qa",
  hackathonName: "Mentor Actions QA Event",
  leaderId: "student-qa",
  memberIds: ["student-qa"],
  members: [{ id: "student-qa", name: "QA Student" }],
  status: "submitted",
  submission: { status: "submitted", projectTitle: "QA project" },
};

type Guidance = {
  id: string;
  teamId: string;
  topic: string;
  description: string;
  status: "pending" | "accepted" | "resolved";
  mentorId?: string;
  responses: Array<{ id: string; message: string }>;
};

async function installSession(page: Page) {
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-mentor-action-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: mentor });
}

async function openAssignedSquad(page: Page) {
  await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
  await page.getByRole("button", { name: "My Assigned Squads" }).click();
  await expect(page.getByText(team.name, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open squad" }).click();
  await expect(page.getByRole("heading", { name: team.name })).toBeVisible();
}

test("saves a private squad note and reloads it from the notes endpoint", async ({ page }) => {
  await installSession(page);
  let savedNotes: Array<{ id: string; notes: string }> = [];
  const writes: Array<{ method: string; path: string; body: unknown }> = [];

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname.replace(/^.*\/api/, "");
    const json = (body: unknown, status = 200) => route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

    if (pathname === "/auth/me") return json({ user: mentor });
    if (pathname === "/mentor/dashboard") {
      return json({ teams: [team], requests: [], sessions: [], metrics: { unreadNotifications: 0 } });
    }
    if (pathname === `/mentor/teams/${team.id}/notes`) {
      if (request.method() === "GET") return json(savedNotes);
      const body = request.postDataJSON();
      writes.push({ method: request.method(), path: pathname, body });
      savedNotes = [{ id: "note-created-qa", ...body }];
      return json(savedNotes[0], 201);
    }
    return json([]);
  });

  await openAssignedSquad(page);
  await expect(page.getByText("No private notes yet.")).toBeVisible();
  await page.getByLabel("New private note").fill("Review caching before the next session.");
  await page.getByRole("button", { name: "Save private note" }).click();

  await expect(page.getByText("Review caching before the next session.", { exact: true })).toBeVisible();
  expect(writes).toEqual([{
    method: "POST",
    path: `/mentor/teams/${team.id}/notes`,
    body: { notes: "Review caching before the next session." },
  }]);
});

test("claims, responds to, and resolves a guidance request with refreshed states", async ({ page }) => {
  await installSession(page);
  let request: Guidance = {
    id: "guidance-actions-qa",
    teamId: team.id,
    topic: "Review our deployment plan",
    description: "Please advise on safe rollout steps.",
    status: "pending",
    responses: [],
  };
  const writes: Array<{ method: string; path: string; body: unknown }> = [];

  await page.route("**/api/**", async (route) => {
    const incoming = route.request();
    const pathname = new URL(incoming.url()).pathname.replace(/^.*\/api/, "");
    const json = (body: unknown) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

    if (pathname === "/auth/me") return json({ user: mentor });
    if (pathname === "/mentor/dashboard") {
      return json({ teams: [team], requests: [request], sessions: [], metrics: { unreadNotifications: 0 } });
    }
    const action = pathname.match(/^\/mentor\/requests\/([^/]+)\/(accept|respond|resolve|reopen)$/);
    if (action && incoming.method() === "POST") {
      const body = incoming.postDataJSON();
      writes.push({ method: incoming.method(), path: pathname, body });
      if (action[2] === "accept") request = { ...request, status: "accepted", mentorId: mentor.id };
      if (action[2] === "respond") request = {
        ...request,
        responses: [...request.responses, { id: "response-qa", message: body.message }],
      };
      if (action[2] === "resolve") request = { ...request, status: "resolved" };
      return json({ ok: true });
    }
    return json([]);
  });

  await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
  await page.getByRole("navigation", { name: "mentor navigation" })
    .getByRole("button", { name: "Guidance Requests", exact: true }).click();
  await expect(page.getByRole("heading", { name: request.topic })).toBeVisible();
  await page.getByRole("button", { name: "Claim request" }).click();

  await expect(page.getByText("accepted", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark resolved" })).toBeVisible();
  await page.getByLabel("Response to squad").fill("Use a staged rollout and verify health checks.");
  await page.getByRole("button", { name: "Send response" }).click();
  await expect(page.getByText("Use a staged rollout and verify health checks.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Mark resolved" }).click();
  await expect(page.getByText("resolved", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reopen request" })).toBeVisible();

  expect(writes).toEqual([
    { method: "POST", path: `/mentor/requests/${request.id}/accept`, body: {} },
    { method: "POST", path: `/mentor/requests/${request.id}/respond`, body: { message: "Use a staged rollout and verify health checks." } },
    { method: "POST", path: `/mentor/requests/${request.id}/resolve`, body: {} },
  ]);
});

test("marks a notification read and refreshes the displayed state", async ({ page }) => {
  await installSession(page);
  let isRead = false;
  const writes: Array<{ method: string; path: string }> = [];

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname.replace(/^.*\/api/, "");
    const json = (body: unknown) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

    if (pathname === "/auth/me") return json({ user: mentor });
    if (pathname === "/mentor/dashboard") {
      return json({ teams: [team], requests: [], sessions: [], metrics: { unreadNotifications: isRead ? 0 : 1 } });
    }
    if (pathname === "/notifications" && request.method() === "GET") {
      return json([{ id: "notice-actions-qa", title: "New squad question", message: "A squad needs help.", isRead, createdAt: "2026-11-27T10:00:00.000Z" }]);
    }
    if (pathname === "/notifications/notice-actions-qa/read" && request.method() === "PATCH") {
      writes.push({ method: request.method(), path: pathname });
      isRead = true;
      return json({ ok: true });
    }
    return json([]);
  });

  await page.goto("/mentor-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Mentor Command Center" })).toBeVisible();
  await page.getByRole("navigation", { name: "mentor navigation" })
    .getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(page.getByText("New squad question", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Unread ·/)).toBeVisible();
  await page.getByRole("button", { name: "Mark read" }).click();

  await expect(page.getByText(/^Read ·/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark read" })).toHaveCount(0);
  expect(writes).toEqual([{ method: "PATCH", path: "/notifications/notice-actions-qa/read" }]);
});
