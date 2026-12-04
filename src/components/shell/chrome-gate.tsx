"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { useShell } from "./shell-context";

const isStudentsRoute = (pathname: string) => pathname === "/students" || pathname.startsWith("/students/");

/** Renders the global top bar / footer everywhere except the dense `/students` workspace and student profiles (keeps a mobile menu button there). */
export function TopbarGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { setMobileNavOpen } = useShell();
  if (!isStudentsRoute(pathname)) return <>{children}</>;
  return (
    <div className="px-4 pt-3 lg:hidden">
      <button type="button" onClick={() => setMobileNavOpen(true)} aria-label="Open navigation" className="grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-surface">
        <Menu className="size-[18px]" />
      </button>
    </div>
  );
}

/** Hidden on `/students*`; on the one-view dashboard (`/`) it is kept off desktop so the Command Center never scrolls. */
export function FooterGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (isStudentsRoute(pathname)) return null;
  return pathname === "/" ? <div className="lg:hidden">{children}</div> : <>{children}</>;
}
