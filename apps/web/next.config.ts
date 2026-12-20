import type { NextConfig } from "next";
import { webEnv } from "./env";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Same origin proxy (spec 0001): /api/* belongs to the NestJS API. apps/web has no
  // app/api route handlers. Set-Cookie passes through untouched.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${webEnv.API_INTERNAL_URL}/api/:path*` }];
  },
};

export default nextConfig;
