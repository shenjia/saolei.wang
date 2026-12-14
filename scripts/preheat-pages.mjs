#!/usr/bin/env node
// 页缓存一次性预热器（--once 模式，2026-12-14 张老师定）：
// 匿名扫雷闸上线后，nginx 页缓存未命中的首个请求若来自匿名游客会被 307 进验证，
// 而 307 不落 nginx 缓存（proxy_cache_valid 未列 307）——冷缓存（nginx 重启/整机重启
// 后共享内存缓存清空）无法被匿名流量回填。
// ── 历史演进 ──
// · 2026-11-09~12-14：曾以 pm2 常驻进程每 179s 周期回源保温。14:06~14:40 慢窗口
//   诊断实证：每轮触发 7 重页全量 SSR 重建，把 active 槽单线程事件循环打满 10~20s，
//   全站请求排队 2~7s——周期保温已停用（server-release.sh / server-deploy.sh 同步删
//   拉起逻辑），其稳态使命由 proxy_cache_use_stale updating + background_update 兜底
//   （过期条目游客秒回 STALE 后台重建），应用层保温由 preheat-cron.sh（直连端口、
//   到期感知）承担，切流前一次性预热由 preheat.sh（直连备槽）承担。
// · 现仅保留 --once 模式：crontab @reboot 开机后跑一次，经 nginx 持「通行证 cookie」
//   回填页缓存（canUseRsc 通过 → 源站 200 → nginx 落缓存），治「重启后游客撞闸」。
//   平时零进程零请求。
// ⚠️ 签名口径必须与 bot-challenge.ts 保持一致：uaHash 取 UA 前 256 字节 sha256
// base64url 截 22 位；JWT header/body 键序 {alg,typ}/{typ,sub,ua,exp}；
// 密钥派生 `${AUTH_SECRET}:rsc-pass-v1`。改动签名逻辑须两处同步。
// 运行：crontab @reboot sleep 90 && node scripts/preheat-pages.mjs --once（deploy 用户）

import { createHmac, createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// 清单（2026-12-15 张老师定）：与 preheat.sh 共享主清单 scripts/preheat-pages.tsv
// （path⇥TTL⇥layers），本脚本取 layers 含 once 的行——cron 层 15 页 + /online +
// /page/* 系 9 页 + /area /team 全量档，nginx 重启后所有游客可达一级页一并回填。
// 页缓存 TTL 200=60s；nginx 已挂 proxy_cache_background_update（2026-11-16），
// 过期由 STALE 秒回+后台刷新兜底（lock 保证每 60s 窗口至多一次渲染，与拍频无关）。
// ⚠️ curl 必须带 Accept-Encoding: gzip（2026-11-17）：缓存形态由 nginx 侧
// proxy_set_header Accept-Encoding "" 锁定为明文（键不含 A-E）。
const PAGES = readFileSync(new URL("./preheat-pages.tsv", import.meta.url), "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith("#"))
  .map((l) => l.split("\t"))
  .filter(([, , layers]) => layers.split(",").includes("once"))
  .map(([p]) => p);
const UA = "saolei-preheat/1";
const HOST = "saolei.wang";
// @reboot 场景：开机后 nginx/pm2 尚在启动，整轮全失败时重试（sleep 由 crontab 行承担）
const ROUNDS = 3;
const ROUND_GAP_MS = 20_000;

function authSecret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  const env = readFileSync(new URL("../.env", import.meta.url), "utf8");
  const m = env.match(/^AUTH_SECRET=(.*)$/m);
  if (!m) throw new Error("AUTH_SECRET 未找到（env 或 ../.env）");
  return m[1].trim();
}

const b64u = (s) => Buffer.from(s).toString("base64url");

function signPayload(payload, secretKey) {
  const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify(payload));
  const sig = createHmac("sha256", secretKey).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

const uaHash = (ua) => createHash("sha256").update(ua.slice(0, 256)).digest("base64url").slice(0, 22);

function passCookies(secret) {
  const owner = randomBytes(16).toString("hex");
  const pass = signPayload(
    { typ: "rsc-pass-v1", sub: owner, ua: uaHash(UA), exp: Math.floor(Date.now() / 1000) + 3600 },
    `${secret}:rsc-pass-v1`,
  );
  return `saolei_rsc_id=${owner}; saolei_rsc_pass=${pass}`;
}

function preheatRound(secret) {
  const cookie = passCookies(secret);
  const failed = [];
  for (const p of PAGES) {
    try {
      execFileSync(
        "curl",
        ["-sf", "-o", "/dev/null", "-A", UA, "-H", "Accept-Encoding: gzip",
         "-H", `Cookie: ${cookie}`,
         "--resolve", `${HOST}:443:127.0.0.1`, `https://${HOST}${p}`],
        { timeout: 30_000 },  // /tournaments 冷重建实测 16s+，15s 会误判失败
      );
    } catch {
      failed.push(p);
    }
  }
  return failed;
}

// 仅 --once 模式（周期模式已下线，勿再用 setInterval 常驻——2026-12-14 慢窗口判例）
const secret = authSecret();
for (let i = 1; i <= ROUNDS; i++) {
  const failed = preheatRound(secret);
  if (failed.length === 0) {
    console.log(`[preheat-once] ${new Date().toISOString()} 第${i}轮 全部成功（${PAGES.length} 页）`);
    process.exit(0);
  }
  console.log(`[preheat-once] ${new Date().toISOString()} 第${i}轮失败 ${failed.length} 页: ${failed.join(" ")}`);
  if (i < ROUNDS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ROUND_GAP_MS);
}
console.error("[preheat-once] 三轮均未全部成功（nginx 未起或源站异常），退出码 1");
process.exit(1);
