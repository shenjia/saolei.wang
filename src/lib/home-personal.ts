// 首页「个人块」数据层（2026-12-14 张老师「ABC 一起走」B 层：分块缓存）
//
// 首页内容分两块：
//   · 公共块（新闻流/录像流/头条/热门/稀有/新兵/站点统计）：全站一致，走 queries.ts 的
//     unstable_cache 键 + home_metric / video_feed_quota 物化表 + 后台串行刷新器，
//     访客恒吃热缓存，重 SQL 不在请求路径（见 4c94cb7e）。
//   · 个人块（邮箱绑定提醒、更新通告 uid、今日练习、管理员待审池、登录态双钮）：
//     按 uid 各自独立；原实现散在 page.tsx 里 4 处 await，每次登录态首页回源都要
//     2~3 次 Prisma 往返，与公共块 Promise.all 抢同一份连接池。
//
// 本模块把个人块收敛成一次「按 uid 缓存」的读取（进程内 60s TTL、globalThis 兼容
// 多 server chunk），与公共块的缓存键彻底分离：登录用户刷新/开多标签页不再重复打 DB，
// 公共块缓存也不因个人态变化而失效。60s 是展示型数据的时效性取舍（今日练习数字、
// 待审池计数最多滞后 60s；审核收口仍由 ReviewEntry 每 60s 自检 + 一键过后
// router.refresh 即时更新，不受影响）。
//
// ⚠️ 边界（勿误以为整页 HTML 已分块缓存）：根 layout.tsx 读 getSession() 输出登录态
// 导航（用户名/消息徽章/对决入口/练习绿字），故 nginx 按 saolei_session cookie 整页
// bypass 是防串号的必要设计。让登录用户命中整页缓存需先把 layout 个人态客户端化
// 或全站切 Next16 cacheComponents/PPR，属独立工程，不在本轮改动内。

import { prisma } from "@/lib/db";
import { getPoolCounts } from "@/lib/admin/data";
import { getPracticeToday, getRankedToday } from "@/lib/practice";
import { isManager } from "@/lib/config";

const HOME_PERSONAL_TTL_MS = 60_000;

export interface HomePersonalData {
  showEmailNotice: boolean;
  practice: Awaited<ReturnType<typeof getPracticeToday>>;
  rankedToday: Awaited<ReturnType<typeof getRankedToday>> | null;
  poolCounts: { exempt: number; need: number };
  isMgr: boolean;
}

type CacheEntry = { at: number; data: HomePersonalData };
const cache: Map<string, CacheEntry> =
  ((globalThis as typeof globalThis & { __saoleiHomePersonalCache?: Map<string, CacheEntry> })
    .__saoleiHomePersonalCache ??= new Map());

async function computePersonal(uid: number, role: number): Promise<HomePersonalData> {
  const isMgr = uid > 0 && isManager(role);
  const [auth, practice, rankedToday, poolCounts] = await Promise.all([
    uid > 0
      ? prisma.userAuth.findUnique({
          where: { id: BigInt(uid) },
          select: { emailVerified: true },
        })
      : Promise.resolve(null),
    getPracticeToday(uid || null),
    uid > 0 ? getRankedToday(uid) : Promise.resolve(null),
    isMgr ? getPoolCounts() : Promise.resolve({ exempt: 0, need: 0 }),
  ]);
  return {
    showEmailNotice: uid > 0 && (!auth || Number(auth.emailVerified) === 0),
    practice,
    rankedToday,
    poolCounts,
    isMgr,
  };
}

/** 首页个人块唯一入口。uid=0 为游客（无「自己」可排除，也不查登录态数据）。 */
export async function getHomePersonal(uid = 0, role = 0): Promise<HomePersonalData> {
  const key = `${uid}:${role}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < HOME_PERSONAL_TTL_MS) return hit.data;
  const data = await computePersonal(uid, role);
  cache.set(key, { at: Date.now(), data });
  return data;
}
