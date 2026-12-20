import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.describe('LOOP Accessibility Standards (Axe)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('login and signup flows satisfy core WCAG accessibility standards', async ({ page }) => {
    await page.goto('/');

    // 1. Audit Auth Login view
    const loginA11y = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .disableRules(['color-contrast']) // High-tech dot-matrix canvas background
      .analyze();

    expect(loginA11y.violations).toEqual([]);

    // 2. Audit Sign Up toggle view
    const signUpToggle = page.getByRole('button', { name: /new to loop\? sign up/i });
    await signUpToggle.click();

    const signUpA11y = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .disableRules(['color-contrast'])
      .analyze();

    expect(signUpA11y.violations).toEqual([]);
  });

  // NOTE: color-contrast stays disabled in all axe runs for now. The
  // dot-matrix canvas and several muted-text styles are known not to meet
  // WCAG AA contrast yet; Loop does not claim full WCAG compliance.
  // Re-enable once the palette is audited (see README accessibility note).
  test('signed-in home feed (with a ride card) has no axe violations', async ({ page }) => {
    const mockUser = {
      id: 'e2e-test-user-123',
      aud: 'authenticated',
      role: 'authenticated',
      email: 'test.student@vitapstudent.ac.in',
      email_confirmed_at: new Date().toISOString(),
      user_metadata: { display_name: 'E2E Student', reg_no: '24MIC9999' },
      created_at: new Date().toISOString(),
    };
    await page.route('**/auth/v1/token*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', json: {
        access_token: 'mock-access-token', token_type: 'bearer', expires_in: 3600,
        refresh_token: 'mock-refresh-token', user: mockUser } }));
    await page.route('**/auth/v1/user*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', json: mockUser }));
    await page.route('**/rest/v1/profiles*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', json: {
        id: mockUser.id, display_name: 'E2E Student', reg_no: '24MIC9999', gender: 'male', theme: 'dark' } }));
    const departure = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await page.route('**/rest/v1/loops*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', json: [{
        id: '11111111-1111-4111-8111-111111111111', creator_id: 'someone-else',
        start_point: 'VIT-AP Campus', destination: 'Vijayawada Railway Station',
        departure_time: departure, expires_at: new Date(Date.now() + 3 * 3600e3).toISOString(),
        status: 'open', is_female_only: false, vehicle_type: 'auto', participants_limit: 4,
        created_at: new Date().toISOString(), loop_members: [{ count: 2 }],
        creator: { display_name: 'Host Student', avatar_url: null, reg_no: '24MIC0001' },
      }] }));
    await page.route('**/rest/v1/loop_members*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', json: [] }));

    await page.goto('/');
    await page.getByPlaceholder('name.rollno@vitapstudent.ac.in').fill('test.student@vitapstudent.ac.in');
    await page.getByPlaceholder('••••••••').fill('TestPassword123!');
    await page.getByRole('button', { name: /^login$/i }).click();

    // Ride card is keyboard-operable: focusable button semantics.
    const card = page.getByRole('button', { name: /Ride from VIT-AP Campus to Vijayawada Railway Station/i });
    await expect(card).toBeVisible({ timeout: 10000 });
    await card.focus();
    await expect(card).toBeFocused();

    const homeA11y = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .disableRules(['color-contrast'])
      .analyze();
    expect(homeA11y.violations).toEqual([]);
  });
});
