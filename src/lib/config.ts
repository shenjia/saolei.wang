// 扫雷网领域配置，移植自 2013 版 PHP 的 *Config.php

export const LEVELS = ["beg", "int", "exp", "sum"] as const;
export type Level = (typeof LEVELS)[number];
/** 2026-11-10 地区内页「活跃」列虚拟级别：byLevelOrder 把 by=act 映射为 level="act"，
 *  数据源切 user_activity_snapshot（快照表），不落 user_scores 字段映射 */
export type RankLevel = Level | "act";

export const ORDERS = ["time", "3bvs"] as const;
export type Order = (typeof ORDERS)[number];

// time 升序（越小越好），3bvs 降序（越大越好）
export const ORDER_DIRECTION: Record<Order, "asc" | "desc"> = {
  time: "asc",
  "3bvs": "desc",
};

export const LEVEL_NAMES: Record<Level | "all", string> = {
  all: "全部",
  beg: "初级",
  int: "中级",
  exp: "高级",
  sum: "总计",
};

/** 级别短名（2026-12-09 张老师定：所有级别名统一用 Beg、Int、Exp）——**仅英文站的表头 /
 *  筛选 tab / 级别标签**等「孤立标签」场景用；中文站表头不变（仍显示 LEVEL_NAMES 的
 *  初级 / 中级 / 高级 / 总计）。整句里的级别名两种语言都仍走 LEVEL_NAMES（英文全称
 *  Beginner / Intermediate / Expert，如「高级纪录 < 35秒」→ "Expert record < 35s"）。
 *  与世界榜既有表头 Beg/Int/Exp/Sum 一致；不经翻译层。
 *  取用方式：表头处 `locale === "en" ? LEVEL_SHORT[lv] : t(LEVEL_NAMES[lv])`。 */
export const LEVEL_SHORT: Record<Level | "all", string> = {
  all: "All",
  beg: "Beg",
  int: "Int",
  exp: "Exp",
  sum: "Total",
};

export const ORDER_NAMES: Record<Order, string> = {
  time: "时间纪录",
  "3bvs": "3BVS纪录", // 2026-09-24 张老师定：写法用 3BVS（不带斜杠），2013 版原文是 3BV/s
};

export const RANKING_PAGESIZE = 20;

// ---------- 排行榜排序列（2008 版 By 参数：级别×成绩类型合成一列） ----------
// 2026-11-10 张老师要求：新增「活跃」列（by=act，7 日活跃值 user_activity_snapshot.
// active_points，每分钟刷新）——地区内页（/ranking?view=area&name=xx）按活跃值排序，
// 数据源/口径与用户主页活跃值、领军人物判定同源；不受 8 列成绩快照/落盘链路影响。
export const RANKING_BYS = [
  "beg_time", "beg_3bvs",
  "int_time", "int_3bvs",
  "exp_time", "exp_3bvs",
  "sum_time", "sum_3bvs",
  "act",
] as const;
export type RankingBy = (typeof RANKING_BYS)[number];

export function parseRankingBy(v?: string): RankingBy {
  return (RANKING_BYS as readonly string[]).includes(v ?? "") ? (v as RankingBy) : "sum_time";
}

/** by 拆成级别 + 成绩类型（复用 SCORE_FIELD 命名规则）；act 是快照表特列（level="act"），
 *  调用方（queries 榜单三函数）据此切数据源，不落 user_scores 字段映射 */
export function byLevelOrder(by: RankingBy): { level: RankLevel; order: Order } {
  if (by === "act") return { level: "act", order: "time" };
  const [level, order] = by.split("_") as [Level, Order];
  return { level, order };
}

// ---------- BV 收集榜排序列（2026-10-13 张老师需求：排行榜 NF 后新增 BV 榜） ----------
export const BV_RANKING_BYS = ["total", "beg", "int", "exp"] as const;
export type BvRankingBy = (typeof BV_RANKING_BYS)[number];

export function parseBvRankingBy(v?: string): BvRankingBy {
  return (BV_RANKING_BYS as readonly string[]).includes(v ?? "") ? (v as BvRankingBy) : "total";
}

export const VIDEO_PAGESIZE = 20;
/** 关注/粉丝列表每页条数（2026-11-18 关注系统） */
export const FOLLOW_LIST_PAGESIZE = 20;
export const HOME_TOP_NUMBER = 10;
export const HOME_NEWBIE_NUMBER = 5;
// 首页「新闻」初始条数（2026-09-24 张老师要求：30 → 20 → 15，标题由「雷界快讯」改「动态」；
// 2026-10-15 张老师要求 15 → 17 → 16，与录像同为 16 条（左右栏底部对齐口径）；
// 2026-10-22 张老师要求 16 → 18；2026-10-25 张老师要求 18 → 20；
// 2026-11-02 张老师要求 20 → 18；2026-12-12 张老师要求 18 → 15（头条板块上线腾版面））
export const HOME_NEWS_NUMBER = 15;
// 首页「最新录像」初始条数（2026-09-24 新增版块，初值 20 → 15；
// 2026-10-15 张老师要求 15 → 17 → 16；2026-10-22 张老师要求 16 → 18；
// 2026-10-25 张老师要求 18 → 20；2026-11-02 张老师要求 20 → 24）
export const HOME_VIDEO_NUMBER = 24;
/** 首页「热门录像」席位数（2026-10-25 张老师定 8；签名默认值即此，page 与预热零参调用同参） */
export const HOME_HOT_VIDEO_NUMBER = 8;
/** 首页访客链路缓存 TTL（秒）：preheat.ts 在 TTL−60s 前自驱刷新对应条目，
 *  各 unstable_cache 条目与预热注册行必须引用本常量（禁止写字面量），改动一处全局生效 */
export const REVALIDATE_HOME_CACHE = 300;
// 首页「最新录像」防刷屏配额（2026-10-23 张老师定）：发现流按 (用户, 级别) 分区，
// 每人每级别最多露最新 N 盘；纪录盘（user_scores(_nf) 12 个 *_video 指针指向的
// 当前个人最好成绩）不占配额、永不被挤。仅首页发现流生效，/video 列表保持全量。
export const FEED_USER_LEVEL_QUOTA = 3;
// 首页侧栏「论坛新帖」条数（2026-10-14 为「开一局」按钮 8 → 6；
// 2026-10-15 首页两版块各减 1 条后实测：6 条时左右栏底部仅差 6px，7 条则右栏长出 24px，故维持 6；
// 2026-10-22 张老师要求 6 → 5，腾出的位置给「热门录像」+1 条对冲）
export const HOME_BBS_NUMBER = 5;

// ---------- 评论（移植 CommentConfig） ----------
// 2026-09-26 张老师要求：录像页初始最多显示 10 条，其余走「加载更多」
export const COMMENT_TOP_NUMBER = 10;
export const COMMENT_PAGESIZE = 15;
export const COMMENT_CONTENT_LIMIT = 100;
export const COMMENT_STATUS = { NORMAL: 0, DELETED: -1 } as const;

// ---------- UGC 内容审核状态（2026-10-13 引入 AI 后置审核） ----------
// comment / bbs_post / bbs_reply 三张表共用同一套 status 语义：
// 2026-10-27 张老师定：敏感词前置拦截、AI/人审一律后置——
//    0  正常（公开）
//    5  AI 存疑 → 转人工复核（前台照常公开展示，仅后台待审队列出现）
//   -1  删除 / 屏蔽（软删，不公开）
// 前台查询一律 status in [0,5]；待审被管理员删除（→-1）才从展示面消失。
export const CONTENT_STATUS = { NORMAL: 0, PENDING: 5, DELETED: -1 } as const;

/** 该状态是否计入冗余条数（video_stat.comments / bbs_post.replies）——正常与待审均计入
 *  （2026-10-27：待审内容前台可见，条数不回退；删除态不计） */
export function countsInTotal(status: number): boolean {
  return status === CONTENT_STATUS.NORMAL || status === CONTENT_STATUS.PENDING;
}

/** 状态中文名（管理后台展示用） */
export const CONTENT_STATUS_NAMES: Record<number, string> = {
  0: "正常",
  5: "待审",
  "-1": "已删除",
};

// 动态「加载更多」每页条数（移植 NewsConfig::PAGESIZE）
export const NEWS_PAGESIZE = 20;
// 用户主页动态初始条数（2026-09-24 张老师要求 15 → 10；2026-10-15 张老师要求 10 → 12）
export const USER_NEWS_NUMBER = 12;
// 用户主页历程初始条数（2026-09-24 张老师要求与动态一致改 10；2026-10-15 张老师要求 10 → 12）
export const USER_HISTORY_NUMBER = 12;
// 用户主页录像版块初始条数（2026-09-26 张老师要求默认 10 条，与动态/纪事同口径；2026-10-15 10 → 12；2026-10-25 张老师要求 12 → 20）
export const USER_VIDEO_NUMBER = 20;

// （2026-10-18 张老师定：军衔制回归 19 档总司令~列兵——人神界体系撤销，本节回退 10-16 定稿版；
//   2026-11-03 张老师扩档：士兵段拆五档，军衔制 22 档总司令~新兵——改善新手升级体验）
// ---------- 军衔（移植 TitleConfig） ----------

export const TITLES = [
  "总司令", "大元帅", "元帅", "大将", "上将", "中将", "少将",
  "大校", "上校", "中校", "少校",
  "上尉", "中尉", "少尉",
  "上士", "中士", "下士",
  "上等兵", "一等兵", "二等兵", "列兵", "新兵",
] as const;

export const TITLE_CLASSES: Record<string, string> = {
  总司令: "supreme",
  大元帅: "grand",
  元帅: "marshal",
  大将: "general", 上将: "general", 中将: "general", 少将: "general",
  大校: "colonel", 上校: "colonel", 中校: "colonel", 少校: "colonel",
  上尉: "captain", 中尉: "captain", 少尉: "captain",
  上士: "sergeant", 中士: "sergeant", 下士: "sergeant",
  // 2026-11-03 张老师扩档：士兵五档上等兵/一等兵/二等兵/列兵/新兵，同 private 色系
  上等兵: "private", 一等兵: "private", 二等兵: "private", 列兵: "private", 新兵: "private",
  // 预备役：未加入排行的玩家（2026-09-23 新增，用 legacy 的 new 灰色）
  预备役: "new",
};

// 军衔配色，与全站文字色一致（用于分布图条形等场景）
// 注意：grand 按 2026-09-23 张老师要求用元帅同款金黄 #e6db74（globals.css 已覆盖 legacy 深红 #c60d46）
// 2026-10-16 新增 supreme（总司令，第 19 级 SUB30）：首页标题金 #fdc61a（张老师定，与暗金区分一档）
export const TITLE_CLASS_COLORS: Record<string, string> = {
  supreme: "#fdc61a",
  grand: "#e6db74",
  marshal: "#e6db74",
  general: "#f79646",
  colonel: "#e26b0a",
  captain: "#9bbb59",
  sergeant: "#b1b1a4",
  private: "#939387",
  new: "#636359",
};

export const TITLE_COLORS: Record<string, string> = Object.fromEntries(
  Object.entries(TITLE_CLASSES).map(([t, c]) => [t, TITLE_CLASS_COLORS[c] ?? "#668cba"])
);

// 军衔评定使用 高级时间（exp_time）
// 2026-10-13 张老师改版：由总计时间相对阈值（distribution 表）改为高级时间绝对阈值（SUB 制）
export const TITLE_LEVEL: Level = "exp";
export const TITLE_ORDER: Order = "time";

// 各军衔的高级时间上限（毫秒，与 TITLES 按下标一一对应：
// 大元帅=35s … 上等兵=120s、一等兵=150s、二等兵=200s、列兵=300s；新兵无上限（>300s 即新兵））
// 2026-10-16 张老师新增总司令档（SUB30）；2026-10-19 张老师改口径：
// 总司令不再按 SUB30 绝对阈值，改「雷界排行第一人」（总计时间 TOP1，与旧体系「雷帝」同源）；
// 2026-11-06 张老师终版：isKing 身份特判下线，总司令=动态阈值档（getThunderKingThreshold，
// ≈现役第二名高级最好成绩），不占本档位、阈值不对外显示；
// 2026-11-03 张老师扩档：士兵段拆五档（上等兵/一等兵/二等兵/列兵/新兵）——
// 本数组=大元帅~列兵 20 档（总司令/新兵不占档）
export const TITLE_THRESHOLDS: number[] = [
  35000, 40000, 42000, 45000, 48000, 50000, 52000, 55000, 58000, 60000,
  63000, 66000, 70000, 80000, 90000, 100000, 120000, 150000, 200000, 300000,
];

// 军衔卡片/详情页的条件文案（放人数下方一行、暗灰居中，如「高级纪录 < 40秒」，数字稍亮）
// 值为 [前缀, 数字] 二元组；数字部分渲染时用 <em> 提亮（预备役无数字，第二段为整段文案）
// 总司令（2026-10-19 改口径）：条件=雷界排行第一人，无数字段
export const TITLE_CONDITIONS: Record<string, [string, string]> = {
  总司令: ["全国排行第一人", ""],
  大元帅: ["高级纪录 < ", "35秒"],
  元帅: ["高级纪录 < ", "40秒"],
  大将: ["高级纪录 < ", "42秒"],
  上将: ["高级纪录 < ", "45秒"],
  中将: ["高级纪录 < ", "48秒"],
  少将: ["高级纪录 < ", "50秒"],
  大校: ["高级纪录 < ", "52秒"],
  上校: ["高级纪录 < ", "55秒"],
  中校: ["高级纪录 < ", "58秒"],
  少校: ["高级纪录 < ", "60秒"],
  上尉: ["高级纪录 < ", "63秒"],
  中尉: ["高级纪录 < ", "66秒"],
  少尉: ["高级纪录 < ", "70秒"],
  上士: ["高级纪录 < ", "80秒"],
  中士: ["高级纪录 < ", "90秒"],
  下士: ["高级纪录 < ", "100秒"],
  上等兵: ["高级纪录 < ", "120秒"],
  一等兵: ["高级纪录 < ", "150秒"],
  二等兵: ["高级纪录 < ", "200秒"],
  列兵: ["高级纪录 < ", "300秒"],
  新兵: ["高级纪录 ≥ ", "300秒"],
  预备役: ["未加入排行", ""],
};

/** 军衔条件文案 → 纯文本（气泡 tooltip 用，如「高级纪录 < 40秒」） */
export function titleConditionText(t: string): string {
  const c = TITLE_CONDITIONS[t];
  return c ? c[0] + c[1] : "";
}

// 固定编制军衔（2013 版按人数编制，2026-10-13 改 SUB 绝对阈值制后仅作历史参考，不再参与评定；
// 总司令 2026-10-16 新增、大校 2026-10-17 除名，均不属现行编制体系，不列入）
export const FIXED_TITLES = ["大元帅", "元帅", "大将", "上将", "中将", "少将"] as const;

// 2013 版按比例编制（历史参考，SUB 制下不再使用；总司令同理不列入）
export const TITLE_DISTRIBUTION: Record<string, number> = {
  大元帅: 1,
  元帅: 10,
  大将: 30,
  上将: 60,
  中将: 100,
  少将: 150,
  大校: 0.03,
  上校: 0.07,
  中校: 0.12,
  少校: 0.18,
  上尉: 0.25,
  中尉: 0.33,
  少尉: 0.42,
  上士: 0.52,
  中士: 0.63,
  下士: 0.75,
  上等兵: 0.88,
  列兵: 1.0,
};

// ---------- 旧版称号（2008 版，按高级纪录评定，军衔页旁列参考） ----------
// 颜色照搬 saolei.net-2008/asp/Models/Css/2008.css 的同名 class；
// 例外（2026-10-18 张老师三轮定色，原 2008 版黄/绿太刺眼）：
//   雷帝=#FFCC00、雷圣=#e6db74（互换）、雷神=上尉绿 #9bbb59

export const OLD_TITLES: { name: string; color: string; condition: string }[] = [
  { name: "雷帝", color: "#FFCC00", condition: "全国排行第一人" },
  { name: "雷圣", color: "#e6db74", condition: "高级纪录 50 秒以内" },
  { name: "雷神", color: "#9bbb59", condition: "高级纪录 50～60 秒（GG）" },
  { name: "雷仙", color: "#FFCCCC", condition: "高级纪录 50～60 秒（mm）" },
  { name: "状元", color: "#ffffff", condition: "高级纪录 60～61 秒" },
  { name: "榜眼", color: "#ffffff", condition: "高级纪录 61～63 秒" },
  { name: "探花", color: "#ffffff", condition: "高级纪录 63～66 秒" },
  { name: "进士", color: "#e0e0e0", condition: "高级纪录 66～70 秒" },
  { name: "举人", color: "#cccccc", condition: "高级纪录 70～80 秒" },
  { name: "秀才", color: "#aaaaaa", condition: "高级纪录 80～90 秒" },
  { name: "书生", color: "#888888", condition: "高级纪录 90～100 秒" },
  { name: "童生", color: "#777777", condition: "高级纪录 100 秒以上" },
  { name: "布衣", color: "#666666", condition: "未加入排行" },
];

// ---------- 评级（移植 GradeConfig） ----------

export const GRADES = ["SSS", "SS", "S", "A", "B", "C", "D", "E", "F"] as const;

export const GRADE_PERCENTS = [100, 90, 80, 70, 60, 50, 35, 15, 5];

// ---------- 录像（移植 VideoConfig） ----------

export const VIDEO_LEVELS = ["beg", "int", "exp"] as const;
export type VideoLevel = (typeof VIDEO_LEVELS)[number];

/**
 * 级别运行时断言（2026-10-27 SQL 注入加固）：
 * 原生 SQL 里凡出现 `v.level = '${level}'` 这类字面量拼接，值一律先用它包一层——
 * 把「调用方都过了 parseLevel」的口头约定变成运行时自证。传脏值立即抛错（500 进日志、
 * 一眼能查到调用点），绝不静默拼进 SQL。
 * 返回类型同时把 string 收窄成 VideoLevel，拼接处免 cast。
 */
export function assertVideoLevel(v: string): VideoLevel {
  if (!(VIDEO_LEVELS as readonly string[]).includes(v)) {
    throw new Error(`assertVideoLevel: invalid video level ${JSON.stringify(v)}`);
  }
  return v as VideoLevel;
}

// 录像列表排序列（2026-10-15 张老师需求：表头点击排序，去掉右侧排序 tabs）。
// id=上传时间（默认，倒序）；time=成绩（升序，快在前）；3bv=3BV（降序，大在前）；
// 3bvs=3BV/s（降序，快在前，排除运气盘：初级 3BV<10、中/高级 3BV<4，见 MIN_3BV_FOR_3BVS）；
// comments/clicks=评论/点击（降序，多在前）
// 2026-10-20 张老师需求：新增 ioe/stnb（效率/判雷，video_metrics 指标列，降序大在前，
// 无指标行的录像不参与排序——老录像跑批已全量覆盖，仅个别解析失败/屏蔽盘缺行）
// 2026-11-22 张老师需求：新增 crossings/thrp（比赛计分项排序——惜步杯录像区表头
// Crossings 列可点击按 crossings 排；video_metrics.cp/thrp 列，crossings 越少越好升序、
// thrp 越大越好降序；仅比赛详情页录像区使用，/video 列表页无此两列不受影响）
export const VIDEO_LIST_ORDERS = [
  "id",
  "time",
  "3bv",
  "3bvs",
  "ioe",
  "stnb",
  "comments",
  "clicks",
  "crossings",
  "thrp",
  // digit_count 比赛录像区「得分」列（2026-12-25 张老师需求）：单盘合计分排序键——
  // 仅比赛录像区认（getTourVideosPage 内非 digit 比赛回 id 兜底）；主列表无此列，
  // 手工 URL order=dscore 落 join 路径按上传时间序兜底，无副作用
  "dscore",
] as const;
export type VideoListOrder = (typeof VIDEO_LIST_ORDERS)[number];

export function parseVideoListOrder(v?: string): VideoListOrder {
  return (VIDEO_LIST_ORDERS as readonly string[]).includes(v ?? "") ? (v as VideoListOrder) : "id";
}

// 排序方向（2026-10-23 张老师需求：表头点击升降序切换 + 方向箭头高亮）
export const VIDEO_LIST_DIRS = ["asc", "desc"] as const;
export type VideoListDir = (typeof VIDEO_LIST_DIRS)[number];

/** 各列首次点击的默认方向（沿用原排序语义）：成绩=升序（快在前），
 *  其余全部降序（大/多/新在前）；id=上传时间默认倒序（最新在前） */
export const VIDEO_LIST_DEFAULT_DIR: Record<VideoListOrder, VideoListDir> = {
  id: "desc",
  time: "asc",
  "3bv": "desc",
  "3bvs": "desc",
  ioe: "desc",
  stnb: "desc",
  comments: "desc",
  clicks: "desc",
  crossings: "asc",
  thrp: "desc",
  // digit_count 得分（2026-12-25）：次数越多越好，降序大在前
  dscore: "desc",
};

/** URL dir 参数解析：非法/缺省回退该列默认方向 */
export function parseVideoListDir(dir: string | undefined, order: VideoListOrder): VideoListDir {
  return dir === "asc" || dir === "desc" ? dir : VIDEO_LIST_DEFAULT_DIR[order];
}

/** 时间成绩搜索输入（秒）：1-3 位整数，最多 3 位小数（如 37 / 37.2 / 37.29） */
export const VIDEO_TIME_INPUT_RE = /^\d{1,3}(?:\.\d{1,3})?$/;

/** 3BV 搜索输入：1-3 位整数（2~999，与站内 3BV 值域一致） */
export const VIDEO_3BV_INPUT_RE = /^\d{1,3}$/;

/** 3BV 搜索输入 → 3BV 值（1~999 内合法；0 不合法——无 3BV 为 0 的有效录像） */
export function parseVideo3bv(v?: string): number | null {
  if (!v || !VIDEO_3BV_INPUT_RE.test(v)) return null;
  const n = parseInt(v, 10);
  return n >= 1 && n <= 999 ? n : null;
}

/**
 * 时间成绩搜索输入 → 匹配窗口 [lo, hi)（毫秒）。
 * 「匹配所有时间相同的成绩」= 显示值相同（2026-11-05 全站时间成绩升 3 位小数后，
 * 显示值 = 精确毫秒，显示相同 ⇔ 毫秒相同）：窗口 [ms, ms+1) 即精确匹配。
 */
export function parseVideoTimeWindow(t?: string): [number, number] | null {
  if (!t || !VIDEO_TIME_INPUT_RE.test(t)) return null;
  const ms = Math.round(parseFloat(t) * 1000);
  return [ms, ms + 1];
}

export const VIDEO_STATUS = {
  BANNED: 0,
  NORMAL: 10,
  REVIEWED: 20,
} as const;

/**
 * 封禁时长选项（2026-10-16 限时封禁）：[key, 文案, 秒]（0 = 永久）。
 * 放在纯常量模块：后台弹窗（客户端组件）与 lib/ban.ts（服务端）共用。
 */
export const BAN_DURATIONS: [string, string, number][] = [
  ["1d", "一天", 24 * 3600],
  ["7d", "一周", 7 * 24 * 3600],
  ["30d", "一月", 30 * 24 * 3600],
  ["365d", "一年", 365 * 24 * 3600],
  ["0", "永久", 0],
];

/**
 * 排名模式禁用时长选项（2026-10-29 张老师定）：[key, 文案, 秒]。
 * 与 BAN_DURATIONS 不同：rank_ban_until 用 0 表示「未禁用」（各闸按 >now 判定），
 * 「永久」改用远期哨兵 RANK_BAN_PERMANENT 表示，判定逻辑无需感知差异。
 * 放在纯常量模块：后台弹窗（客户端组件）与 lib/admin/ops.ts（服务端）共用。
 */
export const RANK_BAN_DURATIONS: [string, string, number][] = [
  ["24h", "24小时", 24 * 3600],
  ["7d", "7天", 7 * 24 * 3600],
  ["30d", "一个月", 30 * 24 * 3600],
  ["0", "永久", 0],
];

/** 排名模式「永久禁用」哨兵：2100-01-01 00:00:00 UTC（0 = 未禁用，见 RANK_BAN_DURATIONS 注释） */
export const RANK_BAN_PERMANENT = 4102444800;

export const VIDEO_STATUS_NAMES: Record<number, string> = {
  0: "已屏蔽",
  10: "待审核",
  20: "已通过",
};

// 3BV 小于该值时 3BV/s 成绩不被承认（显示删除线）。
// 2026-10-16 张老师：初级限界由 3BV>=4 收紧为 3BV>=10（3BV=10 起 3BV/s 有效）；中/高级维持 4
// （上传下限 30/100 本就高于 4，该值对中/高级实际不约束）。
export const MIN_3BV_FOR_3BVS: Record<VideoLevel, number> = { beg: 10, int: 4, exp: 4 };

// STNB 成绩参与门槛（2026-12-23 张老师定）：3BV<10 的图 STNB 不算（不分级别统一 10）——
// STNB 榜 user_stnb_best 池、STNB 纪录新闻发布闸、列表 STNB 排序限界、头条跨项 STNB
// 名次资格统一用此值。中/高级上传下限 30/100 本就高于 10，生产无 3BV 4~9 的过审盘，
// 对存量池零行为变化（纯口径显式化）。
export const MIN_3BV_FOR_STNB = 10;

// 无效 3BV/s 的 hover 气泡文案（2026-10-13 张老师要求：hover 删除线成绩弹气泡说明无效原因）。
// 录像详情页与排行表共用同一条文案，改文案只改这里。
export const INVALID_3BVS_TIP = "因为3BV太小，运气成分过高，该3BV/s成绩不被承认";

// 运气盘（video_info.no_record=1，2026-11-02 张老师定）时间成绩划线气泡：
// 低于级别下限（初 2/中 30/高 100）的录像允许上传但所有成绩都不被承认，与
// INVALID_3BVS_TIP / INVALID_STNB_TIP 同款机制，只做 hover 说明。
export const INVALID_TIME_TIP = "因为3BV太小，运气成分过高，该成绩不被承认";

// 无效 STNB 的 hover 气泡文案（2026-10-22 张老师定：初级 3BV<10 的 STNB 同 3BV/s
// 划线不承认——运气盘虚高值如 3BV=2 的 4316 不该当真成绩展示；与 INVALID_3BVS_TIP 同款）。
export const INVALID_STNB_TIP = "因为3BV太小，运气成分过高，该STNB成绩不被承认";

// 录像详情页头部术语 hover 气泡（2026-11-02 张老师需求：NF/3BV/3BV/s/STNB hover 时
// 言简意赅向新手解释含义；口径与 /help/word 术语页一致，只做精简）
export const TERM_NF_TIP = "No Flag：不标雷、仅用左键点开全部格子的玩法。";
export const TERM_3BV_TIP = "点开全盘所有非雷方块所需的最少左键数，代表这盘的工作量。";
export const TERM_3BVS_TIP = "平均每秒完成的 3BV，衡量扫雷速度。";
export const TERM_STNB_TIP = "综合用时与 3BV 完成度的竞速评分，越大越好。";

// 棋盘尺寸（移植 board.js）
/** 练习局备查录像的软件名标识（EVF Program 段，2026-12-07 张老师定「非排行练习模式
 *  也要存录像备查」）。练习局与排行局导出的 EVF 软件名原本相同（都是 "Saolei.wang"），
 *  无法区分来源——客户端给备查录像写本标识，服务端**只认这个名字**落盘
 *  （lib/practice-rep.ts）；副作用是正收益：这些文件被拿去手动上传会被软件白名单
 *  （rawvf.checkProgramVersion）当未知软件拒收，进不了库。
 *  放在 config（零依赖）：练习页客户端组件与服务端路由共用同一来源，改一处两边生效。 */
export const PRACTICE_REP_SOFTWARE = "Saolei.wang Practice";

export const BOARD_SIZE: Record<VideoLevel, { x: number; y: number }> = {
  beg: { x: 8, y: 8 },
  int: { x: 16, y: 16 },
  exp: { x: 30, y: 16 },
};

// ---------- 用户角色（移植 UserConfig::ROLE_*） ----------
export const USER_ROLE = {
  PLAYER: 0,
  MANAGER: 10,
  ADMINISTRATOR: 100,
} as const;

export function isManager(role: number): boolean {
  return role === USER_ROLE.MANAGER || role === USER_ROLE.ADMINISTRATOR;
}

// ---------- 第三方登录（微信/QQ） ----------
// 2026-10-25：QQ 互联应用已创建（APPID 1905797308，审核中），先开放 QQ 扫码——
// 审核要求网站上可见 QQ 登录按钮（点按钮能跳 QQ 官方授权页即合规，
// 未过审时非开发者授权会被腾讯拦截，属正常状态）。
// 微信开放平台未申请下来前 WECHAT_OAUTH_ENABLED 保持 false（防暴露 dev mock 二维码）。
export const QQ_OAUTH_ENABLED = true;
export const WECHAT_OAUTH_ENABLED = false;
// 任一 provider 开放即视为第三方登录开放（认领/注册等流程共用此开关）
export const OAUTH_ENABLED = QQ_OAUTH_ENABLED || WECHAT_OAUTH_ENABLED;

// 各级别 3BV「不记成绩」下限（2026-11-02 张老师定，语义变更：原为上传拒收线——
// 低于限界的录像现在允许上传，只打 video_info.no_record=1 标记，所有成绩划掉、
// 不入排行/纪录/聚合；录像本体照常展示。历史录像不受追溯，如 76668 高级 95BV）
export const LEVEL_MIN_3BV: Record<VideoLevel, number> = { beg: 2, int: 30, exp: 100 };

// 各级别 3BV 理论上限（2026-10-22 张老师定：初级棋盘 8×8、10 雷 → 非雷格 54，
// 全部为孤立数字格时 3BV=54 即理论最大值，收集区间上限抬到 54）。
// ⚠️ 只定义 beg——中/高级不做理论抬升（理论上限虽为非雷格数 216/381，见
// design/max-3bv-boards.html，但站内实际顶格远低于此（133/271），抬到理论值会
// 平添上百个无人能收集的格子、分母虚高；其统计区间仍随 level_3bv_range 实际数据走）。
// 初级 50 / 52 / 53 数学不可达：8×8 盘共 64 格，10 雷余 54 个非雷格；若盘上存在
// 空格（0 格），其 3×3 邻域内的非雷格会被一次点击整片展开——3BV = 非雷格数 −
// 展开节省数，其中「角上单 0」省 3、单 0 居中省 8……按节省数枚举 50/52/53 无解
// （实际可达顶：54 无 0 格、51 角 0、49 边 0、46 中 0，与站内数据吻合——初级
// 已过审录像 3BV 顶格 51 有 1 盘、49 有 7 盘、50/48 为 0）。
export const LEVEL_MAX_3BV: Partial<Record<VideoLevel, number>> = { beg: 54 };

// 初级 3BV 区间内数学不可达的值（50/52/53，见 LEVEL_MAX_3BV 注释推导）。
// BV 收集分母与用户主页格子墙按「可达值个数」计——初级 2..54 跨度 53，
// 扣 3 个不可达值 = 50 格。未来中/高级若确认存在不可达值，在此按级别扩展。
export const UNREACHABLE_3BV: Partial<Record<VideoLevel, readonly number[]>> = {
  beg: [50, 52, 53],
};

// ---------- 新闻（移植 NewsConfig） ----------

export const NEWS_TYPE = {
  NOTICE: 0,
  NEWBIE: 10,
  PERSON_RECORD: 20,
  AREA_RECORD: 21,
  NATION_RECORD: 22,
  VIDEO: 30, // 上传录像（2026-09-24 启用：每盘通过审核的录像一条）
  ARTICLE: 40, // 论坛文章（2026-09-24 启用）
  JOIN: 50, // 加入扫雷网（注册）
  AVATAR: 51, // 更换头像
  COMMENT: 52, // 评论（录像评论 / BBS 回帖）
  PROMOTION: 53, // 晋升军衔（2026-10-17 张老师要求整体下线：存量已删、回填脚本退役；
                 // 常量保留仅为类型编号存档，勿再写入/渲染）
  STAR: 54, // 当选每日一星（2026-10-25 恢复：评选落库时发金色动态）
  FOLLOW: 55, // 关注了XX（2026-11-18 张老师需求：仅「关注的人的动态」筛选可见，首页不进）
  UNFOLLOW: 56, // 取关了XX（同上）
  BV_RECORD: 57, // BV 收集动态（2026-11-19 张老师需求：「刷新了初级40BV时间纪录 x.xx」，
                 // kind=first 带绿色 ✓ 下标 / kind=pb 带金色提升值（同破纪录动态）；
                 // 过审时发布（review.ts），时间取录像上传时间）
  TOUR_JOIN: 58, // 报名参加了比赛（2026-11-19 张老师需求：「报名参加了 FFFFF」，FFFFF=
                 // 比赛全称可点跳详情页；reference=比赛 id；仅个人主页「动态」+关注者可见，
                 // 不进首页新闻流）
  TOUR_FINISH: 59, // 窗口赛完赛（2026-11-22 张老师需求：「已完赛！最终成绩：xxx」；
                 // reference=比赛 id；details.score=总分 score 域值（毫秒/×1000），
                 // 渲染按比赛 metric 格式化；个人窗口结束惰性补写，createTime=窗口结束时刻；
                 // 2026-11-22 张老师再定：进首页新闻流（NEWS_HOME_TYPES），
                 // 个人主页「动态」+关注流照旧）
  STNB_RECORD: 60, // STNB 纪录新闻（2026-12-23 张老师需求）：个人 STNB 纪录（严格更优于本人
                 // 该级别 STNB 榜最好成绩）且新成绩进该级别全站 TOP200（user_stnb_best 池
                 // =rating 页同源，写入点按「严格更优数+1」定 rank）才发——STNB 纪录本身
                 // 不像 time/3bvs 走 PERSON_RECORD 链，本类型是「额外」一条新闻；
                 // reference=录像 id，details {lv, od:"stnb", or, cr, top, nf:0}；
                 // 写入点 lib/stnbnews.ts（review.ts 事务内 + videometrics.compute 双路径），
                 // createTime=录像上传时刻（同破纪录动态口径）；进首页新闻流（NEWS_HOME_TYPES）
                 // 与个人主页级别筛选（NEWS_LEVEL_TYPES），不参与首页同人合并（recordTimes24h 恒 0）
} as const;

/** 首页「新闻」流可见的动态类型（2026-09-24 张老师定：注册/头像/发帖/评论动态只上个人主页，不进首页新闻）
 *  2026-10-17 张老师定：上传录像（VIDEO）撤出首页新闻——首页已有「录像」版块，
 *  录像动态一上传就刷屏新闻流（只在用户主页「动态」显示，NEWS_FEED_EXCLUDED）；
 *  同日再定：晋升动态（PROMOTION）整体下线，不再进入任何动态流
 *  2026-10-25 张老师定：破纪录动态（PERSON_RECORD）保留首页资格，但首创行（or=0，
 *  渲染「创造了」，成绩不值得放首页）不进首页新闻；
 *  2026-10-26 张老师定：未入榜/无高级成绩快照（exp_time=0 或 ranked=0）的破纪录动态一律不进首页，
 *  含「刷新了」（or>0）——过滤口径见 NEWS_RECORD_FIRST_MARKS / queries.ts homeNewsTypeFilter；
 *  2026-12-12 张老师定：每日一星（STAR）与入伍（NEWBIE）撤出首页新闻流白名单——
 *  每日一星只进「关注」tab 与个人主页动态；入伍只进首页「士兵」档与个人主页动态
 *  （士兵档 OR 回 10 由 queries.ts newsFeedSqlParts home 分支处理） */
export const NEWS_HOME_TYPES: number[] = [
  NEWS_TYPE.NOTICE,
  NEWS_TYPE.PERSON_RECORD,
  NEWS_TYPE.AREA_RECORD,
  NEWS_TYPE.NATION_RECORD,
  NEWS_TYPE.TOUR_FINISH, // 窗赛完赛（2026-11-22 张老师定：应进首页新闻流——
  // 比赛成绩与破纪录同属「战报」性质；报名动态（58）仍只进个人主页+关注流）
  NEWS_TYPE.STNB_RECORD, // STNB 纪录新闻（2026-12-23 张老师需求）：写入点已按
  // 「个人纪录 + 全站 TOP200」双重闸过滤（含金量闸替代 type=20 的 or=0/exp_time/ranked
  // 首页闸——本类型不做首创行排除，首次有该级别 STNB 且直进 TOP200 同样上首页）
  // 每日一星（54）不进首页（2026-12-12 张老师定：只进关注流+个人主页，10-25「上首页」口径推翻）
  // 入伍（10）不进首页「全部」（2026-12-12 张老师定：只进「士兵」档+个人主页，sol 档 raw 路径 OR 回）
  // BV 收集动态（57）不进首页（2026-11-19 张老师修正：原定「破PB进/首收不进」
  // 推翻——只进个人主页动态流和关注流；homeNewsTypeFilter 的 57 排除分支已随迁删除）
];

/** 「创造了」首创行（or=0）在 details_data 里的两种落库形态：
 *  新写入行 JSON.stringify 数字 0 → "or":0；2026-09-24 前同步存量行字符串 → "or":"0"。
 *  home 口径（NEWS_HOME_TYPES + 本标记 + exp_time/ranked=0 排除）据此过滤破纪录动态；
 *  渲染层 "0" > 0 为 false 同判「创造了」，口径一致 */
export const NEWS_RECORD_FIRST_MARKS: string[] = ['"or":0', '"or":"0"'];

/** 用户主页「动态」排除的类型（2026-10-17：与首页同口径撤掉上传录像；
 *  晋升动态存量已删，无需列入——此数组仅排除「仍会写入但不展示」的类型）。
 *  管理后台不受此口径影响。
 *  2026-11-19 00:13 张老师定：关注/取关动态（55/56）**回归个人主页**——
 *  此前 11-18 曾按「流水账」口径排除，张老师要求补进个人主页动态流 */
export const NEWS_FEED_EXCLUDED: number[] = [NEWS_TYPE.VIDEO, NEWS_TYPE.PROMOTION];

// ---------- 地区 ----------

// 注册可选地区：2008 版 Register_Input.asp 顺序（34 省级）+ 2013 版补充「海外」
// 落库存中文原值，显示时经 areaDisplay 合规化
export const AREA_LIST = [
  "北京", "上海", "天津", "重庆",
  "安徽", "福建", "甘肃", "广东", "广西", "贵州", "海南",
  "河北", "河南", "黑龙江", "湖北", "湖南", "吉林",
  "江苏", "江西", "辽宁", "内蒙古", "宁夏", "青海",
  "山东", "山西", "陕西", "四川", "西藏", "新疆", "云南", "浙江",
  "香港", "澳门", "台湾", "海外",
] as const;

// 「海外」用户（外国人，名字为外文中译）：显示「海外第 X 名」（组内名次，2026-10-15
// 张老师要求，口径与地区榜海外条目同构），不显示全国名；仍保留全国主榜名次本身
export const AREA_OVERSEAS = "海外";

// ---------- 地区显示名（合规表述；链接/查询仍用数据库原值） ----------

export const AREA_DISPLAY: Record<string, string> = {
  香港: "中国香港",
  澳门: "中国澳门",
  台湾: "中国台湾",
};

export function areaDisplay(name: string): string {
  return AREA_DISPLAY[name] ?? name;
}

// ---------- 地区榜榜序（地区排行页表头 + URL 参数解析；服务端与客户端组件共用） ----------
// 2026-10-13 张老师要求：去掉「平均排行」（平均全国名次意义不大），换成「活跃人数」（近 30 天登录人数）
// 2026-11-02 张老师要求：「综合排行指数」改称「战力指数」；新增「活跃指数」排序列
//   （落盘表 area_activity，每小时重算）并作为默认排序；players/active 不进表头、
//   仅保留旧 URL 兼容（?order=players / active 仍可解析）
export type AreaOrder = "power" | "players" | "active" | "best" | "activity";

export const AREA_ORDERS: { key: AreaOrder; label: string }[] = [
  { key: "best", label: "领军人物" },
  { key: "activity", label: "活跃指数" },
  { key: "power", label: "战力指数" },
  { key: "players", label: "排行人数" },
  { key: "active", label: "活跃人数" },
];

/** 榜序参数解析（未知/缺省一律回落到活跃指数；2026-11-02 张老师定默认切换为活跃指数排行） */
export function parseAreaOrder(v?: string): AreaOrder {
  return AREA_ORDERS.find((o) => o.key === v)?.key ?? "activity";
}
