---
name: Dayweave Win11 Fluent Light Craft (Luminous Cool-Skylight Mica)
description: 面向 Windows 的浅色云母工作台：柔和天蓝云母底壳、雕塑感白卡与利落宝石蓝强调色
colors:
  bg-base: '#eef3f9'
  window-mica-base: '#f3f6fb'
  panel: 'rgba(255, 255, 255, 0.62)'
  surface: '#ffffff'
  surface-float: 'rgba(255, 255, 255, 0.94)'
  card: '#ffffff'
  subtle: '#f1f5f9'
  text: '#0f172a'
  text-2: '#475569'
  text-3: '#5b6b82'
  border: 'rgba(148, 163, 184, 0.24)'
  border-strong: 'rgba(148, 163, 184, 0.40)'
  grid-line: 'rgba(226, 232, 240, 0.85)'
  grid-half: 'rgba(241, 245, 249, 0.90)'
  accent: '#2563eb'
  accent-hover: '#1d4ed8'
  accent-ink: '#1d4ed8'
  accent-soft: 'rgba(37, 99, 235, 0.10)'
  accent-border: 'rgba(37, 99, 235, 0.24)'
  now-line: '#2563eb'
  success: '#10b981'
  success-text: '#0f7652'
  amber: '#d97706'
  amber-text: '#b45309'
  rose: '#f43f5e'
  rose-text: '#e11d48'
  emerald: '#10b981'
  emerald-text: '#047857'
  indigo: '#6366f1'
  slate: '#64748b'
typography:
  sans: '"Inter", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif'
  mono: '"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace'
  base-size: 13px
  base-line-height: 1.45
  module-title: 18px
  brand-title: 14px
  caption: 12px
  badge: 11.5px
rounded:
  sm: 6px
  md: 8px
  lg: 12px
  card: 14px
  pill: 999px
layout:
  window-default: '1280x800'
  window-min: '960x640'
  titlebar-height: 48px
  icon-rail-width: 56px
  workbench-left-width: 318px
  inspector-drawer-width: 360px
  drafts-drawer-width: 336px
  module-reading-ceiling: 1000px
motion:
  ease: 'cubic-bezier(0.22, 1, 0.36, 1)'
  fast: 140ms
  medium: 180ms
---

# Design System: 今序 · Dayweave（Win11 Fluent 浅 / 暗双模式云母工作台）

> 主应用支持**浅色模式**（Luminous Cool-Skylight Mica）、**暗色模式**（Gray-on-Gray 灰阶分层 + 与浅色一致的 Sapphire 蓝色按钮）及**跟随系统**（`ui.theme_mode`，挂载于 `html[data-theme]` 覆盖全部页面与 Portal 浮层）；桌面浮窗默认「跟随主应用」，并支持独立切换浅色/暗色。全部设计令牌以 `src/styles/tokens.css` 及同目录分层样式为准。

## Brand & Style

今序采用 **Refined Win11 Fluent Craft（浅色清透天蓝云母 / 暗色纯净中性灰阶 + 蓝底白字强调色）** 双主题视觉语言：
- 浅色模式底层铺设柔和天蓝云母渐变（渐隐至 `#F3F6FB`），以低不透明度磨砂壳层承接雕塑感纯白内容卡片；暗色模式采用纯净 6 级中性灰阶实色分层（`#111113` 导航轨 → `#161618` 主画布 → `#1C1C1E` 顶栏/侧栏 → `#242426` 卡片 → `#2C2C2E` 次级控件 → `#3A3A3C` 分段滑块，卡片内输入框凹陷为 `#18181A`，不叠加左上角渐变），并以蓝底白字 `#286DF2`（文字高亮 `#64B5FF`）突出唯一重点，兼顾夜间护眼与瞬时视觉定位。
- 强调克制、确定性与现代 Windows 11 原生桌面质感：所有状态均配明确文字与图标，不单靠色彩传递信息；所有破坏性操作经确认弹窗保护；高频调度变更提供 10 秒磨砂撤销条（`Ctrl+Z`）。

---

## Colors

全部基础与辅助文字色均满足 WCAG AA `>= 4.5:1` 对比度要求。

### 基底与容器层（Surface Ramp）

- `--w-bg-base` (`#EEF3F9`) / 窗口底色 (`#F3F6FB` + 天蓝径向云母渐变)：应用整体画布。
- `--w-panel` (`rgba(255, 255, 255, 0.62)`)：次级工具条、抽屉底栏等半透明浅层。
- `--w-surface` / `--w-card` (`#FFFFFF`)：主时间轴画布、迷你日历卡片、任务行与设置卡片。
- `--w-surface-float` (`rgba(255, 255, 255, 0.94)` + `backdrop-filter: blur(14px)`)：右滑详情抽屉、左滑草稿箱抽屉、快录语法浮层与 Tooltip。
- `--w-subtle` (`#F1F5F9`) 与 `--w-hover` (`rgba(148, 163, 184, 0.13)`)：静默胶囊底色与轻微悬停态。
- `--w-border` (`rgba(148, 163, 184, 0.24)`) / `--w-border-strong` (`rgba(148, 163, 184, 0.40)`)：细边框与输入控件轮廓。

### 墨色层次（Typography Ink）

- `--w-text` (`#0F172A`，对比度 `17.4:1`)：主标题、任务标题、活动控件文字。
- `--w-text-2` (`#475569`，对比度 `7.6:1`)：次级操作按钮、图标导航、备注与副信息。
- `--w-text-3` (`#5B6B82`，对比度 `5.3:1`)：占位符、辅助说明、计数与时间戳。

### 强调色与语义状态

- **主强调蓝（Sapphire）**：`--w-accent: #2563EB`（悬停 `#1D4ED8`、浅底 `rgba(37, 99, 235, 0.10)`、焦点环 `rgba(37, 99, 235, 0.20)`），同时作为 24 小时时间轴的当前时间线 `--w-now`。
- **成功 / 翠绿**：`#10B981` / 文字 `#0F7652`（或 `#047857`）。
- **警示 / 琥珀**：`#D97706` / 文字 `#B45309`（草稿箱激活竖条与角标、多日徽标、倒计时警告）。
- **危险 / 紧急 / 玫红**：`#F43F5E` / 文字 `#E11D48`（P1 紧急徽标、逾期标记、删除操作、错误提示）。

### 标签与日程块陶瓷浅色盘（6 套事件块语义样式）

每个任务可绑定 1 个 5 色标签（无标签时使用中性灰 `.ev-slate`（`--w-slate: #64748B`）），日时间轴卡片与月历任务条自动同步对应色板（底色 + 1px 细边框 + 左侧语义色条）：

| 类名 | 对应标签色 | 底色 `--ev-bg` | 边框 `--ev-bd` | 左侧色条 `--ev-bar` | 强调字色 `--ev-ink` |
| --- | --- | --- | --- | --- | --- |
| `.ev-blue` | 蓝色（`blue`） | `#F0F6FF` | `#C8DDFD` | `#2563EB` | `#1D4ED8` |
| `.ev-indigo` | 靛紫色（`indigo`） | `#F4F3FF` | `#D8D5FE` | `#6366F1` | `#4338CA` |
| `.ev-emerald` | 翠绿色（`emerald`） | `#EFFAF5` | `#C2EBD9` | `#10B981` | `#047857` |
| `.ev-amber` | 琥珀黄（`amber`） | `#FEF9EC` | `#F6DDA8` | `#D97706` | `#B45309` |
| `.ev-rose` | 玫红色（`rose`） | `#FFF3F5` | `#F9CBD4` | `#E11D48` | `#BE123C` |
| `.ev-slate` | 中性灰（无标签默认 / 辅助态） | `#F4F6F9` | `#D5DCE6` | `#64748B` | `#334155` |

### 暗色模式核心令牌（`:root[data-theme="dark"]`）

- **纯净 6 级中性暗色灰阶（无渐变背景）**：基底与左导航轨 `#111113` → 时间轴主画布 `#161618` → 顶栏与侧栏 `#1C1C1E` → 迷你日历与卡片 `#242426`（卡片内输入框凹陷为 `#18181A`）→ 次级控件 `#2C2C2E` → 选中分段滑块 `#3A3A3C` → 磨砂浮层 `rgba(36, 36, 38, 0.97)`。
- **墨色与强调色（均满足 WCAG AA `>= 4.5:1`）**：主正文 `#F5F5F7`（`10.4–17.3:1`）、次级 `#AEAEB2`（`5.1–8.5:1`）、弱提示与时间刻度 `#8E8E93`（画布/卡片 `4.75–5.78:1`）；蓝底白字主按钮 `#286DF2`（悬停 `#3478FA`，渐变 `#3A82FF → #266CEF`，白字对比度 `4.61:1`）、文字高亮与当前时间线 `#64B5FF`（卡片 `7.08:1`）、辅助强调 `#5E5CE6`（重复徽标文字 `#9E9CFF`）、成功 `#30D158`、警示/错误/P1 `#FF453A`（文字 `#FF8A80` + 细轮廓，与玫红标签 `#FF375F` 分离）、琥珀/P2 `#FF9F0A`（文字 `#FFB84D` + 细轮廓）。
- **6 套深色日程块色盘（实色底搭配同色柔和半透明微边框，浮窗透明卡片采用 `0.16–0.18` 语义底色）**：
  - `.ev-blue`（蓝色）：`#152538` / `rgba(10, 132, 255, 0.34)` / `#0A84FF` / `#64B5FF`
  - `.ev-indigo`（靛紫）：`#291A33` / `rgba(191, 90, 242, 0.34)` / `#BF5AF2` / `#DA8FFF`
  - `.ev-emerald`（翠绿）：`#152B1D` / `rgba(48, 209, 88, 0.32)` / `#30D158` / `#6CE58C`
  - `.ev-amber`（琥珀）：`#2E2212` / `rgba(255, 159, 10, 0.34)` / `#FF9F0A` / `#FFB84D`
  - `.ev-rose`（玫红）：`#30171E` / `rgba(255, 55, 95, 0.34)` / `#FF375F` / `#FF6B8A`
  - `.ev-slate`（中性灰，无标签默认 / 辅助态）：`#242426` / `rgba(255, 255, 255, 0.12)` / `#8E8E93` / `#AEAEB2`

---

## Typography

采用现代无衬线 + 等宽数字双栈（字体文件离线打包于 `src/assets/fonts/`）：

- **无衬线主栈（`--w-font-sans`）**：`"Inter", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif`
  - 正文基准：`13px` / 行高 `1.45`
  - 模块主标题：`18px`（`600` 字重）；顶栏品牌名与抽屉标题：`14px`（`600` 字重）
  - 辅助文案与按钮：`12px`；紧凑徽标（P1/P2/多日/形态）：`11.5px`
- **等宽数字栈（`--w-font-mono`）**：`"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace`
  - 用于 24 小时时间刻度、起止时段、时长、日期数字、计数角标与快捷键键帽（`.dw-kbd`），配合 `.tabular-nums` 防止跳动。

---

## Application Shell & Layout Architecture

默认窗口尺寸 `1280×800`，最小尺寸 `960×640`，无边框自定义窗口（`decorations: false`）：

1. **顶部集成标题栏（`48px`，`.dw-titlebar`）**
   - 左侧：`26px` 应用图标 +「今序 · Dayweave」品牌名（支持空白区域拖动窗口与双击最大化/还原），品牌名旁为浏览历史「后退 / 前进」按钮组（`.dw-history-nav`）。
   - 中部：最大 `560px` 居中智能快录栏（`34px` 高圆角白底输入），右侧内置 `?` 快捷语法提示按钮与「详细 (`Ctrl+N`)」按钮；输入 `#` 或 `/` 自动展开语法浮层。
   - 右侧：在日程工作台模块展示 `[日 | 月]` 滑动分段切换器；最右侧为自定义最小化 / 最大化 / 关闭按钮（关闭按钮悬停 `#E81123`）。
2. **左侧图标导航栏（`56px`，`.dw-rail`）**
   - 顶部主组：`40×40px` 图标按钮依次为「日程（日 / 月）」、「全部任务」、「多维看板（`insights`）」、「草稿箱（带琥珀计数角标）」，分隔线后为「重复规则」、「回收站（带灰蓝计数角标）」。
   - 底部组：「外观模式三态快捷循环（对比圆 ◐ 跟随系统 → 太阳 浅色 → 月亮 暗色）」与「设置」。
   - 激活项呈现纯白微边框底块与左侧 `3px` 蓝色（草稿箱为琥珀色）胶囊指示条，悬停弹出统一白卡 Tooltip。
3. **主工作区**
   - **日程工作台（`workbench`）**：左侧 `318px` 自适应云母面板（`.dw-left-panel`）+ 右侧弹性主画布（`.dw-canvas`，承接 `DayTimeline` 或 `MonthView`）。
     - 日视图左栏：顶部为迷你日历（单周条可展开为 6×7 月历，带任务圆点与「今」按钮），中部为可折叠的「全天 / 多日」区。卡片内可展开子任务，将子任务拖拽或快捷排入日时间轴，也可定位已有排期。
     - 月视图左栏：顶部展示所选日期的「当日安排」预览（含「进日视图 →」入口），支持将待安排任务直接拖拽到月历日期格。
     - 日/月视图左栏底部均可切换「待安排 / 未来安排」。待安排池支持 `全部 / P1 / 短时` 与标签筛选、行内调整预计耗时、点击「排入」和拖拽；未来安排支持点击定位任务。
   - **二级功能模块（`tasks` / `insights` / `recurring` / `trash` / `settings`）**：共用模块头、工具栏与居中滚动正文区（`src/styles/modules.css`）；看板的图表、指标和明细使用 `src/styles/insights.css`。
4. **滑出抽屉与模态层（`src/styles/overlays.css`）**
   - **右侧任务详情抽屉（`360px`，`.dw-drawer-right`）**：实时预览、子任务清单、三态排程与日期时间控件、`Ctrl+S` 保存、未保存离开确认弹窗与软删除确认弹窗。
   - **左侧草稿箱抽屉（`336px`，`.dw-drawer-left`，紧贴 `56px` 图标栏右侧）**：展示未提交草稿卡片、相对时间、「继续编辑」与带确认的删除操作。
   - **居中模态框（`.dw-modal`）**：用于详细新建弹窗（`CreateModal`）、重复规则编辑、重复调时作用域确认（`仅调整本次` / `调整本次及未来安排`）以及删除/清空/恢复确认（原生 `<dialog>`）。
5. **独立桌面浮窗（`FloatingApp`，`src/styles/floating.css`）**
   - 支持悬浮胶囊、今日轻单、紧凑月历与桌面大月历四种形态。半透明玻璃底板支持透明度调节与悬停增强清晰度，可置顶或贴靠桌面、在左/右/顶部吸附并自动收起，也可锁定位置。
   - 外观支持 `follow_main`（跟随主应用）、`light`、`dark`，与主应用的浅暗主题共用语义变量。

---

## Elevation, Shapes & Z-Index Ladder

- **圆角尺度**：`sm: 6px`（小按钮/微标签）、`md: 8px`（常规按钮/输入框/Tooltip）、`lg: 12px`（浮层/弹窗/大容器）、`card: 14px`（迷你日历等主白卡）、`pill: 999px`（开关/计数角标）。
- **多层柔和阴影**：从 `--w-shadow-xs`（输入框）→ `--w-shadow-card`（白卡）→ `--w-shadow-float`（浮层/Tooltip）→ `--w-shadow-lg`（模态框）及抽屉侧向投影（`--w-shadow-drawer` / `--w-shadow-drawer-right`）。
- **Z-Index 阶梯（`tokens.css`）**：
  - `--z-span: 8`（月历跨日条）
  - `--z-event: 10` → `--z-event-active: 20` → `--z-resize: 22`（时间轴事件块与拉伸柄）
  - `--z-now: 30`（蓝色当前时间线）
  - `--z-rail: 35`（左侧图标导航栏）
  - `--z-titlebar: 40`（顶栏）
  - `--z-inline: 44`（时间轴就地新建浮层）
  - `--z-quick-hints: 48`（顶栏快录提示浮层）
  - `--z-drawer: 52`（左右滑出抽屉）
  - `--z-modal: 60`（居中弹窗）
  - `--z-popover: 80`（日期/时间滚轮/自定义下拉浮层）
  - `--z-toast: 90`（底部白卡通知与撤销条）
  - `--z-tooltip: 100`（统一白卡 Portal Tooltip）
- **统一动效**：曲线 `cubic-bezier(0.22, 1, 0.36, 1)`，时长 `140ms`（快）/ `180ms`（中）；当系统启用 `prefers-reduced-motion: reduce` 时，所有动画与过渡自动收敛至 `0.01ms`。

---

## Core Components & Interactions

- **按钮族**：`.dw-btn-primary`（`32px` 高，`#2563EB` 宝石蓝实心底）、`.dw-btn-ghost`（白底细描边次按钮）、`.dw-btn-danger-outline` / `.dw-btn-danger-soft` / `.dw-btn-text-danger`（玫红危险语义按钮）。
- **勾选框与开关**：定制 `16×16px` 圆角勾选框（`.dw-checkbox`，选中为宝石蓝底白勾）与 `38×20px` 胶囊拨动开关（`.sw-track`）。
- **表单与时间选择控件**：`FluentSelect`（支持色点与紧凑态）、`FluentDatePicker`（自定义月历浮层）、`FluentTimeField` + `TimeWheelPicker`（滚轮式起止时刻选择，保持至少 15 分钟间距并支持 `24:00` 结束边界）。
- **24 小时时间轴（`DayTimeline`）**：
  - `1px = 1 分钟`（总高 `1440px`），重叠任务与定时重复事项通过 `layoutOverlappingItems` 连通分量等宽分列；
  - 实时蓝色时间线（`--w-now: #2563EB`）与左侧时间胶囊；
  - 块内按高度自适应展示标题、P1/P2 徽标、起止时间与时长、标签色点、备注摘要、子任务进度（`已完成/总数`）与「下一步」首条未完成子任务；
  - 拖拽移动与上下边缘拉伸吸附 `15 / 30` 分钟（按住 `Alt` 5 分钟微调）；开启空白处拖动新建后可直接拖出时间区间，关闭后仍可双击空白处就地新建。
  - 已排期的全天 / 多日子任务使用 `ScheduledSubtaskBlock`，可勾选完成；未完成时可拖动、拉伸或取消排期。已排期子任务计入当日进度。
- **月视图（`MonthView`）**：
  - `6×7` 等宽网格，每周上方最多渲染 2 条多日弹性任务跨日条（`layoutWeekMultiDayBars`），按列精确预留垂直空间，超出条目汇总为溢出计数提示；
  - 单元格顶部展示公历数字（今日蓝色高亮圆标）、国务院法定节假日「休 / 班」角标与农历/节气文字（可在设置中关闭农历与节气显示）；
  - 单击选中同步左栏，双击直接进入该日时间轴，支持从左栏待安排池直接拖放任务到任意日期格。
- **统一白卡反馈**：
  - `TooltipHost`：全局 Portal 浮层提示，可展示主文案、次级计数与快捷键键帽（`.dw-kbd`）；主窗口与浮窗共用结构化 `taskTip`，按需展示「所属 / 安排 / 周期 / 优先 / 标签 / 进度 / 备注 / 完成」。
  - 底部白卡 Toast（`.dw-toast`）：常规提示 3 秒自动关闭，带撤销回调时保留 10 秒并展示「撤销 `Ctrl+Z`」按钮，错误态切为玫红提示点。

---

## Brand & Logo Assets

- **品牌规范**：正式名称「今序 · Dayweave」，中文提示可简称「今序」；双语标语 *Bring order to your day.* / 让今天，井然有序。
- **主图标**：源文件为 `src-tauri/icons/dayweave.svg`（与 `design-references/dayweave-logo/source-logo.svg` 保持逐字节一致，保留原始路径、海军蓝 D、象牙白连续折带 W 及 `viewBox="-44 10 1024 1024"`）；由 `tools/generate-dayweave-logo.mjs` 等比例导出 Windows PNG / ICO / RGBA，应用内、favicon、窗口、任务栏与安装包统一使用浅色主图标。
- **托盘与通知图标**：Windows 通知区域托盘与 WinRT 通知身份图标使用 `src-tauri/icons/tray.svg`（`16×16` 源视口，生成 `32×32` `tray.rgba` 与 `tray.png`，实心 D / 负形 W、`#E8EAED` 浅灰底与细圆角框）。

---

## Do's and Don'ts

- **Do** 保持浅色与暗色双模式云母底壳与内容卡片的清晰层级，所有新增/修改样式通过 `tokens.css` 语义变量适配双主题并维持 WCAG AA 对比度。
- **Do** 坚持状态文字化：优先级（`P1`/`P2`）、排程形态（`待安排`/`全天 / 多日`/`已安排`）、逾期与回收站倒计时均附明确中文文字。
- **Do** 对不可逆删除、清空回收站、删除标签、删除草稿、归档/恢复规则及离开未保存详情提供清晰确认保护。
- **Don't** 在未提交 SQLite 事务成功前伪造持久化状态或静默吞掉失败错误。
- **Don't** 在模块 CSS 中硬编码未语义化的浅色/暗色字面量导致单侧主题失配或透字。
- **Don't** 将时间轴上的重叠事项当作冲突报错或禁止摆放。
