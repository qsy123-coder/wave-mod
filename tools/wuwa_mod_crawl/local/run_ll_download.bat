@echo off
rem LoversLab preview-image + attachment downloader (runs locally).
rem Invoked by Task Scheduler every 30 minutes; drains state.ll_downloads.json.
rem NOTE: keep this file ASCII-only -- cmd.exe decodes .bat as the OEM codepage.
set PYTHONIOENCODING=utf-8
cd /d "%~dp0.."
"F:\Anaconda\python.exe" run_ll_download.py >> "loverslab_download.log" 2>&1
