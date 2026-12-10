@echo off
title ROM IS COOKING BK - Live Sales Dashboard
cd /d "%~dp0"
echo Memulai server dashboard di http://127.0.0.1:8765 ...
start "" http://127.0.0.1:8765
python server.py
pause
