import { expect, test } from "@playwright/test";

const admin = {
  id: "qa-admin-score",
  name: "QA Admin",
  email: "qa-admin-score@example.test",
  role: "admin",
  accountStatus: "active",
  emailVerified: true,
};

test("does not invent a maximum for legacy evaluation scores", async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem("codesrijan_auth_token", "local-score-regression-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, admin);

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith("/auth/me")
      ? { user: admin }
      : pathname.endsWith("/evaluations")
        ? [{ id: "legacy-84", teamId: "team-qa", judgeId: "judge-qa", totalScore: 84, scores: [], createdAt: "2026-01-01T00:00:00.000Z" }]
        : pathname.endsWith("/system/status")
          ? { maintenanceMode: false }
          : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto("/admin/evaluations", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("JUDGE MATRIX")).toBeVisible();
  await expect(page.getByText("84 pts", { exact: true })).toBeVisible();
  await expect(page.getByText("/50", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "INSPECT" })).toBeVisible();
  await page.getByRole("button", { name: "INSPECT" }).click();
  await expect(page.getByText("84 pts · maximum unavailable")).toBeVisible();
});

test("uses the actual maximum from a saved rubric snapshot", async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem("codesrijan_auth_token", "local-score-regression-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, admin);

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith("/auth/me")
      ? { user: admin }
      : pathname.endsWith("/evaluations")
        ? [{ id: "rubric-84", teamId: "team-qa", judgeId: "judge-qa", totalScore: 84, maxScore: 50, totalMaxScore: 50,
            rubricSnapshot: [{ criteriaId: "impact", name: "Impact", minScore: 0, maxScore: 10, weight: 40 }, { criteriaId: "build", name: "Build", minScore: 0, maxScore: 10, weight: 60 }],
            scores: [], createdAt: "2026-01-01T00:00:00.000Z" }]
        : pathname.endsWith("/system/status")
          ? { maintenanceMode: false }
          : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto("/admin/evaluations", { waitUntil: "domcontentloaded" });
  await expect(page.locator("tbody tr").filter({ hasText: "rubric-84" }).locator("td").nth(3)).toContainText("84/100");
  await expect(page.getByText("84 pts", { exact: true })).toHaveCount(0);
});

test("does not infer a partial maximum from an incomplete rubric snapshot", async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem("codesrijan_auth_token", "local-score-regression-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, admin);

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith("/auth/me")
      ? { user: admin }
      : pathname.endsWith("/evaluations")
        ? [{ id: "partial-rubric", teamId: "team-qa", totalScore: 84,
            rubricSnapshot: [{ criteriaId: "impact", name: "Impact", minScore: 0, maxScore: 10, weight: 40 }, { criteriaId: "build", name: "Build", minScore: 0 }],
            scores: [], createdAt: "2026-01-01T00:00:00.000Z" }]
        : pathname.endsWith("/system/status")
          ? { maintenanceMode: false }
          : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto("/admin/evaluations", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("84 pts", { exact: true })).toBeVisible();
  await expect(page.getByText("/40", { exact: true })).toHaveCount(0);
});

for (const [field, maximum] of [["maxScore", 90], ["totalMaxScore", 120]] as const) {
  test(`uses explicit ${field} when a saved rubric is incomplete`, async ({ page }) => {
    await page.addInitScript((user) => {
      localStorage.setItem("codesrijan_auth_token", "local-score-regression-token");
      localStorage.setItem("codesrijan_user", JSON.stringify(user));
    }, admin);

    await page.route("**/api/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const body = pathname.endsWith("/auth/me")
        ? { user: admin }
        : pathname.endsWith("/evaluations")
          ? [{ id: `explicit-${field}`, teamId: "team-qa", totalScore: 84, [field]: maximum,
              rubricSnapshot: [{ criteriaId: "impact", name: "Impact", minScore: 0, maxScore: 10, weight: 40 }, { criteriaId: "build", name: "Build", minScore: 0 }],
              scores: [], createdAt: "2026-01-01T00:00:00.000Z" }]
          : pathname.endsWith("/system/status")
            ? { maintenanceMode: false }
            : [];
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });

    await page.goto("/admin/evaluations", { waitUntil: "domcontentloaded" });
    const score = page.locator("tbody tr").filter({ hasText: `explicit-${field}` }).locator("td").nth(3);
    await expect(score).toContainText(`84/${maximum}`);
  });
}
