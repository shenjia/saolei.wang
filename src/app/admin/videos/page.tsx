// 管理后台 · 录像管理（2026-09-24）
// 全量录像检索与处置：级别 / 状态 / NF / 时间范围 / 玩家，行内可审核、下载、彻底删除。
// 2026-10-23：tbody 收进客户端 AdminVideoTable——「播放」列（点击列前）弹全屏播放器
// （与审核页同一套）；「时间」列成绩＝新标签页打开前台录像详情页。
// 2026-12-02（张老师需求）：比赛列未挂接直接显示「无」（行内挂接收口到比赛详情页）；
// 新增「比赛」筛选（全部/非比赛/逐场）；排序下拉去掉「最新上传」（默认即最新上传）。

import Link from "next/link";
import { Suspense } from "react";
import { getSession } from "@/lib/auth";
import { USER_ROLE } from "@/lib/config";
import { getVideoListAdmin, type VideoFilter } from "@/lib/admin/data";
import { AdminFilters } from "@/components/admin/AdminFilters";
import { AdminCard, AdminPager } from "@/components/admin/Widgets";
import { AdminVideoTable } from "@/components/admin/AdminVideoTable";
import DuplicateHashView from "@/components/admin/DuplicateHashView";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata = { title: "录像管理 | 管理后台" };

type SP = Record<string, string | undefined>;

export default async function AdminVideosPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  // 视图切换（2026-11-11 张老师定：重复 hash 组并入本页，不占导航）：
  // ?dup=1 为重复组视图，其余为录像列表视图
  const dupView = sp.dup === "1";
  const session = await getSession();
  const isSuper = session?.role === USER_ROLE.ADMINISTRATOR;

  if (dupView) {
    return (
      <>
        <div className="admin_page_head">
          <h1>录像管理</h1>
          <span className="sub">
            视图：<Link className="link" href="/admin/videos">录像列表</Link> · <b>重复 hash 组</b>
            {" · "}字节级重复上传核查 · 仅人工参考，处置永远人工决定
          </span>
        </div>
        <DuplicateHashView sp={sp} />
      </>
    );
  }

  const filter: VideoFilter = {
    q: sp.q,
    level: sp.level,
    status: sp.status,
    nf: sp.nf,
    software: sp.software,
    comp: sp.comp,
    from: sp.from,
    to: sp.to,
    order: sp.order,
    page: Math.max(1, parseInt(sp.page ?? "1", 10) || 1),
  };
  const { rows, total, pageSize, page } = await getVideoListAdmin(filter);
  // 全量比赛选项（2026-12-02 张老师需求：比赛筛选下拉用；挂接入口在比赛详情页「添加录像」）
  const comps = (await prisma.tournament.findMany({
    orderBy: { id: "asc" },
    select: { id: true, name: true, shortName: true },
  })).map((c) => ({ id: Number(c.id), name: c.name, shortName: c.shortName }));

  return (
    <>
      <div className="admin_page_head">
        <h1>录像管理</h1>
        <span className="sub">
          视图：<b>录像列表</b> · <Link className="link" href="/admin/videos?dup=1">重复 hash 组</Link>
          {" · "}共 {total.toLocaleString("zh-CN")} 条命中当前条件
        </span>
      </div>

      <AdminCard tight>
        <Suspense fallback={<div className="admin_filterbar">筛选项加载中…</div>}>
          <AdminFilters
            fields={[
              { name: "q", type: "search", placeholder: "录像 ID / 玩家 ID / 玩家姓名" },
              {
                name: "level",
                type: "select",
                prefix: "级别",
                options: [["", "全部级别"], ["beg", "初级"], ["int", "中级"], ["exp", "高级"]],
              },
              {
                name: "status",
                type: "select",
                prefix: "状态",
                options: [
                  ["", "全部状态"],
                  ["10", "待审核"],
                  ["20", "已通过"],
                  ["0", "已屏蔽"],
                ],
              },
              { name: "nf", type: "select", prefix: "玩法", options: [["", "全部"], ["0", "标雷"], ["1", "无标 NF"]] },
              {
                name: "software",
                type: "select",
                prefix: "软件",
                options: [
                  ["", "全部软件"],
                  ["arbiter", "Arbiter"],
                  ["clone", "Minesweeper Clone"],
                  ["vienna", "Vienna"],
                  ["saoleiwang", "Saolei.wang 在线"],
                  ["yuan", "元扫雷"],
                  ["none", "未知/缺失"],
                ],
              },
              {
                name: "comp",
                type: "select",
                prefix: "比赛",
                options: [
                  ["", "全部"],
                  ["none", "非比赛"],
                  ...comps.map((c) => [String(c.id), c.name] as [string, string]),
                ],
              },
              { name: "from", type: "date", prefix: "上传自" },
              { name: "to", type: "date", prefix: "至" },
              {
                name: "order",
                type: "select",
                prefix: "排序",
                options: [
                  ["", "默认"],
                  ["old", "最早上传"],
                  ["time", "用时最快"],
                  ["board", "3BV 最高"],
                  ["click", "点击最多"],
                ],
              },
            ]}
          />
        </Suspense>

        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th className="c">ID</th>
                <th>玩家</th>
                <th className="c">级别</th>
                <th className="num">时间</th>
                <th className="num">3BV/s</th>
                <th className="num">3BV</th>
                <th className="c">玩法</th>
                <th>软件</th>
                <th className="c">状态</th>
                <th>审核</th>
                <th className="c">播放</th>
                <th className="num">点击</th>
                <th className="num">下载</th>
                <th className="num">评论</th>
                <th>上传</th>
                <th>比赛</th>
                <th>操作</th>
              </tr>
            </thead>
            <AdminVideoTable rows={rows} isSuper={isSuper} />
          </table>
        </div>

        <AdminPager base="/admin/videos" params={sp} page={page} total={total} pageSize={pageSize} />
      </AdminCard>

      <AdminCard title="操作说明">
        <div className="admin_note">
          · <b>通过</b>会按审核管线写入录像成绩表、更新玩家最好成绩并发布纪录动态（与前台审核完全同一套逻辑）。<br />
          · <b>屏蔽</b>会把该录像从成绩表移除；若它是玩家的最好成绩，则自动用次优录像顶替，没有次优才清零。<br />
          · <b>删除</b>（仅超管）先执行屏蔽回退成绩，再清理 video / video_info / video_stat / 评论 / 引用动态，不可恢复。<br />
          · 审核管线要求「先下载观看再审核」，批量审核请到<Link href="/admin/review"> 录像审核 </Link>（那里带下载按钮与勾选）。
        </div>
      </AdminCard>
    </>
  );
}
