"use client";

import React, { useEffect } from "react";
import { createPortal } from "react-dom";

/**
 * Renders a modal at the top level of <body>, outside the app shell.
 *
 * Why this exists: the scrolling view container carries a retained
 * transform (`animate-ios-*` uses fill-mode `both` + `will-change:
 * transform`), which makes it the containing block for any `fixed`
 * descendant. A modal rendered inside a scrolled view was therefore
 * anchored to the top of the scroll content (often off-screen) instead
 * of the viewport, and its z-index was trapped in the view's stacking
 * context, so the bottom nav painted over modal footers. Portalling to
 * <body> makes `fixed inset-0` mean the viewport again, wherever the
 * page is scrolled, and puts the modal above the nav/header.
 *
 * Also owns the background scroll lock: body overflow is hidden while
 * any portalled modal is open (ref-counted, so stacked modals — e.g.
 * the emergency-contact test alert over its parent modal — restore the
 * original value only when the last one closes). The backdrop covering
 * the viewport stops wheel/touch scrolling from reaching the view
 * behind it, since the portalled backdrop is not a descendant of the
 * scroll container.
 */
let openModalCount = 0;
let previousBodyOverflow: string | null = null;

function lockBodyScroll() {
  if (openModalCount === 0) {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.classList.add("loop-modal-open");
  }
  openModalCount += 1;
}

function unlockBodyScroll() {
  openModalCount = Math.max(0, openModalCount - 1);
  if (openModalCount === 0) {
    document.body.style.overflow = previousBodyOverflow ?? "";
    previousBodyOverflow = null;
    document.documentElement.classList.remove("loop-modal-open");
  }
}

export default function ModalPortal({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    lockBodyScroll();
    return unlockBodyScroll;
  }, []);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="loop-modal-portal">{children}</div>,
    document.body
  );
}
