"use client";

import React from "react";
import { ChevronLeft } from "lucide-react";

interface PrivacyPolicyViewProps {
  onBack: () => void;
}

export default function PrivacyPolicyView({ onBack }: PrivacyPolicyViewProps) {
  return (
    <div className="flex flex-col h-[100dvh] max-w-md mx-auto relative overflow-hidden bg-black text-white font-sans loop-dark-surface">
      {/* Header */}
      <div className="flex items-center px-4 h-16 border-b border-white/10 shrink-0">
        <button
          onClick={onBack}
          className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-white/5 active:scale-90 transition-all"
        >
          <ChevronLeft size={24} />
        </button>
        <h1 className="text-xl font-bold ml-2 text-[#FFC554]">Privacy Notice</h1>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-6 py-8 space-y-8 scrollbar-hide">
        <div>
          <p className="text-sm text-white/60 font-medium">Last Updated: December 23, 2026</p>
        </div>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">1. Who We Are</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            LOOP is a ride coordination platform for people with VIT-AP institutional email accounts (students and faculty) plus a small number of approved whitelist addresses, created by Sanjay Kamal S (24MIC7130, VIT-AP University). Loop does not verify age, gender, registration numbers, or student status against university records.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">2. What We Collect & Why</h2>
          <ul className="text-sm text-white/80 leading-relaxed space-y-2 list-disc pl-4">
            <li><strong>Email address</strong> — for account creation and login; an institutional domain shows control of an inbox, not verified student status</li>
            <li><strong>Display name & avatar</strong> — visibility: before joining a live ride, signed-in users see only display fields — the host&apos;s and members&apos; name, avatar, and college-email-verified tick (server-computed from account domain; student status is not verified) (female-only rides only to users whose self-reported gender is female) — not registration number, gender, or bio. The ride roster is the sole source of registration number, gender and bio — only to the creator/members, only from 48 hours before departure until ride expiry, never for a cancelled ride (your own roster row is always full); direct profile reads are self-only; on the expected-fares board only your name and avatar are shown and block-pair posts are hidden. Avatars are in a private storage bucket, served via signed URLs that expire after 1 hour and are minted only for users who can already see you in a ride context or on the fare board; anyone handed a signed URL can fetch the image until it expires. Replacing/deleting your avatar deletes the stored object via the Storage API, but cached copies on other devices (including service-worker caches) may persist</li>
            <li><strong>Password</strong> — hashed by Supabase Auth; Loop does not store plaintext passwords</li>
            <li><strong>Gender</strong> — self-reported, editable in your profile (locked while you are in an active female-only ride), and used for the "Female Only" ride filter (female-only means self-reported female); not verified. It is shown in the ride roster only to the creator/members from 48 hours before departure until ride expiry (never for a cancelled ride), and direct profile reads are self-only, not to users who have not joined your ride. A host cannot turn female-only off once a non-host member has joined</li>
            <li><strong>Registration number</strong> — shown in the roster only as above, in the app UI only on your own profile page, and direct profile reads are self-only, not to users who have not joined your ride; self-entered or taken from your email, not verified against university records; unique (case-insensitive) and locked once set and not editable in the app</li>
            <li><strong>Bio (optional)</strong> — short personal description; shown in the roster only as above and otherwise limited to yourself and your co-members (ending 7 days after the ride ends or its status last changes), not to users who have not joined your ride</li>
            <li><strong>Phone number (optional) &amp; sharing consent</strong> — sharing is off by default and opt-in per ride (Loop stores your per-ride consent choice); your number is shown only to co-members of that ride who also opted to share theirs, and only from 2 hours before departure through the ride window. Sharing requires your own number on file, and someone who joins inside the 2-hour window sees your number only if you re-share after they join. Numbers are self-reported and not verified by Loop: a plausible Indian mobile only, one account per number. If the host moves departure earlier or changes the route, sharing resets to off for everyone and each member must opt in again. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back.</li>
            <li><strong>Ride data</strong> — a live ride&apos;s origin and destination are visible to signed-in non-members; the create-ride, edit-ride and route-alert place fields offer 10 common places plus Other (type your own; fare locations are free text only, return trips inherit the route), and broadcast fields (start, destination, purpose, fare locations) reject phone-like digit runs (10+ digits) and email addresses. Chat messages stay in the chat history, but GPS/location pins posted before a member joined are hidden from that late joiner (author and host still see them). Ride invite links open that exact ride after login; only signed-in Loop members (institutional-email or approved whitelist accounts) can open them, so forwarding a link to someone without an eligible account does not give them access — they will be asked to sign in first</li>
            <li><strong>Emergency contacts &amp; private trusted drivers</strong> — names and phone numbers of other people that you save; both lists are stored on Loop&apos;s server under your account (emergency contacts also cached on your device for SOS; if syncing them fails, Loop tells you and they remain only on that device until a later save syncs), these lists are owner-only (other users cannot see them), and Loop does not verify them. Separately, the shared driver directory lists driver name, vehicle and phone number (the number is visible to signed-in Loop members (students, faculty and approved whitelist accounts) so they can call the driver), self-reported by Loop users and not verified; the directory is visible to signed-in Loop members, any signed-in Loop member can give a listed driver one thumbs-up or thumbs-down, the aggregate rating counts and percentage are withheld server-side (returned as NULL) until at least 5 votes, and Loop stores directory entries, votes, and reports. Reports about a listing are insert-and-read-your-own only — other Loop members cannot see your report. The first report hides the listing immediately and queues it for best-effort manual review in an admin queue; no SLA and no promise it will be reviewed, acted on, or restored — moderation can restore/remove/keep hidden, any later report re-hides it, at most 3 driver reports per reporter per 24 hours, and deleting + re-adding the same driver starts a fresh listing. If you submit a listing, you can always delete your own listing, even if reported or hidden (votes deleted with it; reports kept without the listing attached and with the reason scrubbed). You cannot edit a listing or delete anyone else's; a listing whose submitter account is gone can only be removed by moderation. A listing or rating is not a safety guarantee. SOS hands a composed message — including your name and registration number (if set) and, for a ride SOS, the ride host&apos;s name and, when Loop can load it from the ride roster, the host&apos;s registration number (omitted if that lookup fails; location-only with no host when there is no active ride), plus a Google Maps pin link — to WhatsApp/SMS on your phone for you to send</li>
            <li><strong>Push data</strong> — if you enable notifications, your browser push endpoint and subscription keys, delivered via your browser vendor&apos;s push service. Loop sends fixed-template pushes: a host join alert containing the joiner&apos;s display name and the destination in the payload; a member cancel alert (when the host cancels a ride you joined) containing the destination only, no host name; a generic chat ping to the ride&apos;s other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes; departure reminders about 1 hour and 15 minutes before departure (destination and approximate minutes only), best-effort and only sent once Loop&apos;s reminder scheduler is configured, otherwise not sent at all; route-alert matches (route only, no host name) on creation, return trip, or edit into a match; host ride-update pings (destination only, plus the phone-sharing-reset fact when it happened, capped one per ride/recipient/10 minutes), and warning/report-outcome/waiting-list seat-offer/suspension pushes (fixed generic copy; in-app notification is the reliable channel, no email warning; actor-triggered pushes are block-filtered). Loop stores push-throttling metadata (chat, route-alert and ride-update caps) and reminder/alert dedupe records (which ride/recipient/alert was pinged, and when); dedupe records older than 30 days are purged and throttle metadata expires by its window. While the app is open, chat messages also raise a generic local alert (no message text, no sender name) plus an in-app unread dot</li>
            <li><strong>Account-deletion tombstone</strong> — if you delete your account while a daily cap or ride ban is still active, or you have shared-driver votes/reports, or people have blocked/reported you: a SHA-256 hash of your email (the email itself is not stored), the still-active cap counts (including report/block cap use), the IDs of live rides you are banned from, your shared-driver votes, the IDs of drivers you reported (no reason text), who blocked you, and reports about you (reporter/category/ride/time, no note text), kept for at most 62 days so re-registering with the same email re-applies them; your own blocks/reports are not restored and a different email evades it; it is deleted once restored or expired. Nothing is stored only if none of that applies. Reports you filed survive deletion anonymised (rider: identity removed; driver: link removed, reason scrubbed)</li>
            <li><strong>Diagnostics & rate limits</strong> — on app errors: error message, stack trace, page path, timestamp, and browser user-agent, written to Vercel server logs; rate-limit records contain keys with your IP address and, for signed-in actions, your user ID</li>
            <li><strong>On-device storage</strong> — localStorage copies of your profile, rides, members, emergency contacts, SOS ride manifest, cached chat messages, an offline session snapshot, and your Supabase auth token (the session access/refresh tokens that keep you signed in, stored in localStorage, not a cookie); plus service-worker Cache Storage copies of avatars, images, and the app shell, which are not cleared when you sign out</li>
            <li><strong>Ride bans & chat read state</strong> — if a host removes you, a ban record (loop_bans) is stored for that ride: you cannot rejoin it unless the host lifts the ban, and you can see your own ban record. Loop also stores your chat read state (for the unread dot). Messages carry a reactions field in the database, but the app offers no way to add a reaction; any stored reaction data is excluded from data export and scrubbed on account deletion. A host can only ban a current member or a former member who messaged in that ride, and banning does not unlock your profile fields to the host</li>
            <li><strong>Rider reports, warnings &amp; blocks</strong> — you can report only a co-rider who actually took a ride with you (participation ledger kept to check this, purged 180 days after departure), only once the ride has ended or 2 hours after departure, up to 30 days after departure (a cancelled ride, or one ended before departure, can never be reported on) (category, optional note up to 500 characters, ride link). Reports are private, undoable, and queued for best-effort manual review with no SLA and no guarantee of action, timeline, or reply (at most 5 per 24 hours, one active per person per ride; resolved reports purged 90 days after resolution, unresolved 180 days after filing). If 5 different co-riders report the same person across at least 3 different rides (at most 2 reports from any one ride count toward a warning), Loop issues a warning and tells each reporter action was taken; the owner may ban them (freeze + Auth ban). Warning points (report cluster 3, host no-show 1, late host cancel 1; 3 = warning) expire after 180 days and are consumed by a warning; warnings/notifications/sanctions about you are shown in-app (best-effort push, no email). Blocks are private (not notified, no way to confirm) and mutual, member-level separation — neither of you can see or join any ride the other is in (host or member), phone numbers are never revealed across the pair, roster/display profile and fare-board posts are hidden from each other, and actor-triggered pushes about each other are not sent; blocking does not eject either of you from a ride you are already in together, but both of you lose that ride&apos;s chat (read others&apos;/post/edit; deleting your own messages still works) while both remain in it (at most 20 new blocks per 24 hours, 200 total; profile lists blocked people for unblocking). Waiting-list entries are stored while you wait; resolved entries purged after 30 days</li>
            <li><strong>Private route alerts</strong> — from/to/date alerts you set (at most 5 active, date at most 60 days ahead) are visible only to you, are not posted anywhere, and the host is told neither who nor how many were alerted; matching covers creation, return trips and edits into a match, understands common-place aliases, a generic word alone will not match a specific place, free text matches by wording, at most 50 recipients (earliest-set first) per ride and one push per host/date/24h, block pairs excluded; they expire after their date and are purged by scheduled jobs. This list is the full inventory, including the on-device items above</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">3. How We Use Your Data</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            Your data is used to provide LOOP&apos;s ride coordination service, including best-effort fixed-template push alerts: to a ride host when someone joins their ride (the template contains the joiner&apos;s display name and the destination), to joined members when the host cancels their ride (destination only, no host name), a generic chat ping to the ride&apos;s other members when a new chat message arrives (destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes), departure reminders about 1 hour and 15 minutes before departure (destination and approximate minutes only; only once Loop&apos;s reminder scheduler is configured, otherwise not sent at all), route-alert matches (route only, no host name), host ride-update pings (destination only, plus the phone-sharing-reset fact, capped one per ride/recipient/10 minutes), and warning/report-outcome/waiting-list/suspension pushes (fixed generic copy; in-app notification is the reliable channel, no email warning; actor-triggered pushes are block-filtered). Those are the only pushes Loop sends; while the app is open there is also the generic local alert and unread dot. Delivery is not guaranteed. We do not sell, rent, or share your personal data with advertisers or data brokers.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">4. Payments &amp; Tips</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            Loop collects no ride payments, shows no ads, and never sells or
            monetizes your personal information. The one money flow the app
            links to is an optional &quot;Buy Creator a Coffee&quot; tip: a
            voluntary UPI payment to the creator personally, outside Loop.
            Loop does not process, record, or take a cut of tips, they are
            not earmarked for server costs, and they unlock nothing — your
            UPI app handles the payment, not Loop.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">5. Third-Party Services</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            LOOP uses Supabase (supabase.com) for authentication, database, realtime chat, and avatar storage, and is hosted on Vercel (vercel.com), whose logs hold server and telemetry entries. Push alerts travel through your browser vendor&apos;s push service (join alert payload: joiner display name + destination; cancel, chat-ping, reminder and ride-update payloads: destination only, the chat ping with no sender name and no message text, reminders adding approximate minutes, ride-update adding the phone-sharing-reset fact; route-alert payloads: route only). SOS messages you send travel through WhatsApp or your mobile carrier, and the pin inside is a Google Maps link.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">6. Data Retention</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            Profile data is retained while your account exists. Rides and their messages are purged 7 days after the scheduled departure (a cancelled ride is kept until departure + 7 days), expected-fare posts are purged after 30 days, and route alerts expire after their date with expired alerts and reminder/alert dedupe records older than 30 days purged, and resolved reports purged 90 days after resolution / unresolved 180 days after filing — by scheduled jobs (pg_cron and/or a daily GitHub Action), which are a mechanism, not a guarantee, whether or not you delete your account. Deleting your account (Profile → Delete Account) erases your profile, memberships, contact cards, emergency/trusted entries, expected-fare posts, push subscriptions, avatar (deleted via the Storage API), login, route alerts, your own rider reports and blocks, and your per-ride phone-sharing consent flags (which die with your memberships/profile), clears Loop&apos;s localStorage caches on that device, and scrubs your message bodies to an anonymised placeholder; your shared-driver vote rows are removed but carried in the tombstone, and reports you filed survive anonymised. It does not erase: the account-deletion tombstone described in section 2, if a daily cap or ride ban was still active when you deleted, or you had shared-driver votes/reports, or people had blocked/reported you (hashed email only, kept at most 62 days; own blocks/reports not restored, different email evades); anonymised reports you filed; a hosted ride&apos;s route/time/fare (detached from you, visible to its members until purge), scrubbed placeholders until purge, a shared-driver directory entry you submitted (it survives with your submitter link removed — added_by set to NULL — so the driver name, vehicle, and phone number remain listed for signed-in Loop members), push-throttle rate-limit metadata for chat/route-alert/ride-update caps (not erased by deletion; it expires by its window), or copies in backups, server/telemetry logs, other members&apos; devices (including service-worker-cached avatars), or your service-worker Cache Storage, which is not cleared.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">7. Your Rights (under India's DPDP Act, 2023)</h2>
          <ul className="text-sm text-white/80 leading-relaxed space-y-2 list-disc pl-4">
            <li>Access: your Profile page shows your data, and Profile → Settings (gear icon) → Download my data exports a JSON file of your own rows, including route alerts you set, rider reports you filed and people you blocked (the file lists what is excluded, including other people&apos;s data — rider reports about you and blocks against you — reactions and push-notification keys); contact us for anything not shown. Access does not cover other members&apos; data or data already purged</li>
            <li>Correction: most profile fields are editable in the app; registration numbers are unique and locked once set and not editable in the app</li>
            <li>Erasure: via Profile → Delete Account, with the limits in section 6</li>
            <li>Withdraw consent: push notifications can be turned off in your profile at any time, separately from deleting your account; phone sharing is off by default and opt-in per ride, so not opting in keeps your number hidden from that ride&apos;s co-members. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back.</li>
            <li>Nomination: you may nominate another person to exercise your rights if you die or are incapacitated, by writing to the contact below</li>
            <li>Grievance redressal: contact us below; if unresolved, you may complain to the Data Protection Board of India</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">8. Children's Data</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            LOOP is intended for adults with institutional email accounts, but Loop has no age check and does not verify age. If you are under 18, please do not use this app; if we learn an account belongs to a child, we may remove it.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">9. Security</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            Measures include HTTPS connections, password hashing by Supabase Auth, Row Level Security policies on the public database tables, and JWT-based authentication. No system is perfectly secure, and some data is visible by design (live ride routes and display name/avatar/college-email-verified tick (server-computed from account domain; student status is not verified) to signed-in users; avatars via 1-hour signed URLs scoped to users who can already see you).
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">10. Contact & Grievance Redressal</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            For any privacy concerns, data requests, or grievances, contact:{" "}
            <a
              href={`mailto:${process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "loopdeveloper8@gmail.com"}`}
              className="text-[#FFC554] hover:underline"
            >
              {process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "loopdeveloper8@gmail.com"}
            </a>
          </p>
        </section>

        <div className="pt-8 pb-12">
          <button
            onClick={onBack}
            className="w-full h-14 bg-[#FFC554] text-black font-black rounded-full text-sm transition-all active:scale-[0.98] shadow-xl shadow-[#FFC554]/10"
          >
            I Understand
          </button>
        </div>
      </div>
    </div>
  );
}
