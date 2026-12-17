// 客户端等待服务端首页全板块「先算后换」重算完成（2026-12-17）。
// 服务端审核收口回传 homeRefreshSeq（homenews-refresh.ts 水位），这里轮询
// /api/admin/home-recompute-status 直到 done ≥ seq 才返回，随后 router.refresh
// 拿到的全部板块都是新值。刷新早了会吃到重算窗口内的旧值（2026-12-17 张老师报：
// 屏蔽 490899 后头条 ~13s 才消失，单操作路径此前未接水位；11-09 一键过同根因）。
// 纯 fetch 无服务端依赖，Client/Server 两侧均可引。
// 30s 兜底超时直接返回——重算期间访客零阻塞（stale 即返），最坏也只是刷新时
// 个别板块短暂旧值，由 5 分钟 TTL / preheat 自驱预热兜底。
export async function waitHomeRecompute(seq: number, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch("/api/admin/home-recompute-status", { cache: "no-store" });
      if (r.ok) {
        const d = await r.json();
        if (Number(d.done ?? 0) >= seq) return;
      }
    } catch {
      /* 网络抖动 / 网关断连：继续等到超时 */
    }
    await new Promise((res) => setTimeout(res, 1200));
  }
}
