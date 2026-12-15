# 全站扫表治理方案（发现流计数 / BV 收集榜 / 重聚合盘点）

> 2026-12-15 立项。起因：张老师报「缓存不热时进练习页卡好几秒」，排查结论＝练习页自身毫秒级
> （生产本机实测游客 16ms / 登录态 50ms），慢在全站共享 MySQL 被周期性重聚合波次打满
> （详见 .workbuddy/memory/2026-12-15.md）。本方案目标：**访客路径零重 SQL，重扫描要么消灭、
> 要么落盘为每日一次**。

> **⚠️ 二次拍板修订（2026-12-15 16:59 张老师，c224fe73 已实现）**：首页类口径从「窗口 +
> 深翻页扫全表兜底」升级为「**硬窗口、永不扫全表**」——
> ① 首页录像流：明确只取最新 **1000** 条（取行 + 计数同窗），深翻页不回落全量，
>    完整的列表去录像页看；
> ② 首页新闻流：同样明确取最近 **1000** 条，永不扫全表；
> ③ 稀有地图、热门录像：从最新 1000 行起步，凑不满目标条数**每次往前追加 1000 行**，
>    取够为止（或候选全集耗尽）。
> 本文 P0/3.1 中「维持 2000 / 深翻页兜底 / 按页落盘」等表述均已被本节取代。

> **⚠️⚠️ 三修终版（2026-12-15 19:47 张老师，弃固定条数改时间窗口）**：固定条数窗口
> 有两个实测缺陷——① news 最新 1000 行原始窗口里 ~75% 是不进首页的类型（BV 收集 57
> 等），过滤完只剩 ~60 条＝「新闻流只有 3 页」根因；②按产出条数语义需要渐进翻倍扫行，
> 复杂度高。终版口径：**首页录像流与新闻流统一改时间过滤，只显示最近 7 天**，永不扫
> 全表——
> ① 录像流：`FEED_WINDOW_SECONDS = 7×86400`，取行/计数窗口子查询改
>    `create_time >= UNIX_TIMESTAMP()-604800`（video create_time 索引范围扫，≈3 万行/7
>    天），哨兵/回落/封顶/深翻页兜底全部删除（窗口=完整范围）；
> ② 新闻流：`newsFeedFrom` 窗口子查询加同款 7 天条件 + **type 类静态条件下推**
>    （newsFeedSqlParts 返回 winConds，走 news_type_create_time_idx 复合索引），
>    产出率从 ~6% 恢复正常，翻过 7 天边界即空流；
> ③ 流底注文案终版：「首页流只呈现最近7天上传的录像」居中 + 「查看全部录像」按钮
>    （绿边框按钮样式，非链接）。
> 二次拍板的 ①②（1000 条）已被本节取代；③（稀有/热门渐进扫描）保留不变。

---

## 一、量化基线（2026-12-15 生产慢日志，0:00–15:10）

慢查询（>1s）共 **663 条 / 956.7s**，按语句归类：

| 类别 | 条数 | 总耗时 | 单条范围 | 归属 |
|---|---|---|---|---|
| **发现流计数 pb 聚合**（computeFeedQuotaImpl） | **521** | **688.6s** | 1.0~2.4s | video_feed_quota 后台重算，**占全部慢 SQL 的 72%** |
| COUNT 类 | 85 | 97.3s | 1.0~2.0s | news-count home / video count / site-stats 等 |
| BV 收集榜聚合（fetchBvCollection） | 20 | 40.1s | 1.0~3.0s | 1h 缓存到期重跑 ×2（nf 双键） |
| mysqldump 全表 SELECT | 13 | 80.3s | 最大 23.0s | 4:30 每日备份，正常，不治理 |
| BV 收集墙全量 IN 扫描 | 7 | 7.3s | ~1.1s | site_bv_best 播种/对账（跑批） |
| STNB / ioe compact 榜全量扫 | 3 | 10.5s | 2.8~4.3s | 1h 缓存到期重跑 |
| 发现流取行全量 fallback | 3 | 4.0s | ~1.5s | 深翻页触底回落，低频可接受 |

核心表体量：video 41.7 万 / video_info 46 万 / news 25.9 万 / user_scores 3.5 万 / user 3.4 万 / comment 5.4 万。

**波次机制**（为什么全天散布）：上传（≈3 次/分）与审核收口把 `video_feed_quota` 全部 6 行、
`home_metric` 全部 7 键**一次性全标脏**（`update_time=0`）→ 后台串行刷新器（15min TTL + kick）
把 6 组合 ×（pb 12-UNION CTE + 40 万行 GROUP BY）逐个重算，一轮 sweep ≈ 10~15s 连续重 SQL。
结果 = MySQL 每 4~8 分钟挨一波，波内连 470 行点查都要 1.3s，撞上的任何动态页渲染被顶到秒级。

---

## 二、治理原则

1. **访客路径恒毫秒**：页面 / more API / 结算接口只做索引点查和小表读；重 SQL 一律后台化 +
   串行（沿用 preheat.ts 全局串行泵，任何时刻 DB 上最多一条重 SQL）。
2. **榜单类＝精确快照、每日一次 + 事件增量**（张老师定）：照 `user_stnb_best` / `site_bv_best`
   成熟惯例——落盘表 + 四写入点 + 每日低峰对账重建。
3. **首页类＝窗口化优先于全量**（张老师定）：绝大多数人不翻页，首页只保证「最近窗口内」精确；
   深翻页才扫全表，且扫完落盘复用。
4. **能增量不重算**：上传/审核只修正受影响的那一行/那个组合，禁止「一处变更全量标脏」。

---

## 三、现状盘点

### 3.1 已经达标、不动的

| 需求 | 现状 | 说明 |
|---|---|---|
| 发现流**取行**（首页第 1 页） | **窗口 1000 行，永不回落全量**（二次拍板） | 2026-11-28 A 方案（queries.ts:2890）+ 12-15 二次拍板：深页位置剪枝返回空，完整列表去 /video 看 |
| 发现流深翻页 | **已取消**（二次拍板） | 翻过窗口边界即空流；原「回落全量 / 按页落盘」方案作废 |
| STNB 榜 | user_stnb_best 落盘 + 60s 读缓存 | 2026-10-20 判例，本方案模板 |
| 全站 BV 纪录墙 | site_bv_best 落盘 | 2026-12-15 落地 |
| 军衔人数 / 地区榜 / 雷界榜 | user_scores 3.5 万行索引聚合 + 60~600s 缓存 | 未上慢日志，维持 |
| 练习/活跃/观看统计 | practice_daily / watch 汇总表 + 点查 | 维持 |

### 3.2 要治理的（按火力排序）

| # | 需求 | 代码 | 扫描形态 | 现状触发 | 问题 |
|---|---|---|---|---|---|
| 1 | 发现流**计数**（首页计数条 + more API total） | computeFeedQuotaImpl → video_feed_quota | 40 万行 GROUP BY(user,level) ×6 组合 + pb 12-UNION CTE | 全量标脏 + 15min TTL → 近连续重算 | **慢日志 72%**，重灾 |
| 2 | BV 收集榜 | fetchBvCollection | 30 万行 FORCE INDEX 聚合 ×2（nf 双键） | 1h 缓存 → 20 次/日 | 张老师点名改每日 |
| 3 | news-count home | getNewsCountImpl | 22.8 万行，首创行 or=0 双 LIKE 无法走索引 | 300s + 审核收口标脏 | COUNT 类主力之一 |
| 4 | site-stats video count | getSiteStatsImpl | 20 万行 status 过滤无 (status) 索引 | 300s | COUNT 类次力 |
| 5 | STNB / ioe compact 榜 | fetchStnbCompact / fetchIoeCompact | 全站 3~4s 全量扫 | 1h ×2 | 每日 2~3 条，量小但属「榜单每日」范畴 |
| 6 | 用户页名次 getUserRanks | ROW_NUMBER 3.5 万行 ×2 CTE | per-user 10min 缓存 | 未上慢日志 | 观察项，暂不动 |

---

## 四、改造项

### P0 — 发现流计数窗口化（消灭 72% 火力，张老师「1000 条」思路的计数侧落地）

> **二次拍板修订**：本节按原方案实施一半后（e59a15d0：窗口 2000 计数 + 深翻页真值兜底），
> 张老师 16:59 升级口径「首页录像流本身就不需要完整，完整的应去录像页看」→ c224fe73
> 收口：窗口 1000、深翻页兜底整体退役（computeFeedQuotaImpl / fetchFeedCountFull 删除）、
> 取行回落分支删除。**news 流同步窗口化（newsFeedFrom 单点，最近 1000 行）**，
> 稀有地图 / 热门录像改渐进扫描（HOT/RARE_SCAN_STEP=1000，凑不满每次追加 1000，取够为止）。

**现状澄清**：取行侧已是「最近 2000 行窗口 + 哨兵」，首页第 1 页毫秒级；**病根只在计数仍全量**。

**改法**（与取行完全同构）：

1. `fetchFeedDedupCountImpl` 改窗口计数：对最近 2000 行跑**同一窗口去重**后 `COUNT(*)`
   （索引倒序扫 2000 行，实测 1~3ms，与 fetchFeedDedupIds 窗口路径同款成本）。
   理论依据 = 2026-11-28 A 方案判例的自然推论：窗口内某行的 rn 只取决于比它更新的同组行，
   故「窗口内去重计数」≡「全量去重结果 ∩ 窗口」——对第 1~23 页的读者，窗口值就是精确剩余数。
2. 窗口吃满 2000 行且计数 ≥ 某阈值时带「封顶」语义（`hasMore=true`，total 显示窗口值）；
   窗口不满 2000 行（录像总量少）时窗口值 = 全量精确值，零误差。
3. **深翻页兜底**：消费端请求 offset 超出窗口覆盖（>23 页）时，按 (level,nf,stage,offset) 键
   现算一次全量计数并落盘 `home_metric`（TTL 5min，全局串行泵承担）——即张老师口径
   「只有用户翻页时再尝试扫表」，且扫一次全天最多复用。
4. `video_feed_quota` 表、`refreshStaleFeedQuotas`、`markFeedQuotaStale`（上传/审核两处调用点）
   全部退役；preheat 注册 `video-feed-count` 改为窗口计数预热（毫秒级，可留作首访兜底）。
5. FEED_WINDOW_ROWS 维持 2000（实测数据支撑，勿拍 1000）。

**语义变化（需张老师确认）**：总数从「全量精确」变「最近窗口内精确 + 封顶」。
先例：news-count v4 注释「total 仅用于页码滑条与 hasMore，滞后 5 分钟无感」——计数条本就容忍滞后。
深翻页时页码/总数自动回到精确值。

**改动面**：queries.ts（fetchFeedDedupCountImpl + 删 quota 物化层）、`(home)/page.tsx` 与
`api/video/more/route.ts`（total 消费端适配封顶语义）、preheat 注册调整。回滚容易（git revert 单提交）。

### P1 — BV 收集榜落盘 + 每日化（张老师点名）

1. 新表 `user_bv_collection`（主键 `(user, nf)`）：`beg, int, exp, total, exp_time`，仅收录
   status=0 用户行（榜单口径）。
2. **四写入点**（照 user_stnb_best 惯例，改录像 status/board_3bv/real_time 逻辑必同步考虑）：
   - `review.ts` 审核事务内：单用户重算（`(user, level)` 索引点查 DISTINCT board_3bv，毫秒级）；
   - `videometrics.ts` 指标落库后：同单用户重算；
   - `scripts/video-metrics.ts` 跑批尾：全量 rebuild；
   - `scripts/rebuild-user-bv-collection.ts`：幂等对账命令（生产避峰守卫同 rebuild-user-stnb）。
3. **每日低峰全量重建 cron**：4:00（避开 0:05 rank-snapshot 与 4:30 mysqldump）。
4. 读端：`fetchBvCollection` 改读表（≈1 万行紧凑数字行，内存排序切片逻辑零变化），
   外层 unstable_cache 60s 保留（响应形态不变）；载荷远低于 2MB 判例线。
5. 实时性反而提升：现 1h 快照 → 事件级增量；慢日志 20 条/40s → 归零。

### P2 — 其余重聚合按「榜单每日、其余降级」

| 项 | 改法 | 优先级 |
|---|---|---|
| fetchStnbCompact / fetchIoeCompact | 改每日低峰 rebuild + home_metric 落盘读（同 P1 模式，复用 readMetric 即可） | 中 |
| news-count home 双 LIKE | news 表加 `is_first_creation` 标志列（上传/审核管线落列），计数走索引 | 中（独立小改动，单独评审） |
| site-stats video count | 加 `(status)` 索引，count 从全表扫变索引扫 | 低（一条 DDL） |
| getUserRanks | 暂不动；若慢日志上榜，改读每日 rank-snapshot 快照 | 观察 |
| title-counts / area-ranking / team / hot-videos / rare-videos | 小表或已有 readMetric + 300~3600s，维持 | 不动 |

### P3 — 横向治理（第 1 步立即做，零代码）

1. **MySQL 参数**：`tmp_table_size` / `max_heap_table_size` 16M → 128M（40 万行聚合当前必落盘
   临时表，IO 尖峰元凶）；`innodb_buffer_pool_size` 2G → 3G（机 7.4G 内存，现占 36%）。
2. **cron 错峰**：0:05 rank-snapshot / 0:15 star-elect / 4:00（新）bv 收集榜 + stnb/ioe rebuild /
   4:30 mysqldump——今天 dump 期间两条 23s 慢查询即撞 IO，错峰后消除。
3. **防回归**：慢日志每日巡检（访客路径 >1s 报警进每日简报）；约定补进 CLAUDE.md——
   「新挂重聚合必须走 readMetric/落盘模式，禁止访客路径 fetcher 直接跑全表聚合」。

---

## 五、实施顺序

| 批次 | 内容 | 代码面 | 风险 |
|---|---|---|---|
| ① 立即 | MySQL 两参数 + cron 错峰 | 零代码（服务器 conf/crontab） | 低；参数可热调，回滚容易 |
| ② P0 | 发现流计数窗口化 + quota 层退役 | queries.ts + 两个消费端 + preheat | 中；计数语义变化（需确认） |
| ③ P1 | user_bv_collection 落盘 + 每日化 | 新表 migration + 4 写入点 + 读端 + cron + 对账脚本 | 低；成熟模式复制 |
| ④ P2 | stnb/ioe compact、news 标志列、video status 索引 | 逐项独立小提交 | 低 |

每批上线前 dev 全量 tsc + 生产慢日志对比；②③ 各自独立可回滚。

## 六、验收指标

- 慢日志：feed-quota 类**归零**；访客路径 >1s 每日 <20 条（仅每日跑批自愈）；
  总耗时 956s/日 → **<150s/日**（余量基本只剩 mysqldump）。
- /online nginx rt p90：3.9s → **<0.5s**；首页/排行/录像 TTFB 不回退。
- 首页计数条 / more API 行为零异常（深翻页页码与旧口径一致性抽验 3 页深样本）。

## 七、口径修订史（2026-12-15 当日三轮）

| 版本 | 口径 | 备注 |
|---|---|---|
| 三修（19:47 终版） | 首页录像流/新闻流弃固定条数，改 **7 天时间过滤**（`create_time >= now-7d`），缓存键全升版 | 31474efe 已上线 |
| 四修（21:28） | **新闻流放宽到 30 天**（张老师「新闻太少了」）；`NEWS_WINDOW_SECONDS = 30*86400`；新闻流底注「首页只显示最近30天内的新动态」（仅 homeOnly 且非关注档渲染） | 录像流保持 7 天不变 |
| 注意 | home 计数走 **home_metric 物化表**（读端恒表值）：口径变更后 metric 行在 ttl（600s）内短暂残留旧值，部署后 ≤10min 自愈；本地验证时可用 `DELETE FROM home_metric WHERE metric_key LIKE 'news-count:%'` 强制首跑自愈 | dev 实测：30 天 home 口径行数 497（旧 7 天 42） |
