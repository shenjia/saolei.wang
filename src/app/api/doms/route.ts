// DOMS 理论最少点击数求解（2026-12-02 引入，替换练习结算面板的 ZiNi 估计行）
// 背景：录像详情页的 DOMS 值随 video_info.min_clicks 落库下发；在线练习的盘面
// 是客户端即时生成的（练习/自定义盘不落库），结算面板要显示同一口径只能现算——
// 客户端把纯雷位盘面 POST 到本端点，服务端求解返回。单盘 ~10ms CPU。
//
// CPU 保护三层（张老师 2026-12-02 指令「不要把 CPU 撑爆」）：
//   ① lib/doms.ts 全局并发闸（默认 2，env DOMS_CONCURRENCY 可调）+ 每盘 8s 超时
//      （算法精确但最坏指数级——超大/高连通自定义盘超时杀进程返回 null，面板显 *）；
//   ② per-IP 滑动窗限流 20 次/分钟（正常玩一局一次，连打高级也够）；
//   ③ 尺寸/雷数合法性校验（宽高超练习页自定义上限 99、雷数越界直接 400，不进闸）。
// body: { board: string（"*"/"F"=雷，其余字符一律视为非雷）, width, height }
// 返回: { minClicks: number | null }——null＝求解失败/超时，客户端显示 "*"

import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/visitor";
import { solveMinClicks } from "@/lib/doms";

export const runtime = "nodejs";

const WINDOW_MS = 60_000;
const LIMIT = 20;
const MAX_DIM = 99; // 练习页自定义盘宽高上限（OnlinePlay 弹窗滑杆 8–99）
const hits = new Map<string, number[]>(); // ip → 请求时间戳（滑动窗）

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (arr.length >= LIMIT) {
    hits.set(ip, arr);
    return true;
  }
  arr.push(now);
  hits.set(ip, arr);
  // 简易清理：map 过大时全量扫一遍过期窗口（命中本就不频繁，开销可忽略）
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      const vv = v.filter((t) => now - t < WINDOW_MS);
      if (vv.length === 0) hits.delete(k);
      else hits.set(k, vv);
    }
  }
  return false;
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
  }
  const width = Number(body.width);
  const height = Number(body.height);
  const board = typeof body.board === "string" ? body.board : "";
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_DIM ||
    height > MAX_DIM ||
    board.length !== width * height
  ) {
    return NextResponse.json({ error: "盘面参数非法" }, { status: 400 });
  }
  let mines = 0;
  for (let i = 0; i < board.length; i++) {
    const c = board.charCodeAt(i);
    if (c === 42 /* * */ || c === 70 /* F */) mines++;
  }
  if (mines < 1 || mines >= width * height || mines > 65535) {
    return NextResponse.json({ error: "盘面参数非法" }, { status: 400 });
  }
  const ip = getClientIp(req) ?? "unknown";
  if (rateLimited(ip)) return NextResponse.json({ error: "请求过于频繁，请稍后再试" }, { status: 429 });

  const minClicks = await solveMinClicks(board, width, height);
  return NextResponse.json({ minClicks });
}
