import { test, expect, type Page } from "@playwright/test";

test.use({ timezoneId: "Asia/Kolkata" });

type EventPayload = Record<string, any>;

async function mockApiAndCaptureEvents(page: Page, events: EventPayload[], role: "admin" | "student" = "admin") {
  const user = { id: `qa-${role}`, name: `QA ${role}`, email: `qa-${role}@example.test`, role, accountStatus: "active", emailVerified: true };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    if (path.endsWith("/auth/me")) {
      await route.fulfill({ json: { user } });
      return;
    }
    if (path.endsWith("/system/status")) {
      await route.fulfill({ json: { maintenanceMode: false } });
      return;
    }
    if (path.endsWith("/hackathons") && request.method() === "POST") {
      const payload = request.postDataJSON() as EventPayload;
      events.push(payload);
      await route.fulfill({ json: { success: true, id: "qa-mocked-event", ...payload } });
      return;
    }

    await route.fulfill({ json: [] });
  });
  // Let the anonymous app finish its initial store bootstrap before seeding
  // storage, then reload so the cached QA admin is read on a fresh mount.
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("link", { name: /Login/ })).toBeVisible();
  await page.evaluate((cachedUser) => {
    localStorage.setItem("codesrijan_auth_token", "qa-local-token");
    localStorage.setItem("codesrijan_user", JSON.stringify(cachedUser));
  }, user);
  // The app shell can keep the browser's load event open for external assets;
  // commit plus the role-specific link below is the meaningful readiness check.
  await page.reload({ waitUntil: "commit" });
  if (role === "admin") await expect(page.getByRole("link", { name: /Admin Panel/ })).toBeVisible();
  else await expect(page.getByRole("link", { name: /Dashboard/ })).toBeVisible();
}

function expectRegistrationInstants(payload: EventPayload) {
  expect(payload.registrationStart).toBe("2026-11-22T04:00:00.000Z");
  expect(payload.registrationEnd).toBe("2026-11-22T12:30:00.000Z");
  expect(new Date(payload.registrationStart).toISOString()).toBe("2026-11-22T04:00:00.000Z");
  expect(new Date(payload.registrationEnd).toISOString()).toBe("2026-11-22T12:30:00.000Z");
}

test("Admin Create sends browser-local registration times as the expected UTC instants", async ({ page }) => {
  const submittedEvents: EventPayload[] = [];
  await mockApiAndCaptureEvents(page, submittedEvents);
  await page.goto("/admin/hackathons/create", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/admin\/hackathons\/create$/);
  await expect(page.getByPlaceholder("CodeSrijan 2026")).toBeVisible();

  await page.getByPlaceholder("CodeSrijan 2026").fill("QA Timezone Event");
  await page.getByPlaceholder("codesrijan-2026").fill("qa-timezone-event");
  await page.getByPlaceholder("Neo-Brutalism & AI").fill("Timezone QA");
  const dates = page.locator('form input[type="datetime-local"]');
  await dates.nth(0).fill("2026-11-22T09:30");
  await dates.nth(1).fill("2026-11-22T18:00");
  for (let index = 2; index < await dates.count(); index += 1) {
    await dates.nth(index).fill("2026-11-24T12:00");
  }

  await page.getByRole("button", { name: "INITIALIZE HACKATHON PROTOCOLS" }).click();
  await expect(page.getByText("OK: Hackathon event matrix generated successfully.")).toBeVisible();
  await expect.poll(() => submittedEvents.length).toBe(1);
  expectRegistrationInstants(submittedEvents[0]);
});

test("Admin hackathon catalog and nested create routes render correctly after direct load and refresh", async ({ page }) => {
  await mockApiAndCaptureEvents(page, []);

  await page.goto("/admin/hackathons", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "HACKATHON MANAGEMENT" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "GENERATE EVENT" })).toHaveCount(0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "HACKATHON MANAGEMENT" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "GENERATE EVENT" })).toHaveCount(0);

  await page.goto("/admin/hackathons/create", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "GENERATE EVENT" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "HACKATHON MANAGEMENT" })).toHaveCount(0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "GENERATE EVENT" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "HACKATHON MANAGEMENT" })).toHaveCount(0);
});

test("non-admin cannot open the nested Admin Create route directly", async ({ page }) => {
  await mockApiAndCaptureEvents(page, [], "student");
  await page.goto("/admin/hackathons/create", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "GENERATE EVENT" })).toHaveCount(0);
});

test("Host Event sends browser-local registration times as the expected UTC instants", async ({ page }) => {
  const submittedEvents: EventPayload[] = [];
  const observedRequests: string[] = [];
  page.on("request", (request) => observedRequests.push(`${request.method()} ${request.url()}`));
  page.on("pageerror", (error) => observedRequests.push(`PAGEERROR ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error" || message.text().startsWith("QA_")) observedRequests.push(`CONSOLE ${message.text()}`); });
  await mockApiAndCaptureEvents(page, submittedEvents);
  await page.goto("/host-event", { waitUntil: "domcontentloaded" });
  // DOMContentLoaded can precede React hydration. Wait for a stateful client
  // interaction to rerender the form before entering data or submitting it.
  const venueField = page.getByPlaceholder("e.g. Main Auditorium & Innovation Hub, North Campus Block B");
  await expect.poll(async () => {
    await page.getByText("ONLINE / VIRTUAL", { exact: true }).click();
    return venueField.count();
  }, { timeout: 15000, intervals: [100, 250, 500] }).toBe(0);
  await page.getByText("OFFLINE / IN-PERSON", { exact: true }).click();
  await expect(venueField).toBeVisible();

  await page.getByPlaceholder("e.g. National Institute of Technology / Tech Society").fill("QA Institute");
  await page.getByPlaceholder("Prof. / Lead Coordinator Name").fill("QA Coordinator");
  await page.getByPlaceholder("coordinator@institute.edu").fill("coordinator@example.test");
  await page.getByPlaceholder("+91 98765 43210").fill("+91 98765 43210");
  await page.getByPlaceholder("e.g. SrijanHack 2026 / NeoHack Innovation").fill("QA Timezone Event");
  await page.getByPlaceholder("e.g. srijanhack-2026").fill("qa-timezone-event");
  await page.getByPlaceholder("e.g. Decentralized Intelligence, Autonomous Robotics & FinTech").fill("Timezone QA");
  await page.getByPlaceholder("State hackathon vision, eligibility criteria, judging benchmarks, and guidelines...").fill("Local QA event payload test.");
  await page.getByPlaceholder("e.g. Main Auditorium & Innovation Hub, North Campus Block B").fill("QA Hall");

  const dates = page.locator('form input[type="datetime-local"]');
  await dates.nth(0).fill("2026-11-22T09:30");
  await dates.nth(1).fill("2026-11-22T18:00");
  await dates.nth(2).fill("2026-11-24T12:00");
  await dates.nth(3).fill("2026-11-25T12:00");

  const formState = await page.locator("form").evaluate((form) => {
    const fields = Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea"));
    return {
      valid: form.checkValidity(),
      fields: fields.map((field) => ({ type: field.type, placeholder: field.getAttribute("placeholder"), value: field.value, validity: field.validationMessage })),
    };
  });
  expect(formState.valid, JSON.stringify(formState.fields)).toBe(true);
  expect(formState.fields.find((field) => field.placeholder === "coordinator@institute.edu")?.value).toBe("coordinator@example.test");
  expect(formState.fields.filter((field) => field.type === "datetime-local").map((field) => field.value)).toEqual([
    "2026-11-22T09:30", "2026-11-22T18:00", "2026-11-24T12:00", "2026-11-25T12:00",
  ]);

  const invalidFields = await page.locator("form").evaluate((form) =>
    Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea"))
      .filter((field) => !field.checkValidity())
      .map((field) => ({ type: field.type, placeholder: field.getAttribute("placeholder"), value: field.value, message: field.validationMessage })),
  );
  expect(invalidFields).toEqual([]);
  await page.locator("form").evaluate((form) => {
    form.addEventListener("submit", () => console.info("QA_FORM_SUBMIT"), true);
    form.addEventListener("invalid", (event) => {
      const field = event.target as HTMLInputElement;
      console.info(`QA_INVALID ${field.type} ${field.placeholder} ${field.validationMessage}`);
    }, true);
  });
  const postRequest = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname.replace(/\/$/, "").endsWith("/hackathons"), { timeout: 8000 }).catch(() => null);
  await page.getByRole("button", { name: "DEPLOY HACKATHON ARENA" }).click();
  const request = await postRequest;
  expect(request, observedRequests.join("\n")).not.toBeNull();
  if (!request) return;
  expect(request.postDataJSON()).toMatchObject({
    registrationStart: "2026-11-22T04:00:00.000Z",
    registrationEnd: "2026-11-22T12:30:00.000Z",
  });
  await expect.poll(() => submittedEvents.length).toBe(1);
  await expect(page.getByRole("heading", { name: "HACKATHON DEPLOYED SUCCESSFULLY!" })).toBeVisible();
  await expect(page.getByText("QA Timezone Event", { exact: true })).toBeVisible();
  expectRegistrationInstants(submittedEvents[0]);
});
