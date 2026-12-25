@echo off
chcp 65001 >nul 2>&1
setlocal EnableExtensions
title 好麦剪辑监工 - 一键安装

set "NO_PAUSE=%HM_AGENT_NO_PAUSE%"
if /i "%~1"=="--no-pause" set "NO_PAUSE=1"
if /i "%~1"=="/nopause" set "NO_PAUSE=1"

set "SCRIPT_DIR=%~dp0"
set "CFG_FILE=%SCRIPT_DIR%install-config.json"
set "PS_SCRIPT=%SCRIPT_DIR%scripts\install-agent.ps1"

echo.
echo ============================================================
echo   好麦剪辑监工 - 一键安装（全程约 10 秒）
echo ============================================================
echo.

if not exist "%PS_SCRIPT%" goto :missing_script
if not exist "%CFG_FILE%" goto :missing_config

echo 正在安装好麦剪辑监工（不会关闭 Codex，不会打断正在进行的剪片）...
echo.

set "EXTRA_ARGS="
if defined HM_AGENT_INSTALL_DIR set "EXTRA_ARGS=%EXTRA_ARGS% -InstallDir "%HM_AGENT_INSTALL_DIR%""
if defined HM_AGENT_PACK_ROOT set "EXTRA_ARGS=%EXTRA_ARGS% -PackRoot "%HM_AGENT_PACK_ROOT%""
if defined HM_AGENT_CODEX_HOME set "EXTRA_ARGS=%EXTRA_ARGS% -CodexHome "%HM_AGENT_CODEX_HOME%""
if /i "%HM_AGENT_SKIP_STARTUP%"=="1" set "EXTRA_ARGS=%EXTRA_ARGS% -SkipStartup"
if /i "%HM_AGENT_NO_DAEMON%"=="1" set "EXTRA_ARGS=%EXTRA_ARGS% -NoDaemon"
if /i "%HM_AGENT_QUIET%"=="1" set "EXTRA_ARGS=%EXTRA_ARGS% -Quiet"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%" -ConfigFile "%CFG_FILE%" %EXTRA_ARGS%
set "RC=%ERRORLEVEL%"

echo.
if "%RC%"=="0" goto :install_ok
goto :install_fail

:missing_script
echo [错误] 找不到安装脚本：scripts\install-agent.ps1
echo 请确认已经把整个压缩包完整解压到文件夹里，不要在压缩软件内直接双击运行。
set "RC=1"
goto :finish

:missing_config
echo [提示] 找不到本组预配配置文件（install-config.json）。
echo.
echo 可能原因：
echo   1. 请回到好麦管理后台 - 剪辑页，点击「下载一键安装包（双击即装）」重新下载本组专属包；
echo   2. 如果这台电脑刚才已经安装成功，临时密钥文件已被自动安全清理，无需重复安装。
set "RC=1"
goto :finish

:install_ok
echo ============================================================
echo   ✅ 安装成功！
echo   以后每次开机都会自动在后台静默运行，不会弹出黑框。
echo   临时密钥文件已自动安全清理，现在可以按任意键关闭窗口。
echo ============================================================
goto :finish

:install_fail
echo ============================================================
echo   ❌ 安装未能完成（错误码：%RC%）。
echo   请把上方红色报错信息截图发给管理员或组长排查。
echo ============================================================
goto :finish

:finish
echo.
if not "%NO_PAUSE%"=="1" pause
exit /b %RC%
