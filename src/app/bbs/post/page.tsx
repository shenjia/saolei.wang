// 发布主题（移植 2008 版 BBS/Post.asp；公告板块仅管理员可选）

import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { isManager } from "@/lib/config";
import { BBS_BOARDS } from "@/lib/bbs";
import { PostForm } from "@/components/PostForm";
import { getI18n } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

/** 英文站页面标题（2026-12-10）：generateMetadata + getI18n，同 /bbs 列表页先例 */
export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("发布主题") };
}

export default async function BbsPostPage() {
  const session = await getSession();
  if (!session) redirect("/account/login");
  const admin = isManager(session.role);
  const boards = BBS_BOARDS.filter((b) => admin || b.id !== 0).map(
    (b) => [b.id, b.name] as [number, string]
  );

  return (
    <div id="page" className="main">
      <div className="box">
        <PostForm boards={boards} isAdmin={admin} authorId={session.uid} />
      </div>
    </div>
  );
}
