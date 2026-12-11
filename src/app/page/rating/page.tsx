// 个人主页「实力」评级标准（2026-11-08 张老师定）：
// 八项数据 × 23 个显式等级，直接展示当前 distribution 快照对应的单向判定临界值。
// 2026-12-11 张老师定：加 Time / 3BV/s / STNB / IOE 筛选器（默认 Time，一次只看一项的
// 初/中/高/总计四列）。STNB/IOE 阈值由 scripts/reset-distribution.mjs 每日重算落
// distribution 新列（STNB=user_stnb_best FL 全池；IOE=video_metrics 聚合，参与条件与
// STNB 榜同款；总计=三级齐全之和）——雷达 8 维不新增轴，本页专属。
import { getI18n } from "@/lib/i18n/server";
import { type Level } from "@/lib/config";
import { prisma } from "@/lib/db";
import { score3bvs, scoreTime } from "@/lib/format";
import { getRadarDistribution, type RatingMetric } from "@/lib/radar";
import { RADAR_FIXED_RANKS, RADAR_GRADES, radarDistributionRanks } from "@/lib/radar-standard.mjs";
import { unstable_cache } from "next/cache";
import RatingStandardTable from "./RatingStandardTable";

// 仅缓存本页正文数据 1 小时；全站顶栏读取登录态，不能 force-static 整页以免串用户。
const getRatingStandardData = unstable_cache(
  async () => {
    const [distribution, snapshot] = await Promise.all([
      getRadarDistribution(),
      prisma.distribution.findFirst({ select: { size: true }, orderBy: { id: "desc" } }),
    ]);
    return { distribution, total: Number(snapshot?.size ?? 0) };
  },
  // key v4（2026-12-11）：筛选器新增 STNB/IOE 列，v3 缓存值没有这批键（TTL 1h 会挂着
  // 「未就绪」星标直到过期），换 key 强制重取；此后日常重算无需再动 key。
  ["rating-standard-page-v5"],
  { revalidate: 3600 },
);

const LEVELS: Level[] = ["beg", "int", "exp", "sum"];
const LEVEL_NAMES: Record<Level, string> = { sum: "总计", exp: "高级", int: "中级", beg: "初级" };
// 筛选器四项（顺序即 tab 顺序）；label 是指标通用名（Time/3BV/s/STNB/IOE），中英一致不翻译。
const METRICS: { key: RatingMetric; label: string }[] = [
  { key: "time", label: "Time" },
  { key: "3bvs", label: "3BV/s" },
  { key: "stnb", label: "STNB" },
  { key: "ioe", label: "IOE" },
];

/** 阈值格式化：time 存毫秒、3bvs 存 ×1000 整数（scoreTime/score3bvs 内部换算）；
 *  STNB/IOE 落库即原精度（1 位 / 3 位小数），直接显示。 */
function formatThreshold(metric: RatingMetric, value: number): string {
  if (metric === "time") return scoreTime(value);
  if (metric === "3bvs") return score3bvs(value);
  return value.toFixed(metric === "stnb" ? 1 : 3);
}

/** 每格只列一个临界值：SSS～E+ 列本档过线值，F 列进入末档的反向临界值。
 *  Time 越小越好（升序：过线 <、末档反向 >）；其余三项越大越好（降序，方向对调）。 */
function thresholdParts(dist: number[], index: number, metric: RatingMetric): { operator: string; value: string } {
  if (dist.length !== RADAR_GRADES.length) return { operator: "", value: "—" };
  const isLast = index === RADAR_GRADES.length - 1;
  const value = dist[isLast ? index - 1 : index];
  return {
    operator: metric === "time" ? (isLast ? ">" : "<") : isLast ? "<" : ">",
    value: formatThreshold(metric, value),
  };
}

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("评级标准") };
}

export default async function RatingStandardPage() {
  const { locale, t } = await getI18n();
  const { distribution, total } = await getRatingStandardData();
  const ranks = total > 0 ? radarDistributionRanks(total) : [];
  // 英文「前 N 名」→ Top N（无「名」后缀）；百分比两种语言同为「前/Top N%」
  const topPrefix = locale === "en" ? "Top" : "前";
  const rankSuffix = locale === "en" ? "" : "名";
  const rangeParts = RADAR_GRADES.map((_, index) => {
    if (index < RADAR_FIXED_RANKS.length) {
      return { prefix: topPrefix, value: String(RADAR_FIXED_RANKS[index]), suffix: rankSuffix };
    }
    if (!ranks.length) return { prefix: "", value: "—", suffix: "" };
    return { prefix: topPrefix, value: ((ranks[index] / total) * 100).toFixed(2), suffix: "%" };
  });
  // 四个指标各组装四列；某指标的列数据不全（如 STNB/IOE 新列还没跑过重算）→ 该 tab 显示等待提示
  const metrics = METRICS.map(({ key, label }) => ({
    key,
    label,
    ready: LEVELS.every((level) => distribution[`${level}_${key}`]?.length === RADAR_GRADES.length),
    columns: LEVELS.map((level) => ({
      key: `${level}_${key}`,
      name: t(LEVEL_NAMES[level]),
      cells: RADAR_GRADES.map((_, index) =>
        thresholdParts(distribution[`${level}_${key}`] ?? [], index, key)
      ),
    })),
  }));
  return (
    <div id="page" className="rating_page">
      <div className="box text rating_standard">
        <RatingStandardTable
          title={t("评级标准")}
          note={t(RATING_NOTE)}
          grades={RADAR_GRADES}
          rangeParts={rangeParts}
          metrics={metrics}
          pendingText={t("新版评级分布正在生成，请稍后查看。")}
          columnHeaders={{ grade: t("等级"), range: t("范围") }}
        />
      </div>
    </div>
  );
}

// 说明文案以常量落盘，保证 i18n 词典键与源码逐字一致（2026-12-10 i18n 约定）。
// 2026-12-11 张老师定：「3BV/s 数值越大越好」改为「其他项数值越大越好」（STNB/IOE 加入后口径泛化）。
const RATING_NOTE =
  "每天 00:30 自动更新判定值。时间单位为秒，数值越小越好；其他项数值越大越好。表内仅列各档临界值，" +
  "同分成绩归入较高档，因此各档人数可能略有差异。";
