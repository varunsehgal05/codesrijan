import { expect, test } from "@playwright/test";

const users = [
  {
    id: "qa-judge",
    name: "QA Judge",
    email: "judge@example.test",
    role: "judge",
    accountStatus: "active",
    emailVerified: true,
    expectedPath: "/judge-command-center",
    expectedHeading: "JUDGE COMMAND CENTER",
  },
  {
    id: "qa-admin",
    name: "QA Admin",
    email: "admin@example.test",
    role: "admin",
    accountStatus: "active",
    emailVerified: true,
    expectedPath: "/admin/evaluations",
    expectedHeading: "JUDGE MATRIX",
  },
];

for (const user of users) {
  test(`/evaluations routes ${user.role} to ${user.expectedPath}`, async ({ page }) => {
    const { expectedPath, expectedHeading, ...sessionUser } = user;
    await page.addInitScript(({ user: initialUser }) => {
      localStorage.setItem("codesrijan_auth_token", "local-role-routing-token");
      localStorage.setItem("codesrijan_user", JSON.stringify(initialUser));
    }, { user: sessionUser });

    await page.route("**/api/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const body = pathname.endsWith("/auth/me")
        ? { user: sessionUser }
        : pathname.endsWith("/judge/dashboard")
          ? { submissions: [], assignments: [], evaluations: [], teams: [], hackathons: [] }
        : pathname.endsWith("/system/status")
          ? { maintenanceMode: false }
          : [];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });

    const runtimeErrors: string[] = [];
    page.on("pageerror", (error) => runtimeErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && message.text().includes("Maximum update depth")) {
        runtimeErrors.push(message.text());
      }
    });
    await page.goto("/evaluations", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(new RegExp(`${expectedPath.replaceAll("/", "\\/")}$`));
    expect(runtimeErrors, `runtime errors: ${runtimeErrors.join("\n")}`).toEqual([]);
    await expect(page.getByRole("heading", { name: expectedHeading })).toBeVisible();
    await expect(page.getByTestId("app-loading-overlay")).toHaveCount(0);
  });
}
