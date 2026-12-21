"use client";

import React, { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import { toast } from "@/components/ui/NativeToast";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";
import { modalBackdropClass } from "@/lib/modalBackdrop";
import { clearUserStorage } from "@/lib/storage";

interface DeleteAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  cardBg: string;
  border: string;
  mutedText: string;
  isDark: boolean;
  isPaper?: boolean;
}

export default function DeleteAccountModal({
  isOpen,
  onClose,
  cardBg,
  border,
  mutedText,
  isDark,
  isPaper,
}: DeleteAccountModalProps) {
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [password, setPassword] = useState("");
  const canDelete = confirmation === "DELETE" && !isDeleting;
  // Never keep the typed confirmation or password around: clear both on
  // every close path (Cancel, Escape/backdrop via useModalA11y, parent
  // closing) and after every delete attempt, success or failure.
  const clearSecrets = () => {
    setConfirmation("");
    setPassword("");
  };
  const handleClose = () => {
    clearSecrets();
    onClose();
  };
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen) {
      setConfirmation("");
      setPassword("");
    }
  }
  const modalRef = useModalA11y(isOpen, handleClose);

  if (!isOpen) return null;

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Please log in to delete your account.");

      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          confirmation,
          ...(password ? { password } : {}),
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to delete account");
      }

      await supabase.auth.signOut({ scope: "global" });
      clearUserStorage();
      toast.success("Account deleted.");
      handleClose();
      // Force reload like sign-out: in-memory profile/ride state for the
      // deleted account must not linger on screen (or on a shared device)
      // waiting for an auth-state event that may never fire. Brief delay so
      // the confirmation toast is actually readable before the reload.
      setTimeout(() => window.location.reload(), 1200);
    } catch (error: unknown) {
      logger.error("Account delete error:", error);
      const message = error instanceof Error ? error.message : "Failed to delete account. Please try again.";
      toast.error(message);
    } finally {
      setIsDeleting(false);
      clearSecrets();
    }
  };

  return (
    <ModalPortal><div className={`fixed inset-0 z-[100] ${modalBackdropClass(isDark, isPaper)} flex items-center justify-center p-5 animate-fade-in`}>
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="Delete account"
        className={`w-full max-w-sm max-h-[90vh] overflow-y-auto ${
          isDark ? "bg-[#121214]" : "bg-[#FFFFFF]"
        } border ${border} rounded-2xl p-5 space-y-3.5 shadow-2xl`}
      >
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-red-500/15 flex items-center justify-center">
            <AlertTriangle size={18} className="text-red-500" />
          </div>
          <h3 className="text-base font-black">Delete Account?</h3>
        </div>
        <p className={`text-xs font-semibold leading-relaxed ${mutedText}`}>
          This deletes your profile, memberships, contacts, your private trusted-driver list, route alerts,
          waiting-list entries, notifications, your own rider reports and blocks, avatar, and login, and scrubs
          your messages. A shared-driver listing you added to the student directory — including the
          driver&apos;s phone number — is NOT deleted: it stays in the directory, detached from you. Delete
          that listing first if you don&apos;t want it to remain. Reports you filed survive anonymised, and if
          you have driver votes/reports, people have blocked/reported you, a cap or ride ban is active, or you
          have warning points, warnings or a suspension, a hashed-email tombstone keeps those for up to 62
          days so re-registering with the same email re-applies them (your own blocks/reports are not
          restored; a different email evades it). A ride you hosted keeps its route, time, and fare visible
          to its members until the 7-day purge, and backups, logs, and device caches are not erased. This
          action cannot be undone.
        </p>
        <label className={`block text-xs font-semibold ${mutedText}`}>
          Type DELETE to confirm
          <input
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            aria-label="Type DELETE to confirm"
            autoComplete="off"
            className={`mt-1 w-full min-h-[44px] px-3 rounded-xl border ${border} ${cardBg} text-sm font-bold outline-none`}
          />
        </label>
        <label className={`block text-xs font-semibold ${mutedText}`}>
          Password (required unless you signed in in the last 10 minutes)
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-label="Password"
            autoComplete="current-password"
            className={`mt-1 w-full min-h-[44px] px-3 rounded-xl border ${border} ${cardBg} text-sm font-bold outline-none`}
          />
        </label>
        <div className="flex gap-2 pt-1">
          <button
            onClick={handleClose}
            disabled={isDeleting}
            className={`flex-1 min-h-[44px] py-2.5 ${cardBg} border ${border} rounded-xl text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer`}
          >
            Cancel
          </button>
          <button
            onClick={handleDelete}
            disabled={!canDelete}
            className="flex-1 min-h-[44px] py-2.5 bg-red-500 text-white rounded-xl text-xs font-black uppercase tracking-wider active:scale-[0.98] disabled:opacity-50 cursor-pointer"
          >
            {isDeleting ? "Deleting..." : "Delete"}
          </button>
        </div>
      </div>
    </div></ModalPortal>
  );
}
