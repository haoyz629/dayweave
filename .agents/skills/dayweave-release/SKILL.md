---
name: dayweave-release
description: 在用户说“打包 release”“发布版本”“生成 release 介绍”或准备 GitHub Release 时使用。核对版本与基线 Tag、运行必要验证、打包并校验 Windows Release NSIS 安装包，并基于真实代码变更与构建产物生成可直接发布到 GitHub Releases 的中文介绍；不自动覆盖远端 Tag、不强推、不擅自发布远端 Release。
---

# Dayweave Release 打包与发布介绍流程

在完成检查与验证后构建正式 Windows Release NSIS 安装包，并基于真实提交历史与构建产物生成可直接发布到 GitHub Releases 的版本介绍。

## 授权与边界

- 仅在用户明确请求打包 Release、发布版本或生成 Release 介绍时执行（日常改动后的默认询问仍遵循 `AGENTS.md` 的 Debug 打包规则）。
- 复用 `.agents/skills/dayweave-package/scripts/package-dayweave.ps1 -Configuration Release -StopRunningApp` 完成 Release 构建、NSIS 压缩打包与 Windows 完整性标签校验；仅允许结束路径与本仓库 `src-tauri\target\release\dayweave.exe` 完全匹配的进程。
- 不在未获明确指令时移动或覆盖已有远端 Tag（禁止 `git tag -f` / `git push --force`）、不擅自修改版本号、不自动推送代码，也不替用户直接创建或发布远端 GitHub Release。

## 1. 核对版本、工作区与 Tag 基线

在仓库根目录执行检查：

```powershell
git status --short --branch
git rev-parse HEAD
git tag -l --sort=-creatordate
git ls-remote --tags origin
```

- 核对 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`（`dayweave` 包）、`src-tauri/tauri.conf.json`、`src/components/SettingsView.tsx` 与 `README.md` 中的版本号是否一致。
- 检查当前工作区是否干净；若存在未提交的程序改动，在最终结果与 Release 提示中明确说明安装包包含未提交本地修改。
- 识别上一正式发布基线 Tag（`<prev-tag>`）并查看变更范围 `git log <prev-tag>..HEAD --oneline --no-decorate`。
- 若目标版本 Tag（例如 `v<version>`）已存在且指向早于当前 `HEAD` 的旧提交，必须在最终回复中重点提示，交由用户决定是更新该 Tag 还是递增新版本号，不得私自强改。

## 2. 运行与版本相符的验证

若当前 `HEAD` 及工作区尚未运行过完整验证，按以下范围补齐并依据实际退出码判定通过：

- 前端单元测试：`node --experimental-strip-types --test` 覆盖 `src/` 下全部 `*.test.mjs`
- 前端类型检查与构建：`npm.cmd run build`
- Rust 后端与 SQLite 事务测试：`cargo test --manifest-path .\src-tauri\Cargo.toml`

若同一提交与干净工作区刚完成全部验证且之后无代码改动，可直接复用已观测结果并说明验证时机；若有失败则中止打包并定位原因。

## 3. 打包并校验 Windows Release 安装包

在仓库根目录执行：

```powershell
& ".\.agents\skills\dayweave-package\scripts\package-dayweave.ps1" -Configuration Release -StopRunningApp
```

- 仅当命令退出码为 `0`、输出 `DAYWEAVE_PACKAGE_RESULT=` 且 `integrity.executable` 与 `integrity.installer` 均为 `not-low` 时，才视为 Release 安装包可用。
- 必须记录本次输出中的绝对路径、精确字节数（`bytes`）、MiB 大小（`mebibytes`）、`SHA-256`、完整性状态与各阶段耗时；严禁复用历史构建的哈希或大小。
- 若遇到 `spawn EPERM` 或 Low 完整性标签阻断，遵循 `.agents/skills/dayweave-package/SKILL.md` 的安全边界停止交付并如实上报。

## 4. 撰写 GitHub Release 介绍

基于 `git log <prev-tag>..HEAD`、`README.md`、现行 ADR 及数据库迁移实现撰写简体中文 Release 介绍。内容必须与代码事实严格一致，不虚构未实现功能，也不夸大暂缓范围（如主工作台仅聚焦浅色模式）。

建议包含以下结构（提供可直接复制的 Markdown 代码块）：

1. **版本标题与定位**：`今序 · Dayweave v<version>` 及一句话总结本版变化。
2. **核心新特性与架构升级**：按功能模块分点说明用户可感知的新能力与交互升级。
3. **体验优化与细节修复**：简要概括 UI/稳定性/边界修复。
4. **安装、升级与数据说明**：说明系统要求（Windows 10 / 11 64 位、内置 WebView2 Runtime）、覆盖安装保留本地 `dayweave.sqlite3`、涉及数据结构升级时的自动备份/迁移策略，以及当前版本边界。
5. **产物与校验信息**：提供实际打包生成的 `.exe` 文件名、大小（MiB / 精确字节）、`SHA-256` 与对应代码基线提交短哈希。

## 5. 交付结果

向用户汇报：

- Release 安装包绝对路径、文件名、精确字节数与 MiB、SHA-256、完整性检查状态及构建/打包/校验耗时；
- 测试与构建验证结论；
- Tag 与远端同步提醒（如目标 Tag 指向旧提交或本地另有新提交待推送，明确提示可用“推送代码”或“调用 `dayweave-push`”）；
- 完整、可直接复制粘贴到 GitHub Releases 的 Release 介绍全文。
