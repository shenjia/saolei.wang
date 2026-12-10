// 后台列表 / 详情查询（2026-09-24 管理后台）
//
// 设计：
// · 列表一律「raw SQL 只取 id 页 + Prisma 批量补数据」，避免 30 万行大表的 N+1。
// · 一切用户输入走 ? 占位符绑定；只有列名/排序方向这种白名单枚举才拼进 SQL 串。
// · 后台每页 25 条。

import { prisma } from "@/lib/db";
import { title as assessTitle } from "@/lib/assess";
import { getThunderKingThreshold } from "@/lib/title-system";
import { usersByIds, usersWithTitles, type UserBrief } from "@/lib/queries";
import { BBS_BOARD_NAMES, BBS_BOARDS, ubb } from "@/lib/bbs";
import { VIDEO_STATUS, type VideoLevel } from "@/lib/config";
import { AVATAR_REVIEW_STATUS } from "@/lib/avatar";
import { decodeLegacyEntities } from "@/lib/format";
import { loadBlockedHistoryOf, lowTrustState, type LowTrustState } from "@/lib/lowtrust";
import { likeContains } from "@/lib/sqlguard";

const N = (v: bigint | number | null | undefined): number => Number(v ?? 0);

export const ADMIN_PAGESIZE = 25;

// ---------- 玩家 ----------

export interface AdminUserRow extends UserBrief {
  username: string;
  /** user_info.nickname（2026-11-11 玩家管理列展示；getLatestUsers 等轻路径不取，缺省 undefined） */
  nickname?: string;
  /** user_sig.signature 首条（2026-11-11 玩家管理列展示；一人多标识取最早注册的） */
  signature?: string;
  area: string;
  /** ISO 3166-1 alpha-2 国家码（2026-12-10 英文站注册；详情页回显用；轻路径不取，缺省 undefined） */
  country?: string;
  status: number;
  role: number;
  createTime: number;
  lastLoginTime: number;
  /** 封禁截止 Unix 秒（仅 status=-1 时有意义；0=永久） */
  banUntil: number;
  /** 反作弊处置（2026-10-27）：练习页排名模式禁用截止 / 低信任组截止（0=无标记） */
  rankBanUntil: number;
  lowTrustUntil: number;
  title: string;
  sumTime: number;
  /** 录像总数 */
  videos: number;
  /** 可信用户组（2026-10-24）：录像分拣不检查 STNB 触发器 */
  trusted: boolean;
  /** 头像原始值（2026-11-19 玩家管理头像列 + 撤下按钮；getLatestUsers 等轻路径缺省 undefined） */
  avatar?: string;
}

const USER_ORDERS: Record<string, string> = {
  reg: "u.create_time DESC, u.id DESC",
  old: "u.create_time ASC, u.id ASC",
  last: "u.last_login_time DESC, u.id DESC",
  sum: "(s.sum_time IS NULL OR s.sum_time = 0) ASC, s.sum_time ASC",
  name: "u.chinese_name ASC, u.id ASC",
};

export interface UserFilter {
  q?: string;
  /** 搜索类型（2026-11-11 玩家管理推荐下拉）：限定 q 在哪个字段包含；缺省=全字段（纯数字=ID 精确+标识模糊） */
  qtype?: string;
  status?: string;
  role?: string;
  sex?: string;
  area?: string;
  ranked?: string;
  /** 称号体系偏好（仪表盘环形图点击穿透）：c=旧版人神界 / m=军衔制 */
  title?: string;
  order?: string;
  page?: number;
}

/** 搜索类型白名单（与 /api/admin/user-search-suggest 的 key 对应） */
export const USER_QTYPES = ["name", "username", "nickname", "sig", "id"] as const;

/** 列表筛选条件 → SQL 片段 + 参数（页面与「导出/计数」共用） */
function userWhere(f: UserFilter): { sql: string; params: unknown[] } {
  const conds: string[] = [];
  const params: unknown[] = [];
  const q = (f.q ?? "").trim();
  if (q) {
    // 录像标识（user_sig.signature，上传录像时注册）检索：EXPLAIN 下 OR+EXISTS 会全表扫
    // user，改用 IN 子查询（user_sig 仅 1.6 万行、signature 有唯一索引，实测 <60ms）
    const sigSub = "(u.id IN (SELECT user FROM user_sig WHERE signature LIKE ?))";
    const isInt = /^\d+$/.test(q);
    // qtype 带白名单；id 类型遇到非数字输入直接忽略（防 BigInt throw）
    const qtype = f.qtype && (USER_QTYPES as readonly string[]).includes(f.qtype) ? f.qtype : "";
    const like = likeContains(q);
    if (qtype === "id" && isInt) {
      conds.push("u.id = ?");
      params.push(BigInt(q));
    } else if (qtype === "name") {
      conds.push("(u.chinese_name LIKE ? OR u.english_name LIKE ?)");
      params.push(like, like);
    } else if (qtype === "username") {
      conds.push("a.username LIKE ?");
      params.push(like);
    } else if (qtype === "nickname") {
      conds.push("i.nickname LIKE ?");
      params.push(like);
    } else if (qtype === "sig") {
      conds.push(sigSub);
      params.push(like);
    } else if (isInt) {
      // 纯数字：ID 精确匹配 + 标识模糊（存在纯数字标识如 "638"，只按 ID 会漏）
      conds.push(`(u.id = ? OR ${sigSub})`);
      params.push(BigInt(q), like);
    } else {
      conds.push(
        `(u.chinese_name LIKE ? OR u.english_name LIKE ? OR a.username LIKE ? OR i.nickname LIKE ? OR ${sigSub})`
      );
      params.push(like, like, like, like, like);
    }
  }
  if (f.status === "banned") conds.push("u.status <> 0");
  if (f.status === "normal") conds.push("u.status = 0");
  if (f.role && /^\d+$/.test(f.role)) {
    conds.push("a.role = ?");
    params.push(parseInt(f.role, 10));
  }
  if (f.sex === "1" || f.sex === "0") {
    conds.push("u.sex = ?");
    params.push(parseInt(f.sex, 10));
  }
  if (f.area) {
    conds.push("u.area = ?");
    params.push(f.area);
  }
  if (f.ranked === "1") conds.push("s.sum_time > 0");
  if (f.ranked === "0") conds.push("(s.sum_time IS NULL OR s.sum_time = 0)");
  // 称号体系偏好筛选（2026-10-23 仪表盘环形图点击穿透；2026-10-29 与 getTitlePrefCounts
  // 同步收紧口径）——环形图只统计近 30 天登录（u.last_login_time）且 user_info 有行的玩家，
  // 故列表筛选同样加 30 天登录条件；'c'=旧版人神界称号；'m'=军衔制（含脏值，脏值同按军衔渲染）
  if (f.title === "c" || f.title === "m") {
    conds.push("u.last_login_time >= ?");
    params.push(BigInt(Math.floor(Date.now() / 1000) - 30 * 86400));
  }
  if (f.title === "c") conds.push("EXISTS (SELECT 1 FROM user_info ti WHERE ti.id = u.id AND ti.title_pref = 'c')");
  else if (f.title === "m")
    conds.push("EXISTS (SELECT 1 FROM user_info ti WHERE ti.id = u.id AND ti.title_pref IS NOT NULL AND ti.title_pref <> 'c' AND ti.title_pref <> '')");
  return { sql: conds.length ? "WHERE " + conds.join(" AND ") : "", params };
}

const USER_FROM = `FROM user u
  LEFT JOIN user_auth a ON a.id = u.id
  LEFT JOIN user_scores s ON s.id = u.id
  LEFT JOIN user_info i ON i.id = u.id`;

export async function getUserList(
  f: UserFilter
): Promise<{ rows: AdminUserRow[]; total: number; pageSize: number; page: number }> {
  const page = Math.max(1, f.page ?? 1);
  const { sql, params } = userWhere(f);
  const order = USER_ORDERS[f.order ?? "reg"] ?? USER_ORDERS.reg;
  // 纯数字搜索=按 ID 找人（2026-10-27）：ID 精确命中置顶，避免被录像标识/账号模糊命中淹没
  // （q=1 曾命中 373 人、ID=1 按注册时间排到第 15 页翻不到）
  const q = (f.q ?? "").trim();
  let orderSql = order;
  const orderParams: unknown[] = [];
  // 全字匹配置顶（2026-11-11 张老师要求）：搜索字段整字段=关键词的行排最前，
  // 再按原排序；含纯数字的 ID 精确置顶（2026-10-27 口径，q=1 曾命中 373 人翻不到）
  const pin: string[] = [];
  const pinVals: unknown[] = [];
  const eq = (col: string) => {
    pin.push(`${col} = ?`);
    pinVals.push(q);
  };
  if (q && f.qtype !== "id") {
    if (f.qtype === "name") {
      eq("u.chinese_name");
      eq("u.english_name");
    } else if (f.qtype === "username") {
      eq("a.username");
    } else if (f.qtype === "nickname") {
      eq("i.nickname");
    } else if (f.qtype === "sig") {
      pin.push("(u.id IN (SELECT user FROM user_sig WHERE signature = ?))");
      pinVals.push(q);
    } else {
      // 无 qtype 默认组合搜索：任一搜索字段全字命中即置顶（含标识精确）
      eq("u.chinese_name");
      eq("u.english_name");
      eq("a.username");
      eq("i.nickname");
      pin.push("(u.id IN (SELECT user FROM user_sig WHERE signature = ?))");
      pinVals.push(q);
    }
  }
  if (/^\d+$/.test(q)) {
    pin.push("u.id = ?");
    pinVals.push(BigInt(q));
  }
  if (pin.length) {
    orderSql = `(${pin.join(" OR ")}) DESC, ${orderSql}`;
    orderParams.push(...pinVals);
  }

  const [ids, countRows] = await Promise.all([
    prisma.$queryRawUnsafe<{ id: bigint }[]>(
      `SELECT u.id ${USER_FROM} ${sql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
      ...params,
      ...orderParams,
      ADMIN_PAGESIZE,
      (page - 1) * ADMIN_PAGESIZE
    ),
    prisma.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) c ${USER_FROM} ${sql}`, ...params),
  ]);

  const uidList = ids.map((r) => N(r.id));
  const bigIds = uidList.map(BigInt);
  const [users, auths, scores, videoCounts, infos, sigs] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: bigIds } } }),
    prisma.userAuth.findMany({ where: { id: { in: bigIds } }, select: { id: true, username: true, role: true } }),
    prisma.userScores.findMany({ where: { id: { in: bigIds } } }),
    uidList.length
      ? prisma.$queryRawUnsafe<{ user: bigint; c: bigint }[]>(
          `SELECT user, COUNT(*) c FROM video WHERE user IN (${uidList.map(() => "?").join(",")}) GROUP BY user`,
          ...bigIds
        )
      : Promise.resolve([] as { user: bigint; c: bigint }[]),
    // 昵称 / 录像标识列数据（2026-11-11 玩家管理补列）
    uidList.length
      ? prisma.userInfo.findMany({ where: { id: { in: bigIds } }, select: { id: true, nickname: true } })
      : Promise.resolve([] as { id: bigint; nickname: string }[]),
    uidList.length
      ? prisma.userSig.findMany({
          where: { user: { in: bigIds } },
          select: { user: true, signature: true },
          orderBy: { id: "asc" },
        })
      : Promise.resolve([] as { user: bigint; signature: string }[]),
  ]);

  const uMap = new Map(users.map((u) => [N(u.id), u]));
  const authMap = new Map(auths.map((a) => [N(a.id), a]));
  const scoreMap = new Map(scores.map((s) => [N(s.id), s]));
  const vcMap = new Map(videoCounts.map((v) => [N(v.user), N(v.c)]));
  const nickMap = new Map(infos.map((r) => [N(r.id), r.nickname]));
  const sigMap = new Map<number, string>(); // 缺省展示最早注册的一条
  // 搜索时优先展示命中关键字的标识（2026-11-11 张老师：一人多标识，
  // 搜 F5 命中的可能是后注册的，不能只显示最早那条）
  const lq = q.toLowerCase();
  for (const s of sigs) {
    const uid = N(s.user);
    const cur = sigMap.get(uid);
    if (cur === undefined) {
      sigMap.set(uid, s.signature);
    } else if (lq && s.signature.toLowerCase().includes(lq) && !cur.toLowerCase().includes(lq)) {
      sigMap.set(uid, s.signature);
    }
  }
  // 2026-11-06 总司令=动态阈值档（快照快于阈值即评定，不再按身份特判）
  const kingTh = await getThunderKingThreshold();

  const rows: AdminUserRow[] = [];
  for (const id of uidList) {
    const u = uMap.get(id);
    if (!u) continue;
    const auth = authMap.get(id);
    const sumTime = N(scoreMap.get(id)?.sumTime);
    const expTime = N(scoreMap.get(id)?.expTime);
    rows.push({
      id,
      chineseName: u.chineseName,
      englishName: u.englishName,
      sex: u.sex,
      username: auth?.username ?? "",
      nickname: nickMap.get(id) ?? "",
      signature: sigMap.get(id) ?? "",
      area: u.area,
      status: u.status,
      role: auth?.role ?? 0,
      createTime: N(u.createTime),
      lastLoginTime: N(u.lastLoginTime),
      banUntil: N(u.banUntil),
      rankBanUntil: N(u.rankBanUntil),
      lowTrustUntil: N(u.lowTrustUntil),
      title: await assessTitle(expTime, kingTh),
      sumTime,
      videos: vcMap.get(id) ?? 0,
      trusted: u.trusted,
      avatar: u.avatar, // 2026-11-19 玩家管理头像列（UserBrief.findMany 全字段已含 avatar）
    });
  }

  return { rows, total: N(countRows[0]?.c), pageSize: ADMIN_PAGESIZE, page };
}

export interface AdminUserDetail {
  row: AdminUserRow;
  /** 低信任组成员资格（口径见 lib/lowtrust.ts，与后台组列表 / 录像分拣同源） */
  lowTrust: LowTrustState;
  /** 练习页排名模式禁用生效中（rank_ban_until 未到期） */
  rankBanned: boolean;
  /** 排名禁用截止 Unix 秒（详情页倒计时用；0=无标记） */
  rankBanUntil: number;
  /** G1 排名行为审计累计（2026-10-27）；null=该玩家还没有排名局上传 */
  rankedAudit: {
    games: number;
    clicks: number;
    blindClicks: number;
    flags: number;
    blindFlags: number;
    blindRate: number;
    flagPrecision: number;
    suspicious: boolean;
  } | null;
  qq: string;
  nickname: string;
  mouse: string;
  pad: string;
  interest: string;
  /** 生日（Unix 秒，0=未填写）——后台「编辑玩家资料」表单回显用（2026-11-02） */
  birthday: number;
  loginTimes: number;
  loginIp: string;
  /** 防小号（2026-10-19）：注册 IP（落库一次）与最近登录 IP（setSession 实时刷新） */
  registerIp: string;
  lastLoginIp: string;
  clicks: number;
  newsCount: number;
  commentCount: number;
  bbsCount: number;
  /** 论坛主题总数（含已删除/待审，注销账号闸门口径） */
  postTotal: number;
  messageCount: number;
  /** 总计时间名次（0 = 未上榜） */
  sumRank: number;
  /** 三级别录像数（2026-11-06 张老师定，原此处误挂三级别名次）：不分状态，与卡面总数同口径 */
  videosByLevel: { beg: number; int: number; exp: number };
  recentVideos: { id: number; level: string; status: number; createTime: number; realTime: number; board3bv: number }[];
  oauth: { provider: string; nickname: string; createTime: number }[];
  recentLogs: { action: string; detail: string; createTime: number; user: number }[];
  /** 录像标识（user_sig.signature，按注册先后 id 升序；过滤空串脏数据，口径同前台主页，2026-11-05） */
  sigs: string[];
}

export async function getUserDetailAdmin(id: number): Promise<AdminUserDetail | null> {
  const uid = BigInt(id);
  const [user, auth, score, info, stat] = await Promise.all([
    prisma.user.findUnique({ where: { id: uid } }),
    prisma.userAuth.findUnique({ where: { id: uid } }),
    prisma.userScores.findUnique({ where: { id: uid } }),
    prisma.userInfo.findUnique({ where: { id: uid } }),
    prisma.userStat.findUnique({ where: { id: uid } }),
  ]);
  if (!user) return null;

  const [newsCount, commentCount, bbsCount, postTotal, messageCount, clicks, videos, oauth, logs, sigs, videoLevels] = await Promise.all([
    prisma.news.count({ where: { user: uid } }),
    prisma.comment.count({ where: { user: uid, status: 0 } }),
    prisma.bbsPost.count({ where: { user: uid, status: 0 } }),
    prisma.bbsPost.count({ where: { user: uid } }),
    prisma.message.count({ where: { toUser: uid } }),
    prisma.click.count({ where: { user: uid } }),
    prisma.video.findMany({
      where: { user: uid },
      orderBy: { id: "desc" },
      take: 10,
      select: { id: true, level: true, status: true, createTime: true },
    }),
    prisma.userOauth.findMany({ where: { userId: uid }, select: { provider: true, nickname: true, createTime: true } }),
    prisma.adminLog.findMany({ where: { target: "user", targetId: uid }, orderBy: { id: "desc" }, take: 10 }),
    prisma.userSig.findMany({ where: { user: uid, signature: { not: "" } }, orderBy: { id: "asc" }, select: { signature: true } }),
    /* 三级别录像数（2026-11-06 张老师定）：详情页「录像数」卡 foot 用，
        与卡面总数同口径（不分状态）；原三级别名次查询已删（该行此前误挂名次） */
    prisma.$queryRawUnsafe<{ level: string; c: bigint }[]>(
      `SELECT level, COUNT(*) c FROM video WHERE user = ? GROUP BY level`,
      uid
    ),
  ]);

  const infos = videos.length
    ? await prisma.videoInfo.findMany({ where: { id: { in: videos.map((v) => v.id) } } })
    : [];
  const infoMap = new Map(infos.map((i) => [N(i.id), i]));

  const sumTime = N(score?.sumTime);
  const expTime = N(score?.expTime);
  // 名次 = 成绩更好的人数 + 1（同分并列取小）；封禁账号不上榜，故 join user.status = 0
  const rankRows = sumTime
    ? await prisma.$queryRawUnsafe<{ c: bigint }[]>(
        `SELECT COUNT(*) c FROM user_scores s JOIN \`user\` u ON u.id = s.id AND u.status = 0
          WHERE s.sum_time > 0 AND s.sum_time < ?`,
        sumTime
      )
    : [];

  // 名次 = 成绩更好的人数 + 1（同分并列取小）；封禁账号不上榜，故 join user.status = 0
  const sumRank = sumTime ? N(rankRows[0]?.c) + 1 : 0;

  /* 三级别录像数聚合（不分状态，与卡面总数同口径） */
  const levelCount = { beg: 0, int: 0, exp: 0 } as Record<"beg" | "int" | "exp", number>;
  for (const r of videoLevels) {
    if (r.level === "beg" || r.level === "int" || r.level === "exp") levelCount[r.level] = N(r.c);
  }

  const brief = (await usersByIds([id])).get(id) ?? {
    id,
    chineseName: user.chineseName,
    englishName: user.englishName,
    sex: user.sex,
  };

  return {
    row: {
      ...brief,
      username: auth?.username ?? "",
      area: user.area,
      country: user.country,
      status: user.status,
      role: auth?.role ?? 0,
      createTime: N(user.createTime),
      lastLoginTime: N(user.lastLoginTime),
      banUntil: N(user.banUntil),
      rankBanUntil: N(user.rankBanUntil),
      lowTrustUntil: N(user.lowTrustUntil),
      title: await assessTitle(expTime, await getThunderKingThreshold()),
      sumTime,
      videos: await prisma.video.count({ where: { user: uid } }),
      trusted: user.trusted,
    },
    qq: info?.qq ?? "",
    nickname: info?.nickname ?? "",
    mouse: info?.mouse ?? "",
    pad: info?.pad ?? "",
    interest: info?.interest ?? "",
    birthday: N(info?.birthday),
    loginTimes: N(stat?.loginTimes),
    loginIp: stat?.loginIp ?? "",
    registerIp: user.registerIp,
    lastLoginIp: user.lastLoginIp,
    clicks,
    newsCount,
    commentCount,
    bbsCount,
    postTotal,
    messageCount,
    /* 低信任组口径在数据层算好（RSC 渲染期禁 Date.now()）：与后台组列表 / 录像分拣同源 */
    lowTrust: lowTrustState(user, await loadBlockedHistoryOf(uid)),
    rankBanned: N(user.rankBanUntil) > Math.floor(Date.now() / 1000),
    rankBanUntil: N(user.rankBanUntil),
    /* G1 排名行为审计：累计盲区率/旗精度展示，极端值判定口径见私有 core */
    rankedAudit: await (async () => {
      const s = await prisma.rankedAuditStat.findUnique({ where: { user: uid } });
      if (!s) return null;
      /* 判定口径已私有化（src/core/src/lib/admin-audit-secret.ts），主仓只展示 */
      const { summarizeRankedAudit } = await import("@/core/src/lib/admin-audit-secret");
      return summarizeRankedAudit({ games: s.games, clicks: s.clicks, blindClicks: s.blindClicks, flags: s.flags, blindFlags: s.blindFlags });
    })(),
    sumRank,
    videosByLevel: levelCount,
    recentVideos: videos.map((v) => ({
      id: N(v.id),
      level: v.level,
      status: v.status,
      createTime: N(v.createTime),
      realTime: infoMap.get(N(v.id))?.realTime ?? 0,
      board3bv: infoMap.get(N(v.id))?.board3bv ?? 0,
    })),
    oauth: oauth.map((o) => ({ provider: o.provider, nickname: o.nickname, createTime: N(o.createTime) })),
    recentLogs: logs.map((l) => ({ action: l.action, detail: l.detail, createTime: N(l.createTime), user: N(l.user) })),
    sigs: sigs.map((s) => s.signature),
  };
}

// ---------- 防小号：同 IP 账号组（2026-10-19） ----------
//
// 口径：
// · 维度二选一：最近登录 IP（user.last_login_ip，新站登录实时刷新，存量账号随登录逐步积累——默认）
//   或注册 IP（user.register_ip，2026-10-19 起新注册才有）。
// · IP 关联只做人工参考，处置永远人工决定；学校机房/网吧/家庭同 IP 属正常现象。
// · IP 归属地暂未接入（可选 ip2region 离线库），表中不展示归属地列。

export type IpDim = "login" | "register";

const IP_COL: Record<IpDim, string> = { login: "u.last_login_ip", register: "u.register_ip" };

export interface IpGroupRow {
  ip: string;
  count: number;
  unranked: number;
  today: number;
  firstReg: number;
  lastReg: number;
}

export interface IpGroupMember {
  id: number;
  chineseName: string;
  englishName: string;
  username: string;
  /** 已注销（登录凭据已删：user.delete / user.merge 口径）——与封禁（status=-1 仍有凭据）区分 */
  closed: boolean;
  status: number;
  createTime: number;
  lastLoginTime: number;
  ranked: boolean;
}

export interface IpGroupStats {
  /** 今日新注册账号数 */
  todayNew: number;
  /** 今日新注册 IP 数（注册 IP 去重） */
  todayIps: number;
  /** 最近登录 IP 维度下 ≥2 / ≥5 个账号的组数 */
  groups2: number;
  groups5: number;
  /** 最大组账号数 */
  maxGroup: number;
}

export interface IpGroupsResult {
  rows: { group: IpGroupRow; members: IpGroupMember[] }[];
  total: number;
  pageSize: number;
  page: number;
  stats: IpGroupStats;
  /** q 精确命中某 IP 时为 true：组员全量展开 */
  expanded: boolean;
}

/**
 * 同 IP 组汇总指标（维度无关，恒按「最近登录 IP」统计组数 / 最大组）。
 * 供 /admin/ipgroups 页 KPI 与仪表盘「同 IP 账号组」待办计数共用，避免重复查询。
 */
export async function getIpGroupSummary(): Promise<IpGroupStats> {
  const todayStart = (() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  })();
  const rows = await prisma.$queryRawUnsafe<{
    today_new: bigint;
    today_ips: bigint;
    groups2: bigint;
    groups5: bigint;
    max_group: bigint;
  }[]>(
    `SELECT
        (SELECT COUNT(*) FROM \`user\` WHERE create_time >= ?) today_new,
        (SELECT COUNT(DISTINCT register_ip) FROM \`user\` WHERE register_ip <> '' AND create_time >= ?) today_ips,
        (SELECT COALESCE(COUNT(*), 0) FROM (SELECT last_login_ip FROM \`user\` WHERE last_login_ip <> '' GROUP BY last_login_ip HAVING COUNT(*) >= 2) t) groups2,
        (SELECT COALESCE(COUNT(*), 0) FROM (SELECT last_login_ip FROM \`user\` WHERE last_login_ip <> '' GROUP BY last_login_ip HAVING COUNT(*) >= 5) t) groups5,
        (SELECT COALESCE(MAX(c), 0) FROM (SELECT last_login_ip, COUNT(*) c FROM \`user\` WHERE last_login_ip <> '' GROUP BY last_login_ip) t) max_group`,
    todayStart,
    todayStart
  );
  const s = rows[0] ?? {};
  return {
    todayNew: N(s.today_new),
    todayIps: N(s.today_ips),
    groups2: N(s.groups2),
    groups5: N(s.groups5),
    maxGroup: N(s.max_group),
  };
}

export async function getIpGroups(opts: {
  dim?: string;
  min?: string;
  q?: string;
  onlyUnranked?: string;
  page?: number;
}): Promise<IpGroupsResult> {
  const dim: IpDim = opts.dim === "register" ? "register" : "login";
  const col = IP_COL[dim];
  const min = [2, 3, 5].includes(parseInt(opts.min ?? "", 10)) ? parseInt(opts.min ?? "2", 10) : 2;
  const page = Math.max(1, opts.page ?? 1);
  // 精确查询仅接受 IPv4 形态，杜绝拼接风险（虽然始终走 ? 占位）
  const q = opts.q?.trim() ?? "";
  const exact = /^\d{1,3}(\.\d{1,3}){3}$/.test(q) ? q : "";
  const onlyUnranked = opts.onlyUnranked === "1";

  const todayStart = (() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  })();

  const conds = [`${col} <> ''`];
  const params: unknown[] = [];
  if (exact) {
    conds.push(`${col} = ?`);
    params.push(exact);
  }
  const where = `WHERE ${conds.join(" AND ")}`;
  // HAVING：最少账号数；「只看全部无成绩的组」→ c = unranked
  const having = [`c >= ?`];
  const havingParams: unknown[] = [min];
  if (onlyUnranked) having.push(`c = unranked`);

  const groupSelect = `SELECT ${col} ip, COUNT(*) c,
      SUM(CASE WHEN s.sum_time IS NULL OR s.sum_time = 0 THEN 1 ELSE 0 END) unranked,
      SUM(CASE WHEN u.create_time >= ? THEN 1 ELSE 0 END) today,
      MIN(u.create_time) first_reg, MAX(u.create_time) last_reg
    FROM \`user\` u LEFT JOIN user_scores s ON s.id = u.id
    ${where}
    GROUP BY ${col} HAVING ${having.join(" AND ")}`;

  const [groupRows, countRows] = await Promise.all([
    prisma.$queryRawUnsafe<{
      ip: string;
      c: bigint;
      unranked: bigint;
      today: bigint;
      first_reg: bigint;
      last_reg: bigint;
    }[]>(
      `${groupSelect} ORDER BY c DESC, last_reg DESC LIMIT ? OFFSET ?`,
      todayStart,
      ...params,
      ...havingParams,
      ADMIN_PAGESIZE,
      (page - 1) * ADMIN_PAGESIZE
    ),
    prisma.$queryRawUnsafe<{ c: bigint }[]>(
      `SELECT COUNT(*) c FROM (${groupSelect}) t`,
      todayStart,
      ...params,
      ...havingParams
    ),
  ]);

  // stats（今日新注册 / 同 IP 组计数 / 最大组）维度无关，复用汇总函数避免重复查询
  const stats = await getIpGroupSummary();

  const groups: IpGroupRow[] = groupRows.map((r) => ({
    ip: String(r.ip),
    count: N(r.c),
    unranked: N(r.unranked),
    today: N(r.today),
    firstReg: N(r.first_reg),
    lastReg: N(r.last_reg),
  }));

  // 第二轮：把本页各组的成员一次取回（组员可能跨页重复出现于不同组？不会——按 IP 分组互斥）
  const ips = groups.map((g) => g.ip);
  const membersByIp = new Map<string, IpGroupMember[]>();
  if (ips.length) {
    const memberRows = await prisma.$queryRawUnsafe<{
      id: bigint;
      chinese_name: string;
      english_name: string;
      create_time: bigint;
      last_login_time: bigint;
      status: number;
      ip: string;
      username: string | null;
      ranked: number | boolean;
      closed: number | boolean | null;
    }[]>(
      `SELECT u.id, u.chinese_name, u.english_name, u.create_time, u.last_login_time, u.status,
              u.${dim === "login" ? "last_login_ip" : "register_ip"} ip, a.username,
              (a.id IS NOT NULL) closed,
              (s.sum_time IS NOT NULL AND s.sum_time > 0) ranked
        FROM \`user\` u
        LEFT JOIN user_auth a ON a.id = u.id
        LEFT JOIN user_scores s ON s.id = u.id
        WHERE u.${dim === "login" ? "last_login_ip" : "register_ip"} IN (${ips.map(() => "?").join(",")})
        ORDER BY u.create_time ASC, u.id ASC`,
      ...ips
    );
    for (const r of memberRows) {
      const ip = String(r.ip);
      const list = membersByIp.get(ip) ?? [];
      list.push({
        id: N(r.id),
        chineseName: String(r.chinese_name ?? ""),
        englishName: String(r.english_name ?? ""),
        username: String(r.username ?? ""),
        // 凭据行被删即已注销（LEFT JOIN user_auth 取不到行）——username 为空不足以判定，
        // 老账号可能本来就没设账号名，以 a.id 是否为 null 为准
        closed: r.closed === null || Number(r.closed) === 0,
        status: N(r.status),
        createTime: N(r.create_time),
        lastLoginTime: N(r.last_login_time),
        ranked: Number(r.ranked) === 1,
      });
      membersByIp.set(ip, list);
    }
  }

  return {
    rows: groups.map((g) => ({ group: g, members: membersByIp.get(g.ip) ?? [] })),
    total: N(countRows[0]?.c),
    pageSize: ADMIN_PAGESIZE,
    page,
    stats,
    expanded: Boolean(exact),
  };
}

// ---------- 重复 hash 录像组（2026-11-11 防重复上传核查） ----------
//
// 口径与仪表盘 getAnomalies.duplicateHashGroups 完全一致：GROUP BY hash HAVING COUNT(*) > 1，
// 且排除空 hash（缺失解析的录像不计入重复判定）。同一 hash 出现多次＝字节级重复上传，
// 理论上只可能来自同一文件；仅人工参考，处置永远人工决定。
// 支持：?hash=<32位> 精确展开该组全量成员；?hash=<前缀> 按前缀过滤组列表；?page= 分页。

export interface DupHashGroup {
  hash: string;
  count: number;
}

export interface DupHashMember {
  id: number;
  user: number;
  authorName: string;
  authorTitle: string;
  level: string;
  status: number;
  realTime: number;
  noRecord: number;
  createTime: number;
}

export interface DupHashStats {
  /** 重复组数（当前筛选下） */
  totalGroups: number;
  /** 重复录像总数（Σ 各组 COUNT） */
  totalDupVideos: number;
  /** 最大组录像数 */
  maxGroup: number;
}

export interface DupHashResult {
  rows: { group: DupHashGroup; members: DupHashMember[] }[];
  total: number;
  pageSize: number;
  page: number;
  stats: DupHashStats;
  /** 精确命中某 hash 时为该 hash，触发全量展开 */
  expandedHash: string | null;
}

export async function getDuplicateHashGroups(opts: {
  hash?: string;
  page?: number;
}): Promise<DupHashResult> {
  const page = Math.max(1, opts.page ?? 1);
  const q = (opts.hash ?? "").trim();
  // 32 位十六进制＝精确展开；否则作为前缀做 LIKE 过滤组列表
  const exact = /^[0-9a-fA-F]{32}$/.test(q) ? q.toLowerCase() : "";
  const like = exact ? "" : q.toLowerCase().replace(/[^0-9a-f]/g, "");

  // 依据 hash 条件拼装分组子查询（所有派生查询共用同一 where 条件）
  const whereParams: unknown[] = [];
  let groupSelect: string;
  if (exact) {
    groupSelect = `SELECT hash, COUNT(*) c FROM video WHERE hash = ? GROUP BY hash HAVING COUNT(*) > 1`;
    whereParams.push(exact);
  } else if (like) {
    groupSelect = `SELECT hash, COUNT(*) c FROM video WHERE hash <> '' AND hash LIKE ? GROUP BY hash HAVING COUNT(*) > 1`;
    whereParams.push(`%${like}%`);
  } else {
    groupSelect = `SELECT hash, COUNT(*) c FROM video WHERE hash <> '' GROUP BY hash HAVING COUNT(*) > 1`;
  }

  const statRows = await prisma.$queryRawUnsafe<{ total_dup: bigint; max_c: bigint }[]>(
    `SELECT COALESCE(SUM(c), 0) total_dup, COALESCE(MAX(c), 0) max_c FROM (${groupSelect}) t`,
    ...whereParams
  );
  const stats: DupHashStats = {
    totalGroups: 0, // 下方按是否精确/分页填充
    totalDupVideos: N(statRows[0]?.total_dup),
    maxGroup: N(statRows[0]?.max_c),
  };

  let groupRows: { hash: string; c: bigint }[];
  let countRows: { c: bigint }[];
  if (exact) {
    groupRows = await prisma.$queryRawUnsafe<{ hash: string; c: bigint }[]>(groupSelect, ...whereParams);
    countRows = [{ c: BigInt(groupRows.length) }];
  } else {
    [groupRows, countRows] = await Promise.all([
      prisma.$queryRawUnsafe<{ hash: string; c: bigint }[]>(
        `${groupSelect} ORDER BY c DESC, hash ASC LIMIT ? OFFSET ?`,
        ...whereParams,
        ADMIN_PAGESIZE,
        (page - 1) * ADMIN_PAGESIZE
      ),
      prisma.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) c FROM (${groupSelect}) t`, ...whereParams),
    ]);
  }
  stats.totalGroups = N(countRows[0]?.c);

  const groups: DupHashGroup[] = groupRows.map((r) => ({ hash: String(r.hash), count: N(r.c) }));
  const hashes = exact ? [exact] : groups.map((g) => g.hash);

  const membersByHash = new Map<string, DupHashMember[]>();
  if (hashes.length) {
    const memberRows = await prisma.$queryRawUnsafe<{
      hash: string;
      id: bigint;
      user: bigint;
      chinese_name: string | null;
      level: string;
      status: number;
      real_time: bigint | null;
      no_record: number | null;
      create_time: bigint;
    }[]>(
      `SELECT v.hash, v.id, v.user, u.chinese_name, v.level, v.status,
              vi.real_time, vi.no_record, v.create_time
         FROM video v
         LEFT JOIN video_info vi ON vi.id = v.id
         LEFT JOIN \`user\` u ON u.id = v.user
        WHERE v.hash IN (${hashes.map(() => "?").join(",")})
        ORDER BY v.hash ASC, v.create_time ASC, v.id ASC`,
      ...hashes
    );
    // 军衔不在任何表列上（称号体系实时计算），批量走 usersWithTitles 同口径
    const authorIds = [...new Set(memberRows.map((r) => N(r.user)))];
    const authors = await usersWithTitles(authorIds);
    for (const r of memberRows) {
      const h = String(r.hash);
      const list = membersByHash.get(h) ?? [];
      list.push({
        id: N(r.id),
        user: N(r.user),
        authorName: String(r.chinese_name ?? ""),
        authorTitle: authors.get(N(r.user))?.title ?? "",
        level: String(r.level),
        status: N(r.status),
        realTime: N(r.real_time),
        noRecord: N(r.no_record),
        createTime: N(r.create_time),
      });
      membersByHash.set(h, list);
    }
  }

  return {
    rows: groups.map((g) => ({ group: g, members: membersByHash.get(g.hash) ?? [] })),
    total: stats.totalGroups,
    pageSize: ADMIN_PAGESIZE,
    page,
    stats,
    expandedHash: exact || null,
  };
}

// ---------- 录像 ----------

export interface AdminVideoRow {
  id: number;
  user: number;
  author: UserBrief | null;
  /** 上传者当前军衔（2026-10-28 审核页玩家名后展示；usersWithTitles 同口径） */
  authorTitle: string;
  level: string;
  status: number;
  noflag: boolean;
  board3bv: number;
  realTime: number;
  software: string;
  version: string;
  hash: string;
  createTime: number;
  reviewUser: number | null;
  reviewer: UserBrief | null;
  reviewTime: number | null;
  clicks: number;
  downloads: number;
  /** 管理员已看过（后台播放器或下载任一，防盲审口径同 reviewVideo） */
  watched: boolean;
  comments: number;
  /** 是否有解析信息（false = 上传中断/解析失败） */
  hasInfo: boolean;
  /** 自动分拣（2026-10-19 方案 v2）：-1 未分拣 / 0 需核定 / 1 免核定 / 2 失败 */
  autoFlag: number;
  /** 触发原因位码（仅后台展示） */
  autoReason: number;
  /** STNB（video_metrics，缺行=null，需核定行展示用） */
  stnb: number | null;
  /** 手速 cls（次/秒，触发 cls 线的行展示具体值用） */
  cls: number | null;
  /** 总点击 cl（触发点击数下限的行展示具体值用） */
  cl: number | null;
  /** press-release 平均时长 ms（需核定行现算：左键优先、右键单独；null=未算/不适用） */
  pressAvgMs: number | null;
  /** 短局超快按压命中值 ms（bit23，n≥15 且 ≤30ms 的键取更低者；null=未命中/未算） */
  pressShortMs: number | null;
  /** 账号按压聚合中位数 ms（bit24 行现算：最近 30 盘可统计盘代表时长的中位数） */
  acctPressMedianMs: number | null;
  /** 账号按压聚合可统计盘数（bit24 行现算） */
  acctPressVideos: number | null;
  /** 人类相似度统计（需核定行现算，2026-11-12 bit17~21 标签展示具体数值用；
   *  null=未算/解析失败） */
  trajStats: { mv: number; clicks: number; mvPerClick: number | null; mvMinDt: number | null; maxMvBurst: number; pressStd: number | null; pressModeMs: number | null; pressModeShare: number | null; pressMaxMs: number | null; offDistinct: number | null; offStd: number | null; zeroPressFrac: number | null; loneZeroPressFrac: number | null; idleN: number; idleModeMs: number | null; idleModeShare: number | null } | null;
  /** 录像文件路径（/2026/01/05/xxx.mvf；后台播放器 fetch 用） */
  filepath: string;
  /** 所属比赛（2026-11-13 二期：后台录像管理挂接比赛；null=未挂接） */
  compId: number | null;
  compName: string | null;
}

const VIDEO_ORDERS: Record<string, string> = {
  // 2026-12-02 张老师定：后台录像管理默认（new/old）按上传时间排序。
  // 不能用 id 序——历史同步/补导数据的 id 序 ≠ create_time 序（27.8 万处相邻逆序），
  // 口径与审核队列 upload 键一致；次键 id DESC/ASC：同一秒上传的录像分页不抖。
  new: "v.create_time DESC, v.id DESC",
  old: "v.create_time ASC, v.id ASC",
  // 审核队列专用（2026-11-10 张老师定）：按上传时间倒序，最新在最前。
  // 不能沿用 new/old 的 id 序——历史同步/补导数据的 id 序 ≠ create_time 序
  //（schema 2026-10-22 注释：全站 27.8 万处相邻逆序），行内「上传时间」列会看着乱序。
  // 次键 id DESC：同一秒上传的录像分页不抖。
  upload: "v.create_time DESC, v.id DESC",
  time: "vi.real_time ASC",
  board: "vi.board_3bv DESC",
  click: "t.clicks DESC",
};

export interface VideoFilter {
  level?: string;
  status?: string;
  nf?: string;
  /** 软件筛选（2026-10-28）：arbiter/clone/vienna/saoleiwang/yuan/none */
  software?: string;
  /** 比赛筛选（2026-12-02 张老师需求）：none=非比赛（未挂接）/ 数字=比赛 id / 缺省=全部 */
  comp?: string;
  q?: string;
  from?: string;
  to?: string;
  order?: string;
  page?: number;
  /** 分拣池（2026-10-19）：exempt=免核定 / need=需核定；缺省=全部 */
  pool?: string;
}

function videoWhere(f: VideoFilter): {
  sql: string;
  params: unknown[];
  /** 过滤条件是否引用了 vi./u./t. 列（false = 仅 video 单表）——COUNT 短路判据 */
  joinsNeeded: boolean;
} {
  const conds: string[] = [];
  const params: unknown[] = [];
  // 过滤条件是否引用了 vi./u. 列（false = 仅 video 单表）——COUNT 短路判据。
  // 新增引用别表列的条件时必须同步置 true，否则 COUNT 会丢过滤。
  let joinsNeeded = false;
  if (f.level && ["beg", "int", "exp"].includes(f.level)) {
    conds.push("v.level = ?");
    params.push(f.level);
  }
  if (f.status && ["0", "10", "20"].includes(f.status)) {
    conds.push("v.status = ?");
    params.push(parseInt(f.status, 10));
  }
  // 分拣池筛选：需核定含未分拣(-1)/失败(2)（保守一律人工）；免核定只认 1
  if (f.pool === "exempt") conds.push("v.auto_flag = 1");
  if (f.pool === "need") conds.push("(v.auto_flag = 0 OR v.auto_flag = 2 OR v.auto_flag = -1)");
  if (f.nf === "1") {
    conds.push("vi.noflag = 1");
    joinsNeeded = true;
  }
  if (f.nf === "0") {
    conds.push("vi.noflag = 0");
    joinsNeeded = true;
  }
  // 软件筛选（vi 列）：知名软件精确匹配；元扫雷按前缀「元」（含元扫雷3.3.4 等版本号）；
  // none = 空串/NULL（旧库导入缺失）
  if (f.software === "arbiter") {
    conds.push("vi.software = 'Arbiter'");
    joinsNeeded = true;
  } else if (f.software === "clone") {
    conds.push("vi.software = 'Clone'");
    joinsNeeded = true;
  } else if (f.software === "vienna") {
    conds.push("vi.software = 'Vienna'");
    joinsNeeded = true;
  } else if (f.software === "saoleiwang") {
    conds.push("vi.software = 'Saolei.wang'");
    joinsNeeded = true;
  } else if (f.software === "yuan") {
    // 2026-10-30 拆分：元扫雷库值为纯软件名「元扫雷」（版本在 version 列）
    conds.push("vi.software = '元扫雷'");
    joinsNeeded = true;
  } else if (f.software === "none") {
    conds.push("(vi.software IS NULL OR vi.software = '')");
    joinsNeeded = true;
  }
  // 比赛筛选（2026-12-02 张老师需求）：挂接关系在 video 表自身（raw 列名 competition_id），
  // 不引别表列 → joinsNeeded 保持 false，COUNT 短路口径不受影响
  if (f.comp === "none") {
    conds.push("v.competition_id IS NULL");
  } else if (f.comp && /^\d+$/.test(f.comp)) {
    conds.push("v.competition_id = ?");
    params.push(BigInt(f.comp));
  }
  const q = (f.q ?? "").trim();
  if (q) {
    if (/^\d+$/.test(q)) {
      conds.push("(v.id = ? OR v.user = ?)");
      params.push(BigInt(q), BigInt(q));
    } else {
      conds.push("u.chinese_name LIKE ?");
      params.push(likeContains(q));
      joinsNeeded = true;
    }
  }
  // 日期（本地日边界）
  if (f.from && /^\d{4}-\d{2}-\d{2}$/.test(f.from)) {
    conds.push("v.create_time >= ?");
    params.push(Math.floor(new Date(`${f.from}T00:00:00`).getTime() / 1000));
  }
  if (f.to && /^\d{4}-\d{2}-\d{2}$/.test(f.to)) {
    conds.push("v.create_time < ?");
    params.push(Math.floor(new Date(`${f.to}T00:00:00`).getTime() / 1000) + 86400);
  }
  return { sql: conds.length ? "WHERE " + conds.join(" AND ") : "", params, joinsNeeded };
}

const VIDEO_FROM = `FROM video v
  LEFT JOIN video_info vi ON vi.id = v.id
  LEFT JOIN user u ON u.id = v.user
  LEFT JOIN video_stat t ON t.id = v.id`;

export async function getVideoListAdmin(
  f: VideoFilter
): Promise<{ rows: AdminVideoRow[]; total: number; pageSize: number; page: number }> {
  const page = Math.max(1, f.page ?? 1);
  const { sql, params, joinsNeeded } = videoWhere(f);
  const order = VIDEO_ORDERS[f.order ?? "new"] ?? VIDEO_ORDERS.new;

  const [ids, countRows] = await Promise.all([
    prisma.$queryRawUnsafe<{ id: bigint }[]>(
      `SELECT v.id ${VIDEO_FROM} ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...params,
      ADMIN_PAGESIZE,
      (page - 1) * ADMIN_PAGESIZE
    ),
    // 2026-10-23 慢 SQL 巡检：无过滤时三个 LEFT JOIN 均到主键不改变行数，
    // 短路成单表 COUNT（原四表 JOIN 全扫 2.5s/次，生产 10 次/日）。
    // 2026-10-25 巡检扩展：带过滤但过滤条件仅涉 video 单表（level/status/pool/
    // 数字 q/from/to）时同样短路——LEFT JOIN 到主键不改变行数，四表形态纯属
    // 扫描放大（生产实测 status=20 筛选 3.66s × rowsExam 123.6 万 → 单表亚秒）
    sql && !joinsNeeded
      ? prisma.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) c FROM video v ${sql}`, ...params)
      : sql
        ? prisma.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) c ${VIDEO_FROM} ${sql}`, ...params)
        : prisma.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) c FROM video v`),
  ]);

  const rows = await fillVideos(ids.map((r) => N(r.id)));
  return { rows, total: N(countRows[0]?.c), pageSize: ADMIN_PAGESIZE, page };
}

/** 待审分拣池计数（2026-10-21 默认落点用）：exempt=免核定 / need=需核定（含未分拣/失败）。
 *  只碰 video 单表 status+auto_flag（(status, level, review_time) 索引前缀可用），无 JOIN。 */
export async function getPoolCounts(): Promise<{ exempt: number; need: number }> {
  const rows = await prisma.$queryRawUnsafe<{ flag: number; c: bigint }[]>(
    `SELECT auto_flag flag, COUNT(*) c FROM video WHERE status = ? GROUP BY auto_flag`,
    VIDEO_STATUS.NORMAL
  );
  let exempt = 0;
  let need = 0;
  for (const r of rows) {
    if (r.flag === 1) exempt += N(r.c);
    else need += N(r.c); // 0/2/-1 全归需核定（保守人工），与 videoWhere 的 pool 口径一致
  }
  return { exempt, need };
}

/** 按 id 批量补齐录像行（保持传入顺序，缺 video_info 的照样列出并标记） */
export async function fillVideos(ids: number[]): Promise<AdminVideoRow[]> {
  if (!ids.length) return [];
  const bigIds = ids.map(BigInt);
  const [videos, infos, stats, metrics] = await Promise.all([
    prisma.video.findMany({ where: { id: { in: bigIds } } }),
    prisma.videoInfo.findMany({ where: { id: { in: bigIds } } }),
    prisma.videoStat.findMany({ where: { id: { in: bigIds } } }),
    prisma.videoMetrics.findMany({
      where: { id: { in: bigIds } },
      select: { id: true, stnb: true, cls: true, cl: true },
    }),
  ]);
  // 上传者带军衔批量取（2026-10-28 审核页玩家名后展示；usersWithTitles 内含
  // exp_time 换算 + 总司令=雷界第一人特判，每页 ≤25 人开销可忽略）
  const authors = await usersWithTitles(videos.map((v) => N(v.user)));
  const reviewers = await usersByIds([...new Set(videos.map((v) => N(v.reviewUser)))].filter((x) => x > 0));
  const vMap = new Map(videos.map((v) => [N(v.id), v]));
  const iMap = new Map(infos.map((i) => [N(i.id), i]));
  const sMap = new Map(stats.map((s) => [N(s.id), s]));
  const mMap = new Map(metrics.map((m) => [N(m.id), m]));

  const out: AdminVideoRow[] = [];
  for (const id of ids) {
    const v = vMap.get(id);
    if (!v) continue;
    const info = iMap.get(id);
    const st = sMap.get(id);
    out.push({
      id,
      user: N(v.user),
      author: authors.get(N(v.user)) ?? null,
      authorTitle: authors.get(N(v.user))?.title ?? "",
      level: v.level,
      status: v.status,
      noflag: info?.noflag ?? false,
      board3bv: info?.board3bv ?? 0,
      realTime: info?.realTime ?? 0,
      software: info?.software ?? "",
      version: info?.version ?? "",
      hash: v.hash,
      createTime: N(v.createTime),
      reviewUser: v.reviewUser == null ? null : N(v.reviewUser),
      reviewer: reviewers.get(N(v.reviewUser)) ?? null,
      reviewTime: v.reviewTime == null ? null : N(v.reviewTime),
      clicks: st?.clicks ?? 0,
      downloads: st?.downloads ?? 0,
      watched: (st?.downloads ?? 0) > 0 || st?.adminWatched === 1,
      comments: st?.comments ?? 0,
      hasInfo: Boolean(info),
      autoFlag: v.autoFlag,
      autoReason: v.autoReason,
      stnb: mMap.get(id)?.stnb ?? null,
      cls: mMap.get(id)?.cls ?? null,
      cl: mMap.get(id)?.cl ?? null,
      pressAvgMs: null,
      pressShortMs: null,
      acctPressMedianMs: null,
      acctPressVideos: null,
      trajStats: null,
      filepath: info?.filepath ?? "",
      compId: v.tournamentId == null ? null : N(v.tournamentId),
      compName: null,
    });
  }
  // 所属比赛名批量补齐（2026-11-13 二期：挂接列展示；每页 ≤25 行，比赛总量小）
  const compIds = [...new Set(out.map((r) => r.compId).filter((x): x is number => x !== null))];
  if (compIds.length) {
    const comps = await prisma.tournament.findMany({
      where: { id: { in: compIds.map(BigInt) } },
      select: { id: true, name: true },
    });
    const cMap = new Map(comps.map((c) => [Number(c.id), c.name]));
    for (const r of out) {
      if (r.compId !== null) r.compName = cMap.get(r.compId) ?? null;
    }
  }
  // 需核定行现算 press-release 平均时长 + 人类相似度统计（触发原因展示具体数值；
  // 每页 ≤25 行 × ~3ms，pressAvgMs 与 trajStats 同一次解析产出）
  const needIds = out.filter((r) => r.autoFlag !== 1 && r.hasInfo).map((r) => r.id);
  if (needIds.length) {
    const pressMap = await computePressAvg(needIds);
    for (const r of out) {
      if (r.autoFlag !== 1) {
        const d = pressMap.get(r.id);
        if (d) {
          r.pressAvgMs = d.pressAvgMs;
          r.pressShortMs = d.pressShortMs;
          r.trajStats = d.traj;
        }
      }
    }
  }
  // bit24 账号按压聚合（2026-11-13）：只对命中行现算（每次最多读 30 个文件，
  // 不对全部需核定行跑）
  const acctIds = out.filter((r) => r.autoReason & (1 << 24));
  if (acctIds.length) {
    const { accountPressStatsOf } = await import("@/lib/video-triage");
    for (const r of acctIds) {
      try {
        const acct = await accountPressStatsOf(r.user);
        // 触控板账号豁免（2026-11-13）：中位数天然 ≤12ms，展示置空免误导复核
        r.acctPressMedianMs = acct.touchpad ? null : acct.medianMs;
        r.acctPressVideos = acct.touchpad ? null : acct.usable;
      } catch { /* 展示退化，不影响列表 */ }
    }
  }
  return out;
}

/** 现读录像文件算 press-release 平均时长与人类相似度统计（复用 video-triage 同口径；
 *  文件缺失/解析失败返回 null） */
async function computePressAvg(
  ids: number[]
): Promise<Map<number, { pressAvgMs: number | null; pressShortMs: number | null; traj: AdminVideoRow["trajStats"] } | null>> {
  const infos = await prisma.videoInfo.findMany({
    where: { id: { in: ids.map(BigInt) } },
    select: { id: true, filepath: true },
  });
  const { readFileSync } = await import("fs");
  const pathMod = await import("path");
  const { parseVideoBinary } = await import("@/lib/videoradar");
  const { pressPairStats, humanLikeStats } = await import("@/lib/video-triage");
  const { PRESS_AVG_MS, PRESS_SHORT_TRIGGER_MS, TOUCHPAD_MAX_PRESS_MS } = await import("@/lib/video-triage-limits");
  const result = new Map<number, { pressAvgMs: number | null; pressShortMs: number | null; traj: AdminVideoRow["trajStats"] } | null>();
  for (const info of infos) {
    result.set(N(info.id), null);
    try {
      const root = pathMod.join(process.cwd(), "videos");
      const full = pathMod.resolve(root, "." + info.filepath);
      if (!full.startsWith(root + pathMod.sep)) continue;
      const buf = new Uint8Array(readFileSync(full));
      const ext = info.filepath.split(".").pop()?.toLowerCase() ?? "";
      const parsed = parseVideoBinary(buf, ext);
      if (!parsed) continue;
      const lv = await prisma.video.findUnique({
        where: { id: info.id },
        select: { level: true },
      });
      if (!lv) continue;
      const line = PRESS_AVG_MS[lv.level] ?? 50;
      const ps = pressPairStats(parsed);
      /* 与触发口径一致：判据池＝单纯左键（2026-11-13 张老师晚定 36452 案——
         只判左键、双击/连击成员剔除；老 Clone 合成双击不区分按下抬起，
         双击对 0~10ms 是写流格式行为不是真按压证据） */
      // 触控板豁免（2026-11-13 v4 中位数判据）：按压中位数 <12ms → 触控板操作，
      // 按压类触发器全放过，展示数值一并置空免得误导复核
      const touchpad = ps.pressMedianMs !== null && ps.pressMedianMs < TOUCHPAD_MAX_PRESS_MS;
      let hit: number | null = null;
      if (!touchpad) {
        if (ps.pureLeftAvg !== null && ps.pureLeftN >= 30 && ps.pureLeftAvg <= line) hit = Math.round(ps.pureLeftAvg);
      }
      // bit23 短局超快按压命中值（单纯左键 n≥5 且 ≤30ms，与触发口径一致）
      let shortHit: number | null = null;
      if (!touchpad) {
        if (ps.pureLeftAvg !== null && ps.pureLeftN >= 5 && ps.pureLeftAvg <= PRESS_SHORT_TRIGGER_MS) shortHit = Math.round(ps.pureLeftAvg);
      }
      const hl = humanLikeStats(parsed);
      const traj: AdminVideoRow["trajStats"] = {
        mv: hl.mv,
        clicks: hl.clicks,
        mvPerClick: hl.mvPerClick !== null ? +hl.mvPerClick.toFixed(2) : null,
        mvMinDt: hl.mvMinDt,
        maxMvBurst: hl.maxMvBurst,
        pressStd: hl.pressStd !== null ? +hl.pressStd.toFixed(1) : null,
        pressModeMs: hl.pressModeMs,
        pressModeShare: hl.pressModeShare !== null ? +hl.pressModeShare.toFixed(3) : null,
        pressMaxMs: hl.pressMaxMs,
        offDistinct: hl.offDistinct,
        offStd: hl.offStd !== null ? +hl.offStd.toFixed(2) : null,
        zeroPressFrac: hl.zeroPressFrac !== null ? +hl.zeroPressFrac.toFixed(3) : null,
        loneZeroPressFrac: hl.loneZeroPressFrac !== null ? +hl.loneZeroPressFrac.toFixed(3) : null,
        idleN: hl.idleN,
        idleModeMs: hl.idleModeMs,
        idleModeShare: hl.idleModeShare !== null ? +hl.idleModeShare.toFixed(3) : null,
      };
      result.set(N(info.id), { pressAvgMs: hit, pressShortMs: shortHit, traj });
    } catch {
      /* 单行失败保持 null，标签退化为无数值形态 */
    }
  }
  return result;
}

// ---------- 评论 ----------

export interface AdminCommentRow {
  id: number;
  user: number;
  author: UserBrief | null;
  video: number;
  videoLevel: string;
  videoUser: number;
  content: string;
  status: number;
  /** AI 判可疑时的判定摘要（`类别：理由`），仅待审行有值（2026-10-13） */
  aiReason: string | null;
  createTime: number;
}

export async function getCommentListAdmin(f: {
  q?: string;
  status?: string;
  page?: number;
}): Promise<{ rows: AdminCommentRow[]; total: number; pageSize: number; page: number }> {
  const page = Math.max(1, f.page ?? 1);
  const where: Record<string, unknown> = {};
  if (f.status === "1") where.status = -1;
  else if (f.status === "0") where.status = 0;
  else if (f.status === "5") where.status = 5; // AI 待审（2026-10-13）
  const q = (f.q ?? "").trim();
  if (q) {
    if (/^\d+$/.test(q)) where.OR = [{ id: BigInt(q) }, { user: BigInt(q) }, { video: BigInt(q) }];
    else where.content = { contains: q };
  }

  const [comments, total] = await Promise.all([
    prisma.comment.findMany({
      where,
      orderBy: { id: "desc" },
      skip: (page - 1) * ADMIN_PAGESIZE,
      take: ADMIN_PAGESIZE,
    }),
    prisma.comment.count({ where }),
  ]);

  const authors = await usersByIds(comments.map((c) => N(c.user)));
  const vids = [...new Set(comments.map((c) => N(c.video)))];
  const videos = vids.length
    ? await prisma.video.findMany({ where: { id: { in: vids.map(BigInt) } }, select: { id: true, level: true, user: true } })
    : [];
  const vMap = new Map(videos.map((v) => [N(v.id), v]));

  return {
    rows: comments.map((c) => ({
      id: N(c.id),
      user: N(c.user),
      author: authors.get(N(c.user)) ?? null,
      video: N(c.video),
      videoLevel: vMap.get(N(c.video))?.level ?? "",
      videoUser: N(vMap.get(N(c.video))?.user),
      content: c.content ?? "",
      status: c.status,
      aiReason: c.aiReason ?? null,
      createTime: N(c.createTime),
    })),
    total,
    pageSize: ADMIN_PAGESIZE,
    page,
  };
}

// ---------- 论坛 ----------

export interface AdminPostRow {
  id: number;
  board: number;
  boardName: string;
  user: number;
  author: UserBrief | null;
  title: string;
  replies: number;
  clicks: number;
  isPinned: boolean;
  isNice: boolean;
  isLocked: boolean;
  status: number;
  /** AI 判可疑时的判定摘要（`类别：理由`），仅待审行有值（2026-10-13） */
  aiReason: string | null;
  lastReplyTime: number;
  createTime: number;
}

export async function getPostListAdmin(f: {
  board?: string;
  q?: string;
  flag?: string;
  status?: string;
  page?: number;
}): Promise<{ rows: AdminPostRow[]; total: number; pageSize: number; page: number }> {
  const page = Math.max(1, f.page ?? 1);
  const where: Record<string, unknown> = {};
  if (f.board && /^\d+$/.test(f.board)) where.board = parseInt(f.board, 10);
  if (f.status === "1") where.status = -1;
  else if (f.status === "0") where.status = 0;
  else if (f.status === "5") where.status = 5; // AI 待审（2026-10-13）
  if (f.flag === "pinned") where.isPinned = true;
  if (f.flag === "nice") where.isNice = true;
  if (f.flag === "locked") where.isLocked = true;
  const q = (f.q ?? "").trim();
  if (q) {
    if (/^\d+$/.test(q)) where.OR = [{ id: BigInt(q) }, { user: BigInt(q) }];
    else where.OR = [{ title: { contains: q } }, { content: { contains: q } }];
  }

  const [posts, total] = await Promise.all([
    prisma.bbsPost.findMany({
      where,
      orderBy: { id: "desc" },
      skip: (page - 1) * ADMIN_PAGESIZE,
      take: ADMIN_PAGESIZE,
      select: {
        id: true, board: true, user: true, title: true, replies: true, clicks: true,
        isPinned: true, isNice: true, isLocked: true, status: true, aiReason: true,
        lastReplyTime: true, createTime: true,
      },
    }),
    prisma.bbsPost.count({ where }),
  ]);
  const authors = await usersByIds(posts.map((p) => N(p.user)));

  return {
    rows: posts.map((p) => ({
      id: N(p.id),
      board: p.board,
      boardName: BBS_BOARD_NAMES[p.board] ?? String(p.board),
      user: N(p.user),
      author: authors.get(N(p.user)) ?? null,
      // 老 ASP 实体出口统一解码（2026-10-15，同前台 getPostList 口径）
      title: decodeLegacyEntities(p.title),
      replies: p.replies,
      clicks: p.clicks,
      isPinned: p.isPinned,
      isNice: p.isNice,
      isLocked: p.isLocked,
      status: p.status,
      aiReason: p.aiReason ?? null,
      lastReplyTime: N(p.lastReplyTime),
      createTime: N(p.createTime),
    })),
    total,
    pageSize: ADMIN_PAGESIZE,
    page,
  };
}

// ---------- 论坛待审混合队列（2026-10-27 张老师要求：主题 + 回复合并一处人审） ----------

export interface AdminBbsPendingRow {
  /** 主题 id（两种行都带：主题行=自身，回复行=所属主题，点进前台/下钻用） */
  postId: number;
  /** 回复 id（0 = 这是一条主题） */
  replyId: number;
  user: number;
  author: UserBrief | null;
  /** 主题标题 / 回复内容 UBB 渲染 */
  html: string;
  aiReason: string | null;
  createTime: number;
}

/** 待审（status=5）主题 + 回复合并列表，按时间倒序（新疑点排前）。无待审返回空数组。 */
export async function getPendingBbsAdmin(limit = 50): Promise<AdminBbsPendingRow[]> {
  const [posts, replies] = await Promise.all([
    prisma.bbsPost.findMany({
      where: { status: 5 },
      orderBy: { id: "desc" },
      take: limit,
      select: { id: true, user: true, title: true, aiReason: true, createTime: true },
    }),
    prisma.bbsReply.findMany({
      where: { status: 5 },
      orderBy: { id: "desc" },
      take: limit,
      select: { id: true, post: true, user: true, content: true, aiReason: true, createTime: true },
    }),
  ]);
  const authors = await usersByIds([
    ...new Set([...posts, ...replies].map((r) => N(r.user))),
  ]);
  const rows: AdminBbsPendingRow[] = [
    ...posts.map((p) => ({
      postId: N(p.id),
      replyId: 0,
      user: N(p.user),
      author: authors.get(N(p.user)) ?? null,
      html: `【主题】${decodeLegacyEntities(p.title)}`,
      aiReason: p.aiReason ?? null,
      createTime: N(p.createTime),
    })),
    ...replies.map((r) => ({
      postId: N(r.post),
      replyId: N(r.id),
      user: N(r.user),
      author: authors.get(N(r.user)) ?? null,
      html: ubb(r.content ?? ""),
      aiReason: r.aiReason ?? null,
      createTime: N(r.createTime),
    })),
  ];
  return rows.sort((a, b) => b.createTime - a.createTime).slice(0, limit);
}

export interface AdminReplyRow {
  id: number;
  post: number;
  user: number;
  author: UserBrief | null;
  content: string;
  status: number;
  /** AI 判可疑时的判定摘要（`类别：理由`），仅待审行有值（2026-10-13） */
  aiReason: string | null;
  createTime: number;
}

export async function getReplyListAdmin(postId: number): Promise<{
  post: { id: number; title: string; board: number } | null;
  rows: AdminReplyRow[];
}> {
  const post = await prisma.bbsPost.findUnique({
    where: { id: BigInt(postId) },
    select: { id: true, title: true, board: true },
  });
  if (!post) return { post: null, rows: [] };
  const replies = await prisma.bbsReply.findMany({ where: { post: post.id }, orderBy: { id: "asc" }, take: 200 });
  const authors = await usersByIds(replies.map((r) => N(r.user)));
  return {
    post: { id: N(post.id), title: decodeLegacyEntities(post.title), board: post.board },
    rows: replies.map((r) => ({
      id: N(r.id),
      post: N(r.post),
      user: N(r.user),
      author: authors.get(N(r.user)) ?? null,
      content: ubb(r.content ?? ""),
      status: r.status,
      aiReason: r.aiReason ?? null,
      createTime: N(r.createTime),
    })),
  };
}

// ---------- 每日一星（2026-10-27 后台历史页） ----------

export interface AdminStarRow {
  id: number;
  date: string;
  user: number;
  author: UserBrief | null;
  /** 当选感言（空串=未写/被删；speechDel>0 时可能被删过） */
  speech: string;
  /** 感言被管理员删除次数（≥2=本人永久不能再发） */
  speechDel: number;
  /** 感言赞/踩计数（2026-10-27 上线起记录；此前恒 0） */
  speechUp: number;
  speechDown: number;
  createTime: number;
}

/** 后台每日一星历史列表：按日期倒序分页，q 支持玩家 ID/名字前缀过滤 */
export async function getStarListAdmin(f: {
  q?: string;
  page?: number;
}): Promise<{ rows: AdminStarRow[]; total: number; pageSize: number; page: number }> {
  const page = Math.max(1, f.page ?? 1);
  const q = (f.q ?? "").trim();

  // 玩家名前缀 → 先查 user 表拿 id 集（star 行数少，in 过滤足够；数字按 id/user 精确匹配）
  let userFilter: number[] | null = null;
  let userExact = 0;
  if (q) {
    if (/^\d+$/.test(q)) {
      userExact = parseInt(q, 10);
    } else {
      const matched = await prisma.user.findMany({
        where: { chineseName: { startsWith: q } },
        select: { id: true },
        take: 200,
      });
      userFilter = matched.map((u) => N(u.id));
    }
  }

  const where: Record<string, unknown> = {};
  if (userExact) where.user = BigInt(userExact);
  else if (userFilter) {
    if (!userFilter.length) return { rows: [], total: 0, pageSize: ADMIN_PAGESIZE, page };
    where.user = { in: userFilter.map((id) => BigInt(id)) };
  }

  const [stars, total] = await Promise.all([
    prisma.star.findMany({
      where,
      orderBy: { date: "desc" },
      skip: (page - 1) * ADMIN_PAGESIZE,
      take: ADMIN_PAGESIZE,
    }),
    prisma.star.count({ where }),
  ]);
  const authors = await usersByIds(stars.map((s) => N(s.user)));

  return {
    rows: stars.map((s) => ({
      id: N(s.id),
      date: s.date,
      user: N(s.user),
      author: authors.get(N(s.user)) ?? null,
      speech: s.speech,
      speechDel: s.speechDel,
      speechUp: s.speechUp,
      speechDown: s.speechDown,
      createTime: N(s.createTime),
    })),
    total,
    pageSize: ADMIN_PAGESIZE,
    page,
  };
}

// ---------- 动态 ----------

export interface AdminNewsRow {
  id: number;
  type: number;
  user: number;
  author: UserBrief | null;
  /** 发布时刻高级成绩快照（毫秒，0=无；2026-10-17 称号快照制，原 user_score 已删） */
  expTime: number;
  /** 发布时是否在榜（快照） */
  ranked: boolean;
  reference: number;
  detailsData: string;
  createTime: number;
}

export async function getNewsListAdmin(f: {
  type?: string;
  q?: string;
  page?: number;
}): Promise<{ rows: AdminNewsRow[]; total: number; pageSize: number; page: number }> {
  const page = Math.max(1, f.page ?? 1);
  const where: Record<string, unknown> = {};
  if (f.type && /^\d+$/.test(f.type)) where.type = parseInt(f.type, 10);
  const q = (f.q ?? "").trim();
  if (q) {
    if (/^\d+$/.test(q)) where.OR = [{ id: BigInt(q) }, { user: BigInt(q) }, { reference: BigInt(q) }];
    else where.detailsData = { contains: q };
  }

  const [news, total] = await Promise.all([
    prisma.news.findMany({
      where,
      // 2026-10-20：动态流全站改 (create_time,id) 倒序（时间口径见 queries.getNews 注释）
      orderBy: [{ createTime: "desc" }, { id: "desc" }],
      skip: (page - 1) * ADMIN_PAGESIZE,
      take: ADMIN_PAGESIZE,
    }),
    prisma.news.count({ where }),
  ]);
  const authors = await usersByIds(news.map((n) => N(n.user)));

  return {
    rows: news.map((n) => ({
      id: N(n.id),
      type: n.type,
      user: N(n.user),
      author: authors.get(N(n.user)) ?? null,
      expTime: N(n.expTime),
      ranked: n.ranked === BigInt(1),
      reference: N(n.reference),
      detailsData: n.detailsData,
      createTime: N(n.createTime),
    })),
    total,
    pageSize: ADMIN_PAGESIZE,
    page,
  };
}

// ---------- 操作日志 ----------

export interface AdminLogRow {
  id: number;
  user: number;
  author: UserBrief | null;
  action: string;
  target: string;
  targetId: number;
  detail: string;
  ip: string;
  createTime: number;
}

export async function getAdminLogs(f: {
  q?: string;
  action?: string;
  page?: number;
}): Promise<{ rows: AdminLogRow[]; total: number; pageSize: number; page: number }> {
  const page = Math.max(1, f.page ?? 1);
  const where: Record<string, unknown> = {};
  if (f.action) where.action = f.action;
  const q = (f.q ?? "").trim();
  if (q) {
    if (/^\d+$/.test(q)) where.OR = [{ user: BigInt(q) }, { targetId: BigInt(q) }];
    else where.detail = { contains: q };
  }

  const [logs, total] = await Promise.all([
    prisma.adminLog.findMany({
      where,
      orderBy: { id: "desc" },
      skip: (page - 1) * ADMIN_PAGESIZE,
      take: ADMIN_PAGESIZE,
    }),
    prisma.adminLog.count({ where }),
  ]);
  const authors = await usersByIds([...new Set(logs.map((l) => N(l.user)))]);

  return {
    rows: logs.map((l) => ({
      id: N(l.id),
      user: N(l.user),
      author: authors.get(N(l.user)) ?? null,
      action: l.action,
      target: l.target,
      targetId: N(l.targetId),
      detail: l.detail,
      ip: l.ip,
      createTime: N(l.createTime),
    })),
    total,
    pageSize: ADMIN_PAGESIZE,
    page,
  };
}

/** 日志页动作下拉选项 */
export async function getLogActions(): Promise<{ action: string; count: number }[]> {
  const rows = await prisma.adminLog.groupBy({ by: ["action"], _count: { _all: true } });
  return rows.map((r) => ({ action: r.action, count: r._count._all })).sort((a, b) => b.count - a.count);
}

// ---------- 下拉选项数据 ----------

export async function getAreaOptions(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<{ area: string }[]>(
    `SELECT DISTINCT area FROM user WHERE area <> '' ORDER BY area`
  );
  return rows.map((r) => r.area);
}

// ---------- 首页信息流（仪表盘右侧栏） ----------

export async function getLatestUsers(limit = 8): Promise<AdminUserRow[]> {
  const users = await prisma.user.findMany({ orderBy: { id: "desc" }, take: limit });
  const ids = users.map((u) => u.id);
  const [auths, scores] = await Promise.all([
    prisma.userAuth.findMany({ where: { id: { in: ids } }, select: { id: true, username: true, role: true } }),
    prisma.userScores.findMany({ where: { id: { in: ids } } }),
  ]);
  const aMap = new Map(auths.map((a) => [N(a.id), a]));
  const sMap = new Map(scores.map((s) => [N(s.id), s]));
  const kingTh = await getThunderKingThreshold(); // 2026-11-06 总司令=动态阈值档
  const rows: AdminUserRow[] = [];
  for (const u of users) {
    const id = N(u.id);
    const sumTime = N(sMap.get(id)?.sumTime);
    const expTime = N(sMap.get(id)?.expTime);
    rows.push({
      id,
      chineseName: u.chineseName,
      englishName: u.englishName,
      sex: u.sex,
      username: aMap.get(id)?.username ?? "",
      area: u.area,
      status: u.status,
      role: aMap.get(id)?.role ?? 0,
      createTime: N(u.createTime),
      lastLoginTime: N(u.lastLoginTime),
      banUntil: N(u.banUntil),
      rankBanUntil: N(u.rankBanUntil),
      lowTrustUntil: N(u.lowTrustUntil),
      title: await assessTitle(expTime, kingTh),
      sumTime,
      videos: 0,
      trusted: u.trusted,
    });
  }
  return rows;
}

export async function getLatestVideosBrief(
  limit = 8
): Promise<(AdminVideoRow & { authorName: string })[]> {
  const ids = await prisma.video.findMany({ orderBy: { id: "desc" }, take: limit, select: { id: true } });
  // fillVideos 已带上 authorTitle（2026-10-28 上传者批量查询升级 usersWithTitles）
  const rows = await fillVideos(ids.map((r) => N(r.id)));
  return rows.map((r) => ({
    ...r,
    authorName: r.author?.chineseName ?? `#${r.user}`,
  }));
}

// ---------- 站内信广播历史 ----------

export interface BroadcastRow {
  content: string;
  /** 接收人玩家 ID（2026-11-18 张老师要求：列语义从「发送人」改「接收人」——
   *  单发系统通知（from_user=0）= 实际收件玩家；全站广播恒 0（显示「全站玩家」） */
  toUser: number;
  /** 接收人简要资料（单发系统通知填充；全站广播为 null） */
  recipient: UserBrief | null;
  receivers: number;
  readCount: number;
  createTime: number;
}

/** 系统消息记录（2026-11-18 张老师要求改版，原「历史广播」）：is_system=1 全量分页——
 *  单发系统通知（审核结果/每日一星/低信任通知等，from_user=0、一人一行）逐行展示，
 *  接收人=to_user 本人；全站广播（message.broadcast 逐玩家落行）按「内容+发送人+时间」
 *  聚合成一行（否则 3 万玩家 = 3 万行刷屏），接收人列显示「全站玩家」。
 *  后台标准翻页 = AdminPager（每页 ADMIN_PAGESIZE 条）。 */
export async function getBroadcastHistory(
  page: number,
  pageSize: number = ADMIN_PAGESIZE
): Promise<{ rows: BroadcastRow[]; total: number }> {
  const base = `SELECT content, from_user, COUNT(*) c, SUM(is_read = 1) read_c,
       MIN(create_time) t, MIN(to_user) min_to, MAX(to_user) max_to
     FROM message WHERE is_system = 1
     GROUP BY content, from_user, create_time`;
  const [rows, countRows] = await Promise.all([
    prisma.$queryRawUnsafe<
      { content: string; from_user: bigint; c: bigint; read_c: bigint; t: bigint; min_to: bigint; max_to: bigint }[]
    >(`${base} ORDER BY t DESC LIMIT ? OFFSET ?`, pageSize, (page - 1) * pageSize),
    prisma.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) c FROM (${base}) agg`),
  ]);
  // 广播判定：同一（内容+发送人+秒）落了多个不同收件人 = 广播聚合行；
  // 单发通知一组恒一人（min_to = max_to = 收件人 ID）。
  const isBroadcast = (r: { c: bigint; min_to: bigint; max_to: bigint }) => N(r.c) > 1 && r.min_to !== r.max_to;
  const people = await usersByIds([
    ...new Set(rows.filter((r) => !isBroadcast(r)).map((r) => N(r.min_to))),
  ]);
  return {
    rows: rows.map((r) => {
      const bc = isBroadcast(r);
      const to = bc ? 0 : N(r.min_to);
      return {
        content: r.content,
        toUser: to,
        recipient: bc ? null : (people.get(to) ?? null),
        receivers: N(r.c),
        readCount: N(r.read_c),
        createTime: N(r.t),
      };
    }),
    total: N(countRows[0]?.c),
  };
}

/** 站内信总览 */
export async function getMessageStats(): Promise<{ total: number; unread: number; system: number; today: number }> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const since = BigInt(Math.floor(today.getTime() / 1000));
  const [total, unread, system, todayCount] = await Promise.all([
    prisma.message.count(),
    prisma.message.count({ where: { isRead: false } }),
    prisma.message.count({ where: { isSystem: true } }),
    prisma.message.count({ where: { createTime: { gte: since } } }),
  ]);
  return { total, unread, system, today: todayCount };
}

// （每日一星 getStarHistory 已于 2026-10-13 随功能下线移除）

/** 搜索玩家（后台通用）：按姓名 / 账号模糊匹配 */
export async function searchUsersBrief(q: string, limit = 10): Promise<{ id: number; name: string; username: string }[]> {
  const kw = q.trim();
  if (!kw) return [];
  const like = likeContains(kw);
  const rows = await prisma.$queryRawUnsafe<{ id: bigint; chinese_name: string; username: string }[]>(
    `SELECT u.id, u.chinese_name, COALESCE(a.username, '') username
     FROM user u LEFT JOIN user_auth a ON a.id = u.id
     WHERE u.chinese_name LIKE ? OR u.english_name LIKE ? OR a.username LIKE ?
     ORDER BY u.id DESC LIMIT ${limit}`,
    like,
    like,
    like
  );
  return rows.map((r) => ({ id: N(r.id), name: r.chinese_name, username: r.username }));
}

export { BBS_BOARDS, VIDEO_STATUS, type VideoLevel, type VideoLevel as VLevel };

// ---------- 头像审核（2026-09-24）----------

export interface AdminAvatarRow {
  id: number;
  user: number;
  author: UserBrief | null;
  /** 头像文件相对路径（/uploads/avatar/…） */
  filepath: string;
  status: number;
  /** AI 初审结论：pass = 判定合格，review = 存疑转人工 */
  verdict: string;
  /** AI 初审来源：ai / disabled / timeout / error（决定后台展示「AI 放行/存疑/超时/异常」） */
  source: string;
  /** AI 初审分类：ok / porn / politics / nonreal */
  category: string;
  reason: string;
  /** 上传前的头像值，管理员撤销自动放行时回滚用 */
  prevAvatar: string;
  reviewer: number;
  reviewerName: string;
  reviewTime: number;
  createTime: number;
}

/** 头像审核队列：待审按「最老在前」清理积压，已审按「最新在前」方便回溯 */
export async function getAvatarListAdmin(f: {
  status: number;
  page?: number;
}): Promise<{ rows: AdminAvatarRow[]; total: number; pageSize: number; page: number }> {
  const page = Math.max(1, f.page ?? 1);
  const where = { status: f.status };
  const [rows, total] = await Promise.all([
    prisma.avatarReview.findMany({
      where,
      orderBy: { id: f.status === AVATAR_REVIEW_STATUS.PENDING ? "asc" : "desc" },
      skip: (page - 1) * ADMIN_PAGESIZE,
      take: ADMIN_PAGESIZE,
    }),
    prisma.avatarReview.count({ where }),
  ]);

  const authors = await usersByIds(rows.map((r) => N(r.user)));
  const reviewerIds = [...new Set(rows.map((r) => N(r.reviewer)).filter((x) => x > 0))];
  const reviewers = await usersByIds(reviewerIds);

  return {
    rows: rows.map((r) => ({
      id: N(r.id),
      user: N(r.user),
      author: authors.get(N(r.user)) ?? null,
      filepath: r.filepath,
      status: r.status,
      verdict: r.verdict,
      source: r.source,
      category: r.category,
      reason: r.reason,
      prevAvatar: r.prevAvatar,
      reviewer: N(r.reviewer),
      reviewerName: N(r.reviewer) === 0 ? "" : (reviewers.get(N(r.reviewer))?.chineseName ?? ""),
      reviewTime: N(r.reviewTime),
      createTime: N(r.createTime),
    })),
    total,
    pageSize: ADMIN_PAGESIZE,
    page,
  };
}

/** 待审头像数（侧栏红点角标） */
export async function getAvatarPendingCount(): Promise<number> {
  return prisma.avatarReview.count({ where: { status: AVATAR_REVIEW_STATUS.PENDING } });
}

/** 头像审核概览：各状态计数 + AI 拦截分类分布 */
export async function getAvatarStats(): Promise<{
  pending: number;
  approved: number;
  rejected: number;
  /** 其中由 AI 直接放行、无人工参与的 */
  autoApproved: number;
  /** AI 判为需要关注的分类计数（porn / politics / nonreal） */
  categoryCounts: { category: string; count: number }[];
}> {
  const [pending, approved, rejected, autoApproved, grouped] = await Promise.all([
    prisma.avatarReview.count({ where: { status: AVATAR_REVIEW_STATUS.PENDING } }),
    prisma.avatarReview.count({ where: { status: AVATAR_REVIEW_STATUS.APPROVED } }),
    prisma.avatarReview.count({ where: { status: AVATAR_REVIEW_STATUS.REJECTED } }),
    // 只统计「当前仍处于通过状态」的自动放行，被人工驳回的不算
    prisma.avatarReview.count({
      where: { status: AVATAR_REVIEW_STATUS.APPROVED, reviewer: BigInt(0) },
    }),
    prisma.avatarReview.groupBy({
      by: ["category"],
      where: { category: { notIn: ["", "ok"] } },
      _count: { _all: true },
    }),
  ]);
  return {
    pending,
    approved,
    rejected,
    autoApproved,
    categoryCounts: grouped.map((g) => ({ category: g.category, count: g._count._all })),
  };
}
