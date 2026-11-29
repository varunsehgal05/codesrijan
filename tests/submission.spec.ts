import { test, expect, type Page } from '@playwright/test';

const leader = { id: 'submission-qa-leader', name: 'Submission QA Leader', email: 'submission-qa-leader@example.invalid', role: 'student', teamId: 'submission-qa-team' };
const member = { id: 'submission-qa-member', name: 'Submission QA Member', email: 'submission-qa-member@example.invalid', role: 'student', teamId: 'submission-qa-team' };

async function setupSubmissionPage(page: Page, options: { currentUser: typeof leader | typeof member; startDate: string }) {
  const activeUser = options.currentUser;
  const team = {
    id: 'submission-qa-team',
    name: 'Submission QA Team',
    leaderId: leader.id,
    memberIds: [leader.id, member.id],
    hackathonId: 'submission-qa-event',
    status: 'active',
    isSubmitted: false
  };

  await page.addInitScript(() => localStorage.setItem('codesrijan_auth_token', 'local-submission-qa-token'));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '');
    const json = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/auth/me') return json({ user: activeUser });
    if (path === '/users') return json([leader, member]);
    if (path === '/teams') return json([team]);
    if (path === '/hackathons') return json([{
      id: 'submission-qa-event',
      name: 'Submission QA Event',
      status: 'upcoming',
      entryType: 'free',
      fee: 0,
      currency: 'INR',
      startDate: options.startDate
    }]);
    if (['/problems', '/student/registrations', `/teams/${team.id}/tasks`, `/teams/${team.id}/mentor-requests`].includes(path)) return json([]);
    if (path === `/teams/${team.id}/submission`) return json(null);
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ message: 'Unexpected test API request.' }) });
  });
}

test.describe('Workspace submission safeguards', () => {
  test('keeps submission locked before the event starts', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await setupSubmissionPage(page, { currentUser: leader, startDate: new Date(Date.now() + 86400000).toISOString() });
    await page.goto('/workspace', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('TOURNAMENT NOT COMMENCED')).toBeVisible();
    await expect(page.getByRole('button', { name: /SUBMISSION LOCKED/i })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'SUBMIT YOUR PROJECT', exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('does not give a non-leader the submit action', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await setupSubmissionPage(page, { currentUser: member, startDate: new Date(Date.now() - 86400000).toISOString() });
    await page.goto('/workspace', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('ONLY SQUAD LEADER CAN SUBMIT')).toBeVisible();
    await expect(page.getByRole('button', { name: 'SUBMIT YOUR PROJECT', exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
