import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import ProfileView, { extractOwnAvatarObjectPath } from '@/components/sections/ProfileView';

const mockUseLoop = vi.fn();

vi.mock('@/lib/LoopContext', () => ({
  useLoop: () => mockUseLoop(),
}));

vi.mock('@/components/ui/NativeToast', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

const profileMocks = vi.hoisted(() => ({
  notifOn: false,
  unsubscribe: vi.fn(),
  storageRemove: vi.fn(),
}));

vi.mock('@/lib/notifications', () => ({
  getNotificationPermission: vi.fn(() => 'granted'),
  getNotificationState: vi.fn(async () => ({ enabled: profileMocks.notifOn })),
  setNotificationEnabled: vi.fn(),
  requestNotificationPermission: vi.fn(async () => ({ granted: true })),
  subscribeToPushNotifications: vi.fn(async () => ({ success: true })),
  unsubscribeFromPushNotifications: (...args: any[]) => profileMocks.unsubscribe(...args),
  sendLocalNotification: vi.fn(async () => true),
}));

vi.mock('@/lib/imageOptimization', () => ({
  compressAvatarImage: vi.fn(async () => ({
    file: new File(['x'], 'avatar.webp', { type: 'image/webp' }),
    previewUrl: 'blob:preview',
    fileExt: 'webp',
    contentType: 'image/webp',
  })),
  preloadAvatars: vi.fn(),
  avatarLoadedCache: new Set<string>(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: 'fake-token' } },
      }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
    storage: {
      from: vi.fn(() => ({
        upload: vi.fn().mockResolvedValue({ data: {}, error: null }),
        getPublicUrl: vi.fn().mockReturnValue({
          data: {
            publicUrl:
              'https://mock.supabase.co/storage/v1/object/public/avatars/user-1-999.webp',
          },
        }),
        createSignedUrls: vi.fn().mockImplementation(async (paths: string[]) => ({
          data: paths.map((path) => ({
            path,
            signedUrl: `https://mock.supabase.co/storage/v1/object/sign/avatars/${path}`,
            error: null,
          })),
          error: null,
        })),
        remove: (...args: any[]) => profileMocks.storageRemove(...args),
      })),
    },
  },
}));

const defaultContext = {
  session: { user: { id: 'user-1', email: 'sanjay.24mic7130@vitapstudent.ac.in' } },
  profile: {
    display_name: 'Sanjay Kamal S',
    reg_no: '24MIC7130',
    gender: 'male',
    bio: 'CS Student',
    phone_number: '9876543210',
    is_student_verified: true,
    avatar_url: null,
  },
  updateProfile: vi.fn().mockResolvedValue(true),
  activeLoops: [] as any[],
  userJoinedLoops: [] as string[],
  handleSignOut: vi.fn(),
  setView: vi.fn(),
  toggleTheme: vi.fn(),
  theme: {
    isDark: true,
    bg: 'bg-black',
    text: 'text-white',
    border: 'border-white/10',
    cardBg: 'bg-zinc-900',
    mutedText: 'text-zinc-400',
  },
};

describe('ProfileView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    profileMocks.notifOn = false;
    profileMocks.unsubscribe.mockResolvedValue({ success: true, stillSubscribed: false });
    profileMocks.storageRemove.mockResolvedValue({ data: [], error: null });
    mockUseLoop.mockReturnValue(defaultContext);
  });

  it('renders user details, verified tick, email, and grouped phone', () => {
    render(<ProfileView />);

    expect(screen.getByText('Sanjay Kamal S')).toBeInTheDocument();
    expect(screen.getByText('24MIC7130')).toBeInTheDocument();
    expect(screen.getByText('sanjay.24mic7130@vitapstudent.ac.in')).toBeInTheDocument();
    expect(screen.getByText('+91 98765 43210')).toBeInTheDocument();
    // Badge has no literal quotes; avatar initials match the name
    // (Sanjay Kamal S -> SS), not the first two letters of one word.
    expect(screen.queryByText('Institutional email')).not.toBeInTheDocument();
    expect(screen.getByTitle('College email verified')).toBeInTheDocument();
    expect(screen.getByText('SS')).toBeInTheDocument();
    // Download my data moved to the gear Settings menu (AppHeader);
    // it must not duplicate in the profile card.
    expect(
      screen.queryByRole('button', { name: /download my data/i })
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/JSON of your own data: profile/i)).not.toBeInTheDocument();
    expect(screen.getByText('CS Student')).toBeInTheDocument(); // bio text
  });

  it('allows switching gender to female', () => {
    render(<ProfileView />);

    const femaleBtn = screen.getByRole('button', { name: 'Female' });
    fireEvent.click(femaleBtn);

    expect(defaultContext.updateProfile).toHaveBeenCalledWith({ gender: 'female' });
  });

  it('enters edit profile mode and saves changes', async () => {
    render(<ProfileView />);

    const editBtn = screen.getByRole('button', { name: /edit profile/i });
    fireEvent.click(editBtn);

    expect(screen.getByText('Edit Details')).toBeInTheDocument();

    const nameInput = screen.getByDisplayValue('Sanjay Kamal S');
    fireEvent.change(nameInput, { target: { value: 'Sanjay K' } });

    const saveBtn = screen.getAllByRole('button', { name: /save/i })[0];
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(defaultContext.updateProfile).toHaveBeenCalledWith({
        display_name: 'Sanjay K',
        reg_no: '24MIC7130',
        bio: 'CS Student',
        phone_number: '9876543210',
      });
    });
  });

  it('triggers handleSignOut on Sign Out click', () => {
    render(<ProfileView />);

    const signOutBtn = screen.getByRole('button', { name: /sign out/i });
    fireEvent.click(signOutBtn);

    expect(defaultContext.handleSignOut).toHaveBeenCalledTimes(1);
  });

  it('opens and closes delete account modal', () => {
    render(<ProfileView />);

    const deleteBtn = screen.getByRole('button', { name: /delete account/i });
    fireEvent.click(deleteBtn);

    expect(screen.getByText('Delete Account?')).toBeInTheDocument();

    const cancelBtn = screen.getByRole('button', { name: /cancel/i });
    fireEvent.click(cancelBtn);

    expect(screen.queryByText('Delete Account?')).not.toBeInTheDocument();
  });

  it('extractOwnAvatarObjectPath only accepts own-prefix avatars-bucket URLs', () => {
    const base = 'https://mock.supabase.co/storage/v1/object/public/avatars/';
    expect(extractOwnAvatarObjectPath(`${base}user-1-123.webp`, 'user-1')).toBe('user-1-123.webp');
    expect(extractOwnAvatarObjectPath(`${base}user-1/pic.webp`, 'user-1')).toBe('user-1/pic.webp');
    expect(extractOwnAvatarObjectPath(`${base}user-2-123.webp`, 'user-1')).toBeNull();
    expect(extractOwnAvatarObjectPath('https://example.com/avatar.webp', 'user-1')).toBeNull();
    expect(extractOwnAvatarObjectPath(null, 'user-1')).toBeNull();
    // Bare object path (20261119 storage shape), own prefix only.
    const uid = '11111111-2222-3333-4444-555555555555';
    expect(extractOwnAvatarObjectPath(`${uid}-1712345678901.webp`, uid)).toBe(
      `${uid}-1712345678901.webp`
    );
    expect(
      extractOwnAvatarObjectPath('99999999-8888-7777-6666-555555555555-1712345678901.webp', uid)
    ).toBeNull();
  });

  it('replacing the avatar deletes the old object via the Storage API', async () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      profile: {
        ...defaultContext.profile,
        avatar_url:
          'https://mock.supabase.co/storage/v1/object/public/avatars/user-1-111.webp',
      },
    });
    const { container } = render(<ProfileView />);

    fireEvent.click(screen.getByRole('button', { name: /edit profile/i }));
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    fireEvent.change(fileInput, {
      target: { files: [new File(['x'], 'photo.jpg', { type: 'image/jpeg' })] },
    });

    await waitFor(() => {
      // Private bucket: the bare object path is stored, not a public URL.
      expect(defaultContext.updateProfile).toHaveBeenCalledWith({
        avatar_url: expect.stringMatching(/^user-1-\d+\.webp$/),
      });
      expect(profileMocks.storageRemove).toHaveBeenCalledWith(['user-1-111.webp']);
    });
  });

  it('hides the read-only details card while editing (no duplicate block)', () => {
    render(<ProfileView />);
    expect(screen.getByRole('button', { name: 'Female' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /edit profile/i }));
    expect(screen.getByText('Edit Details')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Female' })).not.toBeInTheDocument();
    expect(screen.queryByText('+91 98765 43210')).not.toBeInTheDocument();
  });

  it('locks gender while in an active female-only ride', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      profile: { ...defaultContext.profile, gender: 'female' },
      activeLoops: [
        {
          id: 'loop-1',
          creator_id: 'someone-else',
          is_female_only: true,
          status: 'open',
        },
      ],
      userJoinedLoops: ['loop-1'],
    });
    render(<ProfileView />);

    const maleBtn = screen.getByRole('button', { name: 'Male' });
    expect(maleBtn).toBeDisabled();
    expect(screen.getByText(/Locked while you're in an active female-only ride/i)).toBeInTheDocument();
    fireEvent.click(maleBtn);
    expect(defaultContext.updateProfile).not.toHaveBeenCalledWith({ gender: 'male' });
  });

  it('gender stays editable when the female-only ride is not joined/active', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      profile: { ...defaultContext.profile, gender: 'female' },
      activeLoops: [
        {
          id: 'loop-1',
          creator_id: 'someone-else',
          is_female_only: true,
          status: 'open',
        },
      ],
      userJoinedLoops: [],
    });
    render(<ProfileView />);
    expect(screen.getByRole('button', { name: 'Male' })).not.toBeDisabled();
  });

  it('gender is Male/Female only; settings rows stay reachable without description clutter', () => {
    render(<ProfileView />);

    expect(screen.getByRole('button', { name: 'Male' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Female' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: /prefer not to say/i })).not.toBeInTheDocument();

    // Card features reachable here; guide + download live in the
    // gear Settings menu instead (owner correction).
    const settings = screen.getByRole('region', { name: /profile settings/i });
    expect(settings).toContainElement(screen.getByRole('button', { name: /my rides/i }));
    expect(settings).toContainElement(screen.getByRole('button', { name: /trusted drivers/i }));
    expect(settings).toContainElement(
      screen.getByRole('button', { name: /open expected campus fares/i })
    );
    expect(settings).toContainElement(screen.getByText('Blocked people'));
    expect(settings).toContainElement(screen.getByText('None'));
    expect(screen.queryByRole('button', { name: /download my data/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /how loop works/i })).not.toBeInTheDocument();
    expect(settings).toContainElement(screen.getByRole('switch', { name: /enable notifications/i }));
    // No big visible descriptions under the rows.
    expect(screen.queryByText(/best-effort pushes:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/what loop members usually pay/i)).not.toBeInTheDocument();
    // Secret-blocking note is sr-only now, not a visible paragraph.
    expect(screen.getByText(/you haven't blocked anyone\. blocking is secret/i).className).toContain('sr-only');
  });

  it('phone is one truncating line with a small Remove, like bio', () => {
    render(<ProfileView />);
    // The word "Phone" sits beside the icon (not icon-only).
    const phoneWord = screen.getByText('Phone');
    expect(phoneWord.className).not.toContain('sr-only');
    const number = screen.getByText('+91 98765 43210');
    expect(number.className).toContain('truncate');
    expect(screen.getByRole('button', { name: /remove phone number/i })).toBeInTheDocument();
    expect(screen.queryByText('For WhatsApp & calls when shared')).not.toBeInTheDocument();
  });

  it('legacy prefer-not-to-say displays gracefully and saving does not force a gender', async () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      profile: { ...defaultContext.profile, gender: 'unspecified' },
    });
    render(<ProfileView />);

    expect(screen.getByRole('button', { name: 'Male' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Female' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: /prefer not to say/i })).not.toBeInTheDocument();
    expect(screen.getByText(/currently: prefer not to say/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /edit profile/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /save/i })[0]);
    await waitFor(() => expect(defaultContext.updateProfile).toHaveBeenCalled());
    const saved = defaultContext.updateProfile.mock.calls.at(-1)?.[0];
    expect(saved).not.toHaveProperty('gender');
  });

  it('toggle-off failure keeps notifications ON instead of lying', async () => {
    profileMocks.notifOn = true;
    profileMocks.unsubscribe.mockResolvedValue({
      success: false,
      error: 'unsubscribe_refused',
      stillSubscribed: true,
    });
    render(<ProfileView />);

    const toggle = await screen.findByRole('switch', { name: /enable notifications/i });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(toggle);

    await waitFor(() => expect(profileMocks.unsubscribe).toHaveBeenCalledWith('user-1'));
    // Still ON: the device is still subscribed.
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });
});
