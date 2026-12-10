// 进步榜视图（2026-11-08 URI 统一：由独立路由 /grow 并入 /ranking?view=grow；
// 旧路径 /grow 308 重定向到新 URI，本组件只负责渲染）
// 表格列与雷界排行一致（排名=本进步榜内名次 | 姓名 | 军衔 | 8 列成绩 | 升降），
// 榜内排序按日升降幅度降序；底部「加载更多」替代翻页。
// 2026-11-10 张老师要求：进步/活跃榜搜索与雷界榜一致——搜索框扩到本榜（RankingNav
// grow 模式），登录聚焦/清空推荐「自己」（含榜内名次，getGrowRankOfUsers 零重活）；
// ?page=/?hl= 支持 whereami 302 落地（换 key 重挂 + SSR 即高亮）。

import { getGrowRanking, getGrowRankOfUsers } from "@/lib/ranksnap";
import { getRankingPageOfUser } from "@/lib/queries";
import { getSession } from "@/lib/auth";
import { getI18n } from "@/lib/i18n/server";
import { prisma } from "@/lib/db";
import { title as assessTitle } from "@/lib/assess";
import { dualTitles, getThunderKingThreshold } from "@/lib/title-system";
import { RankingNav } from "@/components/RankingNav";
import { GrowFeed } from "@/components/GrowFeed";
import { RankingRules, JoinRankingHelp } from "@/components/RankingRules";

// 进步榜页底规则板块（2026-10-14 张老师要求；口径见 ranksnap.getGrowRanking）。
// 配色（2026-10-15 张老师定）：金只留小标题，正文数字 <i> 亮灰
const GROW_RULES = [
  <>
    <b>统计口径</b>：比较今日与 30 天内最早可得快照的总计时间榜名次（对齐旧站 30 天
    窗口口径；快照积累不足 30 天时以最早一天为基准）。
  </>,
  <>
    <b>排序规则</b>：按进步幅度（基准名次 − 今日名次）降序；幅度相同时今日名次较高者在前。
  </>,
  <>
    <b>排名列</b>：为本进步榜中的名次（按进步幅度排序后的位次）；提升列另注明比基准日
    提升的名次数。
  </>,
  <>
    <b>上榜条件</b>：名次比基准日上升的玩家才上榜（上升越多排越前）；持平、下降与窗口内
    首次上榜（无基准）的玩家不出现。
  </>,
  <>
    <b>更新频率</b>：名次快照于每天 0:05 定时刷新（异常时当日首次访问补算），榜单实时查询。
  </>,
];

const GROW_RULES_EN = [
  <>
    <b>Scope</b>: compares today&apos;s Total-time rank against the earliest snapshot available in the last 30 days (aligned with the legacy site&apos;s 30-day window; if fewer than 30 days of snapshots exist, the earliest day is the baseline).
  </>,
  <>
    <b>Sorting</b>: by improvement (baseline rank − today&apos;s rank), descending; ties go to the better (smaller) today rank.
  </>,
  <>
    <b>Rank column</b>: position in this Rising board (after sorting by improvement); the Change column additionally shows how many ranks were gained vs the baseline day.
  </>,
  <>
    <b>Qualification</b>: only players whose rank improved vs the baseline day are listed (bigger gains first); unchanged, declined, and first-time-in-window players (no baseline) do not appear.
  </>,
  <>
    <b>Update frequency</b>: rank snapshots refresh daily at 0:05 (recomputed on first visit that day if missed); the board is queried in real time.
  </>,
];

export async function GrowRankingView({
  sp,
}: {
  sp: Record<string, string | undefined>;
}) {
  const page = Math.max(1, parseInt(sp.page ?? "1", 10) || 1);
  const { rows, total, pageSize } = await getGrowRanking(page);
  // Phase 5：补旧版称号备选（进步榜行全部在榜）
  const growPairs = await dualTitles(
    rows.map((u) => ({ userId: Number(u.id), expTime: u.scores.exp_time, ranked: true, sex: u.sex }))
  );
  // 2026-11-06 总司令=动态阈值档
  const kingTh = await getThunderKingThreshold();
  const titled = await Promise.all(
    rows.map(async (u, i) => ({
      ...u,
      title: await assessTitle(u.scores.exp_time, kingTh),
      classic: growPairs[i]?.c ?? null,
    }))
  );

  // 登录未入榜 → 规则板块底部「如何加入排行？」（2026-10-15 从翻页控件右侧移入）。
  // 入榜判定与雷界总计时间榜同口径（上榜条件=昨天和今天都在总计时间榜内）
  const session = await getSession();
  const joined = session?.uid
    ? (await getRankingPageOfUser(session.uid, "sum", "time", false)) > 0
    : true;

  // 登录态：搜索框空输入推荐「自己」+ 自己在进步榜内的名次（2026-11-10 张老师要求，
  // 与雷界榜同体验；getGrowRankOfUsers 快照口径零重活；不在榜显示「未加入进步排行」）
  let me:
    | { id: number; chineseName: string; englishName: string; sex: number; growRank?: number }
    | undefined;
  if (session?.uid) {
    const [u, myRanks] = await Promise.all([
      prisma.user.findUnique({
        where: { id: BigInt(session.uid) },
        select: { id: true, chineseName: true, englishName: true, sex: true },
      }),
      getGrowRankOfUsers([session.uid]),
    ]);
    if (u) {
      me = {
        id: Number(u.id),
        chineseName: u.chineseName,
        englishName: u.englishName,
        sex: u.sex,
        growRank: myRanks.get(Number(u.id)),
      };
    }
  }

  // 搜索/whereami 定位落地行：SSR 即高亮（无 JS 也可见），客户端接管后持续
  const hl = Math.max(0, parseInt(sp.hl ?? "0", 10) || 0) || undefined;
  const { locale: growLocale } = await getI18n();
  const growEn = growLocale === "en";

  return (
    <div id="page" className="main ranking_old">
      <div className="box ranking_box">
        <div className="page_head">
          <h1 className="page_title">{growEn ? "Rising Ranking" : "进步排行"}</h1>
          <RankingNav current="grow" me={me} />
        </div>
        {/* key 含 page/hl：whereami 302 落地（page+hl）时强制重挂载，
            否则 Feed 的 useState(initial) 保留旧页数据、表格显示错页 */}
        <GrowFeed key={`grow-${page}-${hl ?? 0}`} initial={titled} total={total} pageSize={pageSize} initialHl={hl} />
      </div>
      {/* 规则板块：独立 box，与主卡片平级（2026-10-15 张老师要求） */}
      <RankingRules
        title={growEn ? "Rising Ranking Rules" : "进步排行规则"}
        items={growEn ? GROW_RULES_EN : GROW_RULES}
        footer={session?.uid && !joined ? <JoinRankingHelp en={growEn} /> : undefined}
      />
    </div>
  );
}
