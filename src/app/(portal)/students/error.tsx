"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import { LoadError } from "@/components/ui/load-error";

/** /students and Student Profile. */
export default function StudentsError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : null;
  return <LoadError title="Students could not be loaded" detail={digest ? `Reference ${digest}` : null} onRetry={retry} />;
}
