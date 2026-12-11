"use client";

// 旁观页关注引导（2026-11-29 张老师需求）：旁观者**看完三局**后若未关注该玩家，
// 弹确认窗「是否关注该玩家？」（22:2x 张老师定：标题不再带姓名）
//   · 姓名行（confirm content 自定义区块）＝玩家名 + 性别标记 + 军衔徽章图 + 军衔文字；
//     玩家名 #F2F2EA、字号与军衔相同，排在性别标记前面
//   · 「关注后……」提示文案放在姓名行下面
//   · 「关注他/她」→ POST /api/follow → 按结果气泡「关注成功 / 关注失败」
//   · 「今天不再提示」→ 24 小时内旁观此人不弹（localStorage 按玩家 uid 记）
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
import { useT, useLocale } from "@/components/LocaleProvider";
import { makeT, type TFunction } from "@/lib/i18n/core";

/** 看完多少局后弹（张老师定：三局） */
export const LIVE_FOLLOW_PROMPT_AFTER = 3;
/** 「今天不再提示」静默时长（张老师定：24 小时） */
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
export async function requestFollow(uid: number, tr: TFunction = makeT("zh")): Promise<string | null> {
  try {
    const res = await fetch("/api/follow", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "follow", uid }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) return data.error ? tr(data.error) : tr("关注失败");
    return null;
  } catch {
    return tr("网络错误，请重试");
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
  titleAbbr,
  titleColor,
  sex,
  following,
  endedCount,
  nextGameStarted,
  onFollowed,
}: {
  uid: number;
  /** 玩家显示名（2026-12-10 英文站由调用方传英文名；中文站中文名） */
  name: string;
  /** 中文军衔名——RankBadge 按它取图，不要传缩写 */
  title: string;
  /** 军衔显示名（2026-12-10 英文站＝缩写 PV1/MAJ…）；缺省回落 title */
  titleAbbr?: string;
  titleColor: string;
  sex: number;
  /** 观看者当前是否已关注（SSR 查出） */
  following: boolean;
  /** 旁观者已看完的局数 */
  endedCount: number;
  /** 玩家是否已开下一局（true＝起播那一刻） */
  nextGameStarted: boolean;
  /** 关注成功回调（2026-11-30 张老师报：弹窗点了「关注他」已成功，玩家退出练习后
   *  引导页仍显示「+关注他」——此前成功结果只弹气泡不通知父组件，父组件的
   *  following 是 SSR 一次性快照，稍后挂载的引导页按钮按过期值初始化） */
  onFollowed?: () => void;
}) {
  const firedRef = useRef(false);
  /* 防重入：弹窗打开期间父组件轮询/重渲染不改闸 */
  const showingRef = useRef(false);

  const t = useT();
  const isEn = useLocale() === "en";
  const run = useCallback(async () => {
    if (showingRef.current) return;
    showingRef.current = true;
    firedRef.current = true;
    const tr: TFunction = makeT(isEn ? "en" : "zh");
    const he = sex ? tr("他") : tr("她");
    const ok = await confirmDialog({
      /* 标题固定文案（22:2x 张老师定）：姓名移入下方姓名行 */
      title: tr("是否关注该玩家？"),
      /* title 是 string 类型（兼作 aria-label）放不了 JSX——姓名行 + 提示文案
         整体落 content 自定义区块（22:2x 张老师定：文案在姓名下面，故不走标准
         message 槽位）。姓名行排布与旁观页标题行「姓名 ♂ 徽章 军衔」一致 */
      message: "",
      content: (
        <div className="live_follow_body">
          <div className="live_follow_rank">
            <span className="live_follow_player">{name}</span>
            <span className={`gender ${sex ? "male" : "female"}`} title={sex ? tr("男") : tr("女")} />
            {/* 中文站维持原一行（名 ♂ 徽章 军衔名）；英文站（2026-12-11 张老师定）：
                徽章+军衔全称落玩家名下一行（.live_follow_rank_sub）——全称 Second
                Lieutenant 式三词较长，与姓名同行放不下 */}
            {!isEn && (
              <span className="live_follow_rank_name" style={{ color: titleColor }}>{titleAbbr ?? title}</span>
            )}
          </div>
          {isEn && (
            <div className="live_follow_rank live_follow_rank_sub">
              <RankBadge title={title} size={28} />
              <span className="live_follow_rank_name" style={{ color: titleColor }}>{tr(title)}</span>
            </div>
          )}
          <p className="live_follow_tip">{tr("关注后，{he}进行练习时系统会通知你。", { he })}</p>
        </div>
      ),
      confirmText: sex ? tr("关注他") : tr("关注她"),
      cancelText: tr("今天不再提示"),
      centerActions: true,
      /* 英文版弹窗加宽（2026-12-11 张老师定「按钮拉长避免文字折行」）：420px 档，
         「Don't show again today」与「Follow him/him」一排放得下（wide 只对 en 生效，
         中文站 360px 档不变） */
      wide: isEn,
      /* 取消键 hover 玫瑰红（22:53 张老师定），与右下角练习提醒「今日不再提醒」同色 */
      cancelHoverRose: true,
    });
    if (ok) {
      const err = await requestFollow(uid, tr);
      if (err) toast(err, "error");
      else {
        toast(tr("关注成功"), "success");
        /* 关注成功通知父组件（2026-11-30）：父组件据此把 following 置 true，
           玩家退出练习后引导页的关注按钮/文案才是已关注态。失败不回调——
           关注态没变，父组件仍按未关注显示，弹窗本页生命周期也只弹一次 */
        onFollowed?.();
      }
    } else {
      writeSnooze(uid);
    }
    showingRef.current = false;
  }, [uid, name, title, titleAbbr, titleColor, sex, onFollowed, isEn]);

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
