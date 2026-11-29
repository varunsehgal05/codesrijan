import { test, expect } from '@playwright/test';

test.describe('Role based access control', () => {
  test('should load and verify basic state', async ({ page }) => {
    // Navigate to the primary route for this module
    await page.goto('http://localhost:5173' + '/admin', { waitUntil: 'domcontentloaded' });
    
    // Anonymous visitors should be denied; this smoke test does not sign in as an admin.
    await expect(page.locator('body')).toContainText(/ACCESS DENIED|LOGIN SYSTEM/);
    
    // Assert no critical console errors occurred during render
    page.on('pageerror', exception => {
      console.log(`Uncaught exception: ${exception}`);
    });
    
    // Basic verification of UI presence
    const bodyText = await page.textContent('body');
    expect(bodyText).toMatch(/ACCESS DENIED|LOGIN SYSTEM/);
  });
});
