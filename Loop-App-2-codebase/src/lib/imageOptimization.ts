// Client-side image optimization utility for zero-latency avatar loading

import { resolveAvatarUrl } from "@/lib/avatarUrl";

export interface CompressedImageResult {
  file: File;
  previewUrl: string;
  fileExt: string;
  contentType: string;
  originalSize: number;
  compressedSize: number;
}

// Global in-memory cache of avatar URLs that have already loaded in this session
export const avatarLoadedCache = new Set<string>();

/**
 * Compresses and resizes an avatar image client-side using HTML5 Canvas.
 * Drops typical 3MB-10MB mobile phone camera photos down to 20KB-40KB WebP/JPEG,
 * reducing network transfer time by >98% and rendering instantly on mobile screens.
 */
export async function compressAvatarImage(
  file: File,
  maxDimension = 256,
  quality = 0.70
): Promise<CompressedImageResult> {
  // If it's an animated GIF or SVG, do not compress via canvas to preserve animation/vector
  if (file.type === "image/gif" || file.type === "image/svg+xml") {
    const rawExt = file.name.split(".").pop()?.toLowerCase() || (file.type === "image/gif" ? "gif" : "svg");
    const previewUrl = URL.createObjectURL(file);
    return {
      file,
      previewUrl,
      fileExt: rawExt,
      contentType: file.type,
      originalSize: file.size,
      compressedSize: file.size,
    };
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read image file"));

    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unable to parse image data"));

      img.onload = () => {
        let width = img.width;
        let height = img.height;

        // Scale proportionally to fit within maxDimension x maxDimension
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(width, 1);
        canvas.height = Math.max(height, 1);

        const ctx = canvas.getContext("2d", { alpha: true });
        if (!ctx) {
          const fallbackUrl = URL.createObjectURL(file);
          const rawExt = file.name.split(".").pop()?.toLowerCase() || "jpg";
          const fileExt = ["jpg", "jpeg", "png", "webp", "gif"].includes(rawExt) ? rawExt : "jpg";
          const contentType = file.type && ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)
            ? file.type
            : "image/jpeg";
          return resolve({
            file,
            previewUrl: fallbackUrl,
            fileExt,
            contentType,
            originalSize: file.size,
            compressedSize: file.size,
          });
        }

        // High quality bicubic-like downsampling
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, width, height);

        // Check if WebP is supported in this browser
        const testData = canvas.toDataURL("image/webp");
        const supportsWebP = testData.startsWith("data:image/webp");
        const mimeType = supportsWebP ? "image/webp" : "image/jpeg";
        const fileExt = supportsWebP ? "webp" : "jpg";

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              const fallbackUrl = URL.createObjectURL(file);
              const rawExt = file.name.split(".").pop()?.toLowerCase() || "jpg";
              const fileExt = ["jpg", "jpeg", "png", "webp", "gif"].includes(rawExt) ? rawExt : "jpg";
              const contentType = file.type && ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)
                ? file.type
                : "image/jpeg";
              return resolve({
                file,
                previewUrl: fallbackUrl,
                fileExt,
                contentType,
                originalSize: file.size,
                compressedSize: file.size,
              });
            }

            const compressedFile = new File([blob], `avatar.${fileExt}`, {
              type: mimeType,
              lastModified: Date.now(),
            });

            const previewUrl = URL.createObjectURL(blob);
            // Pre-seed in-memory cache with the preview blob URL
            avatarLoadedCache.add(previewUrl);

            resolve({
              file: compressedFile,
              previewUrl,
              fileExt,
              contentType: mimeType,
              originalSize: file.size,
              compressedSize: blob.size,
            });
          },
          mimeType,
          quality
        );
      };

      img.src = e.target?.result as string;
    };

    reader.readAsDataURL(file);
  });
}

/**
 * How many avatars a preload call may fetch eagerly. A feed page holds
 * 30 creator avatars; preloading all of them downloaded 30 images (and,
 * before batched signing, fired 30 signing requests) for cards mostly
 * below the fold. Only the first screenful is worth warming — the rest
 * load lazily via FastAvatar's loading="lazy" as they scroll into view,
 * and their signed URLs come from the one batched signing request.
 */
export const PRELOAD_AVATAR_LIMIT = 6;

/**
 * Preloads the first few avatar images headlessly, on idle, into browser
 * memory. By the time the user navigates to a screen or modal, the image
 * is already decoded. Duplicates and already-loaded URLs are skipped,
 * and anything past `limit` is left to lazy loading.
 */
export function preloadAvatars(
  urls: (string | null | undefined)[],
  limit: number = PRELOAD_AVATAR_LIMIT
) {
  if (typeof window === "undefined") return;

  const validUrls = Array.from(
    new Set(
      urls.filter(
        (url): url is string =>
          Boolean(url && url.trim()) && !url!.startsWith("blob:") && !url!.startsWith("data:")
      )
    )
  ).slice(0, Math.max(0, limit));
  if (validUrls.length === 0) return;

  const run = () => {
    for (const value of validUrls) {
      // Stored avatar values are bare paths / legacy public URLs for a
      // private bucket: resolve to a signed URL first (cached, deduped,
      // and batched with any FastAvatar signing in the same tick).
      void resolveAvatarUrl(value).then((url) => {
        if (!url || avatarLoadedCache.has(url)) return;
        const img = new Image();
        img.decoding = "async";
        img.fetchPriority = "low";
        img.onload = () => avatarLoadedCache.add(url);
        img.onerror = () => {
          // Ignore preload errors silently
        };
        img.src = url;
      });
    }
  };

  // Warming must never compete with first paint / the cold-open queries.
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 2000 });
  } else {
    window.setTimeout(run, 0);
  }
}
