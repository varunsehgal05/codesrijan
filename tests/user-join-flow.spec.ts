import { expect, test, type Page, type Route } from '@playwright/test';

const authToken = 'synthetic-playwright-token';

type ApiCall = {
  method: string;
  pathname: string;
  body: unknown;
};

const student = {
  id: 'qa-prospect-2026-11-27',
  name: 'Synthetic Student',
  email: 'student.qa@example.invalid',
  role: 'student',
  college: 'QA University',
  branch: 'CSE',
};

async function installApiMocks(
  page: Page,
  localOrigin: string,
  initialTeams: unknown[] = [],
  joinOutcome?: { team: Record<string, unknown> } | { error: { status: number; message: string } },
) {
  let teams = [...initialTeams];
  let authenticatedStudent: Record<string, unknown> = { ...student, teamId: undefined };
  const calls: ApiCall[] = [];
  const unexpectedWrites: ApiCall[] = [];

  await page.route('**/api/**', async (route: Route) => {
    const request = route.request();
    const requestUrl = new URL(request.url());
    const method = request.method();
    const pathname = requestUrl.pathname.replace(/^\/api/, '');
    let body: unknown = undefined;

    if (method !== 'GET' && method !== 'HEAD') {
      try {
        body = request.postDataJSON();
      } catch {
        body = request.postData();
      }
    }

    const call = { method, pathname, body };
    calls.push(call);

    if (method === 'GET') {
      let response: unknown = [];
      if (pathname === '/auth/me') response = { user: authenticatedStudent };
      if (pathname === '/teams') response = teams;
      if (pathname === '/users') response = [authenticatedStudent];
      if (pathname === '/problems' || pathname === '/hackathons') response = [];
      if (pathname === '/student/registrations') response = [];

      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(response) });
      return;
    }

    if (method === 'POST' && pathname === '/teams') {
      const submittedTeam = body as Record<string, unknown>;
      teams = [
        {
          id: 'qa-team-created-001',
          name: submittedTeam.name,
          description: submittedTeam.description,
          leaderId: submittedTeam.leaderId,
          memberIds: [String(submittedTeam.leaderId)],
          status: 'forming',
        },
        ...teams,
      ];
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(teams[0]) });
      return;
    }

    if (method === 'POST' && pathname === '/teams/join') {
      if (joinOutcome && 'error' in joinOutcome) {
        await route.fulfill({
          status: joinOutcome.error.status,
          contentType: 'application/json',
          body: JSON.stringify({ message: joinOutcome.error.message }),
        });
        return;
      }
      const joinedTeam = joinOutcome && 'team' in joinOutcome
        ? joinOutcome.team
        : {
            id: String((body as Record<string, unknown>)?.teamCode),
            name: 'Synthetic Joined Squad',
            leaderId: 'qa-existing-leader',
            memberIds: [student.id, 'qa-existing-leader'],
            status: 'forming',
          };
      teams = [joinedTeam, ...teams.filter((team: any) => team.id !== joinedTeam.id)];
      authenticatedStudent = { ...student, teamId: joinedTeam.id };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(joinedTeam) });
      return;
    }

    if (method === 'POST' && pathname === '/teams/qa-open-team-7f39d10/request') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ message: 'Request recorded' }) });
      return;
    }

    // Unknown writes fail closed: nothing can reach a real API by accident.
    if (method !== 'GET' && method !== 'HEAD') unexpectedWrites.push(call);
    await route.fulfill({
      status: method === 'GET' || method === 'HEAD' ? 200 : 501,
      contentType: 'application/json',
      body: JSON.stringify(method === 'GET' || method === 'HEAD' ? [] : { message: 'Unmocked API write blocked by this test' }),
    });
  });

  // Register the catch-all after the API mock so it cannot shadow the mocked
  // endpoints. Block every other non-local request, including Socket.IO.
  await page.route('**/*', async (route: Route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.pathname.includes('/api/')) {
      // Let the more specific API mock fulfill it; no API call is continued.
      await route.fallback();
      return;
    }
    if (requestUrl.origin !== localOrigin) {
      await route.abort('blockedbyclient');
      return;
    }
    await route.fallback();
  });

  await page.addInitScript(({ token, cachedStudent }) => {
    localStorage.removeItem('codesrijan_platform_cache_v2');
    localStorage.setItem('codesrijan_auth_token', token);
    const freshStudent = { ...cachedStudent, teamId: undefined };
    localStorage.setItem('codesrijan_user', JSON.stringify(freshStudent));
  }, { token: authToken, cachedStudent: student });

  return { calls, unexpectedWrites };
}

test.describe('Recruitment team creation and join request (mocked API only)', () => {
  test('creates a squad and shows the successful UI state', async ({ page }, testInfo) => {
    const localOrigin = new URL(String(testInfo.project.use.baseURL)).origin;
    const { calls, unexpectedWrites } = await installApiMocks(page, localOrigin);

    await page.goto('/recruitment');
    await page.getByRole('button', { name: 'CREATE', exact: true }).click();
    await page.locator('input[name="name"]').fill('Synthetic QA Squad');
    await page.locator('textarea[name="description"]').fill('Created by an isolated Playwright mock.');
    await page.getByRole('button', { name: 'DEPLOY SQUAD →' }).click();

    await expect(page).toHaveURL(/\/workspace$/);
    await expect(page.getByText('Squad "Synthetic QA Squad" successfully deployed!')).toBeVisible();

    const createCall = calls.find((call) => call.method === 'POST' && call.pathname === '/teams');
    expect(createCall).toBeDefined();
    expect(createCall?.body).toEqual({
      name: 'Synthetic QA Squad',
      leaderId: student.id,
      hackathonId: '',
      problemStatementId: '',
      description: '',
      recruitmentOpen: true,
    });
    expect(unexpectedWrites, 'Unexpected API writes must fail this test').toEqual([]);
  });

  test('transmits a join request and updates the squad card', async ({ page }, testInfo) => {
    const existingTeam = {
      id: 'qa-open-team-7f39d10',
      _id: 'qa-open-team-7f39d10',
      name: 'Synthetic Open Squad',
      hackathonId: 'qa-event-association',
      memberIds: [],
      description: 'An isolated mock squad for request testing.',
      status: 'forming',
    };
    const localOrigin = new URL(String(testInfo.project.use.baseURL)).origin;
    const { calls, unexpectedWrites } = await installApiMocks(page, localOrigin, [existingTeam]);

    await page.goto('/recruitment');
    await expect.poll(() => calls.some((call) => call.method === 'GET' && call.pathname === '/teams')).toBe(true);
    await expect(page.getByRole('heading', { name: 'Available Open Squads Seeking Operatives' })).toBeVisible({ timeout: 5000 });
    const squadCard = page.locator('article').filter({ hasText: 'Synthetic Open Squad' });
    await expect(squadCard).toBeVisible();
    await squadCard.getByRole('button', { name: 'Transmit Join Signature' }).click();

    await expect(squadCard.getByRole('button', { name: '✓ REQUEST TRANSMITTED' })).toBeVisible();

    const requestCall = calls.find((call) => call.method === 'POST' && call.pathname === '/teams/qa-open-team-7f39d10/request');
    expect(requestCall).toBeDefined();
    expect(requestCall?.body).toEqual({});
    expect(unexpectedWrites, 'Unexpected API writes must fail this test').toEqual([]);
  });

  test('joins by the entered team ID and opens the joined squad dashboard', async ({ page }, testInfo) => {
    const joinedTeam = {
      id: 'qa-join-team-001',
      name: 'Synthetic Join Target',
      leaderId: 'qa-existing-leader',
      memberIds: [student.id, 'qa-existing-leader'],
      status: 'forming',
    };
    const localOrigin = new URL(String(testInfo.project.use.baseURL)).origin;
    const { calls, unexpectedWrites } = await installApiMocks(page, localOrigin, [], { team: joinedTeam });

    await page.goto('/team');
    const code = `  ${joinedTeam.id}  `;
    await page.getByPlaceholder('Team Invite Code (e.g. t-12345)').fill(code);
    await page.getByRole('button', { name: 'JOIN WITH CODE' }).click();

    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText(joinedTeam.name, { exact: true })).toBeVisible();
    const joinCall = calls.find((call) => call.method === 'POST' && call.pathname === '/teams/join');
    expect(joinCall?.body).toEqual({ teamCode: joinedTeam.id });
    expect(unexpectedWrites, 'Unexpected API writes must fail this test').toEqual([]);
  });

  test('shows the join-code error and leaves an invalid-code student unaffiliated', async ({ page }, testInfo) => {
    const localOrigin = new URL(String(testInfo.project.use.baseURL)).origin;
    const { calls, unexpectedWrites } = await installApiMocks(page, localOrigin, [], {
      error: { status: 404, message: 'Invalid Squad Code.' },
    });

    await page.goto('/team');
    await page.getByPlaceholder('Team Invite Code (e.g. t-12345)').fill('unknown-team-code');
    await page.getByRole('button', { name: 'JOIN WITH CODE' }).click();

    await expect(page.getByText('Invalid Squad Code.', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/team$/);
    await expect(page.getByRole('heading', { name: 'Join Team' })).toBeVisible();
    const joinCall = calls.find((call) => call.method === 'POST' && call.pathname === '/teams/join');
    expect(joinCall?.body).toEqual({ teamCode: 'unknown-team-code' });
    expect(unexpectedWrites, 'Unexpected API writes must fail this test').toEqual([]);
  });
});
