"use client";

import React, { useState, useEffect } from "react";
import { logger } from "@/lib/logger";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import { toast } from "@/components/ui/NativeToast";
import { compressAvatarImage } from "@/lib/imageOptimization";
import { parseAvatarObjectPath, invalidateAvatarUrl } from "@/lib/avatarUrl";
import { sanitizeIndianPhoneNumber } from "@/lib/utils";
import {
  getNotificationPermission,
  getNotificationState,
  setNotificationEnabled,
  requestNotificationPermission,
  subscribeToPushNotifications,
  unsubscribeFromPushNotifications,
  sendLocalNotification,
} from "@/lib/notifications";

/**
 * Extracts the storage object path from a stored avatar value (bare path
 * since 20261119, or a legacy avatars-bucket public URL), but only when
 * the object belongs to `userId` (own prefix: `<id>-<ts>.<ext>` or
 * `<id>/...`). Returns null for foreign/external values so replace-cleanup
 * can never delete someone else's avatar.
 */
export function extractOwnAvatarObjectPath(
  avatarUrl: string | null | undefined,
  userId: string
): string | null {
  if (!avatarUrl || !userId) return null;
  const path = parseAvatarObjectPath(avatarUrl);
  if (!path) return null;
  if (path.startsWith(`${userId}-`) || path.startsWith(`${userId}/`)) {
    return path;
  }
  return null;
}
import ProfileHero from "@/components/profile/ProfileHero";
import ProfileEditCard from "@/components/profile/ProfileEditCard";
import ProfileDetailsCard from "@/components/profile/ProfileDetailsCard";
import ProfileQuickActionsCard from "@/components/profile/ProfileQuickActionsCard";
import DeleteAccountModal from "@/components/profile/DeleteAccountModal";
import TrustBanner from "./TrustBanner";
import FastAvatar from "@/components/ui/FastAvatar";
import {
  fetchMyBlockedPeople,
  unblockUser,
  type BlockedPerson,
} from "@/lib/trust";

export default function ProfileView() {
  const {
    session,
    profile,
    updateProfile,
    handleSignOut,
    theme,
    setView,
    activeLoops,
    userJoinedLoops,
    emergencyContacts,
    setShowEmergencyContactModal,
  } = useLoop();
  const { isDark, isPaper, border, cardBg, mutedText } = theme;

  const [tempName, setTempName] = useState(profile.display_name);
  const [tempRegNo, setTempRegNo] = useState(profile.reg_no || "");
  const [tempBio, setTempBio] = useState(profile.bio || "");
  const [tempPhone, setTempPhone] = useState(profile.phone_number || "");
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [optimisticAvatarUrl, setOptimisticAvatarUrl] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [, setNotifPermission] = useState<NotificationPermission>("default");
  const [notifEnabled, setNotifEnabled] = useState(false);
  const [notifBusy, setNotifBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [blockedPeople, setBlockedPeople] = useState<BlockedPerson[]>([]);
  const [unblockBusyId, setUnblockBusyId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchMyBlockedPeople().then((people) => {
      if (!cancelled) setBlockedPeople(people);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleUnblock = async (person: BlockedPerson) => {
    if (!session?.user?.id || unblockBusyId) return;
    setUnblockBusyId(person.user_id);
    const { error } = await unblockUser({
      blockerId: session.user.id,
      blockedId: person.user_id,
    });
    setUnblockBusyId(null);
    if (error) {
      toast.error(error);
      return;
    }
    setBlockedPeople((prev) => prev.filter((p) => p.user_id !== person.user_id));
    toast.success(
      `Unblocked ${person.display_name || "this person"}. Rides they're in can appear for you again.`
    );
  };

  // Gender lock mirrors the DB trigger (protect_profile_updates): while
  // hosting or joined in an active female-only ride, gender cannot change
  // away from female. The DB rejects it even if this UI is bypassed; here
  // we just show the lock instead of letting the save fail silently.
  const ACTIVE_RIDE_STATUSES = ["open", "started", "active", "in_progress"];
  const genderLocked =
    profile.gender === "female" &&
    (activeLoops ?? []).some(
      (loop) =>
        loop.is_female_only &&
        (!loop.status || ACTIVE_RIDE_STATUSES.includes(loop.status)) &&
        (loop.creator_id === session?.user?.id ||
          (userJoinedLoops ?? []).includes(loop.id))
    );

  const handleExportData = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const {
        data: { session: currentSession },
      } = await supabase.auth.getSession();
      const token = currentSession?.access_token;
      if (!token) {
        toast.error("Please sign in again to download your data.");
        return;
      }
      const res = await fetch("/api/account/export", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        toast.error(
          res.status === 429
            ? "Too many export requests. Please try again later."
            : "Couldn't prepare your data download. Please try again."
        );
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const filename =
        disposition.match(/filename="([^"]+)"/)?.[1] ?? "loop-my-data.json";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Your data download has started.");
    } catch {
      toast.error("Couldn't prepare your data download. Please try again.");
    } finally {
      setExportBusy(false);
    }
  };

  // Derive the toggle from the real device subscription + server row for
  // THIS user, not the local flag: a stale flag, an expired subscription,
  // or another account's opt-in on a shared device must not show ON.
  // getNotificationState re-registers when this user had opted in but the
  // subscription is gone, and otherwise reports OFF honestly.
  useEffect(() => {
    let cancelled = false;
    setNotifPermission(getNotificationPermission());
    const userId = session?.user?.id;
    if (!userId) {
      setNotifEnabled(false);
      return;
    }
    void getNotificationState(userId).then((state) => {
      if (!cancelled) setNotifEnabled(state.enabled);
    });
    return () => {
      cancelled = true;
    };
  }, [session?.user?.id]);

  const handleToggleNotifications = async () => {
    if (notifBusy) return;
    setNotifBusy(true);
    try {
      await toggleNotifications();
    } finally {
      setNotifBusy(false);
    }
  };

  const toggleNotifications = async () => {
    if (notifEnabled) {
      // Tear down the push subscription first and only show OFF once this
      // device really stopped receiving pushes. A failed unsubscribe keeps
      // the toggle ON and surfaces the error instead of lying.
      if (session?.user?.id) {
        const res = await unsubscribeFromPushNotifications(session.user.id);
        if (!res.success && res.stillSubscribed) {
          toast.error("Couldn't turn notifications off — this device is still subscribed. Please try again.");
          return;
        }
        if (!res.success) {
          toast.error("Notifications are off on this device, but server cleanup failed. It will not receive pushes.");
        }
      }
      setNotificationEnabled(false, session?.user?.id);
      setNotifEnabled(false);
      return;
    }

    const currentPerm = getNotificationPermission();
    if (currentPerm === "granted") {
      // Permission was granted earlier but the subscription may never have
      // been registered (or was removed on sign-out): register it now, and
      // only show the toggle ON once registration actually succeeds.
      if (session?.user?.id) {
        const sub = await subscribeToPushNotifications(session.user.id);
        if (!sub.success) {
          setNotificationEnabled(false, session?.user?.id);
          setNotifEnabled(false);
          toast.error("Couldn't register this device for notifications. Please try again.");
          return;
        }
      }
      setNotificationEnabled(true, session?.user?.id);
      setNotifEnabled(true);
      return;
    }

    const res = await requestNotificationPermission(session?.user?.id);
    if (res.granted) {
      setNotifPermission("granted");
      setNotificationEnabled(true, session?.user?.id);
      setNotifEnabled(true);
    } else if (res.reason === "ios_not_pwa") {
      toast.info("On iPhone, notifications require adding LOOP to your Home Screen: Tap Share -> 'Add to Home Screen'.");
    } else if (res.reason === "push_registration_failed") {
      setNotificationEnabled(false, session?.user?.id);
      setNotifEnabled(false);
      toast.error("Couldn't register this device for notifications. Please try again.");
    } else if (res.reason === "blocked") {
      toast.error("Notifications are blocked in your browser. Tap the lock/tune icon in your address bar to allow.");
    } else {
      toast.error("Notifications were not enabled. Please check your device settings.");
    }
  };

  const handleTestAlert = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!notifEnabled) {
      toast.info("Turn notifications ON first to test.");
      return;
    }
    toast.success("Sending local test alert...");
    await sendLocalNotification(
      "LOOP local test notification",
      {
        body: "Local test only (sent by this device, not a push). With notifications on, Loop sends best-effort pushes when someone joins your ride, when a host cancels or updates your ride, generic chat pings with no message text, departure reminders about 1 hour and 15 minutes before (only if Loop's reminder scheduler is running), route-alert matches, waiting-list seat offers, warnings and report outcomes.",
      },
      session?.user?.id
    );
  };

  useEffect(() => {
    setTempName(profile.display_name);
    setTempRegNo(profile.reg_no || "");
    setTempBio(profile.bio || "");
    setTempPhone(profile.phone_number || "");
  }, [profile.display_name, profile.reg_no, profile.bio, profile.phone_number]);

  const handleSaveProfile = async () => {
    if (!tempName.trim()) return toast.error("Display name cannot be empty");
    if (!tempRegNo.trim()) return toast.error("Registration number cannot be empty");

    const cleanPhone = sanitizeIndianPhoneNumber(tempPhone);
    if (cleanPhone && cleanPhone.length !== 10) {
      return toast.error("Please enter a valid 10-digit phone number");
    }

    const success = await updateProfile({
      display_name: tempName.trim(),
      reg_no: tempRegNo.trim(),
      bio: tempBio.trim(),
      phone_number: cleanPhone,
    });

    if (success) {
      setIsEditingProfile(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!session?.user?.id) {
      toast.error("Please sign in again to upload a photo.");
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      return toast.error("Image must be smaller than 15MB");
    }

    setIsUploading(true);
    let uploadedFileName: string | null = null;
    let profileUpdated = false;
    try {
      // 1. Instant client-side canvas compression (reduces 4MB+ phone photos to ~25KB WebP/JPEG)
      const { file: compressedFile, previewUrl, fileExt, contentType } = await compressAvatarImage(file, 384, 0.82);

      // 2. Instant Zero-Latency Optimistic Preview (0ms visual update)
      setOptimisticAvatarUrl(previewUrl);

      const fileName = `${session.user.id}-${Date.now()}.${fileExt}`;

      // 3. Fast background upload with 1-Year Immutable Caching
      const { error: uploadError } = await supabase.storage
        .from("avatars")
        .upload(fileName, compressedFile, {
          contentType,
          cacheControl: "31536000, immutable",
          upsert: true,
        });

      if (uploadError) throw uploadError;
      uploadedFileName = fileName;

      // Private bucket (20261119): store the bare object path, never a
      // public URL. Display surfaces sign it on render.
      const previousAvatarPath = extractOwnAvatarObjectPath(
        profile.avatar_url,
        session.user.id
      );
      let success = await updateProfile({ avatar_url: fileName });
      if (success === false) {
        // Pre-20261119 databases reject the bare-path shape (the old CHECK
        // only allows public URLs). Retry with the legacy public URL,
        // which both constraint versions accept and display code signs.
        const { data: { publicUrl } } = supabase.storage
          .from("avatars")
          .getPublicUrl(fileName);
        success = await updateProfile({ avatar_url: publicUrl });
      }
      if (success === false) {
        throw new Error("Profile photo could not be saved. Please try again.");
      }
      profileUpdated = true;
      toast.success("Profile photo updated!");

      // Replace means replace: delete the previous avatar object via the
      // Storage API (own prefix only) so old photos do not stay reachable
      // at a previously signed URL. Best-effort: a cleanup failure does
      // not undo the successful update, but it is logged.
      if (previousAvatarPath && previousAvatarPath !== fileName) {
        invalidateAvatarUrl(previousAvatarPath);
        const { error: removeError } = await supabase.storage
          .from("avatars")
          .remove([previousAvatarPath]);
        if (removeError) {
          logger.warn("Old avatar cleanup failed:", removeError.message);
        }
      }
    } catch (err: unknown) {
      // Uploaded but never linked from the profile: remove the orphan.
      if (uploadedFileName && !profileUpdated) {
        try {
          await supabase.storage.from("avatars").remove([uploadedFileName]);
        } catch (cleanupErr) {
          logger.warn("Orphan avatar cleanup failed:", cleanupErr);
        }
      }
      logger.error("Avatar upload error:", err);
      setOptimisticAvatarUrl(null); // Revert optimistic preview on error
      let message = "Failed to upload image. Please try again.";
      if (err instanceof Error) {
        if (err.message.includes("row-level security")) {
          message = "Upload permission denied. Please sign in again and retry.";
        } else if (err.message.includes("not supported") || err.message.includes("mime")) {
          message = "Unsupported image format. Please select a JPEG, PNG, or WebP photo.";
        } else if (err.message.includes("exceeded") || err.message.includes("Payload too large")) {
          message = "Image file is too large. Please select a smaller photo.";
        } else {
          message = err.message;
        }
      }
      toast.error(message);
    } finally {
      setIsUploading(false);
      if (e.target) e.target.value = "";
    }
  };

  const activeAvatar = optimisticAvatarUrl || profile.avatar_url;

  return (
    <div className="flex-1 flex flex-col space-y-3.5 sm:space-y-4 pt-1.5 pb-2 min-w-0">
      {/* 1. Centered Profile Hero */}
      <ProfileHero
        profile={profile}
        email={session.user.email}
        activeAvatar={activeAvatar}
        isEditingProfile={isEditingProfile}
        onStartEdit={() => setIsEditingProfile(true)}
        isDark={isDark}
        isPaper={isPaper}
        mutedText={mutedText}
      />

      {/* 2. Edit Profile Form (Expanded When Editing) */}
      {isEditingProfile && (
        <ProfileEditCard
          profile={profile}
          tempName={tempName}
          setTempName={setTempName}
          tempRegNo={tempRegNo}
          setTempRegNo={setTempRegNo}
          tempPhone={tempPhone}
          setTempPhone={setTempPhone}
          tempBio={tempBio}
          setTempBio={setTempBio}
          onCancel={() => setIsEditingProfile(false)}
          onSave={handleSaveProfile}
          onAvatarUpload={handleAvatarUpload}
          isUploading={isUploading}
          activeAvatar={activeAvatar}
          email={session.user.email}
          cardBg={cardBg}
          border={border}
          mutedText={mutedText}
          isDark={isDark}
          isPaper={isPaper}
        />
      )}

      {/* 3. Details Card (Phone, Bio, Gender) — hidden while editing so
          the same fields are not shown read-only under the edit form. */}
      {!isEditingProfile && (
      <ProfileDetailsCard
        profile={profile}
        genderLocked={genderLocked}
        onAddPhone={() => setIsEditingProfile(true)}
        onRemovePhone={() => updateProfile({ phone_number: null })}
        onSelectGender={(gender) => {
          if (genderLocked && gender !== profile.gender) {
            toast.error(
              "Gender is locked while you're in an active female-only ride."
            );
            return;
          }
          updateProfile({ gender });
        }}
        cardBg={cardBg}
        border={border}
        mutedText={mutedText}
        isDark={isDark}
        isPaper={isPaper}
      />
      )}

      <TrustBanner />

      {(emergencyContacts?.length ?? 0) === 0 && (
        <button
          type="button"
          onClick={() => setShowEmergencyContactModal(true)}
          className={`w-full min-h-[52px] px-4 py-3 rounded-[24px] text-left flex items-center justify-between gap-3 active:scale-[0.99] transition-transform cursor-pointer ${
            isDark
              ? "bg-red-500/10 border border-red-500/30 text-red-100"
              : "bg-red-50 border border-red-700/30 text-red-950"
          }`}
        >
          <span>
            <span className="block text-xs font-black uppercase tracking-wide">
              Add an emergency contact
            </span>
            <span className="block text-[11px] font-medium mt-0.5">
              SOS can only message someone you&apos;ve saved. Contacts are
              saved to your Loop account (only you can see them) and cached
              on this device.
            </span>
          </span>
          <span className="text-[11px] font-black uppercase tracking-wider shrink-0">Add</span>
        </button>
      )}

      {/* Blocked people: names via get_my_blocked_people (display RPC
          hides block pairs by design). Blocking is secret — the other
          person is not notified and cannot confirm it. */}
      <div className={`${cardBg} border ${border} rounded-[24px] px-4 py-3.5 space-y-2.5`}>
        <p className={`text-[10px] font-black uppercase tracking-wider ${mutedText}`}>
          Blocked people
        </p>
        {blockedPeople.length === 0 ? (
          <p className={`text-xs font-medium ${mutedText}`}>
            You haven&apos;t blocked anyone. Blocking is secret: they
            aren&apos;t notified and Loop gives them no way to confirm it.
          </p>
        ) : (
          blockedPeople.map((person) => (
            <div key={person.user_id} className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2.5 min-w-0">
                <FastAvatar
                  src={person.avatar_url || undefined}
                  name={person.display_name || "Member"}
                  sizeClassName="w-9 h-9"
                  initialsClassName="text-xs font-black"
                />
                <span className="text-sm font-bold truncate">
                  {person.display_name || "Member"}
                </span>
              </span>
              <button
                type="button"
                disabled={unblockBusyId === person.user_id}
                onClick={() => handleUnblock(person)}
                aria-label={`Unblock ${person.display_name || "member"}`}
                className={`min-h-[44px] px-4 rounded-full border ${border} text-[11px] font-black uppercase tracking-wider active:scale-95 transition-transform cursor-pointer disabled:opacity-50 shrink-0`}
              >
                {unblockBusyId === person.user_id ? "Unblocking…" : "Unblock"}
              </button>
            </div>
          ))
        )}
      </div>

      {/* 4. Quick Actions & Preferences Card */}
      <ProfileQuickActionsCard
        onNavigate={(targetView) => setView(targetView)}
        notifEnabled={notifEnabled}
        notifBusy={notifBusy}
        onToggleNotifications={handleToggleNotifications}
        onTestAlert={handleTestAlert}
        onExportData={handleExportData}
        exportBusy={exportBusy}
        cardBg={cardBg}
        border={border}
        isDark={isDark}
        isPaper={isPaper}
      />

      {/* 5. Account Actions (Anchored at the Bottom) */}
      <div className="flex items-center gap-2.5 pt-1 shrink-0">
        <button
          onClick={handleSignOut}
          className={`flex-1 h-12 ${cardBg} border border-red-500/25 rounded-[20px] ${isDark ? "text-red-500" : "text-red-700"} font-black text-xs uppercase tracking-wider active:scale-[0.98] shadow-sm flex items-center justify-center hover:bg-red-500/10 transition-colors cursor-pointer`}
        >
          Sign Out
        </button>
        <button
          onClick={() => setShowDeleteConfirm(true)}
          className={`flex-1 h-12 ${cardBg} border ${border} rounded-[20px] ${isDark ? "text-zinc-400 hover:text-red-400" : "text-zinc-600 hover:text-red-700"} font-bold text-xs uppercase tracking-wider active:scale-[0.98] shadow-sm flex items-center justify-center hover:bg-white/5 transition-colors cursor-pointer`}
        >
          Delete Account
        </button>
      </div>

      {/* Delete Account Confirmation Modal */}
      <DeleteAccountModal
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        cardBg={cardBg}
        border={border}
        mutedText={mutedText}
        isDark={isDark}
        isPaper={isPaper}
      />
    </div>
  );
}
