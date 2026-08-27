if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
    Write-Error "Claude Code CLI not found. Install it first: npm install -g @anthropic-ai/claude-code"
    exit 1
}
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:8787"
if (-not $env:ANTHROPIC_API_KEY) { $env:ANTHROPIC_API_KEY="kk-zero-config" }
$env:CLAUDE_CODE_USE_BEDROCK="0"
$env:CLAUDE_CODE_USE_VERTEX="0"
Remove-Item env:AWS_PROFILE -ErrorAction SilentlyContinue
Remove-Item env:AWS_ACCESS_KEY_ID -ErrorAction SilentlyContinue
Remove-Item env:AWS_SECRET_ACCESS_KEY -ErrorAction SilentlyContinue
Remove-Item env:AWS_REGION -ErrorAction SilentlyContinue
Write-Host "👑 Routing Claude Code through KeyKing..."
claude @args
