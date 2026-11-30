// 练习局逐盘活跃点计算——**单一来源**：
// 服务端 /api/track/practice 落库与练习页客户端「活跃+N」实时自增共用同一函数，
// 防两处口径漂移。纯函数零依赖（客户端可安全打包）。
//
// 口径（2026-11-30 张老师定）：排行模式与在线练习（非排行）**分口径**——
//   排行模式（ranked=true，等同上传录像）：初级胜=1 败=0；中级胜=2、败局完成率≥50%=1；
//     高级完成率≥50% 按 floor(率×10)（败局 5~9 点，胜局 solvedBv=bbbv 恒=10）。
//   在线练习非排行（ranked=false）：初级与自定义**不计点**（引导上排行模式）；
//     中级胜局=1、败局不计；高级胜局=5、败局不计。
// 整数运算防浮点取整误差（直接 solvedBv/bbbv>=0.5 会踩 0.7×10=6.999… floor 成 6 的坑）。
//
// 修订史：
//   2026-11-08 初版：初级胜=1、中级胜=2/过半败局=1、高级过半 floor(率×10)（门槛初版 20%
//     当日即被套利——35627 扫到 20% 即重开刷出单日 2099 点，21:01 改过半）、自定义胜=1。
//   2026-11-11 两轮：先改 1/4/20 + 非排行减半，当日 15:57 恢复 1/2/10 且两模式同口径。
//   2026-11-30 张老师定：两模式分口径（见上），第 5 参 ranked 重新生效。
//     ⚠️ 第 5 参缺省（undefined）按**排行模式**计——只有 /api/track/practice 明确传
//     ranked=false 的在线练习非排行局才走分口径；旧客户端/core 不传参时行为与 11-11 版一致。
export function practiceActPoints(
  level: string,
  won: boolean,
  bbbv: number,
  solvedBv: number,
  ranked?: boolean,
): number {
  if (ranked === false) {
    // 在线练习非排行模式：初级/自定义不计点；中级完成=1；高级完成=5（败局不计）
    if (level === "exp") return won ? 5 : 0;
    if (level === "int") return won ? 1 : 0;
    return 0;
  }
  if (level === "exp") {
    // 高级：完成率≥50%（过半）给 floor(率×10)（败局 5~9 点）；胜局恒得 10
    return solvedBv * 2 >= bbbv ? Math.floor((solvedBv * 10) / bbbv) : 0;
  }
  if (level === "int") {
    if (won) return 2; // 中级完成=2
    return solvedBv * 2 >= bbbv ? 1 : 0; // 败局完成率≥50% 给 1
  }
  return won ? 1 : 0; // 初级/自定义：完成=1 不成=0
}
