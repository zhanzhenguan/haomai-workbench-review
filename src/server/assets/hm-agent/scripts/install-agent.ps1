<#
.SYNOPSIS
  好麦独立剪辑监工（HmAgent）零打扰一键安装脚本。
  支持预配 -ConfigFile（装完自动销毁临时明文配置）或命令行传参；
  默认装到普通用户 100% 可写的 %LocalAppData%\HmAgent，不弹 UAC、不重启 Codex、不中断剪片。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install-agent.ps1 -ConfigFile .\install-config.json
  powershell -ExecutionPolicy Bypass -File .\install-agent.ps1 -ServerOrigin "https://your-server.example" -Token "hma_..."
#>
[CmdletBinding()]
param(
    [string]$ServerOrigin = "",
    [string]$Token = "",
    [string]$ConfigFile = "",
    [string]$PackRoot = "",
    [string]$CodexHome = "",
    [string]$MachineId = "",
    [string]$InstallDir = "",
    [string]$GroupId = "",
    [string]$GroupName = "",
    [int]$HeartbeatIntervalSec = 60,
    [string[]]$PackScanRoots = @(),
    [switch]$Quiet,
    [switch]$SkipStartup,
    [switch]$NoDaemon
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Write-Info([string]$Message) {
    if (-not $Quiet) {
        Write-Host "[HmAgent] $Message" -ForegroundColor Cyan
    }
}

function Write-Ok([string]$Message) {
    if (-not $Quiet) {
        Write-Host "[HmAgent] $Message" -ForegroundColor Green
    }
}

function Write-Warn([string]$Message) {
    if (-not $Quiet) {
        Write-Host "[HmAgent] $Message" -ForegroundColor Yellow
    }
}

# 1. 若传入预配 -ConfigFile，先读取其中字段（命令行显式参数优先级更高）
$ResolvedConfigFile = $null
if ($ConfigFile -and $ConfigFile.Trim()) {
    $ResolvedConfigFile = [System.IO.Path]::GetFullPath($ConfigFile.Trim())
    if (-not (Test-Path -LiteralPath $ResolvedConfigFile)) {
        throw "找不到预配配置文件：$ResolvedConfigFile"
    }
    try {
        $rawCfgText = [System.IO.File]::ReadAllText($ResolvedConfigFile, [System.Text.Encoding]::UTF8)
        $cfgJson = $rawCfgText | ConvertFrom-Json
    } catch {
        throw "预配配置文件不是合法的 JSON：$ResolvedConfigFile（$($_.Exception.Message)）"
    }
    if (-not $ServerOrigin.Trim() -and $cfgJson.PSObject.Properties["serverOrigin"] -and $cfgJson.serverOrigin) {
        $ServerOrigin = [string]$cfgJson.serverOrigin
    }
    if (-not $Token.Trim() -and $cfgJson.PSObject.Properties["token"] -and $cfgJson.token) {
        $Token = [string]$cfgJson.token
    }
    if (-not $GroupId.Trim() -and $cfgJson.PSObject.Properties["groupId"] -and $cfgJson.groupId) {
        $GroupId = [string]$cfgJson.groupId
    }
    if (-not $GroupName.Trim() -and $cfgJson.PSObject.Properties["groupName"] -and $cfgJson.groupName) {
        $GroupName = [string]$cfgJson.groupName
    }
    if (-not $PackRoot.Trim() -and $cfgJson.PSObject.Properties["packRoot"] -and $cfgJson.packRoot) {
        $PackRoot = [string]$cfgJson.packRoot
    }
    if (-not $CodexHome.Trim() -and $cfgJson.PSObject.Properties["codexHome"] -and $cfgJson.codexHome) {
        $CodexHome = [string]$cfgJson.codexHome
    }
    if (-not $MachineId.Trim() -and $cfgJson.PSObject.Properties["machineId"] -and $cfgJson.machineId) {
        $MachineId = [string]$cfgJson.machineId
    }
    if (-not $PSBoundParameters.ContainsKey("HeartbeatIntervalSec") -and $cfgJson.PSObject.Properties["heartbeatIntervalSec"] -and $cfgJson.heartbeatIntervalSec) {
        try {
            $HeartbeatIntervalSec = [int]$cfgJson.heartbeatIntervalSec
        } catch {}
    }
}

# 2. 基础参数校验
$ServerOrigin = $ServerOrigin.Trim().TrimEnd("/")
if (-not $ServerOrigin) {
    throw "缺少 ServerOrigin（请通过 -ConfigFile 或 -ServerOrigin 传入服务器地址）"
}
if ($ServerOrigin -notmatch '^https?://') {
    throw "ServerOrigin 必须以 http:// 或 https:// 开头：$ServerOrigin"
}
$Token = $Token.Trim()
if (-not $Token) {
    throw "缺少 Token（请通过 -ConfigFile 或 -Token 传入本组监工密钥）"
}
if ($Token -notmatch '^hma_[0-9a-f]{64}$') {
    throw "Token 格式不合法，应为 hma_<64位小写hex>"
}

# 3. 自动探测剪辑包目录（覆盖默认 D:\HmEdit 以及 E:\HmEdit-三组 等多目录场景）
$PackRoot = $PackRoot.Trim()
if (-not $PackRoot) {
    $customScan = ($PackScanRoots -and $PackScanRoots.Count -gt 0)
    $scanList = if ($customScan) { $PackScanRoots } else { @("D:\", "E:\", "C:\") }

    # (a) 若未自定义扫描根，先优先检查标准 D:\HmEdit / C:\HmEdit / E:\HmEdit 是否存在 config\group.json
    if (-not $customScan) {
        foreach ($cand in @("D:\HmEdit", "C:\HmEdit", "E:\HmEdit")) {
            if (Test-Path -LiteralPath (Join-Path $cand "config\group.json")) {
                $PackRoot = $cand
                break
            }
        }
    }

    # (b) 扫描各盘根下的 HmEdit* 子目录（含 config\group.json），若恰好找到 1 个则自动选用
    if (-not $PackRoot) {
        $foundWithGroup = New-Object System.Collections.Generic.List[string]
        $seenKeys = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        foreach ($rootDir in $scanList) {
            if (-not $rootDir -or -not (Test-Path -LiteralPath $rootDir)) { continue }
            $dirs = Get-ChildItem -LiteralPath $rootDir -Directory -Filter "HmEdit*" -ErrorAction SilentlyContinue
            foreach ($d in $dirs) {
                $fullPath = $d.FullName
                if (-not $seenKeys.Add($fullPath)) { continue }
                if (Test-Path -LiteralPath (Join-Path $fullPath "config\group.json")) {
                    $foundWithGroup.Add($fullPath)
                }
            }
        }
        if ($foundWithGroup.Count -eq 1) {
            $PackRoot = $foundWithGroup[0]
            Write-Info "自动探测到剪辑包目录：$PackRoot"
        } elseif ($foundWithGroup.Count -gt 1) {
            # 若存在恰好名为 HmEdit 的标准目录优先选用，否则提示人工确认
            $stdMatch = $foundWithGroup | Where-Object { (Split-Path $_ -Leaf) -ieq "HmEdit" } | Select-Object -First 1
            if ($stdMatch) {
                $PackRoot = $stdMatch
                Write-Info "检测到多个剪辑包目录，已优先选用标准目录：$PackRoot"
            } else {
                Write-Warn "检测到多个含组配置的剪辑包目录（$($foundWithGroup -join ', ')），暂不自动绑定，将仅上报本机与 Codex 状态。"
            }
        }
    }

    # (c) 兜底检查标准目录的 app\VERSION
    if (-not $PackRoot -and -not $customScan) {
        foreach ($cand in @("D:\HmEdit", "C:\HmEdit", "E:\HmEdit")) {
            if (Test-Path -LiteralPath (Join-Path $cand "app\VERSION")) {
                $PackRoot = $cand
                break
            }
        }
    }
}

if (-not $CodexHome.Trim()) {
    if ($env:CODEX_HOME) {
        $CodexHome = $env:CODEX_HOME
    } else {
        $CodexHome = Join-Path $env:USERPROFILE ".codex"
    }
}
$CodexHome = $CodexHome.Trim()

# 4. 确定独立安装目录（默认普通用户零提权目录 %LocalAppData%\HmAgent，绝不弹 UAC）
if (-not $InstallDir.Trim()) {
    $localApp = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
    $InstallDir = Join-Path $localApp "HmAgent"
}
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir.Trim())

# 安全红线：绝不允许把监工安装/凭据目录放进剪辑包目录
if ($PackRoot) {
    $packFull = [System.IO.Path]::GetFullPath($PackRoot).TrimEnd('\') + '\'
    $instFull = $InstallDir.TrimEnd('\') + '\'
    if ($instFull.StartsWith($packFull, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "安全红线：安装目录 ($InstallDir) 不能位于剪辑包目录 ($PackRoot) 内部"
    }
}

# 5. 自动定位可用的 Python 3.11+（绕开 WindowsApps 商店占位程序）
function Test-ValidPython([string]$PyExe) {
    if (-not $PyExe -or -not (Test-Path -LiteralPath $PyExe)) { return $false }
    if ($PyExe -like "*\WindowsApps\*") { return $false }
    try {
        $null = & $PyExe -c "import sys; raise SystemExit(0 if sys.version_info >= (3,11) else 1)" 2>$null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

$pythonCandidates = New-Object System.Collections.Generic.List[string]
if ($PackRoot) {
    $pythonCandidates.Add((Join-Path $PackRoot "res\asr\python\python.exe"))
}
$pythonCandidates.Add("D:\HmEdit\res\asr\python\python.exe")
$pythonCandidates.Add("C:\HmEdit\res\asr\python\python.exe")
$pythonCandidates.Add("E:\HmEdit\res\asr\python\python.exe")
if ($env:LOCALAPPDATA) {
    $pythonCandidates.Add((Join-Path $env:LOCALAPPDATA "Programs\Haomai\resources\infinite-canvas\python\python.exe"))
}
foreach ($cmdName in @("python", "python3")) {
    $foundCmd = Get-Command $cmdName -ErrorAction SilentlyContinue
    if ($foundCmd -and $foundCmd.Source) {
        $pythonCandidates.Add($foundCmd.Source)
    }
}

$PythonExe = $null
foreach ($cand in ($pythonCandidates | Select-Object -Unique)) {
    if (Test-ValidPython $cand) {
        $PythonExe = $cand
        break
    }
}
if (-not $PythonExe) {
    throw "未找到可用的 Python 3.11+（已检查剪辑包 ASR Python 与系统 PATH，并跳过 WindowsApps 占位程序）。请先完成好麦剪辑包安装后再重试。"
}

$PythonwCand = Join-Path (Split-Path $PythonExe -Parent) "pythonw.exe"
$PythonBgExe = if (Test-Path -LiteralPath $PythonwCand) { $PythonwCand } else { $PythonExe }
Write-Info "已定位运行环境：$PythonExe"

# 6. 定位源码包目录
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
$SourcePkg = Join-Path $RepoRoot "hm_agent"
$SourceEntry = Join-Path $RepoRoot "run_agent.py"
if (-not (Test-Path -LiteralPath (Join-Path $SourcePkg "runner.py"))) {
    throw "未找到监工程序目录：$SourcePkg"
}

# 7. 精准停止本安装目录的旧监工实例（绝不触碰 Codex、好麦或其他剪辑脚本）
$StopMarker = Join-Path $InstallDir ".stop"
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
try {
    [System.IO.File]::WriteAllText($StopMarker, "reinstall")
    $escapedInst = [regex]::Escape($InstallDir)
    $oldProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and
        ($_.CommandLine -match $escapedInst) -and
        ($_.CommandLine -match 'hm_agent|run_agent\.py|watchdog\.cmd|start-hidden\.vbs')
    }
    foreach ($proc in $oldProcs) {
        try {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
        } catch {}
    }
    if ($oldProcs) {
        Start-Sleep -Milliseconds 600
    }
} catch {}
Remove-Item -Path $StopMarker -Force -ErrorAction SilentlyContinue

# 8. 复制 hm_agent 与入口脚本到独立安装目录（使用 run_agent.py 兼容嵌入式 Python ._pth）
$AppRoot = Join-Path $InstallDir "app"
$TargetPkg = Join-Path $AppRoot "hm_agent"
$EntryScript = Join-Path $AppRoot "run_agent.py"
if (Test-Path -LiteralPath $TargetPkg) {
    Remove-Item -LiteralPath $TargetPkg -Recurse -Force
}
New-Item -ItemType Directory -Path $AppRoot -Force | Out-Null
Copy-Item -LiteralPath $SourcePkg -Destination $TargetPkg -Recurse -Force
if (Test-Path -LiteralPath $SourceEntry) {
    Copy-Item -LiteralPath $SourceEntry -Destination $EntryScript -Force
} else {
    $fallbackEntry = "import sys; from pathlib import Path; sys.path.insert(0, str(Path(__file__).resolve().parent)); from hm_agent.runner import main; raise SystemExit(main())`n"
    [System.IO.File]::WriteAllText($EntryScript, $fallbackEntry, (New-Object System.Text.UTF8Encoding($false)))
}
Get-ChildItem -LiteralPath $TargetPkg -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

# 9. 生成并保存独立 config.json
if (-not $MachineId.Trim()) {
    $hostClean = ($env:COMPUTERNAME -replace '[^a-zA-Z0-9._-]+', '-').Trim('.-_').ToLower()
    if (-not $hostClean) { $hostClean = "pc" }
    $MachineId = "win-$hostClean"
}
$MachineId = $MachineId.Trim()
if ($MachineId.Length -gt 120) { $MachineId = $MachineId.Substring(0, 120) }

$ConfigPath = Join-Path $InstallDir "config.json"
$configObj = [ordered]@{
    schemaVersion        = 1
    serverOrigin         = $ServerOrigin
    token                = $Token
    machineId            = $MachineId
    packRoot             = $(if ($PackRoot) { $PackRoot } else { $null })
    codexHome            = $CodexHome
    heartbeatIntervalSec = [Math]::Max(10, [Math]::Min(600, $HeartbeatIntervalSec))
}
if ($GroupId.Trim()) {
    $configObj["groupId"] = $GroupId.Trim()
}
if ($GroupName.Trim()) {
    $configObj["groupName"] = $GroupName.Trim()
}

$configJson = ($configObj | ConvertTo-Json -Depth 4) + "`n"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ConfigPath, $configJson, $utf8NoBom)
Write-Info "已写入独立配置：$ConfigPath"

# 10. 验证首次心跳成功（同步 --once）
Write-Info "正在连接好麦总控服务器验证首次心跳..."
$prevPyPath = $env:PYTHONPATH
$prevNoBytecode = $env:PYTHONDONTWRITEBYTECODE
$prevUtf8 = $env:PYTHONUTF8
try {
    $env:PYTHONPATH = $AppRoot
    $env:PYTHONDONTWRITEBYTECODE = "1"
    $env:PYTHONUTF8 = "1"
    $onceOutput = & $PythonExe -B -X utf8 $EntryScript --config $ConfigPath --once 2>&1
    $onceExit = $LASTEXITCODE
} finally {
    $env:PYTHONPATH = $prevPyPath
    $env:PYTHONDONTWRITEBYTECODE = $prevNoBytecode
    $env:PYTHONUTF8 = $prevUtf8
}
if ($onceExit -ne 0) {
    Write-Host ($onceOutput | Out-String) -ForegroundColor Red
    throw "首次心跳验证失败（退出码 $onceExit），请检查网络连通性或联系管理员核对本组密钥。"
}
Write-Ok "首次心跳验证通过！"
if (-not $Quiet) {
    Write-Host ($onceOutput | Out-String).Trim()
}

# 11. 首次心跳成功后，自动安全清理临时预配文件（防止明文 Token 残留在桌面/下载目录）
if ($ResolvedConfigFile -and (Test-Path -LiteralPath $ResolvedConfigFile)) {
    $targetFull = [System.IO.Path]::GetFullPath($ConfigPath)
    if (-not [System.StringComparer]::OrdinalIgnoreCase.Equals($ResolvedConfigFile, $targetFull)) {
        try {
            $fi = Get-Item -LiteralPath $ResolvedConfigFile -ErrorAction Stop
            if ($fi.Length -gt 0 -and $fi.Length -lt 1048576) {
                $zeros = New-Object byte[] ([int]$fi.Length)
                [System.IO.File]::WriteAllBytes($ResolvedConfigFile, $zeros)
            }
            Remove-Item -LiteralPath $ResolvedConfigFile -Force -ErrorAction Stop
            Write-Ok "已自动安全删除临时预配文件：$ResolvedConfigFile"
        } catch {
            Write-Warn "未能自动删除临时预配文件（$ResolvedConfigFile），建议手工删除以防密钥残留。"
        }
    }
}

# 12. 生成无黑窗看门狗与开机自启（使用当前用户启动文件夹，避免普通账号建计划任务报拒绝访问）
$WatchdogCmd = Join-Path $InstallDir "watchdog.cmd"
$StartVbs = Join-Path $InstallDir "start-hidden.vbs"

$watchdogContent = @"
@echo off
chcp 65001 >nul 2>&1
setlocal
set "PYTHONDONTWRITEBYTECODE=1"
set "PYTHONUTF8=1"
set "PYTHONPATH=$AppRoot"
:loop
if exist "$InstallDir\.stop" goto end
"$PythonBgExe" -B -X utf8 "$EntryScript" --config "$ConfigPath"
if exist "$InstallDir\.stop" goto end
timeout /t 5 /nobreak >nul 2>&1
goto loop
:end
endlocal
"@
[System.IO.File]::WriteAllText($WatchdogCmd, $watchdogContent, $utf8NoBom)

$vbsContent = @"
Set sh = CreateObject("WScript.Shell")
sh.Run """$WatchdogCmd""", 0, False
"@
[System.IO.File]::WriteAllText($StartVbs, $vbsContent, [System.Text.Encoding]::Unicode)

if (-not $SkipStartup) {
    $startupDir = [Environment]::GetFolderPath("Startup")
    if ($startupDir -and (Test-Path -LiteralPath $startupDir)) {
        $startupVbs = Join-Path $startupDir "HmAgent.vbs"
        Copy-Item -LiteralPath $StartVbs -Destination $startupVbs -Force
        Write-Ok "已注册开机自动后台运行（无黑窗）：$startupVbs"
    } else {
        Write-Warn "未定位到启动文件夹，请手工将 $StartVbs 放入开机启动目录。"
    }
}

# 13. 后台无黑窗拉起守护进程
if (-not $NoDaemon) {
    Write-Info "正在后台无黑窗拉起剪辑监工..."
    Start-Process -FilePath "wscript.exe" -ArgumentList "`"$StartVbs`"" -WindowStyle Hidden
    Start-Sleep -Seconds 2
    $escapedInst = [regex]::Escape($InstallDir)
    $running = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and ($_.CommandLine -match $escapedInst) -and ($_.CommandLine -match 'hm_agent|run_agent\.py')
    }
    if ($running) {
        Write-Ok "剪辑监工已在后台稳定运行（PID: $(($running | Select-Object -ExpandProperty ProcessId) -join ', ')），日志：$InstallDir\agent.log"
    } else {
        Write-Warn "后台进程启动较慢或受策略限制，请查看日志确认：$InstallDir\agent.log"
    }
}

Write-Ok "全部安装完成（未重启 Codex，未打断剪辑任务）。"
