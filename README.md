<div align="center">
  <img src="src-tauri/icons/dayweave.svg" alt="今序图标" width="76" />
  <h1>今序 · Dayweave</h1>
  <p><strong>面向 Windows 的本地任务与日程工作台</strong><br />离线可用 · 无需账号 · 本地 SQLite · 本地 MCP · 浅色 / 暗色双主题</p>
  <p><strong><a href="https://github.com/haoyz629/dayweave/releases">下载 Windows 安装包</a></strong> · <a href="#核心功能">核心功能</a> · <a href="#本地-mcp-服务">本地 MCP</a> · <a href="#本地运行">本地运行</a></p>
  <p>版本 <strong>0.2.12</strong> · Windows 10 / 11（64 位） · <a href="LICENSE">MIT License</a></p>
</div>

![浅色日视图](docs/assets/preview-day-timeline.png)

## 核心功能

### 待办编织与日时间轴
- **三态任务调度**：先放进「待安排」，再拖入日时间轴具体时段，或设为「全天 / 多日」。
- **非独占排布**：同一时段支持多任务并排显示，支持拖拽调时与边缘拉伸改时长。
- **子任务单独排期**：跨日任务可保留原日期范围，仅将其中一步排入时间轴，计入当日进度并支持提醒。
- **快速录入**：顶栏支持自然语义输入，如 `整理周报 45m`、`评审方案 14:30 1.5h #工作`、`修复导出异常 #P1`。

![暗色日视图](docs/assets/preview-day-dark.png)

### 桌面浮窗
- 提供**悬浮胶囊、今日轻单、紧凑月历、桌面大月历**四种形态，在桌面直接查看、快录与勾选完成。
- 默认用 `Ctrl + Alt + D` 全局呼出并聚焦快录；可在设置中按键录入自定义组合，保存前检测 Windows 当前能否注册，也可关闭全局快捷键。
- 支持置顶守护、贴靠桌面（`Win + D` 保留）、贴边收起、位置锁定与透明度调节。
- 主应用与浮窗均支持浅色 / 暗色模式，浮窗可跟随主应用或独立切换。

![桌面浮窗](docs/assets/preview-floating-widget.png)

### 多维看板
- **复盘洞察**：按本周、本月、近 30 天、近 90 天或今年查看完成趋势曲线、日历热力图、时段热力图与标签分布。
- **未来安排**：标出未来 7–90 天的高负荷日期与重叠时段，明细支持一键复制或导出 Markdown。

![多维看板](docs/assets/preview-insights-board.png)

### 月历、重复规则与提醒
- 月历展示跨日任务条、农历、节气及法定节假日「休 / 班」标记，支持按年联网更新公开节假日数据。
- 重复事项支持按天、法定工作日、指定星期或每月固定日期生成，调整规则不影响历史记录。
- 支持 Windows 原生开始前 / 结束前提醒、草稿箱、30 天回收站、短时撤销及应用内签名更新（GitHub / Gitee）。

![月视图](docs/assets/preview-month-view.png)

### 本地 MCP 服务
- **本机直连 AI Agent**：内置本地 Streamable HTTP 服务（默认 `http://127.0.0.1:38471/mcp`），支持接入 Claude Code、Codex、Cursor、Antigravity 等本地客户端。
- **完整任务读写**：支持上下文与标签查询、任务单条 / 批量增删改与回收站恢复、子任务勾选与排期、重复事项状态更新与顺延，写入实时同步至主窗口与桌面浮窗。
- **默认关闭与本机鉴权**：随应用启停、仅监听 `127.0.0.1` 并强制 Bearer Token 校验，可在「偏好设置 → 本地 MCP」一键开启、修改端口、重置令牌并复制接入配置 JSON。

## 本地运行

需要 Node.js 22+、Rust 工具链与 [Tauri Windows 构建依赖](https://v2.tauri.app/start/prerequisites/#windows)：

```powershell
npm ci
npm run tauri:dev
```

## 致谢与协议

- 感谢 [Linux.do 社区](https://linux.do/)。
- 本项目采用 [MIT License](LICENSE) 开源。第三方依赖和素材仍适用各自的许可证。
