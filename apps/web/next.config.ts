import path from "node:path";
import type { NextConfig } from "next";
import { webEnv } from "./env";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Docker image (spec 0007): a self contained server, traced from the repo root so
  // workspace packages are included.
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "..", ".."),
  // Invite and reset links carry their token in the fragment; no page ever sends a
  // Referer, and no page may be framed (spec 0004).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
  // Same origin proxy (spec 0001): /api/* belongs to the NestJS API. apps/web has no
  // app/api route handlers. Set-Cookie passes through untouched.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${webEnv.API_INTERNAL_URL}/api/:path*` }];
  },
};

export default nextConfig;
