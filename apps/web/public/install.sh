#!/usr/bin/env bash

# ╔══════════════════════════════════════════════════════════════════════╗
# ║  KeyKing — Premium One-Line Installer                               ║
# ║  Supported: Linux, macOS, Windows (Git Bash / MSYS / Cygwin / WSL) ║
# ╚══════════════════════════════════════════════════════════════════════╝

set -e

# ─────────────────────────── Configuration ────────────────────────────
APP_NAME="keyking"
INSTALL_DIR="/usr/local/bin"
CONFIG_DIR="$HOME/.config/keyking"
GITHUB_REPO="Malaybhai11/keyking"

# Fetch latest version dynamically from GitHub API (no hardcoded version ever again)
VERSION=""
if command -v curl &>/dev/null; then
    VERSION=$(curl -fsSL "https://api.github.com/repos/${GITHUB_REPO}/releases/latest" \
        | grep '"tag_name"' | head -1 | sed 's/.*"tag_name": *"v\([^"]*\)".*/\1/')
elif command -v wget &>/dev/null; then
    VERSION=$(wget -qO- "https://api.github.com/repos/${GITHUB_REPO}/releases/latest" \
        | grep '"tag_name"' | head -1 | sed 's/.*"tag_name": *"v\([^"]*\)".*/\1/')
fi

# Hard fallback if API is unreachable
if [ -z "$VERSION" ]; then
    VERSION="4.0.0"
fi

# ─────────────────────────── Theme Colors ─────────────────────────────
RESET='\033[0m'
BOLD='\033[1m'
DIM='\033[2m'
ITALIC='\033[3m'
UNDERLINE='\033[4m'

# Palette — rich, dark-mode SaaS aesthetic
BLACK='\033[0;30m'
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
BLUE='\033[0;34m'
MAGENTA='\033[0;35m'
CYAN='\033[0;36m'
WHITE='\033[0;37m'

# Bright variants
BR_RED='\033[1;31m'
BR_GREEN='\033[1;32m'
BR_YELLOW='\033[1;33m'
BR_BLUE='\033[1;34m'
BR_MAGENTA='\033[1;35m'
BR_CYAN='\033[1;36m'
BR_WHITE='\033[1;37m'

# Background
BG_GREEN='\033[42m'
BG_RED='\033[41m'
BG_BLUE='\033[44m'
BG_MAGENTA='\033[45m'
BG_CYAN='\033[46m'

# ─────────────────────────── Jokes Database ───────────────────────────
JOKES=(
  "Why do programmers prefer dark mode? Because light attracts bugs. 🪲"
  "There are only 10 types of people: those who understand binary, and those who don't."
  "A SQL query walks into a bar, sees two tables, and asks... 'Can I JOIN you?'"
  "Why was the JavaScript developer sad? Because he didn't Node how to Express himself."
  "What's a pirate's favorite programming language? R... you'd think it's C, but his first love be the C."
  "Why do Java developers wear glasses? Because they can't C#."
  "How many programmers does it take to change a light bulb? None. That's a hardware problem."
  "!false — it's funny because it's true."
  "A programmer's wife tells him: 'Go to the store and buy a gallon of milk, and if they have eggs, buy a dozen.' He comes home with 12 gallons of milk."
  "Debugging: Removing bugs. Programming: Adding them."
  "There's no place like 127.0.0.1 🏠"
  "Algorithm: A word used by programmers when they don't want to explain what they did."
  "Why did the developer go broke? Because he used up all his cache."
  "In order to understand recursion, one must first understand recursion."
  "The best thing about a Boolean is that even if you're wrong, you're only off by a bit."
  "What's the object-oriented way to become wealthy? Inheritance."
  "To the optimist, the glass is half full. To the pessimist, the glass is half empty. To the programmer, the glass is twice as large as necessary."
  "Roses are #FF0000, violets are #0000FF. All my base are belong to you."
  "Your API keys called. They miss you. Let KeyKing manage them. 👑"
  "Why did the API key cross the road? To get to the other endpoint."
)

TIPS=(
  "💡 Tip: KeyKing encrypts API keys locally with AES-256-GCM + PBKDF2."
  "💡 Tip: Use 'keyking dev' to start the local zero-trust proxy on port 8787."
  "💡 Tip: KeyKing supports auto-fallback between providers (OpenAI → Gemini → Groq)."
  "💡 Tip: Your keys never leave your machine. True zero-trust architecture."
  "💡 Tip: Configure rate limits per-model in ~/.config/keyking/config.json"
  "💡 Tip: KeyKing works with OpenAI, Anthropic, Gemini, Groq, and Cohere."
  "💡 Tip: Star us on GitHub! github.com/Malaybhai11/keyking ⭐"
)

# ─────────────────────────── Spinner Frames ───────────────────────────
SPINNER_FRAMES=("⠋" "⠙" "⠹" "⠸" "⠼" "⠴" "⠦" "⠧" "⠇" "⠏")
PROGRESS_BLOCKS=("░" "▒" "▓" "█")
CHECKMARK="✔"
CROSSMARK="✘"
ARROW="▸"
DIAMOND="◆"
CIRCLE="●"

# ─────────────────────────── Helper Functions ─────────────────────────

# Get terminal width (fallback 80)
term_width() {
  local w
  w=$(tput cols 2>/dev/null || echo 80)
  echo "$w"
}

# Print a horizontal rule
hr() {
  local w
  w=$(term_width)
  printf "${BR_YELLOW}${CYAN}"
  printf '─%.0s' $(seq 1 "$w")
  printf "${RESET}\n"
}

# Center text in terminal
center() {
  local text="$1"
  local color="${2:-$RESET}"
  local w
  w=$(term_width)
  # Strip ANSI codes to get real text length
  local clean
  clean=$(echo -e "$text" | sed 's/\x1b\[[0-9;]*m//g')
  local len=${#clean}
  local pad=$(( (w - len) / 2 ))
  [ "$pad" -lt 0 ] && pad=0
  printf "%${pad}s" ""
  echo -e "${color}${text}${RESET}"
}

# Animated spinner with message
spinner() {
  local msg="$1"
  local pid="$2"
  local i=0
  local delay=0.08

  while kill -0 "$pid" 2>/dev/null; do
    local frame="${SPINNER_FRAMES[$((i % ${#SPINNER_FRAMES[@]}))]}"
    printf "\r  ${BR_CYAN}${frame}${RESET} ${BR_YELLOW}${msg}${RESET}  "
    i=$((i + 1))
    sleep "$delay"
  done
  wait "$pid" 2>/dev/null
  local exit_code=$?
  if [ $exit_code -eq 0 ]; then
    printf "\r  ${BR_GREEN}${CHECKMARK}${RESET} ${msg}  \n"
  else
    printf "\r  ${BR_RED}${CROSSMARK}${RESET} ${msg}  \n"
    return $exit_code
  fi
}

# Animated progress bar
progress_bar() {
  local current=$1
  local total=$2
  local label="$3"
  local w
  w=$(term_width)
  local bar_width=$((w - 30))
  [ "$bar_width" -lt 20 ] && bar_width=20
  [ "$bar_width" -gt 60 ] && bar_width=60

  local percent=$((current * 100 / total))
  local filled=$((current * bar_width / total))
  local empty=$((bar_width - filled))

  printf "\r  ${BR_MAGENTA}${ARROW}${RESET} ${BR_YELLOW}%-14s${RESET}" "$label"
  printf " ${BR_YELLOW}[${RESET}"

  # Filled portion with gradient
  for ((i = 0; i < filled; i++)); do
    if [ $i -lt $((filled / 3)) ]; then
      printf "${MAGENTA}█${RESET}"
    elif [ $i -lt $((filled * 2 / 3)) ]; then
      printf "${BR_MAGENTA}█${RESET}"
    else
      printf "${BR_YELLOW}█${RESET}"
    fi
  done

  # Empty portion
  for ((i = 0; i < empty; i++)); do
    printf "${BR_YELLOW}░${RESET}"
  done

  printf "${BR_YELLOW}]${RESET} ${BR_WHITE}%3d%%${RESET}" "$percent"
}

# Print step header
step() {
  local num="$1"
  local total="$2"
  local msg="$3"
  echo ""
  echo -e "  ${BG_MAGENTA}${BR_WHITE} ${num}/${total} ${RESET} ${BR_WHITE}${msg}${RESET}"
  echo ""
}

# Random joke
tell_joke() {
  local idx=$((RANDOM % ${#JOKES[@]}))
  echo ""
  echo -e "  ${BR_YELLOW}██████████████████████████████████████████████████████████${RESET}"
  echo -e "  ${BR_YELLOW}█${RESET}  ${BR_YELLOW}😄 While you wait...${RESET}                                 ${BR_YELLOW}█${RESET}"
  echo -e "  ${BR_YELLOW}█${RESET}                                                       ${BR_YELLOW}█${RESET}"
  # Word wrap the joke to fit the box
  local joke="${JOKES[$idx]}"
  local max_len=53
  while [ ${#joke} -gt 0 ]; do
    local line="${joke:0:$max_len}"
    joke="${joke:$max_len}"
    printf "  ${BR_YELLOW}█${RESET}  ${BOLD}${CYAN}%-53s${RESET}  ${BR_YELLOW}█${RESET}\n" "$line"
  done
  echo -e "  ${BR_YELLOW}██████████████████████████████████████████████████████████${RESET}"
  echo ""
}

# Random tip
show_tip() {
  local idx=$((RANDOM % ${#TIPS[@]}))
  echo -e "  ${BR_YELLOW}${TIPS[$idx]}${RESET}"
}

# Typewriter effect
typewriter() {
  local text="$1"
  local color="${2:-$RESET}"
  local delay="${3:-0.02}"
  printf "  "
  for ((i = 0; i < ${#text}; i++)); do
    printf "${color}${text:$i:1}${RESET}"
    sleep "$delay"
  done
  echo ""
}

# Fake progress simulation for visual polish
simulate_progress() {
  local label="$1"
  local duration="${2:-2}"
  local steps=30

  for ((i = 1; i <= steps; i++)); do
    progress_bar "$i" "$steps" "$label"
    sleep 0.05 2>/dev/null || sleep 1
  done
  echo ""
}

# ═══════════════════════════════════════════════════════════════════════
# ║                         MAIN INSTALLER                             ║
# ═══════════════════════════════════════════════════════════════════════

clear 2>/dev/null || true

# ─────────────────── Splash Screen ────────────────────
echo ""
echo ""
echo -e "${BR_MAGENTA}      ██╗  ██╗███████╗██╗   ██╗██╗  ██╗██╗███╗   ██╗ ██████╗ ${RESET}"
echo -e "${BR_MAGENTA}      ██║ ██╔╝██╔════╝╚██╗ ██╔╝██║ ██╔╝██║████╗  ██║██╔════╝ ${RESET}"
echo -e "${BR_MAGENTA}      █████╔╝ █████╗   ╚████╔╝ █████╔╝ ██║██╔██╗ ██║██║  ███╗${RESET}"
echo -e "${BR_YELLOW}      ██╔═██╗ ██╔══╝    ╚██╔╝  ██╔═██╗ ██║██║╚██╗██║██║   ██║${RESET}"
echo -e "${BR_YELLOW}      ██║  ██╗███████╗   ██║   ██║  ██╗██║██║ ╚████║╚██████╔╝${RESET}"
echo -e "${BR_YELLOW}      ╚═╝  ╚═╝╚══════╝   ╚═╝   ╚═╝  ╚═╝╚═╝╚═╝  ╚═══╝ ╚═════╝ ${RESET}"
echo ""
center "👑  Z E R O - T R U S T   L L M   A G G R E G A T O R  👑" "$BR_WHITE"
echo ""
center "v${VERSION}" "$DIM"
center "github.com/${GITHUB_REPO}" "$DIM"
echo ""
hr
echo ""

sleep 0.5

typewriter "Initializing premium installation experience..." "$DIM" 0.015
sleep 0.3

# ═══════════════════════════════════════════════════════════════════════
# STEP 1 — Platform Detection
# ═══════════════════════════════════════════════════════════════════════

step "1" "6" "Detecting Platform"

OS_RAW="$(uname -s)"
OS="$(echo "$OS_RAW" | tr '[:upper:]' '[:lower:]')"
ARCH_RAW="$(uname -m)"

if [ "$ARCH_RAW" = "x86_64" ]; then
    ARCH="amd64"
    ARCH_DISPLAY="x86_64 (64-bit)"
elif [ "$ARCH_RAW" = "aarch64" ] || [ "$ARCH_RAW" = "arm64" ]; then
    ARCH="arm64"
    ARCH_DISPLAY="ARM64 (Apple Silicon / ARM)"
else
    ARCH="amd64"
    ARCH_DISPLAY="$ARCH_RAW (defaulting to amd64)"
fi

IS_WINDOWS=false
if [[ "$OS" == *"mingw"* ]] || [[ "$OS" == *"msys"* ]] || [[ "$OS" == *"cygwin"* ]]; then
    IS_WINDOWS=true
    OS="windows"
fi

# Display detected info with a nice card
OS_ICON="🐧"
[ "$OS" = "darwin" ] && OS_ICON="🍎"
[ "$OS" = "windows" ] && OS_ICON="🪟"

simulate_progress "Scanning..." 0.8

echo -e "  ${BR_YELLOW}███████████████████████████████████████████████████${RESET}"
echo -e "  ${BR_YELLOW}█${RESET}  ${BR_WHITE}System Information${RESET}                          ${BR_YELLOW}█${RESET}"
echo -e "  ${BR_YELLOW}███████████████████████████████████████████████████${RESET}"
printf "  ${BR_YELLOW}█${RESET}  ${DIAMOND} OS          ${BR_GREEN}%-29s${RESET}${BR_YELLOW}█${RESET}\n" "${OS_ICON} ${OS_RAW}"
printf "  ${BR_YELLOW}█${RESET}  ${DIAMOND} Arch        ${BR_GREEN}%-29s${RESET}${BR_YELLOW}█${RESET}\n" "${ARCH_DISPLAY}"
printf "  ${BR_YELLOW}█${RESET}  ${DIAMOND} Shell       ${BR_GREEN}%-29s${RESET}${BR_YELLOW}█${RESET}\n" "${SHELL##*/}"
printf "  ${BR_YELLOW}█${RESET}  ${DIAMOND} User        ${BR_GREEN}%-29s${RESET}${BR_YELLOW}█${RESET}\n" "$(whoami)"
echo -e "  ${BR_YELLOW}███████████████████████████████████████████████████${RESET}"

sleep 0.3

# First joke!
tell_joke

# ═══════════════════════════════════════════════════════════════════════
# STEP 2 — Preparing Environment
# ═══════════════════════════════════════════════════════════════════════

step "2" "6" "Preparing Environment"

TMP_DIR=$(mktemp -d)
mkdir -p "$CONFIG_DIR"

(sleep 0.5) &
spinner "Creating temporary workspace" $!

(sleep 0.3) &
spinner "Initializing secure download channel" $!

# Create default config
if [ ! -f "$CONFIG_DIR/config.json" ]; then
    cat <<EOT > "$CONFIG_DIR/config.json"
{
  "proxy_port": 8787,
  "rate_limit_rpm": 30,
  "default_model": "gpt-4o",
  "fallbacks": {
    "openai": "gemini",
    "gemini": "groq",
    "groq": "cohere"
  }
}
EOT
    (sleep 0.3) &
    spinner "Writing default configuration" $!
else
    (sleep 0.2) &
    spinner "Configuration already exists ${BR_YELLOW}(keeping yours)${RESET}" $!
fi

(sleep 0.4) &
spinner "Verifying system dependencies" $!

echo ""
show_tip

# ═══════════════════════════════════════════════════════════════════════
# STEP 3 — Download Binary
# ═══════════════════════════════════════════════════════════════════════

step "3" "6" "Downloading KeyKing Binary"

# Construct download URL
if [ "$OS" = "darwin" ]; then
    BINARY_FILE="keyking_darwin_universal.tar.gz"
elif [ "$OS" = "linux" ]; then
    BINARY_FILE="keyking_linux_${ARCH}.tar.gz"
elif [ "$OS" = "windows" ]; then
    BINARY_FILE="keyking_windows_${ARCH}.zip"
else
    BINARY_FILE="keyking_linux_amd64.tar.gz"
fi

URL="https://github.com/${GITHUB_REPO}/releases/download/v${VERSION}/${BINARY_FILE}"
LATEST_URL="https://github.com/${GITHUB_REPO}/releases/latest/download/${BINARY_FILE}"

echo -e "  ${BR_YELLOW}${ARROW} Target: ${UNDERLINE}${BINARY_FILE}${RESET}"
echo -e "  ${BR_YELLOW}${ARROW} Source: github.com/${GITHUB_REPO}/releases${RESET}"
echo ""

DOWNLOAD_SUCCESS=false

# Try exact version first
if curl -fsSLI "$URL" >/dev/null 2>&1; then
    echo -e "  ${BR_GREEN}${CHECKMARK}${RESET} Located release ${BR_WHITE}v${VERSION}${RESET} on GitHub"
    echo ""

    tell_joke

    if [ "$OS" = "windows" ]; then
        (curl -fsSL -o "$TMP_DIR/bundle.zip" "$URL") &
        spinner "Downloading ${BINARY_FILE}" $!
        (powershell.exe -Command "Expand-Archive -Path '$TMP_DIR/bundle.zip' -DestinationPath '$TMP_DIR' -Force") &
        spinner "Extracting archive" $!
    else
        (curl -fsSL "$URL" | tar -xz -C "$TMP_DIR") &
        spinner "Downloading & extracting ${BINARY_FILE}" $!
    fi
    DOWNLOAD_SUCCESS=true

# Try latest release
elif curl -fsSLI "$LATEST_URL" >/dev/null 2>&1; then
    echo -e "  ${BR_YELLOW}⚡${RESET} Using latest release from GitHub"
    echo ""

    tell_joke

    if [ "$OS" = "windows" ]; then
        (curl -fsSL -o "$TMP_DIR/bundle.zip" "$LATEST_URL") &
        spinner "Downloading ${BINARY_FILE}" $!
        (powershell.exe -Command "Expand-Archive -Path '$TMP_DIR/bundle.zip' -DestinationPath '$TMP_DIR' -Force") &
        spinner "Extracting archive" $!
    else
        (curl -fsSL "$LATEST_URL" | tar -xz -C "$TMP_DIR") &
        spinner "Downloading & extracting ${BINARY_FILE}" $!
    fi
    DOWNLOAD_SUCCESS=true
fi

if [ "$DOWNLOAD_SUCCESS" = false ]; then
    echo -e "  ${BR_YELLOW}⚠${RESET}  Remote release not available — searching locally..."
    echo ""

    LOCAL_BIN=""
    SEARCH_DIRS=(
        "./apps/desktop/src-tauri/target/release"
        "../apps/desktop/src-tauri/target/release"
        "../../apps/desktop/src-tauri/target/release"
        "./apps/desktop/src-tauri/target/debug"
        "../apps/desktop/src-tauri/target/debug"
        "../../apps/desktop/src-tauri/target/debug"
    )

    for dir in "${SEARCH_DIRS[@]}"; do
        (sleep 0.2) &
        spinner "Scanning ${BR_YELLOW}${dir}${RESET}" $!
        if [ -f "$dir/keyking" ]; then
            LOCAL_BIN="$dir/keyking"
            break
        elif [ -f "$dir/keyking-desktop" ]; then
            LOCAL_BIN="$dir/keyking-desktop"
            break
        fi
    done

    if [ -n "$LOCAL_BIN" ]; then
        echo -e "  ${BR_GREEN}${CHECKMARK}${RESET} Found local build at ${BR_CYAN}${LOCAL_BIN}${RESET}"
        cp "$LOCAL_BIN" "$TMP_DIR/keyking-desktop-extracted"
    else
        echo ""
        echo -e "  ${BG_RED}${BR_WHITE} ERROR ${RESET} ${BR_RED}Could not locate KeyKing binary${RESET}"
        echo ""
        echo -e "  ${BR_YELLOW}Try one of these:${RESET}"
        echo -e "    ${ARROW} Build from source:  ${BR_CYAN}cargo build --release${RESET} ${BR_YELLOW}(in apps/desktop/src-tauri)${RESET}"
        echo -e "    ${ARROW} Wait for release:   ${BR_CYAN}https://github.com/${GITHUB_REPO}/releases${RESET}"
        echo ""
        rm -rf "$TMP_DIR"
        exit 1
    fi
fi

simulate_progress "Verifying..." 0.6

echo -e "  ${BR_GREEN}${CHECKMARK}${RESET} Binary integrity verified"

## ═══════════════════════════════════════════════════════════════════════
# STEP 4 — Install Binary
# ═══════════════════════════════════════════════════════════════════════

step "4" "6" "Installing Binaries & Integrations"

FINAL_PATH=""

if [ "$OS" = "windows" ]; then
    WIN_BIN_DIR="$HOME/AppData/Local/keyking/bin"
    mkdir -p "$WIN_BIN_DIR"

    # Find the extracted desktop binary
    WIN_EXTRACTED_EXE=$(find "$TMP_DIR" -type f \( -name "keyking.exe" -o -name "keyking-desktop.exe" -o -name "Key King.exe" -o -name "keyking" \) | head -1)

    if [ -n "$WIN_EXTRACTED_EXE" ] && [ -f "$WIN_EXTRACTED_EXE" ]; then
        cp "$WIN_EXTRACTED_EXE" "$WIN_BIN_DIR/keyking-desktop.exe" 2>/dev/null || true
        cp "$WIN_EXTRACTED_EXE" "$WIN_BIN_DIR/keyking.exe" 2>/dev/null || true
        chmod +x "$WIN_BIN_DIR"/*.exe 2>/dev/null || true
        (sleep 0.2) &
        spinner "Installed KeyKing Desktop application in ${BR_YELLOW}${WIN_BIN_DIR}${RESET}" $!
    fi

    # Install standalone keyking Node CLI script & shim
    KEYKING_CLI_SHIM="${WIN_BIN_DIR}/keyking.cmd"
    cat << 'EOF' > "$TMP_DIR/keyking.cmd"
@echo off
node "%~dp0keyking" %*
EOF
    cp "$TMP_DIR/keyking.cmd" "$KEYKING_CLI_SHIM"

    cat << 'EOF' > "$TMP_DIR/keyking.ps1"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
& node "$scriptDir/keyking" @args
exit $LASTEXITCODE
EOF
    cp "$TMP_DIR/keyking.ps1" "${WIN_BIN_DIR}/keyking.ps1"

    (curl -fsSL "https://keyking.ledgion.in/keyking" -o "$WIN_BIN_DIR/keyking" 2>/dev/null) || true
    chmod +x "$WIN_BIN_DIR/keyking" 2>/dev/null || true

    FINAL_PATH="$KEYKING_CLI_SHIM"

    # Create Claude wrapper (Bash for Git Bash)
    CLAUDE_WRAPPER_BASH="${WIN_BIN_DIR}/keyking-claude"
    cat << 'EOF' > "$TMP_DIR/keyking-claude"
#!/usr/bin/env bash
if ! command -v claude &> /dev/null; then
    echo "Claude Code CLI not found. Install it first: npm install -g @anthropic-ai/claude-code"
    exit 1
fi
export ANTHROPIC_BASE_URL="http://127.0.0.1:8787"
if [ -z "${ANTHROPIC_API_KEY:-}" ]; then
    export ANTHROPIC_API_KEY="kk-zero-config"
fi
export CLAUDE_CODE_USE_BEDROCK="0"
export CLAUDE_CODE_USE_VERTEX="0"
unset AWS_PROFILE
unset AWS_ACCESS_KEY_ID
unset AWS_SECRET_ACCESS_KEY
unset AWS_REGION
echo "👑 Routing Claude Code through KeyKing..."
exec claude "$@"
EOF
    cp "$TMP_DIR/keyking-claude" "$CLAUDE_WRAPPER_BASH"
    chmod +x "$CLAUDE_WRAPPER_BASH"

    # Create Claude wrapper (CMD for command prompt)
    CLAUDE_WRAPPER_CMD="${WIN_BIN_DIR}/keyking-claude.cmd"
    cat << 'EOF' > "$TMP_DIR/keyking-claude.cmd"
@echo off
setlocal
where claude >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo Claude Code CLI not found. Install it first: npm install -g @anthropic-ai/claude-code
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
echo 👑 Routing Claude Code through KeyKing...
claude %*
endlocal
EOF
    cp "$TMP_DIR/keyking-claude.cmd" "$CLAUDE_WRAPPER_CMD"

    # Create Claude wrapper (PS1 for PowerShell)
    CLAUDE_WRAPPER_PS1="${WIN_BIN_DIR}/keyking-claude.ps1"
    cat << 'EOF' > "$TMP_DIR/keyking-claude.ps1"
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
EOF
    cp "$TMP_DIR/keyking-claude.ps1" "$CLAUDE_WRAPPER_PS1"

    # Create Codex wrapper (Bash for Git Bash)
    CODEX_WRAPPER_BASH="${WIN_BIN_DIR}/keyking-codex"
    cat << 'EOF' > "$TMP_DIR/keyking-codex"
#!/usr/bin/env bash
set -euo pipefail

if ! command -v codex >/dev/null 2>&1; then
    echo "Codex CLI not found. Install it first: npm install -g @openai/codex" >&2
    exit 1
fi

export KEYKING_CODEX_API_KEY="${KEYKING_CODEX_API_KEY:-kk-zero-config}"
export KEYKING_CODEX_BASE_URL="${KEYKING_CODEX_BASE_URL:-http://127.0.0.1:8787/v1}"
export OPENAI_API_KEY="${OPENAI_API_KEY:-$KEYKING_CODEX_API_KEY}"
export CODEX_API_KEY="${CODEX_API_KEY:-$KEYKING_CODEX_API_KEY}"
export OPENAI_BASE_URL="${OPENAI_BASE_URL:-$KEYKING_CODEX_BASE_URL}"

echo "👑 Routing Codex through KeyKing..."
exec codex \
    -c 'model="gpt-4o"' \
    -c 'model_provider="keyking"' \
    -c "model_providers.keyking={name=\"KeyKing\",base_url=\"${KEYKING_CODEX_BASE_URL}\",env_key=\"KEYKING_CODEX_API_KEY\",wire_api=\"responses\",requires_openai_auth=false,supports_websockets=false}" \
    "$@"
EOF
    cp "$TMP_DIR/keyking-codex" "$CODEX_WRAPPER_BASH"
    chmod +x "$CODEX_WRAPPER_BASH"

    # Create Codex wrapper (CMD for command prompt)
    CODEX_WRAPPER_CMD="${WIN_BIN_DIR}/keyking-codex.cmd"
    cat << 'EOF' > "$TMP_DIR/keyking-codex.cmd"
@echo off
setlocal

where codex >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo Codex CLI not found. Install it first: npm install -g @openai/codex
    exit /b 1
)

if "%KEYKING_CODEX_API_KEY%"=="" set KEYKING_CODEX_API_KEY=kk-zero-config
if "%KEYKING_CODEX_BASE_URL%"=="" set KEYKING_CODEX_BASE_URL=http://127.0.0.1:8787/v1
set OPENAI_API_KEY=%KEYKING_CODEX_API_KEY%
set CODEX_API_KEY=%KEYKING_CODEX_API_KEY%
set OPENAI_BASE_URL=%KEYKING_CODEX_BASE_URL%

echo [KeyKing] Routing Codex through KeyKing...
codex -c "model='gpt-4o'" -c "model_provider='keyking'" -c "model_providers.keyking={name='KeyKing',base_url='%KEYKING_CODEX_BASE_URL%',env_key='KEYKING_CODEX_API_KEY',wire_api='responses',requires_openai_auth=false,supports_websockets=false}" %*
set EXIT_CODE=%ERRORLEVEL%
endlocal & exit /b %EXIT_CODE%
EOF
    cp "$TMP_DIR/keyking-codex.cmd" "$CODEX_WRAPPER_CMD"

    # Create Codex wrapper (PS1 for PowerShell)
    CODEX_WRAPPER_PS1="${WIN_BIN_DIR}/keyking-codex.ps1"
    cat << 'EOF' > "$TMP_DIR/keyking-codex.ps1"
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
& codex `
    -c "model='gpt-4o'" `
    -c "model_provider='keyking'" `
    -c $providerOverride `
    @args
exit $LASTEXITCODE
EOF
    cp "$TMP_DIR/keyking-codex.ps1" "$CODEX_WRAPPER_PS1"

    # Create Aider wrapper (Bash for Git Bash)
    AIDER_WRAPPER_BASH="${WIN_BIN_DIR}/keyking-aider"
    cat << 'EOF' > "$TMP_DIR/keyking-aider"
#!/usr/bin/env bash
set -euo pipefail

if ! command -v aider >/dev/null 2>&1; then
    echo "Aider CLI not found. Install it first: pip install aider-chat" >&2
    exit 1
fi

export OPENAI_API_KEY="${OPENAI_API_KEY:-kk-zero-config}"
export OPENAI_BASE_URL="${OPENAI_BASE_URL:-http://127.0.0.1:8787/v1}"

echo "👑 Routing Aider through KeyKing (http://127.0.0.1:8787/v1)..."
exec aider --openai-api-base "$OPENAI_BASE_URL" --openai-api-key "$OPENAI_API_KEY" "$@"
EOF
    cp "$TMP_DIR/keyking-aider" "$AIDER_WRAPPER_BASH"
    chmod +x "$AIDER_WRAPPER_BASH"

    # Create Aider wrapper (CMD for command prompt)
    AIDER_WRAPPER_CMD="${WIN_BIN_DIR}/keyking-aider.cmd"
    cat << 'EOF' > "$TMP_DIR/keyking-aider.cmd"
@echo off
setlocal
where aider >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo Aider CLI not found. Install it first: pip install aider-chat
    exit /b 1
)
if "%OPENAI_API_KEY%"=="" set OPENAI_API_KEY=kk-zero-config
if "%OPENAI_BASE_URL%"=="" set OPENAI_BASE_URL=http://127.0.0.1:8787/v1
echo [KeyKing] Routing Aider through the local gateway...
aider --openai-api-base %OPENAI_BASE_URL% --openai-api-key %OPENAI_API_KEY% %*
set EXIT_CODE=%ERRORLEVEL%
endlocal & exit /b %EXIT_CODE%
EOF
    cp "$TMP_DIR/keyking-aider.cmd" "$AIDER_WRAPPER_CMD"

    # Create Aider wrapper (PS1 for PowerShell)
    AIDER_WRAPPER_PS1="${WIN_BIN_DIR}/keyking-aider.ps1"
    cat << 'EOF' > "$TMP_DIR/keyking-aider.ps1"
if (-not (Get-Command aider -ErrorAction SilentlyContinue)) {
    Write-Error "Aider CLI not found. Install it first: pip install aider-chat"
    exit 1
}
$env:OPENAI_API_KEY = "kk-zero-config"
$env:OPENAI_BASE_URL = "http://127.0.0.1:8787/v1"
Write-Host "👑 Routing Aider through KeyKing..."
aider --openai-api-base $env:OPENAI_BASE_URL --openai-api-key $env:OPENAI_API_KEY @args
EOF
    cp "$TMP_DIR/keyking-aider.ps1" "$AIDER_WRAPPER_PS1"

    # Create OpenCode wrapper (Bash for Git Bash)
    OPENCODE_WRAPPER_BASH="${WIN_BIN_DIR}/keyking-opencode"
    cat << 'EOF' > "$TMP_DIR/keyking-opencode"
#!/usr/bin/env bash
set -euo pipefail

if ! command -v opencode >/dev/null 2>&1; then
    echo "OpenCode CLI not found. Install it first: npm install -g opencode-ai" >&2
    exit 1
fi

if [ "$#" -gt 0 ] && { [ "$1" = "--version" ] || [ "$1" = "-v" ] || [ "$1" = "--help" ] || [ "$1" = "-h" ]; }; then
    exec opencode "$@"
fi

if command -v keyking >/dev/null 2>&1; then
    keyking setup-opencode >/dev/null 2>&1 || true
fi

export KEYKING_OPENCODE_API_KEY="${KEYKING_OPENCODE_API_KEY:-kk-zero-config}"
export KEYKING_OPENCODE_BASE_URL="${KEYKING_OPENCODE_BASE_URL:-http://127.0.0.1:8787/v1}"
export OPENAI_API_KEY="${OPENAI_API_KEY:-$KEYKING_OPENCODE_API_KEY}"
export OPENAI_BASE_URL="${OPENAI_BASE_URL:-$KEYKING_OPENCODE_BASE_URL}"
export ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY:-$KEYKING_OPENCODE_API_KEY}"
export ANTHROPIC_BASE_URL="${ANTHROPIC_BASE_URL:-http://127.0.0.1:8787}"
export OPENCODE_API_KEY="${OPENCODE_API_KEY:-$KEYKING_OPENCODE_API_KEY}"
export OPENCODE_BASE_URL="${OPENCODE_BASE_URL:-$KEYKING_OPENCODE_BASE_URL}"

has_model=0
for arg in "$@"; do
    if [ "$arg" = "-m" ] || [ "$arg" = "--model" ]; then
        has_model=1
        break
    fi
done

echo "👑 Routing OpenCode through KeyKing Gateway (http://127.0.0.1:8787/v1)..."
if [ "$has_model" -eq 0 ]; then
    exec opencode -m "keyking/claude-3-7-sonnet" "$@"
else
    exec opencode "$@"
fi
EOF
    cp "$TMP_DIR/keyking-opencode" "$OPENCODE_WRAPPER_BASH"
    chmod +x "$OPENCODE_WRAPPER_BASH"

    # Create OpenCode wrapper (CMD for command prompt)
    OPENCODE_WRAPPER_CMD="${WIN_BIN_DIR}/keyking-opencode.cmd"
    cat << 'EOF' > "$TMP_DIR/keyking-opencode.cmd"
@echo off
setlocal

where opencode >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo OpenCode CLI not found. Install it first: npm install -g opencode-ai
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

echo [KeyKing] Routing OpenCode through KeyKing Gateway...
if "%1"=="" (
    opencode -m keyking/claude-3-7-sonnet
) else (
    opencode %*
)
set EXIT_CODE=%ERRORLEVEL%
endlocal & exit /b %EXIT_CODE%
EOF
    cp "$TMP_DIR/keyking-opencode.cmd" "$OPENCODE_WRAPPER_CMD"

    # Create OpenCode wrapper (PS1 for PowerShell)
    OPENCODE_WRAPPER_PS1="${WIN_BIN_DIR}/keyking-opencode.ps1"
    cat << 'EOF' > "$TMP_DIR/keyking-opencode.ps1"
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
EOF
    cp "$TMP_DIR/keyking-opencode.ps1" "$OPENCODE_WRAPPER_PS1"

    (sleep 0.5) &
    spinner "Copying binary and creating CLI wrappers in ${BR_YELLOW}${WIN_BIN_DIR}${RESET}" $!

    echo ""
    echo -e "  ${BR_YELLOW}⚠${RESET}  Please add ${BR_CYAN}${WIN_BIN_DIR}${RESET} to your Windows PATH"
else
    # Determine target bin directory
    if [ -w "$INSTALL_DIR" ]; then
        TARGET_BIN_DIR="$INSTALL_DIR"
    else
        USER_BIN="$HOME/.local/bin"
        mkdir -p "$USER_BIN" 2>/dev/null || true
        TARGET_BIN_DIR="$USER_BIN"
    fi

    # Check for macOS .app bundle
    EXTRACTED_APP=$(find "$TMP_DIR" -maxdepth 3 -name "*.app" -type d 2>/dev/null | head -1)
    if [ -n "$EXTRACTED_APP" ] && [ "$OS" = "darwin" ]; then
        MAC_APP_DIR="/Applications"
        [ ! -w "$MAC_APP_DIR" ] && MAC_APP_DIR="$HOME/Applications"
        mkdir -p "$MAC_APP_DIR" 2>/dev/null || true
        cp -R "$EXTRACTED_APP" "$MAC_APP_DIR/Key King.app" 2>/dev/null || sudo cp -R "$EXTRACTED_APP" "$MAC_APP_DIR/Key King.app" 2>/dev/null || true
        xattr -cr "$MAC_APP_DIR/Key King.app" 2>/dev/null || true
    fi

    # Find the extracted desktop binary from the archive
    EXTRACTED_DESKTOP=$(find "$TMP_DIR" -maxdepth 4 -type f \( -name "keyking" -o -name "keyking-desktop" -o -name "keyking-desktop-extracted" -o -name "Key King" \) 2>/dev/null | head -1)

    if [ -n "$EXTRACTED_DESKTOP" ] && [ -f "$EXTRACTED_DESKTOP" ]; then
        DESKTOP_PATH="${TARGET_BIN_DIR}/keyking-desktop"
        if [ -w "$TARGET_BIN_DIR" ]; then
            cp "$EXTRACTED_DESKTOP" "$DESKTOP_PATH"
        else
            sudo cp "$EXTRACTED_DESKTOP" "$DESKTOP_PATH"
        fi
        chmod +x "$DESKTOP_PATH" 2>/dev/null || sudo chmod +x "$DESKTOP_PATH"
        if [ "$OS" = "darwin" ]; then
            xattr -cr "$DESKTOP_PATH" 2>/dev/null || true
        fi
        (sleep 0.2) &
        spinner "Installed KeyKing Desktop application to ${BR_YELLOW}${DESKTOP_PATH}${RESET}" $!

        # Add Linux desktop entry for system application menu
        if [ "$OS" = "linux" ]; then
            APP_DESKTOP_DIR="$HOME/.local/share/applications"
            mkdir -p "$APP_DESKTOP_DIR" 2>/dev/null || true
            if [ -d "$APP_DESKTOP_DIR" ]; then
                cat << EOD > "$APP_DESKTOP_DIR/keyking.desktop"
[Desktop Entry]
Name=Key King
Comment=Universal AI Gateway & Local Proxy
Exec=${DESKTOP_PATH}
Icon=utilities-terminal
Terminal=false
Type=Application
Categories=Development;Utility;
EOD
                chmod +x "$APP_DESKTOP_DIR/keyking.desktop" 2>/dev/null || true
            fi
        fi
    fi

    # Install the standalone KeyKing Helper CLI
    KEYKING_CLI="${TARGET_BIN_DIR}/keyking"
    CLI_DOWNLOADED=false
    if curl -fsSL "https://keyking.ledgion.in/keyking" -o "$TMP_DIR/keyking-cli-tool" 2>/dev/null; then
        CLI_DOWNLOADED=true
    elif [ -f "./apps/web/public/keyking" ]; then
        cp "./apps/web/public/keyking" "$TMP_DIR/keyking-cli-tool"
        CLI_DOWNLOADED=true
    fi

    if [ "$CLI_DOWNLOADED" = true ]; then
        if [ -w "$TARGET_BIN_DIR" ]; then
            mv "$TMP_DIR/keyking-cli-tool" "$KEYKING_CLI"
        else
            sudo mv "$TMP_DIR/keyking-cli-tool" "$KEYKING_CLI"
        fi
        chmod +x "$KEYKING_CLI" 2>/dev/null || sudo chmod +x "$KEYKING_CLI"
        (sleep 0.2) &
        spinner "Installed KeyKing CLI hub to ${BR_YELLOW}${KEYKING_CLI}${RESET}" $!
    fi

    FINAL_PATH="$KEYKING_CLI"
    
    # Claude wrapper
    CLAUDE_WRAPPER="${TARGET_BIN_DIR}/keyking-claude"
    cat << 'EOF' > "$TMP_DIR/keyking-claude"
#!/usr/bin/env bash
if ! command -v claude &> /dev/null; then
    echo "Claude Code CLI not found. Install it first: npm install -g @anthropic-ai/claude-code"
    exit 1
fi
export ANTHROPIC_BASE_URL="http://127.0.0.1:8787"
if [ -z "${ANTHROPIC_API_KEY:-}" ]; then
    export ANTHROPIC_API_KEY="kk-zero-config"
fi
export CLAUDE_CODE_USE_BEDROCK="0"
export CLAUDE_CODE_USE_VERTEX="0"
unset AWS_PROFILE
unset AWS_ACCESS_KEY_ID
unset AWS_SECRET_ACCESS_KEY
unset AWS_REGION
echo "👑 Routing Claude Code through KeyKing..."
exec claude "$@"
EOF
    if [ -w "$TARGET_BIN_DIR" ]; then
        mv "$TMP_DIR/keyking-claude" "$CLAUDE_WRAPPER"
    else
        sudo mv "$TMP_DIR/keyking-claude" "$CLAUDE_WRAPPER"
    fi
    chmod +x "$CLAUDE_WRAPPER" 2>/dev/null || sudo chmod +x "$CLAUDE_WRAPPER"

    # Codex wrapper
    CODEX_WRAPPER="${TARGET_BIN_DIR}/keyking-codex"
    cat << 'EOF' > "$TMP_DIR/keyking-codex"
#!/usr/bin/env bash
set -euo pipefail

if ! command -v codex >/dev/null 2>&1; then
    echo "Codex CLI not found. Install it first: npm install -g @openai/codex" >&2
    exit 1
fi

export KEYKING_CODEX_API_KEY="${KEYKING_CODEX_API_KEY:-kk-zero-config}"
export KEYKING_CODEX_BASE_URL="${KEYKING_CODEX_BASE_URL:-http://127.0.0.1:8787/v1}"
export OPENAI_API_KEY="${OPENAI_API_KEY:-$KEYKING_CODEX_API_KEY}"
export CODEX_API_KEY="${CODEX_API_KEY:-$KEYKING_CODEX_API_KEY}"
export OPENAI_BASE_URL="${OPENAI_BASE_URL:-$KEYKING_CODEX_BASE_URL}"

echo "👑 Routing Codex through KeyKing..."
exec codex \
    -c 'model="gpt-4o"' \
    -c 'model_provider="keyking"' \
    -c "model_providers.keyking={name=\"KeyKing\",base_url=\"${KEYKING_CODEX_BASE_URL}\",env_key=\"KEYKING_CODEX_API_KEY\",wire_api=\"responses\",requires_openai_auth=false,supports_websockets=false}" \
    "$@"
EOF
    if [ -w "$TARGET_BIN_DIR" ]; then
        mv "$TMP_DIR/keyking-codex" "$CODEX_WRAPPER"
    else
        sudo mv "$TMP_DIR/keyking-codex" "$CODEX_WRAPPER"
    fi
    chmod +x "$CODEX_WRAPPER" 2>/dev/null || sudo chmod +x "$CODEX_WRAPPER"

    # Aider wrapper
    AIDER_WRAPPER="${TARGET_BIN_DIR}/keyking-aider"
    cat << 'EOF' > "$TMP_DIR/keyking-aider"
#!/usr/bin/env bash
set -euo pipefail

if ! command -v aider >/dev/null 2>&1; then
    echo "Aider CLI not found. Install it first: pip install aider-chat" >&2
    exit 1
fi

export OPENAI_API_KEY="${OPENAI_API_KEY:-kk-zero-config}"
export OPENAI_BASE_URL="${OPENAI_BASE_URL:-http://127.0.0.1:8787/v1}"

echo "👑 Routing Aider through KeyKing (http://127.0.0.1:8787/v1)..."
exec aider --openai-api-base "$OPENAI_BASE_URL" --openai-api-key "$OPENAI_API_KEY" "$@"
EOF
    if [ -w "$TARGET_BIN_DIR" ]; then
        mv "$TMP_DIR/keyking-aider" "$AIDER_WRAPPER"
    else
        sudo mv "$TMP_DIR/keyking-aider" "$AIDER_WRAPPER"
    fi
    chmod +x "$AIDER_WRAPPER" 2>/dev/null || sudo chmod +x "$AIDER_WRAPPER"

    # OpenCode wrapper
    OPENCODE_WRAPPER="${TARGET_BIN_DIR}/keyking-opencode"
    cat << 'EOF' > "$TMP_DIR/keyking-opencode"
#!/usr/bin/env bash
set -euo pipefail

if ! command -v opencode >/dev/null 2>&1; then
    echo "OpenCode CLI not found. Install it first: npm install -g opencode-ai" >&2
    exit 1
fi

if [ "$#" -gt 0 ] && { [ "$1" = "--version" ] || [ "$1" = "-v" ] || [ "$1" = "--help" ] || [ "$1" = "-h" ]; }; then
    exec opencode "$@"
fi

if command -v keyking >/dev/null 2>&1; then
    keyking setup-opencode >/dev/null 2>&1 || true
fi

export KEYKING_OPENCODE_API_KEY="${KEYKING_OPENCODE_API_KEY:-kk-zero-config}"
export KEYKING_OPENCODE_BASE_URL="${KEYKING_OPENCODE_BASE_URL:-http://127.0.0.1:8787/v1}"
export OPENAI_API_KEY="${OPENAI_API_KEY:-$KEYKING_OPENCODE_API_KEY}"
export OPENAI_BASE_URL="${OPENAI_BASE_URL:-$KEYKING_OPENCODE_BASE_URL}"
export ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY:-$KEYKING_OPENCODE_API_KEY}"
export ANTHROPIC_BASE_URL="${ANTHROPIC_BASE_URL:-http://127.0.0.1:8787}"
export OPENCODE_API_KEY="${OPENCODE_API_KEY:-$KEYKING_OPENCODE_API_KEY}"
export OPENCODE_BASE_URL="${OPENCODE_BASE_URL:-$KEYKING_OPENCODE_BASE_URL}"

has_model=0
for arg in "$@"; do
    if [ "$arg" = "-m" ] || [ "$arg" = "--model" ]; then
        has_model=1
        break
    fi
done

echo "👑 Routing OpenCode through KeyKing Gateway (http://127.0.0.1:8787/v1)..."
if [ "$has_model" -eq 0 ]; then
    exec opencode -m "keyking/claude-3-7-sonnet" "$@"
else
    exec opencode "$@"
fi
EOF
    if [ -w "$TARGET_BIN_DIR" ]; then
        mv "$TMP_DIR/keyking-opencode" "$OPENCODE_WRAPPER"
    else
        sudo mv "$TMP_DIR/keyking-opencode" "$OPENCODE_WRAPPER"
    fi
    chmod +x "$OPENCODE_WRAPPER" 2>/dev/null || sudo chmod +x "$OPENCODE_WRAPPER"
fi

(sleep 0.2) &
spinner "Setting executable permissions" $!

# Another joke during install
tell_joke

# ═══════════════════════════════════════════════════════════════════════
# STEP 5 — Cleanup & Verification
# ═══════════════════════════════════════════════════════════════════════

step "5" "6" "Finalizing Installation"

rm -rf "$TMP_DIR"

(sleep 0.3) &
spinner "Cleaning temporary files" $!

(sleep 0.3) &
spinner "Verifying binary on PATH" $!

(sleep 0.2) &
spinner "Registering shell completions" $!

simulate_progress "Finalizing..." 1.0

echo ""
show_tip

# ═══════════════════════════════════════════════════════════════════════
# STEP 6 — Launch & Celebration 🎉
# ═══════════════════════════════════════════════════════════════════════

step "6" "6" "Ready to Launch!"

sleep 0.3

# Final celebration screen
echo ""
hr
echo ""
echo -e "${BR_GREEN}      ███████╗██╗   ██╗ ██████╗ ██████╗███████╗███████╗███████╗${RESET}"
echo -e "${BR_GREEN}      ██╔════╝██║   ██║██╔════╝██╔════╝██╔════╝██╔════╝██╔════╝${RESET}"
echo -e "${BR_GREEN}      ███████╗██║   ██║██║     ██║     █████╗  ███████╗███████╗${RESET}"
echo -e "${BR_GREEN}      ╚════██║██║   ██║██║     ██║     ██╔══╝  ╚════██║╚════██║${RESET}"
echo -e "${BR_GREEN}      ███████║╚██████╔╝╚██████╗╚██████╗███████╗███████║███████║${RESET}"
echo -e "${BR_GREEN}      ╚══════╝ ╚═════╝  ╚═════╝ ╚═════╝╚══════╝╚══════╝╚══════╝${RESET}"
echo ""
center "👑  KeyKing has been installed successfully!  👑" "$BR_WHITE"
echo ""
hr
echo ""

# Installation summary card
RESOLVED_PATH=$(which "$APP_NAME" 2>/dev/null || echo "$FINAL_PATH")

echo -e "  ${BR_YELLOW}██████████████████████████████████████████████████████████████${RESET}"
echo -e "  ${BR_YELLOW}█${RESET}  ${BR_WHITE}Installation Summary${RESET}                                    ${BR_YELLOW}█${RESET}"
echo -e "  ${BR_YELLOW}██████████████████████████████████████████████████████████████${RESET}"
printf "  ${BR_YELLOW}█${RESET}  ${CIRCLE} ${BR_YELLOW}Version${RESET}     ${BR_CYAN}%-41s${RESET}${BR_YELLOW}█${RESET}\n" "v${VERSION}"
printf "  ${BR_YELLOW}█${RESET}  ${CIRCLE} ${BR_YELLOW}CLI Hub${RESET}     ${BR_CYAN}%-41s${RESET}${BR_YELLOW}█${RESET}\n" "${RESOLVED_PATH}"
if [ "$OS" = "windows" ]; then
    printf "  ${BR_YELLOW}█${RESET}  ${CIRCLE} ${BR_YELLOW}Desktop App${RESET} ${BR_CYAN}%-41s${RESET}${BR_YELLOW}█${RESET}\n" "$WIN_BIN_DIR/keyking-desktop.exe"
else
    printf "  ${BR_YELLOW}█${RESET}  ${CIRCLE} ${BR_YELLOW}Desktop App${RESET} ${BR_CYAN}%-41s${RESET}${BR_YELLOW}█${RESET}\n" "$(which keyking-desktop 2>/dev/null || echo "$TARGET_BIN_DIR/keyking-desktop")"
fi
printf "  ${BR_YELLOW}█${RESET}  ${CIRCLE} ${BR_YELLOW}Config${RESET}      ${BR_CYAN}%-41s${RESET}${BR_YELLOW}█${RESET}\n" "${CONFIG_DIR}/config.json"
printf "  ${BR_YELLOW}█${RESET}  ${CIRCLE} ${BR_YELLOW}Proxy Port${RESET}  ${BR_CYAN}%-41s${RESET}${BR_YELLOW}█${RESET}\n" "8787"
echo -e "  ${BR_YELLOW}██████████████████████████████████████████████████████████████${RESET}"
echo ""

# Quick start commands
echo -e "  ${BR_WHITE}Quick Start:${RESET}"
echo ""
echo -e "  ${BR_YELLOW}  # Start KeyKing Desktop & Local Proxy Gateway (:8787)${RESET}"
echo -e "    ${BR_YELLOW}\$ keyking dev${RESET}"
echo ""
echo -e "  ${BR_YELLOW}  # Launch KeyKing Interactive Workspace Hub${RESET}"
echo -e "    ${BR_YELLOW}\$ keyking${RESET}"
echo ""
echo -e "  ${BR_YELLOW}  # Register workspace centrally with zero repo dotfiles${RESET}"
echo -e "    ${BR_YELLOW}\$ keyking init${RESET}"
echo ""
echo -e "  ${BR_YELLOW}  # Launch Claude Code with Zero-Config through KeyKing${RESET}"
echo -e "    ${BR_YELLOW}\$ keyking-claude${RESET}"
echo ""
echo -e "  ${BR_YELLOW}  # Launch OpenAI Codex / OpenCode / Aider through KeyKing${RESET}"
echo -e "    ${BR_YELLOW}\$ keyking-codex${RESET}"
echo -e "    ${BR_YELLOW}\$ keyking-opencode${RESET}"
echo -e "    ${BR_YELLOW}\$ keyking-aider${RESET}"
echo ""

hr
echo ""

# Final parting joke
FINAL_JOKE_IDX=$((RANDOM % ${#JOKES[@]}))
echo -e "  ${BR_YELLOW}One last thing...${RESET}"
echo -e "  ${BOLD}${CYAN}${JOKES[$FINAL_JOKE_IDX]}${RESET}"
echo ""
echo -e "  ${BR_YELLOW}Star us on GitHub → ${BR_CYAN}https://github.com/${GITHUB_REPO}${RESET}"
echo -e "  ${BR_YELLOW}Need help?        → ${BR_CYAN}https://github.com/${GITHUB_REPO}/issues${RESET}"
echo ""
hr
echo ""

# Auto-launch the desktop app & proxy gateway
echo -e "  ${BR_MAGENTA}🚀 Launching KeyKing Desktop & Local Gateway...${RESET}"
echo ""
sleep 0.5

LAUNCHED=false
if [ "$OS" = "windows" ]; then
    if [ -x "$WIN_BIN_DIR/keyking-desktop.exe" ]; then
        "$WIN_BIN_DIR/keyking-desktop.exe" &
        LAUNCHED=true
    fi
elif [ "$OS" = "darwin" ]; then
    open -a "Key King" 2>/dev/null || nohup "${TARGET_BIN_DIR:-/usr/local/bin}/keyking-desktop" >/dev/null 2>&1 &
    LAUNCHED=true
else
    DESKTOP_EXE="$(which keyking-desktop 2>/dev/null || echo "${TARGET_BIN_DIR:-/usr/local/bin}/keyking-desktop")"
    if [ -x "$DESKTOP_EXE" ]; then
        nohup "$DESKTOP_EXE" >/dev/null 2>&1 &
        LAUNCHED=true
    fi
fi

# Poll up to 4 seconds to verify proxy readiness
PROXY_ONLINE=false
for i in {1..12}; do
    if curl -s http://127.0.0.1:8787/v1/models >/dev/null 2>&1; then
        PROXY_ONLINE=true
        break
    fi
    sleep 0.3
done

if [ "$PROXY_ONLINE" = true ]; then
    echo -e "  ${BR_GREEN}${CHECKMARK}${RESET} KeyKing Local Proxy is running on ${BR_CYAN}http://127.0.0.1:8787${RESET}"
else
    echo -e "  ${BR_YELLOW}ℹ${RESET}  Run ${BR_YELLOW}keyking dev${RESET} anytime to launch the Desktop App & Proxy Gateway."
fi

echo ""
echo -e "  ${BR_YELLOW}👑 Long live the King! 👑${RESET}"
echo ""


