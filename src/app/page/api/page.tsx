// 开放 API 说明页（2026-10-24）
// 站内对外入口：footer「开放API」链到本页。内容与 docs/partner-api-openms.md 同源，
// 面向想接入的第三方开发者（机器人 / 数据同步服务）。
// 2026-10-24 二轮（张老师要求）：每个接口详细列出输入参数表 + 响应示例（JSON），
// 页面自足可读，不必跳 GitHub；接口区块用 <details> 折叠（默认展开，长页可收起）。
// 2026-10-27：首屏新增接口导航表（锚点跳转到对应区块）——导航行直接由 APIS 数组
// 生成，**今后加减接口只改 APIS 数组一处**，导航表自动跟随，无需单独维护。
// 2026-11-19（张老师要求）：列表拆「用户 API / 公开 API」两张导航表 + 两个详情区——
//   用户 API（USER_APIS）= 需 Bearer token 登录态的接口（login 也列在用户表首位，
//   因为它是拿 token 的入口）；公开 API（APIS）= 纯数据接口只要 X-Api-Key。
//   加减接口只改对应数组一处，导航表与详情区自动跟随。

import Link from "next/link";
import type { ReactNode } from "react";

export const metadata = { title: "开放 API" };

interface ParamDoc {
  name: string;
  required?: boolean;
  desc: string;
}

interface ApiDoc {
  path: string;
  title: string;
  /** 一句话简介（首屏接口导航表用） */
  brief: string;
  desc: string;
  params: ParamDoc[];
  request: string;
  response: string;
  notes?: string[];
  /** HTTP 方法（2026-11-09 用户登录体系加入 POST），缺省 GET */
  method?: "GET" | "POST";
}

// ---- 用户 API（需登录态：Bearer token）----
// 2026-11-19 拆表：login 是拿 token 的入口，me 自检登录态，其余为登录后才可用的操作接口。
const USER_APIS: ApiDoc[] = [
  {
    path: "/api/public/v1/login",
    title: "用户登录",
    brief: "账号密码换 7 天 Bearer token（用户侧 API 登录态）",
    desc: "以扫雷网账号密码换取用户登录令牌：校验通过签发 7 天 token，客户端保存后所有用户侧请求携带 Authorization: Bearer <token>，即视为该用户的登录态。校验口径与站内登录完全一致。需 X-Api-Key（防非法客户端探测密码）。",
    params: [
      { name: "X-Api-Key", required: true, desc: "请求头，合作方凭据（同数据接口）" },
      { name: "username", required: true, desc: "用户名（请求体 JSON 字段；绑定邮箱的账号请用邮箱作为用户名）" },
      { name: "password", required: true, desc: "密码（请求体 JSON 字段）" },
    ],
    request: "POST /api/public/v1/login\n\n{\"username\": \"your-username\", \"password\": \"your-password\"}",
    response: `{
  "token": "ut-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "tokenType": "Bearer",
  "expiresIn": 604800,
  "user": { "id": 1, "username": "your-username" }
}`,
    notes: [
      "token 有效期 7 天（expiresIn 秒），到期需重新登录换取；重登签发的新 token 不顶掉旧 token（多端并存）",
      "需 X-Api-Key：无/错 Key 401；用户名或密码错误 401；账号封禁 403（含解封时间提示）；同 IP 每分钟最多 10 次，超限 429",
      "token 只存 sha256 哈希，请妥善保管明文；疑似泄露可联系管理员吊销",
    ],
    method: "POST",
  },
  {
    path: "/api/public/v1/me",
    title: "登录态自检（个人资料）",
    brief: "验证 Bearer token 并取回当前用户身份与公开资料",
    desc: "验证当前 Bearer token 并取回当前用户身份：公开资料（中文名/英文名/性别/地区/头像 URL/军衔/最近登录时间）、三级别双体系最好成绩（time/3bvs 附达成录像 ID）、各级历史最高 STNB（附达成录像 ID）、全国排行名次。后续将提供一系列要求登录态的用户侧 API，均按此方式鉴权。",
    params: [],
    request: "GET /api/public/v1/me\n\nAuthorization: Bearer ut-xxxxxxxx…（login 返回的 token）",
    response: `{
  "user": {
    "id": 1,
    "username": "your-username",
    "role": 0,
    "chineseName": "张砷镓",
    "englishName": "Zhang Shen Jia",
    "sex": 1,
    "area": "陕西",
    "avatarUrl": "https://saolei.wang/images/player/1.jpg",
    "militaryTitle": "大元帅",
    "lastLoginTime": 1794188128,
    "rank": 3,
    "scores": {
      "beg": { "time": 980, "timeVideoId": 12345, "3bvs": 7289, "3bvsVideoId": 23456 },
      "int": { "time": 10310, "timeVideoId": 12346, "3bvs": 5301, "3bvsVideoId": 23457 },
      "exp": { "time": 37820, "timeVideoId": 12347, "3bvs": 4226, "3bvsVideoId": 23458 },
      "sum": { "time": 49110, "3bvs": 16816 }
    },
    "scoresNf": { "beg": …, "int": …, "exp": …, "sum": … },
    "stnb": {
      "beg": { "stnb": 5.2, "videoId": 12345, "time": 980, "nf": false },
      "int": { "stnb": 4.1, "videoId": 12346, "time": 10310, "nf": false },
      "exp": null
    },
    "stnbNf": { "beg": …, "int": …, "exp": … }
  }
}`,
    notes: [
      "无效 / 过期 / 被吊销的 token 返回 401，应重新 login",
      "militaryTitle 军衔与站内军衔徽章同口径（高级时间阈值评定）；rank 全国主榜名次（总时间升序），未上榜为 null",
      "scores / scoresNf 与 user_info 接口完全同构（标准 / NF 体系，毫秒与 ×1000 值，sum 汇总无录像 ID）",
      "stnb / stnbNf 各级历史最高 STNB（STNB 榜同源），该级无记录为 null；time 为该盘成绩（毫秒）",
      "隐私字段（QQ / 邮箱 / 注册 IP / 登录 IP）一律不出",
    ],
  },
  {
    path: "/api/public/v1/follow",
    title: "关注用户",
    brief: "关注指定玩家（2026-11-19 新增）",
    desc: "关注指定玩家（uid）。业务闸门与站内完全一致：不能关注自己、目标用户不存在或已封禁拒绝、对方将你拉黑拒绝、重复关注幂等成功（不重复发动态/提醒）、关注上限（默认 30 人，赞助每 1 元 +5 位，封顶 200）。成功后照常产生关注动态与新粉丝站内提醒。",
    params: [
      { name: "uid", required: true, desc: "要关注的玩家 ID（请求体 JSON 字段，正整数）" },
    ],
    request: "POST /api/public/v1/follow\n\nAuthorization: Bearer ut-xxxxxxxx…\n\n{\"uid\": 123}",
    response: `{
  "ok": true
}`,
    notes: [
      "上限已满返回 400（文案提示赞助可提升上限）；维护模式下写操作返回 503",
      "本接口会在站内产生真实关注关系与动态，请勿用于批量操作（站内频控与反滥用措施同样生效）",
    ],
    method: "POST",
  },
  {
    path: "/api/public/v1/unfollow",
    title: "取关用户",
    brief: "取消关注指定玩家（2026-11-19 新增）",
    desc: "取消关注指定玩家（uid）。幂等：未关注该玩家时同样返回成功。取消后照常产生取关动态（若与紧邻的关注动作互相抵消，两条动态自动消失，与站内口径一致）。",
    params: [
      { name: "uid", required: true, desc: "要取关的玩家 ID（请求体 JSON 字段，正整数）" },
    ],
    request: "POST /api/public/v1/unfollow\n\nAuthorization: Bearer ut-xxxxxxxx…\n\n{\"uid\": 123}",
    response: `{
  "ok": true
}`,
    notes: ["维护模式下写操作返回 503"],
    method: "POST",
  },
  {
    path: "/api/public/v1/follow_list",
    title: "关注列表",
    brief: "我关注的人，按关注时间倒序，20 条/页（2026-11-19 新增）",
    desc: "分页返回当前 token 用户的关注列表（按关注时间倒序），每页固定 20 条。只查本人——他人列表受隐私设置限制（「隐藏关注列表」的用户仅本人与管理员可见），公开 API 不提供他人视角。",
    params: [{ name: "page", desc: "页码，从 1 起，默认 1" }],
    request: "GET /api/public/v1/follow_list?page=1\n\nAuthorization: Bearer ut-xxxxxxxx…",
    response: `{
  "rows": [
    {
      "id": 123,
      "chineseName": "张三",
      "englishName": "Zhang San",
      "sex": 1,
      "avatarUrl": "https://saolei.wang/images/player/123.jpg",
      "createTime": 1795190400,
      "title": "大元帅",
      "classic": null
    }
  ],
  "total": 8,
  "page": 1,
  "hasMore": false
}`,
    notes: [
      "createTime 为关注时间（Unix 秒）；title 军衔（当前成绩评定，与站内列表页同口径）；classic 旧版称号备选（null=无）",
      "avatarUrl 头像完整 URL，空串 = 无头像（请用调用方默认图占位）",
    ],
  },
  {
    path: "/api/public/v1/fan_list",
    title: "粉丝列表",
    brief: "关注我的人，按关注时间倒序，20 条/页（2026-11-19 新增）",
    desc: "分页返回当前 token 用户的粉丝列表（按关注时间倒序），每页固定 20 条，行结构与 follow_list 完全一致（createTime 为对方关注你的时间）。只查本人，不提供他人视角。",
    params: [{ name: "page", desc: "页码，从 1 起，默认 1" }],
    request: "GET /api/public/v1/fan_list?page=1\n\nAuthorization: Bearer ut-xxxxxxxx…",
    response: `{
  "rows": [
    {
      "id": 456,
      "chineseName": "李四",
      "englishName": "",
      "sex": 0,
      "avatarUrl": "",
      "createTime": 1795190400,
      "title": "",
      "classic": null
    }
  ],
  "total": 3,
  "page": 1,
  "hasMore": false
}`,
    notes: ["行结构与 follow_list 完全一致；avatarUrl 空串 = 无头像"],
  },
  {
    path: "/api/public/v1/messages",
    title: "短消息列表",
    brief: "收件箱分页列表，支持系统/私信/已发送筛选（2026-11-19 新增）",
    desc: "分页返回当前 token 用户的站内短消息（按时间倒序，最新在前）。type 筛选：all 全部 / system 系统消息 / private 手写私信 / sent 已发送视角（我发出的，含管理员广播行；此时 isRead 语义 = 对方是否已读）。分页口径：页锚 15 条，size 为本批行数（15 的整数倍、100 封顶）。",
    params: [
      { name: "page", desc: "页码，从 1 起，默认 1" },
      { name: "type", desc: "all（默认）/ system / private / sent" },
      { name: "size", desc: "本批行数，15 的整数倍、100 封顶，默认 15" },
    ],
    request: "GET /api/public/v1/messages?page=1&type=private\n\nAuthorization: Bearer ut-xxxxxxxx…",
    response: `{
  "messages": [
    {
      "id": 789,
      "content": "你好，想约一场对决。",
      "isRead": false,
      "isSystem": false,
      "createTime": 1795190400,
      "from": { "id": 123, "chineseName": "张三", "englishName": "Zhang San", "title": "大元帅" },
      "to": null,
      "sent": false
    }
  ],
  "hasMore": true,
  "total": 42,
  "pageSize": 15,
  "type": "private",
  "page": 1
}`,
    notes: [
      "from / to 为发件人、收件人简卡 { id, chineseName, englishName, title }，只出姓名与军衔（头像与隐私字段不出）；from 为 null 多见于系统通知行",
      "sent=true 的行在「已发送」视角返回，此时 to 有值、isRead = 对方是否已读",
      "content 中 [url …]文字[/url] 为站内链接标记（如新粉丝提醒的「查看」），渲染时可自行处理",
      "只读接口，维护模式下仍可调用",
    ],
  },
  {
    path: "/api/public/v1/send_message",
    title: "发送短消息",
    brief: "给指定玩家发站内私信（2026-11-19 新增）",
    desc: "以当前 token 用户身份给指定玩家（to）发送站内私信（content，≤200 字）。全部站内发信闸门逐条继承：敏感词前置闸、黑名单闸（对方将你拉黑则拒）、未上榜限制（未加入排行的账号只能发给管理员或回复对方先发来的消息）、反群发频控（当日总量、同收件人频率、同文重复，超限 429）。成功后对方站内未读数实时 +1。",
    params: [
      { name: "to", required: true, desc: "收件人玩家 ID（请求体 JSON 字段，正整数）" },
      { name: "content", required: true, desc: "消息内容（请求体 JSON 字段，非空，≤200 字，超长截断）" },
    ],
    request: "POST /api/public/v1/send_message\n\nAuthorization: Bearer ut-xxxxxxxx…\n\n{\"to\": 123, \"content\": \"你好\"}",
    response: `{
  "ok": true,
  "id": 791
}`,
    notes: [
      "不能给自己发信；收件人不存在 404；敏感词/黑名单/未上榜限制 400 或 403（文案见错误信息）；频控超限 429",
      "维护模式下返回 503（与站内一致：只挡发信不挡收信）",
      "请勿用于批量群发——频控与站内同一套，触发后当日无法再发",
    ],
    method: "POST",
  },
];

// ---- 公开 API（纯数据接口：只需 X-Api-Key）----
const APIS: ApiDoc[] = [
  {
    path: "/api/public/v1/stats",
    title: "站点统计",
    brief: "全站总量统计 + 最大 id（增量抓取定位用）",
    desc: "首页「站点统计」版块同口径数据 + 两个最大 ID（确定增量抓取范围、减少试探请求用）。无参数。",
    params: [],
    request: "GET /api/public/v1/stats",
    response: `{
  "generatedAt": 1792555559,
  "stats": {
    "userTotal": 34085,
    "rankedTotal": 7371,
    "videoTotal": 307494,
    "videoCommentTotal": 54198,
    "bbsTopicTotal": 2839,
    "bbsReplyTotal": 17949,
    "practiceTotal": 3163
  },
  "maxVideoId": 345159,
  "maxUserId": 35488
}`,
    notes: [
      "userTotal 注册人数（排除封禁）· rankedTotal 排行人数（有成绩且未封禁）· videoTotal 录像数（待审+已通过）",
      "maxVideoId / maxUserId 供增量抓取定位上界",
    ],
  },
  {
    path: "/api/public/v1/video_list",
    title: "录像列表（增量同步）",
    brief: "按 id 升序全量/增量拉取录像元数据",
    desc: "按录像 id 升序分页拉取全部审核状态的录像；cursor 断点续拉，可用 player_id 只拉取指定玩家。配合 stats.maxVideoId 可做「全量对账 + 增量追加」。",
    params: [
      { name: "cursor", desc: "上次响应的 nextCursor，首次不传" },
      { name: "since", desc: "Unix 秒，跳过该时间之前上传的（仅首次全量可选用；与 cursor 同给时 cursor 优先）" },
      { name: "level", desc: "beg / int / exp，缺省 = 全部" },
      { name: "player_id", desc: "玩家 ID，提供后只返回该玩家的录像；需为大于 0 的整数" },
      { name: "size", desc: "每页条数，默认 200，上限 1000" },
    ],
    request: "GET /api/public/v1/video_list?player_id=1&cursor=0&size=2",
    response: `{
  "cursor": 0,
  "nextCursor": 25,
  "hasMore": true,
  "size": 2,
  "generatedAt": 1792555559,
  "items": [
    {
      "id": 24,
      "level": "beg",
      "userId": 1,
      "userName": "张砷镓",
      "hash": "4cd9e3e261f76888be8d8919f06d0428",      // 文件 MD5（hex 32 位）
      "hash2": "3fa1c2e9b8d74f60a25c81e97b04d3c6",     // 文件 SHA256 的前 96 位（hex 24 字符）
      "status": 20,
      "uploadTime": 1167978360,
      "reviewTime": 1167978403,
      "realTime": 1110,
      "board3bv": 4,
      "3bvs": -3604,
      "nf": true,
      "noRecord": false,
      "software": "Clone",
      "version": "0.97"
    }
  ]
}`,
    notes: [
      "status：0=已屏蔽 / 10=待审 / 20=已通过；列表不按审核状态过滤，调用方可按需自行筛选",
      "realTime 毫秒；3bvs 已按站内口径算好（ROUND(board_3bv×1e6/real_time)），负值 = 成绩不被站内承认",
      "noRecord: true = 运气盘（上传时 3BV 低于级别下限：初级<2、中级<30、高级<100），允许上传但所有成绩不被站内承认、不入排行/纪录（3bvs 恒为负值）；另一类负值 3bvs = 3BV 低于有效统计限界（初级<10、中高级<4），noRecord 为 false",
      "nf: true = 无标雷（NF）录像；列表不含录像文件，需要文件用 video_info 的 fileUrl，网页回放链到 https://saolei.wang/video/{id}",
      "hash 为文件 MD5（hex 32 位）；hash2 为文件 SHA256 的前 96 位（hex 24 字符，取 sha256 前 24 个字符），2026-12-03 起提供，历史存量按文件回填，未回填的旧行可能为 null",
    ],
  },
  {
    path: "/api/public/v1/video_info",
    title: "录像详情（含重放指标 + 录像文件下载地址）",
    brief: "单个/批量录像全量公开数据 + 重放指标 + 文件下载地址",
    desc: "返回录像全部已落盘公开数据：video_list 全部字段 + signature（录像内嵌玩家标识）+ metrics（离线重放引擎算得的落盘指标）+ fileUrl（前台同款文件下载地址）+ played_time（对局完成时刻）。",
    params: [{ name: "id", required: true, desc: "逗号分隔的录像 ID，最多 50 个" }],
    request: "GET /api/public/v1/video_info?id=328090",
    response: `{
  "generatedAt": 1792555559,
  "items": [
    {
      "id": 328090,
      "level": "exp",
      "userId": 18290,
      "userName": "鞠泽恩",
      "hash": "6d58634fbe0987003dda90f4a68944a7",       // 文件 MD5（hex 32 位）
      "hash2": "c74e91b0d8a24f35b6e07c9d2a58f1e3",      // 文件 SHA256 的前 96 位（hex 24 字符）
      "status": 20,
      "uploadTime": 1753974216,
      "reviewTime": 1754020972,
      "played_time": 1789999650,                        // 对局完成时刻（Unix 秒）；null = 文件头未携带（极少数旧版/损坏头）
      "realTime": 25100,
      "board3bv": 123,
      "3bvs": 4900,
      "nf": false,
      "noRecord": false,
      "fileUrl": "https://saolei.wang/video/download/328090",
      "software": "Arbiter",
      "version": "0.52",
      "signature": "Ju Ze En",
      "metrics": {
        "cl": 150,
        "clLeft": 95,
        "clRight": 22,
        "clDouble": 33,
        "ce": 124,
        "path": 363,
        "ioe": 0.82,
        "stnb": 223.3
      }
    }
  ]
}`,
    notes: [
      "status：10=待审 / 20=已通过（屏蔽 0 不返回）",
      "played_time：对局完成时刻（Unix 秒，与 uploadTime 同单位），2026-12-21 新增；从录像文件头提取（EVF u64 结束时间戳 / AVF 括号段结束墙钟 / MVF 墙钟+用时 / RMV TIMESTAMP），文件头未携带时为 null（极少数旧版/损坏头），头时间未通过合法性校验（不在 [2006-01-01, 上传+60min] 窗口内）时同样为 null，绝不杜撰。存量已全量回填，AVF（Arbiter，占库约 79%）覆盖率约 99.7%",
      "noRecord: true = 运气盘（上传时 3BV 低于级别下限：初级<2、中级<30、高级<100），允许上传但所有成绩不被站内承认、不入排行/纪录（3bvs 恒为负值）",
      "fileUrl：录像文件（MVF/EVF 等）下载地址，前台「下载」按钮同款入口，直接 GET 即得文件本体（application/octet-stream），每次访问计一次下载；该路径全站限速 10 次/秒，批量拉取请自行排队",
      "metrics：cl 总点击（左+右+双）· ce 有效点击 · path 鼠标行程（16px/格折算）· ioe 效率（3BV/总点击）· stnb 判雷指标；null = 该录像重放指标尚未落盘",
      "hash 为文件 MD5（hex 32 位）；hash2 为文件 SHA256 的前 96 位（hex 24 字符，取 sha256 前 24 个字符），2026-12-03 起提供，历史存量按文件回填，未回填的旧行可能为 null",
      "点击计数为站内 flop 引擎口径，与其他站点的派生口径可能不同，请勿混用",
    ],
  },
  {
    path: "/api/public/v1/user_info",
    title: "玩家详情",
    brief: "公开信息 + 双体系成绩 + 录像标识列表",
    desc: "公开信息 + 双体系成绩（标准 / NF，各级 time、3bvs 附达成录像 ID）+ 录像标识列表。",
    params: [{ name: "id", required: true, desc: "逗号分隔的玩家 ID，最多 50 个" }],
    request: "GET /api/public/v1/user_info?id=1",
    response: `{
  "generatedAt": 1792555560,
  "users": [
    {
      "id": 1,
      "name": "张砷镓",
      "englishName": "Zhang Shen Jia",
      "sex": 1,
      "area": "陕西",
      "avatarUrl": "https://saolei.wang/images/player/1.jpg",
      "registeredAt": 1167758493,
      "banned": false,
      "scores": {
        "beg": { "time": 980, "timeVideoId": 154, "3bvs": 7289, "3bvsVideoId": 4807 },
        "int": { "time": 10310, "timeVideoId": 15129, "3bvs": 5301, "3bvsVideoId": 9262 },
        "exp": { "time": 37820, "timeVideoId": 9195, "3bvs": 4226, "3bvsVideoId": 8212 },
        "sum": { "time": 49110, "3bvs": 16816 }
      },
      "scoresNf": {
        "beg": { "time": 980, "timeVideoId": 154, "3bvs": 5614, "3bvsVideoId": 8079 },
        "int": { "time": 11540, "timeVideoId": 9428, "3bvs": 4601, "3bvsVideoId": 12093 },
        "exp": { "time": 52220, "timeVideoId": 10614, "3bvs": 3720, "3bvsVideoId": 16200 },
        "sum": { "time": 64740, "3bvs": 13835 }
      },
      "signatures": ["张砷镓", "zsj"]
    }
  ]
}`,
    notes: [
      "banned: true 的账号不带成绩（与站内「封禁不在榜」口径一致）",
      "*VideoId = 0 表示该列无关联录像；area 已做合规显示名处理（香港 → 中国香港）",
      "avatarUrl 为头像完整 URL（新版上传 / OAuth 外链 / 旧站照片墙，无头像为 /images/player/no.jpg 默认图），与 me 接口同口径",
      "signatures 为该玩家自注册的录像签名归属（本站特有数据）",
    ],
  },
  {
    path: "/api/public/v1/user_list",
    title: "玩家列表（轻量）",
    brief: "批量补齐玩家基础信息 + 8 列合计成绩",
    desc: "批量补齐玩家基础信息的轻量版：字段同 user_info（含 avatarUrl）但不含 scoresNf / signatures / 逐级录像指针（scores 为 8 列合计成绩）。",
    params: [{ name: "id", required: true, desc: "逗号分隔的玩家 ID，最多 100 个" }],
    request: "GET /api/public/v1/user_list?id=1,2",
    response: `{
  "generatedAt": 1792555560,
  "users": [
    {
      "id": 1,
      "name": "张砷镓",
      "englishName": "Zhang Shen Jia",
      "sex": 1,
      "area": "陕西",
      "avatarUrl": "https://saolei.wang/images/player/1.jpg",
      "registeredAt": 1167758493,
      "banned": false,
      "scores": {
        "begTime": 980,
        "beg3bvs": 7289,
        "intTime": 10310,
        "int3bvs": 5301,
        "expTime": 37820,
        "exp3bvs": 4226,
        "sumTime": 49110,
        "sum3bvs": 16816
      }
    }
  ]
}`,
  },
  {
    path: "/api/public/v1/post_info",
    title: "帖子查询",
    brief: "按 id 批量取帖子基本信息（不含正文）",
    desc: "按 id 查询帖子基本信息：标题、分类、发布者、发布时间、更新时间、最后回复时间、评论数、点击数、置顶/加精/锁定状态。不含正文——正文请引导用户访问 https://saolei.wang/bbs/{id}。",
    params: [{ name: "id", required: true, desc: "逗号分隔的帖子 ID，最多 50 个" }],
    request: "GET /api/public/v1/post_info?id=362,177",
    response: `{
  "generatedAt": 1792555560,
  "items": [
    {
      "id": 362,
      "title": "扫雷定式及变化",
      "board": 1,
      "userId": 1,
      "userName": "张砷镓",
      "postTime": 1181620008,
      "updateTime": 1201508595,
      "lastReplyTime": 1637886023,
      "replies": 35,
      "clicks": 187923,
      "pinned": false,
      "nice": true,
      "locked": false
    }
  ]
}`,
    notes: [
      "board：0=公告 / 1=技术 / 2=杂谈 / 3=问答",
      "postTime 发布时间 · updateTime 最后编辑时间（改帖/加精/置顶等写操作，非最后回复）· lastReplyTime 最后回复时间",
      "pinned 置顶 · nice 加精 · locked 锁定",
      "只返回正常帖；已删除帖、待审帖（仅本人与管理员站内可见）不返回",
    ],
  },
  {
    path: "/api/public/v1/post_search",
    title: "帖子关键词查询",
    brief: "标题关键词搜索，前 20 条/页，cursor 翻页",
    desc: "按关键词匹配帖子标题（站内论坛搜索同口径，不含正文与回复），返回前 20 条帖子基本信息（字段同 post_info，不含正文），cursor 断点翻页。",
    params: [
      { name: "keyword", required: true, desc: "搜索关键词，限 30 字；匹配帖子标题（包含匹配）" },
      { name: "cursor", desc: "上次响应的 nextCursor，首次不传；翻页取更早（id 更小）的结果" },
    ],
    request: "GET /api/public/v1/post_search?keyword=扫雷",
    response: `{
  "cursor": 0,
  "nextCursor": 23979,
  "hasMore": true,
  "keyword": "扫雷",
  "size": 20,
  "generatedAt": 1793089487,
  "items": [
    {
      "id": 24361,
      "title": "予我以扫雷——加入竞速扫雷的一些心路历程",
      "board": 2,
      "userId": 33769,
      "userName": "孙沁晗",
      "postTime": 1791446702,
      "updateTime": 1792679104,
      "lastReplyTime": 1791567522,
      "replies": 14,
      "clicks": 364,
      "pinned": false,
      "nice": false,
      "locked": false
    }
  ]
}`,
    notes: [
      "按 id 倒序（新帖在前）；每页固定 20 条，hasMore=false 时 nextCursor 为 null",
      "只搜正常帖；标题匹配为包含匹配，% _ 等通配符按字面处理",
      "keyword 与站内 /bbs 搜索一致只匹配标题，不匹配正文与作者名",
    ],
  },
  {
    path: "/api/public/v1/user_search",
    title: "玩家搜索",
    brief: "姓名关键词搜玩家（id/name/area/avatar/title）",
    desc: "按姓名关键词搜索玩家：中文姓名前缀/包含模糊 + 英文名前缀（站内排行搜索框同口径），纯数字关键词按玩家 ID 精确匹配；封禁账号不返回。排序＝上榜者按全国总计时间榜名次序在前，未上榜沉底按 id 升序。",
    params: [
      { name: "keyword", required: true, desc: "搜索关键词，限 12 字" },
      { name: "limit", desc: "返回条数上限，默认 10，上限 20" },
    ],
    request: "GET /api/public/v1/user_search?keyword=张&limit=3",
    response: `{
  "generatedAt": 1794310000,
  "keyword": "张",
  "size": 1,
  "users": [
    {
      "id": 1,
      "name": "张砷镓",
      "englishName": "Zhang Shen Jia",
      "area": "陕西",
      "avatar": "https://saolei.wang/images/player/1.jpg",
      "title": "总司令"
    }
  ]
}`,
    notes: [
      "area 地区合规显示名（香港 → 中国香港）；avatar 头像完整 URL，空串 = 无头像（请用调用方默认图占位）",
      "title 军衔制称号（总司令=动态阈值档，与站内榜单徽章同口径）",
      "隐私不出：QQ / 邮箱 / IP / 登录时间等一律不返回",
    ],
  },
  {
    path: "/api/public/v1/ranking",
    title: "排行榜查询",
    brief: "成绩/BV/STNB/地区榜，20 条/页 cursor 翻页",
    desc: "覆盖线上排行页除「世界排行」外的全部榜单（站内「加载更多」同一查询函数与排序口径）：view=rank 成绩榜 / bv BV 收集榜 / stnb STNB 榜 / area 地区榜。每页锚点 20 条，cursor 整数页码翻页，size 可放大本批（20–100）；hasMore = cursor×20 < total。",
    params: [
      { name: "view", desc: "rank 成绩榜（默认）/ bv / stnb / area" },
      { name: "order", desc: "排序列：rank 用 beg_time…sum_3bvs（缺省 sum_time）；bv/stnb 用 total/beg/int/exp（缺省 total）；area 用 activity（缺省）/power/players/active/best" },
      { name: "cursor", desc: "上次响应的 nextCursor，首次不传（整数页码）" },
      { name: "size", desc: "本批行数，20–100，默认 20；页锚点恒按 20" },
      { name: "nf", desc: "1 = NF（无标雷）榜；仅 rank / bv / stnb 支持" },
      { name: "area", desc: "限定地区（数据库原值，如 陕西）；仅 rank 支持" },
    ],
    request: "GET /api/public/v1/ranking?view=stnb&order=beg",
    response: `{
  "view": "stnb", "order": "beg", "nf": false,
  "cursor": 1, "nextCursor": 2, "hasMore": true, "total": 7142, "size": 20,
  "generatedAt": 1794310000,
  "den": { "beg": 473.7, "int": 302.1, "exp": 252.7 },
  "totalDen": 1028.5,
  "rows": [
    {
      "rank": 1, "id": 18290, "name": "鞠泽恩", "englishName": "", "sex": 1,
      "title": "总司令",
      "beg": 473.7, "int": 302.1, "exp": 252.7, "total": 0,
      "best": {
        "beg": { "vid": 317006, "timeMs": 900, "nf": false, "ct": 1737978486 },
        "int": null, "exp": null
      },
      "classic": null
    }
  ]
}`,
    notes: [
      "rank 行：scores 8 列（time=毫秒、3bvs=×1000、0=无成绩）+ videos 达成录像 id + delta（仅 sum_time 主榜：数字=较昨日升降，null=今日新进榜）",
      "bv 行：beg/int/exp/total 收集数；stnb 行：各级历史最高 STNB（1 位小数）+ best 各级最优盘 { vid, timeMs, nf, ct }，vid 可链 /video/{id}",
      "bv/stnb 响应带 den 与 totalDen 进度条分母；聚合榜数据源失败返回 503，请退避重试",
      "area 行为地区维度：{ rank, area, players, active, power, activity, bestRank, wins7d, videos7d, best }",
      "title 军衔制称号；封禁账号不出现在任何玩家榜；隐私字段一律不出",
    ],
  },
];

// ---- notes 参数名自动高亮（2026-11-02 张老师）----
// 参数说明里出现的字段名（返回示例 JSON 键名 + 输入参数名）包 .api_note_key
// （亮灰等宽），与 legacy 继承的暗灰正文（#636359）区分，否则参数名淹没在说明文字里。
// 正则按键名长度降序交替，避免短名吃掉长名前缀（如 id/userId——\w 边界本身已隔开，
// 降序是双保险）；每条 API 只编译一次（APIS 为模块常量）。
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NOTE_KEY_RES = new Map<string, RegExp | null>();
for (const api of [...USER_APIS, ...APIS]) {
  const keys = new Set<string>();
  for (const m of api.response.matchAll(/"([A-Za-z0-9_]+)":/g)) keys.add(m[1]);
  for (const p of api.params) keys.add(p.name);
  NOTE_KEY_RES.set(
    api.path,
    keys.size
      ? new RegExp(
          `(^|[^A-Za-z0-9_])(${[...keys]
            .sort((a, b) => b.length - a.length)
            .map(escapeRegExp)
            .join("|")})(?![A-Za-z0-9_])`,
          "g"
        )
      : null
  );
}

/** 把 note 里命中键名的片段包亮灰 span，其余原样输出 */
function renderNote(note: string, re: RegExp | null): ReactNode {
  if (!re) return note;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of note.matchAll(re)) {
    const start = m.index + m[1].length; // m[1]=边界前缀（空或一个非\w字符），不参与高亮
    const key = m[2];
    if (start > last) out.push(note.slice(last, start));
    out.push(
      <span key={out.length} className="api_note_key">
        {key}
      </span>
    );
    last = start + key.length;
  }
  if (last < note.length) out.push(note.slice(last));
  return out;
}

/** 单张导航表：行数据直接映射数组——加减接口只改数组一处，表自动跟随 */
function ApiNavTable({ apis }: { apis: ApiDoc[] }) {
  return (
    <table className="api_table api_nav">
      <thead>
        <tr>
          <th style={{ width: 64 }}>方法</th>
          <th style={{ width: 260 }}>接口</th>
          <th style={{ width: 90 }}>说明</th>
          <th>功能</th>
        </tr>
      </thead>
      <tbody>
        {apis.map((api) => (
          <tr key={api.path}>
            <td>
              <span className="api_method">{api.method ?? "GET"}</span>
            </td>
            <td>
              <a className="api_nav_link" href={`#api-${api.path.split("/").pop()}`}>
                <code>{api.path}</code>
              </a>
            </td>
            <td className="api_nav_title">{api.title}</td>
            <td className="api_nav_brief">{api.brief}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 接口详情区块列表：同上由数组生成 */
function ApiDetails({ apis }: { apis: ApiDoc[] }) {
  return (
    <>
      {apis.map((api) => (
        <details key={api.path} id={`api-${api.path.split("/").pop()}`} className="api_endpoint" open>
          <summary>
            <span className="api_method">{api.method ?? "GET"}</span>
            <code>{api.path}</code>
            <span className="api_ep_title">{api.title}</span>
          </summary>
          <div className="api_ep_body">
            <p className="api_ep_desc">{api.desc}</p>

            <div className="api_sub">输入参数{api.params.length === 0 ? "：无" : ""}</div>
            {api.params.length > 0 && (
              <table className="api_table">
                <thead>
                  <tr>
                    <th style={{ width: 90 }}>参数</th>
                    <th style={{ width: 60 }}>必填</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {api.params.map((p) => (
                    <tr key={p.name}>
                      <td>
                        <code>{p.name}</code>
                      </td>
                      {/* 必填「是」金 /「否」亮灰，说明列正文亮灰（2026-10-27 张老师定） */}
                      <td>
                        <span className={p.required ? "api_req_yes" : "api_req_no"}>{p.required ? "是" : "否"}</span>
                      </td>
                      <td className="api_param_desc">{p.desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <div className="api_sub">请求示例</div>
            <pre className="api_code">
              <code>{api.request}</code>
            </pre>

            <div className="api_sub">返回示例</div>
            <pre className="api_code">
              <code>{api.response}</code>
            </pre>

            {api.notes && (
              <ul className="api_brief">
                {api.notes.map((n, i) => (
                  <li key={i}>{renderNote(n, NOTE_KEY_RES.get(api.path) ?? null)}</li>
                ))}
              </ul>
            )}
          </div>
        </details>
      ))}
    </>
  );
}

export default function ApiPage() {
  return (
    <div id="page" className="main">
      <div className="box text">
        <h1>开放 API</h1>
        <p>
          扫雷网对外提供结构化数据接口，供机器人、数据分析等第三方服务接入。
          所有接口均需凭 <b>API Key</b> 调用；用户登录等用户侧接口在 Key 之上再凭用户
          <b> Bearer token</b> 标识身份。请勿抓取站内页面（已有限速与反爬措施，页面抓取方式不可用或极慢）。
        </p>

        <h2>申请 Key</h2>
        <p>
          API Key 由站长签发。请通过站内私信、论坛或 QQ 群联系管理员，
          说明你的项目用途与合作方名称，审核通过后即可获得专用 Key（格式 <code>sk-…</code>）。
          Key 请妥善保管，请勿泄露或提交进公开仓库；丢失可联系重签。
        </p>

        <h2>调用方式</h2>
        <p>数据接口需携带请求头：</p>
        <pre className="api_code">
          <code>X-Api-Key: 你的key</code>
        </pre>
        <ul className="api_brief">
          <li>无 Key / 错误 Key：<code>401</code>；请求过频：<code>429</code>（限 60 次/分钟，按合作方计）</li>
          <li>
            录像目录 / 详情 / 文件的批量同步（轮询、全量或增量导入）仅限<b>合作站点</b>调用：
            须持有站长签发的合作 Key 并已报备同步方式，普通第三方服务（机器人、数据分析等）不得批量拉取录像数据
          </li>
          <li>全量同步建议控制在 30 次/分钟以内；增量同步每小时一次即可</li>
          <li>所有时间戳均为 Unix 秒；time 类成绩为毫秒，3bvs 为实际值（整数）</li>
          <li>数据仅限公开展示口径，不含任何联系方式、IP 等隐私字段</li>
          <li>引用数据时请注明来源：扫雷网 saolei.wang</li>
        </ul>

        {/* 接口导航（2026-10-27 张老师要求）：首屏总表，点击跳到对应接口区块。
            2026-11-19 拆两张表：用户 API（需 Bearer token 登录态）与公开 API（纯数据）。
            行数据直接映射 USER_APIS / APIS 数组——加减接口只改数组一处，此表自动跟随。
            配色（张老师 16:37 定）：说明列白、功能列亮灰（.api_nav 修饰类区分参数表）。 */}
        <h2>用户 API（需登录态）</h2>
        <p>
          除 <code>login</code>（换取 token 的入口）外，均需在请求头携带
          <code>Authorization: Bearer &lt;token&gt;</code>（login 签发）；无效/过期/被吊销的 token 返回
          <code>401</code>。接口以当前登录用户身份操作，写操作与站内同一套闸门（频控、黑名单、敏感词等）。
        </p>
        <ApiNavTable apis={USER_APIS} />

        <h2>公开 API（纯数据）</h2>
        <p>只读数据接口，无需用户登录态，凭 API Key 即可调用。</p>
        <ApiNavTable apis={APIS} />

        <h2>接口详情 · 用户 API</h2>
        <ApiDetails apis={USER_APIS} />

        <h2>接口详情 · 公开 API</h2>
        <ApiDetails apis={APIS} />

        <p>
          快速验证：
          <code>curl -H &quot;X-Api-Key: 你的key&quot; https://saolei.wang/api/public/v1/stats</code>
        </p>

        <hr />
        <Link href="/page/about" className="button">
          了解本站
        </Link>
      </div>
    </div>
  );
}
