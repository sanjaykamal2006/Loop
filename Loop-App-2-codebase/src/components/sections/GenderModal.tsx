"use client";

import React, { useState, useEffect } from "react";
import { useLoop } from "@/lib/LoopContext";
import { Users, X } from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";
import { validateProfileNameBio } from "@/lib/profilePii";
import { requiresStudentProfileFields } from "@/lib/profileCompleteness";

export default function GenderModal() {
  const { showGenderSelect, setShowGenderSelect, profile, session, updateProfile, theme, pendingAction, setPendingAction, joinLoop, setView, view } = useLoop();
  // Faculty/allowlisted accounts have no student reg-no and are not
  // forced to pick a gender; students still complete both.
  const studentFieldsRequired = requiresStudentProfileFields(session?.user?.email);
  const { border, cardBg, mutedText, isDark, isPaper, modalBackdrop } = theme;

  const [name, setName] = useState(profile.display_name || "");
  const [regNo, setRegNo] = useState(profile.reg_no || "");
  const [gender, setGender] = useState<"male" | "female" | "unspecified" | null>((profile.gender as "male" | "female" | "unspecified") || null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Backing out must always be possible: closing drops the pending
  // create/join instead of trapping the user in the dialog. They can
  // browse freely and will be asked again only when they next try to
  // create or join. From the create screen, backing out returns home
  // rather than leaving them on a form they cannot submit.
  const handleClose = () => {
    if (isSubmitting) return;
    setShowGenderSelect(false);
    setPendingAction(null);
    if (view === "create") setView("home");
  };
  const modalRef = useModalA11y(showGenderSelect, handleClose);

  useEffect(() => {
    setName(profile.display_name || "");
    setRegNo(profile.reg_no || "");
    setGender((profile.gender as "male" | "female" | "unspecified") || null);
  }, [profile, showGenderSelect]);

  if (!showGenderSelect) return null;

  const handleSave = async () => {
    if (!name.trim()) return toast.error("Name is required");
    if (studentFieldsRequired && !regNo.trim()) return toast.error("Registration number is required");
    const piiError = validateProfileNameBio({ displayName: name });
    if (piiError) return toast.error(piiError);
    if (studentFieldsRequired && !gender) return toast.error("Gender is required");

    setIsSubmitting(true);
    const updates: { display_name: string; reg_no?: string; gender?: string } = {
      display_name: name.trim(),
    };
    if (regNo.trim()) updates.reg_no = regNo.trim();
    if (gender) updates.gender = gender;
    const success = await updateProfile(updates);
    setIsSubmitting(false);

    if (success) {
      setShowGenderSelect(false);
      if (pendingAction?.type === "join" && pendingAction.data) {
        const targetLoop = pendingAction.data;
        setPendingAction(null);
        joinLoop(targetLoop, updates);
      } else if (pendingAction?.type === "create") {
        setPendingAction(null);
        setView("create");
      }
    }
  };

  return (
    <ModalPortal><div className={`fixed inset-0 z-[100] ${modalBackdrop} flex items-center justify-center p-4 animate-fade-in`}>
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="Complete profile"
        className={`w-full max-w-sm max-h-[85vh] ${
          isPaper ? "bg-[#FAF8F5] border-2 border-[#2A2420] shadow-[3px_3px_0px_#2A2420]" : isDark ? "bg-[#121214] border " + border : "bg-[#FFFFFF] border " + border
        } rounded-[32px] p-6 space-y-4 shadow-2xl relative overflow-y-auto scrollbar-hide`}
      >
        <button
          type="button"
          onClick={handleClose}
          disabled={isSubmitting}
          aria-label="Close and finish later"
          className={`absolute top-4 right-4 w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isDark ? "bg-white/10" : "bg-black/5"} flex items-center justify-center active:scale-90 transition-transform cursor-pointer disabled:opacity-50`}
        >
          <X size={16} strokeWidth={2.5} />
        </button>
        <div className="space-y-1.5 text-center">
          <div className={`w-12 h-12 rounded-[20px] flex items-center justify-center mx-auto mb-1 border shadow-md ${
            isPaper
              ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
              : isDark
              ? "bg-[#FFC554]/10 text-[#FFC554] border-[#FFC554]/20"
              : "bg-[#881337]/10 text-[#881337] border-[#881337]/25"
          }`}>
            <Users size={24} strokeWidth={2.5} />
          </div>
          <h2 className="text-lg font-black tracking-tight uppercase">Complete Profile</h2>
          <p className={`text-[10px] font-bold ${mutedText} uppercase tracking-[0.2em]`}>Required to create or join a ride</p>
          <p className="text-xs opacity-60 text-center max-w-[260px] mx-auto leading-relaxed">
            Gender is self-reported and not verified by Loop. Co-riders see only your name and photo until the last 2 days before a ride, when your registration number, gender and bio become visible to them. Gender also powers the &apos;Female Only&apos; ride filter.
          </p>
        </div>

        <div className="space-y-3">
          <div className="space-y-1">
            <label className={`text-[10px] uppercase font-black ${mutedText} tracking-[0.15em] ml-1`}>Display Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              className={`w-full h-11 ${cardBg} ${
                isPaper ? "border-2 border-[#2A2420] text-[#2A2420]" : `border ${border}`
              } rounded-[18px] px-4 text-xs font-bold outline-none ${
                isPaper ? "focus:border-[#2A2420] focus:ring-1 focus:ring-[#FFC554]" : isDark ? "focus:border-[#FFC554]" : "focus:border-[#881337]"
              } transition-colors placeholder:opacity-40`}
            />
          </div>

          {studentFieldsRequired && (
          <div className="space-y-1">
            <label className={`text-[10px] uppercase font-black ${mutedText} tracking-[0.15em] ml-1`}>Registration Number</label>
            <input
              type="text"
              value={regNo}
              disabled={Boolean(profile.reg_no?.trim())}
              onChange={(e) => setRegNo(e.target.value)}
              placeholder="e.g. 24MIC7119"
              className={`w-full h-11 ${cardBg} ${
                isPaper ? "border-2 border-[#2A2420] text-[#2A2420]" : `border ${border}`
              } rounded-[18px] px-4 text-xs font-bold outline-none ${
                isPaper ? "focus:border-[#2A2420] focus:ring-1 focus:ring-[#FFC554]" : isDark ? "focus:border-[#FFC554]" : "focus:border-[#881337]"
              } transition-colors placeholder:opacity-40 ${profile.reg_no?.trim() ? "opacity-60 cursor-not-allowed" : ""}`}
            />
            <p className={`text-[10px] font-medium ${mutedText}`}>
              {profile.reg_no?.trim()
                ? "Locked once set — it can't be edited here."
                : "Unique to your account and locks once set, so enter your own registration number. It shows on your profile page, and to co-riders only in the last 2 days before a ride."}
            </p>
          </div>
          )}

          <div className="space-y-1">
            <label className={`text-[10px] uppercase font-black ${mutedText} tracking-[0.15em] ml-1`}>{studentFieldsRequired ? "Gender" : "Gender (optional)"}</label>
            <div className="grid grid-cols-2 gap-2.5">
              {["male", "female"].map((g) => (
                <button
                  key={g}
                  onClick={() => setGender(g as "male" | "female")}
                  className={`w-full h-12 rounded-[20px] border font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer ${
                    gender === g
                      ? isPaper
                        ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
                        : isDark
                        ? "bg-[#FFC554] border-[#FFC554] text-black shadow-md"
                        : "bg-[#881337] border-[#881337] text-white shadow-md"
                      : isPaper
                      ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                      : `${border} ${cardBg} ${mutedText}`
                  }`}
                >
                  <div className={`w-2 h-2 rounded-full ${g === "female" ? "bg-pink-500" : "bg-blue-500"}`} />
                  <span className="capitalize">{g}</span>
                </button>
              ))}
            </div>
            <button
              onClick={() => setGender("unspecified")}
              className={`w-full h-12 mt-2 rounded-[20px] border font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer ${
                gender === "unspecified"
                  ? isPaper
                    ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
                    : isDark
                    ? "bg-[#FFC554] border-[#FFC554] text-black shadow-md"
                    : "bg-[#881337] border-[#881337] text-white shadow-md"
                  : isPaper
                  ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                  : `${border} ${cardBg} ${mutedText}`
              }`}
            >
              <div className="w-2 h-2 rounded-full bg-gray-400" />
              <span>Prefer not to say</span>
            </button>
            {gender === "female" && (
              <p className="text-[10px] text-center text-pink-400 font-medium pt-1.5 leading-normal animate-fade-in">
                Gender is self-reported, editable in Profile (locked during an active female-only ride), shown to co-riders only in the last 2 days before a ride, and not verified by Loop.
              </p>
            )}
          </div>
        </div>

        <button
          onClick={handleSave}
          disabled={isSubmitting}
          className={`w-full h-12 ${
            isPaper
              ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] hover:brightness-105"
              : isDark
              ? "bg-[#FFC554] text-black shadow-[#FFC554]/20"
              : "bg-[#881337] text-white shadow-[#881337]/20"
          } rounded-[20px] font-black uppercase tracking-widest text-xs active:scale-[0.98] transition-transform flex items-center justify-center shadow-lg cursor-pointer ${isSubmitting ? 'opacity-50' : ''}`}
        >
          {isSubmitting ? 'Saving...' : 'Save & Continue'}
        </button>
        <button
          type="button"
          onClick={handleClose}
          disabled={isSubmitting}
          className={`w-full min-h-[44px] rounded-[20px] border ${border} ${cardBg} font-black uppercase tracking-widest text-xs active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50`}
        >
          Not now
        </button>
      </div>
    </div></ModalPortal>
  );
}
