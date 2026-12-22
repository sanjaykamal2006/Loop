import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import RideDetailsView, { RIDE_DETAILS_POLL_MS, RIDE_DETAILS_POLL_JITTER_MS } from '@/components/sections/RideDetailsView';
import { supabase } from '@/lib/supabase';
import type { Loop } from '@/lib/types';

const mockUseLoop = vi.fn();

vi.mock('@/lib/LoopContext', () => ({
  useLoop: () => mockUseLoop(),
}));

const db = vi.hoisted(() => ({
  members: [
    {
      user_id: 'user-creator',
      profiles: { display_name: 'Creator Student', reg_no: '24BCI0001', gender: 'male' },
    },
    {
      user_id: 'passenger-1',
      profiles: { display_name: 'Passenger One', reg_no: '24BCI0002', gender: 'female' },
    },
  ] as unknown[],
  banned: [] as unknown[],
  deleteRows: [{ user_id: 'passenger-1' }] as unknown[],
  fareRows: [{ id: 'loop-100' }] as unknown[],
  loopRow: null as unknown,
}));

vi.mock('@/components/ui/NativeToast', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => {
          const result = {
            data: table === 'loop_bans' ? db.banned : db.members,
            error: null,
          };
          return {
            ...result,
            maybeSingle: vi.fn(() =>
              Promise.resolve({ data: db.loopRow, error: null })
            ),
            then: (resolve: any) => Promise.resolve(result).then(resolve),
          };
        }),
      })),
      delete: vi.fn(() => ({
        match: vi.fn(() => ({
          select: vi.fn(() => Promise.resolve({ data: db.deleteRows, error: null })),
        })),
      })),
      update: vi.fn(() => ({
        eq: vi.fn(() => ({
          select: vi.fn(() => Promise.resolve({ data: db.fareRows, error: null })),
        })),
      })),
    })),
    channel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn().mockReturnThis(),
    })),
    removeChannel: vi.fn(),
    // Display RPCs (20261119): roster + banned display fields.
    rpc: vi.fn(async (name: string, args: any) => {
      if (name === 'get_loop_roster') {
        return {
          data: (db.members as any[]).map((m) => ({
            user_id: m.user_id,
            display_name: m.profiles?.display_name ?? null,
            avatar_url: m.profiles?.avatar_url ?? null,
            is_student_verified: m.profiles?.is_student_verified ?? null,
            reg_no: m.profiles?.reg_no ?? null,
            gender: m.profiles?.gender ?? null,
            bio: m.profiles?.bio ?? null,
            joined_at: null,
          })),
          error: null,
        };
      }
      if (name === 'get_display_profiles') {
        return {
          data: (args.p_ids as string[]).map((id) => {
            const banned = (db.banned as any[]).find((b) => b.user_id === id);
            return {
              id,
              display_name: banned?.profiles?.display_name ?? 'Member',
              avatar_url: banned?.profiles?.avatar_url ?? null,
              is_student_verified: null,
            };
          }),
          error: null,
        };
      }
      return { data: [], error: null };
    }),
  },
}));

const mockLoop: Loop = {
  id: 'loop-100',
  creator_id: 'user-creator',
  start_point: 'Main Block',
  destination: 'Vijayawada Railway Station',
  departure_time: new Date(Date.now() + 7200000).toISOString(),
  participants_limit: 4,
  member_count: 2,
  status: 'open',
  vehicle_type: 'car',
  is_female_only: false,
  purpose: 'general',
  created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 4 * 3600000).toISOString(),
};

const defaultContext = {
  session: { user: { id: 'user-creator' } },
  profile: { display_name: 'Creator Student', reg_no: '24BCI0001', gender: 'male' },
  selectedLoop: mockLoop,
  userJoinedLoops: ['loop-100'],
  userLoops: ['loop-100'],
  joinLoop: vi.fn(),
  deleteLoop: vi.fn(),
  leaveLoop: vi.fn(),
  isJoining: false,
  isDeleting: false,
  setSelectedLoop: vi.fn(),
  setView: vi.fn(),
  fetchLoops: vi.fn(),
  setChatSource: vi.fn(),
  setCreatePrefill: vi.fn(),
  triggerSos: vi.fn(),
  emergencyContacts: [],
  setShowTermsModal: vi.fn(),
  theme: {
    isDark: true,
    bg: 'bg-black',
    text: 'text-white',
    border: 'border-white/10',
    cardBg: 'bg-zinc-900',
    mutedText: 'text-zinc-400',
  },
};

describe('RideDetailsView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.banned = [];
    db.deleteRows = [{ user_id: 'passenger-1' }];
    db.fareRows = [{ id: 'loop-100' }];
    db.loopRow = { ...mockLoop };
    mockUseLoop.mockReturnValue(defaultContext);
  });

  it('renders route destination and schedule details', async () => {
    await act(async () => {
      render(<RideDetailsView />);
    });

    expect(screen.getByText('Vijayawada Railway Station')).toBeInTheDocument();
    expect(screen.getByText('Fare Splitter')).toBeInTheDocument();
  });

  it('renders chat and host actions when current user is loop creator', async () => {
    await act(async () => {
      render(<RideDetailsView />);
    });

    const openChatBtn = screen.getByRole('button', { name: /open chat/i });
    expect(openChatBtn).toBeInTheDocument();

    fireEvent.click(openChatBtn);
    expect(defaultContext.setChatSource).toHaveBeenCalledWith('ride-details');
    expect(defaultContext.setView).toHaveBeenCalledWith('chat');
  });

  it('allows creator to cancel ride via confirmation dialog', async () => {
    await act(async () => {
      render(<RideDetailsView />);
    });

    const deleteBtn = screen.getByRole('button', { name: /cancel ride/i });
    expect(deleteBtn).toBeInTheDocument();
    fireEvent.click(deleteBtn);

    const confirmBtn = screen.getByRole('button', { name: /yes, cancel ride/i });
    expect(confirmBtn).toBeInTheDocument();
    fireEvent.click(confirmBtn);

    expect(defaultContext.deleteLoop).toHaveBeenCalledWith('loop-100');
  });

  it('renders Join button when current user is not a member or host', async () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      session: { user: { id: 'other-user-999' } },
      userJoinedLoops: [],
      userLoops: [],
    });

    await act(async () => {
      render(<RideDetailsView />);
    });

    const joinBtn = screen.getByRole('button', { name: /join loop/i });
    expect(joinBtn).toBeInTheDocument();

    fireEvent.click(joinBtn);
    expect(defaultContext.joinLoop).toHaveBeenCalledWith(mockLoop);
  });

  it('renders Leave button when user is a joined passenger and handles leaving', async () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      session: { user: { id: 'passenger-user-2' } },
      userJoinedLoops: ['loop-100'],
      userLoops: [],
    });

    await act(async () => {
      render(<RideDetailsView />);
    });

    const leaveBtn = screen.getByRole('button', { name: /leave loop/i });
    expect(leaveBtn).toBeInTheDocument();

    fireEvent.click(leaveBtn);
    expect(defaultContext.leaveLoop).toHaveBeenCalledWith('loop-100');
  });

  it('allows host to plan return ride', async () => {
    await act(async () => {
      render(<RideDetailsView />);
    });

    const planReturnBtn = screen.getByRole('button', { name: /plan return ride/i });
    expect(planReturnBtn).toBeInTheDocument();

    fireEvent.click(planReturnBtn);
    expect(defaultContext.setCreatePrefill).toHaveBeenCalled();
    expect(defaultContext.setView).toHaveBeenCalledWith('create');
  });

  it('started ride is in progress, not completed: chat/cancel/fare stay available', async () => {
    const started = {
      ...mockLoop,
      departure_time: new Date(Date.now() - 3600000).toISOString(),
      expires_at: new Date(Date.now() + 4 * 3600000).toISOString(),
    };
    mockUseLoop.mockReturnValue({ ...defaultContext, selectedLoop: started });
    await act(async () => {
      render(<RideDetailsView />);
    });

    expect(screen.getByText('Ride in progress')).toBeInTheDocument();
    expect(screen.queryByText('Ride Completed')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open chat/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel ride/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /set fare/i })).toBeInTheDocument();
  });

  it('cancelled ride offers read-only chat entry to members', async () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      selectedLoop: { ...mockLoop, status: 'cancelled' },
    });
    await act(async () => {
      render(<RideDetailsView />);
    });

    const chatBtn = screen.getByRole('button', { name: /view chat \(read-only\)/i });
    fireEvent.click(chatBtn);
    expect(defaultContext.setView).toHaveBeenCalledWith('chat');
  });

  it('removing a member requires ban-disclosing confirmation, then toasts removed+banned', async () => {
    const { toast } = await import('@/components/ui/NativeToast');
    await act(async () => {
      render(<RideDetailsView />);
    });

    const removeBtn = await screen.findByRole('button', { name: /remove passenger one/i });
    fireEvent.click(removeBtn);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(/cannot rejoin this ride unless you unban/i)).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /remove & ban/i }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Member removed and banned — they cannot rejoin this ride.'
      )
    );
  });

  it('host sees banned members with an Unban action', async () => {
    const { toast } = await import('@/components/ui/NativeToast');
    db.banned = [
      { user_id: 'banned-1', created_at: null, profiles: { display_name: 'Banned Person', avatar_url: null } },
    ];
    await act(async () => {
      render(<RideDetailsView />);
    });

    expect(await screen.findByText('Banned from this ride')).toBeInTheDocument();
    expect(screen.getByText('Banned Person')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /unban banned person/i }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Ban lifted — they can join this ride again.')
    );
  });

  it('fare save that updates 0 rows reports failure', async () => {
    const { toast } = await import('@/components/ui/NativeToast');
    db.fareRows = [];
    await act(async () => {
      render(<RideDetailsView />);
    });

    fireEvent.click(screen.getByRole('button', { name: /set fare/i }));
    fireEvent.change(screen.getByLabelText(/total fare/i), { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: /save fare/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to update fare'));
    expect(toast.success).not.toHaveBeenCalledWith('Fare updated');
  });

  it('shows pickup, host, purpose, vehicle and fare; terms button is honestly labelled', async () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      selectedLoop: {
        ...mockLoop,
        purpose: 'Train',
        total_fare: 300,
        creator: { display_name: 'Creator Student' },
      },
    });
    await act(async () => { render(<RideDetailsView />); });
    expect(screen.getByText('Pickup point')).toBeInTheDocument();
    expect(screen.getByText('Main Block')).toBeInTheDocument();
    expect(screen.getByText('Purpose')).toBeInTheDocument();
    expect(screen.getByText('Train')).toBeInTheDocument();
    expect(screen.getByText('Car / Cab')).toBeInTheDocument();
    expect(screen.getByText('₹300 total')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /terms & privacy/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /safety policy/i })).not.toBeInTheDocument();
  });

  it('non-host never sees Edit or Cancel, even with a stale userLoops entry', async () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      session: { user: { id: 'other-user-999' } },
      userJoinedLoops: ['loop-100'],
      userLoops: ['loop-100'],
    });
    await act(async () => { render(<RideDetailsView />); });
    expect(screen.queryByRole('button', { name: /edit ride details/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel ride/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /leave loop/i })).toBeInTheDocument();
  });

  it('host sees Edit and Cancel; cancel confirm explains members are notified', async () => {
    await act(async () => { render(<RideDetailsView />); });
    expect(screen.getByRole('button', { name: /edit ride details/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /cancel ride/i }));
    expect(screen.getByText(/try to push-notify joined members/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /keep ride/i }));
    expect(defaultContext.deleteLoop).not.toHaveBeenCalled();
  });

  it('never opens a realtime channel (chat-only realtime)', async () => {
    await act(async () => {
      render(<RideDetailsView />);
    });
    expect(supabase.channel).not.toHaveBeenCalled();
    expect(RIDE_DETAILS_POLL_MS + RIDE_DETAILS_POLL_JITTER_MS).toBe(30_000);
  });

  it('polls roster + ride row: new member and host cancel appear in one tick', async () => {
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(<RideDetailsView />);
      });
      expect(screen.queryByText('New Joiner')).not.toBeInTheDocument();

      db.members = [
        ...db.members,
        {
          user_id: 'passenger-2',
          profiles: { display_name: 'New Joiner', reg_no: '24BCI0003', gender: 'female' },
        },
      ];
      db.loopRow = { ...mockLoop, status: 'cancelled' };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(screen.getByText('New Joiner')).toBeInTheDocument();
      expect(defaultContext.setSelectedLoop).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'loop-100', status: 'cancelled' })
      );
    } finally {
      db.members = db.members.slice(0, 2);
      vi.useRealTimers();
    }
  });

  it('poll clears the selection when the ride row is gone (deleted)', async () => {
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(<RideDetailsView />);
      });
      db.loopRow = null;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(defaultContext.setSelectedLoop).toHaveBeenCalledWith(null);
    } finally {
      vi.useRealTimers();
    }
  });
});
