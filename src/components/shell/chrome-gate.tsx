"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";

const isStudentsRoute = (pathname: string) => pathname === "/students" || pathname.startsWith("/students/");

/**
 * The global top bar renders everywhere; on the dense `/students` workspace and student profiles it is the mobile /
 * tablet bar only (hidden from lg, where those pages carry their own header). `display: contents` keeps the header a
 * direct flex child of the shell column, so `position: sticky` still pins it.
 */
export function TopbarGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (!isStudentsRoute(pathname)) return <>{children}</>;
  return <div className="contents lg:hidden">{children}</div>;
}

/** Hidden on `/students*`; on the one-view dashboard (`/`) it is kept off desktop so the Command Center never scrolls. */
export function FooterGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (isStudentsRoute(pathname)) return null;
  return pathname === "/" ? <div className="lg:hidden">{children}</div> : <>{children}</>;
}
