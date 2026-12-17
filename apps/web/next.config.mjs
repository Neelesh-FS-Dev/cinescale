/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep the generated AGENTS.md out of the repository; this project does not use it.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
