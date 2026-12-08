import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthFrame } from "@/app/login/auth-frame";
import { LoginFormSkeleton } from "@/app/login/login-form";
import { ForgotPasswordForm } from "@/app/login/password-forms";

export const metadata: Metadata = { title: "Reset password" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function FormWithParams({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  return <ForgotPasswordForm expired={params.error === "expired"} />;
}

export default function ForgotPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <AuthFrame title="Reset your password" description="Enter your work email and we will send you a link to choose a new password.">
      <Suspense fallback={<LoginFormSkeleton />}>
        <FormWithParams searchParams={searchParams} />
      </Suspense>
    </AuthFrame>
  );
}
