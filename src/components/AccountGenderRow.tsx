"use client";

// 账户设置「性别」行（2026-12-12 张老师需求）：当前性别标记 + 行尾「使用图标」滑块开关
// （样式复用行内开关 acct_gsw 同款）。偏好是观看者维度——军衔/称号体系同机制：
// 切换先 setLocalGenderIcon 广播（本页全站所有性别标记即时换形态），登录用户再
// POST /api/account/gender-icon 写库（user.gender_icon，其他设备随库生效），失败回弹。
// 关=全站性别标记换 GG / MM 文字下标（sprite 原色 蓝/红）（.gender_txt，同录像 NF 小标语言）。

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "./Toast";
import { useT, useLocale } from "./LocaleProvider";
import { translateServerMessage } from "@/lib/i18n/core";
import { GenderMark } from "./GenderMark";
import { setLocalGenderIcon } from "./GenderPrefProvider";

export function AccountGenderRow({
  sex,
  initialIcon,
}: {
  sex: number;
  /** user.gender_icon 初始值（观看者库内偏好，默认 true=图标） */
  initialIcon: boolean;
}) {
  const [icon, setIcon] = useState(initialIcon);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const t = useT();
  // 服务端报错文案是中文模板，英文站显示前经 translateServerMessage 译出（同行内开关做法）
  const locale = useLocale();
  const srv = (msg: string) => translateServerMessage(locale, msg);

  const toggle = async () => {
    if (busy) return;
    const next = !icon;
    setBusy(true);
    setIcon(next);
    setLocalGenderIcon(next); // 本地即时广播：本页全部 GenderMark 同步换形态
    try {
      const res = await fetch("/api/account/gender-icon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ icon: next }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) {
        setIcon(!next);
        setLocalGenderIcon(!next); // 失败回弹
        toast(data.error ? srv(data.error) : t("保存失败，请重试"), "error");
      } else {
        toast(t(next ? "已开启「{name}」" : "已关闭「{name}」", { name: t("使用图标") }), "success");
        // 写库成功后同步客户端路由缓存：否则切筛选页再切回来，
        // /account 的 RSC 缓存仍是旧 genderIcon，开关会显示回滚前的旧状态
        //（Client Router Cache 不自动失效，须显式 refresh——同 LoginPanel/Comments 做法）
        router.refresh();
      }
    } catch {
      setIcon(!next);
      setLocalGenderIcon(!next);
      toast(t("网络错误，请重试"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="acct_vis_cell acct_gender_cell">
      <GenderMark sex={sex} size="big" />
      <label className="acct_gsw acct_row_gsw">
        <input type="checkbox" checked={icon} disabled={busy} onChange={() => void toggle()} />
        <span className="track" />
        <span className="txt">{t("使用图标")}</span>
      </label>
    </div>
  );
}
