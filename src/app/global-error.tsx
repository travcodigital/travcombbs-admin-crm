"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import "./globals.css";

/** Last resort: the root layout itself failed, so this renders its own document (no router, no providers). */
export default function GlobalError({ error }: { error: unknown }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <html lang="en">
      <body className="min-h-dvh bg-canvas text-ink-2">
        <main role="alert" className="grid min-h-dvh place-items-center px-4 text-center">
          <div>
            <p className="text-[15px] font-semibold text-ink">The CRM could not be loaded</p>
            <p className="mt-1 text-[13px] text-ink-3">No records were changed or removed.</p>
            <button type="button" onClick={() => window.location.reload()} className="mt-4 h-10 rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white hover:bg-accent-hover">Reload</button>
          </div>
        </main>
      </body>
    </html>
  );
}
