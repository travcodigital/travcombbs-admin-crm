// Open overlays (SlideOverDrawer, Modal) in opening order. Only the topmost handles Esc and traps Tab, so a drawer or
// dialog opened from inside another closes on its own without closing the one beneath it.
const stack: symbol[] = [];

/** Registers an open overlay; returns the function that removes it (call on close / unmount). */
export function pushOverlay(): { isTop: () => boolean; pop: () => void } {
  const id = Symbol("overlay");
  stack.push(id);
  return {
    isTop: () => stack[stack.length - 1] === id,
    pop: () => { const i = stack.indexOf(id); if (i >= 0) stack.splice(i, 1); },
  };
}
