@echo off
rem Starts the flowchart sandbox and opens it in your browser.
rem Double-click this file. Close the window (or press Ctrl+C) to stop.

setlocal
title Flowchart sandbox
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get version 22 or newer from https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing packages ^(first run only^)...
  call npm ci
  if errorlevel 1 (
    echo Package install failed. See the messages above.
    pause
    exit /b 1
  )
)

echo Starting the flowchart sandbox...
call npm run dev -- --open
if errorlevel 1 pause
