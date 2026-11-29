import { expect, test, type Page } from "@playwright/test";

const judge = {
  id: "synthetic-judge",
  name: "Synthetic QA Judge",
  email: "judge@example.test",
  role: "judge",
  accountStatus: "active",
  emailVerified: true,
};

const submission = {
  id: "submission-review-flow",
  teamId: "team-review-flow",
  hackathonId: "event-review-flow",
  projectId: "project-review-flow",
  projectTitle: "Review Flow Fixture",
  description: "Synthetic submission used only in an intercepted browser test.",
  status: "submitted",
};

const criteria = [
  { id: "innovation", name: "Innovation", minScore: 0, maxScore: 10, weight: 50 },
  { id: "execution", name: "Execution", minScore: 0, maxScore: 10, weight: 30 },
  { id: "impact", name: "Impact", minScore: 0, maxScore: 10, weight: 20 },
];

const detail = {
  submission,
  assignment: {
    id: "assignment-review-flow",
    projectId: submission.projectId,
    hackathonId: submission.hackathonId,
    status: "assigned",
  },
  rubric: { criteria, roundingDecimals: 0, mandatoryFeedback: true },
};

async function installSyntheticJudge(
  page: Page,
  initialEvaluation?: Record<string, unknown>,
  rubricCriteria = criteria,
) {
  await page.addInitScript(({ user }) => {
    localStorage.setItem("codesrijan_auth_token", "synthetic-judge-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, { user: judge });

  let evaluation: Record<string, unknown> | undefined = initialEvaluation;
  const fixtureDetail = { ...detail, rubric: { ...detail.rubric, criteria: rubricCriteria } };
  const saves: { method: string; pathname: string; body: Record<string, unknown> }[] = [];
  const detailReads: { method: string; pathname: string }[] = [];

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const json = (body: unknown) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

    if (pathname.endsWith("/auth/me")) return json({ user: judge });
    if (pathname.endsWith("/judge/dashboard")) {
      return json({
        submissions: [submission],
        assignments: [detail.assignment],
        evaluations: evaluation ? [evaluation] : [],
        teams: [{ id: submission.teamId, name: "Synthetic Team" }],
        hackathons: [{ id: submission.hackathonId, name: "Synthetic Event" }],
      });
    }
    if (pathname.endsWith("/notifications")) return json([]);
    if (pathname.endsWith(`/judge/submissions/${submission.id}/evaluation`)
      && request.method() === "PUT") {
      const body = request.postDataJSON() as Record<string, unknown>;
      saves.push({ method: request.method(), pathname, body });
      evaluation = {
        id: "evaluation-review-flow",
        assignmentId: detail.assignment.id,
        teamId: submission.teamId,
        submissionId: submission.id,
        projectId: submission.projectId,
        totalScore: 81,
        ...body,
      };
      return json({ evaluation });
    }
    if (pathname.endsWith(`/judge/submissions/${submission.id}`)) {
      detailReads.push({ method: request.method(), pathname });
      return json({ ...fixtureDetail, evaluation });
    }
    return json([]);
  });

  return { saves, detailReads };
}

async function openReview(page: Page) {
  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
  await page.getByRole("button", { name: "Assigned Submissions", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review Flow Fixture" })).toBeVisible();
  await page.getByRole("button", { name: "Open submission" }).click();
  await expect(page.getByRole("heading", { name: "Event evaluation rubric" })).toBeVisible();
  for (const criterion of criteria) {
    await expect(page.getByText(criterion.name, { exact: true })).toBeVisible();
  }
}

async function openSavedDraft(page: Page) {
  await page.goto("/judge-command-center", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Judge Command Center" })).toBeVisible();
  await page.getByRole("button", { name: "Saved Drafts", exact: true }).click();
  await page.getByRole("button", { name: "Resume draft" }).click();
  await expect(page.getByRole("heading", { name: "Event evaluation rubric" })).toBeVisible();
}

test("restores all saved rubric scores when resuming a draft", async ({ page }) => {
  const evaluation = {
    id: "evaluation-saved-draft",
    assignmentId: detail.assignment.id,
    teamId: submission.teamId,
    submissionId: submission.id,
    projectId: submission.projectId,
    status: "draft",
    scores: [
      { criteriaId: "innovation", score: 8 },
      { criteriaId: "execution", score: 9 },
      { criteriaId: "impact", score: 7 },
    ],
    totalScore: 81,
    comments: "Previously saved feedback.",
    rubricSnapshot: criteria.map(({ id, name }) => ({ criteriaId: id, name })),
  };
  const { saves } = await installSyntheticJudge(page, evaluation);
  await openSavedDraft(page);

  await expect(page.locator("#score-innovation")).toHaveValue("8");
  await expect(page.locator("#score-execution")).toHaveValue("9");
  await expect(page.locator("#score-impact")).toHaveValue("7");
  await expect(page.getByText("Weighted total: 81 / 100", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(saves).toHaveLength(0);
});

test("remaps legacy score IDs only when the saved rubric name is uniquely matched", async ({ page }) => {
  const evaluation = {
    id: "evaluation-legacy-rubric",
    assignmentId: detail.assignment.id,
    teamId: submission.teamId,
    submissionId: submission.id,
    projectId: submission.projectId,
    status: "draft",
    scores: [
      { criteriaId: "old-innovation", score: 8 },
      { criteriaId: "old-execution", score: 9 },
      { criteriaId: "old-impact", score: 7 },
    ],
    totalScore: 81,
    rubricSnapshot: [
      { criteriaId: "old-innovation", name: " Innovation " },
      { criteriaId: "old-execution", name: "EXECUTION" },
      { criteriaId: "old-impact", name: "Impact" },
    ],
  };
  const { saves } = await installSyntheticJudge(page, evaluation);
  await openSavedDraft(page);

  await expect(page.locator("#score-innovation")).toHaveValue("8");
  await expect(page.locator("#score-execution")).toHaveValue("9");
  await expect(page.locator("#score-impact")).toHaveValue("7");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(saves).toHaveLength(0);
});

test("warns and prevents an incomplete saved draft from silently displaying zero", async ({ page }) => {
  const evaluation = {
    id: "evaluation-legacy-draft",
    assignmentId: detail.assignment.id,
    teamId: submission.teamId,
    submissionId: submission.id,
    projectId: submission.projectId,
    status: "draft",
    scores: [],
    totalScore: 95,
    comments: "Previously saved feedback.",
  };
  const { saves } = await installSyntheticJudge(page, evaluation);
  await openSavedDraft(page);

  await expect(page.getByRole("alert")).toContainText("missing one or more restorable rubric scores");
  await expect(page.getByText("Weighted total: Saved score details unavailable / 100", { exact: true })).toBeVisible();
  for (const criterion of criteria) {
    await expect(page.locator(`#score-${criterion.id}`)).toHaveValue("");
  }
  await expect(page.getByRole("button", { name: "Save draft" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Submit final evaluation" })).toBeDisabled();
  await page.getByLabel(/I have reviewed this submission/).check();
  await expect(page.getByRole("button", { name: "Submit final evaluation" })).toBeDisabled();
  expect(saves).toHaveLength(0);

  for (const criterion of criteria) {
    await page.locator(`#score-${criterion.id}`).fill("5");
  }
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Draft saved. You can resume it from Saved Drafts.", { exact: true })).toBeVisible();
  expect(saves).toHaveLength(1);
  expect(saves[0].body).toMatchObject({
    status: "draft",
    scores: criteria.map((criterion) => ({ criteriaId: criterion.id, score: 5 })),
  });
});

test("does not guess between duplicate rubric names and requires re-entry before either write", async ({ page }) => {
  const changedCriteria = [
    { id: "architecture-current-a", name: "Architecture", minScore: 0, maxScore: 50, weight: 50 },
    { id: "architecture-current-b", name: " architecture  ", minScore: 0, maxScore: 50, weight: 50 },
  ];
  const evaluation = {
    id: "evaluation-ambiguous-legacy-draft",
    assignmentId: detail.assignment.id,
    teamId: submission.teamId,
    submissionId: submission.id,
    projectId: submission.projectId,
    status: "draft",
    scores: [
      { criteriaId: "architecture-old-a", score: 42 },
      { criteriaId: "architecture-old-b", score: 37 },
    ],
    totalScore: 79,
    comments: "Previously saved feedback.",
    rubricSnapshot: [
      { criteriaId: "architecture-old-a", name: "ARCHITECTURE" },
      { criteriaId: "architecture-old-b", name: "Architecture " },
    ],
  };
  const { saves } = await installSyntheticJudge(page, evaluation, changedCriteria);
  await openSavedDraft(page);

  await expect(page.getByRole("alert")).toContainText("missing one or more restorable rubric scores");
  await expect(page.locator("#score-architecture-current-a")).toHaveValue("");
  await expect(page.locator("#score-architecture-current-b")).toHaveValue("");
  await expect(page.getByRole("button", { name: "Save draft" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Submit final evaluation" })).toBeDisabled();
  await page.getByLabel(/I have reviewed this submission/).check();
  await expect(page.getByRole("button", { name: "Submit final evaluation" })).toBeDisabled();
  expect(saves).toHaveLength(0);

  await page.locator("#score-architecture-current-a").fill("44");
  await page.locator("#score-architecture-current-b").fill("39");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Draft saved. You can resume it from Saved Drafts.", { exact: true })).toBeVisible();
  expect(saves).toHaveLength(1);
  expect(saves[0].body).toMatchObject({
    status: "draft",
    scores: [
      { criteriaId: "architecture-current-a", score: 44 },
      { criteriaId: "architecture-current-b", score: 39 },
    ],
  });
});

test("prioritizes an exact-ID score when a colliding legacy fallback criterion appears first", async ({ page }) => {
  const changedCriteria = [
    { id: "execution-current", name: "Execution", minScore: 0, maxScore: 50, weight: 50 },
    { id: "shared", name: "Innovation", minScore: 0, maxScore: 50, weight: 50 },
  ];
  const evaluation = {
    id: "evaluation-score-id-collision",
    assignmentId: detail.assignment.id,
    teamId: submission.teamId,
    submissionId: submission.id,
    projectId: submission.projectId,
    status: "draft",
    scores: [{ criteriaId: "shared", score: 42 }],
    totalScore: 42,
    comments: "Previously saved feedback.",
    rubricSnapshot: [{ criteriaId: "shared", name: "Execution" }],
  };
  const { saves } = await installSyntheticJudge(page, evaluation, changedCriteria);
  await openSavedDraft(page);

  await expect(page.locator("#score-execution-current")).toHaveValue("");
  await expect(page.locator("#score-shared")).toHaveValue("42");
  await expect(page.getByRole("alert")).toContainText("missing one or more restorable rubric scores");
  await expect(page.getByRole("button", { name: "Save draft" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Submit final evaluation" })).toBeDisabled();
  expect(saves).toHaveLength(0);
});

test("saves a draft with the rubric scores and keeps it editable", async ({ page }) => {
  const { saves, detailReads } = await installSyntheticJudge(page);
  await openReview(page);

  await page.locator("#score-innovation").fill("8");
  await page.locator("#score-execution").fill("9");
  await page.locator("#score-impact").fill("7");
  await page.getByLabel("Private evaluation feedback (required for final)").fill("Promising prototype.");
  await page.getByLabel("Strengths").fill("Clear problem framing.");
  await page.getByLabel("Suggested improvements").fill("Validate with more users.");
  await page.getByRole("button", { name: "Save draft" }).click();

  await expect(page.getByText("Draft saved. You can resume it from Saved Drafts.", { exact: true })).toBeVisible();
  expect(saves).toHaveLength(1);
  expect(detailReads.length).toBeGreaterThan(0);
  expect(detailReads.every((read) => read.method === "GET"
    && read.pathname === `/api/judge/submissions/${submission.id}`)).toBe(true);
  expect(saves[0].method).toBe("PUT");
  expect(saves[0].pathname).toBe(`/api/judge/submissions/${submission.id}/evaluation`);
  expect(saves[0].body).toMatchObject({
    status: "draft",
    comments: "Promising prototype.",
    strengths: "Clear problem framing.",
    improvements: "Validate with more users.",
    scores: [
      { criteriaId: "innovation", score: 8 },
      { criteriaId: "execution", score: 9 },
      { criteriaId: "impact", score: 7 },
    ],
  });
  await expect(page.getByText("Draft", { exact: true })).toBeVisible();
  await expect(page.locator("#score-innovation")).toBeEnabled();
});

test("final submission shows the locked evaluation state", async ({ page }) => {
  const { saves, detailReads } = await installSyntheticJudge(page);
  await openReview(page);

  await page.locator("#score-innovation").fill("8");
  await page.locator("#score-execution").fill("9");
  await page.locator("#score-impact").fill("7");
  await page.getByLabel("Private evaluation feedback (required for final)").fill("Strong execution and measurable impact.");
  await page.getByLabel("Strengths").fill("Clear and focused build.");
  await page.getByLabel("Suggested improvements").fill("Add load testing evidence.");
  await page.getByLabel(/I have reviewed this submission/).check();
  await page.getByRole("button", { name: "Submit final evaluation" }).click();

  await expect(page.getByText("Final evaluation submitted and locked.", { exact: true })).toBeVisible();
  await expect(page.getByText("Submitted / locked", { exact: true })).toBeVisible();
  await expect(page.getByText("This final evaluation is locked.", { exact: false })).toBeVisible();
  await expect(page.locator("#score-innovation")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save draft" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Submit final evaluation" })).toHaveCount(0);

  expect(saves).toHaveLength(1);
  expect(detailReads.length).toBeGreaterThan(0);
  expect(detailReads.every((read) => read.method === "GET"
    && read.pathname === `/api/judge/submissions/${submission.id}`)).toBe(true);
  expect(saves[0].method).toBe("PUT");
  expect(saves[0].pathname).toBe(`/api/judge/submissions/${submission.id}/evaluation`);
  expect(saves[0].body).toMatchObject({
    status: "submitted",
    comments: "Strong execution and measurable impact.",
    scores: [
      { criteriaId: "innovation", score: 8 },
      { criteriaId: "execution", score: 9 },
      { criteriaId: "impact", score: 7 },
    ],
  });
});

test("keeping the rubric open from the unsaved-changes modal preserves edits", async ({ page }) => {
  const { saves } = await installSyntheticJudge(page);
  await openReview(page);
  await page.locator("#score-innovation").fill("8");

  await page.getByRole("button", { name: /Assigned submissions/ }).click();
  const dialog = page.getByRole("dialog", { name: "Leave without saving?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Your score and feedback changes will be discarded.")).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Event evaluation rubric" })).toBeVisible();
  await expect(page.locator("#score-innovation")).toHaveValue("8");
  expect(saves).toHaveLength(0);
});

test("Escape closes the unsaved-changes modal and restores focus", async ({ page }) => {
  const { saves } = await installSyntheticJudge(page);
  await openReview(page);
  const backButton = page.getByRole("button", { name: /Assigned submissions/ });
  await page.locator("#score-innovation").fill("8");
  await backButton.click();

  const dialog = page.getByRole("dialog", { name: "Leave without saving?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await page.keyboard.press("Escape");

  await expect(dialog).toHaveCount(0);
  await expect(backButton).toBeFocused();
  await expect(page.locator("#score-innovation")).toHaveValue("8");
  expect(saves).toHaveLength(0);
});

test("discarding unsaved changes returns to assigned submissions", async ({ page }) => {
  const { saves } = await installSyntheticJudge(page);
  await openReview(page);
  await page.locator("#score-innovation").fill("8");

  await page.getByRole("button", { name: /Assigned submissions/ }).click();
  const dialog = page.getByRole("dialog", { name: "Leave without saving?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Discard changes and return" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Event evaluation rubric" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Review Flow Fixture" })).toBeVisible();
  expect(saves).toHaveLength(0);
});
