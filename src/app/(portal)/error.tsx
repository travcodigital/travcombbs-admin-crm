"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import { LoadError } from "@/components/ui/load-error";

/** Any unexpected failure on a portal page: the sidebar stays, the page area recovers with Retry. */
export default function PortalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : null;
  return <LoadError title="This page could not be loaded" detail={digest ? `Reference ${digest}` : null} onRetry={retry} />;
}
