import { test, expect } from '@playwright/test';

const URL = process.env.QA_BASE_URL || 'http://localhost:5173';

test.describe('Public Website E2E Tests', () => {

  test('Homepage loads correctly without crashing', async ({ page }) => {
    await page.goto(URL, { waitUntil: "domcontentloaded" });
    
    // Check main title
    await expect(page.locator('h1').first()).toContainText('Build.Break.Innovate.');
    // Verify navbar exists
    const navBar = page.locator('nav');
    await expect(navBar).toBeVisible();
  });

  test('Homepage retries transient API wake-up failures and renders live event data', async ({ page }) => {
    let activeCalls = 0;
    await page.route('**/api/public/stats', route => route.fulfill({
      json: { hackersCount: 2, projectsCount: 1, registrationsCount: 2, collegesCount: 1 },
    }));
    await page.route('**/api/hackathons/featured', route => {
      activeCalls += 1;
      if (activeCalls < 3) return route.fulfill({ status: 503, json: { message: 'Service is waking up' } });
      return route.fulfill({ json: { id: 'wake-up-event', category: 'Retry Fixture', venue: 'Online', registrationEnd: new Date(Date.now() + 60_000).toISOString() } });
    });
    await page.route('**/api/hackathons/wake-up-event/problems', route => route.fulfill({ json: [] }));

    await page.goto(URL, { waitUntil: "domcontentloaded" });
    await expect(page.getByText('#Retry Fixture')).toBeVisible();
    expect(activeCalls).toBe(3);
  });

  test('Problems directory is available to visitors', async ({ page }) => {
    await page.route('**/api/**', route => route.fulfill({ json: [] }));
    await page.goto(`${URL}/problems`, { waitUntil: "domcontentloaded" });
    await expect(page.locator('h1').first()).toContainText('PROBLEM DIRECTIVES & ARENAS');
  });

  test('Leaderboard page loads without errors', async ({ page }) => {
    await page.route("**/api/leaderboard", route => route.fulfill({ json: [] }));
    await page.goto(`${URL}/leaderboard`, { waitUntil: "domcontentloaded" });
    await expect(page.locator('h1').first()).toContainText('GLOBAL LEADERBOARD');
    await expect(page.getByRole('heading', { name: 'NO SQUADS FOUND' })).toBeVisible();
    await expect(page.getByText('Registration is active. Form or recruit your squad in the Recruitment Matrix.')).toBeVisible();
  });

  test('Anonymous leaderboard renders public rows without requesting private teams', async ({ page }) => {
    const leaderboardRequests: string[] = [];
    await page.route('**/api/leaderboard**', route => {
      leaderboardRequests.push(route.request().url());
      return route.fulfill({ json: [{
        id: 'public-qa-squad',
        name: 'Public QA Squad',
        hackathonId: 'public-qa-event',
        status: 'active',
        memberIds: [],
        memberCount: 1,
        bonusPoints: 0,
        penaltyPoints: 0,
        evalScore: 0,
        totalScore: 0,
        isScored: false,
        scores: [],
      }] });
    });
    await page.route('**/api/teams**', route => route.fulfill({ status: 401, json: { message: 'Authentication required' } }));

    await page.goto(`${URL}/leaderboard`);

    await expect(page.getByText('1 SQUADS ENROLLED')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Public QA Squad' })).toBeVisible();
    expect(leaderboardRequests.length).toBeGreaterThan(0);
    expect(leaderboardRequests.every(url => url.includes('includeAll=true'))).toBe(true);
    expect(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('/api/teams')))).toBe(false);
  });

  test('Timeline and Rules display', async ({ page }) => {
    await page.goto(`${URL}/timeline`);
    await expect(page.locator('body')).toContainText('Timeline');

    await page.goto(`${URL}/about`);
    await expect(page.locator('h1').first()).toContainText('UnleashYour Potential');
  });

  test('Completed timeline shows completion state instead of a zero countdown', async ({ page }) => {
    const endedAt = new Date(Date.now() - 60_000).toISOString();
    await page.route('**/api/timeline', route => route.fulfill({ json: [{
      id: 'completed-phase', hackathonId: 'completed-event', hackathonName: 'Completed QA Event',
      phaseKey: 'finale', phaseNumber: 10, title: 'Finale', category: 'Awards', description: 'Ended event fixture',
      startDate: endedAt, endDate: endedAt, status: 'completed',
    }] }));
    await page.goto(`${URL}/timeline`);
    await expect(page.getByText('All scheduled milestones have ended')).toBeVisible();
    await expect(page.getByText('NEXT UPCOMING MILESTONE')).toHaveCount(0);
  });

  test('Help and Support explains guest access requirements', async ({ page }) => {
    await page.goto(`${URL}/support`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole('heading', { name: 'AUTHENTICATION REQUIRED' })).toBeVisible();
    await expect(page.getByText('Please log in to access the Support Ticket Matrix.')).toBeVisible();
    await expect(page.getByRole('link', { name: /ACCESS GATEWAY/ })).toHaveAttribute('href', '/login');
  });
});
