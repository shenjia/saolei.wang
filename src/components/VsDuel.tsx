// VS 对决页共享渲染（2026-11-11 张老师）：/vs/[id]（我 vs 对方，访问即落库）与
// /vs/[id]/[bid]（旁观双方对局，后台对决统计「观看」入口，不落库）共用同一套版面。
// 历史版面口径注释（布局六轮迭代 / 得分规则 / 格子配色等）随各段保留于此。
//
// 版面（二轮改版 2026-11-09 张老师反馈定稿）：
//   ① 对战主视觉：#page.main 主站标准宽度；左右两个独立 .box 玩家面板（结构严格
//      照抄侧栏玩家卡片 .user_card：头像/AvatarCell 姓名+性别/TitleBadge 军衔/ranks），
//      横线以下放实力雷达（无标题），中间 VS 战斗字标图标；
//   ② 纪录（3 级别 × 时间/3BV/s/STNB，共 9 行，22:02 张老师）：头部（标题+双方
//      得分框+胜数）移到板块盒外部（22:24）；盒内表格三列＝左成绩｜项目｜右成绩
//      （22:57 结果列删除），胜方成绩格加自己阵营实底（我蓝／对手玫红），
//      纪录名按胜方色渲染（我方胜蓝 / 对方胜玫红 / 平金 / 都无亮灰）；
//   ③ 各BV比拼：初级/中级/高级各一盒，头部同样在盒外；
//      每行格子严格按「我胜/我独有/都没有/对方独有/对方胜」重排，行 = 十位段
//      （初级首段 0-9，0/1 与 50/52/53 为补位空格归「都没有」区）；hover 出
//      三行气泡「BV = n / 我方名：xx.xx / 对方名：xx.xx」，胜方整行金色、负方亮灰；
//      2026-11-10 21:16 起：无行首范围、无行尾比分、无本级得分行、无底部图例/规则模块。
//   ⑤ 22:20/22:24 张老师：计分规则不在板块内部占用空间，合并成页面最下方唯一一份
//      独立说明（不带 .box 包裹），随赛后板块一起出现。
//   ⑥ 22:23/22:24 张老师：头部得分框＝玩家色实底圆角矩形（蓝底黑字/玫红底白字）；
//      红方胜数、独有数放在得分框左侧；标题与双方统计整行在板块盒外部。
//   ④ 2026-11-10 第五轮：结果板块已删，总分挂 VS 两侧；赛前隐藏一切数字/胜败字/
//      下方板块，只留「战前预估评价 + 决出胜负按钮」；点击后按钮渐隐、评价渐隐、
//      两侧面板向左右滑开，再跑分；跑分完成下方板块才出现、图标下方换成赛后评价
//      （详见 VsScoreBoard 状态机）。
// 得分规则（张老师 2026-11-09 定，2026-11-12 10:26 改纪录权重，2026-11-14 13:42 再改平局
// 口径）：纪录 9 行按初/中/高 3/5/7 分权重计（优者满分、平局各得权重一半 1.5/2.5/3.5、
// 独有 0.25）；三级别 BV 格每胜一局固定 1 分、平局各 0.5、独有 0.25。页面底部「计分规则」
// 文案见 VS_RULE_TEXT。

import Link from "next/link";
import { notFound } from "next/navigation";
import { getVsData, getVsHistory, recordVsDuel, type VsCell, type VsLevelPk, type VsPlayer, type VsRecRow } from "@/lib/vs";import { scoreTime } from "@/lib/format";
import { AREA_OVERSEAS, areaDisplay, LEVEL_SHORT } from "@/lib/config";
import { AvatarCell, TitleBadge } from "@/components/Cells";
import { VsNameRow } from "@/components/VsNameRow";
import { RankNum } from "@/components/RankNum";
import { AvatarImg } from "@/components/AvatarImg";
import { DefaultAvatar } from "@/components/DefaultAvatar";
import { RadarChart } from "@/components/RadarChart";
import { VsScoreBoard } from "@/components/VsScoreBoard";
import { VsSwapX } from "@/components/VsSwapX";
import { AvatarFollowBtn } from "@/components/AvatarFollowBtn";
import type { VsPickPlayer } from "@/components/VsPick";
import { getHeaderUser } from "@/lib/usercard";
import { followingSet } from "@/lib/follow";
import { getI18n } from "@/lib/i18n/server";

const LEVEL_CN: Record<string, string> = { beg: "初级", int: "中级", exp: "高级" };
/** 级别标准配色：初绿 / 中橙 / 高黄（与 3BV 收集等板块同源） */
const LEVEL_COLOR: Record<string, string> = { beg: "#a6e22e", int: "#fd971f", exp: "#e6db74" };

/** 页面最下方「计分规则」（2026-11-14 13:42 张老师逐字指定文案；22:20 改为只出现
 *  一次）：此前纪录 / 初级 / 中级 / 高级四个板块各内嵌一份相同说明，占板块内部空间，
 *  现合并为 below 末尾唯一一份独立段落（不带 .box），不占任何板块盒内空间。 */
const VS_RULE_TEXT =
  "初中高级纪录胜一局3/5/7分，平各得一半；BV胜一局计1分，独有计0.25分，平各得0.5";
/** 规则行下方的致谢声明（2026-11-11 02:00 张老师逐字指定，02:06 去掉「声明」两字） */
const VS_DECLARE_TEXT =
  "BV对抗系统借鉴了钟言开发的小瞄机器人，特在此表示感谢";
async function VsRule() {
                   const { t } = await getI18n();
  return (
    <div className="vs_rule">
      <p className="vs_rule_line">
        <span className="vs_rule_label">{t("规则：")}</span>
        <span className="vs_rule_text">{t(VS_RULE_TEXT)}</span>
      </p>
      <p className="vs_rule_line vs_declare">{t(VS_DECLARE_TEXT)}</p>
    </div>
  );
}

/** 格子归属配色（与 globals.css .vs_c 同步维护：改这里必须改 CSS 注释说明）。
 *  2026-11-10 张老师：我的颜色一律用蓝（#66d9ef 系）不用绿；
 *  对方一律玫瑰红（评级 A 色太鲜艳，18:01 回退）；none=空格暗底 */
const CELL_BG: Record<VsCell["out"], string> = {
  p1: "#66d9ef", // 我胜：蓝色实底（与雷达/主页同款）
  u1: "#1e3a45", // 我独有：深底蓝字
  tie: "#e6db74", // 平局：黄底黑字
  u2: "#46222f", // 对方独有：深底玫瑰红字
  p2: "#e34f8c", // 对方胜：玫瑰红实底
  none: "#2b2b26", // 双方都没有：空格暗底灰字
};
const CELL_FG: Record<VsCell["out"], string> = {
  p1: "#272822",
  u1: "#66d9ef",
  tie: "#272822",
  u2: "#e874ab",
  p2: "#ffffff",
  none: "#565549",
};

const CELL_ORDER: Record<VsCell["out"], number> = {
  p1: 0, u1: 1, none: 2, tie: 2, u2: 3, p2: 4,
};
function orderCells(cells: VsCell[]): VsCell[] {
  return [...cells].sort((a, b) => CELL_ORDER[a.out] - CELL_ORDER[b.out] || a.bv - b.bv);
}

/** BV 格 hover 气泡（2026-11-10 21:32 张老师定）：三行
 *  「BV = n / 我方玩家名：xx.xx / 对方玩家名：xx.xx」——A/B 是玩家名占位符，
 *  不是字面 A/B。首行「BV = 」暗灰、数字亮灰（等号左右各一空格）；
 *  胜方整行金色 #fdc61a、负方整行亮灰 #b1b1a4；平局/双方都没有时两行均亮灰。
 *  纯 CSS :hover 显隐（收集墙 .tip 同款暗底描边气泡），零客户端 JS。
 *  2026-11-11 张老师：有录像的格子改为链接（新标签页开对应录像页）——
 *  我胜/我独有开我方录像、对方胜/对方独有开对方录像、**平局开对方录像**（张老师指定）；
 *  双方都没有的空格仍是不带链接的 span。 */
function cellVideo(c: VsCell): number {
  if (c.out === "p1" || c.out === "u1") return c.v1;
  if (c.out === "p2" || c.out === "u2") return c.v2;
  if (c.out === "tie") return c.v2; // 平局：打开对方的录像页
  return 0;
}
async function VsCellSpan({ c, name1, name2 }: { c: VsCell; name1: string; name2: string }) {
                                                                                       const { t } = await getI18n();
  // 22:44 张老师：气泡里没有成绩的一侧显示「无录像」（原「—」弃用）
  const a = c.t1 !== null ? scoreTime(c.t1) : t("无录像");
  const b = c.t2 !== null ? scoreTime(c.t2) : t("无录像");
  const aWin = c.out === "p1" || c.out === "u1";
  const bWin = c.out === "p2" || c.out === "u2";
  const vid = cellVideo(c);
  const style = { background: CELL_BG[c.out], color: CELL_FG[c.out] };
  const body = (
    <>
      {c.bv}
      <i className="vs_tip">
        <span className="vs_tip_bv">BV{" "}={" "}<b>{c.bv}</b></span>
        <span className={aWin ? "vs_tip_rec vs_tip_gold" : "vs_tip_rec"}>{name1}：{a}</span>
        <span className={bWin ? "vs_tip_rec vs_tip_gold" : "vs_tip_rec"}>{name2}：{b}</span>
      </i>
    </>
  );
  if (vid > 0) {
    return (
      // target=_blank 必配 prefetch={false}（全站铁律）；移动端 tap 后新标签页打开，
      // 本页保留，pointerdown 委托的 .vs_tip_on 切换照常生效
      <Link
        className="vs_c"
        href={`/video/${vid}`}
        target="_blank"
        rel="noopener"
        prefetch={false}
        style={style}
        title={t("查看对应录像")}
      >
        {body}
      </Link>
    );
  }
  return (
    <span
      className="vs_c"
      tabIndex={0} /* 21:46：移动端 tap 聚焦后由 :focus 显示气泡，点另一格自动转移 */
      style={style}
    >
      {body}
    </span>
  );
}

/** 级别板块（2026-11-10 21:13 起第六轮改版）：初级/中级/高级各一个独立盒。
 *  · 标题居中，左右两端为本级汇总「玩家名：x分 n胜 m独有」（21:32 张老师：
 *    A/B 是玩家名占位符，一律渲染真实姓名，hover 完整名走 title）。
 *  · 每行格子严格按五类顺序重排；行首 BV 范围、行尾分段比分、板块尾部「本级得分」
 *    行、标题边「总bv数」小字均已去掉（张老师 21:16）；格子区占满整个板块宽度。
 *  · 所有行共用同一套等宽列（列数＝本级别最多格子数，注入 --vs_cols）。 */
/** 板块头部一侧汇总（21:36 / 21:45 / 22:33/22:34 张老师）：玩家名 24px 加粗阵营色；
 *  得分恢复**玩家色文字**（22:33：不要背景框了）——我蓝 / 对手玫红；
 *  红蓝两侧同序：名字 → 得分 → 胜 → 独有（22:34：红方得分恢复到胜数前面）；
 *  胜数金、但**胜数为 0 时亮灰**（22:34）；独有数亮灰；单位暗灰，字号 22/20
 *  （比名字小两号阶梯），单位前留一空格；移动端隐藏「玩家名：」只留统计。
 *  纪录板块同款头部（没有「独有」段，solo 省略时该段不渲染）。 */
async function VsLevelStat({
  name, total, win, solo, side,
}: { name: string; total: number; win: number; solo?: number; side: "a" | "b" }) {
                                                                                  const { t, locale } = await getI18n();
  // en 胜场单位用复数 wins（结算大字才是 Win/Lose，词典「胜」= Win）
  const winUnit = locale === "en" ? "wins" : t("胜");
  const plain = `${name}: ${total.toFixed(2)} ${t("分")} ${win} ${winUnit}${solo === undefined ? "" : ` ${solo} ${t("独有")}`}`;
  // 2026-12-18 张老师（英文版移动端）：一行统计「22.00 pts 1 wins 84 unique」太长，
  // 与居中标题重叠——en 下给统计加 .vs_lv_rows，移动端媒体查询里按 .vs_lv_row
  // 拆「分/胜/独有」三行纵排（zh 一行放得下，维持原样）。PC 端两语言均不变
  // （.vs_lv_row 是行内 span，桌面单行渲染零差异）。
  const rows = locale === "en";
  return (
    <span className={`vs_lv_stat vs_lv_stat_${side}${rows ? " vs_lv_rows" : ""}`} title={plain}>
      <b className="vs_lv_name">{name}：</b>
      <span className="vs_lv_row">
        <b className="vs_lv_score">{total.toFixed(2)}</b>{" "}<i className="vs_lv_unit">{t("分")}</i>
      </span>
      {" "}<span className="vs_lv_row">
        <b className={`vs_lv_win${win === 0 ? " vs_lv_win_zero" : ""}`}>{win}</b>{" "}<i className="vs_lv_unit">{winUnit}</i>
      </span>
      {solo !== undefined && (
        <>{" "}<span className="vs_lv_row">
          <b className="vs_lv_solo">{solo}</b>{" "}<i className="vs_lv_unit">{t("独有")}</i>
        </span></>
      )}
    </span>
  );
}

async function VsLevelBox({ pk, name1, name2 }: { pk: VsLevelPk; name1: string; name2: string }) {
  const { locale: lvLocale } = await getI18n();
  // 21:42 张老师：整行（十位段）双方都没有任何纪录时不画这一行——
  // 判定用「任一方有纪录」而非格子归属，平局（tie，双方都有成绩）仍算有数据。
  // --vs_cols 也只按可见行算，避免隐藏的空行仍决定列宽。
  const visibleBands = pk.bands.filter((band) =>
    band.cells.some((c) => c.t1 !== null || c.t2 !== null));
  const cols = Math.max(1, ...visibleBands.map((b) => b.cells.length));
  return (
    // 22:24 张老师：标题与双方统计整行移到板块盒**外部**（.vs_lv_head 在 .box 之上），
    // 板块盒里只放格子，头部与盒子一起套进 .vs_lvblk 控制上下间距。
    <div className="vs_lvblk">
      <div className="vs_lv_head">
        <VsLevelStat name={name1} total={pk.total1} win={pk.win1} solo={pk.u1} side="a" />
        <h1 className="gray">
          <span style={{ color: LEVEL_COLOR[pk.level] }}>{lvLocale === "en" ? LEVEL_SHORT[pk.level as keyof typeof LEVEL_SHORT] ?? pk.level : LEVEL_CN[pk.level]}</span>
        </h1>
        <VsLevelStat name={name2} total={pk.total2} win={pk.win2} solo={pk.u2} side="b" />
      </div>
      <div className="box vs_lvbox">
        <div className="vs_lvbody">
          <div className="vs_lvmain" style={{ "--vs_cols": cols } as React.CSSProperties}>
            {visibleBands.map((band) => (
              <div className="vs_bandrow" key={band.lo}>
                <div className="vs_mid">
                  {orderCells(band.cells).map((c) => (
                    <VsCellSpan key={c.bv} c={c} name1={name1} name2={name2} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 玩家面板：结构严格照抄侧栏玩家卡片 .user_card 上半部（横线以上），
    横线以下放实力雷达（2026-11-09 二轮：去掉「实力」二字标题）。
    accent 缺省＝主页同款默认青蓝（2026-11-10 张老师：自己的雷达不改色）
    swapHref：给「换人」X 按钮（2026-11-11 14:38 张老师：对决页左右卡片 hover
    也可换人）——复用竞技场 .vs_swap 骑线样式（.vs_panel hover 显隐同款），
    点击回竞技场并保留另一侧玩家（href 由调用方按保留侧拼好）。 */
async function VsPanel({ p, accent, swapHref, side, viewerId, viewerFollowing }: { p: VsPlayer; accent?: string; swapHref?: string; side?: "l" | "r"; /** 观看者 id（0=未登录）：非本人头像 hover 出关注按钮（2026-11-19 张老师） */ viewerId?: number; /** 观看者是否已关注该玩家（按钮初始态） */ viewerFollowing?: boolean }) {
                                                                                                                                                                                                                                                                                  const { t } = await getI18n();
  const own = viewerId === p.id;
  return (
    <div className="box vs_panel">
      {swapHref && side && (
        /* 16:36 张老师：换人不清屏——拦截导航广播 vs_swap，由 VsScoreBoard 就地
            清对应卡片切回竞技场形态（历史对决板块保留）；href 仅作降级 */
        <VsSwapX side={side} href={swapHref} />
      )}
      <div className="user_card">
        <div className="ucd_top">
          <div className="ucd_left">
            <span className="fol_wrap ucd_fol_wrap">
              <Link
                className="avatar_link"
                href={`/user/${p.id}`}
                target="_blank"
                prefetch={false}
                title={t("进入{name}的地盘", { name: p.name })}
              >
                {/* 无头像：军衔制下按性别给军装默认头像（72px 位走 mid 档，与玩家卡片同款），
                    旧版称号仍 no.jpg（2026-11-11）；有头像走 mid 档 WebP，缺档 onError 回退原图
                    （2026-11-13 35193 破图教训：生产 mid 档生成失败 404，裸 <img> 直接破图） */}
                {p.avatarIsDefault ? (
                  <DefaultAvatar sex={p.sex} size="mid" className="ucd_avatar" alt={p.name} />
                ) : (
                  <AvatarImg
                    src={p.avatarUrl}
                    fallback={p.avatarOrigUrl}
                    className="ucd_avatar"
                    alt={p.name}
                  />
                )}
              </Link>
              {/* 关注按钮（2026-11-19 张老师：对决页头像处补齐全站关注入口）：hover 头像浮现，看自己不渲染 */}
              {!own && (
                <AvatarFollowBtn uid={p.id} sex={p.sex} loggedIn={(viewerId ?? 0) > 0} following={!!viewerFollowing} />
              )}
            </span>
          </div>
          <div className="ucd_right">
            {/* 姓名 + 性别 + 军衔：与侧栏卡片同一套 AvatarCell + TitleBadge 组件 */}
            {/* VsNameRow：军衔名显示不下就整段隐藏、只留徽章（2026-12-09 张老师定） */}
            <VsNameRow>
              <AvatarCell id={p.id} name={p.name} englishName={p.en} sex={p.sex} gender="small" link />
              <TitleBadge title={p.militaryTitle} classic={p.classicTitle} link />
            </VsNameRow>
            {/* 地区 / 全国排名：与玩家卡片 .ranks 同构（海外玩家口径一致） */}
            <div className="ranks">
              {p.area === AREA_OVERSEAS ? (
                p.areaRank !== null ? (
                  <span className="rank_line">
                    <RankNum text={t("海外第{n}名", { n: p.areaRank })} n={p.areaRank} /></span>
                ) : (
                  <span className="rank_line ranks_overseas">{t("海外玩家")}</span>
                )
              ) : (
                <>
                  {p.areaRank !== null ? (
                    <span className="rank_line">
                      <RankNum text={t("{area}第{n}名", { area: t(areaDisplay(p.area)), n: p.areaRank })} n={p.areaRank} /></span>
                  ) : (
                    <span className="rank_line ucd_null">{t("未加入地区排行")}</span>
                  )}
                  {p.natRank !== null ? (
                    <span className="rank_line">
                      <RankNum text={t("全国第{n}名", { n: p.natRank })} n={p.natRank} /></span>
                  ) : (
                    <span className="rank_line ucd_null">{t("未加入全国排行")}</span>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
        <hr className="ucd_hr" />
        {p.radar.length > 0 && (
          <div className="vs_radar">
            <RadarChart data={p.radar} accent={accent} />
          </div>
        )}
      </div>
    </div>
  );
}

/** 纪录行成绩格（21:53 张老师）：格内不再放「胜/负/平」字标，也不再用旧的
 *  深绿/浅玫红半行底色；只有胜方那一侧加自己的阵营实底（我蓝 / 对手玫红）。
 *  2026-11-14：平局行两侧成绩格都铺金底（整行金底黑字，张老师定）。
 *  2026-11-11 张老师：纪录中所有成绩格都可点击，新标签页打开对应录像页
 *  （time/3bvs 六项=user_scores 纪录盘、STNB 三行=user_stnb_best 最优盘）。 */
async function RecScore({ mark, side, score, video }: { mark: VsRecRow["mark"]; side: "l" | "r"; score: string; video: number }) {
                                                                                                                            const { t } = await getI18n();
  const winSide = side === "l" ? "p1" : "p2";
  const bg = mark === winSide ? (side === "l" ? "half_p1" : "half_p2") : mark === "tie" ? "half_tie" : "";
  return (
    <td className={`vs_half vs_half_${side} ${bg}`}>
      {video > 0 ? (
        <Link
          className="vs_score"
          href={`/video/${video}`}
          target="_blank"
          rel="noopener"
          prefetch={false}
          title={t("查看对应录像")}
        >
          {score}
        </Link>
      ) : (
        <span className="vs_score">{score}</span>
      )}
    </td>
  );
}

/** 纪录行两端得分列（2026-11-12 10:27 张老师；11:00 改；2026-11-14 再改）：每行
 *  左右各加一列——胜方用玩家色加粗大字号（26px，行高 28px 上限的小一号）显示该行
 *  得分（双有胜＝该级权重 3/5/7，**平局行两侧各得权重一半 1.5/2.5/3.5**（13:42 口径，
 *  JS 数字直渲染，尾零自然裁掉），独有胜按规则口径 0.25），失败/空行**不再显示 0、
 *  留空**。pts 与纪录板块总分 rec1/rec2 同源（lib/vs 逐行求和一致）。 */
function RecPts({ pts, mark, side }: { pts: number; mark: VsRecRow["mark"]; side: "l" | "r" }) {
  const win = mark === (side === "l" ? "p1" : "p2") && pts > 0;
  const tie = mark === "tie" && pts > 0;
  return (
    <td
      className={`vs_pts vs_pts_${side}${win ? ` pts_win_${side === "l" ? "p1" : "p2"}` : ""}${tie ? " pts_tie" : ""}`}
    >
      {win || tie ? pts : ""}
    </td>
  );
}

/** 浏览器标签页标题（2026-11-10 张老师定）：「左方名 vs 右方名」，
 *  与页面左右布局同序；站点后缀由根布局 title.template 统一拼接。
 *  这里只取姓名两条轻量查询，不复用 getVsData（会重复拉 BV/雷达/STNB 全量数据）。
 *  任一方查不到姓名 → 退回通用「玩家对战」（不暴露对局信息）。 */
export async function getVsDuelTitle(uid1: number, uid2: number): Promise<string> {
  const [n1, n2] = await Promise.all([getHeaderUser(uid1), getHeaderUser(uid2)]);
  if (!n1 || !n2) return "玩家对战";
  return `${n1.chineseName} vs ${n2.chineseName}`;
}

/** 对决页主体（对战与旁观共用）：
 *  · 每次登录访问都落 vs_duel（10 分钟窗口去重在函数内）：2026-11-13 张老师
 *    定口径——发起者＝访问者，**不一定是参赛双方**（指定 A、B 两人 PK 的旁观
 *    访问同样落库、进其「历史对决」），user_id/target_id=参赛双方页面左/右。
 *  · 「历史对决」板块翻页改客户端（VsHistFeed + PageSlider，15:48 张老师改版），
 *    不再走 URL ?page=N。自动跑分交接见统一路由页（sessionStorage）。
 *  uid1===uid2（含本人直连自己、旁观传同 id）：走「不能和自己比拼」兜底提示。 */
export async function VsDuelView({
  uid1,
  uid2,
  swapMe = null,
  histHidden = false,
  histUid,
}: {
  uid1: number;
  uid2: number;
  /** 登录者自己的竞技场卡片（16:36 张老师：换人就地清卡回竞技场用；旁观者
   *  非对决双方时由统一路由页额外装配，对决双方本人复用 p1/p2 转换） */
  swapMe?: VsPickPlayer | null;
  /** 自动跑分交接（17:24 张老师：竞技场点一决胜负落地瞬间历史闪现又消失）——
   *  统一路由页读到新鲜 vs_autorun cookie 时为 true，历史板块首帧即不渲染 */
  histHidden?: boolean;
  /** 登录者 id（2026-11-13 张老师定口径：「历史对决」＝登录者**发起**的所有
 *  对决——访问即发起，旁观指定他人 PK 也算；落库/查询都以登录者为准） */
  histUid: number;
}) {
    const { t } = await getI18n();
  // 不能和自己比拼：入口按钮已灰置，直连 URL 兜底提示
  if (uid1 === uid2) {
    return (
      <div id="page" className="main vs_page">
        <div className="box vs_self">
          <h1>{t("不能和自己比拼")}</h1>
          <p>{t("换一个对手试试？")}</p>
        </div>
      </div>
    );
  }

  const data = await getVsData(uid1, uid2);
  if (!data) notFound();
  const { p1, p2, levels, recRows, rec1, rec2, bv1, bv2, preComment, preTone, postComment } = data;

  // 观看者对双方的关注态（2026-11-19 张老师：对决页头像处补关注按钮）——
  // histUid=登录者（旁观者/对决双方本人），一次批量查两个目标；换人回竞技场后
  // 卡片按钮初始态由 /api/follow/status 客户端补查（与关注列表翻页同模式）
  const folSet = await followingSet(histUid, [uid1, uid2]);

  const total1 = rec1 + bv1;
  const total2 = rec2 + bv2;
  const winner = total1 === total2 ? 0 : total1 > total2 ? 1 : 2;

  // en 显示名（2026-12-09 张老师定）：取英文名第一段（如 "Zhang Shen Jia"→"Zhang"），
  // 无英文名回落原 name；zh 版不变
  const { locale: vsLocale } = await getI18n();
  const vsEn = vsLocale === "en";
  const enFirst = (p: VsPlayer) => (vsEn && p.en.trim() ? p.en.trim().split(/\s+/)[0] : p.name);
  const disp1 = enFirst(p1);
  const disp2 = enFirst(p2);

  /** 对决卡片 → 竞技场卡片（16:36 张老师：换人就地清卡——两形状字段同构，
   *  只差 scores，显式摘除；radar/头像/称号等全量复用，零额外查询） */
  const toPick = (p: VsPlayer): VsPickPlayer => ({
    id: p.id,
    name: p.name,
    en: p.en,
    sex: p.sex,
    avatarUrl: p.avatarUrl,
    avatarOrigUrl: p.avatarOrigUrl,
    avatarIsDefault: p.avatarIsDefault,
    militaryTitle: p.militaryTitle,
    classicTitle: p.classicTitle,
    area: p.area,
    areaRank: p.areaRank,
    natRank: p.natRank,
    radar: p.radar,
  });

  // 日期时间（16:26 张老师：进页立刻呈现——服务端算好传 VsScoreBoard，不再等
  // 客户端水合后填空。格式同原客户端实现「YYYY年M月D日 HH:MM」）
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const duelDateStr = vsLocale === "en"
    ? `${now.toLocaleString("en-US", { month: "short" })} ${now.getDate()}, ${now.getFullYear()} ${hhmm}`
    : `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${hhmm}`;

  // 对决记录落库（2026-11-11 张老师定：后台「今日胜负」KPI + /admin/vs 对决统计页）：
  // 每次有效访问一行，比分/结果为本次渲染快照；10 分钟窗口去重在函数内，失败静默。
  // 2026-11-13 张老师定口径：发起者＝访问者 histUid（**不一定是参赛双方**，指定
  // A、B 两人 PK 的旁观访问同样落库），user_id/target_id=参赛双方页面左/右，
  // 比分/结果不再翻转（s1=左方、s2=右方）
  await recordVsDuel(histUid, uid1, uid2, total1, total2);

  // 21:55 张老师：纪录板块头部「胜数」＝该方占优的纪录行数（mark=p1/p2，含独有局）
  const recWin1 = recRows.filter((r) => r.mark === "p1").length;
  const recWin2 = recRows.filter((r) => r.mark === "p2").length;

  // 「历史对决」板块（2026-11-11 14:38 张老师）：日期下分割线**默认显示**，线下
  // 标题（字体同纪录「纪录」h1.gray，15:48 改小）+ 两玩家发起的最近对决（时间/
  // 挑战双方/比分/胜负结果，胜负平用后台 admin_tag 同款标签，玩家名后跟性别+军衔
  // 同玩家卡片渲染）；15:48 改版：底部全站通用「加载更多 + 页码滑条」翻页器
  // （VsHistFeed 客户端组件，/api/vs/history 追加/跳页）。常显板块——赛前即渲染，
  // 开跑后由 VsScoreBoard 按舞台状态整体摘除。
  // 2026-11-13 张老师定口径：＝**登录者发起的**所有对决——访问即发起，指定
  // A、B 两人 PK 的旁观对决也算；恒按登录者（initiator）查。
  // 17:24 张老师：竞技场自动跑分交接（vs_autorun cookie）由统一路由页读出传
  // histHidden——SSR 首帧就不渲染历史，修掉「落地瞬间历史闪现又消失」。
  const hist = await getVsHistory(histUid, 1, 10);

  // 2026-11-10 第五轮：下面所有板块交给客户端舞台（VsScoreBoard）控制显隐——
  // 赛前完全不挂载，点「决出胜负」跑分完成后才出现。RSC 节点可作为 props 传入客户端边界。
  // 21:16/21:17 张老师：标题一律居中；得分规则说明、图例/胜负统计模块全部去掉，
  // 最底部只留三个级别板块。
  const below = (
    <>
      {/* ① 纪录（22:23 / 22:24 / 22:57 张老师）：头部（标题+双方得分框+胜数）移到板块盒外部；
          盒内表格三列＝左成绩｜项目｜右成绩（结果列已删）；胜方成绩格加自己的阵营实底，
          纪录名按胜方色渲染（我方胜蓝 / 对方胜玫红 / 平金 / 都无亮灰）。 */}
      <div className="vs_lvblk">
        <div className="vs_lv_head">
          <VsLevelStat name={disp1} total={rec1} win={recWin1} side="a" />
          <h1 className="gray">{t("纪录")}</h1>
          <VsLevelStat name={disp2} total={rec2} win={recWin2} side="b" />
        </div>
        <div className="box" id="vs_records">
          <div className="vs_lvbody">
            <div className="vs_lvmain">
              <table className="vs_rec" cellPadding={0} cellSpacing={0}>
                <tbody>
                  {recRows.map((row) => (
                    <tr key={row.label}>
                      <RecPts pts={row.pts1} mark={row.mark} side="l" />
                      <RecScore mark={row.mark} side="l" score={row.s1} video={row.v1} />
                      <th className={`vs_item item_${row.mark}`}>{t(row.label)}</th>
                      <RecScore mark={row.mark} side="r" score={row.s2} video={row.v2} />
                      <RecPts pts={row.pts2} mark={row.mark} side="r" />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* ② 各BV比拼：初级/中级/高级各一个独立板块（无图例/规则尾部模块） */}
      <div id="vs_bv">
        {levels.map((pk) => (
          <VsLevelBox key={pk.level} pk={pk} name1={disp1} name2={disp2} />
        ))}
      </div>

      {/* ③ 22:20 张老师：所有计分规则合并到页面最下方，独立成段，不占板块内部空间 */}
      <VsRule />
    </>
  );

  return (
    <div id="page" className="main vs_page">
      <VsScoreBoard
        total1={total1}
        total2={total2}
        winner={winner}
        preComment={preComment}
        preTone={preTone}
        postComment={postComment}
        opponentId={uid2}
        dateStr={duelDateStr}
        swap={swapMe ? { me: swapMe, left: toPick(p1), right: toPick(p2) } : null}
        hist={{ rows: hist.rows, total: hist.total, pageSize: hist.pageSize }}
        histHidden={histHidden}
        leftPanel={
          <VsPanel p={p1} side="l" swapHref={`/vs?/${uid2}`} viewerId={histUid} viewerFollowing={folSet.has(uid1)} />
        }
        rightPanel={
          <VsPanel p={p2} accent="#e34f8c" side="r" swapHref={`/vs/${uid1}`} viewerId={histUid} viewerFollowing={folSet.has(uid2)} />
        }
        below={below}
      />
    </div>
  );
}
