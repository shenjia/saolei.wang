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

/** 比赛是否接受某软件名的录像（2026-12-12 张老师需求：收比赛录像时校验客户端支持）。
 *  口径：clients 空=未设置 → 不限制（历史比赛兼容——回填前老比赛照常收全部客户端，
 *  前台「支持软件」行也不显示）；设置了名单则 software 必须精确在列。
 *  software 取录像解析出的规范软件名（parsed.program，= video_info.software 列，
 *  与注册表键同一数据契约）；缺失（null/undefined/空）在已设名单时一律不放行——
 *  无法证明支持即视为不支持，保守口径。 */
export function tourAcceptsSoftware(
  clientsRaw: string,
  software: string | null | undefined
): boolean {
  const allowed = parseTourClients(clientsRaw);
  if (allowed.length === 0) return true;
  return software != null && software !== "" && (allowed as readonly string[]).includes(software);
}

/** 比赛是否接受某级别的录像（2026-12-31 new2027 只收初级却混入中高级录像判例）。
 *  与后台手动挂接（ops.ts video.tournament / tournament.addVideos）同一口径：
 *  includeLevels 逗号分隔 beg,int,exp；level 缺失（null/空串）保守不放行。
 *  注意与 tourAcceptsSoftware 不同：includeLevels 恒有值（默认 beg,int,exp），
 *  没有「空=不限级别」语义。纯函数，前后端模块均可安全引用。 */
export function tourAcceptsLevel(
  includeLevelsRaw: string,
  level: string | null | undefined
): boolean {
  if (!level) return false;
  return includeLevelsRaw.split(",").map((s) => s.trim()).includes(level);
}
