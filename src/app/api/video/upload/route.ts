// 录像上传（移植 VideoController::actionUpload + logic/Video::upload + helpers/Parser）
// 流程：大小/格式校验 → md5 去重 → 解析(mvf|avf) → 版本/级别/模式/完成度/3BV 校验
//      → 签名注册校验 → 存文件 videos/Y/M/D/hash.ext → 事务写 video/video_info/video_stat

import { createHash } from "crypto";
import { sha256Head96, extractFinishedTime } from "@/lib/videofile";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { avfToRawvf } from "@/lib/avf";
import { mvfToRawvfBest } from "@/lib/mvf-best";
import { evfToRawvf } from "@/lib/evf";
import { rmvToRawvf } from "@/lib/rmv";
import { formatRawvf, checkProgramVersion } from "@/lib/rawvf";
import { judgeVideoOutcome } from "@/lib/videowin";
import { applyFlags } from "@/lib/videoflags";
import { replayEvents } from "@/lib/videoradar";
import { ONLINE_PROGRAM_MARKER } from "@/lib/avfwrite";
import { RANKED_SOFTWARE } from "@/lib/evfwrite";
import { evfSignature } from "@/core/src/lib/evf-sign";
import { addTourEvent, TOUR_EVENT_SCORE, matchTourByRace, ensureTourEntry, bumpTourRankRev } from "@/lib/tournament";
import { ensureVideoTriage } from "@/lib/videometrics";
import { LEVEL_MIN_3BV, VIDEO_STATUS, UNREACHABLE_3BV, type VideoLevel } from "@/lib/config";
import { getUser3bvCollection } from "@/lib/queries";
import { checkSensitive, logSensitiveHit, sensitiveRejectMessage } from "@/lib/sensitive";
import { userTitleSnapshot } from "@/lib/queries";
import { isMaintenanceOn, maintenanceReject } from "@/lib/maintenance";
import { getRankPenalty, countRecentUploads, LOW_TRUST_UPLOAD_LIMIT } from "@/core/src/lib/anticheat";
import { countWeeklyUploads, weeklyUploadLimit, sumDonateCents } from "@/core/src/lib/anticheat";
import { checkFeedRecordEligible, checkRecordExempt } from "@/lib/record-exempt";

const VIDEOS_ROOT = path.join(process.cwd(), "videos");
const MAX_SIZE = 500 * 1024; // 旧版 plupload max_file_size: 500kb

function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request) {
  return uploadVideo(req);
}

export async function uploadVideo(
  req: Request,
  options?: {
    rankedInternal?: boolean;
    /** 排名局行为审计（调用方已重放事件流）：本局决策点击数与盲区点击数，
     *  透传给分拣做盲区率触发器（<10% 需核定，张老师 2026-10-27 指令） */
    audit?: { clicks: number; blindClicks: number };
    /** 用户侧 API（2026-11-12 元扫雷上传）：调用方已通过 Bearer token 鉴权并
     *  完成 scope 校验，直接注入 uid，跳过 cookie session（身份从 token 推导，
     *  不收客户端自报的 userId——防伪造） */
    authUid?: number;
    /** 来源合作方（api_key.id，2026-11-12）：写入 video.from_site，
     *  详情页显示「来自XX」小图标；站内网页上传不传（NULL=原生上传） */
    fromSite?: number;
  }
) {
  if (await isMaintenanceOn()) return maintenanceReject() as unknown as NextResponse;
  // 认证：token 版（用户侧 API）注入 authUid；否则走站内 cookie session
  const session =
    options?.authUid !== undefined ? { uid: options.authUid } : await getSession();
  if (!session) return fail("请先登录", 401);

  // 封禁拦截（2026-10-27）：低信任口径已不计入封禁账号（口径见 lib/lowtrust.ts），
  // 这里补上真正的闸——否则持旧会话的被封玩家仍能上传且逃过「低信任→全量人工审核」
  const me = await prisma.user.findUnique({ where: { id: BigInt(session.uid) }, select: { status: true } });
  if (me?.status === -1) return fail("账号已被封禁，无法上传录像", 403);

  // 低信任上传限速（2026-10-27 反作弊）：标记未到期用户 24h 滚动窗口内 ≤5 个录像。
  // 排在格式校验前，伪造请求也吃同一限额。
  const penalty = await getRankPenalty(session.uid);
  if (penalty.lowTrust) {
    const recent = await countRecentUploads(session.uid);
    if (recent >= LOW_TRUST_UPLOAD_LIMIT) {
      return fail(`低信任用户 24 小时内最多上传 ${LOW_TRUST_UPLOAD_LIMIT} 个录像`, 429);
    }
  }

  // 每周上传上限（2026-11-02 张老师定，12:36 二改）：默认每 7 天 100 盘（滚动窗口），
  // 赞助每 1 元 +20（2000 封顶）。排名局服务端自动入库（rankedInternal）不占额度
  // 也不计数（countWeeklyUploads 已排除 RANKED_SOFTWARE）——排名玩法是本站核心业务，
  // 不被上传闸误伤。
  // ⚠️ 闸口后移到解析/校验之后（2026-11-17 张老师定破纪录豁免）：超限录像要按
  // 本盘 time/3bvs/stnb 判定是否破（个人/全站）纪录再决定放行，必须拿到 parsed
  // 才能算。低信任 24h≤5 闸不豁免，仍留在上方。
  let file: File | null;
  try {
    const form = await req.formData();
    file = form.get("file") as File | null;
  } catch {
    return fail("请求格式错误");
  }
  if (!file || typeof file.arrayBuffer !== "function") return fail("请选择要上传的录像文件");

  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > MAX_SIZE) return fail("文件大小不能超过 500KB");

  const ext = path.extname(file.name ?? "").slice(1).toLowerCase();
  if (ext !== "mvf" && ext !== "avf" && ext !== "evf" && ext !== "rmv")
    return fail("只支持 mvf / avf / evf / rmv 格式的录像");

  // md5 去重（移植 Video::hashExists）；sha256 前 96 位第二指纹随行落库（2026-12-03）
  const hash = createHash("md5").update(buf).digest("hex");
  const hash2 = sha256Head96(buf);
  const dup = await prisma.video.findFirst({ where: { hash }, select: { id: true } });
  if (dup) return fail("此录像已被上传过");

  // 解析（移植 Parser::parse 的全部校验分支）
  let lines: string[] | null = null;
  try {
    // mvf 走择优口径（mvf-best.ts：按下优先判胜即用，非胜时松开优先救场）
    lines =
      ext === "avf"
        ? avfToRawvf(buf)
        : ext === "evf"
          ? evfToRawvf(buf) // evf（元扫雷）：转换器内部完成 16px 口径折算与非标准码消歧
          : ext === "rmv"
            ? rmvToRawvf(buf) // rmv（Viennasweeper，2026-11-07 恢复；版本闸 4.0.0 在 checkProgramVersion）
            : (mvfToRawvfBest(buf)?.lines ?? null);
  } catch {
    return fail("录像文件解析失败");
  }
  if (!lines) return fail("录像文件解析失败");
  const parsed = formatRawvf(lines);

  if (parsed.version === "<=0.96") return fail("软件版本过低");
  // 最低软件版本（2026-10-24 张老师定稿）：Arbiter 0.52.3（avf 头版本字节只到 0.52，系列内全放）、
  // 元扫雷 3.3.4（evf Software 自报全版本号，精确比较）；低于即拦，共享检查在 rawvf.checkProgramVersion
  const tooOld = checkProgramVersion(parsed.program, parsed.version);
  if (tooOld) return fail(tooOld);
  /* 在线玩生成的录像拒绝上传（2026-10-14 五期）：avfwrite 在 Program 字段写入
     ONLINE_PROGRAM_MARKER 标识，命中即拒——在线玩是纯前端娱乐局，成绩不入排行 */
  if (parsed.program.includes(ONLINE_PROGRAM_MARKER)) {
    return fail("在线玩的录像不能上传（成绩不计入排行）");
  }
  // 排名模式 EVF 只经专用入口生成后内部调用本函数；普通文件上传不能冒充该来源。
  if (parsed.program === RANKED_SOFTWARE && !options?.rankedInternal) {
    return fail("在线排行模式录像只允许服务器生成，不允许手动上传");
  }
  if (!(parsed.level in LEVEL_MIN_3BV)) return fail("只支持初级/中级/高级录像");
  if (parsed.mode !== "classic") return fail("只支持经典模式录像");
  /* 手机录像拒传（2026-10-27 张老师定；2026-11-16 收窄豁免）：手机端触屏录像整个
     事件流只有点击（tap）没有任何 mv 鼠标移动事件（电脑盘只要鼠标动过三种格式
     必发 mv：avf/evf 事件码直映射、mvf 坐标变化即发；全站 30.8 万盘抽样 9,195 盘
     零 mv=0 误报）。3BV=1 豁免（2026-11-16 张老师定）：一击 flood 即胜的盘物理上
     不可能产生 mv——鼠标从启动格到唯一可点格之间没有一次 move 也是合法 PC 局，
     触屏与 PC 在此形态下事件流同构，mv 判据失效；豁免后低于初级下限 2 自动落
     noRecord=1（成绩划线、不入排行/纪录/收集），不影响排行公平性。其余 3BV 照常校验 */
  if ((parsed.bbbv ?? 0) !== 1 && !parsed.events.some((l) => /^[-\d.]+ mv /.test(l))) {
    return fail("不能上传手机录像");
  }
  /* 完成度校验（2026-10-15 张老师要求：只有完成的录像才能上传，堵败局/半截局漏网）：
     MVF 头部自带 Solved3BV，沿用旧版比较；AVF 无该字段（parsed.solved3bv 为 null，
     旧版此分支直接放行——败局正是从这里漏进来的），改为事件流模拟判定胜负。
     排行局（rankedInternal + RANKED_SOFTWARE）跳过模拟：胜负已由权威服务判定、
     只有 won=true 才走到这里；且 gestureReset/断线 resume 清手势位不进事件流，
     事件流重放与服务端真实执行会分叉，模拟复判必然误杀
     （2026-11-04 #35598 实证：真实胜局被两条语义重放同时判 loss） */
  if (parsed.solved3bv !== null) {
    if (parsed.solved3bv < (parsed.bbbv ?? 0)) return fail("该录像尚未完成");
  } else if (!(options?.rankedInternal && parsed.program === RANKED_SOFTWARE)) {
    const outcome = judgeVideoOutcome(parsed);
    if (outcome === "loss") return fail("该录像未完成（踩雷败局不能上传）");
    if (outcome === "incomplete") return fail("该录像未完成");
  }
  const level = parsed.level as VideoLevel;
  /* 运气盘改口径（2026-11-02 张老师定）：低于级别下限（初 2/中 30/高 100）不再拒收，
     改打 video_info.no_record=1——允许上传但所有成绩划掉、不入排行/纪录/聚合/本BV标记，
     录像本体照常展示。历史录像不受追溯（库内标记制，非现算） */
  const noRecord = (parsed.bbbv ?? 0) < LEVEL_MIN_3BV[level];

  /* 对局完成时刻（2026-12-03 张老师需求）：只读文件头，拿不到为 null（不杜撰）。
     排名局 EVF 的头时间戳＝权威 overAt（服务器时钟），同样走这里。 */
  const finishedTime = extractFinishedTime(buf, ext, parsed.timeMs);

  /* 比赛自动分拣（2026-11-13 二期张老师定）：录像标识包含「进行中比赛」的标识
     （competition.code，6 位随机码）→ 自动挂接该比赛。任何上传通道通用
     （站内在线局保存时标识自动附加、外部软件玩家可把标识写进署名自行参加）。
     只认进行中（start≤now<end）的比赛；标识不存在于任何进行中比赛 → 不挂接。
     2026-11-18 改走 matchTourByRace 统一判据：race 精确优先（EVF 内嵌标识，
     与开源网导入线同源），退签名末尾=code（原 includes 误绑面大：签名中间含
     标识字样的盘会挂错）；两路都不中 → 不挂接 */
  let compAttach: { id: bigint; code: string } | null = null;
  try {
    // 第 4 参传录像软件名（2026-12-12 张老师需求）：比赛设了「支持客户端」名单时，
    // 不在列的客户端即使窗内+标识匹配成功也不挂接（不计分、不吃参赛上传豁免）；
    // 第 5 参传收录级别（2026-12-31）：级别不在比赛 include_levels 内同样不挂接
    const compId = await matchTourByRace(parsed.race, parsed.player, Math.floor(Date.now() / 1000), parsed.program, level);
    if (compId) {
      const a = await prisma.tournament.findUnique({
        where: { id: BigInt(compId) },
        select: { id: true, code: true },
      });
      if (a?.code) compAttach = { id: a.id, code: a.code };
    }
  } catch { /* 匹配失败不阻断上传 */ }

  /* 封面含旗串（2026-10-31 张老师需求：封面显示玩家标过的雷，F/X 等长编码进
     board）：重放事件流取终态旗位（flop 状态机，单盘 ~2.4ms）。NF 局旗位图
     全零、FL 局错旗也如实编码；重放抛错回退纯雷位串（封面功能降级不阻塞上传） */
  let boardWithFlags = parsed.board;
  try {
    boardWithFlags = applyFlags(parsed.board, replayEvents(parsed).flagged);
  } catch {
    /* 保持纯雷位串 */
  }

  // 录像标识文字会公开展示在录像页，并写入 user_sig。命中则不注册签名、不落文件
  const sigHit = checkSensitive(parsed.player);
  if (!sigHit.ok) {
    logSensitiveHit("video.signature", session.uid, sigHit);
    return fail(sensitiveRejectMessage(sigHit, "上传"));
  }
  /* 比赛标识（2026-11-14 张老师需求）：evf race_identifier / rmv token 段提取，
     详情页「比赛 xxx」公开展示——与签名同过前置词库（命中拒绝上传）。
     绝大多数录像无此字段（空串），命中率为 0 不增心智负担 */
  if (parsed.race) {
    const raceHit = checkSensitive(parsed.race);
    if (!raceHit.ok) {
      logSensitiveHit("video.race", session.uid, raceHit);
      return fail(sensitiveRejectMessage(raceHit, "上传"));
    }
  }

  // 签名注册（移植 UserSig::register：已存在则必须是本人）
  const sig = await prisma.userSig.findFirst({ where: { signature: parsed.player } });
  if (sig && Number(sig.user) !== session.uid) return fail("该录像标示已被他人注册");

  /* 每周上传上限闸（后移至此：破纪录豁免要用本盘 parsed 成绩；2026-11-17 张老师定）：
     超限录像先判「是否破本人当前排行纪录（time/3bvs/stnb 任一，FL/NF 分池）」，
     破了就放行，否则原样 429。只对比个人纪录，不做全站对比、不含 BV 级 PB
     （2026-11-18 张老师定稿）。运气盘（noRecord=1，3BV 低于级别下限）不进纪录链，不豁免。
     参赛录像豁免（2026-11-22 张老师定）：比赛标识匹配且在有效期内的录像不受上传
     数量限制——上方 matchTourByRace 三路命中（race=未过期个人会话且上传时刻在
     个人窗口内 / race=进行中比赛 code / 签名末尾=code，均自带起止有效期判定，
     2026-12-12 起还须录像客户端在该比赛「支持客户端」名单内）
     即 compAttach 非空即豁免；匹配失败（null）照常吃闸，保守不放开。参赛录像
     既免拦截也不计数（countWeeklyUploads 已排除 competition_id 非空行，
     2026-11-22 与排名局同口径），竞赛期批量上传不吃正常额度。
     排名局（rankedInternal）本就不占额度，跳过闸。低信任 24h≤5 闸不豁免，在上方。 */
  const donateCents = await sumDonateCents(session.uid);
  const weeklyLimit = weeklyUploadLimit(donateCents);
  const used = await countWeeklyUploads(session.uid);
  if (!options?.rankedInternal && !compAttach && used >= weeklyLimit) {
    const exemption = noRecord
      ? { exempt: false, personal: [] as string[] }
      : await checkRecordExempt(session.uid, level, parsed.noflag, parsed.bbbv ?? 0, parsed.timeMs);
    if (!exemption.exempt) {
      console.warn(`[upload-limit] uid=${session.uid} 近 7 天上传达上限 ${weeklyLimit}，已拦截`);
      return NextResponse.json(
        { error: "您最近 7 天还能上传的录像额度已用完，请明天再试", remaining: 0 },
        { status: 429 }
      );
    }
    console.warn(
      `[upload-limit] uid=${session.uid} 额度已满但破个人纪录豁免放行（${exemption.personal.join("/") || "-"}）`
    );
  }

  /* 首页发现流「纪录盘保位」预标记（2026-11-25 张老师定）：待审破纪录盘与已审一样
     不占 (用户,级别) 3 盘配额。判据按「若此刻立即过审会刷新 user_scores(_nf) 的
     time/3bvs 指针」算（与 review.ts:userScoresOnInsert 严格同源，不含 STNB——
     纪录盘保位本来只看 12 个 *_video 指针），落 record_pending=1，过审后随 status
     变化自动失效、由审核写入的真实指针接管。运气盘过审都不走成绩分支，恒 0。
     判定失败保守按非纪录盘（不白送保位名额）；多两次主键查询，开销可忽略。 */
  const recordPending =
    !noRecord &&
    (await checkFeedRecordEligible(session.uid, level, parsed.noflag, parsed.bbbv ?? 0, parsed.timeMs))
      ? 1
      : 0;

  // 存文件：videos/Y/M/D/hash.ext（旧版存 videos/Y/m/d/hash.avf，新版按真实扩展名）
  const now = new Date();
  const nowSec = BigInt(Math.floor(now.getTime() / 1000));
  const dir = `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()}`;
  const filepath = `/${dir}/${hash}.${ext}`;
  const absDir = path.join(VIDEOS_ROOT, dir);
  try {
    if (!existsSync(absDir)) mkdirSync(absDir, { recursive: true });
    writeFileSync(path.join(VIDEOS_ROOT, dir, `${hash}.${ext}`), buf);
  } catch {
    return fail("录像保存失败", 500);
  }

  // 本BV标记判定结果（事务内计算；提升到外层供响应透传——练习页标题行
  // 统计实时自增用，2026-10-28 21:45）。运气盘（noRecord）不参与：恒 0
  let firstBv = 0;
  let pbBv = 0;
  /* 破本BV最好成绩时的旧纪录（毫秒；pbBv=1 时有效）——上传页气泡文案
     「xx.xxx -> yy.yyy」与排名局金气泡同款（2026-11-10 张老师需求） */
  let pbPrev = 0;
  let videoId = 0;
  /* 庆祝信息（2026-11-10 张老师需求）：上传页也要弹排行模式那种庆祝气泡——
     新收集 BV / 打破本BV最好成绩，事务后补齐墙数据随响应下发（见函数尾） */
  let celebrate: {
    newBv: number;
    wall: { values: number[]; collected: number[] } | null;
    progress: number;
    total: number;
  } | null = null;
  try {
    await prisma.$transaction(async (tx) => {
      if (!sig) {
        await tx.userSig.create({
          data: { user: BigInt(session.uid), signature: parsed.player, createTime: nowSec },
        });
      }
      // 2026-10-17 称号快照制：上传时刻作者高级成绩 + 是否在榜，内嵌 video 行
      const snap = await userTitleSnapshot(session.uid, tx);
      // 本BV标记（2026-10-28 张老师需求，口径与 scripts/backfill-bv-marks.sql 完全同源）：
      // first_bv=本玩家首次完成本 BV（同 user+level+board_3bv 此前无 status<>0 录像）；
      // pb_bv=打破本BV最好成绩（同池已有且本盘严格更快；首盘无旧纪录可破只记 first_bv）。
      // 运气盘（noRecord）跳过判定与查询——不入收集/PB 体系（2026-11-02）
      if (!noRecord) {
        const prevAgg = await tx.$queryRaw<{ c: bigint; mt: number | null }[]>`
          SELECT COUNT(*) AS c, MIN(vi.real_time) AS mt
          FROM video v
          JOIN video_info vi ON vi.id = v.id
          WHERE v.\`user\` = ${BigInt(session.uid)}
            AND v.level = ${level}
            AND vi.board_3bv = ${parsed.bbbv ?? 0}
            AND v.status <> ${VIDEO_STATUS.BANNED}`;
        const prevCount = Number(prevAgg[0]?.c ?? 0);
        const prevBest = prevAgg[0]?.mt ?? null;
        firstBv = prevCount === 0 ? 1 : 0;
        pbBv =
          prevCount > 0 && prevBest !== null && parsed.timeMs > 0 && parsed.timeMs < prevBest ? 1 : 0;
        pbPrev = pbBv === 1 ? (prevBest ?? 0) : 0;
      }
      const video = await tx.video.create({
        data: {
          level,
          user: BigInt(session.uid),
          hash,
          hash2,
          status: VIDEO_STATUS.NORMAL,
          expTime: BigInt(snap.expTime),
          ranked: snap.ranked ? BigInt(1) : BigInt(0),
          firstBv,
          pbBv,
          recordPending,
          // 来源合作方标记（2026-11-12 元扫雷上传）：from_site=api_key.id，
          // 详情页「来自XX」；from_id 不写（那是外站同步的幂等键，NULL 不参与唯一约束）
          ...(options?.fromSite ? { fromSite: BigInt(options.fromSite) } : {}),
          // 比赛自动分拣（2026-11-13 二期）：标识命中进行中比赛 → 挂接
          ...(compAttach ? { tournamentId: compAttach.id } : {}),
          createTime: nowSec,
          updateTime: nowSec,
        },
      });
      await tx.videoInfo.create({
        data: {
          id: video.id,
          filepath,
          signature: parsed.player,
          software: parsed.program,
          version: parsed.version,
          noflag: parsed.noflag,
          board: boardWithFlags,
          board3bv: parsed.bbbv ?? 0,
          realTime: parsed.timeMs,
          // 运气盘标记（2026-11-02 张老师定）：低于级别 3BV 下限允许上传但不记成绩
          noRecord,
          // 对局完成时刻（2026-12-03 张老师需求）：文件头提取，头不携带（AVF 等）为 null
          finishedTime: finishedTime === null ? undefined : BigInt(finishedTime),
          // 排名局录像签名（2026-10-27 张老师要求）：对实际存储字节算 HMAC 存库，
          // 之后分拣/巡检可随时比对——文件被篡改即验出。普通上传为 null
          ...(options?.rankedInternal
            ? { evfSig: evfSignature(buf) }
            : {}),
          // 比赛标识（2026-11-14 张老师需求）：文件内嵌赛事字段原样落库；无则不写（NULL）
          ...(parsed.race ? { race: parsed.race } : {}),
          createTime: nowSec,
          updateTime: nowSec,
        },
      });
      await tx.videoStat.create({
        data: { id: video.id, clicks: 0, downloads: 0, comments: 0, createTime: nowSec, updateTime: nowSec },
      });
      // 头条 gate 全站 3BV 极值落盘（2026-12-12 张老师定）：新录像在 status<>BANNED
      // 口径下突破该级别上下限时扩边，只扩不缩；与极值表共用同一份 3 行小表。
      // 保持者列（2026-12-18 张老师定「②BV 界限头条只允许严格更优」）：仅当本盘**严格**
      // 突破现行极值（min 更小 / max 更大）时才更新 holder 列为本盘 id——平极值
      // （如全网已有 1BV 再打 1BV）只刷新 update_time、不动 holder，头条不再生成。
      // MySQL 的 ON DUPLICATE KEY UPDATE 赋值自左向右求值、右侧列名取已更新值，
      // 故 holder 的 IF 判断必须写在 min_3bv/max_3bv 赋值**之前**（比较的是旧值）。
      // 口径注意：不按 LEVEL_MIN_3BV 钳、不跳运气盘，故取 parsed.bbbv 原值；
      // 待审上传即计入，保证头条 BV 极值行与新闻流可见性一致。
      await tx.$executeRaw`
        INSERT INTO headline_bv_extreme (level, min_3bv, max_3bv, min_holder_id, max_holder_id, update_time)
        VALUES (${level}, ${parsed.bbbv ?? 0}, ${parsed.bbbv ?? 0}, ${video.id}, ${video.id}, ${nowSec})
        ON DUPLICATE KEY UPDATE
          min_holder_id = IF(VALUES(min_3bv) < min_3bv, VALUES(min_holder_id), min_holder_id),
          max_holder_id = IF(VALUES(max_3bv) > max_3bv, VALUES(max_holder_id), max_holder_id),
          min_3bv = LEAST(min_3bv, VALUES(min_3bv)),
          max_3bv = GREATEST(max_3bv, VALUES(max_3bv)),
          update_time = VALUES(update_time)
      `;
      // user_stat 录像计数（2026-10-26 补）：上传即 status=10 待审，按前台可见性
      // 口径（status<>0 计数）立即 +1；后续审核通过/屏蔽由 review.ts 按差值调整
      await tx.userStat.upsert({
        where: { id: BigInt(session.uid) },
        create: { id: BigInt(session.uid), createTime: nowSec, updateTime: nowSec, ...(level === "beg" ? { begVideos: 1 } : level === "int" ? { intVideos: 1 } : { expVideos: 1 }) },
        update: {
          ...(level === "beg"
            ? { begVideos: { increment: 1 } }
            : level === "int"
              ? { intVideos: { increment: 1 } }
              : { expVideos: { increment: 1 } }),
          updateTime: nowSec,
        },
      });
      videoId = Number(video.id);
    });
  } catch {
    return fail("录像保存失败", 500);
  }

  // 比赛挂接成功 → 「玩家更新成绩」动态（2026-11-13 二期：详情页动态板块）。
  // 挂接前先 ensureTourEntry（2026-11-22 张老师定「有成绩就该有报名记录」）：
  // · 窗口赛（race 命中个人会话）＝点开始比赛时就该报上名，补报名动态取窗口
  //   start_time——race 分支只可能命中窗口会话（个人标识每人不同，不会撞 code）；
  // · 统一计时赛（code/签名后缀命中）＝首盘挂接即视为报名，补写报名动态与成绩
  //   动态同秒、id 更小 → 详情页动态「先报名、再成绩」，个人动态 58 同序。
  if (compAttach) {
    let windowStartSec: number | undefined;
    if (parsed.race) {
      const sess = await prisma.tournamentWindowSession.findUnique({
        where: { race: parsed.race },
        select: { tournamentId: true, startTime: true },
      });
      if (sess && Number(sess.tournamentId) === Number(compAttach.id)) {
        windowStartSec = Number(sess.startTime);
      }
    }
    await ensureTourEntry(Number(compAttach.id), session.uid, { windowStartSec });
    await addTourEvent(Number(compAttach.id), TOUR_EVENT_SCORE, session.uid);
    // 名次快照打脏（2026-11-28）：待审盘也计入比赛录像集合（status<>0），新盘即改名次
    await bumpTourRankRev(compAttach.id);
  }

  // 自动分拣后置钩子（2026-10-19 方案 v2）：事务提交后异步跑触发器组，
  // 写 auto_flag（免核定/需核定）+ auto_reason（位码）。只打标不动 status——
  // 通过永远由管理员手动执行（免核定池批量一键过 / 需核定逐条手审）。
  if (videoId > 0) {
    const triageExtra =
      options?.audit || options?.rankedInternal
        ? {
            ...(options?.audit ? { auditClicks: options.audit.clicks, auditBlindClicks: options.audit.blindClicks } : {}),
            // 在线排行模式录像一律转手审（2026-10-27 张老师指令）：显式带上来源标记，
            // 分拣侧与库内 software/evf_sig 双保险（见 lib/video-triage.ts bit16）
            ...(options?.rankedInternal ? { ranked: true } : {}),
          }
        : undefined;
    try {
      after(() => ensureVideoTriage(videoId, triageExtra));
    } catch {
      void ensureVideoTriage(videoId, triageExtra);
    }
    // 2026-12-15 P0：video_feed_quota 物化层退役（窗口计数取代全量计数），
    // 上传无需再标脏——发现流总数缓存随 300s TTL / 审核收口即时重建。
  }
  // 剩余额度（回传给上传页实时刷新）：countWeeklyUploads 此刻已含刚落的这条
  const remaining = Math.max(0, weeklyLimit - (await countWeeklyUploads(session.uid)));

  // 庆祝信息补齐（2026-11-10 张老师需求）：新收集 BV 时事务后取收集墙数据
  //（此刻本盘已入库且 status<>0，getUser3bvCollection 的收集口径必然包含它——
  //  不用手工并集；progress/total 口径与排名局核查路由完全同源：区间钳
  //  LEVEL_MIN、剔除数学不可达值）。pbBv=1（破本BV最好成绩）无附加数据，前端
  //  拿 firstBv/pbBv 即可组文案。仅普通上传通道下发（排名局内部入库不走 UI）
  if (videoId > 0 && !noRecord && firstBv === 1) {
    try {
      const collection = await getUser3bvCollection(session.uid);
      const collected = collection[level];
      const range = await prisma.level3bvRange.findUnique({ where: { level } });
      if (range) {
        const lo = Math.max(range.min3bv, LEVEL_MIN_3BV[level]);
        const hi = range.max3bv;
        const deadSet = new Set(UNREACHABLE_3BV[level] ?? []);
        const values: number[] = [];
        for (let v = lo; v <= hi; v++) if (!deadSet.has(v)) values.push(v);
        const total = values.length;
        let progress = 0;
        const collectedArr: number[] = [];
        for (const [bv] of collected) {
          if (bv >= lo && bv <= hi && !deadSet.has(bv)) {
            progress++;
            collectedArr.push(bv);
          }
        }
        celebrate = { newBv: parsed.bbbv ?? 0, wall: { values, collected: collectedArr }, progress, total };
      }
    } catch {
      celebrate = null; // 墙数据失败不阻塞上传——前端退化为纯文本气泡
    }
  }

  // noRecord 透传（2026-11-02）：运气盘上传成功但成绩划线，前端可提示
  // videoId（2026-12-13）：回传新录像 id，客户端插件按 /video/<id> 直开录像页
  // （去重命中已有录像时也是该录像的 id；极端异常 videoId=0，客户端自行回落）
  return NextResponse.json({ ok: true, videoId, firstBv, pbBv, pbPrev, noRecord, remaining, celebrate });
}
