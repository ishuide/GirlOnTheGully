/** @type {import("next").NextConfig} */
const nextConfig = {
  allowedDevOrigins: ["*.vercel.run"],
  transpilePackages: ["three"],
  turbopack: {
    root: __dirname,
  },
};

module.exports = nextConfig;
