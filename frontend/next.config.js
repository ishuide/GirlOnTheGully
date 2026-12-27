/** @type {import("next").NextConfig} */
const nextConfig = {
  allowedDevOrigins: ["*.vercel.run"],
  transpilePackages: ["three"],
  turbopack: {
    root: __dirname,
  },
  async rewrites() {
    // On Vercel, vercel.json Services routing owns /api/*.
    if (process.env.VERCEL) {
      return [];
    }
    const backendOrigin = (
      process.env.BACKEND_URL || "http://127.0.0.1:8000"
    ).replace(/\/+$/, "");
    return [
      {
        source: "/api/:path*",
        destination: `${backendOrigin}/api/:path*`,
      },
    ];
  },
};

module.exports = nextConfig;
