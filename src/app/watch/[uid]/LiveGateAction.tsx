"use client";

// 旁观观看页「XXX没有在练习」引导态的关注区（2026-11-27 张老师定）：
// 关注按钮（AvatarFollowBtn 真实关注状态）+ 引导文案——
// 未关注：「关注他，当他练习系统会自动通知你」
// 已关注（含刚点击关注的即时切换）：「他开始练习时，系统会自动通知你」
//
// 2026-11-29 张老师定「旁观不应该要求关注，关注只决定是否推送通知」：原「未关注
// 进不了观看页」的闸撤销后，本组件只在**玩家停止练习**的引导页出现（LiveWatch）。
// 初始关注态由 SSR 查出经 following 传入——未关注的观众进得来，按钮必须显示真实态。
//
// AvatarFollowBtn 的按钮 click 有 stopPropagation（React 合成事件不出组件），
// 外层文案跟随态改用原生捕获监听（capture 阶段先于 React 合成处理）+ 按钮文本
// 轮询兜底（act() 成功后按钮文本变「✓已关注」）。

import { useEffect, useRef, useState } from "react";
import { AvatarFollowBtn } from "@/components/AvatarFollowBtn";
import { useT } from "@/components/LocaleProvider";

export function LiveGateAction({
  uid,
  sex,
  loggedIn,
  following,
}: {
  uid: number;
  sex: number;
  loggedIn: boolean;
  /** 观看者当前是否已关注该玩家（服务端查出；关注不再是旁观前提，态要如实显示） */
  following: boolean;
}) {
  const [isFollowing, setIsFollowing] = useState(following);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const pollRef = useRef<number | null>(null);
  const t = useT();
  const he = sex ? t("他") : t("她");

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    /* 捕获阶段监听按钮 click：立即翻转 UI（乐观）；失败由文本轮询纠正——
       act() 失败时按钮文本不变，轮询 2 秒内校回 */
    const onClick = (e: MouseEvent) => {
      const btn = (e.target as Element).closest("button");
      if (btn && !btn.disabled && loggedIn) setIsFollowing((v) => !v);
    };
    wrap.addEventListener("click", onClick, true);
    /* 文本轮询兜底：act() 完成后（成功/失败均已定型）按按钮真实文本校准 */
    pollRef.current = window.setInterval(() => {
      const btn = wrap.querySelector("button.fol_btn");
      if (!btn) return;
      setIsFollowing(btn.classList.contains("is_fol"));
    }, 800);
    return () => {
      wrap.removeEventListener("click", onClick, true);
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    };
  }, [loggedIn]);
  useEffect(() => { setIsFollowing(following); }, [following]);

  return (
    <div className="live_gate_action" ref={wrapRef}>
      <AvatarFollowBtn uid={uid} sex={sex} loggedIn={loggedIn} following={following} />
      <span className="live_gate_tip">
        {isFollowing ? t("{he}开始练习时，系统会自动通知你", { he }) : t("关注{he}，当{he}练习系统会自动通知你", { he })}
      </span>
    </div>
  );
}
