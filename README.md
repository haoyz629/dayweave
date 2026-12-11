<div align="center">
  <img src="src-tauri/icons/dayweave.svg" width="72" height="72" alt="今序图标" />
  <h1>今序 · Dayweave</h1>
  <p><strong>把待办放进真实的一天。</strong></p>
  <p>Windows 上的本地任务与日程工作台。无需注册，离线也能安排、查看和完成任务。</p>
  <p><strong><a href="https://github.com/haoyz629/dayweave/releases/latest">下载 Windows 安装包</a></strong> · <a href="#本地开发">本地开发</a> · <a href="LICENSE">MIT License</a></p>
</div>

<img src="docs/assets/preview-day-split.png" alt="今序的日视图：斜线分割的浅色与深色界面，左侧是待安排与全天／多日任务，右侧时间轴可并排显示重叠任务" />

## 从待办到日程

1. **先记下。** 不确定什么时候做，就放进「待安排」。快录支持直接输入时长、时间和标签，例如 `评审方案 14:30 1.5h #工作`。
2. **给任务合适的位置。** 没有固定时段的事设为「全天／多日」；有明确时间的事拖到日时间轴。同一时段的多件事可以并排查看。
3. **给大任务先排下一步。** 保留父任务的日期范围，把一个子任务单独排进今天。完成后，它会计入当天进度。

任务、排期和完成记录保存在本机 SQLite 数据库中。安排、查看和完成任务不依赖云端账号；检查更新、更新节假日数据等功能需要联网。

## 日常使用

- **月历**：查看跨日任务、农历、节气和法定节假日，也可直接把待安排任务拖放到日期上。
- **重复事项与提醒**：支持每天、法定工作日、每周指定日期或每月固定日期；调整规则保留历史记录。定时任务可设置 Windows 开始前或结束前提醒。
- **桌面浮窗**：在悬浮胶囊、今日轻单、紧凑月历和桌面大月历之间切换；可用全局快捷键唤出快录，不必先打开主窗口。
- **多维看板**：回看完成趋势、活跃时段与标签分布，或检查未来哪些天排得太满、哪些时段有重叠。
- **离线备份**：在「偏好设置 → 数据管理」导出 `.dayweave-backup` 文件，或将备份复制到新电脑后恢复。恢复会先在 `%APPDATA%\com.dayweave.desktop\backups` 留存原数据，再替换任务、标签、草稿、重复历史和回收站；不合并数据，也不改动设备设置。备份文件未加密，请妥善保管。

<details>
<summary>查看更多界面截图</summary>

**月历**

![今序月历：跨日任务、节气和休班标记](docs/assets/preview-month-view.png)

**桌面浮窗**

![今序桌面浮窗的任务清单与日历](docs/assets/preview-floating-widget.png)

**多维看板**

![今序多维看板：完成趋势、日历热力图与标签分布](docs/assets/preview-insights-board.png)

</details>

## 下载与安装

支持 **Windows 10／11（64 位）**。到 [GitHub Releases](https://github.com/haoyz629/dayweave/releases/latest) 下载 `.exe` 安装包。已发布版本支持哪些功能，以对应的发布说明为准；本页介绍的是仓库当前源码（`0.2.13`）。

## 本地 MCP

当前源码提供可选的本地 MCP 服务，默认关闭。需要让支持 MCP 的客户端查询或修改任务时，在「偏好设置 → 本地 MCP」启用服务，并复制接入配置。默认地址为 `http://127.0.0.1:38471/mcp`；服务仅监听本机，要求 Bearer Token 鉴权。日常使用今序无需开启 MCP。

## 本地开发

技术栈：**Tauri v2 · React · TypeScript · Rust · SQLite**。在 Windows 上准备 Node.js 22+、Rust 工具链和 [Tauri 构建依赖](https://v2.tauri.app/start/prerequisites/#windows)，然后在仓库根目录运行：

```powershell
npm ci
npm run tauri:dev
```

## 反馈与许可

欢迎在 [GitHub Issues](https://github.com/haoyz629/dayweave/issues) 反馈问题或建议。报错时可以附上应用版本、Windows 版本和复现步骤，记得隐去截图中的私人任务和 MCP 令牌。

本项目采用 [MIT License](LICENSE)；第三方依赖与素材适用各自的许可证。感谢 [Linux.do 社区](https://linux.do/)。
