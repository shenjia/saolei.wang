// SUB 大关判定（2026-12-09 从 NewsCellView.tsx 抽出，单一数据源）
//
// 动态里「高级时间破纪录突破整数大关」的 SUB 标签（2026-10-16 张老师定；2026-10-25 张老师定
// SUB60 以下改 5s 一档）：60~100 每 10s 一档、55~30 每 5s 一档，取本条已跨过的大关中最深一档
// （一次跨多档时显示与成绩一致的最深档）。只认高级时间纪录（军衔口径只看高级时间）；
// 首创行旧成绩为 0，天然不出标签。
//
// 抽成共享纯模块的原因（2026-12-09 张老师需求：批量一键通过时，管理员默认对 SUB 整数录像
// 发表「恭喜SUBXX」评论）——服务端判定「这盘录像过审后动态会不会出 SUB 标签、出哪一档」
// 必须与动态标签渲染**同一份判定**，否则评论的档位和动态标签会对不上。
// 本模块零依赖（不引 Prisma / config 以外的东西），服务端与客户端组件都可 import。

/** 高级时间纪录 (oldMs → newMs) 跨过的 SUB 大关秒数；未跨任何大关返回 null。
 *  入参口径同动态 details 的 or/cr：or=刷新前个人纪录（毫秒，首创为 0）、cr=新成绩（毫秒）。
 *  od 非 "time" 或 lv 非 "exp" 一律 null。 */
export function subMilestone(od: string | undefined, lv: string | undefined, oldMs: number, newMs: number): number | null {
  if (od !== "time" || lv !== "exp") return null;
  const oldSec = oldMs / 1000;
  const newSec = newMs / 1000;
  for (let g = 30; g <= 100; g += 5) {
    if (g > 60 && g % 10 !== 0) continue; // 60 以上只留 10s 档（60/70/80/90/100）
    if (oldSec >= g && newSec < g) return g; // 升序遍历，首个命中即最深跨档
  }
  return null;
}
