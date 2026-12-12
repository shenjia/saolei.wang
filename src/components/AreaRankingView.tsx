// 地区榜视图（2026-11-08 URI 统一：由独立路由 /area 并入 /ranking?view=area；
// 旧路径 /area 308 重定向到新 URI，本组件只负责渲染）
// 移植 2008 版 Ranking_Area + Ranking_Areas：地区综合排行 + 地区内用户榜
// 综合实力公式移植 Ranking_Area_Refresh：Power = Σ(全国有成绩人数 − 个人名次)，实时窗口函数计算
// 2026-10-13 张老师要求：榜单加交互式中国地图（见 components/AreaMap.tsx），地图放在排行最底部；
//                       并把「平均排行」列换成「活跃人数」（近 30 天登录人数）

import Link from "next/link";

import { getAreaRanking, getRankingTable, getRankOfUsers } from "@/lib/queries";
import { title as assessTitle } from "@/lib/assess";
import { dualTitles, getThunderKingThreshold } from "@/lib/title-system";
import { parseRankingBy, areaDisplay, parseAreaOrder } from "@/lib/config";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { AreaRanking } from "@/components/AreaRanking";
import { RankingNav } from "@/components/RankingNav";
import { RankingFeed } from "@/components/RankingFeed";
import { RankingRules, JoinRankingHelp } from "@/components/RankingRules";
import { getI18n } from "@/lib/i18n/server";
import { AREA_COL_WIDTHS } from "@/components/RankingRows";

// 地区榜页底规则板块（2026-10-14 张老师要求；口径见 queries.getAreaRanking）
// 2026-10-15 张老师要求：去掉「全国名次」条目（表中已无此列，领军人物全国名次走用户卡）
// 2026-11-09 张老师定：补「领军人物」条目；同日晚改统一口径——7 日活跃值>0 的上榜者
// 中全国名次最高者（不再随排序切换）
// 2026-11-10 张老师改回随排序切换：战力指数排行=该地区全国名次最高者（不管活跃）
// 2026-11-16 张老师定：领军人物排行=按各地区领军人物的全国排名排（领军即全国名次最高者）
// 配色（2026-10-15 张老师定）：金只留小标题，正文数字 <i> 亮灰
const AREA_RULES = [
  <>
    <b>地区归属</b>：按注册资料中的地区统计；未填写地区或填写了多个地区的玩家不计入地区榜。
  </>,
  <>
    <b>领军人物</b>：随排序切换——<i>领军人物</i>与<i>战力指数</i>排行时为该地区全国名次最高的雷友
    （领军人物排行按各地区领军人物的全国排名排）；<i>活跃指数</i>排行时为
    7 日活跃值大于 <i>0</i> 的上榜雷友中全国名次最高的一位（地区内无人活跃时为「无」）。
  </>,
  <>
    <b>战力指数</b>：地区内每位有成绩雷友贡献（全国有成绩总人数 −
    个人全国名次），指数为全体成员贡献值之和。
  </>,
  <>
    <b>活跃指数</b>：由活跃人数、本周练习、本周录像加权计算（活跃人数×<i>20</i>）。练习按 3BV 完成情况逐盘计点：<i>初级</i>完成得 <i>1</i> 点；<i>中级</i>完成得 <i>2</i> 点、完成过半得 <i>1</i> 点；<i>高级</i>完成过半按完成率×<i>10</i> 计点（完成即 <i>10</i> 点）——不必打满整盘也能为地区做贡献；自定义完成得 <i>1</i> 点。录像按难度分级计分（<i>初级×1、中级×2、高级×10</i>）。每小时更新。
  </>,
  <>
    <b>活跃人数</b>：该地区近 <i>30</i> 天内登录过的雷友人数。
  </>,
  <>
    <b>更新频率</b>：战力指数实时计算，活跃指数每小时更新；点击地区名可进入地区内页，查看该地区玩家的全级别成绩。
  </>,
];

// 地区内页规则（2026-10-14）：口径同雷界排行，仅限定地区
// 2026-11-10 张老师要求：新增「活跃」条目（7 日活跃值排序口径，与用户主页活跃值同源）
const AREA_INNER_RULES = [
  <>
    <b>统计口径</b>：与全国排行相同（历史最好成绩、审核通过即计入），仅统计该地区玩家。
  </>,
  <>
    <b>排序规则</b>：与全国排行相同（<i>9</i> 个排序维度，点击表头切换；时间升序、3BV/s 降序、活跃值降序）。
  </>,
  <>
    <b>活跃</b>：近 <i>7</i> 日活跃值（每日访问、练习、上传录像、发表评论都会计入，与用户主页活跃值同源，每小时左右刷新）——<i>0</i> 表示近 7 日无活跃记录。
  </>,
  <>
    <b>地区归属</b>：按注册资料中的地区统计；修改地区资料后实时生效。
  </>,
];

const AREA_RULES_EN = [
  <>
    <b>Region membership</b>: based on the region in the player&apos;s profile; players with no region or multiple regions set are excluded.
  </>,
  <>
    <b>Leading player</b>: follows the current sort — on the <i>Leading player</i> and <i>Power index</i> boards it is the region&apos;s highest-ranked player nationally (the Leading board itself is ordered by each region&apos;s leading player&apos;s national rank); on the <i>Activity index</i> board it is the highest nationally ranked listed player with a 7-day activity above <i>0</i> (&quot;None&quot; if nobody in the region is active).
  </>,
  <>
    <b>Power index</b>: every ranked player in the region contributes (total nationally ranked players − their own national rank); the index is the sum over all members.
  </>,
  <>
    <b>Activity index</b>: weighted from active players, this week&apos;s plays and videos (active players ×<i>20</i>). Plays earn points per game by 3BV completion: <i>Beg</i> complete <i>1</i> pt; <i>Int</i> complete <i>2</i> pts, over half <i>1</i> pt; <i>Exp</i> over-half discounted by completion rate ×<i>10</i> (complete = <i>10</i> pts) — partial boards still contribute; Custom complete <i>1</i> pt. Videos score by difficulty (<i>Beg ×1, Int ×2, Exp ×10</i>). Hourly updates.
  </>,
  <>
    <b>Active players</b>: members who logged in within the last <i>30</i> days.
  </>,
  <>
    <b>Update frequency</b>: power index in real time, activity index hourly; click a region name to open its page with all-level results.
  </>,
];

const AREA_INNER_RULES_EN = [
  <>
    <b>Scope</b>: same as the CN ranking (best historical results, counted once approved), restricted to players of this region.
  </>,
  <>
    <b>Sorting</b>: same as the CN ranking (<i>9</i> dimensions via headers; time ascending, 3BV/s descending, activity descending).
  </>,
  <>
    <b>Activity</b>: 7-day activity value (daily visits, plays, video uploads and comments all count — same source as the user page, refreshed roughly hourly); <i>0</i> means no activity in the last 7 days.
  </>,
  <>
    <b>Region membership</b>: based on the region in the player&apos;s profile; profile changes take effect immediately.
  </>,
];

export async function AreaRankingView({
  sp,
}: {
  sp: Record<string, string | undefined>;
}) {
  const area = (sp.name ?? "").trim();
  const { locale: areaLocale } = await getI18n();
  const areaEn = areaLocale === "en";

  // 地区内用户榜（移植 Ranking_Areas：全级别表，按 By 排序）
  if (area) {
    const by = parseRankingBy(sp.by);
    const page = Math.max(1, parseInt(sp.page ?? "1", 10) || 1);
    // 搜索定位落地行（whereami 302 携带 hl=<uid>，SSR 即高亮；2026-10-14 张老师要求地区排行支持搜索）
    const hl = Math.max(0, parseInt(sp.hl ?? "0", 10) || 0) || undefined;
    const [{ rows, total, pageSize }, session] = await Promise.all([
      getRankingTable(by, false, page, area),
      getSession(),
    ]);
    // 登录态：搜索框空输入推荐「自己」，名次为该地区内名次（与成绩榜同款的 SuggestUser 形态）
    let me:
      | { id: number; chineseName: string; englishName: string; sex: number; rank?: number }
      | undefined;
    if (session?.uid) {
      const [u, myRanks] = await Promise.all([
        prisma.user.findUnique({
          where: { id: BigInt(session.uid) },
          select: { id: true, chineseName: true, englishName: true, sex: true },
        }),
        getRankOfUsers([session.uid], by, false, area),
      ]);
      if (u) {
        me = {
          id: Number(u.id),
          chineseName: u.chineseName,
          englishName: u.englishName,
          sex: u.sex,
          rank: myRanks.get(Number(u.id)),
        };
      }
    }
    // 军衔列服务端预算（Feed 客户端零成本渲染）——SUB 制按主榜高级时间评定，
    // 与原 RankingTable 内部口径一致（NF 场景优先主榜回填值；地区内页恒主榜口径）
    // Phase 5：补旧版称号备选（地区榜行全部在榜）
    // 2026-11-06 总司令=动态阈值档（快照快于阈值即评定）
    const kingTh = await getThunderKingThreshold();
    const areaPairs = await dualTitles(
      rows.map((u) => ({ userId: Number(u.id), expTime: u.overallExpTime ?? u.scores.exp_time, ranked: true, sex: u.sex }))
    );
    const titledRows = await Promise.all(
      rows.map((u, i) => ({
        ...u,
        title: assessTitle(u.overallExpTime ?? u.scores.exp_time, kingTh),
        classic: areaPairs[i]?.c ?? null,
      }))
    );
    return (
      <div id="page" className="main ranking_old">
        <div className="box ranking_box">
          {/* head_dense：地区内页标记——页头容器查询空间不足时收紧 tabs 间距的
              最深档（2026-10-15 张老师「空间不够时缩小筛选项间距」方案） */}
          <div className="page_head head_dense">
            {/* 2026-11-10 张老师要求：标题改「XX地区排行」（原「地区排行（XX）」括号样
                式弃用）；「返回地区排行」按钮从页脚右侧移到标题右侧 */}
            <h1 className="page_title">
              {areaEn ? `${areaDisplay(area)} Ranking` : `${areaDisplay(area)}地区排行`}
              <Link
                href="/ranking?view=area"
                prefetch={false}
                className="button small area_back_btn"
                title={areaEn ? "Back to the region overview with map" : "回到带地图的地区排行总榜"}
              >
                {areaEn ? "Back" : "返回地区排行"}
              </Link>
            </h1>
            <RankingNav current="area" by={by} area={area} me={me} />
          </div>
          {/* 2026-10-15 张老师要求：老式分页（首页/上一页/末页）换成全站统一的
              「页码滑条 + 加载更多」（RankingFeed，增量走 /api/ranking/more?area=）。
              key 含 by/page/hl：软导航（排序切换、whereami 302 回跳）时强制重挂载，
              否则 Feed 的 useState(initial) 保留旧页数据、表格显示错页。
              2026-11-08 URI 统一：base 由 /area 改为 /ranking（params 带 view=area）
              2026-11-10 张老师要求：showAct=活跃列仅地区内页显示（AREA_COL_WIDTHS 13 列） */}
          <RankingFeed
            key={`${page}-${by}-${hl ?? 0}`}
            initial={titledRows}
            by={by}
            base="/ranking"
            params={{ view: "area", name: area }}
            total={total}
            pageSize={pageSize}
            initialHl={hl}
            showAct
            colWidths={AREA_COL_WIDTHS}
          />
        </div>
        {/* 规则板块：独立 box，与主卡片平级（2026-10-15 张老师要求，与各排行页同口径）。
            footer：登录未加入该地区排行时板块内底部「如何加入排行？」（2026-10-15 移入规则板块） */}
        <RankingRules
          title={areaEn ? `${areaDisplay(area)} Ranking Rules` : `地区排行规则（${areaDisplay(area)}）`}
          items={areaEn ? AREA_INNER_RULES_EN : AREA_INNER_RULES}
          footer={session?.uid && me?.rank === undefined ? <JoinRankingHelp en={areaEn} /> : undefined}
          smallSuffix={false}
        />
      </div>
    );
  }

  const order = parseAreaOrder(sp.order);
  const rows = await getAreaRanking(order);
  // 领军人物口径（2026-11-16 张老师定）：领军人物排行时=该地区全国名次最高者
  // （powerLead*，榜序按其全国名次排）；活跃指数排行=7 日活跃值>0 的上榜雷友中
  // 全国名次最高者（best*），无人活跃为「无」（缺位不评军衔）。
  // 军衔按高级时间评定（2026-10-13 SUB 制）——**对当前口径的领军评定**（领军档与
  // 战力档同取 powerLead*，2026-11-16 晚补：上一轮漏改此处致领军档军衔按活跃领军
  // 评定，缺位即空、在位即张冠李戴）；
  // 2026-11-06 总司令/雷帝=动态阈值档。缺位行不评称号（titles/classics 置空）。
  const usePowerLead = order === "power" || order === "best";
  const leadTh = await getThunderKingThreshold();
  const leadPairs = await dualTitles(
    rows.map((r) => {
      const missing = !usePowerLead && r.noActiveLeader;
      return {
        userId: usePowerLead ? r.powerLeadId : r.bestId,
        expTime: missing ? 0 : Number(usePowerLead ? r.powerLeadExpTime : r.bestExpTime) || 0,
        ranked: !missing,
        sex: usePowerLead ? r.powerLeadSex : r.bestSex,
      };
    })
  );
  const titles = await Promise.all(
    rows.map((r) => {
      const missing = !usePowerLead && r.noActiveLeader;
      if (missing) return "";
      return assessTitle(Number(usePowerLead ? r.powerLeadExpTime : r.bestExpTime), leadTh);
    })
  );

  return (
    <div id="page" className="main ranking_old two_columns">
      {/* 2026-10-15 张老师要求：规则、地图各自独立板块（与主卡片平级）。
          同日二轮：地图升到主卡片右侧（AreaRanking 渲染 .area_top 双栏）——
          two_columns 是 legacy 现成的双栏页宽口径（80% / max 960），否则 62% 竖版装不下两栏。
          表格与地图共用 hover 双向联动，须留在同一 client 组件里；页头与规则为服务端内容，以 props 传入。 */}
      {/* 规则板块由 AreaRanking 排布（2026-10-15 四轮：三块平铺 Grid 模板——
          ≥1188 双栏右列地图下方；769~1187 地图置顶降级、规则在排行板块下方） */}
      <AreaRanking
        rows={rows}
        titles={titles}
        classics={rows.map((r, i) => leadPairs[i]?.c ?? null)}
        order={order}
        head={
          <div className="page_head">
            <h1 className="page_title">{areaEn ? "Region Ranking" : "地区排行"}</h1>
            <RankingNav current="area" />
          </div>
        }
        rules={<RankingRules title={areaEn ? "Region Ranking Rules" : "地区排行规则"} items={areaEn ? AREA_RULES_EN : AREA_RULES} />}
      />
    </div>
  );
}
