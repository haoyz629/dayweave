---
name: Dayweave Three-Theme Craft System (Skylight Refined · Coral · Terrazzo)
description: 面向 Windows 与 macOS 的三主题 × 浅暗双模式桌面排程与番茄专注工作台
themes:
  skylight: Skylight 天光云母（默认）— 清透天蓝云母与定制 OKLCH 宝石蓝，暗色为纯净 6 级中性灰阶
  coral: Coral 温润棉纸 — 暖灰毛毡桌面、左向受光棉纸白卡、柔和圆角凸版触感与暖珊瑚信号
  terrazzo: Terrazzo 建筑暖纸 — 建筑暖白纸面、0px 纯直角 2px 深墨框、无模糊硬偏移与砖红信号
typography:
  sans: '"Inter", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif'
  mono: '"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace'
  base-size: 13px
  base-line-height: 1.45
layout:
  window-default: '1280x800'
  window-min: '960x640'
  titlebar-height: 48px
  icon-rail-width: 56px
  workbench-left-width: 318px
  inspector-drawer-width: 360px
  drafts-drawer-width: 336px
motion:
  ease: 'cubic-bezier(0.22, 1, 0.36, 1)'
  fast: 140ms
  medium: 180ms
---

# Design System: 今序 · Dayweave（三主题 × 浅暗双模式工作台）

> 主应用、独立番茄专注窗与桌面悬浮面板共享同一套 OKLCH 语义令牌体系（[tokens.css](src/styles/tokens.css)）：
> - **界面主题（`ui.theme_style` → `html[data-style]`）**：支持 **Skylight 天光云母（`skylight`，默认优化版）**、**Coral 温润棉纸（`coral`）**、**Terrazzo 建筑暖纸（`terrazzo`）** 三套独立主题，在设置页「外观与显示」切换并跨三窗实时同步。
> - **明暗模式（`ui.theme_mode` → `html[data-theme]`）**：每套主题均完整支持**跟随系统 / 浅色 / 暗色**；桌面浮窗与独立番茄窗支持独立明暗覆盖（默认跟随主应用），并始终同步主应用的界面主题风格。

## 三套界面主题规范

### 1. Skylight 天光云母（`skylight`，默认优化版）
- **浅色**：定制 OKLCH 清透天蓝云母底壳（`oklch(96.4% 0.009 248)` + 左上角柔和天蓝微光）、纯白内容板（`oklch(99.6% 0.003 248)`）、深靛墨字（`oklch(20% 0.024 254)`）与精调宝石蓝主强调（`oklch(52% 0.168 258)`），圆角 `6 / 8 / 12 / 14px`。
- **暗色**：纯净 6 级中性灰阶（`oklch(13.5% → 25% 0.004 250)`，无左上角渐变），高对比宝石蓝按钮与清晰细线抬升。
- **番茄主按钮**：浅/暗模式下均忠实跟随阶段色（专注朱红 / 短休松绿 / 长休宝石蓝），保证高对比文字可读性。

### 2. Coral 温润棉纸（`coral`）
- **浅色**：暖灰毛毡桌面（`oklch(95.2% 0.008 62)`）承接左向受光棉纸白卡（`oklch(98.8% 0.005 78)`），深炭棕主按钮（`oklch(22% 0.011 40)`）配柔和凸版投影，分段控件采用浅凹槽（`--w-seg-track-shadow`），暖珊瑚红（`oklch(54% 0.165 29)`）专用于当前时刻线、激活态与专注进度。
- **暗色**：温润深炭棕灰阶（`oklch(14.5% → 25% 0.009 48)`）配象牙骨白主按钮与提亮暖珊瑚信号（`oklch(69% 0.140 30)`）。

### 3. Terrazzo 建筑暖纸（`terrazzo`）
- **浅色**：暖米白建筑纸面（`oklch(96% 0.009 82)`）、纯白规格板（`oklch(99.5% 0.003 82)`）、`0px` 纯直角几何、2px 深墨框线（`oklch(16% 0.006 60)`）与无模糊硬偏移投影（`6px 6px 0`），单一砖红（`oklch(49% 0.155 36)`）作为唯一信号色。
- **暗色**：暖黑曜石基底（`oklch(14% → 24% 0.006 60)`）配骨白框线与提亮砖红信号（`oklch(68% 0.135 38)`），无模糊投影。

---

## 番茄专注时钟与桌面悬浮面板

1. **独立番茄专注窗（`PomodoroWindowApp` / `src/styles/pomodoro-window.css`）**
   - **完整保留边缘吸附与交互**：左右屏幕边缘自动吸附、贴边平齐直边圆角（`data-edge="left"|"right"`）、贴边收起为 `112×60px` 停靠签（悬停展开、沿边拖动、向内拖动取消吸附）、`keepDockedVisible` 固定展开、迷你胶囊 8 方向自由拖拽缩放与双击重置、按需展开的 60fps 游标调时标尺。
   - **视觉与动效升级**：边缘进度轨与游标填充改用 GPU `transform: scaleY / scaleX` 缩放；标题栏细线分区、大号等宽读数（`54px`）、胶囊/方块自适应轮次点；三主题与浅/暗双模式跨窗口即时联动，修复暗色主按钮被覆写回普通蓝色的失配。
2. **桌面悬浮面板与内嵌番茄（`FloatingApp` / `FloatingPomodoro` / `src/styles/floating.css`）**
   - 移除硬编码蓝灰锁定，悬浮面板底板（`--fl-surface-tint`）、胶囊、日程行、月历与内嵌番茄全面继承 `html[data-style]` 与 `html[data-theme]`，支持三主题与浅/暗模式无缝同步。

---

## 6 套 OKLCH 矿物日程块与无障碍底线

- 全部标签色与事件块（`.ev-blue / .ev-indigo / .ev-emerald / .ev-amber / .ev-rose / .ev-slate`）均在 OKLCH 空间针对浅/暗双模式独立标定，满足 WCAG AA `>= 4.5:1` 正文对比度。
- 所有交互元素具备零延迟 `:focus-visible` 焦点环；进度条与标尺优先使用 GPU `transform` 避免布局抖动；系统启用 `prefers-reduced-motion: reduce` 时动画自动收敛至 `0.01ms`。
- 坚持状态文字化、危险操作确认保护、10 秒撤销条与 SQLite 事务真实持久化。

---

## Brand & Logo Assets

- 正式名称「今序 · Dayweave」，双语标语 *Bring order to your day.* / 让今天，井然有序。
- 主图标源文件为 `src-tauri/icons/dayweave.svg`，托盘与通知图标使用 `src-tauri/icons/tray.svg`，三主题统一使用主图标资源。

## 双平台窗口验收

- Windows 保留自绘窗口按钮和 WebView2 焦点行为。Mac 使用原生红黄绿按钮，标题栏预留左侧空间，保证后退、前进和快录不遮挡系统控件。菜单 `⌘,` 打开偏好设置时沿用未保存编辑保护。
- 控件使用系统对应的快捷键标记。Mac 区分 Command（⌘）、Control（⌃）、Option（⌥）与 Shift（⇧）。键盘导航显示焦点环，鼠标打开确认框时不额外突出默认焦点。
- 同时检查浅色和暗色，在最小窗口及默认窗口检查裁切。浮窗、番茄窗在混合缩放双屏上双向拖动，检查指针相对位置、贴边收起、悬停展开和重启后位置。
