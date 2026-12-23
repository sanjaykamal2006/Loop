# Google Play Store (TWA) Build & Deployment Guide for LOOP

This document provides a step-by-step guide to generating an Android App Bundle (`.aab`) for **LOOP** using Google's **Bubblewrap CLI (Trusted Web Activity)** and publishing it to the Google Play Store.

---

## 1. Prerequisites
Ensure you have the following installed on your machine:
- **Node.js**: v22.12 or newer (CI uses Node 24)
- **Java Development Kit (JDK)**: JDK 17 or JDK 21 (Bubblewrap will guide or download automatically if missing)
- **Android SDK command-line tools**: Bubblewrap handles installation during first run if not already installed.

---

## 2. Install Bubblewrap CLI
Install Google's official Bubblewrap CLI globally:

```bash
npm install -g @bubblewrap/cli
```

Verify installation:
```bash
bubblewrap --version
```

---

## 3. Prepare Your Production Domain
Before building the APK/AAB for production, ensure your Next.js app is deployed to your production domain (production is `https://loop-app.runs-on.dev`).

`bubblewrap.json` in this repo is already configured for production
(`"host": "loop-app.runs-on.dev"`, icon/maskable/manifest URLs on the same
origin). Verify those values still match the deployed domain before
building; only change them if you are building against a different domain.

---

## 4. Initialize & Build the Android App

### Step 4.1: Initialize Project
In a dedicated build directory (e.g., `twa-build/`), run:

```bash
bubblewrap init --manifest https://YOUR_PRODUCTION_DOMAIN/manifest.webmanifest
```

Bubblewrap will read your `manifest.webmanifest` and prompt for details:
- **Application name**: `LOOP`
- **Short name**: `LOOP`
- **Application ID / Package ID**: `app.loop.twa`
- **Display mode**: `standalone`
- **Status bar color**: `#000000`
- **Navigation bar color**: `#000000`
- **Key store path & password**: Bubblewrap will prompt to create a new signing keystore (`android.keystore`). **Keep this file and password extremely secure!**

### Step 4.2: Build the Android App Bundle (AAB)
Run the build command:

```bash
bubblewrap build
```

This compiles your TWA and outputs:
- `app-release-bundle.aab` (The signed Android App Bundle to upload to Google Play)

---

## 5. Extract SHA-256 Fingerprint & Update Digital Asset Links

For the Android app to run full-screen without showing a browser URL address bar, Android requires domain verification via `/.well-known/assetlinks.json`.

### Extract SHA-256 Fingerprint from Keystore:
```bash
keytool -list -v -keystore android.keystore -alias android
```
Look for the line:
```
Certificate fingerprints:
  SHA256: 12:34:56:78:9A:BC:DE:F0:...
```

### Update Digital Asset Links in LOOP:
The app serves `/.well-known/assetlinks.json` from the route handler
`src/app/.well-known/assetlinks.json/route.ts`. Until a real fingerprint is
configured it serves an **empty association list** — the previous static file
shipped an all-zero placeholder digest that never verified any app.

1. Set the environment variable(s) in Vercel (comma-separate multiple
   fingerprints, e.g. Play App Signing certificate + your upload key):
```
ASSETLINKS_SHA256=YOUR_SHA256_FINGERPRINT_HERE
NEXT_PUBLIC_PACKAGE_NAME=app.loop.twa
```
2. Deploy to production and verify in your browser:
Visit `https://YOUR_PRODUCTION_DOMAIN/.well-known/assetlinks.json` — it must
show your real fingerprint(s), never an empty array or a placeholder.
3. Validate with Google's statement list generator:
`https://developers.google.com/digital-asset-links/tools/generator`

---

## 6. Google Play Console Submission Steps

### Step 6.1: Create App
1. Go to [Google Play Console](https://play.google.com/console).
2. Click **Create app**.
3. App name: `LOOP`
4. Default language: `English (United States)` or `English (India)`
5. App or game: `App`
6. Free or paid: `Free`
7. Accept declarations and click **Create app**.

### Step 6.2: Set Up Store Listing
Go to **Grow → Store presence → Main store listing**:
- **App Name**: `LOOP`
- **Short Description**:
  `Coordinate shared autos/cabs with VIT-AP students: post, join, chat.` (Play short-description limit is 80 characters; this is 68.)
- **Full Description**: Write it from the root `README.md` "What it does"
  section, keeping its honest limits (SOS composes a message you send
  yourself; Loop has no fare-split calculator and collects no ride payments, but the app does link to an optional voluntary UPI tip to the creator personally, outside Loop, which Loop does not process or record and which unlocks nothing — declare it that way, not as "no payments" full stop; single campus,
  VIT-AP only). There is no `playstore/` directory in this repo.
- **App Icon**: Upload `public/icon-512.png` (512 x 512).
- **Feature Graphic**: Upload `public/feature-graphic.png` (1024 x 500).
- **Phone Screenshots**: Upload `screenshot-1.png` through `screenshot-7.png` from `public/screenshots/`.

### Step 6.3: App Content & Policy Declarations
In **Policy and programs → App content**:
1. **Privacy Policy**: Enter `https://YOUR_PRODUCTION_DOMAIN/privacy`
2. **App Access**: Sign-in is required and signup is gated to VIT-AP institutional email domains plus approved whitelist addresses, so reviewers cannot self-register. Provide a test account (email/password) with reviewer access instructions; do not declare unrestricted reviewer access.
3. **Ads**: Select "No, my app does not contain ads".
4. **Content Rating**: Complete the questionnaire honestly (Utility/Communication/Social & Transport, user-generated chat, location sharing). The rating is whatever the questionnaire assigns — do not pre-declare a young-child/everyone rating for an app with open chat and location sharing; treat the rating as unknown until Play assigns it.
5. **Target Audience**: Adults (institutional-email account holders; the app has no age check and does not verify age or student status).
6. **Data Safety Section** — declare the full inventory, not a subset:
   - Personal info: email address, display name, registration number, gender (self-reported), bio, profile photo (private bucket, served via signed URLs expiring after 15 minutes and minted only for users who can already see the owner in a ride context or on the fare board; anyone handed a signed URL can fetch it until it expires; avatar objects are deleted via the Storage API on replace/account deletion, but cached copies on other devices may persist). Before joining a live ride, signed-in users see only the host's and members' name, avatar, and college-email-verified tick (server-computed account domain only — not identity or student-status verification) — not reg no, gender, or bio; the ride roster is the sole source of reg no/gender/bio — only to creator/members, 48 hours before departure until expiry, never cancelled (own row full; UI reg only on own profile) — and direct profile reads are self-only; registration numbers are unique (case-insensitive) and locked once set for clients; expected-fares board shows name and avatar only and hides block-pair posts. Display name/bio cannot contain phone/email. Ride bans (`loop_bans`) are stored when a host removes a member; the banned user can see their own ban.
   - Phone numbers: the user's optional number, plus third-party emergency-contact and private trusted-driver names/numbers the user saves, the user's per-ride phone-sharing consent flag (sharing off by default, opt-in per ride), and shared-driver-directory data the user submits (driver name, vehicle and phone number — the number is visible to signed-in Loop members (students, faculty and approved whitelist accounts) so they can call the driver — plus their thumbs-up/down votes and any reports; self-reported by Loop users, not verified, aggregate rating counts/percentage withheld server-side as NULL until at least 5 votes; directory visible to signed-in Loop members; reports are insert/read-own only, the first report hides the listing immediately and queues it for review, reports enter a best-effort admin review queue with no SLA and no promise a report will be reviewed, acted on, or the listing restored, moderation can restore/remove/keep hidden, at most 3 driver reports per reporter per 24 hours, deleting and re-adding the same driver starts a fresh listing, and a submitter can always delete their own listing even if reported or hidden — votes deleted with it, reports kept without the listing attached and with the reason scrubbed; submitters cannot edit a listing or delete anyone else's). Phone-sharing consent is reset for every member if the host moves departure earlier or changes the route, and each member must opt in again before any number is revealed. Also declare: rider reports the user files (category, optional note, optional ride link; private, best-effort admin review queue, no SLA or guaranteed action; resolved reports purged 90 days after resolution, unresolved 180 days after filing) and people the user blocks (private; mutual member-level separation — neither side can see/join any ride the other is in, phone/roster/display hidden across the pair, co-members both lose that ride's chat read-others/post/edit but are not ejected), and private route alerts (from/to/date, cap 5 active, expire after their date, owner-only; host told neither who nor how many). You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back.
   - Location: one-time GPS pins the user posts in chat or includes in an SOS message (no live/background tracking; a ride SOS also includes the ride host's name and, when Loop can load it from the ride roster, the host's registration number (omitted if that lookup fails); with no active ride the SOS is location-only and names no host; location pins posted before a member joined are hidden from that late joiner); ride origin/destination (create/edit/route-alert fields offer 10 common places (VIT-AP Campus, Vijayawada Railway Station, Vijayawada Bus Stand, Vijayawada Airport, Secretariat, Mangalagiri, Tadepalli, Vijayawada, PVP Mall and Trendset Mall) plus Other free text; fare locations are free text only; return trips inherit the route; broadcast route/purpose/fare-location fields reject phone-like digit runs and email addresses).
   - Messages: group chat content, including GPS pins (pins posted before a member joined are hidden from that late joiner; author/host still see them) — deleting a message removes it for everyone, including members who already loaded it and from the on-device cache (copies/screenshots already taken are not recalled) — plus a message-reactions field (no reaction UI is currently wired up) and server-side chat read state. Chat messages are also cached in on-device localStorage; a new chat message can trigger a generic chat ping to the ride's other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes (plus, while the app is open, a generic local alert with no message content and an unread dot); push-throttling metadata (chat, route-alert and ride-update caps, in `rate_limits`) is stored to enforce the caps and expires by its window.
   - App activity / device or other IDs: browser push endpoint and subscription keys (fixed-template pushes: the join-alert payload contains the joiner's display name and the ride destination; the host-cancel alert to joined members contains the destination only, no host name; the chat ping contains the destination only, no sender name and no message text, capped at one per ride per recipient per 10 minutes; departure reminders about 1h/15m before departure contain the destination and approximate minutes only and are best-effort, sent by the repo's reminders scheduler workflow calling the reminders route every ~5 minutes once the owner sets the secret in Vercel + GitHub — otherwise not sent at all; route-alert match pushes contain the route only, no host name; host ride-update pings contain the destination only plus the phone-sharing-reset fact when it happened, capped one per ride/recipient/10 minutes; warning/report-outcome/waiting-list/suspension pushes with fixed generic copy, in-app notification reliable, no email, actor pushes block-filtered); reminder/alert dedupe metadata (which ride/member/alert was pinged, and when) is stored server-side; diagnostics (error message, stack trace, page path, user-agent) sent to server logs; rate-limit keys containing IP addresses and, for signed-in actions, user IDs; on-device localStorage including the Supabase auth token, profile/ride/chat caches and emergency contacts, and service-worker Cache Storage (avatars/images/app shell, not cleared on sign-out).
   - Sharing: live ride routes are visible to signed-in users; phone sharing is off by default and opt-in per ride: a member's number is shown only to co-members of that same ride who have also opted to share their own number, and only from 2 hours before departure through the ride window. Sharing requires your own number on file, and someone who joins inside the 2-hour window sees your number only if you re-share after they join. Numbers are self-reported and not verified by Loop: a plausible Indian mobile only, one account per number. Consent is reset for all members if the host moves departure earlier or changes the route; emergency contacts and the private trusted-driver list are stored on Loop's server under the user's account and are owner-only (emergency contacts also cached on-device for SOS; a failed sync is surfaced and leaves them only on that device until a later save syncs), while the shared driver directory (name, vehicle and phone number, self-reported and unverified) is visible to signed-in Loop members, who can see the number and call the driver; ride invite links open the exact ride only after login by an eligible signed-in Loop member, so forwarding a link does not grant access to anyone else; SOS content (host name, and host registration number when the roster lookup succeeds; location-only with no host when there is no active ride) goes to WhatsApp/SMS and Google Maps when the user sends it; push alerts are best-effort (a host cancellation does not guarantee joined members are notified), tapping a push opens the ride it is about whether the app was closed or already open, and push alerts go through the browser vendor's push service; data is processed by Supabase and Vercel.
   - Purpose: App functionality, Account management.
   - Encrypted in transit: Yes (HTTPS).
   - Data deletion: Yes, in-app account deletion (`Profile → Delete Account`) — with the residue limits stated in the privacy policy (hosted-ride route/time/fare and scrubbed messages until purge; backups/logs not erased; and, if a daily cap or ride ban is still active at deletion, or the user has shared-driver votes/reports, or people have blocked/reported them, a hashed-email tombstone — SHA-256 of the email, no email stored — kept at most 62 days to restore the cap/ban, the user's shared-driver votes, the IDs of drivers they reported (no reason text), who blocked them and reports about them (no note text) on re-registration with the same email (deleting and re-registering does not evade blocks/reports/caps; own blocks/reports are not restored; a different email evades), nothing stored only when none of that applies; reports the user filed survive anonymised (rider: identity removed; driver: link removed, reason scrubbed); localStorage caches cleared on that device, service-worker Cache Storage not cleared; deletion also deletes route alerts, the user's own reports/blocks, and their per-ride phone-sharing consent flags, while a directory entry they submitted survives with `added_by` set to NULL — driver name/vehicle/phone number remain listed — and push-throttle rate-limit metadata expires by its window). Rides and messages are purged 7 days after the scheduled departure (cancelled rides kept until departure + 7 days), expected-fare posts are purged after 30 days, expired route alerts and reminder/alert dedupe logs older than 30 days are purged daily, and resolved reports 90 days after resolution / unresolved reports 180 days after filing — by scheduled jobs, which are a mechanism, not a guarantee.

### Step 6.4: Release & Rollout
1. Go to **Release → Production** (or **Closed testing** for internal rollout first).
2. Click **Create new release**.
3. Upload `app-release-bundle.aab`.
4. Enter Release notes:
   `Initial release of LOOP: purpose-based campus ride coordination for VIT-AP institutional-email account holders and approved whitelist addresses.`
5. Review and rollout!
