@echo off
cd /d "%~dp0"
where py >nul 2>nul
if not errorlevel 1 goto use_launcher
where python >nul 2>nul
if not errorlevel 1 goto use_python
echo Python 3 was not found. Install Python 3, then double-click start.bat again.
echo During installation, enable "Add python.exe to PATH".
pause
exit /b 1

:use_launcher
py -3 server.py
goto finished

:use_python
python server.py

:finished
if errorlevel 1 (
  echo The local server stopped with an error. Read the message above.
  pause
)
