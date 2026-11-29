// 录像列表加载骨架（2026-11-28）：
// 作用同 ranking/loading.tsx——让 <Link> 默认预取拿到「layout + 骨架」（本页
// force-dynamic 且读 searchParams，无 loading 边界时点进录像列表必等服务端整页渲染）。
// 外框与 VideoListSection 壳同构（#page.main.video_old > .box.video_box > .page_head >
// h1.page_title），标题用本页通用「录像」：定向视图（author+3bv 全带）的动态标题
// （「XXX的初级录像（3BV=42）」）依赖用户名查询，骨架期不查库，真实内容到达后由壳内 h1 替换。
// 内容区 = 1 条表头 + 20 行占位，尺寸按 dev 实测对齐真实首屏（表头 32px、行高 33px）。
// ⚠️ loading.tsx 不接收任何 props（同 ranking/loading.tsx 注释，实证取 searchParams 直接 500）。
//    不做任何主动滚动（useNoJump 铁律）。

export default function Loading() {
  return (
    <div id="page" className="main video_old">
      <div className="box video_box">
        <div className="page_head">
          <h1 className="page_title">录像</h1>
        </div>
        <div className="video_skeleton" aria-hidden="true">
          <div className="video_skeleton_head" />
          {Array.from({ length: 20 }, (_, i) => (
            <div key={i} className="video_skeleton_row" />
          ))}
        </div>
      </div>
    </div>
  );
}
