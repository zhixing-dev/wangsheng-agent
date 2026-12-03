/** @type {import('next').NextConfig} */
const nextConfig = {
  // 让 API 路由在打包时把剧本/人设配置一起带上，
  // 否则 Vercel 上 fs 读不到 src/data 下的 yaml。
  outputFileTracingIncludes: {
    "/api/*": ["./src/data/**/*"],
  },
};

export default nextConfig;
