"use client";

import React, { useState, useEffect, useRef } from "react";
import { avatarLoadedCache } from "@/lib/imageOptimization";
import { resolveAvatarUrl, invalidateAvatarUrl, isStoredAvatarValue, safeAvatarRenderUrl } from "@/lib/avatarUrl";
import { getNameInitials } from "@/lib/nameInitials";

interface FastAvatarProps {
  src?: string | null;
  name?: string;
  sizeClassName?: string;
  roundedClassName?: string;
  borderClassName?: string;
  className?: string;
  priority?: boolean;
  initialsText?: string;
  initialsClassName?: string;
  fallbackBgClassName?: string;
  title?: string;
}

export default function FastAvatar({
  src,
  name = "User",
  sizeClassName = "w-10 h-10",
  roundedClassName = "rounded-full",
  borderClassName = "",
  className = "",
  priority = false,
  initialsText,
  initialsClassName = "text-xs font-black text-inherit opacity-90",
  fallbackBgClassName = "bg-zinc-500/20",
  title,
}: FastAvatarProps) {
  const cleanSrc = src?.trim();
  // Stored avatar values (bare object path / legacy public URL) resolve to
  // a signed URL because the avatars bucket is private (20261119). Blob
  // previews and external URLs render as-is.
  const needsSigning = isStoredAvatarValue(cleanSrc);
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(
    needsSigning ? null : safeAvatarRenderUrl(cleanSrc)
  );
  const retriedRef = useRef(false);

  const alreadyCached = resolvedSrc ? avatarLoadedCache.has(resolvedSrc) : false;
  const [isLoaded, setIsLoaded] = useState(alreadyCached);
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    retriedRef.current = false;
    setHasError(false);
    if (!cleanSrc) {
      setResolvedSrc(null);
      setIsLoaded(false);
      return;
    }
    if (!isStoredAvatarValue(cleanSrc)) {
      const safe = safeAvatarRenderUrl(cleanSrc);
      setResolvedSrc(safe);
      setIsLoaded(safe ? avatarLoadedCache.has(safe) : false);
      if (!safe) setHasError(true);
      return;
    }
    let cancelled = false;
    resolveAvatarUrl(cleanSrc).then((url) => {
      if (cancelled) return;
      setResolvedSrc(url);
      setIsLoaded(url ? avatarLoadedCache.has(url) : false);
      if (!url) setHasError(true);
    });
    return () => {
      cancelled = true;
    };
  }, [cleanSrc]);

  const initials = initialsText || getNameInitials(name);
  // Final allowlist before the value reaches the DOM as an img src.
  const renderSrc = safeAvatarRenderUrl(resolvedSrc);

  return (
    <div
      className={`relative ${sizeClassName} ${roundedClassName} ${borderClassName} ${className} shrink-0 overflow-hidden select-none flex items-center justify-center`}
      title={title || name}
    >
      {/* 1. Instant Zero-Latency Placeholder (Monogram / Initials) */}
      <div
        className={`absolute inset-0 w-full h-full flex items-center justify-center ${fallbackBgClassName}`}
      >
        <span className={initialsClassName}>{initials}</span>
      </div>

      {/* 2. Optimized Image Layer with Progressive Smooth Fade */}
      {renderSrc && !hasError && (
        <img
          src={renderSrc}
          alt={name}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}

          onLoad={() => {
            avatarLoadedCache.add(renderSrc);
            setIsLoaded(true);
          }}
          onError={() => {
            setIsLoaded(false);
            // A cached signed/public URL can go stale (expiry, bucket
            // flipped private): re-resolve once before giving up to
            // initials.
            if (cleanSrc && isStoredAvatarValue(cleanSrc) && !retriedRef.current) {
              retriedRef.current = true;
              invalidateAvatarUrl(cleanSrc);
              resolveAvatarUrl(cleanSrc).then((url) => {
                if (url && url !== resolvedSrc) {
                  setResolvedSrc(url);
                } else {
                  setHasError(true);
                }
              });
              return;
            }
            setHasError(true);
          }}
          className={`absolute inset-0 w-full h-full object-cover ${roundedClassName} transition-opacity duration-150 ${
            isLoaded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
    </div>
  );
}
