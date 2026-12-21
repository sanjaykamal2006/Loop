"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import { triggerHaptic } from "@/lib/haptics";
import { toast } from "@/components/ui/NativeToast";
import type { Session } from "@supabase/supabase-js";
import type { Loop, EmergencyContact } from "@/lib/types";
import { fetchLoopRoster } from "@/lib/loopDisplay";

/**
 * Legacy local→cloud migration runs exactly once per account on a device.
 * Once this flag is set, an empty cloud list is authoritative (the user
 * deleted their contacts) and a stale local cache must never be re-uploaded
 * — that resurrected deleted emergency contacts.
 */
export function emergencyMigrationDoneKey(userId: string): string {
  return `loop_emergency_migration_done_${userId}`;
}

function markEmergencyMigrationDone(userId: string): void {
  try {
    localStorage.setItem(emergencyMigrationDoneKey(userId), "1");
  } catch (err) {
    logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err);
  }
}

function isEmergencyMigrationDone(userId: string): boolean {
  try {
    return localStorage.getItem(emergencyMigrationDoneKey(userId)) === "1";
  } catch {
    return false;
  }
}

interface UseEmergencySosOptions {
  session: Session;
  activeLoops: Loop[];
  userJoinedLoops: string[];
  userLoops: string[];
  selectedLoop: Loop | null;
}

export function useEmergencySos({
  session,
  activeLoops,
  userJoinedLoops,
  userLoops,
  selectedLoop,
}: UseEmergencySosOptions) {
  // Emergency SOS & Safety (Up to 3 Contacts)
  const [emergencyContacts, setEmergencyContacts] = useState<EmergencyContact[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const cachedList = localStorage.getItem(`loop_emergency_contacts_${session.user.id}`);
        if (cachedList) {
          const parsed = JSON.parse(cachedList);
          if (Array.isArray(parsed)) return parsed.slice(0, 3);
        }
        // Backward compatibility migration from single contact
        const singleCached = localStorage.getItem(`loop_emergency_contact_${session.user.id}`);
        if (singleCached) {
          const parsedSingle = JSON.parse(singleCached);
          if (parsedSingle && parsedSingle.phone) {
            return [{ ...parsedSingle, id: parsedSingle.id || "c-1" }];
          }
        }
      } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
    }
    return [];
  });
  const [showSosModal, setShowSosModal] = useState(false);
  // Loop ids whose host reg-no lease enrichment was already attempted.
  const leaseRegFetchAttempted = useRef<Set<string>>(new Set());
  const [showEmergencyContactModal, setShowEmergencyContactModal] = useState(false);

  const fetchEmergencyContacts = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from("emergency_contacts")
        .select("id, name, phone, relation")
        .order("created_at", { ascending: true })
        .limit(3);

      if (!error) {
        if (data && data.length > 0) {
          // Cloud is authoritative from now on; no legacy migration later.
          if (typeof window !== "undefined") markEmergencyMigrationDone(session.user.id);
          setEmergencyContacts(data);
          if (typeof window !== "undefined") {
            try {
              localStorage.setItem(`loop_emergency_contacts_${session.user.id}`, JSON.stringify(data));
            } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
          }
        } else if (typeof window !== "undefined") {
          if (isEmergencyMigrationDone(session.user.id)) {
            // Migration already ran (or contacts were explicitly saved /
            // deleted): empty cloud means deleted. Clear any stale cache
            // instead of re-uploading it.
            setEmergencyContacts([]);
            try {
              localStorage.setItem(`loop_emergency_contacts_${session.user.id}`, JSON.stringify([]));
              localStorage.removeItem(`loop_emergency_contact_${session.user.id}`);
            } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
          } else {
            // One-time legacy migration: sync local-only contacts (list
            // cache, or the older single-contact cache) up to the cloud.
            try {
              let localList: EmergencyContact[] = [];
              const cached = localStorage.getItem(`loop_emergency_contacts_${session.user.id}`);
              if (cached) {
                const parsed = JSON.parse(cached);
                if (Array.isArray(parsed)) localList = parsed;
              }
              if (localList.length === 0) {
                const singleCached = localStorage.getItem(`loop_emergency_contact_${session.user.id}`);
                if (singleCached) {
                  const parsedSingle = JSON.parse(singleCached);
                  if (parsedSingle && parsedSingle.phone) localList = [parsedSingle];
                }
              }
              const validLocal = localList.filter(
                (c) => c && typeof c.name === "string" && typeof c.phone === "string" && c.phone.trim()
              );
              if (validLocal.length > 0) {
                const payload = validLocal.slice(0, 3).map((c) => ({
                  user_id: session.user.id,
                  name: c.name.trim(),
                  phone: c.phone.trim(),
                  relation: c.relation || "Parent",
                }));
                const { data: inserted, error: insertError } = await supabase
                  .from("emergency_contacts")
                  .insert(payload)
                  .select("id, name, phone, relation");

                if (!insertError && inserted && inserted.length > 0) {
                  markEmergencyMigrationDone(session.user.id);
                  setEmergencyContacts(inserted);
                  localStorage.setItem(`loop_emergency_contacts_${session.user.id}`, JSON.stringify(inserted));
                }
                // Insert failed: flag stays unset so migration retries on
                // next load; local contacts remain usable meanwhile.
              } else {
                // Nothing local to migrate and cloud is empty: record that
                // migration is done so a future stale cache cannot upload.
                markEmergencyMigrationDone(session.user.id);
                setEmergencyContacts([]);
              }
            } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
          }
        }
      }
    } catch {
      // Offline fallback: continue with localStorage
    }
  }, [session.user.id]);

  useEffect(() => {
    fetchEmergencyContacts();
  }, [fetchEmergencyContacts]);

  const saveEmergencyContacts = useCallback(
    async (contacts: EmergencyContact[]) => {
      const trimmed = contacts.slice(0, 3);
      // Any explicit save — including deleting all contacts — ends the
      // legacy-migration era: an empty cloud afterwards must never be
      // "repaired" by re-uploading a stale cache.
      if (typeof window !== "undefined") markEmergencyMigrationDone(session.user.id);
      setEmergencyContacts(trimmed);
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(`loop_emergency_contacts_${session.user.id}`, JSON.stringify(trimmed));
          if (trimmed.length > 0) {
            localStorage.setItem(`loop_emergency_contact_${session.user.id}`, JSON.stringify(trimmed[0]));
          } else {
            localStorage.removeItem(`loop_emergency_contact_${session.user.id}`);
          }
        } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
      }

      // Safe Cloud Synchronization (Atomic RPC with safe non-destructive fallback)
      try {
        const payload = trimmed.map((c) => ({
          name: c.name.trim(),
          phone: c.phone.trim(),
          relation: c.relation || "Parent",
        }));

        // 1. Attempt atomic stored procedure (executes within single DB transaction)
        const { data: rpcData, error: rpcError } = await supabase.rpc("sync_emergency_contacts", {
          contacts_payload: payload,
        });

        if (!rpcError && rpcData) {
          setEmergencyContacts(rpcData as unknown as EmergencyContact[]);
          if (typeof window !== "undefined") {
            try {
              localStorage.setItem(`loop_emergency_contacts_${session.user.id}`, JSON.stringify(rpcData));
            } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
          }
          return;
        }
        if (rpcError) {
          // Warn, then fall through to the differential fallback — but never
          // claim success if the fallback also fails (evaluated below).
          logger.warn("sync_emergency_contacts RPC unavailable, using differential fallback:", rpcError);
        }

        // 2. Fallback: Safe differential sync (inserts before deleting old IDs).
        //    Every failure path is surfaced to the user: SOS contacts must never
        //    silently exist only on one device.
        let cloudSyncOk = false;
        try {
          const { data: existing, error: readError } = await supabase
            .from("emergency_contacts")
            .select("id")
            .eq("user_id", session.user.id);
          if (readError) throw readError;

          const existingIds = (existing || []).map((e: { id: string }) => e.id);

          if (trimmed.length > 0) {
            const insertPayload = trimmed.map((c) => ({
              user_id: session.user.id,
              name: c.name.trim(),
              phone: c.phone.trim(),
              relation: c.relation || "Parent",
            }));
            const { data: inserted, error: insertError } = await supabase
              .from("emergency_contacts")
              .insert(insertPayload)
              .select("id, name, phone, relation");

            if (insertError) throw insertError;
            if (!inserted || inserted.length === 0) throw new Error("insert returned no rows");

            if (existingIds.length > 0) {
              const { error: delError } = await supabase
                .from("emergency_contacts")
                .delete()
                .in("id", existingIds);
              if (delError) throw delError;
            }
            setEmergencyContacts(inserted as EmergencyContact[]);
            if (typeof window !== "undefined") {
              try {
                localStorage.setItem(`loop_emergency_contacts_${session.user.id}`, JSON.stringify(inserted));
              } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
            }
            cloudSyncOk = true;
          } else if (existingIds.length > 0) {
            const { error: delError } = await supabase.from("emergency_contacts").delete().in("id", existingIds);
            if (delError) throw delError;
            cloudSyncOk = true;
          } else {
            // Nothing to insert, nothing to remove: cloud already matches.
            cloudSyncOk = true;
          }
        } catch (fbErr) {
          logger.warn("Emergency contacts cloud sync fallback failed; contacts stay on this device:", fbErr);
        }

        if (!cloudSyncOk) {
          toast.error("Contacts saved on this device, but syncing to the cloud failed. They may not appear on other devices.");
        }
      } catch (dbErr) {
        logger.warn("Emergency contacts database sync notice:", dbErr);
        toast.error("Contacts saved on this device, but syncing to the cloud failed. They may not appear on other devices.");
      }
    },
    [session.user.id]
  );

  const saveEmergencyContact = useCallback(
    (contact: EmergencyContact | null) => {
      if (contact) {
        saveEmergencyContacts([contact]);
      } else {
        saveEmergencyContacts([]);
      }
    },
    [saveEmergencyContacts]
  );

  const emergencyContact = emergencyContacts[0] || null;

  const triggerSos = useCallback(() => {
    triggerHaptic(20);
    setShowSosModal(true);
  }, []);

  // State-Leased Client Emergency Buffer: automatically provision local manifest lease
  // when user has an active joined/created loop, and purge when ride ends or user leaves
  useEffect(() => {
    if (typeof window === "undefined" || !session?.user?.id) return;
    const leaseKey = `loop_manifest_lease_${session.user.id}`;
    try {
      // Lease only a ride the user is a member of (joined/hosted), never a
      // merely-viewed selectedLoop; among member rides pick the nearest
      // departure so the offline SOS manifest matches the ride the SOS
      // window logic will claim. Cancelled/ended rides are never leased.
      const memberIds = new Set<string>([...userJoinedLoops, ...userLoops]);
      const nowMs = Date.now();
      const activeUserLoop =
        [selectedLoop, ...activeLoops]
          .filter(
            (l): l is Loop =>
              Boolean(l) &&
              memberIds.has((l as Loop).id) &&
              (l as Loop).status !== "cancelled" &&
              (l as Loop).status !== "ended"
          )
          .sort(
            (a, b) =>
              Math.abs(new Date(a.departure_time).getTime() - nowMs) -
              Math.abs(new Date(b.departure_time).getTime() - nowMs)
          )[0] || null;

      if (activeUserLoop) {
        const depTimeMs = new Date(activeUserLoop.departure_time).getTime();
        const leaseTtlMs = Number.isFinite(depTimeMs) ? depTimeMs + 5 * 60 * 60 * 1000 : Date.now() + 5 * 60 * 60 * 1000;
        if (Date.now() < leaseTtlMs) {
          // Preserve a host reg-no enriched into an earlier lease for
          // this ride (feed objects carry display fields only), and
          // fetch it once from the member roster when missing so an
          // offline SOS still names the host's registration number.
          let inheritedReg: string | null | undefined;
          try {
            const raw = localStorage.getItem(leaseKey);
            if (raw) {
              const parsed = JSON.parse(raw) as Loop & { creator?: { reg_no?: string | null } | null };
              if (parsed.id === activeUserLoop.id) {
                inheritedReg = parsed.creator?.reg_no;
              }
            }
          } catch { /* lease rewrite below replaces it */ }
          const hostReg = inheritedReg;
          // Offline SOS lease only: host reg-no (from the roster) rides
          // along in localStorage, never in the feed payload.
          const leasedLoop = {
            ...activeUserLoop,
            creator: {
              display_name: activeUserLoop.creator?.display_name,
              avatar_url: activeUserLoop.creator?.avatar_url,
              reg_no: hostReg ?? null,
            },
          };
          localStorage.setItem(
            leaseKey,
            JSON.stringify({ ...leasedLoop, lease_ttl: leaseTtlMs })
          );
          if (!hostReg && !leaseRegFetchAttempted.current.has(activeUserLoop.id)) {
            leaseRegFetchAttempted.current.add(activeUserLoop.id);
            const loopId = activeUserLoop.id;
            const creatorId = activeUserLoop.creator_id;
            fetchLoopRoster(loopId)
              .then((roster) => {
                const reg = roster?.find((m) => m.user_id === creatorId)
                  ?.profiles?.reg_no;
                if (!reg) return;
                try {
                  const raw = localStorage.getItem(leaseKey);
                  if (!raw) return;
                  const parsed = JSON.parse(raw) as Loop & { lease_ttl?: number; creator?: { display_name?: string | null; avatar_url?: string | null; reg_no?: string | null } | null };
                  if (parsed.id !== loopId) return;
                  parsed.creator = { ...parsed.creator, reg_no: reg };
                  localStorage.setItem(leaseKey, JSON.stringify(parsed));
                } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
              })
              .catch((err) => logger.warn("SOS lease host reg-no fetch failed:", err));
          }
          return;
        }
      }
      localStorage.removeItem(leaseKey);
    } catch (err) { logger.error("src/lib/hooks/useEmergencySos.ts: swallowed non-fatal error", err); }
  }, [activeLoops, userJoinedLoops, userLoops, selectedLoop, session?.user?.id]);

  return {
    emergencyContact,
    emergencyContacts,
    saveEmergencyContact,
    saveEmergencyContacts,
    showSosModal,
    setShowSosModal,
    showEmergencyContactModal,
    setShowEmergencyContactModal,
    triggerSos,
  };
}
