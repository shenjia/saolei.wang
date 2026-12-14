// 首页加载骨架（2026-12-15）：
// 作用同 ranking/loading.tsx / video/loading.tsx 判例——让 <Link> 预取拿到「layout + 骨架」，
// 数据未就绪（缓存未命中/登录态盐换键重建）时骨架即时上屏、真实内容流式替换，点击跳转零白屏。
// 首页在根路径（src/app/page.tsx），无法像子页面那样放目录级 loading.tsx——直接放
// src/app/loading.tsx 会成为根段边界波及所有一级页（练习/纪录/称号/比赛等会拿到首页形状的
// 骨架）。故把首页移入路由组 (home)（URL 不变），本文件即首页专属 loading 边界。
// ⚠️ loading.tsx 不接收任何 props（同 ranking/loading.tsx 判例，实证取 searchParams 直接 500）。
// 外框与真实首页同构（#page.two_columns > ul#home > li.main + li.sidebar，两栏宽度由既有
// CSS 决定），盒壳直接复用 .box 白底描边——用户先看到的就是真实框架，灰条占位条在盒内。
// 尺寸按 dev 实测对齐访客桌面首屏（2026-12-15 无头浏览器量化，两轮校准）：
//   主栏 头条 392 / 新闻 592 / 录像 990；侧栏 按钮行 50 / 今日练习 51 /
//   每日一星 242 / 入伍新兵 257 / 论坛新帖 257 / 热门录像 355 / 稀有地图 262 / 站点统计 347。
//   行高：主栏普通行 28（新闻）、录像行 52（矮胖三列行）、侧栏行 22（紧凑），
//   各盒行数按高度就近取值（替换瞬间高度基本不跳动，实测残差 ≤12px）。
// 骨架不做动态板块（个人块/管理员行/浮层都随真实内容流式到达）；纯灰条无 shimmer（同判例：
// 预取→导航链路里动画重复触发观感更差）；无文字——不产生英文站闪中文问题，也不查 i18n。

export default function Loading() {
  return (
    <div id="page" className="two_columns">
      <ul id="home" className="home_skel" aria-hidden="true">
        <li className="main">
          {/* 移动端（≤880 单列带）置顶「开始练习」大按钮占位：桌面隐藏，同真实页口径 */}
          <div className="home_skel_topbtn" />
          {/* 头条板块（392） */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_body home_skel_body--headlines">
              {Array.from({ length: 9 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
          {/* 新闻（592） */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_body">
              {Array.from({ length: 15 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
          {/* 录像（990）：级别选择器占位条 + 52px 矮胖行 */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_filter" />
            <div className="home_skel_body home_skel_body--video">
              {Array.from({ length: 15 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
        </li>
        <li className="sidebar">
          {/* 「开始练习」按钮行（50）+「今日练习」行（51） */}
          <div className="home_skel_btn" />
          <div className="home_skel_btn home_skel_btn--low" />
          {/* 每日一星（242） */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_body home_skel_body--tight">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
          {/* 入伍新兵（257） */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_body home_skel_body--tight">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
          {/* 论坛新帖（257） */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_body home_skel_body--tight">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
          {/* 热门录像（355） */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_body home_skel_body--tight">
              {Array.from({ length: 10 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
          {/* 稀有地图（262） */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_body home_skel_body--tight">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
          {/* 站点统计（347） */}
          <div className="box">
            <div className="home_skel_title" />
            <div className="home_skel_body home_skel_body--tight">
              {Array.from({ length: 10 }, (_, i) => (
                <div key={i} className="home_skel_row" />
              ))}
            </div>
          </div>
        </li>
      </ul>
    </div>
  );
}
