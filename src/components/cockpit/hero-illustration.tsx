"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/** Built-in flat student + soft education backdrop for the Next Step card. */
function StudentVector() {
  return (
    <svg viewBox="0 0 260 160" preserveAspectRatio="xMaxYMax meet" className="h-full w-full" fill="none" aria-hidden>
      <defs>
        <radialGradient id="nx-glow" cx="0.62" cy="0.55" r="0.5">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.9" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="nx-hoodie" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#3B82F6" />
          <stop offset="1" stopColor="#1D4ED8" />
        </linearGradient>
      </defs>
      {/* backdrop */}
      <circle cx="165" cy="92" r="78" fill="url(#nx-glow)" />
      <path d="M40 130 C 70 95, 95 120, 120 88" stroke="#3B82F6" strokeOpacity="0.28" strokeWidth="1.5" strokeDasharray="3 5" />
      <path d="M214 44 l26 -10 -9 25 -5 -10 z" fill="#3B82F6" fillOpacity="0.35" />
      <path d="M226 49 l5 10" stroke="#3B82F6" strokeOpacity="0.35" strokeWidth="1.5" />
      <g transform="translate(62 28)" opacity="0.9">
        <circle r="17" fill="#fff" />
        <path d="M-10 -2 L0 -7 L10 -2 L0 3 Z" fill="#1E3A8A" />
        <path d="M-6 0 v5 c0 2 12 2 12 0 v-5" fill="#1E3A8A" />
        <path d="M9 -2 v6" stroke="#F59E0B" strokeWidth="1.5" strokeLinecap="round" />
      </g>
      <g transform="translate(34 70)" opacity="0.45">
        <path d="M0 10 C 8 4, 18 4, 24 9 C 30 4, 40 4, 48 10 V 30 C 40 25, 30 25, 24 30 C 18 25, 8 25, 0 30 Z" fill="#BFDBFE" />
        <path d="M24 9 V 30" stroke="#60A5FA" strokeWidth="1.2" />
      </g>
      {/* student */}
      <g>
        {/* backpack */}
        <rect x="128" y="96" width="30" height="50" rx="10" fill="#1E40AF" />
        {/* body / hoodie */}
        <path d="M134 160 C 134 118, 150 102, 172 102 C 194 102, 210 118, 210 160 Z" fill="url(#nx-hoodie)" />
        <path d="M160 104 C 164 116, 180 116, 184 104" stroke="#BFDBFE" strokeWidth="2" strokeLinecap="round" />
        <path d="M166 112 v14 M178 112 v14" stroke="#DBEAFE" strokeWidth="1.6" strokeLinecap="round" />
        {/* neck + head */}
        <rect x="165" y="88" width="14" height="16" rx="6" fill="#F2B48C" />
        <ellipse cx="172" cy="70" rx="21" ry="23" fill="#F8C9A4" />
        <circle cx="151" cy="72" r="5" fill="#F2B48C" />
        <circle cx="193" cy="72" r="5" fill="#F2B48C" />
        {/* hair */}
        <path d="M150 66 C 146 42, 170 36, 182 42 C 196 40, 200 56, 194 66 C 188 56, 176 52, 164 56 C 158 58, 154 62, 150 66 Z" fill="#1F2937" />
        {/* face */}
        <circle cx="164" cy="71" r="2.2" fill="#1F2937" />
        <circle cx="180" cy="71" r="2.2" fill="#1F2937" />
        <path d="M164 80 C 168 85, 176 85, 180 80" stroke="#9A3412" strokeWidth="2" strokeLinecap="round" />
        <circle cx="159" cy="78" r="3" fill="#FB7185" fillOpacity="0.25" />
        <circle cx="185" cy="78" r="3" fill="#FB7185" fillOpacity="0.25" />
        {/* notebooks + arm */}
        <g transform="rotate(-8 196 132)">
          <rect x="182" y="114" width="34" height="40" rx="3" fill="#FBBF24" />
          <rect x="186" y="118" width="34" height="40" rx="3" fill="#2563EB" />
          <rect x="191" y="125" width="18" height="3" rx="1.5" fill="#BFDBFE" />
        </g>
        <path d="M190 120 C 200 128, 204 138, 196 146" stroke="#1D4ED8" strokeWidth="11" strokeLinecap="round" />
        <circle cx="196" cy="146" r="6" fill="#F8C9A4" />
      </g>
    </svg>
  );
}

/** Right-tucked art for the Next Step card: `/images/student-hero.png` when it loads, the vector otherwise. */
export function NextStepArt() {
  const [png, setPng] = useState<"loading" | "ok" | "missing">("loading");
  return (
    <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 -z-10 w-[44%] select-none max-sm:hidden">
      {png !== "ok" ? <StudentVector /> : null}
      {png !== "missing" ? (
        // eslint-disable-next-line @next/next/no-img-element -- optional local asset; must fail silently
        <img src="/images/student-hero.png" alt="" draggable={false} onLoad={() => setPng("ok")} onError={() => setPng("missing")}
          className={cn("absolute inset-0 h-full w-full object-contain object-right-bottom transition-opacity duration-300", png === "ok" ? "opacity-100" : "opacity-0")} />
      ) : null}
    </div>
  );
}
