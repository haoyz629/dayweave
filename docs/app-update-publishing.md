# 应用更新发布（Windows & macOS）

从 `v0.2.11` 起，GitHub Release 是客户端唯一的更新源。应用自动尝试 GitHub 加速线路与官方直连，用户无需选源；旧的选源偏好不再生效，也无需迁移数据库。加速线路只转发请求，不在 `latest.json` 里写加速站地址。普通 Debug 和未配置公钥的构建不会联网检查应用更新。

应用启动时检查更新，默认自动下载新版。用户可在「偏好设置 → 关于」选择手动更新：发现新版只提醒，点击后才下载。两种方式都必须通过安装包验签和版本校验，并经用户确认才会安装。

## 签名与体积优化配置

- **跨平台共用一套 Minisign 密钥**：仓库的 [更新签名配置](../src-tauri/tauri.update.conf.json) 包含 Dayweave 的公钥并启用签名更新产物，Windows（`.exe`）和 macOS（`.app.tar.gz`）共用同一对公私钥。打包发布版时显式传入此配置；默认配置和 Debug 包不启用应用内更新。
- **私钥安全**：使用与该公钥配对的现有私钥签名，建议保存在仓库外部目录（例如 macOS 的 `~/.dayweave-signing/dayweave.key`）。**严禁**提交、上传私钥或将其交给客户端，也不要为每个版本生成新密钥，否则旧客户端无法验签。
- **Tauri CLI 版本**：必须使用 Tauri CLI `2.13.0` 或以上版本；旧 CLI 生成的签名不绑定版本，会被客户端 `requireSignedVersion` 拒绝。
- **Release 体积与 macOS 签名**：
  - [Cargo.toml](../src-tauri/Cargo.toml) 的 `[profile.release]` 已启用 `strip = true`、`lto = true`、`codegen-units = 1`、`opt-level = "s"`（同时保留默认 `panic = "unwind"` 以保证浮窗监控线程 `catch_unwind` 正常容错）。
  - [tauri.macos.conf.json](../src-tauri/tauri.macos.conf.json) 已配置 `"signingIdentity": "-"` 对整个 `.app` 做统一 ad-hoc 签名（若有 Apple Developer ID 证书，可通过 `APPLE_SIGNING_IDENTITY` 环境变量覆盖）。
  - [build-macos-dmg.mjs](../scripts/build-macos-dmg.mjs) 使用原生 `ULMO`（LZMA）格式压缩 DMG。

## 每次发布：Windows + macOS 完整流程

### 1. 同步版本号

按原流程同步 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json` 中的版本号。

### 2. 构建 Windows 签名安装包

在 Windows 打包终端设置 `TAURI_SIGNING_PRIVATE_KEY`（私钥内容或文件路径），如有密码再设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。从仓库根目录调用 `package-dayweave.ps1`，传入 `-Configuration Release -UpdateConfig .\src-tauri\tauri.update.conf.json`，得到：
- `dayweave_<版本号>_x64-setup.exe`
- `dayweave_<版本号>_x64-setup.exe.sig`

### 3. 构建 macOS 双架构安装包与更新包（Apple Silicon + Intel）

#### 方式 A：本机 Mac 一键打包（推荐）

将私钥保存在 `~/.dayweave-signing/dayweave.key`（或通过 `TAURI_SIGNING_PRIVATE_KEY_PATH` / `--key` 指定路径），在仓库根目录执行：

```bash
npm run tauri:build:mac:release
```

脚本会：
1. 在编译前先用 1 秒预检私钥、密码（交互式无回显输入，不落 shell 历史）以及与 `tauri.update.conf.json` 公钥的匹配性；
2. 依次编译并打包 `aarch64-apple-darwin`（Apple Silicon）和 `x86_64-apple-darwin`（Intel）；
3. 校验 `.app` 整包签名，自动将更新产物重命名为不冲突的带架构文件名并完成 Minisign 验签，同时输出 `ULMO`（LZMA）压缩的 `.dmg`：
   - `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/Dayweave_<版本号>_aarch64.dmg`
   - `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Dayweave_<版本号>_aarch64.app.tar.gz`（及 `.sig`）
   - `src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/Dayweave_<版本号>_x64.dmg`
   - `src-tauri/target/x86_64-apple-darwin/release/bundle/macos/Dayweave_<版本号>_x64.app.tar.gz`（及 `.sig`）

如需单独构建某一个架构，可运行：

```bash
node scripts/build-macos-dmg.mjs --target aarch64-apple-darwin --update
node scripts/build-macos-dmg.mjs --target x86_64-apple-darwin --update
```

#### 方式 B：GitHub Actions 自动打包

在 GitHub 仓库 `Settings → Secrets and variables → Actions` 配置：
- `TAURI_SIGNING_PRIVATE_KEY`（`dayweave.key` 的完整文本内容）
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（如私钥设置了密码）

推送 `v*` 标签或在 Actions 页面手动触发 [build-macos.yml](../.github/workflows/build-macos.yml)，下载两个架构的 workflow artifact（已自动按架构重命名，不会冲突）。

### 4. 生成并完整验签多平台 `latest.json`

仓库内置了跨平台清单脚本 [generate-update-manifest.mjs](../scripts/generate-update-manifest.mjs)，会自动对每个安装包做完整 Ed25519 + Blake2b-512 Minisign 验签、校验签名绑定版本与官方 GitHub Release URL 规则。

**情况 1：三端产物都在同一台机器（一次性生成）**

```bash
npm run update:manifest -- \
  --win-x64 /path/to/dayweave_<版本号>_x64-setup.exe \
  --auto-mac \
  -o ./release-v<版本号>/latest.json
```

**情况 2：Windows 已生成旧的 `latest.json`，在 Mac 本地合并双架构进去**

```bash
npm run update:manifest -- \
  --base /path/to/windows-latest.json \
  --auto-mac \
  -o ./release-v<版本号>/latest.json \
  --force
```

（若 `.app.tar.gz` 从 CI 下载到了其他目录，可用 `--mac-arm64 <路径> --mac-x64 <路径>` 替代 `--auto-mac`。）

生成的 `latest.json` 包含 3 个平台条目：`windows-x86_64`、`darwin-aarch64`、`darwin-x86_64`。

### 5. 上传 GitHub Release 并验证

将以下 6 个文件上传到 `haoyz629/dayweave` 对应 `v<版本号>` 的 GitHub Release（`.sig` 文件无需上传，签名已写入 `latest.json`），再发布为最新稳定版：
1. `dayweave_<版本号>_x64-setup.exe`
2. `Dayweave_<版本号>_aarch64.dmg`
3. `Dayweave_<版本号>_x64.dmg`
4. `Dayweave_<版本号>_aarch64.app.tar.gz`
5. `Dayweave_<版本号>_x64.app.tar.gz`
6. `latest.json`

发布前核对：
- 官方 `latest.json` 可匿名访问，且 3 个平台的 URL 文件名与 Release 附件完全一致；
- 用低版本签名包在 Windows 与 macOS（已拖入 `/Applications` 的版本）实测检查更新、下载验签与重启安装，核对任务与偏好设置完整保留。

> **macOS 无 Apple Developer ID 证书注意事项**：用户首次通过 `.dmg` 安装仍需在「隐私与安全性」中放行一次，并务必将 `Dayweave.app` 拖入 `/Applications` 后再运行（在只读 DMG 或 App Translocation 路径中无法原地替换）。首次安装完成后，后续应用内自动更新下载的 `.app.tar.gz` 不经过浏览器，不会附加 `com.apple.quarantine`，可直接原地替换并重启。

## 仅 `v0.2.11`：Gitee 过渡发布

该版本同时在 Gitee 分发一次，让旧客户端中选了 Gitee 的用户能自动升上来。新版客户端不再读取 Gitee 清单；保留 Gitee 上的 `v0.2.11` 安装包及清单即可，不再跟发后续版本。

遇到离线、清单不可确认或验签失败时，客户端不会安装。核对清单 URL、版本、安装包和签名，不要关闭验签来绕过错误。
