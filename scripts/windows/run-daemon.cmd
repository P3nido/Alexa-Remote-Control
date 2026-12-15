@echo off
rem Runs the RemoteRelay rebuild daemon in the foreground (debugging, no Windows service).
rem Power stays dry-run unless REMOTERELAY_POWER_DRY_RUN is already defined.
setlocal
cd /d "%~dp0..\.."
if not defined REMOTERELAY_POWER_DRY_RUN set REMOTERELAY_POWER_DRY_RUN=1
node node_modules\tsx\dist\cli.mjs apps\daemon\src\main.ts %*
endlocal
