"use client";

// 玩家名/头像展示组件（2026-12-09 i18n 从 Cells.tsx 拆出，客户端化以读语言上下文）
//
// 为什么拆：英文站「玩家名默认显示英文名」（张老师 2026-12-09 定）。这四个组件是全站
// 31 处调用点的统一出口（排行榜/录像/动态/论坛/消息/比赛/VS…），每个调用点本来就同时传了
// name（中文名）与 englishName —— 在组件内部按语言挑要显示的那个，调用方零改动。
// 这些组件此前已通过 AvatarImg/DefaultAvatar/ActLine/RelTime 处在客户端边界内，
// 客户端化不新增水合负担。先例：TitleBadge 同样「拆分至独立客户端组件 + Cells.tsx
// re-export」（2026-10-17）。
//
// 显示规则（lib/i18n/core.ts playerDisplayName）：
// · 英文站：englishName 有值用英文名，为空回落中文名
// · 中文站：chineseName（与改造前逐字一致）
// hover 气泡（#ID …）：英文站顺序为「#ID 英文名 中文名」（中文站「#ID 中文名 英文名」不变），
// 两种语言都能看到另一个名字，便于对照老玩家。

import Link from "next/link";
import { resolveAvatarUrl } from "@/lib/avatar";
import { smallAvatarUrlFor } from "@/lib/small-avatar";
import { ActLine } from "./ActLine";
import { AvatarImg } from "./AvatarImg";
import { GenderMark } from "./GenderMark";
import { useLocale } from "./LocaleProvider";
import { playerDisplayName, translateNumbered } from "@/lib/i18n/core";

/** 玩家名 hover 气泡内容（2026-10-29 张老师要求二轮：文案改「#ID 姓名 英文名」，
 *  姓名亮灰、ID 与英文名暗灰——CSS attr() 无法分段着色，改为内嵌 i 元素结构
 *  （.pt_id/.pt_name/.pt_en），由 .pt_bubble 提供气泡壳。无英文名只显示「#ID 姓名」。
 *  2026-11-05 全站加第三段「最近活跃状态」（括号行，颜色与排行榜活跃度点同套）：
 *  调用点显式传 act/actTip 时服务端直渲（排行榜），缺省走 ActLine 客户端懒加载
 *  （同页自动合并成一次批量请求）——31 处调用点零改动。 */
export function PlayerTip({
  id,
  name,
  englishName,
  act,
  actTip,
}: {
  id: number;
  name: string;
  englishName?: string;
  /** 活跃度等级（1~6）；缺省时走 ActLine 懒加载 */
  act?: number;
  /** 气泡第二行括号内文案（如「已2月未登录」） */
  actTip?: string;
}) {
  const locale = useLocale();
  const en = englishName?.trim();
  // 英文站主次对调：英文名亮色在前，中文名暗色在后
  const primary = locale === "en" && en ? en : name;
  const secondary = locale === "en" ? (en ? name : "") : en ?? "";
  // 用 <span> 而非 <i>（2026-10-29 张老师要求：不要斜体字——<i> 浏览器默认 italic）
  return (
    <>
      <span className="pt_id">#{id}</span> <span className="pt_name">{primary}</span>
      {secondary ? (
        <>
          {" "}
          <span className="pt_en">{secondary}</span>
        </>
      ) : null}
      {act ? (
        <span className={`pt_act act_${act}`}>{locale === "en" ? "(" : "（"}{actTip ? translateNumbered(locale, actTip) : ""}{locale === "en" ? ")" : "）"}</span>
      ) : (
        <ActLine uid={id} />
      )}
    </>
  );
}

/** 用户名 + 性别图标（移植 _avatarCell）
 *  2026-10-29：link 态挂玩家名气泡（#ID 姓名 英文名，双色富文本） */
export function AvatarCell({
  id,
  name,
  englishName,
  sex,
  link = false,
  className = "",
  gender = "",
}: {
  id: number;
  name: string;
  /** 英文名（气泡用）；缺省/空串时气泡只显示「#ID 姓名」 */
  englishName?: string;
  sex: number;
  link?: boolean;
  className?: string;
  gender?: string;
}) {
  const locale = useLocale();
  // compact：四字名英文站省末字为「…」防窄列超框（2026-12-16 张老师定，全名看 hover 气泡）
  const shown = playerDisplayName(locale, { chineseName: name, englishName }, { compact: true });
  return (
    <>
      {link ? (
        // prefetch={false}：_blank 新标签页用不上预取缓存，Next 16 照发 _rsc 预取白吃 nginx 限速配额（首页 429 根因，同 RankingRows）
        <Link href={`/user/${id}`} className={`avatar_link ${className}`} target="_blank" prefetch={false}>
          {shown}
          <span className="pt_bubble">
            <PlayerTip id={id} name={name} englishName={englishName} />
          </span>
        </Link>
      ) : (
        <span className={`avatar_link ${className}`}>{shown}</span>
      )}
      <GenderMark sex={sex} size={gender === "small" ? "small" : gender === "big" ? "big" : ""} />
    </>
  );
}

/** 主题详情作者名：头像与名字共同排版；无头像时不渲染图片、不增加占位。 */
export function BbsAuthorName({
  id,
  name,
  englishName,
  sex,
  avatar = "",
}: {
  id: number;
  name: string;
  englishName?: string;
  sex: number;
  avatar?: string;
}) {
  const avatarUrl = resolveAvatarUrl(avatar, avatar === "1" ? `/images/player/${id}.jpg` : "");
  // 16px 展示位走 small 档（2026-11-10 全站头像 WebP 化）；小图缺失回退原图
  const smallUrl = avatarUrl ? smallAvatarUrlFor(avatar, id) : null;
  if (!avatarUrl)
    return <AvatarCell id={id} name={name} englishName={englishName} sex={sex} gender="small" link />;
  return (
    <span className="bbs_meta_author">
      <AvatarImg
        src={smallUrl ?? avatarUrl}
        fallback={avatarUrl}
        className="bbs_meta_avatar"
        width={16}
        height={16}
      />
      <AvatarCell id={id} name={name} englishName={englishName} sex={sex} gender="small" link />
    </span>
  );
}

/** 排行榜姓名：上传头像绝对定位在左侧预留区，不参与名字与性别图标的居中排版。
 *  2026-11-04 活跃度标记（张老师需求）：性别图标后加彩色「.」；
 *  hover 气泡（与首页同款「#ID 姓名 英文名」）下加第二行括号文案，
 *  颜色与点一致（act 1~6 见 lib/activity.ts，颜色在 globals.css .act_*）
 *  2026-11-10 头像小图化（张老师需求）：13px 展示位改加载 20px WebP 小图
 *  （本地两类头像，OAuth 外链不适用）；小图缺失时 onError 回退原图兜底
 *  （批处理过渡期 / 生产 uploads 小图尚未生成时不破相） */
export function RankingName({
  id,
  name,
  englishName,
  sex,
  avatar = "",
  act,
  actTip,
}: {
  id: number;
  name: string;
  englishName?: string;
  sex: number;
  avatar?: string;
  /** 活跃度等级（1~6）；缺省=不渲染点与气泡第二行 */
  act?: number;
  /** 气泡第二行括号内文案（如「已2月未登录」「7天内传过录像」） */
  actTip?: string;
}) {
  const locale = useLocale();
  // compact：四字名英文站省末字为「…」防窄列超框（2026-12-16 张老师定，全名看 hover 气泡）
  const shown = playerDisplayName(locale, { chineseName: name, englishName }, { compact: true });
  // 与主页/用户卡片同口径：新版上传、OAuth 外链、旧站 "1"（照片墙实体）；
  // 无头像时 fallback 为空，绝不把默认 no.jpg 混进排行榜。
  const avatarUrl = resolveAvatarUrl(avatar, avatar === "1" ? `/images/player/${id}.jpg` : "");
  // 小图优先（2026-11-10）：本地两类头像有 20px WebP 版本；小图 404 时回退原图
  const smallUrl = avatarUrl ? smallAvatarUrlFor(avatar, id) : null;
  return (
    <>
      <span className="ranking_name">
        {avatarUrl && smallUrl ? (
          <AvatarImg src={smallUrl} fallback={avatarUrl} className="ranking_avatar" width={13} height={13} />
        ) : avatarUrl ? (
          <img className="ranking_avatar" src={avatarUrl} alt="" width={13} height={13} />
        ) : null}
        <Link href={`/user/${id}`} target="_blank" prefetch={false}>
          {shown}
          <span className="pt_bubble">
            <PlayerTip id={id} name={name} englishName={englishName} act={act} actTip={actTip} />
          </span>
        </Link>
      </span>
      <GenderMark sex={sex} size="small" />
      {act ? (
        <span className={`act_dot act_${act}`} title={actTip ? translateNumbered(locale, actTip) : undefined}>
          .
        </span>
      ) : null}
    </>
  );
}
