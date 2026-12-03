@echo off
rem LoversLab crawler (runs locally). Invoked by Windows Task Scheduler every 20 min.
rem NOTE: keep this file ASCII-only -- cmd.exe decodes .bat as the OEM codepage.
cd /d "%~dp0.."
"F:\Anaconda\python.exe" run_ll_once.py >> "loverslab.log" 2>&1
