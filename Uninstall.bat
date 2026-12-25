@echo off
rem Double-click me to take the mod out of the game again.
title Ad Portas: uninstall
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0mod\install.ps1" -Uninstall %*
echo.
pause
