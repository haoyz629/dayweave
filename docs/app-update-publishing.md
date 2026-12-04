# Windows 应用更新发布

GitHub 和 Gitee 分发同一个稳定版本。客户端只访问选中的来源，不自动换源；只有安装包和版本同时通过签名校验才会安装。普通 Debug 和未配置公钥的构建不会联网检查应用更新。

应用启动时检查更新，默认自动下载新版。用户可在「偏好设置 → 关于」选择手动更新：发现新版只提醒，点击后才下载。两种方式都要确认才安装。

## 签名配置

- 仓库的 [Windows Release 更新配置](../src-tauri/tauri.update.conf.json) 已包含 Dayweave 的公钥并启用签名更新产物。打包时显式传入此配置；默认配置和 Debug 包不启用应用更新。
- 使用与该公钥配对的现有私钥签名。不要提交、上传私钥或将其交给客户端，也不要为每个版本生成新密钥，否则旧客户端无法验签。
- 签名 Release 配置已在 `plugins.dayweaveUpdate.giteeEndpoint` 内置 [Gitee 更新清单](https://gitee.com/haoyz629/dayweave/raw/master/latest.json)。清单位于 `haoyz629/dayweave` 镜像仓库 `master` 分支的根目录，客户端无需登录即可读取。旧版若没有内置这个地址，不会自动出现 Gitee 选项；需先通过 GitHub 更新或手动安装新版。

## 每次发布

1. 按原流程更新版本号。使用 Tauri CLI `2.13.0` 或以上版本；旧 CLI 生成的签名不绑定版本，会被客户端拒绝。
2. 在打包终端设置 `TAURI_SIGNING_PRIVATE_KEY`（私钥内容或文件路径），如有密码再设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。从仓库根目录调用 `package-dayweave.ps1`，传入 `-Configuration Release -UpdateConfig .\src-tauri\tauri.update.conf.json`。脚本结果中的 `installerPath`、`updateSignaturePath` 是本次生成的 `.exe`、`.exe.sig`。
3. 完整验签后，在安装包所在目录创建 `v<版本号>/`：根目录放一份 `.exe`，`github/` 和 `gitee/` 各放一份 `latest.json`。使用同一个安装包和原始 `.sig` 生成两份清单，仅下载地址不同。若发布目录已存在，先核对已有产物，不要覆盖。

   ```powershell
   $version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
   $installer = '<上一步 installerPath>'
   $name = Split-Path -Leaf $installer
   $release = Join-Path (Split-Path -Parent $installer) "v$version"
   if (Test-Path -LiteralPath $release) { throw "Release directory already exists: $release" }
   New-Item -ItemType Directory -Path @("$release/github", "$release/gitee") -ErrorAction Stop | Out-Null
   [IO.File]::Copy($installer, (Join-Path $release $name), $false)
   .\scripts\new-update-manifest.ps1 -Installer $installer -DownloadUrl "https://github.com/haoyz629/dayweave/releases/download/v$version/$name" -OutputPath "$release/github/latest.json"
   .\scripts\new-update-manifest.ps1 -Installer $installer -DownloadUrl "https://gitee.com/haoyz629/dayweave/releases/download/v$version/$name" -OutputPath "$release/gitee/latest.json"
   ```

4. GitHub：将 `.exe` 与 `github/latest.json` 上传到 `haoyz629/dayweave` 对应版本的 Release，再发布为最新稳定版。Gitee：先把同一个 `.exe` 上传到 `haoyz629/dayweave` 对应版本的发行版。验证实际附件能匿名通过 HTTPS 下载且 SHA-256 与原包一致；如果附件地址与预生成清单不同，按实际地址重新生成 Gitee 清单。最后将 `gitee/latest.json` 提交到镜像仓库 `master` 分支根目录。不要混用两份清单，也不要在附件可下载前更新线上清单。
5. 用内置同一公钥、版本较低的 Windows 测试安装，从两源分别检查及升级，并核对任务和偏好保留。已发布的不带内置更新的旧版本，需先手动安装首个启用内置更新的新版。

遇到 404、离线或验签失败，客户端不会安装。核对清单 URL、版本、安装包和签名后再发布，不要关闭验签来绕过错误。
