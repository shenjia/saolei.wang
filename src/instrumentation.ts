// Next 服务实例启动钩子：import 各查询模块触发其定义处的 registerPreheat()
// （注册行紧跟各自的 unstable_cache 条目，见 queries.ts / title-system.ts / practice.ts）。
// register() 在服务就绪前调用一次；任务本身 fire-and-forget，不阻塞就绪。
// 就绪门（__incrementalCache / NEXT_PHASE）在 preheat.ts tick() 内处理。
//
// 活跃槽探针（2026-12-13 张老师定「备槽预热只在部署时」）：本钩子只在 nodejs runtime
// 跑且不会进任何客户端 bundle，故在这里读 nginx upstream conf 并把探针挂 globalThis，
// 供 preheat.ts 的 tick 每次调用（15s 一次）——切槽后下一次 tick 自动跟随，无需重启。
// ⚠️ preheat.ts 绝不能静态 import node:fs（2026-12-14 CI：/bbs/page 浏览器 bundle
// 打进 node:fs → Turbopack build failure），此处用动态 import 且仅限服务端钩子。
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { readFileSync } = await import("node:fs");
    const SLOT_OF_DIST: Record<string, string> = {
      ".next-blue": "blue",
      ".next-green": "green",
    };
    (globalThis as typeof globalThis & {
      __saoleiActiveSlotProbe?: () => boolean | null;
    }).__saoleiActiveSlotProbe = () => {
      const slot = SLOT_OF_DIST[process.env.NEXT_DIST_DIR ?? ""];
      if (!slot) return null;
      const conf = `${process.env.HOME ?? ""}/nginx-upstream/saolei-upstream.conf`;
      try {
        const txt = readFileSync(conf, "utf8");
        const direct = txt.match(/^# active:\s*(\w+)/m);
        if (direct) return direct[1] === slot;
        const activeLine = txt.split("\n").find(
          (l) => /server 127\.0\.0\.1:/.test(l) && !/backup/.test(l)
        );
        const inline = activeLine?.match(/#\s*(\w+)\s*\(active\)/);
        if (inline) return inline[1] === slot;
      } catch {
        // 无 conf（本地/单槽环境）→ null，preheat 侧默认自驱
      }
      return null;
    };
    await Promise.all([import("./lib/queries"), import("./lib/title-system"), import("./lib/practice")]);
  }
}
