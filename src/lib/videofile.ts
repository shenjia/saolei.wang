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
 * 文件第二指纹（2026-12-03 张老师需求）：sha256 hex 的末 96 位 = 末 24 个 hex 字符。
 * 与 hash（MD5）成对落库（video.hash2），对外经 /api/public/v1/* 的 hash2 字段公开。
 * 上传/同步/修补各写入点必须与 MD5 同一缓冲区同事务计算写入，保证两个指纹同源。
 */
export function sha256Tail96(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").slice(-24);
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
