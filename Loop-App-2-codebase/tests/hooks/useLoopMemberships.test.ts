import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useLoopMemberships } from '@/lib/hooks/useLoopMemberships';
import type { Session } from '@supabase/supabase-js';
import type { Loop, Profile } from '@/lib/types';

const db = vi.hoisted(() => ({
  insertResult: { data: null as unknown, error: null as unknown },
  deleteResult: { data: null as unknown, error: null as unknown },
  banned: false,
  insertCalls: 0,
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn().mockImplementation(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
          })),
          then: (resolve: (v: unknown) => void) => {
            if (table === 'loop_members') {
              return Promise.resolve({ data: [{ loop_id: 'loop-joined-1' }], error: null }).then(resolve);
            }
            if (table === 'loops') {
              return Promise.resolve({ data: [{ id: 'loop-created-1' }], error: null }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        })),
      })),
      insert: vi.fn(() => {
        db.insertCalls += 1;
        return Promise.resolve(db.insertResult);
      }),
      delete: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve(db.deleteResult)),
        })),
      })),
    })),
    rpc: vi.fn().mockImplementation((fn: string) =>
      fn === 'is_banned_from_loop'
        ? Promise.resolve({ data: db.banned, error: null })
        : Promise.resolve({ data: [], error: null })
    ),
    channel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn().mockReturnThis(),
    })),
    removeChannel: vi.fn(),
  },
}));

vi.mock('@/components/ui/NativeToast', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const dispatchMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/trust', () => ({
  dispatchNotificationPushes: dispatchMock,
}));

const mockSession: Session = {
  access_token: 'fake',
  refresh_token: 'fake',
  expires_in: 3600,
  token_type: 'bearer',
  user: {
    id: 'user-hook-1',
    email: 'sanjay.24mic7130@vitapstudent.ac.in',
    aud: 'authenticated',
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  },
};

const mockProfile: Profile = {
  display_name: 'Sanjay Kamal',
  theme: 'dark',
  reg_no: '24MIC7130',
  gender: 'male',
};

const mockLoop: Loop = {
  id: 'loop-target-1',
  creator_id: 'other-user',
  start_point: 'Campus',
  destination: 'Vijayawada',
  departure_time: new Date(Date.now() + 3600000).toISOString(),
  participants_limit: 4,
  member_count: 1,
  status: 'open',
  vehicle_type: 'car',
  is_female_only: false,
  purpose: 'general',
  created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 4 * 3600000).toISOString(),
};


function renderMemberships(overrides: Record<string, unknown> = {}) {
  const props = {
    session: mockSession,
    profile: mockProfile,
    setView: vi.fn(),
    selectedLoop: null,
    setSelectedLoop: vi.fn(),
    setActiveLoops: vi.fn(),
    setChatSource: vi.fn(),
    setShowGenderSelect: vi.fn(),
    setPendingAction: vi.fn(),
    fetchLoops: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { ...renderHook(() => useLoopMemberships(props)), props };
}

describe('useLoopMemberships Hook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    db.insertResult = { data: null, error: null };
    db.deleteResult = { data: null, error: null };
    db.banned = false;
    db.insertCalls = 0;
  });

  it('initializes with empty joined and created lists when no cache exists', () => {
    const { result } = renderHook(() =>
      useLoopMemberships({
        session: mockSession,
        profile: mockProfile,
        setView: vi.fn(),
        selectedLoop: null,
        setSelectedLoop: vi.fn(),
        setActiveLoops: vi.fn(),
        setChatSource: vi.fn(),
        setShowGenderSelect: vi.fn(),
        setPendingAction: vi.fn(),
        fetchLoops: vi.fn().mockResolvedValue(undefined),
      })
    );

    expect(result.current.userJoinedLoops).toEqual([]);
    expect(result.current.userLoops).toEqual([]);
    expect(result.current.isJoining).toBe(false);
    expect(result.current.isDeleting).toBe(false);
  });

  it('fetches memberships and updates userJoinedLoops and userLoops', async () => {
    const { result } = renderHook(() =>
      useLoopMemberships({
        session: mockSession,
        profile: mockProfile,
        setView: vi.fn(),
        selectedLoop: null,
        setSelectedLoop: vi.fn(),
        setActiveLoops: vi.fn(),
        setChatSource: vi.fn(),
        setShowGenderSelect: vi.fn(),
        setPendingAction: vi.fn(),
        fetchLoops: vi.fn().mockResolvedValue(undefined),
      })
    );

    await act(async () => {
      await result.current.fetchUserMemberships(true);
    });

    expect(result.current.userJoinedLoops).toContain('loop-joined-1');
    expect(result.current.userLoops).toContain('loop-created-1');
  });

  it('prompts profile completion if user tries to join with incomplete profile', async () => {
    const setShowGenderSelect = vi.fn();
    const setPendingAction = vi.fn();

    const { result } = renderHook(() =>
      useLoopMemberships({
        session: mockSession,
        profile: { display_name: '', theme: 'dark', reg_no: '', gender: null },
        setView: vi.fn(),
        selectedLoop: null,
        setSelectedLoop: vi.fn(),
        setActiveLoops: vi.fn(),
        setChatSource: vi.fn(),
        setShowGenderSelect,
        setPendingAction,
        fetchLoops: vi.fn().mockResolvedValue(undefined),
      })
    );

    await act(async () => {
      await result.current.joinLoop(mockLoop);
    });

    expect(setPendingAction).toHaveBeenCalledWith({ type: 'join', data: mockLoop });
    expect(setShowGenderSelect).toHaveBeenCalledWith(true);
  });

  it('does not hard-block join on a stale local full count; server decides', async () => {
    const { toast } = await import('@/components/ui/NativeToast');
    const { result, props } = renderMemberships();
    const staleFull = { ...mockLoop, member_count: 4, participants_limit: 4 };

    await act(async () => {
      await result.current.joinLoop(staleFull);
    });

    expect(db.insertCalls).toBe(1); // attempted despite local count == limit
    expect(toast.success).toHaveBeenCalledWith('Joined loop!');
    expect(props.setView).toHaveBeenCalledWith('chat');
    // No optimistic count bump: selected loop keeps the server-known count.
    expect(props.setSelectedLoop).toHaveBeenCalledWith(
      expect.objectContaining({ member_count: 4 })
    );
  });

  it('surfaces the DB full rejection honestly', async () => {
    const { toast } = await import('@/components/ui/NativeToast');
    db.insertResult = { data: null, error: { code: 'P0001', message: 'This loop is already full' } };
    const { result } = renderMemberships();

    await act(async () => {
      await result.current.joinLoop(mockLoop);
    });

    expect(toast.error).toHaveBeenCalledWith('This ride is full — all seats are taken.');
  });

  it('maps a banned rejoin (generic RLS error) via the ban probe', async () => {
    const { toast } = await import('@/components/ui/NativeToast');
    db.insertResult = {
      data: null,
      error: { code: '42501', message: 'new row violates row-level security policy for table "loop_members"' },
    };
    db.banned = true;
    const { result } = renderMemberships();

    await act(async () => {
      await result.current.joinLoop(mockLoop);
    });

    expect(toast.error).toHaveBeenCalledWith(
      'You were removed from this ride by the host and cannot rejoin it.'
    );
  });

  it('leaving kicks the notification dispatch so a waitlist offer is announced', async () => {
    dispatchMock.mockClear();
    db.deleteResult = { data: null, error: null };
    const { result } = renderMemberships();

    await act(async () => {
      await result.current.leaveLoop('loop-target-1');
    });

    expect(dispatchMock).toHaveBeenCalledWith(mockSession.access_token);
  });

  it('leave failure does not toast success or drop membership', async () => {
    const { toast } = await import('@/components/ui/NativeToast');
    db.deleteResult = { data: null, error: { message: 'boom' } };
    const { result, props } = renderMemberships();

    await act(async () => {
      await result.current.leaveLoop('loop-target-1');
    });

    expect(toast.error).toHaveBeenCalledWith('Failed to leave loop');
    expect(toast.success).not.toHaveBeenCalledWith('Left loop');
    expect(props.setView).not.toHaveBeenCalledWith('home');
  });
});
