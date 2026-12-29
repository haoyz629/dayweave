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

两端从同一个提交构建，正式标签 `vX.Y.Z` 必须匹配源码版本。先看 [双平台检查](../.github/workflows/check-desktop.yml)，确认两个系统都能构建、测试和读回对方的合成备份。Windows Debug 包仅供本地测试，不进入发布目录。同步 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json` 中的版本号。

### 2. 构建 Windows 签名安装包

从仓库根目录运行 PowerShell 7.4 或更高版本。准备 Node.js 22、Rust MSVC x64、Visual Studio C++ 构建工具、WebView2 和仓库外的更新签名密钥。下列命令使用受密码保护的私钥，按实际位置调整路径。只在签名终端输入密码，避免将密钥或密码写入参数、文件和日志。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
npm ci --no-audit --no-fund
npm run test:frontend
npm run test:rust -- --locked
$config = (Resolve-Path '.\src-tauri\tauri.update.conf.json').Path
npm run tauri:build -- --no-bundle --ci --config $config
try {
    $env:TAURI_SIGNING_PRIVATE_KEY = (Resolve-Path "$HOME\Dayweave-Signing\dayweave.key").Path
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = Read-Host -MaskInput '签名私钥密码'
    npm run tauri -- bundle --bundles nsis --ci --config $config
} finally {
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $null
    $env:TAURI_SIGNING_PRIVATE_KEY = $null
}
```

核对 `src-tauri/target/release/bundle/nsis/` 中本次新生成的 `dayweave_<版本号>_x64-setup.exe` 和同名 `.exe.sig`。本机如有 `package-dayweave.ps1`，也可按本地签名流程生成这两份文件。仅含 Windows 的 `latest.json` 是中间清单，保留原始文件供第 4 步使用。

### 3. 构建 macOS 双架构安装包与更新包（Apple Silicon + Intel）

#### 方式 A：本机 Mac 一键打包（推荐）

将私钥保存在 `~/.dayweave-signing/dayweave.key`（或通过 `TAURI_SIGNING_PRIVATE_KEY_PATH` / `--key` 指定路径），在仓库根目录执行：

```bash
npm ci --no-audit --no-fund
npm run tauri:build:mac:release
```

脚本会：
1. 在编译前先用 1 秒预检私钥、密码（交互式无回显输入，不落 shell 历史）以及与 `tauri.update.conf.json` 公钥的匹配性；
2. 依次编译并打包 `aarch64-apple-darwin`（Apple Silicon）和 `x86_64-apple-darwin`（Intel）；
3. 用 `lipo -archs` 核对应用可执行文件为 `arm64` 或 `x86_64`，校验 `.app` 整包签名，自动将更新产物重命名为不冲突的带架构文件名并完成 Minisign 验签，输出 `ULMO`（LZMA）压缩的 `.dmg`，并将以下 5 个 macOS 中间文件整理进版本目录 `artifacts/v<版本号>/`：
   - `artifacts/v<版本号>/Dayweave_<版本号>_aarch64.dmg`
   - `artifacts/v<版本号>/Dayweave_<版本号>_aarch64.app.tar.gz`
   - `artifacts/v<版本号>/Dayweave_<版本号>_x64.dmg`
   - `artifacts/v<版本号>/Dayweave_<版本号>_x64.app.tar.gz`
   - `artifacts/v<版本号>/latest.json`（含 `darwin-aarch64`、`darwin-x86_64`）

如需单独构建某一个架构，可运行：

```bash
node scripts/build-macos-dmg.mjs --target aarch64-apple-darwin --update
node scripts/build-macos-dmg.mjs --target x86_64-apple-darwin --update
```

#### 方式 B：GitHub Actions 自动打包

在 GitHub 仓库 `Settings → Secrets and variables → Actions` 配置：
- `TAURI_SIGNING_PRIVATE_KEY`（`dayweave.key` 的完整文本内容）
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（如私钥设置了密码）

仅在受信任的提交上使用版本标签（也支持与源码版本一致的 `vX.Y.Z-mac-rc.1` 候选标签）或在 Actions 页面手动触发 [build-macos.yml](../.github/workflows/build-macos.yml)，下载两个架构的 workflow artifact（已自动按架构重命名，不会冲突）。

### 4. 合并并验证最终目录

在同一台机器、同一提交的仓库根目录操作。下面的 Bash 示例假定已将两端产物放入 `artifacts/input/`，保留一个 Windows 安装包、两个 Mac 更新包及三份同名 `.sig`，另有两份 DMG。本机 Mac 的 `.sig` 在 `src-tauri/target/<目标架构>/release/bundle/macos/`，也可从上述工作流下载。中间清单不放入最终目录。

```bash
set -eu
v=$(node -p "require('./src-tauri/tauri.conf.json').version")
src=artifacts/input
out="artifacts/upload-v$v"
mkdir "$out"
win="dayweave_$v"_x64-setup.exe
arm="Dayweave_$v"_aarch64
intel="Dayweave_$v"_x64
cp "$src/$win" "$src/$arm.dmg" "$src/$intel.dmg" \
   "$src/$arm.app.tar.gz" "$src/$intel.app.tar.gz" "$out/"
npm run update:manifest -- \
  --win-x64 "$src/$win" \
  --mac-arm64 "$src/$arm.app.tar.gz" \
  --mac-x64 "$src/$intel.app.tar.gz" \
  -o "$out/latest.json"
npm run update:verify -- "$out"
```

目录已存在时先核对内容，避免覆盖同版本的发布文件。`--auto-mac` 仅用于本机同时具备两个架构的构建产物时。若使用 `--base` 合并同版本的中间清单，其中沿用的条目只检查签名元数据，仍须把实际安装包复制到最终目录并运行 `npm run update:verify -- <目录>`。

[最终检查](../scripts/verify-update-release.mjs) 要求正好六个非空普通文件，清单版本与源码相同，平台仅有 `windows-x86_64`、`darwin-aarch64`、`darwin-x86_64`。逐项核对官方 URL、架构文件名、签名绑定版本和三个实际更新包的字节。两份 DMG 供首次安装使用，不在更新签名覆盖范围内。另在 Mac 上对每份镜像执行 `hdiutil verify`，挂载后复核应用签名、处理器架构和启动行为。任一检查失败先修正产物。

### 5. 上传 GitHub Release 并验证

将以下 6 个文件上传到 `haoyz629/dayweave` 对应 `v<版本号>` 的 GitHub Release（`.sig` 文件无需上传，签名已写入 `latest.json`），再发布为最新稳定版：
1. `dayweave_<版本号>_x64-setup.exe`
2. `Dayweave_<版本号>_aarch64.dmg`
3. `Dayweave_<版本号>_x64.dmg`
4. `Dayweave_<版本号>_aarch64.app.tar.gz`
5. `Dayweave_<版本号>_x64.app.tar.gz`
6. `latest.json`

公开发布后完成以下验证。

- 通过 `https://github.com/haoyz629/dayweave/releases/latest/download/latest.json` 匿名读取清单，核对版本并确认每个附件都可下载。将六个线上文件下载到新的空目录，重新运行 `npm run update:verify` 并比较本地与线上文件的 SHA-256。
- 用低版本签名包分别在 Windows x64、Apple Silicon 和 Intel Mac（已拖入 `/Applications` 的版本）实测检查更新、下载验签与重启安装，核对任务与偏好设置完整保留。

> **macOS 无 Apple Developer ID 证书注意事项**：用户首次通过 `.dmg` 安装仍需在「隐私与安全性」中放行一次，并务必将 `Dayweave.app` 拖入 `/Applications` 后再运行（在只读 DMG 或 App Translocation 路径中无法原地替换）。首次安装完成后，后续应用内自动更新下载的 `.app.tar.gz` 不经过浏览器，不会附加 `com.apple.quarantine`，可直接原地替换并重启。

## 仅 `v0.2.11`：Gitee 过渡发布

该版本同时在 Gitee 分发一次，让旧客户端中选了 Gitee 的用户能自动升上来。新版客户端不再读取 Gitee 清单；保留 Gitee 上的 `v0.2.11` 安装包及清单即可，不再跟发后续版本。

遇到离线、清单不可确认或验签失败时，客户端不会安装。核对清单 URL、版本、安装包和签名，不要关闭验签来绕过错误。
