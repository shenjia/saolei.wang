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

"use client";

import { useEffect, useState } from "react";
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
  const [busy, setBusy] = useState(false);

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

  const approveAll = async () => {
    if (busy || counts.exempt <= 0) return;
    setBusy(true);
    window.dispatchEvent(new CustomEvent(BUSY_EVENT));
    // 超时兜底（2026-11-29）：batchReview 分批 100 条/批、批间 1s，池子大时单请求可达数分钟；
    // postOp 的 fetch 无超时，请求挂住（网关断连/网络抖动）时 busy 会永久卡死。到期按失败
    // 复位并提示刷新核实——服务端可能已过审成功，不能让用户误以为没过而重复提交。
    // 阈值按池子规模估算：每 100 条约 1s 处理 + 1s 间隔，上限 5 分钟（覆盖 5000+ 条）。
    const timeoutMs = Math.max(30_000, Math.min(300_000, Math.ceil(counts.exempt / 100) * 5_000));
    const timer = window.setTimeout(() => {
      // 广播复位：另一副本（桌面/移动）经 BUSY_EVENT 也在转圈，必须一并解掉
      window.dispatchEvent(new CustomEvent(BUSY_EVENT, { detail: { busy: false } }));
      setBusy(false);
      toast("处理超时，服务端可能仍在过审——请稍后刷新页面核实", "error", 4000);
    }, timeoutMs);
    const res = await postOp("video.batchReview", {
      ids: ["all"],
      pool: "exempt",
      status: VIDEO_STATUS.REVIEWED,
    });
    window.clearTimeout(timer);
    // 无论成败都复位 busy（2026-11-29 张老师报「没点却显示处理中」）：成功后组件实例
    // 仍活着，60s 轮询拉到新免核定录像时按钮会带着残留 busy 重新出现——显示「处理中」
    // 且禁用，只能刷新页面才能再点。busy 只应表示「请求在途」，不该跨越请求生命周期。
    setBusy(false);
    if (res.ok) {
      // SUB 大关祝贺评论条数（2026-12-09）：服务端缺省开启，这里不传参、只回显实际新发条数
      const cong = res.congrats ?? 0;
      toast(`已通过${res.done ?? counts.exempt}个录像${cong > 0 ? `，祝贺评论${cong}条` : ""}`, "success", cong > 0 ? 3600 : 2400);
      // 本地先收敛（免核定清零，剩手审则按钮只剩玫瑰红），router.refresh 用
      // 服务端权威数校正（部分失败时免核定不清零会自动回显）
      setCounts((c) => ({ ...c, exempt: 0 }));
      router.refresh();
    } else {
      toast(res.error ?? "操作失败", "error");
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
