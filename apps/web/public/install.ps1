#Requires -Version 5.1

# KeyKing AI Windows installer
# This file is intentionally ASCII-only. Windows PowerShell 5.1 can decode a
# remotely piped UTF-8 script with the legacy system code page, which turns
# Unicode box drawing, emoji, and symbols into question marks before execution.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}

$AppName = "keyking"
$Repo = "Malaybhai11/keyking"
$Product = "Key King"
$ApiUrl = "https://api.github.com/repos/$Repo/releases/latest"
$ConfigDir = "$env:USERPROFILE\.config\keyking"
$CliDir = "$env:LOCALAPPDATA\keyking\bin"
$TempDir = "$env:TEMP\keyking_install_$(Get-Random)"

$Jokes = @(
    "Why do programmers prefer dark mode? Because light attracts bugs.",
    "There are 10 types of people: those who understand binary and those who do not.",
    "A SQL query walks into a bar, sees two tables, and asks: Can I JOIN you?",
    "How many programmers change a light bulb? None. That is a hardware problem.",
    "There is no place like 127.0.0.1.",
    "Debugging removes bugs. Programming adds them.",
    "Why did the developer go broke? Too many cache misses.",
    "Your API keys called. They want KeyKing."
)

function Get-TermWidth {
    try {
        $width = $Host.UI.RawUI.WindowSize.Width
        if ($width -ge 60) { return [Math]::Min($width, 100) }
    } catch {}
    return 80
}

function Write-Rule {
    param([string]$Color = "DarkCyan")
    $width = Get-TermWidth
    Write-Host (("=" * ($width - 1))) -ForegroundColor $Color
}

function Write-Centered {
    param([string]$Text, [string]$Color = "White")
    $width = Get-TermWidth
    $padding = [Math]::Max(0, [Math]::Floor(($width - $Text.Length) / 2))
    Write-Host ((" " * $padding) + $Text) -ForegroundColor $Color
}

function Write-Status {
    param(
        [ValidateSet("ok", "info", "warn", "fail")][string]$Type,
        [string]$Message
    )
    $label = switch ($Type) {
        "ok"   { " OK " }
        "info" { " .. " }
        "warn" { " !! " }
        "fail" { " XX " }
    }
    $color = switch ($Type) {
        "ok"   { "Green" }
        "info" { "Cyan" }
        "warn" { "Yellow" }
        "fail" { "Red" }
    }
    Write-Host "  [" -NoNewline -ForegroundColor DarkGray
    Write-Host $label -NoNewline -ForegroundColor Black -BackgroundColor $color
    Write-Host "] $Message" -ForegroundColor White
}

function Write-Step {
    param([int]$Number, [int]$Total, [string]$Message)
    Write-Host ""
    Write-Host "  +" -NoNewline -ForegroundColor Magenta
    Write-Host ("-" * 62) -NoNewline -ForegroundColor Magenta
    Write-Host "+" -ForegroundColor Magenta
    Write-Host "  |" -NoNewline -ForegroundColor Magenta
    Write-Host ("  STEP {0}/{1}  " -f $Number, $Total) -NoNewline -ForegroundColor Black -BackgroundColor Magenta
    Write-Host (" {0}" -f $Message).PadRight(50) -NoNewline -ForegroundColor White
    Write-Host "|" -ForegroundColor Magenta
    Write-Host "  +" -NoNewline -ForegroundColor Magenta
    Write-Host ("-" * 62) -NoNewline -ForegroundColor Magenta
    Write-Host "+" -ForegroundColor Magenta
    Write-Host ""
}

function Show-ProgressBar {
    param([string]$Label, [int]$Steps = 24)
    for ($i = 0; $i -le $Steps; $i++) {
        $percent = [Math]::Floor(($i / $Steps) * 100)
        $filled = [Math]::Floor(($i / $Steps) * 28)
        $bar = ("#" * $filled) + ("-" * (28 - $filled))
        Write-Host "`r  [" -NoNewline -ForegroundColor DarkGray
        Write-Host $bar -NoNewline -ForegroundColor Cyan
        Write-Host ("] {0,3}%  {1}" -f $percent, $Label) -NoNewline -ForegroundColor Yellow
        Start-Sleep -Milliseconds 35
    }
    Write-Host ""
}

function Write-Joke {
    $joke = $Jokes[(Get-Random -Maximum $Jokes.Count)]
    Write-Host ""
    Write-Host "  +----------------------------------------------------------+" -ForegroundColor Yellow
    Write-Host "  | WHILE YOU WAIT                                           |" -ForegroundColor Yellow
    Write-Host "  +----------------------------------------------------------+" -ForegroundColor Yellow
    $remaining = $joke
    while ($remaining.Length -gt 0) {
        $take = [Math]::Min(56, $remaining.Length)
        if ($remaining.Length -gt 56) {
            $breakAt = $remaining.Substring(0, $take).LastIndexOf(" ")
            if ($breakAt -gt 20) { $take = $breakAt }
        }
        $line = $remaining.Substring(0, $take).Trim()
        $remaining = $remaining.Substring($take).Trim()
        Write-Host "  | " -NoNewline -ForegroundColor Yellow
        Write-Host $line.PadRight(56) -NoNewline -ForegroundColor Cyan
        Write-Host " |" -ForegroundColor Yellow
    }
    Write-Host "  +----------------------------------------------------------+" -ForegroundColor Yellow
    Write-Host ""
}

function Write-Banner {
    Clear-Host
    Write-Host ""
    Write-Host "       _  __          _  __ _               _    ___ " -ForegroundColor Magenta
    Write-Host "      | |/ /___ _   _| |/ /(_)_ __   __ _  / \  |_ _|" -ForegroundColor Magenta
    Write-Host "      | ' // _ \ | | | ' / | | '_ \ / _` |/ _ \  | | " -ForegroundColor Yellow
    Write-Host "      | . \  __/ |_| | . \ | | | | | (_| / ___ \ | | " -ForegroundColor Yellow
    Write-Host "      |_|\_\___|\__, |_|\_\|_|_| |_|\__, /_/   \_\___|" -ForegroundColor Cyan
    Write-Host "               |___/                |___/              " -ForegroundColor Cyan
    Write-Host ""
    Write-Centered "LOCAL AI GATEWAY - WINDOWS INSTALLER" "White"
    Write-Centered "Encrypted keys. One endpoint. Automatic fallback." "DarkGray"
    Write-Host ""
    Write-Rule "DarkCyan"
    Write-Host ""
}

function Remove-TempDirectory {
    if (Test-Path $TempDir) {
        Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

try {
    Write-Banner
    Write-Status "info" "Starting the premium Windows installation experience"

    Write-Step 1 6 "Detect Windows environment"
    $osVersion = [Environment]::OSVersion.Version
    $architecture = $env:PROCESSOR_ARCHITECTURE
    if ($osVersion.Major -lt 10) {
        throw "KeyKing requires Windows 10 or later."
    }
    Show-ProgressBar "Inspecting system"
    Write-Status "ok" "Windows $($osVersion.Major).$($osVersion.Minor) detected"
    Write-Status "ok" "Architecture: $architecture"
    Write-Status "ok" "PowerShell: $($PSVersionTable.PSVersion)"
    Write-Status "ok" "User: $env:USERNAME"
    Write-Joke

    Write-Step 2 6 "Prepare secure workspace"
    New-Item -ItemType Directory -Force -Path $TempDir | Out-Null
    New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null
    New-Item -ItemType Directory -Force -Path $CliDir | Out-Null
    Write-Status "ok" "Temporary workspace created"
    Write-Status "ok" "CLI directory ready: $CliDir"

    $configFile = "$ConfigDir\config.json"
    if (-not (Test-Path $configFile)) {
        @{
            proxy_port = 8787
            rate_limit_rpm = 30
            default_model = "gpt-4o"
            fallbacks = @{ openai = "gemini"; gemini = "groq"; groq = "cohere" }
        } | ConvertTo-Json -Depth 4 | Set-Content -Path $configFile -Encoding UTF8
        Write-Status "ok" "Default configuration written"
    } else {
        Write-Status "info" "Existing configuration preserved"
    }

    Write-Step 3 6 "Download latest KeyKing release"
    Write-Status "info" "Querying GitHub Releases"
    $headers = @{ "User-Agent" = "keyking-installer/2.0"; "Accept" = "application/vnd.github+json" }
    $release = Invoke-RestMethod -Uri $ApiUrl -UseBasicParsing -Headers $headers
    $version = $release.tag_name
    Write-Status "ok" "Found release $version"

    # Search for setup.exe installer first, then portable zip, then raw .exe
    $selectedAsset = $null
    $allAssets = @($release.assets)

    foreach ($a in $allAssets) {
        $n = [string]$a.name
        if ($n -match "setup\.exe$" -and $n -match "(x64|amd64)") {
            $selectedAsset = $a
            break
        }
    }
    if (-not $selectedAsset) {
        foreach ($a in $allAssets) {
            $n = [string]$a.name
            if ($n -match "setup\.exe$") {
                $selectedAsset = $a
                break
            }
        }
    }
    if (-not $selectedAsset) {
        foreach ($a in $allAssets) {
            $n = [string]$a.name
            if ($n -match "windows.*(x64|amd64).*\.zip$") {
                $selectedAsset = $a
                break
            }
        }
    }
    if (-not $selectedAsset) {
        foreach ($a in $allAssets) {
            $n = [string]$a.name
            if ($n -match "\.zip$" -and $n -notmatch "darwin|linux|macos") {
                $selectedAsset = $a
                break
            }
        }
    }
    if (-not $selectedAsset) {
        foreach ($a in $allAssets) {
            $n = [string]$a.name
            if ($n -match "\.exe$" -and $n -notmatch "debug") {
                $selectedAsset = $a
                break
            }
        }
    }

    if (-not $selectedAsset) { throw "No Windows installer or package was found in release $version." }

    $assetName = [string]$selectedAsset.name
    $assetUrl = [string]$selectedAsset.browser_download_url

    Write-Status "info" "Asset: $assetName"
    Write-Joke
    $installerFile = "$TempDir\$assetName"
    Invoke-WebRequest -Uri $assetUrl -OutFile $installerFile -UseBasicParsing -Headers $headers
    if (-not (Test-Path $installerFile)) { throw "The release download did not produce a file." }
    $sizeMb = [Math]::Round((Get-Item $installerFile).Length / 1MB, 2)
    Write-Status "ok" "Downloaded $sizeMb MB"

    Write-Step 4 6 "Install desktop application"
    $appExe = $null

    if ($assetName -match "\.zip$") {
        Write-Status "info" "Extracting portable Windows archive..."
        $extractDir = "$TempDir\extracted"
        Expand-Archive -Path $installerFile -DestinationPath $extractDir -Force
        $foundExe = Get-ChildItem -Path $extractDir -Filter "*.exe" -Recurse | Select-Object -First 1
        if ($foundExe) {
            $destExe = "$CliDir\keyking-desktop.exe"
            Copy-Item -Path $foundExe.FullName -Destination $destExe -Force
            $appExe = $destExe
            Write-Status "ok" "Installed KeyKing Desktop binary: $destExe"
        }
    } else {
        Write-Status "info" "Starting installer; Windows may show a UAC prompt"
        $process = Start-Process -FilePath $installerFile -ArgumentList "/S" -Wait -PassThru
        if ($process.ExitCode -ne 0) {
            Write-Status "warn" "Installer returned exit code $($process.ExitCode)"
        } else {
            Write-Status "ok" "Desktop application installed"
        }
    }
    Show-ProgressBar "Waiting for registration" 18

    Write-Step 5 6 "Register CLI integrations"
    $possiblePaths = @(
        "$CliDir\keyking-desktop.exe",
        "$CliDir\keyking.exe",
        "$env:LOCALAPPDATA\$Product\Key King.exe",
        "$env:LOCALAPPDATA\Key King\Key King.exe",
        "$env:LOCALAPPDATA\Programs\$Product\Key King.exe",
        "$env:LOCALAPPDATA\Programs\Key King\Key King.exe",
        "$env:PROGRAMFILES\$Product\Key King.exe",
        "$env:PROGRAMFILES\Key King\Key King.exe",
        "${env:PROGRAMFILES(X86)}\$Product\Key King.exe",
        "${env:PROGRAMFILES(X86)}\Key King\Key King.exe",
        "$env:LOCALAPPDATA\keyking\keyking.exe",
        "$env:PROGRAMFILES\keyking\keyking.exe"
    )

    if (-not $appExe -or -not (Test-Path $appExe)) {
        for ($attempt = 1; $attempt -le 8; $attempt++) {
            $appExe = $possiblePaths | Where-Object { Test-Path $_ } | Select-Object -First 1
            if ($appExe) { break }
            Write-Host ("`r  Searching for desktop app... {0}/8" -f $attempt) -NoNewline -ForegroundColor Yellow
            Start-Sleep -Seconds 2
        }
        Write-Host ""
    }

    # Ensure keyking-desktop.exe exists in CliDir for keyking dev command
    if ($appExe -and (Test-Path $appExe)) {
        $cliDesktopExe = "$CliDir\keyking-desktop.exe"
        if ($appExe -ne $cliDesktopExe) {
            Copy-Item -Path $appExe -Destination $cliDesktopExe -Force -ErrorAction SilentlyContinue
        }
    }

    $keykingShim = "$CliDir\keyking.cmd"
    $keykingPs1 = "$CliDir\keyking.ps1"
    $keykingScript = "$CliDir\keyking"
    
    # Download standalone keyking Node CLI script
    try {
        Invoke-WebRequest -Uri "https://keyking.ledgion.in/keyking" -OutFile $keykingScript -UseBasicParsing
    } catch {}

    @'
@echo off
node "%~dp0keyking" %*
'@ | Set-Content -Path $keykingShim -Encoding ASCII

    @'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
& node "$scriptDir/keyking" @args
exit $LASTEXITCODE
'@ | Set-Content -Path $keykingPs1 -Encoding ASCII
    Write-Status "ok" "Created keyking workspace CLI hub"

    # Claude wrappers
    $claudeCmd = "$CliDir\keyking-claude.cmd"
    @'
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
'@ | Set-Content -Path $claudeCmd -Encoding ASCII

    $claudePs1 = "$CliDir\keyking-claude.ps1"
    @'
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
'@ | Set-Content -Path $claudePs1 -Encoding ASCII
    Write-Status "ok" "Created keyking-claude command"

    # Aider wrappers
    $aiderCmd = "$CliDir\keyking-aider.cmd"
    @'
@echo off
setlocal
where aider >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo Aider CLI was not found.
    echo Install it with: pip install aider-chat
    exit /b 1
)
if "%OPENAI_API_KEY%"=="" set OPENAI_API_KEY=kk-zero-config
if "%OPENAI_BASE_URL%"=="" set OPENAI_BASE_URL=http://127.0.0.1:8787/v1
echo [KeyKing] Routing Aider through the local gateway...
aider --openai-api-base %OPENAI_BASE_URL% --openai-api-key %OPENAI_API_KEY% %*
set EXIT_CODE=%ERRORLEVEL%
endlocal & exit /b %EXIT_CODE%
'@ | Set-Content -Path $aiderCmd -Encoding ASCII

    $aiderPs1 = "$CliDir\keyking-aider.ps1"
    @'
if (-not (Get-Command aider -ErrorAction SilentlyContinue)) {
    Write-Error "Aider CLI not found. Install it first: pip install aider-chat"
    exit 1
}
$env:OPENAI_API_KEY = "kk-zero-config"
$env:OPENAI_BASE_URL = "http://127.0.0.1:8787/v1"
Write-Host "👑 Routing Aider through KeyKing..."
aider --openai-api-base $env:OPENAI_BASE_URL --openai-api-key $env:OPENAI_API_KEY @args
'@ | Set-Content -Path $aiderPs1 -Encoding ASCII
    Write-Status "ok" "Created keyking-aider command"

    # Codex wrappers
    $codexCmd = "$CliDir\keyking-codex.cmd"
    @'
@echo off
setlocal
where codex >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo Codex CLI was not found.
    echo Install it with: npm install -g @openai/codex
    exit /b 1
)
if "%KEYKING_CODEX_API_KEY%"=="" set KEYKING_CODEX_API_KEY=kk-zero-config
if "%KEYKING_CODEX_BASE_URL%"=="" set KEYKING_CODEX_BASE_URL=http://127.0.0.1:8787/v1
set OPENAI_API_KEY=%KEYKING_CODEX_API_KEY%
set CODEX_API_KEY=%KEYKING_CODEX_API_KEY%
set OPENAI_BASE_URL=%KEYKING_CODEX_BASE_URL%
echo [KeyKing] Routing Codex through the local gateway...
codex -c "model='gpt-4o'" -c "model_provider='keyking'" -c "model_providers.keyking={name='KeyKing',base_url='%KEYKING_CODEX_BASE_URL%',env_key='KEYKING_CODEX_API_KEY',wire_api='responses',requires_openai_auth=false,supports_websockets=false}" %*
set EXIT_CODE=%ERRORLEVEL%
endlocal & exit /b %EXIT_CODE%
'@ | Set-Content -Path $codexCmd -Encoding ASCII

    $codexPs1 = "$CliDir\keyking-codex.ps1"
    @'
$ErrorActionPreference = "Stop"
if (-not (Get-Command codex -ErrorAction SilentlyContinue)) {
    Write-Error "Codex CLI not found. Install it first: npm install -g @openai/codex"
    exit 1
}
if (-not $env:KEYKING_CODEX_API_KEY) { $env:KEYKING_CODEX_API_KEY = "kk-zero-config" }
if (-not $env:KEYKING_CODEX_BASE_URL) { $env:KEYKING_CODEX_BASE_URL = "http://127.0.0.1:8787/v1" }
$env:OPENAI_API_KEY = $env:KEYKING_CODEX_API_KEY
$env:CODEX_API_KEY = $env:KEYKING_CODEX_API_KEY
$env:OPENAI_BASE_URL = $env:KEYKING_CODEX_BASE_URL
$providerOverride = "model_providers.keyking={name='KeyKing',base_url='$env:KEYKING_CODEX_BASE_URL',env_key='KEYKING_CODEX_API_KEY',wire_api='responses',requires_openai_auth=false,supports_websockets=false}"
Write-Host "👑 Routing Codex through KeyKing..."
& codex -c "model='gpt-4o'" -c "model_provider='keyking'" -c $providerOverride @args
exit $LASTEXITCODE
'@ | Set-Content -Path $codexPs1 -Encoding ASCII
    Write-Status "ok" "Created keyking-codex command"

    # OpenCode wrappers
    $opencodeCmd = "$CliDir\keyking-opencode.cmd"
    @'
@echo off
setlocal
where opencode >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo OpenCode CLI was not found.
    echo Install it with: npm install -g opencode-ai
    exit /b 1
)
where keyking >nul 2>nul
if %ERRORLEVEL% equ 0 (
    keyking setup-opencode >nul 2>nul
)
if "%KEYKING_OPENCODE_API_KEY%"=="" set KEYKING_OPENCODE_API_KEY=kk-zero-config
if "%KEYKING_OPENCODE_BASE_URL%"=="" set KEYKING_OPENCODE_BASE_URL=http://127.0.0.1:8787/v1
set OPENAI_API_KEY=%KEYKING_OPENCODE_API_KEY%
set OPENAI_BASE_URL=%KEYKING_OPENCODE_BASE_URL%
set ANTHROPIC_API_KEY=%KEYKING_OPENCODE_API_KEY%
set ANTHROPIC_BASE_URL=http://127.0.0.1:8787
set OPENCODE_API_KEY=%KEYKING_OPENCODE_API_KEY%
set OPENCODE_BASE_URL=%KEYKING_OPENCODE_BASE_URL%
echo [KeyKing] Routing OpenCode through KeyKing Gateway (http://127.0.0.1:8787/v1)...
if "%1"=="" (
    opencode -m keyking/claude-3-7-sonnet
) else (
    opencode %*
)
set EXIT_CODE=%ERRORLEVEL%
endlocal & exit /b %EXIT_CODE%
'@ | Set-Content -Path $opencodeCmd -Encoding ASCII

    $opencodePs1 = "$CliDir\keyking-opencode.ps1"
    @'
$ErrorActionPreference = "Stop"
if (-not (Get-Command opencode -ErrorAction SilentlyContinue)) {
    Write-Error "OpenCode CLI not found. Install it first: npm install -g opencode-ai"
    exit 1
}
if (Get-Command keyking -ErrorAction SilentlyContinue) {
    keyking setup-opencode | Out-Null
}
if (-not $env:KEYKING_OPENCODE_API_KEY) { $env:KEYKING_OPENCODE_API_KEY = "kk-zero-config" }
if (-not $env:KEYKING_OPENCODE_BASE_URL) { $env:KEYKING_OPENCODE_BASE_URL = "http://127.0.0.1:8787/v1" }
$env:OPENAI_API_KEY = $env:KEYKING_OPENCODE_API_KEY
$env:OPENAI_BASE_URL = $env:KEYKING_OPENCODE_BASE_URL
$env:ANTHROPIC_API_KEY = $env:KEYKING_OPENCODE_API_KEY
$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:8787"
$env:OPENCODE_API_KEY = $env:KEYKING_OPENCODE_API_KEY
$env:OPENCODE_BASE_URL = $env:KEYKING_OPENCODE_BASE_URL
$hasModel = $args -contains "-m" -or $args -contains "--model"
Write-Host "👑 Routing OpenCode through KeyKing Gateway (http://127.0.0.1:8787/v1)..."
if (-not $hasModel) {
    & opencode -m "keyking/claude-3-7-sonnet" @args
} else {
    & opencode @args
}
exit $LASTEXITCODE
'@ | Set-Content -Path $opencodePs1 -Encoding ASCII
    Write-Status "ok" "Created keyking-opencode command"

    $userPath = [Environment]::GetEnvironmentVariable("PATH", "User")
    $pathEntries = if ($userPath) { $userPath -split ";" | Where-Object { $_ } } else { @() }
    if ($pathEntries -notcontains $CliDir) {
        [Environment]::SetEnvironmentVariable("PATH", (($pathEntries + $CliDir) -join ";"), "User")
        Write-Status "ok" "Added CLI directory to your persistent PATH"
    } else {
        Write-Status "info" "CLI directory is already on PATH"
    }
    if ($env:PATH -notlike "*$CliDir*") { $env:PATH = "$CliDir;$env:PATH" }

    Write-Step 6 6 "Finish and launch"
    Remove-TempDirectory
    Show-ProgressBar "Finalizing installation"

    Write-Host ""
    Write-Rule "Green"
    Write-Host ""
    Write-Centered "INSTALLATION COMPLETE" "Green"
    Write-Centered "KeyKing AI $version is ready." "White"
    Write-Host ""
    Write-Rule "Green"
    Write-Host ""

    Write-Host "  +----------------------------------------------------------+" -ForegroundColor Yellow
    Write-Host "  | QUICK START                                              |" -ForegroundColor Yellow
    Write-Host "  +----------------------------------------------------------+" -ForegroundColor Yellow
    Write-Host "  | Start local gateway : keyking dev                        |" -ForegroundColor Cyan
    Write-Host "  | Workspace hub       : keyking                            |" -ForegroundColor Cyan
    Write-Host "  | Use Claude Code     : keyking-claude                     |" -ForegroundColor Cyan
    Write-Host "  | Use Codex           : keyking-codex                      |" -ForegroundColor Cyan
    Write-Host "  | Use OpenCode        : keyking-opencode                   |" -ForegroundColor Cyan
    Write-Host "  | Use Aider           : keyking-aider                      |" -ForegroundColor Cyan
    Write-Host "  | Local endpoint      : http://127.0.0.1:8787/v1           |" -ForegroundColor Cyan
    Write-Host "  +----------------------------------------------------------+" -ForegroundColor Yellow
    Write-Host ""
    Write-Status "info" "If a command is not found, open a new terminal window"

    if ($appExe -and (Test-Path $appExe)) {
        Start-Process -FilePath $appExe
        Write-Status "ok" "KeyKing AI launched ($appExe)"
    } else {
        Write-Status "info" "Run 'keyking dev' to launch the Desktop App and Local Gateway"
    }

    # Verify proxy readiness
    $proxyOnline = $false
    for ($i = 1; $i -le 12; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:8787/v1/models" -UseBasicParsing -TimeoutSec 1 -ErrorAction SilentlyContinue
            if ($resp.StatusCode -eq 200) { $proxyOnline = $true; break }
        } catch {}
        Start-Sleep -Milliseconds 350
    }

    if ($proxyOnline) {
        Write-Status "ok" "KeyKing Local Proxy is ONLINE at http://127.0.0.1:8787"
    }

    Write-Host ""
    Write-Centered "LONG LIVE THE KING" "Yellow"
    Write-Centered "https://github.com/$Repo" "DarkCyan"
    Write-Host ""
} catch {
    Remove-TempDirectory
    Write-Host ""
    Write-Rule "Red"
    Write-Host ""
    Write-Status "fail" $_.Exception.Message
    Write-Host ""
    Write-Host "  Get help: https://github.com/$Repo/issues" -ForegroundColor Cyan
    Write-Host ""
    exit 1
}

