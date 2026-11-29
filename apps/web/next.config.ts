import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // kafkajs opens raw TCP sockets; keep it out of the bundle.
  serverExternalPackages: ["kafkajs"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
