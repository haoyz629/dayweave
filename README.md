<div align="center">
  <img src="src-tauri/icons/dayweave.svg" width="72" height="72" alt="今序图标" />
  <h1>今序 · Dayweave</h1>
  <p><strong>把待办放进真实的一天。</strong></p>
  <p>Windows &amp; macOS 本地任务排程与番茄计时工具。不用注册账号，数据存在本机 SQLite 里，断网也能正常用。</p>
  <p>
    <strong><a href="https://github.com/haoyz629/dayweave/releases/latest">下载安装包（Windows / macOS）</a></strong>
    · <a href="#从待办到时间轴">功能演示</a>
    · <a href="#本地-mcp">本地 MCP</a>
    · <a href="#本地开发">本地开发</a>
    · <a href="LICENSE">MIT License</a>
  </p>
  <p>
    <sub>Windows &amp; macOS · 本地 SQLite · 三套主题 · 独立番茄窗 · 桌面浮窗 · 可选本地 MCP</sub>
  </p>
</div>

<img src="docs/assets/readme-hero-split.png" alt="今序日视图：浅色与暗色分屏，左侧是待安排和跨日任务，右侧时间轴可以并排查看重叠日程" />

---

## 从待办到时间轴

- **直接输入排期**：在顶部输入 `今天 评审发布清单 15:30 1h #工作 #P1`，会自动识别日期、时间、时长、标签和优先级，回车就能排到时间轴上，重叠日程自动并排呈现。

![今序快捷排期演示：自然语言自动识别时间标签与优先级，回车直排时间轴并排呈现重叠日程](docs/assets/demo-quick-capture.gif)

- **拖拽安排与子任务**：还没定时间的事先放「待安排」，想做时直接拖进时间轴；跨日的大任务可以只把下一步子任务排进今天，勾掉后会计入当天进度。
- **昨天没做完的直接接上**：逾期任务会汇总在顶部「逾期」里，点一下就能避开今天已有安排、填进最近的空档，排错了也能撤回。

![今序待安排与逾期接续演示：待安排任务拖入时间轴、逾期任务一键避开冲突排入今日空档并支持撤销](docs/assets/demo-pool-overdue.gif)

---

## 三套主题与四形态桌面浮窗

主窗口、番茄计时窗和桌面浮窗会同步切换外观，三套风格都支持跟随系统、浅色和暗色；桌面浮窗支持在悬浮胶囊、今日轻单（可展开子任务与待安排并随手快录）、紧凑月历和桌面大月历之间随时切换：

| 主题 | 风格说明 |
| :--- | :--- |
| **Skylight 天光云母**（默认） | 浅蓝云母底色配蓝色强调，暗色为纯中性灰阶 |
| **Coral 温润棉纸** | 暖灰底色配白卡，当前时刻与重点用暖珊瑚红标出 |
| **Terrazzo 建筑暖纸** | 暖米白纸面、直角深色边框与砖红强调 |

![今序三套主题与桌面浮窗演示：Skylight 天光云母、Coral 温润棉纸、Terrazzo 建筑暖纸浅暗切换及四形态桌面浮窗](docs/assets/demo-themes.gif)

---

## 番茄计时与专注记录

- **独立番茄窗**：可以绑定具体任务或子任务开始倒计时。窗口支持吸附在屏幕左右边缘，贴边收成窄条、悬停展开；到点时如果还在状态，也可以顺着继续记心流时间。
- **专注复盘**：完成的番茄会自动记录下来。在多维看板里可以看到每天专注了多久、哪些时段最常专注，以及花在每个任务和标签上的时间。

![今序番茄计时与专注复盘演示：独立番茄窗贴边窄条悬停展开、心流顺延计时与多维看板趋势及热力图](docs/assets/demo-pomodoro-focus.gif)

---

## 其他常用功能

- **月历与节假日**：查看跨日任务、农历、节气和休/班标记，也可以把待安排任务直接拖到具体日期上。
- **重复事项与提醒**：支持每天、法定工作日、每周、每月以及自定义间隔，重复任务也能带子任务；改规则不影响历史完成记录，定时任务可以开系统桌面提醒。
- **桌面浮窗**：可以在悬浮胶囊、今日轻单、紧凑月历和桌面大月历之间切换，按全局快捷键随时记一条，不用切回主窗口。
- **离线备份与恢复**：在「偏好设置 → 数据管理」导出 `.dayweave-backup` 文件就能跨设备迁移（支持 Windows 与 macOS 互通）。恢复前会先把原数据存到本机备份目录（Windows 为 `%APPDATA%\com.dayweave.desktop\backups`，macOS 为 `~/Library/Application Support/com.dayweave.desktop/backups`），再替换任务、标签、草稿、重复历史和回收站，不动设备设置（备份文件未加密，请自行保管）。

> 任务、排期、番茄和完成记录都存在本机 SQLite 里，日常使用不依赖联网；只有检查应用更新、更新年度节假日数据时才会访问网络。

<details>
<summary>查看更多界面截图（月历 · 桌面浮窗 · 多维看板）</summary>

**月历视图**

![今序月历：跨日任务条、农历节气与休班标记](docs/assets/readme-month-view.png)

**桌面浮窗（今日轻单 · 桌面月历 · 悬浮胶囊）**

![今序桌面浮窗的任务清单、月历与悬浮胶囊](docs/assets/readme-floating-widget.png)

**多维看板（任务复盘）**

![今序多维看板：周期完成率、趋势曲线与标签分布](docs/assets/readme-insights-board.png)

</details>

---

## 本地 MCP

今序内置了可选的本地 MCP 服务，默认关闭。如果你想让支持 MCP 的 AI 客户端查询或修改任务：

- 在「偏好设置 → 本地 MCP」里打开服务，复制接入配置即可；
- 默认地址是 `http://127.0.0.1:38471/mcp`，只监听本机，访问需要 Bearer Token；
- 日常使用今序不需要开启。

![今序离线备份与本地 MCP 演示：导出备份、恢复前自动备份确认及本地 MCP 开启与配置复制](docs/assets/demo-backup-mcp.gif)

## 下载与安装

到 [GitHub Releases](https://github.com/haoyz629/dayweave/releases/latest) 下载最新安装包：

- **Windows 10 / 11（64 位）**：下载 `dayweave_<版本>_x64-setup.exe` 安装运行。
- **macOS 13.3+（Apple Silicon & Intel）**：根据芯片架构下载 `Dayweave_<版本>_aarch64.dmg`（Apple Silicon）或 `Dayweave_<版本>_x64.dmg`（Intel），打开后将 `Dayweave.app` 拖入「应用程序（`/Applications`）」再启动。
  > 首次打开如遇 macOS 未公证提示，请在「系统设置 → 隐私与安全性」中允许打开一次；后续应用内自动更新将直接原地替换并重启。

## 本地开发

当前源码版本为 `v0.2.22`。

技术栈：**Tauri v2 · React · TypeScript · Rust · SQLite**。在 Windows 或 macOS 上准备好 Node.js 22+、Rust 工具链和 [Tauri 构建依赖](https://v2.tauri.app/start/prerequisites/)，然后在仓库根目录运行：

```bash
npm ci
npm run tauri:dev
```

## 反馈与许可

有问题或建议欢迎提 [GitHub Issues](https://github.com/haoyz629/dayweave/issues)。反馈报错时尽量带上应用版本、系统版本（Windows / macOS）和复现步骤，记得挡住截图里的私人任务和 MCP 令牌。

本项目采用 [MIT License](LICENSE)；第三方依赖与素材适用各自的许可证。感谢 [Linux.do 社区](https://linux.do/)。
