// 每日一星（2026-10-25 恢复，新版评选口径见 lib/star.ts）：首页右栏展示
// 七轮定稿（张老师 03:37）：左右布局——头像局左（50% 宽）；
//   右侧姓名+性别 / 军衔 / 地区排行 / 全国排行（与用户主页 .ranks 同构）。
// 八轮（03:54）：性别标记后加「发消息」对话按钮（与用户卡片同逻辑，登录且非本人）。
// 九轮（04:12）：感言区移到 star_body 下方通栏（头像下面，充分利用板块宽度）。
// 预写制（2026-11-11 张老师定）：标题 h2 右上角「撰写当选感言」图标入口
//   （StarSpeechIcon，替代原板块底部本人「发表感言」按钮）——感言改存 user 表
//   每人一份，当选当日提取展示；管理员登录态感言旁「删除」入口不变。
// 踩数仅管理员可见（2026-11-30 张老师定）：非管理员看不到踩的数量，
//   只有自己踩过时踩图标才亮起（红）；管理员照常显示踩数。

import Link from "next/link";
import { getTodayStar } from "@/lib/star";
import { getUserCard } from "@/lib/usercard";
import { AvatarCell, TitleBadge } from "@/components/Cells";
import { DefaultAvatar } from "./DefaultAvatar";
import { AvatarImg } from "@/components/AvatarImg";
import { areaDisplay, AREA_OVERSEAS, isManager } from "@/lib/config";
import { getSession } from "@/lib/auth";
import { SendMessageButton } from "@/components/SendMessageButton";
import { StarSpeechIcon } from "@/components/StarSpeechIcon";
import { StarSpeechDeleteButton } from "@/components/StarSpeechDeleteButton";
import { StarSpeechVote } from "@/components/StarSpeechVote";
import ClickTracker from "@/components/ClickTracker";
// 关注系统（2026-11-18）：头像 hover 关注按钮
import { AvatarFollowBtn } from "@/components/AvatarFollowBtn";
import { isFollowing } from "@/lib/follow";
// 非 sub50 当选者改显进步数据（2026-11-26 张老师定）：榜内名次与 30 天窗口名次差
import { getGrowRankOfUsers, getSumTimeDeltas } from "@/lib/ranksnap";
import { TITLE_THRESHOLDS } from "@/lib/config";
// 上升箭头（与排行表升降列同款小三角）
import { DeltaArrow } from "@/components/RankingRows";
import { getI18n } from "@/lib/i18n/server";
import { RankNum } from "@/components/RankNum";
import { StarNameRow } from "@/components/StarNameRow";

export async function DailyStar() {
  const { t } = await getI18n();
  // 先取 session（getTodayStar 带上 viewer，SSR 顺带查出 myVote——跨设备一致的已投态；
  // 带 role：踩数仅管理员下发真实值）
  const session = await getSession();
  const star = await getTodayStar(session?.uid, session?.role);
  if (!star?.user) return null;
  // 卡片展示计人气（十五轮；2026-11-09 剥离到客户端 ClickTracker 异步上报，
  // 服务端 recordClick 闸门不变——首页也要挂 nginx 整页缓存，渲染期计数会被缓存吞掉）
  const card = await getUserCard(star.user.id);
  if (!card) return null;
  const own = !!session && session.uid === card.id;
  const manager = !!session && isManager(session.role);
  // 观看者对该星的已关注态（hover 关注按钮初始态；唯一索引点查）
  const viewerFollowing = session && !own ? await isFollowing(session.uid, card.id) : false;
  // 进步展示改版（2026-11-26 张老师定）：无 sub50（高级时间 > 少将档 50000ms，与评选①路
  // MAJOR_GENERAL_MS 同口径）不展示地区/全国排名，改显「进步榜第x名」+「排名上升xxx位」。
  // 榜内名次走 getGrowRankOfUsers（与 /grow 进步榜完全同口径），上升位数千走 getSumTimeDeltas
  // （预计算 delta，封禁修正后口径）。sub50 当选者维持原地区/全国排名展示。
  const expMs = card.scores.exp_time?.score ?? 0;
  const isSub50 = expMs > 0 && expMs <= TITLE_THRESHOLDS[5];
  let growRank: number | null = null;
  let growDelta: number | null = null;
  if (!isSub50) {
    const [rankMap, deltaMap] = await Promise.all([
      getGrowRankOfUsers([card.id]),
      getSumTimeDeltas([card.id]),
    ]);
    growRank = rankMap.get(card.id) ?? null;
    const d = deltaMap.get(card.id);
    growDelta = d !== null && d !== undefined && d > 0 ? d : null;
  }
  // 感言双渲染（2026-11-13 张老师定）：移动版放头像右侧排名下方（star_right 内），
  // 桌面版保持 star_body 下方通栏（九轮口径）；CSS 按 881/880 断点互斥显隐。
  // StarSpeechVote/DeleteButton 均无固定 id，双实例互不干扰（同时只有一份可见）。
  // 无感言占位（2026-12-11 张老师定；2026-12-12 文案缩短为 11 字）：深灰「该玩家没有准备感言」，
  // 赞踩照常可投（voteStarSpeech 已放开空感言闸）；管理员「删除」仅在有感言时渲染（空态无可删）。
  // 文案 11 字是几何需要：感言行容器 210px − 占位文案 ≈131px − 赞踩前距 8px，剩 71px，
  // 原文案 12 字（143px）只剩 59px，赞两位数+管理员踩数（徐文森 11 赞判例）必超换行。
  const speechBlock = (
    <>
      {star.speech ? (
        <>“{star.speech}”</>
      ) : (
        <span className="star_speech_none">{t("该玩家没有准备感言")}</span>
      )}
      <StarSpeechVote
        up={star.speechUp}
        down={star.speechDown}
        myVote={star.myVote}
        showDown={star.isManager}
        loggedIn={!!session}
      />
      {star.speech && manager && <StarSpeechDeleteButton />}
    </>
  );
  return (
    <div id="daily_star" className="box">
    <ClickTracker userId={star.user.id} source="star" />
      <h2>
        {t("每日一星")}{/* 问号圆圈图标（十轮 04:17）：hover 显示评选规则气泡（data-tip 复用全站模式） */}
        <span className="star_help" data-tip={t("每日凌晨，在30天内有打破过记录且排名处上升状态，或高级SUB50的玩家中随机选择。30日内当选过的不参选，7日内未登录的玩家不参选。排名上升较多，或排名较高且仍在进步，以及上传本人真实照片的玩家，提升选中概率。")}>
          <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="10" cy="10" r="8.4" />
            <path d="M7.6 8a2.5 2.5 0 1 1 3.4 2.33c-.7.28-1 .77-1 1.47v.3" strokeLinecap="round" />
            <circle cx="10" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
          </svg>
        </span>
        {/* 「撰写当选感言」图标（预写制 2026-11-11 张老师定）：右上角，默认亮灰
            hover 绿，本人当日当选常绿（含当日「再修改一次」窗口未行使时），
            写过/行使过改窗/封嘴灰死；点击弹感言浮窗（改窗场景预填原感言） */}
        <StarSpeechIcon
          own={own}
          hasSpeech={!!star.mySpeech}
          blocked={star.mySpeechDel >= 2}
          canEditOnce={own && !star.myEdited}
          initialText={star.mySpeech}
          loggedIn={!!session}
        />
      </h2>
      <div className="star_body">
        <span className="fol_wrap star_left_wrap">
          <Link
            className="avatar_link star_left"
            href={`/user/${card.id}`}
            target="_blank"
            prefetch={false}
            title={t("进入{name}的地盘", { name: card.chineseName })}
          >
            {/* 144px 展示位走 big 360px 档（2x retina）；小图缺失回退原图（2026-11-10）
                无头像：军衔制下按性别给军装默认头像（big 档），旧版称号仍 no.jpg（2026-11-11） */}
            {card.avatarIsDefault ? (
              <DefaultAvatar sex={card.sex} size="big" className="star_avatar" alt={card.chineseName} />
            ) : (
              <AvatarImg
                src={card.avatarBigUrl}
                fallback={card.avatarOrigUrl}
                className="star_avatar"
                alt={card.chineseName}
              />
            )}
          </Link>
          {/* 关注按钮（2026-11-18 需求 1）：hover 头像浮现正下边缘；看自己不渲染 */}
          {!own && (
            <AvatarFollowBtn uid={card.id} sex={card.sex} loggedIn={!!session} following={viewerFollowing} />
          )}
        </span>
        <div className="star_right">
          {/* 名字行（2026-12-09 19:07 张老师定）：人名单行显示全 + 性别标记紧随其后；
              放不下由 StarNameRow 逐 px 缩人名字号（下限 10px）。
              下一行 = 发消息气泡按钮 + 军衔（徽章+名）同排——张老师：「对话气泡按钮和军衔放同一行」。
              ⚠️ 不要试图把五件套塞进一行：右栏仅 93px（侧栏内容宽 210 − 头像 105 − 间距 12），
              性别 13 + 气泡钮 22 + 军衔 47.6 = 82.6，人名只剩 10px——英文站实测人名溢出压在
              图标上重叠成团（19:16 首版踩坑）。两行各 ~70px 才宽裕。 */}
          <StarNameRow>
            <AvatarCell id={card.id} name={card.chineseName} englishName={card.englishName} sex={card.sex} gender="small" link />
            {/* zh 版：对话气泡按钮在名字行（人名+性别之后，原版位置）；en 版隐藏（CSS 双轨，
                en 的气泡在下面 star_title 军衔右侧——2026-12-09 21:44 张老师定） */}
            <span className="ucd_msg star_msg_name">
              <SendMessageButton to={card.id} name={card.chineseName} englishName={card.englishName} authorId={session?.uid ?? 0} sex={card.sex} />
            </span>
          </StarNameRow>
          {/* 军衔行：zh 版独占一行（无气泡）；en 版军衔在前、气泡居右（flex order 双轨） */}
          <p className="star_title">
            <span className="star_msg_title">
              <SendMessageButton to={card.id} name={card.chineseName} englishName={card.englishName} authorId={session?.uid ?? 0} sex={card.sex} />
            </span>
            <TitleBadge title={card.militaryTitle} classic={card.classicTitle} link />
          </p>
          {/* 排名行（2026-11-26 改版）：无 sub50 者不显地区/全国排名，
              改显进步榜名次 + 上升位数千（两者都拿不到时回退原展示） */}
          {!isSub50 && growRank !== null && growDelta !== null ? (
            <div className="ranks">
              <span className="rank_line">
                {t("进步榜第{n}名", { n: growRank })}</span>
              <span className="rank_line">
                {t("本月排名")}<em className="star_delta_up"><DeltaArrow dir="up" />{growDelta}</em>
              </span>
            </div>
          ) : (
          <div className="ranks">
            {card.area === AREA_OVERSEAS ? (
              card.areaPos !== null ? (
                <span className="rank_line">
                  <RankNum text={t("海外第{n}名", { n: card.areaPos })} n={card.areaPos} /></span>
              ) : (
                <span className="rank_line ranks_overseas">{t("海外玩家")}</span>
              )
            ) : (
              <>
                {card.areaPos !== null ? (
                  <span className="rank_line">
                    <RankNum text={t("{area}第{n}名", { area: t(areaDisplay(card.area)), n: card.areaPos })} n={card.areaPos} /></span>
                ) : (
                  <span className="rank_line star_null">{t("未加入地区排行")}</span>
                )}
                {card.rank !== null ? (
                  <span className="rank_line">
                    <RankNum text={t("全国第{n}名", { n: card.rank })} n={card.rank} /></span>
                ) : (
                  <span className="rank_line star_null">{t("未加入全国排行")}</span>
                )}
              </>
            )}
          </div>
          )}
          {/* 移动版感言：头像右侧、排名下方（2026-11-13 张老师定；≤880 显示）；
              无感言也渲染（2026-12-11：深灰占位 + 赞踩照常） */}
          <p className="star_speech star_speech_mob">{speechBlock}</p>
        </div>
      </div>
      {/* 感言（桌面版通栏，九轮）：已发表时显示在 star_body 下方通栏（头像下面）——
          全角引号 + 亮灰，充分利用板块宽度；无感言渲染深灰占位文案（赞踩照常可投）。
          预写制（2026-11-11）：来源=当选者 user.star_speech 的当日镜像，
          当选即直接提取展示，无需本人再手动发表。
          感言尾部赞/踩小链接（2026-10-27 张老师定，二轮收紧）：仅登录可投
          （未登录弹登录浮窗），服务端明细按人硬去重；默认空心+深灰数字，
          领先一方实心+亮灰，我投的赞绿/踩红；点击就地更新计数 */}
      <p className="star_speech star_speech_desk">{speechBlock}</p>
    </div>
  );
}
