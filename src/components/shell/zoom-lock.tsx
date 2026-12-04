"use client";

import { useEffect } from "react";

const ZOOM_KEYS = new Set(["+", "-", "=", "_", "0", "NumpadAdd", "NumpadSubtract", "Numpad0"]);

/** Blocks browser zoom (Ctrl/Cmd +/−/0, Ctrl+wheel, trackpad pinch) so the fixed 90% UI scale stays put. */
export function ZoomLock() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (ZOOM_KEYS.has(e.key) || ZOOM_KEYS.has(e.code))) e.preventDefault();
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    const onGesture = (e: Event) => e.preventDefault();
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("gesturestart", onGesture, { passive: false } as AddEventListenerOptions);
    document.addEventListener("gesturechange", onGesture, { passive: false } as AddEventListenerOptions);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel);
      document.removeEventListener("gesturestart", onGesture);
      document.removeEventListener("gesturechange", onGesture);
    };
  }, []);
  return null;
}
