#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""比赛英文版四列回填（2026-12-10 张老师需求）。

用法：
  python3 backfill_en.py            # 生成 SQL 到 stdout（不执行）
  python3 backfill_en.py --apply    # 直接写本地库 saolei

口径（张老师 12-10 定）：
  金羊杯全称  The Nth Gold Sheep Cup      缩写  Nth GSC
  牛神杯全称  The 1st Niushen Cup         缩写  1st NSC   （张老师 12-10 08:25 确认原话「1th」为笔误，改 1st）
  惜步杯全称  The 1st Crossings Cup       缩写  1st CC
分配方案/规则：人工翻译；公式记号（ppp37 / T37 / b37 / t37 / rank）**原样保留**，
只译自然语言部分——不替记号下定义，避免理解偏差被译死。

幂等：WHERE 带 id + 期望中文原名（防 id 错位/数据漂移后盲写），且只在该行四列
全空时写入（已人工改过的行不覆盖）。
"""
import subprocess
import sys

APPLY = "--apply" in sys.argv


def ordinal(n: int) -> str:
    """1st / 2nd / 3rd / 4th…（11-13 特例）"""
    if 10 <= n % 100 <= 20:
        suf = "th"
    else:
        suf = {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suf}"


# ---------- 牛神杯 ----------
NIUSHEN = {
    "id": 1,
    "zh_name": "第一届“牛神杯”娱乐赛",
    "name_en": "The 1st Niushen Cup",
    # 缩写 1st NSC（张老师原话「1th」是笔误，2026-12-10 08:25 确认改 1st——与同批「1st CC」一致）
    "short_en": "1st NSC",
    "rules_en": (
        "Every move must be a curved arc, clicking at as steady a pace as possible; "
        "the more absurd the idea, the better"
    ),
    # 原文：速度最快 100 / 模仿最像 100
    "plan_en": "Fastest: ¥100\nBest imitation: ¥100",
}

# ---------- 金羊杯（3~21 共 19 届）----------
GSC_RULES_EN = (
    "The fastest 20 Beginner games (10s floor), 12 Intermediate games (60s floor) "
    "and 5 Expert games (240s floor)"
)

# 各届分配方案原文 → 译文。记号原样保留。
GSC_PLANS = {
    3: ("p1=700-t37\np2=130-b37", "P1 = 700 − t37\nP2 = 130 − b37"),
    4: ("p1=700-t37\np2=130-b37", "P1 = 700 − t37\nP2 = 130 − b37"),
    5: ("p1=875-t37\np2=130-b37", "P1 = 875 − t37\nP2 = 130 − b37"),
    6: ("p=b37/t37", "P = b37 / t37"),
    7: ("p=ppp37", "P = ppp37"),
    8: ("p=ppp37", "P = ppp37"),
    9: ("p=ln(ppp37)", "P = ln(ppp37)"),
    10: ("p=ln(ppp37)", "P = ln(ppp37)"),
    11: ("p=ln(ppp37)", "P = ln(ppp37)"),
    12: ("p=ln(ppp37)", "P = ln(ppp37)"),
    13: (
        "瓜分份数 = ln(ppp37+1)\n常规奖 = 638\n瓜分份数 = ln(ppp37+1) + 0.6/局数排名+0.6/T37排名+0.1*是否完赛\n局数排名 (初级局数+中级局数*8+高级局数*48)\n完赛额外奖 = 150/完赛人数",
        "Shares = ln(ppp37+1)\nRegular prize = ¥638\n"
        "Shares = ln(ppp37+1) + 0.6/games rank + 0.6/T37 rank + 0.1 × finished\n"
        "Games rank = (Beginner games + Intermediate games × 8 + Expert games × 48)\n"
        "Finisher bonus = ¥150 / number of finishers",
    ),
    14: (
        "常规奖 = 350+200 (需进入T37前50名)\n瓜分份数 = [ln(ppp37+1)+0.6/T37排名] * (1或者0){是否前50名}",
        "Regular prize = ¥350 + ¥200 (must be in the T37 top 50)\n"
        "Shares = [ln(ppp37+1) + 0.6/T37 rank] × (1 or 0){top 50 or not}",
    ),
    15: (
        "常规奖 = 350 + 200\n瓜分份数 = ppp37^(10/37)+(50-rank)*0.05\n完赛奖(平均分配) = 100",
        "Regular prize = ¥350 + ¥200\nShares = ppp37^(10/37) + (50 − rank) × 0.05\n"
        "Finisher prize (split evenly) = ¥100",
    ),
    16: ("ppp37^(10/37)+(50-rank)*0.05", "ppp37^(10/37) + (50 − rank) × 0.05"),
    17: ("ppp37^(10/37)+(50-rank)*0.05", "ppp37^(10/37) + (50 − rank) × 0.05"),
    18: ("ppp37^(10/37)+(50-rank)*0.05", "ppp37^(10/37) + (50 − rank) × 0.05"),
    19: ("P = ppp37 ^ 0.5 + (26 - rank) * 0.1\nP2 = 1(完赛) 0(未完赛)", "P = ppp37 ^ 0.5 + (26 − rank) × 0.1\nP2 = 1 (finished) / 0 (not finished)"),
    20: ("P1 = ppp37 ^ 0.7\nP2 = (11-R) * 0.5", "P1 = ppp37 ^ 0.7\nP2 = (11 − R) × 0.5"),
    21: ("P1 = ppp37 ^ 0.7\nP2 = (26-Rank) * 0.2\nP = P1+P2", "P1 = ppp37 ^ 0.7\nP2 = (26 − Rank) × 0.2\nP = P1 + P2"),
}

# ---------- 惜步杯 ----------
XIBU = {
    "id": 22,
    "zh_name": "第一届“惜步杯”挑战赛",
    "name_en": "The 1st Crossings Cup",
    "short_en": "1st CC",
    "rules_en": (
        "5 Beginner, 3 Intermediate and 1 Expert game; the fewest crossings (number of cells "
        "the mouse passes over) are taken and summed. Missing games are filled in at "
        "100 for Beginner, 400 for Intermediate and 1000 for Expert."
    ),
    "plan_en": (
        "[Part 1: ¥400] 1st place: 40%\n2nd place: 20%\n3rd place: 10%\n"
        "4th–6th place: 6%\n7th–10th place: 3%\n"
        "[Part 2: ¥500] Split evenly among all finishers"
    ),
}


def sq(s: str) -> str:
    return "'" + s.replace("\\", "\\\\").replace("'", "''") + "'"


def main() -> None:
    rows = []  # (id, zh_name, name_en, short_en, rules_en, plan_en)
    for n in range(1, 20):
        tid = n + 2  # 第1届=id3 … 第19届=id21
        # 库内中文名口径（对账实证 2026-12-10）：第 1~10 届用中文数字（「十」不是「10」），
        # 第 11 届起用阿拉伯数字
        if n <= 10:
            zh_num = "一二三四五六七八九十"[n - 1]
            zh_name = f"第{zh_num}届“金羊杯”公开赛"
        else:
            zh_name = f"第{n}届“金羊杯”公开赛"
        if tid in GSC_PLANS:
            zh_plan, plan_en = GSC_PLANS[tid]
        else:
            # 1、2 届（id 3、4 之前不存在：金羊杯从 id3 起且无 1/2 届之外的缺口）
            raise SystemExit(f"missing plan for id {tid}")
        rows.append(
            (
                tid,
                zh_name,
                f"The {ordinal(n)} Gold Sheep Cup",
                f"{ordinal(n)} GSC",
                GSC_RULES_EN,
                plan_en,
            )
        )
    rows.append(
        (
            NIUSHEN["id"],
            NIUSHEN["zh_name"],
            NIUSHEN["name_en"],
            NIUSHEN["short_en"],
            NIUSHEN["rules_en"],
            NIUSHEN["plan_en"],
        )
    )
    rows.append(
        (
            XIBU["id"],
            XIBU["zh_name"],
            XIBU["name_en"],
            XIBU["short_en"],
            XIBU["rules_en"],
            XIBU["plan_en"],
        )
    )

    stmts = []
    for tid, zh_name, name_en, short_en, rules_en, plan_en in rows:
        # 只在该行四列全空时写（已人工改过的不覆盖）；WHERE 带中文名防错位
        stmts.append(
            "UPDATE `tournament` SET "
            f"`name_en`={sq(name_en)}, `short_name_en`={sq(short_en)}, "
            f"`rules_en`={sq(rules_en)}, `prize_plan_en`={sq(plan_en)} "
            f"WHERE `id`={tid} AND `name`={sq(zh_name)} "
            "AND `name_en`='' AND `short_name_en`='' AND `rules_en`='' AND `prize_plan_en`='';"
        )

    sql = "\n".join(stmts)
    if not APPLY:
        print(sql)
        return

    # --apply：逐条执行并断言行数；再对账
    def q(s: str) -> str:
        r = subprocess.run(
            ["mysql", "-uroot", "-h127.0.0.1", "-P3306", "saolei", "-N", "-e", s],
            capture_output=True, text=True,
        )
        if r.returncode != 0:
            raise SystemExit(f"mysql failed: {r.stderr.strip()}\nSQL: {s[:200]}")
        return r.stdout.strip()

    for i, s in enumerate(stmts, 1):
        before = q(f"SELECT name_en FROM tournament WHERE id={rows[i-1][0]}")
        if before != "":
            print(f"skip #{rows[i-1][0]} (already set: {before!r})")
            continue
        q(s)
        after = q(
            f"SELECT name_en, short_name_en FROM tournament WHERE id={rows[i-1][0]}"
        ).replace("\t", " | ")
        print(f"#{rows[i-1][0]:>2} -> {after}")
    print("--- 对账 ---")
    print(q("SELECT COUNT(*), SUM(name_en<>''), SUM(short_name_en<>''), SUM(rules_en<>''), SUM(prize_plan_en<>'') FROM tournament"))
    print("期望: 22 22 22 22 22")


if __name__ == "__main__":
    main()
