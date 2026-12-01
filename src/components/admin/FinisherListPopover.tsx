"use client";

// 完赛名单弹层（2026-11-22 张老师需求）：后台比赛清单「完赛人数」可点击，
// 弹层展示完赛玩家名单——赞助按完赛名单发放，名单要能一眼核对人。
// 名单由 RSC 页面一次算齐直传（不另起接口）；0 人时数字不可点。
// 视觉复用暗玻璃弹窗（.ban_overlay/.ban_dialog，ApiKeyDialog 同款）。
//
// 2026-11-29 张老师需求改版：
//   · 标题行右上角加「复制名单」——一键把全部人名写入剪贴板，一人一行（发赞助/公示直接粘）；
//   · 名单列收窄为单列（原 column-width:130px 人多时会自动排成双列，核对不便）；
//   · 名单下加多行输入框 + 左下角「发送系统广播」——给名单内全部玩家发系统广播
//     （多行下回车=换行，不设回车发送；Ctrl/Cmd+Enter 发送）。
//   广播走 ops tournament.broadcastFinishers：只传比赛 ID + 正文，收件人服务端重算。

import { useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "@/components/Toast";
import { confirmDialog } from "@/components/Confirm";
import { postOp } from "@/components/admin/AdminAction";

// 弹层 createPortal 挂 body（同 BanUserDialog：后台页滚动容器内 fixed 在 iOS Safari
// 会被当相对定位并被 .admin_card 裁剪，2026-12-01）

export function FinisherListPopover({
  tournamentId,
  tournamentName,
  count,
  names,
  contentLimit,
}: {
  /** 比赛 ID（广播落点，服务端按它重算完赛名单） */
  tournamentId: number;
  /** 比赛全名（广播二次确认文案用） */
  tournamentName: string;
  /** 完赛人数（RSC 直传） */
  count: number;
  /** 完赛玩家中文名列表（与 count 同序；查无昵称兜底 UID） */
  names: string[];
  /** 广播正文上限（RSC 从服务端 MESSAGE_CONTENT_LIMIT 直传——@/lib/message 带 prisma，
   *  客户端组件不能 import，由页面转交保证前后端同一常量） */
  contentLimit: number;
}) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const limit = contentLimit || 200;

  if (count <= 0) return <span className="sub">0</span>;

  const copy = async () => {
    const text = names.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast(`已复制 ${names.length} 人名单到剪贴板`, "success");
    } catch {
      // 剪贴板不可用（非 https/权限拒绝）：降级 execCommand 再兜一次
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      toast(ok ? `已复制 ${names.length} 人名单到剪贴板` : "复制失败，请手动选择名单复制", ok ? "success" : "error");
    }
  };

  const sendBroadcast = async () => {
    const text = content.trim();
    if (!text) {
      toast("请先填写广播内容");
      return;
    }
    const ok = await confirmDialog({
      title: "发送系统广播",
      message: `确认给「${tournamentName}」完赛名单内的 ${count} 名玩家发送这条系统广播？\n每人收件箱会立即出现该消息，不可撤回。`,
      content: (
        <p className="finisher_bcast_preview">
          {text.length > limit ? <span style={{ color: "#f92672" }}>超出 {text.length - limit} 字，发送时将被截断：</span> : null}
          {text}
        </p>
      ),
    });
    if (!ok) return;
    setBusy(true);
    const res = await postOp("tournament.broadcastFinishers", { id: tournamentId, content: text });
    setBusy(false);
    if (res.ok) {
      toast(res.message ?? "发送成功", "success");
      setContent("");
      setOpen(false);
    } else {
      toast(res.error ?? "发送失败", "error");
    }
  };

  return (
    <>
      <button
        type="button"
        className="link"
        style={{ cursor: "pointer" }}
        title="点击查看完赛名单"
        onClick={() => setOpen(true)}
      >
        {count}
      </button>
      {open &&
        createPortal(
          <div className="ban_overlay" onClick={() => !busy && setOpen(false)}>
            <div className="ban_dialog finisher_dialog" onClick={(e) => e.stopPropagation()}>
              <div className="finisher_head">
                <h1>完赛名单（{count} 人）</h1>
                <button type="button" className="admin_btn sm" onClick={copy} disabled={busy} title="复制全部人名，一人一行">
                  复制名单
                </button>
              </div>
              <p className="ban_desc">所有级别录像数量都满足要求、无任何保底成绩的玩家。</p>
              <ul className="finisher_list">
                {names.map((n, i) => (
                  <li key={`${i}-${n}`}>{n}</li>
                ))}
              </ul>
              <div className="finisher_bcast">
                {/* 多行输入（2026-11-29 张老师：输入框改多行）。回车=换行，不再「回车即发送」
                    ——多行下回车发送会和换行冲突，发送只走下方按钮 */}
                <textarea
                  className="admin_textarea finisher_input"
                  rows={3}
                  placeholder={`输入广播内容（最多 ${limit} 字），发送给名单内全部 ${count} 人`}
                  maxLength={limit}
                  value={content}
                  disabled={busy}
                  autoFocus
                  onChange={(e) => setContent(e.target.value)}
                  onKeyDown={(e) => {
                    // 多行下回车=换行；Ctrl/Cmd+Enter 快捷发送，中文输入法组字中的回车不触发
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) void sendBroadcast();
                  }}
                />
                <div className="ban_ops finisher_ops">
                  <button
                    type="button"
                    className="admin_btn primary"
                    disabled={busy}
                    onClick={() => void sendBroadcast()}
                  >
                    {busy ? "发送中…" : "发送系统广播"}
                  </button>
                  <span className="finisher_opsspacer" />
                  <button type="button" className="admin_btn" onClick={() => setOpen(false)} disabled={busy}>
                    关闭
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
