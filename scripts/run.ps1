# =============================================================================
# gremlins-claude-proxy — One-Click Launcher (Windows PowerShell)
#
# For end users: just run this script. If your platform team has placed a
# .env file in the project root, it will be loaded automatically — you don't
# need to configure anything except AWS credentials.
#
#   .\scripts\run.ps1
#
# For platform engineers: copy .env.example to .env, fill in your org's
# guardrail details, and distribute the repo. Users run this script as-is.
# =============================================================================

$ErrorActionPreference = "Stop"

# ---------------------------------------------------------------------------
# Find project root and load config
# ---------------------------------------------------------------------------

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectDir = Split-Path -Parent $ScriptDir

# Auto-load .env if present (platform engineer pre-configures this)
$envFile = Join-Path $ProjectDir ".env"
if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        $line = $_.Trim()
        # Skip comments and empty lines
        if ($line -and -not $line.StartsWith('#')) {
            if ($line -match '^([^=]+)=(.*)$') {
                $key = $matches[1].Trim()
                $val = $matches[2].Trim()
                # Only set if not already set in environment (env vars take precedence)
                if (-not [Environment]::GetEnvironmentVariable($key)) {
                    [Environment]::SetEnvironmentVariable($key, $val, "Process")
                }
            }
        }
    }
}

# ---------------------------------------------------------------------------
# FALLBACK CONFIGURATION — Only used if .env is not present.
# Platform engineers: prefer using .env over editing this section.
# ---------------------------------------------------------------------------

if (-not $env:BEDROCK_GUARDRAIL_IDENTIFIER) { $env:BEDROCK_GUARDRAIL_IDENTIFIER = "" }
if (-not $env:BEDROCK_GUARDRAIL_VERSION)    { $env:BEDROCK_GUARDRAIL_VERSION = "" }
if (-not $env:AWS_REGION)                   { $env:AWS_REGION = "us-east-1" }
# $env:HTTPS_PROXY = "http://proxy.corp.example.com:8080"
# $env:NODE_EXTRA_CA_CERTS = "C:\certs\corporate-ca-bundle.pem"
# $env:BEDROCK_TRACE = "ENABLED"

# ---------------------------------------------------------------------------
# PREFLIGHT CHECKS
# ---------------------------------------------------------------------------

function Write-Error-And-Exit($msg) {
    Write-Host "ERROR: $msg" -ForegroundColor Red
    exit 1
}

function Write-Warning-Msg($msg) {
    Write-Host "WARN:  $msg" -ForegroundColor Yellow
}

function Write-OK($msg) {
    Write-Host "OK:    $msg" -ForegroundColor Green
}

Write-Host "gremlins-claude-proxy launcher"
Write-Host "=============================="
Write-Host ""

# Node.js
try {
    $nodeVersion = (node --version) -replace 'v', ''
    $nodeMajor = [int]($nodeVersion.Split('.')[0])
    if ($nodeMajor -lt 18) {
        Write-Error-And-Exit "Node.js >= 18 required (found v$nodeVersion). Download from https://nodejs.org/"
    }
    Write-OK "Node.js v$nodeVersion"
} catch {
    Write-Error-And-Exit "Node.js is not installed. Run: winget install OpenJS.NodeJS.LTS"
}

# npm
try {
    $npmVersion = npm --version
    Write-OK "npm $npmVersion"
} catch {
    Write-Error-And-Exit "npm is not installed."
}

# claude
try {
    $claudePath = (Get-Command claude).Source
    Write-OK "claude found at $claudePath"
} catch {
    Write-Error-And-Exit "'claude' command not found on PATH. Install Claude Code first."
}

# AWS credentials
try {
    $null = Get-Command aws -ErrorAction Stop
    try {
        $identity = aws sts get-caller-identity --query 'Account' --output text 2>$null
        Write-OK "AWS credentials valid (account: $identity)"
    } catch {
        Write-Warning-Msg "AWS credentials not configured or expired. Run: aws sso login"
    }
} catch {
    Write-Warning-Msg "AWS CLI not installed — credentials must be set via environment variables."
}

# Config loaded?
if (Test-Path $envFile) {
    Write-OK "Config loaded from .env"
} else {
    Write-Warning-Msg "No .env file found — using environment variables or script defaults."
}

# Required config
if ([string]::IsNullOrEmpty($env:BEDROCK_GUARDRAIL_IDENTIFIER)) {
    Write-Error-And-Exit "BEDROCK_GUARDRAIL_IDENTIFIER is not set.`n       Ask your platform team for the .env file, or set the env var."
}
if ([string]::IsNullOrEmpty($env:BEDROCK_GUARDRAIL_VERSION)) {
    Write-Error-And-Exit "BEDROCK_GUARDRAIL_VERSION is not set.`n       Ask your platform team for the .env file, or set the env var."
}
Write-OK "Guardrail: $env:BEDROCK_GUARDRAIL_IDENTIFIER (v$env:BEDROCK_GUARDRAIL_VERSION)"
Write-OK "Region:    $env:AWS_REGION"

Write-Host ""

# ---------------------------------------------------------------------------
# BUILD (if needed)
# ---------------------------------------------------------------------------

Push-Location $ProjectDir

if (-not (Test-Path "node_modules")) {
    Write-Host "Installing dependencies (first run)..."
    npm install
    Write-Host ""
}

if (-not (Test-Path "dist\cli.js")) {
    Write-Host "Building proxy (first run)..."
    npm run build
    Write-Host ""
}

# ---------------------------------------------------------------------------
# LAUNCH
# ---------------------------------------------------------------------------

Write-Host "Starting proxy + Claude Code..."
Write-Host ""

try {
    node dist/cli.js @args
} finally {
    Pop-Location
}
