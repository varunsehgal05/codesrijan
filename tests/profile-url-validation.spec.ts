import { expect, test } from "@playwright/test";

const student = {
  id: "qa-profile-url-student",
  name: "QA Profile Student",
  email: "profile-url@example.test",
  role: "student",
  accountStatus: "active",
  emailVerified: true,
  github: "https://github.com/qa-profile",
  linkedin: "https://linkedin.com/in/qa-profile",
  portfolio: "https://qa-profile.example.test",
};

for (const field of [
  { name: "GitHub", placeholder: "https://github.com/username", value: "javascript:alert(1)" },
  { name: "LinkedIn", placeholder: "https://linkedin.com/in/username", value: "ftp://example.invalid/profile" },
  { name: "Portfolio", placeholder: "https://mywebsite.dev", value: "not-a-valid-url" },
]) {
  test(`top Save Changes rejects an invalid ${field.name} URL without sending a write`, async ({ page }) => {
    await page.addInitScript(({ initialUser }) => {
      localStorage.setItem("codesrijan_auth_token", "synthetic-profile-url-token");
      localStorage.setItem("codesrijan_user", JSON.stringify(initialUser));
    }, { initialUser: student });

    const unexpectedWrites: string[] = [];
    await page.route("https://**/*", async (route) => {
      await route.fulfill({ status: 501, contentType: "text/plain", body: "External request blocked by local test" });
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      if (request.method() !== "GET") {
        unexpectedWrites.push(`${request.method()} ${pathname}`);
        await route.fulfill({ status: 501, contentType: "application/json", body: JSON.stringify({ message: "Unexpected write blocked by test" }) });
        return;
      }
      const body = pathname.endsWith("/auth/me") ? { user: student } : [];
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });

    await page.goto("/profile", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "EDIT PROFILE" }).click();
    await page.getByPlaceholder(field.placeholder).fill(field.value);
    const topSaveButton = page.getByRole("button", { name: /SAVE CHANGES/ }).first();
    await topSaveButton.click();

    await expect(page.getByRole("alert")).toContainText(`${field.name} URL must start with https:// or http://.`);
    await expect(topSaveButton).toBeVisible();
    expect(unexpectedWrites).toEqual([]);
  });
}
