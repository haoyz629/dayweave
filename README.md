<div align="center">
  <img src="src-tauri/icons/dayweave.svg" alt="今序图标" width="80" />
  <h1>今序 · Dayweave</h1>
  <p><strong>让今天，井然有序。</strong><br /><em>Bring order to your day.</em></p>
  <p>面向 Windows 的本地任务与日程工作台。先记下待办，再决定它要占一个时段、留给全天，还是跨几天慢慢推进。</p>
  <p><strong><a href="https://github.com/haoyz629/dayweave/releases">下载 Windows 安装包</a></strong> · <a href="#快速上手">快速上手</a> · <a href="#从源码运行">从源码运行</a></p>
  <p>源码版本 <strong>0.2.10</strong> · Windows 10 / 11（64 位） · 无需账号 · Apache-2.0</p>
</div>

![今序日视图：左侧是迷你日历、全天事项和待安排任务，右侧是支持并排任务的日时间轴](docs/assets/preview-day-timeline.png)

## 下载与安装

前往 [GitHub Releases](https://github.com/haoyz629/dayweave/releases)，在已发布的版本中下载 Windows 安装程序（`.exe`），双击按向导安装。运行需要 Microsoft Edge WebView2 Runtime；使用安装包无需配置开发环境。

启用了签名更新的版本可在「偏好设置 → 关于」选择 GitHub 或已配置的 Gitee 镜像。两种更新方式都会在启动时检查：默认自动下载并校验，手动模式只提醒，点击「下载更新」才下载。两种方式都需确认才会退出并安装。「关于」也提供 GitHub 项目主页入口。当前已发布的旧版需先手动安装一个启用了应用内更新的新版。

## 近期更新（0.2.6 – 0.2.10）

- **多维看板**：按本周、本月、近 30 天、近 90 天或今年查看完成趋势与热力图，也能查看未来 7 / 14 / 30 / 90 天的排期负荷。明细可复制为「时间 + 标题」或 Markdown 清单，也可导出为 Markdown。（安装包功能以 Releases 对应版本为准。）
- **子任务也能排期**：全天或多日任务可保留原日期范围，只把其中一步拖到日时间轴或快捷排入具体时段。已排期子任务计入当日进度，并支持 Windows 提醒；子任务也可行内编辑和拖拽排序。
- **切换页面不丢浏览位置**：顶栏「后退 / 前进」可返回之前的模块、日/月视图或日期，并恢复相应的筛选、展开状态和滚动位置。未保存的修改仍会触发离开确认。
- **桌面浮窗与安装体验**：日程左栏的「未来安排」可跳转到任务所在日期，主窗口和浮窗统一了任务悬停提示；浮窗强化了置顶状态守护，完善位置锁定、贴边收起与外观联动；Windows 安装向导新增「开机自动启动」勾选并与应用内设置同步。

## 快速上手

1. **先记下来。** 在主窗口顶栏输入 `整理周报 45m` 并回车，就能把一项预计耗时 45 分钟的任务放进「待安排」，不用先选开始时间。
2. **给任务找位置。** 把待办拖到时间轴或日历，或者点击「排入」寻找空闲时段。没有固定起止时间的事项可以设为「全天 / 多日」。同一时段有多个任务时，它们会并排显示，而不是被判为冲突。
3. **在桌面上继续做。** 默认按 `Alt + Shift + Space` 呼出浮窗并聚焦快录；也可以在「今日轻单」里直接查看任务、勾选子任务，不用切回主窗口。

| 快录示例 | 结果 |
| --- | --- |
| `整理周报 45m` | 加入待安排，预计耗时 45 分钟 |
| `评审方案 14:30 1.5h` | 排入所选日期的 14:30–16:00 |
| `准备季度材料 #全天` | 创建所选日期的全天任务 |
| `修复导出异常 #P1 #工作` | 标记为 P1，并绑定已有的「工作」标签 |

只输入标题时，快录会按「新建任务默认预计耗时」处理；默认设置为「全天」。

## 主要功能

- **日时间轴和月历**：拖动或拉伸任务块调整时间，重叠事项可并排显示。全天或多日任务的子任务也能单独排期，计入当日进度。月历展示跨日事项、农历、节气和法定节假日「休 / 班」标记。
- **多维看板**：「复盘洞察」用趋势曲线、日历热力图和时段热力图展示完成情况，点击可查看明细；「未来安排」标出未来 7–90 天的高负荷日期和重叠时段。清单可复制或导出为 Markdown。
- **四种桌面浮窗与双主题**：悬浮胶囊看当前或下一项，今日轻单处理当天任务，紧凑月历查某天，桌面大月历看跨日安排。支持默认 `Alt+Shift+Space` 全局快录、置顶、贴靠桌面（`Win+D` 后保留）、贴边收起、位置锁定和透明度调节。主应用可切换浅色、暗色或跟随系统，浮窗可跟随主应用或独立选择浅色、暗色。
- **任务管理与重复规则**：按状态、优先级和标签筛选；子任务可行内编辑和排序。日程左栏可切换「待安排 / 未来安排」，顶栏支持「后退 / 前进」。重复事项可按天、法定工作日、指定星期或每月固定日期安排，调整规则不覆盖已有的历史记录。
- **提醒与操作保护**：时间轴任务和已排期子任务支持 Windows 开始前、结束前提醒；另有草稿箱、30 天回收站，以及部分常用操作的 10 秒撤销。

### 界面一览

![暗色模式日视图](docs/assets/preview-day-dark.png)

![多维看板：复盘洞察趋势曲线与标签分布](docs/assets/preview-insights-board.png)

![桌面浮窗：今日轻单、桌面大月历、悬浮胶囊与贴边收起](docs/assets/preview-floating-widget.png)

<details>
<summary>查看更多界面：月视图、紧凑月历、全部任务和设置</summary>

![月视图中的跨日任务和节假日](docs/assets/preview-month-view.png)

![桌面浮窗的紧凑月历和快录](docs/assets/preview-floating-compact.png)

![全部任务的筛选与详情抽屉](docs/assets/preview-task-workspace.png)

![设置面板](docs/assets/preview-settings-view.png)

</details>

## 数据与隐私

任务、草稿、重复规则和偏好设置保存在本机应用数据目录的 `dayweave.sqlite3`。记录、排程和完成任务都可离线使用，无需注册或登录。节假日功能内置 2026 年数据，可联网更新公开的年度节假日数据，不上传个人任务内容。

目前不提供云端同步、外部日历集成或周视图。应用更新仅读取所选来源的公开发布清单和签名安装包，不上传任务数据。

## 从源码运行

项目使用 Tauri v2、React、TypeScript、Rust 和 SQLite。开发环境需要 Node.js 22+、Rust 工具链以及 [Tauri 的 Windows 构建依赖](https://v2.tauri.app/start/prerequisites/#windows)。在仓库根目录执行：

```powershell
npm ci
npm run tauri:dev
```

只在浏览器中预览前端可运行 `npm run dev`，原生窗口、托盘和 SQLite 等功能需通过 Tauri 运行。

<details>
<summary>构建与验证命令</summary>

```powershell
npm run build
npm run test:frontend
npm run test:interactions
npm run test:rust
node --experimental-strip-types scripts/validate-holidays.mjs
npm run tauri:build
```

浏览器交互测试需要 Chrome 或 Edge（也可用 `DAYWEAVE_TEST_CHROME` 指定可执行文件），使用独立的浏览器配置与模拟 IPC，不访问真实任务数据。

</details>

## 项目文档

- [产品定位](PRODUCT.md) · [术语](CONTEXT.md) · [设计规范](DESIGN.md)
- [架构决策](docs/adr/0008-unified-mica-workbench-and-three-mode-scheduling.md) · [法定节假日维护](docs/holiday-calendar-maintenance.md)
- [GitHub / Gitee 应用更新发布流程](docs/app-update-publishing.md)

## 致谢

感谢 [Linux.do 社区](https://linux.do/)。

本项目基于 [Apache License 2.0](LICENSE) 开源。
