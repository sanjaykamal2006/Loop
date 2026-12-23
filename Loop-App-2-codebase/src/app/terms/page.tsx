import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck, ArrowLeft, Scale, Users, AlertTriangle, FileText, Mail } from "lucide-react";

export const metadata: Metadata = {
  title: "Terms of Service | LOOP",
  description: "Terms of Service and Community Guidelines for the LOOP platform.",
  alternates: { canonical: "/terms" },
};

export default function TermsOfServicePage() {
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
          Terms & Conditions
        </span>
      </header>

      {/* Main Document Content */}
      <main className="max-w-3xl mx-auto px-5 py-10 sm:py-16 space-y-10">
        <div className="space-y-3">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FFC554]/10 border border-[#FFC554]/25 text-[#FFC554] text-xs font-bold uppercase tracking-wider">
            <Scale size={14} />
            <span>Community Agreement</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Terms of Service
          </h1>
          <p className="text-zinc-400 text-sm">
            Last Updated: December 23, 2026 • Effective Date: Immediate
          </p>
        </div>

        {/* 1. Nature of Platform */}
        <section className="p-5 rounded-2xl bg-zinc-900/60 border border-zinc-800 space-y-3">
          <h2 className="text-base font-bold text-[#FFC554]">1. Platform Nature & Non-Commercial Purpose</h2>
          <p className="text-sm text-zinc-300 leading-relaxed">
            LOOP is a peer-to-peer digital coordination bulletin and chat tool for people with VIT-AP institutional email accounts (students and faculty) plus a small number of approved whitelist addresses. Loop does not verify age, gender, registration numbers, or student status against university records, and has no age check; it is intended for adults, and if you are under 18 you should not use it. 
            <strong className="text-white"> LOOP is NOT a transportation network company, commercial taxi service, or motor vehicle carrier.</strong> LOOP does not own, lease, or operate vehicles, nor does it employ or contract drivers. All ride coordination is strictly voluntary, private, and peer-to-peer.
          </p>
        </section>

        {/* 2. Voluntary Cost Sharing */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5 text-lg font-bold text-white">
            <div className="w-8 h-8 rounded-lg bg-[#FFC554]/15 flex items-center justify-center text-[#FFC554]">
              <Users size={18} />
            </div>
            <h2>2. Cost Sharing</h2>
          </div>
          <p className="text-sm text-zinc-300 leading-relaxed">
            Riders agree the fare among themselves and settle it in person: Loop has no fare-split calculator and shows no per-rider split. Expected-fare posts are member-posted estimates only, and the actual fare may differ. Loop does not collect, track, or settle ride payments. Separately, the app links to an optional &quot;Buy Creator a Coffee&quot; tip — a voluntary UPI payment to the creator personally, outside Loop, which Loop does not process, record, or take a cut of, which is not earmarked for server costs, and which unlocks nothing; using Loop never requires tipping. No user may generate commercial profit or charge commercial fares through LOOP.
          </p>
        </section>

        {/* 3. Community Conduct */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5 text-lg font-bold text-white">
            <div className="w-8 h-8 rounded-lg bg-[#FFC554]/15 flex items-center justify-center text-[#FFC554]">
              <ShieldCheck size={18} />
            </div>
            <h2>3. Community Guidelines & Safety</h2>
          </div>
          <p className="text-sm text-zinc-300 leading-relaxed">
            By using LOOP, you agree to:
          </p>
          <ul className="text-sm text-zinc-400 space-y-2 list-disc pl-5 leading-relaxed">
            <li>Treat all members, co-passengers, and drivers with courtesy and mutual respect.</li>
            <li>Abide by campus safety codes, traffic regulations, and passenger limits.</li>
            <li>Respect the "Female Only" filter, which relies on self-reported gender that Loop does not verify (female-only means self-reported female): do not misreport your gender or attempt to bypass or join designated female-only loops you are not eligible for.</li>
            <li>Hosts may remove a member from their ride. Removal bans that member from that ride: they cannot rejoin it unless the host lifts the ban (unban). The ban is recorded, and the banned member can see their own ban record. Cancelled or ended rides cannot be reopened.</li>
            <li>Visibility: before joining a live ride, signed-in users see only display fields — the host&apos;s and members&apos; name, avatar, and college-email-verified tick (server-computed from account domain; student status is not verified) (female-only rides only to users whose self-reported gender is female) — not registration number, gender, or bio; the ride roster is the sole source of registration number, gender and bio — only to the creator/members, only from 48 hours before departure until ride expiry, never for a cancelled ride (your own roster row is always full; in the app UI registration number shows only on your own profile page) — and direct profile reads are self-only; registration numbers are unique (case-insensitive) and locked once set; on the expected-fares board only name and avatar are shown and block-pair posts are hidden; phone sharing is off by default and opt-in per ride: a member's number is shown only to co-members of that same ride who have also opted to share their own number, and only from 2 hours before departure through the ride window. Sharing requires your own number on file, and someone who joins inside the 2-hour window sees your number only if you re-share after they join. Numbers are self-reported and not verified by Loop: a plausible Indian mobile only, one account per number. If the host moves departure earlier or changes the route, sharing resets to off for everyone and each member must opt in again. The create-ride, edit-ride and route-alert place fields offer 10 common places plus Other (type your own; fare-board locations are free text only and a return trip inherits the original route); broadcast fields (start, destination, purpose, category, fare locations) and display name/bio must not contain phone numbers or email addresses — Loop rejects phone-like digit runs (10+ digits) and email addresses there. Location pins posted in chat before a member joined are hidden from that late joiner. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back. Emergency contacts and the private trusted-driver list you save are stored on Loop&apos;s server under your account and are owner-only (emergency contacts are also cached on your device for SOS; if syncing them fails, Loop tells you and they remain only on that device until a later save syncs). The shared driver directory lists driver name, vehicle and phone number (the number is visible to signed-in Loop members (students, faculty and approved whitelist accounts) so they can call the driver), is self-reported by Loop users, and is not verified by Loop; the directory is visible to signed-in Loop members, any signed-in Loop member may give a listed driver one thumbs-up or thumbs-down, the aggregate rating counts and percentage are withheld server-side (returned as NULL) until at least 5 votes, and a listing or rating is not a safety guarantee. Reports about a listing are insert-and-read-your-own only — other Loop members cannot see your report. The first report hides the listing immediately and queues it for best-effort manual review in an admin review queue; there is no SLA and no promise a report will be reviewed, acted on, or the listing restored within any timeline — moderation can restore, remove or keep it hidden, and any later report re-hides it. At most 3 driver reports per reporter per 24 hours; deleting and re-adding the same driver starts a fresh listing (past reports/votes do not carry over). If you submit a listing, you can always delete your own listing, even if it has been reported or is hidden (votes deleted with it; reports kept without the listing attached and with the reason scrubbed). Only add drivers who agreed to share their number with signed-in Loop members. You cannot edit a listing or delete anyone else's; a listing whose submitter account is gone can only be removed by moderation. Ride invite links open that exact ride after login; only signed-in Loop members (institutional-email or approved whitelist accounts) can open them, so forwarding a link to someone without an eligible account does not give them access — they will be asked to sign in first. An SOS message you send includes your name and registration number (if set) and, for a ride SOS, the ride host&apos;s name and — when Loop can load it from the ride roster — the host&apos;s registration number (omitted if that lookup fails); with no active ride it is location-only and names no host.</li>
            <li>Never use the platform for unlawful purposes, harassment, hate speech, reckless driving, or spamming.</li>
            <li>You may report only a co-rider who actually took a ride with you, only once the ride has ended or 2 hours after departure, up to 30 days after departure (a cancelled ride, or one ended before departure, can never be reported on) (category plus optional note, tied to that ride), and you can undo your report. Reports are private — the reported person cannot see them. If 5 different co-riders report the same person across at least 3 different rides (at most 2 reports from any one ride count toward a warning), Loop issues them a warning and tells each reporter action was taken; reports are also queued for best-effort manual review in an admin queue, with no SLA and no guarantee of action, timeline, or reply, and the owner may ban them (account freeze + Auth ban). Warning points — report cluster 3, host-marked no-show 1 (host only, within 7 days, same pair once per 180 days, undoable), host cancelling within 2 hours of departure with riders joined 1 — trigger a warning at 3 points, expire after 180 days, and are consumed by a warning; warnings are in-app with best-effort push and no email. Blocking is secret (no notification, no way to confirm), mutual separation including fare board and actor-triggered pushes. A full ride may have a waiting list (max 5 active waits per member, 20 per ride; first eligible person gets a seat held 15 minutes to claim; promotion is opportunistic, not guaranteed at the exact expiry second). Chat sending/editing closes 1 day after departure (immediately if cancelled; history readable, deleting your own messages still allowed). Deleting your account does not erase reports about you or warning points/warnings/a suspension: they can be re-applied if you re-register with the same email within 62 days (without the reporter&apos;s note; points expire after 180 days). A shared-driver listing you added, including the driver&apos;s phone number, survives account deletion detached from you — delete it first if you do not want it to remain. Reporting does not replace contacting local emergency services if you are in immediate danger.</li>
            <li>You may block a person in the app. Blocking is private (they are not notified) and mutual, member-level separation: neither of you can see or join any ride the other is in, as host or member, phone numbers are never revealed across the pair, and each other&apos;s roster/display profile is hidden. Blocking does not eject either of you from a ride you are already in together — that ride stays visible so either can leave — but both of you lose that ride&apos;s chat (reading others' messages, posting and editing) while both remain in it; deleting your own messages still works.</li>
            <li>Private route alerts (up to 5 active from/to/date alerts, expiring after their date) are visible only to you and are not a public board; if a matching ride is created, added as a return trip, or edited into a match, you may get a best-effort push naming only the route, and the host is told neither who nor how many were alerted. Common-place aliases are understood, a generic word alone will not match a specific place, and free text matches by wording. Departure reminders (about 1 hour and 15 minutes before departure) and host ride-update pings are best-effort pushes; reminders are sent only once Loop&apos;s reminder scheduler is configured, otherwise they are not sent. All push alerts are best-effort and delivery is not guaranteed.</li>
          </ul>
        </section>

        {/* 4. Limitation of Liability */}
        <section className="p-5 rounded-2xl bg-amber-500/10 border border-amber-500/20 space-y-3">
          <div className="flex items-center gap-2 text-[#FFC554] font-bold text-base">
            <AlertTriangle size={18} />
            <h2>4. Limitation of Liability & Assumption of Risk</h2>
          </div>
          <p className="text-xs text-zinc-300 leading-relaxed">
            Users participate in coordinated rides at their own discretion and risk. Loop does not monitor rides, verify members or drivers, guarantee seats, or guarantee delivery of notifications (all push alerts, including the generic chat ping, are best-effort). To the extent permitted by law, neither the creator of LOOP nor any platform operators shall be held liable for bodily injury, vehicle accidents, delays, property damage, missed trains or flights, interpersonal disputes, or third-party actions occurring prior to, during, or subsequent to a coordinated ride.
          </p>
        </section>

        {/* 5. Account Termination */}
        <section className="space-y-4">
          <div className="flex items-center gap-2.5 text-lg font-bold text-white">
            <div className="w-8 h-8 rounded-lg bg-[#FFC554]/15 flex items-center justify-center text-[#FFC554]">
              <FileText size={18} />
            </div>
            <h2>5. Account Management & Termination</h2>
          </div>
          <p className="text-sm text-zinc-300 leading-relaxed">
            We reserve the right to suspend or terminate accounts that violate community rules, misrepresent themselves, or engage in harmful activities. Access for approved whitelist (non-institutional) addresses ends if the address is removed from the whitelist: login is denied and the account is banned at the next sync; institutional-email accounts are never locked out by whitelist changes. This is a reserved right, not a promise: Loop does not monitor all content and does not guarantee action on every report. Users may delete their account at any time via Profile → Delete Account; deletion erases the profile, memberships, contacts, avatar (deleted via the Storage API from the private avatar bucket; service-worker-cached copies on other devices may persist), login, route alerts, your own rider reports and blocks, and your per-ride phone-sharing consent flags, scrubs sent messages, and clears Loop&apos;s localStorage caches on that device (service-worker Cache Storage is not cleared). Reports you filed survive anonymised, and if you have shared-driver votes or reports, or people have blocked/reported you — or an active daily cap or ride ban — a hashed-email tombstone (SHA-256 of the email, no email stored) keeps your votes, the IDs of drivers you reported, who blocked you, reports about you (without notes), and any active cap/ban for at most 62 days so re-registering with the same email re-applies them; your own blocks/reports are not restored, a different email evades it, and nothing is stored only when none of that applies. A shared-driver directory entry you submitted survives deletion with your submitter link removed (added_by set to NULL), so the driver name, vehicle, and phone number remain listed for signed-in Loop members, and push-throttle rate-limit metadata (chat, route-alert and ride-update caps) is not erased by deletion but expires by its window. A hosted ride&apos;s route, time, and fare estimate and scrubbed message placeholders remain until rides are purged 7 days after the scheduled departure (cancelled rides are kept until departure + 7 days; expected-fare posts after 30 days, expired route alerts and reminder/alert dedupe records older than 30 days purged daily, resolved reports 90 days after resolution and unresolved reports 180 days after filing, by scheduled jobs — a mechanism, not a guarantee), and backups and logs are not erased. See the Privacy Policy for the full data inventory and your DPDP rights, including nomination and withdrawing push consent separately in Profile.
          </p>
        </section>

        {/* 6. Contact */}
        <section className="p-6 rounded-2xl bg-zinc-900 border border-zinc-800 space-y-3">
          <div className="flex items-center gap-2 text-[#FFC554] font-bold text-base">
            <Mail size={18} />
            <h2>6. Contact Information</h2>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            For questions or assistance regarding these terms, please contact:
          </p>
          <div className="text-xs text-zinc-300 space-y-1 font-mono">
            <p><strong>Platform:</strong> LOOP (Ride Coordination)</p>
            <p><strong>Support & Grievances:</strong> <a href={`mailto:${process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "loopdeveloper8@gmail.com"}`} className="text-[#FFC554] underline">{process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "loopdeveloper8@gmail.com"}</a></p>
          </div>
        </section>

        {/* Footer */}
        <footer className="pt-8 border-t border-zinc-800 text-center text-xs text-zinc-500 space-y-2">
          <p>© 2026 LOOP. All rights reserved.</p>
          <div className="flex justify-center gap-4">
            <Link href="/privacy" className="hover:text-zinc-300 transition-colors">Privacy Policy</Link>
            <span>•</span>
            <Link href="/" className="hover:text-zinc-300 transition-colors">Back to App</Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
