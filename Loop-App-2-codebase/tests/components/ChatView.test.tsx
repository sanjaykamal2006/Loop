import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatView from '@/components/sections/ChatView';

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

const mockChannel = {
  on: vi.fn().mockReturnThis(),
  subscribe: vi.fn().mockReturnThis(),
};

vi.mock('@/lib/supabase', () => {
  const createQueryChain = (): any => {
    const chain: any = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      in: vi.fn(() => Promise.resolve({ data: [], error: null })),
      order: vi.fn(() => chain),
      limit: vi.fn(() => Promise.resolve({ data: [], error: null })),
      maybeSingle: vi.fn(() => Promise.resolve({ data: null, error: null })),
      single: vi.fn(() =>
        Promise.resolve({
          data: {
            id: 'msg-1',
            loop_id: 'loop-1',
            user_id: 'user-1',
            content: 'test',
            created_at: new Date().toISOString(),
            reactions: {},
          },
          error: null,
        })
      ),
      insert: vi.fn(() => chain),
      then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
    };
    return chain;
  };

  return {
    supabase: {
      from: vi.fn(() => createQueryChain()),
      channel: vi.fn(() => mockChannel),
      removeChannel: vi.fn(),
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    },
  };
});

const baseContext = {
  session: { user: { id: 'user-1', email: 'sanjay.24mic7130@vitapstudent.ac.in' } },
  selectedLoop: {
    id: 'loop-1',
    creator_id: 'user-1',
    start_point: 'VIT-AP Main Gate',
    destination: 'Vijayawada Station',
    // Always in the future: hardcoded calendar dates rot the moment the
    // current date passes them (this fixture originally said 2026-10-15).
    departure_time: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    participants_limit: 4,
    member_count: 1,
    status: 'open',
    expires_at: new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString(),
  },
  setSelectedLoop: vi.fn(),
  profile: { display_name: 'Sanjay Kamal S', reg_no: '24MIC7130', gender: 'male', avatar_url: null },
  formatTime: vi.fn((t) => t),
  theme: {
    isDark: true,
    bg: 'bg-black',
    border: 'border-white/10',
    cardBg: 'bg-zinc-900',
    mutedText: 'text-zinc-400',
    text: 'text-white',
  },
  setView: vi.fn(),
  userJoinedLoops: ['loop-1'],
  userLoops: ['loop-1'],
  isJoining: false,
  activeLoops: [],
  triggerSos: vi.fn(),
  emergencyContacts: [],
  isMessageSearchOpen: false,
  setIsMessageSearchOpen: vi.fn(),
  markLoopAsRead: vi.fn(),
};

describe('ChatView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseLoop.mockReturnValue(baseContext);
  });

  it('redirects to home if selectedLoop is null', async () => {
    mockUseLoop.mockReturnValue({
      ...baseContext,
      selectedLoop: null,
    });

    let container: HTMLElement | undefined;
    await act(async () => {
      const rendered = render(<ChatView />);
      container = rendered.container;
    });

    expect(container).toBeEmptyDOMElement();
    expect(baseContext.setView).toHaveBeenCalledWith('home');
  });

  it('renders ChatHeader and ChatComposer for authorized ride host', async () => {
    await act(async () => {
      render(<ChatView />);
    });

    expect(screen.getByPlaceholderText('Message...')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sos/i })).toBeInTheDocument();
  });

  it('allows typing and triggers message sending', async () => {
    await act(async () => {
      render(<ChatView />);
    });

    const input = screen.getByPlaceholderText('Message...');
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Leaving at 6 sharp!' } });
    });
    expect(input).toHaveValue('Leaving at 6 sharp!');

    const form = input.closest('form');
    expect(form).not.toBeNull();
    await act(async () => {
      fireEvent.submit(form!);
    });

    await waitFor(() => {
      expect(input).toHaveValue('');
    });
  });

  it('triggers SOS when SOS header button is pressed', async () => {
    await act(async () => {
      render(<ChatView />);
    });

    const sosBtn = screen.getByRole('button', { name: /sos/i });
    await act(async () => {
      fireEvent.click(sosBtn);
    });

    expect(baseContext.triggerSos).toHaveBeenCalledTimes(1);
  });

  it('marks the loop read on chat entry', async () => {
    await act(async () => {
      render(<ChatView />);
    });
    expect(baseContext.markLoopAsRead).toHaveBeenCalledWith('loop-1');
  });

  it('cancelled ride chat shows read-only banner and disabled composer', async () => {
    mockUseLoop.mockReturnValue({
      ...baseContext,
      selectedLoop: { ...baseContext.selectedLoop, status: 'cancelled' },
    });
    await act(async () => {
      render(<ChatView />);
    });

    expect(screen.getByRole('status')).toHaveTextContent(/cancelled.*chat is closed/i);
    const input = screen.getByPlaceholderText('Chat is read-only');
    expect(input).toBeDisabled();
    expect(screen.getByRole('button', { name: /send message/i })).toBeDisabled();
  });
});

describe('ChatView compact actions + share-location explanation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseLoop.mockReturnValue(baseContext);
  });

  it('SOS, Share location, Invite and info are compact icon buttons, SOS not big/rightmost', async () => {
    await act(async () => { render(<ChatView />); });
    const sos = screen.getByRole('button', { name: /sos help/i });
    const shareLocation = screen.getByRole('button', { name: /^share location$/i });
    const invite = screen.getByRole('button', { name: /invite people/i });
    const info = screen.getByRole('button', { name: /view ride details/i });
    // No big full-width labelled buttons any more: icon buttons keep
    // 44px targets but do not stretch (no flex-1), and only SOS
    // keeps a short visible label.
    for (const btn of [sos, shareLocation, invite, info]) {
      expect(btn.className).toMatch(/min-h-(11|\[44px\])/);
      expect(btn.className).not.toContain('flex-1');
    }
    expect(sos.textContent).toContain('SOS');
    expect(shareLocation.textContent).toBe('');
    expect(invite.textContent).toBe('');
    expect(screen.queryByText('Share location')).not.toBeInTheDocument();
    expect(screen.queryByText('Invite')).not.toBeInTheDocument();
    // SOS is first among the actions; the (i) info button is last.
    const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(sos.compareDocumentPosition(shareLocation) & FOLLOWING).toBeTruthy();
    expect(sos.compareDocumentPosition(info) & FOLLOWING).toBeTruthy();
    expect(invite.compareDocumentPosition(info) & FOLLOWING).toBeTruthy();
  });

  it('explains the location pin before sharing, and only shares on confirm', async () => {
    const getCurrentPosition = vi.fn();
    Object.defineProperty(navigator, 'geolocation', {
      value: { getCurrentPosition }, configurable: true,
    });
    await act(async () => { render(<ChatView />); });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^share location$/i }));
    });
    const dialog = screen.getByRole('dialog', { name: /share your location/i });
    expect(dialog).toHaveTextContent(/one-time GPS pin/i);
    expect(dialog).toHaveTextContent(/does not track you live/i);
    expect(dialog).toHaveTextContent(/everyone in this ride chat/i);
    expect(dialog).toHaveTextContent(/including people who join the ride later/i);
    expect(dialog).toHaveTextContent(/does not expire/i);
    expect(dialog).toHaveTextContent(/delete the pin message later/i);
    expect(getCurrentPosition).not.toHaveBeenCalled();

    // Cancel shares nothing.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^cancel$/i })); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getCurrentPosition).not.toHaveBeenCalled();

    // Confirm is what actually requests the GPS fix.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^share location$/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /share my location/i }));
    });
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('composer is a message box, not a searchbox; disabled send looks disabled', async () => {
    await act(async () => { render(<ChatView />); });
    const input = screen.getByPlaceholderText('Message...');
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();

    // No yellow focus ring/outline classes in the composer.
    expect(input.className).toContain('ring-0');
    expect(input.className).not.toContain('FFC554');
    const send = screen.getByRole('button', { name: /send message/i });
    expect(send.className).not.toContain('outline-[#FFC554]');
    expect(send.className).not.toContain('ring-[#FFC554]');
    expect(send).toBeDisabled();
    expect(send.className).toContain('cursor-not-allowed');
    expect(send.className).toContain('w-11');

    await act(async () => { fireEvent.change(input, { target: { value: 'hi' } }); });
    expect(send).not.toBeDisabled();
    expect(send.className).not.toContain('cursor-not-allowed');
  });
});
