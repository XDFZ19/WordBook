@echo off
chcp 65001 >nul
cd /d "%~dp0"
set TOKEN=%~1
if "%TOKEN%"=="" (
  echo 用法: push-github.bat github_pat_xxxx 的令牌
  echo 令牌创建: https://github.com/settings/personal-access-tokens/new ^(Expiration 7 days, Only select repositories - WordBook, Permissions: Contents = Read and write^)
  echo 用完请在 https://github.com/settings/tokens 点 Revoke 撤销。
  pause
  exit /b 1
)
git remote remove origin 2>nul
git remote add origin https://xdfz19:%TOKEN%@github.com/XDFZ19/WordBook.git
git push -u origin main --force
if errorlevel 1 (
  echo.
  echo 推送失败。请把上方报错文字发给我。
) else (
  echo.
  echo 推送成功！现在可以到 https://github.com/settings/tokens 撤销令牌了。
)
git remote remove origin
git remote add origin https://github.com/XDFZ19/WordBook.git
pause
