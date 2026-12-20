"use client";

import React from "react";
import { useLoop } from "@/lib/LoopContext";
import { ShieldCheck, X, Mail } from "lucide-react";
import { useModalA11y } from "@/lib/hooks/useModalA11y";

export default function TermsModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { theme } = useLoop();
  const { isDark, border, mutedText } = theme;
  const modalRef = useModalA11y(isOpen, onClose);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-xl flex items-center justify-center p-4 animate-fade-in">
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
              <p className={`text-[10px] font-bold ${mutedText}`}>LOOP Platform & Data Guidelines</p>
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
              LOOP is a purpose-based, peer-to-peer coordination platform for students with institutional email accounts. LOOP does not operate commercial taxi or transportation services, does not own vehicles, and does not employ drivers. All ride-pooling is strictly voluntary, peer-to-peer cost sharing for fuel/tolls, and is non-commercial in compliance with Motor Vehicles Act principles.
            </p>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">2. Data Privacy & DPDP Notice</h3>
            <p className={mutedText}>
              In compliance with India&apos;s Digital Personal Data Protection (DPDP) Act 2023, data is collected solely for campus ride coordination:
            </p>
            <ul className={`list-disc pl-4 space-y-1 mt-1 ${mutedText}`}>
              <li><strong>Email:</strong> Account authentication via verified student domain</li>
              <li><strong>Display Name &amp; Reg No:</strong> Peer identification and university student verification</li>
              <li><strong>Password:</strong> Bcrypt encrypted by Supabase Auth (never stored in plaintext)</li>
              <li><strong>Gender:</strong> Powers the female-only travel safety preference</li>
              <li><strong>Emergency Contacts &amp; GPS:</strong> Used strictly for user-dispatched SOS safety notifications</li>
              <li><strong>Ride Data:</strong> Temporary route demand, departure times, and coordination messages</li>
            </ul>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">3. Your Data Rights</h3>
            <p className={mutedText}>
              Under the DPDP Act 2023, you have the right to access, edit, or erase your personal data at any time. You can edit your profile details or permanently delete your account and all associated data from the Profile settings.
            </p>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">4. Limitation of Liability</h3>
            <p className={mutedText}>
              LOOP and its operators assume zero liability for any personal injury, property damage, accidents, delays, financial disputes, or conduct occurring during or after coordinated rides. Users participate entirely at their own risk.
            </p>
          </section>

          <section className="space-y-1">
            <h3 className="font-black text-xs uppercase tracking-wider text-[#FFC554]">5. User Conduct & Misuse</h3>
            <p className={mutedText}>
              Users must maintain respectful conduct. Any harassment, illegal activity, unsafe driving, misrepresentation, or misuse will result in immediate permanent account suspension.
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
    </div>
  );
}
