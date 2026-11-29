import { test, expect } from '@playwright/test';

const user = {
  id: 'workspace-qa-student',
  name: 'Workspace QA Student',
  email: 'workspace-qa-student@example.invalid',
  role: 'student',
  teamId: 'workspace-qa-team'
};

const team = {
  id: 'workspace-qa-team',
  name: 'Workspace QA Team',
  leaderId: user.id,
  memberIds: [user.id],
  hackathonId: 'workspace-qa-event',
  status: 'active',
  isSubmitted: false
};

async function installWorkspaceApi(
  page: import('@playwright/test').Page,
  options: { initialTasks?: Array<Record<string, unknown>>; failTaskUpdate?: boolean } = {}
) {
  let tasks: Array<Record<string, unknown>> = options.initialTasks ? [...options.initialTasks] : [];
  await page.addInitScript(() => {
    localStorage.setItem('codesrijan_auth_token', 'local-workspace-qa-token');
  });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api/, '');
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

    if (path === '/auth/me') return json({ user });
    if (path === '/users') return json([user]);
    if (path === '/teams') return json([team]);
    if (path === '/problems' || path === '/hackathons' || path === '/student/registrations') return json([]);
    if (path === `/teams/${team.id}/mentor-requests`) return json([]);
    if (path === `/teams/${team.id}/submission`) return json(null);
    if (path === `/teams/${team.id}/tasks` && request.method() === 'GET') return json(tasks);
    if (path === `/teams/${team.id}/tasks` && request.method() === 'POST') {
      const payload = request.postDataJSON() as Record<string, unknown>;
      tasks = [...tasks, { id: 'workspace-task-1', ...payload }];
      return json(tasks.at(-1), 201);
    }
    const taskUpdatePath = new RegExp(`^/teams/${team.id}/tasks/[^/]+$`);
    if (taskUpdatePath.test(path) && request.method() === 'PUT') {
      if (options.failTaskUpdate) return json({ message: 'QA edit rejected.' }, 500);
      const payload = request.postDataJSON() as Record<string, unknown>;
      const taskId = path.split('/').at(-1);
      tasks = tasks.map(task => task.id === taskId ? { ...task, ...payload } : task);
      return json(tasks.find(task => task.id === taskId) || { message: 'Task not found.' }, taskId && tasks.some(task => task.id === taskId) ? 200 : 404);
    }
    return json({ message: 'Unexpected test API request.' }, 404);
  });
}

test.describe('Workspace P0 regression', () => {
  test('keeps the Workspace entry visible on Student Profile', async ({ page }) => {
    await installWorkspaceApi(page);
    await page.goto('/profile', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Workspace QA Student', exact: true })).toBeVisible();
    await expect(page.locator('a[href="/workspace"]').first()).toBeVisible();
  });

  test('opens Workspace from Student Dashboard navigation and survives refresh', async ({ page }) => {
    await installWorkspaceApi(page);
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });

    const workspaceLink = page.locator('a[href="/workspace"]').first();
    await expect(workspaceLink).toBeVisible();
    await workspaceLink.click();
    await expect(page).toHaveURL(/\/workspace$/);
    await expect(page.getByText('NO ACTIVE OBJECTIVES').first()).toBeVisible();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Workspace QA Team')).toBeVisible();
    await expect(page.getByText('NO ACTIVE OBJECTIVES').first()).toBeVisible();
    await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
  });

  test('loads the authenticated member workspace without a runtime error', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await installWorkspaceApi(page);
    await page.goto('/workspace', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Workspace QA Team')).toBeVisible();
    await expect(page.getByText('NO ACTIVE OBJECTIVES').first()).toBeVisible();
    await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('creates a task and shows it after the workspace refetch', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await installWorkspaceApi(page);
    await page.goto('/workspace', { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /create task/i }).click();
    const title = page.getByPlaceholder(/integrate firebase auth/i);
    await title.fill('QA workspace objective');
    await title.press('Enter');

    await expect(page.getByText('QA workspace objective')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('edits a task title while preserving its other fields', async ({ page }) => {
    const existingTask = {
      id: 'workspace-task-edit-1',
      title: 'Original workspace objective',
      description: 'Keep this task context.',
      status: 'in-progress',
      priority: 'high',
      assignedTo: user.name,
      dueDate: '2026-12-01'
    };
    await installWorkspaceApi(page, { initialTasks: [existingTask] });
    await page.goto('/workspace', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(existingTask.title)).toBeVisible();

    await page.locator('button[title="Edit Objective"]').click();
    await expect(page.getByRole('heading', { name: 'EDIT TASK OBJECTIVE' })).toBeVisible();
    await page.getByPlaceholder(/integrate firebase auth/i).fill('Updated workspace objective');

    const updateRequestPromise = page.waitForRequest(request =>
      request.method() === 'PUT' && request.url().endsWith(`/api/teams/${team.id}/tasks/${existingTask.id}`)
    );
    await page.getByPlaceholder(/integrate firebase auth/i).press('Enter');
    const updateRequest = await updateRequestPromise;
    expect(updateRequest.postDataJSON()).toMatchObject({
      title: 'Updated workspace objective',
      description: existingTask.description,
      status: existingTask.status,
      priority: existingTask.priority,
      assignedTo: existingTask.assignedTo,
      dueDate: existingTask.dueDate
    });

    await expect(page.getByText('Updated workspace objective')).toBeVisible();
    await expect(page.getByText(existingTask.title)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'EDIT TASK OBJECTIVE' })).toHaveCount(0);
  });

  test('keeps the edit dialog open and shows an error when task update fails', async ({ page }) => {
    const existingTask = {
      id: 'workspace-task-edit-fail',
      title: 'Original workspace objective',
      description: 'Keep this task context.',
      status: 'todo',
      priority: 'medium',
      assignedTo: user.name,
      dueDate: '2026-12-01'
    };
    await installWorkspaceApi(page, { initialTasks: [existingTask], failTaskUpdate: true });
    await page.goto('/workspace', { waitUntil: 'domcontentloaded' });

    await page.locator('button[title="Edit Objective"]').click();
    await page.getByPlaceholder(/integrate firebase auth/i).fill('Attempted workspace edit');
    await page.getByPlaceholder(/integrate firebase auth/i).press('Enter');

    await expect(page.getByRole('heading', { name: 'EDIT TASK OBJECTIVE' })).toBeVisible();
    await expect(page.getByText('QA edit rejected.')).toBeVisible();
    await expect(page.getByPlaceholder(/integrate firebase auth/i)).toHaveValue('Attempted workspace edit');
    await expect(page.getByText(existingTask.title)).toBeVisible();
  });
});
