// 比赛模式本盘 metric 值（score 域）客户端现算（2026-11-22 张老师需求：破纪录气泡）。
//
// 与服务端落库链（videoradar.analyzeVideo → video_metrics）同式同源：同一 replayCounts
// 计数（结算面板/下载录像唯一事实源）+ 同一公式，预演值与上传后权威落库值仅差
// ±0.001 级舍入（r3 三位小数在 ×1000 域恰是整数精度，气泡展示无感知）。
// 零依赖纯模块——core 内客户端 bundle 引用，不沾服务端 lib（prisma 链）。

/** score 域值（time=毫秒，3bv/3bvs/ioe/thrp/crossings=落库×1000；无效恒 0）。
 *  · time：ms 直接进（noRecord 盘调用方先闸，不进来）
 *  · 3bv：board3bv×1000
 *  · 3bvs：solved/秒 ×1000（= bvs 落库值×1000；ms>0 保底除法）＝ solvedBv×1e6/ms
 *  · ioe：solved/cl ×1000；thrp：solved/ce ×1000；crossings：cp×1000 */
export function localMetricScore(
  metric: string,
  ms: number,
  board3bv: number,
  solvedBv: number,
  cl: number,
  ce: number,
  crossings: number
): number {
  switch (metric) {
    case "time":
      return ms > 0 ? ms : 0;
    case "3bv":
      return board3bv > 0 ? board3bv * 1000 : 0;
    case "3bvs":
      return solvedBv > 0 && ms > 0 ? (solvedBv * 1000000) / ms : 0;
    case "ioe":
      return cl > 0 ? (solvedBv / cl) * 1000 : 0;
    case "thrp":
      return ce > 0 ? (solvedBv / ce) * 1000 : 0;
    case "crossings":
      return crossings > 0 ? crossings * 1000 : 0;
    default:
      return 0;
  }
}

/* digit_count 单盘合计分客户端现算（2026-12-25 破纪录预演补通，张老师反馈
   「扫完一盘怎么没有恭喜刷新成绩的提示」）。
   · 预演链路：mVal=本函数值 → pb 路由 → getTourScorePreview 以 digitScore 注入
     computePlayerScores digit 分支（池内视频服务端带 vals/board 重算）——
     「单盘合计分取最高 N 盘」口径与权威算分同一事实源；
   · 与服务端 digitCountValueStr/countDigitInStr（tour-metric）/renderBoard
     （rawvf）**同源同式零漂移**：两模块均零 prisma 依赖纯函数，客户端直引；
   · 逐项原始值与落库链（videoanalysis → video_metrics/video_info）同域：
     time=毫秒、3bv=board_3bv 个、3bvs=board_3bv×1e6/ms、ioe=board_3bv/Cl、
     stnb=原值（胜局 solved=board_3bv，与 pb 体 stnb 同式）；
   · 雷图串=纯雷图布局渲染（'*'/'0' → 八邻域雷数），与已翻开状态无关——
     客户端由 mines 布局直出，与落库 video_info.board 同一 renderBoard */
import { countDigitInStr, digitCountValueStr, type DigitCountItemKey } from "./tour-metric";
import { renderBoard } from "./rawvf";

export function digitScoreOf(
  items: readonly string[],
  digit: number,
  ms: number,
  board3bv: number,
  cl: number,
  stnbRaw: number,
  w: number,
  h: number,
  mines: ArrayLike<number>
): number {
  if (!Number.isInteger(digit) || digit < 0 || digit > 9 || !items.length) return 0;
  const vals: Partial<Record<DigitCountItemKey, number>> = {};
  if (ms > 0) vals.time = ms;
  if (board3bv > 0) vals["3bv"] = board3bv;
  if (board3bv > 0 && ms > 0) vals["3bvs"] = (board3bv * 1000000) / ms;
  if (board3bv > 0 && cl > 0) vals.ioe = board3bv / cl;
  if (stnbRaw > 0) vals.stnb = stnbRaw;
  let board = "";
  if (items.includes("map") && w > 0 && h > 0) {
    const grid: string[] = [];
    for (let y = 0; y < h; y++) {
      let row = "";
      for (let x = 0; x < w; x++) row += mines[y * w + x] ? "*" : "0";
      grid.push(row);
    }
    board = renderBoard(grid);
  }
  let s = 0;
  for (const item of items) {
    if (item === "map") continue;
    const raw = vals[item as DigitCountItemKey];
    if (raw !== undefined && raw > 0) s += countDigitInStr(digitCountValueStr(item as DigitCountItemKey, raw), digit);
  }
  if (items.includes("map")) s += countDigitInStr(board, digit);
  return s;
}
