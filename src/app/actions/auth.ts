"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

export type SignInState = { error?: string; email?: string };

const signInSchema = z.object({
  email: z.email("Enter a valid work email.").trim().toLowerCase(),
  password: z.string().min(1, "Enter your password."),
  next: z.string().optional(),
});

/** Only allow same-origin relative redirects (no open redirects). */
function safeNext(next: string | undefined) {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  return next;
}

export async function signIn(_prev: SignInState, formData: FormData): Promise<SignInState> {
  const parsed = signInSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") ?? undefined,
  });
  const email = String(formData.get("email") ?? "");
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", email };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (error) {
    if (process.env.NODE_ENV === "development") {
      // Terminal only — the UI keeps the uniform message below. Logged as a single
      // string so Next's dev log forwarder doesn't collapse it to "{}".
      console.error(
        `[auth] signInWithPassword failed: code=${error.code ?? "n/a"} status=${error.status ?? "n/a"} ` +
          `name=${error.name} message="${error.message}" email=${parsed.data.email}`,
      );
    }
    // Uniform message: never reveal whether the account exists.
    return { error: "Invalid email or password.", email };
  }
  redirect(safeNext(parsed.data.next));
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
