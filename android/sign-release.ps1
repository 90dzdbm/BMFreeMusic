param(
    [string]$UnsignedApk = (Join-Path $PSScriptRoot 'build/outputs/apk/release/BMFreeMusicAndroid-release-unsigned.apk'),
    [string]$Keystore = (Join-Path $PSScriptRoot 'bmfm.keystore'),
    [string]$Alias = 'bmfm',
    [switch]$Configure
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$credentialsPath = Join-Path $env:LOCALAPPDATA 'BMFreeMusic/android-signing.xml'
$expectedCertificate = 'ad2733836cb5d022dc6a2536ab1c2c1e2d6010ecdadab2938d555f76fb25547b'
$apkPath = (Resolve-Path -LiteralPath $UnsignedApk).Path
$keyPath = (Resolve-Path -LiteralPath $Keystore).Path
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
$buildTools = Get-ChildItem -LiteralPath (Join-Path $sdk 'build-tools') -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and (Test-Path (Join-Path $_.FullName 'apksigner.bat')) } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (!$buildTools) { throw '找不到 Android SDK build-tools。' }
$signer = Join-Path $buildTools.FullName 'apksigner.bat'
$aapt = Join-Path $buildTools.FullName 'aapt.exe'
$originalJavaHome = $env:JAVA_HOME
if (!$originalJavaHome -and !(Get-Command java -ErrorAction SilentlyContinue)) {
    $jdk = Get-ChildItem -Path (Join-Path $repo '.buildenv/jdk-*') -Directory |
        Where-Object { Test-Path (Join-Path $_.FullName 'bin/java.exe') } | Select-Object -First 1
    if (!$jdk) { throw '请先配置 JAVA_HOME。' }
    $env:JAVA_HOME = $jdk.FullName
}

function Set-PasswordEnvironment([string]$Name, [securestring]$Password) {
    $buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
    try {
        [Environment]::SetEnvironmentVariable($Name, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer), 'Process')
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer)
    }
}

$tempDir = $null
$storeVariable = 'BMFM_APKSIGN_STORE_' + [guid]::NewGuid().ToString('N')
$keyVariable = 'BMFM_APKSIGN_KEY_' + [guid]::NewGuid().ToString('N')
try {
    $badging = & $aapt dump badging $apkPath
    $package = $badging | Where-Object { $_ -like 'package:*' } | Select-Object -First 1
    if ($LASTEXITCODE -ne 0 -or $package -notmatch "^package: name='com\.bmfreemusic\.app' versionCode='\d+' versionName='(\d+\.\d+\.\d+)'") {
        throw '输入文件不是 BMFreeMusic 的版本 APK。'
    }
    $version = $Matches[1]
    if ($Configure) {
        $storePassword = Read-Host '密钥库密码' -AsSecureString
        $keyPassword = Read-Host '密钥条目密码（与密钥库相同就直接回车）' -AsSecureString
        if (!$keyPassword.Length) { $keyPassword = $storePassword }
        $credentials = @{
            Alias = $Alias
            Keystore = $keyPath
            StorePassword = $storePassword
            KeyPassword = $keyPassword
        }
    } else {
        if (!(Test-Path -LiteralPath $credentialsPath)) { throw '请先用 -Configure 在当前 Windows 账户下保存签名凭据。' }
        $credentials = Import-Clixml -LiteralPath $credentialsPath
        if ($credentials.Keystore -ne $keyPath -or $credentials.Alias -ne $Alias) {
            throw '保存的凭据与当前密钥库或别名不一致，请用 -Configure 重新配置。'
        }
    }

    $tempDir = Join-Path (Split-Path -Parent $apkPath) ('bmfm-sign-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempDir | Out-Null
    $filename = "BMFreeMusic-$version.apk"
    $signed = Join-Path $tempDir $filename
    Set-PasswordEnvironment $storeVariable $credentials.StorePassword
    Set-PasswordEnvironment $keyVariable $credentials.KeyPassword
    try {
        & $signer sign --ks $keyPath --ks-key-alias $Alias --ks-pass "env:$storeVariable" --key-pass "env:$keyVariable" --out $signed $apkPath
        if ($LASTEXITCODE -ne 0) { throw 'APK 签名失败，请查看 apksigner 的错误输出。' }
    } finally {
        [Environment]::SetEnvironmentVariable($storeVariable, $null, 'Process')
        [Environment]::SetEnvironmentVariable($keyVariable, $null, 'Process')
    }

    $report = & $signer verify --print-certs $signed
    if ($LASTEXITCODE -ne 0) { throw '签名校验失败。' }
    $certificates = @($report | Select-String '^Signer #\d+ certificate SHA-256 digest: ' |
        ForEach-Object { ($_.Line -split ': ', 2)[1].Trim() })
    if ($certificates.Count -ne 1 -or $certificates[0] -ne $expectedCertificate) {
        throw '签名证书与已发布的 Android 旧版不一致。'
    }

    if ($Configure) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $credentialsPath) | Out-Null
        $credentials | Export-Clixml -LiteralPath $credentialsPath
    }
    $releases = Join-Path $repo 'Releases'
    New-Item -ItemType Directory -Force -Path $releases | Out-Null
    $destination = Join-Path $releases $filename
    Copy-Item -LiteralPath $signed -Destination $destination -Force
    $windows = "BMFreeMusic-$version-win-x64-setup.exe"
    $files = @($filename, $windows) | Where-Object { Test-Path -LiteralPath (Join-Path $releases $_) }
    $files | ForEach-Object {
        $hash = (Get-FileHash -LiteralPath (Join-Path $releases $_) -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash *$_"
    } | Set-Content -LiteralPath (Join-Path $releases "SHA256SUMS-$version.txt") -Encoding ascii
    Write-Output $destination
} finally {
    $env:JAVA_HOME = $originalJavaHome
    if ($tempDir -and (Test-Path -LiteralPath $tempDir)) {
        Get-ChildItem -LiteralPath $tempDir -File | Remove-Item
        Remove-Item -LiteralPath $tempDir
    }
}
