import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck, ArrowLeft, Lock, Trash2, Eye, Server, Mail } from "lucide-react";

export const metadata: Metadata = {
  title: "Privacy Policy | LOOP",
  description: "Official Privacy Policy for the LOOP ride coordination platform.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen bg-black text-white loop-dark-surface selection:bg-[#FFC554]/30 selection:text-[#FFC554]">
      {/* Top App Bar */}
      <header className="sticky top-0 z-30 backdrop-blur-md bg-black/80 border-b border-zinc-800/80 px-4 h-16 flex items-center justify-between max-w-3xl mx-auto">
        <Link
          href="/"
          className="flex items-center gap-2 text-zinc-400 hover:text-white transition-colors text-sm font-medium"
        >
          <ArrowLeft size={18} />
          <span>Back to LOOP</span>
        </Link>
        <span className="text-xs font-mono uppercase tracking-widest text-[#FFC554] bg-[#FFC554]/10 border border-[#FFC554]/20 px-2.5 py-1 rounded-full">
          Official Policy
        </span>
      </header>

      {/* Main Document Content */}
      <main className="max-w-3xl mx-auto px-5 py-10 sm:py-16 space-y-10">
        <div className="space-y-3">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FFC554]/10 border border-[#FFC554]/25 text-[#FFC554] text-xs font-bold uppercase tracking-wider">
            <ShieldCheck size={14} />
            <span>DPDP Act 2023 Notice</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Privacy Policy
          </h1>
          <p className="text-zinc-400 text-sm">
            Last Updated: December 23, 2026 • Effective Date: Immediate
          </p>
        </div>

        {/* Intro */}
        <section className="p-5 rounded-2xl bg-zinc-900/60 border border-zinc-800 space-y-3">
          <h2 className="text-base font-bold text-[#FFC554]">1. Overview & Platform Mission</h2>
          <p className="text-sm text-zinc-300 leading-relaxed">
            LOOP is a ride coordination platform for people with VIT-AP institutional email accounts (students and faculty), plus a small number of approved whitelist addresses, founded by Sanjay Kamal S (VIT-AP University). LOOP is designed for peer-to-peer ride pooling and cost-sharing estimates — it does not book seats, collect payments, or dispatch vehicles. This notice describes the information Loop collects and who can see it. Loop does not verify age, gender, registration numbers, or student status against university records.
          </p>
        </section>

        {/* What We Collect */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5 text-lg font-bold text-white">
            <div className="w-8 h-8 rounded-lg bg-[#FFC554]/15 flex items-center justify-center text-[#FFC554]">
              <Eye size={18} />
            </div>
            <h2>2. Information We Collect</h2>
          </div>
          <p className="text-sm text-zinc-400 leading-relaxed">
            When you register, create a ride, or join a group on LOOP, we collect the categories of information listed below — this is the full inventory, including on-device storage, ride bans, chat read state, and rate-limit records:
          </p>
          <div className="grid sm:grid-cols-2 gap-3 text-sm">
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Email Address</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Used for account creation, one-time authentication code (OTP) verification, password resets, and preventing spam. Signup and login are limited to institutional email domains plus approved whitelist addresses; removing a whitelist address ends that account&apos;s access (login denied and the account banned at the next sync), while institutional accounts are never locked out by whitelist changes. That shows control of an email inbox, not verified student status.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Display Name & Avatar</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Visibility: before joining a live ride, signed-in users see only display fields — the host's and members' name, avatar, and college-email-verified tick (server-computed from account domain; student status is not verified) (female-only rides only to users whose self-reported gender is female) — not registration number, gender, or bio. The ride roster is the sole source of registration number, gender and bio — only to the creator/members, only from 48 hours before departure until ride expiry, never for a cancelled ride (your own roster row is always full); direct profile reads are self-only; on the expected-fares board only your name and avatar are shown and block-pair posts are hidden. In the app UI your registration number shows only on your own profile page. Avatar images sit in a private storage bucket and are served via signed URLs that expire after 1 hour, minted only for users who can already see you in a ride context or on the fare board; anyone handed a signed URL can fetch the image until it expires. Replacing or deleting your avatar deletes the stored object via the Storage API, but cached copies on other devices (including service-worker caches) may persist after deletion.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Phone Number (Optional)</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Optional, and sharing is off by default. For each ride you can opt in to share your number; Loop stores that per-ride consent choice. Your number is then visible only to co-members of that same ride who have also opted to share their own number, and only from 2 hours before departure through the ride window. Sharing requires your own number on file, and someone who joins inside the 2-hour window sees your number only if you re-share after they join. Numbers are self-reported and not verified by Loop: a plausible Indian mobile only, one account per number. If you do not opt in for a ride, its co-members do not see your number. If the host moves departure earlier or changes the route, sharing resets to off for everyone and each member must opt in again. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back. Your number is also cached on your own device (see On-Device Storage).
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Campus Reg. Number & Gender</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Both are self-reported; Loop does not verify either against university records. Your gender, registration number, and bio are shown in the ride roster only to the creator/members from 48 hours before departure until ride expiry (never for a cancelled ride), and direct profile reads are self-only — users who have not joined your ride see only your name, avatar, and college-email-verified tick (server-computed from account domain; student status is not verified). Registration numbers are unique (case-insensitive) and locked once set and not editable in the app. Gender is editable in your profile — except it is locked while you are in an active female-only ride — and powers the optional "Female Only" ride filter, which relies on members reporting honestly — female-only means self-reported female, not verified; a host cannot turn female-only off once a non-host member has joined.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5 sm:col-span-2">
              <span className="font-semibold text-white">Ride Coordination & Location Data</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                A live ride's origin and destination are visible to signed-in users who are not members; the create-ride, edit-ride and route-alert place fields offer 10 common places plus Other (type your own; fare-board locations are free text only, and a return trip inherits the original route), and broadcast fields (start, destination, purpose, category, fare locations) and display name/bio reject phone-like digit runs (10+ digits) and email addresses — do not put a phone number or email there. Expected-fare posts show only your name and avatar and are purged after 30 days. A GPS pin or meeting spot you post in a ride chat stays in that chat's history for members who were already in the ride; members who join later do not see location pins posted before they joined (you and the host still see them). Each screen has its own URL (for example a ride lives at /ride/&lt;id&gt; and its chat at /ride/&lt;id&gt;/chat), so ride links in your browser history or a forwarded message name that ride. Ride invite links open that exact ride after login; only signed-in Loop members (institutional-email or approved whitelist accounts) can open them, so forwarding a link to someone without an eligible account does not give them access — they will be asked to sign in first. Loop does not do live location tracking or background tracking; a pin is a one-time snapshot you choose to send.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Emergency & Trusted Contacts</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Names, relationships, and phone numbers of emergency contacts and of the private trusted-driver list you save. Both lists are stored on Loop&apos;s server under your account; emergency contacts are also cached on your device so SOS works on a poor connection, and if syncing them to the server fails, Loop tells you and they remain only on that device until a later save syncs. Those lists are owner-only: other Loop users cannot see them. Separately, Loop keeps a shared driver directory: driver name, vehicle and phone number — the number is visible to signed-in Loop members (students, faculty and approved whitelist accounts) so they can call the driver — self-reported by Loop users and not verified by Loop. The directory is visible to signed-in Loop members. Any signed-in Loop member can give a listed driver one thumbs-up or thumbs-down, the aggregate rating counts and percentage are withheld server-side (returned as NULL) until at least 5 votes, and Loop stores directory entries, votes, and reports about listed drivers. Reports about a listing are insert-and-read-your-own only — other Loop members cannot see your report. The first report hides the listing from the directory immediately and queues it for best-effort manual review in an admin review queue; there is no SLA and no promise a report will be reviewed, acted on, or the listing restored within any timeline — moderation can restore, remove or keep it hidden, and any later report re-hides it. At most 3 driver reports per reporter per 24 hours; deleting a listing and re-adding the same driver starts a fresh listing (past reports and votes do not carry over). If you submit a listing, you can always delete your own listing, even if it has been reported or is hidden (its votes are deleted with it; reports are kept without the listing attached and with the reason scrubbed). You cannot edit a listing or delete anyone else's; a listing whose submitter account is gone can only be removed by moderation. These are other people&apos;s details that users enter; Loop does not verify them, and a listing or rating is not a safety guarantee. When you use SOS, Loop composes a message that includes your name and registration number (if you have set one) and, for a ride SOS, the ride host&apos;s name and — when Loop can load it from the ride roster — the host&apos;s registration number (omitted if that lookup fails); with no active ride the SOS is location-only and names no host. Loop hands the message to WhatsApp or SMS on your phone — you review it and press send, and the message (including a Google Maps link for your GPS pin) then goes through WhatsApp/your carrier and Google Maps.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Push Notification Data</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                If you enable notifications, Loop stores your browser push endpoint and subscription keys. Loop sends fixed-template pushes: an alert to a ride host when someone joins their ride (the template includes the joiner&apos;s display name and the ride destination, so those travel in the push payload to the host&apos;s device); an alert to joined members when the host cancels their ride (destination only, no host name); a generic chat ping to the ride&apos;s other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes; departure reminders to a ride&apos;s members about 1 hour and 15 minutes before departure (destination and approximate minutes only) — best-effort, sent by Loop&apos;s reminder scheduler once it is configured with its secret, otherwise no reminders are sent at all; a route-alert match push (route only, no host name) when a ride matching a private route alert you set is created, added as a return trip, or edited into a match; a host ride-update ping when the host updates a ride you joined or adds a return trip (destination only, no host name and no announcement text, plus the fact if phone sharing was reset to off, capped at one ping per ride per recipient per 10 minutes); and warning, report-outcome, waiting-list seat-offer/expiry, and suspension/lift pushes (fixed generic copy; the in-app notification is the reliable channel and there is no email warning). Actor-triggered pushes are block-filtered, so nobody is pushed about a person in a block pair with them. Loop stores push-throttling metadata (chat, route-alert and ride-update caps) and reminder/alert dedupe records (which ride, recipient or alert was pinged, and when) to enforce caps and avoid double-sends; dedupe records older than 30 days are purged and throttle metadata expires by its window. Alerts are delivered through your browser vendor&apos;s push service (for example Google, Mozilla, or Apple), which sees the endpoint and delivery metadata. While the app is open, a new chat message also raises a generic local alert on your device (no message text, no sender name) plus an in-app unread dot. You can turn notifications off in your profile at any time, separately from your account.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Diagnostics & Telemetry</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                When the app hits an error, it sends the error message, stack trace, page path, and timestamp to Loop&apos;s server, where they are written to Vercel function logs together with your browser&apos;s user-agent string. Your IP address is used as a rate-limiting key, and rate-limit records for signed-in actions contain keys with your user ID. Loop does not attach your user ID, cookies, or tokens to these reports, but a stack trace or path could still contain text from your session.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">On-Device Storage</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Loop caches data in your browser&apos;s localStorage so screens load fast and SOS works on a poor connection: your profile, joined/created/past rides, ride members, emergency contacts, a ride manifest for SOS, notification preference, an offline session snapshot, cached chat messages, and your Supabase auth token (the session access/refresh tokens that keep you signed in — that is what they are, stored in localStorage, not in a cookie). Separately, the service worker keeps Cache Storage copies of avatars, images, and the app shell; that cache is not cleared when you sign out. Anyone with access to your unlocked browser profile can read these caches; clearing site data removes them.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Account-Deletion Tombstone</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                If you delete your account while a daily cap or ride ban is still active, or you have shared-driver votes or reports, or people have blocked or reported you, or you have warning points/warnings/a suspension: Loop keeps a SHA-256 hash of your email (the email itself is not stored), the still-active cap counts (including report/block cap use), the IDs of live rides you are banned from, your shared-driver votes, the IDs of drivers you reported (no report reason text), who blocked you, reports about you (reporter, category, ride and time — report notes are not carried), and your trust state (active warning points, warnings, active suspension — no report notes or ride details), for at most 62 days, so re-registering with the same email within 62 days re-applies them and deleting and re-registering does not evade blocks, reports, caps, or driver votes/reports. Your own blocks and reports about other people are not restored to a new account, and a different email (or waiting out the 62 days) evades the tombstone. It is deleted once restored or expired. Nothing is stored only if none of the above applies. Reports you filed also survive deletion anonymised (rider reports keep their note with your identity removed; shared-driver reports have your link removed and the reason scrubbed).
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Ride Bans, Chat Read State & Reactions</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                If a host removes you from a ride, Loop stores a ban record (in the loop_bans table) for that ride: you cannot rejoin that ride unless the host lifts the ban, and you can see your own ban record. Loop also stores your chat read state (which chats you have read, for the unread dot). Messages carry a reactions field in the database, but the app offers no way to add a reaction; any stored reaction data is excluded from data export and scrubbed on account deletion. A host can only ban a current member or a former member who messaged in that ride, and banning does not unlock your profile fields to the host.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Rider Reports & Blocks</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                You can report only a co-rider who actually took a ride with you (Loop keeps a participation ledger — ride, role, departure, join/leave times — to check this; purged 180 days after departure), only once the ride has ended or 2 hours after departure, up to 30 days after departure (a cancelled ride, or one ended before departure, can never be reported on). Loop stores the category, your optional note (up to 500 characters), and the ride. Reports are private — the reported person cannot see them — and you can undo your report. If 5 different co-riders report the same person across at least 3 different rides (at most 2 reports from any one ride count toward a warning), Loop issues them a warning and tells each reporter action was taken; reports are also queued for best-effort manual review in an admin queue, with no SLA and no guarantee of action, timeline, or reply, and the owner may ban them (account freeze + Auth ban). Warning points (report cluster 3, host-marked no-show 1, late host cancel 1; 3 points = warning) expire after 180 days and are consumed by a warning; warnings/notifications/sanctions about you are stored and shown to you in-app (best-effort push, no email). At most 5 reports per 24 hours and one active report per person per ride. Resolved reports are purged 90 days after resolution and unresolved reports 180 days after filing. If you block someone, Loop stores that block privately (they are not notified and Loop gives them no way to confirm it): blocking is mutual, member-level separation — neither of you can see or join any ride the other is in, as host or member, phone numbers are never revealed across the pair, each other&apos;s roster/display profile is hidden, fare-board posts are hidden from each other, and actor-triggered pushes about each other are not sent. It does not eject either of you from a ride you are already in together (that ride stays visible so either can leave), but both of you lose that ride&apos;s chat while both remain in it — no reading others' messages, posting or editing there, though deleting your own messages still works. At most 20 new blocks per 24 hours and 200 people blocked at once; your profile lists people you blocked so you can unblock them. Waiting-list entries (ride, status, offer times) are stored while you wait and resolved entries are purged after 30 days.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Private Route Alerts</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Route alerts you set (from, to, and travel date; at most 5 active, date at most 60 days ahead) are private: only you can see them, they are not posted anywhere, and a ride host is told neither who nor how many were alerted. If a matching ride is created for that date, added as a return trip, or edited into a match, you may get a best-effort push naming only the route. Common-place names and aliases are understood, a generic word alone (such as &quot;station&quot;) will not match a specific place, and free-text places match by wording, so a differently-worded ride may be missed. At most 50 recipients (earliest-set alerts first) are pushed per ride and at most one push per host for the same travel date in 24 hours; people in a block pair with the host are not alerted about that host&apos;s rides, and vice versa. Alerts expire after their date and are purged by scheduled jobs (and opportunistically by the reminders service).
              </p>
            </div>
          </div>
        </section>

        {/* How We Use Information */}
        <section className="space-y-4">
          <h2 className="text-lg font-bold text-white">3. How We Use Your Data</h2>
          <ul className="text-sm text-zinc-300 space-y-2.5 list-disc pl-5 leading-relaxed">
            <li>Facilitate ride discovery and joining between account holders (Loop coordinates peers; it does not book or guarantee seats, and it does not monitor rides).</li>
            <li>Enable group chat (sending/editing until 1 day after departure, closed immediately if the ride is cancelled, history readable, deleting your own messages still allowed; messages are kept until the ride is purged, 7 days after the scheduled departure), waiting lists for full rides, and meeting-point coordination. Loop has no fare calculator: riders agree the fare and settle it themselves in person.</li>
            <li>Limit signups to institutional email domains (students and faculty) plus approved whitelist addresses, and offer a female-only filter based on self-reported gender (Loop does not verify gender, age, or identity against university records).</li>
            <li>If you enable notifications in your profile, send best-effort fixed-template push alerts: to the ride host when someone joins their ride (template contains the joiner&apos;s display name and the destination), to joined members when the host cancels their ride (destination only, no host name), a generic chat ping to the ride&apos;s other members when a new chat message arrives (destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes), departure reminders about 1 hour and 15 minutes before departure (destination and approximate minutes only; only once Loop&apos;s reminder scheduler is configured, otherwise not sent at all), route-alert matches (route only, no host name), host ride-update pings (destination only, plus the phone-sharing-reset fact when it happened, capped at one per ride per recipient per 10 minutes), and warning/report-outcome/waiting-list/suspension pushes (fixed generic copy; in-app notification is the reliable channel, no email warning; actor-triggered pushes are block-filtered). Those are the only pushes Loop sends — while the app is open, chat messages also raise a generic local alert with no message content, plus an in-app unread dot — and delivery is not guaranteed.</li>
            <li><strong className="text-white">We never sell, monetize, rent, or lease your personal information to third parties, advertising networks, or data brokers.</strong> Loop collects no ride payments and shows no ads. The one money flow the app links to is an optional &quot;Buy Creator a Coffee&quot; tip: a voluntary UPI payment to the creator personally, outside Loop. Loop does not process, record, or take a cut of tips, they are not earmarked for server costs, and they unlock nothing — the payment itself is handled by your UPI app, not Loop.</li>
          </ul>
        </section>

        {/* Storage & Third-Party Infrastructure */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5 text-lg font-bold text-white">
            <div className="w-8 h-8 rounded-lg bg-[#FFC554]/15 flex items-center justify-center text-[#FFC554]">
              <Server size={18} />
            </div>
            <h2>4. Third-Party Service Providers & Storage</h2>
          </div>
          <p className="text-sm text-zinc-300 leading-relaxed">
            LOOP relies on these infrastructure providers:
          </p>
          <div className="space-y-2 text-sm">
            <div className="p-3.5 rounded-xl bg-zinc-900/30 border border-zinc-800/60">
              <span className="font-bold text-[#FFC554]">Supabase (Database, Auth & Realtime):</span>
              <p className="text-xs text-zinc-400 mt-1">
                Database, authentication, realtime chat, and avatar storage. Access is controlled with Postgres Row Level Security (RLS) policies. Passwords are hashed by Supabase Auth; Loop does not store plaintext passwords.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-zinc-900/30 border border-zinc-800/60">
              <span className="font-bold text-[#FFC554]">Vercel (Web Hosting & Edge Delivery):</span>
              <p className="text-xs text-zinc-400 mt-1">
                Hosting and API routes, over HTTPS. Server and telemetry logs (see Diagnostics above) are held in Vercel&apos;s logging infrastructure.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-zinc-900/30 border border-zinc-800/60">
              <span className="font-bold text-[#FFC554]">Push services, WhatsApp/SMS & Google Maps:</span>
              <p className="text-xs text-zinc-400 mt-1">
                Push alerts travel through your browser vendor&apos;s push service (join alert payload contains the joiner&apos;s display name and the destination; cancel, chat-ping, reminder and ride-update payloads contain the destination only — the chat ping has no sender name and no message text, reminders add approximate minutes, the ride-update ping adds the phone-sharing-reset fact when it happened; route-alert payloads contain the route only). SOS messages you choose to send travel through WhatsApp or your mobile carrier, and the GPS pin inside is a Google Maps link, so Google sees the coordinates when the recipient opens it.
              </p>
            </div>
          </div>
        </section>

        {/* Data Retention & Deletion */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5 text-lg font-bold text-white">
            <div className="w-8 h-8 rounded-lg bg-red-500/15 flex items-center justify-center text-red-400">
              <Trash2 size={18} />
            </div>
            <h2>5. Data Retention & Your Right to Erase</h2>
          </div>
          <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-sm text-zinc-300 space-y-2 leading-relaxed">
            <p className="font-semibold text-white">In-App Account & Data Deletion:</p>
            <p className="text-xs text-zinc-300">
              At any time, you can go to <strong className="text-white">Profile → Delete Account</strong>. Deletion erases your profile, memberships, phone contact card, emergency contacts, trusted-driver entries, expected-fare posts, push subscriptions, uploaded avatar (deleted via the Storage API), authentication record, route alerts, waiting-list entries, notifications, participation rows, your own rider reports and blocks, and your per-ride phone-sharing consent flags (which die with your memberships/profile), and clears Loop&apos;s localStorage caches on that device. Your shared-driver vote rows are removed but carried in the tombstone below; reports you filed survive anonymised (rider reports keep their note, identity removed; shared-driver reports have your link removed and the reason scrubbed). Message bodies you sent are scrubbed in place and replaced with an anonymised placeholder.
            </p>
            <p className="text-xs text-zinc-400">
              What deletion does not erase: the account-deletion tombstone described in section 2, if a daily cap or ride ban was still active when you deleted, or you had shared-driver votes/reports, or people had blocked/reported you, or you had warning points/warnings/a suspension (hashed email only, kept at most 62 days; warning points expire after 180 days, so re-registering after the tombstone expires evades them, re-applied on same-email re-registration; your own blocks/reports are not restored and a different email evades it); anonymised reports you filed; a ride you hosted that still has passengers is cancelled and detached from you, but its route, time, and fare estimate remain visible to its members until the ride is purged; scrubbed message placeholders remain in chat history until purge; a shared-driver directory entry you submitted survives deletion with your submitter link removed (added_by set to NULL), so the driver name, vehicle, and phone number remain listed for signed-in Loop members; push-throttle rate-limit metadata (chat, route-alert and ride-update caps) is not erased by deletion and expires by its window; and copies in database backups, server/telemetry logs, other members&apos; devices (including service-worker-cached avatar copies), and your own service-worker Cache Storage are not erased by account deletion — localStorage caches on that device are cleared, the service-worker cache is not. Retention: rides and their messages are purged 7 days after the scheduled departure time (a cancelled ride is kept until departure + 7 days), expected-fare posts are purged after 30 days, route alerts expire after their date and expired alerts plus reminder/alert dedupe records older than 30 days are purged, and resolved reports are purged 90 days after resolution / unresolved reports 180 days after filing, whether or not you delete your account. Purging is done by scheduled jobs (pg_cron and/or a daily GitHub Action) — a mechanism, not a guarantee: if those jobs stop running, data can remain longer.
            </p>
          </div>
        </section>

        {/* Security */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5 text-lg font-bold text-white">
            <div className="w-8 h-8 rounded-lg bg-[#FFC554]/15 flex items-center justify-center text-[#FFC554]">
              <Lock size={18} />
            </div>
            <h2>6. Security Measures</h2>
          </div>
          <p className="text-sm text-zinc-300 leading-relaxed">
            Measures Loop uses include:
          </p>
          <ul className="text-xs text-zinc-400 space-y-1.5 list-disc pl-5 leading-relaxed">
            <li>PostgreSQL Row Level Security (RLS) policies on the public database tables.</li>
            <li>HTTPS for client and server traffic.</li>
            <li>JSON Web Tokens (JWT) for session authentication, handled by Supabase Auth.</li>
            <li>Passwords are not stored by Loop in plaintext; password hashing is handled by Supabase Auth.</li>
          </ul>
          <p className="text-xs text-zinc-400 leading-relaxed">
            No system is perfectly secure, and some data is visible by design (live ride routes and display name/avatar/college-email-verified tick (server-computed from account domain; student status is not verified) to signed-in users; avatars via 1-hour signed URLs scoped to users who can already see you) as described above.
          </p>
        </section>

        {/* Your Rights */}
        <section className="space-y-4">
          <h2 className="text-lg font-bold text-white">7. Your Rights (DPDP Act 2023)</h2>
          <ul className="text-sm text-zinc-300 space-y-2.5 list-disc pl-5 leading-relaxed">
            <li><strong className="text-white">Access:</strong> your profile page shows the personal data Loop holds about you, and <strong className="text-white">Profile → Settings (gear icon) → Download my data</strong> exports a JSON file of your own rows (account, profile, phone, emergency contacts, rides you hosted, memberships of rides you joined, messages you sent, trusted-driver entries and shared drivers you added, fare entries, shared-driver votes/reports you made, chat read state, route alerts you set, rider reports you filed, people you blocked, your warning points/warnings/notifications/sanctions, waiting-list entries, ride participation ledger, and push-subscription metadata; the file itself lists what is excluded — other people&apos;s data including rider reports about you and blocks against you, reactions, push endpoint/keys, avatar image files, and ride details of rides you joined but did not host). For anything not shown there, contact us below. Access does not extend to other members&apos; data or to data already purged.</li>
            <li><strong className="text-white">Correction:</strong> profile fields (name, gender, bio, phone, contacts) are editable in the app, except gender is locked while you are in an active female-only ride. Registration numbers are unique, locked once set, and cannot be edited in the app.</li>
            <li><strong className="text-white">Erasure & consent withdrawal:</strong> delete your account via Profile → Delete Account (limits described in section 5). Push-notification consent can be withdrawn separately at any time by turning notifications off in your profile, without deleting your account. Phone-sharing consent is per ride and off by default: not opting in for a ride means its co-members do not see your number for that ride. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back.</li>
            <li><strong className="text-white">Nomination:</strong> you may nominate another person to exercise your rights in the event of your death or incapacity by writing to the contact below.</li>
            <li><strong className="text-white">Grievance redressal:</strong> contact us below; if unresolved, you may complain to the Data Protection Board of India.</li>
          </ul>
        </section>

        {/* Contact Information */}
        <section className="p-6 rounded-2xl bg-zinc-900 border border-zinc-800 space-y-3">
          <div className="flex items-center gap-2 text-[#FFC554] font-bold text-base">
            <Mail size={18} />
            <h2>8. Contact Us & Grievance Redressal</h2>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            If you have questions, feedback, or grievance redressal requests regarding this Privacy Policy or your personal information, please contact:
          </p>
          <div className="text-xs text-zinc-300 space-y-1 font-mono">
            <p><strong>Platform:</strong> LOOP (Peer-to-Peer Ride Coordination)</p>
            <p><strong>Grievance & Privacy Support:</strong>{" "}
              <a href={`mailto:${process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "loopdeveloper8@gmail.com"}`} className="text-[#FFC554] underline">
                {process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "loopdeveloper8@gmail.com"}
              </a>
            </p>
          </div>
        </section>

        {/* Footer */}
        <footer className="pt-8 border-t border-zinc-800 text-center text-xs text-zinc-500 space-y-2">
          <p>© 2026 LOOP. All rights reserved.</p>
          <div className="flex justify-center gap-4">
            <Link href="/terms" className="hover:text-zinc-300 transition-colors">Terms of Service</Link>
            <span>•</span>
            <Link href="/" className="hover:text-zinc-300 transition-colors">Back to App</Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
