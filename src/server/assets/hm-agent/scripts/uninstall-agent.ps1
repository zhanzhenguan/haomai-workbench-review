<#
.SYNOPSIS
  安全卸载好麦独立剪辑监工（HmAgent）：精准停进程并清理开机自启项，不影响 Codex 与剪辑任务。
#>
[CmdletBinding()]
param(
    [string]$InstallDir = "",
    [switch]$PurgeConfig,
    [switch]$Quiet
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

# 1. 自动识别安装目录（优先 %LocalAppData%\HmAgent，兼容旧版 %ProgramData%\HmAgent）
if (-not $InstallDir.Trim()) {
    $localApp = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
    $progData = if ($env:ProgramData) { $env:ProgramData } else { "C:\ProgramData" }
    $candidates = @(
        (Join-Path $localApp "HmAgent"),
        (Join-Path $progData "HmAgent")
    )
    foreach ($cand in $candidates) {
        if (Test-Path -LiteralPath $cand) {
            $InstallDir = $cand
            break
        }
    }
    if (-not $InstallDir) {
        $InstallDir = $candidates[0]
    }
}
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir.Trim())

# 2. 移除开机自启项（启动文件夹）
$startupDir = [Environment]::GetFolderPath("Startup")
if ($startupDir) {
    $startupVbs = Join-Path $startupDir "HmAgent.vbs"
    if (Test-Path -LiteralPath $startupVbs) {
        Remove-Item -LiteralPath $startupVbs -Force -ErrorAction SilentlyContinue
        Write-Info "已移除开机自启项：$startupVbs"
    }
}

# 3. 写入停止标记并精准终止属于该安装目录的看门狗与监工进程
if (Test-Path -LiteralPath $InstallDir) {
    $stopMarker = Join-Path $InstallDir ".stop"
    try {
        [System.IO.File]::WriteAllText($stopMarker, "uninstall")
    } catch {}
}

$escapedInst = [regex]::Escape($InstallDir)
$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and
    ($_.CommandLine -match $escapedInst) -and
    ($_.CommandLine -match 'hm_agent|run_agent\.py|watchdog\.cmd|start-hidden\.vbs')
}
$stoppedIds = @()
foreach ($proc in $procs) {
    try {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
        $stoppedIds += $proc.ProcessId
    } catch {}
}
if ($stoppedIds.Count -gt 0) {
    Start-Sleep -Milliseconds 600
    Write-Info "已停止剪辑监工进程（PID: $($stoppedIds -join ', ')）"
} else {
    Write-Info "未发现运行中的剪辑监工进程。"
}

# 4. 清理程序文件（默认保留 config.json 与 agent.log，传 -PurgeConfig 时彻底清除）
if (Test-Path -LiteralPath $InstallDir) {
    foreach ($rel in @("app", "watchdog.cmd", "start-hidden.vbs", "agent.lock", "agent.pid", ".stop")) {
        $target = Join-Path $InstallDir $rel
        if (Test-Path -LiteralPath $target) {
            Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    if ($PurgeConfig) {
        foreach ($rel in @("config.json", "agent.log", "agent.log.1", "agent.log.2")) {
            $target = Join-Path $InstallDir $rel
            if (Test-Path -LiteralPath $target) {
                Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
            }
        }
        $remaining = Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue
        if (-not $remaining) {
            Remove-Item -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue
        }
        Write-Ok "已彻底清理剪辑监工程序、配置与日志（$InstallDir）。"
    } else {
        Write-Ok "已卸载剪辑监工程序并清除开机自启（保留 config.json 与 agent.log 于 $InstallDir；如需彻底清除请加 -PurgeConfig）。"
    }
} else {
    Write-Ok "安装目录 $InstallDir 不存在，自启项已清理完成。"
}
