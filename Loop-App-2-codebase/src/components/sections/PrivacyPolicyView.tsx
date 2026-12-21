"use client";

import React from "react";
import { ChevronLeft } from "lucide-react";

interface PrivacyPolicyViewProps {
  onBack: () => void;
}

export default function PrivacyPolicyView({ onBack }: PrivacyPolicyViewProps) {
  return (
    <div className="flex flex-col h-[100dvh] max-w-md mx-auto relative overflow-hidden bg-black text-white font-sans">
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
          <p className="text-sm text-white/60 font-medium">Last Updated: December 21, 2026</p>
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
            <li><strong>Display name & avatar</strong> — visibility: before joining a live ride, signed-in users see only display fields — the host&apos;s and members&apos; name, avatar, and institutional-email badge (student status is not verified) (female-only rides only to users whose self-reported gender is female) — not registration number, gender, or bio. Full profile fields are visible only to yourself and your co-members, ending 7 days after the ride ends or its status last changes; on the expected-fares board only your name and avatar are shown. Avatars are in a private storage bucket, served via signed URLs that expire after 1 hour and are minted only for users who can already see you in a ride context or on the fare board; anyone handed a signed URL can fetch the image until it expires. Replacing/deleting your avatar deletes the stored object via the Storage API, but cached copies on other devices (including service-worker caches) may persist</li>
            <li><strong>Password</strong> — hashed by Supabase Auth; Loop does not store plaintext passwords</li>
            <li><strong>Gender</strong> — self-reported, editable in your profile (locked while you are in an active female-only ride), and used for the "Female Only" ride filter (female-only means self-reported female); not verified. It is visible only to yourself and your co-members (ending 7 days after the ride ends or its status last changes), not to users who have not joined your ride</li>
            <li><strong>Registration number</strong> — visible only to yourself and your co-members (ending 7 days after the ride ends or its status last changes), not to users who have not joined your ride; self-entered or taken from your email, not verified against university records</li>
            <li><strong>Bio (optional)</strong> — short personal description; visible only to yourself and your co-members (ending 7 days after the ride ends or its status last changes), not to users who have not joined your ride</li>
            <li><strong>Phone number (optional) &amp; sharing consent</strong> — sharing is off by default and opt-in per ride (Loop stores your per-ride consent choice); your number is shown only to co-members of that ride who also opted to share theirs, and only from 2 hours before departure through the ride window. If the host moves departure earlier, sharing resets to off for everyone and each member must opt in again. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back.</li>
            <li><strong>Ride data</strong> — a live ride&apos;s origin and destination are visible to signed-in non-members. Chat messages, including GPS pins posted in chat, stay in the chat history and are visible to members who join later. Ride invite links open that exact ride after login; only signed-in students (institutional-email or approved whitelist accounts) can open them, so forwarding a link to someone without an eligible account does not give them access — they will be asked to sign in first</li>
            <li><strong>Emergency contacts &amp; private trusted drivers</strong> — names and phone numbers of other people that you save; these lists are owner-only (other users cannot see them) and Loop does not verify them. Separately, the shared driver directory lists driver name, vehicle and phone number (the number is visible to signed-in students so they can call the driver), self-reported by Loop users and not verified; the directory is visible to signed-in students, any signed-in student can give a listed driver one thumbs-up or thumbs-down, the aggregate rating counts and percentage are withheld server-side (returned as NULL) until at least 5 votes, and Loop stores directory entries, votes, and reports. Reports about a listing are insert-and-read-your-own only — other students cannot see your report — and hiding a listing is a moderation action done with service-role access, not by users. If you submit a listing, you can delete your own listing unless it is hidden or has reports — then deletion is blocked so moderation records and votes are not erased by deleting and re-adding. You cannot edit a listing or delete anyone else's; a listing whose submitter account is gone can only be removed by moderation. A listing or rating is not a safety guarantee. SOS hands a composed message — including the ride host&apos;s name and registration number, plus a Google Maps pin link — to WhatsApp/SMS on your phone for you to send</li>
            <li><strong>Push data</strong> — if you enable notifications, your browser push endpoint and subscription keys, delivered via your browser vendor&apos;s push service. Loop sends exactly three fixed-template pushes: a host join alert containing the joiner&apos;s display name and the destination in the payload; a member cancel alert (when the host cancels a ride you joined) containing the destination only, no host name; and a generic chat ping to the ride&apos;s other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes. Loop stores chat-push throttling metadata (which ride/recipient was last pinged, and when) to enforce the cap. While the app is open, chat messages also raise a generic local alert (no message text, no sender name) plus an in-app unread dot</li>
            <li><strong>Account-deletion tombstone</strong> — only if you delete your account while a daily cap or a ride ban is still active: a SHA-256 hash of your email (the email itself is not stored), the still-active cap counts, and the IDs of live rides you are banned from, kept for at most 62 days (less if the caps/bans expire sooner) so re-registering with the same email restores them; it is deleted once restored or expired. If no cap or ban is active when you delete, nothing is stored</li>
            <li><strong>Diagnostics & rate limits</strong> — on app errors: error message, stack trace, page path, timestamp, and browser user-agent, written to Vercel server logs; rate-limit records contain keys with your IP address and, for signed-in actions, your user ID</li>
            <li><strong>On-device storage</strong> — localStorage copies of your profile, rides, members, emergency contacts, SOS ride manifest, cached chat messages, an offline session snapshot, and your Supabase auth token (the session access/refresh tokens that keep you signed in, stored in localStorage, not a cookie); plus service-worker Cache Storage copies of avatars, images, and the app shell, which are not cleared when you sign out</li>
            <li><strong>Ride bans & chat read state</strong> — if a host removes you, a ban record (loop_bans) is stored for that ride: you cannot rejoin it unless the host lifts the ban, and you can see your own ban record. Loop also stores your chat read state (for the unread dot). Messages carry a reactions field in the database, but the app offers no way to add a reaction; any stored reaction data is excluded from data export and scrubbed on account deletion. This list is the full inventory, including the on-device items above</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">3. How We Use Your Data</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            Your data is used to provide LOOP&apos;s ride coordination service, including three best-effort fixed-template push alerts: to a ride host when someone joins their ride (the template contains the joiner&apos;s display name and the destination), to joined members when the host cancels their ride (the template contains the destination only, no host name), and a generic chat ping to the ride&apos;s other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes. Those are the only pushes Loop sends; while the app is open there is also the generic local alert and unread dot. Delivery is not guaranteed. We do not sell, rent, or share your personal data with advertisers or data brokers.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">4. Third-Party Services</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            LOOP uses Supabase (supabase.com) for authentication, database, realtime chat, and avatar storage, and is hosted on Vercel (vercel.com), whose logs hold server and telemetry entries. Push alerts travel through your browser vendor&apos;s push service (join alert payload: joiner display name + destination; cancel and chat-ping payloads: destination only, the chat ping with no sender name and no message text). SOS messages you send travel through WhatsApp or your mobile carrier, and the pin inside is a Google Maps link.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">5. Data Retention</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            Profile data is retained while your account exists. Rides and their messages are purged 7 days after the scheduled departure (a cancelled ride is kept until departure + 7 days), expected-fare posts are purged after 30 days — by scheduled jobs (pg_cron and/or a daily GitHub Action), which are a mechanism, not a guarantee, whether or not you delete your account. Deleting your account (Profile → Delete Account) erases your profile, memberships, contact cards, emergency/trusted entries, expected-fare posts, push subscriptions, avatar (deleted via the Storage API), login, your shared-driver votes, reports you filed, and your per-ride phone-sharing consent flags (which die with your memberships/profile), clears Loop&apos;s localStorage caches on that device, and scrubs your message bodies to an anonymised placeholder. It does not erase: the account-deletion tombstone described in section 2, if a daily cap or ride ban was still active when you deleted (hashed email only, kept at most 62 days); a hosted ride&apos;s route/time/fare (detached from you, visible to its members until purge), scrubbed placeholders until purge, a shared-driver directory entry you submitted (it survives with your submitter link removed — added_by set to NULL — so the driver name, vehicle, and phone number remain listed for signed-in students), chat-push rate-limit keys (not erased by deletion; they expire by their window), or copies in backups, server/telemetry logs, other members&apos; devices (including service-worker-cached avatars), or your service-worker Cache Storage, which is not cleared.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">6. Your Rights (under India's DPDP Act, 2023)</h2>
          <ul className="text-sm text-white/80 leading-relaxed space-y-2 list-disc pl-4">
            <li>Access: your Profile page shows your data, and Profile → Download my data exports a JSON file of your own rows (the file lists what is excluded, including other people&apos;s data, reactions and push-notification keys); contact us for anything not shown. Access does not cover other members&apos; data or data already purged</li>
            <li>Correction: most profile fields are editable in the app; a registration number taken from your institutional email is not — contact us to correct it</li>
            <li>Erasure: via Profile → Delete Account, with the limits in section 5</li>
            <li>Withdraw consent: push notifications can be turned off in your profile at any time, separately from deleting your account; phone sharing is off by default and opt-in per ride, so not opting in keeps your number hidden from that ride&apos;s co-members. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back.</li>
            <li>Nomination: you may nominate another person to exercise your rights if you die or are incapacitated, by writing to the contact below</li>
            <li>Grievance redressal: contact us below; if unresolved, you may complain to the Data Protection Board of India</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">7. Children's Data</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            LOOP is intended for adults with institutional email accounts, but Loop has no age check and does not verify age. If you are under 18, please do not use this app; if we learn an account belongs to a child, we may remove it.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">8. Security</h2>
          <p className="text-sm text-white/80 leading-relaxed">
            Measures include HTTPS connections, password hashing by Supabase Auth, Row Level Security policies on the public database tables, and JWT-based authentication. No system is perfectly secure, and some data is visible by design (live ride routes and display name/avatar/institutional-email badge (student status is not verified) to signed-in users; avatars via 1-hour signed URLs scoped to users who can already see you).
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-bold text-[#FFC554]">9. Contact & Grievance Redressal</h2>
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
