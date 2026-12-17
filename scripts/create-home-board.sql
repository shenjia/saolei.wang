-- 首页重板块快照表（2026-12-17 张老师「根治首页卡几秒」）
-- 登录态实时盐换键后新键 miss，撞上的首个登录访客要在请求内阻塞重建重 SQL
-- （新闻全部档合并口径 ~2s、头条多路聚合 2~4s）。本表把板块行集结果落 DB：
-- 读端恒表值毫秒级；盐（内容水位）变化 → 旧值立即返回 + 后台串行重算换行，
-- 任何访客零阻塞。与 home_metric 同模式，value 为行集 JSON 故用 MEDIUMTEXT。
-- 幂等：可重复执行（部署序差安全——代码读不到表会降级直算）。
CREATE TABLE IF NOT EXISTS home_board (
  board_key varchar(80) NOT NULL,
  value MEDIUMTEXT NOT NULL,
  watermark varchar(255) NOT NULL DEFAULT '',
  update_time bigint NOT NULL DEFAULT '0',
  PRIMARY KEY (board_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
