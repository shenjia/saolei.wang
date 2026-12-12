// 管理后台 · 公开 API key 管理（2026-10-24）
// 对外 API（/api/public/v1/*）的调用凭据：签发/禁用/恢复/彻底删除。
// key 只存 sha256 哈希——明文仅在签发成功的 toast 里出现一次，关闭即不可再查
//（操作日志里留档签发记录，与「重置密码回显」同款先例，后台是超管可见面）。

import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/guard";
import { AdminCard } from "@/components/admin/Widgets";
import { AdminAction } from "@/components/admin/AdminAction";
import { ApiKeyCreateForm } from "@/components/admin/ApiKeyCreateForm";
import { ApiKeyRowActions } from "@/components/admin/ApiKeyRowActions";
import { TrendChart, type Series } from "@/components/admin/Charts";
import { dayStart, dayIndexToDate } from "@/lib/admin/stats";
import { formatDate } from "@/lib/format";
import Link from "next/link";

export const dynamic = "force-dynamic";
export const metadata = { title: "API Key 管理 | 管理后台" };

const N = (v: bigint | number | null | undefined): number => Number(v ?? 0);

/** 趋势线统一绿色系（2026-12-02 张老师定）：主亮绿与 key 详情页同源，其余按深浅区分序列 */
const GREENS = ["#a6e22e", "#7ee787", "#3f9d4f", "#d7ff8c", "#5da43b", "#1e7a3c"];

/** 近 7 日调用走势（2026-12-02 张老师定：今日小时图改 7 天按天图，趋势线统一绿色系）：
 *  api_key_usage 按天桶（+08:00，口径同 stats.ts，不依赖时区）。
 *  hour = FLOOR((t+28800)/3600)，故 FLOOR(hour/24) 即 +08:00 天序号 */
async function weekUsage(keys: { id: bigint; name: string }[]): Promise<{
  labels: string[];
  series: Series[];
  total: number;
}> {
  const dayBase = Math.floor((dayStart(6) + 28800) / 86400);
  const rows = await prisma.$queryRaw<Array<{ d: bigint; k: bigint; c: bigint }>>`
    SELECT CAST(FLOOR(hour / 24) AS SIGNED) - ${dayBase} AS d, \`key\` AS k, CAST(calls AS SIGNED) AS c
    FROM api_key_usage WHERE hour >= ${dayBase * 24}
  `;
  const labels = Array.from({ length: 7 }, (_, i) => dayIndexToDate(dayBase + i));

  const nameOf = new Map<number, string>([[0, "草案 key（env）"]]);
  for (const k of keys) nameOf.set(Number(k.id), k.name);

  const byKey = new Map<number, number[]>();
  for (const r of rows) {
    const d = N(r.d);
    if (d < 0 || d >= 7) continue;
    const kid = N(r.k);
    const arr = byKey.get(kid) ?? new Array<number>(7).fill(0);
    arr[d] += N(r.c);
    byKey.set(kid, arr);
  }

  const series = [...byKey.entries()]
    .map(([kid, values]) => ({
      key: String(kid),
      label: nameOf.get(kid) ?? `key #${kid}`,
      values,
      sum: values.reduce((a, b) => a + b, 0),
    }))
    .sort((a, b) => b.sum - a.sum)
    .map((s, i) => ({
      key: s.key,
      label: s.label,
      values: s.values,
      color: GREENS[i % GREENS.length],
    }));

  return {
    labels,
    series,
    total: rows.reduce((a, r) => a + N(r.c), 0),
  };
}

/** 各 key 今日（+08:00）调用次数（2026-12-12 张老师定：列表「今日/累计调用次数」列）。
 *  口径同 weekUsage：hour = FLOOR((t+28800)/3600)，今日首桶 = dayStart(0) 对应天序号 × 24 */
async function todayUsage(keys: { id: bigint }[]): Promise<Map<number, number>> {
  const todayBase = Math.floor((dayStart(0) + 28800) / 86400);
  const rows = await prisma.$queryRaw<Array<{ k: bigint; c: bigint }>>`
    SELECT \`key\` AS k, CAST(SUM(calls) AS SIGNED) AS c
    FROM api_key_usage WHERE hour >= ${todayBase * 24} GROUP BY \`key\`
  `;
  const m = new Map<number, number>(rows.map((r) => [N(r.k), N(r.c)]));
  for (const k of keys) if (!m.has(Number(k.id))) m.set(Number(k.id), 0);
  return m;
}

export default async function AdminApiKeysPage() {
  await requireAdmin("administrator");
  const keys = await prisma.apiKey.findMany({ orderBy: { id: "desc" } });
  const usage = await weekUsage(keys.map((k) => ({ id: k.id, name: k.name })));
  const today = await todayUsage(keys);

  return (
    <>
      <div className="admin_page_head">
        <h1>API Key 管理</h1>
        <span className="sub">对外公开 API（/api/public/v1/*）调用凭据的签发与禁用</span>
      </div>

      <AdminCard title="签发新 key">
        <ApiKeyCreateForm />
      </AdminCard>

      <AdminCard title={`近 7 日调用走势（${usage.total.toLocaleString("zh-CN")} 次）`} more={<span className="sub">按天合计 · 含今日 · 点击图例下方合作方名看分接口统计 · <Link href="/admin/apikeys/0">草案 key（env）</Link></span>}>
        {usage.total > 0 ? (
          <TrendChart dates={usage.labels} series={usage.series} unit=" 次" height={200} legendHrefBase="/admin/apikeys" />
        ) : (
          <div className="admin_empty">近 7 日暂无调用</div>
        )}
      </AdminCard>

      <AdminCard title={`已签发 key（${keys.length}）`} tight>
        <table className="admin_table">
          <thead>
            <tr>
                <th>#</th>
                <th>合作方</th>
                <th>状态</th>
                <th>限速</th>
                <th>今日/累计调用次数</th>
              <th>最近使用</th>
              <th>签发时间</th>
              <th>备注</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={String(k.id)}>
                <td className="sub">#{Number(k.id)}</td>
                <td>
                  <Link href={`/admin/apikeys/${Number(k.id)}`}>{k.name}</Link>
                </td>
                <td>
                  {k.status === 1 ? <span className="admin_tag ok">启用</span> : <span className="admin_tag bad">已禁用</span>}
                </td>
                <td className="sub" style={{ whiteSpace: "nowrap" }}>
                  {k.ratePerMin === 0 ? "不限" : `${k.ratePerMin}/分`}
                </td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <span style={{ color: "#a6e22e" }}>{today.get(Number(k.id)) ?? 0}</span>
                  {" / "}
                  {Number(k.requestCount).toLocaleString("zh-CN")}
                </td>
                <td className="sub">
                  {Number(k.lastUsedAt) > 0 ? formatDate(Number(k.lastUsedAt), "Y-m-d H:i") : "—"}
                </td>
                <td className="sub">{formatDate(Number(k.createTime), "Y-m-d H:i")}</td>
                <td className="sub" style={{ maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {k.note || "—"}
                </td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <ApiKeyRowActions id={Number(k.id)} name={k.name} note={k.note ?? ""} />{" "}
                  {k.status === 1 ? (
                    <AdminAction
                      op="apikey.revoke"
                      params={{ id: Number(k.id) }}
                      label="禁用"
                      variant="danger"
                      confirm={`确定禁用「${k.name}」的 key 吗？\n\n禁用后对方所有 API 调用立即（最迟 30 秒）返回 401。`}
                    />
                  ) : (
                    <AdminAction op="apikey.restore" params={{ id: Number(k.id) }} label="恢复" />
                  )}{" "}
                  <AdminAction
                    op="apikey.delete"
                    params={{ id: Number(k.id) }}
                    label="删除"
                    variant="danger"
                    confirm={`确定彻底删除「${k.name}」的 key（#${Number(k.id)}）吗？\n\n此操作不可恢复：key 行与其全部分时用量记录一并删除，删除后合作方所有 API 调用永久返回 401。若只是想临时停用，请用「${k.status === 1 ? "禁用" : "恢复"}」。`}
                  />
                </td>
              </tr>
            ))}
            {!keys.length && (
              <tr>
                <td colSpan={9} className="sub" style={{ textAlign: "center", padding: 24 }}>
                  尚未签发任何 key
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </AdminCard>

      <AdminCard title="口径说明">
        <ul className="admin_tips">
          <li>接口清单与字段文档见 <code>docs/partner-api-openms.md</code>；接口基础路径 <code>/api/public/v1/</code>。</li>
          <li>限速为进程内滑动窗口，每 key 每分钟上限可单独设置（默认 60，0=不限速，key 详情页可改，最迟 30 秒生效）；nginx 侧另有全站兜底限速。</li>
          <li>禁用为软删（保留审计轨迹），可随时恢复；删除为彻底删除（含分时用量记录，仅操作日志留档），不可恢复；明文不可找回，丢失只能重新签发。</li>
          <li>「编辑」只改合作方名称与备注，key 本体不受影响；「轮转」在原 key 上重签明文（名称/备注/限速/状态全部保留，key ID 与历史统计不变），旧 key 立即作废、新明文只显示一次——适合 key 疑似泄露或明文丢失时补发，不必删除重建。</li>
          <li>历史 .env 里的 PARTNER_API_KEYS 草案 key 在过渡期仍可用（查库优先），建议尽快迁到本表管理；草案 key 的调用以「草案 key（env）」计入走势图。</li>
          <li>走势图数据来自 2026-10-25 新增的分时用量表（api_key_usage，按小时累加），此前的历史调用无分时记录。</li>
        </ul>
      </AdminCard>
    </>
  );
}
