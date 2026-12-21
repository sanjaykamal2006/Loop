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
    <div className="min-h-screen bg-black text-white selection:bg-[#FFC554]/30 selection:text-[#FFC554]">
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
            Last Updated: December 21, 2026 • Effective Date: Immediate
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
                Used for account creation, one-time authentication code (OTP) verification, password resets, and preventing spam. Signup is limited to institutional email domains plus approved whitelist addresses; that shows control of an email inbox, not verified student status.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Display Name & Avatar</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Visibility: before joining a live ride, signed-in users see only display fields — the host's and members' name, avatar, and institutional-email badge (student status is not verified) (female-only rides only to users whose self-reported gender is female) — not registration number, gender, or bio. The ride roster shows registration number, gender and bio only to the creator/members of a live, unexpired ride and only from 48 hours before departure; direct full-profile visibility is limited to yourself and your co-members and ends 7 days after the ride ends or its status last changes; on the expected-fares board only your name and avatar are shown. Avatar images sit in a private storage bucket and are served via signed URLs that expire after 1 hour, minted only for users who can already see you in a ride context or on the fare board; anyone handed a signed URL can fetch the image until it expires. Replacing or deleting your avatar deletes the stored object via the Storage API, but cached copies on other devices (including service-worker caches) may persist after deletion.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Phone Number (Optional)</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Optional, and sharing is off by default. For each ride you can opt in to share your number; Loop stores that per-ride consent choice. Your number is then visible only to co-members of that same ride who have also opted to share their own number, and only from 2 hours before departure through the ride window. If you do not opt in for a ride, its co-members do not see your number. If the host moves departure earlier or changes the route, sharing resets to off for everyone and each member must opt in again. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back. Your number is also cached on your own device (see On-Device Storage).
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Campus Reg. Number & Gender</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Both are self-reported; Loop does not verify either against university records. Your gender, registration number, and bio are shown in the ride roster only to the creator/members of a live ride from 48 hours before departure, and direct profile visibility is limited to yourself and your co-members (ending 7 days after the ride ends or its status last changes) — users who have not joined your ride see only your name, avatar, and institutional-email badge (student status is not verified). Registration numbers are unique (case-insensitive) and locked once set — contact us to correct one. Gender is editable in your profile — except it is locked while you are in an active female-only ride — and powers the optional "Female Only" ride filter, which relies on members reporting honestly — female-only means self-reported female, not verified; a host cannot turn female-only off once a non-host member has joined.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5 sm:col-span-2">
              <span className="font-semibold text-white">Ride Coordination & Location Data</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                A live ride's origin and destination are visible to signed-in users who are not members; route fields offer 17 common places plus Other (type your own), and broadcast fields (start, destination, purpose, fare locations) reject phone-like digit runs (10+ digits) and email addresses — do not put a phone number or email there. Expected-fare posts show only your name and avatar and are purged after 30 days. A GPS pin or meeting spot you post in a ride chat stays in that chat's history for members who were already in the ride; members who join later do not see location pins posted before they joined (you and the host still see them). Each screen has its own URL (for example a ride lives at /ride/&lt;id&gt; and its chat at /ride/&lt;id&gt;/chat), so ride links in your browser history or a forwarded message name that ride. Ride invite links open that exact ride after login; only signed-in students (institutional-email or approved whitelist accounts) can open them, so forwarding a link to someone without an eligible account does not give them access — they will be asked to sign in first. Loop does not do live location tracking or background tracking; a pin is a one-time snapshot you choose to send.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Emergency & Trusted Contacts</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Names, relationships, and phone numbers of emergency contacts and of the private trusted-driver list you save. Those lists are owner-only: other Loop users cannot see them. Separately, Loop keeps a shared driver directory: driver name, vehicle and phone number — the number is visible to signed-in students so they can call the driver — self-reported by Loop users and not verified by Loop. The directory is visible to signed-in students. Any signed-in student can give a listed driver one thumbs-up or thumbs-down, the aggregate rating counts and percentage are withheld server-side (returned as NULL) until at least 5 votes, and Loop stores directory entries, votes, and reports about listed drivers. Reports about a listing are insert-and-read-your-own only — other students cannot see your report. The first report hides the listing from the directory immediately, pending manual review; there is no review queue and no promise a report will be reviewed, acted on, or the listing restored, and unhiding is a manual moderation action done with service-role access. If you submit a listing, you can always delete your own listing, even if it has been reported or is hidden (its votes are deleted with it; reports are kept without the listing attached and with the reason scrubbed). You cannot edit a listing or delete anyone else's; a listing whose submitter account is gone can only be removed by moderation. These are other people&apos;s details that users enter; Loop does not verify them, and a listing or rating is not a safety guarantee. When you use SOS, Loop composes a message that includes the ride host&apos;s name and registration number and hands it to WhatsApp or SMS on your phone — you review it and press send, and the message (including a Google Maps link for your GPS pin) then goes through WhatsApp/your carrier and Google Maps.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Push Notification Data</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                If you enable notifications, Loop stores your browser push endpoint and subscription keys. Loop sends exactly five fixed-template pushes: an alert to a ride host when someone joins their ride (the template includes the joiner&apos;s display name and the ride destination, so those travel in the push payload to the host&apos;s device); an alert to joined members when the host cancels their ride (destination only, no host name); a generic chat ping to the ride&apos;s other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes; departure reminders to a ride&apos;s members about 1 hour and 15 minutes before departure (destination and approximate minutes only) — best-effort and only sent if an external scheduler is configured to trigger them every few minutes, otherwise no reminders are sent at all; and a route-alert match push (route only, no host name) when a ride matching a private route alert you set is created. Loop stores chat-push throttling metadata and reminder/alert dedupe records (which ride, recipient or alert was pinged, and when) to enforce caps and avoid double-sends; dedupe records older than 30 days are purged. Alerts are delivered through your browser vendor&apos;s push service (for example Google, Mozilla, or Apple), which sees the endpoint and delivery metadata. While the app is open, a new chat message also raises a generic local alert on your device (no message text, no sender name) plus an in-app unread dot. You can turn notifications off in your profile at any time, separately from your account.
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
                If you delete your account while a daily cap or ride ban is still active, or you have shared-driver votes or reports: Loop keeps a SHA-256 hash of your email (the email itself is not stored), the still-active cap counts, the IDs of live rides you are banned from, your shared-driver votes, and the IDs of drivers you reported (no report reason text), for at most 62 days — votes or reports alone keep it up to 62 days even if no cap or ban is active — so re-registering with the same email restores them and deleting and re-registering does not let you vote on or report the same driver again. It is deleted once restored or expired. Nothing is stored only if no cap or ban is active and you have no driver votes or reports. Shared-driver reports you filed also survive deletion anonymised (your link removed, reason scrubbed).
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
                If you report another rider, Loop stores the category, your optional note (up to 500 characters), and optionally the ride it relates to. Reports are private — the reported person cannot see them — and are stored for manual review with no guarantee of action, timeline, or reply; you cannot edit or withdraw a report in the app (at most 5 reports per 24 hours, one per person per 7 days). If you block someone, Loop stores that block privately (they are not notified): blocking is mutual for new joins and the feed — neither of you can join the other&apos;s rides and you stop seeing their live rides — but it does not remove either of you from rides you are already in together or their chats. At most 20 new blocks per 24 hours and 200 people blocked at once. The display roster of a ride whose ID someone already knows is not block-aware, though they cannot join it.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-1.5">
              <span className="font-semibold text-white">Private Route Alerts</span>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Route alerts you set (from, to, and travel date; at most 5 active, date at most 60 days ahead) are private: only you can see them, they are not posted anywhere, and a ride host is never told who was alerted. If a matching ride is created for that date, you may get a best-effort push naming only the route; matching is by route wording, so a differently-worded ride may be missed. Alerts expire after their date and are purged by scheduled jobs (and opportunistically by the reminders service).
              </p>
            </div>
          </div>
        </section>

        {/* How We Use Information */}
        <section className="space-y-4">
          <h2 className="text-lg font-bold text-white">3. How We Use Your Data</h2>
          <ul className="text-sm text-zinc-300 space-y-2.5 list-disc pl-5 leading-relaxed">
            <li>Facilitate ride discovery and joining between account holders (Loop coordinates peers; it does not book or guarantee seats, and it does not monitor rides).</li>
            <li>Enable group chat (messages are kept until the ride is purged, 7 days after the scheduled departure), fare-split estimates, and meeting-point coordination.</li>
            <li>Limit signups to institutional email domains (students and faculty) plus approved whitelist addresses, and offer a female-only filter based on self-reported gender (Loop does not verify gender, age, or identity against university records).</li>
            <li>If you enable notifications in your profile, send five best-effort fixed-template push alerts: to the ride host when someone joins their ride (template contains the joiner&apos;s display name and the destination), to joined members when the host cancels their ride (destination only, no host name), a generic chat ping to the ride&apos;s other members when a new chat message arrives (destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes), departure reminders about 1 hour and 15 minutes before departure (destination and approximate minutes only; only if an external scheduler is configured to trigger them, otherwise not sent at all), and route-alert matches (route only, no host name). Those are the only pushes Loop sends — while the app is open, chat messages also raise a generic local alert with no message content, plus an in-app unread dot — and delivery is not guaranteed.</li>
            <li><strong className="text-white">We never sell, monetize, rent, or lease your personal information to third parties, advertising networks, or data brokers.</strong></li>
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
                Push alerts travel through your browser vendor&apos;s push service (join alert payload contains the joiner&apos;s display name and the destination; cancel, chat-ping and reminder payloads contain the destination only — the chat ping has no sender name and no message text, reminders add approximate minutes; route-alert payloads contain the route only). SOS messages you choose to send travel through WhatsApp or your mobile carrier, and the GPS pin inside is a Google Maps link, so Google sees the coordinates when the recipient opens it.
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
              At any time, you can go to <strong className="text-white">Profile → Delete Account</strong>. Deletion erases your profile, memberships, phone contact card, emergency contacts, trusted-driver entries, expected-fare posts, push subscriptions, uploaded avatar (deleted via the Storage API), authentication record, route alerts, rider reports and blocks involving you, and your per-ride phone-sharing consent flags (which die with your memberships/profile), and clears Loop&apos;s localStorage caches on that device. Your shared-driver vote rows are removed but carried in the tombstone below; shared-driver reports you filed survive anonymised (your link removed, reason scrubbed). Message bodies you sent are scrubbed in place and replaced with an anonymised placeholder.
            </p>
            <p className="text-xs text-zinc-400">
              What deletion does not erase: the account-deletion tombstone described in section 2, if a daily cap or ride ban was still active when you deleted or you had shared-driver votes or reports (hashed email only, kept at most 62 days — votes/reports alone keep it up to 62 days even with no active cap/ban); anonymised shared-driver reports you filed (link removed, reason scrubbed); a ride you hosted that still has passengers is cancelled and detached from you, but its route, time, and fare estimate remain visible to its members until the ride is purged; scrubbed message placeholders remain in chat history until purge; a shared-driver directory entry you submitted survives deletion with your submitter link removed (added_by set to NULL), so the driver name, vehicle, and phone number remain listed for signed-in students; chat-push rate-limit keys are not erased by deletion and expire by their window; and copies in database backups, server/telemetry logs, other members&apos; devices (including service-worker-cached avatar copies), and your own service-worker Cache Storage are not erased by account deletion — localStorage caches on that device are cleared, the service-worker cache is not. Retention: rides and their messages are purged 7 days after the scheduled departure time (a cancelled ride is kept until departure + 7 days), expected-fare posts are purged after 30 days, route alerts expire after their date and expired alerts plus reminder/alert dedupe records older than 30 days are purged, whether or not you delete your account. Purging is done by scheduled jobs (pg_cron and/or a daily GitHub Action) — a mechanism, not a guarantee: if those jobs stop running, data can remain longer.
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
            No system is perfectly secure, and some data is visible by design (live ride routes and display name/avatar/institutional-email badge (student status is not verified) to signed-in users; avatars via 1-hour signed URLs scoped to users who can already see you) as described above.
          </p>
        </section>

        {/* Your Rights */}
        <section className="space-y-4">
          <h2 className="text-lg font-bold text-white">7. Your Rights (DPDP Act 2023)</h2>
          <ul className="text-sm text-zinc-300 space-y-2.5 list-disc pl-5 leading-relaxed">
            <li><strong className="text-white">Access:</strong> your profile page shows the personal data Loop holds about you, and <strong className="text-white">Profile → Download my data</strong> exports a JSON file of your own rows (account, profile, phone, emergency contacts, rides you hosted, memberships of rides you joined, messages you sent, trusted-driver entries and shared drivers you added, fare entries, shared-driver votes/reports you made, chat read state, route alerts you set, rider reports you filed, people you blocked, and push-subscription metadata; the file itself lists what is excluded — other people&apos;s data including rider reports about you and blocks against you, reactions, push endpoint/keys, avatar image files, and ride details of rides you joined but did not host). For anything not shown there, contact us below. Access does not extend to other members&apos; data or to data already purged.</li>
            <li><strong className="text-white">Correction:</strong> profile fields (name, gender, bio, phone, contacts) are editable in the app, except gender is locked while you are in an active female-only ride. Registration numbers are unique and locked once set and cannot be edited in the app — contact us to correct one.</li>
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
