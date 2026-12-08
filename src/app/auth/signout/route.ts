import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * 052: clears the session of a signed-in user whose CRM access was removed (Server Components cannot write
 * cookies, so requireActiveUser() redirects here). Signing out is harmless, so GET is fine; the target is fixed.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  const to = request.nextUrl.clone();
  to.pathname = "/login";
  to.search = "";
  if (request.nextUrl.searchParams.get("reason") === "removed") to.searchParams.set("error", "removed");
  return NextResponse.redirect(to);
}

export const POST = GET;
