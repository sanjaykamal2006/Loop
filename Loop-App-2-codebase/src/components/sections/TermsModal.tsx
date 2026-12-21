"use client";

import React from "react";
import { useLoop } from "@/lib/LoopContext";
import { ShieldCheck, X, Mail } from "lucide-react";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";

export default function TermsModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { theme } = useLoop();
  const { isDark, border, mutedText, modalBackdrop } = theme;
  const modalRef = useModalA11y(isOpen, onClose);

  if (!isOpen) return null;

  return (
    <ModalPortal><div className={`fixed inset-0 z-[100] ${modalBackdrop} flex items-center justify-center p-4 animate-fade-in`}>
      <div 
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="Terms and privacy"
        className={`w-full max-w-md max-h-[75vh] ${isDark ? "bg-[#121214]" : "bg-[#FFFFFF]"} border ${border} rounded-[32px] p-5 flex flex-col relative shadow-2xl overflow-hidden`}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#FFC554]/15 text-[#FFC554] flex items-center justify-center shrink-0">
              <ShieldCheck size={18} strokeWidth={2.5} />
            </div>
            <div>
              <h2 className="text-sm font-black uppercase tracking-tight">Terms & Privacy Policy</h2>
              <p className={`text-[10px] font-bold ${mutedText}`}>LOOP Platform & Data Guidelines • Last Updated: December 21, 2026</p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isDark ? "bg-white/10" : "bg-black/5"} flex items-center justify-center active:scale-90 transition-transform`}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body Content - Scrollable with min-h-0 constraint */}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-3.5 py-3 pr-1 text-xs leading-relaxed opacity-90 scrollbar-hide">
          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">1. Platform Nature & Non-Commercial Use</h3>
            <p className={mutedText}>
              LOOP is a purpose-based, peer-to-peer coordination platform for people with VIT-AP institutional email accounts (students and faculty) plus approved whitelist addresses. Loop does not verify age, gender, registration numbers, or student status, and has no age check — it is intended for adults. LOOP does not operate commercial taxi or transportation services, does not own vehicles, and does not employ drivers. Ride-pooling is voluntary, peer-to-peer, non-commercial cost sharing; fare figures are exact whole-rupee allocation estimates (e.g. ₹100 ÷ 3 = ₹34 + ₹33 + ₹33), not payments Loop collects or settles.
            </p>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">2. Data Privacy & DPDP Notice</h3>
            <p className={mutedText}>
              Under India&apos;s Digital Personal Data Protection (DPDP) Act 2023, this notice summarises the data Loop collects for campus ride coordination (full notice: Privacy in Profile, or /privacy):
            </p>
            <ul className={`list-disc pl-4 space-y-1 mt-1 ${mutedText}`}>
              <li><strong>Email:</strong> Account authentication via an institutional email domain or approved whitelist address; this does not verify student status</li>
              <li><strong>Profile visibility:</strong> Before joining a live ride, signed-in users see only display fields — the host&apos;s and members&apos; name, avatar, and institutional-email badge (student status is not verified) (female-only rides only to users whose self-reported gender is female) — not reg no, gender, or bio. Full profile fields are visible only to yourself and co-members, ending 7 days after the ride ends or its status last changes; on the expected-fares board only name and avatar are shown (reg no is not). Avatars are in a private bucket, served via signed URLs expiring after 1 hour and minted only for users who can already see you in a ride context or on the fare board (anyone handed a signed URL can fetch the image until it expires); replacing/deleting an avatar deletes the stored object via the Storage API, but cached copies on other devices may persist. Reg no is self-entered; not verified</li>
              <li><strong>Password:</strong> Hashed by Supabase Auth; Loop does not store plaintext passwords</li>
              <li><strong>Gender:</strong> Self-reported, editable in your profile (locked while you are in an active female-only ride), powers the female-only filter (female-only means self-reported female); not verified</li>
              <li><strong>Phone:</strong> Optional; sharing is off by default and opt-in per ride (your per-ride consent choice is stored) — your number is shown only to co-members of that ride who also opted to share theirs, and only from 2 hours before departure through the ride window. If the host moves departure earlier, sharing resets to off for everyone and each member must opt in again. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back.</li>
              <li><strong>Emergency/Private Trusted Contacts, Shared Drivers &amp; GPS:</strong> Other people&apos;s names/numbers you save in your private lists — owner-only, other users cannot see them. Separately, the shared driver directory lists driver name, vehicle and phone number (the number is visible to signed-in students so they can call the driver), self-reported by Loop users and not verified by Loop; the directory is visible to signed-in students, any signed-in student can give a listed driver one thumbs-up or thumbs-down, the aggregate rating counts and percentage are withheld server-side (returned as NULL) until at least 5 votes, and Loop stores directory entries, votes, and reports. Reports about a listing are insert-and-read-your-own only — other students cannot see your report — and hiding a listing is a moderation action done with service-role access, not by users. If you submit a listing, you can delete your own listing unless it is hidden or has reports — then deletion is blocked so moderation records and votes are not erased by deleting and re-adding. You cannot edit a listing or delete anyone else's; a listing whose submitter account is gone can only be removed by moderation. A listing or rating is not a safety guarantee. Ride invite links open that exact ride after login; only signed-in students (institutional-email or approved whitelist accounts) can open them, so forwarding a link to someone without an eligible account does not give them access — they will be asked to sign in first. GPS/SOS: your saved contacts are used to compose an SOS message to one contact you choose; the message includes the ride host&apos;s name and reg no — you review it and hit send in WhatsApp/SMS yourself (the pin is a Google Maps link); Loop does not dispatch alerts automatically and does not track location live or in the background. GPS pins posted in chat remain in chat history for later joiners</li>
              <li><strong>Ride Data:</strong> Live ride origin/destination visible to signed-in non-members. If a host removes you, a ban record (loop_bans) is stored: you cannot rejoin that ride unless the host lifts the ban, and you can see your own ban. Cancelled/ended rides cannot be reopened. Rides and messages are purged 7 days after the scheduled departure (cancelled rides kept until departure + 7 days), expected-fare posts after 30 days — by scheduled jobs, a mechanism, not a guarantee</li>
              <li><strong>Push, Chat Alerts &amp; Diagnostics:</strong> Push endpoint/keys if you enable notifications (three best-effort fixed-template pushes via your browser&apos;s push service: a host join alert containing the joiner&apos;s display name and destination; a member cancel alert when the host cancels, containing the destination only and no host name; and a generic chat ping to the ride&apos;s other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes, with chat-push throttling metadata stored to enforce the cap; turn off anytime in Profile). While the app is open, chat messages also raise a generic local alert (no message text, no sender name) plus an unread dot; chat read state is stored; messages carry a reactions field in the database but the app offers no way to add a reaction. Error telemetry (message, stack, path, user-agent) goes to Vercel logs; rate-limit records contain keys with your IP and, for signed-in actions, your user ID. On-device: localStorage caches profile/rides/contacts/cached chat messages and your Supabase auth token (session tokens, not a cookie); service-worker Cache Storage holds avatars/images/app shell and is not cleared on sign-out</li>
              <li><strong>Providers:</strong> Supabase, Vercel, browser push services, and — for SOS you send — WhatsApp/your carrier and Google Maps</li>
            </ul>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">3. Your Data Rights</h3>
            <p className={mutedText}>
              Under the DPDP Act 2023, you have rights to access (including Profile → Download my data, a JSON export of your own rows that lists what it excludes), correct, and erase your personal data, withdraw consent, nominate someone to exercise your rights if you die or are incapacitated, and raise grievances (then to the Data Protection Board of India). Most fields are editable in Profile; an email-derived reg no is not — contact us. Push consent can be withdrawn separately in Profile, and phone sharing is off by default unless you opt in for a ride. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back. Account deletion (Profile → Delete Account) erases your profile, memberships, contacts, avatar (via the Storage API), login, your shared-driver votes, reports you filed, and your per-ride phone-sharing consent flags, scrubs your messages, and clears Loop&apos;s localStorage caches on that device, but a hosted ride&apos;s route/time/fare and scrubbed placeholders remain until the purge 7 days after departure; a shared-driver directory entry you submitted survives with your submitter link removed (added_by set to NULL), so the driver name, vehicle, and phone number remain listed for signed-in students; chat-push rate-limit keys expire by their window rather than being erased; and backups, logs, and service-worker Cache Storage are not erased. If a daily cap or ride ban is still active when you delete, Loop also keeps a tombstone — a SHA-256 hash of your email (the email itself is not stored) plus the active cap counts and banned live-ride IDs, for at most 62 days — so re-registering with the same email restores them; if no cap or ban is active, nothing is stored.
            </p>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">4. Limitation of Liability</h3>
            <p className={mutedText}>
              To the extent permitted by law, LOOP and its operators are not liable for personal injury, property damage, accidents, delays, financial disputes, or conduct occurring during or after coordinated rides. Loop does not monitor rides, verify members, or guarantee seats or notifications. Users participate at their own risk.
            </p>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">5. User Conduct & Misuse</h3>
            <p className={mutedText}>
              Users must maintain respectful conduct. A host removing a member bans them from that ride — they cannot rejoin it unless the host lifts the ban (unban). Loop reserves the right to suspend or terminate accounts for harassment, illegal activity, unsafe driving, misrepresentation, or misuse, but does not promise to monitor content or to act on every report.
            </p>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">6. Grievance Redressal & Contact</h3>
            <p className={mutedText}>
              For any privacy concerns, data requests, or grievances, please contact our Data Protection Lead:
            </p>
            <a 
              href={`mailto:${process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "loopdeveloper8@gmail.com"}?subject=LOOP%20Privacy%20Concern`}
              className="inline-flex items-center gap-1.5 text-[#FFC554] font-bold mt-1 hover:underline"
            >
              <Mail size={13} /> {process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "loopdeveloper8@gmail.com"}
            </a>
          </section>
        </div>

        {/* Footer Action - Guaranteed visible */}
        <div className="pt-3 border-t border-white/10 shrink-0">
          <button
            onClick={onClose}
            className="w-full py-3 bg-[#FFC554] text-black font-black text-xs uppercase tracking-wider rounded-2xl active:scale-[0.98] shadow-md transition-transform"
          >
            I Understand & Agree
          </button>
        </div>
      </div>
    </div></ModalPortal>
  );
}
