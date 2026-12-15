// 录像列表：级别筛选 + 表头排序 + 加载更多
// 2026-09-24 张老师要求：列表参考 2008 版版式（Video_All 紧凑行 → VideoTable），
// 页头参考排行榜版式——h1 与全部筛选器（级别 tabs + 排序 tabs）都放进主体卡片内部。
// 同日二轮：老式翻页（Pager）改「加载更多」（左右布局：左=总数 右=按钮）。
// 2026-09-26 张老师要求：页面改双栏（复用首页 #home two_columns 版式，主栏宽度与首页一致），
// 右栏新增「热门录像」（至少两条评论，按上传时间倒序）与「统计」两个板块。
// 2026-10-15 张老师要求：右侧排序 tabs 去掉，换搜索框（搜玩家=筛其录像；搜时间成绩=
// 匹配所有显示相同的成绩；输中文出推荐下拉，与排行搜索同体验）；
// 排序改表头点击（成绩/3BV/3BV/s/评论/点击/上传时间），默认上传时间且不高亮，
// 其余排序列高亮表头与对应数据。
// 2026-10-16 晚（张老师拍板「切换」）：主栏换客户端壳 VideoListSection——切级别筛选、
// 点表头排序就地生效不导航不跳顶；搜索框仍软导航（key=author-time 重挂载换数据）。
// 2026-10-20 张老师要求：去掉右栏「热门录像」与「统计」（热门录像移首页替换排行前十），
// 页面改通栏（与排行页同版式：.main 单卡片、62% 流式宽）。
// 2026-10-20 二轮（张老师需求）：支持定向视图 author+level+3bv 全带时标题改为
// 「XXX的初级/中级/高级录像（3BV=XX）」（来自用户主页 3BV 收集格子点击），其余情况仍恒为「录像」；
// 定向视图下 3BV 列禁排序（整列同值无意义）。

import type { Metadata } from "next";
import { getVideoList } from "@/lib/queries";
import { prisma } from "@/lib/db";
import {
  LEVEL_NAMES,
  VIDEO_LEVELS,
  parseVideoListOrder,
  parseVideoListDir,
  type VideoLevel,
  type VideoListOrder,
  type VideoListDir,
} from "@/lib/config";
import { VideoListSection } from "@/components/VideoListSection";
import { getLocale } from "@/lib/i18n/server";
import { playerDisplayName } from "@/lib/i18n/core";

export const dynamic = "force-dynamic";

function parseLevel(v?: string): VideoLevel | "all" {
  return (VIDEO_LEVELS as readonly string[]).includes(v ?? "") ? (v as VideoLevel) : "all";
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}): Promise<Metadata> {
  const sp = await searchParams;
  // 定向视图（author+3bv 全带，与壳内 h1 同判定）：标题「XXX的初级录像（3BV=42）」，
  // 级别词随 URL level（all=「全部」）；仅 3bv（全站 BV 墙格子进入，2026-12-15）：
  // 「高级录像（3BV=42）」；其余恒「录像」
  const author = sp.author ? parseInt(sp.author, 10) || 0 : 0;
  const bv = parseInt(sp["3bv"]?.trim() ?? "", 10);
  const level = parseLevel(sp.level);
  if (!bv) return { title: "录像" };
  if (!author) return { title: `${LEVEL_NAMES[level]}录像（3BV=${bv}）` };
  const u = await prisma.user.findUnique({
    where: { id: BigInt(author) },
    select: { chineseName: true },
  });
  if (!u) return { title: "录像" };
  return { title: `${u.chineseName}的${LEVEL_NAMES[level]}录像（3BV=${bv}）` };
}

export default async function VideoListPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  // 当前语言：玩家筛选回显名随语言（英文名/中文名），见下方 authorName 查询
  const locale = await getLocale();
  const level = parseLevel(sp.level);
  const order: VideoListOrder = parseVideoListOrder(sp.order);
  // 排序方向（2026-10-23 升降序切换）：非法/缺省回退该列默认方向；
  // 显式态=URL 带 order（含 id）或 dir——显式态「上传时间」列也高亮出箭头
  const dir: VideoListDir = parseVideoListDir(sp.dir, order);
  const explicit = sp.order !== undefined || sp.dir !== undefined;
  const author = sp.author ? parseInt(sp.author, 10) || undefined : undefined;
  // 时间成绩搜索输入（秒字符串，如 37.29；非法输入忽略）
  const time = sp.time?.trim() || undefined;
  // 3BV 搜索输入（整数字符串，如 42；非法输入忽略，2026-10-20）
  const bv = sp["3bv"]?.trim() || undefined;
  // NF 筛选开关（2026-10-20 张老师要求）：URL nf=1 开启（只显示 NF 录像），默认关
  const nf = sp.nf === "1";

  const [{ videos, total, pageSize }, authorName] = await Promise.all([
    getVideoList({ level, order, dir, author, time, bv, nf, page: 1 }),
    // 玩家筛选回显姓名（搜索框显示当前筛选 + 定向视图标题用）。
    // 显示名随语言（2026-12-10 张老师报「搜索结果列表需要补充翻译」）：en 优先英文名、
    // 空回落中文（playerDisplayName，与站内玩家名口径一致）——否则英文站搜索框回显与
    // 「XXX的XX录像（3BV=xx）」标题都还是中文名。
    author
      ? prisma.user
          .findUnique({ where: { id: BigInt(author) }, select: { chineseName: true, englishName: true } })
          .then((u) => (u ? playerDisplayName(locale, u) : undefined))
      : Promise.resolve(undefined),
  ]);

  // 定向视图判定由壳内完成（authorName+bv 全带即定向：标题动态组装 + 禁 3BV 列排序），
  // 页面层只负责把筛选结果与 authorName 递进去

  return (
    <div id="page" className="main video_old">
      {/* 页头（h1+级别 tabs+搜索框）与表格都在壳组件内：级别/排序就地切换，
          搜索走软导航（author/time/3bv 变化由壳内 key 重挂载换入新数据） */}
      <VideoListSection
        initial={videos}
        total={total}
        pageSize={pageSize}
        level={level}
        order={order}
        dir={dir}
        explicit={explicit}
        author={author}
        authorName={authorName}
        time={time}
        bv={bv}
        nf={nf}
      />
    </div>
  );
}
