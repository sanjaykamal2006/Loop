"use client";

import React, { useState, useEffect, useCallback } from "react";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import { toast } from "@/components/ui/NativeToast";
import { Plus, X, Phone, User, Info, ArrowLeft, ShieldCheck, IndianRupee, Trash2 } from "lucide-react";
import type { TrustedVehicle } from "@/lib/types";
import { sanitizeIndianPhoneNumber } from "@/lib/utils";
import ExpectedFaresModal from "./ExpectedFaresModal";
import SharedDriverDirectory from "./SharedDriverDirectory";
import FastAvatar from "@/components/ui/FastAvatar";
import { VehicleTypeIcon, AutoIcon, BikeIcon, ShareAutoIcon, CarIcon } from "@/components/ui/VehicleIcons";
import { triggerHaptic } from "@/lib/haptics";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";

export default function TrustedVehiclesView() {
  const { session, theme, setView } = useLoop();
  const { isDark, cardBg, border, mutedText, modalBackdrop } = theme;

  // "mine" = private trusted-driver list (with phone numbers, owner-only);
  // "shared" = student-reported directory (name + vehicle + phone, visible to signed-in students).
  const [tab, setTab] = useState<"mine" | "shared">("mine");
  const [vehicles, setVehicles] = useState<TrustedVehicle[]>([]);
  const [filterType, setFilterType] = useState<"all" | "auto" | "bike" | "share_auto" | "cab">("all");
  // Driver awaiting delete confirmation (labelled Delete -> confirm modal,
  // never an unlabelled one-tap X).
  const [deleting, setDeleting] = useState<TrustedVehicle | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deleteModalRef = useModalA11y(Boolean(deleting), () => setDeleting(null));
  const [isAdding, setIsAdding] = useState(false);
  const addDriverModalRef = useModalA11y(isAdding, () => setIsAdding(false));
  const [showFaresModal, setShowFaresModal] = useState(false);
  const [loading, setLoading] = useState(true);


  // Form State
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [type, setType] = useState<"bike" | "auto" | "share_auto" | "cab" | "">("");

  const userId = session.user.id;
  const myVehiclesCount = vehicles.filter(v => v.user_id === userId).length;
  const canAdd = myVehiclesCount < 5;

  const fetchVehicles = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("trusted_vehicles")
      .select("id, user_id, driver_name, phone_number, vehicle_type, created_at, profiles:user_id(display_name, avatar_url)")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (error) toast.error("Failed to fetch drivers");
    else setVehicles((data || []) as unknown as TrustedVehicle[]);
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    fetchVehicles();
  }, [fetchVehicles]);

  const handleAdd = async () => {
    if (!canAdd) {
      toast.error("You can only add up to 5 trusted drivers.");
      return;
    }
    const cleanPhone = sanitizeIndianPhoneNumber(phone);
    if (!name.trim() || !cleanPhone || cleanPhone.length !== 10 || !type) {
      toast.error("Please enter driver name, vehicle type, and a valid 10-digit phone number.");
      return;
    }

    const { data, error } = await supabase
      .from("trusted_vehicles")
      .insert({
        user_id: session.user.id,
        driver_name: name.trim(),
        phone_number: cleanPhone,
        vehicle_type: type
      })
      .select("id, user_id, driver_name, phone_number, vehicle_type, created_at, profiles:user_id(display_name, avatar_url)")
      .single();

    if (error) {
      toast.error("Failed to add driver. Please try again.");
    } else {
      toast.success("Driver added!");
      setVehicles([data as unknown as TrustedVehicle, ...vehicles]);
      setIsAdding(false);
      setName("");
      setPhone("");
      setType("");
    }
  };

  const handleDelete = async () => {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    const { error } = await supabase.from("trusted_vehicles").delete().eq("id", deleting.id);
    setDeleteBusy(false);
    if (error) toast.error("Failed to delete. Please try again.");
    else {
      toast.success("Driver removed from your list");
      setVehicles(vehicles.filter(v => v.id !== deleting.id));
      setDeleting(null);
    }
  };

  const renderIcon = (vType: string, className: string) => {
    return <VehicleTypeIcon vehicleType={vType} size={22} className={className} strokeWidth={2} />;
  };

  const filteredVehicles = vehicles.filter((v) => {
    if (filterType === "all") return true;
    if (filterType === "cab") return v.vehicle_type === "cab";
    return v.vehicle_type === filterType;
  });

  return (
    <div className="flex flex-col h-full pt-2">
      {/* Header */}
      <div className="flex items-center justify-between mb-4 px-1">
        <div className="flex items-center gap-3">
          <button 
            onClick={() => setView("profile")} 
            aria-label="Back to profile"
            className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${cardBg} border ${border} flex items-center justify-center active:scale-90 transition-transform`}
          >
            <ArrowLeft size={16} />
          </button>
          <div>
            <h1 className="text-xl font-black uppercase tracking-tight">Trusted Drivers</h1>
            <p className={`text-[10px] font-bold ${mutedText}`}>
              {tab === "mine"
                ? "Your private driver contacts — not verified by Loop"
                : "Shared by students — self-reported, not verified by Loop"}
            </p>
          </div>
        </div>

        {/* Action Buttons: Expected Fares Rupee Pill + Add Driver */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowFaresModal(true)}
            aria-label="Open expected campus fares"
            className="min-h-[44px] px-3 rounded-full bg-[#FFC554]/15 border border-[#FFC554]/30 text-[#FFC554] font-black text-[10px] uppercase tracking-wider flex items-center gap-1.5 active:scale-95 shadow-sm hover:bg-[#FFC554]/25 transition-all shrink-0"
          >
            <IndianRupee size={12} strokeWidth={2.5} />
            <span>Fares</span>
          </button>

          {tab === "mine" && (
            <button
              onClick={() => setIsAdding(true)}
              aria-label="Add trusted driver"
              className="bg-[#FFC554] text-black w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center shadow-lg active:scale-90 transition-transform shrink-0"
            >
              <Plus strokeWidth={3} size={20} />
            </button>
          )}
        </div>
      </div>

      {/* Private list vs shared directory */}
      <div className="flex items-center gap-1.5 mb-3 px-1 shrink-0" role="tablist" aria-label="Driver lists">
        {(
          [
            { id: "mine", label: "My Drivers (Private)" },
            { id: "shared", label: "Shared Directory" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => {
              triggerHaptic(8);
              setTab(t.id);
            }}
            className={`flex-1 px-3 py-2 rounded-full text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-all active:scale-95 border cursor-pointer ${
              tab === t.id
                ? "bg-[#FFC554] text-black border-[#FFC554] shadow-sm"
                : isDark
                ? "bg-white/[0.04] text-zinc-400 border-white/10 hover:text-white"
                : "bg-black/[0.04] text-zinc-600 border-black/10 hover:text-black"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "shared" ? (
        <SharedDriverDirectory />
      ) : (
        <>
      {/* Vehicle filter chips: wrap onto a second line on narrow screens
          instead of clipping off-edge with no scroll affordance. */}
      <div className="flex flex-wrap items-center gap-1.5 mb-3 px-1 py-0.5 shrink-0" role="group" aria-label="Filter drivers by vehicle type">
        {[
          { id: "all", label: "All Drivers", icon: null },
          { id: "auto", label: "Auto", icon: AutoIcon },
          { id: "bike", label: "Bike", icon: BikeIcon },
          { id: "share_auto", label: "Share Auto", icon: ShareAutoIcon },
          { id: "cab", label: "Cab", icon: CarIcon },
        ].map((tab) => {
          const isSelected = filterType === tab.id;
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => {
                triggerHaptic(8);
                setFilterType(tab.id as "all" | "auto" | "bike" | "share_auto" | "cab");
              }}
              className={`px-3 py-1.5 rounded-full text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-all active:scale-95 border cursor-pointer flex items-center gap-1.5 ${
                isSelected
                  ? "bg-[#FFC554] text-black border-[#FFC554] shadow-sm"
                  : isDark
                  ? "bg-white/[0.04] text-zinc-400 border-white/10 hover:text-white"
                  : "bg-black/[0.04] text-zinc-600 border-black/10 hover:text-black"
              }`}
            >
              {Icon && <Icon size={14} className="shrink-0" />}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Driver List */}
      <div className="flex-1 overflow-y-auto space-y-3 pb-8 scrollbar-hide px-1">
        {loading ? (
          <p className={`text-center text-sm font-bold ${mutedText} mt-10`}>Loading drivers...</p>
        ) : vehicles.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 text-center space-y-3 px-4">
            <div className="w-16 h-16 rounded-[24px] bg-[#FFC554]/10 border border-[#FFC554]/20 flex items-center justify-center text-[#FFC554]">
              <ShieldCheck size={32} strokeWidth={1.8} />
            </div>
            <div>
              <p className="text-xs font-black uppercase tracking-[0.2em]">No Trusted Drivers Yet</p>
              <p className={`text-xs font-medium ${mutedText} mt-1 max-w-[240px]`}>
                Save auto, bike, or cab drivers you personally trust. This list is private — only you can see it, and Loop does not verify these drivers.
              </p>
            </div>
            <button
              onClick={() => setIsAdding(true)}
              className="mt-2 px-5 py-2.5 rounded-full bg-[#FFC554] text-black font-black text-xs uppercase tracking-wider active:scale-95 shadow-md"
            >
              + Add Driver
            </button>
          </div>
        ) : filteredVehicles.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-44 text-center space-y-2.5 px-4">
            <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center text-zinc-400">
              <ShieldCheck size={24} strokeWidth={1.8} />
            </div>
            <p className="text-xs font-black uppercase tracking-wider">
              No {filterType === "share_auto" ? "Share Auto" : filterType === "cab" ? "Cab" : filterType} drivers found
            </p>
            <button
              type="button"
              onClick={() => {
                triggerHaptic(8);
                setFilterType("all");
              }}
              className="text-xs font-bold text-[#FFC554] underline hover:opacity-80 cursor-pointer"
            >
              Show all drivers
            </button>
          </div>
        ) : (
          filteredVehicles.map(v => {
            const phoneDigits = sanitizeIndianPhoneNumber(v.phone_number || "");
            const displayPhone = phoneDigits.length === 10
              ? `+91 ${phoneDigits.slice(0, 5)} ${phoneDigits.slice(5)}`
              : v.phone_number;
            const isOwner = v.user_id === session.user.id;

            return (
              <div key={v.id} className={`p-4 ${cardBg} border ${border} rounded-[24px] flex items-center gap-3.5 shadow-sm hover:border-[#FFC554]/30 transition-colors`}>
                {/* Vehicle Icon */}
                <div className="w-12 h-12 shrink-0 bg-[#FFC554]/10 rounded-2xl flex items-center justify-center text-[#FFC554]">
                  {renderIcon(v.vehicle_type, "w-7 h-7")}
                </div>

                {/* Driver Info (Zero truncation, full name visible on dedicated row) */}
                <div className="flex-1 min-w-0 flex flex-col justify-center">
                  <h3 className="font-black text-sm uppercase tracking-tight break-words leading-snug">
                    {v.driver_name}
                  </h3>

                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    <span className="text-[8px] font-black uppercase tracking-wider bg-[#FFC554]/15 text-[#FFC554] border border-[#FFC554]/25 px-1.5 py-0.5 rounded-md shrink-0">
                      {v.vehicle_type === "share_auto" ? "Share Auto" : v.vehicle_type === "cab" ? "Cab" : v.vehicle_type || "Auto"}
                    </span>
                    <p className={`text-xs font-bold ${mutedText} flex items-center gap-1.5`}>
                      <Phone size={11} className="text-[#FFC554] shrink-0" />
                      <span>{displayPhone}</span>
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 mt-2">
                    <FastAvatar
                      src={v.profiles?.avatar_url}
                      name={v.profiles?.display_name || "Student"}
                      sizeClassName="w-3.5 h-3.5"
                      roundedClassName="rounded-full"
                      initialsClassName="text-[7px] font-bold"
                      fallbackBgClassName="bg-white/10"
                    />
                    <p className="text-[9px] uppercase tracking-wider font-bold opacity-60 truncate">
                      Added by {isOwner ? "You" : v.profiles?.display_name || "Student"}
                    </p>
                  </div>
                </div>

                {/* Direct Dialer Call Action Button + Delete (if added by user) */}
                <div className="flex items-center gap-2 shrink-0">
                  <a
                    href={`tel:+91${phoneDigits}`}
                    aria-label={`Call ${v.driver_name}`}
                    className="min-h-[44px] px-3.5 rounded-full bg-[#FFC554] text-black font-black text-xs uppercase tracking-wider flex items-center gap-1.5 active:scale-95 shadow-md hover:brightness-105 transition-all"
                  >
                    <Phone size={13} strokeWidth={2.5} />
                    <span>Call</span>
                  </a>

                  {isOwner && (
                    <button
                      onClick={() => setDeleting(v)}
                      aria-label={`Delete ${v.driver_name} from your drivers`}
                      className={`min-h-[44px] px-3 rounded-full border ${isDark ? "bg-red-500/10 border-red-500/30 text-red-400 hover:bg-red-500/20" : "bg-red-50 border-red-200 text-red-700 hover:bg-red-100"} font-black text-[11px] uppercase tracking-wider flex items-center gap-1.5 active:scale-95 transition-colors`}
                    >
                      <Trash2 size={13} strokeWidth={2.5} />
                      <span>Delete</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

        </>
      )}

      {/* Add Driver Modal (private list) */}
      {isAdding && (
        <ModalPortal><div className={`fixed inset-0 z-[100] flex items-center justify-center ${modalBackdrop} p-4 animate-fade-in`}>
          <div ref={addDriverModalRef} role="dialog" aria-modal="true" aria-label="Add trusted driver" className={`w-full max-w-md max-h-[85vh] flex flex-col overflow-y-auto scrollbar-hide ${isDark ? "bg-[#121214]" : "bg-[#FFFFFF]"} border ${border} rounded-[32px] p-6 space-y-4 shadow-2xl`}>
            <div className="flex items-center justify-between shrink-0 pb-1 border-b border-white/10">
              <h2 className="text-lg font-black uppercase tracking-tight">Add Driver</h2>
              <button 
                onClick={() => setIsAdding(false)} 
                aria-label="Close"
                className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isDark ? "bg-white/10" : "bg-black/5"} flex items-center justify-center active:scale-90 transition-transform`}
              >
                <X size={16} strokeWidth={2.5} />
              </button>
            </div>

            {!canAdd && (
              <div className="p-3.5 bg-[#FFC554]/10 border border-[#FFC554]/25 rounded-2xl flex items-center gap-2.5 text-[#FFC554]">
                <Info size={16} className="shrink-0" />
                <p className="text-xs font-bold">You have reached the limit of 5 trusted drivers.</p>
              </div>
            )}

            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>Vehicle Type</label>
                <div className="grid grid-cols-4 gap-2">
                  {(
                    [
                      { id: "bike", label: "Bike", icon: BikeIcon },
                      { id: "auto", label: "Auto", icon: AutoIcon },
                      { id: "share_auto", label: "Share Auto", icon: ShareAutoIcon },
                      { id: "cab", label: "Cab", icon: CarIcon }
                    ] as const
                  ).map(t => (
                    <button
                      key={t.id}
                      onClick={() => setType(t.id)}
                      className={`flex flex-col items-center justify-center py-2.5 gap-1 rounded-2xl border ${type === t.id ? 'bg-[#FFC554] border-[#FFC554] text-black shadow-md' : `${isDark ? "bg-white/5" : "bg-black/5"} border-transparent ${mutedText}`}`}
                    >
                      <t.icon className="w-5 h-5" />
                      <span className="text-[10px] font-black uppercase tracking-tight text-center leading-tight mt-0.5">{t.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>Driver Name</label>
                <div className={`flex items-center gap-3 px-4 py-2.5 ${isDark ? "bg-white/5" : "bg-black/5"} border ${border} rounded-2xl`}>
                  <User size={16} className={mutedText} />
                  <input 
                    value={name} 
                    onChange={e => setName(e.target.value)} 
                    placeholder="Driver's Name" 
                    className="flex-1 bg-transparent text-sm font-bold outline-none placeholder:opacity-70"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>Phone Number</label>
                <div className={`flex items-center gap-3 px-4 py-2.5 ${isDark ? "bg-white/5" : "bg-black/5"} border ${border} rounded-2xl`}>
                  <Phone size={16} className={mutedText} />
                  <input 
                    type="tel"
                    value={phone} 
                    onChange={e => setPhone(sanitizeIndianPhoneNumber(e.target.value))} 
                    onPaste={e => {
                      const pasted = e.clipboardData.getData("text");
                      const cleaned = sanitizeIndianPhoneNumber(pasted);
                      if (cleaned.length === 10) {
                        e.preventDefault();
                        setPhone(cleaned);
                      }
                    }}
                    placeholder="9876543210" 
                    className="flex-1 bg-transparent text-sm font-bold outline-none placeholder:opacity-70"
                  />
                </div>
              </div>
            </div>

            <button
              onClick={handleAdd}
              disabled={!canAdd}
              className={`w-full py-3.5 bg-[#FFC554] text-black rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100 transition-transform`}
            >
              Add Trusted Driver
            </button>
          </div>
        </div></ModalPortal>
      )}

      {/* Delete confirmation (private list) */}
      {deleting && (
        <ModalPortal><div className={`fixed inset-0 z-[100] flex items-center justify-center ${modalBackdrop} p-4 animate-fade-in`}>
          <div ref={deleteModalRef} role="dialog" aria-modal="true" aria-label={`Delete ${deleting.driver_name}`} className={`w-full max-w-md ${isDark ? "bg-[#121214]" : "bg-[#FFFFFF]"} border ${border} rounded-[32px] p-6 space-y-4 shadow-2xl`}>
            <h2 className="text-lg font-black uppercase tracking-tight">Delete Driver?</h2>
            <p className={`text-xs font-bold leading-snug ${mutedText}`}>
              Remove {deleting.driver_name} from your private driver list?
              Only you can see this list, so nobody else is affected. You can
              add the driver again later.
            </p>
            <div className="space-y-2">
              <button
                onClick={handleDelete}
                disabled={deleteBusy}
                className="w-full py-3.5 bg-red-500 text-white rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg active:scale-[0.98] disabled:opacity-50 transition-transform"
              >
                {deleteBusy ? "Deleting..." : `Yes, Delete ${deleting.driver_name}`}
              </button>
              <button
                onClick={() => setDeleting(null)}
                disabled={deleteBusy}
                className={`w-full py-3 ${cardBg} border ${border} rounded-2xl font-black text-xs uppercase tracking-wider active:scale-[0.98] disabled:opacity-50 transition-transform`}
              >
                Keep Driver
              </button>
            </div>
          </div>
        </div></ModalPortal>
      )}

      {/* Expected Fares Modal Triggered via Rupee Pill */}
      <ExpectedFaresModal isOpen={showFaresModal} onClose={() => setShowFaresModal(false)} />
    </div>
  );
}
