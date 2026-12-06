"use client";

// 赞助登记表单（2026-10-30 后台赞助管理）
// 上半区：玩家 ID（可选，输 ID 自动识别玩家并回显在输入框下方）+ 金额（元）+ 提交。
// 不输 ID = 匿名赞助（user=0）。提交走统一 /api/admin/action（donate.add）。
// 编辑模式（2026-10-30 张老师）：清单行「编辑」按钮派发 sl-donate-edit 事件回填，
// 提交改走 donate.edit；取消恢复登记态。
//
// 连续登记（2026-12-06 张老师需求「方便登记多笔」）：提交成功后**玩家 ID 与金额都保留**
// （与 2026-10-30「日期保留」同口径——同一赞助者分多笔到账时不必重填）。
// 防手滑：与上一笔「同人同金额」完全一致时弹确认再提交——服务端每笔实名赞助都会给本人
// 发系统通知，重复登记＝账面多一笔 + 赞助者收到两条通知。

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/Toast";
import { confirmDialog } from "@/components/Confirm";

interface LookupUser {
  id: number;
  chineseName: string;
  englishName: string;
  sex: number;
  banned: boolean;
  title: string;
}

/** 编辑模式状态（清单行回填用） */
interface EditingDonate {
  id: number;
  /** 原赞助者 uid（0=匿名） */
  user: number;
  /** 原金额（分） */
  amount: number;
}

export function DonateForm() {
  const router = useRouter();
  // 登记日期（2026-10-30 张老师）：默认今天，可回填历史到账；sv-SE locale 输出 YYYY-MM-DD
  const today = new Date().toLocaleDateString("sv-SE");
  const [idText, setIdText] = useState("");
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [lookup, setLookup] = useState<{ loading: boolean; user: LookupUser | null; notFound: boolean }>({
    loading: false,
    user: null,
    notFound: false,
  });
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 金额输入框：登记成功后把焦点交回这里并全选，连续录入时直接改数字回车即可（手不离键盘）
  const amountRef = useRef<HTMLInputElement | null>(null);
  // 编辑模式（null=登记态）；回填由清单行的 sl-donate-edit 事件触发
  const [editing, setEditing] = useState<EditingDonate | null>(null);
  // 最近一次成功登记的「玩家 ID + 金额」（登记态专用，不参与渲染）：
  // 下次提交若与之完全一致＝可能是手滑重复，弹确认再发。金额按分比较（"100" 与 "100.00" 视为相同）
  const lastAddedRef = useRef<{ idText: string; cents: number } | null>(null);

  /** 元字符串 → 分（与服务端口径一致：去逗号/空格，四舍五入到分）；非法返回 NaN */
  const toCents = (s: string): number => Math.round(parseFloat(s.replace(/[,，\s]/g, "")) * 100);

  // 监听清单行「编辑」：回填记录（日期按东八区 Y-m-d、金额分→元字符串）
  useEffect(() => {
    const onEdit = (e: Event) => {
      const d = (e as CustomEvent).detail as { id: number; user: number; amount: number; createTime: number };
      if (!d || typeof d.id !== "number") return;
      setEditing({ id: d.id, user: d.user, amount: d.amount });
      lastAddedRef.current = null; // 进入编辑态：重复登记参照作废
      setIdText(d.user > 0 ? String(d.user) : "");
      setDate(new Date((d.createTime + 8 * 3600) * 1000).toISOString().slice(0, 10));
      setAmount(String(d.amount / 100));
      window.scrollTo({ top: 0, behavior: "smooth" });
    };
    window.addEventListener("sl-donate-edit", onEdit);
    return () => window.removeEventListener("sl-donate-edit", onEdit);
  }, []);

  // ID 输入防抖识别（400ms）；清空立即复位为匿名态
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const trimmed = idText.trim();
    if (!trimmed) {
      setLookup({ loading: false, user: null, notFound: false });
      return;
    }
    setLookup((s) => ({ ...s, loading: true }));
    timer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/user-lookup?id=${encodeURIComponent(trimmed)}`);
        const data = (await res.json()) as { ok: boolean; found?: boolean; user?: LookupUser };
        setLookup({ loading: false, user: data.found ? data.user ?? null : null, notFound: !data.found });
      } catch {
        setLookup({ loading: false, user: null, notFound: false });
      }
    }, 400);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [idText]);

  const canSubmit =
    !busy &&
    !!amount.trim() &&
    !lookup.loading &&
    (!idText.trim() || (!!lookup.user && !lookup.notFound));

  /** 退出编辑态回登记态：清空输入与重复登记参照 */
  const cancelEdit = () => {
    setEditing(null);
    setIdText("");
    setAmount("");
    setLookup({ loading: false, user: null, notFound: false });
    lastAddedRef.current = null;
  };

  const submit = async () => {
    // 防手滑重复登记（仅登记态）：与上一笔「同人同金额」完全一致 → 先确认
    if (!editing) {
      const last = lastAddedRef.current;
      const idNow = idText.trim();
      const centsNow = toCents(amount.trim());
      if (last && last.idText === idNow && last.cents === centsNow) {
        const who = lookup.user ? `${lookup.user.chineseName}（#${lookup.user.id}）` : "匿名雷友";
        const ok = await confirmDialog({
          title: "确认重复登记？",
          message: `上一笔刚登记了 ${who} ¥${(centsNow / 100).toFixed(2)}，与本次完全相同。\n确认是另一笔到账（不是手滑重复）？确认后会再记一笔${lookup.user ? "，并再给本人发一条通知" : ""}。`,
        });
        if (!ok) return;
      }
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editing
            ? { op: "donate.edit", id: editing.id, idText: idText.trim(), date, amount: amount.trim() }
            : { op: "donate.add", id: idText.trim(), date, amount: amount.trim() }
        ),
      });
      const data = (await res.json()) as { ok: boolean; message?: string; error?: string };
      toast(data.ok ? data.message ?? "已登记" : data.error ?? "登记失败", data.ok ? "success" : "error");
      if (data.ok) {
        if (editing) {
          // 编辑完成退出编辑态：清空回登记态
          cancelEdit();
        } else {
          // 登记成功：日期/玩家 ID/金额全部保留（2026-10-30 日期 + 2026-12-06 ID、金额），
          // 方便同一赞助者连续登记多笔；记下本笔用于下次同人同金额的重复确认
          lastAddedRef.current = { idText: idText.trim(), cents: toCents(amount.trim()) };
          // 焦点交回金额框并全选：连续录入直接敲下一笔的数字
          requestAnimationFrame(() => {
            amountRef.current?.focus();
            amountRef.current?.select();
          });
        }
        router.refresh();
      }
    } catch {
      toast("网络错误，请重试", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="donate_form"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) void submit();
      }}
    >
      {/* 编辑模式提示条：显示正在改的记录，可取消回到登记态 */}
      {editing && (
        <div className="donate_lookup" style={{ color: "#e6b422" }}>
          正在编辑赞助记录 #{editing.id}（原 {editing.user > 0 ? `#${editing.user}` : "匿名"} ¥
          {(editing.amount / 100).toFixed(2)}；ID 留空 = 改为匿名）{" "}
          <button type="button" className="admin_btn sm" onClick={cancelEdit}>
            取消编辑
          </button>
        </div>
      )}

      {/* 日期放最左（2026-10-30 张老师） */}
      <label>
        日期
        <input
          className="admin_input"
          type="date"
          max={today}
          value={date}
          onChange={(e) => setDate(e.target.value)}
          style={{ width: 150 }}
        />
      </label>
      <label>
        玩家 ID
        <input
          className="admin_input"
          type="text"
          inputMode="numeric"
          placeholder="留空 = 匿名赞助"
          value={idText}
          onChange={(e) => setIdText(e.target.value.replace(/[^\d]/g, ""))}
          style={{ width: 140 }}
        />
      </label>
      <label>
        金额（元）
        <input
          ref={amountRef}
          className="admin_input"
          type="text"
          inputMode="decimal"
          placeholder="如 100 或 27.7"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          style={{ width: 140 }}
        />
      </label>
      <button type="submit" className="admin_btn primary" disabled={!canSubmit}>
        {busy ? "提交中…" : editing ? "保存修改" : "登记赞助"}
      </button>

      {/* 识别结果回显（输入框下方） */}
      <div className="donate_lookup">
        {lookup.loading && <span className="sub">识别中…</span>}
        {!lookup.loading && lookup.notFound && (
          <span className="admin_tag bad">#{idText.trim()} 不存在，请核对（或留空按匿名登记）</span>
        )}
        {!lookup.loading && lookup.user && (
          <span>
            <span className="admin_tag ok">#{lookup.user.id}</span>{" "}
            <b style={{ color: "#f8f8f2" }}>{lookup.user.chineseName}</b>
            {lookup.user.englishName ? <span className="sub"> {lookup.user.englishName}</span> : null}{" "}
            <span style={{ color: "#a6e22e" }}>{lookup.user.title}</span>
            {lookup.user.banned ? <span className="admin_tag warn"> 已封禁</span> : null}
          </span>
        )}
        {!lookup.loading && !lookup.user && !lookup.notFound && idText.trim() === "" && (
          <span className="sub">未填写 ID，将按匿名赞助登记</span>
        )}
      </div>
    </form>
  );
}
