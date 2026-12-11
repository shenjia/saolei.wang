// 消息列表（移植 2008 版 Message/Box.asp + List.asp）
// 2026-09-24 改版（张老师要求）：「收件箱」改名「消息」，版式参考论坛文章列表
// 2026-09-24 二轮：未读绿「新」字、已读内容变灰、右上角「全部已读」、
//   底部加载更多+总条数（首屏 15 条，Pager 移除）
// 2026-10-14（张老师要求）：类型筛选 tabs（全部/系统/私信）——复用论坛页 Tabs
//   链接形态（?type= 承载状态，可分享可后退）；筛选值走服务端过滤，
//   MessageFeed 加 key=筛选串（软导航下 useState(initial) 不重置的老坑，见 BbsFeed）
// 2026-10-24 二轮（张老师要求）：底部换回标准翻页控件（Pager 服务端分页 ?page=，
//   与录像审核页同款；「加载更多+剩余条数」下线——Tabs 的 page: undefined 保证
//   切筛选时翻页归 1）
// 2026-10-27（张老师要求）：加「已发送」筛选——我发出的全部记录（不可删除，
//   天然不受「清空消息」影响）+ 对方是否已读；表头第二列切「收件人」
// 2026-10-27 二轮（张老师要求）：页底「全站广播（管理员）」表单下线——后台
//   /admin/messages 已有同功能入口（超管 ops message.broadcast），前台不再重复
// 2026-11-04（张老师要求）：底部换全站通用「页码滑条+加载更多」控件（PageSlider，
//   与排行/录像/论坛同款）——表格移交 MessageFeed 持有（同 RankingFeed 模式），
//   服务端 Pager 下线；?page= 深链仍支持（SSR 初始页），客户端翻页不改 URL

import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { hasStarSpeech } from "@/lib/star";
import { getMessageList, messageAuthorsWithTitles, MESSAGE_PAGESIZE, type MessageTypeFilter } from "@/lib/message";
import { localizeMessages } from "@/lib/message-en";
import { MessageFeed } from "@/components/MessageFeed";
import { Tabs } from "@/components/Pager";
import { ClearButton, MarkAllReadButton, SendMessageForm } from "@/components/MessageForms";
import { StarSpeechAutoDialog } from "@/components/StarSpeechAutoDialog";
import { getI18n } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "消息" };

export default async function MessagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
    const { locale, t } = await getI18n();
  const session = await getSession();
  if (!session) redirect("/account/login");

  const sp = await searchParams;
  const to = parseInt(sp.to ?? "", 10) || undefined;
  const toBrief = to ? (await messageAuthorsWithTitles([to])).get(to) : undefined;
  const toName = toBrief?.chineseName;
  const toEnName = toBrief?.englishName;
  // 每日一星感言（八轮 2026-10-25）：当选系统私信带 ?speech=1——自动弹感言浮窗。
  // 预写制（2026-11-11）：已写过感言的不再挂载自动弹窗（正本一人一份、写后不可改）
  const speech = sp.speech === "1";
  const speechWritten = speech ? await hasStarSpeech(session.uid) : false;

  // 类型筛选（非法值视作全部；params 只透传 type，不给 Tabs 带 to 等无关参数）
  // 2026-10-27（张老师要求）加 sent=已发送：我发出的全部记录（不可删除）+ 对方已读状态
  const type: MessageTypeFilter =
    sp.type === "system" || sp.type === "private" || sp.type === "sent" ? sp.type : "all";
  // 翻页（2026-10-24 二轮）：标准 Pager 服务端分页，?page= 承载状态
  const page = Math.max(1, parseInt(sp.page ?? "1", 10) || 1);

  const { messages: rawMessages, total } = await getMessageList(session.uid, page, type);
  // 系统消息英文本地化（2026-12-12 张老师要求：所有系统广播英文版都应有翻译，
  // 消息内玩家名只显示英文名）——渲染层调用，见 lib/message-en.ts 头注释
  const messages = await localizeMessages(rawMessages, locale);
  const sentView = type === "sent";

  return (
    <div id="page" className="main message_list">
      {/* 感言浮窗（八轮）：系统私信链接 /message?speech=1 进入时自动弹出一次
          （仅挂载时读 URL；关闭即止，不因刷新重复弹——刷新视为用户主动再看列表） */}
      {speech && !speechWritten && <StarSpeechAutoDialog />}
      <div className="box">
        <div className="page_head">
          <h1 className="page_title">{t("消息")}</h1>
          <Tabs
            base="/message"
            params={{}}
            name="type"
            current={type}
            options={[
              ["all", t("全部")],
              ["system", t("系统")],
              ["private", t("私信")],
              ["sent", t("已发送")],
            ]}
          />
          {/* 已发送视角无「收件」概念：全部已读/清空按钮不适用（发出的记录不可删） */}
          {!sentView && (
            <div className="msg_head_btns">
              <MarkAllReadButton />
              <ClearButton />
            </div>
          )}
        </div>
        <MessageFeed
          key={type}
          initial={messages}
          authorId={session.uid}
          type={type}
          total={total}
          page={page}
          pageSize={MESSAGE_PAGESIZE}
        />
      </div>
      {/* 旧链 /message/send.asp?id=N 仍 301 到 ?to=N（proxy.ts），表单保留 */}
      {to && (
        <div className="box">
          <h2>{t("发消息")}</h2>
          <SendMessageForm to={to} toName={toName} toEnName={toEnName} authorId={session.uid} />
        </div>
      )}
    </div>
  );
}
