// 管理后台 · 玩家详情（2026-09-24）
// 资料 / 成绩 / 活跃度 / 最近录像 / 针对该玩家的后台操作记录，以及超管专属处置面板。

import Link from "next/link";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { USER_ROLE, RANK_BAN_PERMANENT } from "@/lib/config";
import { countryOptions, countryName } from "@/lib/countries";
import { getLocale } from "@/lib/i18n/server";
import { getUserDetailAdmin } from "@/lib/admin/data";
import { opLabel } from "@/lib/admin/log";
import { AdminAction, AdminForm } from "@/components/admin/AdminAction";
import { BanUserDialog } from "@/components/admin/BanUserDialog";
import { MergeUserDialog } from "@/components/admin/MergeUserDialog";
import { EditProfileDialog } from "@/components/admin/EditProfileDialog";
import { LowTrustDialog } from "@/components/admin/LowTrustDialog";
import { RankBanDialog } from "@/components/admin/RankBanDialog";
import { AdminCard, LevelTag, RoleTag, StatusTag } from "@/components/admin/Widgets";
import { TitleBadge, PlayerAvatar } from "@/components/Cells";
import { formatDate, score3bvs, scoreTime } from "@/lib/format";
import { RelTime } from "@/components/RelTime";
import { UserSigs } from "@/components/UserSigs";
import { MESSAGE_CONTENT_LIMIT } from "@/lib/message";
import { ageOf, constellationText } from "@/lib/birth";

export const dynamic = "force-dynamic";
export const metadata = { title: "玩家详情 | 管理后台" };


function rankBanLeftLabel(until: number): string {
  if (until >= RANK_BAN_PERMANENT) return "永久";
  const secLeft = until - Math.floor(Date.now() / 1000);
  const h = Math.floor(secLeft / 3600);
  const m = Math.floor((secLeft % 3600) / 60);
  return `剩余 ${h > 0 ? `${h} 小时 ${m} 分` : `${m} 分`}`;
}

export default async function AdminUserDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const uid = parseInt(id, 10);
  if (!uid) notFound();

  const [d, session] = await Promise.all([getUserDetailAdmin(uid), getSession()]);
  if (!d) notFound();
  // 国家下拉项（2026-12-10 英文站注册）：服务端算一次传入弹窗（客户端自算会水合不匹配）
  const countryOpts = countryOptions(await getLocale());
  // 登录历史（2026-12-02 张老师需求）：最近 10 次真实登录（uid+ip+ua）——排查账号
  // 被盗/共用（张一零号判例：人在开封上学，号上的活动 UA 却全是 Windows+Edge）。
  // setSession 每次真实登录落一行（user_login_log）。
  const loginLogs = await prisma.userLoginLog.findMany({
    where: { userId: BigInt(uid) },
    orderBy: { id: "desc" },
    take: 10,
  });
  const isSuper = session?.role === USER_ROLE.ADMINISTRATOR;
  const u = d.row;
  /* 2026-10-27 张老师实测：看自己的详情页也要能解除反作弊标记——处置面板本人也渲染，
     但隐藏自伤性操作（封禁/改管理员/注销），防自杀式误操作守卫收窄到操作级 */
  const isSelf = u.id === session?.uid;
  // 普通管理员（role 10）也可重置普通用户（role 0）密码；重置表单在超管「账号处置」卡内
  // 与管理员独立卡片间复用（2026-12-29 张老师定）
  const showManagerReset = !isSuper && u.role === USER_ROLE.PLAYER;
  const resetPasswordForm = (
    <>
      <AdminForm
        op="user.resetPassword"
        params={{ id: u.id }}
        layout="row"
        fields={[
          {
            name: "password",
            label: "重置密码",
            placeholder: "留空则随机生成 10 位",
            width: "search",
          },
        ]}
        submitLabel="执行重置"
        confirm={`确认重置「${u.chineseName}」的密码？旧密码立即失效，全部已登录设备将被吊销。`}
      />
      <div className="admin_hint" style={{ marginTop: 8 }}>
        重置结果（含新密码）会以气泡提示显示，请复制后转告玩家；同时会使所有未过期的找回密码链接失效、吊销该玩家全部已登录会话（需重新登录）。操作日志只留「已重置」事实，不记密码明文。
      </div>
    </>
  );

  return (
    <>
      <div className="admin_page_head">
        <h1>
          {u.chineseName}
          <span className="sub" style={{ marginLeft: 8 }}>
            #{u.id} · {u.username || "无账号"}
          </span>
        </h1>
        <div className="right">
          <RoleTag role={u.role} />
          {u.trusted && (
            <span className="admin_tag ok" title="可信用户组：该玩家上传录像自动分拣时不检查 STNB 触发器">
              可信用户
            </span>
          )}
          {d.lowTrust.member && (
            <span
              className="admin_tag warn"
              title={`低信任组成员：${d.lowTrust.sources.join(" + ")}。上传录像 24h ≤5 且全部需人工审核${d.rankBanned ? "，练习页排名模式禁用中" : ""}`}
            >
              低信任{d.rankBanned ? "·排名禁用" : ""}
            </span>
          )}
          {u.status === 0 ? (
            <span className="admin_tag ok">正常</span>
          ) : (
            <span className="admin_tag bad">
              已封禁{u.banUntil > 0 ? `·至 ${formatDate(u.banUntil, "Y-m-d H:i")}` : "·永久"}
            </span>
          )}
          <Link className="admin_btn" href={`/user/${u.id}`} target="_blank" prefetch={false}>
            前台主页
          </Link>
          <Link className="admin_btn" href="/admin/users">
            返回列表
          </Link>
        </div>
      </div>

      <div className="admin_kpis">
        <div className="admin_kpi green">
          <div className="label">称号</div>
          <div className="value" style={{ fontSize: 20 }}>
            <TitleBadge title={u.title} />
          </div>
          <div className="foot">总计时间 {u.sumTime ? scoreTime(u.sumTime) + " 秒" : "无"}</div>
        </div>
        <div className="admin_kpi yellow">
          <div className="label">总计时间名次</div>
          <div className="value">{d.sumRank || "—"}</div>
          <div className="foot">上榜玩家中的位置</div>
        </div>
        <div className="admin_kpi cyan">
          <div className="label">录像数</div>
          <div className="value">{u.videos}</div>
          <div className="foot">
            {/* 三级别录像数（2026-11-06 张老师定，原误挂三级别名次）：与卡面总数同口径（不分状态） */}
            初 {d.videosByLevel.beg} / 中 {d.videosByLevel.int} / 高 {d.videosByLevel.exp} 盘
          </div>
        </div>
        <div className="admin_kpi purple">
          <div className="label">动态 / 评论 / 主题</div>
          <div className="value" style={{ fontSize: 20 }}>
            {d.newsCount} / {d.commentCount} / {d.bbsCount}
          </div>
          <div className="foot">收件箱 {d.messageCount} 条</div>
        </div>
        <div className="admin_kpi orange">
          <div className="label">地盘人气</div>
          <div className="value">{d.clicks}</div>
          <div className="foot">去重 IP / 天</div>
        </div>
        <div className="admin_kpi grey">
          <div className="label">登录次数</div>
          <div className="value">{d.loginTimes}</div>
          <div className="foot">最近 IP {d.lastLoginIp || "—"}</div>
        </div>
      </div>

      <div className="admin_grid c2">
        <AdminCard title="账号信息">
          <dl className="admin_kv">
            {/* 头像（2026-11-19 张老师需求）：直观看到当前对外头像；仅超管且有真头像时
                给「撤下头像」操作（列表行同款 user.removeAvatar） */}
            <dt>头像</dt>
            <dd>
              <span className="admin_avatar_row">
                <PlayerAvatar id={u.id} avatar={u.avatar} sex={u.sex} size="mid" />
                {(() => {
                  const av = u.avatar ?? "";
                  const kind = av.startsWith("/uploads/avatar/")
                    ? "上传头像"
                    : av.startsWith("http")
                      ? "OAuth 外链"
                      : av === "1"
                        ? "旧站照片墙照片"
                        : "";
                  if (!isSuper || !kind) return null;
                  return (
                    <AdminAction
                      op="user.removeAvatar"
                      params={{ id: u.id }}
                      label="撤下头像"
                      variant="warn"
                      sm={false}
                      confirm={`确认撤下「${u.chineseName}」的头像（${kind}）？全站立即恢复默认图；实体文件保留，用户重新上传即覆盖，操作记入日志。`}
                    />
                  );
                })()}
              </span>
            </dd>
            <dt>ID</dt>
            <dd>{u.id}</dd>
            <dt>账号</dt>
            <dd>{u.username || "—（已注销）"}</dd>
            <dt>昵称</dt>
            <dd>{d.nickname || "—"}</dd>
            <dt>性别</dt>
            <dd>{u.sex ? "男" : "女"}</dd>
            <dt>地区</dt>
            <dd>{u.area || "—"}</dd>
            {/* 国家（2026-12-10 英文站注册）：仅非中国且有值时显示（国内老用户零变化） */}
            {u.country && u.country !== "CN" && (
              <>
                <dt>国家</dt>
                <dd>
                  {countryName(u.country, "zh")} ({u.country})
                </dd>
              </>
            )}
            <dt>注册时间</dt>
            <dd>{u.createTime ? formatDate(u.createTime, "Y-m-d H:i") : "—"}</dd>
            <dt>注册 IP</dt>
            <dd>
              {d.registerIp ? (
                <Link className="link" href={`/admin/users?group=ip&dim=register&q=${encodeURIComponent(d.registerIp)}`}>
                  {d.registerIp}
                </Link>
              ) : (
                "—"
              )}
            </dd>
            <dt>最近登录</dt>
            <dd>{u.lastLoginTime ? formatDate(u.lastLoginTime, "Y-m-d H:i") : "从未登录"}</dd>
            <dt>第三方绑定</dt>
            <dd>
              {d.oauth.length
                ? d.oauth.map((o) => `${o.provider === "wechat" ? "微信" : "QQ"}（${o.nickname || "无昵称"}）`).join("、")
                : "—"}
            </dd>
            {d.rankedAudit && (
              <>
                <dt>
                  排名审计
                  {d.rankedAudit.suspicious && (
                    <span className="admin_tag bad" style={{ marginLeft: 6 }}>
                      异常
                    </span>
                  )}
                </dt>
                <dd>
                  {d.rankedAudit.games} 局 · 盲区点击率 {(d.rankedAudit.blindRate * 100).toFixed(1)}%
                  （{d.rankedAudit.blindClicks}/{d.rankedAudit.clicks}）· 旗精度 {(d.rankedAudit.flagPrecision * 100).toFixed(1)}%
                  （{d.rankedAudit.flags - d.rankedAudit.blindFlags}/{d.rankedAudit.flags}）
                  <span className="admin_hint" style={{ display: "block" }}>
                    盲区＝可靠性求解器无法证明安全的动作；求解器辅助玩家两项逼近 0%，正常玩家显著偏高（仅供人工分诊）
                  </span>
                </dd>
              </>
            )}
          </dl>
        </AdminCard>

        <AdminCard title="个人资料">
          <dl className="admin_kv">
            {/* 年龄 / 星座（2026-11-03 张老师：星座独立成行，前后台一致；未填显示 —） */}
            <dt>年龄</dt>
            <dd>{ageOf(d.birthday) ?? "—"}</dd>
            <dt>星座</dt>
            <dd>{constellationText(d.birthday) ?? "—"}</dd>
            <dt>QQ</dt>
            <dd>{d.qq || "—"}</dd>
            <dt>鼠标</dt>
            <dd>{d.mouse || "—"}</dd>
            <dt>鼠标垫</dt>
            <dd>{d.pad || "—"}</dd>
            <dt>爱好</dt>
            <dd>{d.interest || "—"}</dd>
            {/* 录像标识（user_sig，2026-11-05 张老师要求）：复用前台主页 UserSigs——
                默认最多 3 条、超出「···」展开 /「收起」，交互完全同款 */}
            <dt>标识</dt>
            <dd>{d.sigs.length ? <UserSigs items={d.sigs} /> : "—"}</dd>
          </dl>
        </AdminCard>
      </div>

      {/* ---------- 发送系统通知（manager 及以上）+ 账号处置（仅超管）----------
          2026-10-23 张老师要求：并排放置，通知在左、处置在右（ops_notify 栅格）；
          非超管视角无账号处置面板；目标是普通用户时右侧给「重置密码」卡（2026-12-29） */}
      <div className={`admin_grid${isSuper || showManagerReset ? " ops_notify" : ""}`}>
        <AdminCard title="发送系统通知">
          <AdminForm
            op="user.sendSystemMessage"
            params={{ id: u.id }}
            layout="stack"
            fields={[
              {
                name: "content",
                label: `通知内容（最多 ${MESSAGE_CONTENT_LIMIT} 字，超出截断）`,
                type: "textarea",
                placeholder: `例如：你好，你上传的录像 #123 已通过审核，感谢分享。`,
                required: true,
              },
            ]}
            submitLabel="发送系统消息"
            confirm={`确认向「${u.chineseName}」发送这条系统消息？发送后立即进入对方收件箱，不可撤回。`}
          />
          <div className="admin_hint" style={{ marginTop: 8 }}>
            以「系统消息」身份发送（无寄件人），对方收件箱立即可见并计未读；管理员与超级管理员均可操作，操作记入日志。
          </div>
        </AdminCard>

        {/* ---------- 处置面板（仅超管；本人可见但隐藏自伤操作，2026-10-27） ---------- */}
        {isSuper && (
          <AdminCard
            title="账号处置"
            more={isSelf ? "本人视角：封禁/改管理员/注销等自伤操作已隐藏" : "仅超级管理员可见，全部操作记入日志"}
          >
            <div className="admin_ops" style={{ marginBottom: 14 }}>
              {!isSelf &&
                (u.status === 0 ? (
                  <BanUserDialog userId={u.id} name={u.chineseName} sm={false} />
                ) : (
                  <AdminAction
                    op="user.setStatus"
                    params={{ id: u.id, status: 0 }}
                    label="解除封禁"
                    variant="primary"
                    sm={false}
                    confirm={`确认解封「${u.chineseName}」？连坐封禁的录像将自动恢复。`}
                  />
                ))}
              {!isSelf && (
                <AdminAction
                  op="user.setRole"
                  params={{ id: u.id, role: u.role === USER_ROLE.PLAYER ? USER_ROLE.MANAGER : USER_ROLE.PLAYER }}
                  label={u.role === USER_ROLE.PLAYER ? "设为管理员" : "取消管理员"}
                  variant="warn"
                  sm={false}
                  confirm={
                    u.role === USER_ROLE.PLAYER
                      ? `确认把「${u.chineseName}」设为管理员？管理员可审核录像并管理内容。`
                      : `确认取消「${u.chineseName}」的管理权限？`
                  }
                />
              )}
              <AdminAction
                op="user.setTrusted"
                params={{ id: u.id, trusted: u.trusted ? 0 : 1 }}
                label={u.trusted ? "移出可信用户组" : "加入可信用户组"}
                variant={u.trusted ? "warn" : "primary"}
                sm={false}
                confirm={
                  u.trusted
                    ? `确认把「${u.chineseName}」移出可信用户组？其后续上传录像将恢复 STNB 触发器检查，待审录像会立即重分拣。`
                    : `确认把「${u.chineseName}」加入可信用户组？其上传录像自动分拣时不再检查 STNB 触发器（其余触发器照常），待审录像会立即重分拣。`
                }
              />
              {/* 排名模式开关（2026-10-27 张老师定；2026-10-29 时长可选）：禁用中显示
                  倒计时（永久显示「永久」）+解禁钮；未禁用弹窗选时长。与信任组状态独立 */}
              {d.rankBanned ? (
                <>
                  <span className="admin_tag bad" style={{ alignSelf: "center" }}>
                    排名禁用中 · {rankBanLeftLabel(d.rankBanUntil)}
                  </span>
                  <AdminAction
                    op="user.setRankBan"
                    params={{ id: u.id, on: 0 }}
                    label="解禁排名模式"
                    variant="primary"
                    sm={false}
                    confirm={`确认解禁「${u.chineseName}」的排名模式？其可立即恢复参与排名对局。`}
                  />
                </>
              ) : (
                <RankBanDialog userId={u.id} name={u.chineseName} sm={false} />
              )}
              {/* 低信任组（2026-10-27 张老师定）：成员资格与后台组列表同源（lib/lowtrust），
                  在组内就是「移出」（弹窗里可选同时解除名下被屏蔽录像的屏蔽）；
                  不在组内才给「加入」。封禁中的账号不计入组，故不给「加入」 */}
              {d.lowTrust.member ? (
                <LowTrustDialog
                  userId={u.id}
                  name={u.chineseName}
                  blockedCount={d.lowTrust.blockedCount}
                  sm={false}
                  label="移出低信任用户组"
                />
              ) : (
                u.status === 0 &&
                !u.trusted && (
                  <AdminAction
                    op="user.setLowTrust"
                    params={{ id: u.id }}
                    label="加入低信任用户组"
                    variant="warn"
                    sm={false}
                    confirm={`确认把「${u.chineseName}」加入低信任用户组？封 7 天：期内上传限流（每日 5 部）且全部录像需人工审核，练习页排名模式同步禁用 7 天，待审录像会立即重分拣。`}
                  />
                )
              )}
              {d.lowTrust.member && d.lowTrust.sources.length > 0 && (
                <span className="admin_hint" style={{ alignSelf: "center" }}>
                  入组依据：{d.lowTrust.sources.join(" + ")}
                  {d.lowTrust.blockedCount > 0 ? `（名下 ${d.lowTrust.blockedCount} 部录像已屏蔽）` : ""}
                  {d.lowTrust.exemptAt > 0 ? ` · 上次人工移出 ${formatDate(d.lowTrust.exemptAt, "Y-m-d H:i")}` : ""}
                </span>
              )}
              {!isSelf &&
                (u.videos === 0 && d.postTotal === 0 ? (
                  <AdminAction
                    op="user.delete"
                    params={{ id: u.id }}
                    label="注销账号"
                    variant="danger"
                    sm={false}
                    confirm={`⚠️ 注销「${u.chineseName}」的登录凭据？该账号将永久无法登录（操作不可撤销），其占用的录像标识将全部释放。`}
                  />
                ) : (
                  <span className="admin_hint" style={{ alignSelf: "center" }}>
                    该玩家已有 {u.videos} 部录像、{d.postTotal} 篇论坛主题，不能注销账号（如需禁止登录请用「封禁账号」）
                  </span>
                ))}
              {/* 账户合并（2026-11-01）：有内容的账号走这条路——全数据并入目标账户后注销源账户；
                  本人视角隐藏（isSelf 与注销同一自伤守卫） */}
              {!isSelf && <MergeUserDialog userId={u.id} name={u.chineseName} sm={false} />}
              {/* 编辑玩家资料（2026-11-02 张老师定稿）：处置区按钮弹浮层编辑，本人也可用（无自伤面） */}
              <EditProfileDialog
                userId={u.id}
                name={u.chineseName}
                chineseName={u.chineseName}
                englishName={u.englishName}
                sex={u.sex}
                area={u.area}
                country={u.country ?? ""}
                nickname={d.nickname}
                qq={d.qq}
                mouse={d.mouse}
                pad={d.pad}
                interest={d.interest}
                birthday={d.birthday}
                countryOptions={countryOpts}
                sm={false}
              />
            </div>

            {/* 踢下线（2026-12-02 张老师定，张一零号判例）：吊销全部会话 cookie——
                适合「账号被别人挂着」的处置（不动密码不封号，本人重新登录即可）；
                本人视角隐藏（踢自己=把自己登出，自伤守卫同注销账号） */}
            {!isSelf && (
              <AdminAction
                op="user.kickSessions"
                params={{ id: u.id }}
                label="踢下线（吊销全部会话）"
                variant="danger"
                sm={false}
                confirm={`确认吊销「${u.chineseName}」的全部已登录会话？该玩家所有已登录设备将在 1 分钟内被迫退出（含可能的盗号者），需重新登录；不动密码不封号。`}
              />
            )}
            {resetPasswordForm}
          </AdminCard>
        )}

        {/* 普通管理员视角：普通用户单独给「重置密码」卡（账号处置其余项仍仅超管） */}
        {showManagerReset && (
          <AdminCard title="重置密码" more="普通管理员可重置普通用户密码，全部操作记入日志">
            {resetPasswordForm}
          </AdminCard>
        )}
      </div>

      {/* ---------- 登录历史（2026-12-02 张老师需求） ---------- */}
      <AdminCard title="登录历史（最近 10 次）">
        {loginLogs.length ? (
          <div className="admin_scroll">
            <table className="admin_table">
              <thead>
                <tr>
                  <th className="num">时间</th>
                  <th className="num">登录 IP</th>
                  <th>User-Agent</th>
                </tr>
              </thead>
              <tbody>
                {loginLogs.map((l) => (
                  <tr key={String(l.id)}>
                    <td className="num">{formatDate(Number(l.createTime), "Y-m-d H:i")}</td>
                    <td className="num">
                      {l.ip ? (
                        <Link className="link" href={`/admin/users?group=ip&dim=login&q=${encodeURIComponent(l.ip)}`}>
                          {l.ip}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <span className="admin_hint" style={{ wordBreak: "break-all" }}>
                        {l.ua || "—"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="admin_hint">暂无记录——此表 2026-12-02 起记录，该玩家此后还没有过新的真实登录（日常浏览不落行，只记真实登录）。</div>
        )}
      </AdminCard>

      {/* ---------- 最近录像 ---------- */}
      <AdminCard title="最近录像" tight more={<Link href={`/admin/videos?q=${u.id}`}>该玩家全部录像 →</Link>}>
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th className="c">ID</th>
                <th className="c">级别</th>
                <th className="num">时间</th>
                <th className="num">3BV/s</th>
                <th className="num">3BV</th>
                <th className="c">状态</th>
                <th>上传时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {d.recentVideos.map((v) => (
                <tr key={v.id}>
                  <td className="c">
                    <Link className="link" href={`/video/${v.id}`} target="_blank" prefetch={false}>
                      {v.id}
                    </Link>
                  </td>
                  <td className="c">
                    <LevelTag level={v.level} />
                  </td>
                  <td className="num strong">{v.realTime ? scoreTime(v.realTime) : "—"}</td>
                  <td className="num">{v.board3bv ? score3bvs(Math.round((v.board3bv * 1e6) / v.realTime)) : "—"}</td>
                  <td className="num">{v.board3bv || "—"}</td>
                  <td className="c">
                    <StatusTag status={v.status} />
                  </td>
                  <td className="sub">{v.createTime ? <RelTime time={v.createTime} /> : "—"}</td>
                  <td className="ops">
                    <Link className="admin_btn sm" href={`/admin/videos?q=${v.id}`}>
                      管理
                    </Link>
                  </td>
                </tr>
              ))}
              {d.recentVideos.length === 0 && (
                <tr>
                  <td colSpan={8}>
                    <div className="admin_empty">该玩家还没有上传录像</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </AdminCard>

      <AdminCard title="针对该账号的后台操作记录" tight more={<Link href="/admin/logs">全部日志 →</Link>}>
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th>时间</th>
                <th>操作</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              {d.recentLogs.map((l, i) => (
                <tr key={i}>
                  <td className="sub">{formatDate(l.createTime, "Y-m-d H:i")}</td>
                  <td>
                    <span className="admin_tag plain">{opLabel(l.action)}</span>
                  </td>
                  <td>{l.detail}</td>
                </tr>
              ))}
              {d.recentLogs.length === 0 && (
                <tr>
                  <td colSpan={3}>
                    <div className="admin_empty">暂无操作记录</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </AdminCard>
    </>
  );
}
