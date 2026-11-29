import { expect, test, type Page } from "@playwright/test";

const qaStudent = {
  id: "qa-ui-student",
  name: "QA UI Student",
  email: "qa-ui-student@example.test",
  role: "student",
  accountStatus: "active",
  emailVerified: true,
};

async function mockApi(page: Page, options: { slowAuth?: boolean } = {}) {
  await page.route("**/api/**", async (route) => {
    const requestUrl = new URL(route.request().url());
    const path = requestUrl.pathname;

    if (path.endsWith("/auth/me")) {
      if (options.slowAuth) await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fulfill({ json: { user: qaStudent } });
      return;
    }
    if (path.endsWith("/system/status")) {
      await route.fulfill({ json: { maintenanceMode: false } });
      return;
    }
    if (path.endsWith("/auth/register")) {
      await route.fulfill({ json: { success: true, userId: "qa-pending-user" } });
      return;
    }
    await route.fulfill({ json: [] });
  });
}

test("one Generate Identity click opens the email OTP page", async ({ page }) => {
  await mockApi(page);
  await page.goto("/register", { waitUntil: "domcontentloaded" });

  // Ensure React has attached its handlers before verifying a single submit.
  const passwordField = page.locator("#reg-password");
  const revealPassword = page.getByRole("button", { name: "Show password" });
  await expect.poll(async () => {
    await revealPassword.click();
    return passwordField.getAttribute("type");
  }, { timeout: 15000, intervals: [100, 250, 500] }).toBe("text");
  await expect(passwordField).toHaveAttribute("type", "text");

  await page.fill("#reg-first-name", "QA Student");
  await page.fill("#reg-college", "QA University");
  await page.selectOption("#reg-branch", "CSE");
  await page.selectOption("#reg-year", "3");
  await page.fill("#reg-email", `qa-${Date.now()}@example.test`);
  await page.fill("#reg-password", "QaPassword123!");

  expect(await page.locator("form").evaluate((form) => (form as HTMLFormElement).checkValidity())).toBe(true);
  const registrationRequest = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/auth/register"));
  await page.getByRole("button", { name: /GENERATE IDENTITY/ }).click();
  await registrationRequest;
  await expect(page).toHaveURL(/\/auth\/otp\?uid=qa-pending-user/);
  await expect(page.getByRole("heading", { name: "Verify Your Email" })).toBeVisible();
});

test("navigation uses one responsive mode and closes with Escape", async ({ page }) => {
  await mockApi(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });

  for (const width of [1024, 1279]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByRole("button", { name: "Toggle Navigation Menu" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Hackathons Hub/ })).toBeHidden();
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("button", { name: "Toggle Navigation Menu" })).toBeHidden();
  await expect(page.getByRole("link", { name: /Hackathons Hub/ })).toBeVisible();

  await page.setViewportSize({ width: 1100, height: 800 });
  const menuButton = page.getByRole("button", { name: "Toggle Navigation Menu" });
  await menuButton.click();
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#mobile-navigation-menu")).toBeHidden();
});

test("dashboard checklist descriptions and actions are readable", async ({ page }) => {
  await mockApi(page);
  await page.addInitScript((user) => {
    localStorage.setItem("codesrijan_auth_token", "qa-ui-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(user));
  }, qaStudent);
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "OPERATIVE MISSION READINESS" })).toBeVisible();

  const description = page.locator("p.font-code-snippet.text-sm").first();
  const action = page.locator("a.font-label-bold.text-xs.uppercase").first();
  await expect(description).toBeVisible();
  await expect(action).toBeVisible();
  expect(await description.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(14);
  expect(await action.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(12);
});

test("slow authenticated startup shows an accessible loading screen", async ({ page }) => {
  await mockApi(page, { slowAuth: true });
  await page.addInitScript(() => {
    localStorage.setItem("codesrijan_auth_token", "qa-slow-token");
    localStorage.removeItem("codesrijan_user");
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });

  await expect(page.getByTestId("app-loading-overlay")).toBeVisible();
  await expect(page.getByTestId("page-loading-screen")).toContainText("Loading CodeSrijan");
  await expect(page.getByTestId("app-loading-overlay")).toBeHidden({ timeout: 20000 });
});
