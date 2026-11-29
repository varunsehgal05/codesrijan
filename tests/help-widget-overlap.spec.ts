import { test, expect } from "@playwright/test";

test("Help control stays out of event content on phone and screenshot-sized public pages", async ({ page }) => {
  test.setTimeout(90000);
  const now = Date.now();
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/system/status")) {
      await route.fulfill({ json: { maintenanceMode: false } });
      return;
    }
    if (path.endsWith("/hackathons")) {
      await route.fulfill({
        json: [{
          id: "qa-help-event",
          name: "Help Widget QA Event",
          status: "registration_open",
          entryType: "free",
          fee: 0,
          registrationStart: new Date(now - 60_000).toISOString(),
          registrationEnd: new Date(now + 60_000).toISOString(),
          startDate: new Date(now + 86_400_000).toISOString(),
          endDate: new Date(now + 2 * 86_400_000).toISOString(),
          problemStatementsRevealed: true,
          problemRevealMode: "immediate",
        }],
      });
      return;
    }
    if (path.endsWith("/qa-help-event/problems")) {
      await route.fulfill({ json: [{ id: "qa-help-problem", title: "Widget overlap target", description: "QA problem." }] });
      return;
    }
    await route.fulfill({ json: [] });
  });

  for (const viewport of [
    { width: 375, height: 667 },
    { width: 639, height: 800 },
    { width: 640, height: 800 },
    { width: 1237, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    for (const routePath of ["/problems", "/hackathons"]) {
      await page.goto(routePath, { waitUntil: "domcontentloaded" });
      const helpButton = page.getByRole("button", { name: "Open SrijanBot help" });
      await expect(helpButton).toBeEnabled({ timeout: 15000 });
      const contentTarget = routePath === "/problems"
        ? page.getByText("ACTIVE ARENA", { exact: true })
        : page.getByRole("link", { name: "ENTER ARENA" });
      await expect(contentTarget).toBeVisible();

      const helpPosition = await helpButton.evaluate((button) => getComputedStyle(button.parentElement!).position);
      expect(helpPosition).toBe("relative");

      const [targetBox, helpBox, scrollY] = await Promise.all([
        contentTarget.boundingBox(),
        helpButton.boundingBox(),
        page.evaluate(() => window.scrollY),
      ]);
      expect(targetBox).not.toBeNull();
      expect(helpBox).not.toBeNull();
      if (targetBox && helpBox) {
        const targetTop = targetBox.y + scrollY;
        const targetBottom = targetTop + targetBox.height;
        const helpTop = helpBox.y + scrollY;
        const helpBottom = helpTop + helpBox.height;
        expect(targetBottom <= helpTop || helpBottom <= targetTop).toBe(true);
      }
      await contentTarget.click({ trial: true });

      await helpButton.scrollIntoViewIfNeeded();
      await helpButton.click();
      const closeButton = page.getByRole("button", { name: "Close SrijanBot" });
      await expect(closeButton).toBeVisible();
      const openHelpPosition = await closeButton.evaluate((button) => {
        let node: HTMLElement | null = button;
        while (node && !node.className.toString().includes("brutal-shadow-lg")) node = node.parentElement;
        return node ? getComputedStyle(node.parentElement!).position : "missing";
      });
      expect(openHelpPosition).toBe("relative");
      await expect(contentTarget).toBeVisible();
      await contentTarget.click({ trial: true });
      await closeButton.click();
    }
  }
});
