"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";

/**
 * Drag-over look for an existing upload row / button. Ring + tint only (inset ring, no border or size change), so the
 * control looks exactly the same at rest and never shifts layout while a file hovers.
 */
export const DROP_ACTIVE = "ring-2 ring-inset ring-blue-500/60 bg-blue-50/50";

/**
 * Only file drags that happen inside this element's own DOM. React bubbles events through portals, so without the
 * containment check a file dropped on a preview modal opened from a row would land on that row.
 */
const carriesFiles = (event: DragEvent<HTMLElement>) =>
  Array.from(event.dataTransfer?.types ?? []).includes("Files")
  && event.target instanceof Node && event.currentTarget.contains(event.target);

export type FileDropHandlers = {
  onDragEnter: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
};

/**
 * Makes any existing upload control accept dropped files and hands them to the SAME handler its <input onChange>
 * uses (validation, limits, progress and toasts stay in that handler). A depth counter tracks enter/leave across
 * nested children so the highlight never flickers; nested drop targets win (events stop at the innermost one).
 * `disabled` (control disabled / already uploading) shows a "no drop" cursor and ignores the drop.
 */
export function useFileDrop(onFiles: (files: File[]) => void, { disabled = false, multiple = false }: { disabled?: boolean; multiple?: boolean } = {}) {
  const [active, setActive] = useState(false);
  const depth = useRef(0);

  // A drag that ends elsewhere (dropped on another target or the drag source ended) must not leave the row lit.
  useEffect(() => {
    if (!active) return;
    const reset = () => {
      depth.current = 0;
      setActive(false);
    };
    window.addEventListener("drop", reset, true);
    window.addEventListener("dragend", reset, true);
    return () => {
      window.removeEventListener("drop", reset, true);
      window.removeEventListener("dragend", reset, true);
    };
  }, [active]);

  const handlers: FileDropHandlers = {
    onDragEnter: (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depth.current += 1;
      if (!disabled) setActive(true);
    },
    onDragOver: (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      if (!disabled && !active) setActive(true);
    },
    onDragLeave: (event) => {
      if (!carriesFiles(event)) return;
      event.stopPropagation();
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setActive(false);
    },
    onDrop: (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depth.current = 0;
      setActive(false);
      if (disabled) return;
      const files = Array.from(event.dataTransfer.files ?? []);
      if (files.length) onFiles(multiple ? files : files.slice(0, 1));
    },
  };

  return { active: active && !disabled, handlers };
}
