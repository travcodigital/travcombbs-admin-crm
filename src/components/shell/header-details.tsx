"use client";

import { useEffect } from "react";
import { useShell, type HeaderContent } from "./shell-context";

/** Pages supply labels and sync times from the data they already render. */
export function HeaderDetails({ pathname, crumbs, syncedAt, student }: HeaderContent) {
  const { setHeaderContent } = useShell();

  useEffect(() => {
    const content = { pathname, crumbs, syncedAt, student };
    setHeaderContent(content);
    return () => setHeaderContent(current => current === content ? null : current);
  }, [pathname, crumbs, syncedAt, student, setHeaderContent]);

  return null;
}
