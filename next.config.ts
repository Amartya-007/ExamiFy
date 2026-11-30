import type { NextConfig } from "next";
const config: NextConfig = {
  poweredByHeader: false,
  // The receipt PDF reads its fonts and logo from disk at runtime.
  outputFileTracingIncludes: {
    "/api/billing/receipts/*": [
      "./node_modules/geist/dist/fonts/geist-sans/Geist-{Regular,Medium,SemiBold}.ttf",
      "./node_modules/geist/dist/fonts/geist-mono/GeistMono-Regular.ttf",
      "./node_modules/@fontsource/grand-hotel/files/grand-hotel-latin-400-normal.woff",
      "./public/brain_logo_main.png",
    ],
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: "/",
          missing: [
            { type: "header", key: "accept", value: ".*text/html.*" },
            { type: "header", key: "rsc" },
          ],
          destination: "/api/health",
        },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
          ...(process.env.NODE_ENV === "production" && process.env.APP_URL?.startsWith("https://")
            ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
            : []),
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
          },
        ],
      },
      ...["/api/:path*", "/auth/:path*"].map((source) => ({
        source,
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      })),
    ];
  },
};
export default config;
