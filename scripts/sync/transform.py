#!/usr/bin/env python3
"""staging (saolei_mssql) -> saolei 转换入库
映射规则(与 2013 版迁移口径逐字段验证一致):
- 用户: 全量导入（**不再只导 Player_IsLive=1**）；status = 0（正常）/ -1（旧站「停用」，
  可逆，2026-10-14 张老师定：封禁≠删号）。已存在行的 status 不被覆盖（见 user INSERT 注释）
- 成绩: 时间 = (秒-1)*1000；3BVS = 值*1000；999.99/NULL = 无成绩
- 录像: IsLive=0->status 0;Check=0->10;else 20;时间同为 (秒-1)*1000
  （成绩流水 video_scores_* 按 Check=1 写入，不看 IsLive——封禁连坐隐藏的旧录像
  也是合法成绩，2026-10-16 张老师定：封禁只不上榜，历史数据全保留）
- 时间戳: MSSQL datetime 视为 +08:00 转 Unix 秒
- 动态: News_Time > 本地基线 2013-10-23 08:23:46 的插入(type=20);并为新用户补 type=10 入伍动态
- 论坛: bbs_post.is_top=旧版 Title_IsHigh「高亮」(不参与排序,仅白显);
  is_pinned=新站「真置顶」(2026-09-25 起)——旧库无此列,INSERT 不写入、
  ON DUPLICATE KEY 也不更新,重放同步不会清掉新站设置的置顶
"""
import json, math, time, secrets, hashlib
from datetime import datetime, timedelta
import pymysql

EPOCH = datetime(1970, 1, 1)
TZ8 = timedelta(hours=8)
BATCH = 2000
NEWS_BASELINE = 1382487826  # 本地 news 最大 create_time

# 海外玩家（外国人）判定以 DB 事实为准，不在代码里维护 id 名单（2026-12-11 张老师要求）：
# - 判定依据 = user.area='海外'（个人页/卡片/地区榜口径，src 侧 AREA_OVERSEAS 同源）
#   或 user.country 有值且≠'CN'（显示用国籍，2026-12-10 英文版注册新增）。
# - 全量 upsert 曾按旧库 Player_Area 覆盖 user.area（如 Michal Szoplik 旧库登记「北京」），
#   现改为「已有行的『海外』不被冲回」自保护（见 user INSERT 的 area=IF(...)）。
# - country 不在 user upsert 列集，落库值天然不被同步覆盖。
# - 存量海外名单（2026-12-11 已按证据落库 country，仅存档于项目记忆，不入仓库）：
#   9 人有码 PL/PL/AT/TH/RU/RU/DE/DE/US（4841 卡米尔·波兰、24189 迈克尔=世界榜 Kiraa96·波兰、
#   24743 托马斯·奥地利、27924 塔纳托恩·泰国、27631 德米特里·俄罗斯、35260 阿扎罗夫·俄罗斯、
#   30986/34214 马尔特舒尔茨·德国、34212 傑西·美国）；4 人无证据 country 留空
#   （5045 奥利弗、6234 罗根、27167 舒尔茨、30320 敖睿弼）——area='海外' 兜底判定。

my = pymysql.connect(host="127.0.0.1", user="root", database="saolei",
                     charset="utf8mb4", autocommit=False)
stg = pymysql.connect(host="127.0.0.1", user="root", database="saolei_mssql",
                      charset="utf8mb4", autocommit=True)
cur = my.cursor()
sc = stg.cursor()


def ux(dt):
    """naive datetime(北京时间) -> unix 秒"""
    if dt is None:
        return 0
    return int((dt - TZ8 - EPOCH).total_seconds())


def t_ms(score):
    """成绩秒 -> 毫秒(减 1 秒规则)"""
    return int((score - 1.0) * 1000 + 0.5)


def b_x1000(score):
    return int(score * 1000 + 0.5)


def run(sql, args):
    cur.execute(sql, args)


def flush(sql, rows, tag):
    for i in range(0, len(rows), BATCH):
        cur.executemany(sql, rows[i:i + BATCH])
        my.commit()
    if rows:
        print(f"  [{tag}] {len(rows)} rows", flush=True)


t0 = time.time()

# ---------- 0. 读 staging 全量到内存 ----------
print("loading staging...", flush=True)
sc.execute("SELECT Player_Id, Player_Name, Player_Password, Player_Name_Chinese, Player_Name_English,"
           " Player_Name_Net, Player_Sex, Player_Area, Player_Register_Time, Player_Email, Player_IsMaster,"
           " Player_Sum_Time_Score, Player_Sum_Time_Score_NF, Player_Sum_3BVS_Score, Player_Sum_3BVS_Score_NF,"
           " Player_Beg_Time_Score, Player_Beg_Time_Video, Player_Beg_3BVS_Score, Player_Beg_3BVS_Video,"
           " Player_Int_Time_Score, Player_Int_Time_Video, Player_Int_3BVS_Score, Player_Int_3BVS_Video,"
           " Player_Exp_Time_Score, Player_Exp_Time_Video, Player_Exp_3BVS_Score, Player_Exp_3BVS_Video,"
           " Player_Beg_Time_Score_NF, Player_Beg_Time_Video_NF, Player_Beg_3BVS_Score_NF, Player_Beg_3BVS_Video_NF,"
           " Player_Int_Time_Score_NF, Player_Int_Time_Video_NF, Player_Int_3BVS_Score_NF, Player_Int_3BVS_Video_NF,"
           " Player_Exp_Time_Score_NF, Player_Exp_Time_Video_NF, Player_Exp_3BVS_Score_NF, Player_Exp_3BVS_Video_NF,"
           " Player_Click, Player_QQ, Player_Mouse, Player_Pad, Player_Interest, Player_Year, Player_Month,"
           " Player_Image, Player_Login_Time, Player_IsLive"
           " FROM Player")
players = sc.fetchall()
print(f"  players(全部): {len(players)}", flush=True)

sc.execute("SELECT Video_Id, Video_Model, Video_Player, Video_Path, Video_IsLive, Video_Check,"
           " Video_Time, Video_Score, Video_3BV, Video_3BVS, Video_CheckBy, Video_CheckTime,"
           " Video_Click, Video_IsNoFrag FROM Video")
videos = {}
for r in sc.fetchall():
    videos[r[0]] = r
print(f"  videos: {len(videos)}", flush=True)

# 录像时间索引(算 score date 用)
vtime = {vid: ux(v[6]) for vid, v in videos.items()}

# 每用户每级别录像数(live)
vcnt = {}
for v in videos.values():
    if v[4]:  # IsLive
        key = (v[2], (v[1] or "").lower())
        vcnt[key] = vcnt.get(key, 0) + 1

# ---------- 1. 用户域 ----------
print("users...", flush=True)
now = int(time.time())
u_rows, ui_rows, us_rows, usn_rows, ust_rows, ua_rows = [], [], [], [], [], []
uid_set = set()

LV = (("Beg", "beg"), ("Int", "int"), ("Exp", "exp"))
# 列下标(与 SELECT 顺序对应)
C = {name: i for i, name in enumerate([
    "id", "name", "pass", "cn", "en", "net", "sex", "area", "reg", "email", "master",
    "sum_t", "sum_t_nf", "sum_b", "sum_b_nf",
    "beg_t", "beg_tv", "beg_b", "beg_bv",
    "int_t", "int_tv", "int_b", "int_bv",
    "exp_t", "exp_tv", "exp_b", "exp_bv",
    "beg_t_nf", "beg_tv_nf", "beg_b_nf", "beg_bv_nf",
    "int_t_nf", "int_tv_nf", "int_b_nf", "int_bv_nf",
    "exp_t_nf", "exp_tv_nf", "exp_b_nf", "exp_bv_nf",
    "click", "qq", "mouse", "pad", "interest", "year", "month", "image", "login", "live"])}


def score_fields(p, lv, nf):
    """返回 (time_ms, b3bvs_x1000, time_video, b3bvs_video, time_date, b3bvs_date)"""
    sfx = "_nf" if nf else ""
    st = p[C[f"{lv}_t{sfx}"]]
    sb = p[C[f"{lv}_b{sfx}"]]
    tm = tb = None
    tv = bv = None
    td = bd = None
    if st is not None and st < 999.99:
        tm = t_ms(st)
        tv = p[C[f"{lv}_tv{sfx}"]]
        td = vtime.get(tv, 0)
    if sb is not None and sb > 0:
        tb = b_x1000(sb)
        bv = p[C[f"{lv}_bv{sfx}"]]
        bd = vtime.get(bv, 0)
    return tm, tb, tv, bv, td, bd


for p in players:
    pid = p[C["id"]]
    uid_set.add(pid)
    reg = ux(p[C["reg"]])
    # last_login_time：Player_Login_Time(北京时间) -> unix 秒
    # 2026-10-13 补：原 SELECT 有该列、INSERT 却漏写，导致旧站 3.4 万用户
    # 「最近登录」全为 0（仅新站注册/登录过的账号有值）
    # 2026-10-14 补：status 按旧站 Player_IsLive 映射（0=正常 / -1=停用）——
    # 「停用」≠ 删号（Live_Action.asp 是可逆开关），这些账号必须在 user 表里有行，
    # 否则其录像/评论/帖子在新站变成无主引用（曾致 2844 条录像显示不出上传者）
    u_rows.append((pid, (p[C["cn"]] or "")[:12], (p[C["en"]] or "")[:32],
                   1 if p[C["sex"]] else 0, "1" if p[C["image"]] else "0",
                   (p[C["area"]] or "")[:12],
                   0 if p[C["live"]] else -1, reg, 0, ux(p[C["login"]])))
    y, m = p[C["year"]] or 0, p[C["month"]] or 0
    bday = 0
    if y and m:
        try:
            d = datetime(int(y), int(m), 1)
            # 1900 = 旧站 MSSQL datetime 零值占位年，视为未填（2026-11-10 与 birth.ts 统一口径）
            bday = ux(d) if 1901 <= d.year <= 2100 else 0
        except (ValueError, OverflowError):
            bday = 0
    ui_rows.append((pid, (p[C["qq"]] or "")[:20], (p[C["net"]] or "")[:32], bday,
                    (p[C["mouse"]] or "")[:60], (p[C["pad"]] or "")[:60], "",
                    (p[C["interest"]] or "")[:150], reg, 0))
    # scores
    for nf, rows in ((False, us_rows), (True, usn_rows)):
        bt, bb, btv, bbv, btd, bbd = score_fields(p, "beg", nf)
        it, ib, itv, ibv, itd, ibd = score_fields(p, "int", nf)
        et, eb, etv, ebv, etd, ebd = score_fields(p, "exp", nf)
        # 有初级成绩但 3BV 未达限界：初级 3BV/s 记 0，并允许参与总计；无初级成绩仍为 NULL
        if bt is not None and bb is None:
            bb = 0
        sum_t = (bt + it + et) if (bt is not None and it is not None and et is not None) else 0
        sum_b = (bb + ib + eb) if (bb is not None and ib is not None and eb is not None) else 0
        rows.append((pid, bt, bb, it, ib, et, eb, sum_t, sum_b,
                     btv, bbv, itv, ibv, etv, ebv, btd, bbd, itd, ibd, etd, ebd, now, 0))
    # stat
    ust_rows.append((pid, int(p[C["click"]] or 0),
                     vcnt.get((pid, "beg"), 0), vcnt.get((pid, "int"), 0), vcnt.get((pid, "exp"), 0), reg))
    # auth(仅新用户)
    salt = hashlib.md5(secrets.token_bytes(16)).hexdigest()
    plain = p[C["pass"]] or ""
    pw = hashlib.md5((plain + salt).encode("utf-8", "replace")).hexdigest()
    ua_rows.append((pid, (p[C["name"]] or "")[:64], pw, salt, 100 if p[C["master"]] else 0, reg, 0))

run("SELECT id FROM user_auth", ())
existing_auth = {r[0] for r in cur.fetchall()}
ua_rows = [r for r in ua_rows if r[0] not in existing_auth]
# 防 username 唯一冲突:与现有不同 id 的 username 冲突则跳过并记录
run("SELECT id, username FROM user_auth", ())
name_owner = {r[1]: r[0] for r in cur.fetchall()}
ua_final = []
for r in ua_rows:
    owner = name_owner.get(r[1])
    if owner is not None and owner != r[0]:
        print(f"  [auth-skip] username 冲突 id={r[0]} name={r[1]!r} 已被 id={owner} 占用", flush=True)
        continue
    ua_final.append(r)

# 注意：ON DUPLICATE 刻意**不含 status** —— 已存在行的封禁状态由新站自己管
# （否则旧站 IsLive=1 会把新站后台手动封禁的账号刷回正常）。旧站「新停用」的老账号
# 用 scripts/sync/backfill-banned-users.py 重跑即可回填 status=-1（单向：只封不解）。
# 注意2：area 更新带「海外」自保护（2026-12-11 起）——已有行的 area='海外' 不被旧库
# 值冲回（旧库把外国人登记成「北京/澳门」等），海外判定以 DB 事实为准，代码无 id 名单。
flush("""INSERT INTO user (id,chinese_name,english_name,sex,avatar,area,status,create_time,update_time,last_login_time)
       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
       chinese_name=VALUES(chinese_name),english_name=VALUES(english_name),sex=VALUES(sex),
       avatar=VALUES(avatar),area=IF(user.area='海外','海外',VALUES(area)),
       last_login_time=GREATEST(last_login_time,VALUES(last_login_time))""", u_rows, "user")
flush("""INSERT INTO user_info (id,qq,nickname,birthday,mouse,pad,self_intro,interest,create_time,update_time)
       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
       qq=VALUES(qq),nickname=VALUES(nickname),birthday=VALUES(birthday),mouse=VALUES(mouse),
       pad=VALUES(pad),interest=VALUES(interest)""", ui_rows, "user_info")
score_cols = "beg_time,beg_3bvs,int_time,int_3bvs,exp_time,exp_3bvs,sum_time,sum_3bvs," \
             "beg_time_video,beg_3bvs_video,int_time_video,int_3bvs_video,exp_time_video,exp_3bvs_video," \
             "beg_time_date,beg_3bvs_date,int_time_date,int_3bvs_date,exp_time_date,exp_3bvs_date,create_time,update_time"
score_upd = ",".join(f"{c}=VALUES({c})" for c in score_cols.split(",") if c not in ("create_time", "update_time"))
for table, rows in (("user_scores", us_rows), ("user_scores_nf", usn_rows)):
    flush(f"INSERT INTO {table} (id,{score_cols}) VALUES ({','.join(['%s'] * 23)}) "
          f"ON DUPLICATE KEY UPDATE {score_upd}", rows, table)
flush("""INSERT INTO user_stat (id,clicks,beg_videos,int_videos,exp_videos,create_time)
       VALUES (%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
       clicks=VALUES(clicks),beg_videos=VALUES(beg_videos),int_videos=VALUES(int_videos),exp_videos=VALUES(exp_videos)""",
      ust_rows, "user_stat")
flush("""INSERT IGNORE INTO user_auth (id,username,password,salt,role,create_time,update_time)
       VALUES (%s,%s,%s,%s,%s,%s,%s)""", ua_final, "user_auth")
print(f"users done {time.time()-t0:.0f}s", flush=True)

# ---------- 2. 录像域 ----------
print("videos...", flush=True)
v_rows, vi_rows, vst_rows = [], [], []
vs_rows = {k: [] for k in ("beg", "int", "exp", "beg_nf", "int_nf", "exp_nf")}
run("SELECT id FROM video_info", ())
existing_vinfo = {r[0] for r in cur.fetchall()}
# 2026-10-17 称号快照制：录像行内嵌上传时刻快照（按高级成绩流水重放，严格早于 create_time；
# 与 backfill-title-snapshot.py 同口径）。旧库无 video_scores_exp 时（首次全量基线）全 0，
# 由 backfill-title-snapshot.py 统一回填。
run("SELECT user, score_time, create_time FROM video_scores_exp WHERE score_time > 0", ())
_exp_flows = {}
for u, s, ct in cur.fetchall():
    _exp_flows.setdefault(u, []).append((ct or 0, s))
for _lst in _exp_flows.values():
    _lst.sort()

def _exp_before(uid, ct):
    lst = _exp_flows.get(uid)
    if not lst:
        return 0
    best = 0
    for fct, s in lst:
        if fct >= ct:
            break
        if best == 0 or s < best:
            best = s
    return best

for vid, v in videos.items():
    (_, model, player, path, islive, check, vtime_dt, score, bv, b3bvs, checkby, checktime, click, nf) = v
    level = (model or "").lower()
    if level not in ("beg", "int", "exp"):
        continue
    status = 0 if not islive else (10 if not check else 20)
    ct = ux(vtime_dt)
    rt = ux(checktime)
    v_rows.append((vid, level, player, status,
                   checkby if checkby else None, rt if rt else None, ct, 0,
                   _exp_before(player, ct or 0)))
    real_ms = t_ms(score) if score is not None else 0
    b3bv = int(round(bv)) if bv is not None else 0
    if vid in existing_vinfo:
        vi_rows.append((b3bv, real_ms, vid))  # 仅校准 board_3bv/real_time
    else:
        vi_rows.append((vid, (path or "")[:100], "", "", "", 1 if nf else 0, "", b3bv, real_ms, ct, 0))
    vst_rows.append((vid, int(click or 0), ct))
    # 流水条件按 Check（审核通过）而非 status==20（2026-10-16 张老师定）：
    # 旧站封禁账号会连坐把全部录像 IsLive=0（实证：正常用户 0 部 IsLive=0，
    # 3038 部 IsLive=0 全属停用账号）——这些是审核通过的合法成绩，
    # 封禁只剥夺上榜资格，动态军衔重放/晋升回填/3BV 收集都要用到它们的流水。
    if check and score is not None:
        s3 = b_x1000(b3bvs) if b3bvs is not None else 0
        vs_rows[level].append((vid, player, real_ms, s3, ct))
        if nf:
            vs_rows[level + "_nf"].append((vid, player, real_ms, s3, ct))

# video_info: 新行全量插入;已存在行仅校准 board_3bv/real_time
# 注意:新行元组为 11 元(与 INSERT 列数一致),已存在行为 3 元(校准用)
vi_new = [r for r in vi_rows if len(r) == 11]
vi_upd = [r for r in vi_rows if len(r) == 3]

# 2026-10-13 张老师要求:录像域改「同事务写」。
# 原实现 4 张表各自 flush(各自 commit)——video 先落库、video_info 后落库之间存在窗口;
# 落在窗口里时 /video 按时间排序(取 video 最新 20 条再补 video_info,缺 info 的静默丢弃)
# 会整页渲染「暂无数据」而左下角总数照常(2026-10-13 14:04 实测踩到)。
# 现按 id 分批(每批 BATCH 个 id),同批的 video / video_info / video_stat / video_scores_*
# 在**同一事务**内提交:对外任意时刻只有「整批可见」或「整批不可见」,不存在半截状态。
SQL_VIDEO = """INSERT INTO video (id,level,user,hash,status,review_user,review_time,create_time,update_time,exp_time)
       VALUES (%s,%s,%s,'',%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
       level=VALUES(level),user=VALUES(user),status=VALUES(status),
       review_user=VALUES(review_user),review_time=VALUES(review_time),create_time=VALUES(create_time),exp_time=VALUES(exp_time)"""
SQL_VI_NEW = """INSERT INTO video_info (id,filepath,signature,software,version,noflag,board,board_3bv,real_time,create_time,update_time)
       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)"""
SQL_VI_UPD = "UPDATE video_info SET board_3bv=%s, real_time=%s WHERE id=%s"
SQL_VST = """INSERT INTO video_stat (id,clicks,create_time) VALUES (%s,%s,%s)
       ON DUPLICATE KEY UPDATE clicks=VALUES(clicks)"""
SQL_VS = {key: f"""INSERT INTO video_scores_{key} (id,user,score_time,score_3bvs,create_time)
       VALUES (%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE
       user=VALUES(user),score_time=VALUES(score_time),score_3bvs=VALUES(score_3bvs)"""
          for key in vs_rows}


def index_by(rows, idx):
    """行列表按 idx 列建索引(同 id 可能多行,保持原顺序)"""
    d = {}
    for r in rows:
        d.setdefault(r[idx], []).append(r)
    return d


v_idx = index_by(v_rows, 0)
vin_idx = index_by(vi_new, 0)
viu_idx = index_by(vi_upd, 2)
vst_idx = index_by(vst_rows, 0)
vs_idx = {k: index_by(rows, 0) for k, rows in vs_rows.items()}

n_txn = 0
for i in range(0, len(v_rows), BATCH):
    chunk_ids = [r[0] for r in v_rows[i:i + BATCH]]  # 本批 id(v_rows 与其余表 id 同源)
    cur.executemany(SQL_VIDEO, [r for cid in chunk_ids for r in v_idx[cid]])
    rows = [r for cid in chunk_ids for r in vin_idx.get(cid, [])]
    if rows:
        cur.executemany(SQL_VI_NEW, rows)
    rows = [r for cid in chunk_ids for r in viu_idx.get(cid, [])]
    if rows:
        cur.executemany(SQL_VI_UPD, rows)
    rows = [r for cid in chunk_ids for r in vst_idx.get(cid, [])]
    if rows:
        cur.executemany(SQL_VST, rows)
    for key in vs_rows:
        rows = [r for cid in chunk_ids for r in vs_idx[key].get(cid, [])]
        if rows:
            cur.executemany(SQL_VS[key], rows)
    my.commit()  # 一批 id 的全部表一次提交(同事务)
    n_txn += 1
print(f"  [video/info/stat/scores 同事务] {len(v_rows)} ids / {n_txn} 事务", flush=True)
print(f"videos done {time.time()-t0:.0f}s", flush=True)

# ---------- 3. 评论(全量,表原为空) ----------
print("comments...", flush=True)
sc.execute("SELECT Comment_Id, Comment_Video, Comment_Player, Comment_Text, Comment_Time, Comment_Rank FROM Comment")
cm_rows = []
for cid, cv, cp, text, ctime, rank in sc.fetchall():
    ts = ux(ctime)
    cm_rows.append((cid, cv, cp, int((rank or 0) + 0.5), text or "", 0, 0, ts, 0))
# 2026-10-17 称号快照制：user_score 已删；exp_time/ranked 快照由 backfill-title-snapshot.py 统一回填（此处先 0 占位）
flush("""INSERT IGNORE INTO comment (id,video,user,exp_time,ranked,content,status,create_time,update_time)
       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""", cm_rows, "comment")
# 评论数回写 video_stat.comments
print("  backfill video_stat.comments", flush=True)
run("""UPDATE video_stat s JOIN (SELECT video, COUNT(*) c FROM comment GROUP BY video) x
     ON s.id=x.video SET s.comments=x.c""", ())
my.commit()
print(f"comments done {time.time()-t0:.0f}s", flush=True)

# ---------- 4. 动态 ----------
print("news...", flush=True)
run("SELECT COUNT(*) FROM news WHERE create_time > %s", (NEWS_BASELINE,))
news_done_already = cur.fetchone()[0] > 0
if news_done_already:
    print("  [skip] news 已有增量数据(非幂等段,避免重复)", flush=True)
else:
    # 现有 type=10 用户集合 + 最大 id
    run("SELECT DISTINCT user FROM news WHERE type=10", ())
    has_newbie = {r[0] for r in cur.fetchall()}
    # 2026-10-17 称号快照制：exp_time 快照按高级成绩流水重放（_exp_flows 录像域已建；
    # 入伍含同刻、破纪录严格早于，与 backfill-title-snapshot.py 同口径）

    def exp_at(uid, ct, inclusive):
        if not inclusive:
            return _exp_before(uid, ct)
        lst = _exp_flows.get(uid)
        if not lst:
            return 0
        best = 0
        for fct, s in lst:
            if fct > ct:
                break
            if best == 0 or s < best:
                best = s
        return best

    sc.execute("""SELECT News_Id, News_Time, News_Video, News_Player, News_Model, News_Thing, News_Score, News_Grow
                FROM News WHERE News_IsLive=1 AND News_Time > '2013-10-23 08:23:46' ORDER BY News_Id""")
    seen = set()
    n_rows = []
    lv_map = {"初级": "beg", "中级": "int", "高级": "exp"}
    for nid, ntime, nvideo, nplayer, nmodel, nthing, nscore, ngrow in sc.fetchall():
        lv = lv_map.get(nmodel or "")
        if lv is None or nvideo not in videos:
            continue
        key = (nvideo, nthing)
        if key in seen:
            continue
        seen.add(key)
        if nthing == "时间":
            od = "time"
            cr = t_ms(nscore)
            org = t_ms(nscore + (ngrow or 0)) if ngrow else 0
        else:
            od = "3bvs"
            cr = b_x1000(nscore)
            org = b_x1000(nscore - (ngrow or 0)) if ngrow else 0
            if org < 0:
                org = 0
        details = json.dumps({"lv": lv, "od": od, "or": str(org), "cr": str(cr), "nf": 0}, separators=(",", ":"))
        n_rows.append((ux(ntime), 1, 20, nplayer, 0, nvideo, details, exp_at(nplayer, ux(ntime), False)))

    # 入伍动态:用户首个凑齐三级别的时刻(按录像时间)
    seen_lv = {}
    for vid, v in sorted(videos.items(), key=lambda kv: (ux(kv[1][6]) or 0, kv[0])):
        (_, model, player, path, islive, check, vtime_dt, *_rest) = v
        level = (model or "").lower()
        if level not in ("beg", "int", "exp") or not islive:
            continue
        if player in has_newbie:
            continue
        s = seen_lv.setdefault(player, set())
        s.add(level)
        if len(s) == 3:
            ct0 = ux(vtime_dt) or now
            n_rows.append((ct0, 0, 10, player, 0, 0, "[]", exp_at(player, ct0, True)))
            has_newbie.add(player)
    # 合并后按 (create_time, newbie 优先) 排序插入,保证 id 序=时间序(游标分页依赖)
    n_rows.sort(key=lambda r: (r[0], r[1]))
    ins_rows = [(t, u, exp, 0, ref, det, ct) for ct, _o, t, u, exp, ref, det, _ in n_rows]
    flush("""INSERT INTO news (type,user,exp_time,ranked,reference,details_data,create_time)
           VALUES (%s,%s,%s,%s,%s,%s,%s)""", ins_rows, "news(all)")
print(f"news done {time.time()-t0:.0f}s", flush=True)

# ---------- 5. 论坛 ----------
print("bbs...", flush=True)
sc.execute("""SELECT Title_Id, Title_Get_Id, Title_Name, Title_Player, Title_Text,
            Title_Post_Time, Title_Edit_Time, Title_Reply_Time, Title_Click, Title_Reply,
            Title_IsHigh, Title_IsNice, Title_IsLock, Title_Model FROM Title ORDER BY Title_Id""")
titles = sc.fetchall()
board_map = {"Notice": 0, "Skill": 1, "Other": 2, "Ask": 3}
# 每帖最后回复人
last_reply_user = {}
for t in titles:
    getid = t[1] or 0
    if getid > 0:
        last_reply_user[getid] = t[3]  # 按 id 升序,后者覆盖
p_rows, r_rows = [], []
for (tid, getid, name, player, text, ptime, etime, rtime, click, reply, high, nice, lock, model) in titles:
    ts = ux(ptime)
    if (getid or 0) > 0:
        r_rows.append((tid, getid, player, text or "", 0, ts, ux(etime)))
    else:
        board = board_map.get(model or "", 2)
        p_rows.append((tid, board, player, (name or "")[:100], text or "",
                       int(reply or 0), int(click or 0),
                       # is_top 位置对应 Title_IsHigh=高亮(非置顶);is_pinned 不在此处写入
                       1 if high else 0, 1 if nice else 0, 1 if lock else 0, 0,
                       ux(rtime), last_reply_user.get(tid, 0), ts, ux(etime)))
flush("""INSERT INTO bbs_post (id,board,user,title,content,replies,clicks,is_top,is_nice,is_locked,status,
       last_reply_time,last_reply_user,create_time,update_time)
       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
       ON DUPLICATE KEY UPDATE replies=VALUES(replies),clicks=VALUES(clicks),is_top=VALUES(is_top),
       is_nice=VALUES(is_nice),is_locked=VALUES(is_locked),last_reply_time=VALUES(last_reply_time),
       last_reply_user=VALUES(last_reply_user)""", p_rows, "bbs_post")
flush("""INSERT INTO bbs_reply (id,post,user,content,status,create_time,update_time)
       VALUES (%s,%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE content=VALUES(content)""",
      r_rows, "bbs_reply")
print(f"bbs done {time.time()-t0:.0f}s", flush=True)

# ---------- 6. 历程 / 站内信 ----------
print("history/message...", flush=True)
sc.execute("SELECT History_Id, History_Player, History_Time, History_Text FROM History")
h_rows = []
for hid, hp, htime, htext in sc.fetchall():
    ym = htime.strftime("%Y-%m") if htime else ""
    if not ym:
        continue
    ts = ux(htime)
    h_rows.append((hp, ym, (htext or "")[:500], ts, 0))
flush("""INSERT INTO history (`user`,`year_month`,`content`,`create_time`,`update_time`)
       VALUES (%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE content=VALUES(content)""", h_rows, "history")

sc.execute("SELECT Message_Id, Message_Text, Message_From, Message_To, Message_Time, Message_Read FROM Message")
m_rows = []
for mid, mtext, mf, mt, mtime, mread in sc.fetchall():
    ts = ux(mtime)
    m_rows.append((mid, mf, mt, (mtext or "")[:200], 1 if mread else 0, 0, ts, 0))
flush("""INSERT INTO message (id,from_user,to_user,content,is_read,is_system,create_time,update_time)
       VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE is_read=VALUES(is_read)""",
      m_rows, "message")

print(f"ALL DONE {time.time()-t0:.0f}s", flush=True)
my.close()
stg.close()
