// 软件下载（移植 2008 版 Download/Index.asp，安装包已从线上旧站迁入 public/download/）
// 2026-12-11 i18n：整页接入 t()，词典键＝中文原文，缺键回落中文（zh 站零回归）；
// 新增「元扫雷 3.4.0beta macOS Apple 芯片版」入口（DMG 在服务器 public/download/，
// 超 GitHub 100 MiB 限制不走 git，由 rsync --filter='protect' 保护免删）。
import Link from "next/link";
import { getI18n } from "@/lib/i18n/server";

const SOFTWARE: [string, string, [string, string][]?][] = [
  ["元扫雷 3.3.4", "Metasweeper_3.3.4.exe", [["macOS Apple 芯片版", "/download/Metasweeper-3.4.0beta-arm64.dmg"]]],
  ["Minesweeper Arbiter 0.52.3", "Arbiter_0.52.3.zip", [["教程", "/page/guide"], ["中文插件", "/download/Arbiter_cn.zip"]]],
  ["Viennasweeper 4.0.0", "Viennasweeper_4.0.0.zip"],
  ["Minesweeper Clone 0.97", "Minesweeper_Clone_0.97.exe", [["使用说明", "/page/guide"], ["常见问题", "/page/help/clone-faq"]]],
  ["Minesweeper Clone 2007", "Minesweeper_Clone_2007.exe"],
  ["Minesweeper X 1.15", "MinesweeperX_1.15.zip"],
  ["Minesweeper 2000/XP", "Minesweeper_2000XP.exe"],
  ["Minesweeper Solver", "MineSweeper_Solver.exe"],
  ["扫雷网分辨率调整工具", "分辨率调整工具.exe"],
  ["扫雷网地图转换工具", "地图转换工具.rar"],
  ["Android录像播放器 2.0.2", "MPlayer_v2.0.2.apk"],
  ["Android雷感训练器 1.0.19", "NotMinesweeper_V1.0.19.apk"],
];

/** 可参与排行的前三（2026-11-07 张老师定）：名字后缀绿色「（可参与排行）」 */
const RANKABLE_COUNT = 3;

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("软件下载") };
}

export default async function DownloadPage() {
  const { t } = await getI18n();
  return (
    <div id="page" className="main">
      <div className="box text">
        <h1>{t("软件下载")}</h1>
        {SOFTWARE.map(([name, file, extra], i) => (
          <p key={name}>
            <a href={`/download/${encodeURIComponent(file)}`} download>
              {t(name)}
            </a>
            {i < RANKABLE_COUNT && <span style={{ color: "#a6e22e" }}>（{t("可参与排行")}）</span>}
            {extra?.map(([label, href]) => (
              <span key={label}>
                {" "}
                （{href.startsWith("/download/") ? <a href={href}>{t(label)}</a> : <Link href={href}>{t(label)}</Link>}）
              </span>
            ))}
          </p>
        ))}
        <hr />
        <Link href="/page/help" className="button active">
          {t("返回新手上路")}
        </Link>
      </div>
    </div>
  );
}
