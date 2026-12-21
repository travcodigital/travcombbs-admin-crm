import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { hasSupabaseEnv } from "@/lib/env";
import { mfaPending, safeNext } from "@/lib/auth-model";
import { createClient } from "@/lib/supabase/server";
import { readMyCrmStatus } from "@/lib/session-status";
import { AuthFrame } from "./auth-frame";
import { LoginForm, LoginFormSkeleton, type LoginNotice } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function LoginFormWithParams({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const next = safeNext(typeof params.next === "string" ? params.next : "/");
  const notice: LoginNotice | null =
    params.error === "removed" || params.error === "inactive" ? "removed" : params.reset === "1" ? "reset" : null;

  // 053: a password-verified session that still owes its authenticator code resumes at the code step; a fully
  // signed-in user sent here (e.g. ?mfa=1 after verifying) continues into the portal.
  let mfaStep = false;
  if (params.mfa === "1") {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    if (data.user) {
      const read = await readMyCrmStatus(supabase);
      const status = read.kind === "ok" ? read.status : null;
      if (status?.status === "active" && !mfaPending(status)) redirect(next);
      mfaStep = read.kind === "mfa" || status?.status === "active";
    }
  }
  return <LoginForm next={next} notice={notice} mfaStep={mfaStep} />;
}

export default function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const configured = hasSupabaseEnv();

  return (
    <AuthFrame
      title="Welcome back"
      description="Sign in with your Travco work account to continue."
      notice={
        !configured ? (
          <div role="alert" className="mt-5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-[13px] text-amber-900">
            Supabase is not configured. Copy <code className="figure">.env.example</code> to <code className="figure">.env.local</code> and set your project URL and publishable key.
          </div>
        ) : null
      }
    >
      <Suspense fallback={<LoginFormSkeleton />}>
        <LoginFormWithParams searchParams={searchParams} />
      </Suspense>
    </AuthFrame>
  );
}
