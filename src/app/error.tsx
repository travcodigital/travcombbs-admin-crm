"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import { LoadError } from "@/components/ui/load-error";

/** Above the portal shell: catches a failure of the portal layout itself (e.g. the session check could not be reached). */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : null;
  return (
    <main className="grid min-h-dvh place-items-center bg-canvas px-4">
      <div className="w-full max-w-md"><LoadError title="The CRM could not be reached" detail={digest ? `Reference ${digest}` : null} onRetry={retry} /></div>
    </main>
  );
}
