import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import SosModal from '@/components/sections/SosModal';

const mockUseLoop = vi.fn();

vi.mock('@/lib/LoopContext', () => ({
  useLoop: () => mockUseLoop(),
}));

const mockOpenWhatsApp = vi.fn();
vi.mock('@/lib/whatsapp', () => ({
  openWhatsApp: (...args: any[]) => mockOpenWhatsApp(...args),
}));

const mockFetchLoopRoster = vi.fn();
vi.mock('@/lib/loopDisplay', () => ({
  fetchLoopRoster: (...args: any[]) => mockFetchLoopRoster(...args),
}));

vi.mock('@/components/ui/NativeToast', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

const mockGeolocation = {
  getCurrentPosition: vi.fn(),
  watchPosition: vi.fn(),
  clearWatch: vi.fn(),
};

Object.defineProperty(global.navigator, 'geolocation', {
  value: mockGeolocation,
  writable: true,
});

const baseContext = {
  session: { user: { id: 'user-1', email: 'sanjay.24mic7130@vitapstudent.ac.in' } },
  showSosModal: true,
  setShowSosModal: vi.fn(),
  setShowEmergencyContactModal: vi.fn(),
  emergencyContacts: [
    { id: 'c-1', name: 'Parent', phone: '9876543210', relation: 'Parent' },
  ],
  selectedLoop: {
    id: 'loop-1',
    start_point: 'VIT-AP Main Gate',
    destination: 'Vijayawada Railway Station',
    // Always in the future: hardcoded calendar dates rot (was 2026-10-12).
    departure_time: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    creator: { display_name: 'Sanjay Kamal S', reg_no: '24MIC7130' },
  },
  activeLoops: [],
  userJoinedLoops: ['loop-1'],
  userLoops: [],
  profile: { display_name: 'Sanjay Kamal S', reg_no: '24MIC7130', gender: 'male' },
  theme: {
    isDark: true,
    cardBg: 'bg-zinc-900',
    border: 'border-white/10',
    mutedText: 'text-zinc-400',
  },
};

describe('SosModal Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    delete (window as any).location;
    (window as any).location = { href: '' };
    mockUseLoop.mockReturnValue(baseContext);
    mockFetchLoopRoster.mockResolvedValue([]);
  });

  it('renders Emergency SOS modal and requests GPS with 8,000 ms timeout', async () => {
    mockGeolocation.getCurrentPosition.mockImplementation((success) => {
      success({
        coords: { latitude: 16.4971, longitude: 80.4992, accuracy: 12 },
      });
    });

    render(<SosModal />);

    expect(screen.getByText(/emergency sos/i)).toBeInTheDocument();
    expect(mockGeolocation.getCurrentPosition).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      expect.objectContaining({
        enableHighAccuracy: true,
        timeout: 8000,
        maximumAge: 0,
      })
    );

    await waitFor(() => {
      expect(screen.getByText(/current gps pin ready/i)).toBeInTheDocument();
    });
  });

  it('does not render when showSosModal is false', () => {
    mockUseLoop.mockReturnValue({ ...baseContext, showSosModal: false });
    render(<SosModal />);
    expect(screen.queryByText(/emergency sos/i)).not.toBeInTheDocument();
  });

  it('composes WhatsApp SOS with ride manifest and live GPS coordinates', async () => {
    mockGeolocation.getCurrentPosition.mockImplementation((success) => {
      success({
        coords: { latitude: 16.4971, longitude: 80.4992, accuracy: 10 },
      });
    });

    render(<SosModal />);

    await waitFor(() => {
      expect(screen.getByText(/current gps pin ready/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /compose whatsapp sos to parent/i }));

    expect(mockOpenWhatsApp).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: '9876543210',
        text: expect.stringContaining('Vijayawada Railway Station'),
      })
    );
    expect(mockOpenWhatsApp.mock.calls[0][0].text).toContain('16.4971,80.4992');
    // Departure is 30 min away: honest tense, no "I am on" claim yet.
    expect(mockOpenWhatsApp.mock.calls[0][0].text).toContain('departing soon');
    expect(mockOpenWhatsApp.mock.calls[0][0].text).not.toContain('I am on a LOOP ride');
    expect(screen.getByTestId('sos-ride-disclosure')).toHaveTextContent(/will not claim you have boarded/i);
  });

  it('falls back to local manifest lease buffer when selectedLoop is null (offline / Home screen)', async () => {
    localStorage.setItem(
      'loop_manifest_lease_user-1',
      JSON.stringify({
        id: 'loop-cached-99',
        start_point: 'VIT-AP Gate 1',
        destination: 'Guntur Junction',
        // Always in the future: hardcoded calendar dates rot (was 2026-10-12).
        departure_time: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        creator: { display_name: 'Ravi Kumar', reg_no: '24BCE1001' },
        lease_ttl: Date.now() + 3600000,
      })
    );

    mockUseLoop.mockReturnValue({
      ...baseContext,
      selectedLoop: null,
      activeLoops: [],
      userJoinedLoops: [],
    });

    mockGeolocation.getCurrentPosition.mockImplementation((_s, error) => {
      error({ code: 1, message: 'Permission denied' });
    });

    render(<SosModal />);

    fireEvent.click(screen.getByRole('button', { name: /compose sms sos/i }));

    expect(window.location.href).toContain('sms:+919876543210');
    expect(decodeURIComponent(window.location.href)).toContain('Guntur Junction');
    expect(decodeURIComponent(window.location.href)).toContain('Ravi Kumar');
  });

  it('includes host reg-no fetched from the member roster when the ride object lacks it', async () => {
    mockGeolocation.getCurrentPosition.mockImplementation((_s, error) => {
      error({ code: 1, message: 'Permission denied' });
    });
    mockFetchLoopRoster.mockResolvedValue([
      { user_id: 'host-9', profiles: { display_name: 'Host Nine', reg_no: '24MIC9009' } },
    ]);
    mockUseLoop.mockReturnValue({
      ...baseContext,
      selectedLoop: {
        ...baseContext.selectedLoop,
        creator_id: 'host-9',
        creator: { display_name: 'Host Nine' },
      },
    });
    render(<SosModal />);
    fireEvent.click(screen.getByRole('button', { name: /compose whatsapp sos to parent/i }));
    await waitFor(() => expect(mockOpenWhatsApp).toHaveBeenCalled());
    expect(mockFetchLoopRoster).toHaveBeenCalledWith('loop-1');
    expect(mockOpenWhatsApp.mock.calls[0][0].text).toContain('Ride Host: Host Nine (24MIC9009)');
  });

  it('invokes tel:112 emergency dialer link even when no personal contact is saved', () => {
    mockUseLoop.mockReturnValue({
      ...baseContext,
      emergencyContacts: [],
    });

    render(<SosModal />);

    expect(screen.getByText(/no emergency contact saved yet/i)).toBeInTheDocument();
    const call112Link = screen.getByRole('link', { name: /call emergency services \(112\)/i });
    expect(call112Link).toHaveAttribute('href', 'tel:112');
  });

  it('never claims a merely-viewed ride the user has not joined', () => {
    mockGeolocation.getCurrentPosition.mockImplementation((_s, error) => {
      error({ code: 1, message: 'Permission denied' });
    });
    mockUseLoop.mockReturnValue({
      ...baseContext,
      // selectedLoop is loop-1 (viewed), but user is not a member of it.
      userJoinedLoops: [],
      userLoops: [],
      activeLoops: [baseContext.selectedLoop],
    });

    render(<SosModal />);

    expect(screen.getByTestId('sos-ride-disclosure')).toHaveTextContent(/location-only/i);
    fireEvent.click(screen.getByRole('button', { name: /compose whatsapp sos to parent/i }));
    const text = mockOpenWhatsApp.mock.calls[0][0].text;
    expect(text).toContain('location-only');
    expect(text).not.toContain('Vijayawada Railway Station');
    expect(text).not.toContain('I am on a LOOP ride');
  });

  it('joined ride tomorrow is location-only, not claimed', () => {
    mockGeolocation.getCurrentPosition.mockImplementation((_s, error) => {
      error({ code: 1, message: 'Permission denied' });
    });
    const tomorrowRide = {
      ...baseContext.selectedLoop,
      departure_time: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };
    mockUseLoop.mockReturnValue({
      ...baseContext,
      selectedLoop: tomorrowRide,
      activeLoops: [tomorrowRide],
      userJoinedLoops: ['loop-1'],
    });

    render(<SosModal />);

    expect(screen.getByTestId('sos-ride-disclosure')).toHaveTextContent(/location-only/i);
    fireEvent.click(screen.getByRole('button', { name: /compose whatsapp sos to parent/i }));
    const text = mockOpenWhatsApp.mock.calls[0][0].text;
    expect(text).toContain('location-only');
    expect(text).not.toContain('Vijayawada Railway Station');
  });

  it('claims the nearest-departure member ride when several are joined', () => {
    mockGeolocation.getCurrentPosition.mockImplementation((_s, error) => {
      error({ code: 1, message: 'Permission denied' });
    });
    const sooner = {
      id: 'loop-soon',
      start_point: 'VIT-AP Main Gate',
      destination: 'Guntur Junction',
      departure_time: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      creator: { display_name: 'Host Soon', reg_no: 'R1' },
    };
    const later = {
      id: 'loop-later',
      start_point: 'VIT-AP Main Gate',
      destination: 'Airport',
      departure_time: new Date(Date.now() + 90 * 60 * 1000).toISOString(),
      creator: { display_name: 'Host Later', reg_no: 'R2' },
    };
    mockUseLoop.mockReturnValue({
      ...baseContext,
      selectedLoop: later,
      activeLoops: [later, sooner],
      userJoinedLoops: ['loop-later', 'loop-soon'],
    });

    render(<SosModal />);

    fireEvent.click(screen.getByRole('button', { name: /compose whatsapp sos to parent/i }));
    const text = mockOpenWhatsApp.mock.calls[0][0].text;
    expect(text).toContain('Guntur Junction');
    expect(text).not.toContain('Airport');
  });

  it('after departure, message honestly says the user is on the ride', () => {
    mockGeolocation.getCurrentPosition.mockImplementation((_s, error) => {
      error({ code: 1, message: 'Permission denied' });
    });
    const departed = {
      ...baseContext.selectedLoop,
      departure_time: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    };
    mockUseLoop.mockReturnValue({
      ...baseContext,
      selectedLoop: departed,
      activeLoops: [departed],
      userJoinedLoops: ['loop-1'],
    });

    render(<SosModal />);

    fireEvent.click(screen.getByRole('button', { name: /compose whatsapp sos to parent/i }));
    expect(mockOpenWhatsApp.mock.calls[0][0].text).toContain('I am on a LOOP ride');
  });
});
