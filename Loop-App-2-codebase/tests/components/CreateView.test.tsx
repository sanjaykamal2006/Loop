import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import CreateView from '@/components/sections/CreateView';
import { toast } from '@/components/ui/NativeToast';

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

const db = vi.hoisted(() => ({
  enrolResult: { data: null as unknown, error: null as unknown },
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn((table: string) => ({
      insert: vi.fn(() =>
        table === 'loop_members'
          ? Promise.resolve(db.enrolResult)
          : {
              select: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({
                  data: { id: 'loop-123', creator_id: 'user-1' },
                  error: null,
                }),
              })),
            }
      ),
    })),
  },
}));

const defaultContext = {
  session: { user: { id: 'user-1', email: 'sanjay.24mic7130@vitapstudent.ac.in' } },
  profile: { display_name: 'Sanjay Kamal S', reg_no: '24MIC7130', gender: 'male', theme: 'dark' },
  isProfileLoaded: true,
  setView: vi.fn(),
  registerCreatedLoop: vi.fn(),
  fetchLoops: vi.fn(),
  fetchUserMemberships: vi.fn(),
  setShowGenderSelect: vi.fn(),
  setPendingAction: vi.fn(),
  pendingAction: null,
  showGenderSelect: false,
  createPrefill: null,
  setCreatePrefill: vi.fn(),
  theme: {
    isDark: true,
    bg: 'bg-black',
    text: 'text-white',
    border: 'border-white/10',
    cardBg: 'bg-zinc-900',
    mutedText: 'text-zinc-400',
  },
};

describe('CreateView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.enrolResult = { data: null, error: null };
    mockUseLoop.mockReturnValue(defaultContext);
  });

  it('renders Starting Point, Destination, and Group Size buttons (2 to 10)', () => {
    render(<CreateView />);

    expect(screen.getByPlaceholderText('Where from?')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Where to?')).toBeInTheDocument();
    for (let n = 2; n <= 10; n++) {
      expect(screen.getByRole('button', { name: String(n) })).toBeInTheDocument();
    }
  });

  it('validates Starting Point and Destination before creating loop', async () => {
    render(<CreateView />);

    fireEvent.click(screen.getByRole('button', { name: /create loop/i }));
    expect(toast.error).toHaveBeenCalledWith('Starting Point is required');

    fireEvent.change(screen.getByPlaceholderText('Where from?'), { target: { value: 'VIT-AP Main Gate' } });
    fireEvent.click(screen.getByRole('button', { name: /create loop/i }));
    expect(toast.error).toHaveBeenCalledWith('Destination is required');
  });

  it('prevents identical Starting Point and Destination', () => {
    render(<CreateView />);

    fireEvent.change(screen.getByPlaceholderText('Where from?'), { target: { value: 'VIT-AP' } });
    fireEvent.change(screen.getByPlaceholderText('Where to?'), { target: { value: 'VIT-AP' } });

    fireEvent.click(screen.getByRole('button', { name: /create loop/i }));
    expect(toast.error).toHaveBeenCalledWith('Starting point and destination cannot be the same');
  });

  it('restricts Female Only toggle for male profile and allows for female profile', () => {
    const { rerender } = render(<CreateView />);

    fireEvent.click(screen.getByText(/female only/i));
    expect(toast.error).toHaveBeenCalledWith('Applicable for female travellers only');

    mockUseLoop.mockReturnValue({
      ...defaultContext,
      profile: { ...defaultContext.profile, gender: 'female' },
    });
    rerender(<CreateView />);

    fireEvent.click(screen.getByText(/female only/i));
    expect(screen.getByText(/gender is self-reported, editable in profile/i)).toBeInTheDocument();
  });

  it('switches to Offering a Ride mode and displays Scooter, Bike, and Car options', () => {
    render(<CreateView />);

    // Toggle "Offering a Ride" switch
    fireEvent.click(screen.getByRole('switch', { name: /offering a ride/i }));

    expect(screen.getByText(/scooter \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/bike \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/car \(1-6\)/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /offer ride/i })).toBeInTheDocument();
  });

  it('pre-fills destination and travelDate when createPrefill is provided', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      createPrefill: {
        destination: 'Vijayawada Railway Station',
        travelDate: '2028-10-25',
      },
    });

    render(<CreateView />);

    const destInput = screen.getByPlaceholderText('Where to?');
    expect(destInput).toHaveValue('Vijayawada Railway Station');
  });

  it('surfaces auto-enrol failure and does not claim joined/member_count 1', async () => {
    db.enrolResult = { data: null, error: { code: '42501', message: 'rls' } };
    const future = new Date(Date.now() + 7 * 24 * 3600000);
    const travelDate = future.toISOString().slice(0, 10);
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      createPrefill: { destination: 'Vijayawada', travelDate, departTime: '10:00' },
    });
    render(<CreateView />);
    fireEvent.change(screen.getByPlaceholderText('Where from?'), { target: { value: 'Campus Gate' } });
    fireEvent.click(screen.getByRole('button', { name: /create loop/i }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('joining it failed'))
    );
    expect(defaultContext.registerCreatedLoop).toHaveBeenCalledWith(
      expect.objectContaining({ member_count: 0 }),
      { joined: false }
    );
  });

  it('duplicate-key enrol (DB trigger already enrolled creator) counts as joined', async () => {
    db.enrolResult = { data: null, error: { code: '23505', message: 'duplicate key' } };
    const future = new Date(Date.now() + 7 * 24 * 3600000);
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      createPrefill: { destination: 'Vijayawada', travelDate: future.toISOString().slice(0, 10), departTime: '10:00' },
    });
    render(<CreateView />);
    fireEvent.change(screen.getByPlaceholderText('Where from?'), { target: { value: 'Campus Gate' } });
    fireEvent.click(screen.getByRole('button', { name: /create loop/i }));

    await waitFor(() =>
      expect(defaultContext.registerCreatedLoop).toHaveBeenCalledWith(
        expect.objectContaining({ member_count: 1 }),
        { joined: true }
      )
    );
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining('joining it failed'));
  });

  it('seats label says including you', () => {
    render(<CreateView />);
    expect(screen.getByText(/seats \(including you\)/i)).toBeInTheDocument();
    expect(screen.getByText(/people total, including you/i)).toBeInTheDocument();
  });

  it('validation highlights every missing field in place', () => {
    render(<CreateView />);
    fireEvent.click(screen.getByRole('button', { name: /create loop/i }));
    expect(screen.getByLabelText('Starting point')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Destination')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Starting Point is required')).toBeInTheDocument();
    expect(screen.getByText('Destination is required')).toBeInTheDocument();
    expect(screen.getByText('Date of Travel is required')).toBeInTheDocument();
    expect(screen.getByText('Time of Travel is required')).toBeInTheDocument();
    // Fixing a field clears its highlight.
    fireEvent.change(screen.getByPlaceholderText('Where from?'), { target: { value: 'Campus Gate' } });
    expect(screen.getByLabelText('Starting point')).toHaveAttribute('aria-invalid', 'false');
  });

  it('does not ask purpose, vehicle-to-share or expected fare; insert defaults them to null', async () => {
    const { supabase } = await import('@/lib/supabase');
    const future = new Date(Date.now() + 7 * 24 * 3600000);
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      createPrefill: { destination: 'Vijayawada', travelDate: future.toISOString().slice(0, 10), departTime: '10:00' },
    });
    render(<CreateView />);
    // The three optional fields are gone from the create UI.
    expect(screen.queryByLabelText(/purpose/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/expected total fare/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/vehicle to share/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/expected total fare/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Where from?'), { target: { value: 'Campus Gate' } });
    fireEvent.click(screen.getByRole('button', { name: /create loop/i }));

    await waitFor(() => expect(defaultContext.registerCreatedLoop).toHaveBeenCalled());
    const fromMock = supabase.from as unknown as { mock: { results: { value: { insert: { mock: { calls: unknown[][] } } } }[] } };
    const payloads = fromMock.mock.results.flatMap((r) => r.value.insert.mock.calls.map((c) => c[0]));
    // Data compat: columns still sent, as null, so existing rides and
    // the edit flow (which never writes these columns) are unaffected.
    expect(payloads).toContainEqual(
      expect.objectContaining({ purpose: null, vehicle_type: null, total_fare: null })
    );
  });

  it('offering a ride still inserts the driver vehicle, with fare/purpose null', async () => {
    const { supabase } = await import('@/lib/supabase');
    const future = new Date(Date.now() + 7 * 24 * 3600000);
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      createPrefill: { destination: 'Vijayawada', travelDate: future.toISOString().slice(0, 10), departTime: '10:00' },
    });
    render(<CreateView />);
    fireEvent.change(screen.getByPlaceholderText('Where from?'), { target: { value: 'Campus Gate' } });
    fireEvent.click(screen.getByRole('switch', { name: /offering a ride/i }));
    fireEvent.click(screen.getByRole('button', { name: /offer ride/i }));

    await waitFor(() => expect(defaultContext.registerCreatedLoop).toHaveBeenCalled());
    const fromMock = supabase.from as unknown as { mock: { results: { value: { insert: { mock: { calls: unknown[][] } } } }[] } };
    const payloads = fromMock.mock.results.flatMap((r) => r.value.insert.mock.calls.map((c) => c[0]));
    expect(payloads).toContainEqual(
      expect.objectContaining({ is_driver_offering: true, vehicle_type: 'bike', purpose: null, total_fare: null })
    );
  });

  it('route picker, free-text input and swap are separate 44px tap targets', () => {
    render(<CreateView />);
    for (const name of [/starting point common places/i, /destination common places/i]) {
      const picker = screen.getByLabelText(name);
      expect(picker.className).toContain('h-11');
      expect(picker.className).toContain('min-h-[44px]');
    }
    for (const placeholder of ['Where from?', 'Where to?']) {
      const input = screen.getByPlaceholderText(placeholder);
      expect(input.className).toContain('h-11');
      expect(input.className).toContain('min-h-[44px]');
    }
    const swap = screen.getByRole('button', { name: /swap starting point and destination/i });
    expect(swap.className).toContain('w-11');
    expect(swap.className).toContain('h-11');
    // Date/time, seats including you and female-only are still present.
    expect(screen.getByLabelText('Travel date')).toBeInTheDocument();
    expect(screen.getByLabelText('Departure time')).toBeInTheDocument();
    expect(screen.getByText(/seats \(including you\)/i)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /female only/i })).toBeInTheDocument();
  });

  it('cancel with a dirty draft asks before discarding', () => {
    render(<CreateView />);
    fireEvent.change(screen.getByPlaceholderText('Where from?'), { target: { value: 'Campus Gate' } });
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.getByText('Discard this draft?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /keep editing/i }));
    expect(screen.queryByText('Discard this draft?')).not.toBeInTheDocument();
    expect(defaultContext.setView).not.toHaveBeenCalledWith('home');

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    fireEvent.click(screen.getByRole('button', { name: /discard draft/i }));
    expect(defaultContext.setView).toHaveBeenCalledWith('home');
    expect(screen.getByPlaceholderText('Where from?')).toHaveValue('');
  });

  it('cancel with an untouched draft goes home without asking', () => {
    render(<CreateView />);
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.queryByText('Discard this draft?')).not.toBeInTheDocument();
    expect(defaultContext.setView).toHaveBeenCalledWith('home');
  });

});
