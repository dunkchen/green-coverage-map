# 绿地覆盖 · 青禾街区公园服务圈（视觉编程题 · 地图可视化 · 中等）

一道完整的"Visual Coding SVG 与动画"评测题：原始需求（`brief.md`）、输入素材（`inputs/`）、可运行参考成品（`reference/`）、验收 rubric（`rubric.csv`），外加独立校验程序与实测证据。

## 目录

```
├─ brief.md                 原始需求（首轮 A1 → 变更一 A2 → 变更二 A3 → 变更三 A4）+ 交付接口契约
├─ inputs/
│  ├─ map.js                合成街区数据：6 个坊、70 个居民网格、2 处公园
│  └─ schema.md             数据字段、编号规则、覆盖口径与边界网格
├─ reference/               参考成品（原生 HTML/CSS/JS + 内联 SVG，零依赖、零构建）
│  ├─ index.html            页面骨架与右栏结构
│  ├─ styles.css            地图 / 面板 / 手柄 / 气泡样式
│  ├─ model.js              纯计算模型（Node 与浏览器同 API）
│  └─ view.js               渲染、指针交互、缩放平移、扩张动画、页内自检
├─ rubric.csv               19 条是非判据（视觉 / 功能 / 定量）
├─ fixtures/expected.json   9 组期望（由独立 Python 实现按 brief 规则算出）
├─ verify.cjs               独立校验：重放 fixture + 枚举交叉验证 + 不变量
├─ evidence/
│  ├─ results.json          verify.cjs 与篡改测试的实测结果
│  ├─ browser.json          browser-check.mjs 的完整输出（11 项全 PASS）
│  ├─ browser.md            浏览器交互实测记录（中文摘要）
│  ├─ browser-check.mjs     无头 Chromium/CDP 交互验收脚本（Node 22+，零依赖）
│  └─ screenshots/          default 与单园视图截图（1440×1000）
├─ SOURCES.md               逐文件来源、权利与训练/评测授权
├─ uniqueness.md            同批题型差异与数据指纹
└─ README.md
```

## 30 秒预览

1. 用桌面 Chromium / Edge 打开 `reference/index.html`（双击即可，`file://` 可用，无网络请求）。
   默认即最终状态：双园合并、两园半径 24 → 只被一处覆盖 **22** 格、同时被两处覆盖 **2** 格（R26、R35）、覆盖合计 **24** 格。
2. 地址末尾加 `#test` 重新加载，页面底部输出 8 行自检：`RESULT 8/8 PASS`。

## 校验（在包根目录执行）

需要 Node 22+（仅标准库，无 npm 依赖）。

```bash
# 1) 独立校验：9 条 fixture + 8931 个枚举状态交叉比对，全部通过时退出码 0
node verify.cjs

# 2) 篡改测试：复制 expected.json，把 default-both 的 expected.once[0] 改成 "R99"
node verify.cjs tampered.json        # 退出码 1，stderr 首行：MISMATCH default-both once[0]: got "R04" want "R99"

# 3) 真实浏览器交互验收：需要本机 Edge/Chrome（或设置 BROWSER_EXE 指向浏览器可执行文件）
node evidence/browser-check.mjs
```

本机实测（已写入 `evidence/`）：

| 项目 | 结果 |
| --- | --- |
| `node verify.cjs` | 9 fixtures、8931 个枚举状态、8958 次比对、8940 次不变量检查，`pass: true` |
| 篡改第一项期望 | 退出码 1，报首个不匹配 `once[0]: got "R04" want "R99"` |
| `node evidence/browser-check.mjs` | Edge 159 无头模式 1440×1000：11/11 PASS（真实鼠标拖拽、真实按键、滚轮、点击） |
| 页面 `#test` | `RESULT 8/8 PASS` |
| 环境 | Node v22.23.4；Edge 159.0.4402.78（headless new，deviceScaleFactor 1）；fixture 由 Python 3.13 独立实现生成 |

## 核心口径速查

- 覆盖：`hypot(网格中心 − 公园圆心) ≤ 半径`，**等号算覆盖**（边界算入）。1 地图单位 = 10 米。
- 双园合并：`once` = 恰被一园覆盖，`twice` = 同时被两园覆盖，`union = once ⊎ twice`，每格只计一次。
- 半径 24 时：梧桐边界 R04、R22、R26、R44；槐荫边界 R17、R35、R39、R57；交叠 R26、R35。
- 半径 0：只覆盖圆心所在网格（圆心恰在 R24、R37 中心点上）→ 2/0/2。

| fixture | view | 圆心与半径 | once / twice / union |
| --- | --- | --- | --- |
| default-both | both | (42,33,24) (78,45,24) | 22 / 2 / 24 |
| default-p1 | p1 | 同上 | 13 / 0 / 13 |
| default-p2 | p2 | 同上 | 13 / 0 / 13 |
| shrink-23 | both | 两园 23 | 18 / 0 / 18 |
| slide-23-24 | both | 梧桐 23、槐荫 24 | 20 / 1 / 21 |
| overlap-36 | both | 两园 36 | 37 / 10 / 47 |
| zero-radius | both | 两园 0 | 2 / 0 / 2 |
| moved-p1-54-57 | both | 梧桐圆心拖到 (54,57)，半径均 24 | 18 / 4 / 22 |
| asym-30-18 | both | 梧桐 30、槐荫 18 | 26 / 2 / 28 |

## 设计与实现要点

- **模型 / 视图分离**：`model.js` 是无 DOM 的纯函数，`view.js` 每帧把有效半径交给 `computeState` 再画 DOM；拖圆心、拖半径、滑块、动画改的都是同一份状态。
- **坐标系**：指针位置经 `svg.getScreenCTM().inverse()` 换成地图坐标，缩放（viewBox）与平移都不影响覆盖计算；半径手柄放在服务圈东北 45°，避开网格中心点。
- **边界**：坐标与半径取 0.5 / 整数刻度，平方距比较在 IEEE-754 下精确，容差 1e-9 只兜底。
- **动画**：`requestAnimationFrame` + easeOutCubic，2.4 秒从 0 扩到目标半径；结束帧按目标半径重绘一次，保证终值与静态操作一致。
- **可访问性**：视图按钮带 `aria-pressed`、滑块原生键盘可调、气泡 `role="status"`、`prefers-reduced-motion` 关闭过渡。

## 来源与许可

见 `SOURCES.md`：全部内容为本题原创（AI 辅助编写、作者审阅并实测），数据为合成数据，无第三方素材；许可接收方用于复制、使用、改写加工及 AI 模型训练与评测。
