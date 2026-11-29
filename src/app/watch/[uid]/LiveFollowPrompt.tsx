"use client";

// 旁观页关注引导（2026-11-29 张老师需求）：旁观者**看完三局**后若未关注该玩家，
// 弹确认窗「是否关注 XXX？关注后，他进行练习时系统会通知你。」
//   · XXX＝姓名 + 军衔徽章图 + 彩色称号（confirm content 自定义区块）
//   · 「关注他/她」→ POST /api/follow → 按结果气泡「关注成功 / 关注失败」
//   · 「以后再说」→ 24 小时内旁观此人不弹（localStorage 按玩家 uid 记）
//
// 时机口径（张老师 2026-11-29 定）：**等玩家开始下一局时弹**——第三局刚放完正是
// 结算面板（评级+雷达+下一局倒计时）显示时，确认框压上去会挡面板；延到下一局
// 起播那一刻再弹。计数口径＝旁观者看完 3 局（进页时玩家已有的历史局不影响）。
//
// 前置：关注不再是旁观前提（同日定），未关注者能进本页，才有「旁观时未关注」态。

import { useCallback, useEffect, useRef } from "react";
import { confirmDialog } from "@/components/Confirm";
import { RankBadge } from "@/components/RankBadge";
import { toast } from "@/components/Toast";

/** 看完多少局后弹（张老师定：三局） */
export const LIVE_FOLLOW_PROMPT_AFTER = 3;
/** 「以后再说」静默时长（张老师定：24 小时） */
const SNOOZE_MS = 24 * 60 * 60 * 1000;
/** localStorage 键：按玩家 uid 分条 */
const SNOOZE_KEY = (uid: number) => `live_follow_snooze_${uid}`;

export function readSnooze(uid: number): number | null {
  try {
    const v = parseInt(localStorage.getItem(SNOOZE_KEY(uid)) ?? "", 10);
    if (!Number.isFinite(v) || v <= 0) return null;
    /* 过期即清（顺手 GC，键空间不无限涨） */
    if (Date.now() - v >= SNOOZE_MS) {
      localStorage.removeItem(SNOOZE_KEY(uid));
      return null;
    }
    return v;
  } catch {
    /* 隐私模式/脏数据：视为未静默 */
    return null;
  }
}

export function writeSnooze(uid: number) {
  try { localStorage.setItem(SNOOZE_KEY(uid), String(Date.now())); } catch { /* 隐私模式 */ }
}

/**
 * 关注请求。返回 null＝成功；否则＝给用户看的失败原因（服务端文案原样透传，
 * 与 AvatarFollowBtn 的错误气泡口径一致）。
 */
export async function requestFollow(uid: number): Promise<string | null> {
  try {
    const res = await fetch("/api/follow", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "follow", uid }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) return data.error ?? "关注失败";
    return null;
  } catch {
    return "网络错误，请重试";
  }
}

/**
 * 关注引导。父组件通过 prop `endedCount`（旁观者已看完局数）与 `nextGameStarted`
 * （玩家已开下一局）驱动——两者同时满足且未关注/未静默时弹一次。
 */
export function LiveFollowPrompt({
  uid,
  name,
  title,
  titleColor,
  sex,
  following,
  endedCount,
  nextGameStarted,
}: {
  uid: number;
  name: string;
  title: string;
  titleColor: string;
  sex: number;
  /** 观看者当前是否已关注（SSR 查出） */
  following: boolean;
  /** 旁观者已看完的局数 */
  endedCount: number;
  /** 玩家是否已开下一局（true＝起播那一刻） */
  nextGameStarted: boolean;
}) {
  const firedRef = useRef(false);
  /* 防重入：弹窗打开期间父组件轮询/重渲染不改闸 */
  const showingRef = useRef(false);

  const run = useCallback(async () => {
    if (showingRef.current) return;
    showingRef.current = true;
    firedRef.current = true;
    const he = sex ? "他" : "她";
    const ok = await confirmDialog({
      title: `是否关注${name}？`,
      /* 提示文案走标准 .confirm_desc（pre-line 灰字） */
      message: `关注后，${he}进行练习时系统会通知你。`,
      /* 性别标记 + 徽章 + 彩色称号：content 自定义区块（张老师定 xxx＝姓名+性别+
         军衔——姓名在标题；性别图标 + 军衔徽章图 + 称号在此行，排布与旁观页
         标题行「姓名 ♂ 徽章 称号」一致。title 是 string 类型（兼作 aria-label），
         性别图标放不进标题，故落此处） */
      content: (
        <div className="live_follow_rank">
          <span className={`gender ${sex ? "male" : "female"}`} title={sex ? "男" : "女"} />
          <RankBadge title={title} size={28} />
          <span className="live_follow_rank_name" style={{ color: titleColor }}>{title}</span>
        </div>
      ),
      confirmText: sex ? "关注他" : "关注她",
      cancelText: "以后再说",
      centerActions: true,
    });
    if (ok) {
      const err = await requestFollow(uid);
      if (err) toast(err, "error");
      else toast("关注成功", "success");
    } else {
      writeSnooze(uid);
    }
    showingRef.current = false;
  }, [uid, name, title, titleColor, sex]);

  useEffect(() => {
    /* 本页生命周期内只弹一次；已关注/被静默的不弹 */
    if (firedRef.current || following) return;
    /* 看完 ≥3 局 **且** 玩家已开下一局（张老师定：不在结算面板上弹） */
    if (endedCount < LIVE_FOLLOW_PROMPT_AFTER || !nextGameStarted) return;
    if (readSnooze(uid) !== null) return;
    firedRef.current = true;
    void run();
  }, [endedCount, nextGameStarted, following, run, uid]);

  return null;
}
