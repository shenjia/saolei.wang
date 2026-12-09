#!/usr/bin/env bash
#
# authority-gz-release.sh — 广州排行节点发布（2026-11-01 多地域）
#
# 从开发机直推 src/core/scripts/authority/server.mjs 到广州 ECS（systemd 托管），
# 含 drain 保护：先拒新局、等存量局打完再重启，不打断玩家。
# 主仓 CI 不涉及广州——core 的 server.mjs 有改动后手动跑本脚本。
#
# 2026-12-09 张老师定（修 12-05 记录的缺陷）：
#   ① drain 等满 180s 仍有进行中的局 → **中止，不重启**（解除 drain、保留 .new、退出码 2）。
#      旧版等满 90s 后照样 restart，会打断进行中的排行局（12-05 cd、12-08 hz 各实证一次）。
#      中止后稍后重跑本脚本即可。
#   ② 重启后 health 循环探测（最多 ~15s），不再 sleep 1 只探一次（旧版进程未起即判失败）。
#   ③ drain 之前先确认节点跑的版本 ≠ 待发布版本：相同则跳过发布（纯重启请显式 restart）。
#
# 退出码：0 成功 / 1 校验失败 / 2 有局进行中已中止（未改动节点）。
#
# 用法：scripts/authority-gz-release.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GZ_HOST="root@rank-gz.saolei.wang"
GZ_KEY="$HOME/.ssh/shenjia.pem"
GZ_TOKEN="$(grep -E '^AUTHORITY_GZ_TOKEN=' "$ROOT/.env" | cut -d= -f2-)"
SERVER="$ROOT/src/core/scripts/authority/server.mjs"

[[ -f "$SERVER" ]] || { echo "找不到 $SERVER"; exit 1; }
[[ -n "${GZ_TOKEN:-}" ]] || { echo ".env 缺 AUTHORITY_GZ_TOKEN"; exit 1; }

# 版本前置检查（2026-12-09）：节点已是待发布版本 → 无需发布。直接退出而不重启——
# 「重启」本身就有打断进行中对局的风险，不该作为发布的副作用发生；确需重启请显式操作。
LOCAL_SHA="$(sha256sum "$SERVER" | cut -c1-64)"
REMOTE_SHA="$(ssh -i "$GZ_KEY" -o ConnectTimeout=10 "$GZ_HOST" "sha256sum /opt/saolei-authority/server.mjs 2>/dev/null | cut -c1-64" || true)"
if [[ -n "$REMOTE_SHA" && "$REMOTE_SHA" == "$LOCAL_SHA" ]]; then
  echo "[gz] 节点已是最新版（${LOCAL_SHA:0:16}）——无需发布，未做任何改动"
  exit 0
fi
echo "[gz] 版本 ${REMOTE_SHA:0:16} → ${LOCAL_SHA:0:16}"

echo "[gz] 上传 server.mjs → $GZ_HOST:/opt/saolei-authority/"
scp -i "$GZ_KEY" -q "$SERVER" "$GZ_HOST:/opt/saolei-authority/server.mjs.new"

WAIT_MAX="${GZ_WAIT_MAX:-180}"   # 等存量局的上限（秒），可用环境变量覆盖
POLL=3
remote_health() { ssh -i "$GZ_KEY" -o ConnectTimeout=10 "$GZ_HOST" "curl -s --max-time 3 http://127.0.0.1:3104/health" || true; }
remote_drain() { ssh -i "$GZ_KEY" -o ConnectTimeout=10 "$GZ_HOST" "curl -s --max-time 5 -X POST -H 'Authorization: Bearer $GZ_TOKEN' http://127.0.0.1:3104/drain -d '{\"on\":$1}'" >/dev/null; }
# ⚠️ 末尾 || true 不可省：grep 无匹配返回 1，set -e + pipefail 下命令替换整体失败，
#   脚本会在「已 drain、已传 .new」之后无声退出（drain 不解除、无提示）——节点不可达场景
#   必须让调用方拿到空串去走中止分支，而不是在这里终止（2026-12-09 测试抓出）
health_field() { { grep -oE "\"$1\":[a-z0-9]+" | cut -d: -f2; } || true; }

echo "[gz] drain（拒新局，等存量局打完，最多 ${WAIT_MAX}s）"
remote_drain true
FAILS=0   # 连续读不到 health 的次数（节点不可达时不盲目重启）
for ((i = 1; i <= WAIT_MAX / POLL; i++)); do
  ACTIVE=$(remote_health | health_field active)
  if [[ "$ACTIVE" == "0" ]]; then break; fi
  # 读不到 health（ssh/curl 失败 → 空）：节点可能已异常，继续等无意义但也绝不盲目重启
  if [[ -z "$ACTIVE" ]]; then
    echo "[gz] ⚠ 读不到 health（第 $i 次）"
    FAILS=$((FAILS + 1))
  else
    FAILS=0
    echo "[gz] 等待存量局打完… active=$ACTIVE ($((i * POLL))s)"
  fi
  [[ "$FAILS" -ge 5 ]] && break
  sleep "$POLL"
done
ACTIVE=$(remote_health | health_field active)
if [[ "$ACTIVE" != "0" ]]; then
  remote_drain false
  if [[ -z "$ACTIVE" ]]; then
    echo "[gz] ⛔ 中止：连续 $FAILS 次读不到 health（节点不可达或服务异常）——未重启、未改动节点"
  else
    echo "[gz] ⛔ 中止：等待 ${WAIT_MAX}s 后 active=${ACTIVE}（仍有进行中的局）——未重启、未改动节点"
  fi
  echo "[gz]   .new 文件已保留在节点，稍后重跑本脚本即可；drain 已解除：draining=$(remote_health | health_field draining)"
  exit 2
fi

echo "[gz] 切换新版本并重启"
ssh -i "$GZ_KEY" "$GZ_HOST" "mv /opt/saolei-authority/server.mjs.new /opt/saolei-authority/server.mjs && systemctl restart saolei-authority"

# health 循环探测：进程冷启动要 1~3s，旧版 sleep 1 只探一次会在慢启动时误判失败（12-05 cd 实证）
HEALTH=""
for ((i = 1; i <= 30; i++)); do
  HEALTH=$(remote_health)
  [[ "$HEALTH" == *'"ok":true'* ]] && break
  [[ "$i" -lt 30 ]] && sleep 0.5
done
echo "[gz] health: $HEALTH"
[[ "$HEALTH" == *'"region":"gz"'* ]] || { echo "[gz] ❌ health 校验失败（15s 内未就绪）"; exit 1; }

# 公网面最终验证（经 Caddy，鉴权应 401 拒绝无凭据请求）
CODE=$(curl -sk -o /dev/null -w "%{http_code}" -X POST "https://rank-gz.saolei.wang/finalize")
[[ "$CODE" == "401" ]] || { echo "[gz] ❌ 公网鉴权异常（finalize=${CODE}，应为 401）"; exit 1; }
echo "[gz] ✅ 发布完成（region=gz，公网鉴权正常）"
