import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Axe coverage matrix (round 4, residual 7):
//   login, signup ............ dark only. Pre-auth there is no profile, so the
//                              app always renders auth in the default dark
//                              theme; light/paper are unreachable there.
//   home (ride card), create, chat list, chat room, profile,
//   ride details, SOS modal .. dark + light + paper (theme comes from the
//                              mocked profile row, as in production).
// Axe is tag-scoped to wcag2a/wcag2aa; within that scope no rules are disabled.

const RIDE_ID = '11111111-1111-4111-8111-111111111111';
const HOST_ID = '22222222-2222-4222-8222-222222222222';

const mockUser = {
  id: 'e2e-test-user-123',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'test.student@vitapstudent.ac.in',
  email_confirmed_at: new Date().toISOString(),
  user_metadata: { display_name: 'E2E Student', reg_no: '24MIC9999' },
  created_at: new Date().toISOString(),
};

function mockRide() {
  const departure = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  return {
    id: RIDE_ID, creator_id: HOST_ID,
    start_point: 'VIT-AP Campus', destination: 'Vijayawada Railway Station',
    departure_time: departure, expires_at: new Date(Date.now() + 3 * 3600e3).toISOString(),
    status: 'open', is_female_only: false, vehicle_type: 'auto', participants_limit: 4,
    created_at: new Date().toISOString(), loop_members: [{ count: 2 }],
    creator: { display_name: 'Host Student', avatar_url: null, reg_no: '24MIC0001' },
  };
}

/**
 * Signs in against fully mocked Supabase REST/Auth (dummy env, no real
 * backend). The user is a joined member of one ride so home, chat list,
 * chat room, ride details and SOS all have real content to audit.
 */
async function signIn(page: Page, theme: 'dark' | 'light' | 'paper') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 16.5062, longitude: 80.648 });

  // Catch-all first (later, specific routes take precedence): every other
  // table/RPC reads as empty instead of hitting the dummy Supabase host.
  await page.route('**/rest/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', json: [] }));
  await page.route('**/auth/v1/token*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', json: {
      access_token: 'mock-access-token', token_type: 'bearer', expires_in: 3600,
      refresh_token: 'mock-refresh-token', user: mockUser } }));
  await page.route('**/auth/v1/user*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', json: mockUser }));
  await page.route('**/rest/v1/profiles*', (route) => {
    const url = route.request().url();
    // Own-profile fetch (.single(), id=eq.) vs name lookups (.in(), id=in.).
    const json = url.includes('id=eq.')
      ? { id: mockUser.id, display_name: 'E2E Student', reg_no: '24MIC9999',
          gender: 'male', theme, avatar_url: null, bio: '', is_student_verified: true }
      : [{ id: HOST_ID, display_name: 'Host Student' }];
    return route.fulfill({ status: 200, contentType: 'application/json', json });
  });
  await page.route('**/rest/v1/profile_contacts*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      json: { phone_number: '9876543210' } }));
  await page.route('**/rest/v1/loops*', (route) => {
    // Membership probe selects only id for rides the user created: none.
    const json = /[?&]select=id(&|$)/.test(route.request().url()) ? [] : [mockRide()];
    return route.fulfill({ status: 200, contentType: 'application/json', json });
  });
  await page.route('**/rest/v1/loop_members*', (route) => {
    const url = route.request().url();
    const json = url.includes('select=loop_id')
      ? [{ loop_id: RIDE_ID }]
      : [
          { user_id: HOST_ID, profiles: { display_name: 'Host Student', avatar_url: null,
              gender: 'male', reg_no: '24MIC0001', bio: '', is_student_verified: true } },
          { user_id: mockUser.id, profiles: { display_name: 'E2E Student', avatar_url: null,
              gender: 'male', reg_no: '24MIC9999', bio: '', is_student_verified: true } },
        ];
    return route.fulfill({ status: 200, contentType: 'application/json', json });
  });
  await page.route('**/rest/v1/messages*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', json: [
      { id: '33333333-3333-4333-8333-333333333333', loop_id: RIDE_ID, user_id: HOST_ID,
        content: 'Meet at the main gate in 10 minutes.',
        created_at: new Date(Date.now() - 5 * 60e3).toISOString(),
        edited_at: null, reactions: {}, profiles: { display_name: 'Host Student' } },
      { id: '44444444-4444-4444-8444-444444444444', loop_id: RIDE_ID, user_id: mockUser.id,
        content: 'On my way.',
        created_at: new Date(Date.now() - 4 * 60e3).toISOString(),
        edited_at: null, reactions: {}, profiles: { display_name: 'E2E Student' } },
    ] }));
  await page.route('**/rest/v1/emergency_contacts*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', json: [
      { id: '55555555-5555-4555-8555-555555555555', name: 'Parent',
        phone: '9876543210', relation: 'Mother' },
    ] }));

  await page.goto('/');
  await page.getByPlaceholder('name.rollno@vitapstudent.ac.in').fill('test.student@vitapstudent.ac.in');
  await page.getByPlaceholder('••••••••').fill('TestPassword123!');
  await page.getByRole('button', { name: /^login$/i }).click();
  await expect(page.getByRole('button', { name: /home tab/i })).toBeVisible({ timeout: 10000 });
  // Theme class is applied from the fetched profile; wait for it plus the
  // 0.35s body colour transition so contrast is measured at rest.
  await expect(page.locator(`html.theme-${theme}`)).toHaveCount(1);
  await page.waitForTimeout(500);
}

interface ViewViolation {
  view: string;
  rule: string;
  impact: string | null | undefined;
  help: string;
  nodes: { target: unknown; html: string; summary?: string }[];
}

/** Audits the current view, appending any violations to `found`. */
async function audit(page: Page, view: string, found: ViewViolation[]) {
  await page.waitForTimeout(400);
  // NOTE: .options() replaces AxeBuilder's stored options, so runOnly must
  // be repeated here or .withTags() is silently dropped and best-practice
  // rules run too.
  const results = await new AxeBuilder({ page })
    .options({
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
      resultTypes: ['violations'],
    })
    .analyze();
  for (const v of results.violations) {
    found.push({
      view, rule: v.id, impact: v.impact, help: v.help,
      nodes: v.nodes.map((n) => ({
        target: n.target, html: n.html.slice(0, 300),
        summary: n.failureSummary?.slice(0, 500),
      })),
    });
  }
}

test.describe('LOOP Accessibility Standards (Axe)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('login and signup flows satisfy core WCAG accessibility standards', async ({ page }) => {
    test.setTimeout(120000); // axe is CPU-heavy on shared runners
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');

    // 1. Audit Auth Login view
    const loginA11y = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();

    expect(loginA11y.violations).toEqual([]);

    // 2. Audit Sign Up toggle view
    const signUpToggle = page.getByRole('button', { name: /new to loop\? sign up/i });
    await signUpToggle.click();

    const signUpA11y = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();

    expect(signUpA11y.violations).toEqual([]);
  });

  // color-contrast is enabled for every audit in this file.
  test('signed-in home feed (with a ride card) has no axe violations', async ({ page }) => {
    test.setTimeout(120000);
    await signIn(page, 'dark');

    // Ride card is keyboard-operable: focusable button semantics.
    const card = page.getByRole('button', { name: /Ride from VIT-AP Campus to Vijayawada Railway Station/i });
    await expect(card).toBeVisible({ timeout: 10000 });
    await card.focus();
    await expect(card).toBeFocused();

    const homeA11y = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();
    expect(homeA11y.violations).toEqual([]);
  });

  for (const theme of ['dark', 'light', 'paper'] as const) {
    test(`signed-in views have no axe violations (${theme} theme)`, async ({ page }) => {
      test.setTimeout(300000);
      const found: ViewViolation[] = [];
      await signIn(page, theme);

      // Home feed with a joined ride card.
      const card = page.getByRole('button', { name: /Ride from VIT-AP Campus to Vijayawada Railway Station/i });
      await expect(card).toBeVisible({ timeout: 10000 });
      await audit(page, 'home', found);

      // Create view (complete the first-time profile prompt if it appears,
      // auditing it as its own view first).
      await page.getByRole('button', { name: /create tab/i }).click();
      const completeProfileHeading = page.getByRole('heading', { name: /complete profile/i });
      if (await completeProfileHeading.isVisible().catch(() => false)) {
        await audit(page, 'complete-profile-prompt', found);
        await page.getByPlaceholder(/your name/i).fill('E2E Student');
        await page.getByPlaceholder(/e\.g\. 24MIC7119/i).fill('24MIC7130');
        await page.getByRole('button', { name: /^male$/i }).click();
        await page.getByRole('button', { name: /save & continue/i }).click();
      }
      await expect(page.getByPlaceholder('Where from?')).toBeVisible({ timeout: 10000 });
      await audit(page, 'create', found);

      // Common-place picker sheet (app-styled, not a native select):
      // exactly the 10 common places plus Other, axe-clean, Esc closes.
      await page.getByRole('button', { name: 'Destination common places' }).click();
      await expect(page.getByRole('dialog', { name: 'Destination common places' }))
        .toBeVisible({ timeout: 10000 });
      await expect(page.getByRole('option')).toHaveCount(11);
      await audit(page, 'common-place-picker', found);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Destination common places' }))
        .toBeHidden({ timeout: 10000 });

      // Chat list with the joined ride, then the chat room itself.
      await page.getByRole('button', { name: /chat tab/i }).click();
      await expect(page.getByRole('heading', { name: /^chats$/i })).toBeVisible({ timeout: 10000 });
      const chatRow = page.getByRole('button', { name: /Vijayawada Railway Station/i }).first();
      await expect(chatRow).toBeVisible({ timeout: 10000 });
      await audit(page, 'chat-list', found);
      await chatRow.click();
      await expect(page.getByText('Meet at the main gate in 10 minutes.')).toBeVisible({ timeout: 10000 });
      await audit(page, 'chat-room', found);

      // SOS modal, opened from the chat header ("SOS help" button).
      await page.getByRole('button', { name: /sos help/i }).first().click();
      await expect(page.getByRole('dialog', { name: /emergency sos/i })).toBeVisible({ timeout: 10000 });
      await audit(page, 'sos-modal', found);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: /emergency sos/i })).toBeHidden({ timeout: 10000 });

      // Back to the chat list (bottom nav is hidden inside a chat room),
      // then the profile view.
      await page.getByRole('button', { name: /go back/i }).click();
      await expect(page.getByRole('heading', { name: /^chats$/i })).toBeVisible({ timeout: 10000 });
      await page.getByRole('button', { name: /profile tab/i }).click();
      await expect(page.getByText('E2E Student').first()).toBeVisible({ timeout: 10000 });
      await audit(page, 'profile', found);

      // User guide from the gear Settings menu (top rows), axe-clean,
      // Esc closes.
      await page.getByRole('button', { name: /open settings menu/i }).click();
      await expect(page.getByRole('dialog', { name: /settings/i })).toBeVisible({ timeout: 10000 });
      await audit(page, 'gear-settings', found);
      await page.getByRole('button', { name: /open the user guide/i }).click();
      await expect(page.getByRole('dialog', { name: /how loop works/i }))
        .toBeVisible({ timeout: 10000 });
      await audit(page, 'user-guide', found);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: /how loop works/i }))
        .toBeHidden({ timeout: 10000 });

      // Ride details, opened from the home card.
      await page.getByRole('button', { name: /home tab/i }).click();
      await expect(card).toBeVisible({ timeout: 10000 });
      await card.click();
      await expect(page.getByRole('button', { name: /emergency sos/i }).first())
        .toBeVisible({ timeout: 10000 });
      // WhatsApp share: wa.me link with the invite, no phone number.
      const waLink = page.getByRole('link', { name: /share this ride on whatsapp/i });
      await expect(waLink).toBeVisible({ timeout: 10000 });
      expect(await waLink.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/\?text=/);
      await audit(page, 'ride-details', found);

      expect(found, JSON.stringify(found, null, 2)).toEqual([]);
    });
  }
});
