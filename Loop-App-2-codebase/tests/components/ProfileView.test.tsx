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
        createSignedUrl: vi.fn().mockResolvedValue({
          data: { signedUrl: 'https://mock.supabase.co/storage/v1/object/sign/avatars/x?token=t' },
          error: null,
        }),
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

  it('renders user details, student tag, email, and WhatsApp info', () => {
    render(<ProfileView />);

    expect(screen.getByText('Sanjay Kamal S')).toBeInTheDocument();
    expect(screen.getByText('24MIC7130')).toBeInTheDocument();
    expect(screen.getByText('sanjay.24mic7130@vitapstudent.ac.in')).toBeInTheDocument();
    expect(screen.getByText('+91 9876543210')).toBeInTheDocument();
    expect(screen.getByText('CS Student')).toBeInTheDocument();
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

    const saveBtn = screen.getByRole('button', { name: /save/i });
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
