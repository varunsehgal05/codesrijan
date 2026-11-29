import { test, expect } from "@playwright/test";

test("background sync keeps distinct arenas available without a runtime error", async ({ page }) => {
  const runtimeErrors: string[] = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/hackathons")) {
      await route.fulfill({
        json: [
          { id: "arena-one", name: "Innovation Hackathon", status: "active", problemRevealMode: "immediate" },
          { id: "arena-two", name: "Impact Challenge", status: "active", problemRevealMode: "immediate" },
        ],
      });
      return;
    }

    await route.fulfill({ json: [] });
  });

  await page.goto("/problems", { waitUntil: "commit" });
  await expect(page.getByText("AVAILABLE ARENAS")).toBeVisible();
  await expect(page.getByRole("button", { name: /Innovation Hackathon/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Impact Challenge/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /SELECT HACKATHON ARENA \(2\)/ })).toBeVisible();
  expect(runtimeErrors).toEqual([]);
});

test("an older arena response cannot replace the currently selected arena", async ({ page }) => {
  let releaseFirstResponse!: () => void;
  const firstResponseGate = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/hackathons")) {
      await route.fulfill({
        json: [
          { id: "arena-one", name: "Innovation Hackathon", status: "active", problemRevealMode: "immediate", problemStatementsRevealed: true },
          { id: "arena-two", name: "Impact Challenge", status: "active", problemRevealMode: "immediate", problemStatementsRevealed: true },
        ],
      });
      return;
    }

    if (path.endsWith("/arena-one/problems")) {
      await firstResponseGate;
      await route.fulfill({ json: [{ id: "problem-one", title: "First Arena Problem" }] });
      return;
    }

    if (path.endsWith("/arena-two/problems")) {
      await route.fulfill({ json: [{ id: "problem-two", title: "Second Arena Problem" }] });
      return;
    }

    await route.fulfill({ json: [] });
  });

  const firstRequest = page.waitForRequest((request) => request.url().endsWith("/arena-one/problems"));
  await page.goto("/problems", { waitUntil: "commit" });
  await firstRequest;
  await page.getByRole("button", { name: /Impact Challenge/ }).click();
  await expect(page.getByRole("heading", { name: "Second Arena Problem" })).toBeVisible();

  releaseFirstResponse();
  await expect(page.getByRole("heading", { name: "First Arena Problem" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Second Arena Problem" })).toBeVisible();
});

test("manual-release event stays locked after start while at-start mode displays released directives", async ({ page }) => {
  const startDate = "2026-11-19T00:00:00.000Z";
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/hackathons")) {
      await route.fulfill({ json: [
        { id: "manual-past", name: "Manual Release Arena", status: "active", problemRevealMode: "manual", problemStatementsRevealed: false, startDate },
        { id: "at-start-past", name: "Scheduled Release Arena", status: "active", problemRevealMode: "at_start", problemStatementsRevealed: false, startDate },
      ] });
      return;
    }
    if (path.endsWith("/manual-past/problems")) {
      await route.fulfill({ json: [] });
      return;
    }
    if (path.endsWith("/at-start-past/problems")) {
      await route.fulfill({ json: [{ id: "released-directive", title: "Scheduled Release Directive", description: "Authorized at start" }] });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/problems", { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: "Manual Release Arena" }).first()).toBeVisible();
  await expect(page.getByText("THE ADMIN HAS NOT REVEALED THE PROBLEM STATEMENT YET.")).toBeVisible();
  await expect(page.getByText("Scheduled Release Directive", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: /Scheduled Release Arena/ }).click();
  await expect(page.getByRole("heading", { name: "Scheduled Release Directive" })).toBeVisible();
});

test("a malformed problem API response shows a retryable error instead of a false empty state", async ({ page }) => {
  let problemRequests = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/hackathons")) {
      await route.fulfill({ json: [{ id: "malformed-arena", name: "Malformed Arena", status: "active", problemRevealMode: "immediate", problemStatementsRevealed: true }] });
      return;
    }
    if (path.endsWith("/malformed-arena/problems")) {
      problemRequests += 1;
      await route.fulfill({ json: { items: [] } });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/problems", { waitUntil: "commit" });
  await expect(page.getByRole("button", { name: /Malformed Arena/ })).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole("alert")).toContainText("COULD NOT LOAD DIRECTIVES");
  await expect(page.getByRole("button", { name: "RETRY" })).toBeVisible();
  await page.getByRole("button", { name: "RETRY" }).click();
  await expect.poll(() => problemRequests).toBe(2);
  await expect(page.getByRole("alert")).toContainText("COULD NOT LOAD DIRECTIVES");
});
