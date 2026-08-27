@echo off
setlocal
where claude >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo Claude Code CLI was not found.
    echo Install it with: npm install -g @anthropic-ai/claude-code
    exit /b 1
)
set ANTHROPIC_BASE_URL=http://127.0.0.1:8787
if "%ANTHROPIC_API_KEY%"=="" set ANTHROPIC_API_KEY=kk-zero-config
set CLAUDE_CODE_USE_BEDROCK=0
set CLAUDE_CODE_USE_VERTEX=0
set AWS_PROFILE=
set AWS_ACCESS_KEY_ID=
set AWS_SECRET_ACCESS_KEY=
set AWS_REGION=
echo [KeyKing] Routing Claude Code through the local gateway...
claude %*
set EXIT_CODE=%ERRORLEVEL%
endlocal & exit /b %EXIT_CODE%
