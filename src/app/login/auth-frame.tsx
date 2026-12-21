import type { ReactNode } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { BrandMark } from "@/components/shell/brand";

const JOURNEY = ["Activation", "Pre-Admission", "Financial", "Regulatory", "Visa", "Travel"];

function MeridianPanelMotif() {
  return (
    <svg aria-hidden viewBox="0 0 600 700" preserveAspectRatio="xMidYMid slice" className="pointer-events-none absolute inset-0 h-full w-full text-blue-300" fill="none">
      <defs>
        <pattern id="login-dots" width="18" height="18" patternUnits="userSpaceOnUse">
          <circle cx="1.2" cy="1.2" r="1.2" fill="currentColor" />
        </pattern>
      </defs>
      <rect width="600" height="700" fill="url(#login-dots)" opacity="0.06" />
      <g stroke="currentColor" strokeWidth="1" opacity="0.14">
        <ellipse cx="520" cy="620" rx="380" ry="300" />
        <ellipse cx="520" cy="620" rx="270" ry="300" />
        <ellipse cx="520" cy="620" rx="160" ry="300" />
        <ellipse cx="520" cy="620" rx="380" ry="110" />
      </g>
      <g stroke="url(#login-arc)" strokeWidth="1.5">
        <path d="M40 520 C 200 260, 420 200, 580 260" strokeDasharray="5 6" opacity="0.55" />
        <path d="M90 620 C 260 420, 430 380, 590 430" strokeDasharray="2 5" opacity="0.4" />
      </g>
      <defs>
        <linearGradient id="login-arc" x1="0" x2="1">
          <stop offset="0" stopColor="#3B82F6" />
          <stop offset="1" stopColor="#818CF8" />
        </linearGradient>
      </defs>
      <g fill="#93C5FD">
        <circle cx="40" cy="520" r="4" opacity="0.7" />
        <circle cx="330" cy="236" r="5" />
        <circle cx="580" cy="260" r="4" opacity="0.7" />
      </g>
      <circle cx="330" cy="236" r="14" stroke="#93C5FD" opacity="0.35" />
    </svg>
  );
}

/** Shared split-screen frame for /login, /forgot-password and /reset-password (same desktop layout as before). */
export function AuthFrame({ title, description, notice, children }: { title: string; description: string; notice?: ReactNode; children: ReactNode }) {
  return (
    <main className="grid min-h-dvh overflow-x-clip bg-canvas lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* Brand panel */}
      <aside className="relative hidden overflow-hidden bg-[#0B1220] lg:flex lg:flex-col lg:justify-between lg:p-12">
        <MeridianPanelMotif />
        <div className="relative flex items-center gap-3">
          <BrandMark />
          <div>
            <p className="text-[15px] font-bold leading-4 tracking-[-0.01em] text-white">Travco Ops</p>
            <p className="mt-1 text-[10px] font-semibold tracking-[0.18em] text-blue-300/80">ADMISSIONS PLATFORM</p>
          </div>
        </div>
        <div className="relative max-w-md">
          <p className="inline-flex items-center gap-1.5 rounded-full bg-blue-500/10 px-2.5 py-1 text-[11.5px] font-semibold text-blue-200 ring-1 ring-inset ring-blue-400/20">
            <ShieldCheck className="size-3.5" /> Server-enforced admission workflow
          </p>
          <h2 className="mt-5 text-[34px] font-bold leading-[1.15] tracking-[-0.03em] text-white">
            Every student, every milestone,
            <br />
            <span className="bg-gradient-to-r from-blue-300 to-indigo-300 bg-clip-text text-transparent">one source of truth.</span>
          </h2>
          <p className="mt-4 text-[14px] leading-6 text-slate-400">
            International MBBS admissions across Georgia &amp; Russia — documents, fees and regulatory milestones unlock in sequence. Nothing gets skipped.
          </p>
          <ol className="mt-8 flex max-w-lg gap-2">
            {JOURNEY.map((j, i) => (
              <li key={j} className="flex-auto">
                <span className={i === 0 ? "bg-gradient-to-r from-blue-600 to-indigo-600 block h-1 rounded-full" : "block h-1 rounded-full bg-white/15"} />
                <span className="mt-2 block whitespace-nowrap text-[11px] font-medium text-slate-400">{j}</span>
              </li>
            ))}
          </ol>
        </div>
        <p className="relative text-[12px] text-slate-500">© Travco Education · Internal use only</p>
      </aside>

      {/* Sign-in */}
      <section className="flex min-w-0 flex-col px-5 pt-[max(1.25rem,env(safe-area-inset-top))] sm:pt-8 pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-10">
        <header className="flex items-center gap-2.5 lg:hidden">
          <BrandMark />
          <p className="text-[15px] font-bold tracking-[-0.01em] text-ink">Travco Ops</p>
        </header>
        <div className="flex flex-1 justify-center pb-10 pt-[min(12dvh,6rem)] sm:items-center sm:py-10">
          <div className="w-full max-w-[400px]">
            <h1 className="text-[28px] font-bold tracking-[-0.03em] text-ink">{title}</h1>
            <p className="mt-1.5 text-[14px] text-ink-3">{description}</p>

            {notice}

            <div className="mt-7 rounded-2xl border border-line bg-surface p-5 max-sm:shadow-card sm:p-6 sm:shadow-[0_1px_3px_rgb(15_23_42/0.05),0_12px_32px_-12px_rgb(15_23_42/0.12)]">
              {children}
            </div>

            <p className="mt-5 flex items-start gap-2 text-[12.5px] leading-5 text-ink-3">
              <Lock className="mt-0.5 size-3.5 shrink-0" />
              No public sign-up. Ask the Owner to create your account — every action is audited.
            </p>
          </div>
        </div>
        <footer className="text-[12px] text-ink-4 lg:hidden">© Travco Education · Internal use only</footer>
      </section>
    </main>
  );
}
