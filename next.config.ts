import type { NextConfig } from "next";

const dev = process.env.NODE_ENV === "development";

// Inline scripts stay allowed: Next.js writes them into every page, and the
// alternative (a nonce per request) would stop the demo's pages being cached.
// Outside scripts, frames and connections are limited to Plaid's.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""} https://cdn.plaid.com`,
  "style-src 'self' 'unsafe-inline'",
  // Merchant logos come from whatever host Plaid names.
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https://*.plaid.com${dev ? " ws:" : ""}`,
  "frame-src https://cdn.plaid.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Emit a self-contained server bundle (.next/standalone) for the Docker image.
  // Vercel must not build in standalone mode: it skips the top-level .nft.json
  // trace manifests its packager reads, and the deploy fails looking for
  // next-server.js.nft.json.
  output: process.env.VERCEL ? undefined : "standalone",
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
