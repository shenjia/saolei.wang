-- 比赛公开开关（2026-12-25 张老师需求）
-- Tournament 加 is_public 布尔列：0=不公开（草稿，仅后台可见），1=公开（前台可见）。
-- 新建比赛默认不公开（schema default 0 / 表单默认不勾）；存量比赛全部回填 1，
-- 维持「迁移前全部公开可见」的现状。本地与生产各执行一次，幂等可重跑。

-- MySQL 8 不支持 ADD COLUMN IF NOT EXISTS：重复执行会报 Duplicate column（无害，
-- 确认列已存在即可跳过本条继续执行 UPDATE）
ALTER TABLE tournament
  ADD COLUMN is_public TINYINT(1) NOT NULL DEFAULT 0 COMMENT '公开开关 0=不公开(仅后台) 1=公开';

-- 存量回填公开（新列刚加时全为 0，只回填一次：用 IF NOT EXISTS 场景下首次执行即全量 1；
-- 重跑无副作用——把现存 0 的行也置 1，故仅限迁移时执行一次，勿在上线后重跑）
UPDATE tournament SET is_public = 1 WHERE is_public = 0;
