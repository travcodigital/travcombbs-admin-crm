import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Cache Components is intentionally OFF: every portal route is session-scoped and
  // dynamic, and prerender validation (Date.now() inside Supabase's token checks)
  // produced dev-overlay errors with no benefit for an auth-gated internal app.
  // 042: the affidavit generator reads its Word templates from disk at runtime (server actions on student pages and
  // the /api/affidavits routes); include them in every server trace so serverless deployments ship them.
  outputFileTracingIncludes: {
    "/**": ["./templates/affidavits/*.docx"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async redirects() {
    return [{ source: "/payments", destination: "/finance", permanent: false }];
  },
};

export default nextConfig;
