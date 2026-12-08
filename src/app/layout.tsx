import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { Toaster } from "sonner";
import { ZoomLock } from "@/components/shell/zoom-lock";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({ variable: "--font-jakarta", subsets: ["latin"], display: "swap" });
const jetbrains = JetBrains_Mono({ variable: "--font-jetbrains", subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: { default: "Travco Ops Portal", template: "%s · Travco Ops" },
  description: "Travco Education — internal admission processing CRM.",
  robots: { index: false, follow: false },
};

// viewport-fit=cover lets the shell's env(safe-area-inset-*) padding keep controls clear of notches / home indicators.
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0B1220", colorScheme: "light" };

// Apply the persisted sidebar state before first paint (no layout flash).
const railScript = `try{if(localStorage.getItem("travco.rail")==="collapsed")document.documentElement.dataset.rail="collapsed"}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // suppressHydrationWarning on <html>/<body>: browser extensions (Grammarly, password
    // managers) inject attributes before hydration; it only silences attribute diffs on these two nodes.
    <html lang="en" className={`${jakarta.variable} ${jetbrains.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: railScript }} />
      </head>
      <body className="min-h-dvh bg-canvas text-ink-2" suppressHydrationWarning>
        <ZoomLock />
        {children}
        <Toaster
          position="bottom-right"
          toastOptions={{
            classNames: {
              toast: "!rounded-xl !border-line !shadow-overlay !font-sans !text-[13px]",
              title: "!text-ink !font-semibold",
              description: "!font-mono !text-xs !text-ink-3",
            },
          }}
        />
      </body>
    </html>
  );
}
