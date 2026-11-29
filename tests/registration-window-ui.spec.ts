import { test, expect } from "@playwright/test";

test("hackathon directory reflects window availability in its status and action", async ({ page }) => {
  const now = Date.now();
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/hackathons")) {
      await route.fulfill({
        json: [
          {
            id: "event-open",
            name: "Open Window Event",
            status: "registration_open",
            registrationStart: new Date(now - 60_000).toISOString(),
            registrationEnd: new Date(now + 60_000).toISOString(),
          },
          {
            id: "event-expired",
            name: "Expired Window Event",
            status: "registration_open",
            registrationStart: new Date(now - 120_000).toISOString(),
            registrationEnd: new Date(now - 60_000).toISOString(),
          },
        ],
      });
      return;
    }

    await route.fulfill({ json: [] });
  });

  await page.goto("/hackathons", { waitUntil: "domcontentloaded" });
  const openCard = page.getByRole("heading", { name: "Open Window Event" }).locator("xpath=ancestor::div[contains(@class, 'brutal-shadow')][1]");
  const expiredCard = page.getByRole("heading", { name: "Expired Window Event" }).locator("xpath=ancestor::div[contains(@class, 'brutal-shadow')][1]");

  await expect(openCard.getByText("REGISTRATION OPEN")).toBeVisible();
  await expect(openCard.getByRole("link", { name: "ENTER ARENA" })).toBeVisible();
  await expect(expiredCard.getByText("REGISTRATION CLOSED")).toBeVisible();
  await expect(expiredCard.getByRole("link", { name: "VIEW EVENT →" })).toBeVisible();
  await expect(expiredCard.getByRole("link", { name: "ENTER ARENA" })).toHaveCount(0);
});
