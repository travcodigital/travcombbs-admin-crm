"use client";

import { useLayoutEffect, type RefObject } from "react";

/**
 * Keeps the active tab of a horizontally scrollable tab strip in view: on mount, whenever `active` changes, and whenever
 * the strip resizes (orientation change, a viewport that settles after first layout). Scrolls the strip only — never
 * the page — and only when the active tab is (partly) hidden, so desktop strips that fit never move.
 */
export function useRevealActiveTab(strip: RefObject<HTMLElement | null>, active: unknown, selector = '[aria-current="page"], [aria-selected="true"]') {
  useLayoutEffect(() => {
    const nav = strip.current;
    if (!nav) return;
    const reveal = () => {
      const tab = nav.querySelector<HTMLElement>(selector);
      if (!tab || nav.scrollWidth <= nav.clientWidth) return;
      const n = nav.getBoundingClientRect();
      const t = tab.getBoundingClientRect();
      // A strip with side padding (phone gutters) also counts a tab touching the screen edge as hidden.
      const inset = parseFloat(getComputedStyle(nav).paddingLeft) || 0;
      if (t.left < n.left + inset - 1 || t.right > n.right - inset + 1) nav.scrollBy({ left: t.left - n.left - (n.width - t.width) / 2 });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [strip, active, selector]);
}
