import { expect, test } from "@playwright/test";

const judge = {
  id: "qa-judge",
  name: "QA Judge",
  email: "judge@example.test",
  role: "judge",
  accountStatus: "active",
  emailVerified: true,
};

const dashboard = {
  submissions: [
    {
      id: "submission-event-a",
      teamId: "shared-team",
      hackathonId: "event-a",
      projectId: "project-a",
      projectTitle: "Event A Project",
      description: "Submission for event A",
      status: "submitted",
    },
    {
      id: "submission-event-b",
      teamId: "shared-team",
      hackathonId: "event-b",
      projectId: "project-b",
      projectTitle: "Event B Project",
      description: "Submission for event B",
      status: "submitted",
    },
  ],
  assignments: [
    {
      id: "assignment-event-a",
      projectId: "project-a",
      hackathonId: "event-a",
      status: "assigned",
    },
    {
      id: "assignment-event-b",
      projectId: "project-b",
      hackathonId: "event-b",
      status: "assigned",
    },
  ],
  // The legacy evaluation has no submissionId. Matching by teamId alone would
  // incorrectly attach it to both events, even though its assignment is event A.
  evaluations: [
    {
      id: "evaluation-event-a",
      assignmentId: "assignment-event-a",
      teamId: "shared-team",
      // A corrupt legacy row also carries the other event's submission ID.
      // Its explicit assignment still makes it invalid for Event B.
      submissionId: "submission-event-b",
      projectId: "project-a",
      status: "submitted",
      scores: [],
      totalScore: 82,
    },
  ],
  teams: [{ id: "shared-team", name: "Shared QA Team" }],
  hackathons: [
    { id: "event-a", name: "Event A" },
    { id: "event-b", name: "Event B" },
  ],
};

test("keeps an evaluation scoped to its assigned hackathon when teams are reused", async ({ page }) => {
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-qa-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: judge });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    let body: unknown = [];
    if (pathname.endsWith("/auth/me")) body = { user: judge };
    if (pathname.endsWith("/judge/dashboard")) body = dashboard;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();

  await page.getByRole("button", { name: "Pending Evaluations" }).click();
  await expect(page.getByRole("heading", { name: "Event B Project" })).toBeVisible();
  await expect(page.getByText("Not started", { exact: true })).toBeVisible();
  await expect(page.getByText("Saved total: 82", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Submitted / locked", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Event A Project" })).toHaveCount(0);

  await page.getByRole("button", { name: "Submitted Evaluations" }).click();
  await expect(page.getByRole("heading", { name: "Event A Project" })).toBeVisible();
  await expect(page.getByText("Saved total: 82", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Event B Project" })).toHaveCount(0);
});

test("renders every Judge tab without fetching the global user directory", async ({ page }) => {
  const userDirectoryRequests: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "local-qa-token");
  });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    if (pathname.endsWith("/users")) userDirectoryRequests.push(pathname);
    let body: unknown = [];
    if (pathname.endsWith("/auth/me")) body = { user: judge };
    if (pathname.endsWith("/judge/dashboard")) body = dashboard;
    if (pathname.endsWith("/notifications")) body = [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  expect(userDirectoryRequests).toHaveLength(0);

  for (const tab of [
    "Assigned Submissions",
    "Pending Evaluations",
    "Saved Drafts",
    "Submitted Evaluations",
    "Evaluation History",
    "Notifications",
  ]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    await expect(page.getByRole("heading", { name: tab, exact: true })).toBeVisible();
  }

  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await expect(page.getByRole("heading", { name: /QA JUDGE/i })).toBeVisible();
  await expect(page.locator('a[href="/workspace"]')).toHaveCount(0);
});

test("shows a retryable dashboard error without falling back to global Judge data", async ({ page }) => {
  const fallbackRequests: string[] = [];
  let dashboardCalls = 0;

  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-qa-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: judge });

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;

    if (pathname.endsWith("/submissions") || pathname.endsWith("/evaluations")
      || pathname.endsWith("/teams") || pathname.endsWith("/hackathons")) {
      fallbackRequests.push(`${request.method()} ${pathname}`);
    }

    if (pathname.endsWith("/auth/me")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: judge }) });
    } else if (pathname.endsWith("/judge/dashboard")) {
      dashboardCalls++;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Temporary QA outage" }) });
    } else if (pathname.endsWith("/notifications")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    } else {
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    }
  });

  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
  await expect(page.getByRole("alert")).toBeVisible();
  const callsBeforeRetry = dashboardCalls;
  const fallbackCallsBeforeRetry = fallbackRequests.length;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => dashboardCalls).toBeGreaterThan(callsBeforeRetry);
  expect(fallbackRequests).toHaveLength(fallbackCallsBeforeRetry);
});

test("keeps the Judge route and offers retry after bounded session verification fails", async ({ page }) => {
  let authCalls = 0;
  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-judge-session-outage");
  });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      authCalls++;
      await route.fulfill({ status: 503, json: { message: "Service temporarily unavailable" } });
    } else {
      await route.fulfill({ status: 200, json: [] });
    }
  });

  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect.poll(() => authCalls).toBe(3);
  await expect(page.getByRole("alert")).toContainText("temporarily unavailable");
  await expect(page.getByRole("heading", { name: "Unable to verify your session" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry Connection" })).toBeEnabled();
  await expect(page).toHaveURL(/\/judge-command-center$/);
  await expect(page.getByText("Verifying your session", { exact: false })).toHaveCount(0);

  await page.getByRole("button", { name: "Retry Connection" }).click();
  await expect.poll(() => authCalls).toBe(6);
  await expect(page.getByRole("alert")).toContainText("temporarily unavailable");
  expect(authCalls).toBe(6);

  await page.getByRole("link", { name: "Sign In Again" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("ACCESS YOUR HACKER WORKSPACE")).toBeVisible();
});

test("restores Judge access immediately on retry without waiting for global collections", async ({ page }) => {
  let authCalls = 0;
  const userDirectoryRequests: string[] = [];
  const writes: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-judge-session-recovery");
  });

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== "GET") writes.push(`${request.method()} ${pathname}`);
    if (pathname.endsWith("/users")) userDirectoryRequests.push(pathname);
    if (pathname.endsWith("/auth/me")) {
      authCalls++;
      if (authCalls <= 3) {
        await route.fulfill({ status: 503, json: { message: "Service temporarily unavailable" } });
      } else {
        await route.fulfill({ status: 200, json: { user: judge } });
      }
    } else if (pathname.endsWith("/users")) {
      await route.fulfill({ status: 503, json: { message: "User directory unavailable" } });
    } else {
      await route.fulfill({ status: 200, json: [] });
    }
  });

  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect.poll(() => authCalls).toBe(3);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Retry Connection" }).click();

  await expect.poll(() => authCalls).toBe(4);
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
  expect(userDirectoryRequests).toHaveLength(0);
  expect(writes).toHaveLength(0);
});

test("ignores a late retry 401 after a newer Judge session signs in", async ({ page }) => {
  const newUser = {
    ...judge,
    id: "retry-401-new-judge",
    name: "New Judge Session",
    email: "new.judge.session@example.test",
  };
  let authCalls = 0;
  let releaseOldRetry!: () => void;
  let markOldRetryRequested!: () => void;
  const retryGate = new Promise<void>((resolve) => { releaseOldRetry = resolve; });
  const retryRequested = new Promise<void>((resolve) => { markOldRetryRequested = resolve; });

  await page.addInitScript(() => localStorage.setItem("codesrijan_auth_token", "old-judge-retry-token"));
  await page.route("**/identitytoolkit.googleapis.com/**", async (route) => {
    await route.fulfill({ status: 400, json: { error: { message: "INVALID_LOGIN_CREDENTIALS" } } });
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname.endsWith("/auth/me")) {
      authCalls++;
      const authorization = request.headers().authorization;
      if (authorization === "Bearer old-judge-retry-token" && authCalls <= 3) {
        await route.fulfill({ status: 503, json: { message: "Service temporarily unavailable" } });
      } else if (authorization === "Bearer old-judge-retry-token") {
        markOldRetryRequested();
        await retryGate;
        await route.fulfill({ status: 401, json: { message: "Old session expired" } });
      } else {
        await route.fulfill({ status: 200, json: { user: newUser } });
      }
      return;
    }
    if (pathname.endsWith("/auth/login") && request.method() === "POST") {
      await route.fulfill({ status: 200, json: { user: newUser, token: "new-judge-session-token" } });
      return;
    }
    if (pathname.endsWith("/judge/dashboard")) {
      await route.fulfill({ status: 200, json: { submissions: [], assignments: [], evaluations: [], teams: [], hackathons: [] } });
      return;
    }
    await route.fulfill({ status: 200, json: [] });
  });

  try {
    await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
    await expect.poll(() => authCalls).toBe(3);
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByRole("button", { name: "Retry Connection" }).click();
    await retryRequested;

    await page.getByRole("link", { name: "Sign In Again" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.locator('input[type="text"]').first().fill(newUser.email);
    await page.locator('input[type="password"]').fill("synthetic-password");
    await page.getByRole("button", { name: /INITIALIZE SESSION/i }).click();
    await expect(page.getByText(newUser.name, { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("codesrijan_auth_token")))
      .toBe("new-judge-session-token");

    releaseOldRetry();
    await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
    await expect(page.getByText(newUser.name, { exact: true })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("codesrijan_auth_token")))
      .toBe("new-judge-session-token");
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("codesrijan_user") || "null")?.email))
      .toBe(newUser.email);
  } finally {
    releaseOldRetry();
  }
});

for (const status of [401, 403]) {
  test(`clears the current Judge session when Retry Connection returns ${status}`, async ({ page }) => {
    let authCalls = 0;
    await page.addInitScript(() => localStorage.setItem("codesrijan_auth_token", "expired-judge-retry-token"));
    await page.route("**/api/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith("/auth/me")) {
        authCalls++;
        if (authCalls <= 3) {
          await route.fulfill({ status: 503, json: { message: "Service temporarily unavailable" } });
        } else {
          await route.fulfill({ status, json: { message: "Session expired" } });
        }
      } else {
        await route.fulfill({ status: 200, json: [] });
      }
    });

    await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
    await expect.poll(() => authCalls).toBe(3);
    await expect(page.getByRole("button", { name: "Retry Connection" })).toBeVisible();
    await page.getByRole("button", { name: "Retry Connection" }).click();
    await expect.poll(() => authCalls).toBe(4);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText("ACCESS YOUR HACKER WORKSPACE")).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("codesrijan_auth_token"))).toBeNull();
  });
}

test("preserves evaluation order when exact and legacy matches compete", async ({ page }) => {
  const competingMatches = {
    submissions: [
      {
        id: "target-submission",
        teamId: "target-team",
        hackathonId: "target-event",
        projectId: "target-project",
        projectTitle: "Competing match project",
        description: "Order fixture",
        status: "submitted",
      },
    ],
    assignments: [
      { id: "target-assignment", projectId: "target-project", hackathonId: "target-event", status: "assigned" },
    ],
    evaluations: [
      {
        id: "earlier-legacy-match",
        assignmentId: "target-assignment",
        teamId: "target-team",
        projectId: "another-project",
        status: "submitted",
        scores: [],
        totalScore: 70,
      },
      {
        id: "later-exact-match",
        assignmentId: "target-assignment",
        teamId: "another-team",
        submissionId: "target-submission",
        projectId: "target-project",
        status: "draft",
        scores: [],
        totalScore: 0,
      },
    ],
    teams: [],
    hackathons: [],
  };

  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-qa-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: judge });
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith("/auth/me")
      ? { user: judge }
      : pathname.endsWith("/judge/dashboard")
        ? competingMatches
        : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
  await page.getByRole("button", { name: "Saved Drafts" }).click();
  await expect(page.getByText("No saved drafts.")).toBeVisible();
  await page.getByRole("button", { name: "Submitted Evaluations" }).click();
  await expect(page.getByRole("heading", { name: "Competing match project" })).toBeVisible();
});

test("uses the first matching assignment when duplicate event-project assignments exist", async ({ page }) => {
  const duplicateAssignmentDashboard = {
    submissions: [
      {
        id: "duplicate-target-submission",
        teamId: "target-team",
        hackathonId: "duplicate-event",
        projectId: "duplicate-project",
        projectTitle: "Duplicate assignment project",
        description: "Assignment-order fixture",
        status: "submitted",
      },
    ],
    assignments: [
      { id: "first-assignment", projectId: "duplicate-project", hackathonId: "duplicate-event", status: "assigned" },
      { id: "second-assignment", projectId: "duplicate-project", hackathonId: "duplicate-event", status: "assigned" },
    ],
    evaluations: [
      {
        id: "second-assignment-draft",
        assignmentId: "second-assignment",
        teamId: "other-team-2",
        projectId: "other-project-2",
        status: "draft",
        scores: [],
        totalScore: 0,
      },
      {
        id: "first-assignment-submitted",
        assignmentId: "first-assignment",
        teamId: "other-team-1",
        projectId: "other-project-1",
        status: "submitted",
        scores: [],
        totalScore: 70,
      },
    ],
    teams: [],
    hackathons: [],
  };

  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-qa-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: judge });
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith("/auth/me")
      ? { user: judge }
      : pathname.endsWith("/judge/dashboard")
        ? duplicateAssignmentDashboard
        : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
  await page.getByRole("button", { name: "Saved Drafts" }).click();
  await expect(page.getByText("No saved drafts.")).toBeVisible();
  await page.getByRole("button", { name: "Submitted Evaluations" }).click();
  await expect(page.getByRole("heading", { name: "Duplicate assignment project" })).toBeVisible();
});

test("indexes large judge dashboards without blocking the portal", async ({ page }) => {
  const count = 1200;
  const largeDashboard = {
    submissions: Array.from({ length: count }, (_, index) => ({
      id: `submission-${index}`,
      teamId: `team-${index}`,
      hackathonId: `event-${index}`,
      projectId: `project-${index}`,
      projectTitle: `Project ${index}`,
      description: "Performance fixture",
      status: "submitted",
    })),
    assignments: Array.from({ length: count }, (_, index) => ({
      id: `assignment-${index}`,
      projectId: `project-${index}`,
      hackathonId: `event-${index}`,
      status: "assigned",
    })),
    evaluations: Array.from({ length: count }, (_, index) => ({
      id: `evaluation-${index}`,
      assignmentId: `assignment-${index}`,
      teamId: `team-${index}`,
      projectId: `project-${index}`,
      status: "submitted",
      scores: [],
      totalScore: 80,
    })),
    teams: [],
    hackathons: [],
  };

  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "local-qa-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: judge });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith("/auth/me")
      ? { user: judge }
      : pathname.endsWith("/judge/dashboard")
        ? largeDashboard
        : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  const renderStartedAt = Date.now();
  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
  await expect(page.getByText("Assigned submissions", { exact: true })).toBeVisible();
  await expect(page.getByText("Not started", { exact: true }).locator("..").getByText("0", { exact: true })).toBeVisible();
  const renderDuration = Date.now() - renderStartedAt;
  console.log(`1,200-record dashboard metrics rendered in ${renderDuration}ms (Not started: 0).`);
  expect(renderDuration).toBeLessThan(8000);

  const timings = await page.evaluate((fixture) => {
    const { submissions, assignments, evaluations } = fixture;
    const beforeStarted = performance.now();
    const beforeNotStarted = submissions.filter((submission) => !evaluations.find((evaluation) => {
      const assigned = assignments.find((candidate) => candidate.id === evaluation.assignmentId);
      if (assigned && assigned.hackathonId !== submission.hackathonId) return false;
      if (evaluation.submissionId && evaluation.submissionId === submission.id) return true;
      if (!assigned || assigned.hackathonId !== submission.hackathonId) return false;
      return (evaluation.teamId && evaluation.teamId === submission.teamId)
        || (evaluation.projectId && evaluation.projectId === submission.projectId)
        || (submission.projectId && assigned.projectId === submission.projectId);
    })).length;
    const beforeMs = performance.now() - beforeStarted;

    const afterStarted = performance.now();
    const assignmentById = new Map(assignments.map((assignment) => [assignment.id, assignment]));
    const evaluationsByEventAndTeam = new Map();
    for (const evaluation of evaluations) {
      const assignment = assignmentById.get(evaluation.assignmentId);
      if (assignment && evaluation.teamId) {
        const key = `${assignment.hackathonId}\u0000${evaluation.teamId}`;
        if (!evaluationsByEventAndTeam.has(key)) evaluationsByEventAndTeam.set(key, evaluation);
      }
    }
    const afterNotStarted = submissions.filter((submission) =>
      !evaluationsByEventAndTeam.has(`${submission.hackathonId}\u0000${submission.teamId}`),
    ).length;
    const afterMs = performance.now() - afterStarted;
    return { beforeMs, afterMs, beforeNotStarted, afterNotStarted };
  }, largeDashboard);
  console.log(
    `Same-browser matching baseline: old=${timings.beforeMs.toFixed(1)}ms, indexed=${timings.afterMs.toFixed(1)}ms; not-started counts old=${timings.beforeNotStarted}, indexed=${timings.afterNotStarted}.`,
  );
  expect(timings.beforeNotStarted).toBe(timings.afterNotStarted);
  expect(timings.afterNotStarted).toBe(0);
});
