// 待审/屏蔽录像本人自助删除按钮。
// 仅在「本人查看自己待审或已屏蔽的录像详情页」渲染（页面侧判定），下载按钮旁红色小按钮。
// 点击 → 站内浮窗二次确认 → POST /api/video/self-delete → 成功跳回个人主页录像版块。
// 服务端权限铁闸：仅录像主人本人 + status=10/0 可删（见 api/video/self-delete）。

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { confirmDialog } from "./Confirm";
import { toast } from "@/components/Toast";
import { useLocale, useT } from "./LocaleProvider";

export function VideoSelfDeleteButton({ videoId, userId }: { videoId: number; userId: number }) {
  const router = useRouter();
  const t = useT();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);

  async function onDelete() {
    if (
      !(await confirmDialog({
        title: t("删除录像"),
        // 标点按语言：en 用半角（段内文案已走 t，段尾问号/句号 JSX 硬编码须跟语言走）
        message: (
          <>
            {t("确认彻底删除录像")} <em>#{videoId}</em>
            {locale === "en" ? "?" : "？"}
            {"\n"}
            {t("删除后该录像及其全部评论、相关动态将一并消失，")}
            <em>{t("不可恢复")}</em>
            {locale === "en" ? "." : "。"}
          </>
        ),
        confirmText: t("删除"),
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      const res = await fetch("/api/video/self-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: videoId }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) {
        toast(data.error ?? t("删除失败，请稍后再试"), "error", 5000);
        setBusy(false);
        return;
      }
      // 删除成功：跳回个人主页录像版块（待审/屏蔽盘已随之消失）
      router.push(`/user/${userId}#user_videos`);
    } catch {
      toast(t("网络错误，请重试"), "error", 5000);
      setBusy(false);
    }
  }

  return (
    <button type="button" className="button danger" disabled={busy} onClick={onDelete}>
      {busy ? t("删除中…") : t("删除")}
    </button>
  );
}
