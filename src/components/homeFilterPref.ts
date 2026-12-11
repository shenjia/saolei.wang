// 首页新闻/录像区筛选偏好（2026-12-11 张老师需求）：记住用户上次所选筛选档，
// 下次进首页自动应用，而不是每次都从「全部」开始。
// 2026-12-11 二轮（张老师反馈「先全部后记忆档抖动」）：存储从 localStorage 改为
// **cookie**——SSR 可读，首页服务端直出记忆档的数据与选中态（feed 直吃服务端缓存），
// 挂载后零二次拉取、零抖动。localStorage 版本废弃，写入时顺手清理旧键。
// 档位合法性（STAGE_KEYS/登录态 fol/当前观看者体系）由服务端与组件 effect 校验；
// 存储失败静默忽略（隐私模式等）。用户主页动态不参与记忆。
// 纯模块：不 import window 之外的环境依赖，服务端（page.tsx）可直接引用 parse 函数。

export const HOME_FILTER_COOKIE_NEWS = "sl_hnf";
export const HOME_FILTER_COOKIE_VIDEO = "sl_hvf";
/** 一年有效期（秒） */
const COOKIE_MAX_AGE = 31536000;
/** localStorage 旧键（2026-12-11 一轮方案，已废弃，写入时清理） */
const LEGACY_LS_KEYS = ["saolei_home_news_filter", "saolei_home_video_filter"] as const;

export interface HomeFilterPref {
  /** 阶段筛选 key（""=全部；"fol"=关注） */
  lv: string;
  /** NF 开关（仅录像区有） */
  nf: boolean;
}

/** cookie 值编码：lv 或 `lv|1`（nf 开）；「全部」档编码为 "all"（空串无法落 cookie） */
const ALL = "all";

/** 同构解析（服务端 cookies().get / 客户端均可）：非法值一律回「全部」 */
export function parseHomeFilterPref(raw: string | undefined | null): HomeFilterPref {
  if (!raw) return { lv: "", nf: false };
  const s = raw.trim();
  if (!s || s === ALL) return { lv: "", nf: false };
  // `lv|1` 形态（录像区 NF 开）；lv 段合法性由调用方按 STAGE_KEYS/登录态校验
  const bar = s.indexOf("|");
  const lv = bar === -1 ? s : s.slice(0, bar);
  const nf = bar !== -1 && s.slice(bar + 1) === "1";
  if (lv === ALL) return { lv: "", nf };
  return { lv, nf };
}

function encodeHomeFilterPref(p: HomeFilterPref): string {
  return (p.lv || ALL) + (p.nf ? "|1" : "");
}

function writeCookie(name: string, value: string): void {
  document.cookie = `${name}=${encodeURIComponent(value)}; max-age=${COOKIE_MAX_AGE}; path=/; SameSite=Lax`;
}

/** 客户端写档（NewsFeed/VideoFeed 点选时调用）：首页口径才落库；写 cookie + 清理旧 localStorage 键 */
export function writeHomeFilter(kind: "news" | "video", lv: string, nf = false): void {
  try {
    writeCookie(kind === "news" ? HOME_FILTER_COOKIE_NEWS : HOME_FILTER_COOKIE_VIDEO, encodeHomeFilterPref({ lv, nf }));
    // 旧 localStorage 方案清理（2026-12-11 二轮切 cookie）
    window.localStorage.removeItem(kind === "news" ? LEGACY_LS_KEYS[0] : LEGACY_LS_KEYS[1]);
  } catch {
    /* 忽略存储失败 */
  }
}
