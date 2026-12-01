"use client";

// key 列表行内「编辑 / 轮转」操作（2026-12-02 张老师需求）
// 编辑：弹层表单改合作方名称与备注（不动 key 本体）；
// 轮转：二次确认后重签明文，复用 ApiKeyDialog 展示（与签发体验一致，
// 新明文唯一一次显示，从服务端 message 里剥 sk-，剥不出降级弹全文）。
// 弹层 createPortal 挂 body（2026-12-01 铁律，同 ApiKeyDialog/BanUserDialog）。

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { postOp } from "./AdminAction";
import { ApiKeyDialog } from "./ApiKeyDialog";
import { confirmDialog } from "@/components/Confirm";
import { toast } from "@/components/Toast";

export function ApiKeyRowActions({ id, name, note }: { id: number; name: string; note: string }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name, note });
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [issued, setIssued] = useState<{ name: string; key: string } | null>(null);

  const save = async () => {
    if (!form.name.trim()) {
      toast("合作方名称不能为空", "error");
      return;
    }
    setSaving(true);
    const res = await postOp("apikey.update", { id, name: form.name.trim(), note: form.note.trim() });
    setSaving(false);
    if (!res.ok) {
      toast(res.error ?? "操作失败", "error");
      return;
    }
    toast(res.message ?? "操作成功", "success");
    setEditing(false);
    router.refresh();
  };

  const rotate = async () => {
    if (
      !(await confirmDialog({
        title: "轮转确认",
        message: `确定轮转「${name}」的 key（#${id}）吗？\n\n旧 key 立即（最迟 30 秒）作废，对方更新前所有 API 调用返回 401；新明文只显示一次，请当场复制发给对方。`,
        danger: true,
      }))
    )
      return;
    setRotating(true);
    const res = await postOp("apikey.rotate", { id });
    setRotating(false);
    if (!res.ok) {
      toast(res.error ?? "操作失败", "error");
      return;
    }
    const m = res.message ?? "";
    const match = m.match(/sk-[A-Za-z0-9_-]+/);
    setIssued({ name, key: match ? match[0] : m });
    router.refresh();
  };

  return (
    <>
      <button
        type="button"
        className="admin_btn sm"
        onClick={() => {
          setForm({ name, note });
          setEditing(true);
        }}
      >
        编辑
      </button>{" "}
      <button type="button" className="admin_btn sm" disabled={rotating} onClick={rotate}>
        {rotating ? "…" : "轮转"}
      </button>
      {editing &&
        createPortal(
          <div className="ban_overlay" style={{ cursor: "default" }} onClick={() => setEditing(false)}>
            <div className="ban_dialog" onClick={(e) => e.stopPropagation()}>
              <h1>编辑 key（#{id}）</h1>
              <p className="ban_desc">修改合作方名称与备注；key 本体与调用方凭据不受影响。</p>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, color: "#939387" }}>
                合作方名称
                <input
                  className="admin_input"
                  maxLength={50}
                  value={form.name}
                  onChange={(e) => setForm((v) => ({ ...v, name: e.target.value }))}
                />
              </label>
              <label
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  marginTop: 10,
                  fontSize: 13,
                  color: "#939387",
                }}
              >
                备注
                <input
                  className="admin_input wide"
                  maxLength={200}
                  placeholder="用途 / 联系方式（可选）"
                  value={form.note}
                  onChange={(e) => setForm((v) => ({ ...v, note: e.target.value }))}
                />
              </label>
              <div className="ban_ops">
                <button type="button" className="admin_btn" onClick={() => setEditing(false)}>
                  取消
                </button>
                <button type="button" className="admin_btn primary" disabled={saving} onClick={save}>
                  {saving ? "保存中…" : "保存"}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
      {issued && (
        <ApiKeyDialog name={issued.name} keyText={issued.key} title="API key 已轮转" onClose={() => setIssued(null)} />
      )}
    </>
  );
}
