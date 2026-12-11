// 比赛「支持客户端」注册表（2026-12-11 张老师需求）
//
// 落库口径：tournament.clients ＝逗号分隔的 video_info.software 列**规范软件名**
// （"Saolei.wang,元扫雷,Arbiter,Vienna"——与录像软件列同一数据契约，键拼错图标就映射不到）；
// ""=未设置（前台「支持软件」行整行不显示）。后台表单多选提交、历史比赛由
// scripts/backfill-tour-clients.ts 按收录录像实际出现的软件回填。
//
// 本文件是纯数据/纯函数模块（无服务端依赖），服务端 ops.ts 与客户端 TourBlock 共用，
// 保证「可选项、展示名、图标路径」三处不漂移。

export const TOUR_CLIENTS = ["Saolei.wang", "元扫雷", "Arbiter", "Vienna"] as const;

export type TourClient = (typeof TOUR_CLIENTS)[number];

/** 展示元数据：图标路径与两语言客户端名（zh 站用中文名/站名，en 站用国际全名） */
export const TOUR_CLIENT_META: Record<
  TourClient,
  { icon: string; nameZh: string; nameEn: string; pixel?: boolean; dim?: boolean }
> = {
  "Saolei.wang": { icon: "/images/software/saolei.png", nameZh: "saolei.wang", nameEn: "Saolei.wang" },
  "元扫雷": { icon: "/images/software/yuansaolei.png", nameZh: "元扫雷", nameEn: "Metasweeper" },
  Arbiter: { icon: "/images/software/arbiter.png", nameZh: "Arbiter", nameEn: "Minesweeper Arbiter", dim: true },
  Vienna: { icon: "/images/software/vienna.png", nameZh: "Vienna", nameEn: "Viennasweeper", pixel: true },
};

/** 解析库值/表单值为规范客户端数组（非法键剔除；恒按注册表顺序排列，空=未设置 []）。
 *  接受逗号分隔串或字符串数组（表单 checkbox 组提交形态）。 */
export function parseTourClients(raw: unknown): TourClient[] {
  const arr = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(",");
  const set = new Set(arr.map((s) => s.trim()).filter(Boolean));
  return TOUR_CLIENTS.filter((c) => set.has(c));
}
