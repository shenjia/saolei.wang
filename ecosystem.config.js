/**
 * ecosystem.config.js —— pm2 进程配置（saolei 蓝绿双槽）
 *
 * - saolei / saolei-green：蓝绿双槽，由 scripts/server-deploy.sh 管理（勿手动重启单槽）。
 *   next start 经 NEXT_DIST_DIR 读对应槽位的构建产物（.next-blue / .next-green）。
 * - 服务器 node 为系统安装版（/usr/bin/node v22），无受管版本，interpreter 用 PATH 默认。
 */
// 端口约定：3100/3102 为蓝绿双槽（由 scripts/server-release.sh 切换），3104/3105 为排名模式
// 权威对局热备（nginx upstream 见 scripts/setup-https-saolei.sh）。新增进程须同步该 upstream，
// 且端口不得与现有槽位冲突。注意 pm2 restart 不会重读本文件的 env 变更，改 env 后须 delete
// 再 start 重建（2026-10-27 生产事故教训，见 server-release.sh）。
module.exports = {
  apps: [
    {
      name: "saolei",
      script: "node_modules/next/dist/bin/next",
      args: "start -p 3100",
      cwd: __dirname,
      env: { NEXT_DIST_DIR: ".next-blue", RANKED_MODE_OPEN: "1", RANKED_PENALTY_DELAY: "1" },
      watch: false,
      max_memory_restart: "1536M",
      // crash loop 防护（09-27 教训：槽位产物未就绪时 pm2 无限重启 1287 次
      // 持续烧 CPU/IO，30 秒内连挂 5 次即停手等人工介入）
      max_restarts: 5,
      restart_delay: 30000,
      merge_logs: true,
      time: true,
    },
    {
      name: "saolei-green",
      script: "node_modules/next/dist/bin/next",
      args: "start -p 3102",
      cwd: __dirname,
      env: { NEXT_DIST_DIR: ".next-green", RANKED_MODE_OPEN: "1", RANKED_PENALTY_DELAY: "1" },
      watch: false,
      max_memory_restart: "1536M",
      max_restarts: 5,
      restart_delay: 30000,
      merge_logs: true,
      time: true,
    },
    {
      // 排名模式权威对局：**双实例热备**（2026-10-27 张老师定，替代原先的单进程排空）。
      // 对局状态在各自进程内存里、两槽互不可见，所以不是负载均衡而是热备：
      //   - nginx 只把新连接给 active 那台（authority-upstream.conf 的 # active 行）
      //   - 发布时重建备槽（跑新代码）→ 切 nginx → 老槽等存量局 natural 打完再重建
      //   - 全程不拒新局，玩家无感；两槽都要常驻（standby 挂了切换就没兜底）
      // ⚠️ gameId 带槽位前缀（a-/b-），Next 侧按前缀把 /finalize 发到对局所在槽。
      // AUTHORITY_STATS_FILE 必须仓库外绝对路径：server.mjs 把它 path.join 到自身所在目录
      // （src/core/scripts/authority/），默认 stats.json 会被 CI rsync --delete 删掉（统计清零）；
      // 且 a/b 必须分文件——tmp+rename 原子写是进程级，共享同路径会互相覆盖丢 uid。
      name: "saolei-authority-a",
      script: "src/core/scripts/authority/server.mjs",
      cwd: __dirname,
      env: { AUTHORITY_SLOT: "a", AUTHORITY_PORT: "3104", AUTHORITY_STATS_FILE: "/home/deploy/.authority-stats-a.json" },
      watch: false,
      max_memory_restart: "256M",
      max_restarts: 5,
      restart_delay: 3000,
      merge_logs: true,
      time: true,
    },
    {
      name: "saolei-authority-b",
      script: "src/core/scripts/authority/server.mjs",
      cwd: __dirname,
      env: { AUTHORITY_SLOT: "b", AUTHORITY_PORT: "3105", AUTHORITY_STATS_FILE: "/home/deploy/.authority-stats-b.json" },
      watch: false,
      max_memory_restart: "256M",
      max_restarts: 5,
      restart_delay: 3000,
      merge_logs: true,
      time: true,
    },
  ],
};
