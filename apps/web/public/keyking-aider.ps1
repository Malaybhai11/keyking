if (-not (Get-Command aider -ErrorAction SilentlyContinue)) {
    Write-Error "Aider CLI not found. Install it first: pip install aider-chat"
    exit 1
}
if (-not $env:OPENAI_API_KEY) { $env:OPENAI_API_KEY = "kk-zero-config" }
if (-not $env:OPENAI_BASE_URL) { $env:OPENAI_BASE_URL = "http://127.0.0.1:8787/v1" }
Write-Host "👑 Routing Aider through KeyKing..."
& aider --openai-api-base $env:OPENAI_BASE_URL --openai-api-key $env:OPENAI_API_KEY @args
exit $LASTEXITCODE
