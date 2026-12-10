# 扫雷网 saolei.wang — 架构说明

用 Next.js + MySQL 重写扫雷网，继承 2013 年 PHP 新版（saolei.net）的样式与功能，数据来自 2013 版已迁移完成的 MySQL dump。

<!-- 架构速查：本文件按「技术栈 → 数据来源 → Schema → 模块 → 部署 → 约定」自上而下排列，
     改动前先定位对应小节再写，领域口径类条目一律带日期与来源，便于回溯。 -->
## 技术栈

- Next.js 16（App Router，Turbopack）+ React 19 + TypeScript
- Prisma 6.19.3 + MySQL（本地库 `saolei`，`mysql://root@localhost:3306/saolei`）
- pnpm（注意：`pnpm.onlyBuiltDependencies` 必须包含 prisma/@prisma/engines，否则引擎不装）

## 数据来源

- `saolei.net/database/saolei_2019-5-18.sql`（2013 版项目已从旧版 MSSQL 全量迁移）：
  11,564 用户、57,728 录像、55,657 动态、4,173 签名
  **注意：该 dump 数据实际止于 2013-10-23**（迁移完成时点），并非 2019
- 导入方式：`grep -E "^INSERT INTO" dump.sql | mysql -uroot saolei`
- **旧站增量同步（2026-09-23 首次完成）**：直连线上 MSSQL `SaoleiNet` 库（只读账号），
  管线与映射规则见 `scripts/sync/README.md`（extract → transform → fixup → validate）。
  同步后：34,035 用户、308,210 录像、150,479 动态、54,167 评论、BBS 2,833 帖/17,904 回复、
  历程 4,985、站内信 219。 staging 库 `saolei_mssql` 保留原始快照
- **待办 Phase B**：~25 万新录像的实体文件（mvf/avf）下载解析，回填 hash/board/signature 等
- **开发种子库（2026-10-16）**：`database/dev-seed.sql.gz`（1.3MB）＝TOP100 用户（密码随机化、邮箱清空）
  + 测试管理员 admin/admin（role=100，中文名「管理员」/ Guan Li Yun）+ 每人最近 50 部通过录像与最好成绩录像；
  生成脚本 `scripts/make-dev-dump.py`，口径见 README「种子库说明」，schema 变更后需重跑

## Schema 约定（沿用 2013 版 20 张表）

- 用户域：`user` / `user_info` / `user_auth` / `user_stat` / `user_sig` 共用主键 = 用户 id
- 成绩域：`user_scores`（flag）/ `user_scores_nf`（NF），主键 = 用户 id
- 录像域：`video` / `video_info` / `video_stat` / `video_scores_{beg,int,exp}(_nf)` 共用主键 = 录像 id
- 其他：`news` / `comment` / `donate` / `distribution`
- 与 migrations SQL 的唯一差异：`user_stat` 无 `clicker` 列（以 2019 dump 为准）
- `user_sig.signature` 必须 `utf8 COLLATE utf8_bin`（大小写敏感签名，db push 后需手动 ALTER）
- 成绩存储：时间=毫秒；3BV/s=实际值×1000；时间戳=Unix 秒（bigint）
- **人气口径（2026-10-14 方案 B 修正）**：总量 = `user_stat.clicks`（旧站 `Player.Player_Click` 累计值镜像，含 2017 年 Click 表重建前的早期历史，由 `scripts/sync/transform.py` 刷入）；`click` 明细表只承担「今日人气」与「同 IP 同日只计一次」去重闸门，**不可再用它的 count 当人气总数**（明细仅含新站上线后记录）。后台「地盘人气」本来就读 `user_stat.clicks`，前台用户主页曾读错表

## 关键领域逻辑（src/lib/）

- `config.ts`：军衔 18 级（大元帅→列兵）、评级 SSS~F、级别/排序/录像状态（0 屏蔽 / 10 待审 / 20 通过）、棋盘尺寸 beg 8×8 / int 16×16 / exp 30×16
- `assess.ts`：军衔/评级按 `distribution` 表最新一行阈值计算（军衔看 sum_time）
- `format.ts`：成绩格式化（ms→秒 2 位、×1000→3 位）、相对时间（移植 Time::opposite）
- `queries.ts`：排行榜排序 time 升序 / 3bvs 降序；录像列表 level=all 按 id 倒序、指定级别走 video_scores_{level}（flag 榜）；录像 3bvs = board_3bv×1e6/real_time，board_3bv<4 记负（删除线不承认）

## 样式

- 完整继承 2013 版暗色 Monokai 风格：`public/styles/legacy-2013.css`（由 layout.tsx 以 `<link>` 原样加载）
- **不要**把 legacy CSS 经 Tailwind/PostCSS `@import` 引入——Tailwind v4 解析器会对 IE filter hack 报 "Unterminated string"
- 图片资源在 `public/images/common|form/`（棋盘格、性别、头像等，URL 已从 `../images/` 改为 `/images/`）
- 新增样式（分页器、筛选标签）在 `src/app/globals.css`
- 后台样式独立在 `src/app/admin/admin.css`（类名全 `admin_` 前缀；用 `body:has(.admin_shell)`
  隐藏主站 header/footer 实现全屏壳，未拆路由组）；后台图表零依赖纯 SVG（`components/admin/Charts.tsx`），
  注意客户端组件不能接服务端传的函数 prop（改传字符串/纯数据）

## 页面

| 路由 | 说明 |
|---|---|
| `/` | 雷界动态（加载更多）+ 每日一星 + 论坛新帖 + 入伍新兵 + 十大元帅 + 雷界统计 |
| `/ranking?view&by&page` | 排行榜（sum/beg/int/exp × time/3bvs × 普通/NF，2026-09-24 改造：盒内 h1 + 圆角搜索框 + 「加载更多」替代分页；登录态底部「我在哪里」按钮定位自己） |
| `/ranking/whereami?q&id&name&level&order&nf&by&format` | 302 定位到用户所在页 `#id_<uid>`（移植 Ranking::getPage 同分扫描；q 纯数字当 ID 否则姓名；format=json 回页码） |
| `/grow` | 进步榜（rank_snapshot 每日惰性快照，今 vs 昨名次差） |
| `/click` | 人气榜（click 表 user+ip+date 去重；访问地盘即计数） |
| `/world` | 雷界生态：军衔人数分布 + 神界全员（sum_time 前 41） |
| `/hero` | 雷神殿：神界前 30 |
| `/team` | 管理团队：管理员名单 + 各自审核量 |
| `/user/random` | 随机串门（302 到随机有成绩用户地盘） |
| `/video?level&order&author&page` | 录像列表（detail 模式，含棋盘缩略；order 含 comments 热评） |
| `/video/[id]` | 录像详情（棋盘、flop 播放、评论、计数、管理员审核面板） |
| `/video/upload` | 录像上传（登录，mvf/avf，500KB 上限） |
| `/video/review?status` | 录像审核列表（管理员；待审/已通过/已屏蔽） |
| `/video/download/[id]` | 录像下载（先 uniqueAction('download') 计数再发文件） |
| `/user/[id]` | 用户主页（成绩总表、雷达图、动态、历程 CRUD、资料、人气统计、发短消息） |
| `/bbs` `/bbs/[id]` `/bbs/post` `/bbs/edit/[id]` | 论坛：4 板块（0 公告仅管理员）、置顶/精华/锁定/软删、UBB 渲染、回复分页 |
| `/message` `/message/[id]` | 站内信：收件箱/读信/发信/清空 + 管理员广播；导航 30s 未读轮询 |
| `/account` `/account/profile` `/account/password` | 账号中心：我的资料 / 修改资料（第一行为头像上传）/ 修改密码（均需登录） |
| `/account/login` `/account/bind` `/account/oauth` | 密码登录 / 老用户强制绑定 / 扫码注册（见 2026-09-21 日志） |
| `/account/forgot` `/account/reset?token` | 邮箱找回密码（token sha256 入库、30min 一次性；SMTP_* 未配时链接打日志） |
| `/admin` | **管理后台（2026-09-24）**：`/admin` 仪表盘、`/admin/stats` 数据分析、`/admin/users(+/[id])` 玩家管理、`/admin/videos` 录像管理、`/admin/review` 审核管理（批量+下载引导）、`/admin/avatars` 头像审核、`/admin/comments` `/admin/bbs` `/admin/news` `/admin/messages` 内容与广播、`/admin/rank` 快照/军衔/一星、`/admin/logs` 操作日志、`/admin/system` 环境自检。写操作统一走 `POST /api/admin/action`（`{op,...}`，权限映射在 `lib/admin/ops.ts` OP_LEVELS），全部落 `admin_log`。管理员(10)可审核+内容管理；超管(100)才能动账号/删录像/广播 |
| `/page/titles` `/page/help` | 军衔体系说明 / 新手上路（如何加入排行） |
| `/page/help/*` | 11 个帮助子页：why/grow/word/video/upload/freeze/star/clone-faq/bbs/email/avatar |
| `/page/guide` `/page/about` `/page/donate` `/page/history` `/page/download` `/page/world` | 教程索引 / 关于 / 赞助 / 更新历史 / 软件下载（暂链旧站文件）/ 世界 TOP10 |
| API | `/api/comment/post|more`、`/api/news/more`、`/api/ranking/more`、`/api/account/profile|password|avatar`、`/api/video/upload|review`、`/api/bbs`、`/api/message`、`/api/history`、`/api/auth/password` |

## 关键模块（src/lib/）

- `mvf.ts` / `avf.ts`：MVF/AVF 解析器（594/349 行 C 的忠实 TS 移植），输出 RawVF 文本行
- `videofile.ts`：录像文件统一读取（2026-10-16）——本地 `videos/` 命中回流，未命中按 `VIDEO_FALLBACK_ORIGIN`
  （.env，填 https://saolei.wang）**服务端反代**主站同名文件；
  `/videos/[...path]` 与 `/video/download/[id]` 都走它。必须反代而非 302：客户端 fetch 跨域重定向被 CORS 拦
- `rawvf.ts`：Parser::format / renderBoard 移植。renderBoard 曾复刻 PHP 7.1+ 负偏移怪癖
  （`"$row[-1]"` 取行尾 → 左边界格把同行 x=max 当左邻），2026-10-13 对照 Arbiter 实局确认该怪癖
  会让左列数字虚高，已移除；历史 board 串由 `scripts/sync/fix-board-numbers.py` 无损重算（雷位不变）
- `review.ts`：审核与成绩管线（Review/VideoScores/UserScores/News 全移植，含 NF 榜；
  文件头记录两处按旧代码意图修正的 bug）
- `stat.ts`：uniqueAction 点击/下载计数（相邻同 IP 去重）
- `admin/`：后台领域库——`guard.ts` 权限守卫（requireAdmin / requireAdminApi）、`log.ts` 操作日志、
  `stats.ts` 趋势/分布/异常检测（按天聚合用 `FLOOR((create_time+28800)/86400)` 固定 +08:00 切天，
  raw SQL 里必须用 snake_case 列名）、`data.ts` 列表查询（raw SQL 取 id 页 + Prisma 批量补数据）、
  `ops.ts` 全部写操作（op 白名单 + 参数校验 + 日志）、`cache.ts` 重查询 10 分钟缓存（unstable_cache，
  防 30 万行大表全扫挤爆连接池——踩过 P1017 断连）
- `avatar.ts` / `avatar-moderate.ts`：头像（2026-09-24）。`user.avatar` 取值约定见 lib/avatar.ts 头注释
  （`/uploads/avatar/…` 新上传 / `http…` OAuth 外链 / `1` 旧站照片墙标记）。**上传链路必须先在前端用
  canvas 归一化成 400px JPEG**——智谱视觉接口不吃 GIF/HEIC（实测 400），大图还会逼近超时。
  AI 初审用 `glm-4v-flash`（env：GLM_API_KEY 与 01xue.com 共用、GLM_VISION_MODEL），原则沿用
  01xue ai-moderator：AI 永不自动拒绝，pass 直接生效、review/异常/超时一律转人工（`/admin/avatars`）
- `sensitive.ts` / `sensitive-words.ts`：UGC **前置**敏感词过滤（2026-10-13）。词库分 ad/abuse/porn/illegal 四类；
  引擎归一化（全角→半角、去空白与干扰符、英文小写）后走 Trie 扫描，可识别「加 微*信」「ＱＱ群」这类绕写。
  **接入点三处**：`/api/bbs` 的 post（标题+正文）/ reply / edit、`/api/comment/post`——命中即 400 拒绝，
  不落库也不发动态；对外只报类别不报具体词（命中词仅进服务端日志）。词库只增不删，收词避开中性词（自由/干部一类勿入）
- `text-moderate.ts` / `content-review.ts`：UGC **后置** AI 审核（2026-10-13）。内容发表后由 route 里的
  `after()`（来自 `next/server`，Next 16 已导出）异步送 `glm-4-flash` 复核（`GLM_TEXT_MODEL` 可覆盖，
  `TEXT_AI_ENABLED=false` 可关）：AI 判 review → 该条转「待审」（前台 `where status=0` 自动不展示），
  并回退冗余计数、撤下这条内容的动态。原则：**AI 永不自动删除**（review 只转人工）、**失败一律放行**
  （超时/报错保持公开 + 告警——异步链路里 AI 故障若转待审，会让全站内容集体消失）。后台在「评论管理 /
  论坛管理」按「待审」筛选并「通过」（`comment.setStatus` / `bbs.setPost` / `bbs.setReplyStatus`，均收 0/5/-1）。
  转待审时把判定摘要（`类别：理由`）写进三表新增的 `ai_reason` 列（varchar 200 nullable），
  后台待审行以橙字 `.ai_reason` 展示（2026-10-13）
  - ⚠️ 撤动态必须按 `news.details_data` 里的 `cid`（= 内容 id）精确匹配：`publishNews` 的 details 里都写了 `cid`。
    只按 `createTime` 会误删同一用户在同一目标下**同秒**发的另一条动态（2026-10-13 实测踩到）
  - ⚠️ 状态语义 0 正常 / 5 待审 / -1 删除，`comment`/`bbs_post`/`bbs_reply` 三表通用；冗余计数口径见
    `config.countsInTotal`（只有正常态计入），改状态一律走该公式算 delta
- **UGC 发布入口是双闸门**：今后新增任何发布入口（**含编辑入口**）都要同时挂前置 `checkSensitive*` 与后置
  `after(() => runContentReview(kind, id, text))`；编辑入口不挂即可「先发正常内容、过审后再改回敏感」绕过
- 解析器验证方法：旧项目 `code/videos/**` 抽样，按文件 hash 与 DB `video+video_info` 全字段对比
  （本地 videos/ 样本文件名≠内容 md5，是改名测试文件，不能当真值）

## 待实现（后续阶段）

- 邮箱注册 + 密码找回（新版测试.txt 新需求，需邮件服务方案）
- 新闻管理、捐赠（2013 版也无代码，仅 document/donate.xlsx）
- 录像实体文件同步（Phase B，见 scripts/sync/README.md）

## 生产部署（B1 架构，2026-09-28 定型）

**服务器：60.205.137.210（2C3.5G+4G swap），域名 saolei.wang（www/裸域主域，new.* 过渡域已 301 归一化，2026-10-25 切换）**。旧机 123.57.59.12 已退役。

- **链路：GitHub Actions 构建 → artifact → rsync 产物到服务器 → server-release.sh 发布**。
  CI 单次构建标准 `.next`，服务器端复制成备槽。完整流程见 `.github/workflows/deploy.yml`
- **⚠️ 服务器上绝对禁止 next build**（铁律，2026-09-27 一天压垮两台机器四次的教训：
  build 峰值 2.8G，3.5G 小机无论加多大内存限制都会 swap 死锁整机假死）。要构建找 CI
- **⚠️ rsync 传 .next 产物会实体化软链**：@prisma/client stub 必须在服务器端换回软链
  （server-release.sh 已内置 fix_prisma_stub，勿删）
- **pnpm 依赖挪组（dependencies↔devDependencies）必须连 pnpm-lock.yaml 一起提交**，
  否则 frozen-lockfile --prod 装出残缺 node_modules（09-28 实证）
- **生产库不放 schema 外的临时表**：db push 遇到会以数据丢失保护中止部署。
  临时表用完即删（09-28 处理过 news_backup_20260924/news_restore_check 残留）
- pm2 双槽：blue=saolei@3100(.next-blue) / green=saolei-green@3102(.next-green)，
  nginx upstream 切换；server-deploy.sh 含 flock 串行锁+孤儿 build 清杀（服务器端兜底）
- 生产 MySQL 凭据在服务器 .env；DB 备份放 /root/db-backups/

## 工程约定

- git 操作用 `xgit-saolei`（/usr/local/bin，规避受保护路径弹窗）
- Node/构建类命令前置 `env -u NODE_OPTIONS`（规避安全删除护栏）
- 本地提交原子化；**提交即 push**（网站未上线期间默认，2026-09-24 张老师指令；remote=git@github.com:shenjia/saolei.wang.git **公开仓**，历史已做敏感信息清洗，凭据一律走 env；上线后如需恢复审批制再改）
