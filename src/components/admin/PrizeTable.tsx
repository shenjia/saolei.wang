"use client";

// 奖金分配表（2026-11-30 张老师需求）：后台奖金管理页主体，客户端组件。
//
// 前瞻百人（张老师 2026-11-30：比赛可能突破百人）的三条取舍：
// ① 全量本地状态、不逐键请求——单元格**失焦/回车**才保存一格；按 Enter 跳到下一行同列；
// ② **粘贴整列**：从 Excel 复制一列金额，点首格 Ctrl/Cmd+V 自动按行填入并逐格保存
//    （张老师手工统计场景的刚需，比一格一格敲快得多）；
// ③ 开关点击即存 + 乐观更新，失败回滚；一键填写先确认（会覆盖名次/完赛两列）。
//
// 服务端校验是唯一真值：每次保存都经 op 落库，本地只做输入合法性预判（非负数字）。

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "@/components/Toast";
import { confirmDialog } from "@/components/Confirm";
import { postOp } from "@/components/admin/AdminAction";
import { AvatarCell } from "@/components/Cells";
import { TourCalcTip } from "@/components/tournament/TourCalcTip";
import { fmtTourScoreMode, type TourMetricKey } from "@/lib/tour-metric";

export interface PrizeUser {
  uid: number;
  name: string;
  englishName: string;
  sex: number;
}

export interface PrizeColumn {
  key: string;
  name: string;
  builtin: boolean;
}

export interface PrizeRow {
  uid: number;
  rank: number;
  amounts: Record<string, number>;
  paid: boolean;
  /** 发放时刻（Unix 秒，服务端 setPaid 落库） */
  paidTime?: number;
  /** 成绩列（读快照现场附带）：time=score 域总分，calc=计算过程明细 */
  time?: number;
  calc?: { lv: string; n: number; real: number; fill: number; floorScore: number }[] | null;
}

const cellId = (uid: number, key: string) => `${uid}:${key}`;

/** 金额显示：整数不带小数，否则两位小数（7.81 / 160） */
function fmtAmt(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

/** 发放时刻显示：Unix 秒 → 北京时间 "YYYY-MM-DD HH:mm"（同清单页口径，UTC+8 固定偏移） */
function fmtPaidTime(sec: number): string {
  const d = new Date((sec + 8 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function PrizeTable({
  tournamentId,
  prizeTotal,
  hasPlan,
  metric,
  scoreMode = "",
  initialColumns,
  initialRows,
  users,
  contentLimit,
}: {
  tournamentId: number;
  prizeTotal: number;
  hasPlan: boolean;
  /** 成绩列的格式化数据项（与排行榜同口径） */
  metric: TourMetricKey;
  /** 计分方式（2026-12-18）：digit_count 成绩=数字次数，格式化分流用 */
  scoreMode?: string;
  initialColumns: PrizeColumn[];
  initialRows: PrizeRow[];
  users: PrizeUser[];
  /** 广播正文上限（RSC 从服务端 MESSAGE_CONTENT_LIMIT 直传——@/lib/message 带 prisma，
   *  客户端组件不能 import，由页面转交保证前后端同一常量，同 FinisherListPopover 口径） */
  contentLimit: number;
}) {
  const [columns, setColumns] = useState<PrizeColumn[]>(initialColumns);
  const [rows, setRows] = useState<PrizeRow[]>(initialRows);
  // 发放状态筛选（纯视图过滤，不影响数据）：all / paid / unpaid
  const [paidFilter, setPaidFilter] = useState<"all" | "paid" | "unpaid">("all");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  // 正在编辑的单元格 [uid, key]；失焦保存后清空
  const [editing, setEditing] = useState<{ uid: number; key: string } | null>(null);
  // 输入框草稿（受控）：只在编辑态有值
  const [draft, setDraft] = useState("");
  const uidByName = useMemo(() => new Map(users.map((u) => [u.uid, u])), [users]);
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  // 回车保存后 input 卸载会再触发一次 onBlur——用 savingRef 记下「这格已处理」，onBlur 看到就跳过
  const savingRef = useRef<string | null>(null);

  const customCols = columns.filter((c) => !c.builtin);
  // 筛选后的可见行：表格渲染、合计行、回车跳行、粘贴整列都以可见行为准——
  // 隐藏行不该被合计统计，也不该被「跳下一行/整列粘贴」误伤
  const viewRows = useMemo(
    () => (paidFilter === "all" ? rows : rows.filter((r) => (paidFilter === "paid" ? r.paid : !r.paid))),
    [rows, paidFilter]
  );
  const paidCount = useMemo(() => rows.reduce((s, r) => s + (r.paid ? 1 : 0), 0), [rows]);
  const grand = viewRows.reduce((s, r) => s + Object.values(r.amounts).reduce((a, b) => a + b, 0), 0);
  const colTotals = useMemo(() => {
    const t: Record<string, number> = {};
    for (const c of columns) t[c.key] = viewRows.reduce((s, r) => s + (r.amounts[c.key] ?? 0), 0);
    return t;
  }, [columns, viewRows]);

  // ---------- 单元格保存 ----------
  const saveCell = async (uid: number, key: string, raw: string) => {
    const cid = cellId(uid, key);
    if (savingRef.current === cid) return;
    savingRef.current = cid;
    try {
      const v = raw.trim();
      const amount = v === "" ? 0 : Number(v.replace(/[,，¥\s]/g, ""));
      if (!Number.isFinite(amount) || amount < 0) {
        toast("金额须为非负数字", "error");
        setEditing(null);
        setDraft("");
        return;
      }
      const rounded = Math.round(amount * 100) / 100;
      const before = rows.find((r) => r.uid === uid)?.amounts[key] ?? 0;
      setEditing(null);
      setDraft("");
      if (Math.abs(before - rounded) < 0.005) return; // 没变不请求
      setRows((rs) => rs.map((r) => (r.uid === uid ? { ...r, amounts: { ...r.amounts, [key]: rounded } } : r)));
      const res = await postOp("tournament.prize.setCell", { id: tournamentId, uid, key, amount: rounded });
      if (!res.ok) {
        toast(res.error ?? "保存失败", "error");
        setRows((rs) => rs.map((r) => (r.uid === uid ? { ...r, amounts: { ...r.amounts, [key]: before } } : r))); // 回滚
      }
    } finally {
      // 下一轮事件循环再放开：让紧接着的 blur 事件（同一 tick）看到「已处理」
      setTimeout(() => {
        if (savingRef.current === cid) savingRef.current = null;
      }, 0);
    }
  };

  // 回车 → 保存并跳到下一行同列；Esc → 取消。Tab/失焦 → 保存（onBlur 处理）
  // 跳格用「待聚焦」标记：下一格此刻还是 button 不是 input，先切编辑态，effect 里下一帧再聚焦
  const [pendingFocus, setPendingFocus] = useState<{ uid: number; key: string } | null>(null);
  useEffect(() => {
    if (!pendingFocus) return;
    // ref 回调在 commit 阶段已注册；若仍拿不到（极端时序）下一帧再试一次
    const tryFocus = () => {
      const el = inputRefs.current.get(cellId(pendingFocus.uid, pendingFocus.key));
      if (el) {
        el.focus();
        el.select();
        setPendingFocus(null);
        return true;
      }
      return false;
    };
    if (!tryFocus()) {
      const t = requestAnimationFrame(() => {
        if (!tryFocus()) setPendingFocus(null);
      });
      return () => cancelAnimationFrame(t);
    }
  }, [pendingFocus, editing]);

  // 点到编辑框以外任何地方都保存：onBlur 只在焦点真正转移时触发，点到 h1/空白等
  // 不可聚焦元素不会 blur——用 document 级 pointerdown 兜底（忽略编辑框自身的点击）
  useEffect(() => {
    if (!editing) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && el.closest?.(".prize_input")) return;
      const inp = inputRefs.current.get(cellId(editing.uid, editing.key));
      void saveCell(editing.uid, editing.key, inp?.value ?? draft);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, uid: number, key: string) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const val = (e.target as HTMLInputElement).value;
      const idx = viewRows.findIndex((r) => r.uid === uid);
      const next = viewRows[idx + 1];
      void saveCell(uid, key, val);
      if (next) {
        // 下一格进入编辑态（草稿＝该格现值，0 则空），交给 effect 聚焦
        const nv = next.amounts[key] ?? 0;
        setEditing({ uid: next.uid, key });
        setDraft(nv === 0 ? "" : String(nv));
        setPendingFocus({ uid: next.uid, key });
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setEditing(null);
      setDraft("");
    }
  };

  // 粘贴整列：多行文本 → 按当前行序依次填入本列后续各行（Excel 复制一列的场景）
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>, uid: number, key: string) => {
    const text = e.clipboardData.getData("text");
    if (!text || !/[\r\n]/.test(text.trim())) return; // 单值走默认粘贴
    e.preventDefault();
    const lines = text.trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!lines.length) return;
    const start = viewRows.findIndex((r) => r.uid === uid);
    if (start < 0) return;
    const vals: { uid: number; amount: number }[] = [];
    for (let i = 0; i < lines.length; i++) {
      const r = viewRows[start + i];
      if (!r) break;
      const n = Number(lines[i].replace(/[,，¥\s]/g, ""));
      if (!Number.isFinite(n) || n < 0) {
        toast(`第 ${i + 1} 行「${lines[i]}」不是合法金额，已跳过之后各行`, "error");
        break;
      }
      vals.push({ uid: r.uid, amount: Math.round(n * 100) / 100 });
    }
    if (!vals.length) return;
    setEditing(null);
    setDraft("");
    const map = new Map(vals.map((v) => [v.uid, v.amount]));
    setRows((rs) => rs.map((r) => (map.has(r.uid) ? { ...r, amounts: { ...r.amounts, [key]: map.get(r.uid)! } } : r)));
    void (async () => {
      let ok = 0;
      let fail = 0;
      // 串行保存，避免并发打满连接池（百人级一列 ≈ 百次，几百 ms）
      for (const v of vals) {
        const res = await postOp("tournament.prize.setCell", { id: tournamentId, uid: v.uid, key, amount: v.amount });
        if (res.ok) ok++;
        else fail++;
      }
      toast(fail ? `已填 ${ok} 格，${fail} 格失败请重试` : `已按行填入 ${ok} 格`, fail ? "error" : "success");
    })();
  };

  // ---------- 发放开关 ----------
  const togglePaid = async (uid: number) => {
    const row = rows.find((r) => r.uid === uid);
    if (!row) return;
    const next = !row.paid;
    const total = Object.values(row.amounts).reduce((a, b) => a + b, 0);
    // 标记「已发放」＝真发钱：总额为 0 时提醒一下（可继续）
    if (next && total === 0) {
      const ok = await confirmDialog({
        title: "标记为已发放",
        message: "该选手奖金总额为 ¥0，确认标记为已发放？（前台「获得奖金」将显示 ¥0）",
      });
      if (!ok) return;
    }
    // 乐观更新：发放时刻用本机时间先显示（服务端落库为真值，失败回滚）
    setRows((rs) =>
      rs.map((r) => (r.uid === uid ? { ...r, paid: next, paidTime: next ? Math.floor(Date.now() / 1000) : undefined } : r))
    );
    const res = await postOp("tournament.prize.setPaid", { id: tournamentId, uid, paid: next });
    if (!res.ok) {
      toast(res.error ?? "操作失败", "error");
      setRows((rs) => rs.map((r) => (r.uid === uid ? { ...r, paid: !next } : r)));
      return;
    }
    // 成功也给绿色气泡（2026-12-01 张老师要求）：点完立刻确认生效，避免以为没点上而误点其他行。
    // 停留 1.8s（默认 1s 偏短），带姓名与金额，核对更直观
    const name = uidByName.get(uid)?.name ?? `UID ${uid}`;
    toast(
      next
        ? `已发放「${name}」${total > 0 ? ` ¥${fmtAmt(total)}` : ""}`
        : `已改回「${name}」未发放`,
      "success",
      1800
    );
  };

  // ---------- 一键填写 ----------
  const autofill = async () => {
    if (!hasPlan) {
      toast("本场比赛尚未填写分配方案，请先在比赛信息里填写", "error");
      return;
    }
    const ok = await confirmDialog({
      title: "一键填写奖金",
      message: `将调用大模型解读分配方案，为 ${rows.length} 名完赛选手填写「名次奖励」与「完赛奖励」两列。\n⚠️ 这两列已有金额会被覆盖；自定义列与发放状态不变。`,
    });
    if (!ok) return;
    setBusy(true);
    const res = await postOp("tournament.prize.autofill", { id: tournamentId });
    setBusy(false);
    if (!res.ok) {
      toast(res.error ?? "一键填写失败", "error");
      return;
    }
    toast(res.message ?? "已填写", "success");
    // 重新拉服务端数据（含 AI 解读留档）——router.refresh 会丢本地编辑焦点，这里整页刷新更稳
    window.location.reload();
  };

  // ---------- 广播通知（2026-12-03 张老师需求） ----------
  // 「全部」筛选：给名单里所有玩家各发一条系统通知（服务端逐人拼文案：名次 + 金额 + 发放状态）。
  // 「已发放/未发放」筛选（01:01 张老师追加）：弹输入框让管理员自定义统一文案，
  // 只发给当前筛选下的玩家。先确认防误触——广播出去的消息不可撤回，只能在消息页逐条清空。
  // 输入弹层 createPortal 挂 body（后台页滚动容器内 fixed 会被裁剪，12-01 铁律）
  const [bcastOpen, setBcastOpen] = useState(false);
  const [bcastText, setBcastText] = useState("");
  const limit = contentLimit || 200;

  const broadcast = async () => {
    if (paidFilter !== "all") {
      if (!viewRows.length) {
        toast(`当前筛选（${paidFilter === "paid" ? "已发放" : "未发放"}）下没有玩家`);
        return;
      }
      setBcastText("");
      setBcastOpen(true);
      return;
    }
    const ok = await confirmDialog({
      title: "广播通知",
      message: (
        <>
          将向奖金名单的全部 <b>{rows.length}</b> 名玩家各发一条系统通知：
          <br />· 已发放的告知「奖金 ¥X 已发放」
          <br />· 未发放但填了金额的提醒尽快领取（比赛结束 7 天后仍未领取视为赞助雷网）
          <br />· 金额为 0 的只告知名次与感谢参赛
          <br />
          <em>发送后不可撤回，确认发送？</em>
        </>
      ),
    });
    if (!ok) return;
    setBusy(true);
    const res = await postOp("tournament.prize.broadcast", { id: tournamentId });
    setBusy(false);
    if (!res.ok) {
      toast(res.error ?? "发送失败", "error");
      return;
    }
    toast(res.message ?? "已发送", "success", 2400);
  };

  // 筛选广播：自定义统一文案 → 预览确认 → 只发当前筛选（paid/unpaid）子集
  const sendFilteredBroadcast = async () => {
    const text = bcastText.trim();
    if (!text) {
      toast("请先填写广播内容");
      return;
    }
    const filterLabel = paidFilter === "paid" ? "已发放" : "未发放";
    const ok = await confirmDialog({
      title: "发送系统广播",
      message: `确认给奖金名单中「${filterLabel}」的 ${viewRows.length} 名玩家发送这条系统广播？\n每人收件箱会立即出现该消息，不可撤回。`,
      content: (
        <p className="finisher_bcast_preview">
          {text.length > limit ? <span style={{ color: "#f92672" }}>超出 {text.length - limit} 字，发送时将被截断：</span> : null}
          {text}
        </p>
      ),
    });
    if (!ok) return;
    setBusy(true);
    const res = await postOp("tournament.prize.broadcast", { id: tournamentId, filter: paidFilter, content: text });
    setBusy(false);
    if (!res.ok) {
      toast(res.error ?? "发送失败", "error");
      return;
    }
    toast(res.message ?? "已发送", "success", 2400);
    setBcastOpen(false);
    setBcastText("");
  };

  // ---------- 列管理 ----------
  const addColumn = async () => {
    const name = newName.trim();
    if (!name) {
      toast("请填写列名");
      return;
    }
    setBusy(true);
    const res = await postOp("tournament.prize.setColumns", { id: tournamentId, name });
    setBusy(false);
    if (!res.ok) {
      toast(res.error ?? "添加失败", "error");
      return;
    }
    toast(res.message ?? "已添加", "success");
    setAdding(false);
    setNewName("");
    const key = `c${Math.max(0, ...columns.filter((c) => !c.builtin).map((c) => Number(c.key.slice(1)))) + 1}`;
    setColumns((cs) => [...cs, { key, name, builtin: false }]);
    setRows((rs) => rs.map((r) => ({ ...r, amounts: { ...r.amounts, [key]: 0 } })));
  };

  const removeColumn = async (col: PrizeColumn) => {
    const filled = rows.filter((r) => (r.amounts[col.key] ?? 0) > 0).length;
    const ok = await confirmDialog({
      title: "删除列",
      message: `确认删除列「${col.name}」？${filled ? `该列已有 ${filled} 人填写金额，删除后不可恢复。` : ""}`,
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const res = await postOp("tournament.prize.setColumns", { id: tournamentId, remove: true, key: col.key });
    setBusy(false);
    if (!res.ok) {
      toast(res.error ?? "删除失败", "error");
      return;
    }
    toast(res.message ?? "已删除", "success");
    setColumns((cs) => cs.filter((c) => c.key !== col.key));
    setRows((rs) =>
      rs.map((r) => {
        const a = { ...r.amounts };
        delete a[col.key];
        return { ...r, amounts: a };
      })
    );
  };

  return (
    <>
      <div className="prize_toolbar">
        <button type="button" className="admin_btn primary" disabled={busy} onClick={() => void autofill()}>
          {busy ? "AI 解读中…" : "✨ 一键填写"}
        </button>
        {adding ? (
          <span className="prize_addcol">
            <input
              className="admin_input"
              style={{ width: 160 }}
              placeholder="列名（如：特别奖）"
              maxLength={20}
              value={newName}
              autoFocus
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void addColumn();
                if (e.key === "Escape") {
                  setAdding(false);
                  setNewName("");
                }
              }}
            />
            <button type="button" className="admin_btn" disabled={busy} onClick={() => void addColumn()}>
              确定
            </button>
            <button
              type="button"
              className="admin_btn"
              onClick={() => {
                setAdding(false);
                setNewName("");
              }}
            >
              取消
            </button>
          </span>
        ) : (
          <button type="button" className="admin_btn" disabled={busy || customCols.length >= 10} onClick={() => setAdding(true)}>
            + 添加列
          </button>
        )}
        <button
          type="button"
          className="admin_btn"
          disabled={busy}
          title={
            paidFilter === "all"
              ? "给名单里所有玩家各发一条系统通知（带名次/金额/发放状态）"
              : "自定义文案，发给当前筛选下的全部玩家"
          }
          onClick={() => void broadcast()}
        >
          📢 广播通知
        </button>
        <span className="prize_filter" role="group" aria-label="按发放状态筛选">
          {(
            [
              ["all", "全部", rows.length],
              ["paid", "已发放", paidCount],
              ["unpaid", "未发放", rows.length - paidCount],
            ] as const
          ).map(([k, label, n]) => (
            <button
              key={k}
              type="button"
              className={`prize_fbtn${paidFilter === k ? " on" : ""}`}
              onClick={() => setPaidFilter(k)}
            >
              {label}
              <i>{n}</i>
            </button>
          ))}
        </span>
        <span className="prize_hint">
          回车跳下一行 · 从 Excel 复制一列后粘贴可整列填入 · 总奖金 <b style={{ color: "#fdc61a" }}>¥{prizeTotal.toLocaleString("en-US")}</b>
        </span>
      </div>
      <div className="admin_scroll">
        <table className="admin_table prize_table">
          <thead>
            <tr>
              <th className="c">名次</th>
              <th>选手</th>
              <th className="num">成绩</th>
              {columns.map((c) => (
                <th key={c.key} className="num prize_col">
                  <span className="prize_colname">
                    {c.name}
                    {!c.builtin && (
                      <button
                        type="button"
                        className="prize_coldel"
                        title="删除此列"
                        disabled={busy}
                        onClick={() => void removeColumn(c)}
                      >
                        ×
                      </button>
                    )}
                  </span>
                </th>
              ))}
              <th className="num">总计</th>
              <th className="c">状态</th>
              <th className="c">发放时间</th>
            </tr>
          </thead>
          <tbody>
            {viewRows.map((r) => {
              const u = uidByName.get(r.uid);
              const total = Object.values(r.amounts).reduce((a, b) => a + b, 0);
              return (
                <tr key={r.uid} className={r.paid ? "prize_paid" : undefined}>
                  <td className="c sub">{r.rank}</td>
                  <td className="player">
                    {/* #ID 前缀（2026-12-06 张老师需求）：后台按 ID 找人核对打款，同后台搜索记录页 #uid 的 .sub 暗灰口径 */}
                    <span className="sub" style={{ marginRight: 5 }}>#{r.uid}</span>
                    <AvatarCell id={r.uid} name={u?.name ?? `UID ${r.uid}`} englishName={u?.englishName ?? ""} sex={u?.sex ?? 1} gender="small" />
                  </td>
                  {/* 成绩列（2026-12-01 张老师加）：与排行榜同源总分，hover 出同款计算过程气泡 */}
                  <td className="num comp_score_tip" style={{ position: "relative" }}>
                    {(r.time ?? 0) > 0 ? fmtTourScoreMode(scoreMode, metric, r.time!) : "—"}
                    {r.time && r.calc && r.calc.length > 0 && (
                      <TourCalcTip calc={r.calc} metric={metric} score={r.time} digit={scoreMode === "digit_count"} />
                    )}
                  </td>
                  {columns.map((c) => {
                    const isEditing = editing?.uid === r.uid && editing.key === c.key;
                    const v = r.amounts[c.key] ?? 0;
                    return (
                      <td key={c.key} className="num prize_cell">
                        {isEditing ? (
                          <input
                            ref={(el) => {
                              if (el) inputRefs.current.set(`${r.uid}:${c.key}`, el);
                              else inputRefs.current.delete(`${r.uid}:${c.key}`);
                            }}
                            className="admin_input prize_input"
                            type="text"
                            inputMode="decimal"
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={(e) => void saveCell(r.uid, c.key, e.target.value)}
                            onKeyDown={(e) => onKey(e, r.uid, c.key)}
                            onPaste={(e) => onPaste(e, r.uid, c.key)}
                            onFocus={(e) => e.target.select()}
                          />
                        ) : (
                          <button
                            type="button"
                            className={`prize_amt${v === 0 ? " zero" : ""}`}
                            title="点击编辑；回车跳下一行；粘贴多行可整列填入"
                            disabled={busy}
                            onClick={() => {
                              setEditing({ uid: r.uid, key: c.key });
                              setDraft(v === 0 ? "" : String(v));
                              // 下一帧聚焦（input 刚挂载）
                              requestAnimationFrame(() => inputRefs.current.get(`${r.uid}:${c.key}`)?.focus());
                            }}
                          >
                            {v === 0 ? "—" : fmtAmt(v)}
                          </button>
                        )}
                      </td>
                    );
                  })}
                  <td className="num strong" style={{ color: total > 0 ? "#fdc61a" : "#6c6c61" }}>
                    {total > 0 ? fmtAmt(total) : "—"}
                  </td>
                  <td className="c">
                    <button
                      type="button"
                      className={`prize_switch${r.paid ? " on" : ""}`}
                      disabled={busy}
                      title={r.paid ? "已发放（点击改为未发放）" : "未发放（点击标记为已发放）"}
                      onClick={() => void togglePaid(r.uid)}
                    >
                      <span className="prize_track">
                        <span className="prize_knob" />
                      </span>
                      <span className="prize_label">{r.paid ? "已发放" : "未发放"}</span>
                    </button>
                  </td>
                  <td className="c sub">{r.paidTime ? fmtPaidTime(r.paidTime) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="prize_foot">
              <td className="c">合计</td>
              <td />
              <td />
              {columns.map((c) => (
                <td key={c.key} className="num">
                  {fmtAmt(Math.round(colTotals[c.key] * 100) / 100)}
                </td>
              ))}
              <td className="num strong" style={{ color: "#fdc61a" }}>
                {fmtAmt(Math.round(grand * 100) / 100)}
              </td>
              <td className="c sub">
                {viewRows.filter((r) => r.paid).length}/{viewRows.length}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="admin_note" style={{ marginTop: 8 }}>
        名单＝已完赛选手（与完赛名单弹层同口径），名次与排行榜同源。标记「已发放」后，该金额会显示在前台比赛详情页「成绩」板块的「获得奖金」里，并计入选手的「累计奖金」。
      </div>
      {/* 筛选广播输入弹层（2026-12-03 张老师 01:01 需求）：选中「已发放/未发放」筛选时
          「广播通知」改为自定义统一文案，只发当前筛选子集。弹层挂 body（后台 fixed 铁律）；
          z-index 9998 比 confirm_overlay(9999) 低一档——发送前还要叠确认框（同灯箱 9998
          「确认框永远压在最上」的全站惯例） */}
      {bcastOpen &&
        createPortal(
          <div
            className="ban_overlay"
            style={{ zIndex: 9998 }}
            onClick={() => !busy && setBcastOpen(false)}
          >
            <div className="ban_dialog finisher_dialog" onClick={(e) => e.stopPropagation()}>
              <div className="finisher_head">
                <h1>
                  广播通知（{paidFilter === "paid" ? "已发放" : "未发放"} {viewRows.length} 人）
                </h1>
              </div>
              <p className="ban_desc">自定义文案将原样发送给当前筛选下的全部玩家，每人一条系统消息。</p>
              <div className="finisher_bcast">
                {/* 多行输入：回车=换行；Ctrl/Cmd+Enter 快捷发送（同完赛名单广播交互） */}
                <textarea
                  className="admin_textarea finisher_input"
                  rows={3}
                  placeholder={`输入广播内容（最多 ${limit} 字），发送给当前筛选的全部 ${viewRows.length} 人`}
                  maxLength={limit}
                  value={bcastText}
                  disabled={busy}
                  autoFocus
                  onChange={(e) => setBcastText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                      void sendFilteredBroadcast();
                    }
                  }}
                />
                <div className="ban_ops finisher_ops">
                  <button
                    type="button"
                    className="admin_btn primary"
                    disabled={busy}
                    onClick={() => void sendFilteredBroadcast()}
                  >
                    {busy ? "发送中…" : "发送系统广播"}
                  </button>
                  <span className="finisher_opsspacer" />
                  <button type="button" className="admin_btn" onClick={() => setBcastOpen(false)} disabled={busy}>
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
