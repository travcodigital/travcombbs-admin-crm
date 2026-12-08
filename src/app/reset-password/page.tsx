import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { CircleAlert } from "lucide-react";
import { AuthFrame } from "@/app/login/auth-frame";
import { LoginFormSkeleton } from "@/app/login/login-form";
import { ResetPasswordForm } from "@/app/login/password-forms";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Choose a new password" };

/** Reached from the recovery email via /auth/confirm, which set a short-lived recovery session. */
async function ResetGate() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    return (
      <div className="space-y-4">
        <p role="alert" className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-900">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          This reset link is invalid or has expired.
        </p>
        <Link href="/forgot-password" className="text-[13px] font-medium text-accent hover:underline">Request a new link</Link>
      </div>
    );
  }
  return <ResetPasswordForm />;
}

export default function ResetPasswordPage() {
  return (
    <AuthFrame title="Choose a new password" description="Every other signed-in session is signed out when you save.">
      <Suspense fallback={<LoginFormSkeleton />}>
        <ResetGate />
      </Suspense>
    </AuthFrame>
  );
}
