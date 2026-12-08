"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleAlert, CircleCheck, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { signIn, type SignInState } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const inputClass =
  "h-10 w-full rounded-lg border border-line bg-surface px-3 text-[14px] text-ink outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-ink-4 hover:border-line-strong focus:border-accent focus:ring-4 focus:ring-accent/10 aria-[invalid=true]:border-rose-300 aria-[invalid=true]:focus:ring-rose-500/10";

export type LoginNotice = "removed" | "reset";

export function LoginForm({ next, notice }: { next: string; notice: LoginNotice | null }) {
  const [state, action, pending] = useActionState<SignInState, FormData>(signIn, {});
  const [show, setShow] = useState(false);

  const invalid = Boolean(state.error);
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      {notice === "removed" && !state.error ? (
        <p role="alert" className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          Your access to Travco Ops has been removed. Contact the Owner if this is unexpected.
        </p>
      ) : null}
      {notice === "reset" && !state.error ? (
        <p role="status" className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-800">
          <CircleCheck className="mt-0.5 size-4 shrink-0" />
          Password updated. Sign in with your new password.
        </p>
      ) : null}
      <div className="space-y-1.5">
        <label htmlFor="email" className="text-[13px] font-medium text-ink">
          Work email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          autoFocus
          defaultValue={state.email}
          placeholder="name@travco.in"
          aria-invalid={invalid}
          aria-describedby={invalid ? "login-error" : undefined}
          className={inputClass}
        />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="password" className="text-[13px] font-medium text-ink">
            Password
          </label>
          <Link href="/forgot-password" className="text-[12.5px] font-medium text-accent hover:underline max-sm:py-1">
            Forgot password?
          </Link>
        </div>
        <div className="relative">
          <input
            id="password"
            name="password"
            type={show ? "text" : "password"}
            autoComplete="current-password"
            required
            placeholder="••••••••••"
            aria-invalid={invalid}
            aria-describedby={invalid ? "login-error" : undefined}
            className={cn(inputClass, "pr-10")}
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-md text-ink-3 transition-colors hover:bg-subtle hover:text-ink"
            aria-label={show ? "Hide password" : "Show password"}
          >
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>
      </div>

      {state.error ? (
        <p id="login-error" role="alert" className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-700 animate-fade-in">
          <CircleAlert className="size-4 shrink-0" />
          {state.error}
        </p>
      ) : null}

      <Button type="submit" size="md" className="bg-gradient-to-r from-blue-600 to-indigo-600 h-10 w-full hover:brightness-110" disabled={pending}>
        {pending ? (
          <>
            <LoaderCircle className="animate-spin" /> Signing in…
          </>
        ) : (
          <>
            Sign in <ArrowRight />
          </>
        )}
      </Button>
    </form>
  );
}

export function LoginFormSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      {[0, 1].map((i) => (
        <div key={i} className="space-y-1.5">
          <div className="skeleton h-3.5 w-20 rounded" />
          <div className="skeleton h-10 w-full rounded-lg" />
        </div>
      ))}
      <div className="skeleton h-10 w-full rounded-lg" />
    </div>
  );
}
