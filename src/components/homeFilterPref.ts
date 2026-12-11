// 首页新闻/录像区筛选偏好（2026-12-11 张老师需求）：记住用户上次所选筛选档，
// 下次进首页自动应用，而不是每次都从「全部」开始。
// localStorage 存储（设备级）；按当前观看者称号体系校验后应用（切体系后不属
// 当前 tabs 的档自动回落「全部」）；存储失败静默忽略（隐私模式等）。
// NewsFeed 仅 homeOnly（首页新闻流）接入；用户主页动态 tabs 不参与记忆。

const KEY_NEWS = "saolei_home_news_filter";
const KEY_VIDEO = "saolei_home_video_filter";

export interface HomeFilterPref {
  /** 阶段筛选 key（""=全部；"fol"=关注） */
  lv: string;
  /** NF 开关（仅录像区有） */
  nf: boolean;
}

export function readHomeFilter(kind: "news" | "video"): HomeFilterPref {
  try {
    const raw = window.localStorage.getItem(kind === "news" ? KEY_NEWS : KEY_VIDEO);
    if (!raw) return { lv: "", nf: false };
    const v = JSON.parse(raw) as { lv?: unknown; nf?: unknown };
    return { lv: typeof v.lv === "string" ? v.lv : "", nf: v.nf === true };
  } catch {
    return { lv: "", nf: false };
  }
}

export function writeHomeFilter(kind: "news" | "video", lv: string, nf = false): void {
  try {
    window.localStorage.setItem(
      kind === "news" ? KEY_NEWS : KEY_VIDEO,
      JSON.stringify({ lv, nf })
    );
  } catch {
    /* 忽略存储失败 */
  }
}
