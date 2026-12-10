// 排行榜加载骨架（2026-11-28）：
// 让 <Link> 默认预取能拿到「layout + 骨架」（本页 force-dynamic 且读 searchParams，
// 无 loading 边界时 Link auto 预取拿不到任何页面数据，点进排行页必等服务端整页渲染）。
// 骨架外框与 page.tsx 主返回块同构（#page.main.ranking_old > .box.ranking_box >
// .page_head > h1.page_title），保证软导航切入时外框高度稳定、不发生布局跳动。
// 内容区 = 1 条表头 + 20 行占位，尺寸按 dev 实测对齐真实首屏（表头 32px、行高 31px），
// 真实内容流式到达时整体替换、页面高度基本不变。
// ⚠️ loading.tsx 不接收任何 props（Next 文档："Loading UI components do not accept any
//    parameters"——2026-11-28 实证：按 page 签名取 searchParams 直接 500）。故标题用通用
//    「排行榜」而不按 view 细分：所有带参 URL（?view=bv|stnb|grow|…）共享同一份骨架缓存，
//    h1 一行文字随真实内容替换、高度不变。不做任何主动滚动（useNoJump 铁律）。
// 英文站（2026-12-10 i18n）：骨架标题随站点语言（"Ranking"）——它是流式到达前用户先看到的
//    一屏，硬编码中文会在英文站闪一下中文。loading.tsx 可为 async 服务端组件，按 Host 取语言。

import { getI18n } from "@/lib/i18n/server";

export default async function Loading() {
  const { locale } = await getI18n();
  return (
    <div id="page" className="main ranking_old">
      <div className="box ranking_box">
        <div className="page_head">
          <h1 className="page_title">{locale === "en" ? "Ranking" : "排行榜"}</h1>
        </div>
        <div className="ranking_skeleton" aria-hidden="true">
          <div className="ranking_skeleton_head" />
          {Array.from({ length: 20 }, (_, i) => (
            <div key={i} className="ranking_skeleton_row" />
          ))}
        </div>
      </div>
    </div>
  );
}
