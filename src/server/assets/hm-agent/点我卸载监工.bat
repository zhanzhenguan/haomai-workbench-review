@echo off
chcp 65001 >nul 2>&1
setlocal EnableExtensions
title 好麦剪辑监工 - 安全卸载

set "NO_PAUSE=%HM_AGENT_NO_PAUSE%"
if /i "%~1"=="--no-pause" set "NO_PAUSE=1"
if /i "%~1"=="/nopause" set "NO_PAUSE=1"

set "SCRIPT_DIR=%~dp0"
set "PS_SCRIPT=%SCRIPT_DIR%scripts\uninstall-agent.ps1"

echo.
echo ============================================================
echo   好麦剪辑监工 - 安全卸载
echo ============================================================
echo.

if not exist "%PS_SCRIPT%" goto :missing_script

echo 正在停止剪辑监工并清理开机自启（不会影响 Codex 与剪辑任务）...
echo.

set "EXTRA_ARGS="
if defined HM_AGENT_INSTALL_DIR set "EXTRA_ARGS=%EXTRA_ARGS% -InstallDir "%HM_AGENT_INSTALL_DIR%""
if /i "%HM_AGENT_PURGE_CONFIG%"=="1" set "EXTRA_ARGS=%EXTRA_ARGS% -PurgeConfig"
if /i "%HM_AGENT_QUIET%"=="1" set "EXTRA_ARGS=%EXTRA_ARGS% -Quiet"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%" %EXTRA_ARGS%
set "RC=%ERRORLEVEL%"

echo.
if "%RC%"=="0" goto :uninstall_ok
goto :uninstall_fail

:missing_script
echo [错误] 找不到卸载脚本：scripts\uninstall-agent.ps1
set "RC=1"
goto :finish

:uninstall_ok
echo ============================================================
echo   ✅ 卸载完成！剪辑监工已停止并移除了开机自启项。
echo   现在可以按任意键关闭窗口。
echo ============================================================
goto :finish

:uninstall_fail
echo ============================================================
echo   ❌ 卸载过程出现异常（错误码：%RC%），请截图发给管理员。
echo ============================================================
goto :finish

:finish
echo.
if not "%NO_PAUSE%"=="1" pause
exit /b %RC%
