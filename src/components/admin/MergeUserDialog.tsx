// 账户合并弹窗（2026-11-01 张老师需求；2026-12-03 交互改版）
// 把当前账户全部数据（录像/成绩/文章/评论/动态/站内信/绑定等）并入目标账户后注销源账户。
// 不可逆重操作：弹窗要求填写目标玩家 ID；点「确认合并」后本弹窗先消失、再独立弹二次
// 确认（张老师定：不能两弹窗叠着，旧实现确认框被 portal 弹窗压住只能点取消才看见）。
// 业务规则（服务端 ops.ts user.merge）：源=管理员账号拒绝、目标=封禁/无凭据拒绝、
// 成绩六池取优合并、源行清零防双计、名次/STNB/纪录链/录像计数按口径重算。

"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { postOp } from "./AdminAction";
import { toast } from "@/components/Toast";
import { confirmDialog } from "@/components/Confirm";

// 弹层 createPortal 挂 body（同 BanUserDialog：表格 td 内 fixed 会被 iOS Safari
// 的滚动容器当相对定位并被 .admin_card 裁剪，2026-12-01）

export function MergeUserDialog({
  userId,
  name,
  sm = true,
}: {
  userId: number;
  name: string;
  sm?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [syncCred, setSyncCred] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const tid = parseInt(targetId.trim(), 10);
    if (!Number.isInteger(tid) || tid <= 0) {
      toast("请填写有效的目标玩家 ID");
      return;
    }
    if (tid === userId) {
      toast("目标账户不能是当前账户自己");
      return;
    }
    // 交互口径（2026-12-03 张老师定）：点「确认合并」后本弹窗先消失，再独立弹二次
    // 确认——两弹窗同 z-index(9999) 时 portal 弹窗压住确认框的旧问题随流程一并消除
    //（confirm_overlay 已抬到 10200 兜底）。用户取消确认则重开本弹窗，输入保留。
    setOpen(false);
    const ok = await confirmMerge(
      `⚠️ 不可逆操作：确认把「${name}」（#${userId}）的全部数据（录像、成绩、文章、评论、动态、站内信、第三方与邮箱绑定等）` +
        `合并到玩家 #${tid} 名下，随后注销「${name}」的账号？合并后源账户无法登录、无法恢复。` +
        (syncCred ? `\n已勾选「同步登录凭据」：合并后 #${tid} 将改用「${name}」的登录名与密码登录。` : "")
    );
    if (!ok) {
      setOpen(true);
      return;
    }
    setBusy(true);
    const res = await postOp("user.merge", { id: userId, targetId: tid, syncCredentials: syncCred });
    setBusy(false);
    toast(res.ok ? res.message ?? "已合并" : res.error ?? "操作失败", res.ok ? "success" : "error");
    if (res.ok) {
      setOpen(false);
      router.refresh();
    } else {
      // 失败回弹本弹窗（输入保留），管理员可改目标 ID 重试
      setOpen(true);
    }
  };

  const confirmMerge = async (message: string): Promise<boolean> =>
    confirmDialog({ title: "操作确认", message, danger: true });

  return (
    <>
      <button type="button" className={`admin_btn danger${sm ? " sm" : ""}`} onClick={() => setOpen(true)}>
        账户合并
      </button>
      {open &&
        createPortal(
          <div className="ban_overlay" onClick={() => !busy && setOpen(false)}>
            <div className="ban_dialog" onClick={(e) => e.stopPropagation()}>
              <h1>账户合并</h1>
              <p className="ban_desc">
                玩家「{name}」（#{userId}）的全部数据将并入目标账户，随后本账户注销（无法登录、不可恢复）。
              </p>

              <div className="ban_label">目标玩家 ID</div>
              <input
                className="admin_input"
                type="number"
                placeholder="填写接收数据的玩家 ID"
                value={targetId}
                disabled={busy}
                onChange={(e) => setTargetId(e.target.value)}
                style={{ width: "100%" }}
              />

              <p className="ban_hint">
                搬迁范围：录像与成绩榜、录像标识、评论、论坛主题/回复、动态、站内信、QQ/微信绑定（目标已绑同类型则该类不迁）、
                邮箱绑定（目标未绑时随迁；源登录名本身是邮箱时随迁为未验证草稿）、
                赞助记录、每日一星、扫雷历程、地盘人气。
                成绩按双方最优合并（源行清零防双计），名次 / STNB 榜 / 纪录动态 / 录像计数自动重算；
                反作弊标记与后台审计记录不随迁。
              </p>

              <label className="ban_check">
                <input type="checkbox" checked={syncCred} onChange={(e) => setSyncCred(e.target.checked)} disabled={busy} />
                <span>将登录凭据同步给目标账户（合并后目标账户改用「{name}」的登录名与密码登录；默认不勾选，仅同步数据）</span>
              </label>

              <div className="ban_ops">
                <button type="button" className="admin_btn" disabled={busy} onClick={() => setOpen(false)}>
                  取消
                </button>
                <button type="button" className="admin_btn danger" disabled={busy} onClick={submit}>
                  {busy ? "处理中…" : "确认合并"}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
