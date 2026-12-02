# Windows 应用更新发布

GitHub 和 Gitee 分发同一个稳定版本。客户端只访问选中的来源，不自动换源；只有安装包和版本同时通过签名校验才会安装。普通 Debug 和未配置公钥的构建不会联网检查应用更新。

应用启动时检查更新，默认自动下载新版。用户可在「偏好设置 → 关于」选择手动更新：发现新版只提醒，点击后才下载。两种方式都要确认才安装。

## 签名配置

- 仓库的 [Windows Release 更新配置](../src-tauri/tauri.update.conf.json) 已包含 Dayweave 的公钥并启用签名更新产物。打包时显式传入此配置；默认配置和 Debug 包不启用应用更新。
- 使用与该公钥配对的现有私钥签名。不要提交、上传私钥或将其交给客户端，也不要为每个版本生成新密钥，否则旧客户端无法验签。
- 如需配置 Gitee，复制上述配置到本地，在 `plugins.dayweaveUpdate.giteeEndpoint` 填入维护者控制、无需登录的 HTTPS 清单直链，再把该本地配置传给打包脚本。仓库未预设镜像。

## 每次发布

1. 按原流程更新版本号。使用 Tauri CLI `2.13.0` 或以上版本；旧 CLI 生成的签名不绑定版本，会被客户端拒绝。
2. 在打包终端设置 `TAURI_SIGNING_PRIVATE_KEY`（私钥内容或文件路径），如有密码再设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。从仓库根目录调用 `package-dayweave.ps1`，传入 `-Configuration Release -UpdateConfig .\src-tauri\tauri.update.conf.json`。脚本结果中的 `installerPath`、`updateSignaturePath` 是本次生成的 `.exe`、`.exe.sig`。
3. 保持安装包原样。用下面命令生成 GitHub 清单，上传原 `.exe`、`latest.json` 到 `haoyz629/dayweave` 的对应版本 Release。完成上传后，再把该版本发布为最新稳定版。

   ```powershell
   $version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
   $installer = '<上一步 installerPath>'
   $name = Split-Path -Leaf $installer
   $download = "https://github.com/haoyz629/dayweave/releases/download/v$version/$name"
   .\scripts\new-update-manifest.ps1 -Installer $installer -DownloadUrl $download -OutputPath .\Temp\latest.json
   ```

4. 若已配置 Gitee，把相同安装包上传到 Gitee，取得无需登录的 **HTTPS 直链**（`gitee.com` 或其子域）。以该地址重新生成 `latest.json`，然后更新 Gitee 清单；不要在 Gitee 清单中填写 GitHub 安装包链接。先上传安装包，再切换清单。清单的 `signature` 是 `.sig` 的内容，不是链接。
5. 用内置同一公钥、版本较低的 Windows 测试安装，从两源分别检查及升级，并核对任务和偏好保留。已发布的不带内置更新的旧版本，需先手动安装首个启用内置更新的新版。

遇到 404、离线或验签失败，客户端不会安装。核对清单 URL、版本、安装包和签名后再发布，不要关闭验签来绕过错误。
