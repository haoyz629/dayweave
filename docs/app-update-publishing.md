# Windows 应用更新发布

从 `v0.2.11` 起，GitHub Release 是客户端唯一的更新源。应用自动尝试 GitHub 加速线路与官方直连，用户无需选源；旧的选源偏好不再生效，也无需迁移数据库。加速线路只转发请求，不在 `latest.json` 里写加速站地址。普通 Debug 和未配置公钥的构建不会联网检查应用更新。

应用启动时检查更新，默认自动下载新版。用户可在「偏好设置 → 关于」选择手动更新：发现新版只提醒，点击后才下载。两种方式都必须通过安装包验签和版本校验，并经用户确认才会安装。

## 签名配置

- 仓库的 [Windows Release 更新配置](../src-tauri/tauri.update.conf.json) 包含 Dayweave 的公钥并启用签名更新产物。打包时显式传入此配置；默认配置和 Debug 包不启用应用内更新。
- 使用与该公钥配对的现有私钥签名。不要提交、上传私钥或将其交给客户端，也不要为每个版本生成新密钥，否则旧客户端无法验签。

## 每次发布：GitHub

1. 按原流程同步版本号。使用 Tauri CLI `2.13.0` 或以上版本；旧 CLI 生成的签名不绑定版本，会被客户端拒绝。
2. 在打包终端设置 `TAURI_SIGNING_PRIVATE_KEY`（私钥内容或文件路径），如有密码再设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。从仓库根目录调用 `package-dayweave.ps1`，传入 `-Configuration Release -UpdateConfig .\src-tauri\tauri.update.conf.json`。脚本结果中的 `installerPath`、`updateSignaturePath` 是本次生成的 `.exe`、`.exe.sig`。
3. 用现有公钥完整验签后，在安装包所在目录创建 `v<版本号>/`：根目录放一份 `.exe`，在 `github/` 生成 `latest.json`。若发布目录已存在，先核对已有产物，不要覆盖。

   ```powershell
   $version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
   $installer = '<上一步 installerPath>'
   $name = Split-Path -Leaf $installer
   $release = Join-Path (Split-Path -Parent $installer) "v$version"
   if (Test-Path -LiteralPath $release) { throw "Release directory already exists: $release" }
   New-Item -ItemType Directory -Path "$release/github" -ErrorAction Stop | Out-Null
   [IO.File]::Copy($installer, (Join-Path $release $name), $false)
   .\.agents\skills\dayweave-signed-updater-release\scripts\new-update-manifest.ps1 -Installer $installer -DownloadUrl "https://github.com/haoyz629/dayweave/releases/download/v$version/$name" -OutputPath "$release/github/latest.json"
   ```

4. 将 `.exe` 与 `github/latest.json` 上传到 `haoyz629/dayweave` 对应版本的 GitHub Release，再发布为最新稳定版。验证官方清单可匿名读取、安装包可下载且 SHA-256 与原包一致。
5. 用低版本的签名 Windows 测试安装检查及升级，核对任务与偏好保留。不带内置更新的旧版需先手动安装签名新版。

## 仅 `v0.2.11`：Gitee 过渡发布

该版本同时在 Gitee 分发一次，让旧客户端中选了 Gitee 的用户能自动升上来。新版客户端不再读取 Gitee 清单。

```powershell
New-Item -ItemType Directory -Path "$release/gitee" -ErrorAction Stop | Out-Null
.\.agents\skills\dayweave-signed-updater-release\scripts\new-update-manifest.ps1 -Installer $installer -DownloadUrl "https://gitee.com/haoyz629/dayweave/releases/download/v$version/$name" -OutputPath "$release/gitee/latest.json"
```

将同一个已验签的 `.exe` 上传到 `haoyz629/dayweave` 的 Gitee 发行版。先验证附件能匿名通过 HTTPS 下载且 SHA-256 与原包一致；如实际地址不同，按实际地址重新生成清单。然后把 `gitee/latest.json` 提交到镜像仓库 `master` 分支根目录，验证[原始清单](https://gitee.com/haoyz629/dayweave/raw/master/latest.json)可匿名读取。不要在附件就绪前更新线上清单，也不要混用两份清单。

发布后用旧版选择 Gitee，验证能升到 `v0.2.11`；再用过渡版验证能从 GitHub 升级。之后保留 Gitee 上的 `v0.2.11` 安装包及清单，供还未迁移的旧客户端使用，不再跟发后续版本。

遇到离线、清单不可确认或验签失败时，客户端不会安装。核对清单 URL、版本、安装包和签名，不要关闭验签来绕过错误。
