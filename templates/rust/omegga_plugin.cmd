@echo off
rem Windows launcher for the rust plugin, run by omegga in place of omegga_plugin
cd /d "%~dp0"
if exist "target\debug\omegga-{{name}}.exe" (
  "target\debug\omegga-{{name}}.exe"
) else if exist "target\release\omegga-{{name}}.exe" (
  "target\release\omegga-{{name}}.exe"
) else (
  echo The rust plugin {{name}} is not built! Please build it first. 1>&2
  exit /b 1
)
