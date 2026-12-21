import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  isIOS,
  isStandalonePWA,
  isNotificationSupported,
  getNotificationPermission,
  isNotificationEnabled,
  setNotificationEnabled,
  playNotificationSound,
  requestNotificationPermission,
  sendLocalNotification,
  urlBase64ToUint8Array,
  subscribeToPushNotifications,
  unsubscribeFromPushNotifications,
  getNotificationState,
} from '@/lib/notifications';

const pushDeleteEq: any = vi.fn(() => {
  // Thenable chain: .delete().eq(a).eq(b) and .delete().eq(a) both await.
  const p: any = Promise.resolve({ error: null });
  p.eq = pushDeleteEq;
  return p;
});
const pushState = vi.hoisted(() => ({
  rows: [] as { endpoint: string }[],
  rowsError: null as { message: string } | null,
  upsertError: null as { message: string } | null,
}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({
      delete: vi.fn(() => ({ eq: pushDeleteEq })),
      upsert: vi.fn(() => Promise.resolve({ error: pushState.upsertError })),
      select: vi.fn(() => ({
        eq: vi.fn(() =>
          Promise.resolve({ data: pushState.rows, error: pushState.rowsError })
        ),
      })),
    })),
  },
}));

describe('notifications utility', () => {
  beforeEach(() => {

    localStorage.clear();
    pushState.rows = [];
    pushState.rowsError = null;
    pushState.upsertError = null;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('isIOS', () => {
    it('detects iOS devices based on userAgent', () => {
      const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
      userAgentSpy.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
      expect(isIOS()).toBe(true);
    });

    it('returns false for non-iOS devices', () => {
      const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
      userAgentSpy.mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
      expect(isIOS()).toBe(false);
    });
  });

  describe('isStandalonePWA', () => {
    it('returns true if matchMedia standalone matches', () => {
      vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
        matches: query === '(display-mode: standalone)',
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
      }));

      expect(isStandalonePWA()).toBe(true);
    });

    it('returns false if not in standalone display mode', () => {
      vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
      }));

      expect(isStandalonePWA()).toBe(false);
    });
  });

  describe('isNotificationSupported & getNotificationPermission', () => {
    it('checks if Notification is in window', () => {
      expect(typeof isNotificationSupported()).toBe('boolean');
    });

    it('returns permission when supported', () => {
      const perm = getNotificationPermission();
      expect(['granted', 'denied', 'default']).toContain(perm);
    });
  });

  describe('isNotificationEnabled & setNotificationEnabled', () => {
    it('handles explicit false in localStorage', () => {
      localStorage.setItem('loop_notifications_enabled', 'false');
      expect(isNotificationEnabled()).toBe(false);
    });

    it('sets notification enabled preference', () => {
      setNotificationEnabled(true);
      expect(localStorage.getItem('loop_notifications_enabled')).toBe('true');
      setNotificationEnabled(false);
      expect(localStorage.getItem('loop_notifications_enabled')).toBe('false');
    });

    it('stamps the flag owner so a shared-device account is not shown subscribed', () => {
      (window as any).Notification = { permission: 'granted', requestPermission: vi.fn() };
      setNotificationEnabled(true, 'user-a');
      expect(localStorage.getItem('loop_notifications_enabled_owner')).toBe('user-a');
      expect(isNotificationEnabled('user-a')).toBe(true);
      // User B on the same device: A's flag must not enable B.
      expect(isNotificationEnabled('user-b')).toBe(false);
    });
  });

  describe('playNotificationSound', () => {
    it('runs without throwing when AudioContext is present', () => {
      const mockOscillator = {
        type: 'sine',
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      const mockGain = {
        gain: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      };
      const mockAudioContext = vi.fn(function AudioContextMock() {
        return {
          currentTime: 0,
          createOscillator: vi.fn().mockReturnValue(mockOscillator),
          createGain: vi.fn().mockReturnValue(mockGain),
          destination: {},
        };
      });

      (window as any).AudioContext = mockAudioContext;
      expect(() => playNotificationSound()).not.toThrow();
      expect(mockOscillator.start).toHaveBeenCalled();
    });

    it('handles AudioContext failure gracefully', () => {
      (window as any).AudioContext = undefined;
      expect(() => playNotificationSound()).not.toThrow();
    });
  });

  describe('requestNotificationPermission', () => {
    it('returns unsupported if Notification is not in window', async () => {
      const originalNotification = window.Notification;
      delete (window as any).Notification;
      const res = await requestNotificationPermission();
      expect(res.granted).toBe(false);
      expect(res.reason).toBe('unsupported');
      (window as any).Notification = originalNotification;
    });

    it('returns blocked if Notification.permission is denied', async () => {
      (window as any).Notification = {
        permission: 'denied',
        requestPermission: vi.fn(),
      };
      const res = await requestNotificationPermission();
      expect(res.granted).toBe(false);
      expect(res.reason).toBe('blocked');
    });

    it('handles granted permission', async () => {
      (window as any).Notification = {
        permission: 'default',
        requestPermission: vi.fn().mockResolvedValue('granted'),
      };
      const res = await requestNotificationPermission();
      expect(res.granted).toBe(true);
      expect(localStorage.getItem('loop_notifications_enabled')).toBe('true');
    });

    it('surfaces push registration failure instead of reporting granted', async () => {
      (window as any).Notification = {
        permission: 'default',
        requestPermission: vi.fn().mockResolvedValue('granted'),
      };
      const origSW = navigator.serviceWorker;
      const origPushManager = (window as any).PushManager;
      Object.defineProperty(navigator, 'serviceWorker', {
        value: {
          register: vi.fn().mockResolvedValue({}),
          ready: Promise.resolve({ pushManager: { getSubscription: vi.fn() } }),
        },
        configurable: true,
      });
      (window as any).PushManager = class {};
      try {
        // No VAPID key in the test env, so subscription registration fails.
        const res = await requestNotificationPermission('user-1');
        expect(res.granted).toBe(false);
        expect(res.reason).toBe('push_registration_failed');
        expect(localStorage.getItem('loop_notifications_enabled')).toBe('false');
      } finally {
        Object.defineProperty(navigator, 'serviceWorker', { value: origSW, configurable: true });
        (window as any).PushManager = origPushManager;
      }
    });
  });

  describe('sendLocalNotification', () => {
    it('returns false if notification is not enabled', async () => {
      localStorage.setItem('loop_notifications_enabled', 'false');
      const res = await sendLocalNotification('Test Notification');
      expect(res).toBe(false);
    });

    it('creates standard Notification when permission is granted and SW is not available', async () => {
      localStorage.setItem('loop_notifications_enabled', 'true');
      const notificationSpy = vi.fn();
      (window as any).Notification = Object.assign(notificationSpy, {
        permission: 'granted',
        requestPermission: vi.fn(),
      });

      const res = await sendLocalNotification('Hello Ride', { body: 'Ready to go' });
      expect(res).toBe(true);
      expect(notificationSpy).toHaveBeenCalledWith('Hello Ride', expect.objectContaining({
        body: 'Ready to go',
      }));
    });
  });

  describe('urlBase64ToUint8Array', () => {
    it('converts base64 url-safe string to Uint8Array', () => {
      // "hello" in base64 is aGVsbG8=
      const arr = urlBase64ToUint8Array('aGVsbG8');
      expect(arr instanceof Uint8Array).toBe(true);
      const decoded = new TextDecoder().decode(arr);
      expect(decoded).toBe('hello');
    });
  });

  describe('subscribeToPushNotifications & unsubscribeFromPushNotifications', () => {
    it('returns push_unsupported when service worker or PushManager is absent', async () => {
      const origSW = navigator.serviceWorker;
      delete (navigator as any).serviceWorker;

      const res = await subscribeToPushNotifications('user-1');
      expect(res.success).toBe(false);
      expect(res.error).toBe('push_unsupported');

      const unsub = await unsubscribeFromPushNotifications('user-1');
      expect(unsub.success).toBe(true);

      Object.defineProperty(navigator, 'serviceWorker', { value: origSW, configurable: true });
    });

    it('unsubscribe cannot hang sign-out when serviceWorker.ready never resolves, and reports failure honestly', async () => {
      vi.useFakeTimers();
      const origSW = navigator.serviceWorker;
      const origPushManager = (window as any).PushManager;
      Object.defineProperty(navigator, 'serviceWorker', {
        value: { ready: new Promise(() => {}) },
        configurable: true,
      });
      (window as any).PushManager = class {};
      try {
        const pending = unsubscribeFromPushNotifications('user-1');
        await vi.advanceTimersByTimeAsync(3000);
        const res = await pending;
        // Bounded (sign-out proceeds); fallback row delete completes here,
        // so delivery is off and success is honest.
        expect(pushDeleteEq).toHaveBeenCalledWith('user_id', 'user-1');
        expect(res.success).toBe(true);
        expect(res.stillSubscribed).toBe(false);
      } finally {
        vi.useRealTimers();
        Object.defineProperty(navigator, 'serviceWorker', { value: origSW, configurable: true });
        (window as any).PushManager = origPushManager;
      }
    });

    it('unsubscribe cannot hang when getSubscription never resolves, and does not claim OFF', async () => {
      vi.useFakeTimers();
      const origSW = navigator.serviceWorker;
      const origPushManager = (window as any).PushManager;
      Object.defineProperty(navigator, 'serviceWorker', {
        value: {
          ready: Promise.resolve({
            pushManager: { getSubscription: () => new Promise(() => {}) },
          }),
        },
        configurable: true,
      });
      (window as any).PushManager = class {};
      try {
        const pending = unsubscribeFromPushNotifications('user-1');
        await vi.advanceTimersByTimeAsync(3000);
        const res = await pending;
        expect(res.success).toBe(false);
        expect(res.stillSubscribed).toBe(true);
      } finally {
        vi.useRealTimers();
        Object.defineProperty(navigator, 'serviceWorker', { value: origSW, configurable: true });
        (window as any).PushManager = origPushManager;
      }
    });

    it('unsubscribe cannot hang when subscription.unsubscribe never resolves, and does not claim OFF', async () => {
      vi.useFakeTimers();
      const origSW = navigator.serviceWorker;
      const origPushManager = (window as any).PushManager;
      Object.defineProperty(navigator, 'serviceWorker', {
        value: {
          ready: Promise.resolve({
            pushManager: {
              getSubscription: () =>
                Promise.resolve({
                  endpoint: 'https://push.example/abc',
                  unsubscribe: () => new Promise(() => {}),
                }),
            },
          }),
        },
        configurable: true,
      });
      (window as any).PushManager = class {};
      try {
        const pending = unsubscribeFromPushNotifications('user-1');
        await vi.advanceTimersByTimeAsync(3000);
        const res = await pending;
        expect(res.success).toBe(false);
        expect(res.stillSubscribed).toBe(true);
      } finally {
        vi.useRealTimers();
        Object.defineProperty(navigator, 'serviceWorker', { value: origSW, configurable: true });
        (window as any).PushManager = origPushManager;
      }
    });

    it('unsubscribe surfaces a refused unsubscribe (returns false) as still subscribed', async () => {
      const origSW = navigator.serviceWorker;
      const origPushManager = (window as any).PushManager;
      Object.defineProperty(navigator, 'serviceWorker', {
        value: {
          ready: Promise.resolve({
            pushManager: {
              getSubscription: () =>
                Promise.resolve({
                  endpoint: 'https://push.example/abc',
                  unsubscribe: () => Promise.resolve(false),
                }),
            },
          }),
        },
        configurable: true,
      });
      (window as any).PushManager = class {};
      try {
        const res = await unsubscribeFromPushNotifications('user-1');
        expect(res.success).toBe(false);
        expect(res.stillSubscribed).toBe(true);
      } finally {
        Object.defineProperty(navigator, 'serviceWorker', { value: origSW, configurable: true });
        (window as any).PushManager = origPushManager;
      }
    });

    it('unsubscribe cannot hang when the fallback row delete never resolves, and does not claim OFF', async () => {
      vi.useFakeTimers();
      const origSW = navigator.serviceWorker;
      const origPushManager = (window as any).PushManager;
      Object.defineProperty(navigator, 'serviceWorker', {
        value: { ready: new Promise(() => {}) },
        configurable: true,
      });
      (window as any).PushManager = class {};
      pushDeleteEq.mockReturnValue(new Promise(() => {}));
      try {
        const pending = unsubscribeFromPushNotifications('user-1');
        // SW-ready timeout (3s) then fallback-delete timeout (3s).
        await vi.advanceTimersByTimeAsync(6000);
        const res = await pending;
        expect(res.success).toBe(false);
        expect(res.stillSubscribed).toBe(true);
      } finally {
        pushDeleteEq.mockImplementation(() => { const p: any = Promise.resolve({ error: null }); p.eq = pushDeleteEq; return p; });
        vi.useRealTimers();
        Object.defineProperty(navigator, 'serviceWorker', { value: origSW, configurable: true });
        (window as any).PushManager = origPushManager;
      }
    });
  });

  describe('getNotificationState (derived, honest toggle state)', () => {
    const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123';
    let origSW: any;
    let origPushManager: any;

    function installPushEnv(subscription: any, subscribeImpl?: any) {
      origSW = navigator.serviceWorker;
      origPushManager = (window as any).PushManager;
      (window as any).Notification = { permission: 'granted', requestPermission: vi.fn() };
      Object.defineProperty(navigator, 'serviceWorker', {
        value: {
          ready: Promise.resolve({
            pushManager: {
              getSubscription: () => Promise.resolve(subscription),
              subscribe:
                subscribeImpl ??
                (() =>
                  Promise.resolve({
                    endpoint: ENDPOINT,
                    toJSON: () => ({
                      endpoint: ENDPOINT,
                      keys: { p256dh: 'k', auth: 'a' },
                    }),
                  })),
            },
          }),
        },
        configurable: true,
      });
      (window as any).PushManager = class {};
    }

    afterEach(() => {
      if (origSW !== undefined) {
        Object.defineProperty(navigator, 'serviceWorker', { value: origSW, configurable: true });
      }
      (window as any).PushManager = origPushManager;
      delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    });

    it('ON only when device subscription matches a server row for this user', async () => {
      installPushEnv({ endpoint: ENDPOINT });
      pushState.rows = [{ endpoint: ENDPOINT }];
      const state = await getNotificationState('user-a');
      expect(state.enabled).toBe(true);
      expect(localStorage.getItem('loop_notifications_enabled_owner')).toBe('user-a');
    });

    it('shared device: another account flag + subscription does not make this user ON', async () => {
      installPushEnv({ endpoint: ENDPOINT });
      // Flag belongs to user-a; server rows for user-b: none.
      setNotificationEnabled(true, 'user-a');
      pushState.rows = [];
      const state = await getNotificationState('user-b');
      expect(state.enabled).toBe(false);
      // User-a's flag is left untouched for them.
      expect(localStorage.getItem('loop_notifications_enabled')).toBe('true');
      expect(localStorage.getItem('loop_notifications_enabled_owner')).toBe('user-a');
    });

    it('flag ON for this user but subscription gone: re-registers and shows ON', async () => {
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'aGVsbG8';
      installPushEnv(null);
      setNotificationEnabled(true, 'user-a');
      pushState.rows = [];
      const state = await getNotificationState('user-a');
      expect(state.enabled).toBe(true);
      expect(state.reregistered).toBe(true);
    });

    it('flag ON for this user but re-registration fails: shows OFF and clears flag', async () => {
      // No VAPID key -> subscribeToPushNotifications fails.
      installPushEnv(null);
      setNotificationEnabled(true, 'user-a');
      pushState.rows = [];
      const state = await getNotificationState('user-a');
      expect(state.enabled).toBe(false);
      expect(localStorage.getItem('loop_notifications_enabled')).toBe('false');
    });

    it('explicit OFF flag is never resurrected by a leftover server row', async () => {
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'aGVsbG8';
      installPushEnv(null);
      setNotificationEnabled(false, 'user-a');
      pushState.rows = [{ endpoint: ENDPOINT }];
      const state = await getNotificationState('user-a');
      expect(state.enabled).toBe(false);
    });

    it('permission not granted: OFF regardless of flag', async () => {
      installPushEnv({ endpoint: ENDPOINT });
      (window as any).Notification = { permission: 'denied', requestPermission: vi.fn() };
      setNotificationEnabled(true, 'user-a');
      pushState.rows = [{ endpoint: ENDPOINT }];
      const state = await getNotificationState('user-a');
      expect(state.enabled).toBe(false);
    });
  });
});
