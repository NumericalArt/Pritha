import path from "node:path";
import { fileURLToPath } from "node:url";

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** @type {import('next').NextConfig} */
const configuredDevOrigins = (process.env.PRITHA_CONTROL_CENTER_ALLOWED_DEV_ORIGINS || "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const configuredDistDir = String(process.env.PRITHA_CONTROL_CENTER_DIST_DIR || "").trim();

const nextConfig = {
  turbopack: { root: codeRoot },
  outputFileTracingRoot: codeRoot,
  serverExternalPackages: ['undici'],
  ...(configuredDistDir ? { distDir: configuredDistDir } : {}),
  allowedDevOrigins: ["localhost", "127.0.0.1", "**.ts.net", ...configuredDevOrigins],
  devIndicators: false,
  poweredByHeader: false,
  experimental: { proxyClientMaxBodySize: 101 * 1024 * 1024 },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store, max-age=0, must-revalidate",
          },
          // The operator UI holds approval and credential controls: no other
          // site may frame it, sniff its responses or learn its URLs.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      {
        // A header set here replaces the same header of a route handler. The
        // attachment route sends a stricter policy of its own
        // (default-src 'none'; sandbox), so this rule leaves that path alone.
        source: "/:path((?!api/codex-chat/v1/attachments/).*)",
        headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }],
      },
    ];
  },
};

export default nextConfig;
