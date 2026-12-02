[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][uri]$DownloadUrl,
    [Parameter(Mandatory)][string]$OutputPath
)

$ErrorActionPreference = 'Stop'
if (!$DownloadUrl.IsAbsoluteUri -or $DownloadUrl.Scheme -ne 'https' -or !$DownloadUrl.IsDefaultPort -or $DownloadUrl.UserInfo) {
    throw 'The installer download must be an HTTPS URL without credentials.'
}
$github = $DownloadUrl.Host -eq 'github.com' -and $DownloadUrl.AbsolutePath.StartsWith('/haoyz629/dayweave/releases/download/')
$gitee = $DownloadUrl.Host -eq 'gitee.com' -or $DownloadUrl.Host.EndsWith('.gitee.com')
if (!$github -and !$gitee) { throw 'Use the official GitHub Release or a Gitee download URL.' }

$artifact = Get-Item -LiteralPath $Installer
if ($artifact.Name -cnotmatch '^dayweave_(?<version>\d+\.\d+\.\d+)_(?<arch>x64|x86|arm64)-setup\.exe$') {
    throw 'Expected a stable Dayweave NSIS installer named dayweave_<version>_<arch>-setup.exe.'
}
$version = $Matches.version
$arch = @{ x64 = 'x86_64'; x86 = 'i686'; arm64 = 'aarch64' }[$Matches.arch]
$signature = (Get-Content -Raw -LiteralPath ($artifact.FullName + '.sig')).Trim()
$signatureText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($signature))
$trustedComment = ($signatureText -split '\r?\n')[2]
if ($trustedComment -cnotmatch ('^trusted comment: .*\tversion:' + [regex]::Escape($version) + '$')) {
    throw "The installer signature must carry version $version. Rebuild with the current Release packaging instructions."
}

[ordered]@{
    version = $version
    platforms = @{ "windows-$arch" = @{ url = $DownloadUrl.AbsoluteUri; signature = $signature } }
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $OutputPath -Encoding utf8NoBOM
