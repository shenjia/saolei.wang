// 录像文件统一读取（本地 videos/ 命中直接回流；未命中时按 VIDEO_FALLBACK_ORIGIN
// 反代主站同名文件兜底——开发环境不带 55 万录像文件，靠主站播放/下载）。
// 主站域名写在 .env 的 VIDEO_FALLBACK_ORIGIN（生产切换主域时配 https://saolei.wang）。
// 用服务端反代而非 302：客户端 fetch 跨域重定向会被 CORS 拦截，反代对
// fetch / flop iframe / 下载三种消费方都透明。

import { createReadStream, existsSync, statSync } from "fs";
import path from "path";
import { createHash } from "crypto";
import { Readable } from "stream";

export const VIDEOS_ROOT = path.join(process.cwd(), "videos");

/**
 * 文件第二指纹（2026-12-03 张老师需求）：sha256 hex 的前 96 位 = 前 24 个 hex 字符。
 * （2026-12-07 张老师定「改成前 96 位」——与开源扫雷网口径对齐；原为末 24 位，存量已全量重算）
 * 与 hash（MD5）成对落库（video.hash2），对外经 /api/public/v1/* 的 hash2 字段公开。
 * 上传/同步/修补各写入点必须与 MD5 同一缓冲区同事务计算写入，保证两个指纹同源。
 */
export function sha256Head96(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").slice(0, 24);
}

/** 主站兜底源（如 https://saolei.wang），未配置则本地缺失时直接 404 */
export const VIDEO_FALLBACK_ORIGIN = (process.env.VIDEO_FALLBACK_ORIGIN || "").replace(/\/+$/, "");

/** 解析本地文件路径（带目录穿越防护）；不存在返回 null */
export function localVideoPath(relPath: string): string | null {
  const full = path.resolve(VIDEOS_ROOT, "." + relPath);
  if (!full.startsWith(VIDEOS_ROOT + path.sep) || !existsSync(full) || !statSync(full).isFile()) {
    return null;
  }
  return full;
}

/**
 * 打开录像文件流：本地命中 → 磁盘流；未命中且配置了兜底源 → 反代主站。
 * 返回 null 表示本地没有且无兜底（或兜底拉取失败），调用方回 404。
 */
export async function openVideoStream(
  relPath: string
): Promise<{ stream: ReadableStream; size: number | null } | null> {
  const local = localVideoPath(relPath);
  if (local) {
    return {
      stream: Readable.toWeb(createReadStream(local)) as ReadableStream,
      size: statSync(local).size,
    };
  }
  if (!VIDEO_FALLBACK_ORIGIN) return null;
  try {
    const res = await fetch(`${VIDEO_FALLBACK_ORIGIN}/videos${relPath}`, {
      cache: "no-store",
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok || !res.body) return null;
    return { stream: res.body, size: Number(res.headers.get("content-length")) || null };
  } catch {
    return null; // 主站超时/网络故障 → 按 404 处理，前端已有失败气泡提示
  }
}

/* ---- 录像完成时间（2026-12-03 张老师需求：全量落库，上传时自动提取） ----
 *
 * 口径：完成时间 = 文件头记录的「开局墙钟时刻」+ 本局用时（real_time）。
 * 只读文件头前 ~300 字节，不解析事件流；拿不到一律返回 null（不杜撰）。
 *
 * 各格式头部分布（生产库 2026-12-03 全量实测）：
 *   - EVF v0.4（元扫雷 / Saolei.wang，~5%）：头带 u64 微秒 start/end，直接取 end
 *   - MVF 0.97 / funny（Clone，~14%）：offset 74 起明文 月 日 年(int2LE) 时 分 秒
 *       · 2006/2007 版 offset 71；「lost head」版 offset 7；pre-0.97 无日期
 *   - RMV（Vienna，<0.1%）：明文 TIMESTAMP:<unix 秒>
 *   - AVF（Arbiter，~79%）：头「[玩家号|日.月.年.时:分:秒:万分秒|日.时:分:秒:万分秒|HS|B3BVT时间]」
 *       括号段第二段直接是**完成时刻**（无需加 real_time）。⚠️ 2026-12-21 张老师拿格式文档
 *       质疑后实测推翻旧判例：本地库抽样 300/301、生产 videos 抽样 100/100 均带时间戳——
 *       旧口径「全库 330,341 文件 100% 为空」（99a289d0）是当时探针的 bug，不是文件真没写
 * 时区：MVF 记录的是玩家本机墙钟且无时区信息，本站用户几乎全在 +08:00，
 *       统一按 Asia/Shanghai 解释；EVF/RMV 是绝对时刻，无时区歧义。
 * 合法性：结果必须满足 0 < finished <= 上传时刻 + 60min（时钟漂移容差），
 *         否则视为文件头不可信返回 null——绝不把非法值写进库。
 *         容差定 60min 的依据（本地 5.7 万 MVF 实测）：完成时刻晚于上传时刻的 3411 条里
 *         3045 条（89%）落在 5~60min——是玩家本机时钟与服务器钟差，数据本身可信；
 *         超 1h 的是年份错位 10 年（某批 Clone 写头 bug）/ 数月钟差，不可信。
 */
const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
/** 完成时刻允许晚于上传时刻的上限：玩家本机钟 vs 服务器钟差（见上方依据） */
const FINISHED_CLOCK_TOLERANCE_MS = 60 * 60 * 1000;
/** 完成时刻下限：2006-01-01T00:00:00+08:00 */
const FINISHED_MIN_MS = Date.UTC(2005, 11, 31, 16, 0, 0);

/** 把「+08:00 墙钟的年月日时分秒」转成 UTC epoch 毫秒（不依赖进程时区） */
function wallClockShanghai(y: number, mo: number, d: number, h: number, mi: number, s: number): number | null {
  if (!(y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h <= 23 && mi <= 59 && s <= 59)) {
    return null;
  }
  const t = Date.UTC(y, mo - 1, d, h, mi, s) - SHANGHAI_OFFSET_MS;
  return Number.isFinite(t) ? t : null;
}

function readMvfFinished(buf: Buffer): number | null {
  if (buf.length < 100) return null;
  let off = -1;
  if (buf[0] === 0x11 && buf[1] === 0x4d) {
    const yc = buf[27];
    if (yc === 0x35 || yc === 0x38) off = 74; // '5' → 0.97 / '8' → funny mode
    else if (yc === 0x36 || yc === 0x37) off = 71; // '6'/'7' → 2006/2007
  } else if (buf[0] === 0x00 && buf[1] === 0x00) {
    off = 7; // 丢了头部信息的 0.97
  }
  if (off < 0 || off + 9 > buf.length) return null;
  const mo = buf[off];
  const d = buf[off + 1];
  const y = buf.readUInt16BE(off + 2); // mvf.ts Reader.int2 = u8*256+u8，大端
  return wallClockShanghai(y, mo, d, buf[off + 4], buf[off + 5], buf[off + 6]);
}

function readEvfFinished(buf: Buffer): number | null {
  /* v0.4 头（与 evf.ts parseEvf 字段顺序逐一对齐，本地样本 diff_ms 与 rtime 实测吻合）：
     ver(1) summary(1) settings(1) h(1) w(1) mines(2) cell(1) mode(2) bbbv(2) rtime(4)
     → country(2) @16 → startTime(8) @18 → endTime(8) @26
     v0.1–v0.3 时间戳是字符串且仅「元*」/Vienna 来源可解析，站内客户端 v3 返回 null（同 parseLegacyTimestamps） */
  if (buf.length < 34 || buf[0] !== 4) return null;
  const endUs = buf.readBigUInt64BE(26);
  if (endUs === BigInt(0)) return null;
  const ms = Number(endUs / BigInt(1000));
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function readRmvFinished(buf: Buffer): number | null {
  // 玩家信息段明文「…#TIMESTAMP:<unix 秒>#」，前 600 字节内必有
  const head = buf.subarray(0, 600).toString("latin1");
  const m = /#TIMESTAMP:(\d{9,11})#/.exec(head);
  if (!m) return null;
  const s = Number(m[1]);
  return Number.isFinite(s) && s > 0 ? s * 1000 : null;
}

function readAvfFinished(buf: Buffer): number | null {
  /* AVF 头时间戳段（2026-12-21 修，张老师提供格式文档）：prestamp 变长到 '['，
     括号内「玩家号|日.月.年.时:分:秒:万分秒|日.时:分:秒:万分秒|HS|B{3BV}T{时间}」。
     第二段（日.时:分:秒:万分秒）＝完成时刻，只带「日」不带月/年——跨月局（开局上月、
     结束落下月初）必须滚月：完成日<开局日 → 月+1（12 月→次年 1 月）。
     2026-12-22 判例（张老师跨月审计）：210049 头「31.10.2021.23:59:03:4451|1.00:00:12:8801」
     按开局月直配得 2021-10-01（旧站同款系统性错月）；另部分 AVF 变体结束段后省略「|」
     直接接 B 段（139855「…:015B13T17.68」），旧正则要求结尾 \| 整体失配成 null。
     本机墙钟无时区信息，站内用户几乎全在 +08:00，统一按 Asia/Shanghai 解释（同 MVF 口径）。
     万分秒字段实测为「尾零省略」变长小数（按位数还原："015"=0.015s=15ms、"8801"=0.8801s；
     2026-12-22 全库扫描裁决：头内起止差 vs real_time，右补零吻合 253,258 vs 定点 /10 252,112）。
     ⚠️ evfwrite.ts 的 parseAvfTimestamp 把该字段当毫秒用（3364→3364s 的 1/10 误差），勿照抄。
     不定长搜索用完整正则（prestamp 二进制可能含 0x5b，但匹配不上完整模式不影响）。 */
  const head = buf.subarray(0, 600).toString("latin1");
  const m = /\[\d\|(\d{1,2})\.(\d{1,2})\.(\d{4})\.\d{1,2}:\d{2}:\d{2}:\d{1,6}\|(\d{1,2})\.(\d{1,2}):(\d{2}):(\d{2}):(\d{1,6})(?:\||B)/.exec(head);
  if (!m) return null;
  /* 分组：1=开局日 2=开局月 3=年 4=完成日 5=时 6=分 7=秒 8=万分秒（第一段是 日.月.年） */
  let mo = Number(m[2]), y = Number(m[3]);
  if (Number(m[4]) < Number(m[1])) {
    mo += 1;
    if (mo > 12) { mo = 1; y += 1; }
  }
  const base = wallClockShanghai(y, mo, Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7]));
  if (base === null) return null;
  const ms = base + Math.floor((Number(m[8]) * 1000) / Math.pow(10, m[8].length));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 从录像文件头提取「本局完成时刻」（Unix 毫秒）。
 * @param buf     文件字节（只需头部，传入整文件亦可）
 * @param ext     mvf / avf / evf / rmv（小写）
 * @param timeMs  本局用时（real_time 毫秒）——MVF/RMV 头只记开局时刻，需加上用时
 * @param nowMs   上传时刻，用于合法性校验；缺省取 Date.now()
 */
export function extractFinishedTime(
  buf: Buffer,
  ext: string,
  timeMs: number,
  nowMs: number = Date.now()
): number | null {
  let start: number | null = null;
  try {
    if (ext === "evf") start = readEvfFinished(buf);
    else if (ext === "avf") start = readAvfFinished(buf);
    else if (ext === "mvf") start = readMvfFinished(buf);
    else if (ext === "rmv") start = readRmvFinished(buf);
    else return null;
  } catch {
    return null;
  }
  if (start === null || !Number.isFinite(timeMs) || timeMs < 0) return null;
  const finished = ext === "evf" || ext === "avf" ? start : start + timeMs;
  /* 下限：完成时刻不得早于 2006-01-01（全站最早录像 2006-10，早于此只能是玩家本机时钟错——
     本地实测 92 条「2000 年完成、2007 年上传」）。完成早于上传本身合法（先打后传），
     不设「早于上传 N 天」上限，由使用方按需过滤 */
  if (!(finished >= FINISHED_MIN_MS && finished <= nowMs + FINISHED_CLOCK_TOLERANCE_MS)) return null;
  return Math.round(finished);
}
