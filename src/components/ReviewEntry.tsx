// 首页管理员审核提醒（2026-11-09 张老师要求）：原「N 部录像待审核 + 去审核」单行升级为双按钮——
// · 一键过（绿字中空钮）：就地批量通过当前「免核定池」（video.batchReview ids=["all"] + pool=exempt，
//   服务端只取 autoFlag=1，闸门保证需核定混不进来）——全是免核定时不必再进后台；
// · 需手审（玫瑰红字中空钮）：直达 /admin/review?status=10&pool=need（需核定池只能逐条手审）。
// 点击一键过 → 按钮禁用、文案「处理中」+ 转圈动画；完成出绿色气泡「已通过xxx个录像」
// （条数取服务端回传 done，防部分失败时虚报），随后 router.refresh 重查 getPoolCounts——
// 还剩手审录像则板块继续显示（总数自动缩为需手审数），没有则整块消失（组件 total<=0 渲 null）。
// 桌面 #review_entry 与移动端 #review_entry_top 是同组件两处挂载（CSS 按断点显隐），
// 处理中状态经 window 事件互相同步，避免一个在转另一个还能点。
//
// 2026-11-10 张老师要求：管理员停在首页不必手动刷新——组件恒挂载（page.tsx 管理员登录态
// 无条件渲染，初值 0 也挂），客户端每 60s（+标签页回到前台时）拉 /api/admin/pending-count
// 校准 exempt/need 分池计数：有新待审自动出现、清零自动消失。轮询器模块级单例，
// 桌面/移动两副本只发一个请求；接口 401/403/5xx 时保持上次值不闪零（同后台 PendingCounts 口径）。
//
// 2026-12-14 张老师需求：一键过改分批滚动——免核定池按 40 条/批（BATCH_SIZE 常量）
// 逐批过审，批批带 limit+deferHomeRefresh：每批完成即更新待审数字（本地 setCounts
// + SYNC_EVENT 同步两副本），全部审完（服务端整池清空的最后一批）才收口刷首页缓存。
// 原整池一单在 100+ 条时单请求可达数分钟，经常超时/中断审不完。
//
// 2026-12-17 张老师需求：收口升级「先算后换」——服务端收口后 SWR 标脏（条目不废弃，
// 其他用户请求零阻塞）+ 后台串行重算首页**全部板块**（头条/新闻/新兵/录像流/热门/
// 稀有/站点统计）并原子换新缓存；本组件收口批拿到 homeRefreshSeq 后轮询
// /api/admin/home-recompute-status，done ≥ seq（全板块换新完成）才 router.refresh
// ——一次刷新全板块即所见即所得，且期间不拖慢任何访客请求。

"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { postOp } from "@/components/admin/AdminAction";
import { toast } from "@/components/Toast";
import { VIDEO_STATUS } from "@/lib/config";
import { useT } from "./LocaleProvider";

/** 任意副本进入处理中 → 广播给全部副本一起禁用 */
const BUSY_EVENT = "review-entry-busy";
/** 分池计数广播事件名（轮询器 → 全部副本） */
const SYNC_EVENT = "review-entry-counts";
/** 轮询间隔：与后台外壳校准口径一致（60s） */
const POLL_MS = 60_000;

/** 分池计数轮询（模块级单例 + 副本引用计数：全部副本卸载即停表，
 *  管理员客户端导航离开首页后不留孤儿定时器） */
let polling = false;
let pollTimer = 0;
let visHandler: (() => void) | null = null;
let mounted = 0;

/** 等待服务端首页全板块「先算后换」重算完成（2026-12-17 张老师需求）：
 *  整池清空的收口批回传 homeRefreshSeq（收口序号），这里轮询水位接口直到
 *  done ≥ seq（后台串行重算头条/新闻/录像/热门/稀有/站点统计等全部板块并
 *  原子换新缓存）才返回，随后 router.refresh 拿到的全部板块都是新值。
 *  刷新早了会吃到 SWR 旧值（2026-11-09 判例：一键过后新闻流不更新的同根因）。
 *  30s 兜底超时直接返回——重算期间访客零阻塞（stale 即返），最坏也只是
 *  刷新时个别板块短暂旧值，由 5 分钟 TTL / preheat 自驱预热兜底。 */
async function waitHomeRecompute(seq: number, timeoutMs = 30_000): Promise<void> {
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

function ensurePolling() {
  if (polling) return;
  polling = true;
  const tick = async () => {
    try {
      const res = await fetch("/api/admin/pending-count", { cache: "no-store" });
      if (!res.ok) return; // 401/403/5xx：保持上次值，不闪归零
      const d = await res.json();
      window.dispatchEvent(
        new CustomEvent(SYNC_EVENT, {
          detail: { exempt: Number(d.exempt ?? 0), need: Number(d.need ?? 0) },
        })
      );
    } catch {
      /* 离线 / 网关抖动：静默保留旧值 */
    }
  };
  pollTimer = window.setInterval(() => void tick(), POLL_MS);
  // 从别的标签页切回来立即校准一次（后台标签 setInterval 被浏览器节流）
  visHandler = () => {
    if (document.visibilityState === "visible") void tick();
  };
  document.addEventListener("visibilitychange", visHandler);
}

/** 最后一个副本卸载 → 停轮询、摘监听、复位单例（下回挂载重启） */
function releasePolling() {
  mounted -= 1;
  if (mounted > 0 || !polling) return;
  polling = false;
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = 0;
  }
  if (visHandler) {
    document.removeEventListener("visibilitychange", visHandler);
    visHandler = null;
  }
}

export function ReviewEntry({
  mobile = false,
  exempt,
  need,
}: {
  /** true = 移动端主栏副本（#review_entry_top）；false = 桌面侧栏副本（#review_entry） */
  mobile?: boolean;
  /** 免核定（可一键过）数，服务端 getPoolCounts 初值 */
  exempt: number;
  /** 需核定（只能手审）数，服务端 getPoolCounts 初值 */
  need: number;
}) {
  const t = useT();
  const router = useRouter();
  const [counts, setCounts] = useState({ exempt, need });
  /** counts 镜像（2026-12-14 分批滚动循环里读最新 need 用，闭包不滞留旧值） */
  const countsRef = useRef(counts);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    countsRef.current = counts;
  }, [counts]);

  // 服务端重渲（router.refresh → RSC 重跑）带来新初值 → 以服务端权威数为准
  // （覆盖另一副本点完后的更新，也修正部分失败时的本地乐观值）
  useEffect(() => {
    setCounts({ exempt, need });
  }, [exempt, need]);

  // 轮询校准：挂载即启动（引用计数单例），接口回传分池数 → 全副本同步显隐/计数；
  // 全部副本卸载（离开首页）即停表
  useEffect(() => {
    const onSync = (e: Event) =>
      setCounts((e as CustomEvent<{ exempt: number; need: number }>).detail);
    window.addEventListener(SYNC_EVENT, onSync);
    mounted += 1;
    ensurePolling();
    return () => {
      window.removeEventListener(SYNC_EVENT, onSync);
      releasePolling();
    };
  }, []);

  // 任一副本开始处理 → 本副本同步禁用；超时兜底广播 busy:false → 同步解禁
  useEffect(() => {
    const onBusy = (e: Event) =>
      setBusy((e as CustomEvent<{ busy?: boolean } | undefined>).detail?.busy ?? true);
    window.addEventListener(BUSY_EVENT, onBusy);
    return () => window.removeEventListener(BUSY_EVENT, onBusy);
  }, []);

  const total = counts.exempt + counts.need;
  if (total <= 0) return null;

  /** 一键过分批大小（2026-12-14 张老师需求）：免核定池按 40 条/批滚动过审——
   *  每批一次短请求（数秒级），批完成即更新首页待审数字；整池清空的最后一批由
   *  服务端收口刷首页缓存（「所有录像全部审完之后再刷缓存」）。原 ids=["all"]
   *  整池一单，100+ 条时单请求可达数分钟，经常超时/中断审不完。想改 20 条/批
   *  只调这一个常量。 */
  const BATCH_SIZE = 40;

  const approveAll = async () => {
    if (busy || counts.exempt <= 0) return;
    setBusy(true);
    window.dispatchEvent(new CustomEvent(BUSY_EVENT));
    // 超时兜底（沿用 2026-11-29 口径，改按批估算）：单批 40 条约数秒，按 30s/批估，
    // 上限 10 分钟。单批请求挂住（网关断连/网络抖动）时到期复位 busy——服务端可能
    // 已过审成功，不能让用户误以为没过而重复提交。
    const timeoutMs = Math.min(600_000, Math.max(60_000, Math.ceil(counts.exempt / BATCH_SIZE) * 30_000));
    const timer = window.setTimeout(() => {
      // 广播复位：另一副本（桌面/移动）经 BUSY_EVENT 也在转圈，必须一并解掉
      window.dispatchEvent(new CustomEvent(BUSY_EVENT, { detail: { busy: false } }));
      setBusy(false);
      toast("处理超时，服务端可能仍在过审——请稍后刷新页面核实", "error", 4000);
    }, timeoutMs);
    let totalDone = 0;
    let totalCong = 0;
    let remain = counts.exempt;
    // 全板块重算收口序号（2026-12-17 张老师需求）：整池清空的最后一批服务端收口时回传，
    // 非收口批为 undefined——取最后出现的值（理论上只有最后一批带）
    let homeSeq = 0;
    // 逐批滚动（2026-12-14 张老师需求）：每批完成立即更新待审数字并同步桌面/移动
    // 两副本（SYNC_EVENT）；全部审完（remain=0）后收口刷首页缓存。
    while (remain > 0) {
      const res = await postOp("video.batchReview", {
        ids: ["all"],
        pool: "exempt",
        status: VIDEO_STATUS.REVIEWED,
        limit: BATCH_SIZE,
        deferHomeRefresh: true,
      });
      if (!res.ok) {
        toast(res.error ?? "操作失败", "error");
        break;
      }
      totalDone += res.done ?? 0;
      totalCong += res.congrats ?? 0;
      if (res.homeRefreshSeq) homeSeq = Number(res.homeRefreshSeq);
      // 服务端权威剩余数（分批请求每批回传）；无 remaining（异常回包）按本地扣减兜底
      remain = res.remaining ?? Math.max(0, remain - (res.done ?? BATCH_SIZE));
      const next = { exempt: remain, need: countsRef.current.need };
      setCounts(next);
      window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: next }));
      if ((res.done ?? 0) === 0) break; // 本批一条没过成（全失败/池被并发清走）→ 停，防死循环
    }
    window.clearTimeout(timer);
    // 无论成败都复位 busy（2026-11-29 张老师报「没点却显示处理中」）：广播给全部副本
    // 一并解禁——busy 只表示「请求在途」，不该跨越整个滚动循环之外。
    window.dispatchEvent(new CustomEvent(BUSY_EVENT, { detail: { busy: false } }));
    setBusy(false);
    if (totalDone > 0) {
      // SUB 大关祝贺评论条数（2026-12-09）：服务端按批回传，这里汇总实际新发条数
      toast(`${t("已通过{n}个录像", { n: totalDone })}${totalCong > 0 ? t("，祝贺评论{m}条", { m: totalCong }) : ""}`, "success", totalCong > 0 ? 3600 : 2400);
      // 本地先收敛（免核定=剩余数），router.refresh 用服务端权威数校正
      setCounts((c) => ({ ...c, exempt: remain }));
      // 全板块重算收口（2026-12-17 张老师需求）：先提示更新中，等服务端后台把首页
      // 全部板块重算换新（水位 done ≥ 收口序号）后再刷新——一次刷新全板块即所见即所得；
      // 无收口序号（部分失败/中途停手未清空整池）保持原行为立即刷新。
      if (homeSeq > 0) {
        toast(t("首页板块更新中…"), "info");
        await waitHomeRecompute(homeSeq);
      }
      router.refresh();
    }
  };

  return (
    <div id={mobile ? "review_entry_top" : "review_entry"}>
      <span className="n">
        <b>{total}</b> {t("部录像待审核")}</span>
      {counts.exempt > 0 && (
        <button type="button" className="go go--ok" disabled={busy} onClick={approveAll}>
          {busy && <span className="rv_spin" aria-hidden="true" />}
          {busy ? t("处理中") : t("一键过")}
        </button>
      )}
      {counts.need > 0 && (
        <Link className="go go--need" href="/admin/review?status=10&pool=need">
          {t("需手审")}</Link>
      )}
    </div>
  );
}
