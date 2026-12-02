# Dayweave repository guidance

## Preview versus implementation

- 用户说“先做个效果让我看”“先做预览页”或类似表达时，先制作独立效果预览，等待确认后再修改正式应用代码。
- 用户明确说“直接改”“直接实现”时，直接完成正式功能与相关验证，不额外插入预览审批流程。

## 浅色与暗色双主题支持

- 主应用已完整支持浅色（Cool-Skylight Mica）与暗色（纯净 6 级中性灰阶 `#111113 → #161618 → #1C1C1E → #242426 → #2C2C2E → #3A3A3C` + 蓝底白字 `#286DF2` 按钮 + `#64B5FF` 高亮，无暗色左上角渐变）双模式，左下角提供「对比圆（跟随系统）→ 太阳（浅色）→ 月亮（暗色）」单击三态循环切换（`ui.theme_mode`，根属性挂载于 `html[data-theme]`），桌面浮窗支持「跟随主应用 / 浅色 / 暗色」（默认跟随主应用）。
- 后续所有 UI 新增、修改与修复默认应使用 `src/styles/tokens.css` 的语义变量，浅色保持清透天蓝云母，暗色保持纯净 6 级中性灰阶（卡片内输入框凹陷 `#18181A`）与蓝底白字主按钮，并在实色强调底面统一使用 `var(--w-accent-on)`，确保双模式均保持 WCAG AA 可读性。


## Post-change packaging decision

After completing and verifying a batch of user-requested changes that actually affect the program or its installer, ask once before the final handoff:

> 本次改动已完成并验证，要现在打包 Windows Debug 安装包吗？

- Do not package until the user answers affirmatively, unless the current request already explicitly asks for packaging.
- Ask only when effective changes affect application code, runtime assets, dependencies, or build/installer behavior. Do not ask for documentation-only, collaboration-rule-only (including `AGENTS.md` and skill instructions), comment-only, formatting-only, or other non-program changes.
- Do not ask after read-only analysis, review-only work, a failed or aborted edit with no effective program changes, or a packaging-only turn.
- Ask once per completed program-change batch, not after each individual file edit or intermediate milestone.
- When packaging is requested or approved, use the repository skill at `.agents/skills/dayweave-package/SKILL.md`.
- Once packaging is requested or approved, run the commands required for that packaging workflow without asking the user for per-command authorization. This standing authorization covers packaging commands only and does not bypass platform-enforced permissions or safety restrictions.

## Code push workflow

- 用户说“推送代码”“提交并推送”或“调用推送代码流程”时，读取并执行 `.agents/skills/dayweave-push/SKILL.md`。
- 默认使用当前分支及其 upstream；先检查改动与提交范围，执行相关验证，再安全提交、普通推送并核对远端提交哈希。
- 默认不提交 `design-previews/`、`design-references/`、`.agent/`、`.pi/` 本地辅助内容；保留这些目录的已有修改，用户明确指定时再纳入。
- 推送请求不代表打包授权；不自动强推、重写历史或丢弃本地改动。

## Release workflow

- 用户说“打包 release”“发布版本”“生成 release 介绍”或准备 GitHub Release 时，读取并执行 `.agents/skills/dayweave-release/SKILL.md`。
- 核对版本与 Tag 基线、运行必要验证、通过 `.agents/skills/dayweave-package/scripts/package-dayweave.ps1 -Configuration Release -StopRunningApp` 生成并校验 Release 安装包，并基于真实改动与产物信息生成 GitHub Release 介绍。
- 不自动强改或覆盖已有远端 Tag、不自动强推、不替用户直接创建或发布远端 Release。

