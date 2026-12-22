import { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'LOOP',
    short_name: 'LOOP',
    description: 'Rides go better in Loop. Purpose-based ride coordination for VIT-AP institutional-email account holders (students and faculty) plus approved whitelist addresses.',
    start_url: '/',
    id: '/',
    display: 'standalone',
    background_color: '#000000',
    theme_color: '#000000',
    orientation: 'portrait',
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-512-maskable.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/logo.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
    ],
    screenshots: [
      {
        src: '/screenshots/screenshot-1.png',
        sizes: '472x1024',
        type: 'image/png',
        form_factor: 'narrow',
        label: 'LOOP Campus Cab & Auto Sharing',
      },
      {
        src: '/screenshots/screenshot-2.png',
        sizes: '472x1024',
        type: 'image/png',
        form_factor: 'narrow',
        label: 'Simple Sign In & Sign Up',
      },
      {
        src: '/screenshots/screenshot-3.png',
        sizes: '472x1024',
        type: 'image/png',
        form_factor: 'narrow',
        label: 'Explore and Join Campus Rides',
      },
      {
        src: '/screenshots/screenshot-4.png',
        sizes: '472x1024',
        type: 'image/png',
        form_factor: 'narrow',
        label: 'Create a Loop Ride',
      },
      {
        src: '/screenshots/screenshot-5.png',
        sizes: '472x1024',
        type: 'image/png',
        form_factor: 'narrow',
        label: 'Ride Coordination & Group Chat',
      },
      {
        src: '/screenshots/screenshot-6.png',
        sizes: '472x1024',
        type: 'image/png',
        form_factor: 'narrow',
        label: 'Member Profile & Customization',
      },
      {
        src: '/screenshots/screenshot-7.png',
        sizes: '472x1024',
        type: 'image/png',
        form_factor: 'narrow',
        label: 'Emergency Contacts & SOS Composer',
      },
    ],
    categories: ['transportation', 'social', 'travel'],
    lang: 'en',
    dir: 'ltr',
    prefer_related_applications: false,
    ...({
      privacy_policy: '/privacy',
    } as Record<string, unknown>),
  };
}
