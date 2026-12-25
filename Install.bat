@echo off
rem Double-click me. Finds the game, adds the mod loader and the mod. See README.md
title Ad Portas: install
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0mod\install.ps1" %*
echo.
pause
