import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // No floating "N" badge in development: it covers the send button on phone-sized screens. Errors still show.
  devIndicators: false,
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
