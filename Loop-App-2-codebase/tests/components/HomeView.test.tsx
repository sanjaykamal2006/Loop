import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import HomeView from '@/components/sections/HomeView';
import type { Loop } from '@/lib/types';

const mockUseLoop = vi.fn();

vi.mock('@/lib/LoopContext', () => ({
  useLoop: () => mockUseLoop(),
}));

const sampleLoops: Loop[] = [
  {
    id: 'loop-1',
    creator_id: 'user-1',
    start_point: 'Campus Gate 1',
    destination: 'Vijayawada Junction',
    departure_time: new Date(Date.now() + 3600000).toISOString(),
    participants_limit: 4,
    member_count: 2,
    status: 'open',
    vehicle_type: 'car',
    is_female_only: false,
    purpose: 'general',
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 4 * 3600000).toISOString(),
  },
  {
    id: 'loop-2',
    creator_id: 'user-2',
    start_point: 'Main Building',
    destination: 'Guntur Bus Stand',
    departure_time: new Date(Date.now() + 7200000).toISOString(),
    participants_limit: 3,
    member_count: 3,
    status: 'open',
    vehicle_type: 'car',
    is_female_only: true,
    purpose: 'general',
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 5 * 3600000).toISOString(),
  },
  {
    id: 'loop-3',
    creator_id: 'user-1',
    start_point: 'Vijayawada Station',
    destination: 'Campus',
    departure_time: new Date(Date.now() + 10800000).toISOString(),
    participants_limit: 4,
    member_count: 1,
    status: 'open',
    vehicle_type: 'car',
    is_female_only: false,
    purpose: 'return',
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 6 * 3600000).toISOString(),
  },
];

const defaultContext = {
  activeLoops: sampleLoops,
  userJoinedLoops: ['loop-1'],
  userLoops: ['loop-1', 'loop-3'],
  setSelectedLoop: vi.fn(),
  setView: vi.fn(),
  formatTime: vi.fn(() => '10:30 AM'),
  profile: {
    display_name: 'Sanjay Kamal S',
    reg_no: '24MIC7130',
    gender: 'male',
  },
  setShowGenderSelect: vi.fn(),
  setPendingAction: vi.fn(),
  setCreatePrefill: vi.fn(),
  fetchLoops: vi.fn().mockResolvedValue([]),
  searchLoops: vi.fn().mockResolvedValue({ loops: [], status: 'ok' }),
  hasMoreLoops: false,
  isLoadingMoreLoops: false,
  loadMoreLoops: vi.fn(),
  lastLoopsFetchAt: Date.now(),
  loopsFetchFailed: false,
  fetchUserMemberships: vi.fn().mockResolvedValue([]),
  theme: {
    isDark: true,
    bg: 'bg-black',
    text: 'text-white',
    border: 'border-white/10',
    cardBg: 'bg-zinc-900',
    mutedText: 'text-zinc-400',
  },
};

describe('HomeView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseLoop.mockReturnValue(defaultContext);
  });

  it('renders list of active loops with routes, times, and capacity', () => {
    render(<HomeView />);

    expect(screen.getAllByText('Vijayawada Junction').length).toBeGreaterThan(0);
    expect(screen.getByText('Guntur Bus Stand')).toBeInTheDocument();
    expect(screen.getAllByText('Campus Gate 1').length).toBeGreaterThan(0);

    expect(screen.getAllByText('2/4').length).toBeGreaterThan(0);
    expect(screen.getByText('3/3')).toBeInTheDocument();
  });

  it('filters loops dynamically by destination via search input', () => {
    render(<HomeView />);

    const searchInput = screen.getByPlaceholderText(/Search destination/i);
    fireEvent.change(searchInput, { target: { value: 'Guntur' } });

    expect(screen.getByText('Guntur Bus Stand')).toBeInTheDocument();
    expect(screen.queryByText('Vijayawada Junction')).not.toBeInTheDocument();

    const clearBtn = screen.getByRole('button', { name: /clear search/i });
    fireEvent.click(clearBtn);

    expect(screen.getAllByText('Vijayawada Junction').length).toBeGreaterThan(0);
  });

  it('renders badges for Host, Joined, Female-only, and Return loops', () => {
    render(<HomeView />);

    const hostBadges = screen.getAllByText('Host');
    expect(hostBadges.length).toBeGreaterThan(0);

    expect(screen.getByText('Female')).toBeInTheDocument();
    expect(screen.getByText('Return')).toBeInTheDocument();
  });

  it('navigates to ride-details when a loop card is clicked', () => {
    render(<HomeView />);

    const loopCard = screen.getAllByText('Vijayawada Junction')[0].closest('div[class*="cursor-pointer"]');
    expect(loopCard).not.toBeNull();
    fireEvent.click(loopCard!);

    expect(defaultContext.setSelectedLoop).toHaveBeenCalledWith(sampleLoops[0]);
    expect(defaultContext.setView).toHaveBeenCalledWith('ride-details');
  });

  it('displays empty state when activeLoops is empty and navigates to create', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      activeLoops: [],
    });

    render(<HomeView />);

    expect(screen.getByText(/No Active Loops/i)).toBeInTheDocument();

    const createBtn = screen.getByRole('button', { name: /\+ Create Loop/i });
    fireEvent.click(createBtn);

    expect(defaultContext.setView).toHaveBeenCalledWith('create');
  });

  it('prompts for profile/gender completion when empty state Create is clicked with incomplete profile', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      activeLoops: [],
      profile: { display_name: '', reg_no: '', gender: null },
    });

    render(<HomeView />);

    const createBtn = screen.getByRole('button', { name: /\+ Create Loop/i });
    fireEvent.click(createBtn);

    expect(defaultContext.setPendingAction).toHaveBeenCalledWith({ type: 'create' });
    expect(defaultContext.setShowGenderSelect).toHaveBeenCalledWith(true);
    expect(defaultContext.setView).not.toHaveBeenCalledWith('create');
  });

  it('displays friendly search empty state and allows resetting query', async () => {
    render(<HomeView />);

    const searchInput = screen.getByPlaceholderText(/Search destination/i);
    fireEvent.change(searchInput, { target: { value: 'NonExistentDestination999' } });

    expect(await screen.findByText(/No loops found/i)).toBeInTheDocument();
    const clearBtn = screen.getByText('Clear Search');
    fireEvent.click(clearBtn);

    expect(screen.getAllByText('Vijayawada Junction').length).toBeGreaterThan(0);
  });

  it('shows no ride-wanted board entry points (feature removed)', () => {
    render(<HomeView />);
    expect(screen.queryByTestId('wants-board-feed-btn')).not.toBeInTheDocument();
    expect(screen.queryByText(/demand board/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Search loops')).toBeInTheDocument();
  });

  it('shows no ride-wanted button in the empty state either', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      activeLoops: [],
    });
    render(<HomeView />);
    expect(screen.queryByTestId('wants-board-empty-btn')).not.toBeInTheDocument();
    expect(screen.queryByText(/I Need a Ride/i)).not.toBeInTheDocument();
  });

  it('renders popular campus transit routes in empty state and pre-fills ride creation on click', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      activeLoops: [],
    });

    render(<HomeView />);

    expect(screen.getByText(/Popular Campus Routes/i)).toBeInTheDocument();
    expect(screen.getByText('Vijayawada Railway Station')).toBeInTheDocument();
    expect(screen.getByText('Vijayawada Airport')).toBeInTheDocument();
    expect(screen.getByText('Vijayawada Bus Stand')).toBeInTheDocument();

    const startBzaBtn = screen.getByTestId('transit-hub-bza-station-btn');
    fireEvent.click(startBzaBtn);

    expect(defaultContext.setCreatePrefill).toHaveBeenCalledWith({
      destination: 'Vijayawada Railway Station',
      startPoint: 'VIT-AP Campus',
    });
    expect(defaultContext.setView).toHaveBeenCalledWith('create');
  });

  it('prompts for profile when transit quick-start is clicked with incomplete profile', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      activeLoops: [],
      profile: { display_name: '', reg_no: '', gender: null },
    });

    render(<HomeView />);

    const startAirportBtn = screen.getByTestId('transit-hub-airport-btn');
    fireEvent.click(startAirportBtn);

    expect(defaultContext.setCreatePrefill).toHaveBeenCalledWith({
      destination: 'Airport',
      startPoint: 'VIT-AP Campus',
    });
    expect(defaultContext.setPendingAction).toHaveBeenCalledWith({ type: 'create' });
    expect(defaultContext.setShowGenderSelect).toHaveBeenCalledWith(true);
    expect(defaultContext.setView).not.toHaveBeenCalledWith('create');
  });

  it('keeps started rides on Home instead of vanishing', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      activeLoops: [{ ...sampleLoops[0], status: 'started' }],
    });
    render(<HomeView />);
    expect(screen.getAllByText('Vijayawada Junction').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Started').length).toBeGreaterThan(0);
  });

  it('shows a stale-data banner when the feed fetch failed', () => {
    mockUseLoop.mockReturnValue({ ...defaultContext, loopsFetchFailed: true });
    render(<HomeView />);
    expect(screen.getByTestId('stale-data-banner')).toHaveTextContent(/out of date/i);
  });

  it('finds rides beyond the loaded page via server-side search', async () => {
    const beyondPage: Loop = {
      ...sampleLoops[0],
      id: 'loop-99',
      destination: 'Tenali Railway Station',
    };
    const searchLoops = vi.fn().mockResolvedValue({ loops: [beyondPage], status: 'ok' });
    mockUseLoop.mockReturnValue({ ...defaultContext, searchLoops });
    render(<HomeView />);

    fireEvent.change(screen.getByPlaceholderText(/Search destination/i), {
      target: { value: 'Tenali' },
    });

    await waitFor(() => {
      expect(screen.getByText('Tenali Railway Station')).toBeInTheDocument();
    });
    expect(searchLoops).toHaveBeenCalledWith('Tenali');
    expect(screen.getByTestId('search-status')).toHaveTextContent(/live rides you can see/i);
  });

  it('shows search bar and Load More even when the loaded page is empty', () => {
    const loadMoreLoops = vi.fn();
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      activeLoops: [],
      hasMoreLoops: true,
      loadMoreLoops,
    });
    render(<HomeView />);
    expect(screen.getByLabelText('Search loops')).toBeInTheDocument();
    expect(screen.getByText(/No rides on this page/i)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('load-more-loops-btn'));
    expect(loadMoreLoops).toHaveBeenCalled();
  });

  it('finds server rides from the empty-feed branch', async () => {
    const beyondPage: Loop = { ...sampleLoops[0], id: 'loop-99', destination: 'Tenali Railway Station' };
    const searchLoops = vi.fn().mockResolvedValue({ loops: [beyondPage], status: 'ok' });
    mockUseLoop.mockReturnValue({ ...defaultContext, activeLoops: [], searchLoops });
    render(<HomeView />);
    fireEvent.change(screen.getByLabelText('Search loops'), { target: { value: 'Tenali' } });
    expect(await screen.findByText('Tenali Railway Station')).toBeInTheDocument();
  });

  it('cold start shows loading, not an empty feed', () => {
    mockUseLoop.mockReturnValue({
      ...defaultContext,
      activeLoops: [],
      lastLoopsFetchAt: null,
      loopsFetchFailed: false,
    });
    render(<HomeView />);
    expect(screen.getByTestId('home-loading')).toHaveTextContent(/Loading rides/i);
    expect(screen.queryByText(/No Active Loops/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Search loops')).toBeInTheDocument();
  });

  it('labels cached rides as saved until the first fetch lands', () => {
    mockUseLoop.mockReturnValue({ ...defaultContext, lastLoopsFetchAt: null });
    render(<HomeView />);
    expect(screen.getByTestId('stale-data-banner')).toHaveTextContent(/saved rides/i);
  });

  it('search error is distinct from no matches', async () => {
    const searchLoops = vi.fn().mockResolvedValue({ loops: [], status: 'error' });
    mockUseLoop.mockReturnValue({ ...defaultContext, searchLoops });
    render(<HomeView />);
    fireEvent.change(screen.getByLabelText('Search loops'), { target: { value: 'Tenali' } });
    expect(await screen.findByText('Search failed')).toBeInTheDocument();
    expect(screen.getByTestId('search-status')).toHaveTextContent(/Search failed/i);
    expect(screen.queryByText(/No loops found/i)).not.toBeInTheDocument();
  });

  it('truncated search says first 50 instead of claiming completeness', async () => {
    const searchLoops = vi.fn().mockResolvedValue({ loops: [sampleLoops[0]], status: 'truncated' });
    mockUseLoop.mockReturnValue({ ...defaultContext, searchLoops });
    render(<HomeView />);
    fireEvent.change(screen.getByLabelText('Search loops'), { target: { value: 'Vijayawada' } });
    await waitFor(() => {
      expect(screen.getByTestId('search-status')).toHaveTextContent(/first 50 matches/i);
    });
  });

  it('drops server results that are no longer live and lets local rows win', async () => {
    const staleServer: Loop = {
      ...sampleLoops[0],
      destination: 'Vijayawada Junction',
      member_count: 1,
      status: 'cancelled',
    };
    const searchLoops = vi.fn().mockResolvedValue({ loops: [staleServer], status: 'ok' });
    mockUseLoop.mockReturnValue({ ...defaultContext, searchLoops });
    render(<HomeView />);
    fireEvent.change(screen.getByLabelText('Search loops'), { target: { value: 'Vijayawada' } });
    await waitFor(() => expect(searchLoops).toHaveBeenCalled());
    // Local (live) copy of loop-1 still shows with its local seat count.
    expect(screen.getAllByText('Vijayawada Junction').length).toBeGreaterThan(0);
    expect(screen.getAllByText('2/4').length).toBeGreaterThan(0);
  });

  it('card shows date, host, purpose and fare; cab search matches car rides', () => {
    const loops = [
      { ...sampleLoops[0], purpose: 'Train', total_fare: 300, creator: { display_name: 'Asha' } },
      { ...sampleLoops[1], vehicle_type: 'auto' as const },
    ];
    mockUseLoop.mockReturnValue({ ...defaultContext, activeLoops: loops, userLoops: [], userJoinedLoops: [] });
    render(<HomeView />);
    expect(screen.getByText(/Host: Asha/)).toBeInTheDocument();
    expect(screen.getByText(/Train/)).toBeInTheDocument();
    expect(screen.getByText(/₹300 total/)).toBeInTheDocument();
    expect(screen.getAllByText(/Today|Tomorrow/).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('Search loops'), { target: { value: 'cab' } });
    expect(screen.getAllByText('Vijayawada Junction').length).toBeGreaterThan(0);
    expect(screen.queryByText('Guntur Bus Stand')).not.toBeInTheDocument();
  });

  it('female-only and date filters narrow the feed with a clearable empty state (no vehicle filters)', async () => {
    const tomorrow = new Date(Date.now() + 26 * 3600000);
    const loops = [
      sampleLoops[0],
      { ...sampleLoops[1], vehicle_type: 'auto' as const, departure_time: tomorrow.toISOString(), expires_at: new Date(tomorrow.getTime() + 5 * 3600000).toISOString() },
    ];
    mockUseLoop.mockReturnValue({ ...defaultContext, activeLoops: loops });
    render(<HomeView />);

    // Vehicle filter chips are gone from Home.
    expect(screen.queryByRole('button', { name: 'All vehicles' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Car / Cab' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Auto' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Female only' }));
    expect(screen.queryByText('Vijayawada Junction')).not.toBeInTheDocument();
    expect(screen.getByText('Guntur Bus Stand')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    // Filters search server-side now, so the empty state waits for the
    // search to settle instead of claiming emptiness from the local page.
    expect(await screen.findByText('No loops found')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
    expect(screen.getAllByText('Vijayawada Junction').length).toBeGreaterThan(0);
  });

  it('home is search on top plus My Rides / All Rides tabs, no drivers/fares/next-ride clutter', () => {
    const { container } = render(<HomeView />);

    expect(screen.queryByText('Drivers')).not.toBeInTheDocument();
    expect(screen.queryByText('Expected Fares')).not.toBeInTheDocument();
    expect(screen.queryByText(/Your next ride/i)).not.toBeInTheDocument();
    // Route alerts panel stays hidden until the header bell toggles it.
    expect(screen.queryByTestId('route-alerts-panel')).not.toBeInTheDocument();

    // Search is the first control on Home, above the tabs.
    const search = screen.getByLabelText('Search loops');
    const tabs = screen.getByRole('tablist', { name: /ride lists/i });
    expect(search.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.contains(search)).toBe(true);

    // All Rides is the default tab and shows every ride.
    expect(screen.getByTestId('home-tab-all')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Guntur Bus Stand')).toBeInTheDocument();

    // My Rides shows only hosted/joined rides.
    fireEvent.click(screen.getByTestId('home-tab-my'));
    expect(screen.getByTestId('home-tab-my')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByText('Vijayawada Junction').length).toBeGreaterThan(0);
    expect(screen.queryByText('Guntur Bus Stand')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('home-tab-all'));
    expect(screen.getByText('Guntur Bus Stand')).toBeInTheDocument();
  });

  it('route alerts panel opens and closes via the header toggle event', () => {
    render(<HomeView />);
    expect(screen.queryByTestId('route-alerts-panel')).not.toBeInTheDocument();
    fireEvent(window, new Event('loop:toggle-route-alerts'));
    expect(screen.getByTestId('route-alerts-panel')).toBeInTheDocument();
    fireEvent(window, new Event('loop:toggle-route-alerts'));
    expect(screen.queryByTestId('route-alerts-panel')).not.toBeInTheDocument();
  });

  it('My Rides tab has an honest empty state with ways out', () => {
    mockUseLoop.mockReturnValue({ ...defaultContext, userJoinedLoops: [], userLoops: [] });
    render(<HomeView />);
    fireEvent.click(screen.getByTestId('home-tab-my'));
    expect(screen.getByTestId('my-rides-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /browse all rides/i }));
    expect(screen.getByText('Guntur Bus Stand')).toBeInTheDocument();
  });

});
