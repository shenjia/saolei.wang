import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 蓝绿双槽构建产物隔离：server-deploy.sh 构建备槽时设 NEXT_DIST_DIR=.next-green/.next-blue，
  // pm2 两个进程（ecosystem.config.js env）各自启动时同样带上 → next build/start 都落到自己的目录。
  // ⚠️ Next.js 不认 NEXT_DIST_DIR 环境变量，必须在这里显式读取——漏掉此行会导致两个槽共用
  // .next，CI 每次构建覆盖运行中进程的磁盘产物，HTML 引用的 chunk 在磁盘上消失 → CSS/JS 全 500
  // （2026-09-25 上线首日实踩，样式全丢即此因）
  distDir: process.env.NEXT_DIST_DIR || ".next",

  // dev 预览走 nginx 反代 https://dev.saolei.wang：
  // 不加此项时 next dev 会以 Origin 不匹配拒绝 /_next/hmr 的 WebSocket 握手（返回 Unauthorized），
  // Turbopack dev 客户端连不上 HMR 会卡住水合，页面所有交互（登录 tab 切换等）全部失效。
  // 127.0.0.1 直连场景（无头验证/接口调试）同样需要放行（2026-11-22 实证：直连时
  // HMR 被阻 → React 全程不水合，effect 不执行，页面成死壳）
  // dev.minesweepers.cn（2026-12-09 i18n）：英文站本地预览域名，语言按 Host 判定，
  // 走同一个 next dev @3100——不放行则 HMR 握手 Invalid status line，页面同样成死壳。
  allowedDevOrigins: ["dev.saolei.wang", "dev.minesweepers.cn", "127.0.0.1"],

  // 旧站 301 跳转（src/proxy.ts）需要看到「客户端发来的原始 URL」：
  // 默认 Next 会规范化 URL，旧站 GBK 编码的查询串（如 ?Area=%C9%CF%BA%A3=上海）
  // 会被按 UTF-8 强解，无效字节替换成 U+FFFD 后重编码——原始 GBK 字节直接丢失、无法还原。
  // 开启此项后 proxy 拿到的 req.url 保持原始形态，GBK 参数才能正确解码跳转
  skipProxyUrlNormalize: true,

  // ip2region-ts（IP→省份离线库，排行延迟埋点用）不参与打包：包内 defaultDbFile 依赖
  // __dirname 定位 data/ip2region.xdb（11MB），bundler 打包后路径失效 → 运行时读不到库
  // sharp（头像三档 WebP 生成）同理必须外部化：被打进 .next-*/node_modules/sharp-* 后
  // 其原生依赖 @img/colour 等不在 trace 里，运行时 ERR_MODULE_NOT_FOUND → 上传头像时
  // 三档小图全部静默生成失败（2026-11-13 实证：生产 8 个上传头像 mid 档 404 即此因）
  serverExternalPackages: ["ip2region-ts", "sharp"],

  // 客户端 Router Cache 过期时间（2026-11-28，单位秒，客户端下限 30s）：
  // · static：静态页 / loading.tsx 预取骨架 / prefetch={true} 整页预取产物的 TTL
  //   （默认 300s → 收到 180s：站内榜单/录像列表更新频繁，3 分钟内复用预取结果不再重抓）
  // · dynamic：访问过的页面段在 bfcache 里的留存时间（默认 0=不复用）→ 60s 内
  //   再次整页预取同一 URL 直接复用、不发请求。注意它只对导出 unstable_dynamicStaleTime
  //   的页面或 prefetch={true}/router.prefetch 路径生效，普通 Link auto 预取不受其影响
  //   （16.3.6 源码实证：服务端仅 createSelectStaleTime 消费，客户端仅 bfcache.js 消费）
  experimental: {
    staleTimes: { dynamic: 60, static: 180 },
  },

  // 图标文件缓存头（2026-11-11 注：图标已移出 src/app 文件约定 → public/，由
  // layout.tsx generateMetadata.icons 按环境切换——本地 dev 绿色 / 生产原版）。
  // Next 对 public 静态文件默认带合理缓存，但裸 icon.svg（无 content-hash）历史上
  // 走 metadata 路由时是 max-age=0；此规则保留 1 天缓存（改图标最多 1 天生效）
  headers: async () => [
    {
      source: "/:file(icon.svg|apple-icon.png|favicon.ico)",
      headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
    },
  ],
};

export default nextConfig;
