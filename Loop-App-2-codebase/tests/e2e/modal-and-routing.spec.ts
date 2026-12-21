import { test, expect, type Page } from '@playwright/test';

// Regression coverage for the UX audit round:
// - modals must centre in the viewport even when the view behind them is
//   scrolled (they used to anchor to the top of the scroll content)
// - each screen has its own URL, deep links open that screen, and the
//   browser Back button walks back through screens

const mockUser = {
  id: 'e2e-test-user-123',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'test.student@vitapstudent.ac.in',
  email_confirmed_at: new Date().toISOString(),
  user_metadata: { display_name: 'E2E Student', reg_no: '24MIC9999' },
  created_at: new Date().toISOString(),
};

const mockSession = {
  access_token: 'mock-access-token',
  token_type: 'bearer',
  expires_in: 3600,
  refresh_token: 'mock-refresh-token',
  user: mockUser,
};

async function mockBackendAndLogin(page: Page) {
  await page.route('**/auth/v1/token*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', json: mockSession });
  });
  await page.route('**/auth/v1/user*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', json: mockUser });
  });
  await page.route('**/rest/v1/profiles*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: {
        id: mockUser.id,
        display_name: 'E2E Student',
        reg_no: '24MIC9999',
        gender: 'male',
        theme: 'dark',
      },
    });
  });
  await page.route('**/rest/v1/loops*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', json: [] });
  });
  await page.route('**/rest/v1/loop_members*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', json: [] });
  });

  await page.goto('/');
  await page.getByPlaceholder('name.rollno@vitapstudent.ac.in').fill('sanjay.24mic7130@vitapstudent.ac.in');
  await page.getByPlaceholder('••••••••').fill('TestPassword123!');
  await page.getByRole('button', { name: /^login$/i }).click();
  await expect(page.getByRole('button', { name: /home tab/i })).toBeVisible({ timeout: 10000 });
}

test.describe('Modal viewport anchoring + per-screen URLs', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('delete-account modal centres in the viewport from a scrolled profile', async ({ page }) => {
    // Short viewport so the profile genuinely overflows and can scroll
    // (at 844px tall the mocked profile fits without scrolling).
    await page.setViewportSize({ width: 390, height: 600 });
    await mockBackendAndLogin(page);
    await page.getByRole('button', { name: /profile tab/i }).click();
    await expect(page).toHaveURL(/\/profile$/);

    await expect(page.getByRole('button', { name: /delete account/i })).toBeVisible();
    // Scroll the view container to the bottom, where Delete Account sits.
    const scroller = page.locator('[data-app-scroll]');
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const scrollTop = await scroller.evaluate((el) => el.scrollTop);
    expect(scrollTop).toBeGreaterThan(0);

    await page.getByRole('button', { name: /delete account/i }).click();
    const dialog = page.getByRole('dialog', { name: /delete account/i });
    await expect(dialog).toBeVisible();

    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    // Fully inside the viewport, roughly centred — not anchored to the
    // top of the scrolled page or hidden under the bottom nav.
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(600);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);

    // Background scroll is locked while the modal is open.
    await expect
      .poll(() => page.evaluate(() => document.body.style.overflow))
      .toBe('hidden');
    await page.getByRole('button', { name: /^cancel$/i }).click();
    await expect(dialog).not.toBeVisible();
  });

  test('tab switches update the URL and Back walks through screens', async ({ page }) => {
    await mockBackendAndLogin(page);

    await page.getByRole('button', { name: /chat tab/i }).click();
    await expect(page).toHaveURL(/\/chats$/);
    await expect(page.getByRole('heading', { name: /^chats$/i })).toBeVisible();

    await page.getByRole('button', { name: /profile tab/i }).click();
    await expect(page).toHaveURL(/\/profile$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/chats$/);
    await expect(page.getByRole('heading', { name: /^chats$/i })).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });

  test('deep link opens that screen directly; unknown paths 404', async ({ page }) => {
    await mockBackendAndLogin(page);

    // Reloading /create with a cached session used to hydrate the
    // signed-in app against the server loading shell (React #418).
    const hydrationErrors: string[] = [];
    page.on('console', (msg) => {
      if (/hydrat|#418/i.test(msg.text())) hydrationErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      if (/hydrat|#418/i.test(err.message)) hydrationErrors.push(err.message);
    });

    await page.goto('/create');
    await expect(page.getByPlaceholder('Where from?')).toBeVisible({ timeout: 10000 });
    await expect(page).toHaveURL(/\/create$/);
    expect(hydrationErrors).toEqual([]);

    await page.goto('/definitely-not-a-screen');
    await expect(page.getByText('This loop does not exist.')).toBeVisible();

    // The ride-wanted board was removed: its old path is a real 404.
    await page.goto('/wants');
    await expect(page.getByText('This loop does not exist.')).toBeVisible();
  });
});
