@echo off
setlocal
where aider >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo Aider CLI not found. Install it first: pip install aider-chat
    exit /b 1
)
if "%OPENAI_API_KEY%"=="" set OPENAI_API_KEY=kk-zero-config
if "%OPENAI_BASE_URL%"=="" set OPENAI_BASE_URL=http://127.0.0.1:8787/v1
echo 👑 Routing Aider through KeyKing...
aider --openai-api-base %OPENAI_BASE_URL% --openai-api-key %OPENAI_API_KEY% %*
endlocal
