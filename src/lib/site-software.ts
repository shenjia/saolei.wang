// 本站软件标识转出口（2026-12-09，随「domain 抽成配置」一并收口）
//
// ⚠️ 这些值与域名只是**恰好同形**，性质完全不同：它们是写进录像文件（EVF Program 字段）与
//    video.software 列的**数据契约**——rawvf.ts 用它们识别本站录像，多条 SQL 按它们精确过滤，
//    上传路由按它们决定收/拒。英文站**不会**改这些值。
//
// 定义的**唯一来源**仍是各自原模块（含口径注释）；这里只做转出口 + 清单，给「按本站软件名
// 过滤」的 SQL 一个统一的参数来源。不要在这里另写字面量——两份定义迟早改一处漏一处
// （大小写尤其致命：ONLINE_PROGRAM_MARKER 是小写 saolei.wang 开头，路由用 includes() 匹配）。
//
// ⚠️ 服务端专用（会拖入录像模块）；客户端组件不要 import 本文件。

export { RANKED_SOFTWARE } from "./evfwrite";
export { ONLINE_PROGRAM_MARKER } from "./avfwrite";
export { PRACTICE_REP_SOFTWARE } from "./config";

import { RANKED_SOFTWARE } from "./evfwrite";
import { ONLINE_PROGRAM_MARKER } from "./avfwrite";
import { PRACTICE_REP_SOFTWARE } from "./config";

/** 会出现在 video.software 列的本站软件名全集（SQL `software IN (...)` 的参数来源）。
 *  口径＝「库内 software 列」。比赛模式只是 EVF Program 字段显示名带 "Tournament"，
 *  库里判等用的仍是 RANKED_SOFTWARE，故不单列。 */
export const SITE_SOFTWARE_NAMES: readonly string[] = [
  RANKED_SOFTWARE,
  ONLINE_PROGRAM_MARKER,
  PRACTICE_REP_SOFTWARE,
];
