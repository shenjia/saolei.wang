// 扫雷术语表（2026-11-30 张老师需求：全局搜索增加「术语」匹配项，直接给出定义）
// 数据来源（抓取落盘）：①站内 /page/help/word（site 官方口径，重复条目优先用它）
// ②https://gitee.com/ee55/saolei_website_article/blob/master/[5.教程.术语]扫雷术语介绍.md（最全）
// ③https://openms.top/docs/zh/guide/minesweeper/terminology（补 伪FL 等）
// ④站内 bbs/227「扫雷术语介绍」（3BV 详解帖，无新增条目）
// 公式一律转纯文本；aliases 供搜索匹配（小写比对）。

export interface MsTerm {
  /** 术语主名（展示用） */
  name: string;
  /** 搜索别名（含英文名/简称/中文旧称），匹配时与 name 一起参与 */
  aliases?: string[];
  /** 定义（纯文本，可直接展示） */
  def: string;
}

export const MS_TERMS: MsTerm[] = [
  // ---- 基础 / 成绩类 ----
  { name: "rTime", aliases: ["time", "real time", "实际用时"], def: "本局从第一次左击开始计时，到踩雷失败或扫开全部非雷格为止的实际用时，精确到 0.01 秒。" },
  { name: "Est Rtime", aliases: ["est", "estim", "estimated real time"], def: "预计用时：点雷失败结束时，假设接下来 3BV/s 保持不变，推算扫完全局总共需要的时间。" },
  { name: "Sum", aliases: ["总和"], def: "初级、中级、高级成绩相加得出的总成绩。" },
  { name: "Sub", aliases: ["小于"], def: "小于某数值，如高级 Sub50 表示高级 Time < 50 秒。" },
  { name: "Sup", aliases: ["大于"], def: "大于某数值，如高级 3BV/s Sup4 表示高级 3BV/s ≥ 4。" },
  { name: "cell0~cell8", def: "数字 0 到数字 8 在局面中的数量统计（数字 0 在局面上不显示）。" },
  { name: "mode", aliases: ["游戏模式"], def: "游戏模式：beg 初级（8×8/10 雷）、int 中级（16×16/40 雷）、exp 高级（16×30/99 雷）、custom 自定义、cheat 作弊等。" },

  // ---- 操作术语 ----
  { name: "left", aliases: ["左击"], def: "左击操作次数（不含双击）。@之前为总数，@之后为平均每秒左击数。" },
  { name: "right", aliases: ["右击"], def: "右击（标雷）操作次数（不含双击）。@之前为总数，@之后为平均每秒右击数。" },
  { name: "flags", aliases: ["标雷"], def: "标雷的数量，先标雷后取消的不计。" },
  { name: "double", aliases: ["双击"], def: "双击操作次数：左右键同时按下（也指左键连按两次）。@之前为总数，@之后为平均每秒双击数。" },
  { name: "chording", aliases: ["双击"], def: "双击，指左键、右键同时按下的操作，用于一次打开周围已正确标完雷的数字周围全部方块。" },
  { name: "Cl", aliases: ["cl", "click", "总点击"], def: "总操作次数 = 左击 + 右击 + 双击。@之前为总数，@之后为平均每秒操作数。" },
  { name: "Cl/s", aliases: ["cls"], def: "平均每秒操作次数（含左击、右击、双击）。" },
  { name: "Ce", aliases: ["ces", "effective clicks", "有效点击"], def: "有效点击数：能推进局面的操作数（打开非雷格、在周围已正确标雷的数字上双击、首次正确标雷）。错标/取消标雷/无效双击均不计。" },
  { name: "Leff", aliases: ["l-eff", "左键有效点击"], def: "左键有效点击数：使局面发生实质性、积极改变的左击数。" },
  { name: "Reff", aliases: ["r-eff", "右键有效点击"], def: "右键有效点击数：使局面发生实质性、积极改变的右击数。" },
  { name: "Deff", aliases: ["d-eff", "双击有效点击"], def: "双击有效点击数：使局面发生实质性、积极改变的双击数。" },
  { name: "FL", aliases: ["fl", "标雷扫法", "飞标"], def: "标雷扫法：使用左键且至少使用一次右键或双击解开局面的扫法（旧称「飞标」）。" },
  { name: "NF", aliases: ["nf", "no flag", "盲扫"], def: "盲扫：只用左键、不标雷（不用右键或双击）解开局面的扫法。" },
  { name: "伪FL", def: "以 NF 思路为主、辅以零星提高效率的标雷的扫法，常见于从 NF 向 FL 转型的过程。" },
  { name: "1.5 Click", aliases: ["1.5 click", "1.5click"], def: "一种提速技巧：右键按下标雷不弹起，移到目标数字后左右键同时在目标数字上弹起完成双击。" },
  { name: "Flags used", def: "被用于双击开空的标雷数。" },
  { name: "Unflags", def: "取消标雷次数。" },
  { name: "Waste flags", def: "未被使用的标雷。" },

  // ---- 局面指标 ----
  { name: "Op", aliases: ["ops", "openings", "空"], def: "空（的个数）：局面中数字 0（无数字格）的八连通域个数。" },
  { name: "Isl", aliases: ["isls", "islands", "岛"], def: "岛（的个数）：将空及其边缘、雷删除后，其余部分的八连通域个数。" },
  { name: "3BV", aliases: ["3bv", "bv", "bechtel's board benchmark value"], def: "仅用左键解开当前局面所需的理论最少左击数，用于粗略评估局面难度。初级/中级/高级纪录录像分别需 3BV ≥ 2/30/100 才被排行榜承认。" },
  { name: "3BVO", def: "3BV + 2×(Op−1)。" },
  { name: "Solved 3BV", def: "已经扫开的 3BV；一个 Op 未全部打开则不计入。" },
  { name: "completion", aliases: ["完成度", "局面完成度"], def: "局面完成度 = Solved 3BV / 3BV，即已点开的 3BV 与总 3BV 之比。" },
  { name: "ZiNi", def: "解开当前局面所需的理论最少操作次数（含左击、右击、双击）。计算是 NP 难题，主流软件采用估算（贪婪/仿人类/随机三种算法）。@之前为总数，@之后为平均每秒解开的个数。" },
  { name: "H. ZiNi", aliases: ["h zini", "human zini"], def: "仿人类算法的 ZiNi。" },
  { name: "DOMS", aliases: ["doms", "最优点击", "最少点击"], def: "Deterministically Optimal Minesweeper Solver（qqwref/doms）：已知全部雷位时解开当前局面所需的最少点击数，前沿动态规划求得的精确最优解（非 ZiNi 式估计）。本站数据面板的 DOMS 行即此值。" },
  { name: "G. ZiNi", aliases: ["g zini", "greedy zini"], def: "贪婪算法的 ZiNi，通常 H. ZiNi > G. ZiNi。" },
  { name: "R. ZiNi", aliases: ["r zini", "random zini"], def: "随机算法的 ZiNi。" },
  { name: "8-Way ZiNi", def: "局面旋转 90 度×4 加镜像后旋转×4，共 8 次计算取最小值的 ZiNi（消除旋转导致的计算差异）。" },
  { name: "Pttazini", def: "PTTACGfans 的 ZiNi 改进算法，目前最少点击次数方面最好的结果。" },

  // ---- 基本实力指标 ----
  { name: "3BV/s", aliases: ["3bvs", "bvs"], def: "3BV ÷ 实际用时，代表每秒能解决几个 3BV，是衡量扫雷速度的重要指标，与 Time 并列设立世界纪录。" },
  { name: "Corr", aliases: ["correctness", "准确率"], def: "有效点击效率 = Ce / Cl，全部操作中真正推进局面的操作占比，反映点击准确率。" },
  { name: "ThrP", aliases: ["throughput", "吞吐效率", "破空率"], def: "吞吐效率 = 已完成 3BV / Ce，去除废操后平均每个有效操作解决的 3BV。NF 扫法下能否点出关键 Op 对 ThrP 有决定性影响，故也称破空率。" },
  { name: "IOE", aliases: ["index of efficiency"], def: "效率指标 = 3BV / Cl（即 Corr×ThrP），平均每个操作解决的 3BV，反映总体解局效率。" },
  { name: "ZNE", def: "ZiNi 效率 = ZiNi / Cl。NF 扫法下无意义，标雷局反映标雷模式的操作效率。" },
  { name: "HZNE", def: "H. ZiNi / Cl。" },
  { name: "ZNT", def: "ZiNi 吞吐 = ZiNi / Ce。" },
  { name: "HZNT", def: "H. ZiNi / Ce。" },
  { name: "path", aliases: ["distance", "路程", "距离"], def: "鼠标移动路线的长度（像素）。格子边长统一归一化为 16 像素，局面中每个方块的边长称为一个格子距离。" },
  { name: "CPath", aliases: ["click path"], def: "每两次点击位置之间的距离之和（像素）。" },

  // ---- 复杂实力指标 ----
  { name: "RQP", aliases: ["rapport qualité prix"], def: "(Time+1)×Time / 已完成 3BV，越小越好。" },
  { name: "QG", aliases: ["quality grade", "质量分"], def: "Time^1.7 / 已完成 3BV，越小越好，是计算 STNB 的中间量。" },
  { name: "STNB", aliases: ["stnb", "尸体牛逼"], def: "综合评分（系数：初级 36、中级 162、高级 435）：系数 / QG × (已完成3BV/3BV)^0.5，衡量一局游戏（包括失败尸体）体现的竞速水平，越大越好，现已取代 RQP。" },
  { name: "IODE", def: "距离效率 = 已完成 3BV / (path/16)，反映规划能力和手稳程度。" },
  { name: "IOPE", def: "路程效率 = CPath / path，反映手稳程度。" },
  { name: "Move", aliases: ["movespeed", "移速"], def: "鼠标指针移动速度 = path / time，单位像素/秒。" },
  { name: "IOS", aliases: ["index of speed"], def: "已废弃。速度指标 = log(已完成3BV) / log(Time)，越小越好。" },
  { name: "OBV", def: "已废弃。Schu 优化局面值：数字数与 3BV、Op 的加权（高级 0.38×数字+0.23×3BV+0.99×Op）。" },
  { name: "pLuck", def: "濮天翌提出的后验开率：每次猜雷正确概率 p 取 −log10(p) 并累加，以对数概率衡量运气成分。" },

  // ---- 统计 / 其他 ----
  { name: "Ranks", aliases: ["rank"], def: "局面彻底完成时给出的指标：【当前级别当前扫法的时间排名】/【3BV/s 排名】 of 【该级别已完成总局数】。" },
  { name: "pb", aliases: ["personal best", "个人纪录"], def: "每个难度级别的各个 BV 局面的个人最好成绩。" },
  { name: "Hopsing", aliases: ["双破"], def: "同一局同时创造个人的 Time 和 3BV/s 纪录，即双破。" },
  { name: "UPK", aliases: ["unfair prior knowledge"], def: "可重新开始同一局面的游戏模式。由于用到不公平的先验知识，属作弊模式，录像不参与排名。" },
  { name: "Board Cycles", aliases: ["局面循环"], def: "Windows XP 自带扫雷因伪随机数生成算法缺陷，循环重复出现同一局面及其平移、旋转局面的 Bug。" },
  { name: "dreamboard", aliases: ["梦幻图"], def: "梦幻图：泛指 3BV 小、猜雷少的好图；也特指历史上著名的局面循环中级局面，有玩家找规律后靠 UPK 取得惊人成绩。" },
  { name: "minute barrier", aliases: ["分障"], def: "分障：常有玩家在 60 秒大关受阻很久，特指 Time 突破 60s 时遇到的瓶颈。" },
  { name: "Elmar's Syndrome", aliases: ["艾尔玛综合征"], def: "艾尔玛综合征：连续取得且长期未能突破同一成绩（精确到秒）的现象。" },
  { name: "MB", aliases: ["miss block"], def: "整个局面都完成，但有一个方块因忽视而没有点开的情况。" },
  { name: "LC", aliases: ["lose on the last click"], def: "打开最后一个方格时不幸踩雷。" },

  // ---- 中文术语 ----
  { name: "破空", def: "一种解局方法论：通过猜测预判空可能的位置并提前打开，减少在空边缘的点击次数。" },
  { name: "翻墙", def: "一种解局方法论：试图点击成排的雷背后的区域，以降低解局难度、打破僵局。" },
  { name: "跳判", def: "一种解局方法论：判雷顺序与操作处理顺序不同——先连续判雷，再按相反顺序操作处理，以优化鼠标路径、提高流畅度。" },
  { name: "全标", def: "标雷数量较多的扫法，通常高级标雷超过 80 就可称全标扫法。" },
  { name: "尸体", def: "扫到一半点到雷游戏结束、然后保存的录像（STNB 的「尸」即由此来）。" },
  { name: "欠债", def: "高级 Time 按整数计时的头部成绩出现断层，如只有 41.35(42)、44.21(45)，称欠 43、44。" },
  { name: "还债", def: "扫出断层里缺的整数秒成绩，如 42.77(43) 补上了 43 秒，称把 43 秒还上了。" },
  { name: "梁山分", aliases: ["lsf"], def: "根据全国顶尖玩家数据动态评估玩家水平的评分：lsf = 0.97×软实力 + 0.03×软NF实力；软实力 = 6×初级 + 14×中级 + 20×高级，各级别为 time/bvs/STNB 三参数加权（基准 100 ≈ 世界 .5 前 20 人均值）。" },
];

/** 术语匹配：q 与 name/aliases 小写比对。exact > startsWith > includes。
 *  返回按匹配优先级排序的至多 max 条。 */
export function matchTerms(q: string, max: number): MsTerm[] {
  const kw = q.toLowerCase();
  if (!kw) return [];
  const scored: { t: MsTerm; s: number }[] = [];
  for (const t of MS_TERMS) {
    const cands = [t.name, ...(t.aliases ?? [])].map((c) => c.toLowerCase());
    let s = 0;
    for (const c of cands) {
      if (c === kw) { s = Math.max(s, 3); continue; }
      if (c.startsWith(kw)) s = Math.max(s, 2);
      else if (c.includes(kw)) s = Math.max(s, 1);
    }
    if (s > 0) scored.push({ t, s });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, max).map((x) => x.t);
}
