// flop-player 皮肤贴图库：LED 数码管 / 计数器底板 / 笑脸四态 / 红底炸雷，
// 路径数据 1:1 取自 flop-player 源码 SkinSprites.vue（已逐字节 diff 核对，2026-10-14）。
// 注意：flop-player 为 GPL-3.0 许可证（张老师已知晓并确认采用）。
// 在线玩（OnlinePlay）与首页「开一局」按钮共用此贴图库。

import type { Ref } from "react";

export function FlopSprites({ innerRef }: { innerRef?: Ref<SVGSVGElement> } = {}) {
  return (
      <svg ref={innerRef} width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
        <symbol id="count-0">
          <path d="M0 0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v-10h10v-10h10v-10h50v10h10v10h10v10h10v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90H90V80H80V30h10V20h10V10h10V0h-10v10H90v10H80v10H30V20H20V10H10V0H0z" />
          <path d="M10 0v10h10v10h10v10h50V20h10V10h10V0H10M0 10v90h10V90h10V80h10V30H20V20H10V10H0m100 0v10H90v10H80v50h10v10h10v10h10V10h-10z" fill="red" />
          <path d="M30 90v10H20v10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v-10H80V90H70v10H60V90H50v10H40V90H30z" fill="maroon" />
          <path d="M30 100v10h10v-10H30m20 0v10h10v-10H50m20 0v10h10v-10H70z" />
          <path d="M0 110v90h10v-10h10v-10h10v-50H20v-10H10v-10H0m100 0v10H90v10H80v50h10v10h10v10h10v-90h-10m-70 70v10H20v10H10v10h90v-10H90v-10H80v-10H30z" fill="red" />
        </symbol>
        <symbol id="count-1">
          <path d="M0 0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h20v-10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v10h20v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90H90V80H80V30h10V20h10V10h10V0H90v10H80V0H70v10H60V0H50v10H40V0H30v10H20V0H0z" />
          <path d="M20 0v10h10V0H20m20 0v10h10V0H40m20 0v10h10V0H60m20 0v10h10V0H80M0 10v10h10V10H0m30 0v10h10v10h10V20h10v10h10V20h10V10H70v10H60V10H50v10H40V10H30z" fill="maroon" />
          <path d="M100 10v10H90v10H80v50h10v10h10v10h10V10h-10z" fill="red" />
          <path d="M10 20v10h10v10H10v10h10v10H10v10h10v10H10v10h10V80h10V70H20V60h10V50H20V40h10V30H20V20H10M0 30v10h10V30H0m0 20v10h10V50H0m0 20v10h10V70H0m0 20v10h10V90H0m30 0v10H20v10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v-10H80V90H70v10H60V90H50v10H40V90H30z" fill="maroon" />
          <path d="M30 100v10h10v-10H30m20 0v10h10v-10H50m20 0v10h10v-10H70z" />
          <path d="M0 110v10h10v-10H0z" fill="maroon" />
          <path d="M100 110v10H90v10H80v50h10v10h10v10h10v-90h-10z" fill="red" />
          <path d="M10 120v10h10v10H10v10h10v10H10v10h10v10H10v10h10v-10h10v-10H20v-10h10v-10H20v-10h10v-10H20v-10H10M0 130v10h10v-10H0m0 20v10h10v-10H0m0 20v10h10v-10H0m40 10v10H30v10h10v-10h10v10h10v-10h10v10h10v-10H70v-10H60v10H50v-10H40M0 190v10h10v-10H0m20 10v10h10v-10H20m20 0v10h10v-10H40m20 0v10h10v-10H60m20 0v10h10v-10H80z" fill="maroon" />
        </symbol>
        <symbol id="count-2">
          <path d="M0 0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v-10h10v-10h10v-10h50v10h10v10h10v10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10V90H90V80H80V30h10V20h10V10h10V0h-10v10H90v10H80v10H30V20H20V10H10V0H0z" />
          <path d="M10 0v10h10v10h10v10h50V20h10V10h10V0H10z" fill="red" />
          <path d="M0 10v10h10V10H0z" fill="maroon" />
          <path d="M100 10v10H90v10H80v50h10v10h10v10h10V10h-10z" fill="red" />
          <path d="M10 20v10h10v10H10v10h10v10H10v10h10v10H10v10h10V80h10V70H20V60h10V50H20V40h10V30H20V20H10M0 30v10h10V30H0m0 20v10h10V50H0m0 20v10h10V70H0m0 20v10h10V90H0z" fill="maroon" />
          <path d="M20 90v10H10v10h10v10h70v-10h10v-10H90V90H20M0 110v90h10v-10h10v-10h10v-50H20v-10H10v-10H0z" fill="red" />
          <path d="M100 110v10h10v-10h-10m-10 10v10h10v-10H90m-10 10v10h10v-10H80m20 0v10h10v-10h-10m-10 10v10h10v-10H90m-10 10v10h10v-10H80m20 0v10h10v-10h-10m-10 10v10h10v-10H90m-10 10v10h10v-10H80m20 0v10h10v-10h-10z" fill="maroon" />
          <path d="M30 180v10H20v10H10v10h90v-10H90v-10H80v-10H30z" fill="red" />
          <path d="M90 180v10h10v-10H90m10 10v10h10v-10h-10z" fill="maroon" />
        </symbol>
        <symbol id="count-3">
          <path d="M0 0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v-10h10v-10h10v-10h50v10h10v10h10v10h10v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90H90V80H80V30h10V20h10V10h10V0h-10v10H90v10H80v10H30V20H20V10H10V0H0z" />
          <path d="M10 0v10h10v10h10v10h50V20h10V10h10V0H10z" fill="red" />
          <path d="M0 10v10h10V10H0z" fill="maroon" />
          <path d="M100 10v10H90v10H80v50h10v10h10v10h10V10h-10z" fill="red" />
          <path d="M10 20v10h10v10H10v10h10v10H10v10h10v10H10v10h10V80h10V70H20V60h10V50H20V40h10V30H20V20H10M0 30v10h10V30H0m0 20v10h10V50H0m0 20v10h10V70H0m0 20v10h10V90H0z" fill="maroon" />
          <path d="M20 90v10H10v10h10v10h70v-10h10v-10H90V90H20z" fill="red" />
          <path d="M0 110v10h10v-10H0z" fill="maroon" />
          <path d="M100 110v10H90v10H80v50h10v10h10v10h10v-90h-10z" fill="red" />
          <path d="M10 120v10h10v-10H10M0 130v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10M0 150v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10M0 170v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10z" fill="maroon" />
          <path d="M30 180v10H20v10H10v10h90v-10H90v-10H80v-10H30z" fill="red" />
          <path d="M0 190v10h10v-10H0z" fill="maroon" />
        </symbol>
        <symbol id="count-4">
          <path d="M0 0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h20v-10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v10h20v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90H90V80H80V30h10V20h10V10h10V0H90v10H80V0H70v10H60V0H50v10H40V0H30v10H20V0H0z" />
          <path d="M20 0v10h10V0H20m20 0v10h10V0H40m20 0v10h10V0H60m20 0v10h10V0H80z" fill="maroon" />
          <path d="M0 10v90h10V90h10V80h10V30H20V20H10V10H0z" fill="red" />
          <path d="M30 10v10h10v10h10V20h10v10h10V20h10V10H70v10H60V10H50v10H40V10H30z" fill="maroon" />
          <path d="M100 10v10H90v10H80v50h10v10h10v10h10V10h-10M20 90v10H10v10h10v10h70v-10h10v-10H90V90H20z" fill="red" />
          <path d="M0 110v10h10v-10H0z" fill="maroon" />
          <path d="M100 110v10H90v10H80v50h10v10h10v10h10v-90h-10z" fill="red" />
          <path d="M10 120v10h10v-10H10M0 130v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10M0 150v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10M0 170v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10m30 0v10H30v10h10v-10h10v10h10v-10h10v10h10v-10H70v-10H60v10H50v-10H40M0 190v10h10v-10H0m20 10v10h10v-10H20m20 0v10h10v-10H40m20 0v10h10v-10H60m20 0v10h10v-10H80z" fill="maroon" />
        </symbol>
        <symbol id="count-5">
          <path d="M0 0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v-10h10v-10h10v-10h50v10h10v10h10v10h10v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90h10V80h-10V70h10V60h-10V50h10V40h-10V30h10V20h-10V10h10V0h-10v10H90v10H80v10H30V20H20V10H10V0H0z" />
          <path d="M10 0v10h10v10h10v10h50V20h10V10h10V0H10M0 10v90h10V90h10V80h10V30H20V20H10V10H0z" fill="red" />
          <path d="M100 10v10h10V10h-10M90 20v10H80v10h10v10H80v10h10v10H80v10h10v10h10V80H90V70h10V60H90V50h10V40H90V30h10V20H90m10 10v10h10V30h-10m0 20v10h10V50h-10m0 20v10h10V70h-10z" fill="maroon" />
          <path d="M20 90v10H10v10h10v10h70v-10h10v-10H90V90H20z" fill="red" />
          <path d="M100 90v10h10V90h-10M0 110v10h10v-10H0z" fill="maroon" />
          <path d="M100 110v10H90v10H80v50h10v10h10v10h10v-90h-10z" fill="red" />
          <path d="M10 120v10h10v-10H10M0 130v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10M0 150v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10M0 170v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10z" fill="maroon" />
          <path d="M30 180v10H20v10H10v10h90v-10H90v-10H80v-10H30z" fill="red" />
          <path d="M0 190v10h10v-10H0z" fill="maroon" />
        </symbol>
        <symbol id="count-6">
          <path d="M0 0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v-10h10v-10h10v-10h50v10h10v10h10v10h10v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90h10V80h-10V70h10V60h-10V50h10V40h-10V30h10V20h-10V10h10V0h-10v10H90v10H80v10H30V20H20V10H10V0H0z" />
          <path d="M10 0v10h10v10h10v10h50V20h10V10h10V0H10M0 10v90h10V90h10V80h10V30H20V20H10V10H0z" fill="red" />
          <path d="M100 10v10h10V10h-10M90 20v10H80v10h10v10H80v10h10v10H80v10h10v10h10V80H90V70h10V60H90V50h10V40H90V30h10V20H90m10 10v10h10V30h-10m0 20v10h10V50h-10m0 20v10h10V70h-10z" fill="maroon" />
          <path d="M20 90v10H10v10h10v10h70v-10h10v-10H90V90H20z" fill="red" />
          <path d="M100 90v10h10V90h-10z" fill="maroon" />
          <path d="M0 110v90h10v-10h10v-10h10v-50H20v-10H10v-10H0m100 0v10H90v10H80v50h10v10h10v10h10v-90h-10m-70 70v10H20v10H10v10h90v-10H90v-10H80v-10H30z" fill="red" />
        </symbol>
        <symbol id="count-7">
          <path d="M0 0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h20v-10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v10h20v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90H90V80H80V30h10V20h10V10h10V0h-10v10H90v10H80v10H30V20H20V10H10V0H0z" />
          <path d="M10 0v10h10v10h10v10h50V20h10V10h10V0H10z" fill="red" />
          <path d="M0 10v10h10V10H0z" fill="maroon" />
          <path d="M100 10v10H90v10H80v50h10v10h10v10h10V10h-10z" fill="red" />
          <path d="M10 20v10h10v10H10v10h10v10H10v10h10v10H10v10h10V80h10V70H20V60h10V50H20V40h10V30H20V20H10M0 30v10h10V30H0m0 20v10h10V50H0m0 20v10h10V70H0m0 20v10h10V90H0m30 0v10H20v10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v-10H80V90H70v10H60V90H50v10H40V90H30z" fill="maroon" />
          <path d="M30 100v10h10v-10H30m20 0v10h10v-10H50m20 0v10h10v-10H70z" />
          <path d="M0 110v10h10v-10H0z" fill="maroon" />
          <path d="M100 110v10H90v10H80v50h10v10h10v10h10v-90h-10z" fill="red" />
          <path d="M10 120v10h10v10H10v10h10v10H10v10h10v10H10v10h10v-10h10v-10H20v-10h10v-10H20v-10h10v-10H20v-10H10M0 130v10h10v-10H0m0 20v10h10v-10H0m0 20v10h10v-10H0m40 10v10H30v10h10v-10h10v10h10v-10h10v10h10v-10H70v-10H60v10H50v-10H40M0 190v10h10v-10H0m20 10v10h10v-10H20m20 0v10h10v-10H40m20 0v10h10v-10H60m20 0v10h10v-10H80z" fill="maroon" />
        </symbol>
        <symbol id="count-8">
          <path d="M0 0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v-10h10v-10h10v-10h50v10h10v10h10v10h10v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90H90V80H80V30h10V20h10V10h10V0h-10v10H90v10H80v10H30V20H20V10H10V0H0z" />
          <path d="M10 0v10h10v10h10v10h50V20h10V10h10V0H10M0 10v90h10V90h10V80h10V30H20V20H10V10H0m100 0v10H90v10H80v50h10v10h10v10h10V10h-10M20 90v10H10v10h10v10h70v-10h10v-10H90V90H20M0 110v90h10v-10h10v-10h10v-50H20v-10H10v-10H0m100 0v10H90v10H80v50h10v10h10v10h10v-90h-10m-70 70v10H20v10H10v10h90v-10H90v-10H80v-10H30z" fill="red" />
        </symbol>
        <symbol id="count-9">
          <path d="M0 0v10h10v10h10v10h10v50H20v10H10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v-10h10v-10h10v-10h50v10h10v10h10v10h10v-10h-10v-10H90v-10H80v-50h10v-10h10v-10h10v-10h-10V90H90V80H80V30h10V20h10V10h10V0h-10v10H90v10H80v10H30V20H20V10H10V0H0z" />
          <path d="M10 0v10h10v10h10v10h50V20h10V10h10V0H10M0 10v90h10V90h10V80h10V30H20V20H10V10H0m100 0v10H90v10H80v50h10v10h10v10h10V10h-10M20 90v10H10v10h10v10h70v-10h10v-10H90V90H20z" fill="red" />
          <path d="M0 110v10h10v-10H0z" fill="maroon" />
          <path d="M100 110v10H90v10H80v50h10v10h10v10h10v-90h-10z" fill="red" />
          <path d="M10 120v10h10v-10H10M0 130v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10M0 150v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10M0 170v10h10v-10H0m20 0v10h10v-10H20m-10 10v10h10v-10H10z" fill="maroon" />
          <path d="M30 180v10H20v10H10v10h90v-10H90v-10H80v-10H30z" fill="red" />
          <path d="M0 190v10h10v-10H0z" fill="maroon" />
        </symbol>
        <symbol id="count-minus">
          <path d="M0 0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h10v10H0v10h20v-10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v10h20v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10V90h10V80h-10V70h10V60h-10V50h10V40h-10V30h10V20h-10V10h10V0H90v10H80V0H70v10H60V0H50v10H40V0H30v10H20V0H0z" />
          <path d="M20 0v10h10V0H20m20 0v10h10V0H40m20 0v10h10V0H60m20 0v10h10V0H80M0 10v10h10V10H0m30 0v10h10v10h10V20h10v10h10V20h10V10H70v10H60V10H50v10H40V10H30m70 0v10h10V10h-10M10 20v10h10v10H10v10h10v10H10v10h10v10H10v10h10V80h10V70H20V60h10V50H20V40h10V30H20V20H10m80 0v10h10V20H90M0 30v10h10V30H0m80 0v10h10V30H80m20 0v10h10V30h-10M90 40v10h10V40H90M0 50v10h10V50H0m80 0v10h10V50H80m20 0v10h10V50h-10M90 60v10h10V60H90M0 70v10h10V70H0m80 0v10h10V70H80m20 0v10h10V70h-10M90 80v10h10V80H90M0 90v10h10V90H0z" fill="maroon" />
          <path d="M20 90v10H10v10h10v10h70v-10h10v-10H90V90H20z" fill="red" />
          <path d="M100 90v10h10V90h-10M0 110v10h10v-10H0m100 0v10h10v-10h-10m-90 10v10h10v-10H10m80 0v10h10v-10H90M0 130v10h10v-10H0m20 0v10h10v-10H20m60 0v10h10v-10H80m20 0v10h10v-10h-10m-90 10v10h10v-10H10m80 0v10h10v-10H90M0 150v10h10v-10H0m20 0v10h10v-10H20m60 0v10h10v-10H80m20 0v10h10v-10h-10m-90 10v10h10v-10H10m80 0v10h10v-10H90M0 170v10h10v-10H0m20 0v10h10v-10H20m60 0v10h10v-10H80m20 0v10h10v-10h-10m-90 10v10h10v-10H10m30 0v10H30v10h10v-10h10v10h10v-10h10v10h10v-10H70v-10H60v10H50v-10H40m50 0v10h10v-10H90M0 190v10h10v-10H0m100 0v10h10v-10h-10m-80 10v10h10v-10H20m20 0v10h10v-10H40m20 0v10h10v-10H60m20 0v10h10v-10H80z" fill="maroon" />
        </symbol>
        <symbol id="base-cell-border-press">
          <path d="M0 0v167.89h10V10h157.89V0H0z" fill="gray" />
        </symbol>
        <symbol id="cell-mine-bomb" viewBox="0 0 168 168">
          <use href="#base-cell-border-press" />
          <path d="M10 10v150h150V10H10z" fill="red" />
          <path d="M80 20v20H60v10H50V40H40v10h10v10H40v20H20v10h20v20h10v10H40v10h10v-10h10v10h20v20h10v-20h20v-10h10v10h10v-10h-10v-10h10V90h20V80h-20V60h-10V50h10V40h-10v10h-10V40H90V20H80z" />
          <path d="M60 60v20h20V60H60z" fill="white" />
        </symbol>
        <symbol id="face-normal">
          <path d="M0 0v250h10v10h250V10h-10V0H0z" fill="gray" />
          <path d="M250 0v10h10V0h-10z" fill="silver" />
          <path d="M10 10v230h10v-10h10V30h200V20h10V10H10z" fill="white" />
          <path d="M240 10v10h10V10h-10m-10 10v10h10V20h-10M30 30v200h200V30H30z" fill="silver" />
          <path d="M110 50v10H90v10H80v10H70v10H60v20H50v50h10v20h10v10h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-10V60h-20V50h-50z" />
          <path d="M110 60v10H90v10H80v10H70v20H60v50h10v20h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-20V60h-50z" fill="#ff0" />
          <path d="M100 100v20h20v-20h-20m50 0v20h20v-20h-20m-60 50v10h10v10h10v10h50v-10h10v-10h10v-10h-10v10h-10v10h-50v-10h-10v-10H90z" />
          <path d="M20 230v10h10v-10H20m-10 10v10h10v-10H10M0 250v10h10v-10H0z" fill="silver" />
        </symbol>
        {/* 扁平笑脸（无按钮外框）：首页「开一局」按钮图标专用——按钮本体已有银灰凸起边框，
            图标若再用 face-normal 会框中套框（2026-10-14 张老师：笑脸标记不应该再加按钮）。
            路径 = face-normal 第 4-6 号 path（脸廓/黄底/眼嘴），viewBox 裁到脸部区域放大显示 */}
        <symbol id="face-flat" viewBox="40 40 180 180">
          <path d="M110 50v10H90v10H80v10H70v10H60v20H50v50h10v20h10v10h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-10V60h-20V50h-50z" />
          <path d="M110 60v10H90v10H80v10H70v20H60v50h10v20h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-20V60h-50z" fill="#ff0" />
          <path d="M100 100v20h20v-20h-20m50 0v20h20v-20h-20m-60 50v10h10v10h10v10h50v-10h10v-10h10v-10h-10v10h-10v10h-50v-10h-10v-10H90z" />
        </symbol>
        {/* 元扫雷矢量笑脸组（2026-12-27 张老师定：非像素模式下笑脸按钮也换元扫雷矢量图）：
            1:1 取自 Metasweeper 默认皮肤 src/media/{smileface,clickface,smilefacedown,lostface,winface}.svg，
            原生 260×260 坐标域，与按钮外层 svg viewBox="0 0 260 260" 直接对齐；
            不带外框像素阶梯，圆眼/圆弧嘴/墨镜均为真矢量曲线。像素风格仍走原 face-* */}
        <symbol id="face-normal-hd">
          <polygon points="0,0 260,0 250,10 10,10 10,250 0,260" fill="#808080" />
          <polygon points="10,10 250,10 230,30 30,30 30,230 10,250" fill="#ffffff" />
          <rect x="30" y="30" width="200" height="200" fill="#c0c0c0" />
          <polygon points="260,260 0,260 30,230 230,230 230,30 260,0" fill="#808080" />
          <circle cx="135" cy="135" r="80" strokeWidth="7" stroke="#000000" fill="#ffff00" />
          <path d="M 95 150 Q 110 175, 135 175 T 175 150" fill="transparent" stroke="#000000" strokeWidth="8" />
          <circle cx="110" cy="110" r="11" fill="#000000" />
          <circle cx="160" cy="110" r="11" fill="#000000" />
        </symbol>
        {/* 按下格子（ooh 张嘴脸）＝ Metasweeper clickface.svg */}
        <symbol id="face-ooh-hd">
          <polygon points="0,0 260,0 250,10 10,10 10,250 0,260" fill="#808080" />
          <polygon points="10,10 250,10 230,30 30,30 30,230 10,250" fill="#ffffff" />
          <rect x="30" y="30" width="200" height="200" fill="#c0c0c0" />
          <polygon points="260,260 0,260 30,230 230,230 230,30 260,0" fill="#808080" />
          <circle cx="135" cy="135" r="80" strokeWidth="7" stroke="#000000" fill="#ffff00" />
          <circle cx="105" cy="105" r="13" fill="#000000" />
          <circle cx="165" cy="105" r="13" fill="#000000" />
          <ellipse cx="135" cy="165" rx="17" ry="20" fill="transparent" strokeWidth="10" stroke="#000000" />
        </symbol>
        {/* 按住笑脸按钮自身（press 下沉态）＝ Metasweeper smilefacedown.svg */}
        <symbol id="face-press-hd">
          <polygon points="0,0 260,0 250,10 10,10 10,250 0,260" fill="#808080" />
          <rect x="10" y="10" width="240" height="240" fill="#808080" />
          <rect x="30" y="30" width="220" height="220" fill="#c0c0c0" />
          <circle cx="135" cy="135" r="80" strokeWidth="7" stroke="#000000" fill="#ffff00" />
          <path d="M 95 150 Q 110 175, 135 175 T 175 150" fill="transparent" stroke="#000000" strokeWidth="8" />
          <circle cx="110" cy="110" r="11" fill="#000000" />
          <circle cx="160" cy="110" r="11" fill="#000000" />
        </symbol>
        <symbol id="face-lose-hd">
          <polygon points="0,0 260,0 250,10 10,10 10,250 0,260" fill="#808080" />
          <polygon points="10,10 250,10 230,30 30,30 30,230 10,250" fill="#ffffff" />
          <rect x="30" y="30" width="200" height="200" fill="#c0c0c0" />
          <polygon points="260,260 0,260 30,230 230,230 230,30 260,0" fill="#808080" />
          <circle cx="135" cy="135" r="80" strokeWidth="7" stroke="#000000" fill="#ffff00" />
          <line x1="91" y1="91" x2="119" y2="119" strokeWidth="7" stroke="#000000" />
          <line x1="91" y1="119" x2="119" y2="91" strokeWidth="7" stroke="#000000" />
          <line x1="179" y1="91" x2="151" y2="119" strokeWidth="7" stroke="#000000" />
          <line x1="151" y1="91" x2="179" y2="119" strokeWidth="7" stroke="#000000" />
          <path d="M 95 180 Q 110 155, 135 155 T 175 180" fill="transparent" stroke="#000000" strokeWidth="8" />
        </symbol>
        <symbol id="face-win-hd">
          <polygon points="0,0 260,0 250,10 10,10 10,250 0,260" fill="#808080" />
          <polygon points="10,10 250,10 230,30 30,30 30,230 10,250" fill="#ffffff" />
          <rect x="30" y="30" width="200" height="200" fill="#c0c0c0" />
          <polygon points="260,260 0,260 30,230 230,230 230,30 260,0" fill="#808080" />
          <circle cx="135" cy="135" r="80" strokeWidth="7" stroke="#000000" fill="#ffff00" />
          <polygon points="55,135 95,105 175,105 215,135 215,145 175,115 95,115 55,145" fill="#000000" />
          <path d="M 90 113 C 85 153, 130 153, 130 113" fill="#000000" />
          <path d="M 180 113 C 185 153, 140 153, 140 113" fill="#000000" />
          <path d="M 105 163 Q 110 178, 135 178 T 165 163" fill="transparent" stroke="#000000" strokeWidth="7" />
        </symbol>
        <symbol id="face-press-cell">
          <path d="M0 0v250h10v10h250V10h-10V0H0z" fill="gray" />
          <path d="M250 0v10h10V0h-10z" fill="silver" />
          <path d="M10 10v230h10v-10h10V30h200V20h10V10H10z" fill="white" />
          <path d="M240 10v10h10V10h-10m-10 10v10h10V20h-10M30 30v200h200V30H30z" fill="silver" />
          <path d="M110 50v10H90v10H80v10H70v10H60v20H50v50h10v20h10v10h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-10V60h-20V50h-50z" />
          <path d="M110 60v10H90v10H80v10H70v20H60v50h10v20h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-20V60h-50z" fill="#ff0" />
          <path d="M90 90v10h10V90H90z" fill="olive" />
          <path d="M100 90v10H90v10h10v10h10v-10h10v-10h-10V90h-10z" />
          <path d="M110 90v10h10V90h-10m40 0v10h10V90h-10z" fill="olive" />
          <path d="M160 90v10h-10v10h10v10h10v-10h10v-10h-10V90h-10z" />
          <path d="M170 90v10h10V90h-10m-80 20v10h10v-10H90m20 0v10h10v-10h-10m40 0v10h10v-10h-10m20 0v10h10v-10h-10z" fill="olive" />
          <path d="M120 140v20h-10v10h10v20h30v-20h10v-10h-10v-20h-30z" />
          <path d="M110 150v10h10v-10h-10z" fill="olive" />
          <path d="M130 150v10h-10v10h10v10h10v-10h10v-10h-10v-10h-10z" fill="#ff0" />
          <path d="M150 150v10h10v-10h-10m-40 20v10h10v-10h-10m40 0v10h10v-10h-10z" fill="olive" />
          <path d="M20 230v10h10v-10H20m-10 10v10h10v-10H10M0 250v10h10v-10H0z" fill="silver" />
        </symbol>
        <symbol id="face-press-normal">
          <path d="M0 0v250h10v10h250V10h-10V0H0z" fill="gray" />
          <path d="M250 0v10h10V0h-10M20 20v230h230V20H20z" fill="silver" />
          <path d="M120 60v10h-20v10H90v10H80v10H70v20H60v50h10v20h10v10h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-10h10v-20h10v-50h-10v-20h-10V90h-10V80h-10V70h-20V60h-50z" />
          <path d="M120 70v10h-20v10H90v10H80v20H70v50h10v20h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-20h10v-50h-10v-20h-10V90h-10V80h-20V70h-50z" fill="#ff0" />
          <path d="M110 110v20h20v-20h-20m50 0v20h20v-20h-20m-60 50v10h10v10h10v10h50v-10h10v-10h10v-10h-10v10h-10v10h-50v-10h-10v-10h-10z" />
          <path d="M0 250v10h10v-10H0z" fill="silver" />
        </symbol>
        <symbol id="face-lose">
          <path d="M0 0v250h10v10h250V10h-10V0H0z" fill="gray" />
          <path d="M250 0v10h10V0h-10z" fill="silver" />
          <path d="M10 10v230h10v-10h10V30h200V20h10V10H10z" fill="white" />
          <path d="M240 10v10h10V10h-10m-10 10v10h10V20h-10M30 30v200h200V30H30z" fill="silver" />
          <path d="M110 50v10H90v10H80v10H70v10H60v20H50v50h10v20h10v10h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-10V60h-20V50h-50z" />
          <path d="M110 60v10H90v10H80v10H70v20H60v50h10v20h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-20V60h-50z" fill="#ff0" />
          <path d="M90 90v10h10v10H90v10h10v-10h10v10h10v-10h-10v-10h10V90h-10v10h-10V90H90m60 0v10h10v10h-10v10h10v-10h10v10h10v-10h-10v-10h10V90h-10v10h-10V90h-10m-40 60v10h-10v10H90v10h10v-10h10v-10h50v10h10v10h10v-10h-10v-10h-10v-10h-50z" />
          <path d="M20 230v10h10v-10H20m-10 10v10h10v-10H10M0 250v10h10v-10H0z" fill="silver" />
        </symbol>
        <symbol id="face-win">
          <path d="M0 0v250h10v10h250V10h-10V0H0z" fill="gray" />
          <path d="M250 0v10h10V0h-10z" fill="silver" />
          <path d="M10 10v230h10v-10h10V30h200V20h10V10H10z" fill="white" />
          <path d="M240 10v10h10V10h-10m-10 10v10h10V20h-10M30 30v200h200V30H30z" fill="silver" />
          <path d="M110 50v10H90v10H80v10H70v10H60v20H50v50h10v20h10v10h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-10h10v-20h10v-50h-10V90h-10V80h-10V70h-10V60h-20V50h-50z" />
          <path d="M110 60v10H90v10H80v10H70v20H60v20h10v10H60v20h10v20h10v10h10v10h20v10h50v-10h20v-10h10v-10h10v-20h10v-20h-10v-10h10v-20h-10V90h-10V80h-10V70h-20V60h-50z" fill="#ff0" />
          <path d="M90 100v10H80v10H70v10h10v-10h10v10h10v10h20v-10h10v-20h10v20h10v10h20v-10h10v-10h10v10h10v-10h-10v-10h-10v-10H90z" />
          <path d="M90 130v10h10v-10H90m80 0v10h10v-10h-10z" fill="olive" />
          <path d="M100 160v10h10v10h50v-10h10v-10h-10v10h-50v-10h-10z" />
          <path d="M20 230v10h10v-10H20m-10 10v10h10v-10H10M0 250v10h10v-10H0z" fill="silver" />
        </symbol>
        <symbol id="top-counters">
          <path d="M0 0v240h10V10h390V0H0z" fill="gray" />
          <path d="M400 0v10h10V0h-10z" fill="silver" />
          <path d="M10 10v230h390V10H10z" />
          <path d="M400 10v230H10v10h400V10h-10z" fill="white" />
          <path d="M40 20v10h10v10h10v10h10V40h10v10h10V40h10V30h10V20h-10v10H90V20H80v10H70V20H60v10H50V20H40m130 0v10h10v10h10v10h10V40h10v10h10V40h10V30h10V20h-10v10h-10V20h-10v10h-10V20h-10v10h-10V20h-10m130 0v10h10v10h10v10h10V40h10v10h10V40h10V30h10V20h-10v10h-10V20h-10v10h-10V20h-10v10h-10V20h-10M20 30v10h10v10H20v10h10v10H20v10h10v10H20v10h10v10H20v10h10v-10h10v-10h10V90H40V80h10V70H40V60h10V50H40V40H30V30H20z" fill="maroon" />
          <path d="M60 30v10h10V30H60m20 0v10h10V30H80z" />
          <path d="M120 30v10h-10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h10v10h10v-10h-10v-10h10V90h-10V80h10V70h-10V60h10V50h-10V40h10V30h-10m30 0v10h10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h-10v10h10v-10h10v-10h10V90h-10V80h10V70h-10V60h10V50h-10V40h-10V30h-10z" fill="maroon" />
          <path d="M190 30v10h10V30h-10m20 0v10h10V30h-10z" />
          <path d="M250 30v10h-10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h10v10h10v-10h-10v-10h10V90h-10V80h10V70h-10V60h10V50h-10V40h10V30h-10m30 0v10h10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h-10v10h10v-10h10v-10h10V90h-10V80h10V70h-10V60h10V50h-10V40h-10V30h-10z" fill="maroon" />
          <path d="M320 30v10h10V30h-10m20 0v10h10V30h-10z" />
          <path d="M380 30v10h-10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h10v10h10v-10h-10v-10h10V90h-10V80h10V70h-10V60h10V50h-10V40h10V30h-10z" fill="maroon" />
          <path d="M30 50v10h10V50H30m80 0v10h10V50h-10m50 0v10h10V50h-10m80 0v10h10V50h-10m50 0v10h10V50h-10m80 0v10h10V50h-10M30 70v10h10V70H30m80 0v10h10V70h-10m50 0v10h10V70h-10m80 0v10h10V70h-10m50 0v10h10V70h-10m80 0v10h10V70h-10M30 90v10h10V90H30m80 0v10h10V90h-10m50 0v10h10V90h-10m80 0v10h10V90h-10m50 0v10h10V90h-10m80 0v10h10V90h-10z" />
          <path d="M50 110v10H40v10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v-10h-10v-10H90v10H80v-10H70v10H60v-10H50m130 0v10h-10v10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v-10h-10v-10h-10v10h-10v-10h-10v10h-10v-10h-10m130 0v10h-10v10h10v10h10v-10h10v10h10v-10h10v10h10v-10h10v-10h-10v-10h-10v10h-10v-10h-10v10h-10v-10h-10z" fill="maroon" />
          <path d="M50 120v10h10v-10H50m20 0v10h10v-10H70m20 0v10h10v-10H90m90 0v10h10v-10h-10m20 0v10h10v-10h-10m20 0v10h10v-10h-10m90 0v10h10v-10h-10m20 0v10h10v-10h-10m20 0v10h10v-10h-10z" />
          <path d="M20 130v10h10v10H20v10h10v10H20v10h10v10H20v10h10v10H20v10h10v-10h10v-10h10v-10H40v-10h10v-10H40v-10h10v-10H40v-10H30v-10H20m100 0v10h-10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h10v10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10m30 0v10h10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h-10v10h10v-10h10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h-10v-10h-10m100 0v10h-10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h10v10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10m30 0v10h10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h-10v10h10v-10h10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h-10v-10h-10m100 0v10h-10v10h-10v10h10v10h-10v10h10v10h-10v10h10v10h10v10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10v-10h10v-10h-10z" fill="maroon" />
          <path d="M30 150v10h10v-10H30m80 0v10h10v-10h-10m50 0v10h10v-10h-10m80 0v10h10v-10h-10m50 0v10h10v-10h-10m80 0v10h10v-10h-10M30 170v10h10v-10H30m80 0v10h10v-10h-10m50 0v10h10v-10h-10m80 0v10h10v-10h-10m50 0v10h10v-10h-10m80 0v10h10v-10h-10M30 190v10h10v-10H30m80 0v10h10v-10h-10m50 0v10h10v-10h-10m80 0v10h10v-10h-10m50 0v10h10v-10h-10m80 0v10h10v-10h-10z" />
          <path d="M60 200v10H50v10H40v10h10v-10h10v10h10v-10h10v10h10v-10h10v10h10v-10h-10v-10H90v-10H80v10H70v-10H60m130 0v10h-10v10h-10v10h10v-10h10v10h10v-10h10v10h10v-10h10v10h10v-10h-10v-10h-10v-10h-10v10h-10v-10h-10m130 0v10h-10v10h-10v10h10v-10h10v10h10v-10h10v10h10v-10h10v10h10v-10h-10v-10h-10v-10h-10v10h-10v-10h-10z" fill="maroon" />
          <path d="M60 210v10h10v-10H60m20 0v10h10v-10H80m110 0v10h10v-10h-10m20 0v10h10v-10h-10m110 0v10h10v-10h-10m20 0v10h10v-10h-10z" />
          <path d="M0 240v10h10v-10H0z" fill="silver" />
        </symbol>
      {/* ---- 棋盘格矢量贴图（flop player SkinSprites 同源，GPL-3.0）----
          2026-10-14 张老师定：大倍率（≥1.5x，含全屏拉满/横屏顶满）下切换矢量渲染，
          小倍率保持 legacy 位图精灵。提取法：flop 打包 JS 的 createVNode 编译产物
          逐 symbol 括号配对提取（与笑脸/计时器同源同法），viewBox 0 0 168 168。
          映射：bm=cell-mine、bn=cell-flag-wrong、bc=交叉雷、炸弹格沿用 cell-mine-bomb */}
      <symbol id="cell-normal" viewBox="0 0 168 168">
        <path d="M0 0v150h10v-10h10V20h120V10h10V0H0z" fill="white" />
        <path d="M150 0v10h-10v10H20v120H10v10H0v10h10v-10h10v-10h120V20h10V10h10V0h-10z" fill="silver" />
        <path d="M150 10v10h-10v120H20v10H10v17.89h157.89V10h-10z" fill="gray" />
      </symbol>
      <symbol id="cell-press" viewBox="0 0 168 168">
        <use href="#base-cell-border-press" />
        <path d="M10 10v150h150V10H10z" fill="silver" />
      </symbol>
      <symbol id="cell-number-0" viewBox="0 0 168 168">
        <use href="#cell-press" />
      </symbol>
      <symbol id="cell-number-1" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M80 30v10H70v10H60v10H50v10h20v40H50v20h70v-20h-20V30H80z" fill="#00f" />
      </symbol>
      <symbol id="cell-number-2" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M40 30v10H30v20h30V50h40v20H80v10H60v10H40v10H30v30h100v-20H70v-10h20V90h20V80h10V70h10V40h-10V30H40z" fill="green" />
      </symbol>
      <symbol id="cell-number-3" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M30 30v20h70v20H60v20h40v20H30v20h90v-10h10V90h-10V70h10V40h-10V30H30z" fill="red" />
      </symbol>
      <symbol id="cell-number-4" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M50 30v20H40v20H30v20h60v40h30V90h10V70h-10V30H90v40H70V50h10V30H50z" fill="navy" />
      </symbol>
      <symbol id="cell-number-5" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M30 30v60h70v20H30v20h90v-10h10V80h-10V70H60V50h70V30H30z" fill="maroon" />
      </symbol>
      <symbol id="cell-number-6" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M40 30v10H30v80h10v10h80v-10h10V80h-10V70H60V50h60V30H40z" fill="teal" />
        <path d="M60 90v20h40V90H60z" fill="silver" />
      </symbol>
      <symbol id="cell-number-7" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M30 30v20h70v20H90v20H80v20H70v20h30v-20h10V90h10V70h10V30H30z" />
      </symbol>
      <symbol id="cell-number-8" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M40 30v10H30v30h10v20H30v30h10v10h80v-10h10V90h-10V70h10V40h-10V30H40z" fill="gray" />
        <path d="M60 50v20h40V50H60m0 40v20h40V90H60z" fill="silver" />
      </symbol>
      {/* ---- 高清数字（2026-11-09 张老师定，默认启用）：「像素风格」开关关闭时
          经 numSym() 接管 b1..b8 的高清矢量字形；开关打开（像素风格）时回落上方
          flop 原版字形（位图描边提取的阶梯路径，像素感）。字形 1:1 取自 Metasweeper
          （github.com/eee555/Metasweeper，GPL-3.0 附加商业限制；本站非商业使用）
          src/media/cell1..8.svg——平滑曲线/折线重制字形。坐标系零换算直接内联：
          metasweeper 160 视框的开格面区（10..160）与站内 cell-press 面区（168 视框
          内 10..160）完全重合，字形均落 30..130；格底沿用站内 cell-press，凹凸
          bevel 与全站一致。
          锐化（2026-11-09 张老师报「关闭像素开关后数字边缘发虚」）：数字 path 加
          stroke 同色描边——曲线/斜段的抗锯齿过渡带在 zoom1.71×dpr2 下有
          2-3px，占细笔画（20-30 单位）比例大＝视觉发虚；同色描边吃掉过渡带外半段。
          锐化三代（2026-11-10 张老师问「矢量为什么还要描边」→ 定论：彻底去描边）：
          描边两代实测均是「涂黑过渡带」的治标法，几何外扩＝必然变粗（4 单位墨水
          +15~19%、自适应 2 单位仍 +2~14%），与像素版（+0~3%）始终有肉眼差。
          病根是抗锯齿：矢量曲线边缘落在像素中间 → 浏览器画半透明过渡带＝发虚；
          像素版阶梯边缘横平竖直踩整数像素才不虚。正解＝SVG 专用开关
          shape-rendering="crispEdges"：对数字图形关掉抗锯齿，边缘按整数设备
          像素硬切——粗细＝纯字形（与像素版同墨水），锐度＝像素版同级；曲线斜段
          的阶梯发生在设备像素级（dpr2 下 0.5 物理像素/级，远细于像素版 1.6px
          阶梯）。无需任何运行时剂量换算，全消费方（练习/排行 canvas/录像）零适配 */}
      <symbol id="cell-number-1-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <polygon points="50,110 50,130 120,130 120,110 100,110 100,30 85,30 50,65 50,70 70,70 70,110" fill="#0000ff" shapeRendering="crispEdges" />
      </symbol>
      <symbol id="cell-number-2-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M 30 60 Q 30 30, 65 30 H 95 Q 130 30, 130 60 C 130 85, 70 100, 60 110 H 130 V 130 H 30 V 115 C 30 80, 100 80, 100 60 Q 100 50, 90 50 H 70 Q 60 50, 60 60" fill="#008000" shapeRendering="crispEdges" />
      </symbol>
      <symbol id="cell-number-3-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M 30 30 H 95 Q 130 30, 130 60 Q 130 75, 115 80 Q 130 85, 130 100 Q 130 130, 95 130 H 30 V 110 H 90 Q 100 110, 100 100 T 90 90 H 60 V 70 H 90 Q 100 70, 100 60 T 90 50 H 30" fill="#ff0000" shapeRendering="crispEdges" />
      </symbol>
      <symbol id="cell-number-4-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <polygon points="55,30 30,80 30,90 90,90 90,130 120,130 120,90 130,90 130,70 120,70 120,30 90,30 90,70 65,70 85,30" fill="#000080" shapeRendering="crispEdges" />
      </symbol>
      <symbol id="cell-number-5-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M 30 30 H 130 V 50 H 60 V 70 H 95 Q 130 70, 130 100 T 95 130 H 30 V 110 H 90 Q 100 110, 100 100 T 90 90 H 30" fill="#800000" shapeRendering="crispEdges" />
      </symbol>
      <symbol id="cell-number-6-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M 120 30 V 50 H 80 Q 60 50, 60 60 V 100 Q 60 110, 80 110 T 100 100 T 80 90 H 60 V 70 H 95 Q 130 70, 130 100 T 95 130 H 65 Q 30 130, 30 100 V 60 Q 30 30, 65 30" fill="#008080" shapeRendering="crispEdges" />
      </symbol>
      <symbol id="cell-number-7-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M 30 30 H 130 V 60 L 95 130 H 65 L 100 60 V 50 H 30" fill="#000000" shapeRendering="crispEdges" />
      </symbol>
      <symbol id="cell-number-8-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M 65 30 H 95 Q 130 30, 130 60 Q 130 75, 115 80 H 100 V 60 Q 100 50, 90 50 H 70 Q 60 50, 60 60 T 70 70 H 90 Q 100 70, 100 60 V 100 Q 100 90, 90 90 H 70 Q 60 90, 60 100 T 70 110 H 90 Q 100 110, 100 100 V 80 H 115 Q 130 85, 130 100 Q 130 130, 95 130 H 65 Q 30 130, 30 100 Q 30 85, 45 80 Q 30 75, 30 60 Q 30 30, 65 30" fill="#808080" shapeRendering="crispEdges" />
      </symbol>
      {/* ---- 高清标物图（2026-11-10 张老师定）：「像素风格」开关关闭（默认高清）时
          经 numSym() 接管 bf（旗）/bm（雷）/bn（错雷）与 bomb（踩到的雷，paintBomb/
          drawCellCls 直取 cell-mine-bomb-hd）；开关打开回落 flop 原版。图形 1:1 取自
          Metasweeper（github.com/eee555/Metasweeper，GPL-3.0 附加商业限制；本站
          非商业使用）src/media/cellflag.svg、mine.svg、blast.svg、falsemine.svg
          ——平滑几何图形（圆/多边形/粗条带）重制，任意倍率不发虚。坐标系零换算
          直接内联（与上方高清数字同法）：Metasweeper 160 视框的开格面区（10..160）
          与站内 168 视框 cell-press 面区完全重合，雷中心 (85,85) 恰为面区中心。
          格底沿用站内体系（旗=cell-normal-solid 凸起面、雷/错雷=cell-press、
          炸雷=base-cell-border-press+红面），bevel 与全站一致。
          ⚠️ 源文件 mine.svg 的第二条对角刺 line 属性笔误（x2 写两遍，浏览器取首
          值会画出 (0,40)→(40,130) 的歪线），按米字八刺口径修复为反对角
          (130,40)→(40,130)——与 flop 原版雷、Windows 经典雷刺型一致 */}
      {/* 高清未开格（2026-12-27 张老师报「未打开格子放大后锯齿明显」，指定换元扫雷矢量图形）：
          1:1 取自 Metasweeper 默认皮肤 src/media/cellup.svg（160×160 坐标域）——
          干净 45° 斜接凸角（白左上/灰右下，各 20 单位）+ 实心 #c0c0c0 银面，
          替代 flop 像素贴图 cell-normal-solid（阶梯缺角 + 17.89/167.89 小数边）；
          不加 crispEdges，斜接角走原生抗锯齿，任意倍率平滑。像素风格仍走 cell-normal-solid */}
      <symbol id="cell-normal-hd" viewBox="0 0 160 160">
        <rect x="0" y="0" width="160" height="160" fill="#c0c0c0" />
        <polygon points="0,0 160,0 140,20 20,20 20,140 0,160" fill="#ffffff" />
        <polygon points="160,160 160,0 140,20 140,140 20,140 0,160" fill="#808080" />
      </symbol>
      {/* 高清问号（Metasweeper cellquestion.svg，原生 160 坐标域）：
          底面 cell-normal-hd 与原 SVG 四形铺底像素等价；像素风格仍走 cell-question-solid */}
      <symbol id="cell-question-hd" viewBox="0 0 160 160">
        <use href="#cell-normal-hd" />
        <path d="M60 60 A20 20 0 0 1 100 60 L100 70 L80 85 L80 100" fill="none" stroke="#000000" strokeWidth="20" strokeLinecap="butt" strokeLinejoin="miter" />
        <rect x="70" y="110" width="20" height="20" fill="#000000" />
      </symbol>
      {/* 高清旗（Metasweeper cellflag.svg，原生 160 坐标域）：黑杆黑底座 + 左指红三角旗，
          底面改用同款 cell-normal-hd 凸起银面——旗格与旁边未开格共用同一边框斜接几何，
          不再出现旗格 168 旧斜边、空格 160 新斜边的混排错位 */}
      <symbol id="cell-flag-hd" viewBox="0 0 160 160">
        <use href="#cell-normal-hd" />
        <rect x="40" y="110" width="80" height="20" fill="#000000" />
        <rect x="60" y="100" width="40" height="10" fill="#000000" />
        <rect x="80" y="40" width="10" height="60" fill="#000000" />
        <path d="M 90 30 L 35 57 L 90 84" fill="#ff0000" />
      </symbol>
      {/* 高清雷（Metasweeper mine.svg，圆雷体 + 米字八刺 + 白高光）：
          底面 cell-press 银面（雷格已揭示，与 flop 版 cell-mine 同构） */}
      <symbol id="cell-mine-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <circle cx="85" cy="85" r="45" fill="#000000" />
        <rect x="20" y="80" width="130" height="10" fill="#000000" />
        <rect x="80" y="20" width="10" height="130" fill="#000000" />
        <line x1="40" y1="40" x2="130" y2="130" stroke="#000000" strokeWidth="10" />
        <line x1="130" y1="40" x2="40" y2="130" stroke="#000000" strokeWidth="10" />
        <circle cx="70" cy="70" r="11" fill="#ffffff" />
      </symbol>
      {/* 高清踩雷格（Metasweeper blast.svg：红面 + 同款雷）。paintBomb 的 ranked
          分支与 drawCellCls("bomb") 取名 cell-mine-bomb-hd；DOM 分支写死
          href="#cell-mine-bomb"（见 OnlinePlay bombSym() 收口） */}
      <symbol id="cell-mine-bomb-hd" viewBox="0 0 168 168">
        <use href="#base-cell-border-press" />
        <rect x="10" y="10" width="150" height="150" fill="#ff0000" />
        <circle cx="85" cy="85" r="45" fill="#000000" />
        <rect x="20" y="80" width="130" height="10" fill="#000000" />
        <rect x="80" y="20" width="10" height="130" fill="#000000" />
        <line x1="40" y1="40" x2="130" y2="130" stroke="#000000" strokeWidth="10" />
        <line x1="130" y1="40" x2="40" y2="130" stroke="#000000" strokeWidth="10" />
        <circle cx="70" cy="70" r="11" fill="#ffffff" />
      </symbol>
      {/* 高清标错的雷（Metasweeper falsemine.svg：银面 + 同款雷 + 贯格红叉） */}
      <symbol id="cell-flag-wrong-hd" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <circle cx="85" cy="85" r="45" fill="#000000" />
        <rect x="20" y="80" width="130" height="10" fill="#000000" />
        <rect x="80" y="20" width="10" height="130" fill="#000000" />
        <line x1="40" y1="40" x2="130" y2="130" stroke="#000000" strokeWidth="10" />
        <line x1="130" y1="40" x2="40" y2="130" stroke="#000000" strokeWidth="10" />
        <circle cx="70" cy="70" r="11" fill="#ffffff" />
        <polygon points="15,30 35,30 155,150 135,150" fill="#ff0000" />
        <polygon points="155,30 135,30 15,150 35,150" fill="#ff0000" />
      </symbol>
      <symbol id="cell-flag" viewBox="0 0 168 168">
        <use href="#cell-normal" />
        <path d="M70 30v10H50v10H40v10h10v10h20v10h20V30H70z" fill="red" />
        <path d="M80 80v20H60v10H40v20h80v-20h-20v-10H90V80H80z" />
      </symbol>
      <symbol id="cell-flag-wrong" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M80 20v20H60v20h20v20h10V70h10V60h10V40H90V20H80z" />
        <path d="M20 30v10h10v10h10v10h10v10h10v10h10v20H60v10H50v10H40v10H30v10H20v10h20v-10h10v-10h10v-10h10v-10h10v-10h10v10h10v10h10v10h10v10h10v10h20v-10h-10v-10h-10v-10h-10v-10h-10v-10h-10V80h10V70h10V60h10V50h10V40h10V30h-20v10h-10v10h-10v10h-10v10H90v10H80V70H70V60H60V50H50V40H40V30H20z" fill="red" />
        <path d="M40 60v20H20v10h20v20h20v-10h10V80H60V70H50V60H40z" />
        <path d="M70 60v10h10V60H70z" fill="white" />
        <path d="M120 60v10h-10v10h-10v20h10v10h20V90h20V80h-20V60h-10m-40 40v10H70v10H60v10h20v20h10v-20h20v-10h-10v-10H90v-10H80z" />
      </symbol>
      <symbol id="cell-question" viewBox="0 0 168 168">
        <use href="#cell-normal" />
        <path d="M60 30v10H50v20h20V40h20v30H80v10H70v20h20V80h10V70h10V40h-10V30H60m10 80v20h20v-20H70z" />
      </symbol>
      <symbol id="cell-question-press" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M70 40v10H60v20h20V50h20v30H90v10H80v20h20V90h10V80h10V50h-10V40H70m10 80v20h20v-20H80z" />
      </symbol>
      {/* 站内扩展（2026-10-14 张老师定：棋盘垫深灰底填格缝）：cell-normal/flag/question
          的面区中央透明（flop 原版靠页面底色透出银面），垫深灰后未开格面会跟着变灰——
          这三个实心变体用 cell-press 银面垫底 + 原贴图叠印，面恒为银色不透底 */}
      <symbol id="cell-normal-solid" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <use href="#cell-normal" />
      </symbol>
      <symbol id="cell-flag-solid" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <use href="#cell-flag" />
      </symbol>
      <symbol id="cell-question-solid" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <use href="#cell-question" />
      </symbol>
      <symbol id="cell-mine" viewBox="0 0 168 168">
        <use href="#cell-press" />
        <path d="M80 20v20H60v10H50V40H40v10h10v10H40v20H20v10h20v20h10v10H40v10h10v-10h10v10h20v20h10v-20h20v-10h10v10h10v-10h-10v-10h10V90h20V80h-20V60h-10V50h10V40h-10v10h-10V40H90V20H80z" />
        <path d="M60 60v20h20V60H60z" fill="white" />
      </symbol>
      {/* 鼠标箭头（flop-player SkinSprites.vue 的 cursor-arrow，路径 1:1；配色改为
          亮白灰填充 #F0F0EA + 深灰描边——2026-10-14 张老师两轮定色：蓝→亮灰→再亮）：
          在线玩自研回放的光标贴图。坐标域 0-120 x 0-190，尖端在 (5,12) */}
      <symbol id="cursor-arrow" viewBox="0 0 120 190">
        <polygon
          points="119.72,127.46 70.38,127.46 90.64,168.68 61.19,183.61 38.59,137.28 5.00,170.04 5.00,12.12"
          strokeWidth="10"
          style={{ fill: "#F0F0EA", stroke: "#424A52" }}
        />
      </symbol>

      </svg>
  );
}
