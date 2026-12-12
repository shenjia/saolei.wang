"use client";

// 性别显示偏好上下文（2026-12-12 张老师需求：观看者维度——和军衔/称号体系同机制。
// 本人对「性别标记用什么形态」的偏好作用于全站所有玩家的性别标记渲染）
// - 服务端：layout 按登录用户 user.gender_icon 解析注入（默认 true=图标）
// - 客户端：localStorage("gender_icon") 覆盖——切换时登录用户双写（库 + localStorage，
//   其他设备按库、本设备即时生效）；未登录改本地（/account 开关需登录，机制上兼容）
// - GenderMark 按最终偏好渲染：true=legacy ♂/♀ 雪碧图；false=GG / MM 文字下标（sprite 原色 蓝/红）
//
// localStorage 读取走 useSyncExternalStore：SSR/首次 hydration 用服务端值
// （无闪烁不一致警告），此后按本地存储值重渲染；setLocalGenderIcon 切换后
// dispatchEvent 通知全部订阅者（同页所有 GenderMark 即时同步切换）。

import { createContext, useContext, useSyncExternalStore } from "react";

const LS_KEY = "gender_icon";
const LS_EVENT = "gender-icon-change";

function subscribe(cb: () => void): () => void {
  window.addEventListener(LS_EVENT, cb);
  window.addEventListener("storage", cb); // 多标签页同步
  return () => {
    window.removeEventListener(LS_EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

function getSnapshot(): string | null {
  try {
    return window.localStorage.getItem(LS_KEY);
  } catch {
    return null;
  }
}

function getServerSnapshot(): string | null {
  return null; // SSR 不读 localStorage（hydration 与服务端一致）
}

const Ctx = createContext<boolean>(true);

export function GenderPrefProvider({
  value,
  children,
}: {
  /** 观看者库内偏好（未登录 true=图标） */
  value: boolean;
  children: React.ReactNode;
}) {
  // 本地覆盖优先（"1"/"0" 之外的值忽略）；无本地值时回落服务端值（登录用户库内偏好）
  const local = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const icon = local === "1" || local === "0" ? local === "1" : value;
  return <Ctx.Provider value={icon}>{children}</Ctx.Provider>;
}

/** 当前观看者的性别显示偏好（true=图标；false=GG / MM 文字下标（sprite 原色 蓝/红）） */
export function useGenderPref(): boolean {
  return useContext(Ctx);
}

/** 客户端直改偏好（AccountGenderRow 用）：写 localStorage 并广播，全站订阅处即时生效 */
export function setLocalGenderIcon(icon: boolean): void {
  try {
    window.localStorage.setItem(LS_KEY, icon ? "1" : "0");
  } catch {
    /* 忽略存储失败 */
  }
  window.dispatchEvent(new Event(LS_EVENT));
}
